import { DataSource } from 'typeorm';
import { AddLinePricing1797552000000 } from './1797552000000-AddLinePricing';
import { readFileSync } from 'fs';
import { join } from 'path';
import { hasLinePricingSchema } from '../sync/line-pricing-schema';
const integration =
  process.env.RUN_POSTGRES_INTEGRATION === '1' ? describe : describe.skip;
integration('S2 line pricing migration: isolated PostgreSQL', () => {
  let admin: DataSource, db: DataSource;
  const schema = `line_migration_${process.pid}_${Date.now()}`;
  const migration = new AddLinePricing1797552000000();
  beforeAll(async () => {
    const options = {
      type: 'postgres' as const,
      host: process.env.DATABASE_HOST,
      port: Number(process.env.DATABASE_PORT),
      username: process.env.DATABASE_USER,
      password: process.env.DATABASE_PASSWORD,
      database: process.env.DATABASE_NAME,
    };
    admin = await new DataSource(options).initialize();
    await admin.query(`CREATE SCHEMA "${schema}"`);
    db = await new DataSource({
      ...options,
      schema,
      extra: { options: '-c search_path=' + schema + ',public' },
    }).initialize();
  });
  afterAll(async () => {
    if (db?.isInitialized) await db.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.destroy();
    }
  });
  beforeEach(async () => {
    await db.query(`SET search_path TO "${schema}"`);
    await db.query(
      'DROP TABLE IF EXISTS sales, events, sale_items, server_state CASCADE',
    );
    await db.query(
      "CREATE TABLE sales(id text PRIMARY KEY,pricing_contract_version integer,pricing_mode text, CONSTRAINT ck_sales_pricing CHECK ((pricing_contract_version IS NULL AND pricing_mode IS NULL) OR (pricing_contract_version=2 AND pricing_mode IN ('normal','offer'))))",
    );
    await db.query(
      'CREATE TABLE events(id text PRIMARY KEY,payload jsonb NOT NULL)',
    );
    await db.query(
      'CREATE TABLE sale_items(id text PRIMARY KEY,sale_id text REFERENCES sales(id),snapshot jsonb)',
    );
    await db.query(
      'CREATE TABLE server_state(singleton boolean PRIMARY KEY,mode text,active_recovery_id uuid,schema_fingerprint text,revision bigint)',
    );
    await db.query(
      "INSERT INTO server_state VALUES(true,'active',null,'before',1)",
    );
    await db.query(
      "INSERT INTO sales VALUES('legacy',null,null),('v2',2,'offer')",
    );
    const payload = JSON.parse(
      readFileSync(
        join(__dirname, '../../contracts/offer_pricing/v2.json'),
        'utf8',
      ),
    ).sale;
    await db.query("INSERT INTO events VALUES('e',$1)", [payload]);
    await db.query("INSERT INTO sale_items VALUES('l','v2',$1)", [
      payload.lines[0],
    ]);
  });
  const rows = async () => ({
    sales: await db.query('SELECT * FROM sales ORDER BY id'),
    events: await db.query('SELECT * FROM events'),
    lines: await db.query('SELECT * FROM sale_items'),
  });
  it('preserves all rows/JSONB, changes CHECK, refreshes fingerprint once and is repeatable', async () => {
    expect(await hasLinePricingSchema(db.manager)).toBe(false);
    const before = await rows();
    const r = db.createQueryRunner();
    await r.connect();
    await r.startTransaction();
    try {
      await migration.up(r);
      await migration.up(r);
      await r.commitTransaction();
    } catch (e) {
      await r.rollbackTransaction();
      throw e;
    } finally {
      await r.release();
    }
    expect(await rows()).toEqual(before);
    expect(await hasLinePricingSchema(db.manager)).toBe(true);
    await db.query("INSERT INTO sales VALUES('v3',3,'normal')");
    await expect(
      db.query("INSERT INTO sales VALUES('future',4,'normal')"),
    ).rejects.toThrow();
    const [state] = await db.query('SELECT * FROM server_state');
    expect(state.revision).toBe('2');
    expect(state.schema_fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });
  it('rolls back schema and data on failure and can retry', async () => {
    const before = await rows();
    const r = db.createQueryRunner();
    await r.connect();
    await r.startTransaction();
    await migration.up(r);
    await r.rollbackTransaction();
    await r.release();
    expect(await rows()).toEqual(before);
    await expect(
      db.query("INSERT INTO sales VALUES('v3',3,'normal')"),
    ).rejects.toThrow();
    expect(
      (await db.query('SELECT revision FROM server_state'))[0].revision,
    ).toBe('1');
    await db.transaction(async (m) => migration.up(m.queryRunner!));
    await db.query("INSERT INTO sales VALUES('v3',3,'offer')");
  });
  it('blocks active recovery and refuses destructive downgrade', async () => {
    await db.query("UPDATE server_state SET mode='recovering'");
    await expect(
      db.transaction(async (m) => migration.up(m.queryRunner!)),
    ).rejects.toThrow('Recuperación');
    await expect(migration.down()).rejects.toThrow('downgrade');
    await expect(
      db.query("INSERT INTO sales VALUES('v3',3,'normal')"),
    ).rejects.toThrow();
  });
});
