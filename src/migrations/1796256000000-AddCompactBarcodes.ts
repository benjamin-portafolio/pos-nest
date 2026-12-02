import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  BUSINESS_TABLES,
  SCHEMA_FINGERPRINT_SQL,
} from '../recovery/recovery-schema';

/** Version existing reservations; never rewrite codes, counters or old receipts. */
export class AddCompactBarcodes1796256000000 implements MigrationInterface {
  async up(r: QueryRunner): Promise<void> {
    if (!r.isTransactionActive)
      throw new Error('La migración requiere transacción.');
    if (await r.hasTable('server_state')) {
      const [state] = (await r.query(
        'SELECT mode,active_recovery_id FROM server_state WHERE singleton FOR UPDATE',
      )) as { mode: string; active_recovery_id: string | null }[];
      if (state?.mode === 'recovering' || state?.active_recovery_id)
        throw new Error(
          'Recuperación activa; conserve el esquema y reintente al terminar.',
        );
    }
    await r.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('barcode-space',0))",
    );
    await r.query(
      'LOCK TABLE product_variants,barcode_blocks,barcode_issues IN ACCESS EXCLUSIVE MODE',
    );
    const sizes = (await r.query(
      `SELECT conname FROM pg_constraint WHERE conrelid='barcode_blocks'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%kind%' AND pg_get_constraintdef(oid) LIKE '%999%'`,
    )) as { conname: string }[];
    const issues = (await r.query(
      `SELECT conname FROM pg_constraint WHERE conrelid='barcode_issues'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%2900000000000000[0-9]{16}%'`,
    )) as { conname: string }[];
    const [body] = (await r.query(
      "SELECT pg_get_functiondef('protect_variant_barcode()'::regprocedure) AS definition",
    )) as { definition: string }[];
    if (
      sizes.length !== 1 ||
      issues.length !== 1 ||
      body.definition.split('^290[01][0-9]{28}$').length !== 2
    )
      throw new Error('Contrato de códigos previo no reconocido.');
    const quote = (v: string) => '"' + v.replaceAll('"', '""') + '"';
    await r.query(
      'ALTER TABLE barcode_blocks ADD COLUMN format_version integer NOT NULL DEFAULT 1 CHECK(format_version IN(1,2))',
    );
    await r.query(
      'ALTER TABLE barcode_blocks DROP CONSTRAINT ' + quote(sizes[0].conname),
    );
    await r.query(
      `ALTER TABLE barcode_blocks ADD CONSTRAINT ck_barcode_block_version CHECK((kind='single' AND range_end=range_start) OR (kind='block' AND range_end=range_start+CASE WHEN format_version=2 THEN 99 ELSE 999 END)), ADD CONSTRAINT ck_barcode_compact_range CHECK(format_version=1 OR range_end<=99999999)`,
    );
    await r.query(
      'ALTER TABLE barcode_issues DROP CONSTRAINT ' + quote(issues[0].conname),
    );
    await r.query(
      `ALTER TABLE barcode_issues ADD CONSTRAINT ck_barcode_issue_format CHECK(barcode ~ '^(2900000000000000[0-9]{16}|2900[0-9]{8})$')`,
    );
    await r.query(
      body.definition.replace(
        '^290[01][0-9]{28}$',
        '^(290[01][0-9]{28}|2900[0-9]{8}|29[0-9]{16})$',
      ),
    );
    await r.query(
      `COMMENT ON COLUMN barcode_blocks.format_version IS '1: legacy 32 digits, blocks of 1000; 2: 12 digits, blocks of 100. Historical reservations and external receipts default to 1.'`,
    );
    if (await r.hasTable('server_state')) {
      const [fp] = (await r.query(SCHEMA_FINGERPRINT_SQL, [
        BUSINESS_TABLES,
      ])) as { fingerprint: string }[];
      await r.query(
        'UPDATE server_state SET schema_fingerprint=$1,revision=revision+1 WHERE singleton',
        [fp.fingerprint],
      );
    }
  }
  down(): Promise<void> {
    return Promise.reject(
      new Error(
        'Conserve códigos cortos y reservas; no se permite retirar su formato.',
      ),
    );
  }
}
