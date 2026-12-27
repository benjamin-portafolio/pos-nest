import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { RecoveryAdminAccess } from '../recovery/recovery-administration.service';
import { DeviceProfileRegistryService } from './device-profile-registry.service';
import { deviceError } from './device-profile-error';
import { keys, obj, text, uuid } from './dto/validation';

@Injectable()
export class DeviceProfileAdministrationService {
  constructor(
    private readonly db: DataSource,
    private readonly registry: DeviceProfileRegistryService,
  ) {}

  private atDestination<T>(
    a: RecoveryAdminAccess,
    write: boolean,
    fn: (m: any, s: any, r: any) => Promise<T>,
  ) {
    if (a.protocol !== '1') deviceError(400, 'invalid_admin_destination');
    uuid(a.server);
    uuid(a.generation);
    return this.db.transaction(async (m) => {
      const [s] = await m.query(
        'SELECT * FROM server_state WHERE singleton FOR ' +
          (write ? 'UPDATE' : 'SHARE'),
      );
      if (
        !s ||
        s.server_instance_id !== a.server ||
        s.generation_id !== a.generation
      )
        deviceError(409, 'generation_mismatch');
      if (s.mode === 'recovering' || s.active_recovery_id)
        deviceError(423, 'server_recovering');
      const r = await this.registry.lock(m, false, write);
      return fn(m, s, r);
    });
  }

  status(a: RecoveryAdminAccess) {
    return this.atDestination(a, false, async (m, s, r) => ({
      contract_version: 1,
      server_instance_id: s.server_instance_id,
      generation_id: s.generation_id,
      revision: s.revision,
      device_registry: r,
      adoptions: await m.query(
        'SELECT request_id,device_id,token_hash,state,expires_at,approved_at,approved_by,reason FROM device_profile_adoptions WHERE registry_id=$1 ORDER BY created_at DESC LIMIT 100',
        [r.registry_id],
      ),
    }));
  }

  execute(a: RecoveryAdminAccess, body: unknown) {
    const b = obj(body);
    const common = [
      'action',
      'expected_revision',
      'registry_id',
      'actor',
      'reason',
    ];
    const adoption =
      b.action === 'approve_device_profile_adoption' ||
      b.action === 'revoke_device_profile_adoption';
    const restore = b.action === 'restore_device_registry';
    if (
      ![
        'initialize_device_registry',
        'restore_device_registry',
        'suspend_device_registry',
        'approve_device_profile_adoption',
        'revoke_device_profile_adoption',
      ].includes(String(b.action))
    )
      deviceError(400, 'invalid_contract');
    keys(
      b,
      [
        ...common,
        ...(adoption
          ? ['request_id', 'device_id', 'token_hash', 'replace_request_id']
          : []),
        ...(restore ? ['evidence'] : []),
      ],
      true,
    );
    if (
      !Number.isSafeInteger(b.expected_revision) ||
      Number(b.expected_revision) < 0
    )
      deviceError(400, 'invalid_contract');
    uuid(b.registry_id);
    text(b.actor);
    text(b.reason, 1024);
    if (adoption) {
      uuid(b.request_id);
      text(b.device_id);
      if (
        typeof b.token_hash !== 'string' ||
        !/^[0-9a-f]{64}$/.test(b.token_hash)
      )
        deviceError(400, 'invalid_contract');
      if (b.replace_request_id !== null) uuid(b.replace_request_id);
    }
    if (restore) {
      const e = obj(b.evidence);
      keys(e, ['kind', 'reference', 'no_later_writes'], true);
      if (
        !['final_cut', 'pitr'].includes(String(e.kind)) ||
        e.no_later_writes !== true
      )
        deviceError(400, 'invalid_contract');
      text(e.reference, 1024);
    }
    return this.atDestination(a, true, async (m, s, r) => {
      if (s.revision !== b.expected_revision)
        deviceError(409, 'admin_state_changed');
      if (r.registry_id !== b.registry_id)
        deviceError(409, 'registry_mismatch');
      if (b.action === 'initialize_device_registry') {
        if (r.status !== 'unavailable' || r.directory_revision !== '0')
          deviceError(409, 'registry_already_initialized');
        const [ever] = await m.query(
          "SELECT 1 FROM recovery_audit WHERE action='initialize_device_registry' AND details->>'registry_id'=$1 LIMIT 1",
          [r.registry_id],
        );
        if (ever) deviceError(409, 'continuity_evidence_required');
        for (const table of [
          'device_model_counters',
          'device_profiles',
          'device_profile_requests',
          'device_profile_adoptions',
        ]) {
          const [row] = await m.query(`SELECT 1 FROM ${table} LIMIT 1`);
          if (row) deviceError(409, 'registry_not_empty');
        }
        await m.query(
          "UPDATE device_registry_state SET status='ready' WHERE singleton",
        );
      } else if (restore) {
        if (!(await this.registry.integrity(m, r.registry_id)))
          deviceError(503, 'registry_unavailable');
        // La evidencia del corte final es una declaración administrativa auditada;
        // MAX/COUNT ni un respaldo antiguo acreditan ausencia de commits posteriores.
        await m.query(
          "UPDATE device_registry_state SET status='ready' WHERE singleton",
        );
      } else if (b.action === 'suspend_device_registry') {
        await m.query(
          "UPDATE device_registry_state SET status='unavailable' WHERE singleton",
        );
      } else {
        const [row] = await m.query(
          'SELECT * FROM device_profile_adoptions WHERE request_id=$1 AND registry_id=$2 FOR UPDATE',
          [b.request_id, r.registry_id],
        );
        if (
          !row ||
          row.device_id !== b.device_id ||
          row.token_hash !== b.token_hash ||
          row.server_instance_id !== s.server_instance_id ||
          row.generation_id !== s.generation_id
        )
          deviceError(409, 'adoption_mismatch');
        if (b.action === 'approve_device_profile_adoption') {
          if (r.status !== 'ready') deviceError(503, 'registry_unavailable');
          if (
            row.state !== 'pending' ||
            new Date(row.expires_at).getTime() <= Date.now()
          )
            deviceError(409, 'adoption_expired');
          const [history] = await m.query(
            'SELECT 1 FROM sync_bindings WHERE device_id=$1',
            [row.device_id],
          );
          if (history) deviceError(403, 'binding_required');
          await m.query(
            "UPDATE device_profile_adoptions SET state='expired' WHERE registry_id=$1 AND state='approved' AND expires_at<=now()",
            [r.registry_id],
          );
          const [owner] = await m.query(
            "SELECT request_id FROM device_profile_adoptions WHERE registry_id=$1 AND device_id=$2 AND state='approved'",
            [r.registry_id, row.device_id],
          );
          if ((owner?.request_id ?? null) !== b.replace_request_id)
            deviceError(409, 'adoption_replacement_required');
          if (owner)
            await m.query(
              "UPDATE device_profile_adoptions SET state='revoked' WHERE request_id=$1",
              [owner.request_id],
            );
          await m.query(
            "UPDATE device_profile_adoptions SET state='approved',expires_at=now()+interval '30 days',approved_at=now(),approved_by=$2,reason=$3 WHERE request_id=$1",
            [row.request_id, b.actor, b.reason],
          );
        } else {
          if (b.replace_request_id !== null)
            deviceError(400, 'invalid_contract');
          await m.query(
            "UPDATE device_profile_adoptions SET state='revoked' WHERE request_id=$1",
            [row.request_id],
          );
        }
      }
      await m.query(
        'UPDATE server_state SET revision=revision+1 WHERE singleton',
      );
      await m.query(
        'INSERT INTO recovery_audit(action,details) VALUES($1,$2)',
        [
          b.action,
          {
            ...b,
            server_instance_id: s.server_instance_id,
            generation_id: s.generation_id,
          },
        ],
      );
      return {
        contract_version: 1,
        action: b.action,
        revision: s.revision + 1,
        registry_id: r.registry_id,
      };
    });
  }
}
