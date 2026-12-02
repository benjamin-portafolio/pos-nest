import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { CreateBarcodeAllocation1796083200000 } from './1796083200000-CreateBarcodeAllocation';
import { AddBarcodeGenerationDate1796169600000 } from './1796169600000-AddBarcodeGenerationDate';
import { AddCompactBarcodes1796256000000 } from './1796256000000-AddCompactBarcodes';
import {
  BUSINESS_TABLES,
  SCHEMA_FINGERPRINT_SQL,
} from '../recovery/recovery-schema';
const integration =
  process.env.RUN_BARCODE_POSTGRES === '1' ? describe : describe.skip;
integration(
  'compact barcode migration preserves v1 reservations, dates and claims',
  () => {
    let db: DataSource;
    const schema = `compact_migration_${process.pid}`;
    const variant = randomUUID(),
      generated = randomUUID(),
      block = randomUUID(),
      request = randomUUID();
    const oldCode = '29000000000000000000000000000005';
    let before: Record<string, unknown[]>;
    const tables = [
      'barcode_allocator',
      'barcode_blocks',
      'barcode_issues',
      'barcode_claims',
      'product_variants',
    ];
    async function snapshot() {
      const result: Record<string, unknown[]> = {};
      for (const t of tables)
        result[t] = await db.query(
          `SELECT to_jsonb(t)-'format_version' AS row FROM ${t} t ORDER BY (to_jsonb(t)-'format_version')::text`,
        );
      return result;
    }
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
      await db.query(
        'CREATE TABLE product_variants(variant_id uuid PRIMARY KEY,barcode text)',
      );
      await db.query('INSERT INTO product_variants VALUES($1,$2)', [
        variant,
        '290000007777',
      ]);
      await db.query(
        'CREATE TABLE server_state(singleton boolean PRIMARY KEY,mode text,active_recovery_id text,schema_fingerprint text,revision integer)',
      );
      await db.query(
        "INSERT INTO server_state VALUES(true,'active',NULL,'before',1)",
      );
      await db.transaction(async (m) => {
        await new CreateBarcodeAllocation1796083200000().up(m.queryRunner!);
        await new AddBarcodeGenerationDate1796169600000().up(m.queryRunner!);
      });
      await db.query(
        "INSERT INTO barcode_blocks(block_id,installation_id,request_id,kind,range_start,range_end,generated_at_ms) VALUES($1,'old_tablet',$2,'block',1,1000,NULL)",
        [block, request],
      );
      await db.query(
        'INSERT INTO barcode_issues(barcode,block_id,generated_at_ms) VALUES($1,$2,$3)',
        [oldCode, block, 1700000000123],
      );
      await db.query(
        "INSERT INTO product_variants(variant_id,barcode,barcode_source,barcode_generated_at_ms) VALUES($1,$2,'generated',$3)",
        [generated, oldCode, 1700000000123],
      );
      await db.query('UPDATE barcode_allocator SET next_value=1001');
      before = await snapshot();
    });
    afterAll(async () => {
      if (db?.isInitialized) {
        await db.query(`DROP SCHEMA ${schema} CASCADE`);
        await db.destroy();
      }
    });
    it('rolls back DDL, trigger changes and original rows on interrupted migration', async () => {
      await expect(
        db.transaction(async (m) => {
          await new AddCompactBarcodes1796256000000().up(m.queryRunner!);
          throw Error('abort');
        }),
      ).rejects.toThrow('abort');
      expect(await snapshot()).toEqual(before);
      expect(
        await db.query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name='barcode_blocks' AND column_name='format_version'",
          [schema],
        ),
      ).toEqual([]);
    });
    it('adds the version without rewriting existing codes, allocation or timestamps', async () => {
      await db.transaction((m) =>
        new AddCompactBarcodes1796256000000().up(m.queryRunner!),
      );
      expect(await snapshot()).toEqual(before);
      expect(
        (
          await db.query<{ format_version: number }[]>(
            'SELECT format_version FROM barcode_blocks WHERE block_id=$1',
            [block],
          )
        )[0].format_version,
      ).toBe(1);
      const [actual] = await db.query<{ fingerprint: string }[]>(
        SCHEMA_FINGERPRINT_SQL,
        [BUSINESS_TABLES],
      );
      expect(
        (
          await db.query<{ schema_fingerprint: string }[]>(
            'SELECT schema_fingerprint FROM server_state',
          )
        )[0].schema_fingerprint,
      ).toBe(actual.fingerprint);
      await db.query(
        'UPDATE product_variants SET barcode=barcode WHERE variant_id=$1',
        [variant],
      );
      await db.query(
        "INSERT INTO barcode_blocks(block_id,installation_id,request_id,kind,range_start,range_end,format_version) VALUES($1,'new',$2,'block',1001,1100,2)",
        [randomUUID(), randomUUID()],
      );
      await expect(
        db.query(
          "INSERT INTO barcode_blocks(block_id,installation_id,request_id,kind,range_start,range_end,format_version) VALUES($1,'new',$2,'block',2001,3000,2)",
          [randomUUID(), randomUUID()],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        db.query(
          "INSERT INTO product_variants(variant_id,barcode,barcode_source) VALUES($1,'290000009999','manual')",
          [randomUUID()],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        new AddCompactBarcodes1796256000000().down(),
      ).rejects.toThrow('no se permite');
    });
  },
);
