import { DataSource } from 'typeorm';
import { AddCardPayments1797724800000 } from './1797724800000-AddCardPayments';
import { hasCardPaymentSchema } from '../sync/card-payment-schema';
import { CardPayment } from '../sync/payloads/card-payment';
const integration =
  process.env.RUN_POSTGRES_INTEGRATION === '1' ? describe : describe.skip;
integration('tarjeta: migración conservadora PostgreSQL aislado', () => {
  let admin: DataSource, db: DataSource;
  const schema = `card_migration_${process.pid}_${Date.now()}`;
  const migration = new AddCardPayments1797724800000();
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
    await db.query(
      `CREATE TABLE sale_payments(payment_id text PRIMARY KEY,sale_id text UNIQUE,amount_minor bigint NOT NULL,received_minor bigint NOT NULL,change_minor bigint NOT NULL,method varchar NOT NULL,currency varchar NOT NULL,CONSTRAINT ck_cash_payment CHECK(amount_minor>=0 AND received_minor>=amount_minor AND change_minor=received_minor-amount_minor),CONSTRAINT ck_direct_payment_method CHECK(method IN ('cash','transfer')))`,
    );
    await db.query(
      "INSERT INTO sale_payments VALUES('p','s',10000,12000,2000,'cash','MXN'),('t','s2',20000,20000,0,'transfer','MXN')",
    );
  });
  afterAll(async () => {
    if (db?.isInitialized) await db.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.destroy();
    }
  });
  it('rollback conserva DDL y filas; repetición, capacidad y restricciones', async () => {
    const before = await db.query<Record<string, unknown>[]>(
      'SELECT * FROM sale_payments ORDER BY payment_id',
    );
    expect(await hasCardPaymentSchema(db.manager)).toBe(false);
    const runner = db.createQueryRunner();
    await runner.connect();
    try {
      await runner.startTransaction();
      await migration.up(runner);
      await runner.rollbackTransaction();
      expect(await hasCardPaymentSchema(db.manager)).toBe(false);
      expect(
        await db.query('SELECT * FROM sale_payments ORDER BY payment_id'),
      ).toEqual(before);
      await runner.startTransaction();
      await migration.up(runner);
      await runner.commitTransaction();
      await runner.startTransaction();
      await migration.up(runner);
      await runner.commitTransaction();
    } finally {
      await runner.release();
    }
    expect(await hasCardPaymentSchema(db.manager)).toBe(true);
    expect(
      await db.query(
        'SELECT payment_id,sale_id,amount_minor,received_minor,change_minor,method,currency FROM sale_payments ORDER BY payment_id',
      ),
    ).toEqual(before);
    const card = CardPayment.calculate(20000, 600, true).toJson();
    await db.query(
      "INSERT INTO sale_payments VALUES('c','s3',20000,21277,0,'card','MXN',$1)",
      [card],
    );
    for (const bad of [
      null,
      {},
      { ...card, net_minor: 20001 },
      { ...card, fee_minor: 0 },
      { ...card, charge_customer: null },
    ])
      await expect(
        db.query(
          "UPDATE sale_payments SET card_payment=$1 WHERE payment_id='c'",
          [bad],
        ),
      ).rejects.toThrow();
    await expect(migration.down()).rejects.toThrow();
  });
});
