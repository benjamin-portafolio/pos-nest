import { AddShortCustomerCardCodes1796774400000 } from '../migrations/1796774400000-AddShortCustomerCardCodes';
import { CustomerLoyaltyProjector } from './customer-loyalty.projector';
import { CreateCustomerLoyalty1796688000000 } from '../migrations/1796688000000-CreateCustomerLoyalty';
import { EventsGateway } from '../events/events.gateway';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { CustomerCardEventHandler } from './customer-card-event.handler';
import {
  CustomerCardBatchIssuedPayload,
  IssuedCard,
} from './payloads/customer-card-batch-issued.payload';
import { LoyaltyProgramSavedPayload } from './payloads/loyalty-program-saved.payload';
import { SyncConflictService } from './sync-conflict.service';
import { SyncService } from './sync.service';
import { PushEventDto } from './dto/push-events.dto';
import { CreateCustomerCards1796601600000 } from '../migrations/1796601600000-CreateCustomerCards';
import { validateRecoveryCustomerCards } from '../recovery/recovery-customer-card-validation';
const integration =
  process.env.RUN_CUSTOMER_CARDS_PG === '1' ? describe : describe.skip;
integration('Tarjetas y programa: PostgreSQL efímero', () => {
  let db: DataSource,
    admin: DataSource,
    handler: CustomerCardEventHandler,
    service: SyncService;
  const schema = `cards_${process.pid}_${Date.now()}`;
  let local = 0;
  const envelope = (
    aggregate: string,
    id: string,
    type: string,
    payload: Record<string, unknown>,
    version = 1,
    sequence: number | null = null,
  ): PushEventDto => ({
    event_id: randomUUID(),
    aggregate_type: aggregate,
    aggregate_id: id,
    event_type: type,
    device_id: 'synthetic-cards',
    user_id: 'test',
    local_sequence: ++local,
    base_version: version,
    base_server_sequence: sequence,
    created_at_local: '2026-12-07T12:00:00.000Z',
    payload,
  });
  const batch = (count = 8, code?: string) => {
    const id = randomUUID();
    return envelope(
      CustomerCardBatchIssuedPayload.aggregateType,
      id,
      CustomerCardBatchIssuedPayload.eventType,
      {
        intent_id: id,
        occurred_at_ms: 1796644800000,
        snapshot: {
          business_name: 'Ñandú Café',
          paper: 'letter',
          layout_version: 1,
          title: 'Tarjeta de cliente frecuente',
          message: 'Presenta esta tarjeta en cada compra',
        },
        cards: Array.from({ length: count }, (_, i) => ({
          id: randomUUID(),
          code:
            code ??
            `TC${BigInt('0x' + randomUUID().replaceAll('-', ''))
              .toString()
              .slice(0, 24)
              .padStart(24, '0')}`,
          position: i,
        })),
      },
    );
  };
  const push = async (e: PushEventDto) =>
    (await service.pushEvents({ device_id: e.device_id, events: [e] }))
      .results[0];
  beforeAll(async () => {
    if (process.env.CUSTOMER_CARDS_PG_PORT !== '55517')
      throw new Error('Solo puerto efímero 55517.');
    const options = {
      type: 'postgres' as const,
      host: '127.0.0.1',
      port: 55517,
      username: 'cards_test',
      database: 'pos_cards_test',
    };
    admin = await new DataSource(options).initialize();
    await admin.query(`CREATE SCHEMA "${schema}"`);
    db = await new DataSource({
      ...options,
      uuidExtension: 'pgcrypto',
      schema,
      extra: { options: `-c search_path=${schema},public` },
      entities: [__dirname + '/../entities/*.entity.ts'],
      synchronize: true,
    }).initialize();
    // Exercise the additive migration, preserving every predecessor table/row.
    await db.query<Record<string, unknown>[]>(
      'DROP TABLE loyalty_movements,customer_card_assignments,customer_cards,customer_card_batches,loyalty_programs',
    );
    await db.query<Record<string, unknown>[]>(
      `INSERT INTO clientes(cliente_id,nombre) VALUES($1,'Conservar')`,
      [randomUUID()],
    );
    await db.query<Record<string, unknown>[]>(
      `CREATE TABLE server_state(singleton boolean PRIMARY KEY DEFAULT true,mode text NOT NULL,active_recovery_id uuid,schema_fingerprint text NOT NULL,revision bigint NOT NULL DEFAULT 0)`,
    );
    await db.query<Record<string, unknown>[]>(
      "INSERT INTO server_state(singleton,mode,schema_fingerprint)VALUES(true,'active','before')",
    );
    await db.query<Record<string, unknown>[]>(
      `CREATE FUNCTION recovery_business_gate() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE current_mode text; BEGIN SELECT mode INTO STRICT current_mode FROM server_state WHERE singleton FOR SHARE; IF current_mode='recovering' THEN RAISE EXCEPTION 'server_recovering' USING ERRCODE='55000'; END IF; RETURN NULL; END $$`,
    );
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    try {
      await new CreateCustomerCards1796601600000().up(runner);
      await runner.rollbackTransaction();
      expect(await runner.hasTable('customer_cards')).toBe(false);
      await runner.startTransaction();
      await new CreateCustomerCards1796601600000().up(runner);
      await runner.commitTransaction();
      await runner.startTransaction();
      await new CreateCustomerLoyalty1796688000000().up(runner);
      await runner.rollbackTransaction();
      expect(await runner.hasTable('customer_cards')).toBe(true);
      expect(await runner.hasTable('loyalty_movements')).toBe(false);
      await runner.startTransaction();
      await new CreateCustomerLoyalty1796688000000().up(runner);
      await runner.commitTransaction();
    } finally {
      await runner.release();
    }
    handler = new CustomerCardEventHandler(new SyncConflictService());
    service = new SyncService(
      db,
      {
        notifyEventsAvailable: () => Promise.resolve(),
      } as unknown as EventsGateway,
      new SyncConflictService(),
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
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      handler,
    );
  });
  afterAll(async () => {
    await db?.destroy();
    if (admin) {
      await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.destroy();
    }
  });
  test('códigos cortos: migración preserva historia, rollback, capacidad y unicidad', async () => {
    const capability = CustomerCardBatchIssuedPayload.shortCodeCapability;
    expect((await service.health()).capabilities).not.toContain(capability);
    const old = batch(1);
    expect((await push(old)).status).toBe('accepted');
    const [before] = await db.query<Record<string, unknown>[]>(
      'SELECT * FROM customer_cards WHERE batch_id=$1',
      [old.aggregate_id],
    );
    await expect(
      db.transaction(async (m) => {
        await new AddShortCustomerCardCodes1796774400000().up(m.queryRunner!);
        expect(await handler.hasShortCodeSchema(m)).toBe(true);
        throw new Error('rollback-short-cards');
      }),
    ).rejects.toThrow('rollback-short-cards');
    expect(await handler.hasShortCodeSchema(db.manager)).toBe(false);
    await db.transaction((m) =>
      new AddShortCustomerCardCodes1796774400000().up(m.queryRunner!),
    );
    expect((await service.health()).capabilities).toContain(capability);
    expect(
      (
        await db.query<Record<string, unknown>[]>(
          'SELECT * FROM customer_cards WHERE batch_id=$1',
          [old.aggregate_id],
        )
      )[0],
    ).toEqual(before);
    const short = batch(1, 'TC123456789012');
    expect((await push(short)).status).toBe('accepted');
    expect((await push(short)).status).toBe('duplicate');
    expect((await push(batch(1, 'TC123456789012'))).status).toBe('conflict');
    for (const code of ['TC12345678901', 'TC1234567890123', 'TCABCDEFGHIJKL']) {
      expect((await push(batch(1, code))).status).toBe('rejected');
    }
    await expect(
      db.transaction((m) =>
        m.query("UPDATE customer_cards SET code='TC123' WHERE batch_id=$1", [
          short.aggregate_id,
        ]),
      ),
    ).rejects.toThrow();
    await validateRecoveryCustomerCards(db.manager);
  });
  test('E2 capacidad física y pérdida de columna no se anuncian como instaladas', async () => {
    expect((await service.health()).capabilities).toContain(
      'customer_loyalty_v1',
    );
    const rollback = new Error('rollback del ensayo');
    await expect(
      db.transaction(async (m) => {
        await m.query('ALTER TABLE loyalty_movements DROP COLUMN state');
        expect(await CustomerLoyaltyProjector.isInstalled(m)).toBe(false);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(await CustomerLoyaltyProjector.isInstalled(db.manager)).toBe(true);
  });
  test('capacidad, recepción 1/8/9/200, repetición, atomicidad y unicidad', async () => {
    expect((await service.health()).capabilities).toContain(
      'customer_cards_v1',
    );
    for (const count of [1, 8, 9, 200]) {
      const e = batch(count);
      const results = await Promise.all([push(e), push(e)]);
      expect(results.map((r) => r.status).sort()).toEqual([
        'accepted',
        'duplicate',
      ]);
      const [b] = await db.query<Record<string, unknown>[]>(
        'SELECT card_count FROM customer_card_batches WHERE id=$1',
        [e.aggregate_id],
      );
      expect(b.card_count).toBe(count);
      expect(
        (
          await db.query<Record<string, unknown>[]>(
            'SELECT id FROM customer_cards WHERE batch_id=$1',
            [e.aggregate_id],
          )
        ).length,
      ).toBe(count);
    }
    const e = batch(1),
      first = await push(e);
    expect(first.status).toBe('accepted');
    const code = (e.payload.cards as IssuedCard[])[0].code;
    const colliding = batch(1, code);
    expect((await push(colliding)).status).toBe('conflict');
    expect(
      await db.query<Record<string, unknown>[]>(
        'SELECT id FROM customer_card_batches WHERE id=$1',
        [colliding.aggregate_id],
      ),
    ).toHaveLength(0);
    expect(
      (await push({ ...e, payload: { ...e.payload, occurred_at_ms: 1 } }))
        .status,
    ).toBe('rejected');
    for (const count of [0, 201])
      expect((await push(batch(count))).status).toBe('rejected');
    const malformed = batch(1);
    (malformed.payload.cards as IssuedCard[])[0].code = '123';
    expect((await push(malformed)).status).toBe('rejected');
    const [client] = await db.query<Record<string, unknown>[]>(
      'SELECT count(*) n FROM clientes',
    );
    expect(client.n).toBe('1');
    for (const t of ['sales', 'inventory_movements', 'cash_movements'])
      expect(
        (
          await db.query<Record<string, unknown>[]>(
            `SELECT count(*) n FROM ${t}`,
          )
        )[0].n,
      ).toBe('0');
    await validateRecoveryCustomerCards(db.manager);
  });
  test('contrato no disponible cuando falta una columna instalada', async () => {
    await expect(
      db.transaction(async (m) => {
        await m.query(
          'ALTER TABLE customer_cards RENAME COLUMN code TO missing_code',
        );
        expect(await handler.isInstalled(m)).toBe(false);
        expect((await handler.apply(m, batch(1))).status).toBe('rejected');
        throw new Error('rollback-capability');
      }),
    ).rejects.toThrow('rollback-capability');
    expect(await handler.isInstalled(db.manager)).toBe(true);
  });
  test('programa versionado sin defaults, concurrencia, base pendiente y recuperación', async () => {
    const program = {
      name: 'Frecuentes',
      rate_micros: 125001,
      target_points: 450,
      benefit: 'Premio capturado',
    };
    const e = envelope(
      LoyaltyProgramSavedPayload.aggregateType,
      LoyaltyProgramSavedPayload.programId,
      LoyaltyProgramSavedPayload.eventType,
      { base_event_id: null, before: null, after: program },
    );
    const root = await push(e);
    expect(root.status).toBe('accepted');
    expect((await push(e)).status).toBe('duplicate');
    const a = envelope(
      e.aggregate_type,
      e.aggregate_id,
      e.event_type,
      {
        base_event_id: e.event_id,
        before: program,
        after: { ...program, name: 'A' },
      },
      1,
      root.server_sequence,
    );
    const b = envelope(
      e.aggregate_type,
      e.aggregate_id,
      e.event_type,
      {
        base_event_id: e.event_id,
        before: program,
        after: { ...program, name: 'B' },
      },
      1,
      root.server_sequence,
    );
    const results = await Promise.all([push(a), push(b)]);
    expect(results.map((r) => r.status).sort()).toEqual([
      'accepted',
      'conflict',
    ]);
    const winner = results[0].status === 'accepted' ? a : b;
    const clear = envelope(
      e.aggregate_type,
      e.aggregate_id,
      e.event_type,
      {
        base_event_id: winner.event_id,
        before: winner.payload.after,
        after: null,
      },
      2,
      null,
    );
    expect((await push(clear)).status).toBe('accepted');
    const [p] = await db.query<Record<string, unknown>[]>(
      'SELECT version,program_json FROM loyalty_programs',
    );
    expect(p).toEqual({ version: 3, program_json: null });
    await validateRecoveryCustomerCards(db.manager);
    await db.query<Record<string, unknown>[]>(
      "UPDATE customer_cards SET code='TC000000000000000000000001' WHERE id=(SELECT id FROM customer_cards LIMIT 1)",
    );
    await expect(validateRecoveryCustomerCards(db.manager)).rejects.toThrow();
  });
});
