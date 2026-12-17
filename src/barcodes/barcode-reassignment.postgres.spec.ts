import { BARCODE_REASSIGNMENT_FUNCTION } from './barcode-reassignment-schema';
import { FixBarcodeReassignmentProductKey1797465600000 } from '../migrations/1797465600000-FixBarcodeReassignmentProductKey';
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { CreateBarcodeAllocation1796083200000 } from '../migrations/1796083200000-CreateBarcodeAllocation';
import { AddBarcodeGenerationDate1796169600000 } from '../migrations/1796169600000-AddBarcodeGenerationDate';
import { AddCompactBarcodes1796256000000 } from '../migrations/1796256000000-AddCompactBarcodes';
import { AllowInactiveBarcodeReassignment1797379200000 } from '../migrations/1797379200000-AllowInactiveBarcodeReassignment';
import { hasBarcodeReassignmentSchema } from './barcode-reassignment-schema';
import { validateBarcodeAssignments } from './validate-barcode-assignments';
import { ProductoCreadoPayload } from '../sync/payloads/producto-creado.payload';

const integration =
  process.env.RUN_BARCODE_REASSIGNMENT_POSTGRES === '1'
    ? describe
    : describe.skip;
integration('inactive barcode reassignment on disposable PostgreSQL', () => {
  let db: DataSource;
  const schema = `barcode_reassign_${process.pid}`;
  const source = randomUUID(),
    sourceProduct = randomUUID();
  const commercial = '7501014650012',
    generated = '290000000001';
  const generatedSource = randomUUID(),
    generatedProduct = randomUUID();
  const date = 1700000000123;

  async function product(m: EntityManager, id = randomUUID()) {
    await m.query('INSERT INTO products(product_id,active) VALUES($1,true)', [
      id,
    ]);
    return id;
  }
  async function insert(
    m: EntityManager,
    id: string,
    productId: string,
    barcode: string,
    source = 'manual',
  ) {
    await m.query(
      'INSERT INTO product_variants(variant_id,product_id,barcode,barcode_source,barcode_generated_at_ms,active) VALUES($1,$2,$3,$4,$5,true)',
      [id, productId, barcode, source, source === 'generated' ? date : null],
    );
  }
  function payload(
    id: string,
    barcode: string,
    source = 'manual',
    generatedAt = date,
  ) {
    return ProductoCreadoPayload.fromJson({
      product: {
        name: 'Destino',
        category_id: null,
        sale_configuration: { mode: 'unit' },
      },
      variants: [
        {
          variant_id: id,
          name: null,
          barcode,
          barcode_source: source,
          ...(source === 'generated'
            ? { barcode_generated_at_ms: generatedAt }
            : {}),
          sale_price_minor: 100,
          standard_cost_minor: null,
          sort_order: 0,
        },
      ],
      dependencies: [],
    });
  }
  async function rows() {
    const result: Record<string, unknown[]> = {};
    for (const table of [
      'products',
      'product_variants',
      'barcode_claims',
      'barcode_issues',
      'barcode_blocks',
      'barcode_allocator',
    ])
      result[table] = await db.query(
        `SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY to_jsonb(t)::text`,
      );
    return result;
  }
  beforeAll(async () => {
    db = new DataSource({
      type: 'postgres',
      host: '127.0.0.1',
      port: 55449,
      username: 'pos_reassign_test',
      database: 'postgres',
      schema,
      extra: { options: `-c search_path=${schema}` },
    });
    await db.initialize();
    await db.query(`CREATE SCHEMA ${schema}`);
    await db.query(
      'CREATE TABLE products(product_id uuid PRIMARY KEY,active boolean NOT NULL)',
    );
    await db.query(
      'CREATE TABLE product_variants(variant_id uuid PRIMARY KEY,product_id uuid REFERENCES products(product_id),active boolean NOT NULL,barcode text)',
    );
    await db.transaction(async (m) => {
      await new CreateBarcodeAllocation1796083200000().up(m.queryRunner!);
      await new AddBarcodeGenerationDate1796169600000().up(m.queryRunner!);
      await new AddCompactBarcodes1796256000000().up(m.queryRunner!);
      await product(m, sourceProduct);
      await product(m, generatedProduct);
      await insert(m, source, sourceProduct, commercial);
      const block = randomUUID();
      await m.query(
        "INSERT INTO barcode_blocks(block_id,installation_id,request_id,kind,range_start,range_end,format_version) VALUES($1,'tablet',$2,'block',1,100,2)",
        [block, randomUUID()],
      );
      await m.query(
        'INSERT INTO barcode_issues(barcode,block_id,emitted,generated_at_ms) VALUES($1,$2,true,$3)',
        [generated, block, date],
      );
      await insert(
        m,
        generatedSource,
        generatedProduct,
        generated,
        'generated',
      );
      await m.query('UPDATE product_variants SET active=false');
    });
  });
  afterAll(async () => {
    if (db?.isInitialized) {
      if (
        process.env.BARCODE_REASSIGNMENT_ER_OUTPUT &&
        process.env.BARCODE_REASSIGNMENT_ER_SQL &&
        (await hasBarcodeReassignmentSchema(db.manager))
      ) {
        const sql = readFileSync(
          process.env.BARCODE_REASSIGNMENT_ER_SQL,
          'utf8',
        ).replaceAll("'public'", "'" + schema + "'");
        const [row] =
          await db.query<{ schema: Record<string, unknown> }[]>(sql);
        row.schema.source =
          'PostgreSQL temporal, 6 tablas sintéticas; migración de reasignación de códigos; 2026-12-16; no operativo';
        writeFileSync(
          process.env.BARCODE_REASSIGNMENT_ER_OUTPUT,
          JSON.stringify(row.schema, null, 2) + '\n',
        );
      }
      await db.query(`DROP SCHEMA ${schema} CASCADE`);
      await db.destroy();
    }
  });

  it('rolls back interrupted migration without changing rows or the previous guard', async () => {
    const before = await rows();
    const [old] = await db.query<{ ddl: string }[]>(
      "SELECT pg_get_functiondef('protect_variant_barcode()'::regprocedure) AS ddl",
    );
    await expect(
      db.transaction(async (m) => {
        await new AllowInactiveBarcodeReassignment1797379200000().up(
          m.queryRunner!,
        );
        throw Error('interrupted');
      }),
    ).rejects.toThrow('interrupted');
    expect(await rows()).toEqual(before);
    expect(
      (
        await db.query<{ ddl: string }[]>(
          "SELECT pg_get_functiondef('protect_variant_barcode()'::regprocedure) AS ddl",
        )
      )[0],
    ).toEqual(old);
    expect(await hasBarcodeReassignmentSchema(db.manager)).toBe(false);
  });

  it('changes guards only and credits the new owner without reactivating the original', async () => {
    const before = await rows();
    await db.transaction((m) =>
      new AllowInactiveBarcodeReassignment1797379200000().up(m.queryRunner!),
    );
    expect(await rows()).toEqual(before);
    expect(await hasBarcodeReassignmentSchema(db.manager)).toBe(true);
    for (const [code, provenance] of [
      [commercial, 'manual'],
      [generated, 'generated'],
    ]) {
      const id = randomUUID();
      await db.transaction(async (m) => {
        expect(
          await validateBarcodeAssignments(
            m,
            payload(id, code, provenance),
            'tablet',
          ),
        ).toBeNull();
        await insert(m, id, await product(m), code, provenance);
      });
      const owners = await db.query<{ variant_id: string }[]>(
        'SELECT variant_id FROM barcode_claims WHERE barcode=$1',
        [code],
      );
      expect(owners).toHaveLength(2);
      expect(owners.some((v) => v.variant_id === id)).toBe(true);
    }
    expect(
      (
        await db.query<{ active: boolean }[]>(
          'SELECT active FROM product_variants WHERE variant_id=ANY($1::uuid[])',
          [[source, generatedSource]],
        )
      ).every((v) => !v.active),
    ).toBe(true);
    expect(
      (
        await db.query<{ first_variant_id: string; generated_at_ms: string }[]>(
          'SELECT first_variant_id,generated_at_ms FROM barcode_issues WHERE barcode=$1',
          [generated],
        )
      )[0],
    ).toEqual({
      first_variant_id: generatedSource,
      generated_at_ms: String(date),
    });
  });

  it('rejects a second active owner and forged issuance dates', async () => {
    const before = await rows();
    const id = randomUUID();
    expect(
      await db.transaction((m) =>
        validateBarcodeAssignments(m, payload(id, commercial), 'tablet'),
      ),
    ).toContain('activa');
    await expect(
      db.transaction(async (m) => insert(m, id, await product(m), commercial)),
    ).rejects.toThrow('Código ocupado o retirado');
    const [owner] = await db.query<{ variant_id: string }[]>(
      'SELECT variant_id FROM product_variants WHERE barcode=$1 AND active',
      [generated],
    );
    expect(
      await db.transaction((m) =>
        validateBarcodeAssignments(
          m,
          payload(owner.variant_id, generated, 'generated', date + 1),
          'tablet',
        ),
      ),
    ).toContain('fecha original');
    expect(await rows()).toEqual(before);
  });

  it('a historical owner cannot reclaim a code assigned to another active variant', async () => {
    const [previous] = await db.query<{ variant_id: string }[]>(
      'SELECT variant_id FROM product_variants WHERE barcode=$1 AND active',
      [commercial],
    );
    await db.query(
      'UPDATE product_variants SET barcode=$1 WHERE variant_id=$2',
      ['000777', previous.variant_id],
    );
    const current = randomUUID();
    await db.transaction(async (m) => {
      expect(
        await validateBarcodeAssignments(
          m,
          payload(current, commercial),
          'tablet',
        ),
      ).toBeNull();
      await insert(m, current, await product(m), commercial);
    });
    expect(
      await db.transaction((m) =>
        validateBarcodeAssignments(
          m,
          payload(previous.variant_id, commercial),
          'tablet',
        ),
      ),
    ).toContain('activa');
    await expect(
      db.query('UPDATE product_variants SET barcode=$1 WHERE variant_id=$2', [
        commercial,
        previous.variant_id,
      ]),
    ).rejects.toThrow('otra variante activa');
  });

  it('serializes two competing offline assignments so only one wins', async () => {
    const code = '000555';
    await db.transaction(async (m) => {
      const old = randomUUID();
      await insert(m, old, await product(m), code);
      await m.query(
        'UPDATE product_variants SET active=false WHERE variant_id=$1',
        [old],
      );
    });
    const results = await Promise.all(
      [1, 2].map(() =>
        db.transaction(async (m) => {
          const id = randomUUID();
          const reason = await validateBarcodeAssignments(
            m,
            payload(id, code),
            'tablet',
          );
          if (!reason) await insert(m, id, await product(m), code);
          return reason;
        }),
      ),
    );
    expect(results.filter((r) => r === null)).toHaveLength(1);
    expect(
      await db.query(
        'SELECT 1 FROM product_variants WHERE barcode=$1 AND active',
        [code],
      ),
    ).toHaveLength(1);
    expect(
      await db.query('SELECT 1 FROM barcode_claims WHERE barcode=$1', [code]),
    ).toHaveLength(2);
  });
  it('repairs an already installed guard using the physical product_id, preserving all rows', async () => {
    const broken = BARCODE_REASSIGNMENT_FUNCTION.replaceAll(
      'p.product_id=v.product_id',
      'p.id=v.product_id',
    );
    await db.query(broken);
    const before = await rows();
    await expect(
      db.query(
        'UPDATE product_variants SET barcode=barcode WHERE barcode IS NOT NULL',
      ),
    ).rejects.toThrow('column p.id does not exist');
    await expect(
      db.transaction(async (m) => {
        await new FixBarcodeReassignmentProductKey1797465600000().up(
          m.queryRunner!,
        );
        throw new Error('interrupted repair');
      }),
    ).rejects.toThrow('interrupted repair');
    await expect(
      db.query(
        'UPDATE product_variants SET barcode=barcode WHERE barcode IS NOT NULL',
      ),
    ).rejects.toThrow('column p.id does not exist');
    for (let i = 0; i < 2; i++)
      await db.transaction((m) =>
        new FixBarcodeReassignmentProductKey1797465600000().up(m.queryRunner!),
      );
    await db.query(
      'UPDATE product_variants SET barcode=barcode WHERE barcode IS NOT NULL',
    );
    expect(await rows()).toEqual(before);
    expect(await hasBarcodeReassignmentSchema(db.manager)).toBe(true);
  });
});
