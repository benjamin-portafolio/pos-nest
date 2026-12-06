import { ConfigService } from '@nestjs/config';
import { RecoveryAdminGuard } from '../../src/recovery/recovery-admin.guard';
import { SupplierOrderLayoutEventHandler } from '../../src/sync/supplier-order-layout-event.handler';
import { CashEventHandler } from '../../src/sync/cash-event.handler';
import { SupplierOrderEventHandler } from '../../src/sync/supplier-order-event.handler';
import { CreateSupplierOrders1795046400000 } from '../../src/migrations/1795046400000-CreateSupplierOrders';
/** Isolated HTTP target for the Flutter inventory tracking integration test.
 * Run with DATABASE_* explicitly set to a new pos_nest_test_* database.
 * No application .env is loaded and no migrations run.
 */
import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { SyncController } from '../../src/sync/sync.controller';
import { SyncService } from '../../src/sync/sync.service';
import { SyncConflictService } from '../../src/sync/sync-conflict.service';
import { ProductoEventHandler } from '../../src/sync/producto-event.handler';
import { InventoryEventHandler } from '../../src/sync/inventory-event.handler';
import { VentaEventHandler } from '../../src/sync/venta-event.handler';
import { ProveedorEventHandler } from '../../src/sync/proveedor-event.handler';
import { EventsGateway } from '../../src/events/events.gateway';
import { UnitEntity } from '../../src/entities/unit.entity';

async function main() {
  const name = process.env.DATABASE_NAME ?? '';
  if (
    process.env.DATABASE_HOST !== '127.0.0.1' ||
    !name.startsWith('pos_nest_test_')
  ) {
    throw new Error(
      'This harness requires loopback and a pos_nest_test_* database.',
    );
  }
  const schema = `seg_phase3_http_${process.pid}_${Date.now()}`;
  const options = {
    type: 'postgres' as const,
    host: '127.0.0.1',
    port: Number(process.env.DATABASE_PORT),
    username: process.env.DATABASE_USER,
    password: process.env.DATABASE_PASSWORD,
    database: name,
  };
  const admin = await new DataSource(options).initialize();
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const database = await new DataSource({
    ...options,
    schema,
    uuidExtension: 'pgcrypto',
    extra: { options: `-c search_path=${schema},public` },
    entities: [join(__dirname, '../../src/entities/*.entity.ts')],
    synchronize: true,
  }).initialize();
  await database.transaction(async (m) => {
    await m.query(
      'DROP TABLE supplier_receipt_items,supplier_receipts,supplier_order_items,supplier_orders',
    );
    await m.query(
      'ALTER TABLE product_variants DROP COLUMN current_supplier_id, DROP COLUMN target_stock_atomic',
    );
    await new CreateSupplierOrders1795046400000().up(m.queryRunner!);
  });
  await database.manager.save(
    UnitEntity,
    [
      ['1', 'piece', 'Pieza', 'pza', 'count', '1', 0],
      ['2', 'gram', 'Gramo', 'g', 'mass', '1', 0],
      ['3', 'kilogram', 'Kilogramo', 'kg', 'mass', '1000', 3],
      ['4', 'milliliter', 'Mililitro', 'ml', 'volume', '1', 0],
      ['5', 'liter', 'Litro', 'l', 'volume', '1000', 3],
    ].map(([suffix, code, unitName, symbol, dimension, factor, fraction]) => ({
      unitId: `10000000-0000-4000-8000-00000000000${suffix}`,
      code: String(code),
      name: String(unitName),
      symbol: String(symbol),
      dimension: String(dimension),
      atomicFactor: String(factor),
      maxFractionDigits: Number(fraction),
      active: true,
    })),
  );
  const conflicts = new SyncConflictService();
  const service = (gateway: EventsGateway) =>
    new SyncService(
      database,
      gateway,
      conflicts,
      undefined,
      new ProductoEventHandler(conflicts),
      new InventoryEventHandler(conflicts),
      new VentaEventHandler(conflicts),
      undefined,
      undefined,
      undefined,
      undefined,
      new CashEventHandler(conflicts),
      undefined,
      new ProveedorEventHandler(conflicts),
      undefined,
      undefined,
      new SupplierOrderEventHandler(conflicts),
      new SupplierOrderLayoutEventHandler(conflicts),
    );
  @Module({
    controllers: [SyncController],
    providers: [
      { provide: RecoveryAdminGuard, useValue: new RecoveryAdminGuard(new ConfigService({})) },
      EventsGateway,
      { provide: SyncService, useFactory: service, inject: [EventsGateway] },
    ],
  })
  class IntegrationModule {}
  const app = await NestFactory.create(IntegrationModule, {
    logger: ['error'],
  });
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
  writeFileSync(
    process.env.POS_PHASE3_URL_FILE!,
    JSON.stringify({ url, schema }),
  );
  console.log(JSON.stringify({ url, schema, database: name }));
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await app.close();
    await database.destroy();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.destroy();
    process.exit(0);
  };
  process.once('SIGINT', () => void stop());
  process.once('SIGTERM', () => void stop());
}
void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
