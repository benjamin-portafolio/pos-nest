import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { recoveryError } from './recovery-errors';
import { sha256 } from './recovery-contract';
export interface BusinessAccess {
  protocol?: string;
  server?: string;
  generation?: string;
  token?: string;
  device?: string;
}
@Injectable()
export class ServerStateService {
  constructor(private readonly db: DataSource) {}
  async status() {
    const [s] = await this.db.query(
      'SELECT * FROM server_state WHERE singleton',
    );
    const [snapshot] = await this.db.query(
      `SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='recovery_datasets' AND column_name='source_dataset_id') AS available`,
    );
    return {
      current_snapshot_available: snapshot.available && s.mode === 'active',
      server_instance_id: s.server_instance_id,
      generation_id: s.generation_id,
      server_mode: s.mode,
      recovery_protocol: 1,
      sync_protocol: 2,
      baseline_high_watermark: String(s.baseline_high_watermark),
      recovery_enabled: s.recovery_enabled,
      baseline_bootstrap_required: s.mode === 'active' && !!s.dataset_id,
      validation_available: true,
      publication_available: true,
      commercial_recovery_complete: true,
    };
  }
  async business<T>(
    a: BusinessAccess,
    fn: (state: any, binding: any, m: EntityManager) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(async (m) => {
      const [s] = await m.query(
        'SELECT * FROM server_state WHERE singleton FOR SHARE',
      );
      if (!s) recoveryError(412, 'incompatible_schema');
      // A normal server without an imported baseline retains the legacy sync
      // contract. Hold the same lock so an enabled recovery cannot race a pull.
      if (
        !s.dataset_id &&
        !s.recovery_enabled &&
        s.mode !== 'recovering' &&
        !a.protocol &&
        !a.server &&
        !a.generation &&
        !a.token &&
        !a.device
      ) {
        return fn(s, null, m);
      }
      const b = await this.validateBinding(a, s, m);
      return fn(s, b, m);
    });
  }
  /** Reusable sobre un snapshot read-only para el directorio de perfiles. */
  async validateBinding(
    a: BusinessAccess,
    s: any,
    m: EntityManager,
    lock = true,
  ) {
    if (a.protocol !== '2' || !a.server || !a.generation)
      recoveryError(426, 'client_upgrade_required');
    if (s.server_instance_id !== a.server || s.generation_id !== a.generation)
      recoveryError(409, 'generation_mismatch');
    if (s.mode === 'recovering') recoveryError(423, 'server_recovering');
    if (s.mode !== 'active') recoveryError(409, 'bootstrap_required');
    if (!a.token || !/^[0-9a-f]{64}$/.test(a.token))
      recoveryError(401, 'binding_required');
    const [b] = await m.query(
      'SELECT * FROM sync_bindings WHERE token_hash=$1' +
        (lock ? ' FOR SHARE' : ''),
      [sha256(a.token)],
    );
    if (
      !b ||
      b.revoked ||
      new Date(b.expires_at).getTime() <= Date.now() ||
      b.server_instance_id !== s.server_instance_id ||
      b.generation_id !== s.generation_id ||
      b.device_id !== a.device
    )
      recoveryError(403, 'invalid_binding');
    if (b.dataset_id === s.dataset_id) {
      if (
        String(b.baseline_high_watermark) !== String(s.baseline_high_watermark)
      )
        recoveryError(403, 'invalid_binding');
    } else {
      const [d] = await m.query(
        'SELECT recovery_id,source_dataset_id,generation_id,digest FROM recovery_datasets WHERE dataset_id=$1',
        [b.dataset_id],
      );
      if (
        !d ||
        d.recovery_id !== null ||
        d.source_dataset_id !== s.dataset_id ||
        d.generation_id !== s.generation_id ||
        d.digest !== b.bootstrap_digest ||
        BigInt(b.baseline_high_watermark) < BigInt(s.baseline_high_watermark)
      )
        recoveryError(403, 'invalid_binding');
    }
    return b;
  }
}
