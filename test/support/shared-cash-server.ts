import { CashSupervisorGuard } from '../../src/sync/cash-supervisor.guard';
/** Dedicated HTTP harness. Never loads .env or accesses a persistent business database. */
import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { SyncController } from '../../src/sync/sync.controller';
import { SyncService } from '../../src/sync/sync.service';
import { CashEventHandler } from '../../src/sync/cash-event.handler';
import { FinancialCategoryEventHandler } from '../../src/sync/financial-category-event.handler';
import { FinancialEntryEventHandler } from '../../src/sync/financial-entry-event.handler';
import { SyncConflictService } from '../../src/sync/sync-conflict.service';
import { EventsGateway } from '../../src/events/events.gateway';
import { RecoveryAdminGuard } from '../../src/recovery/recovery-admin.guard';
import { ADMIN_LEGACY_HASH_KEY } from '../../src/recovery/recovery-admin-password';
import { sha256 } from '../../src/recovery/recovery-contract';
async function main() {
  if (
    process.env.DATABASE_HOST !== '127.0.0.1' ||
    !process.env.DATABASE_NAME?.startsWith('pos_cash_test_')
  )
    throw new Error('Requires a temporary loopback pos_cash_test_* database.');
  const schema = 'shared_http_' + process.pid;
  const options = {
    type: 'postgres' as const,
    host: '127.0.0.1',
    port: Number(process.env.DATABASE_PORT),
    username: process.env.DATABASE_USER,
    password: process.env.DATABASE_PASSWORD,
    database: process.env.DATABASE_NAME,
  };
  const admin = await new DataSource(options).initialize();
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const db = await new DataSource({
    ...options,
    schema,
    extra: { options: `-c search_path=${schema},public` },
    entities: [join(__dirname, '../../src/entities/*.entity.ts')],
    synchronize: true,
  }).initialize();
  const conflict = new SyncConflictService();
  const service = new SyncService(
    db,
    { notifyEventsAvailable: async () => {} } as unknown as EventsGateway,
    conflict,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    new FinancialCategoryEventHandler(conflict),
    new FinancialEntryEventHandler(conflict),
    new CashEventHandler(conflict),
  );
  @Module({
    controllers: [SyncController],
    providers: [
      { provide: SyncService, useValue: service },
      RecoveryAdminGuard,
      CashSupervisorGuard,
      {
        provide: ConfigService,
        useValue: new ConfigService({
          [ADMIN_LEGACY_HASH_KEY]: sha256('a'.repeat(64)),
        }),
      },
    ],
  })
  class TestModule {}
  const app = await NestFactory.create(TestModule, { logger: ['error'] });
  await app.listen(0, '127.0.0.1');
  writeFileSync(
    process.env.SHARED_CASH_URL_FILE!,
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
  process.on('SIGTERM', () => void stop());
  process.on('SIGINT', () => void stop());
}
void main();
