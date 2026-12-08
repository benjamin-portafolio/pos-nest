import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  BUSINESS_TABLES,
  SCHEMA_FINGERPRINT_SQL,
} from '../recovery/recovery-schema';
export class CreateCustomerCards1796601600000 implements MigrationInterface {
  async up(r: QueryRunner): Promise<void> {
    if (!r.isTransactionActive)
      throw new Error('La migración requiere transacción.');
    if (await r.hasTable('server_state')) {
      const states: unknown = await r.query(
        'SELECT mode,active_recovery_id FROM server_state WHERE singleton FOR UPDATE',
      );
      const [s] = states as {
        mode: string;
        active_recovery_id: string | null;
      }[];
      if (s?.mode === 'recovering' || s?.active_recovery_id)
        throw new Error('Recuperación activa; conserve el esquema.');
    }
    await r.query(
      `CREATE TABLE loyalty_programs(id uuid PRIMARY KEY,active boolean NOT NULL DEFAULT true,version integer NOT NULL DEFAULT 1,created_event_id uuid,last_event_id uuid,last_server_sequence bigint,created_at_server timestamptz(3) NOT NULL DEFAULT now(),updated_at_server timestamptz(3) NOT NULL DEFAULT now(),program_json text,CONSTRAINT ck_loyalty_program_identity CHECK(id='00000000-0000-4000-8000-000000000001'::uuid),CONSTRAINT ck_loyalty_program_version CHECK(version>=1))`,
    );
    await r.query(
      `CREATE TABLE customer_card_batches(id uuid PRIMARY KEY,active boolean NOT NULL DEFAULT true,version integer NOT NULL DEFAULT 1,created_event_id uuid,last_event_id uuid,last_server_sequence bigint,created_at_server timestamptz(3) NOT NULL DEFAULT now(),updated_at_server timestamptz(3) NOT NULL DEFAULT now(),intent_id uuid NOT NULL UNIQUE,snapshot_json text NOT NULL,occurred_at_ms bigint NOT NULL,device_id text NOT NULL,card_count integer NOT NULL,CONSTRAINT ck_customer_card_intent CHECK(id=intent_id),CONSTRAINT ck_customer_card_batch_count CHECK(card_count BETWEEN 1 AND 200),CONSTRAINT ck_customer_card_batch_version CHECK(version=1))`,
    );
    await r.query(
      `CREATE TABLE customer_cards(id uuid PRIMARY KEY,active boolean NOT NULL DEFAULT true,version integer NOT NULL DEFAULT 1,created_event_id uuid,last_event_id uuid,last_server_sequence bigint,created_at_server timestamptz(3) NOT NULL DEFAULT now(),updated_at_server timestamptz(3) NOT NULL DEFAULT now(),batch_id uuid NOT NULL REFERENCES customer_card_batches(id) ON DELETE RESTRICT,code text NOT NULL UNIQUE,position integer NOT NULL,UNIQUE(batch_id,position),CONSTRAINT ck_customer_card_code CHECK(code ~ '^TC[0-9]{24}$'),CONSTRAINT ck_customer_card_position CHECK(position BETWEEN 0 AND 199),CONSTRAINT ck_customer_card_version CHECK(version=1))`,
    );
    if (await r.hasTable('server_state')) {
      for (const t of [
        'loyalty_programs',
        'customer_card_batches',
        'customer_cards',
      ])
        await r.query(
          `CREATE TRIGGER recovery_business_gate BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON ${t} FOR EACH STATEMENT EXECUTE FUNCTION recovery_business_gate()`,
        );
      const fingerprints: unknown = await r.query(SCHEMA_FINGERPRINT_SQL, [
        BUSINESS_TABLES,
      ]);
      const [fp] = fingerprints as { fingerprint: string }[];
      await r.query(
        'UPDATE server_state SET schema_fingerprint=$1,revision=revision+1 WHERE singleton',
        [fp.fingerprint],
      );
    }
  }
  down(): Promise<void> {
    return Promise.reject(
      new Error(
        'Conserve el historial y los códigos emitidos; retirada automática no permitida.',
      ),
    );
  }
}
