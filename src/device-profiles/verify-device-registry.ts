import { DataSource } from 'typeorm';
import { DeviceProfileRegistryService } from './device-profile-registry.service';
import { deviceProfileRuntimeCompatible } from './device-profile-runtime';

/** Ejecutar antes de abrir un destino restaurado. Nunca reabre ni repara contadores. */
export async function suspendAndVerifyDeviceRegistry(db: DataSource) {
  return db.transaction(async (m) => {
    const [s] = await m.query(
      'SELECT * FROM server_state WHERE singleton FOR UPDATE',
    );
    if (!s)
      throw Error('Falta server_state. Mantenga el destino fuera de servicio.');
    const [r] = await m.query(
      'SELECT * FROM device_registry_state WHERE singleton FOR UPDATE',
    );
    if (!r)
      throw Error('Falta el registro. Mantenga el destino fuera de servicio.');
    await m.query(
      "UPDATE device_registry_state SET status='unavailable' WHERE singleton",
    );
    const registry = new DeviceProfileRegistryService(db);
    const schema = await registry.schemaAvailable(m);
    const integrity = schema && (await registry.integrity(m, r.registry_id));
    const report = {
      registry_id: r.registry_id,
      directory_revision: String(r.directory_revision),
      status: 'unavailable',
      schema,
      integrity,
      unicode_compatible: deviceProfileRuntimeCompatible(),
      continuity_accredited: false,
    };
    await m.query(
      "INSERT INTO recovery_audit(action,details) VALUES('verify_device_registry',$1)",
      [report],
    );
    return report;
  });
}

async function main() {
  if (
    process.argv[2] !== '--suspend-and-verify' ||
    ['PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER'].some((k) => !process.env[k])
  )
    throw Error(
      'Indique --suspend-and-verify y PGHOST/PGPORT/PGDATABASE/PGUSER explícitos. No se carga .env.',
    );
  const db = await new DataSource({
    type: 'postgres',
    host: process.env.PGHOST,
    port: Number(process.env.PGPORT),
    database: process.env.PGDATABASE,
    username: process.env.PGUSER,
    password: process.env.PGPASSWORD,
    synchronize: false,
    migrationsRun: false,
  }).initialize();
  try {
    const report = await suspendAndVerifyDeviceRegistry(db);
    console.log(JSON.stringify(report));
    if (!report.schema || !report.integrity) process.exitCode = 1;
  } finally {
    await db.destroy();
  }
}
if (require.main === module)
  void main().catch(() => {
    console.error(
      'No se completó la verificación. Mantenga el destino fuera de servicio.',
    );
    process.exitCode = 1;
  });
