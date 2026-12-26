import { CajaCompartidaActualizadaPayload } from './payloads/caja-compartida-actualizada.payload';
import { initialSharedCash } from './shared-cash-state';
import { SaleReconciliationEffectEntity } from '../entities/sale-reconciliation-effect.entity';
import { OperacionVentaConciliadaPayload } from './payloads/operacion-venta-conciliada.payload';
import { SaleAdjustmentEntity } from '../entities/sale-adjustment.entity';
import { adjustmentDuplicateMatches } from './payloads/sale-adjustment-identity';
import { cashDuplicateMatches } from './payloads/cash-event-identity';
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { EntityManager } from 'typeorm';
import { EventEntity } from '../entities/event.entity';
import { EventRefEntity } from '../entities/event-ref.entity';
import { CashSessionEntity } from '../entities/cash-session.entity';
import { CashMovementEntity } from '../entities/cash-movement.entity';
import { SalePaymentEntity } from '../entities/sale-payment.entity';
import { CustomerPaymentEntity } from '../entities/customer-payment.entity';
import { FinancialEntryEntity } from '../entities/financial-entry.entity';
import { EventSyncStatus } from '../enums/event-sync-status.enum';
import { PushEventDto, PushEventResultDto } from './dto/push-events.dto';
import { CajaAbiertaPayload } from './payloads/caja-abierta.payload';
import { CajaCerradaPayload } from './payloads/caja-cerrada.payload';
import { CashMovementEvidence } from './payloads/cash-movement-evidence';
import { CashOperationPayload } from './payloads/cash-operation.payload';
import { requiredUuidV4 } from './payloads/inventory-movement.payload';
import { SyncConflictService } from './sync-conflict.service';

@Injectable()
export class CashEventHandler {
  constructor(private readonly conflicts: SyncConflictService) {}
  supports(type: string): boolean {
    return (
      type === CajaCompartidaActualizadaPayload.eventType ||
      type === CajaAbiertaPayload.eventType ||
      type === CajaCerradaPayload.eventType
    );
  }
  async apply(
    m: EntityManager,
    e: PushEventDto,
    allowException = false,
  ): Promise<PushEventResultDto> {
    if (e.event_type === CajaCompartidaActualizadaPayload.eventType)
      return this.shared(m, e, allowException);
    let p: CajaAbiertaPayload | CajaCerradaPayload;
    try {
      requiredUuidV4(e.event_id, 'event_id');
      requiredUuidV4(e.aggregate_id, 'session_id');
      if (
        e.aggregate_type !== CajaAbiertaPayload.aggregateType ||
        e.base_version !== 1 ||
        e.base_server_sequence != null
      )
        throw new Error('Sobre de caja inválido.');
      p =
        e.event_type === CajaAbiertaPayload.eventType
          ? CajaAbiertaPayload.fromJson(e.payload)
          : CajaCerradaPayload.fromJson(e.payload);
    } catch (error) {
      return this.rejected(e, (error as Error).message);
    }
    // La misma exclusión se toma en apertura, cierre y operaciones, incluso sin fila aún.
    await this.lock(m, 'device:' + e.device_id);
    await this.lock(m, 'session:' + e.aggregate_id);
    const duplicate = await m.findOneBy(EventEntity, { eventId: e.event_id });
    if (duplicate)
      return cashDuplicateMatches(e, duplicate) &&
        adjustmentDuplicateMatches(e, duplicate)
        ? this.result(duplicate, 'duplicate')
        : this.rejected(e, 'El event_id ya existe con otro contenido.');
    const dependency = await this.dependencies(m, e, p.dependencyEventIds);
    if (dependency) return dependency;
    const session = await m.findOneBy(CashSessionEntity, {
      id: e.aggregate_id,
    });
    if (p instanceof CajaAbiertaPayload) {
      if (session || (await this.occupied(m, e.device_id)))
        return this.conflict(
          m,
          e,
          'Ya existe una sesión abierta o esta identidad fue utilizada.',
        );
      const [prior]=await m.query(`SELECT s.id FROM cash_sessions s JOIN events e ON e.event_id=coalesce((s.shared_state->'members'->>$1)::uuid,s.created_event_id) WHERE s.status='closed' AND (s.device_id=$1 OR s.shared_state->'members' ? $1) ORDER BY e.server_sequence DESC LIMIT 1`,[e.device_id]);
      const previous=prior?await m.findOneByOrFail(CashSessionEntity,{id:prior.id}):null;
      if((previous?.sharedState?.final_event_id ?? previous?.lastEventId ?? null)!==p.previousCloseEventId ||
          (previous?.sharedState && (!Object.hasOwn(previous.sharedState.finishes,e.device_id) || !p.releaseEventIds.includes(previous.sharedState.finishes[e.device_id].event_id)))) {
        return this.conflict(m,e,'La apertura no depende de la finalización y del fin de operaciones de la participación anterior.');
      }
      const saved = await this.save(
        m,
        { ...e, payload: p.toJson() },
        EventSyncStatus.SYNCED,
      );
      await m.save(CashSessionEntity, {
        id: e.aggregate_id,
        deviceId: e.device_id,
        openedByUserId: e.user_id,
        status: 'open',
        openedAtMs: String(p.openedAtMs),
        openingMinor: String(p.openingMinor),
        previousCloseEventId: p.previousCloseEventId,
        sharedState: p.sharedName
          ? initialSharedCash(p.sharedName, e.device_id, e.event_id)
          : null,
        createdEventId: e.event_id,
        lastEventId: e.event_id,
        lastServerSequence: saved.serverSequence,
      });
      await this.refs(m, saved, e.aggregate_id, true);
      return this.result(saved, 'accepted');
    }
    if (
      !session ||
      session.sharedState ||
      session.deviceId !== e.device_id ||
      session.status !== 'open' ||
      session.createdEventId !== p.openingEventId
    )
      return this.conflict(
        m,
        e,
        'La sesión no está abierta o pertenece a otro dispositivo.',
      );
    const evidence = await this.allEvidence(m, session.id);
    try {
      p.verify(session.openingMinor, evidence);
    } catch (error) {
      return this.conflict(m, e, (error as Error).message);
    }
    const saved = await this.save(
      m,
      { ...e, payload: p.toJson() },
      EventSyncStatus.SYNCED,
    );
    await m.save(CashSessionEntity, {
      ...session,
      status: 'closed',
      closedByUserId: e.user_id,
      closedAtMs: String(p.closedAtMs),
      countedMinor: String(p.countedMinor),
      incomeMinor: p.incomeMinor,
      expenseMinor: p.expenseMinor,
      expectedMinor: p.expectedMinor,
      differenceMinor: p.differenceMinor,
      notes: p.notes,
      closeSnapshot: p.toJson(),
      lastEventId: e.event_id,
      lastServerSequence: saved.serverSequence,
      version: 2,
    });
    await this.refs(m, saved, session.id);
    return this.result(saved, 'accepted');
  }
  async operation(
    m: EntityManager,
    e: PushEventDto,
    apply: () => Promise<PushEventResultDto>,
  ): Promise<PushEventResultDto> {
    if (!CashOperationPayload.hasBinding(e)) return apply();
    let p: CashOperationPayload | null;
    try {
      p = CashOperationPayload.fromEvent(e);
    } catch (error) {
      return this.rejected(e, (error as Error).message);
    }
    if (!p) return apply();
    await this.lock(m, 'device:' + e.device_id);
    await this.lock(m, 'session:' + p.cash.sessionId);
    const duplicate = await m.findOneBy(EventEntity, { eventId: e.event_id });
    if (duplicate)
      return cashDuplicateMatches(e, duplicate) &&
        adjustmentDuplicateMatches(e, duplicate)
        ? this.result(duplicate, 'duplicate')
        : this.rejected(e, 'El event_id ya existe con otro contenido.');
    const dependency = await this.dependencies(m, e, [p.cash.openingEventId]);
    if (dependency) return dependency;
    const session = await m.findOneBy(CashSessionEntity, {
      id: p.cash.sessionId,
    });
    if (
      !session ||
      session.createdEventId !== p.cash.openingEventId ||
      (session.sharedState
        ? !Object.hasOwn(session.sharedState.members, e.device_id) ||
          Object.hasOwn(session.sharedState.finishes, e.device_id) ||
          (session.status === 'closed' && !session.sharedState.exception_reason)
        : session.deviceId !== e.device_id || session.status !== 'open')
    )
      return this.conflict(
        m,
        e,
        'Operación conservada: caja cerrada, inexistente o de otro dispositivo.',
        p.cash.sessionId,
      );
    const result = await apply();
    if (result.status !== 'accepted') return result;
    const origin =
      p.sourceType === 'sale_adjustment'
        ? await m.findOneBy(SaleAdjustmentEntity, { id: p.sourceId })
        : p.sourceType === 'sale_payment'
          ? await m.findOneBy(SalePaymentEntity, { id: p.sourceId })
          : p.sourceType === 'customer_payment'
            ? await m.findOneBy(CustomerPaymentEntity, { id: p.sourceId })
            : await m.findOneBy(FinancialEntryEntity, { id: p.sourceId });
    if (
      !origin ||
      origin.method !== 'cash' ||
      (origin instanceof SaleAdjustmentEntity
        ? origin.totalMinor
        : origin instanceof SalePaymentEntity
          ? String(
              BigInt(origin.amountMinor) +
                BigInt(origin.cashRoundingMinor ?? 0),
            )
          : origin.amountMinor) !== String(p.amountMinor) ||
      origin.createdEventId !== e.event_id ||
      (origin instanceof FinancialEntryEntity &&
        origin.direction !== p.direction)
    )
      throw new Error('El origen real no coincide con el movimiento.');
    await m.insert(CashMovementEntity, {
      id: p.cash.movementId,
      sessionId: session.id,
      direction: p.direction,
      amountMinor: String(p.amountMinor),
      salePaymentId: p.sourceType === 'sale_payment' ? p.sourceId : null,
      customerPaymentId:
        p.sourceType === 'customer_payment' ? p.sourceId : null,
      financialEntryId: p.sourceType === 'financial_entry' ? p.sourceId : null,
      saleAdjustmentId: p.sourceType === 'sale_adjustment' ? p.sourceId : null,
      createdEventId: e.event_id,
      lastEventId: e.event_id,
      lastServerSequence:
        result.server_sequence == null ? null : String(result.server_sequence),
    });
    const saved = await m.findOneByOrFail(EventEntity, { eventId: e.event_id });
    await this.refs(m, saved, session.id, false, p.cash.movementId);
    return result;
  }
  private async occupied(
    m: EntityManager,
    device: string,
    except?: string,
  ): Promise<boolean> {
    const rows = await m.query(
      `SELECT id FROM cash_sessions WHERE ($2::uuid IS NULL OR id<>$2::uuid) AND
      ((shared_state IS NULL AND device_id=$1 AND status='open') OR
       (shared_state->'members' ? $1 AND (shared_state->>'final_event_id' IS NULL OR NOT (shared_state->'finishes' ? $1)))) LIMIT 1`,
      [device, except ?? null],
    );
    return rows.length > 0;
  }

  private async shared(
    m: EntityManager,
    e: PushEventDto,
    allowException: boolean,
  ): Promise<PushEventResultDto> {
    let p: CajaCompartidaActualizadaPayload;
    try {
      requiredUuidV4(e.event_id, 'event_id');
      requiredUuidV4(e.aggregate_id, 'session_id');
      if (
        e.aggregate_type !== 'cash_session' ||
        e.base_version !== 1 ||
        e.base_server_sequence != null
      )
        throw new Error('Sobre de caja inválido.');
      p = CajaCompartidaActualizadaPayload.fromJson(e.payload);
    } catch (error) {
      return this.rejected(e, (error as Error).message);
    }
    if (p.action === 'exception' && !allowException)
      return this.rejected(
        e,
        'Se requiere autorización de administrador para finalizar con excepción.',
      );
    await this.lock(m, 'device:' + e.device_id);
    await this.lock(m, 'session:' + e.aggregate_id);
    const duplicate = await m.findOneBy(EventEntity, { eventId: e.event_id });
    if (duplicate)
      return cashDuplicateMatches(e, duplicate)
        ? this.result(duplicate, 'duplicate')
        : this.rejected(e, 'El event_id ya existe con otro contenido.');
    const dep = await this.dependencies(m, e, p.dependencyEventIds);
    if (dep) return dep;
    const s = await m.findOneBy(CashSessionEntity, { id: e.aggregate_id });
    if (!s?.sharedState || s.createdEventId !== p.openingEventId)
      return this.conflict(
        m,
        e,
        'Caja compartida inexistente o apertura incorrecta.',
      );
    const state = structuredClone(s.sharedState);
    const movements = await this.allEvidence(m, s.id);
    const own: string[] = [];
    for (const movement of movements.filter(
      (v) => v.sourceType !== 'sale_reconciliation',
    )) {
      const origin = await m.findOneByOrFail(EventEntity, {
        eventId: movement.eventId,
      });
      if (origin.deviceId === e.device_id) own.push(origin.eventId);
    }
    own.sort();
    if (p.action === 'subscribe') {
      if (
        state.final_event_id ||
        Object.keys(state.proposals).length ||
        Object.keys(state.finishes).length
      )
        return this.conflict(
          m,
          e,
          'La participación queda congelada al terminar operaciones o iniciar el corte.',
        );
      if (Object.hasOwn(state.members, e.device_id))
        return this.conflict(
          m,
          e,
          'El dispositivo ya participa en esta sesión.',
        );
      if (await this.occupied(m, e.device_id, s.id))
        return this.conflict(m, e, 'El dispositivo ya tiene otra caja activa.');
      state.members = { ...state.members, [e.device_id]: e.event_id };
    } else {
      if (!Object.hasOwn(state.members, e.device_id))
        return this.conflict(
          m,
          e,
          'El dispositivo no está suscrito a esta caja.',
        );
      if (p.action === 'finish' || p.action === 'propose') {
        if (p.action === 'finish' && Object.hasOwn(state.finishes, e.device_id))
          return this.conflict(
            m,
            e,
            'El fin de operaciones ya fue registrado.',
          );
        if (p.action === 'propose' && state.final_event_id)
          return this.conflict(m, e, 'El corte ya fue finalizado.');
        if (
          p.action === 'finish' &&
          JSON.stringify(own) !== JSON.stringify(p.eventIds)
        )
          return this.conflict(
            m,
            e,
            'El fin no incluye exactamente las operaciones de este dispositivo.',
          );
        if (p.action === 'finish')
          state.finishes = {
            ...state.finishes,
            [e.device_id]: { event_id: e.event_id, event_ids: p.eventIds },
          };
        else {
          // Verify the observed subset, not the full server set: other devices may have uploaded meanwhile.
          const subset = movements.filter((v) =>
            p.close!.movements.some((x) => x.movementId === v.movementId),
          );
          try {
            p.close!.verify(s.openingMinor, subset);
          } catch (error) {
            return this.conflict(m, e, (error as Error).message);
          }
          state.proposals[e.event_id] = {
            device_id: e.device_id,
            user_id: e.user_id,
            close: p.close!.toJson(),
          };
        }
      } else {
        if (state.final_event_id)
          return this.conflict(
            m,
            e,
            'Ya existe una finalización; se conserva la solicitud para revisión.',
          );
        const selected = state.proposals[p.proposalId!];
        if (!selected)
          return this.conflict(
            m,
            e,
            'Selecciona un conteo provisional existente.',
          );
        const original = CajaCerradaPayload.fromJson(selected.close);
        if (
          original.countedMinor !== p.close!.countedMinor ||
          original.closedAtMs !== p.close!.closedAtMs
        )
          return this.conflict(
            m,
            e,
            'No se puede cambiar el conteo físico original.',
          );
        state.missing_devices = Object.keys(state.members)
          .filter((d) => !Object.hasOwn(state.finishes, d))
          .sort();
        if (p.action === 'reconcile' && state.missing_devices.length)
          return this.conflict(
            m,
            e,
            'Falta confirmar el fin de operaciones de: ' +
              state.missing_devices.join(', '),
          );
        try {
          p.close!.verify(s.openingMinor, movements);
        } catch (error) {
          return this.conflict(m, e, (error as Error).message);
        }
        state.final_event_id = e.event_id;
        state.selected_proposal_id = p.proposalId;
        state.exception_reason = p.action === 'exception' ? p.reason : null;
      }
    }
    const saved = await this.save(
      m,
      { ...e, payload: p.toJson() },
      EventSyncStatus.SYNCED,
    );
    const final = state.final_event_id === e.event_id;
    await m.save(CashSessionEntity, {
      ...s,
      sharedState: state,
      lastEventId: e.event_id,
      lastServerSequence: saved.serverSequence,
      ...(final
        ? {
            status: 'closed',
            closedByUserId: e.user_id,
            closedAtMs: String(p.close!.closedAtMs),
            countedMinor: String(p.close!.countedMinor),
            incomeMinor: p.close!.incomeMinor,
            expenseMinor: p.close!.expenseMinor,
            expectedMinor: p.close!.expectedMinor,
            differenceMinor: p.close!.differenceMinor,
            notes: p.reason ?? p.close!.notes,
            closeSnapshot: p.close!.toJson(),
            version: 2,
          }
        : {}),
    });
    await this.refs(m, saved, s.id, p.action === 'subscribe');
    return this.result(saved, 'accepted');
  }

  async allEvidence(
    m: EntityManager,
    sessionId: string,
  ): Promise<CashMovementEvidence[]> {
    const evidence = (await m.findBy(CashMovementEntity, { sessionId })).map(
      (v) => this.evidence(v),
    );
    if (m.connection.hasMetadata(SaleReconciliationEffectEntity))
      for (const r of await m.find(SaleReconciliationEffectEntity, {
        where: { ledger: 'cash', cashSessionId: sessionId },
      })) {
        const event = await m.findOneByOrFail(EventEntity, {
          eventId: r.eventId,
        });
        const payload = OperacionVentaConciliadaPayload.fromJson(event.payload);
        evidence.push(
          CashMovementEvidence.fromJson({
            movement_id: r.effectId,
            event_id: r.eventId,
            direction: BigInt(r.delta) > 0n ? 'in' : 'out',
            amount_minor: Number(
              BigInt(r.delta) > 0n ? BigInt(r.delta) : -BigInt(r.delta),
            ),
            source_type: 'sale_reconciliation',
            source_id: payload.data.operation_id,
          }),
        );
      }
    return evidence;
  }

  evidence(v: CashMovementEntity): CashMovementEvidence {
    return CashMovementEvidence.fromJson({
      movement_id: v.id,
      event_id: v.createdEventId,
      direction: v.direction,
      amount_minor: Number(v.amountMinor),
      source_type: v.salePaymentId
        ? 'sale_payment'
        : v.customerPaymentId
          ? 'customer_payment'
          : v.saleAdjustmentId
            ? 'sale_adjustment'
            : 'financial_entry',
      source_id:
        v.salePaymentId ??
        v.customerPaymentId ??
        v.saleAdjustmentId ??
        v.financialEntryId,
    });
  }
  private async lock(m: EntityManager, key: string): Promise<void> {
    await m.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      'cash:' + key,
    ]);
  }
  private async dependencies(
    m: EntityManager,
    e: PushEventDto,
    ids: string[],
  ): Promise<PushEventResultDto | null> {
    for (const id of ids) {
      const dep = await m.findOneBy(EventEntity, { eventId: id });
      if (!dep || dep.syncStatus === EventSyncStatus.PENDING)
        return {
          event_id: e.event_id,
          status: 'pending',
          server_sequence: null,
          created_at_server: null,
          reason: 'Dependencia de caja pendiente: ' + id,
        };
      if (dep.syncStatus !== EventSyncStatus.SYNCED)
        return this.conflict(m, e, 'Dependencia de caja con incidencia: ' + id);
    }
    return null;
  }
  async conflict(
    m: EntityManager,
    e: PushEventDto,
    reason: string,
    sessionId = e.aggregate_id,
  ): Promise<PushEventResultDto> {
    const saved = await this.save(m, e, EventSyncStatus.CONFLICT, reason);
    await this.refs(m, saved, sessionId);
    const c = await this.conflicts.recordConflict(m, {
      conflictType: 'cash_session_integrity',
      refType: 'cash_session',
      refId: sessionId,
      reason,
      losingEvent: saved,
      defaultWinnerEventId: null,
    });
    return { ...this.result(saved, 'conflict'), conflict_id: c.conflictId };
  }
  private save(
    m: EntityManager,
    e: PushEventDto,
    status: EventSyncStatus,
    reason: string | null = null,
  ): Promise<EventEntity> {
    return m.save(
      m.create(EventEntity, {
        eventId: e.event_id,
        aggregateType: e.aggregate_type,
        aggregateId: e.aggregate_id,
        eventType: e.event_type,
        deviceId: e.device_id,
        userId: e.user_id,
        localSequence: e.local_sequence ?? null,
        baseVersion: e.base_version ?? 1,
        baseServerSequence: null,
        createdAtLocal: new Date(e.created_at_local),
        payload: e.payload,
        syncStatus: status,
        rejectionReason: reason,
      }),
    );
  }
  private async refs(
    m: EntityManager,
    e: EventEntity,
    sessionId: string,
    opening = false,
    movementId?: string,
  ): Promise<void> {
    const refs = [
      {
        refType: 'cash_session',
        refId: sessionId,
        relationship: movementId ? 'uses' : 'affects',
      },
      ...(opening
        ? [
            {
              refType: 'cash_device',
              refId: e.deviceId,
              relationship: 'requires_unique',
            },
          ]
        : []),
      ...(movementId
        ? [
            {
              refType: 'cash_movement',
              refId: movementId,
              relationship: 'affects',
            },
          ]
        : []),
    ];
    await m.insert(
      EventRefEntity,
      refs.map((r) => ({
        ...r,
        eventRefId: randomUUID(),
        eventId: e.eventId,
        serverSequence: e.serverSequence,
        source: 'server',
      })),
    );
  }
  private result(
    e: EventEntity,
    status: PushEventResultDto['status'],
  ): PushEventResultDto {
    return {
      event_id: e.eventId,
      status,
      server_sequence: Number(e.serverSequence),
      created_at_server: e.createdAtServer.toISOString(),
      reason: e.rejectionReason ?? undefined,
      ...(status === 'duplicate' ? { original_sync_status: e.syncStatus } : {}),
    };
  }
  private rejected(e: PushEventDto, reason: string): PushEventResultDto {
    return {
      event_id: e.event_id,
      status: 'rejected',
      server_sequence: null,
      created_at_server: null,
      reason,
    };
  }
}
