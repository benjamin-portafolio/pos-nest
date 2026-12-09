import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateRecoveryCustomerCards } from '../../src/recovery/recovery-customer-card-validation';
async function main() {
  if (process.env.CUSTOMER_CARDS_PG_PORT !== '55517')
    throw new Error('Solo ensayo loopback:55517.');
  const info = JSON.parse(
    readFileSync('/tmp/pos-cards-e1/http.json', 'utf8'),
  ) as { schema: string };
  if (!/^cards_http_[0-9]+$/.test(info.schema))
    throw new Error('Esquema de ensayo inválido.');
  const db = await new DataSource({
    type: 'postgres',
    host: '127.0.0.1',
    port: 55517,
    username: 'cards_test',
    database: 'pos_cards_test',
    schema: info.schema,
    extra: { options: `-c search_path=${info.schema},public` },
    entities: [join(__dirname, '../../src/entities/*.entity.ts')],
  }).initialize();
  try {
    await validateRecoveryCustomerCards(db.manager);
    const before: unknown = await db.query(
      'SELECT id,points_atoms::text,state FROM loyalty_movements ORDER BY id',
    );
    if (!Array.isArray(before) || before.length < 1)
      throw new Error('Ejecuta primero el flujo HTTP completo con puntos.');
    const rollback = new Error('test rollback');
    let rejected = false;
    try {
      await db.transaction(async (m) => {
        await m.query(
          'UPDATE loyalty_movements SET points_atoms=points_atoms+1 WHERE id=(SELECT id FROM loyalty_movements LIMIT 1)',
        );
        try {
          await validateRecoveryCustomerCards(m);
        } catch {
          rejected = true;
        }
        if (!rejected) throw new Error('El saldo alterado fue aceptado.');
        throw rollback;
      });
    } catch (error) {
      if (error !== rollback) throw error;
    }
    const after: unknown = await db.query(
      'SELECT id,points_atoms::text,state FROM loyalty_movements ORDER BY id',
    );
    if (JSON.stringify(before) !== JSON.stringify(after))
      throw new Error('La validación alteró evidencia.');
    console.log(
      'PASS: historia de puntos válida, saldo alterado rechazado y rollback conservó evidencia.',
    );
  } finally {
    await db.destroy();
  }
}
void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
