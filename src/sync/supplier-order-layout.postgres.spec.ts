import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { SupplierOrderLayoutEventHandler } from './supplier-order-layout-event.handler';
import { SupplierOrderLayoutSavedPayload } from './payloads/supplier-order-layout-saved.payload';
import { SyncConflictService } from './sync-conflict.service';
import { SyncService } from './sync.service';
import { PushEventDto } from './dto/push-events.dto';
import { validateRecoverySupplierOrderLayouts } from '../recovery/recovery-supplier-order-layout-validation';
import { CreateSupplierOrderLayouts1796428800000 } from '../migrations/1796428800000-CreateSupplierOrderLayouts';
const integration =
  process.env.RUN_ORDER_LAYOUT_PG === '1' ? describe : describe.skip;
integration('Orden predeterminado: PostgreSQL aislado', () => {
  let db: DataSource,
    admin: DataSource,
    handler: SupplierOrderLayoutEventHandler,
    service: SyncService;
  const schema = `layout_${process.pid}_${Date.now()}`;
  const supplier = randomUUID(),
    other = randomUUID(),
    product = randomUUID(),
    variants = [randomUUID(), randomUUID(), randomUUID()];
  const creator = randomUUID();
  let local = 0;
  const event = (
    after: string[],
    base: string | null = null,
    before: string[] = [],
    version = 1,
    sequence: number | null = null,
  ): PushEventDto => ({
    event_id: randomUUID(),
    aggregate_type: SupplierOrderLayoutSavedPayload.aggregateType,
    aggregate_id: supplier,
    event_type: SupplierOrderLayoutSavedPayload.eventType,
    device_id: 'layout-test',
    user_id: 'test',
    local_sequence: ++local,
    base_version: version,
    base_server_sequence: sequence,
    created_at_local: '2026-12-05T12:00:00.000Z',
    payload: {
      supplier_id: supplier,
      base_event_id: base,
      before,
      after,
      dependency_event_ids: [creator],
    },
  });
  const push = async (e: PushEventDto) =>
    (await service.pushEvents({ device_id: e.device_id, events: [e] }))
      .results[0];
  beforeAll(async () => {
    if (process.env.ORDER_LAYOUT_PG_PORT !== '55507')
      throw new Error('Solo instancia efímera del ensayo.');
    const options = {
      type: 'postgres' as const,
      host: '127.0.0.1',
      port: 55507,
      username: 'layout_test',
      database: 'pos_layout_test',
    };
    admin = await new DataSource(options).initialize();
    await admin.query(`CREATE SCHEMA "${schema}"`);
    db = await new DataSource({
      ...options,
      schema,
      extra: { options: `-c search_path=${schema},public` },
      entities: [__dirname + '/../entities/*.entity.ts'],
      synchronize: true,
    }).initialize();
    // Exercise the real additive DDL against the prior layout-free schema.
    await db.query(
      'DROP TABLE supplier_order_layout_items,supplier_order_layouts',
    );
    await db.query(
      `CREATE TABLE server_state(singleton boolean PRIMARY KEY DEFAULT true,mode text NOT NULL,active_recovery_id uuid,schema_fingerprint text NOT NULL,revision bigint NOT NULL DEFAULT 0)`,
    );
    await db.query(
      "INSERT INTO server_state(singleton,mode,schema_fingerprint) VALUES(true,'active','before')",
    );
    await db.query(
      `CREATE FUNCTION recovery_business_gate() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE current_mode text; BEGIN SELECT mode INTO STRICT current_mode FROM server_state WHERE singleton FOR SHARE; IF current_mode='recovering' THEN RAISE EXCEPTION 'server_recovering' USING ERRCODE='55000'; END IF; RETURN NULL; END $$`,
    );
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    try {
      await new CreateSupplierOrderLayouts1796428800000().up(runner);
      await runner.commitTransaction();
    } catch (e) {
      await runner.rollbackTransaction();
      throw e;
    } finally {
      await runner.release();
    }
    handler = new SupplierOrderLayoutEventHandler(new SyncConflictService());
    service = new SyncService(
      db,
      { notifyEventsAvailable: async () => {} } as any,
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
      handler,
    );
    await db.query(
      "INSERT INTO suppliers(supplier_id,name) VALUES($1,'Principal'),($2,'Otro')",
      [supplier, other],
    );
    await db.query(
      "INSERT INTO products(product_id,name) VALUES($1,'Bebida')",
      [product],
    );
    for (let i = 0; i < variants.length; i++) {
      await db.query(
        'INSERT INTO product_variants(variant_id,product_id,name,name_key,sale_price_minor,sort_order) VALUES($1,$2,$3,$3,100,$4)',
        [variants[i], product, 'v' + i, i],
      );
      await db.query('INSERT INTO variant_suppliers VALUES($1,$2,100,100)', [
        variants[i],
        supplier,
      ]);
    }
    await db.query(
      "INSERT INTO events(event_id,aggregate_type,aggregate_id,event_type,device_id,user_id,base_version,created_at_local,payload,sync_status) VALUES($1,'product',$2,'producto_creado','layout-test','test',1,now(),'{}','synced')",
      [creator, product],
    );
  }, 60000);
  afterAll(async () => {
    if (db?.isInitialized) await db.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.destroy();
    }
  });
  it('anuncia capacidad, guarda, duplica idempotente y detecta dos dispositivos', async () => {
    expect((await service.health()).capabilities).toContain(
      SupplierOrderLayoutSavedPayload.capability,
    );
    const first = event([...variants].reverse());
    const accepted = await push(first);
    expect(accepted.status).toBe('accepted');
    expect((await push(first)).status).toBe('duplicate');
    expect(
      (await push({ ...first, payload: { ...first.payload, after: variants } }))
        .status,
    ).toBe('rejected');
    const next = event(
      variants,
      first.event_id,
      [...variants].reverse(),
      1,
      accepted.server_sequence,
    );
    const updated = await push(next);
    expect(updated.status).toBe('accepted');
    const stale = event(
      [variants[1], variants[0], variants[2]],
      first.event_id,
      [...variants].reverse(),
      1,
      accepted.server_sequence,
    );
    expect((await push(stale)).status).toBe('conflict');
    const rows = await db.query(
      'SELECT variant_id,position FROM supplier_order_layout_items WHERE layout_id=$1 ORDER BY position',
      [supplier],
    );
    expect(rows.map((r) => r.variant_id)).toEqual(variants);
    const [refs] = await db.query(
      'SELECT count(*)::int n FROM event_refs WHERE event_id=$1',
      [first.event_id],
    );
    expect(refs.n).toBe(5);
    await validateRecoverySupplierOrderLayouts(db.manager);
    await db.query(
      'UPDATE supplier_order_layout_items SET position=position+10 WHERE layout_id=$1',
      [supplier],
    );
    await expect(
      validateRecoverySupplierOrderLayouts(db.manager),
    ).rejects.toThrow();
    await db.query(
      'UPDATE supplier_order_layout_items SET position=position-10 WHERE layout_id=$1',
      [supplier],
    );
    const [head] = await db.query(
      'SELECT version,last_event_id FROM supplier_order_layouts WHERE id=$1',
      [supplier],
    );
    expect(head).toEqual({ version: 2, last_event_id: next.event_id });
  });
  it('rechaza duplicados y variantes ajenas sin modificar el orden', async () => {
    const [head] = await db.query(
      'SELECT * FROM supplier_order_layouts WHERE id=$1',
      [supplier],
    );
    const bad = event(
      [variants[0], variants[0]],
      head.last_event_id,
      variants,
      2,
      Number(head.last_server_sequence),
    );
    expect((await push(bad)).status).toBe('rejected');
    const foreign = event(
      [randomUUID()],
      head.last_event_id,
      variants,
      2,
      Number(head.last_server_sequence),
    );
    expect((await push(foreign)).status).toBe('rejected');
    const rows = await db.query(
      'SELECT variant_id FROM supplier_order_layout_items WHERE layout_id=$1 ORDER BY position',
      [supplier],
    );
    expect(rows.map((r) => r.variant_id)).toEqual(variants);
  });
  it('la compuerta protege los layouts durante recuperación', async () => {
    await db.query("UPDATE server_state SET mode='recovering' WHERE singleton");
    await expect(
      db.query(
        'UPDATE supplier_order_layouts SET version=version+1 WHERE id=$1',
        [supplier],
      ),
    ).rejects.toThrow('server_recovering');
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    await expect(
      new CreateSupplierOrderLayouts1796428800000().up(runner),
    ).rejects.toThrow('Recuperación activa');
    await runner.rollbackTransaction();
    await runner.release();
    await db.query("UPDATE server_state SET mode='active' WHERE singleton");
  });
  it('restricciones impiden posiciones repetidas o negativas y variantes inexistentes', async () => {
    await expect(
      db.query(
        'UPDATE supplier_order_layout_items SET position=-1 WHERE layout_id=$1',
        [supplier],
      ),
    ).rejects.toThrow();
    await expect(
      db.query(
        'UPDATE supplier_order_layout_items SET position=0 WHERE layout_id=$1',
        [supplier],
      ),
    ).rejects.toThrow();
    await expect(
      db.query('INSERT INTO supplier_order_layout_items VALUES($1,$2,9)', [
        supplier,
        randomUUID(),
      ]),
    ).rejects.toThrow();
  });
});
