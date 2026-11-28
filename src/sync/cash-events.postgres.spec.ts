import { validateRecoveryCash } from '../recovery/recovery-cash-validation';
import { AddSharedCash1795737600000 } from '../migrations/1795737600000-AddSharedCash';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { CashSessionEntity } from '../entities/cash-session.entity';
import { CashMovementEntity } from '../entities/cash-movement.entity';
import { EventEntity } from '../entities/event.entity';
import { FinancialEntryEntity } from '../entities/financial-entry.entity';
import { EventsGateway } from '../events/events.gateway';
import { SyncService } from './sync.service';
import { SyncConflictService } from './sync-conflict.service';
import { CashEventHandler } from './cash-event.handler';
import { FinancialCategoryEventHandler } from './financial-category-event.handler';
import { FinancialEntryEventHandler } from './financial-entry-event.handler';
import { PushEventDto } from './dto/push-events.dto';
import { CreateCashSessions1790337600000 } from '../migrations/1790337600000-CreateCashSessions';
import { CajaCerradaPayload } from './payloads/caja-cerrada.payload';
import { readFileSync } from 'fs';
import { join } from 'path';
const integration =
  process.env.RUN_POSTGRES_INTEGRATION === '1' ? describe : describe.skip;
integration('Caja PostgreSQL temporal, transacciones y causalidad', () => {
  jest.setTimeout(30000);
  let db: DataSource, service: SyncService;
  const handler = new CashEventHandler(new SyncConflictService());
  const device = 'cash-test-' + randomUUID();
  beforeAll(async () => {
    if (!process.env.DATABASE_NAME?.startsWith('pos_cash_test_'))
      throw new Error(
        'Estas pruebas exigen DATABASE_NAME temporal pos_cash_test_*.',
      );
    db = new DataSource({
      type: 'postgres',
      host: process.env.DATABASE_HOST,
      port: Number(process.env.DATABASE_PORT),
      username: process.env.DATABASE_USER,
      password: process.env.DATABASE_PASSWORD,
      database: process.env.DATABASE_NAME,
      synchronize: true,
      entities: [__dirname + '/../entities/*.entity.ts'],
    });
    await db.initialize();
    service = new SyncService(
      db,
      { notifyEventsAvailable: jest.fn() } as unknown as EventsGateway,
      new SyncConflictService(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new FinancialCategoryEventHandler(new SyncConflictService()),
      new FinancialEntryEventHandler(new SyncConflictService()),
      handler,
    );
  });
  afterAll(async () => {
    if (db?.isInitialized) await db.destroy();
  });
  beforeEach(async () => {
    await db.query(
      'TRUNCATE account_balance_baselines,cash_movements,cash_sessions,financial_entries,financial_categories,events,event_refs,sync_conflicts,sync_conflict_participants CASCADE',
    );
  });
  function event(
    type: string,
    id: string,
    payload: Record<string, unknown>,
    writer = device,
  ): PushEventDto {
    return {
      event_id: randomUUID(),
      aggregate_type: type.startsWith('caja_')
        ? 'cash_session'
        : type === 'categoria_financiera_creada'
          ? 'financial_category'
          : 'financial_entry',
      aggregate_id: id,
      event_type: type,
      device_id: writer,
      user_id: 'cash-user',
      created_at_local: new Date().toISOString(),
      base_version: 1,
      payload,
    };
  }
  const push = async (e: PushEventDto) =>
    (await service.pushEvents({ device_id: e.device_id, events: [e] }))
      .results[0];
  async function open(previous: string | null = null) {
    const e = event('caja_abierta', randomUUID(), {
      opening_minor: 10000,
      opened_at_ms: Date.now(),
      previous_close_event_id: previous,
    });
    expect((await push(e)).status).toBe('accepted');
    return e;
  }
  async function entry(o: PushEventDto, method = 'cash', direction = 'in') {
    const cat = event('categoria_financiera_creada', randomUUID(), {
      name: 'Varios',
      direction,
      nature: 'operating',
    });
    expect((await push(cat)).status).toBe('accepted');
    return event('movimiento_financiero_registrado', randomUUID(), {
      category_id: cat.aggregate_id,
      category_event_id: cat.event_id,
      category_name_snapshot: 'Varios',
      direction,
      nature: 'operating',
      amount_minor: 2500,
      currency: 'MXN',
      method,
      occurred_at_ms: Date.now(),
      notes: null,
      reference: null,
      ...(method === 'cash'
        ? {
            cash: {
              session_id: o.aggregate_id,
              opening_event_id: o.event_id,
              movement_id: randomUUID(),
            },
          }
        : {}),
    });
  }
  async function close(o: PushEventDto) {
    const movements = (
      await db.manager.findBy(CashMovementEntity, { sessionId: o.aggregate_id })
    ).map((m) => handler.evidence(m));
    const income = movements
        .filter((m) => m.direction === 'in')
        .reduce((s, m) => s + BigInt(m.amountMinor), 0n),
      expense = movements
        .filter((m) => m.direction === 'out')
        .reduce((s, m) => s + BigInt(m.amountMinor), 0n),
      expected = 10000n + income - expense;
    return event('caja_cerrada', o.aggregate_id, {
      opening_event_id: o.event_id,
      closed_at_ms: Date.now(),
      counted_minor: 10000,
      income_minor: income.toString(),
      expense_minor: expense.toString(),
      expected_minor: expected.toString(),
      difference_minor: (10000n - expected).toString(),
      notes: null,
      movements: movements.map((m) => m.toJson()),
    });
  }
  test('fixtures compartidos y rechazo de totales divergentes', () => {
    const root =
      process.env.CASH_FIXTURES_DIR ??
      '/Users/benjamin/Library/CloudStorage/GoogleDrive-benjamin94833@gmail.com/My Drive/Projects/POS/analisis /08 - Roadmap/Caja/Fixtures';
    const valid = CajaCerradaPayload.fromJson(
      JSON.parse(
        readFileSync(join(root, 'close-valid.json'), 'utf8'),
      ) as Record<string, unknown>,
    );
    valid.verify('10000', valid.movements);
    const invalid = CajaCerradaPayload.fromJson(
      JSON.parse(
        readFileSync(join(root, 'close-wrong-total.json'), 'utf8'),
      ) as Record<string, unknown>,
    );
    expect(() => invalid.verify('10000', invalid.movements)).toThrow();
  });
  test('event_id con contenido distinto se rechaza sin mutar caja', async () => {
    const o = await open();
    expect(
      (await push({ ...o, payload: { ...o.payload, opening_minor: 999 } }))
        .status,
    ).toBe('rejected');
    expect(
      (
        await db.manager.findOneByOrFail(CashSessionEntity, {
          id: o.aggregate_id,
        })
      ).openingMinor,
    ).toBe('10000');
  });
  test('apertura repetida y dos aperturas concurrentes, una sola abierta', async () => {
    const a = event('caja_abierta', randomUUID(), {
      opening_minor: 0,
      opened_at_ms: 1,
    });
    const b = { ...a, event_id: randomUUID(), aggregate_id: randomUUID() };
    const r = await Promise.all([push(a), push(b)]);
    expect(r.map((x) => x.status).sort()).toEqual(['accepted', 'conflict']);
    expect((await push(a)).status).toBe('duplicate');
    expect(
      await db.manager.count(CashSessionEntity, { where: { status: 'open' } }),
    ).toBe(1);
  });
  test('cash in/out, transfer excluido, corte recalculado, reintento y tardío conservado', async () => {
    const o = await open();
    const incoming = await entry(o),
      outgoing = await entry(o, 'cash', 'out'),
      transfer = await entry(o, 'transfer');
    for (const e of [incoming, outgoing, transfer])
      expect((await push(e)).status).toBe('accepted');
    expect(await db.manager.count(CashMovementEntity)).toBe(2);
    const c = await close(o);
    expect((await push(c)).status).toBe('accepted');
    expect((await push(c)).original_sync_status).toBe('synced');
    const session = await db.manager.findOneByOrFail(CashSessionEntity, {
      id: o.aggregate_id,
    });
    expect(session.expectedMinor).toBe('10000');
    expect(session.countedMinor).toBe('10000');
    const late = await entry(o);
    expect((await push(late)).status).toBe('conflict');
    expect(
      (
        await db.manager.findOneByOrFail(EventEntity, {
          eventId: late.event_id,
        })
      ).payload,
    ).toEqual(late.payload);
    expect(await db.manager.count(CashMovementEntity)).toBe(2);
    const next = await open(c.event_id);
    expect(next.aggregate_id).not.toBe(o.aggregate_id);
  });
  test('cierre antes de dependencia queda pending y acepta retry tras recibir operación', async () => {
    const o = await open(),
      e = await entry(o),
      c = await close(o);
    const cash = e.payload.cash as Record<string, string>;
    c.payload = {
      ...c.payload,
      income_minor: '2500',
      expected_minor: '12500',
      difference_minor: '-2500',
      movements: [
        {
          movement_id: cash.movement_id,
          event_id: e.event_id,
          direction: 'in',
          amount_minor: 2500,
          source_type: 'financial_entry',
          source_id: e.aggregate_id,
        },
      ],
    };
    expect((await push(c)).status).toBe('pending');
    expect(
      await db.manager.existsBy(EventEntity, { eventId: c.event_id }),
    ).toBe(false);
    expect((await push(e)).status).toBe('accepted');
    expect((await push(c)).status).toBe('accepted');
  });
  test('dependencia conflictiva y segundo escritor nunca aceptan cierre ni operación', async () => {
    const o = await open(),
      e = await entry(o);
    e.device_id = 'other-device';
    expect((await push(e)).status).toBe('conflict');
    const c = await close(o),
      cash = e.payload.cash as Record<string, string>;
    c.payload.movements = [
      {
        movement_id: cash.movement_id,
        event_id: e.event_id,
        direction: 'in',
        amount_minor: 2500,
        source_type: 'financial_entry',
        source_id: e.aggregate_id,
      },
    ];
    expect((await push(c)).status).toBe('conflict');
    expect(
      (
        await db.manager.findOneByOrFail(CashSessionEntity, {
          id: o.aggregate_id,
        })
      ).status,
    ).toBe('open');
  });
  test('concurrencia operación/cierre no cambia un corte aceptado', async () => {
    const o = await open(),
      e = await entry(o),
      c = await close(o);
    const [operation, closing] = await Promise.all([push(e), push(c)]);
    expect([operation.status, closing.status].sort()).toEqual([
      'accepted',
      'conflict',
    ]);
    const session = await db.manager.findOneByOrFail(CashSessionEntity, {
      id: o.aggregate_id,
    });
    if (session.status === 'closed')
      expect(await db.manager.count(CashMovementEntity)).toBe(0);
    else expect(await db.manager.count(CashMovementEntity)).toBe(1);
  });
  test('corte con lista incompleta o total alterado no es aceptado', async () => {
    const o = await open(),
      e = await entry(o);
    expect((await push(e)).status).toBe('accepted');
    const c = await close(o);
    c.payload.expected_minor = '99999';
    expect((await push(c)).status).toBe('conflict');
    const d = await close(o);
    d.payload.movements = [];
    expect((await push(d)).status).toBe('conflict');
    expect(await db.manager.count(FinancialEntryEntity)).toBe(1);
  });
  test('migración aditiva y down protegido en esquema temporal', async () => {
    const r = db.createQueryRunner();
    await r.connect();
    await r.startTransaction();
    try {
      await r.query('CREATE SCHEMA cash_migration_temp');
      await r.query('SET LOCAL search_path TO cash_migration_temp');
      await r.query(
        'CREATE TABLE sale_payments(payment_id uuid PRIMARY KEY); CREATE TABLE customer_payments(id uuid PRIMARY KEY); CREATE TABLE financial_entries(id uuid PRIMARY KEY)',
      );
      const migration = new CreateCashSessions1790337600000();
      await migration.up(r);
      await r.query(
        "INSERT INTO cash_sessions(id,device_id,opened_by_user_id,status,opened_at_ms,opening_minor) VALUES ($1,'device','user','open',1,0)",
        [randomUUID()],
      );
      await expect(migration.down(r)).rejects.toThrow('historial');
      await r.query('DELETE FROM cash_sessions');
      await migration.down(r);
    } finally {
      await r.rollbackTransaction();
      await r.release();
    }
  });
  describe('caja compartida', () => {
    async function sharedOpen() {
      const e = event('caja_abierta', randomUUID(), {
        opening_minor: 10000,
        opened_at_ms: Date.now(),
        shared_name: 'Mostrador',
      });
      expect((await push(e)).status).toBe('accepted');
      return e;
    }
    function action(
      o: PushEventDto,
      kind: string,
      writer = device,
      extra: Record<string, unknown> = {},
    ) {
      return event(
        'caja_compartida_actualizada',
        o.aggregate_id,
        { opening_event_id: o.event_id, action: kind, ...extra },
        writer,
      );
    }
    async function subscribe(o: PushEventDto, writer: string) {
      const e = action(o, 'subscribe', writer);
      expect((await push(e)).status).toBe('accepted');
      return e;
    }
    async function finish(o: PushEventDto, writer = device) {
      const ids = (
        await db.query(
          'SELECT e.event_id FROM cash_movements m JOIN events e ON e.event_id=m.created_event_id WHERE m.session_id=$1 AND e.device_id=$2 ORDER BY e.event_id',
          [o.aggregate_id, writer],
        )
      ).map((e: any) => e.event_id);
      const e = action(o, 'finish', writer, { event_ids: ids });
      expect((await push(e)).status).toBe('accepted');
      return e;
    }
    async function proposal(o: PushEventDto, writer = device) {
      const c = await close(o);
      const e = action(o, 'propose', writer, { close: c.payload });
      expect((await push(e)).status).toBe('accepted');
      return e;
    }
    test('un solo fondo, dos escritores, venta tardía y conciliación sin conexión simultánea', async () => {
      const o = await sharedOpen();
      await subscribe(o, 'tablet-b');
      const a = await entry(o);
      expect((await push(a)).status).toBe('accepted');
      await finish(o);
      const count = await proposal(o);
      const frozen = structuredClone(count.payload.close);
      const b = await entry(o);
      b.device_id = 'tablet-b';
      expect((await push(b)).status).toBe('accepted');
      const premature = action(o, 'reconcile', device, {
        proposal_id: count.event_id,
        close: (await close(o)).payload,
      });
      expect((await push(premature)).status).toBe('conflict');
      await finish(o, 'tablet-b');
      const final = action(o, 'reconcile', device, {
        proposal_id: count.event_id,
        close: {
          ...(await close(o)).payload,
          closed_at_ms: (frozen as any).closed_at_ms,
        },
      });
      expect((await push(final)).status).toBe('accepted');
      const state = await db.manager.findOneByOrFail(CashSessionEntity, {
        id: o.aggregate_id,
      });
      await expect(validateRecoveryCash(db.manager)).resolves.toBeUndefined();
      expect(state.expectedMinor).toBe('15000');
      expect(state.countedMinor).toBe('10000');
      expect(state.sharedState!.proposals[count.event_id].close).toEqual(
        frozen,
      );
      expect((await push(final)).status).toBe('duplicate');
      const extra = await entry(o);
      extra.device_id = 'tablet-b';
      expect((await push(extra)).status).toBe('conflict');
    });
    test('participación exclusiva y congelada; no basta enviar una lista incompleta', async () => {
      const o = await sharedOpen();
      await subscribe(o, 'tablet-b');
      const other = event(
        'caja_abierta',
        randomUUID(),
        { opening_minor: 0, opened_at_ms: Date.now() },
        'tablet-b',
      );
      expect((await push(other)).status).toBe('conflict');
      const e = await entry(o);
      expect((await push(e)).status).toBe('accepted');
      expect(
        (await push(action(o, 'finish', device, { event_ids: [] }))).status,
      ).toBe('conflict');
      await finish(o);
      expect((await push(action(o, 'subscribe', 'tablet-c'))).status).toBe(
        'conflict',
      );
    });
    test('cierres concurrentes conservan ambos conteos y requieren selección', async () => {
      const o = await sharedOpen();
      await subscribe(o, 'tablet-b');
      await finish(o);
      await finish(o, 'tablet-b');
      const c = await close(o);
      const a = action(o, 'propose', device, { close: c.payload }),
        b = action(o, 'propose', 'tablet-b', { close: c.payload });
      expect(
        (await Promise.all([push(a), push(b)])).map((x) => x.status),
      ).toEqual(['accepted', 'accepted']);
      const final = action(o, 'reconcile', 'tablet-b', {
        proposal_id: b.event_id,
        close: c.payload,
      });
      expect((await push(final)).status).toBe('accepted');
      const state = (
        await db.manager.findOneByOrFail(CashSessionEntity, {
          id: o.aggregate_id,
        })
      ).sharedState!;
      expect(Object.keys(state.proposals)).toHaveLength(2);
      expect(state.selected_proposal_id).toBe(b.event_id);
    });
    test('excepción exige autorización, conserva corte final y registra dinero recibido después', async () => {
      const o = await sharedOpen();
      await subscribe(o, 'tablet-b');
      await finish(o);
      const count = await proposal(o);
      const e = action(o, 'exception', device, {
        proposal_id: count.event_id,
        reason: 'Tablet B extraviada',
        close: count.payload.close,
      });
      expect((await push(e)).status).toBe('rejected');
      expect(
        (
          await service.pushEvents(
            { device_id: e.device_id, events: [e] },
            true,
          )
        ).results[0].status,
      ).toBe('accepted');
      const late = await entry(o);
      late.device_id = 'tablet-b';
      expect((await push(late)).status).toBe('accepted');
      const state = await db.manager.findOneByOrFail(CashSessionEntity, {
        id: o.aggregate_id,
      });
      await expect(validateRecoveryCash(db.manager)).resolves.toBeUndefined();
      expect(state.expectedMinor).toBe('10000');
      expect(state.sharedState!.missing_devices).toEqual(['tablet-b']);
      expect(await db.manager.count(CashMovementEntity)).toBe(1);
      await finish(o, 'tablet-b');
    });
    test('sin suscripción ni cierre clásico remoto en caja compartida', async () => {
      const o = await sharedOpen(),
        e = await entry(o);
      e.device_id = 'intruso';
      expect((await push(e)).status).toBe('conflict');
      expect((await push(await close(o))).status).toBe('conflict');
    });
  });

  test('migración compartida conserva datos y protege historial al bajar', async () => {
    const runner = db.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      await runner.query('CREATE SCHEMA shared_cash_migration');
      await runner.query('SET LOCAL search_path TO shared_cash_migration');
      await runner.query(
        'CREATE TABLE cash_sessions(id uuid PRIMARY KEY, opening_minor bigint NOT NULL)',
      );
      const id = randomUUID();
      await runner.query('INSERT INTO cash_sessions VALUES($1,1234)', [id]);
      const migration = new AddSharedCash1795737600000();
      await migration.up(runner);
      await migration.up(runner);
      expect(
        (
          await runner.query(
            'SELECT opening_minor,shared_state FROM cash_sessions WHERE id=$1',
            [id],
          )
        )[0],
      ).toEqual({ opening_minor: '1234', shared_state: null });
      await runner.query("UPDATE cash_sessions SET shared_state='{}'::jsonb");
      await expect(migration.down(runner)).rejects.toThrow('historial');
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  });
});
