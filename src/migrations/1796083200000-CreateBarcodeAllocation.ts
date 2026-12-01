import { BARCODE_HISTORY_CLAIMS_SQL } from '../barcodes/barcode-history-claims';
import { randomUUID } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  BUSINESS_TABLES,
  SCHEMA_FINGERPRINT_SQL,
} from '../recovery/recovery-schema';
/** Additive transition: duplicate legacy claims remain, new collisions are forbidden. */
export class CreateBarcodeAllocation1796083200000 implements MigrationInterface {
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
    await r.query('LOCK TABLE product_variants IN ACCESS EXCLUSIVE MODE');
    await r.query(
      `ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS barcode_source text NULL`,
    );
    await r.query(
      `UPDATE product_variants SET barcode_source='unknown' WHERE barcode IS NOT NULL AND barcode_source IS NULL`,
    );
    await r.query(
      `ALTER TABLE product_variants ADD CONSTRAINT ck_barcode_source CHECK ((barcode IS NULL AND barcode_source IS NULL) OR (barcode IS NOT NULL AND barcode_source IS NOT NULL AND barcode_source IN ('generated','scanned','manual','unknown')))`,
    );
    await r.query(
      `CREATE TABLE barcode_allocator(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),allocator_id uuid NOT NULL UNIQUE,frozen boolean NOT NULL DEFAULT false,next_value bigint NOT NULL CHECK(next_value BETWEEN 1 AND 10000000000000000))`,
    );
    await r.query(
      'INSERT INTO barcode_allocator(singleton,allocator_id,next_value) VALUES(true,$1,1)',
      [randomUUID()],
    );
    await r.query(
      `CREATE TABLE barcode_blocks(block_id uuid PRIMARY KEY,installation_id text NOT NULL,request_id uuid NOT NULL,kind text NOT NULL CHECK(kind IN ('single','block')),range_start bigint NOT NULL,range_end bigint NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(installation_id,request_id),EXCLUDE USING gist (int8range(range_start,range_end,'[]') WITH &&),CHECK(range_start BETWEEN 1 AND 9999999999999999 AND range_end BETWEEN range_start AND 9999999999999999),CHECK((kind='single' AND range_end=range_start) OR (kind='block' AND range_end=range_start+999)))`,
    );
    await r.query(
      `CREATE TABLE barcode_issues(barcode text PRIMARY KEY,block_id uuid NULL REFERENCES barcode_blocks(block_id) ON DELETE RESTRICT,emitted boolean NOT NULL DEFAULT true,first_variant_id uuid NULL,CHECK(barcode ~ '^2900000000000000[0-9]{16}$'))`,
    );
    // Claims deliberately have no FK: deleting a projection never releases a number.
    await r.query(
      `CREATE TABLE barcode_claims(barcode text NOT NULL,variant_id uuid NOT NULL,PRIMARY KEY(barcode,variant_id))`,
    );
    await r.query(
      `INSERT INTO barcode_claims SELECT barcode,variant_id FROM product_variants WHERE barcode IS NOT NULL`,
    );
    if (await r.hasTable('events')) await r.query(BARCODE_HISTORY_CLAIMS_SQL);
    await r.query(`CREATE FUNCTION protect_variant_barcode() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.barcode IS NULL THEN RETURN NEW; END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('barcode-space',0));
      IF NOT EXISTS(SELECT 1 FROM barcode_claims WHERE barcode=NEW.barcode AND variant_id=NEW.variant_id)
        AND EXISTS(SELECT 1 FROM barcode_claims WHERE barcode=NEW.barcode) THEN
        RAISE EXCEPTION 'Código ocupado o retirado' USING ERRCODE='23505';
      END IF;
      IF NEW.barcode_source='generated' THEN
        IF NOT EXISTS(SELECT 1 FROM barcode_issues WHERE barcode=NEW.barcode AND emitted AND (first_variant_id IS NULL OR first_variant_id=NEW.variant_id)) THEN
          RAISE EXCEPTION 'Código generado sin emisión acreditada' USING ERRCODE='23514';
        END IF;
        UPDATE barcode_issues SET first_variant_id=NEW.variant_id WHERE barcode=NEW.barcode AND first_variant_id IS NULL;
      ELSIF EXISTS(SELECT 1 FROM barcode_issues WHERE barcode=NEW.barcode AND emitted) THEN
        RAISE EXCEPTION 'Conserve origen generado' USING ERRCODE='23514';
      ELSIF NEW.barcode ~ '^290[01][0-9]{28}$' AND NOT EXISTS(SELECT 1 FROM barcode_claims WHERE barcode=NEW.barcode AND variant_id=NEW.variant_id) THEN
        RAISE EXCEPTION 'Espacio interno reservado' USING ERRCODE='23514';
      END IF;
      INSERT INTO barcode_claims VALUES(NEW.barcode,NEW.variant_id) ON CONFLICT DO NOTHING;
      RETURN NEW;
    END $$`);
    await r.query(
      `CREATE TRIGGER protect_variant_barcode BEFORE INSERT OR UPDATE OF barcode,barcode_source ON product_variants FOR EACH ROW EXECUTE FUNCTION protect_variant_barcode()`,
    );
    for (const [table, comment] of Object.entries({
      barcode_allocator:
        'Asignador global permanente; comparte numeración individual y bloques.',
      barcode_blocks:
        'Reservas idempotentes exclusivas por instalación; nunca se reasignan.',
      barcode_issues:
        'Identidad de emisión independiente de la asignación; primera variante inmutable.',
      barcode_claims:
        'Ocupación histórica; admite duplicados anteriores sin permitir nuevas colisiones.',
    })) {
      await r.query(`COMMENT ON TABLE ${table} IS '${comment}'`);
    }
    await r.query(
      `COMMENT ON COLUMN product_variants.barcode_source IS 'generated, scanned, manual, unknown; null sin código. Legados unknown.'`,
    );
    // Existing catalog writers need allocator access under the restricted runtime
    // role. Mirror only SELECT/INSERT/UPDATE; never grant PUBLIC or deletion.
    const writers = (await r.query(
      `SELECT grantee FROM information_schema.table_privileges WHERE table_schema=current_schema() AND table_name='product_variants' AND privilege_type IN ('SELECT','INSERT','UPDATE') AND grantee NOT IN ('PUBLIC',current_user) GROUP BY grantee HAVING count(DISTINCT privilege_type)=3`,
    )) as { grantee: string }[];
    for (const writer of writers) {
      const role = '"' + writer.grantee.replaceAll('"', '""') + '"';
      await r.query(
        `GRANT SELECT,INSERT,UPDATE ON barcode_allocator,barcode_blocks,barcode_issues,barcode_claims TO ${role}`,
      );
    }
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
        'No se retiran reservas ni procedencia; restaure código compatible.',
      ),
    );
  }
}
