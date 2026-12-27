import { backupDeviceRegistry } from './backup-device-registry';
import * as runtime from './device-profile-runtime';
import 'reflect-metadata';
import { CreateBarcodeAllocation1796083200000 } from '../migrations/1796083200000-CreateBarcodeAllocation';
import { AddBarcodeGenerationDate1796169600000 } from '../migrations/1796169600000-AddBarcodeGenerationDate';
import { AddCompactBarcodes1796256000000 } from '../migrations/1796256000000-AddCompactBarcodes';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, ChildProcess, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, rmSync } from 'node:fs';
import { DataSource } from 'typeorm';
import { suspendAndVerifyDeviceRegistry } from './verify-device-registry';
import { CreateRecoveryProtocol1794096000000 } from '../migrations/1794096000000-CreateRecoveryProtocol';
import { CreateRecoveryDataset1794182400000 } from '../migrations/1794182400000-CreateRecoveryDataset';
import { CreateConnectionAttempts1794355200000 } from '../migrations/1794355200000-CreateConnectionAttempts';
import { AddCurrentBootstrap1796947200000 } from '../migrations/1796947200000-AddCurrentBootstrap';
import { CreateDeviceProfiles1798243200000 } from '../migrations/1798243200000-CreateDeviceProfiles';
import { sha256 } from '../recovery/recovery-contract';
import { BUSINESS_TABLES, TECHNICAL_TABLES } from '../recovery/recovery-schema';
import { DeviceProfileRegistryService } from './device-profile-registry.service';
import { RecoveryEligibilityService } from '../recovery/recovery-eligibility.service';
import { canonicalModel } from './dto/validation';

const integration =
  process.env.RUN_DEVICE_PROFILES_POSTGRES === '1' ? describe : describe.skip;
integration('S2 nombres: PostgreSQL aislado y dos procesos HTTP reales', () => {
  let db: DataSource,
    first: { child: ChildProcess; url: string },
    second: typeof first;
  const children: ChildProcess[] = [];
  const secret = randomBytes(32).toString('hex'),
    admin = randomBytes(32).toString('hex');
  let scope: any, state: any, originalEvent: any, originalBinding: any;
  const device = 'device_' + randomUUID(),
    history = randomUUID();
  const metadata = {
    platform: 'android',
    manufacturer: 'Samsung',
    model_code: 'SM-X110',
    model_label: 'Galaxy Tab A9',
  };
  const migration = new CreateDeviceProfiles1798243200000();
  async function tx(fn: (q: any) => Promise<any>, rollback = false) {
    const q = db.createQueryRunner();
    await q.connect();
    await q.startTransaction();
    try {
      const result = await fn(q);
      if (rollback) await q.rollbackTransaction();
      else await q.commitTransaction();
      return result;
    } catch (e) {
      await q.rollbackTransaction();
      throw e;
    } finally {
      await q.release();
    }
  }
  async function server() {
    const child = spawn(
      process.execPath,
      ['-r', 'ts-node/register', 'test/support/device-profiles-server.ts'],
      {
        env: {
          ...process.env,
          POS_BARCODE_FENCE_FILE:
            '/tmp/pos-device-names-s2-20261226/fence.json',
          POS_IGNORE_ENV_FILE: '1',
          DATABASE_HOST: '127.0.0.1',
          DATABASE_PORT: '55497',
          DATABASE_NAME: 'pos_device_names_s2',
          DATABASE_USER: 'device_names_runtime',
          DATABASE_PASSWORD: 'isolated_fixture',
          POS_RECOVERY_ADMIN_PASSWORD_HASH: undefined,
          POS_RECOVERY_ADMIN_TOKEN_SHA256: sha256(admin),
          NODE_ENV: 'test',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    children.push(child);
    return new Promise<{ child: ChildProcess; url: string }>(
      (resolve, reject) => {
        let logs = '';
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(Error(logs));
        }, 20000);
        child.stdout!.on('data', (data) => {
          logs += data;
          const m = /DEVICE_PROFILES_READY (http:\/\/\S+)/.exec(logs);
          if (m) {
            clearTimeout(timer);
            resolve({ child, url: m[1] });
          }
        });
        child.stderr!.on('data', (data) => (logs += data));
        child.once('exit', (code) => {
          clearTimeout(timer);
          reject(Error('Server ' + code + ' ' + logs));
        });
      },
    );
  }
  async function stop(child: ChildProcess) {
    if (child.exitCode !== null || child.signalCode) return;
    const end = once(child, 'exit');
    child.kill('SIGTERM');
    await end;
  }
  const headers = (d = device, t = secret) => ({
    'X-POS-Protocol': '2',
    'X-POS-Server': scope.server_instance_id,
    'X-POS-Generation': scope.generation_id,
    'X-POS-Device': d,
    Authorization: 'Bearer ' + t,
    'Content-Type': 'application/json',
  });
  async function call(
    path: string,
    method = 'GET',
    body?: any,
    h = headers(),
    url = first.url,
  ) {
    const r = await fetch(url + path, {
      method,
      headers: h,
      body:
        body === undefined
          ? undefined
          : typeof body === 'string'
            ? body
            : JSON.stringify(body),
    });
    return {
      status: r.status,
      body: (await r.json()) as any,
      cache: r.headers.get('cache-control'),
    };
  }
  const register = (more: any = {}) => ({
    contract_version: 1,
    request_id: randomUUID(),
    local_revision: '1',
    scope,
    metadata,
    ...more,
  });
  const edit = (name: string | null, revision = '1') => ({
    contract_version: 1,
    request_id: randomUUID(),
    local_revision: '2',
    scope,
    expected_profile_revision: revision,
    custom_name: name,
  });
  async function binding(d: string, t = secret) {
    await db.query(
      `INSERT INTO sync_bindings(token_hash,server_instance_id,generation_id,dataset_id,device_id,bootstrap_digest,baseline_high_watermark,expires_at) VALUES($1,$2,$3,$4,$5,$6,0,now()+interval '1 day')`,
      [
        sha256(t),
        scope.server_instance_id,
        scope.generation_id,
        state.dataset_id,
        d,
        'a'.repeat(64),
      ],
    );
  }
  async function adminAction(action: string, extra: any = {}) {
    const [s] = await db.query('SELECT revision FROM server_state');
    return call(
      '/recovery-admin/device-profiles/actions',
      'POST',
      {
        action,
        expected_revision: s.revision,
        registry_id: scope.registry_id,
        actor: 'Administrador de ensayo',
        reason: 'Verificación supervisada del equipo real de prueba',
        ...extra,
      },
      { ...headers(), 'X-POS-Protocol': '1', Authorization: 'Bearer ' + admin },
    );
  }
  beforeAll(async () => {
    db = await new DataSource({
      type: 'postgres',
      host: '127.0.0.1',
      port: 55497,
      username: 'postgres',
      database: 'pos_device_names_s2',
      entities: [__dirname + '/../entities/*.entity.ts'],
      synchronize: false,
      migrationsRun: false,
    }).initialize();
    const [identity] = await db.query(
      "SELECT current_database() AS database,inet_server_port() AS port,current_setting('data_directory') AS directory",
    );
    expect(identity).toEqual({
      database: 'pos_device_names_s2',
      port: 55497,
      directory: '/tmp/pos-device-names-s2-20261226',
    });
    await db.query('DROP SCHEMA public CASCADE');
    await db.query('CREATE SCHEMA public');
    await db.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
    await db.synchronize();
    rmSync('/tmp/pos-device-names-s2-20261226/fence.json', { force: true });
    await db.query(
      'ALTER TABLE product_variants DROP COLUMN barcode_generated_at_ms',
    );
    await tx(async (q) => {
      await new CreateRecoveryProtocol1794096000000().up(q);
      await new CreateRecoveryDataset1794182400000().up(q);
      await new CreateConnectionAttempts1794355200000().up(q);
      await new AddCurrentBootstrap1796947200000().up(q);
      await q.query(
        'ALTER TABLE product_variants DROP CONSTRAINT IF EXISTS ck_barcode_source',
      );
      await new CreateBarcodeAllocation1796083200000().up(q);
      await new AddBarcodeGenerationDate1796169600000().up(q);
      await new AddCompactBarcodes1796256000000().up(q);
    });
    [state] = await db.query('SELECT * FROM server_state');
    // Existing synthetic history/binding is captured BEFORE names migration.
    await db.query(
      "INSERT INTO events(event_id,aggregate_type,aggregate_id,event_type,device_id,user_id,created_at_local,payload,sync_status) VALUES($1,'product',$2,'historical_fixture','historical-id','operator',now(),'{}','rejected')",
      [history, randomUUID()],
    );
    scope = {
      registry_id: '',
      server_instance_id: state.server_instance_id,
      generation_id: state.generation_id,
    };
    state.dataset_id = randomUUID();
    await binding('historical-id', randomBytes(32).toString('hex'));
    [originalEvent] = await db.query('SELECT * FROM events WHERE event_id=$1', [
      history,
    ]);
    [originalBinding] = await db.query(
      "SELECT * FROM sync_bindings WHERE device_id='historical-id'",
    );
    await tx((q) => migration.up(q));
    const [r] = await db.query('SELECT * FROM device_registry_state');
    expect(r.status).toBe('unavailable');
    expect(r.directory_revision).toBe('0');
    scope.registry_id = r.registry_id;
    await db.query(
      "DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='device_names_runtime') THEN CREATE ROLE device_names_runtime LOGIN PASSWORD 'isolated_fixture' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; END IF; END $$",
    );
    await db.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
    await db.query('GRANT USAGE ON SCHEMA public TO device_names_runtime');
    await db.query(
      'GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO device_names_runtime',
    );
    await db.query(
      'GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO device_names_runtime',
    );
    first = await server();
    second = await server();
  }, 60000);
  beforeEach(async () => {
    await db.query('DELETE FROM device_profile_requests');
    await db.query('DELETE FROM device_profile_adoptions');
    await db.query('DELETE FROM device_profiles');
    await db.query('DELETE FROM device_model_counters');
    await db.query(
      "DELETE FROM recovery_audit WHERE action<>'device_profiles_schema'",
    );
    await db.query(
      "UPDATE device_registry_state SET status='ready',directory_revision=0",
    );
    await db.query(
      "UPDATE server_state SET mode='active',active_recovery_id=null,recovery_enabled=false,dataset_id=$1,generation_id=$2",
      [state.dataset_id, scope.generation_id],
    );
    await db.query(
      "DELETE FROM sync_bindings WHERE device_id<>'historical-id'",
    );
    await binding(device);
  });
  afterAll(async () => {
    await Promise.all(children.map(stop));
    if (db?.isInitialized) await db.destroy();
  }, 30000);

  it('D29 migración aditiva conserva eventos, IDs, secuencias y binding histórico; cero backfill', async () => {
    expect(
      (await db.query('SELECT * FROM events WHERE event_id=$1', [history]))[0],
    ).toEqual(originalEvent);
    expect(
      (
        await db.query(
          "SELECT * FROM sync_bindings WHERE device_id='historical-id'",
        )
      )[0],
    ).toEqual(originalBinding);
    expect(
      (await db.query('SELECT count(*)::int AS n FROM device_profiles'))[0].n,
    ).toBe(0);
    await expect(tx((q) => migration.up(q))).rejects.toThrow(
      'existente o parcial',
    );
    await expect(tx((q) => migration.down(q))).rejects.toThrow('vacío');
    expect(
      (await db.query('SELECT registry_id FROM device_registry_state'))[0]
        .registry_id,
    ).toBe(scope.registry_id);
  });
  it('D29 rechaza esquema parcial, recuperación y migración sin transacción; down solo ensayo vacío', async () => {
    await expect(migration.up(db.createQueryRunner())).rejects.toThrow(
      'transacción',
    );
    await tx(async (q) => {
      await q.query("UPDATE server_state SET mode='recovering'");
      await expect(migration.up(q)).rejects.toThrow('Recuperación activa');
      await expect(migration.down(q)).rejects.toThrow('Recuperación activa');
    }, true);
    await tx(async (q) => {
      await q.query("UPDATE device_registry_state SET status='unavailable'");
      await migration.down(q);
      await q.query('CREATE TABLE device_profiles(partial boolean)');
      await expect(migration.up(q)).rejects.toThrow('parcial');
    }, true);
  });
  it('D05 GET propio 404 y directorio vacío no reservan; Cache-Control no-store', async () => {
    const self = await call('/sync/devices/self');
    expect(self.status).toBe(404);
    expect(self.body.code).toBe('profile_not_found');
    expect(self.cache).toBe('no-store');
    expect((await call('/sync/devices')).body).toMatchObject({
      directory_revision: '0',
      items: [],
      next_cursor: null,
    });
    expect(
      (
        await db.query('SELECT count(*)::int AS n FROM device_model_counters')
      )[0].n,
    ).toBe(0);
  });
  it('D07 mismo request/ID en dos procesos: un perfil, una reserva y ACK idéntico', async () => {
    const body = register();
    const replies = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        call(
          '/sync/devices/self/register',
          'POST',
          body,
          headers(),
          i % 2 ? first.url : second.url,
        ),
      ),
    );
    expect(replies.every((r) => r.status === 200)).toBe(true);
    for (const r of replies) expect(r.body).toEqual(replies[0].body);
    expect(replies[0].body.profile.model_sequence).toBe('1');
    expect(
      (
        await call('/sync/devices/self/register', 'POST', {
          ...body,
          metadata: { ...metadata, model_label: ' Galaxy Tab A9 ' },
        })
      ).body,
    ).toEqual(replies[0].body);

    expect(
      (
        await db.query('SELECT count(*)::int AS n FROM device_profile_requests')
      )[0].n,
    ).toBe(1);
    const repeated = await Promise.all(
      Array.from({ length: 8 }, () =>
        call(
          '/sync/devices/self/register',
          'POST',
          register({ metadata: { ...metadata, model_code: 'CHANGED' } }),
        ),
      ),
    );
    expect(
      repeated.every(
        (r) => r.body.profile.model_key === replies[0].body.profile.model_key,
      ),
    ).toBe(true);
    expect(
      (
        await db.query('SELECT directory_revision FROM device_registry_state')
      )[0].directory_revision,
    ).toBe('1');
  });
  it('D05/D06 primer contador concurrente con IDs distintos: 1..16 sin huecos confirmados', async () => {
    const ids = Array.from({ length: 16 }, () => ({
      id: randomUUID(),
      token: randomBytes(32).toString('hex'),
    }));
    for (const d of ids) await binding(d.id, d.token);
    const replies = await Promise.all(
      ids.map((d, i) =>
        call(
          '/sync/devices/self/register',
          'POST',
          register(),
          headers(d.id, d.token),
          i % 2 ? first.url : second.url,
        ),
      ),
    );
    expect(replies.map((r) => r.status)).toEqual(ids.map(() => 200));
    expect(
      replies
        .map((r) => Number(r.body.profile.model_sequence))
        .sort((a, b) => a - b),
    ).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    expect(
      (await db.query('SELECT last_assigned FROM device_model_counters'))[0]
        .last_assigned,
    ).toBe('16');
  });
  it('D09 modelos distintos, plataforma y fallback forman series independientes', async () => {
    const variants = [
      metadata,
      { ...metadata, model_code: 'SMX110' },
      { ...metadata, manufacturer: null },
      { ...metadata, platform: 'ios' },
      { ...metadata, model_code: null, model_label: 'Ignored' },
    ];
    for (const m of variants) {
      const id = randomUUID(),
        token = randomBytes(32).toString('hex');
      await binding(id, token);
      const r = await call(
        '/sync/devices/self/register',
        'POST',
        register({ metadata: m }),
        headers(id, token),
      );
      expect(r.status).toBe(200);
      expect(r.body.profile.model_sequence).toBe('1');
      if (!m.model_code)
        expect(r.body.profile.automatic_name).toBe('Equipo Android #1');
    }
    expect(
      (
        await db.query('SELECT count(*)::int AS n FROM device_model_counters')
      )[0].n,
    ).toBe(5);
  });
  it('D11 edición, no-op y reset conservan modelo/número; replay devuelve ACK original', async () => {
    const original = (
      await call('/sync/devices/self/register', 'POST', register())
    ).body.profile;
    const a = edit('Caja A'),
      b = edit('Caja B', '2');
    const ackA = await call('/sync/devices/self', 'PATCH', a);
    const ackB = await call('/sync/devices/self', 'PATCH', b);
    expect(ackB.body.profile.profile_revision).toBe('3');
    expect((await call('/sync/devices/self', 'PATCH', a)).body).toEqual(
      ackA.body,
    );
    const noop = await call('/sync/devices/self', 'PATCH', edit('Caja B', '3'));
    expect(noop.body.directory_revision).toBe('3');
    expect(noop.body.profile.profile_revision).toBe('3');
    const reset = await call('/sync/devices/self', 'PATCH', edit(null, '3'));
    expect(reset.body.profile).toMatchObject({
      custom_name: null,
      model_sequence: '1',
      model_key: original.model_key,
      model_label: original.model_label,
      profile_revision: '4',
    });
    expect((await call('/sync/devices/self')).body.display_name).toBe(
      original.automatic_name,
    );
  });
  it('D12/D27 carrera de alias: ganador único y conflicto durable propio, también tras edición posterior', async () => {
    await call('/sync/devices/self/register', 'POST', register());
    const a = edit('A'),
      b = edit('B');
    const replies = await Promise.all([
      call('/sync/devices/self', 'PATCH', a),
      call('/sync/devices/self', 'PATCH', b, headers(), second.url),
    ]);
    expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
    const loser = replies[0].status === 409 ? a : b;
    const receipt = replies.find((r) => r.status === 409)!;
    expect(receipt.body).toMatchObject({
      code: 'revision_conflict',
      current_profile: { device_id: device, profile_revision: '2' },
    });
    await call('/sync/devices/self', 'PATCH', edit('C', '2'));
    expect((await call('/sync/devices/self', 'PATCH', loser)).body).toEqual(
      receipt.body,
    );
  });
  it('D12 request_id reutilizado con otro cuerpo/operación no modifica perfil ni recibo', async () => {
    const b = register();
    const ack = await call('/sync/devices/self/register', 'POST', b);
    expect(
      (
        await call('/sync/devices/self/register', 'POST', {
          ...b,
          local_revision: '2',
        })
      ).body.code,
    ).toBe('request_id_reused');
    expect(
      (
        await call('/sync/devices/self', 'PATCH', {
          ...edit('Other'),
          request_id: b.request_id,
        })
      ).body.code,
    ).toBe('request_id_reused');
    expect((await call('/sync/devices/self')).body).toEqual(ack.body.profile);
  });
  it('D10 fallo antes del recibo revierte perfil/contador/revisión juntos; reintento usa #1', async () => {
    await db.query(
      "CREATE FUNCTION device_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$",
    );
    await db.query(
      'CREATE TRIGGER device_test_fail BEFORE INSERT ON device_profile_requests FOR EACH ROW EXECUTE FUNCTION device_test_fail()',
    );
    const b = register();
    try {
      expect(
        (await call('/sync/devices/self/register', 'POST', b)).status,
      ).toBe(503);
      expect(
        (await db.query('SELECT count(*)::int AS n FROM device_profiles'))[0].n,
      ).toBe(0);
      expect(
        (
          await db.query('SELECT count(*)::int AS n FROM device_model_counters')
        )[0].n,
      ).toBe(0);
      expect(
        (
          await db.query('SELECT directory_revision FROM device_registry_state')
        )[0].directory_revision,
      ).toBe('0');
    } finally {
      await db.query(
        'DROP TRIGGER device_test_fail ON device_profile_requests',
      );
      await db.query('DROP FUNCTION device_test_fail()');
    }
    expect(
      (await call('/sync/devices/self/register', 'POST', b)).body.profile
        .model_sequence,
    ).toBe('1');
  });
  it('D08 respuesta descartada y reinicio real conserva recibo, número y alias', async () => {
    const b = register();
    await fetch(first.url + '/sync/devices/self/register', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify(b),
    }); // Deliberately discard response body.
    const [saved] = await db.query(
      'SELECT response_json FROM device_profile_requests WHERE request_id=$1',
      [b.request_id],
    );
    await stop(first.child);
    first = await server();
    expect((await call('/sync/devices/self/register', 'POST', b)).body).toEqual(
      saved.response_json,
    );
    const e = edit('Durable');
    await call('/sync/devices/self', 'PATCH', e);
    await stop(first.child);
    first = await server();
    expect((await call('/sync/devices/self')).body.custom_name).toBe('Durable');
    expect(
      (await call('/sync/devices/self', 'PATCH', e)).body.profile
        .model_sequence,
    ).toBe('1');
  }, 45000);
  it('D05 bigint exacto >2^53 y agotamiento sin overflow ni reserva parcial', async () => {
    const key = canonicalModel(metadata).model_key;
    await db.query(
      'INSERT INTO device_model_counters VALUES($1,1,$2,9007199254740992)',
      [scope.registry_id, key],
    );
    const r = await call('/sync/devices/self/register', 'POST', register());
    expect(r.body.profile.model_sequence).toBe('9007199254740993');
    await db.query(
      'UPDATE device_model_counters SET last_assigned=9223372036854775807',
    );
    const d = randomUUID(),
      t = randomBytes(32).toString('hex');
    await binding(d, t);
    const exhausted = await call(
      '/sync/devices/self/register',
      'POST',
      register(),
      headers(d, t),
    );
    expect(exhausted.status).toBe(503);
    expect(exhausted.body.code).toBe('counter_exhausted');
    expect(
      (await db.query('SELECT count(*)::int AS n FROM device_profiles'))[0].n,
    ).toBe(1);
  });
  it('D12 agotamiento de revisión impide edición y preserva alias/recibo', async () => {
    await call('/sync/devices/self/register', 'POST', register());
    await db.query(
      'UPDATE device_profiles SET profile_revision=9223372036854775807',
    );
    expect(
      (
        await call(
          '/sync/devices/self',
          'PATCH',
          edit('No', '9223372036854775807'),
        )
      ).body.code,
    ).toBe('registry_unavailable');
    expect(
      (await db.query('SELECT custom_name FROM device_profiles'))[0]
        .custom_name,
    ).toBeNull();
  });
  it('D27 exige autorización propia: legado sin headers, ID ajeno, revocado, vencido y scope viejo', async () => {
    expect(
      (await call('/sync/devices/self', 'GET', undefined, {} as any)).status,
    ).toBe(401);
    expect(
      (
        await call(
          '/sync/devices/self/register',
          'POST',
          register(),
          headers('another-id'),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          '/sync/devices/self/register',
          'POST',
          register({ device_id: 'another-id' }),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await call(
          '/sync/devices/self/register',
          'POST',
          register({ scope: { ...scope, registry_id: randomUUID() } }),
        )
      ).body.code,
    ).toBe('registry_mismatch');
    expect(
      (
        await call('/sync/devices/self/register', 'POST', register(), {
          ...headers(),
          'X-POS-Generation': randomUUID(),
        })
      ).body.code,
    ).toBe('generation_mismatch');
    const b = register();
    await call('/sync/devices/self/register', 'POST', b);
    await db.query('UPDATE sync_bindings SET revoked=true WHERE device_id=$1', [
      device,
    ]);
    expect(
      (await call('/sync/devices/self/register', 'POST', b)).body.code,
    ).toBe('invalid_binding');
    await db.query(
      "UPDATE sync_bindings SET revoked=false,expires_at=now()-interval '1 second' WHERE device_id=$1",
      [device],
    );
    expect((await call('/sync/devices/self')).status).toBe(403);
  });
  it('D27 modelo/número/captura e ID son inmutables por API; alias duplicado sí se acepta', async () => {
    await call('/sync/devices/self/register', 'POST', register());
    for (const extra of [
      { device_id: 'other' },
      { model_sequence: '99' },
      { metadata },
      { model_key: 'other' },
      { model_label: 'Other' },
    ])
      expect(
        (
          await call('/sync/devices/self', 'PATCH', {
            ...edit('Name'),
            ...extra,
          })
        ).status,
      ).toBe(400);
    expect(
      (await call('/sync/devices/self', 'PATCH', edit('Caja'))).status,
    ).toBe(200);
    const d = randomUUID(),
      t = randomBytes(32).toString('hex');
    await binding(d, t);
    await call(
      '/sync/devices/self/register',
      'POST',
      register(),
      headers(d, t),
    );
    expect(
      (await call('/sync/devices/self', 'PATCH', edit('Caja'), headers(d, t)))
        .status,
    ).toBe(200);
  });
  it('D01/D02/D28 HTTP estricto: Unicode, claves extra, JSON inválido, 8KiB y request v4', async () => {
    const malformed = await call(
      '/sync/devices/self/register',
      'POST',
      register({ request_id: '-'.repeat(36) }),
    );
    expect(malformed.status).toBe(400);
    expect(malformed.body.request_id).toBeNull();
    expect(
      (await call('/sync/devices/self/register', 'POST', '{')).status,
    ).toBe(400);
    const large = await call(
      '/sync/devices/self/register',
      'POST',
      JSON.stringify(register({ padding: 'x'.repeat(8192) })),
    );
    expect(large.status).toBe(413);
    expect(large.body.contract_version).toBe(1);
    expect(large.cache).toBe('no-store');
    expect(
      (
        await call(
          '/sync/devices/self/register',
          'POST',
          register({ contract_version: 2 }),
        )
      ).status,
    ).toBe(426);
    expect(
      (
        await call(
          '/sync/devices/self/register',
          'POST',
          register({ request_id: '00000000-0000-1000-8000-000000000000' }),
        )
      ).status,
    ).toBe(400);
    await call('/sync/devices/self/register', 'POST', register());
    expect(
      (await call('/sync/devices/self', 'PATCH', edit('😀'.repeat(81)))).status,
    ).toBe(422);
    for (const name of ['\u0000', '\u00ad', '\ud800', '\u200b'])
      expect(
        (await call('/sync/devices/self', 'PATCH', edit(name))).status,
      ).toBe(400);
    expect(
      (await call('/sync/devices/self', 'PATCH', edit('  Cafe\u0301\u00a0')))
        .body.profile.custom_name,
    ).toBe('Café');
    const r = await fetch(first.url + '/sync/devices/self', {
      method: 'PATCH',
      headers: headers(),
      body: Buffer.from([0xff]),
    });
    expect(r.status).toBe(400);
    const utf16 = await fetch(first.url + '/sync/devices/self', {
      method: 'PATCH',
      headers: {
        ...headers(),
        'Content-Type': 'application/json; charset=utf-16le',
      },
      body: Buffer.from(JSON.stringify(edit('UTF16')), 'utf16le'),
    });
    expect(utf16.status).toBe(400);
    expect(((await utf16.json()) as any).contract_version).toBe(1);
  });
  it('D19/D20 servidor: directorio paginado usa orden C UTF-8, revisión consistente y nombres repetidos', async () => {
    const ids = ['z', '\ue000', '\u{10000}', 'a'];
    for (const id of ids) {
      const ascii = randomUUID(),
        t = randomBytes(32).toString('hex');
      await binding(ascii, t);
      expect(
        (
          await call(
            '/sync/devices/self/register',
            'POST',
            register(),
            headers(ascii, t),
          )
        ).status,
      ).toBe(200);
      await db.query(
        'UPDATE device_profiles SET device_id=$1 WHERE device_id=$2',
        [id, ascii],
      );
    }
    const page = await call('/sync/devices?limit=2');
    expect(page.status).toBe(200);
    expect(page.body.items.map((p) => p.device_id)).toEqual(['a', 'z']);
    const next = await call('/sync/devices?cursor=' + page.body.next_cursor);
    expect(next.body.items.map((p) => p.device_id)).toEqual([
      '\ue000',
      '\u{10000}',
    ]);
    expect(next.body.next_cursor).toBeNull();
    expect(next.body.directory_revision).toBe(page.body.directory_revision);
    await call('/sync/devices/self/register', 'POST', register());
    expect(
      (await call('/sync/devices?cursor=' + page.body.next_cursor)).body.code,
    ).toBe('directory_changed');
  });
  it('D20 servidor: cursor inválido/vencido, límite inválido y revisión/scope manipulados se rechazan', async () => {
    await call('/sync/devices/self/register', 'POST', register());
    const d = randomUUID(),
      t = randomBytes(32).toString('hex');
    await binding(d, t);
    await call(
      '/sync/devices/self/register',
      'POST',
      register(),
      headers(d, t),
    );
    const firstPage = await call('/sync/devices?limit=1');
    const cursor = JSON.parse(
      Buffer.from(firstPage.body.next_cursor, 'base64url').toString('utf8'),
    );
    for (const suffix of [
      'limit=0',
      'limit=101',
      'limit=1&limit=2',
      'cursor=???',
      'x=1',
    ])
      expect((await call('/sync/devices?' + suffix)).status).toBe(400);
    const encode = (c: any) =>
      Buffer.from(JSON.stringify(c)).toString('base64url');
    expect(
      (
        await call(
          '/sync/devices?cursor=' +
            encode({ ...cursor, expires_at: Date.now() - 1 }),
        )
      ).status,
    ).toBe(410);
    expect(
      (
        await call(
          '/sync/devices?cursor=' +
            encode({
              ...cursor,
              scope: { ...scope, generation_id: randomUUID() },
            }),
        )
      ).status,
    ).toBe(409);
    expect(
      (await call('/sync/devices?cursor=' + encode({ ...cursor, extra: true })))
        .status,
    ).toBe(400);
    expect(
      (await call('/sync/devices?limit=2&cursor=' + encode(cursor))).status,
    ).toBe(400);
  });
  it('D28 esquema ausente/alterado y unavailable no anuncian capacidad; inicialización exige admin y revisión', async () => {
    await db.query("UPDATE device_registry_state SET status='unavailable'");
    let health = await call('/sync/health');
    expect(health.body.capabilities).not.toContain('device_profiles_v1');
    expect(health.body.device_registry.status).toBe('unavailable');
    expect(
      (await call('/sync/devices/self/register', 'POST', register())).body.code,
    ).toBe('registry_unavailable');
    expect(
      (await call('/recovery-admin/device-profiles/status', 'GET')).status,
    ).toBe(401);
    expect(
      (
        await adminAction('initialize_device_registry', {
          expected_revision: -1,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await adminAction('initialize_device_registry', {
          expected_revision: 999999,
        })
      ).status,
    ).toBe(409);
    expect((await adminAction('initialize_device_registry')).status).toBe(200);
    health = await call('/sync/health');
    expect(health.body.capabilities).toContain('device_profiles_v1');
    expect((await adminAction('initialize_device_registry')).status).toBe(409);
    await db.query(
      'ALTER TABLE device_profiles DROP CONSTRAINT ck_device_sequence',
    );
    try {
      expect((await call('/sync/health')).body.capabilities).not.toContain(
        'device_profiles_v1',
      );
      expect((await call('/sync/devices/self')).body.code).toBe(
        'incompatible_schema',
      );
    } finally {
      await db.query(
        'ALTER TABLE device_profiles ADD CONSTRAINT ck_device_sequence CHECK(model_sequence>0)',
      );
    }
  });
  it('D26/D27 adopción supervisada conserva ID, no reserva hasta register, no autoriza sync comercial', async () => {
    const id = 'device_' + randomUUID(),
      token = randomBytes(32).toString('hex'),
      request = randomUUID(),
      h = headers(id, token);
    await db.query(
      "UPDATE server_state SET mode='empty',dataset_id=null,recovery_enabled=false",
    );
    const body = {
      contract_version: 1,
      request_id: request,
      scope,
      device_id: id,
    };
    const pending = await call(
      '/sync/device-profile-adoptions',
      'POST',
      body,
      h,
    );
    expect(pending.status).toBe(200);
    expect(pending.body.state).toBe('pending');
    expect(
      (await call('/sync/device-profile-adoptions', 'POST', body, h)).body,
    ).toEqual(pending.body);
    expect(
      (await call('/sync/devices/self/register', 'POST', register(), h)).status,
    ).toBe(403);
    expect(
      (
        await db.query('SELECT count(*)::int AS n FROM device_model_counters')
      )[0].n,
    ).toBe(0);
    expect(
      (
        await adminAction('approve_device_profile_adoption', {
          request_id: request,
          device_id: id,
          token_hash: sha256(token),
          replace_request_id: null,
        })
      ).status,
    ).toBe(200);
    const confirmed = await call(
      '/sync/device-profile-adoptions/' + request,
      'GET',
      undefined,
      h,
    );
    expect(confirmed.body.state).toBe('approved');
    expect(JSON.stringify(confirmed.body)).not.toContain(token);
    expect(JSON.stringify(confirmed.body)).not.toContain(sha256(token));
    const profile = await call(
      '/sync/devices/self/register',
      'POST',
      register(),
      h,
    );
    expect(profile.status).toBe(200);
    expect(profile.body.profile.device_id).toBe(id);
    expect((await call('/sync/devices', 'GET', undefined, h)).status).toBe(200);
    expect((await call('/sync/pull', 'GET', undefined, h)).status).not.toBe(
      200,
    );
    expect(
      (
        await call(
          '/sync/devices/self/register',
          'POST',
          register(),
          headers(device, token),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await adminAction('revoke_device_profile_adoption', {
          request_id: request,
          device_id: id,
          token_hash: sha256(token),
          replace_request_id: null,
        })
      ).status,
    ).toBe(200);
    expect((await call('/sync/devices/self', 'GET', undefined, h)).status).toBe(
      403,
    );
    expect(
      (
        await db.query('SELECT device_id,model_sequence FROM device_profiles')
      )[0],
    ).toEqual({ device_id: id, model_sequence: '1' });
  });
  it('D26 renovación explícita revoca anterior atómicamente; no adopta ID con historial de binding', async () => {
    const id = 'legacy_' + randomUUID(),
      tokens = [
        randomBytes(32).toString('hex'),
        randomBytes(32).toString('hex'),
      ],
      requests = [randomUUID(), randomUUID()];
    for (let i = 0; i < 2; i++) {
      expect(
        (
          await call(
            '/sync/device-profile-adoptions',
            'POST',
            {
              contract_version: 1,
              request_id: requests[i],
              scope,
              device_id: id,
            },
            headers(id, tokens[i]),
          )
        ).status,
      ).toBe(200);
    }
    const approve = (i: number, replace: string | null) =>
      adminAction('approve_device_profile_adoption', {
        request_id: requests[i],
        device_id: id,
        token_hash: sha256(tokens[i]),
        replace_request_id: replace,
      });
    expect((await approve(0, null)).status).toBe(200);
    expect((await approve(1, null)).body.code).toBe(
      'adoption_replacement_required',
    );
    expect((await approve(1, requests[0])).status).toBe(200);
    expect(
      (
        await call(
          '/sync/devices/self',
          'GET',
          undefined,
          headers(id, tokens[0]),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          '/sync/devices/self',
          'GET',
          undefined,
          headers(id, tokens[1]),
        )
      ).status,
    ).toBe(404);
    await db.query('UPDATE sync_bindings SET revoked=true WHERE device_id=$1', [
      device,
    ]);
    expect(
      (
        await call(
          '/sync/device-profile-adoptions',
          'POST',
          {
            contract_version: 1,
            request_id: randomUUID(),
            scope,
            device_id: device,
          },
          headers(device, randomBytes(32).toString('hex')),
        )
      ).body.code,
    ).toBe('binding_required');
  });
  it('D26 credencial no funciona tras vencimiento, nueva generación o recuperación activa', async () => {
    const id = 'legacy-expire',
      token = randomBytes(32).toString('hex'),
      request = randomUUID(),
      h = headers(id, token);
    await call(
      '/sync/device-profile-adoptions',
      'POST',
      { contract_version: 1, request_id: request, scope, device_id: id },
      h,
    );
    await adminAction('approve_device_profile_adoption', {
      request_id: request,
      device_id: id,
      token_hash: sha256(token),
      replace_request_id: null,
    });
    await db.query(
      "UPDATE device_profile_adoptions SET expires_at=now()-interval '1 second'",
    );
    expect((await call('/sync/devices/self', 'GET', undefined, h)).status).toBe(
      403,
    );
    await db.query(
      "UPDATE device_profile_adoptions SET expires_at=now()+interval '1 day'",
    );
    await db.query("UPDATE server_state SET mode='recovering'");
    expect((await call('/sync/devices/self', 'GET', undefined, h)).status).toBe(
      423,
    );
    await db.query("UPDATE server_state SET mode='active',generation_id=$1", [
      randomUUID(),
    ]);
    expect(
      (await call('/sync/devices/self', 'GET', undefined, h)).body.code,
    ).toBe('generation_mismatch');
  });
  it('D26 pending vence en 10 min; aprobación requiere huella exacta y límites por origen/registro', async () => {
    const token = randomBytes(32).toString('hex'),
      id = 'legacy-pending',
      request = randomUUID(),
      h = headers(id, token),
      body = { contract_version: 1, request_id: request, scope, device_id: id };
    await call('/sync/device-profile-adoptions', 'POST', body, h);
    expect(
      (
        await call(
          '/sync/device-profile-adoptions',
          'POST',
          { ...body, device_id: 'other' },
          h,
        )
      ).body.code,
    ).toBe('request_id_reused');
    expect(
      (
        await adminAction('approve_device_profile_adoption', {
          request_id: request,
          device_id: id,
          token_hash: 'f'.repeat(64),
          replace_request_id: null,
        })
      ).status,
    ).toBe(409);
    await db.query(
      "UPDATE device_profile_adoptions SET expires_at=now()-interval '1 second'",
    );
    expect(
      (
        await adminAction('approve_device_profile_adoption', {
          request_id: request,
          device_id: id,
          token_hash: sha256(token),
          replace_request_id: null,
        })
      ).body.code,
    ).toBe('adoption_expired');
    expect(
      (
        await call(
          '/sync/device-profile-adoptions/' + request,
          'GET',
          undefined,
          h,
        )
      ).body.state,
    ).toBe('expired');
    for (let i = 0; i < 9; i++)
      expect(
        (
          await call(
            '/sync/device-profile-adoptions',
            'POST',
            { ...body, request_id: randomUUID() },
            headers(id, randomBytes(32).toString('hex')),
          )
        ).status,
      ).toBe(200);
    expect(
      (
        await call(
          '/sync/device-profile-adoptions',
          'POST',
          { ...body, request_id: randomUUID() },
          headers(id, randomBytes(32).toString('hex')),
        )
      ).status,
    ).toBe(429);
  });

  it('D26 máximo 100 pending por registro y aprobación concurrente no concede dos dueños', async () => {
    const deviceId = 'legacy-race',
      requests = [randomUUID(), randomUUID()],
      tokens = [
        randomBytes(32).toString('hex'),
        randomBytes(32).toString('hex'),
      ];
    for (let i = 0; i < 2; i++)
      await call(
        '/sync/device-profile-adoptions',
        'POST',
        {
          contract_version: 1,
          request_id: requests[i],
          scope,
          device_id: deviceId,
        },
        headers(deviceId, tokens[i]),
      );
    const [s] = await db.query('SELECT revision FROM server_state');
    const results = await Promise.all(
      requests.map((request_id, i) =>
        adminAction('approve_device_profile_adoption', {
          expected_revision: s.revision,
          request_id,
          device_id: deviceId,
          token_hash: sha256(tokens[i]),
          replace_request_id: null,
        }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(
      (
        await db.query(
          "SELECT count(*)::int AS n FROM device_profile_adoptions WHERE state='approved'",
        )
      )[0].n,
    ).toBe(1);
    await expect(
      tx((q) =>
        q.query(
          "UPDATE device_profile_adoptions SET state='approved',approved_at=now(),approved_by='test',reason='test' WHERE state='pending'",
        ),
      ),
    ).rejects.toBeDefined();
    await db.query('DELETE FROM device_profile_adoptions');
    for (let i = 0; i < 100; i++)
      await db.query(
        "INSERT INTO device_profile_adoptions(request_id,registry_id,server_instance_id,generation_id,device_id,token_hash,state,expires_at) VALUES($1,$2,$3,$4,$5,$6,'pending',now()+interval '10 minutes')",
        [
          randomUUID(),
          scope.registry_id,
          scope.server_instance_id,
          scope.generation_id,
          'pending-' + i,
          sha256('fixture-' + i),
        ],
      );
    const reply = await call(
      '/sync/device-profile-adoptions',
      'POST',
      {
        contract_version: 1,
        request_id: randomUUID(),
        scope,
        device_id: 'extra',
      },
      headers('extra', randomBytes(32).toString('hex')),
    );
    expect(reply.status).toBe(429);
    expect(
      (
        await db.query(
          'SELECT count(*)::int AS n FROM device_profile_adoptions',
        )
      )[0].n,
    ).toBe(100);
  });
  it('D31 registro/recibos conservados al cambiar generación/dataset; tablas técnicas excluidas de importación', async () => {
    const ack = await call('/sync/devices/self/register', 'POST', register());
    const before = await db.query('SELECT * FROM device_model_counters');
    await tx(async (q) => {
      await q.query('SELECT * FROM server_state WHERE singleton FOR UPDATE');
      await q.query('UPDATE server_state SET generation_id=$1,dataset_id=$2', [
        randomUUID(),
        randomUUID(),
      ]);
      expect(await q.query('SELECT * FROM device_model_counters')).toEqual(
        before,
      );
    }, true);
    const nextGeneration = randomUUID(),
      nextDataset = randomUUID();
    await db.query('UPDATE server_state SET generation_id=$1,dataset_id=$2', [
      nextGeneration,
      nextDataset,
    ]);
    await db.query(
      'UPDATE sync_bindings SET generation_id=$1,dataset_id=$2 WHERE device_id=$3',
      [nextGeneration, nextDataset, device],
    );
    try {
      const again = await call(
        '/sync/devices/self/register',
        'POST',
        register({ scope: { ...scope, generation_id: nextGeneration } }),
        { ...headers(), 'X-POS-Generation': nextGeneration },
      );
      expect(again.status).toBe(200);
      expect(again.body.profile.model_sequence).toBe('1');
      expect(await db.query('SELECT * FROM device_model_counters')).toEqual(
        before,
      );
    } finally {
      await db.query('UPDATE server_state SET generation_id=$1,dataset_id=$2', [
        scope.generation_id,
        state.dataset_id,
      ]);
      await db.query(
        'UPDATE sync_bindings SET generation_id=$1,dataset_id=$2 WHERE device_id=$3',
        [scope.generation_id, state.dataset_id, device],
      );
    }
    const source = readFileSync(
      'src/recovery/recovery-publication.service.ts',
      'utf8',
    );
    for (const t of [
      'device_registry_state',
      'device_model_counters',
      'device_profiles',
      'device_profile_requests',
      'device_profile_adoptions',
    ]) {
      expect(TECHNICAL_TABLES).toContain(t);
      expect(BUSINESS_TABLES).not.toContain(t);
      expect(source).not.toContain("'" + t + "'");
    }
    const report = await new RecoveryEligibilityService().inspect(
      db.manager,
      (await db.query('SELECT * FROM server_state'))[0],
    );
    expect(report.unknown_tables).toEqual([]);
    expect((await call('/sync/devices/self')).body).toEqual(ack.body.profile);
  });
  it('D31 verificación de respaldo no baja contadores y exige evidencia del corte antes de reabrir', async () => {
    await call('/sync/devices/self/register', 'POST', register());
    const registry = new DeviceProfileRegistryService(db);
    expect(await registry.integrity(db.manager, scope.registry_id)).toBe(true);
    await db.query('UPDATE device_profiles SET model_sequence=2');
    expect(await registry.integrity(db.manager, scope.registry_id)).toBe(false);
    await adminAction('suspend_device_registry');
    expect(
      (
        await adminAction('restore_device_registry', {
          evidence: {
            kind: 'final_cut',
            reference: 'Ensayo aislado sin escrituras posteriores',
            no_later_writes: true,
          },
        })
      ).status,
    ).toBe(503);
    expect(
      (await db.query('SELECT last_assigned FROM device_model_counters'))[0]
        .last_assigned,
    ).toBe('1');
    await db.query('UPDATE device_profiles SET model_sequence=1');
    expect(
      (
        await adminAction('restore_device_registry', {
          evidence: {
            kind: 'old_backup',
            reference: 'Old',
            no_later_writes: true,
          },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await adminAction('restore_device_registry', {
          evidence: {
            kind: 'final_cut',
            reference: 'Ensayo aislado sin escrituras posteriores',
            no_later_writes: true,
          },
        })
      ).status,
    ).toBe(200);
  });
  it('D29 restricciones físicas reales: unicidad, FK, longitudes, rangos y dueño legado único', async () => {
    await call('/sync/devices/self/register', 'POST', register());
    for (const sql of [
      'UPDATE device_profiles SET model_sequence=0',
      'UPDATE device_profiles SET profile_revision=0',
      "UPDATE device_profiles SET custom_name=repeat('a',81)",
      "UPDATE device_profiles SET platform='linux'",
      'UPDATE device_profiles SET model_key_version=2',
      'DELETE FROM device_model_counters',
      'DELETE FROM device_registry_state',
    ]) {
      await expect(tx((q) => q.query(sql))).rejects.toBeDefined();
    }
    expect((await call('/sync/devices/self')).body.model_sequence).toBe('1');
  });

  it('D12 PATCH inexistente guarda 404 durable, aun después de registrar', async () => {
    const b = edit('Pending');
    const missing = await call('/sync/devices/self', 'PATCH', b);
    expect(missing.status).toBe(404);
    await call('/sync/devices/self/register', 'POST', register());
    expect((await call('/sync/devices/self', 'PATCH', b)).body).toEqual(
      missing.body,
    );
    expect((await call('/sync/devices/self')).body.custom_name).toBeNull();
  });
  it('D20 directorio lee snapshot previo sin esperar locks de escritura ni mezclar páginas', async () => {
    await call('/sync/devices/self/register', 'POST', register());
    const q = db.createQueryRunner();
    await q.connect();
    await q.startTransaction();
    try {
      await q.query('SELECT * FROM server_state WHERE singleton FOR UPDATE');
      await q.query(
        'SELECT * FROM device_registry_state WHERE singleton FOR UPDATE',
      );
      await q.query("UPDATE device_profiles SET custom_name='Uncommitted'");
      const result = await Promise.race([
        call('/sync/devices'),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(Error('Read waited for writer')),
            1500,
          ).unref(),
        ),
      ]);
      expect(result.status).toBe(200);
      expect(result.body.items[0].custom_name).toBeNull();
      expect(result.body.directory_revision).toBe('1');
    } finally {
      await q.rollbackTransaction();
      await q.release();
    }
  });
  it('D01/D28 runtime incompatible oculta capacidad aunque el esquema y estado estén ready', async () => {
    const mock = jest
      .spyOn(runtime, 'deviceProfileRuntimeCompatible')
      .mockReturnValue(false);
    try {
      const registry = new DeviceProfileRegistryService(db);
      expect((await registry.health()).device_registry?.status).toBe(
        'unavailable',
      );
      await expect(registry.lock(db.manager)).rejects.toMatchObject({
        status: 503,
      });
    } finally {
      mock.mockRestore();
    }
  });
  it('D28 actividad admin resuelve nombres confirmados por lote sin divulgar credenciales', async () => {
    await call('/sync/devices/self/register', 'POST', register());
    await call('/sync/devices/self', 'PATCH', edit('Caja admin'));
    const id = randomUUID();
    await db.query(
      "INSERT INTO events(event_id,aggregate_type,aggregate_id,event_type,device_id,user_id,created_at_local,payload,sync_status) VALUES($1,'product',$2,'fixture',$3,'operator',now(),'{}','rejected')",
      [id, randomUUID(), device],
    );
    try {
      expect((await call('/recovery-admin/events')).status).toBe(401);
      const reply = await call('/recovery-admin/events', 'GET', undefined, {
        ...headers(),
        'X-POS-Protocol': '1',
        Authorization: 'Bearer ' + admin,
      });
      expect(reply.status).toBe(200);
      expect(reply.body.events.find((e) => e.event_id === id).device_name).toBe(
        'Caja admin',
      );
      expect(
        reply.body.events.find((e) => e.event_id === history).device_name,
      ).toBe('historical-id');
      expect(JSON.stringify(reply.body)).not.toContain(secret);
    } finally {
      await db.query('DELETE FROM events WHERE event_id=$1', [id]);
    }
  });
  it('D31 pg_dump/restore aislado conserva ledger completo y no autoriza continuidad por sí solo', async () => {
    const b = register();
    const ack = await call('/sync/devices/self/register', 'POST', b);
    await call('/sync/devices/self', 'PATCH', edit('Backup'));
    const bin = '/Applications/Postgres.app/Contents/Versions/18/bin/';
    const args = ['-h', '127.0.0.1', '-p', '55497', '-U', 'postgres'];
    const dump = '/tmp/pos-device-names-s2.dump';
    rmSync(dump, { force: true });
    rmSync(dump + '.json', { force: true });
    const manifest = await backupDeviceRegistry(db, dump, bin + 'pg_dump');
    expect(manifest).toMatchObject({
      registry_id: scope.registry_id,
      directory_revision: '2',
      continuity_accredited: false,
    });
    expect(manifest.tables).toContain('public.device_profile_requests');
    expect(manifest.tables).toContain('public.recovery_audit');
    execFileSync(bin + 'createdb', [...args, 'pos_device_names_s2_restore']);
    try {
      execFileSync(bin + 'pg_restore', [
        ...args,
        '-d',
        'pos_device_names_s2_restore',
        dump,
      ]);
      const restored = await new DataSource({
        type: 'postgres',
        host: '127.0.0.1',
        port: 55497,
        username: 'postgres',
        database: 'pos_device_names_s2_restore',
      }).initialize();
      try {
        // Restore workflow suspends first; an old backup alone is never proof of continuity.
        const verified = await suspendAndVerifyDeviceRegistry(restored);
        expect(verified).toMatchObject({
          status: 'unavailable',
          schema: true,
          integrity: true,
          continuity_accredited: false,
        });
        const registry = new DeviceProfileRegistryService(restored);
        expect(await registry.schemaAvailable(restored.manager)).toBe(true);
        expect(
          await registry.integrity(restored.manager, scope.registry_id),
        ).toBe(true);
        expect(
          (
            await restored.query(
              'SELECT response_json FROM device_profile_requests WHERE request_id=$1',
              [b.request_id],
            )
          )[0].response_json,
        ).toEqual(ack.body);
        expect(
          (
            await restored.query(
              'SELECT custom_name,model_sequence FROM device_profiles',
            )
          )[0],
        ).toEqual({ custom_name: 'Backup', model_sequence: '1' });
        expect(
          (
            await restored.query(
              'SELECT last_assigned FROM device_model_counters',
            )
          )[0].last_assigned,
        ).toBe('1');
        expect((await registry.health()).device_registry?.status).toBe(
          'unavailable',
        );
      } finally {
        await restored.destroy();
      }
    } finally {
      execFileSync(bin + 'dropdb', [...args, 'pos_device_names_s2_restore']);
    }
  }, 30000);
});
