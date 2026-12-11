import { MigrationInterface, QueryRunner } from 'typeorm';

/** Snapshot artifacts reuse the verified transport; they never replace server_state.dataset_id. */
export class AddCurrentBootstrap1796947200000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    if (!q.isTransactionActive)
      throw new Error('La migración requiere transacción.');
    const [s] = await q.query(
      'SELECT mode,active_recovery_id FROM server_state WHERE singleton FOR UPDATE',
    );
    if (!s || s.mode === 'recovering' || s.active_recovery_id)
      throw new Error('Recuperación activa o control ausente.');
    await q.query(
      'ALTER TABLE recovery_datasets ALTER COLUMN recovery_id DROP NOT NULL',
    );
    await q.query(`ALTER TABLE recovery_datasets ADD COLUMN source_dataset_id uuid REFERENCES recovery_datasets(dataset_id),
      ADD CONSTRAINT ck_bootstrap_dataset_source CHECK(recovery_id IS NULL OR source_dataset_id IS NULL)`);
    await q.query(
      `COMMENT ON COLUMN recovery_datasets.source_dataset_id IS 'Dataset canónico al capturar un snapshot actual; NULL en servidores sin recuperación. recovery_id NULL distingue el snapshot de una recuperación.'`,
    );
  }
  async down(q: QueryRunner): Promise<void> {
    if (!q.isTransactionActive)
      throw new Error('La migración requiere transacción.');
    const [s] = await q.query(
      'SELECT singleton FROM server_state WHERE singleton FOR UPDATE',
    );
    if (!s) throw new Error('Control ausente.');
    const [r] = await q.query(
      'SELECT count(*)::int AS n FROM recovery_datasets WHERE recovery_id IS NULL',
    );
    if (r.n) throw new Error('Conserve snapshots y vinculaciones existentes.');
    await q.query(
      'ALTER TABLE recovery_datasets DROP CONSTRAINT ck_bootstrap_dataset_source, DROP COLUMN source_dataset_id, ALTER COLUMN recovery_id SET NOT NULL',
    );
  }
}
