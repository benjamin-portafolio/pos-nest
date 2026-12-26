import { cashRoundingAdjustment } from './payloads/cash-rounding';
import { CashOperationPayload } from './payloads/cash-operation.payload';
import { CajaCerradaPayload } from './payloads/caja-cerrada.payload';
import { CardPayment } from './payloads/card-payment';
import { ConfirmedSaleHistory } from './payloads/confirmed-sale-history';
import { VariantSupplierEntity } from '../entities/variant-supplier.entity';
import { SupplierEntity } from '../entities/supplier.entity';
import { SaleAdjustmentEntity } from '../entities/sale-adjustment.entity';
import { SaleAdjustmentLineEntity } from '../entities/sale-adjustment-line.entity';
import { SaleCreditReductionEntity } from '../entities/sale-credit-reduction.entity';
const adjustmentEntities = [SaleAdjustmentEntity, SaleAdjustmentLineEntity, SaleCreditReductionEntity];
import { CashSessionEntity } from '../entities/cash-session.entity';
import { CashMovementEntity } from '../entities/cash-movement.entity';
import { FinancialCategoryEntity } from '../entities/financial-category.entity';
import { FinancialEntryEntity } from '../entities/financial-entry.entity';
import { CashEventHandler } from './cash-event.handler';
import { CollectionsReportService } from '../reports/collections-report.service';
import { ClienteEntity } from '../entities/cliente.entity';
import { CreditSaleEntity } from '../entities/credit-sale.entity';
import { CustomerPaymentEntity } from '../entities/customer-payment.entity';
import { CreditAllocationEntity } from '../entities/credit-allocation.entity';
import { ClienteEventHandler } from './cliente-event.handler';
import { AbonoClienteEventHandler } from './abono-cliente-event.handler';
import { CustomerCreditProjector } from './customer-credit.projector';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { EventEntity } from '../entities/event.entity';
import { EventRefEntity } from '../entities/event-ref.entity';
import { SaleEntity } from '../entities/sale.entity';
import { SaleItemEntity } from '../entities/sale-item.entity';
import { SalePaymentEntity } from '../entities/sale-payment.entity';
import { ProductEntity } from '../entities/product.entity';
import { ProductVariantEntity } from '../entities/product-variant.entity';
import { CategoryEntity } from '../entities/category.entity';
import { UnitEntity } from '../entities/unit.entity';
import { InventoryItemEntity } from '../entities/inventory-item.entity';
import { InventoryBalanceEntity } from '../entities/inventory-balance.entity';
import { InventoryMovementEntity } from '../entities/inventory-movement.entity';
import { SyncConflictEntity } from '../entities/sync-conflict.entity';
import { SyncConflictParticipantEntity } from '../entities/sync-conflict-participant.entity';
import { EventSyncStatus } from '../enums/event-sync-status.enum';
import { SaleMode } from '../enums/sale-mode.enum';
import { VentaEventHandler } from './venta-event.handler';
import { SyncConflictService } from './sync-conflict.service';
import { SyncService } from './sync.service';
import { EventsGateway } from '../events/events.gateway';
import { PushEventDto } from './dto/push-events.dto';
import {
  VentaConfirmadaPayload,
  rounded,
} from './payloads/venta-confirmada.payload';

const integration =
  process.env.RUN_POSTGRES_INTEGRATION === '1' ? describe : describe.skip;
integration('Venta efectivo PostgreSQL aislado', () => {
  jest.setTimeout(30000);
  let admin: DataSource, db: DataSource, service: SyncService;
  const schema = `cash_it_${process.pid}_${Date.now()}`;
  const handler = new VentaEventHandler(new SyncConflictService());
  let productId: string,
    variantId: string,
    itemId: string,
    configId: string,
    unitId: string;
  beforeAll(async () => {
    const connection = {
      type: 'postgres' as const,
      host: process.env.DATABASE_HOST,
      port: Number(process.env.DATABASE_PORT),
      username: process.env.DATABASE_USER,
      password: process.env.DATABASE_PASSWORD,
      database: process.env.DATABASE_NAME,
    };
    admin = new DataSource(connection);
    await admin.initialize();
    await admin.query(`CREATE SCHEMA "${schema}"`);
    db = new DataSource({
      ...connection,
      schema,
      extra: { options: '-c search_path='+schema+',public' },
      synchronize: true,
      entities: [
        ...adjustmentEntities,
        SupplierEntity,
        VariantSupplierEntity,
        CashSessionEntity,CashMovementEntity,FinancialCategoryEntity,FinancialEntryEntity,
        ClienteEntity,
        CreditSaleEntity,
        CustomerPaymentEntity,
        CreditAllocationEntity,
        EventEntity,
        EventRefEntity,
        SaleEntity,
        SaleItemEntity,
        SalePaymentEntity,
        ProductEntity,
        ProductVariantEntity,
        CategoryEntity,
        UnitEntity,
        InventoryItemEntity,
        InventoryBalanceEntity,
        InventoryMovementEntity,
        SyncConflictEntity,
        SyncConflictParticipantEntity,
      ],
    });
    await db.initialize();
    service = new SyncService(
      db,
      { notifyEventsAvailable: jest.fn() } as unknown as EventsGateway,
      new SyncConflictService(),
      undefined,
      undefined,
      undefined,
      handler,
      new ClienteEventHandler(new SyncConflictService()),
      new AbonoClienteEventHandler(
        new CustomerCreditProjector(),
        new SyncConflictService(),
      ),
      undefined,undefined,new CashEventHandler(new SyncConflictService()),
    );
  });
  afterAll(async () => {
    if (db?.isInitialized) await db.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.destroy();
    }
  });
  beforeEach(async () => {
    await db.query(
      `TRUNCATE "${schema}".cash_sessions, "${schema}".events, "${schema}".clientes, "${schema}".products, "${schema}".inventory_items, "${schema}".units, "${schema}".sales, "${schema}".sync_conflicts CASCADE`,
    );
    productId = randomUUID();
    variantId = randomUUID();
    itemId = randomUUID();
    configId = randomUUID();
    unitId = randomUUID();
    await db.manager.insert(UnitEntity, {
      unitId,
      code: 'piece',
      name: 'Pieza',
      symbol: 'pza',
      dimension: 'count',
      atomicFactor: '1',
      maxFractionDigits: 0,
      active: true,
    });
    await db.manager.insert(InventoryItemEntity, {
      id: itemId,
      defaultUnitId: unitId,
      name: 'Recurso',
    });
    await db.manager.insert(InventoryBalanceEntity, {
      inventoryItemId: itemId,
      quantityOnHandAtomic: '0',
      quantityAvailableAtomic: '0',
      lastEventId: configId,
    });
    await seedConfiguration('direct', false);
  });
  async function seedConfiguration(
    mode: 'none' | 'direct' | 'recipe',
    measured: boolean,
  ) {
    const saleConfig = measured
      ? {
          mode: 'measured',
          sale_unit_id: unitId,
          price_reference_quantity_atomic: 2,
        }
      : { mode: 'unit' };
    await db.manager.save(ProductEntity, {
      id: productId,
      name: 'Café',
      saleMode: measured ? SaleMode.MEASURED : SaleMode.UNIT,
      saleUnitId: measured ? unitId : null,
      priceReferenceQuantityAtomic: measured ? '2' : null,
    });
    await db.manager.save(ProductVariantEntity, {
      id: variantId,
      productId,
      salePriceMinor: '10000',
      sortOrder: 0,
      inventoryItemId: mode === 'direct' ? itemId : null,
    });
    await db.manager.save(EventEntity, {
      eventId: configId,
      aggregateType: 'product',
      aggregateId: productId,
      eventType: 'producto_creado',
      deviceId: 'tablet',
      userId: 'user',
      createdAtLocal: new Date(),
      syncStatus: EventSyncStatus.SYNCED,
      payload: {
        product: {
          name: 'Café',
          category_id: null,
          sale_configuration: saleConfig,
        },
        variants: [
          {
            variant_id: variantId,
            name: null,
            sale_price_minor: 10000,
            standard_cost_minor: null,
            inventory_item_id: mode === 'direct' ? itemId : null,
            inventory_configuration:
              mode === 'recipe'
                ? {
                    enabled: true,
                    components: [
                      { inventory_item_id: itemId, quantity_atomic: 3 },
                    ],
                  }
                : null,
            sort_order: 0,
          },
        ],
        dependencies: [
          ...(mode === 'none'
            ? []
            : [{ ref_type: 'inventory_item', ref_id: itemId }]),
          ...(measured ? [{ ref_type: 'unit', ref_id: unitId }] : []),
        ],
      },
    });
  }
  function sale(
    mode: 'none' | 'direct' | 'recipe' = 'direct',
    measured = false,
  ): PushEventDto {
    return {
      event_id: randomUUID(),
      aggregate_type: 'sale',
      aggregate_id: randomUUID(),
      event_type: 'venta_confirmada',
      device_id: 'tablet',
      user_id: 'user',
      created_at_local: new Date().toISOString(),
      base_version: 1,
      payload: {
        payment_id: randomUUID(),
        payment_method: 'cash',
        currency: 'MXN',
        total_minor: measured ? 5000 : 10000,
        received_minor: 20000,
        change_minor: measured ? 15000 : 10000,
        dependency_event_ids: [configId],
        lines: [
          {
            sale_item_id: randomUUID(),
            product_id: productId,
            configuration_event_id: configId,
            consumption_mode: mode,
            sale_unit_id: measured ? unitId : null,
            snapshot: {
              variant_id: variantId,
              product_name_snapshot: 'Café',
              variant_name_snapshot: null,
              sale_mode_snapshot: measured ? 'measured' : 'unit',
              quantity: measured ? null : 1,
              measured_quantity_atomic: measured ? 1 : null,
              unit_price_minor: 10000,
              standard_cost_minor_snapshot: 900,
              price_reference_quantity_atomic_snapshot: measured ? 2 : null,
              sale_unit_code_snapshot: measured ? 'piece' : null,
              sale_unit_symbol_snapshot: measured ? 'pza' : null,
              sale_unit_atomic_factor_snapshot: measured ? 1 : null,
            },
            consumptions:
              mode === 'none'
                ? []
                : [
                    {
                      inventory_item_id: itemId,
                      component_atomic: mode === 'recipe' ? 3 : 1,
                      quantity_delta_atomic:
                        mode === 'recipe' ? (measured ? -2 : -3) : -1,
                      movement_id: randomUUID(),
                      movement_type: 'sale_consumption',
                      total_cost_minor: null,
                    },
                  ],
          },
        ],
      },
    };
  }
  const push = async (e: PushEventDto) =>
    (await service.pushEvents({ device_id: e.device_id, events: [e] }))
      .results[0];

  function transfer(reference?: string | null): PushEventDto {
    const e = sale();
    Object.assign(e.payload, {
      payment_method: 'transfer',
      received_minor: 10000,
      change_minor: 0,
      payment_reference: reference,
    });
    return e;
  }
  function v2Sale(priceEventId = configId, mode = 'offer', consumptionMode: 'none'|'direct'|'recipe' = 'direct', measured = false): PushEventDto {
    const e = sale(consumptionMode, measured);
    const line = (e.payload.lines as any[])[0];
    const total = measured ? (mode === 'offer' ? 4000:5000) : (mode === 'offer' ? 8000:10000);
    Object.assign(e.payload, {pricing_contract_version:2, pricing_mode:mode, total_minor:total, change_minor:20000-total});
    Object.assign(line.snapshot, {price_snapshot_version:2, normal_price_minor_snapshot:10000, offer_price_minor_snapshot:8000, effective_price_source:mode, price_selection:'inherit', price_configuration_event_id:priceEventId, unit_price_minor:mode === 'offer' ? 8000:10000});
    e.payload.dependency_event_ids = [...new Set([configId,priceEventId])];
    return e;
  }
  async function knownPrice(): Promise<void> {
    const base = await db.manager.findOneByOrFail(EventEntity,{eventId:configId});
    Object.assign((base.payload.variants as any[])[0],{offer_price_minor:8000,standard_cost_minor:900});
    await db.manager.save(base);
  }
  it.each([false,true])('tarjeta conserva neto, referencia, push/pull y duplicado (extra=%s)', async (charge) => {
    const e=sale();
    const card=CardPayment.calculate(10000,600,charge);
    Object.assign(e.payload,{payment_method:'card',received_minor:card.chargedMinor,change_minor:0,card_payment:card.toJson(),payment_reference:' AUTH-6 '});
    expect((await push(e)).status).toBe('accepted');
    expect((await push(e)).status).toBe('duplicate');
    const p=await db.manager.findOneByOrFail(SalePaymentEntity,{saleId:e.aggregate_id});
    expect(p.method).toBe('card');expect(p.reference).toBe('AUTH-6');
    expect(p.amountMinor).toBe('10000');expect(p.receivedMinor).toBe(String(card.chargedMinor));expect(p.changeMinor).toBe('0');expect(p.cardPayment).toEqual(card.toJson());
    expect(await db.manager.count(SalePaymentEntity)).toBe(1);
    const report=await new CollectionsReportService(db).report(0,Date.now()+10000);
    expect(report.card_minor).toBe(String(card.chargedMinor));expect(report.total_minor).toBe(String(card.chargedMinor));expect(report.transfer_minor).toBe('0');
    const pulled=await service.pullEvents({device_id:'other',since:0});
    expect(pulled.events.find(x=>x.event_id===e.event_id)?.payload.card_payment).toEqual(card.toJson());
    const invalid=sale();Object.assign(invalid.payload,{payment_method:'card',received_minor:card.chargedMinor,change_minor:0,card_payment:{...card.toJson(),net_minor:1}});
    expect(()=>VentaConfirmadaPayload.fromJson(invalid.payload)).toThrow();
    await expect(db.manager.update(SalePaymentEntity,{id:p.id},{cardPayment:{...card.toJson(),net_minor:1}})).rejects.toThrow();
  });
  it.each(['cash', 'transfer', 'credit'])('S4 v2 %s recibe el importe efectivo y conserva costo histórico', async (method) => {
    await knownPrice();
    const e = v2Sale();
    if (method === 'transfer') Object.assign(e.payload, {payment_method: method, received_minor:8000, change_minor:0});
    if (method === 'credit') {
      const c = await customer();
      Object.assign(e.payload, {payment_method: method, payment_id:null, received_minor:0, change_minor:0,
        cliente_id:c.aggregate_id, cliente_event_id:c.event_id, cliente_nombre:'Ana', occurred_at_ms:Date.now(),
        dependency_event_ids:[configId,c.event_id]});
    }
    expect((await push(e)).status).toBe('accepted');
    const line = (await db.manager.find(SaleItemEntity, {where:{saleId:e.aggregate_id}}))[0];
    expect(line.snapshot).toEqual((e.payload.lines as any[])[0]);
    expect((await db.manager.findOneByOrFail(SaleEntity,{id:e.aggregate_id})).totalMinor).toBe('8000');
    if (method === 'credit') {
      expect((await db.manager.findOneByOrFail(CreditSaleEntity,{saleId:e.aggregate_id})).amountMinor).toBe('8000');
      expect(await db.manager.count(SalePaymentEntity)).toBe(0);
    } else {
      expect((await db.manager.findOneByOrFail(SalePaymentEntity,{saleId:e.aggregate_id})).amountMinor).toBe('8000');
    }
  });
  it('oferta v2: evento, proyección, pull y duplicado conservan snapshot; precio actual distinto',async()=>{
    await knownPrice();
    const e=v2Sale();
    await db.manager.update(ProductVariantEntity,{id:variantId},{salePriceMinor:'15000',offerPriceMinor:null,active:false});
    expect((await push(e)).status).toBe('accepted');
    expect((await push(e)).status).toBe('duplicate');
    const stored=await db.manager.findOneByOrFail(SaleItemEntity,{saleId:e.aggregate_id});
    expect(stored.snapshot).toEqual((e.payload.lines as any[])[0]);
    expect((await db.manager.findOneByOrFail(SaleEntity,{id:e.aggregate_id})).pricingMode).toBe('offer');
    expect(await db.manager.count(SalePaymentEntity)).toBe(1);
    const pulled=await service.pullEvents({device_id:'other',since:0});
    expect(pulled.events.find(x=>x.event_id===e.event_id)?.payload).toEqual(expect.objectContaining({pricing_contract_version:2,pricing_mode:'offer',lines:e.payload.lines}));
  });
  it('precio y consumo refieren eventos diferentes aceptados; no compara precios entre ellos',async()=>{
    await knownPrice();
    const old=configId;
    const oldRow=await db.manager.findOneByOrFail(EventEntity,{eventId:old});
    configId=randomUUID();
    const payload=structuredClone(oldRow.payload);
    Object.assign((payload.variants as any[])[0],{sale_price_minor:12000,offer_price_minor:null,standard_cost_minor:999});
    await db.manager.save(EventEntity,{eventId:configId,aggregateType:'product',aggregateId:productId,eventType:'producto_creado',deviceId:'tablet',userId:'user',createdAtLocal:new Date(),syncStatus:EventSyncStatus.SYNCED,payload});
    const e=v2Sale(old);
    expect((await push(e)).status).toBe('accepted');
    expect((await db.manager.findOneByOrFail(InventoryBalanceEntity,{inventoryItemId:itemId})).quantityOnHandAtomic).toBe('-1');
  });
  it('oferta medida por receta conserva cantidad y valida consumo histórico con half-up',async()=>{
    await seedConfiguration('recipe',true);await knownPrice();
    const e=v2Sale(configId,'offer','recipe',true);
    expect((await push(e)).status).toBe('accepted');
    const line=await db.manager.findOneByOrFail(SaleItemEntity,{saleId:e.aggregate_id});
    expect(line.totalMinor).toBe('4000');expect(line.snapshot.snapshot.measured_quantity_atomic).toBe(1);
    expect((await db.manager.findOneByOrFail(InventoryBalanceEntity,{inventoryItemId:itemId})).quantityOnHandAtomic).toBe('-2');
  });
  it('modo offer con precio capturado de evento legado sin oferta usa normal acreditado',async()=>{
    const e=v2Sale();const snapshot=(e.payload.lines as any[])[0].snapshot;
    Object.assign(snapshot,{offer_price_minor_snapshot:null,effective_price_source:'normal',unit_price_minor:10000,standard_cost_minor_snapshot:null});
    Object.assign(e.payload,{total_minor:10000,change_minor:10000});
    expect((await push(e)).status).toBe('accepted');
  });
  it('venta mixta conserva legado sin etiquetarlo y snapshot v2 sin perderlo',async()=>{
    await knownPrice();const e=v2Sale();(e.payload.lines as any[]).push((sale().payload.lines as any[])[0]);
    Object.assign(e.payload,{total_minor:18000,change_minor:2000});
    expect((await push(e)).status).toBe('accepted');
    const lines=await db.manager.find(SaleItemEntity,{where:{saleId:e.aggregate_id},order:{sortOrder:'ASC'}});
    expect(lines[0].snapshot.snapshot.price_snapshot_version).toBe(2);expect(lines[1].snapshot.snapshot.price_snapshot_version).toBeUndefined();
  });
  for(const changed of ['price','cost','offer','foreign','missing','source','dependency']) {
    it(`oferta v2 rechaza manipulación ${changed} sin venta/pago/consumo`,async()=>{
      await knownPrice();const e=v2Sale();const line=(e.payload.lines as any[])[0];
      if(changed==='price') line.snapshot.normal_price_minor_snapshot=10001;
      if(changed==='cost') line.snapshot.standard_cost_minor_snapshot=901;
      if(changed==='offer') line.snapshot.offer_price_minor_snapshot=7999;
      if(changed==='foreign') {const base=await db.manager.findOneByOrFail(EventEntity,{eventId:configId});base.aggregateId=randomUUID();await db.manager.save(base);}
      if(changed==='missing') {line.snapshot.price_configuration_event_id=randomUUID();(e.payload.dependency_event_ids as string[]).push(line.snapshot.price_configuration_event_id);}
      if(changed==='source') line.snapshot.effective_price_source='normal';
      if(changed==='dependency') {line.snapshot.price_configuration_event_id=randomUUID();}
      expect(['rejected','conflict']).toContain((await push(e)).status);
      expect(await db.manager.count(SaleEntity)).toBe(0);expect(await db.manager.count(SalePaymentEntity)).toBe(0);expect(await db.manager.count(InventoryMovementEntity)).toBe(0);
    });
  }
  for (const selection of ['normal','offer','manual']) {
    it(`S2 v3 ${selection}: histórica tardía, proyección, pull y retry único`, async()=>{
      await knownPrice();
      const mode=selection==='normal'?'offer':'normal';
      const e=v2Sale(configId,mode);const l=(e.payload.lines as any[])[0];
      const price=selection==='normal'?10000:selection==='offer'?8000:9200;
      Object.assign(e.payload,{pricing_contract_version:3,total_minor:price,change_minor:20000-price});
      Object.assign(l.snapshot,{price_snapshot_version:3,price_selection:selection,effective_price_source:selection,unit_price_minor:price,
        manual_price_metadata:selection==='manual'?{operation_id:randomUUID(),user_id:'original-owner',device_id:'offline-device',changed_at_ms:1797500000000,reason:null}:null});
      await db.manager.update(ProductVariantEntity,{id:variantId},{salePriceMinor:'15000',offerPriceMinor:null});
      expect((await push(e)).status).toBe('accepted');expect((await push(e)).status).toBe('duplicate');
      expect((await db.manager.findOneByOrFail(SaleItemEntity,{saleId:e.aggregate_id})).snapshot).toEqual(l);
      expect((await db.manager.findOneByOrFail(SaleEntity,{id:e.aggregate_id})).pricingContractVersion).toBe(3);
      expect(await db.manager.count(SalePaymentEntity)).toBe(1);expect(await db.manager.count(InventoryMovementEntity)).toBe(1);
      const pulled=await service.pullEvents({device_id:'other',since:0});expect(pulled.events.find(x=>x.event_id===e.event_id)?.payload).toEqual(e.payload);
    });
  }
  it('S2 v3 mixta legado/v2/v3 conserva selecciones sin duplicar efectos',async()=>{
    await knownPrice();const e=v2Sale(configId,'normal');const lines=e.payload.lines as any[];
    const legacy=(sale('direct').payload.lines as any[])[0];const manual=JSON.parse(JSON.stringify(lines[0]));manual.sale_item_id=randomUUID();manual.consumptions[0].movement_id=randomUUID();
    Object.assign(manual.snapshot,{price_snapshot_version:3,price_selection:'manual',effective_price_source:'manual',unit_price_minor:9200,manual_price_metadata:{operation_id:randomUUID(),user_id:'u',device_id:'d',changed_at_ms:1797500000000,reason:null}});
    lines.push(legacy,manual);Object.assign(e.payload,{pricing_contract_version:3,total_minor:29200,received_minor:30000,change_minor:800});
    for (const [i,line] of lines.entries()) expect({i,error:await ConfirmedSaleHistory.validateHistory(db.manager,line)}).toEqual({i,error:null});
    expect(await push(e)).toEqual(expect.objectContaining({status:'accepted'}));expect((await push(e)).status).toBe('duplicate');
    const stored=await db.manager.find(SaleItemEntity,{where:{saleId:e.aggregate_id},order:{sortOrder:'ASC'}});expect(stored.map(l=>l.snapshot)).toEqual(lines);
    expect(await db.manager.count(SalePaymentEntity)).toBe(1);expect(await db.manager.count(InventoryMovementEntity)).toBe(3);
  });
  it('S2 v3 manual mantiene historia de precio separada del consumo', async()=>{
    await knownPrice();const priceId=configId;const original=await db.manager.findOneByOrFail(EventEntity,{eventId:priceId});
    configId=randomUUID();const payload=JSON.parse(JSON.stringify(original.payload));
    Object.assign(payload.variants[0],{sale_price_minor:15000,offer_price_minor:null,standard_cost_minor:999});
    await db.manager.save(EventEntity,{eventId:configId,aggregateType:'product',aggregateId:productId,eventType:'producto_creado',deviceId:'tablet',userId:'user',createdAtLocal:new Date(),syncStatus:EventSyncStatus.SYNCED,payload});
    const e=v2Sale(priceId,'normal');const l=(e.payload.lines as any[])[0];
    Object.assign(e.payload,{pricing_contract_version:3,total_minor:9200,change_minor:10800});
    Object.assign(l.snapshot,{price_snapshot_version:3,price_selection:'manual',effective_price_source:'manual',unit_price_minor:9200,manual_price_metadata:{operation_id:randomUUID(),user_id:'seller-original',device_id:'offline-original',changed_at_ms:1797500000000,reason:null}});
    expect((await push(e)).status).toBe('accepted');
    const saved=await db.manager.findOneByOrFail(SaleItemEntity,{saleId:e.aggregate_id});expect(saved.snapshot.configuration_event_id).toBe(configId);expect(saved.snapshot.snapshot.price_configuration_event_id).toBe(priceId);
    expect(saved.snapshot.snapshot.standard_cost_minor_snapshot).toBe(900);
  });
  it('S2 manual no exime costo histórico ni genera efectos al rechazar',async()=>{
    await knownPrice();const e=v2Sale(configId,'normal');const l=(e.payload.lines as any[])[0];
    Object.assign(e.payload,{pricing_contract_version:3,total_minor:9200,change_minor:10800});
    Object.assign(l.snapshot,{price_snapshot_version:3,price_selection:'manual',effective_price_source:'manual',unit_price_minor:9200,standard_cost_minor_snapshot:901,manual_price_metadata:{operation_id:randomUUID(),user_id:'u',device_id:'d',changed_at_ms:1797500000000,reason:null}});
    expect(['rejected','conflict']).toContain((await push(e)).status);expect(await db.manager.count(SaleEntity)).toBe(0);expect(await db.manager.count(SalePaymentEntity)).toBe(0);expect(await db.manager.count(InventoryMovementEntity)).toBe(0);
  });
  it('caja: sale_payment aplicado sin cambio y abono real, corte por movimientos',async()=>{
    const opening:PushEventDto={event_id:randomUUID(),aggregate_id:randomUUID(),aggregate_type:'cash_session',event_type:'caja_abierta',device_id:'tablet',user_id:'user',created_at_local:new Date().toISOString(),base_version:1,payload:{opening_minor:1000,opened_at_ms:Date.now()}};
    expect((await push(opening)).status).toBe('accepted');
    const binding=()=>({session_id:opening.aggregate_id,opening_event_id:opening.event_id,movement_id:randomUUID()});
    const e=sale();e.payload.cash=binding();
    expect((await push(e)).status).toBe('accepted');
    const c=await customer();const abono=payment(c,2000,Date.now());abono.payload.cash=binding();
    expect((await push(abono)).status).toBe('accepted');expect((await push(abono)).status).toBe('duplicate');
    const rows=await db.manager.findBy(CashMovementEntity,{sessionId:opening.aggregate_id});expect(rows).toHaveLength(2);
    expect(rows.find(r=>r.salePaymentId===e.payload.payment_id)!.amountMinor).toBe('10000');expect(rows.find(r=>r.customerPaymentId===abono.aggregate_id)!.amountMinor).toBe('2000');
    const cashHandler=new CashEventHandler(new SyncConflictService());
    const closing={...opening,event_id:randomUUID(),event_type:'caja_cerrada',payload:{opening_event_id:opening.event_id,closed_at_ms:Date.now(),counted_minor:13000,income_minor:'12000',expense_minor:'0',expected_minor:'13000',difference_minor:'0',movements:rows.map(r=>cashHandler.evidence(r).toJson())}};
    expect((await push(closing)).status).toBe('accepted');
    expect((await db.manager.findOneByOrFail(CashSessionEntity,{id:opening.aggregate_id})).expectedMinor).toBe('13000');
  });
  it.each([undefined, null, '', '   ', '  REF-BANK  ', 'x'.repeat(500)])(
    'transferencia conserva referencia %s durante reintento y pull',
    async (reference) => {
      const e = transfer(reference);
      expect((await push(e)).status).toBe('accepted');
      expect((await push(e)).status).toBe('duplicate');
      const p = await db.manager.findOneByOrFail(SalePaymentEntity, {
        saleId: e.aggregate_id,
      });
      expect(p.method).toBe('transfer');
      expect(p.reference).toBe(reference?.trim() || null);
      expect(p.amountMinor).toBe('10000');
      expect(p.receivedMinor).toBe('10000');
      expect(p.changeMinor).toBe('0');
      const pulled = (await service.pullEvents({ since: 0 })).events.find(
        (v) => v.event_id === e.event_id,
      )!;
      const payload = VentaConfirmadaPayload.fromJson(pulled.payload);
      expect(payload.paymentMethod).toBe('transfer');
      expect(payload.paymentReference).toBe(reference?.trim() || null);
      expect(await db.manager.count(SalePaymentEntity)).toBe(1);
      expect(await db.manager.count(InventoryMovementEntity)).toBe(1);
    },
  );
  it('transferencia concurrente y rollback preservan unicidad de pago y consumo', async () => {
    const e = transfer('BANK');
    const spy = jest
      .spyOn(
        handler as unknown as { saveRefs: () => Promise<void> },
        'saveRefs',
      )
      .mockRejectedValueOnce(new Error('injected'));
    expect((await push(e)).status).toBe('pending');
    spy.mockRestore();
    expect(await db.manager.count(SalePaymentEntity)).toBe(0);
    expect(await db.manager.count(InventoryMovementEntity)).toBe(0);
    expect(
      await db.manager.findOneBy(EventEntity, { eventId: e.event_id }),
    ).toBeNull();
    const second = { ...transfer(), aggregate_id: e.aggregate_id };
    expect(
      (await Promise.all([push(e), push(second)])).map((r) => r.status).sort(),
    ).toEqual(['accepted', 'conflict']);
    expect(await db.manager.count(SalePaymentEntity)).toBe(1);
    expect(await db.manager.count(InventoryMovementEntity)).toBe(1);
  });
  it('reporte combina pagos y abonos por fecha de recepción sin contar aplicaciones', async () => {
    const c = await customer();
    const before = Date.UTC(2026, 8, 20),
      day = Date.UTC(2026, 8, 21),
      end = day + 86400000;
    const advance = payment(c, 5000, before);
    advance.payload.method = 'transfer';
    const cash = sale();
    cash.created_at_local = new Date(day).toISOString();
    const bank = transfer('DIRECT');
    bank.created_at_local = new Date(day + 1000).toISOString();
    const abono = payment(c, 1000, day + 2000);
    abono.payload.method = 'transfer';
    abono.payload.reference = 'ABONO';
    for (const e of [
      advance,
      credit(c, 2000, day),
      credit(c, 2000, day + 1),
      cash,
      bank,
      abono,
    ])
      expect((await push(e)).status).toBe('accepted');
    expect(await db.manager.count(CreditAllocationEntity)).toBe(2);
    const reports = new CollectionsReportService(db);
    const report = await reports.report(day, end);
    expect(report.cash_minor).toBe('10000');
    expect(report.transfer_minor).toBe('11000');
    expect(report.total_minor).toBe('21000');
    expect(report.movements).toHaveLength(3);
    expect(
      report.movements.find((m) => m.origin === 'customer_payment'),
    ).toMatchObject({
      id: abono.aggregate_id,
      reference: 'ABONO',
      user_id: 'user',
      device_id: 'tablet',
      cliente_nombre: 'Ana',
    });
    expect((await reports.report(before, day)).total_minor).toBe('5000');
    expect((await reports.report(end, end + 1000)).total_minor).toBe('0');
    await expect(reports.report(end, day)).rejects.toThrow('Período inválido');
  });
  it.each(['none', 'direct', 'recipe'] as const)(
    'persiste %s unit y measured, redondeo y saldo negativo',
    async (mode) => {
      for (const measured of [false, true]) {
        await seedConfiguration(mode, measured);
        const e = sale(mode, measured),
          result = await push(e);
        expect(result.status).toBe('accepted');
        const payment = await db.manager.findOneByOrFail(SalePaymentEntity, {
          saleId: e.aggregate_id,
        });
        expect(payment.receivedMinor).toBe('20000');
        expect(payment.amountMinor).toBe(measured ? '5000' : '10000');
      }
      const movements = await db.manager.find(InventoryMovementEntity);
      expect(movements).toHaveLength(mode === 'none' ? 0 : 2);
      expect(movements.every((m) => m.totalCostMinor === null)).toBe(true);
      expect(
        (
          await db.manager.findOneByOrFail(InventoryBalanceEntity, {
            inventoryItemId: itemId,
          })
        ).quantityOnHandAtomic,
      ).toBe(mode === 'none' ? '0' : mode === 'recipe' ? '-5' : '-2');
    },
  );
  it('respuesta perdida: reintento, pull y confirmación con otro evento', async () => {
    const e = sale();
    expect((await push(e)).status).toBe('accepted');
    const retry = await push(e);
    expect(retry.status).toBe('duplicate');
    expect(retry.original_sync_status).toBe('synced');
    const another = { ...sale(), aggregate_id: e.aggregate_id };
    expect((await push(another)).status).toBe('conflict');
    expect((await push(another)).original_sync_status).toBe('conflict');
    const pull = await service.pullEvents({ since: 0 });
    expect(pull.events.some((v) => v.event_id === e.event_id)).toBe(true);
    expect(await db.manager.count(SalePaymentEntity)).toBe(1);
    expect(await db.manager.count(InventoryMovementEntity)).toBe(1);
  });
  it.each([49,50,12549,12550,12570,12600])('redondeo %s conserva venta y pago; cierre usa efectivo real', async (amount) => {
    const open: PushEventDto = {
      event_id: randomUUID(), aggregate_id: randomUUID(), aggregate_type: 'cash_session',
      event_type: 'caja_abierta', device_id: 'tablet', user_id: 'user',
      created_at_local: new Date().toISOString(), base_version: 1,
      payload: {opening_minor: 10000, opened_at_ms: Date.now(), previous_close_event_id: null},
    };
    expect((await push(open)).status).toBe('accepted');
    const e = sale();
    const adjustment = cashRoundingAdjustment(amount), charged = amount + adjustment;
    const lines = e.payload.lines as {snapshot: Record<string,unknown>}[];
    lines[0].snapshot.unit_price_minor = amount;
    e.payload.total_minor = amount;
    e.payload.received_minor = 20000;
    e.payload.change_minor = 20000 - charged;
    e.payload.cash_rounding_minor = adjustment;
    if (charged > 0) e.payload.cash = {session_id: open.aggregate_id, opening_event_id: open.event_id, movement_id: randomUUID()};
    expect(VentaConfirmadaPayload.fromJson(e.payload).cashAmountMinor).toBe(charged);
    expect((await push(e)).status).toBe('accepted');
    expect((await push(e)).status).toBe('duplicate');
    const payment = await db.manager.findOneByOrFail(SalePaymentEntity, {saleId: e.aggregate_id});
    expect(payment.amountMinor).toBe(String(amount));
    expect(payment.cashRoundingMinor).toBe(adjustment);
    expect(payment.changeMinor).toBe(String(20000 - charged));
    expect((await db.manager.findOneByOrFail(SaleEntity,{id:e.aggregate_id})).totalMinor).toBe(String(amount));
    const rows = await db.manager.find(CashMovementEntity);
    expect(rows.reduce((n,r) => n+Number(r.amountMinor),0)).toBe(charged);
    const cash = CashOperationPayload.fromEvent(e);
    const movements = cash ? [{movement_id: cash.cash.movementId,event_id:e.event_id,direction:'in',source_type:'sale_payment',source_id: payment.id,amount_minor:charged}] : [];
    const close = CajaCerradaPayload.fromJson({opening_event_id:open.event_id, closed_at_ms:Date.now(), counted_minor:10000+charged,income_minor:String(charged), expense_minor:'0', expected_minor:String(10000+charged),difference_minor:'0',notes:null,movements});
    const closing: PushEventDto = {...open, event_id: randomUUID(), event_type:'caja_cerrada',payload:close.toJson()};
    expect((await push(closing)).status).toBe('accepted');
    expect((await db.manager.findOneByOrFail(CashSessionEntity,{id:open.aggregate_id})).expectedMinor).toBe(String(10000+charged));
    const pull = await service.pullEvents({since:0});
    const pulled = pull.events.find(v=>v.event_id===e.event_id)!;
    expect(VentaConfirmadaPayload.fromJson(pulled.payload).cashRoundingMinor).toBe(adjustment);
  });
  it('ventas concurrentes sin pérdida de saldo ni conflictos por versión', async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, () => push(sale())),
    );
    expect(results.every((r) => r.status === 'accepted')).toBe(true);
    expect(
      (
        await db.manager.findOneByOrFail(InventoryBalanceEntity, {
          inventoryItemId: itemId,
        })
      ).quantityOnHandAtomic,
    ).toBe('-12');
    expect(await db.manager.count(SalePaymentEntity)).toBe(12);
  });
  it('dos confirmaciones concurrentes del mismo sale_id cobran una vez', async () => {
    const a = sale(),
      b = { ...sale(), aggregate_id: a.aggregate_id };
    expect(
      (await Promise.all([push(a), push(b)])).map((r) => r.status).sort(),
    ).toEqual(['accepted', 'conflict']);
    expect(await db.manager.count(InventoryMovementEntity)).toBe(1);
  });
  it('rollback de evento, refs, venta, pago y saldo ante fallo intermedio', async () => {
    const e = sale();
    const spy = jest
      .spyOn(
        handler as unknown as { saveRefs: () => Promise<void> },
        'saveRefs',
      )
      .mockRejectedValueOnce(new Error('injected'));
    expect((await push(e)).status).toBe('pending');
    spy.mockRestore();
    expect(
      await db.manager.findOneBy(EventEntity, { eventId: e.event_id }),
    ).toBeNull();
    expect(await db.manager.count(SaleEntity)).toBe(0);
    expect(await db.manager.count(SaleItemEntity)).toBe(0);
    expect(await db.manager.count(SalePaymentEntity)).toBe(0);
    expect(await db.manager.count(InventoryMovementEntity)).toBe(0);
    expect(
      (
        await db.manager.findOneByOrFail(InventoryBalanceEntity, {
          inventoryItemId: itemId,
        })
      ).quantityOnHandAtomic,
    ).toBe('0');
  });
  it('acepta historia cobrada tras cambio de precio, receta y desactivación', async () => {
    const e = sale();
    await db.manager.update(
      ProductVariantEntity,
      { id: variantId },
      { active: false, salePriceMinor: '999', inventoryItemId: null },
    );
    await db.manager.update(
      ProductEntity,
      { id: productId },
      { active: false },
    );
    await db.manager.update(
      InventoryItemEntity,
      { id: itemId },
      { active: false },
    );
    expect((await push(e)).status).toBe('accepted');
    expect(
      (await db.manager.findOneByOrFail(SaleEntity, { id: e.aggregate_id }))
        .totalMinor,
    ).toBe('10000');
  });
  it('rechaza manipulación del total/delta y conserva resultado original en duplicados', async () => {
    const e = sale();
    e.payload.total_minor = 2;
    expect((await push(e)).status).toBe('rejected');
    expect((await push(e)).original_sync_status).toBe('rejected');
    const wrong = sale();
    const p = VentaConfirmadaPayload.fromJson(wrong.payload);
    p.lines[0].consumptions[0].component_atomic = 8;
    p.lines[0].consumptions[0].quantity_delta_atomic = -8;
    wrong.payload = p.toJson();
    expect((await push(wrong)).status).toBe('rejected');
    expect(await db.manager.count(SaleEntity)).toBe(0);
  });
  it('dependencia ausente queda en incidencia sin crear proyecciones', async () => {
    const e = sale();
    e.payload.dependency_event_ids = [configId, randomUUID()];
    expect((await push(e)).status).toBe('conflict');
    expect(await db.manager.count(SaleEntity)).toBe(0);
  });
  it('no permite doble movimiento ni pago con IDs reutilizados', async () => {
    const e = sale();
    expect((await push(e)).status).toBe('accepted');
    const other = sale();
    other.payload.payment_id = e.payload.payment_id;
    expect((await push(other)).status).toBe('conflict');
    expect(await db.manager.count(SaleEntity)).toBe(1);
  });
  async function customer() {
    const e: PushEventDto = {
      event_id: randomUUID(),
      aggregate_id: randomUUID(),
      aggregate_type: 'cliente',
      event_type: 'cliente_creado',
      device_id: 'tablet',
      user_id: 'user',
      created_at_local: new Date().toISOString(),
      base_version: 1,
      payload: { nombre: 'Ana', telefono: null },
    };
    expect((await push(e)).status).toBe('accepted');
    return e;
  }
  function credit(c: PushEventDto, amount: number, time: number): PushEventDto {
    const e = sale();
    e.payload = {
      ...e.payload,
      payment_method: 'credit',
      payment_id: null,
      received_minor: 0,
      change_minor: 0,
      total_minor: amount,
      cliente_id: c.aggregate_id,
      cliente_event_id: c.event_id,
      cliente_nombre: 'Ana',
      occurred_at_ms: time,
      dependency_event_ids: [configId, c.event_id],
      lines: (e.payload.lines as { snapshot: Record<string, unknown> }[]).map(
        (l) => ({
          ...l,
          snapshot: { ...l.snapshot, unit_price_minor: amount },
        }),
      ),
    };
    return e;
  }
  function payment(
    c: PushEventDto,
    amount: number,
    time: number,
  ): PushEventDto {
    return {
      event_id: randomUUID(),
      aggregate_id: randomUUID(),
      aggregate_type: 'customer_payment',
      event_type: 'abono_cliente_registrado',
      device_id: 'tablet',
      user_id: 'user',
      base_version: 1,
      created_at_local: new Date().toISOString(),
      payload: {
        cliente_id: c.aggregate_id,
        cliente_event_id: c.event_id,
        amount_minor: amount,
        occurred_at_ms: time,
        method: 'cash',
        reference: null,
        currency: 'MXN',
      },
    };
  }
  it('crédito y abonos FIFO: no crea efectivo y conserva distribución al reintentar', async () => {
    const c = await customer(),
      v1 = credit(c, 2000, 1000),
      v2 = credit(c, 5000, 3000);
    expect((await push(v1)).status).toBe('accepted');
    expect((await push(payment(c, 1000, 2000))).status).toBe('accepted');
    expect((await push(v2)).status).toBe('accepted');
    expect((await push(payment(c, 500, 4000))).status).toBe('accepted');
    const last = payment(c, 1000, 5000);
    expect((await push(last)).status).toBe('accepted');
    expect((await push(last)).status).toBe('duplicate');
    expect(await db.manager.count(SalePaymentEntity)).toBe(0);
    const rows = await db.manager.find(CreditAllocationEntity, {
      where: { paymentId: last.aggregate_id },
    });
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.amountMinor)).toEqual(['500', '500']);
    expect(
      (await db.manager.findOneByOrFail(SaleEntity, { id: v1.aggregate_id }))
        .clienteId,
    ).toBe(c.aggregate_id);
    const refs = await db.manager.find(EventRefEntity, {
      where: { eventId: last.event_id, refType: 'customer_account' },
    });
    expect(refs[0].refId).toBe(c.aggregate_id);
  });
  it('anticipos concurrentes antes de la venta convergen sin sobreaplicar', async () => {
    const c = await customer();
    const p1 = payment(c, 3000, 1000),
      p2 = payment(c, 3000, 2000);
    p2.device_id = 'other-tablet';
    expect(
      (await Promise.all([push(p1), push(p2)])).map((r) => r.status),
    ).toEqual(['accepted', 'accepted']);
    const v = credit(c, 5000, 3000);
    expect((await push(v)).status).toBe('accepted');
    const rows = await db.manager.find(CreditAllocationEntity);
    expect(rows.reduce((n, r) => n + Number(r.amountMinor), 0)).toBe(5000);
    expect(await db.manager.count(CustomerPaymentEntity)).toBe(2);
    expect(
      (
        await db.manager.findOneByOrFail(InventoryBalanceEntity, {
          inventoryItemId: itemId,
        })
      ).quantityOnHandAtomic,
    ).toBe('-1');
  });
  it('rechaza crédito sin cliente y abono inválido sin alterar cuentas', async () => {
    const c = await customer();
    const v = credit(c, 2000, 1000);
    delete v.payload.cliente_id;
    expect((await push(v)).status).toBe('rejected');
    expect((await push(payment(c, 0, 1000))).status).toBe('rejected');
    const missing = payment(c, 1000, 1000);
    missing.payload.cliente_event_id = randomUUID();
    expect((await push(missing)).status).toBe('conflict');
    expect(await db.manager.count(CustomerPaymentEntity)).toBe(0);
    expect(await db.manager.count(CreditSaleEntity)).toBe(0);
  });
  it('pagos fuera de orden y créditos de otra tablet usan el mismo FIFO', async () => {
    const c = await customer(),
      v1 = credit(c, 2000, 1000),
      v2 = credit(c, 5000, 3000);
    const p1 = payment(c, 1000, 2000),
      p2 = payment(c, 500, 4000),
      p3 = payment(c, 1000, 5000);
    for (const e of [p3, v2, p1, v1, p2])
      expect((await push(e)).status).toBe('accepted');
    const rows = await db.manager.find(CreditAllocationEntity, {
      where: { creditId: v1.aggregate_id },
    });
    expect(rows.reduce((n, r) => n + Number(r.amountMinor), 0)).toBe(2000);
    expect(await db.manager.count(CustomerPaymentEntity)).toBe(3);
  });
  it('preflight y pull incluyen movimientos de la cuenta de otra tablet', async () => {
    const c = await customer(),
      v = credit(c, 2000, 1000),
      p = payment(c, 1000, 2000);
    await push(v);
    await push(p);
    const result = await service.preflightEvents({
      device_id: 'other-tablet',
      last_full_pull_server_sequence: 0,
      pending_refs: [
        {
          event_id: randomUUID(),
          event_type: 'abono_cliente_registrado',
          aggregate_type: 'customer_payment',
          aggregate_id: randomUUID(),
          refs: [
            {
              type: 'customer_account',
              id: c.aggregate_id,
              relationship: 'affects',
            },
          ],
        },
      ],
    });
    expect(result.events.map((e) => e.event_id)).toEqual(
      expect.arrayContaining([v.event_id, p.event_id]),
    );
    const pulled = await service.pullEvents({
      device_id: 'other-tablet',
      since: 0,
    });
    expect(pulled.events.map((e) => e.event_id)).toEqual(
      expect.arrayContaining([c.event_id, v.event_id, p.event_id]),
    );
  });
});

describe('aritmética compartida', () => {
  it('redondea half-up una vez y limita el resultado', () => {
    expect(rounded(1, 1, 2)).toBe(1);
    expect(rounded(1, 1, 3)).toBe(0);
    expect(rounded(Number.MAX_SAFE_INTEGER, 1, 1)).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    expect(() => rounded(Number.MAX_SAFE_INTEGER, 2, 1)).toThrow();
  });
});
