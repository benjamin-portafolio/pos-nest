import { AddCompactBarcodes1796256000000 } from '../migrations/1796256000000-AddCompactBarcodes';
import { AddBarcodeGenerationDate1796169600000 } from '../migrations/1796169600000-AddBarcodeGenerationDate';
import { BARCODE_HISTORY_CLAIMS_SQL } from './barcode-history-claims';
import { BarcodeAllocationFence } from './barcode-allocation-fence';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';
import { CreateBarcodeAllocation1796083200000 } from '../migrations/1796083200000-CreateBarcodeAllocation';
import { BarcodeReservationService } from './barcode-reservation.service';
import { internalBarcode } from './barcode-format';
import { validateBarcodeAssignments } from './validate-barcode-assignments';
import { ProductoCreadoPayload } from '../sync/payloads/producto-creado.payload';

const integration =
  process.env.RUN_BARCODE_POSTGRES === '1' ? describe : describe.skip;
integration('barcode allocation on isolated PostgreSQL', () => {
  let db: DataSource;
  let ledgerDirectory: string;
  const runtimeRole = `barcode_runtime_${process.pid}`;
  let service: BarcodeReservationService;
  const legacy = randomUUID(),
    legacy2 = randomUUID();
  beforeAll(async () => {
    // Must point to a disposable database dedicated to this suite.
    db = new DataSource({
      type: 'postgres',
      host: '127.0.0.1',
      port: 55439,
      username: 'pos_barcode_test',
      database: 'postgres',
    });
    await db.initialize();
    await db.query('DROP SCHEMA IF EXISTS barcode_test CASCADE');
    await db.query('CREATE SCHEMA barcode_test');
    await db.destroy();
    db = new DataSource({
      type: 'postgres',
      host: '127.0.0.1',
      port: 55439,
      username: 'pos_barcode_test',
      database: 'postgres',
      extra: { options: '-c search_path=barcode_test' },
    });
    await db.initialize();
    await db.query(
      'CREATE TABLE product_variants(variant_id uuid PRIMARY KEY,barcode text)',
    );
    await db.query(
      'CREATE TABLE events(payload jsonb,event_type text,sync_status text)',
    );
    await db.query(
      "INSERT INTO events VALUES($1,'producto_actualizado','synced')",
      [
        {
          before: {
            variants: [
              { variant_id: randomUUID(), barcode: internalBarcode(200000n) },
            ],
          },
        },
      ],
    );
    await db.query('INSERT INTO product_variants VALUES($1,$3),($2,$3)', [
      legacy,
      legacy2,
      internalBarcode(1n),
    ]);
    await db.query(
      `CREATE ROLE ${runtimeRole} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE`,
    );
    await db.query(`GRANT USAGE ON SCHEMA barcode_test TO ${runtimeRole}`);
    await db.query(
      `GRANT SELECT,INSERT,UPDATE ON product_variants TO ${runtimeRole}`,
    );
    await db.transaction(async (m) =>
      new CreateBarcodeAllocation1796083200000()
        .up(m.queryRunner!)
        .then(() =>
          new AddBarcodeGenerationDate1796169600000()
            .up(m.queryRunner!)
            .then(() =>
              new AddCompactBarcodes1796256000000().up(m.queryRunner!),
            ),
        ),
    );
    ledgerDirectory = await mkdtemp(join(tmpdir(), 'pos-barcode-fence-'));
    service = new BarcodeReservationService(
      db,
      new BarcodeAllocationFence(join(ledgerDirectory, 'ledger.json')),
    );
  });
  afterAll(async () => {
    await db?.query('DROP SCHEMA barcode_test CASCADE');
    await db?.query(`DROP ROLE ${runtimeRole}`);
    await db?.destroy();
    await rm(ledgerDirectory, { recursive: true, force: true });
  });
  it('backfills unknown and preserves duplicates without a failing unique index', async () => {
    expect(
      await db.query('SELECT barcode_source FROM product_variants'),
    ).toEqual([{ barcode_source: 'unknown' }, { barcode_source: 'unknown' }]);
    expect(
      (await db.query<unknown[]>('SELECT * FROM barcode_claims')).length,
    ).toBe(3);
    await expect(
      db.query("INSERT INTO product_variants VALUES($1,$2,'manual')", [
        randomUUID(),
        internalBarcode(200000n),
      ]),
    ).rejects.toMatchObject({ code: '23505' });
    await db.query(
      'UPDATE product_variants SET barcode=barcode WHERE variant_id=$1',
      [legacy],
    );
    await expect(
      db.query("INSERT INTO product_variants VALUES($1,$2,'manual')", [
        randomUUID(),
        internalBarcode(1n),
      ]),
    ).rejects.toMatchObject({ code: '23505' });
  });
  it('shares one space between blocks and singles, skips legacy occupancy and supports repeated blocks', async () => {
    // A shorter legacy label can sort inside a fixed-width numeric range but
    // is a different textual identity and must not rewind the allocator.
    await db.query('INSERT INTO barcode_claims VALUES($1,$2)', [
      '290000000000000000000000000001',
      randomUUID(),
    ]);
    const first = await service.reserve(
      'installation_a',
      randomUUID(),
      'block',
    );
    const single = await service.reserve(
      'installation_a',
      randomUUID(),
      'single',
    );
    const second = await service.reserve(
      'installation_a',
      randomUUID(),
      'block',
    );
    expect(first.range_start).toBe('2');
    expect(first.range_end).toBe('1001');
    expect(single.barcode).toBe(internalBarcode(1002n));
    expect(second.range_start).toBe('1003');
  });
  it('resolves lost responses and concurrent retries with exactly one reservation', async () => {
    const request = randomUUID();
    const replies = await Promise.all(
      Array.from({ length: 12 }, () =>
        service.reserve('installation_b', request, 'single'),
      ),
    );
    expect(new Set(replies.map((r) => r.barcode)).size).toBe(1);
    expect(new Set(replies.map((r) => r.generated_at_ms)).size).toBe(1);
    expect(replies[0].generated_at_ms).toBeGreaterThan(0);
    const [datedIssue] = await db.query(
      'SELECT generated_at_ms FROM barcode_issues WHERE barcode=$1',
      [replies[0].barcode],
    );
    expect(Number(datedIssue.generated_at_ms)).toBe(replies[0].generated_at_ms);
    expect(
      (
        await db.query<unknown[]>(
          'SELECT * FROM barcode_blocks WHERE request_id=$1',
          [request],
        )
      ).length,
    ).toBe(1);
    await expect(
      service.reserve('installation_b', request, 'block'),
    ).rejects.toThrow('otra intención');
  });
  it('serializes competing devices and never overlaps reserved ranges', async () => {
    const replies = await Promise.all(
      Array.from({ length: 16 }, (_, i) =>
        service.reserve(
          `device_${i}`,
          randomUUID(),
          i % 2 ? 'single' : 'block',
        ),
      ),
    );
    const ranges = replies
      .map((r) => [BigInt(r.range_start), BigInt(r.range_end)])
      .sort((a, b) => (a[0] < b[0] ? -1 : 1));
    for (let i = 1; i < ranges.length; i++)
      expect(ranges[i][0] > ranges[i - 1][1]).toBe(true);
    const reinstall = await service.reserve(
      'new_installation',
      randomUUID(),
      'block',
    );
    expect(BigInt(reinstall.range_start) > ranges.at(-1)![1]).toBe(true);
  });
  it('credits offline emissions only within the owning installation and prevents retirement reuse', async () => {
    const block = await service.reserve('offline_owner', randomUUID(), 'block');
    const code = internalBarcode(BigInt(block.range_start));
    const variant = randomUUID();
    const payload = ProductoCreadoPayload.fromJson({
      product: { name: 'A' },
      variants: [
        {
          variant_id: variant,
          name: null,
          barcode: code,
          barcode_source: 'generated',
          barcode_generated_at_ms: 1796000000123,
          sale_price_minor: 100,
          sort_order: 0,
        },
      ],
      dependencies: [],
    });
    expect(
      await db.transaction((m) =>
        validateBarcodeAssignments(m, payload, 'foreign'),
      ),
    ).toContain('no acreditada');
    expect(
      await db.transaction((m) =>
        validateBarcodeAssignments(m, payload, 'offline_owner'),
      ),
    ).toBeNull();
    const [issue] = await db.query(
      'SELECT generated_at_ms FROM barcode_issues WHERE barcode=$1',
      [code],
    );
    expect(issue.generated_at_ms).toBe('1796000000123');
    const changed = ProductoCreadoPayload.fromJson({
      ...payload.toJson(),
      variants: (payload.toJson().variants as any[]).map((v) => ({
        ...v,
        barcode_generated_at_ms: 1796000000124,
      })),
    });
    expect(
      await db.transaction((m) =>
        validateBarcodeAssignments(m, changed, 'offline_owner'),
      ),
    ).toContain('fecha original');
    await db.query("INSERT INTO product_variants VALUES($1,$2,'generated')", [
      variant,
      code,
    ]);
    await db.query('DELETE FROM product_variants WHERE variant_id=$1', [
      variant,
    ]);
    await expect(
      db.query("INSERT INTO product_variants VALUES($1,$2,'generated')", [
        randomUUID(),
        code,
      ]),
    ).rejects.toMatchObject({ code: '23505' });
  });
  it('protects unused internal digits against manual capture/import and refuses invented provenance', async () => {
    await expect(
      db.query("INSERT INTO product_variants VALUES($1,$2,'manual')", [
        randomUUID(),
        internalBarcode(900000n),
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      db.query("INSERT INTO product_variants VALUES($1,'123','generated')", [
        randomUUID(),
      ]),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('keeps recovered catalogs fail closed when the global reservation ledger is absent', async () => {
    const request = randomUUID();
    const result = await service.reserve('recovered', request, 'single');
    await db.query('UPDATE barcode_allocator SET frozen=true');
    expect(await service.reserve('recovered', request, 'single')).toEqual(
      result,
    );
    await expect(
      service.reserve('recovered', randomUUID(), 'block'),
    ).rejects.toThrow('registro global');
    await db.query('UPDATE barcode_allocator SET frozen=false');
  });
  it('restores lost reservations after PostgreSQL counter rollback and rejects database-only clones', async () => {
    const first = await service.reserve('restore', randomUUID(), 'block');
    await db.query('UPDATE barcode_allocator SET next_value=1');
    const second = await service.reserve('restore_new', randomUUID(), 'block');
    expect(BigInt(second.range_start) > BigInt(first.range_end)).toBe(true);
    const clone = new BarcodeReservationService(
      db,
      new BarcodeAllocationFence(join(ledgerDirectory, 'absent.json')),
    );
    await expect(clone.reserve('clone', randomUUID(), 'block')).rejects.toThrow(
      'registro externo',
    );
  });
  it('resolves a reservation whose PG commit failed after the external intent was flushed', async () => {
    const request = randomUUID();
    const [before] = await db.query<{ next_value: string }[]>(
      'SELECT next_value::text FROM barcode_allocator',
    );
    await db.query(
      "CREATE FUNCTION reject_reservation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'disk/commit failure'; END $$",
    );
    await db.query(
      'CREATE TRIGGER reject_reservation BEFORE INSERT ON barcode_blocks FOR EACH ROW EXECUTE FUNCTION reject_reservation()',
    );
    await expect(
      service.reserve('lost_commit', request, 'single'),
    ).rejects.toThrow('disk/commit failure');
    expect(
      await db.query<unknown[]>(
        'SELECT * FROM barcode_blocks WHERE request_id=$1',
        [request],
      ),
    ).toEqual([]);
    await db.query('DROP TRIGGER reject_reservation ON barcode_blocks');
    const retried = await service.reserve('lost_commit', request, 'single');
    expect(retried.range_start).toBe(before.next_value);
    expect(await service.reserve('lost_commit', request, 'single')).toEqual(
      retried,
    );
  });
  it('permits allocation with an existing restricted catalog writer, without delete privileges', async () => {
    const runtime = await new DataSource({
      type: 'postgres',
      host: '127.0.0.1',
      port: 55439,
      username: runtimeRole,
      database: 'postgres',
      extra: { options: '-c search_path=barcode_test' },
    }).initialize();
    try {
      const limited = new BarcodeReservationService(
        runtime,
        new BarcodeAllocationFence(join(ledgerDirectory, 'ledger.json')),
      );
      await limited.onModuleInit();
      const result = await limited.reserve(
        'restricted_runtime',
        randomUUID(),
        'single',
      );
      expect(result.kind).toBe('single');
      const [privileges] = await runtime.query<{ deletion: boolean }[]>(
        "SELECT has_table_privilege(current_user,'barcode_blocks','DELETE') AS deletion",
      );
      expect(privileges.deletion).toBe(false);
    } finally {
      await runtime.destroy();
    }
  });
  it('logical recovery rebuilds retired labels from accepted event history', async () => {
    const code = internalBarcode(200000n);
    await db.query('DELETE FROM barcode_claims WHERE barcode=$1', [code]);
    await db.query(BARCODE_HISTORY_CLAIMS_SQL);
    expect(
      (
        await db.query<unknown[]>(
          'SELECT * FROM barcode_claims WHERE barcode=$1',
          [code],
        )
      ).length,
    ).toBe(1);
    await expect(
      db.query("INSERT INTO product_variants VALUES($1,$2,'manual')", [
        randomUUID(),
        code,
      ]),
    ).rejects.toMatchObject({ code: '23505' });
  });
  it('versions short reservations and keeps retries and legacy identities unchanged', async () => {
    const request = randomUUID();
    const short = await service.reserve('compact', request, 'single', 2);
    expect(short.barcode).toMatch(/^2900[0-9]{8}$/);
    expect(short.format_version).toBe(2);
    expect(await service.reserve('compact', request, 'single', 2)).toEqual(
      short,
    );
    expect(await service.reserve('compact', request, 'single', 1)).toEqual(
      short,
    );
    const oldRequest = randomUUID();
    const old = await service.reserve(
      'legacy_after_compact',
      oldRequest,
      'single',
    );
    expect(
      await service.reserve('legacy_after_compact', oldRequest, 'single', 2),
    ).toEqual(old);
    expect(old.barcode).toHaveLength(32);
    expect(old.format_version).toBe(1);
    const [counter] = await db.query<{ next_value: string }[]>(
      'SELECT next_value::text FROM barcode_allocator',
    );
    const occupied = internalBarcode(BigInt(counter.next_value) + 7n, 2);
    await db.query('INSERT INTO barcode_claims VALUES($1,$2)', [
      occupied,
      randomUUID(),
    ]);
    const block = await service.reserve(
      'compact_skip',
      randomUUID(),
      'block',
      2,
    );
    expect(BigInt(block.range_end) - BigInt(block.range_start)).toBe(99n);
    expect(BigInt(block.range_start)).toBeGreaterThan(
      BigInt(counter.next_value) + 7n,
    );
  });
  it('credits offline compact consumption by version and never the short alias of a legacy block', async () => {
    const block = await service.reserve(
      'compact_offline',
      randomUUID(),
      'block',
      2,
    );
    const code = internalBarcode(BigInt(block.range_start), 2);
    const variant = randomUUID();
    const wire = {
      product: { name: 'Compact' },
      variants: [
        {
          variant_id: variant,
          name: null,
          barcode: code,
          barcode_source: 'generated',
          barcode_generated_at_ms: 1796000000123,
          sale_price_minor: 100,
          sort_order: 0,
        },
      ],
      dependencies: [],
    };
    const payload = ProductoCreadoPayload.fromJson(wire);
    expect(
      await db.transaction((m) =>
        validateBarcodeAssignments(m, payload, 'foreign'),
      ),
    ).toContain('no acreditada');
    expect(
      await db.transaction((m) =>
        validateBarcodeAssignments(m, payload, 'compact_offline'),
      ),
    ).toBeNull();
    await db.query(
      "INSERT INTO product_variants(variant_id,barcode,barcode_source,barcode_generated_at_ms) VALUES($1,$2,'generated',$3)",
      [variant, code, 1796000000123],
    );
    expect(
      (
        await db.query<{ generated_at_ms: string }[]>(
          'SELECT generated_at_ms FROM barcode_issues WHERE barcode=$1',
          [code],
        )
      )[0].generated_at_ms,
    ).toBe('1796000000123');
    const old = await service.reserve(
      'old_block_owner',
      randomUUID(),
      'block',
      1,
    );
    const forged = ProductoCreadoPayload.fromJson({
      ...wire,
      variants: [
        {
          ...wire.variants[0],
          variant_id: randomUUID(),
          barcode: internalBarcode(BigInt(old.range_start), 2),
        },
      ],
    });
    expect(
      await db.transaction((m) =>
        validateBarcodeAssignments(m, forged, 'old_block_owner'),
      ),
    ).toContain('no acreditada');
    const unissued = internalBarcode(BigInt(block.range_start) + 1n, 2);
    const manual = ProductoCreadoPayload.fromJson({
      ...wire,
      variants: [
        {
          ...wire.variants[0],
          variant_id: randomUUID(),
          barcode: unissued,
          barcode_source: 'manual',
          barcode_generated_at_ms: null,
        },
      ],
    });
    expect(
      await db.transaction((m) =>
        validateBarcodeAssignments(m, manual, 'compact_offline'),
      ),
    ).toContain('reservado');
    await expect(
      db.query(
        "INSERT INTO product_variants(variant_id,barcode,barcode_source) VALUES($1,$2,'manual')",
        [randomUUID(), unissued],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('shares the allocator between competing legacy and compact clients', async () => {
    const replies = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        service.reserve('mixed_' + i, randomUUID(), 'single', i % 2 ? 1 : 2),
      ),
    );
    const values = replies.map((r) => BigInt(r.range_start));
    expect(new Set(values.map(String)).size).toBe(12);
    expect(
      replies.every(
        (r) => r.barcode!.length === (r.format_version === 2 ? 12 : 32),
      ),
    ).toBe(true);
  });
  it('reports compact exhaustion without wrapping or consuming another range', async () => {
    const [prior] = await db.query<{ next_value: string }[]>(
      'SELECT next_value::text FROM barcode_allocator',
    );
    await db.query('UPDATE barcode_allocator SET next_value=99999950');
    try {
      await expect(
        service.reserve('compact_exhausted', randomUUID(), 'block', 2),
      ).rejects.toThrow('agotado');
      expect(
        (
          await db.query<{ next_value: string }[]>(
            'SELECT next_value::text FROM barcode_allocator',
          )
        )[0].next_value,
      ).toBe('99999950');
    } finally {
      await db.query('UPDATE barcode_allocator SET next_value=$1', [
        prior.next_value,
      ]);
    }
  });
  it('rolls back assignments/claims atomically and reports exhaustion', async () => {
    const code = (await service.reserve('rollback', randomUUID(), 'single'))
      .barcode!;
    await expect(
      db.transaction(async (m) => {
        await m.query(
          "INSERT INTO product_variants VALUES($1,$2,'generated')",
          [randomUUID(), code],
        );
        throw Error('abort');
      }),
    ).rejects.toThrow('abort');
    expect(
      await db.query('SELECT * FROM barcode_claims WHERE barcode=$1', [code]),
    ).toEqual([]);
    await db.query('UPDATE barcode_allocator SET next_value=10000000000000000');
    await expect(
      service.reserve('exhausted', randomUUID(), 'single'),
    ).rejects.toThrow('agotado');
  });
});
