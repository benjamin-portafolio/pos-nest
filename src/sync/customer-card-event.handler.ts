import { CustomerCardAssignmentEntity } from '../entities/customer-card-assignment.entity';
import { LoyaltyPointsRedeemedPayload } from './payloads/loyalty-points-redeemed.payload';
import { LoyaltyRedemptionLedger } from './loyalty-redemption-ledger';
import { ClienteEntity } from '../entities/cliente.entity';
import { CustomerCardAssignedPayload } from './payloads/customer-card-assigned.payload';
import { CustomerLoyaltyProjector } from './customer-loyalty.projector';
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { CustomerCardBatchEntity } from '../entities/customer-card-batch.entity';
import { CustomerCardEntity } from '../entities/customer-card.entity';
import { LoyaltyProgramEntity } from '../entities/loyalty-program.entity';
import { LoyaltyProgramSavedPayload } from './payloads/loyalty-program-saved.payload';
import { EventEntity } from '../entities/event.entity';
import { EventRefEntity } from '../entities/event-ref.entity';
import { EventSyncStatus } from '../enums/event-sync-status.enum';
import { PushEventDto, PushEventResultDto } from './dto/push-events.dto';
import { CustomerCardBatchIssuedPayload } from './payloads/customer-card-batch-issued.payload';
import {
  supplierEnvelopeError,
  supplierBaseSequence,
} from './payloads/supplier-event-envelope';
import { supplierDuplicateMatches } from './payloads/supplier-event-identity';
import { SyncConflictService } from './sync-conflict.service';

@Injectable()
export class CustomerCardEventHandler {
  constructor(private readonly conflicts: SyncConflictService) {}
  /** A deployed handler alone does not prove its additive migration is installed. */
  async isInstalled(manager: EntityManager): Promise<boolean> {
    const expected: Record<string, string[]> = {
      loyalty_programs: [
        'id',
        'active',
        'version',
        'created_event_id',
        'last_event_id',
        'last_server_sequence',
        'created_at_server',
        'updated_at_server',
        'program_json',
      ],
      customer_card_batches: [
        'id',
        'active',
        'version',
        'created_event_id',
        'last_event_id',
        'last_server_sequence',
        'created_at_server',
        'updated_at_server',
        'intent_id',
        'snapshot_json',
        'occurred_at_ms',
        'device_id',
        'card_count',
      ],
      customer_cards: [
        'id',
        'active',
        'version',
        'created_event_id',
        'last_event_id',
        'last_server_sequence',
        'created_at_server',
        'updated_at_server',
        'batch_id',
        'code',
        'position',
      ],
    };
    const rows = await manager.query<
      { table_name: string; column_name: string }[]
    >(
      'SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=ANY($1::text[])',
      [Object.keys(expected)],
    );
    if (
      !Object.entries(expected).every(([t, cols]) =>
        cols.every((c) =>
          rows.some((r) => r.table_name === t && r.column_name === c),
        ),
      )
    )
      return false;
    const constraints = await manager.query<
      { table_name: string; kind: string; definition: string }[]
    >(
      'SELECT c.relname table_name,x.contype kind,pg_get_constraintdef(x.oid) definition FROM pg_constraint x JOIN pg_class c ON c.oid=x.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=current_schema() AND c.relname=ANY($1::text[])',
      [Object.keys(expected)],
    );
    return (
      constraints.some(
        (c) =>
          c.table_name === 'customer_cards' &&
          c.kind === 'u' &&
          c.definition === 'UNIQUE (code)',
      ) &&
      constraints.some(
        (c) =>
          c.table_name === 'customer_cards' &&
          c.kind === 'u' &&
          c.definition.replaceAll('"', '') === 'UNIQUE (batch_id, position)',
      ) &&
      constraints.some(
        (c) =>
          c.table_name === 'customer_cards' &&
          c.kind === 'f' &&
          c.definition.startsWith('FOREIGN KEY (batch_id)'),
      ) &&
      constraints.some(
        (c) =>
          c.table_name === 'customer_card_batches' &&
          c.kind === 'u' &&
          c.definition === 'UNIQUE (intent_id)',
      )
    );
  }
  /** No anunciar códigos cortos sobre una instalación con el CHECK anterior. */
  async hasShortCodeSchema(manager: EntityManager): Promise<boolean> {
    const rows = await manager.query<{ definition: string }[]>(
      `SELECT pg_get_constraintdef(x.oid) definition FROM pg_constraint x
       JOIN pg_class c ON c.oid=x.conrelid
       JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname=current_schema() AND c.relname='customer_cards'
         AND x.conname='ck_customer_card_code' AND x.contype='c' AND x.convalidated`,
    );
    return (
      rows.length === 1 &&
      rows[0].definition ===
        "CHECK ((code ~ '^TC([0-9]{12}|[0-9]{24})$'::text))"
    );
  }
  supports(type: string): boolean {
    return [
      LoyaltyPointsRedeemedPayload.eventType,
      CustomerCardAssignedPayload.eventType,
      CustomerCardBatchIssuedPayload.eventType,
      LoyaltyProgramSavedPayload.eventType,
    ].includes(type);
  }
  async apply(
    manager: EntityManager,
    event: PushEventDto,
  ): Promise<PushEventResultDto> {
    if (!(await this.isInstalled(manager)))
      return this.rejected(
        event.event_id,
        'Instala la migración de tarjetas antes de recibir este contrato.',
      );
    const error = supplierEnvelopeError(event);
    if (error || !this.supports(event.event_type))
      return this.rejected(event.event_id, error ?? 'Evento no soportado.');
    event = {
      ...event,
      event_id: event.event_id.toLowerCase(),
      aggregate_id: event.aggregate_id.toLowerCase(),
    };
    await manager.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      ['event:' + event.event_id],
    );
    await manager.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      ['customer_cards_v1'],
    );
    const prior = await manager.findOneBy(EventEntity, {
      eventId: event.event_id,
    });
    if (prior)
      return supplierDuplicateMatches(event, prior)
        ? this.result(prior, 'duplicate')
        : this.rejected(
            event.event_id,
            'El event_id ya existe con otro contenido.',
          );
    if (event.event_type === CustomerCardAssignedPayload.eventType)
      return this.assign(manager, event);
    if (event.event_type === LoyaltyPointsRedeemedPayload.eventType)
      return this.redeem(manager, event);
    if (event.event_type === LoyaltyProgramSavedPayload.eventType)
      return this.program(manager, event);
    let p: CustomerCardBatchIssuedPayload;
    try {
      p = CustomerCardBatchIssuedPayload.fromJson(event.payload);
      if (
        event.aggregate_type !== CustomerCardBatchIssuedPayload.aggregateType ||
        event.aggregate_id !== p.intentId ||
        event.base_version !== 1 ||
        event.base_server_sequence != null
      )
        throw new Error('Sobre de emisión inválido.');
    } catch (e) {
      return this.result(
        await this.saveEvent(
          manager,
          event,
          EventSyncStatus.REJECTED,
          (e as Error).message,
        ),
        'rejected',
      );
    }
    event = { ...event, payload: p.toJson() };
    const current = await manager.findOneBy(CustomerCardBatchEntity, {
      id: p.intentId,
    });
    const occupied = await manager.query<{ event_ref_id: string }[]>(
      "SELECT event_ref_id FROM event_refs WHERE (ref_type='customer_card_code' AND ref_id=ANY($1::text[])) OR (ref_type='customer_card' AND ref_id=ANY($2::text[])) LIMIT 1",
      [p.cards.map((c) => c.code), p.cards.map((c) => c.id)],
    );
    if (current || occupied.length)
      return this.saveConflict(manager, event, current?.lastEventId ?? null);
    const saved = await this.saveEvent(manager, event, EventSyncStatus.SYNCED);
    await manager.insert(CustomerCardBatchEntity, {
      id: p.intentId,
      intentId: p.intentId,
      snapshotJson: JSON.stringify(p.snapshot),
      occurredAtMs: String(p.occurredAtMs),
      deviceId: event.device_id,
      cardCount: p.cards.length,
      createdEventId: event.event_id,
      lastEventId: event.event_id,
      lastServerSequence: saved.serverSequence,
    });
    await manager.insert(
      CustomerCardEntity,
      p.cards.map((c) => ({
        ...c,
        batchId: p.intentId,
        createdEventId: event.event_id,
        lastEventId: event.event_id,
        lastServerSequence: saved.serverSequence,
      })),
    );
    await this.saveRef(manager, saved);
    return this.result(saved, 'accepted');
  }
  private async redeem(
    manager: EntityManager,
    event: PushEventDto,
  ): Promise<PushEventResultDto> {
    if (!(await CustomerLoyaltyProjector.isInstalled(manager)))
      return this.rejected(
        event.event_id,
        'Instala la migración de asignaciones y puntos.',
      );
    let p: LoyaltyPointsRedeemedPayload;
    try {
      p = LoyaltyPointsRedeemedPayload.fromJson(event.payload);
      if (
        event.aggregate_type !== LoyaltyPointsRedeemedPayload.aggregateType ||
        event.aggregate_id !== p.clienteId ||
        event.base_version !== 1 ||
        event.base_server_sequence != null ||
        p.dependencies.includes(event.event_id)
      )
        throw new Error('Sobre de canje inválido.');
    } catch (error) {
      return this.rejected(event.event_id, (error as Error).message);
    }
    event = { ...event, payload: p.toJson() };
    const customer = await manager.findOneBy(ClienteEntity, {
      id: p.clienteId,
    });
    const current = await manager.findOneBy(LoyaltyProgramEntity, {
      id: LoyaltyProgramSavedPayload.programId,
    });
    const deps = await Promise.all(
      p.dependencies.map((eventId) =>
        manager.findOneBy(EventEntity, { eventId }),
      ),
    );
    const programEvent = deps.find((e) => e?.eventId === p.programEventId);
    if (
      !customer?.active ||
      customer.createdEventId !== p.clienteEventId ||
      !current?.active ||
      current.lastEventId !== p.programEventId ||
      !programEvent ||
      programEvent.eventType !== LoyaltyProgramSavedPayload.eventType ||
      !LoyaltyProgramSavedPayload.same(
        LoyaltyProgramSavedPayload.fromJson(programEvent.payload).after,
        p.program,
      ) ||
      deps.some((e) => e?.syncStatus !== EventSyncStatus.SYNCED)
    ) {
      return this.saveConflict(
        manager,
        event,
        current?.lastEventId ?? null,
        'El cliente, el programa o los antecedentes del canje cambiaron. Revisa el beneficio antes de canjear.',
      );
    }
    // SyncService holds customer_loyalty_v1 across validation and commit, also
    // shared by sales, credit payments and returns: concurrent spends serialize.
    const available = await LoyaltyRedemptionLedger.available(
      manager,
      p.clienteId,
    );
    if (available < p.pointsAtoms)
      return this.saveConflict(
        manager,
        event,
        null,
        'Los puntos disponibles no alcanzan para el canje. Puede existir otro canje o una devolución.',
      );
    const saved = await this.saveEvent(manager, event, EventSyncStatus.SYNCED);
    await this.saveRef(manager, saved);
    return this.result(saved, 'accepted');
  }
  private async assign(
    manager: EntityManager,
    event: PushEventDto,
  ): Promise<PushEventResultDto> {
    if (!(await CustomerLoyaltyProjector.isInstalled(manager)))
      return this.rejected(
        event.event_id,
        'Instala la migración de asignaciones y puntos.',
      );
    let p: CustomerCardAssignedPayload;
    try {
      p = CustomerCardAssignedPayload.fromJson(event.payload);
      if (
        event.aggregate_type !== CustomerCardAssignedPayload.aggregateType ||
        event.aggregate_id !== p.cardId ||
        event.base_version !== 1 ||
        event.base_server_sequence != null
      )
        throw new Error('Sobre de asignación inválido.');
    } catch (error) {
      return this.rejected(event.event_id, (error as Error).message);
    }
    event = { ...event, payload: p.toJson() };
    const prior = await manager.findOneBy(CustomerCardAssignmentEntity, {
      cardId: p.cardId,
    });
    const card = await manager.findOneBy(CustomerCardEntity, { id: p.cardId });
    const customer = await manager.findOneBy(ClienteEntity, {
      id: p.clienteId,
    });
    const deps = await Promise.all(
      p.dependencies.map((eventId) =>
        manager.findOneBy(EventEntity, { eventId }),
      ),
    );
    if (
      prior ||
      !card ||
      card.createdEventId !== p.issuedEventId ||
      !customer ||
      !customer.active ||
      customer.createdEventId !== p.clienteEventId ||
      deps.some((d) => d?.syncStatus !== EventSyncStatus.SYNCED)
    ) {
      return this.saveConflict(manager, event, prior?.createdEventId ?? null);
    }
    const saved = await this.saveEvent(manager, event, EventSyncStatus.SYNCED);
    await manager.insert(CustomerCardAssignmentEntity, {
      id: p.cardId,
      cardId: p.cardId,
      clienteId: p.clienteId,
      createdEventId: event.event_id,
      lastEventId: event.event_id,
      lastServerSequence: saved.serverSequence,
    });
    await this.saveRef(manager, saved);
    return this.result(saved, 'accepted');
  }
  private async program(
    manager: EntityManager,
    event: PushEventDto,
  ): Promise<PushEventResultDto> {
    let p: LoyaltyProgramSavedPayload;
    try {
      p = LoyaltyProgramSavedPayload.fromJson(event.payload);
      if (
        event.aggregate_type !== LoyaltyProgramSavedPayload.aggregateType ||
        event.aggregate_id !== LoyaltyProgramSavedPayload.programId ||
        !Number.isSafeInteger(event.base_version) ||
        Number(event.base_version) < 1 ||
        (!p.baseEventId &&
          (event.base_version !== 1 || event.base_server_sequence != null))
      )
        throw new Error('Sobre de programa inválido.');
    } catch (e) {
      return this.result(
        await this.saveEvent(
          manager,
          event,
          EventSyncStatus.REJECTED,
          (e as Error).message,
        ),
        'rejected',
      );
    }
    event = { ...event, payload: p.toJson() };
    const current = await manager.findOneBy(LoyaltyProgramEntity, {
      id: event.aggregate_id,
    });
    const base = p.baseEventId
      ? await manager.findOneBy(EventEntity, { eventId: p.baseEventId })
      : null;
    if (
      p.baseEventId
        ? !current ||
          current.lastEventId !== p.baseEventId ||
          current.version !== event.base_version ||
          !base ||
          base.aggregateId !== event.aggregate_id ||
          base.aggregateType !== event.aggregate_type ||
          base.eventType !== LoyaltyProgramSavedPayload.eventType ||
          base.syncStatus !== EventSyncStatus.SYNCED ||
          current.lastServerSequence !== base.serverSequence ||
          (event.base_server_sequence != null &&
            supplierBaseSequence(event.base_server_sequence) !==
              Number(base.serverSequence)) ||
          !LoyaltyProgramSavedPayload.same(
            current.programJson == null
              ? null
              : (JSON.parse(
                  current.programJson,
                ) as import('./payloads/loyalty-program-saved.payload').LoyaltyProgram),
            p.before,
          )
        : current !== null
    )
      return this.saveConflict(manager, event, current?.lastEventId ?? null);
    const saved = await this.saveEvent(manager, event, EventSyncStatus.SYNCED);
    await manager.save(LoyaltyProgramEntity, {
      id: event.aggregate_id,
      programJson: p.after == null ? null : JSON.stringify(p.after),
      version: current ? current.version + 1 : 1,
      createdEventId: current?.createdEventId ?? event.event_id,
      lastEventId: event.event_id,
      lastServerSequence: saved.serverSequence,
    });
    await this.saveRef(manager, saved);
    return this.result(saved, 'accepted');
  }
  async saveUniqueViolationConflict(
    manager: EntityManager,
    event: PushEventDto,
  ): Promise<PushEventResultDto> {
    const current = await manager.findOneBy(CustomerCardBatchEntity, {
      id: event.aggregate_id,
    });
    return this.saveConflict(manager, event, current?.lastEventId ?? null);
  }
  private async saveConflict(
    manager: EntityManager,
    event: PushEventDto,
    winner: string | null,
    reason = 'Programa, intención o código ocupado: conserva la evidencia y revisa el conflicto.',
  ): Promise<PushEventResultDto> {
    const saved = await this.saveEvent(
      manager,
      event,
      EventSyncStatus.CONFLICT,
      reason,
    );
    await this.saveRef(manager, saved);
    const conflict = await this.conflicts.recordConflict(manager, {
      conflictType: 'stale_base_conflict',
      refType: event.aggregate_type,
      refId: event.aggregate_id,
      reason,
      losingEvent: saved,
      defaultWinnerEventId: winner,
    });
    return {
      ...this.result(saved, 'conflict'),
      conflict_id: conflict.conflictId,
    };
  }
  private saveEvent(
    manager: EntityManager,
    e: PushEventDto,
    status: EventSyncStatus,
    reason: string | null = null,
  ): Promise<EventEntity> {
    return manager.save(
      manager.create(EventEntity, {
        eventId: e.event_id,
        aggregateType: e.aggregate_type,
        aggregateId: e.aggregate_id,
        eventType: e.event_type,
        deviceId: e.device_id,
        userId: e.user_id,
        localSequence: e.local_sequence ?? null,
        baseVersion: e.base_version ?? null,
        baseServerSequence:
          e.base_server_sequence == null
            ? null
            : String(e.base_server_sequence),
        createdAtLocal: new Date(e.created_at_local),
        payload: e.payload,
        syncStatus: status,
        rejectionReason: reason,
      }),
    );
  }

  private async saveRef(
    manager: EntityManager,
    event: EventEntity,
  ): Promise<void> {
    const refs = [
      {
        refType: event.aggregateType,
        refId: event.aggregateId,
        relationship: 'affects',
      },
    ];
    if (event.eventType === LoyaltyPointsRedeemedPayload.eventType) {
      const p = LoyaltyPointsRedeemedPayload.fromJson(event.payload);
      refs.push(
        { refType: 'cliente', refId: p.clienteId, relationship: 'uses' },
        {
          refType: LoyaltyProgramSavedPayload.aggregateType,
          refId: LoyaltyProgramSavedPayload.programId,
          relationship: 'uses',
        },
      );
    }
    if (event.eventType === CustomerCardAssignedPayload.eventType) {
      const p = CustomerCardAssignedPayload.fromJson(event.payload);
      refs.push(
        { refType: 'customer_card', refId: p.cardId, relationship: 'uses' },
        { refType: 'cliente', refId: p.clienteId, relationship: 'uses' },
      );
    }
    if (event.eventType === CustomerCardBatchIssuedPayload.eventType) {
      const p = CustomerCardBatchIssuedPayload.fromJson(event.payload);
      for (const c of p.cards)
        refs.push(
          { refType: 'customer_card', refId: c.id, relationship: 'affects' },
          {
            refType: 'customer_card_code',
            refId: c.code,
            relationship: 'requires_unique',
          },
        );
    }
    await manager.insert(
      EventRefEntity,
      refs.map((r) => ({
        ...r,
        eventRefId: randomUUID(),
        eventId: event.eventId,
        serverSequence: event.serverSequence,
        source: 'server',
      })),
    );
  }

  private rejected(eventId: string, reason: string): PushEventResultDto {
    return {
      event_id: eventId,
      status: 'rejected',
      server_sequence: null,
      created_at_server: null,
      reason,
    };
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
      ...(e.rejectionReason ? { reason: e.rejectionReason } : {}),
      ...(status === 'duplicate' ? { original_sync_status: e.syncStatus } : {}),
    };
  }
}
