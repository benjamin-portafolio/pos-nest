import { DataSource } from 'typeorm';
import { AddCardPayments1797724800000 } from './1797724800000-AddCardPayments';
import { AddCashRounding1798156800000 } from './1798156800000-AddCashRounding';
import { hasCashRoundingSchema } from '../sync/cash-rounding-schema';
import { hasCardPaymentSchema } from '../sync/card-payment-schema';

const integration =
  process.env.RUN_POSTGRES_INTEGRATION === '1' ? describe : describe.skip;
integration('redondeo: migración PostgreSQL conservadora', () => {
  let admin: DataSource, db: DataSource;
  const schema = `rounding_migration_${process.pid}_${Date.now()}`;
  const migration = new AddCashRounding1798156800000();
  beforeAll(async () => {
    const connection = {
      type: 'postgres' as const,
      host: process.env.DATABASE_HOST,
      port: Number(process.env.DATABASE_PORT),
      username: process.env.DATABASE_USER,
      password: process.env.DATABASE_PASSWORD,
      database: process.env.DATABASE_NAME,
    };
    admin = await new DataSource(connection).initialize();
    await admin.query(`CREATE SCHEMA "${schema}"`);
    db = await new DataSource({
      ...connection,
      schema,
      extra: { options: '-c search_path=' + schema + ',public' },
    }).initialize();
    await db.query(
      "CREATE TABLE sale_payments(payment_id text PRIMARY KEY,sale_id text UNIQUE,amount_minor bigint NOT NULL,received_minor bigint NOT NULL,change_minor bigint NOT NULL,method varchar NOT NULL,currency varchar NOT NULL,CONSTRAINT ck_cash_payment CHECK(amount_minor>=0 AND received_minor>=amount_minor AND change_minor=received_minor-amount_minor),CONSTRAINT ck_direct_payment_method CHECK(method IN ('cash','transfer')))",
    );
    await db.query(
      "INSERT INTO sale_payments VALUES('p','s',12570,20000,7430,'cash','MXN'),('t','s2',12570,12570,0,'transfer','MXN')",
    );
    await db.transaction(async (manager) =>
      new AddCardPayments1797724800000().up(manager.queryRunner!),
    );
  });
  afterAll(async () => {
    if (db?.isInitialized) await db.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.destroy();
    }
  });
  it('rollback conserva filas y esquema; repetición, capacidades y restricciones exactas', async () => {
    const before = (await db.query(
      'SELECT * FROM sale_payments ORDER BY payment_id',
    )) as Record<string, unknown>[];
    expect(await hasCashRoundingSchema(db.manager)).toBe(false);
    const r = db.createQueryRunner();
    await r.connect();
    try {
      await expect(migration.up(r)).rejects.toThrow('transacción');
      await r.startTransaction();
      await migration.up(r);
      await r.rollbackTransaction();
      expect(await hasCashRoundingSchema(db.manager)).toBe(false);
      expect(
        await db.query('SELECT * FROM sale_payments ORDER BY payment_id'),
      ).toEqual(before);
      await r.startTransaction();
      await migration.up(r);
      await r.commitTransaction();
      await r.startTransaction();
      await migration.up(r);
      await r.commitTransaction();
    } finally {
      await r.release();
    }
    expect(await hasCashRoundingSchema(db.manager)).toBe(true);
    expect(await hasCardPaymentSchema(db.manager)).toBe(true);
    const after = await db.query<Record<string, unknown>[]>(
      'SELECT * FROM sale_payments ORDER BY payment_id',
    );
    expect(
      after.map(({ cash_rounding_minor, ...row }) => {
        expect(cash_rounding_minor).toBeNull();
        return row;
      }),
    ).toEqual(before);
    for (const [amount, delta] of [
      [49, -49],
      [50, 50],
      [12549, -49],
      [12550, 50],
      [12570, 30],
      [12600, 0],
    ]) {
      await db.query(
        "INSERT INTO sale_payments(payment_id,sale_id,amount_minor,received_minor,change_minor,method,currency,cash_rounding_minor) VALUES($1,$1,$2,20000,$3,'cash','MXN',$4)",
        [String(amount), amount, 20000 - amount - delta, delta],
      );
    }
    for (const sql of [
      "UPDATE sale_payments SET cash_rounding_minor=29 WHERE payment_id='12570'",
      "UPDATE sale_payments SET change_minor=7430 WHERE payment_id='12570'",
      "UPDATE sale_payments SET received_minor=12599,change_minor=-1 WHERE payment_id='12570'",
      "UPDATE sale_payments SET cash_rounding_minor=30,change_minor=-30 WHERE payment_id='t'",
    ])
      await expect(db.query(sql)).rejects.toThrow();
    await expect(migration.down()).rejects.toThrow('Conserve');
  });
});
