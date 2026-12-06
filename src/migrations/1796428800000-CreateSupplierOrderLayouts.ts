import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  BUSINESS_TABLES,
  SCHEMA_FINGERPRINT_SQL,
} from '../recovery/recovery-schema';

export class CreateSupplierOrderLayouts1796428800000 implements MigrationInterface {
  async up(r: QueryRunner): Promise<void> {
    if (!r.isTransactionActive)
      throw new Error('La migración requiere transacción.');
    if (await r.hasTable('server_state')) {
      const [state] = await r.query(
        'SELECT mode,active_recovery_id FROM server_state WHERE singleton FOR UPDATE',
      );
      if (state?.mode === 'recovering' || state?.active_recovery_id)
        throw new Error('Recuperación activa; conserve el esquema.');
    }
    await r.query(`CREATE TABLE supplier_order_layouts (
      id uuid PRIMARY KEY,supplier_id uuid NOT NULL REFERENCES suppliers(supplier_id) ON DELETE RESTRICT,
      active boolean NOT NULL DEFAULT true,version integer NOT NULL DEFAULT 1,
      created_event_id uuid,last_event_id uuid,last_server_sequence bigint,
      created_at_server timestamptz(3) NOT NULL DEFAULT now(),updated_at_server timestamptz(3) NOT NULL DEFAULT now(),
      CONSTRAINT ux_supplier_order_layout_supplier UNIQUE(supplier_id),
      CONSTRAINT ck_supplier_order_layout_identity CHECK(id=supplier_id),CONSTRAINT ck_supplier_order_layout_version CHECK(version>=1))`);
    await r.query(`CREATE TABLE supplier_order_layout_items (
      layout_id uuid NOT NULL REFERENCES supplier_order_layouts(id) ON DELETE CASCADE,
      variant_id uuid NOT NULL REFERENCES product_variants(variant_id) ON DELETE RESTRICT,
      position bigint NOT NULL,PRIMARY KEY(layout_id,variant_id),
      CONSTRAINT ux_supplier_order_layout_position UNIQUE(layout_id,position),
      CONSTRAINT ck_supplier_order_layout_position CHECK(position BETWEEN 0 AND 9007199254740991))`);
    await r.query(
      "COMMENT ON COLUMN supplier_order_layouts.supplier_id IS 'Proveedor propietario; coincide con id.'",
    );
    await r.query(
      "COMMENT ON COLUMN supplier_order_layout_items.position IS 'Posición visual dentro del proveedor; no identifica la variante.'",
    );
    if (await r.hasTable('server_state')) {
      for (const t of ['supplier_order_layouts', 'supplier_order_layout_items'])
        await r.query(
          `CREATE TRIGGER recovery_business_gate BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON ${t} FOR EACH STATEMENT EXECUTE FUNCTION recovery_business_gate()`,
        );
      const [fp] = await r.query(SCHEMA_FINGERPRINT_SQL, [BUSINESS_TABLES]);
      await r.query(
        'UPDATE server_state SET schema_fingerprint=$1,revision=revision+1 WHERE singleton',
        [fp.fingerprint],
      );
    }
  }
  down(): Promise<void> {
    return Promise.reject(
      new Error(
        'Conserve el historial y el orden compartido; no se permite retirar automáticamente las tablas.',
      ),
    );
  }
}
