import { execFile } from 'node:child_process';
import { open } from 'node:fs/promises';
import { promisify } from 'node:util';
import { DataSource } from 'typeorm';
import { DeviceProfileRegistryService } from './device-profile-registry.service';

/** pg_dump completo y manifiesto leen el mismo snapshot. No acredita continuidad tras el corte. */
export async function backupDeviceRegistry(
  db: DataSource,
  path: string,
  pgDump = 'pg_dump',
) {
  const dump = await open(path, 'wx', 0o600);
  await dump.close();
  const manifest = await open(path + '.json', 'wx', 0o600);
  try {
    return await db.transaction('REPEATABLE READ', async (m) => {
      await m.query('SET TRANSACTION READ ONLY');
      const registry = new DeviceProfileRegistryService(db);
      if (!(await registry.schemaAvailable(m)))
        throw Error('Esquema de nombres incompatible.');
      const [r] = await m.query(
        'SELECT * FROM device_registry_state WHERE singleton',
      );
      if (!r || !(await registry.integrity(m, r.registry_id)))
        throw Error('Ledger de nombres inconsistente.');
      const [cut] = await m.query(
        'SELECT pg_export_snapshot() AS snapshot,pg_current_wal_lsn()::text AS wal_lsn,transaction_timestamp() AS created_at',
      );
      const tables = await m.query(
        "SELECT schemaname||'.'||tablename AS name FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') AND schemaname !~ '^pg_toast' ORDER BY 1",
      );
      const options = db.options as any;
      const env = {
        ...process.env,
        ...(options.password ? { PGPASSWORD: options.password } : {}),
      };
      await promisify(execFile)(
        pgDump,
        [
          '--host=' + options.host,
          '--port=' + options.port,
          '--username=' + options.username,
          '--dbname=' + options.database,
          '--format=custom',
          '--snapshot=' + cut.snapshot,
          '--file=' + path,
        ],
        { env },
      );
      const report = {
        format: 'pos-device-registry-backup/1',
        registry_id: r.registry_id,
        directory_revision: String(r.directory_revision),
        created_at: new Date(cut.created_at).toISOString(),
        wal_lsn: cut.wal_lsn,
        snapshot: cut.snapshot,
        tables: tables.map((t) => t.name),
        continuity_accredited: false,
      };
      await manifest.writeFile(JSON.stringify(report, null, 2) + '\n');
      await manifest.sync();
      return report;
    });
  } finally {
    await manifest.close();
  }
}

async function main() {
  if (
    process.argv[2] !== '--output' ||
    !process.argv[3] ||
    ['PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER'].some((k) => !process.env[k])
  )
    throw Error('Indique --output /ruta/nueva.dump y conexión PG* explícita.');
  const db = await new DataSource({
    type: 'postgres',
    host: process.env.PGHOST,
    port: Number(process.env.PGPORT),
    username: process.env.PGUSER,
    database: process.env.PGDATABASE,
    password: process.env.PGPASSWORD,
    synchronize: false,
    migrationsRun: false,
  }).initialize();
  try {
    console.log(
      JSON.stringify(
        await backupDeviceRegistry(
          db,
          process.argv[3],
          process.env.POS_PG_DUMP,
        ),
      ),
    );
  } finally {
    await db.destroy();
  }
}
if (require.main === module)
  void main().catch(() => {
    console.error(
      'Respaldo incompleto. Conserve el diagnóstico y use otra ruta nueva.',
    );
    process.exitCode = 1;
  });
