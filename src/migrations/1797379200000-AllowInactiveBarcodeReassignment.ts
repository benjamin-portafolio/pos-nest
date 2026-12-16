import { MigrationInterface, QueryRunner } from 'typeorm';
import { BARCODE_REASSIGNMENT_FUNCTION } from '../barcodes/barcode-reassignment-schema';
import {
  BUSINESS_TABLES,
  SCHEMA_FINGERPRINT_SQL,
} from '../recovery/recovery-schema';

/** Changes guards only: historical claims, issuance and product events survive. */
export class AllowInactiveBarcodeReassignment1797379200000 implements MigrationInterface {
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
      'LOCK TABLE products,product_variants,barcode_claims,barcode_issues IN ACCESS EXCLUSIVE MODE',
    );
    await r.query(BARCODE_REASSIGNMENT_FUNCTION);
    if (await r.hasTable('server_state')) {
      const [row] = (await r.query(SCHEMA_FINGERPRINT_SQL, [
        BUSINESS_TABLES,
      ])) as { fingerprint: string }[];
      await r.query(
        'UPDATE server_state SET schema_fingerprint=$1,revision=revision+1 WHERE singleton',
        [row.fingerprint],
      );
    }
  }
  down(): Promise<void> {
    return Promise.reject(
      new Error(
        'Conserve las reasignaciones históricas; no se permite retirar sus garantías.',
      ),
    );
  }
}
