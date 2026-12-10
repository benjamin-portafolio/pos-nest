import { AddShortCustomerCardCodes1796774400000 } from '../../src/migrations/1796774400000-AddShortCustomerCardCodes';
import { ProductoEventHandler } from '../../src/sync/producto-event.handler';
import { ClienteEventHandler } from '../../src/sync/cliente-event.handler';
import { VentaEventHandler } from '../../src/sync/venta-event.handler';
import { AbonoClienteEventHandler } from '../../src/sync/abono-cliente-event.handler';
import { SaleAdjustmentEventHandler } from '../../src/sync/sale-adjustment-event.handler';
import { CustomerCreditProjector } from '../../src/sync/customer-credit.projector';
import { CreateCustomerLoyalty1796688000000 } from '../../src/migrations/1796688000000-CreateCustomerLoyalty';
import { EventsGateway } from '../../src/events/events.gateway';
/** Dedicated ephemeral target; never loads application .env. */
import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SyncController } from '../../src/sync/sync.controller';
import { SyncService } from '../../src/sync/sync.service';
import { SyncConflictService } from '../../src/sync/sync-conflict.service';
import { CustomerCardEventHandler } from '../../src/sync/customer-card-event.handler';
import { CreateCustomerCards1796601600000 } from '../../src/migrations/1796601600000-CreateCustomerCards';
import { RecoveryAdminGuard } from '../../src/recovery/recovery-admin.guard';
import { ConfigService } from '@nestjs/config';
async function main() {
  if (process.env.CUSTOMER_CARDS_PG_PORT !== '55517')
    throw new Error('Solo instancia efímera loopback:55517.');
  const schema = `cards_http_${process.pid}`;
  const options = {
    type: 'postgres' as const,
    host: '127.0.0.1',
    port: 55517,
    username: 'cards_test',
    database: 'pos_cards_test',
  };
  const admin = await new DataSource(options).initialize();
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const db = await new DataSource({
    ...options,
    uuidExtension: 'pgcrypto',
    schema,
    extra: { options: `-c search_path=${schema},public` },
    entities: [join(__dirname, '../../src/entities/*.entity.ts')],
    synchronize: true,
  }).initialize();
  await db.transaction(async (m) => {
    await m.query(
      'DROP TABLE loyalty_movements,customer_card_assignments,customer_cards,customer_card_batches,loyalty_programs',
    );
    await new CreateCustomerCards1796601600000().up(m.queryRunner!);
    await new CreateCustomerLoyalty1796688000000().up(m.queryRunner!);
    await new AddShortCustomerCardCodes1796774400000().up(m.queryRunner!);
  });
  if (process.env.CUSTOMER_CARDS_ER_SQL) {
    const sql = readFileSync(
      process.env.CUSTOMER_CARDS_ER_SQL,
      'utf8',
    ).replaceAll("'public'", `'${schema}'`);
    const [row] = await db.query<{ schema: Record<string, unknown> }[]>(sql);
    row.schema.source =
      'PostgreSQL efímero; migraciones E1, E2 y AddShortCustomerCardCodes1796774400000 aplicadas solo al ensayo; 2026-12-09';
    writeFileSync(
      '/tmp/pos-cards-e1/postgresql-ensayo.json',
      JSON.stringify(row.schema, null, 2) + '\n',
    );
  }
  const conflicts = new SyncConflictService();
  const credits = new CustomerCreditProjector();
  const service = new SyncService(
    db,
    {
      notifyEventsAvailable: () => Promise.resolve(),
    } as unknown as EventsGateway,
    conflicts,
    undefined,
    new ProductoEventHandler(conflicts),
    undefined,
    new VentaEventHandler(conflicts, credits),
    new ClienteEventHandler(conflicts),
    new AbonoClienteEventHandler(credits, conflicts),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    new SaleAdjustmentEventHandler(credits, conflicts),
    undefined,
    undefined,
    undefined,
    new CustomerCardEventHandler(conflicts),
  );

  @Module({
    controllers: [SyncController],
    providers: [
      {
        provide: RecoveryAdminGuard,
        useValue: new RecoveryAdminGuard(new ConfigService({})),
      },
      { provide: SyncService, useValue: service },
    ],
  })
  class TestModule {}
  const app = await NestFactory.create(TestModule, { logger: ['error'] });
  await app.listen(0, '127.0.0.1');
  writeFileSync(
    '/tmp/pos-cards-e1/http.json',
    JSON.stringify({ url: await app.getUrl(), schema }),
  );
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await app.close();
    await db.destroy();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.destroy();
    process.exit(0);
  };
  process.once('SIGTERM', () => void stop());
  process.once('SIGINT', () => void stop());
}
void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
