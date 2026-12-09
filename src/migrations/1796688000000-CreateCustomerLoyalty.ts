import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  BUSINESS_TABLES,
  SCHEMA_FINGERPRINT_SQL,
} from '../recovery/recovery-schema';
/** Additive, transaction-only migration; never applied by documentation tooling. */
export class CreateCustomerLoyalty1796688000000 implements MigrationInterface {
  async up(r: QueryRunner): Promise<void> {
    if (!r.isTransactionActive)
      throw new Error('La migración requiere transacción.');
    if (await r.hasTable('server_state')) {
      const [state] = (await r.query(
        'SELECT mode,active_recovery_id FROM server_state WHERE singleton FOR UPDATE',
      )) as { mode: string; active_recovery_id: string | null }[];
      if (state?.mode === 'recovering' || state?.active_recovery_id)
        throw new Error('Recuperación activa; conserve el esquema.');
    }
    await r.query(
      `CREATE TABLE customer_card_assignments(id uuid PRIMARY KEY,active boolean NOT NULL DEFAULT true,version integer NOT NULL DEFAULT 1,created_event_id uuid,last_event_id uuid,last_server_sequence bigint,created_at_server timestamptz(3) NOT NULL DEFAULT now(),updated_at_server timestamptz(3) NOT NULL DEFAULT now(),card_id uuid NOT NULL UNIQUE REFERENCES customer_cards(id) ON DELETE RESTRICT,cliente_id uuid NOT NULL REFERENCES clientes(cliente_id) ON DELETE RESTRICT,CONSTRAINT ck_customer_card_assignment_identity CHECK(id=card_id),CONSTRAINT ck_customer_card_assignment_version CHECK(version=1))`,
    );
    await r.query(
      `CREATE TABLE loyalty_movements(id uuid PRIMARY KEY,active boolean NOT NULL DEFAULT true,version integer NOT NULL DEFAULT 1,created_event_id uuid,last_event_id uuid,last_server_sequence bigint,created_at_server timestamptz(3) NOT NULL DEFAULT now(),updated_at_server timestamptz(3) NOT NULL DEFAULT now(),sale_id uuid NOT NULL REFERENCES sales(sale_id) ON DELETE RESTRICT,cliente_id uuid NOT NULL REFERENCES clientes(cliente_id) ON DELETE RESTRICT,kind text NOT NULL,points_atoms numeric NOT NULL CHECK(points_atoms=trunc(points_atoms)),state text NOT NULL,partial_cost boolean NOT NULL,occurred_at_ms bigint NOT NULL,CONSTRAINT ck_loyalty_kind CHECK(kind IN ('earn','reverse')),CONSTRAINT ck_loyalty_state CHECK(state IN ('available','credit_pending','card_conflict','program_conflict')),CONSTRAINT ck_loyalty_version CHECK(version=1))`,
    );
    await r.query(
      'CREATE INDEX ix_loyalty_customer ON loyalty_movements(cliente_id,occurred_at_ms,id)',
    );
    if (await r.hasTable('server_state')) {
      for (const t of ['customer_card_assignments', 'loyalty_movements'])
        await r.query(
          `CREATE TRIGGER recovery_business_gate BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON ${t} FOR EACH STATEMENT EXECUTE FUNCTION recovery_business_gate()`,
        );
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
        'Conserve asignaciones y movimientos de puntos; retirada automática no permitida.',
      ),
    );
  }
}
