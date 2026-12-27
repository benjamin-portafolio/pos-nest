import { DeviceProfileRegistryService } from '../device-profiles/device-profile-registry.service';
import { Injectable, Optional } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { RecoveryEligibilityService } from './recovery-eligibility.service';
import { isUuid } from './recovery-contract';
import { recoveryError } from './recovery-errors';

interface AdminServerState {
  server_instance_id: string;
  generation_id: string;
  revision: number;
  mode: 'empty' | 'recovering' | 'active';
  recovery_enabled: boolean;
  automatic_enrollment: boolean;
  dataset_id: string | null;
  active_recovery_id: string | null;
  schema_fingerprint: string;
}
export interface RecoveryAdminAccess {
  server?: string;
  generation?: string;
  protocol?: string;
}
@Injectable()
export class RecoveryAdministrationService {
  constructor(
    private readonly db: DataSource,
    private readonly eligibility: RecoveryEligibilityService,
    @Optional() private readonly deviceRegistry?: DeviceProfileRegistryService,
  ) {}

  private atDestination<T>(
    a: RecoveryAdminAccess,
    write: boolean,
    fn: (m: EntityManager, s: AdminServerState) => Promise<T>,
  ) {
    if (a.protocol !== '1' || !isUuid(a.server) || !isUuid(a.generation))
      recoveryError(400, 'invalid_admin_destination');
    return this.db.transaction(async (m) => {
      const [s] = await m.query<AdminServerState[]>(
        'SELECT * FROM server_state WHERE singleton FOR ' +
          (write ? 'UPDATE' : 'SHARE'),
      );
      if (
        !s ||
        s.server_instance_id !== a.server ||
        s.generation_id !== a.generation
      )
        recoveryError(409, 'generation_mismatch');
      return fn(m, s);
    });
  }

  status(a: RecoveryAdminAccess) {
    return this.atDestination(a, false, async (m, s) => {
      const report = await this.eligibility.inspect(m, s);
      const requests = await m.query<Record<string, unknown>[]>(
        `SELECT r.request_id,r.package_id,r.manifest_digest,
        r.source_device_id,r.decision,r.created_at,s.state AS session_state,
        s.updated_at,s.diagnostic,
        (SELECT count(*)::int FROM recovery_chunks c WHERE c.recovery_id=r.request_id) AS received_chunks
        FROM recovery_connection_requests r LEFT JOIN recovery_sessions s ON s.recovery_id=r.request_id
        WHERE r.server_instance_id=$1 AND r.generation_id=$2
        ORDER BY r.created_at DESC LIMIT 100`,
        [s.server_instance_id, s.generation_id],
      );
      return {
        protocol_version: 1,
        server_instance_id: s.server_instance_id,
        generation_id: s.generation_id,
        revision: s.revision,
        server_mode: s.mode,
        recovery_enabled: s.recovery_enabled,
        automatic_enrollment: s.automatic_enrollment,
        dataset_id: s.dataset_id,
        active_recovery_id: s.active_recovery_id,
        eligibility: report,
        requests,
      };
    });
  }

  /** Read the existing event log; never mutate business data or sync status. */
  events(a: RecoveryAdminAccess, before: unknown) {
    if (
      before !== undefined &&
      (typeof before !== 'string' ||
        !/^(0|[1-9][0-9]{0,18})$/.test(before) ||
        BigInt(before) > 9223372036854775807n)
    )
      recoveryError(400, 'invalid_admin_cursor');
    return this.atDestination(a, false, async (m, s) => {
      if (s.mode === 'recovering') recoveryError(423, 'server_recovering');
      const rows = await m.query<Record<string, unknown>[]>(
        `SELECT event_id,aggregate_type,aggregate_id,event_type,device_id,user_id,
          server_sequence::text,created_at_local,created_at_server,sync_status,rejection_reason
         FROM events ${before === undefined ? '' : 'WHERE server_sequence < $1::bigint'}
         ORDER BY events.server_sequence DESC LIMIT 31`,
        before === undefined ? [] : [before],
      );
      const events = rows.slice(0, 30);
      // Resolución agrupada bajo el guard admin existente; sin usar credenciales de dispositivos.
      if (
        this.deviceRegistry &&
        (await this.deviceRegistry.schemaAvailable(m))
      ) {
        const [registry] = await m.query(
          'SELECT * FROM device_registry_state WHERE singleton FOR SHARE',
        );
        if (registry?.status === 'ready') {
          const profiles = await m.query(
            `SELECT device_id,coalesce(custom_name,model_label||' #'||model_sequence::text) AS display_name FROM device_profiles WHERE registry_id=$1 AND device_id=ANY($2::text[])`,
            [registry.registry_id, events.map((e) => e.device_id)],
          );
          const names = new Map(
            profiles.map((p) => [p.device_id, p.display_name]),
          );
          for (const event of events)
            event.device_name = names.get(event.device_id) ?? event.device_id;
        }
      }
      return {
        protocol_version: 1,
        server_instance_id: s.server_instance_id,
        generation_id: s.generation_id,
        events,
        next_before: rows.length > 30 ? events[29].server_sequence : null,
      };
    });
  }

  event(a: RecoveryAdminAccess, id: string) {
    if (!isUuid(id)) recoveryError(400, 'invalid_event_id');
    return this.atDestination(a, false, async (m, s) => {
      if (s.mode === 'recovering') recoveryError(423, 'server_recovering');
      const [event] = await m.query<Record<string, unknown>[]>(
        `SELECT event_id,
          CASE WHEN octet_length(payload::text) <= 1048576 THEN payload ELSE NULL END AS payload,
          octet_length(payload::text) > 1048576 AS payload_omitted
         FROM events WHERE event_id=$1`,
        [id],
      );
      if (!event) recoveryError(404, 'admin_event_not_found');
      return {
        protocol_version: 1,
        server_instance_id: s.server_instance_id,
        generation_id: s.generation_id,
        event,
      };
    });
  }

  execute(a: RecoveryAdminAccess, body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body))
      recoveryError(400, 'invalid_admin_action');
    const b = body as Record<string, unknown>;
    if (
      Object.keys(b).some(
        (k) => !['action', 'expected_revision', 'request_id'].includes(k),
      ) ||
      typeof b.action !== 'string' ||
      ![
        'enable',
        'disable',
        'approve',
        'reject',
        'enrollment-enable',
        'enrollment-disable',
      ].includes(b.action) ||
      !Number.isSafeInteger(b.expected_revision) ||
      Number(b.expected_revision) < 0 ||
      (['approve', 'reject'].includes(String(b.action))
        ? !isUuid(b.request_id)
        : b.request_id !== undefined)
    )
      recoveryError(400, 'invalid_admin_action');
    return this.atDestination(a, true, async (m, s) => {
      if (s.revision !== b.expected_revision)
        recoveryError(409, 'admin_state_changed');
      if (
        b.action === 'enrollment-enable' ||
        b.action === 'enrollment-disable'
      ) {
        if (s.active_recovery_id || s.mode === 'recovering')
          recoveryError(409, 'active_recovery');
        if (b.action === 'enrollment-enable' && s.mode !== 'active')
          recoveryError(409, 'bootstrap_unavailable');
        await m.query(
          'UPDATE server_state SET automatic_enrollment=$1 WHERE singleton',
          [b.action === 'enrollment-enable'],
        );
      } else if (b.action === 'enable') {
        const report = await this.eligibility.inspect(m, s);
        if (!report.eligible) recoveryError(409, 'destination_not_eligible');
        await m.query(
          'UPDATE server_state SET recovery_enabled=true WHERE singleton',
        );
      } else if (b.action === 'disable') {
        // The source must abort or finish first; do not strand a live attempt.
        if (s.active_recovery_id || s.mode === 'recovering')
          recoveryError(409, 'active_recovery');
        await m.query(
          'UPDATE server_state SET recovery_enabled=false WHERE singleton',
        );
        await m.query(`UPDATE recovery_connection_requests SET decision='pending'
          WHERE decision='approved' AND request_id NOT IN (SELECT recovery_id FROM recovery_sessions WHERE state='completed')`);
        await m.query(`UPDATE recovery_authorizations SET revoked=true
          WHERE issuer <> 'connection-approval' OR recovery_id NOT IN (SELECT recovery_id FROM recovery_sessions WHERE state='completed')`);
      } else {
        const [request] = await m.query<{ decision: string }[]>(
          `SELECT * FROM recovery_connection_requests
          WHERE request_id=$1 AND server_instance_id=$2 AND generation_id=$3 FOR UPDATE`,
          [b.request_id, s.server_instance_id, s.generation_id],
        );
        if (!request) recoveryError(404, 'admin_request_not_found');
        if (s.active_recovery_id || s.mode === 'recovering')
          recoveryError(409, 'active_recovery');
        const [session] = await m.query<{ state: string }[]>(
          'SELECT state FROM recovery_sessions WHERE recovery_id=$1',
          [b.request_id],
        );
        if (session && session.state !== 'aborted')
          recoveryError(409, 'admin_session_started');
        if (b.action === 'approve') {
          if (!s.recovery_enabled) recoveryError(409, 'recovery_disabled');
          if (request.decision === 'rejected')
            recoveryError(409, 'admin_request_rejected');
          const report = await this.eligibility.inspect(m, s);
          if (!report.eligible) recoveryError(409, 'destination_not_eligible');
          await m.query(
            `UPDATE recovery_authorizations SET revoked=false WHERE recovery_id=$1
            AND issuer='connection-approval' AND server_instance_id=$2 AND generation_id=$3`,
            [b.request_id, s.server_instance_id, s.generation_id],
          );
        } else {
          await m.query(
            'UPDATE recovery_authorizations SET revoked=true WHERE recovery_id=$1',
            [b.request_id],
          );
          await m.query(
            "UPDATE recovery_bootstrap_grants SET revoked=true WHERE issuer='connection-source' AND recipient=$1",
            [b.request_id],
          );
        }
        await m.query(
          'UPDATE recovery_connection_requests SET decision=$1 WHERE request_id=$2',
          [b.action === 'approve' ? 'approved' : 'rejected', b.request_id],
        );
      }
      await m.query(
        'UPDATE server_state SET revision=revision+1 WHERE singleton',
      );
      await m.query(
        'INSERT INTO recovery_audit(recovery_id,action,details) VALUES($1,$2,$3)',
        [
          b.request_id ?? null,
          b.action,
          {
            issuer: 'desktop-recovery-admin',
            server_instance_id: s.server_instance_id,
            generation_id: s.generation_id,
            expected_revision: b.expected_revision,
          },
        ],
      );
      return {
        protocol_version: 1,
        server_instance_id: s.server_instance_id,
        generation_id: s.generation_id,
        revision: s.revision + 1,
        action: b.action,
      };
    });
  }
}
