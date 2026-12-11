import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DataSource } from 'typeorm';
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import request from 'supertest';
import { CreateRecoveryProtocol1794096000000 } from '../migrations/1794096000000-CreateRecoveryProtocol';
import { CreateRecoveryDataset1794182400000 } from '../migrations/1794182400000-CreateRecoveryDataset';
import { CreateConnectionAttempts1794355200000 } from '../migrations/1794355200000-CreateConnectionAttempts';
import { AddCurrentBootstrap1796947200000 } from '../migrations/1796947200000-AddCurrentBootstrap';
import { InventoryUnitSeedService } from '../inventory/inventory-unit-seed.service';
import { authorCommercialRecoveryFixture } from '../../test/support/recovery-commercial-fixture';
import { CurrentBootstrapService } from './current-bootstrap.service';
import { BaselineBootstrapService } from './baseline-bootstrap.service';
import { BaselineBootstrapController } from './baseline-bootstrap.controller';
import { ConnectionAttemptService } from './connection-attempt.service';
import { ConnectionAttemptController } from './connection-attempt.controller';
import { ServerStateService } from './server-state.service';
import { ServerStateInterceptor } from './server-state.interceptor';
import { SyncController } from '../sync/sync.controller';
import { SyncService } from '../sync/sync.service';
import { SyncConflictService } from '../sync/sync-conflict.service';
import { ProveedorEventHandler } from '../sync/proveedor-event.handler';
import { CashSupervisorGuard } from '../sync/cash-supervisor.guard';
import { BUSINESS_TABLES } from './recovery-schema';
import { RECOVERY_COLUMNS } from './recovery-logical-schema';
import { canonical, sha256 } from './recovery-contract';

const integration =
  process.env.RUN_CURRENT_BOOTSTRAP_PG === '1' ? describe : describe.skip;
integration(
  'Current bootstrap: isolated PostgreSQL, HTTP and Flutter SQLite',
  () => {
    let db: DataSource,
      admin: DataSource,
      app: INestApplication,
      state: any,
      service: SyncService;
    const schema = `bootstrap_${process.pid}_${Date.now()}`;
    const proof = randomBytes(32).toString('hex');
    let advanceAfterSnapshot = false,
      local = 0;
    async function advance() {
      const result = await service.pushEvents({
        device_id: 'after-cut',
        events: [
          {
            event_id: randomUUID(),
            aggregate_type: 'supplier',
            aggregate_id: randomUUID(),
            event_type: 'proveedor_creado',
            device_id: 'after-cut',
            user_id: 'test',
            local_sequence: ++local,
            base_version: 1,
            base_server_sequence: null,
            created_at_local: '2026-12-11T12:00:00.000Z',
            payload: {
              name: `Después del corte ${local}`,
              phone: null,
              notes: null,
            },
          },
        ],
      });
      expect(result.results[0].status).toBe('accepted');
    }
    const enrollmentHeaders = () => ({
      'X-POS-Server': state.server_instance_id,
      'X-POS-Generation': state.generation_id,
      Authorization: `Bearer ${proof}`,
    });
    const access = (token: string) => ({
      protocol: '2',
      server: state.server_instance_id,
      generation: state.generation_id,
      token,
    });
    const bindingHeaders = (b: any) => ({
      ...enrollmentHeaders(),
      'X-POS-Protocol': '2',
      'X-POS-Device': b.device_id,
      Authorization: `Bearer ${b.token}`,
    });
    beforeAll(async () => {
      const options = {
        type: 'postgres' as const,
        host: '127.0.0.1',
        port: 55529,
        username: 'snapshot_test',
        database: 'pos_snapshot_test',
      };
      admin = await new DataSource(options).initialize();
      await admin.query('CREATE EXTENSION IF NOT EXISTS pgcrypto');
      await admin.query(`CREATE SCHEMA "${schema}"`);
      db = await new DataSource({
        ...options,
        schema,
        uuidExtension: 'pgcrypto',
        extra: { options: `-c search_path=${schema},public` },
        entities: [join(__dirname, '../entities/*.entity.ts')],
        synchronize: true,
      }).initialize();
      await db.transaction(async (m) => {
        await new CreateRecoveryProtocol1794096000000().up(m.queryRunner!);
        await new CreateRecoveryDataset1794182400000().up(m.queryRunner!);
        await new CreateConnectionAttempts1794355200000().up(m.queryRunner!);
      });
      // Mirror the gates installed by later feature migrations on a fresh synthetic schema.
      for (const table of BUSINESS_TABLES) {
        const [gate] = await db.query(
          'SELECT 1 FROM pg_trigger WHERE tgrelid=$1::regclass AND tgname=$2',
          [table, 'recovery_business_gate'],
        );
        if (!gate)
          await db.query(
            `CREATE TRIGGER recovery_business_gate BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON "${table}" FOR EACH STATEMENT EXECUTE FUNCTION recovery_business_gate()`,
          );
      }
      const runner = db.createQueryRunner();
      await runner.startTransaction();
      await new AddCurrentBootstrap1796947200000().up(runner);
      await runner.rollbackTransaction();
      expect(
        (await runner.getTable('recovery_datasets'))!.findColumnByName(
          'recovery_id',
        )!.isNullable,
      ).toBe(false);
      await runner.startTransaction();
      await new AddCurrentBootstrap1796947200000().up(runner);
      await runner.commitTransaction();
      await runner.release();
      await new InventoryUnitSeedService(db).onApplicationBootstrap();
      await db.query("UPDATE server_state SET mode='active' WHERE singleton");
      await authorCommercialRecoveryFixture(
        db,
        JSON.parse(
          readFileSync(
            join(process.cwd(), 'test/fixtures/recovery_s3/manifest.json'),
            'utf8',
          ),
        ),
        550,
      );
      [state] = await db.query('SELECT * FROM server_state WHERE singleton');
      expect(state.dataset_id).toBeNull();
      const conflicts = new SyncConflictService();
      service = new SyncService(
        db,
        { notifyEventsAvailable: async () => {} } as any,
        conflicts,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        new ProveedorEventHandler(conflicts),
      );
      const current = new CurrentBootstrapService(db),
        originalRequest = current.request.bind(current);
      jest.spyOn(current, 'request').mockImplementation(async (...args) => {
        const result = await originalRequest(...args);
        if (advanceAfterSnapshot && result.status === 'approved') {
          advanceAfterSnapshot = false;
          await advance();
        }
        return result;
      });
      const module = await Test.createTestingModule({
        controllers: [
          SyncController,
          ConnectionAttemptController,
          BaselineBootstrapController,
        ],
        providers: [
          { provide: DataSource, useValue: db },
          { provide: CurrentBootstrapService, useValue: current },
          { provide: SyncService, useValue: service },
          BaselineBootstrapService,
          ConnectionAttemptService,
          ServerStateService,
          { provide: APP_INTERCEPTOR, useClass: ServerStateInterceptor },
        ],
      })
        .overrideGuard(CashSupervisorGuard)
        .useValue({ canActivate: () => false })
        .compile();
      app = module.createNestApplication();
      await app.listen(0, '127.0.0.1');
    }, 120000);
    afterAll(async () => {
      await app?.close();
      await db?.destroy();
      if (admin?.isInitialized) {
        await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
        await admin.destroy();
      }
    });
    it('advertises a current snapshot on an ordinary server, honors enrollment, identity and recovery', async () => {
      const http = app.getHttpServer();
      expect(
        (await request(http).get('/sync/health').expect(200)).body
          .current_snapshot_available,
      ).toBe(true);
      await request(http)
        .post('/sync/bootstrap/current')
        .set(enrollmentHeaders())
        .expect(200, { status: 'disabled' });
      expect((await db.query('SELECT * FROM recovery_datasets')).length).toBe(
        0,
      );
      await request(http)
        .post('/sync/bootstrap/current')
        .set({ ...enrollmentHeaders(), Authorization: 'Bearer invalid' })
        .expect(401);
      await request(http)
        .post('/sync/bootstrap/current')
        .set({ ...enrollmentHeaders(), 'X-POS-Generation': randomUUID() })
        .expect(409);
      await db.query(
        "UPDATE server_state SET mode='recovering' WHERE singleton",
      );
      await request(http)
        .post('/sync/bootstrap/current')
        .set(enrollmentHeaders())
        .expect(409);
      await db.query(
        "UPDATE server_state SET mode='active',automatic_enrollment=true WHERE singleton",
      );
    });
    it('copies a stable cut, resumes the same grant, assigns a new device and pulls only later events', async () => {
      const http = app.getHttpServer();
      const grant = (
        await request(http)
          .post('/sync/bootstrap/current')
          .set(enrollmentHeaders())
          .expect(200)
      ).body;
      const bootstrap = new BaselineBootstrapService(db);
      const descriptor = JSON.parse(
        (await bootstrap.descriptor(access(grant.token))).bytes.toString(),
      );
      expect(descriptor.timestamp_origin).toBe('server_snapshot');
      expect(Number(descriptor.summary.suppliers)).toBeGreaterThan(500);
      const cut = Number(descriptor.baseline_high_watermark);
      await advance();
      const retry = (
        await request(http)
          .post('/sync/bootstrap/current')
          .set(enrollmentHeaders())
          .expect(200)
      ).body;
      expect(retry).toEqual(grant);
      const content: Record<string, any[]> = {};
      for (const c of descriptor.chunks) {
        const chunk = await bootstrap.chunk(access(grant.token), c.index);
        expect(sha256(chunk.bytes)).toBe(c.sha256);
        for (const line of chunk.bytes.toString().trimEnd().split('\n')) {
          const r = JSON.parse(line);
          (content[r.entity] ??= []).push(r.row);
        }
      }
      expect(content.suppliers).toHaveLength(
        Number(descriptor.summary.suppliers),
      );
      for (const r of content.events)
        expect(Number(r.server_sequence)).toBeLessThanOrEqual(cut);
      for (const entity of Object.keys(RECOVERY_COLUMNS)) {
        const bytes = (content[entity] ?? [])
          .map((row) => canonical(row) + '\n')
          .join('');
        expect(sha256(bytes)).toBe(descriptor.summary.row_digests[entity]);
      }
      const body = {
        protocol_version: 1,
        dataset_id: descriptor.dataset_id,
        bootstrap_digest: grant.bootstrap_digest,
      };
      const b = await bootstrap.bind(access(grant.token), body);
      expect(b.device_id).not.toBe('recovery-fixture-source-A');
      expect(b.baseline_high_watermark).toBe(String(cut));
      expect(await bootstrap.bind(access(grant.token), body)).toEqual(b);
      const pulled = (
        await request(http)
          .get(`/sync/pull?since=${cut}&limit=500&device_id=${b.device_id}`)
          .set(bindingHeaders(b))
          .expect(200)
      ).body;
      expect(pulled.events).toHaveLength(1);
      expect(pulled.events[0].server_sequence).toBeGreaterThan(cut);
      await request(http)
        .get('/sync/pull?since=0&limit=1&device_id=legacy')
        .expect(200);
      const [after] = await db.query(
        'SELECT * FROM server_state WHERE singleton',
      );
      expect(after.dataset_id).toBeNull();
      expect(after.generation_id).toBe(state.generation_id);
      await db.query(
        'UPDATE server_state SET generation_id=$1 WHERE singleton',
        [randomUUID()],
      );
      await request(http)
        .get(`/sync/pull?since=${cut}&device_id=${b.device_id}`)
        .set(bindingHeaders(b))
        .expect(409);
      await db.query(
        'UPDATE server_state SET generation_id=$1 WHERE singleton',
        [state.generation_id],
      );
      if (
        process.env.CURRENT_BOOTSTRAP_ER_SQL &&
        process.env.CURRENT_BOOTSTRAP_ER_OUTPUT
      ) {
        const sql = readFileSync(
          process.env.CURRENT_BOOTSTRAP_ER_SQL,
          'utf8',
        ).replaceAll("'public'", `'${schema}'`);
        const [{ schema: captured }] = await db.query(sql);
        captured.source =
          'PostgreSQL temporal; ensayo AddCurrentBootstrap; datos sintéticos; 2026-12-11';
        writeFileSync(
          process.env.CURRENT_BOOTSTRAP_ER_OUTPUT,
          JSON.stringify(captured, null, 2) + '\n',
        );
      }
    });
    it('waits for in-flight writes before choosing the snapshot sequence', async () => {
      const runner = db.createQueryRunner();
      await runner.startTransaction();
      let capture: Promise<any> | undefined;
      try {
        await runner.query(
          'SELECT singleton FROM server_state WHERE singleton FOR SHARE',
        );
        const id = randomUUID();
        const e = {
          event_id: randomUUID(),
          aggregate_type: 'supplier',
          aggregate_id: id,
          event_type: 'proveedor_creado',
          device_id: 'in-flight',
          user_id: 'test',
          local_sequence: 1,
          base_version: 1,
          base_server_sequence: null,
          created_at_local: '2026-12-11T11:00:00.000Z',
          payload: { name: 'Escritura en curso', phone: null, notes: null },
        };
        const result = await new ProveedorEventHandler(
          new SyncConflictService(),
        ).apply(runner.manager, e);
        expect(result.status).toBe('accepted');
        const current = new CurrentBootstrapService(db);
        const concurrentProof = randomBytes(32).toString('hex');
        capture = current.request(
          state.server_instance_id,
          state.generation_id,
          concurrentProof,
        );
        // Observe an actual lock wait, not a fixed delay or a timing assumption.
        let waiting = false;
        for (let i = 0; i < 100 && !waiting; i++) {
          const [r] = await db.query(
            "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'SELECT * FROM server_state%FOR UPDATE') AS waiting",
          );
          waiting = r.waiting;
          if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(waiting).toBe(true);
        await runner.commitTransaction();
        const grant = await capture;
        const bootstrap = new BaselineBootstrapService(db);
        const d = JSON.parse(
          (await bootstrap.descriptor(access(grant.token))).bytes.toString(),
        );
        expect(Number(d.baseline_high_watermark)).toBeGreaterThanOrEqual(
          Number(result.server_sequence),
        );
        let found = false;
        for (const c of d.chunks.filter((c: any) => c.entity === 'suppliers')) {
          const bytes = (await bootstrap.chunk(access(grant.token), c.index))
            .bytes;
          found ||= bytes.toString().includes(id);
        }
        expect(found).toBe(true);
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await capture?.catch(() => {});
        await runner.release();
      }
    });
    it('rejects corrupt chunks and a mismatched acknowledgment, and honors disabled enrollment', async () => {
      const bootstrap = new BaselineBootstrapService(db);
      const grant = await new CurrentBootstrapService(db).request(
        state.server_instance_id,
        state.generation_id,
        proof,
      );
      const d = JSON.parse(
        (await bootstrap.descriptor(access(grant.token!))).bytes.toString(),
      );
      await expect(
        bootstrap.bind(access(grant.token!), {
          protocol_version: 1,
          dataset_id: randomUUID(),
          bootstrap_digest: grant.bootstrap_digest,
        }),
      ).rejects.toMatchObject({ status: 409 });
      const [{ content }] = await db.query(
        'SELECT content FROM recovery_dataset_chunks WHERE dataset_id=$1 AND chunk_index=0',
        [d.dataset_id],
      );
      await db.query(
        'UPDATE recovery_dataset_chunks SET content=$2 WHERE dataset_id=$1 AND chunk_index=0',
        [d.dataset_id, Buffer.from('corrupt')],
      );
      await expect(
        bootstrap.chunk(access(grant.token!), 0),
      ).rejects.toMatchObject({ status: 422 });
      await db.query(
        'UPDATE recovery_dataset_chunks SET content=$2 WHERE dataset_id=$1 AND chunk_index=0',
        [d.dataset_id, content],
      );
      await db.query(
        'UPDATE server_state SET automatic_enrollment=false WHERE singleton',
      );
      await expect(
        bootstrap.descriptor(access(grant.token!)),
      ).rejects.toMatchObject({ status: 403 });
      await db.query(
        'UPDATE server_state SET automatic_enrollment=true WHERE singleton',
      );
    });
    it('installs the current commercial state into Flutter and applies one event after the cut', async () => {
      if (!process.env.POS_FLUTTER_PATH)
        throw new Error(
          'POS_FLUTTER_PATH is required for this integration rehearsal',
        );
      const [{ n }] = await db.query(
        'SELECT count(*)::text AS n FROM suppliers',
      );
      advanceAfterSnapshot = true;
      const result = await promisify(execFile)(
        'flutter',
        [
          'test',
          'test/support/current_bootstrap_http_worker.dart',
          '--reporter',
          'expanded',
        ],
        {
          cwd: process.env.POS_FLUTTER_PATH,
          env: {
            ...process.env,
            POS_CURRENT_BOOTSTRAP_URL: await app.getUrl(),
            POS_CURRENT_EXPECTED_SUPPLIERS: n,
          },
          timeout: 180000,
          maxBuffer: 4 * 1024 * 1024,
        },
      );
      expect(result.stdout).toContain('All tests passed');
    }, 200000);
    it('keeps recovered baseline clients valid while new devices use independent current snapshots', async () => {
      const snapshots = new CurrentBootstrapService(db),
        bootstrap = new BaselineBootstrapService(db);
      const snapshotGrant = await snapshots.request(
        state.server_instance_id,
        state.generation_id,
        randomBytes(32).toString('hex'),
      );
      const snapshotDescriptor = JSON.parse(
        (
          await bootstrap.descriptor(access(snapshotGrant.token!))
        ).bytes.toString(),
      );
      // Synthetic canonical recovery dataset: exercise both binding contracts together.
      const recoveryId = randomUUID(),
        canonicalId = randomUUID();
      const descriptor = {
        ...snapshotDescriptor,
        dataset_id: canonicalId,
        timestamp_origin: 'import',
      };
      const bytes = Buffer.from(canonical(descriptor)),
        digest = sha256(bytes);
      await db.query(
        `INSERT INTO recovery_sessions(recovery_id,package_id,manifest_digest,manifest_bytes,source_device_id,candidate_generation_id,state) VALUES($1,$2,$3,$4,'synthetic-source',$5,'completed')`,
        [recoveryId, randomUUID(), digest, bytes, state.generation_id],
      );
      await db.query(
        `INSERT INTO recovery_datasets(dataset_id,recovery_id,generation_id,manifest_bytes,digest,summary,imported_at) VALUES($1,$2,$3,$4,$5,$6,now())`,
        [
          canonicalId,
          recoveryId,
          state.generation_id,
          bytes,
          digest,
          descriptor.summary,
        ],
      );
      await db.query(
        'UPDATE server_state SET dataset_id=$1,baseline_high_watermark=$2 WHERE singleton',
        [canonicalId, descriptor.baseline_high_watermark],
      );
      const canonicalGrant = await db.transaction((m) =>
        BaselineBootstrapService.grant(m, 'test', 'baseline-client'),
      );
      const oldBinding = await bootstrap.bind(access(canonicalGrant.token), {
        protocol_version: 1,
        dataset_id: canonicalId,
        bootstrap_digest: digest,
      });
      const grant = await snapshots.request(
        state.server_instance_id,
        state.generation_id,
        randomBytes(32).toString('hex'),
      );
      const current = JSON.parse(
        (await bootstrap.descriptor(access(grant.token!))).bytes.toString(),
      );
      expect(current.source_dataset_id).toBe(canonicalId);
      expect(current.dataset_id).not.toBe(canonicalId);
      const newBinding = await bootstrap.bind(access(grant.token!), {
        protocol_version: 1,
        dataset_id: current.dataset_id,
        bootstrap_digest: grant.bootstrap_digest,
      });
      for (const b of [oldBinding, newBinding]) {
        await request(app.getHttpServer())
          .get(
            `/sync/pull?since=${b.baseline_high_watermark}&device_id=${b.device_id}`,
          )
          .set(bindingHeaders(b))
          .expect(200);
      }
      const another = await snapshots.request(
        state.server_instance_id,
        state.generation_id,
        randomBytes(32).toString('hex'),
      );
      expect(another.bootstrap_digest).not.toBe(grant.bootstrap_digest);
      for (const b of [oldBinding, newBinding]) {
        await request(app.getHttpServer())
          .get(
            `/sync/pull?since=${b.baseline_high_watermark}&device_id=${b.device_id}`,
          )
          .set(bindingHeaders(b))
          .expect(200);
      }
      expect(
        (
          await db.query('SELECT dataset_id FROM server_state WHERE singleton')
        )[0].dataset_id,
      ).toBe(canonicalId);
    });
  },
);
