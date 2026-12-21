import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  CARD_PAYMENT_CHECK,
  PAYMENT_CHANGE_CHECK,
  PAYMENT_METHOD_CHECK,
} from '../sync/card-payment-schema';
import {
  BUSINESS_TABLES,
  SCHEMA_FINGERPRINT_SQL,
} from '../recovery/recovery-schema';

/** Conserva pagos y eventos; habilitar clientes solo después de instalar. */
export class AddCardPayments1797724800000 implements MigrationInterface {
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
      'ALTER TABLE sale_payments ADD COLUMN IF NOT EXISTS card_payment jsonb',
    );
    for (const name of [
      'ck_cash_payment',
      'ck_direct_payment_method',
      'ck_card_payment',
    ])
      await r.query(
        `ALTER TABLE sale_payments DROP CONSTRAINT IF EXISTS ${name}`,
      );
    for (const [name, sql] of [
      ['ck_cash_payment', PAYMENT_CHANGE_CHECK],
      ['ck_direct_payment_method', PAYMENT_METHOD_CHECK],
      ['ck_card_payment', `COALESCE((${CARD_PAYMENT_CHECK}),false)`],
    ])
      await r.query(
        `ALTER TABLE sale_payments ADD CONSTRAINT ${name} CHECK (${sql})`,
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
        'Conserve los cobros de tarjeta; no se permite downgrade destructivo.',
      ),
    );
  }
}
