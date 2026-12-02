import { RECOVERY_SIDECAR_COLUMNS } from './recovery-sidecar-schema';
import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  parseManifest,
  sha256,
  validateChunk,
  canonical,
  isUuid,
} from './recovery-contract';
import { RECOVERY_COLUMNS, RECOVERY_KEYS } from './recovery-logical-schema';
import { recoveryError } from './recovery-errors';

const recognizedSourceV10Fingerprints = new Set([
  // Instalación creada con el esquema actual.
  'c5a129e2d98ad16a28983fe6b97e2d3e5facbce09e474e8cccc39693fc021254',
  // Instalación v8 reconocida, migrada por Flutter hasta v10.
  'ef3bd9c5f9c5388a4d620126231bf49dffa81f86967923df312d001196b911c9',
]);

// S1 pedidos: firmas completas acreditadas por supplier_order_schema_test.dart.
const recognizedSourceV11Fingerprints = new Set([
  '22b3497e2ff19dd0cc02e2dc928bb03d4a0ea755a0cb76ab18dffc3fc15a1c26',
  'e0f1a917e9a921777dc3026d6e200fc32238376ddcc2f95f26ac3801dd289ca8',
  'ff1119d4d3c32ceb53f0ac5914e4fcce5bd528e20e528bf23d7aa025f3d92ebd',
]);

// Shared cash v12: actual Drift creation and all accredited v8-v11 migrations.
const recognizedSourceV12Fingerprints = new Set([
  '456519c74d37d0d18f1ce6fe8e920bad38819158d460d1d55b336366d6504250',
  '68d89a00fff1a8171f133187228fdb496ab272b340a6d290a57fed9d735e5b8a',
  '8b5ca9aa8625c996afd082ee764db323ff0aadb3de9d0668f681aa8b49302883',
  '089b41e1d97f1586a6070f312fb5ccfdd0ff37761c2f630aba637236272ddc46',
]);

/** Reads one transport chunk at a time; typed rows stay private and durable in PG. */
@Injectable()
export class RecoveryStagingService {
  async load(m: EntityManager, session: any) {
    if (sha256(session.manifest_bytes) !== session.manifest_digest)
      recoveryError(422, 'manifest_integrity');
    const manifest = parseManifest(session.manifest_bytes);
    if (Object.values(manifest.eligibility).some((v) => v !== 0))
      recoveryError(422, 'source_not_eligible');
    if (BigInt(manifest.baseline_high_watermark) >= 9007199254740991n)
      recoveryError(422, 'sequence_exhausted');
    // Exact physical signature produced and verified by S3, rather than accepting any version integer.
    if (
      !(
        (manifest.source.schema_version === 12 &&
          recognizedSourceV12Fingerprints.has(
            manifest.source.schema_fingerprint,
          )) ||
        (manifest.source.schema_version === 10 &&
          recognizedSourceV10Fingerprints.has(
            manifest.source.schema_fingerprint,
          )) ||
        (manifest.source.schema_version === 11 &&
          recognizedSourceV11Fingerprints.has(
            manifest.source.schema_fingerprint,
          ))
      )
    )
      recoveryError(412, 'incompatible_source_schema');
    const [count] = await m.query(
      'SELECT count(*)::int AS count FROM recovery_chunks WHERE recovery_id=$1',
      [session.recovery_id],
    );
    if (count.count !== manifest.chunks.length)
      recoveryError(422, 'incomplete_package');
    await m.query('DELETE FROM recovery_rows WHERE recovery_id=$1', [
      session.recovery_id,
    ]);
    const last = new Map<string, string>();
    const counts: Record<string, number> = {};
    for (const d of manifest.chunks) {
      const [chunk] = await m.query(
        'SELECT * FROM recovery_chunks WHERE recovery_id=$1 AND chunk_index=$2',
        [session.recovery_id, d.index],
      );
      if (!chunk || chunk.digest !== d.sha256 || chunk.row_count !== d.rows)
        recoveryError(422, 'incomplete_package');
      validateChunk(chunk.content, d);
      for (const line of chunk.content.toString('utf8').trimEnd().split('\n')) {
        const { row } = JSON.parse(line);
        this.row(d.entity, row);
        const key = canonical(RECOVERY_KEYS[d.entity].map((c) => row[c]));
        if (last.has(d.entity) && last.get(d.entity)! >= key)
          recoveryError(422, 'duplicate_or_unordered_key', {
            entity: d.entity,
            key,
          });
        last.set(d.entity, key);
        await m.query(
          'INSERT INTO recovery_rows(recovery_id,entity,row_key,row_data) VALUES($1,$2,$3,$4)',
          [session.recovery_id, d.entity, key, row],
        );
        counts[d.entity] = (counts[d.entity] ?? 0) + 1;
      }
    }
    return { manifest, counts };
  }
  row(entity: string, row: any) {
    for (const key of RECOVERY_KEYS[entity] ?? [])
      if (
        typeof row[key] !== 'string' ||
        (key !== 'entity' && !isUuid(row[key]))
      )
        recoveryError(422, 'invalid_primary_key', { entity, key });
    const columns =
      RECOVERY_COLUMNS[entity] ?? RECOVERY_SIDECAR_COLUMNS[entity];
    if (!columns) {
      // Complex physical reconciliation sidecars must have a semantic validator before activation.
      if (!['event_provenance', 'sale_presentation_metadata'].includes(entity))
        recoveryError(412, 'unsupported_recovery_sidecar', { entity });
      const fields =
        entity === 'event_provenance'
          ? [
              'event_id',
              'observed_local_sequence',
              'sequence_origin',
              'application_status',
              'delivery_status',
              'non_official_evidence',
            ]
          : [
              'sale_id',
              'created_at_local',
              'updated_at_local',
              'timestamp_origin',
            ];
      this.fields(entity, row, fields);
      if (
        entity === 'event_provenance' &&
        (row.sequence_origin !== 'sqlite_insertion_order' ||
          row.application_status !== 'applied' ||
          !['delivered', 'rejected', 'conflict'].includes(
            row.delivery_status,
          ) ||
          !this.decimal(row.observed_local_sequence) ||
          BigInt(row.observed_local_sequence) < 0n ||
          BigInt(row.observed_local_sequence) > 9007199254740991n)
      )
        recoveryError(422, 'invalid_event_provenance');
      if (
        entity === 'sale_presentation_metadata' &&
        (row.timestamp_origin !== 'source_sqlite' ||
          !this.iso(row.created_at_local) ||
          !this.iso(row.updated_at_local))
      )
        recoveryError(422, 'invalid_sale_metadata');
      return;
    }
    const legacyReplenishment =
      entity === 'product_variants' &&
      !Object.hasOwn(row, 'current_supplier_id') &&
      !Object.hasOwn(row, 'target_stock_atomic');
    const legacyBarcode =
      entity === 'product_variants' && !Object.hasOwn(row, 'barcode_source');
    const legacyCash =
      entity === 'cash_sessions' && !Object.hasOwn(row, 'shared_state');
    this.fields(
      entity,
      row,
      Object.keys(columns).filter(
        (k) =>
          !(
            entity === 'product_variants' &&
            k === 'barcode_generated_at_ms' &&
            !Object.hasOwn(row, k)
          ) &&
          !(legacyBarcode && k === 'barcode_source') &&
          !(legacyCash && k === 'shared_state') &&
          (!legacyReplenishment ||
            !['current_supplier_id', 'target_stock_atomic'].includes(k)),
      ),
    );
    for (const [key, type] of Object.entries(columns)) {
      const v = row[key];
      if (
        v === null ||
        (entity === 'product_variants' &&
          key === 'barcode_generated_at_ms' &&
          v === undefined) ||
        (legacyBarcode && key === 'barcode_source' && v === undefined) ||
        (legacyCash && key === 'shared_state' && v === undefined) ||
        (legacyReplenishment &&
          v === undefined &&
          ['current_supplier_id', 'target_stock_atomic'].includes(key))
      )
        continue; // Nullability is enforced by actual PG constraints, not a guessed DTO default.
      let valid = false;
      switch (type) {
        case 'uuid':
          valid = isUuid(v);
          break;
        case 'boolean':
          valid = typeof v === 'boolean';
          break;
        case 'integer':
          valid = Number.isInteger(v) && v >= -2147483648 && v <= 2147483647;
          break;
        case 'bigint':
          valid =
            this.decimal(v) &&
            BigInt(v) >= -9007199254740991n &&
            BigInt(v) <= 9007199254740991n;
          break;
        case 'numeric':
          valid = this.decimal(v);
          break;
        case 'timestamptz':
          valid = this.iso(v);
          break;
        case 'jsonb':
          valid = typeof v === 'object' && v !== null;
          break;
        default:
          valid = typeof v === 'string';
      }
      if (!valid) recoveryError(422, 'invalid_typed_field', { entity, key });
      if (
        key.endsWith('server_sequence') ||
        key === 'server_sequence' ||
        key === 'source_server_sequence'
      )
        if (BigInt(v) < 0n) recoveryError(422, 'invalid_sequence');
    }
    if (
      entity === 'events' &&
      (row.local_sequence !== null ||
        !['synced', 'rejected', 'conflict'].includes(row.sync_status) ||
        row.server_sequence === null ||
        row.created_at_server === null)
    )
      recoveryError(422, 'unaccredited_event');
    if (
      entity === 'espacios' &&
      typeof row.identificacion === 'string' &&
      !row.identificacion.trim()
    )
      recoveryError(422, 'empty_space_identification');
  }
  private fields(entity: string, row: any, keys: string[]) {
    if (
      Object.keys(row).length !== keys.length ||
      keys.some((k) => !Object.hasOwn(row, k))
    )
      recoveryError(422, 'invalid_row_columns', { entity });
  }
  private decimal(v: any): v is string {
    return (
      typeof v === 'string' && v.length <= 100 && /^(0|-?[1-9][0-9]*)$/.test(v)
    );
  }
  private iso(v: any) {
    try {
      return typeof v === 'string' && new Date(v).toISOString() === v;
    } catch {
      return false;
    }
  }
}
