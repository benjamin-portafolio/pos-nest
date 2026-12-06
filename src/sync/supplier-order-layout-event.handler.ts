import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { SupplierOrderLayoutEntity } from '../entities/supplier-order-layout.entity';
import { SupplierOrderLayoutItemEntity } from '../entities/supplier-order-layout-item.entity';
import { EventEntity } from '../entities/event.entity';
import { EventRefEntity } from '../entities/event-ref.entity';
import { EventSyncStatus } from '../enums/event-sync-status.enum';
import { PushEventDto, PushEventResultDto } from './dto/push-events.dto';
import { SupplierOrderLayoutSavedPayload } from './payloads/supplier-order-layout-saved.payload';
import {
  supplierEnvelopeError,
  supplierBaseSequence,
} from './payloads/supplier-event-envelope';
import { supplierDuplicateMatches } from './payloads/supplier-event-identity';
import { SyncConflictService } from './sync-conflict.service';

@Injectable()
export class SupplierOrderLayoutEventHandler {
  constructor(private readonly conflicts: SyncConflictService) {}
  supports(type: string): boolean {
    return type === SupplierOrderLayoutSavedPayload.eventType;
  }
  async apply(
    manager: EntityManager,
    event: PushEventDto,
  ): Promise<PushEventResultDto> {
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
      ['supplier_order_layout:' + event.aggregate_id],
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
    let p: SupplierOrderLayoutSavedPayload;
    try {
      p = SupplierOrderLayoutSavedPayload.fromJson(event.payload);
      if (
        event.aggregate_type !==
          SupplierOrderLayoutSavedPayload.aggregateType ||
        event.aggregate_id !== p.supplierId
      )
        throw new Error('Identidad del orden inválida.');
      if (
        !p.baseEventId &&
        (event.base_version !== 1 || event.base_server_sequence != null)
      )
        throw new Error('El orden nuevo requiere versión 1 sin base oficial.');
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
    const current = await manager.findOneBy(SupplierOrderLayoutEntity, {
      id: p.supplierId,
    });
    const items = await manager.find(SupplierOrderLayoutItemEntity, {
      where: { layoutId: p.supplierId },
      order: { position: 'ASC' },
    });
    const base = p.baseEventId
      ? await manager.findOneBy(EventEntity, { eventId: p.baseEventId })
      : null;
    if (
      p.baseEventId
        ? !current ||
          !current.active ||
          current.lastEventId !== p.baseEventId ||
          current.version !== event.base_version ||
          !SupplierOrderLayoutSavedPayload.same(
            items.map((i) => i.variantId),
            p.before,
          ) ||
          !base ||
          base.syncStatus !== EventSyncStatus.SYNCED ||
          base.aggregateId !== event.aggregate_id ||
          base.aggregateType !==
            SupplierOrderLayoutSavedPayload.aggregateType ||
          !this.supports(base.eventType) ||
          current.lastServerSequence !== base.serverSequence ||
          (event.base_server_sequence != null &&
            supplierBaseSequence(event.base_server_sequence) !==
              Number(base.serverSequence))
        : current !== null
    ) {
      return this.saveConflict(manager, event, current?.lastEventId ?? null);
    }
    const [supplier] = await manager.query(
      'SELECT supplier_id FROM suppliers WHERE supplier_id=$1 AND active FOR KEY SHARE',
      [p.supplierId],
    );
    if (!supplier)
      return this.result(
        await this.saveEvent(
          manager,
          event,
          EventSyncStatus.REJECTED,
          'Proveedor no disponible.',
        ),
        'rejected',
      );
    for (const id of p.dependencyEventIds) {
      const dep = await manager.findOneBy(EventEntity, { eventId: id });
      if (!dep || dep.syncStatus !== EventSyncStatus.SYNCED)
        return this.result(
          await this.saveEvent(
            manager,
            event,
            EventSyncStatus.REJECTED,
            'Dependencia del catálogo no acreditada.',
          ),
          'rejected',
        );
    }
    for (const id of p.after) {
      const [v] = await manager.query(
        `SELECT v.variant_id,v.active,p.active product_active,EXISTS(SELECT 1 FROM variant_suppliers vs WHERE vs.variant_id=v.variant_id AND vs.supplier_id=$2) associated
        FROM product_variants v JOIN products p ON p.product_id=v.product_id WHERE v.variant_id=$1 FOR KEY SHARE OF v,p`,
        [id, p.supplierId],
      );
      if (
        !v ||
        (!p.before.includes(id) &&
          (!v.active || !v.product_active || !v.associated))
      )
        return this.result(
          await this.saveEvent(
            manager,
            event,
            EventSyncStatus.REJECTED,
            'La variante ya no está asociada al proveedor.',
          ),
          'rejected',
        );
    }
    const saved = await this.saveEvent(manager, event, EventSyncStatus.SYNCED);
    await manager.save(SupplierOrderLayoutEntity, {
      id: p.supplierId,
      supplierId: p.supplierId,
      active: true,
      version: current ? current.version + 1 : 1,
      createdEventId: current?.createdEventId ?? event.event_id,
      lastEventId: event.event_id,
      lastServerSequence: saved.serverSequence,
    });
    await manager.delete(SupplierOrderLayoutItemEntity, {
      layoutId: p.supplierId,
    });
    if (p.after.length)
      await manager.insert(
        SupplierOrderLayoutItemEntity,
        p.after.map((id, position) => ({
          layoutId: p.supplierId,
          variantId: id,
          position: String(position),
        })),
      );
    await this.saveRef(manager, saved);
    return this.result(saved, 'accepted');
  }
  async saveUniqueViolationConflict(
    manager: EntityManager,
    event: PushEventDto,
  ): Promise<PushEventResultDto> {
    const current = await manager.findOneBy(SupplierOrderLayoutEntity, {
      id: event.aggregate_id,
    });
    return this.saveConflict(manager, event, current?.lastEventId ?? null);
  }
  private async saveConflict(
    manager: EntityManager,
    event: PushEventDto,
    winner: string | null,
  ): Promise<PushEventResultDto> {
    const reason = 'El orden del proveedor cambió desde la base local.';
    const saved = await this.saveEvent(
      manager,
      event,
      EventSyncStatus.CONFLICT,
      reason,
    );
    await this.saveRef(manager, saved);
    const conflict = await this.conflicts.recordConflict(manager, {
      conflictType: 'stale_base_conflict',
      refType: SupplierOrderLayoutSavedPayload.aggregateType,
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
    const p = SupplierOrderLayoutSavedPayload.fromJson(event.payload);
    await manager.insert(EventRefEntity, [
      {
        eventRefId: randomUUID(),
        eventId: event.eventId,
        serverSequence: event.serverSequence,
        refType: 'supplier',
        refId: p.supplierId,
        relationship: 'uses',
        source: 'server',
      },
      ...p.after.map((id) => ({
        eventRefId: randomUUID(),
        eventId: event.eventId,
        serverSequence: event.serverSequence,
        refType: 'product_variant',
        refId: id,
        relationship: 'uses',
        source: 'server',
      })),
      {
        eventRefId: randomUUID(),
        eventId: event.eventId,
        serverSequence: event.serverSequence,
        refType: SupplierOrderLayoutSavedPayload.aggregateType,
        refId: event.aggregateId,
        relationship: 'affects',
        source: 'server',
      },
    ]);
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
