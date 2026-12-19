import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  BUSINESS_TABLES,
  SCHEMA_FINGERPRINT_SQL,
} from '../recovery/recovery-schema';

/** v3 changes the header CHECK only. Existing JSONB, events and payments survive. */
export class AddLinePricing1797552000000 implements MigrationInterface {
  async up(r: QueryRunner): Promise<void> {
    if (!r.isTransactionActive)
      throw new Error('La migración requiere transacción.');
    const hasState = await r.hasTable('server_state');
    if (hasState) {
      const [state] = await r.query(
        'SELECT mode,active_recovery_id FROM server_state WHERE singleton FOR UPDATE',
      );
      if (!state || state.mode === 'recovering' || state.active_recovery_id)
        throw new Error(
          'Recuperación activa o estado ausente; conserve el esquema.',
        );
    }
    await r.query('LOCK TABLE sales IN ACCESS EXCLUSIVE MODE');
    const [row] = await r.query(
      "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='sales'::regclass AND conname='ck_sales_pricing'",
    );
    if (!row) throw new Error('CHECK de precio previo desconocido.');
    const old = /pricing_contract_version\s*=\s*2\b/g;
    if (!old.test(row.definition)) {
      if (
        /pricing_contract_version\s*=\s*ANY\s*\(ARRAY\[2,\s*3\]\)/.test(
          row.definition,
        )
      )
        return;
      throw new Error('CHECK de precio previo desconocido.');
    }
    const definition = row.definition.replace(
      old,
      'pricing_contract_version IN (2,3)',
    );
    await r.query('ALTER TABLE sales DROP CONSTRAINT ck_sales_pricing');
    await r.query(
      'ALTER TABLE sales ADD CONSTRAINT ck_sales_pricing ' + definition,
    );
    if (hasState) {
      const [fingerprint] = await r.query(SCHEMA_FINGERPRINT_SQL, [
        BUSINESS_TABLES,
      ]);
      await r.query(
        'UPDATE server_state SET schema_fingerprint=$1,revision=revision+1 WHERE singleton',
        [fingerprint.fingerprint],
      );
    }
  }
  down(): Promise<void> {
    return Promise.reject(
      new Error('Conserve las ventas v3; no se permite downgrade destructivo.'),
    );
  }
}
