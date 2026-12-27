import type { DeviceProfile } from './dto/device_profile';
import { deviceProfileFromRow } from './device-profile-mapper';
import { parseDeviceConfirmation } from './dto/device_confirmation';
import { parseDeviceError } from './dto/device_error';
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  DEVICE_PROFILE_TABLES,
  DEVICE_PROFILE_FINGERPRINT_SQL,
} from './device-profile-schema';
import { deviceProfileRuntimeCompatible } from './device-profile-runtime';
import { deviceError } from './device-profile-error';

@Injectable()
export class DeviceProfileRegistryService {
  constructor(private readonly db: DataSource) {}

  async schemaAvailable(m: EntityManager): Promise<boolean> {
    const [audit] = await m.query(
      "SELECT details->>'fingerprint' AS fingerprint FROM recovery_audit WHERE action='device_profiles_schema' AND details->>'migration'='CreateDeviceProfiles1798243200000' ORDER BY id DESC LIMIT 1",
    );
    if (!audit?.fingerprint) return false;
    const [f] = await m.query(DEVICE_PROFILE_FINGERPRINT_SQL, [
      DEVICE_PROFILE_TABLES,
    ]);
    return f.fingerprint === audit.fingerprint;
  }

  async lock(m: EntityManager, ready = true, write = true) {
    if (!deviceProfileRuntimeCompatible())
      deviceError(503, 'registry_unavailable');
    if (!(await this.schemaAvailable(m)))
      deviceError(503, 'incompatible_schema');
    const [r] = await m.query(
      'SELECT * FROM device_registry_state WHERE singleton FOR ' +
        (write ? 'UPDATE' : 'SHARE'),
    );
    if (!r || (ready && r.status !== 'ready'))
      deviceError(503, 'registry_unavailable');
    return r;
  }

  async health() {
    try {
      return await this.db.transaction('REPEATABLE READ', async (m) => {
        if (!(await this.schemaAvailable(m))) return {};
        const [r] = await m.query(
          'SELECT registry_id,status FROM device_registry_state WHERE singleton',
        );
        if (!r) return {};
        return {
          device_registry: {
            ...r,
            status: deviceProfileRuntimeCompatible() ? r.status : 'unavailable',
            contract_version: 1,
          },
        };
      });
    } catch {
      // Nombres nunca convierte un fallo técnico de su registro en caída del health comercial.
      return {};
    }
  }

  async integrity(m: EntityManager, registry: string): Promise<boolean> {
    const [bad] = await m.query(
      `SELECT 1 FROM device_profiles p LEFT JOIN device_model_counters c USING(registry_id,model_key_version,model_key)
      WHERE p.registry_id=$1 AND (c.last_assigned IS NULL OR c.last_assigned<p.model_sequence) LIMIT 1`,
      [registry],
    );
    if (bad) return false;
    try {
      const [state] = await m.query(
        'SELECT server_instance_id,generation_id FROM server_state WHERE singleton',
      );
      const scope = { registry_id: registry, ...state };
      const profiles = await m.query(
        'SELECT * FROM device_profiles WHERE registry_id=$1',
        [registry],
      );
      const byId = new Map<string, DeviceProfile>(
        profiles.map((p) => [p.device_id, deviceProfileFromRow(p, scope)]),
      );
      const [r] = await m.query(
        'SELECT directory_revision FROM device_registry_state WHERE registry_id=$1',
        [registry],
      );
      const receipts = await m.query(
        'SELECT * FROM device_profile_requests WHERE registry_id=$1',
        [registry],
      );
      for (const receipt of receipts) {
        if (receipt.http_status === 200) {
          const ack = parseDeviceConfirmation(receipt.response_json);
          const p = byId.get(receipt.device_id);
          if (
            !p ||
            ack.request_id !== receipt.request_id ||
            ack.profile.device_id !== receipt.device_id ||
            ack.profile.scope.registry_id !== registry ||
            ack.profile.model_key !== p.model_key ||
            ack.profile.model_sequence !== p.model_sequence ||
            BigInt(ack.directory_revision) > BigInt(r.directory_revision)
          )
            return false;
        } else {
          const error = parseDeviceError(receipt.response_json);
          if (
            error.request_id !== receipt.request_id ||
            (receipt.http_status === 404
              ? error.code !== 'profile_not_found'
              : error.code !== 'revision_conflict') ||
            (error.current_profile &&
              (error.current_profile.device_id !== receipt.device_id ||
                error.current_profile.scope.registry_id !== registry))
          )
            return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }
}
