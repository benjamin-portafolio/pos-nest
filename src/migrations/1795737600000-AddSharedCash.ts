import {
  BUSINESS_TABLES,
  SCHEMA_FINGERPRINT_SQL,
} from '../recovery/recovery-schema';
import { MigrationInterface, QueryRunner } from 'typeorm';
export class AddSharedCash1795737600000 implements MigrationInterface {
  async up(r: QueryRunner): Promise<void> {
    await r.query(
      'ALTER TABLE cash_sessions ADD COLUMN IF NOT EXISTS shared_state jsonb NULL',
    );
    await r.query(
      "COMMENT ON COLUMN cash_sessions.shared_state IS 'Caja compartida: participantes, fines, conteos provisionales y cierre excepcional; null para caja individual'",
    );
    // The recovery schema fingerprint must change with the physical schema.
    if (await r.hasTable('server_state')) {
      const [row] = await r.query(SCHEMA_FINGERPRINT_SQL, [BUSINESS_TABLES]);
      await r.query(
        'UPDATE server_state SET schema_fingerprint=$1, revision=revision+1 WHERE singleton',
        [row.fingerprint],
      );
    }
  }
  async down(r: QueryRunner): Promise<void> {
    const [row] = await r.query(
      'SELECT count(*)::int AS n FROM cash_sessions WHERE shared_state IS NOT NULL',
    );
    if (row.n)
      throw new Error('No se puede eliminar historial de caja compartida.');
    await r.query('ALTER TABLE cash_sessions DROP COLUMN shared_state');
    if(await r.hasTable('server_state')) {
      const [fingerprint]=await r.query(SCHEMA_FINGERPRINT_SQL,[BUSINESS_TABLES]);
      await r.query('UPDATE server_state SET schema_fingerprint=$1,revision=revision+1 WHERE singleton',[fingerprint.fingerprint]);
    }
  }
}
