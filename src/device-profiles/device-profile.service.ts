import { HttpException, Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import type { BusinessAccess } from '../recovery/server-state.service';
import { DeviceProfileAccessService } from './device-profile-access.service';
import { deviceError, deviceErrorBody } from './device-profile-error';
import { parseDeviceRegister } from './dto/device_register';
import { parseDeviceEdit } from './dto/device_edit';
import { deviceProfileFromRow } from './device-profile-mapper';
import type { DeviceProfile } from './dto/device_profile';
import { canonicalModel, decimal, keys, obj, text } from './dto/validation';
import { parseDeviceScope } from './dto/device_scope';

const MAX = 9223372036854775807n;
/** Texto exacto, no igualdad jsonb ni hash como sustituto del cuerpo. */
export function canonicalDeviceRequest(value: unknown): string {
  const sorted = (v: any): any =>
    Array.isArray(v)
      ? v.map(sorted)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, sorted(v[k])]),
          )
        : v;
  return JSON.stringify(sorted(value));
}

@Injectable()
export class DeviceProfileService {
  constructor(private readonly access: DeviceProfileAccessService) {}

  profile(row: any, scope: any): DeviceProfile {
    try {
      return deviceProfileFromRow(row, scope);
    } catch {
      deviceError(503, 'registry_unavailable');
    }
  }

  async self(a: BusinessAccess) {
    return this.access.own(
      a,
      async (m, s, r, device) => {
        const [p] = await m.query(
          'SELECT * FROM device_profiles WHERE registry_id=$1 AND device_id=$2',
          [r.registry_id, device],
        );
        if (!p) deviceError(404, 'profile_not_found');
        return this.profile(p, this.access.scope(s, r));
      },
      false,
    );
  }

  async mutate(
    a: BusinessAccess,
    operation: 'register' | 'edit',
    body: unknown,
  ) {
    const b =
      operation === 'register'
        ? parseDeviceRegister(body)
        : parseDeviceEdit(body);
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        b.request_id,
      )
    )
      deviceError(400, 'invalid_contract');
    const canonical = canonicalDeviceRequest(b);
    const result = await this.access.own(a, async (m, s, r, device) => {
      const scope = this.access.scope(s, r);
      if (b.scope.registry_id !== scope.registry_id)
        deviceError(409, 'registry_mismatch', b.request_id);
      if (
        b.scope.server_instance_id !== scope.server_instance_id ||
        b.scope.generation_id !== scope.generation_id
      )
        deviceError(409, 'generation_mismatch', b.request_id);
      const [receipt] = await m.query(
        'SELECT * FROM device_profile_requests WHERE registry_id=$1 AND device_id=$2 AND request_id=$3',
        [r.registry_id, device, b.request_id],
      );
      if (receipt) {
        if (
          receipt.operation !== operation ||
          receipt.request_canonical !== canonical
        )
          deviceError(409, 'request_id_reused', b.request_id);
        return { status: receipt.http_status, body: receipt.response_json };
      }
      let [p] = await m.query(
        'SELECT * FROM device_profiles WHERE registry_id=$1 AND device_id=$2',
        [r.registry_id, device],
      );
      let status = 200,
        response: any;
      if (operation === 'register') {
        if (!p) {
          if (BigInt(r.directory_revision) === MAX)
            deviceError(503, 'registry_unavailable', b.request_id);
          const metadata = (b as ReturnType<typeof parseDeviceRegister>)
            .metadata;
          const model = canonicalModel(metadata);
          const [counter] = await m.query(
            `INSERT INTO device_model_counters(registry_id,model_key_version,model_key,last_assigned) VALUES($1,1,$2,1)
            ON CONFLICT(registry_id,model_key_version,model_key) DO UPDATE SET last_assigned=device_model_counters.last_assigned+1
            WHERE device_model_counters.last_assigned<9223372036854775807 RETURNING last_assigned`,
            [r.registry_id, model.model_key],
          );
          if (!counter) deviceError(503, 'counter_exhausted', b.request_id);
          [p] = await m.query(
            `INSERT INTO device_profiles(registry_id,device_id,platform,manufacturer,model_code,reported_model_label,model_key_version,model_key,model_label,model_sequence)
            VALUES($1,$2,$3,$4,$5,$6,1,$7,$8,$9) RETURNING *`,
            [
              r.registry_id,
              device,
              metadata.platform,
              metadata.manufacturer,
              metadata.model_code,
              metadata.model_label,
              model.model_key,
              model.model_label,
              counter.last_assigned,
            ],
          );
          r.directory_revision = await this.bump(m, r.registry_id);
        }
      } else if (!p) {
        status = 404;
        response = deviceErrorBody('profile_not_found', b.request_id);
      } else {
        const edit = b as ReturnType<typeof parseDeviceEdit>;
        if (String(p.profile_revision) !== edit.expected_profile_revision) {
          status = 409;
          response = deviceErrorBody(
            'revision_conflict',
            b.request_id,
            this.profile(p, scope),
          );
        } else if (p.custom_name !== edit.custom_name) {
          if (
            BigInt(p.profile_revision) === MAX ||
            BigInt(r.directory_revision) === MAX
          )
            deviceError(503, 'registry_unavailable', b.request_id);
          [p] = await m.query(
            'WITH changed AS (UPDATE device_profiles SET custom_name=$3,profile_revision=profile_revision+1,updated_at=now() WHERE registry_id=$1 AND device_id=$2 RETURNING *) SELECT * FROM changed',
            [r.registry_id, device, edit.custom_name],
          );
          r.directory_revision = await this.bump(m, r.registry_id);
        }
      }
      response ??= {
        contract_version: 1,
        request_id: b.request_id,
        local_revision: b.local_revision,
        profile: this.profile(p, scope),
        directory_revision: String(r.directory_revision),
      };
      await m.query(
        'INSERT INTO device_profile_requests(registry_id,device_id,request_id,operation,request_canonical,http_status,response_json) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [
          r.registry_id,
          device,
          b.request_id,
          operation,
          canonical,
          status,
          response,
        ],
      );
      return { status, body: response };
    });
    // Los resultados terminales se lanzan después del commit del recibo.
    if (result.status !== 200) {
      throw new HttpException(result.body, result.status);
    }
    return result.body;
  }

  private async bump(m: EntityManager, registry: string): Promise<string> {
    const [r] = await m.query(
      'WITH changed AS (UPDATE device_registry_state SET directory_revision=directory_revision+1 WHERE registry_id=$1 RETURNING directory_revision) SELECT * FROM changed',
      [registry],
    );
    return r.directory_revision;
  }

  directory(a: BusinessAccess, query: unknown) {
    const q = obj(query);
    if (Object.keys(q).some((k) => !['limit', 'cursor'].includes(k)))
      deviceError(400, 'invalid_cursor');
    let limit =
      q.limit === undefined
        ? 100
        : typeof q.limit === 'string' && /^(?:[1-9][0-9]?|100)$/.test(q.limit)
          ? Number(q.limit)
          : 0;
    if (!limit) deviceError(400, 'invalid_cursor');
    let cursor: any = null;
    if (q.cursor !== undefined) {
      try {
        if (
          typeof q.cursor !== 'string' ||
          !/^[A-Za-z0-9_-]{1,2048}$/.test(q.cursor)
        )
          throw Error();
        const bytes = Buffer.from(q.cursor, 'base64url');
        if (bytes.toString('base64url') !== q.cursor) throw Error();
        cursor = obj(
          JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
        );
        keys(
          cursor,
          [
            'version',
            'scope',
            'directory_revision',
            'last_device_id',
            'limit',
            'expires_at',
          ],
          true,
        );
        if (
          cursor.version !== 1 ||
          !Number.isInteger(cursor.limit) ||
          cursor.limit < 1 ||
          cursor.limit > 100 ||
          !Number.isSafeInteger(cursor.expires_at) ||
          cursor.expires_at > Date.now() + 300000
        )
          throw Error();
        parseDeviceScope(cursor.scope);
        decimal(cursor.directory_revision, true);
        text(cursor.last_device_id);
        if (q.limit !== undefined && limit !== cursor.limit) throw Error();
        limit = cursor.limit;
      } catch {
        deviceError(400, 'invalid_cursor');
      }
      if (cursor.expires_at <= Date.now()) deviceError(410, 'cursor_expired');
    }
    return this.access.directory(a, async (m, s, r) => {
      const scope = this.access.scope(s, r);
      if (
        cursor &&
        (canonicalDeviceRequest(cursor.scope) !==
          canonicalDeviceRequest(scope) ||
          cursor.directory_revision !== String(r.directory_revision))
      )
        deviceError(409, 'directory_changed');
      const rows = await m.query(
        'SELECT * FROM device_profiles WHERE registry_id=$1 AND device_id COLLATE "C">$2 COLLATE "C" ORDER BY device_id COLLATE "C" LIMIT $3',
        [r.registry_id, cursor?.last_device_id ?? '', limit + 1],
      );
      const items = rows.slice(0, limit).map((p) => this.profile(p, scope));
      const next =
        rows.length > limit
          ? Buffer.from(
              JSON.stringify({
                version: 1,
                scope,
                directory_revision: String(r.directory_revision),
                last_device_id: items.at(-1)!.device_id,
                limit,
                expires_at: cursor?.expires_at ?? Date.now() + 300000,
              }),
            ).toString('base64url')
          : null;
      return {
        contract_version: 1,
        scope,
        directory_revision: String(r.directory_revision),
        items,
        next_cursor: next,
      };
    });
  }
}
