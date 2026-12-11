import { Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { canonical, RECOVERY_LIMITS, sha256 } from './recovery-contract';
import { RECOVERY_COLUMNS, RECOVERY_KEYS } from './recovery-logical-schema';
import { recoveryError } from './recovery-errors';

/** Copies projections, never invokes historical handlers or changes the canonical dataset. */
@Injectable()
export class CurrentBootstrapService {
  constructor(private readonly db: DataSource) {}

  request(server: string, generation: string, proof: string) {
    if (typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof))
      recoveryError(401, 'attempt_proof_required');
    return this.db.transaction(async (m) => {
      // Business gates and the HTTP interceptor hold SHARE through each write.
      // Drain in-flight writers before reading the cut; downloads happen after commit.
      await m.query("SET LOCAL lock_timeout='20s'");
      await m.query("SET LOCAL statement_timeout='120s'");
      const [s] = await m.query(
        'SELECT * FROM server_state WHERE singleton FOR UPDATE',
      );
      if (
        !s ||
        server !== s.server_instance_id ||
        generation !== s.generation_id
      )
        recoveryError(409, 'generation_mismatch');
      if (s.mode !== 'active' || s.active_recovery_id)
        recoveryError(409, 'bootstrap_unavailable');
      if (!s.automatic_enrollment) return { status: 'disabled' };
      const token = sha256(
        `pos.bootstrap.current/1/${server}/${generation}/${proof}`,
      );
      const [existing] = await m.query(
        'SELECT * FROM recovery_bootstrap_grants WHERE token_hash=$1',
        [sha256(token)],
      );
      if (existing) {
        if (existing.revoked) recoveryError(403, 'invalid_enrollment');
        const [d] = await m.query(
          'SELECT * FROM recovery_datasets WHERE dataset_id=$1',
          [existing.dataset_id],
        );
        if (
          !d ||
          d.recovery_id !== null ||
          d.generation_id !== generation ||
          d.source_dataset_id !== s.dataset_id
        )
          recoveryError(409, 'generation_mismatch');
        await m.query(
          "UPDATE recovery_bootstrap_grants SET expires_at=now()+interval '30 minutes' WHERE token_hash=$1",
          [sha256(token)],
        );
        return { status: 'approved', token, bootstrap_digest: d.digest };
      }
      const [cut] = await m.query(
        "SELECT greatest($1::bigint,coalesce(max(server_sequence),0))::text AS h FROM events WHERE sync_status='synced'",
        [s.baseline_high_watermark],
      );
      const artifact = await this.capture(m, s, cut.h);
      await m.query(
        `INSERT INTO recovery_bootstrap_grants(token_hash,server_instance_id,generation_id,dataset_id,expires_at,issuer,recipient)
        VALUES($1,$2,$3,$4,now()+interval '30 minutes','connection-current','empty-installation')`,
        [sha256(token), server, generation, artifact.id],
      );
      await m.query(
        "INSERT INTO recovery_audit(action,details) VALUES('current_bootstrap_created',$1)",
        [{ dataset_id: artifact.id, snapshot_sequence: cut.h }],
      );
      return { status: 'approved', token, bootstrap_digest: artifact.digest };
    });
  }

  private async capture(m: EntityManager, s: any, h: string) {
    const id = randomUUID(),
      capturedAt = new Date().toISOString();
    await m.query(
      `INSERT INTO recovery_datasets(dataset_id,recovery_id,generation_id,manifest_bytes,digest,summary,imported_at,source_dataset_id)
      VALUES($1,NULL,$2,$3,$4,'{}',$5,$6)`,
      [
        id,
        s.generation_id,
        Buffer.from('{}'),
        '0'.repeat(64),
        capturedAt,
        s.dataset_id,
      ],
    );
    const chunks: any[] = [],
      counts: Record<string, string> = {},
      hashes: Record<string, string> = {};
    let totalBytes = 0;
    for (const entity of [
      ...Object.keys(RECOVERY_COLUMNS),
      'sale_presentation_metadata',
    ].sort()) {
      const keys = RECOVERY_KEYS[entity];
      const columns =
        entity === 'sale_presentation_metadata'
          ? {
              sale_id: 'uuid',
              created_at_local: 'timestamptz',
              updated_at_local: 'timestamptz',
            }
          : RECOVERY_COLUMNS[entity];
      const fields = Object.entries(columns).flatMap(([name, type]) => {
        const field =
          entity === 'sale_presentation_metadata' && name === 'updated_at_local'
            ? 'greatest(r.created_at_local,e.created_at_local)'
            : `r."${name}"`;
        return [
          `'${name}'`,
          ['bigint', 'numeric'].includes(type)
            ? `${field}::text`
            : type === 'timestamptz'
              ? `to_char(${field} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
              : field,
        ];
      });
      const projection = `jsonb_build_object(${fields.join(',')})`;
      const key = `jsonb_build_array(${keys.map((k) => `r."${k}"::text`).join(',')})::text`;
      const from =
        entity === 'sale_presentation_metadata'
          ? 'sales r JOIN events e ON e.event_id=r.last_event_id'
          : `"${entity}" r`;
      const filter =
        entity === 'events'
          ? "AND r.sync_status='synced'"
          : entity === 'event_refs'
            ? "AND EXISTS(SELECT 1 FROM events e WHERE e.event_id=r.event_id AND e.sync_status='synced')"
            : '';
      const hash = createHash('sha256');
      let after: string[] | null = null;
      let count = 0,
        buffer: Buffer[] = [],
        size = 0;
      const flush = async () => {
        if (!buffer.length) return;
        const bytes = Buffer.concat(buffer),
          index = chunks.length;
        totalBytes += bytes.length;
        if (
          index >= RECOVERY_LIMITS.chunks ||
          totalBytes > RECOVERY_LIMITS.total_bytes
        )
          recoveryError(413, 'bootstrap_size');
        chunks.push({
          index,
          entity,
          rows: buffer.length,
          bytes: bytes.length,
          sha256: sha256(bytes),
        });
        await m.query('INSERT INTO recovery_dataset_chunks VALUES($1,$2,$3)', [
          id,
          index,
          bytes,
        ]);
        buffer = [];
        size = 0;
      };
      for (;;) {
        const rows = await m.query(
          `SELECT ${key} AS key,${projection} AS row FROM ${from} WHERE ${after === null ? 'true' : `ROW(${keys.map((k) => `r."${k}"`).join(',')}) > ROW(${keys.map((k, i) => `$${i + 1}::${columns[k]}`).join(',')})`} ${filter} ORDER BY ${keys.map((k) => `r."${k}"`).join(',')} LIMIT 500`,
          after ?? [],
        );
        if (!rows.length) break;
        for (const { key: rowKey, row } of rows) {
          after = JSON.parse(rowKey) as string[];
          const line = Buffer.from(canonical({ entity, row }) + '\n');
          if (line.length > RECOVERY_LIMITS.chunk_bytes)
            recoveryError(413, 'bootstrap_row_size');
          if (
            buffer.length >= RECOVERY_LIMITS.chunk_rows ||
            size + line.length > RECOVERY_LIMITS.chunk_bytes
          )
            await flush();
          buffer.push(line);
          size += line.length;
          count++;
          hash.update(canonical(row) + '\n');
        }
      }
      await flush();
      counts[entity] = String(count);
      hashes[entity] = hash.digest('hex');
    }
    const summary = { ...counts, row_digests: hashes };
    const descriptor = {
      format: 'pos-baseline-bootstrap/1',
      bootstrap_version: 1,
      dataset_id: id,
      server_instance_id: s.server_instance_id,
      generation_id: s.generation_id,
      baseline_high_watermark: h,
      source_dataset_id: s.dataset_id,
      source_manifest_digest: sha256(
        canonical({
          server: s.server_instance_id,
          generation: s.generation_id,
          h,
          summary,
        }),
      ),
      timestamp_origin: 'server_snapshot',
      imported_at: capturedAt,
      summary,
      chunks,
    };
    const bytes = Buffer.from(canonical(descriptor)),
      digest = sha256(bytes);
    if (bytes.length > RECOVERY_LIMITS.manifest_bytes)
      recoveryError(413, 'bootstrap_manifest_size');
    await m.query(
      'UPDATE recovery_datasets SET manifest_bytes=$2,digest=$3,summary=$4 WHERE dataset_id=$1',
      [id, bytes, digest, summary],
    );
    return { id, digest };
  }
}
