import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  CASH_ROUNDING_CHECK,
  ROUNDING_PAYMENT_CHANGE_CHECK,
} from '../sync/cash-rounding-schema';
import {
  BUSINESS_TABLES,
  SCHEMA_FINGERPRINT_SQL,
} from '../recovery/recovery-schema';

/** Preserva el total de venta y agrega el ajuste histórico del efectivo. */
export class AddCashRounding1798156800000 implements MigrationInterface {
  async up(r: QueryRunner): Promise<void> {
    if (!r.isTransactionActive)
      throw new Error('La migración requiere transacción.');
    const hasState = await r.hasTable('server_state');
    if (hasState) {
      const [state] = (await r.query(
        'SELECT mode,active_recovery_id FROM server_state WHERE singleton FOR UPDATE',
      )) as { mode: string; active_recovery_id: string | null }[];
      if (!state || state.mode === 'recovering' || state.active_recovery_id)
        throw new Error('Recuperación activa o estado ausente.');
    }
    await r.query('LOCK TABLE sale_payments IN ACCESS EXCLUSIVE MODE');
    await r.query(
      'ALTER TABLE sale_payments ADD COLUMN IF NOT EXISTS cash_rounding_minor integer',
    );
    for (const name of ['ck_cash_payment', 'ck_cash_rounding'])
      await r.query(
        `ALTER TABLE sale_payments DROP CONSTRAINT IF EXISTS ${name}`,
      );
    await r.query(
      `ALTER TABLE sale_payments ADD CONSTRAINT ck_cash_payment CHECK (${ROUNDING_PAYMENT_CHANGE_CHECK})`,
    );
    await r.query(
      `ALTER TABLE sale_payments ADD CONSTRAINT ck_cash_rounding CHECK (${CASH_ROUNDING_CHECK})`,
    );
    if (hasState) {
      const [f] = (await r.query(SCHEMA_FINGERPRINT_SQL, [
        BUSINESS_TABLES,
      ])) as { fingerprint: string }[];
      await r.query(
        'UPDATE server_state SET schema_fingerprint=$1,revision=revision+1 WHERE singleton',
        [f.fingerprint],
      );
    }
  }
  down(): Promise<void> {
    return Promise.reject(
      new Error(
        'Conserve los ajustes de efectivo; no se permite downgrade destructivo.',
      ),
    );
  }
}
