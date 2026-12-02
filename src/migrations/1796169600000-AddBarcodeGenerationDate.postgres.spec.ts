import {
  BUSINESS_TABLES,
  SCHEMA_FINGERPRINT_SQL,
} from '../recovery/recovery-schema';
import { DataSource } from 'typeorm';
import { AddBarcodeGenerationDate1796169600000 } from './1796169600000-AddBarcodeGenerationDate';
const integration =
  process.env.RUN_BARCODE_POSTGRES === '1' ? describe : describe.skip;
integration('generation date migration preserves unproven history', () => {
  let db: DataSource;
  const schema = `barcode_dates_${process.pid}`;
  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      host: '127.0.0.1',
      port: 55439,
      username: 'pos_barcode_test',
      database: 'postgres',
      schema,
      extra: { options: `-c search_path=${schema}` },
    });
    await db.initialize();
    await db.query(`CREATE SCHEMA ${schema}`);
    await db.query(`SET search_path=${schema}`);
    await db.query(
      'CREATE TABLE barcode_issues(barcode text PRIMARY KEY, emitted boolean)',
    );
    await db.query("INSERT INTO barcode_issues VALUES('00123',true)");
    await db.query(
      'CREATE TABLE barcode_blocks(block_id text PRIMARY KEY,kind text,created_at timestamptz)',
    );
    await db.query(
      "INSERT INTO barcode_blocks VALUES('b','block','2026-01-01')",
    );
    await db.query(
      'CREATE TABLE product_variants(variant_id text PRIMARY KEY,barcode text,barcode_source text)',
    );
    await db.query(
      "INSERT INTO product_variants VALUES('v','00123','generated')",
    );
    await db.query(
      'CREATE TABLE server_state(singleton boolean PRIMARY KEY,mode text,active_recovery_id text,schema_fingerprint text,revision integer)',
    );
    await db.query(
      "INSERT INTO server_state VALUES(true,'active',NULL,'before',1)",
    );
    await db.transaction((m) =>
      new AddBarcodeGenerationDate1796169600000().up(m.queryRunner!),
    );
  });
  afterAll(async () => {
    if (db?.isInitialized) {
      await db.query(`DROP SCHEMA ${schema} CASCADE`);
      await db.destroy();
    }
  });
  it('does not invent dates from reservation or migration', async () => {
    expect(await db.query('SELECT * FROM barcode_issues')).toEqual([
      { barcode: '00123', emitted: true, generated_at_ms: null },
    ]);
    expect(await db.query('SELECT * FROM product_variants')).toEqual([
      {
        variant_id: 'v',
        barcode: '00123',
        barcode_source: 'generated',
        barcode_generated_at_ms: null,
      },
    ]);
    expect(
      (
        await db.query<{ generated_at_ms: string | null }[]>(
          'SELECT generated_at_ms FROM barcode_blocks',
        )
      )[0].generated_at_ms,
    ).toBeNull();
    await expect(
      db.query(
        "UPDATE barcode_blocks SET generated_at_ms=123 WHERE block_id='b'",
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await db.query(
      "UPDATE barcode_issues SET generated_at_ms=1796000000123 WHERE barcode='00123'",
    );
    expect(
      (
        await db.query<{ generated_at_ms: string | null }[]>(
          'SELECT generated_at_ms FROM barcode_issues',
        )
      )[0].generated_at_ms,
    ).toBe('1796000000123');
  });
  it('refreshes the recovery fingerprint without changing catalog identities', async () => {
    const [actual] = await db.query<{ fingerprint: string }[]>(
      SCHEMA_FINGERPRINT_SQL,
      [BUSINESS_TABLES],
    );
    const [stored] = await db.query<
      { schema_fingerprint: string; revision: number }[]
    >('SELECT schema_fingerprint,revision FROM server_state WHERE singleton');
    expect(stored.schema_fingerprint).toBe(actual.fingerprint);
    expect(stored.revision).toBe(2);
  });
  it('requires a transaction and refuses active recovery before touching schema', async () => {
    const runner = db.createQueryRunner();
    await runner.connect();
    try {
      await expect(
        new AddBarcodeGenerationDate1796169600000().up(runner),
      ).rejects.toThrow('requiere transacción');
    } finally {
      await runner.release();
    }
    await expect(
      db.transaction(async (m) => {
        await m.query(
          "UPDATE server_state SET mode='recovering',active_recovery_id='pending'",
        );
        await new AddBarcodeGenerationDate1796169600000().up(m.queryRunner!);
      }),
    ).rejects.toThrow('Recuperación activa');
    expect(
      (
        await db.query<{ mode: string; revision: number }[]>(
          'SELECT mode,revision FROM server_state',
        )
      )[0],
    ).toEqual({ mode: 'active', revision: 2 });
  });
});
