import { deviceProfileRuntimeCompatible } from './device-profile-runtime';
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { sha256 } from '../recovery/recovery-contract';
import { ServerStateService } from '../recovery/server-state.service';
import type { BusinessAccess } from '../recovery/server-state.service';
import { DeviceProfileRegistryService } from './device-profile-registry.service';
import { deviceError } from './device-profile-error';
import { text } from './dto/validation';

@Injectable()
export class DeviceProfileAccessService {
  constructor(
    private readonly db: DataSource,
    private readonly server: ServerStateService,
    private readonly registry: DeviceProfileRegistryService,
  ) {}

  destination(a: BusinessAccess, s: any) {
    if (a.protocol !== '2' || !a.server || !a.generation)
      deviceError(401, 'profile_authorization_required');
    if (s.server_instance_id !== a.server || s.generation_id !== a.generation)
      deviceError(409, 'generation_mismatch');
    if (s.mode === 'recovering' || s.active_recovery_id)
      deviceError(423, 'server_recovering');
  }

  scope(s: any, r: any) {
    return {
      registry_id: r.registry_id as string,
      server_instance_id: s.server_instance_id as string,
      generation_id: s.generation_id as string,
    };
  }

  /** El binding usa el validador comercial real; el secreto legado nunca se pasa como binding. */
  async own<T>(
    a: BusinessAccess,
    fn: (m: EntityManager, s: any, r: any, device: string) => Promise<T>,
    write = true,
  ): Promise<T> {
    if (!a.token || !/^[0-9a-f]{64}$/.test(a.token))
      deviceError(401, 'profile_authorization_required');
    const [binding] = await this.db.query(
      'SELECT 1 FROM sync_bindings WHERE token_hash=$1',
      [sha256(a.token)],
    );
    if (binding) {
      return this.server.business(a, async (s, b, m) => {
        this.destination(a, s);
        if (!b) deviceError(401, 'binding_required');
        text(b.device_id);
        const r = await this.registry.lock(m, true, write);
        return fn(m, s, r, b.device_id);
      });
    }
    return this.db.transaction(async (m) => {
      const [s] = await m.query(
        'SELECT * FROM server_state WHERE singleton FOR SHARE',
      );
      if (!s) deviceError(503, 'incompatible_schema');
      this.destination(a, s);
      if (
        !(
          s.mode === 'active' ||
          (s.mode === 'empty' &&
            !s.dataset_id &&
            !s.recovery_enabled &&
            !s.active_recovery_id)
        )
      )
        deviceError(401, 'profile_authorization_required');
      const r = await this.registry.lock(m, true, write);
      const [c] = await m.query(
        'SELECT * FROM device_profile_adoptions WHERE token_hash=$1 FOR SHARE',
        [sha256(a.token!)],
      );
      if (
        !c ||
        c.state !== 'approved' ||
        new Date(c.expires_at).getTime() <= Date.now() ||
        c.registry_id !== r.registry_id ||
        c.server_instance_id !== s.server_instance_id ||
        c.generation_id !== s.generation_id ||
        c.device_id !== a.device
      )
        deviceError(403, 'invalid_profile_credential');
      // Cualquier historial de binding obliga a su carril de renovación/recuperación.
      const [history] = await m.query(
        'SELECT 1 FROM sync_bindings WHERE device_id=$1',
        [c.device_id],
      );
      if (history) deviceError(403, 'invalid_profile_credential');
      return fn(m, s, r, c.device_id);
    });
  }

  /** Snapshot único por página; nunca conserva una transacción entre requests HTTP. */
  async directory<T>(
    a: BusinessAccess,
    fn: (m: EntityManager, s: any, r: any) => Promise<T>,
  ): Promise<T> {
    // business() admite aislamiento explícito para validar binding y página en el mismo snapshot.
    if (!a.token || !/^[0-9a-f]{64}$/.test(a.token))
      deviceError(401, 'profile_authorization_required');
    return this.db.transaction('REPEATABLE READ', async (m) => {
      await m.query('SET TRANSACTION READ ONLY');
      const [s] = await m.query('SELECT * FROM server_state WHERE singleton');
      if (!s) deviceError(503, 'incompatible_schema');
      this.destination(a, s);
      if (!deviceProfileRuntimeCompatible())
        deviceError(503, 'registry_unavailable');
      if (!(await this.registry.schemaAvailable(m)))
        deviceError(503, 'incompatible_schema');
      const [r] = await m.query(
        'SELECT * FROM device_registry_state WHERE singleton',
      );
      if (!r || r.status !== 'ready') deviceError(503, 'registry_unavailable');
      // El mismo validador de binding de business(), sobre este manager/snapshot.
      const [b] = await m.query(
        'SELECT * FROM sync_bindings WHERE token_hash=$1',
        [sha256(a.token!)],
      );
      if (b) {
        await this.server.validateBinding(a, s, m, false);
      } else {
        if (
          !(
            s.mode === 'active' ||
            (s.mode === 'empty' && !s.dataset_id && !s.recovery_enabled)
          )
        )
          deviceError(401, 'profile_authorization_required');
        const [c] = await m.query(
          'SELECT * FROM device_profile_adoptions WHERE token_hash=$1',
          [sha256(a.token!)],
        );
        if (
          !c ||
          c.state !== 'approved' ||
          new Date(c.expires_at).getTime() <= Date.now() ||
          c.registry_id !== r.registry_id ||
          c.server_instance_id !== s.server_instance_id ||
          c.generation_id !== s.generation_id ||
          c.device_id !== a.device
        )
          deviceError(403, 'invalid_profile_credential');
        const [history] = await m.query(
          'SELECT 1 FROM sync_bindings WHERE device_id=$1',
          [c.device_id],
        );
        if (history) deviceError(403, 'invalid_profile_credential');
      }
      return fn(m, s, r);
    });
  }
}
