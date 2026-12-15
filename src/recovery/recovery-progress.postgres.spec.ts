import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DataSource } from 'typeorm';
import { RecoverySessionService } from './recovery-session.service';
import { RecoveryAuthorizationService } from './recovery-authorization.service';
import { sha256 } from './recovery-contract';

const integration =
  process.env.RUN_RECOVERY_PROGRESS_POSTGRES === '1' ? describe : describe.skip;
integration('recovery progress under real PostgreSQL write locks', () => {
  let db: DataSource;
  const schema = 'progress_' + randomUUID().replaceAll('-', '');
  const server = randomUUID(),
    generation = randomUUID(),
    id = randomUUID();
  const token = randomBytes(32).toString('hex');
  let service: RecoverySessionService;
  beforeAll(async () => {
    // Dedicated disposable cluster only. Never use the application's env file.
    db = new DataSource({
      type: 'postgres',
      host: '127.0.0.1',
      port: 55496,
      username: 'postgres',
      database: 'pos_nest_test_recovery_progress',
      extra: { statement_timeout: 2000, options: '-c search_path=' + schema },
    });
    await db.initialize();
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query(`CREATE TABLE server_state(singleton boolean PRIMARY KEY, server_instance_id uuid, generation_id uuid, recovery_enabled boolean);
      CREATE TABLE recovery_authorizations(token_hash text, server_instance_id uuid, generation_id uuid, recovery_id uuid, operations text[], revoked boolean, expires_at timestamptz);
      CREATE TABLE recovery_sessions(recovery_id uuid PRIMARY KEY, candidate_generation_id uuid, state text, revision integer, manifest_bytes bytea, manifest_digest text, validation_digest text, diagnostic jsonb, receipt jsonb);
      CREATE TABLE recovery_chunks(recovery_id uuid, chunk_index integer, digest text, content bytea);`);
    await db.query('INSERT INTO server_state VALUES(true,$1,$2,true)', [
      server,
      generation,
    ]);
    await db.query(
      "INSERT INTO recovery_authorizations VALUES($1,$2,$3,$4,ARRAY['progress','validate','finalize'],false,now()+interval '1 hour')",
      [sha256(token), server, generation, id],
    );
    const bytes = readFileSync('test/fixtures/recovery_v18/manifest.json');
    await db.query(
      "INSERT INTO recovery_sessions VALUES($1,$2,'validating',10,$3,$4,null,null,null)",
      [id, generation, bytes, sha256(bytes)],
    );
    service = new RecoverySessionService(
      db,
      new RecoveryAuthorizationService(),
      null as any,
      null as any,
      null as any,
    );
  }, 30000);
  afterAll(async () => {
    if (db?.isInitialized) {
      await db.query(`DROP SCHEMA "${schema}" CASCADE`);
      await db.destroy();
    }
  });
  const access = () => ({ token, protocol: '1', server, generation });

  it.each(['validating', 'ready_to_commit'])(
    'reads committed %s and live telemetry without waiting for writer locks',
    async (state) => {
      await db.query(
        'UPDATE recovery_sessions SET state=$1 WHERE recovery_id=$2',
        [state, id],
      );
      const writer = db.createQueryRunner();
      await writer.connect();
      await writer.startTransaction();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const running = (service as any).operations.run(
        id,
        state === 'validating' ? 'validate' : 'finalize',
        async (report: any) => {
          report({
            phase: 'loading_rows',
            completed: 123,
            total: 999,
            unit: 'rows',
          });
          await gate;
        },
      );
      try {
        await writer.query('SELECT * FROM server_state FOR UPDATE');
        await writer.query('SELECT * FROM recovery_authorizations FOR UPDATE');
        await writer.query('SELECT * FROM recovery_sessions FOR UPDATE');
        const result = await service.progress(access(), id);
        expect(result.state).toBe(state);
        expect(result.operation).toMatchObject({
          status: 'running',
          completed: 123,
          total: 999,
        });
        expect(result.manifest_digest).toMatch(/^[0-9a-f]{64}$/);
        // Every write lock is still held: progress did not mutate or release one.
        expect(writer.isTransactionActive).toBe(true);
      } finally {
        await writer.rollbackTransaction();
        await writer.release();
        release();
        await running;
      }
    },
  );
  it('still rejects wrong identity and revoked credentials', async () => {
    await expect(
      service.progress({ ...access(), server: randomUUID() }, id),
    ).rejects.toMatchObject({ status: 409 });
    await db.query('UPDATE recovery_authorizations SET revoked=true');
    await expect(service.progress(access(), id)).rejects.toMatchObject({
      status: 403,
    });
  });
});
