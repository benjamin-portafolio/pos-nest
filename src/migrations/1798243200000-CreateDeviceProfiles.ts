import { randomUUID } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  DEVICE_PROFILE_DDL,
  DEVICE_PROFILE_TABLES,
  DEVICE_PROFILE_FINGERPRINT_SQL,
} from '../device-profiles/device-profile-schema';

/** Solo ejecución explícita. Sin backfill ni reservas para IDs históricos. */
export class CreateDeviceProfiles1798243200000 implements MigrationInterface {
  async up(r: QueryRunner): Promise<void> {
    if (!r.isTransactionActive)
      throw new Error('La migración requiere transacción.');
    const [s] = await r.query(
      'SELECT * FROM server_state WHERE singleton FOR UPDATE',
    );
    if (!s || s.mode === 'recovering' || s.active_recovery_id)
      throw new Error('Recuperación activa o estado ausente.');
    for (const table of DEVICE_PROFILE_TABLES) {
      if (await r.hasTable(table))
        throw new Error('Esquema de perfiles existente o parcial: ' + table);
    }
    for (const ddl of DEVICE_PROFILE_DDL) await r.query(ddl);
    await r.query(
      "INSERT INTO device_registry_state(registry_id,status) VALUES($1,'unavailable')",
      [randomUUID()],
    );
    const [f] = await r.query(DEVICE_PROFILE_FINGERPRINT_SQL, [
      DEVICE_PROFILE_TABLES,
    ]);
    await r.query(
      "INSERT INTO recovery_audit(action,details) VALUES('device_profiles_schema',$1)",
      [
        {
          migration: 'CreateDeviceProfiles1798243200000',
          fingerprint: f.fingerprint,
        },
      ],
    );
    await r.query(
      'UPDATE server_state SET revision=revision+1 WHERE singleton',
    );
  }

  async down(r: QueryRunner): Promise<void> {
    if (!r.isTransactionActive)
      throw new Error('La reversión requiere transacción.');
    const [state] = await r.query(
      'SELECT * FROM server_state WHERE singleton FOR UPDATE',
    );
    if (!state || state.mode === 'recovering' || state.active_recovery_id)
      throw new Error('Recuperación activa o estado ausente.');
    await r.query('LOCK TABLE device_registry_state IN ACCESS EXCLUSIVE MODE');
    const [s] = await r.query(
      'SELECT * FROM device_registry_state WHERE singleton',
    );
    if (!s || s.status !== 'unavailable' || s.directory_revision !== '0')
      throw new Error('Solo se revierte un ensayo vacío y nunca inicializado.');
    const [used] = await r.query(
      "SELECT 1 FROM recovery_audit WHERE action='initialize_device_registry' LIMIT 1",
    );
    if (used) throw new Error('Conserve el registro inicializado.');
    for (const table of DEVICE_PROFILE_TABLES.slice(1)) {
      const [row] = await r.query(`SELECT 1 FROM ${table} LIMIT 1`);
      if (row)
        throw new Error('Conserve perfiles, contadores, adopciones y recibos.');
    }
    for (const table of [...DEVICE_PROFILE_TABLES].reverse())
      await r.query(`DROP TABLE ${table}`);
    await r.query(
      "DELETE FROM recovery_audit WHERE action='device_profiles_schema'",
    );
  }
}
