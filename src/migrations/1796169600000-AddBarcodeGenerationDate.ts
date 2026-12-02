import {
  BUSINESS_TABLES,
  SCHEMA_FINGERPRINT_SQL,
} from '../recovery/recovery-schema';
import { MigrationInterface, QueryRunner } from 'typeorm';

/** Effective issuance only. Historical dates remain unknown; no arrival-time backfill. */
export class AddBarcodeGenerationDate1796169600000 implements MigrationInterface {
  async up(r: QueryRunner): Promise<void> {
    await this.prepare(r);
    await r.query(
      `ALTER TABLE barcode_issues ADD COLUMN generated_at_ms bigint NULL CHECK(generated_at_ms IS NULL OR generated_at_ms BETWEEN 1 AND 9007199254740991)`,
    );
    await r.query(
      `ALTER TABLE barcode_blocks ADD COLUMN generated_at_ms bigint NULL CHECK(generated_at_ms IS NULL OR (kind='single' AND generated_at_ms BETWEEN 1 AND 9007199254740991))`,
    );
    await r.query(
      `ALTER TABLE product_variants ADD COLUMN barcode_generated_at_ms bigint NULL CHECK(barcode_generated_at_ms IS NULL OR (barcode_source='generated' AND barcode_generated_at_ms BETWEEN 1 AND 9007199254740991))`,
    );
    await r.query(
      `COMMENT ON COLUMN barcode_issues.generated_at_ms IS 'Effective issuance UTC milliseconds. Unknown legacy stays null; offline block consumption is dated by issuer, never block reservation.'`,
    );
    await r.query(
      `COMMENT ON COLUMN barcode_blocks.generated_at_ms IS 'Retry-stable online single issuance UTC milliseconds; null for blocks and unproven history. Preserved by external fence.'`,
    );
    await r.query(
      `COMMENT ON COLUMN product_variants.barcode_generated_at_ms IS 'Issuance date mirror for product transport/recovery; not product creation or edit time.'`,
    );
    await this.refreshFingerprint(r);
  }
  async down(r: QueryRunner): Promise<void> {
    await this.prepare(r);
    await r.query(
      'ALTER TABLE product_variants DROP COLUMN barcode_generated_at_ms',
    );
    await r.query('ALTER TABLE barcode_blocks DROP COLUMN generated_at_ms');
    await r.query('ALTER TABLE barcode_issues DROP COLUMN generated_at_ms');
    await this.refreshFingerprint(r);
  }
  private async prepare(r: QueryRunner): Promise<void> {
    if (!r.isTransactionActive)
      throw new Error('La migración requiere transacción.');
    if (await r.hasTable('server_state')) {
      const [state] = (await r.query(
        'SELECT mode,active_recovery_id FROM server_state WHERE singleton FOR UPDATE',
      )) as { mode: string; active_recovery_id: string | null }[];
      if (state?.mode === 'recovering' || state?.active_recovery_id) {
        throw new Error(
          'Recuperación activa; conserve el esquema y reintente al terminar.',
        );
      }
    }
    await r.query(
      'LOCK TABLE product_variants,barcode_blocks,barcode_issues IN ACCESS EXCLUSIVE MODE',
    );
  }
  private async refreshFingerprint(r: QueryRunner): Promise<void> {
    if (!(await r.hasTable('server_state'))) return;
    const [row] = (await r.query(SCHEMA_FINGERPRINT_SQL, [
      BUSINESS_TABLES,
    ])) as { fingerprint: string }[];
    await r.query(
      'UPDATE server_state SET schema_fingerprint=$1,revision=revision+1 WHERE singleton',
      [row.fingerprint],
    );
  }
}
