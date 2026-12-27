/** Production module; no .env and no implicit migration/synchronization. */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../src/app.module';
import { configureRecoveryBodyParser } from '../../src/recovery/recovery-body-parser';
async function main() {
  if (
    process.env.DATABASE_HOST !== '127.0.0.1' ||
    process.env.DATABASE_PORT !== '55497' ||
    process.env.DATABASE_NAME !== 'pos_device_names_s2' ||
    process.env.POS_IGNORE_ENV_FILE !== '1'
  )
    throw Error('Dedicated device names cluster required');
  const app = await NestFactory.create(AppModule, {
    bodyParser: false,
    logger: ['error'],
  });
  configureRecoveryBodyParser(app);
  await app.listen(0, '127.0.0.1');
  console.log('DEVICE_PROFILES_READY ' + (await app.getUrl()));
  process.once('SIGTERM', () => void app.close().then(() => process.exit(0)));
}
void main();
