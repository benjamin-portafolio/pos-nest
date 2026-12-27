import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { sha256 } from '../recovery/recovery-contract';
import type { BusinessAccess } from '../recovery/server-state.service';
import { DeviceProfileAccessService } from './device-profile-access.service';
import { DeviceProfileRegistryService } from './device-profile-registry.service';
import { deviceError } from './device-profile-error';
import { keys, obj, text, uuid, version } from './dto/validation';
import { parseDeviceScope } from './dto/device_scope';

@Injectable()
export class DeviceProfileAdoptionService {
  constructor(
    private readonly db: DataSource,
    private readonly access: DeviceProfileAccessService,
    private readonly registry: DeviceProfileRegistryService,
  ) {}

  private secret(a: BusinessAccess): string {
    if (!a.token || !/^[0-9a-f]{64}$/.test(a.token))
      deviceError(401, 'profile_authorization_required');
    return sha256(a.token);
  }

  async request(a: BusinessAccess, body: unknown, origin: string) {
    const b = obj(body);
    keys(b, ['contract_version', 'request_id', 'scope', 'device_id'], true);
    version(b.contract_version);
    const id = uuid(b.request_id),
      device = text(b.device_id),
      scope = parseDeviceScope(b.scope);
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        id,
      )
    )
      deviceError(400, 'invalid_contract');
    const hash = this.secret(a);
    return this.db.transaction(async (m) => {
      const [s] = await m.query(
        'SELECT * FROM server_state WHERE singleton FOR SHARE',
      );
      if (!s) deviceError(503, 'incompatible_schema');
      this.access.destination(a, s);
      if (
        !(
          s.mode === 'active' ||
          (s.mode === 'empty' && !s.dataset_id && !s.recovery_enabled)
        )
      )
        deviceError(401, 'profile_authorization_required');
      const r = await this.registry.lock(m);
      if (scope.registry_id !== r.registry_id)
        deviceError(409, 'registry_mismatch', id);
      if (
        scope.server_instance_id !== s.server_instance_id ||
        scope.generation_id !== s.generation_id
      )
        deviceError(409, 'generation_mismatch', id);
      const [old] = await m.query(
        'SELECT * FROM device_profile_adoptions WHERE request_id=$1',
        [id],
      );
      if (old) {
        if (
          old.token_hash !== hash ||
          old.device_id !== device ||
          old.registry_id !== scope.registry_id ||
          old.server_instance_id !== scope.server_instance_id ||
          old.generation_id !== scope.generation_id
        )
          deviceError(409, 'request_id_reused', id);
        return this.publicState(old);
      }
      const [history] = await m.query(
        'SELECT 1 FROM sync_bindings WHERE device_id=$1',
        [device],
      );
      if (history) deviceError(403, 'binding_required', id);
      await m.query(
        "UPDATE device_profile_adoptions SET state='expired' WHERE registry_id=$1 AND state IN ('pending','approved') AND expires_at<=now()",
        [r.registry_id],
      );
      const [counts] = await m.query(
        `SELECT (SELECT count(*) FROM device_profile_adoptions WHERE registry_id=$1 AND state='pending')::int AS pending,
        count(*)::int AS total, count(*) FILTER(WHERE details->>'origin_hash'=$2)::int AS origin
        FROM recovery_audit WHERE action='request_device_profile_adoption' AND details->>'registry_id'=$1::text AND occurred_at>now()-interval '1 minute'`,
        [r.registry_id, sha256(origin)],
      );
      if (counts.pending >= 100 || counts.total >= 100 || counts.origin >= 10)
        deviceError(429, 'adoption_rate_limited', id);
      const [duplicate] = await m.query(
        'SELECT 1 FROM device_profile_adoptions WHERE token_hash=$1',
        [hash],
      );
      if (duplicate) deviceError(409, 'request_id_reused', id);
      const [row] = await m.query(
        "INSERT INTO device_profile_adoptions(request_id,registry_id,server_instance_id,generation_id,device_id,token_hash,state,expires_at) VALUES($1,$2,$3,$4,$5,$6,'pending',now()+interval '10 minutes') RETURNING *",
        [
          id,
          r.registry_id,
          s.server_instance_id,
          s.generation_id,
          device,
          hash,
        ],
      );
      await m.query(
        "INSERT INTO recovery_audit(action,details) VALUES('request_device_profile_adoption',$1)",
        [
          {
            request_id: id,
            registry_id: r.registry_id,
            origin_hash: sha256(origin),
          },
        ],
      );
      return this.publicState(row);
    });
  }

  async status(a: BusinessAccess, id: string) {
    uuid(id);
    const hash = this.secret(a);
    return this.db.transaction(async (m) => {
      const [s] = await m.query(
        'SELECT * FROM server_state WHERE singleton FOR SHARE',
      );
      if (!s) deviceError(503, 'incompatible_schema');
      this.access.destination(a, s);
      const r = await this.registry.lock(m, true, false);
      const [row] = await m.query(
        'SELECT * FROM device_profile_adoptions WHERE request_id=$1 AND token_hash=$2 AND registry_id=$3 AND server_instance_id=$4 AND generation_id=$5',
        [id, hash, r.registry_id, s.server_instance_id, s.generation_id],
      );
      if (!row) deviceError(403, 'invalid_profile_credential', id);
      return this.publicState(row);
    });
  }

  private publicState(row: any) {
    return {
      contract_version: 1,
      request_id: row.request_id,
      device_id: row.device_id,
      scope: {
        registry_id: row.registry_id,
        server_instance_id: row.server_instance_id,
        generation_id: row.generation_id,
      },
      state:
        ['pending', 'approved'].includes(row.state) &&
        new Date(row.expires_at).getTime() <= Date.now()
          ? 'expired'
          : row.state,
      expires_at: new Date(row.expires_at).toISOString(),
    };
  }
}
