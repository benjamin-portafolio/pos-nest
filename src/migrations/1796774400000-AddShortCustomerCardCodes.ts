import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  BUSINESS_TABLES,
  SCHEMA_FINGERPRINT_SQL,
} from '../recovery/recovery-schema';

/** Amplía el formato admitido; nunca reescribe tarjetas ni asociaciones. */
export class AddShortCustomerCardCodes1796774400000 implements MigrationInterface {
  async up(r: QueryRunner): Promise<void> {
    if (!r.isTransactionActive)
      throw new Error('La migración requiere transacción.');
    const hasState = await r.hasTable('server_state');
    if (hasState) {
      const [state] = (await r.query(
        'SELECT mode,active_recovery_id FROM server_state WHERE singleton FOR UPDATE',
      )) as { mode: string; active_recovery_id: string | null }[];
      if (state?.mode === 'recovering' || state?.active_recovery_id)
        throw new Error('Recuperación activa; conserve el esquema.');
    }
    await r.query('LOCK TABLE customer_cards IN ACCESS EXCLUSIVE MODE');
    const rows = (await r.query(
      `SELECT pg_get_constraintdef(oid) definition FROM pg_constraint
       WHERE conrelid='customer_cards'::regclass
         AND conname='ck_customer_card_code' AND contype='c' AND convalidated`,
    )) as { definition: string }[];
    if (
      rows.length !== 1 ||
      rows[0].definition !== "CHECK ((code ~ '^TC[0-9]{24}$'::text))"
    )
      throw new Error('Contrato de tarjetas previo no reconocido.');
    await r.query(
      `ALTER TABLE customer_cards DROP CONSTRAINT ck_customer_card_code,
       ADD CONSTRAINT ck_customer_card_code
       CHECK(code ~ '^TC([0-9]{12}|[0-9]{24})$')`,
    );
    await r.query(
      `COMMENT ON COLUMN customer_cards.code IS 'Código TC y 12 dígitos aleatorios (24 en tarjetas anteriores), independiente de productos.'`,
    );
    if (hasState) {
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
        'Conserve tarjetas cortas e históricas; retirada no permitida.',
      ),
    );
  }
}
