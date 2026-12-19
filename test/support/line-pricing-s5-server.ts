/** S5 only: disposable PostgreSQL + production AppModule/HTTP. Never a release. */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AppModule } from '../../src/app.module';
import { SyncService } from '../../src/sync/sync.service';
import { CreateRecoveryProtocol1794096000000 } from '../../src/migrations/1794096000000-CreateRecoveryProtocol';
import { CreateRecoveryDataset1794182400000 } from '../../src/migrations/1794182400000-CreateRecoveryDataset';
import { CreateConnectionAttempts1794355200000 } from '../../src/migrations/1794355200000-CreateConnectionAttempts';
import { AddCurrentBootstrap1796947200000 } from '../../src/migrations/1796947200000-AddCurrentBootstrap';
import { CreateCustomerCards1796601600000 } from '../../src/migrations/1796601600000-CreateCustomerCards';
import { CreateCustomerLoyalty1796688000000 } from '../../src/migrations/1796688000000-CreateCustomerLoyalty';
import { AddShortCustomerCardCodes1796774400000 } from '../../src/migrations/1796774400000-AddShortCustomerCardCodes';
import { BUSINESS_TABLES } from '../../src/recovery/recovery-schema';
import { CreateBarcodeAllocation1796083200000 } from '../../src/migrations/1796083200000-CreateBarcodeAllocation';
import { AddCompactBarcodes1796256000000 } from '../../src/migrations/1796256000000-AddCompactBarcodes';
import { AddLinePricing1797552000000 } from '../../src/migrations/1797552000000-AddLinePricing';
import { AddBarcodeGenerationDate1796169600000 } from '../../src/migrations/1796169600000-AddBarcodeGenerationDate';
import { randomUUID, randomBytes } from 'node:crypto';
import { CurrentBootstrapService } from '../../src/recovery/current-bootstrap.service';
import { BaselineBootstrapService } from '../../src/recovery/baseline-bootstrap.service';
import { RecoveryAuthorizationService } from '../../src/recovery/recovery-authorization.service';
import { InventoryUnitSeedService } from '../../src/inventory/inventory-unit-seed.service';
import { configureRecoveryBodyParser } from '../../src/recovery/recovery-body-parser';

async function main() {
  if (process.env.DATABASE_HOST !== '127.0.0.1' ||
      process.env.DATABASE_PORT !== '55546' ||
      process.env.DATABASE_NAME !== 'pos_nest_test_line_s5' ||
      process.env.DATABASE_USER !== 's5_test' ||
      process.env.POS_IGNORE_ENV_FILE !== '1' || !process.env.POS_S5_RUNTIME)
    throw new Error('Dedicated S5 loopback cluster required');
  const db = await new DataSource({
    type: 'postgres', host: '127.0.0.1', port: 55546,
    username: 's5_test', database: 'pos_nest_test_line_s5',
    entities: [join(__dirname, '../../src/entities/*.entity.ts')],
    synchronize: false,
  }).initialize();
  const [identity] = await db.query("SELECT current_setting('data_directory') AS directory");
  if (identity.directory !== resolve(process.env.POS_S5_RUNTIME!, 'pgdata'))
    throw new Error('S5 PostgreSQL data directory mismatch');
  const [count] = await db.query("SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public'");
  if (count.n !== 0 && process.env.POS_S5_REUSE !== '1') throw new Error('Fresh empty S5 fixture database required');
  if (count.n === 0) {
  await db.synchronize(); // Synthetic current entity fixture, not migration accreditation.
  // Explicit predecessor CHECK on an EMPTY fixture. Exercise the real v3
  // migration after all recovery gates are installed, including its fingerprint.
  await db.query('ALTER TABLE sales DROP CONSTRAINT ck_sales_pricing');
  await db.query("ALTER TABLE sales ADD CONSTRAINT ck_sales_pricing CHECK ((pricing_contract_version IS NULL AND pricing_mode IS NULL) OR (pricing_contract_version=2 AND pricing_mode IN ('normal','offer')))");
  await db.transaction(async m => {
    await m.query('DROP TABLE loyalty_movements,customer_card_assignments,customer_cards,customer_card_batches,loyalty_programs');
    await new CreateCustomerCards1796601600000().up(m.queryRunner!);
    await new CreateCustomerLoyalty1796688000000().up(m.queryRunner!);
    await new AddShortCustomerCardCodes1796774400000().up(m.queryRunner!);
    await new CreateRecoveryProtocol1794096000000().up(m.queryRunner!);
    await new CreateRecoveryDataset1794182400000().up(m.queryRunner!);
    await new CreateConnectionAttempts1794355200000().up(m.queryRunner!);
    await new AddCurrentBootstrap1796947200000().up(m.queryRunner!);
    await new CreateBarcodeAllocation1796083200000().up(m.queryRunner!);
    await m.query('ALTER TABLE product_variants DROP COLUMN barcode_generated_at_ms');
    await new AddBarcodeGenerationDate1796169600000().up(m.queryRunner!);
    await new AddCompactBarcodes1796256000000().up(m.queryRunner!);
  });
  for (const table of BUSINESS_TABLES) {
    const [gate] = await db.query('SELECT 1 FROM pg_trigger WHERE tgrelid=$1::regclass AND tgname=$2', [table, 'recovery_business_gate']);
    if (!gate) await db.query(`CREATE TRIGGER recovery_business_gate BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON "${table}" FOR EACH STATEMENT EXECUTE FUNCTION recovery_business_gate()`);
  }
  await db.transaction(m => new AddLinePricing1797552000000().up(m.queryRunner!));
  await db.query("UPDATE server_state SET mode='active'");
  }
  const app = await NestFactory.create(AppModule, { bodyParser: false, logger: ['error'] });
  configureRecoveryBodyParser(app);
  const service = app.get(SyncService), originalHealth = service.health.bind(service);
  let advertised = false;
  // Explicit test injection. No production capability, inventory or accreditation claim.
  service.health = async () => {
    const health = await originalHealth();
    if (process.env.POS_LINE_PRICING_REAL_HEALTH === '1') return health;
    health.capabilities = health.capabilities.filter(capability => capability !== 'line_pricing_v1');
    if (advertised) health.capabilities.push('line_pricing_v1');
    return health;
  };
  await app.listen(0, '127.0.0.1');
  const bridge = createServer(async (req, res) => {
    try {
      const path = new URL(req.url!, 'http://127.0.0.1').pathname;
      res.setHeader('Content-Type','application/json');
      if (req.method === 'POST' && path === '/bootstrap/current') {
        await db.query('UPDATE server_state SET automatic_enrollment=true');
        const [state] = await db.query('SELECT * FROM server_state');
        const grant = await app.get(CurrentBootstrapService).request(state.server_instance_id,state.generation_id,randomBytes(32).toString('hex'));
        res.end(JSON.stringify({...grant,server:state.server_instance_id,generation:state.generation_id})); return;
      }
      if (req.method === 'POST' && path === '/recovery/prepare') {
        const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const input = JSON.parse(Buffer.concat(chunks).toString());
        await db.query('TRUNCATE recovery_bootstrap_grants,recovery_dataset_chunks,recovery_datasets,recovery_rows,recovery_chunks,recovery_authorizations,recovery_audit,sync_bindings,recovery_sessions,recovery_connection_requests CASCADE');
        await db.query(`TRUNCATE ${BUSINESS_TABLES.map(t=>'"'+t+'"').join(',')} CASCADE`);
        await db.query("UPDATE server_state SET mode='empty',dataset_id=null,active_recovery_id=null,baseline_high_watermark=0,generation_id=$1,recovery_enabled=true",[randomUUID()]);
        await new InventoryUnitSeedService(db).onApplicationBootstrap();
        const token = await db.transaction(m=>new RecoveryAuthorizationService().grant(m,{...input,recovery_id:randomUUID(),issuer:'S5-test-only',recipient:'S5-test-only'}));
        const [state] = await db.query('SELECT * FROM server_state');
        res.end(JSON.stringify({token,server:state.server_instance_id,generation:state.generation_id})); return;
      }
      if (req.method === 'POST' && path === '/bootstrap/recovered') {
        const grant = await db.transaction(m=>BaselineBootstrapService.grant(m,'S5-test-only','S5-empty-terminal'));
        const [dataset] = await db.query('SELECT digest FROM recovery_datasets WHERE dataset_id=(SELECT dataset_id FROM server_state)');
        res.end(JSON.stringify({...grant,bootstrap_digest:dataset.digest})); return;
      }
      if (req.method === 'POST' && path === '/capability/on') advertised = true;
      else if (req.method === 'POST' && path === '/capability/off') advertised = false;
      else if (req.method !== 'GET' || path !== '/evidence') throw new Error('Unknown fixture action');
      const tables = ['sales','sale_items','sale_payments','credit_sales','cash_movements','cash_sessions','inventory_movements','inventory_balances','loyalty_movements','sale_adjustments','sale_adjustment_lines','sale_credit_reductions','event_refs','events'];
      const rows: Record<string, unknown> = {};
      for (const table of tables) {
        const primary = db.entityMetadatas.find(entity => entity.tableName === table)!.primaryColumns;
        const order = primary.map(column => '"' + column.databaseName + '"').join(',');
        rows[table] = await db.query(`SELECT * FROM "${table}" ORDER BY ${order}`);
      }
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify(rows));
    } catch (e) { res.statusCode = 500; res.end(String(e)); }
  });
  await new Promise<void>(resolve => bridge.listen(0, '127.0.0.1', resolve));
  const info = { url: await app.getUrl(), bridge: `http://127.0.0.1:${(bridge.address() as {port:number}).port}`, database: 'pos_nest_test_line_s5', fixture_schema: 'entities + explicit recovery/loyalty migrations' };
  writeFileSync(join(process.env.POS_S5_RUNTIME!, 'http.json'), JSON.stringify(info));
  console.log(JSON.stringify(info));
  process.once('SIGTERM', () => void (async () => {
    await new Promise<void>(resolve => bridge.close(() => resolve()));
    await app.close(); await db.destroy(); process.exit(0);
  })());
}
void main().catch(e => { console.error(e); process.exit(1); });
