import type { RecoveryProgressReporter } from './recovery-operation-progress';
import { isRecognizedRecoverySource } from './recovery-source-schema';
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

/** Reads one transport chunk at a time; typed rows stay private and durable in PG. */
@Injectable()
export class RecoveryStagingService {
  async load(
    m: EntityManager,
    session: any,
    report?: RecoveryProgressReporter,
  ) {
    if (sha256(session.manifest_bytes) !== session.manifest_digest)
      recoveryError(422, 'manifest_integrity');
    const manifest = parseManifest(session.manifest_bytes);
    if (Object.values(manifest.eligibility).some((v) => v !== 0))
      recoveryError(422, 'source_not_eligible');
    if (BigInt(manifest.baseline_high_watermark) >= 9007199254740991n)
      recoveryError(422, 'sequence_exhausted');
    if (!isRecognizedRecoverySource(manifest.source))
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
    let completed = 0;
    const total = manifest.chunks.reduce((sum, d) => sum + d.rows, 0);
    report?.({ phase: 'loading_rows', completed, total, unit: 'rows' });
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
        completed++;
        if (completed % 100 === 0 || completed === total)
          report?.({ phase: 'loading_rows', completed, total, unit: 'rows' });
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
    const legacyRounding =
      entity === 'sale_payments' && !Object.hasOwn(row, 'cash_rounding_minor');
    const legacyCard =
      entity === 'sale_payments' &&
      ['cash', 'transfer'].includes(row.method as string) &&
      !Object.hasOwn(row, 'card_payment');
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
          !(legacyCard && k === 'card_payment') &&
          !(legacyRounding && k === 'cash_rounding_minor') &&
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
        (legacyCard && key === 'card_payment' && v === undefined) ||
        (legacyRounding && key === 'cash_rounding_minor' && v === undefined) ||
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
