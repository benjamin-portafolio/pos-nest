import {
  CASH_ROUNDING_CAPABILITY,
  hasCashRoundingSchema,
} from './cash-rounding-schema';
import {
  CARD_PAYMENTS_CAPABILITY,
  hasCardPaymentSchema,
} from './card-payment-schema';
import {
  BARCODE_REASSIGNMENT_CAPABILITY,
  hasBarcodeReassignmentSchema,
} from '../barcodes/barcode-reassignment-schema';
import {
  hasLinePricingSchema,
  LINE_PRICING_CAPABILITY,
} from './line-pricing-schema';
import { CustomerCardBatchIssuedPayload } from './payloads/customer-card-batch-issued.payload';
import { CustomerLoyaltyProjector } from './customer-loyalty.projector';
import { LoyaltyPointsRedeemedPayload } from './payloads/loyalty-points-redeemed.payload';
import { CustomerCardEventHandler } from './customer-card-event.handler';
import { SupplierOrderLayoutEventHandler } from './supplier-order-layout-event.handler';
import { SupplierOrderLayoutSavedPayload } from './payloads/supplier-order-layout-saved.payload';
import { ServerStateService } from '../recovery/server-state.service';
import { SaleAdjustmentEventHandler } from './sale-adjustment-event.handler';
import {
  adjustmentDuplicateMatches,
  isSaleAdjustment,
} from './payloads/sale-adjustment-identity';
import { ProveedorEventHandler } from './proveedor-event.handler';
import { SupplierJson } from './payloads/supplier-json';
import { supplierEnvelopeError } from './payloads/supplier-event-envelope';
import {
  isSupplierContractEvent,
  supplierDuplicateMatches,
} from './payloads/supplier-event-identity';
import { cashDuplicateMatches } from './payloads/cash-event-identity';
import { CashOperationPayload } from './payloads/cash-operation.payload';
import { CashEventHandler } from './cash-event.handler';
import { AccountBalanceBaselineEventHandler } from './account-balance-baseline-event.handler';
import { CajaCompartidaActualizadaPayload } from './payloads/caja-compartida-actualizada.payload';
import { CajaAbiertaPayload } from './payloads/caja-abierta.payload';
import { CajaCerradaPayload } from './payloads/caja-cerrada.payload';
import { AbonoClienteEventHandler } from './abono-cliente-event.handler';
import { AbonoClienteRegistradoPayload } from './payloads/abono-cliente-registrado.payload';
import { FinancialCategoryEventHandler } from './financial-category-event.handler';
import { FinancialEntryEventHandler } from './financial-entry-event.handler';
import { CategoriaFinancieraCreadaPayload } from './payloads/categoria-financiera-creada.payload';
import { MovimientoFinancieroRegistradoPayload } from './payloads/movimiento-financiero-registrado.payload';
import { VentaConfirmadaPayload } from './payloads/venta-confirmada.payload';
import { SupplierOrderEventHandler } from './supplier-order-event.handler';
import { ClienteEventHandler } from './cliente-event.handler';
import { ClienteCreadoPayload } from './payloads/cliente-creado.payload';
import { ClienteActualizadoPayload } from './payloads/cliente-actualizado.payload';
import { VentaEventHandler } from './venta-event.handler';
import { randomUUID } from 'crypto';
import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { Brackets, DataSource, EntityManager, In } from 'typeorm';
import { EspacioEntity } from '../entities/espacio.entity';
import { EventEntity } from '../entities/event.entity';
import { EventRefEntity } from '../entities/event-ref.entity';
import { SyncConflictParticipantEntity } from '../entities/sync-conflict-participant.entity';
import { SyncConflictEntity } from '../entities/sync-conflict.entity';
import { EventSyncStatus } from '../enums/event-sync-status.enum';
import { SyncConflictStatus } from '../enums/sync-conflict-status.enum';
import { EventsGateway } from '../events/events.gateway';
import type {
  ListConflictDto,
  ListConflictParticipantDto,
  ListConflictsQueryDto,
  ListConflictsResponseDto,
} from './dto/list-conflicts.dto';
import type {
  PullEventDto,
  PullEventsQueryDto,
  PullEventsResponseDto,
} from './dto/pull-events.dto';
import type {
  PreflightEventRefDto,
  PreflightEventsDto,
  PreflightEventsResponseDto,
} from './dto/preflight-events.dto';
import type {
  PushEventDto,
  PushEventResultDto,
  PushEventsDto,
  PushEventsResponseDto,
} from './dto/push-events.dto';
import type {
  ReportConflictEventDto,
  ReportConflictRefDto,
  ReportConflictResultDto,
  ReportConflictsDto,
  ReportConflictsResponseDto,
} from './dto/report-conflicts.dto';
import type { SyncHealthResponseDto } from './dto/sync-health.dto';
import { CategoriaEventHandler } from './categoria-event.handler';
import { ProductoEventHandler } from './producto-event.handler';
import { InventoryEventHandler } from './inventory-event.handler';
import { CategoriaEliminadaPayload } from './payloads/categoria-eliminada.payload';
import { SyncConflictService } from './sync-conflict.service';
import { RecursoInventarioCreadoPayload } from './payloads/recurso-inventario-creado.payload';
import { RecursoInventarioActualizadoPayload } from './payloads/recurso-inventario-actualizado.payload';
import { RecursoInventarioDescartadoPayload } from './payloads/recurso-inventario-descartado.payload';
import { MovimientoInventarioRegistradoPayload } from './payloads/movimiento-inventario-registrado.payload';

interface EspacioCreadoPayload {
  nombre: string;
  identificacion: string | null;
  visibilidad: number;
}

interface ConflictRef {
  type: string;
  id: string;
  relationship: string | null;
}

interface ConflictTarget {
  conflictType: string;
  refType: string;
  refId: string;
  defaultWinnerEventId: string | null;
}

interface EventResultOptions {
  conflictId?: string;
  originalSyncStatus?: EventSyncStatus;
}

const VISIBILIDAD_ESPACIO_EVENT_VALUES = {
  sin_restriccion: 0,
  solo_restringido: 1,
} as const;

const DEFAULT_PULL_LIMIT = 500;
const MAX_PULL_LIMIT = 1000;
const DEFAULT_PREFLIGHT_LIMIT = 500;
const MAX_PREFLIGHT_LIMIT = 1000;
const DEFAULT_CONFLICT_LIMIT = 100;
const MAX_CONFLICT_LIMIT = 500;

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);
  constructor(
    private readonly dataSource: DataSource,
    private readonly eventsGateway: EventsGateway,
    private readonly syncConflictService: SyncConflictService,
    @Optional()
    private readonly categoriaEventHandler?: CategoriaEventHandler,
    @Optional()
    private readonly productoEventHandler?: ProductoEventHandler,
    @Optional()
    private readonly inventoryEventHandler?: InventoryEventHandler,
    @Optional() private readonly ventaEventHandler?: VentaEventHandler,
    @Optional() private readonly clienteEventHandler?: ClienteEventHandler,
    @Optional()
    private readonly abonoClienteEventHandler?: AbonoClienteEventHandler,
    @Optional()
    private readonly financialCategoryEventHandler?: FinancialCategoryEventHandler,
    @Optional()
    private readonly financialEntryEventHandler?: FinancialEntryEventHandler,
    @Optional() private readonly cashEventHandler?: CashEventHandler,
    @Optional()
    private readonly accountBalanceBaselineEventHandler?: AccountBalanceBaselineEventHandler,
    @Optional() private readonly proveedorEventHandler?: ProveedorEventHandler,
    @Optional()
    private readonly saleAdjustmentEventHandler?: SaleAdjustmentEventHandler,
    @Optional() private readonly recoveryState?: ServerStateService,
    @Optional()
    private readonly supplierOrderEventHandler?: SupplierOrderEventHandler,
    @Optional()
    private readonly supplierOrderLayoutEventHandler?: SupplierOrderLayoutEventHandler,
    @Optional()
    private readonly customerCardEventHandler?: CustomerCardEventHandler,
  ) {}

  async health(): Promise<SyncHealthResponseDto> {
    const latestServerSequence = await this.getLatestServerSequence();

    return {
      status: 'ok',
      capabilities: [
        ...(this.dataSource.manager &&
        (await hasBarcodeReassignmentSchema(this.dataSource.manager))
          ? [BARCODE_REASSIGNMENT_CAPABILITY]
          : []),
        ...(this.customerCardEventHandler &&
        (await this.customerCardEventHandler.isInstalled(
          this.dataSource.manager,
        ))
          ? [
              'customer_cards_v1',
              ...((await this.customerCardEventHandler.hasShortCodeSchema(
                this.dataSource.manager,
              ))
                ? [CustomerCardBatchIssuedPayload.shortCodeCapability]
                : []),
              ...((await CustomerLoyaltyProjector.isInstalled(
                this.dataSource.manager,
              ))
                ? [
                    'customer_loyalty_v1',
                    LoyaltyPointsRedeemedPayload.capability,
                  ]
                : []),
            ]
          : []),
        ...(this.cashEventHandler ? ['shared_cash_v1'] : []),
        ...(this.supplierOrderLayoutEventHandler
          ? [SupplierOrderLayoutSavedPayload.capability]
          : []),
        'offer_pricing_v2',
        ...(this.ventaEventHandler &&
        this.dataSource.manager &&
        (await hasCashRoundingSchema(this.dataSource.manager))
          ? [CASH_ROUNDING_CAPABILITY]
          : []),
        ...(this.ventaEventHandler &&
        this.dataSource.manager &&
        (await hasCardPaymentSchema(this.dataSource.manager))
          ? [CARD_PAYMENTS_CAPABILITY]
          : []),
        ...(this.ventaEventHandler &&
        this.dataSource.manager &&
        (await hasLinePricingSchema(this.dataSource.manager))
          ? [LINE_PRICING_CAPABILITY]
          : []),
        'product_suppliers_v1',
        'supplier_replenishment_v1',
        ...(this.supplierOrderEventHandler
          ? ['supplier_orders_v1', 'supplier_receipts_v1']
          : []),
        ...(this.saleAdjustmentEventHandler
          ? ['sale_adjustments_v1', 'sale_reconciliations_v1']
          : []),
      ],
      latest_server_sequence: latestServerSequence,
      server_time: new Date().toISOString(),
    };
  }

  async pushEvents(
    body: PushEventsDto,
    allowCashException = false,
  ): Promise<PushEventsResponseDto> {
    if (!body || !Array.isArray(body.events)) {
      throw new BadRequestException(
        'El body debe incluir events como arreglo.',
      );
    }

    const results: PushEventResultDto[] = [];
    const acceptedEvents: EventEntity[] = [];

    for (const event of body.events) {
      let result: PushEventResultDto;
      try {
        result = await this.processEvent(
          body.device_id,
          event,
          allowCashException,
        );
      } catch (error) {
        // processEvent commits each event in its own transaction. An unexpected
        // failure must leave this event retryable and allow independent work on.
        this.logger.error(
          `Error procesando evento ${event?.event_id}`,
          error instanceof Error ? error.stack : String(error),
        );
        result = {
          event_id: event?.event_id,
          status: 'pending',
          server_sequence: null,
          created_at_server: null,
          reason:
            'Error interno al procesar este evento. Se conserva pendiente; los eventos independientes continúan. Revise el registro del servidor con su event_id.',
        };
      }
      results.push(result);

      if (result.status === 'accepted') {
        try {
          const accepted = await this.dataSource
            .getRepository(EventEntity)
            .findOneBy({ eventId: result.event_id });

          if (accepted) acceptedEvents.push(accepted);
        } catch (error) {
          this.logger.error('Error preparando aviso de evento aceptado', error);
        }
      }
    }

    if (acceptedEvents.length > 0) {
      try {
        await this.eventsGateway.notifyEventsAvailable({
          latestServerSequence: this.maxServerSequence(acceptedEvents),
          eventTypes: [
            ...new Set(acceptedEvents.map((event) => event.eventType)),
          ],
          sourceDeviceId: body.device_id,
        });
      } catch (error) {
        this.logger.error('Error publicando aviso de eventos aceptados', error);
      }
    }

    return {
      results,
      server_time: new Date().toISOString(),
    };
  }

  async pullEvents(query: PullEventsQueryDto): Promise<PullEventsResponseDto> {
    const since = this.parseCursor(query?.since, 'since');
    const limit = this.parseLimit(query?.limit);

    const records = await this.dataSource
      .getRepository(EventEntity)
      .createQueryBuilder('event')
      .where('event.sync_status = :syncStatus', {
        syncStatus: EventSyncStatus.SYNCED,
      })
      .andWhere('event.server_sequence > :since', { since })
      .orderBy('event.server_sequence', 'ASC')
      .take(limit + 1)
      .getMany();

    const page = records.slice(0, limit);
    const nextCursor = page.length > 0 ? this.maxServerSequence(page) : since;

    return {
      events: page.map((event) => this.toPullEvent(event)),
      next_cursor: nextCursor,
      has_more: records.length > limit,
    };
  }

  async preflightEvents(
    body: PreflightEventsDto,
  ): Promise<PreflightEventsResponseDto> {
    if (!body || !Array.isArray(body.pending_refs)) {
      throw new BadRequestException(
        'El body debe incluir pending_refs como arreglo.',
      );
    }

    const since = this.parseCursor(
      body.last_full_pull_server_sequence,
      'last_full_pull_server_sequence',
    );
    const maxEvents = this.parsePreflightLimit(body.max_events);
    const latestServerSequence = await this.getLatestServerSequence();
    const refs = this.normalizePreflightRefs(body.pending_refs);

    if (body.pending_refs.length > 0 && refs.length === 0) {
      return {
        events: [],
        preflight_sequence: latestServerSequence,
        has_more: false,
        requires_full_pull_before_push: true,
        reason: 'missing_pending_refs',
      };
    }

    if (refs.length === 0) {
      return {
        events: [],
        preflight_sequence: latestServerSequence,
        has_more: false,
        requires_full_pull_before_push: false,
        reason: null,
      };
    }

    const query = this.dataSource
      .getRepository(EventEntity)
      .createQueryBuilder('event')
      .distinct(true)
      .innerJoin(EventRefEntity, 'ref', 'ref.event_id = event.event_id')
      .where('event.sync_status = :syncStatus', {
        syncStatus: EventSyncStatus.SYNCED,
      })
      .andWhere('event.server_sequence > :since', { since })
      .andWhere(
        new Brackets((qb) => {
          refs.forEach((ref, index) => {
            qb.orWhere(
              `(ref.ref_type = :refType${index} AND ref.ref_id = :refId${index})`,
              {
                [`refType${index}`]: ref.type,
                [`refId${index}`]: ref.id,
              },
            );
          });
        }),
      )
      .orderBy('event.server_sequence', 'ASC')
      .take(maxEvents + 1);

    const records = await query.getMany();
    const page = records.slice(0, maxEvents);
    const hasMore = records.length > maxEvents;

    return {
      events: page.map((event) => this.toPullEvent(event)),
      preflight_sequence: latestServerSequence,
      has_more: hasMore,
      requires_full_pull_before_push: hasMore,
      reason: hasMore ? 'too_many_impacting_events' : null,
    };
  }

  async reportConflicts(
    body: ReportConflictsDto,
  ): Promise<ReportConflictsResponseDto> {
    if (!body || !Array.isArray(body.events)) {
      throw new BadRequestException(
        'El body debe incluir events como arreglo.',
      );
    }

    const results: ReportConflictResultDto[] = [];

    for (const event of body.events) {
      results.push(await this.processReportedConflict(body.device_id, event));
    }

    return {
      results,
      server_time: new Date().toISOString(),
    };
  }

  async listConflicts(
    query: ListConflictsQueryDto,
  ): Promise<ListConflictsResponseDto> {
    const limit = this.parseConflictLimit(query?.limit);
    const repository = this.dataSource.getRepository(SyncConflictEntity);
    const queryBuilder = repository
      .createQueryBuilder('conflict')
      .orderBy('conflict.updated_at_server', 'DESC')
      .take(limit);

    const requestedStatus = this.normalizeConflictStatus(query?.status);
    if (requestedStatus) {
      queryBuilder.where('conflict.status = :status', {
        status: requestedStatus,
      });
    } else {
      queryBuilder.where('conflict.status IN (:...statuses)', {
        statuses: [SyncConflictStatus.OPEN, SyncConflictStatus.ACKNOWLEDGED],
      });
    }

    if (query?.ref_type) {
      queryBuilder.andWhere('conflict.ref_type = :refType', {
        refType: query.ref_type,
      });
    }

    if (query?.ref_id) {
      queryBuilder.andWhere('conflict.ref_id = :refId', {
        refId: query.ref_id,
      });
    }

    const conflicts = await queryBuilder.getMany();
    const participants = await this.participantsForConflicts(
      conflicts.map((conflict) => conflict.conflictId),
    );

    return {
      conflicts: conflicts.map((conflict) =>
        this.toListConflict(conflict, participants.get(conflict.conflictId)),
      ),
    };
  }

  private async processEvent(
    requestDeviceId: string,
    event: PushEventDto,
    allowCashException = false,
  ): Promise<PushEventResultDto> {
    if (isSaleAdjustment(event?.event_type)) {
      const error = this.validateBaseEvent(requestDeviceId, event);
      if (error) return this.rejectedResult(event?.event_id, error);
    }
    if (isSupplierContractEvent(event)) {
      const error = supplierEnvelopeError(event);
      if (error) return this.rejectedResult(event?.event_id, error);
      event = {
        ...event,
        event_id: SupplierJson.uuid(event.event_id, 'event_id'),
        aggregate_id: SupplierJson.uuid(event.aggregate_id, 'aggregate_id'),
      };
    }
    const duplicate = await this.dataSource
      .getRepository(EventEntity)
      .findOneBy({ eventId: event.event_id });

    if (duplicate) {
      if (
        !adjustmentDuplicateMatches(event, duplicate) ||
        !cashDuplicateMatches(event, duplicate) ||
        !supplierDuplicateMatches(event, duplicate)
      ) {
        return this.rejectedResult(
          event.event_id,
          'El event_id ya existe con otro contenido.',
        );
      }
      return this.toResult(
        duplicate,
        'duplicate',
        duplicate.rejectionReason ?? undefined,
        { originalSyncStatus: duplicate.syncStatus },
      );
    }

    const validationError = this.validateBaseEvent(requestDeviceId, event);
    if (validationError) {
      return this.rejectedResult(event.event_id, validationError);
    }

    const isAdjustment =
      this.saleAdjustmentEventHandler?.supports(event.event_type) ?? false;
    const isCashEvent =
      this.cashEventHandler?.supports(event.event_type) ?? false;
    const isPaymentEvent =
      this.abonoClienteEventHandler?.supports(event.event_type) ?? false;
    const isCustomerCardEvent =
      this.customerCardEventHandler?.supports(event.event_type) ?? false;
    const isSupplierOrderLayoutEvent =
      this.supplierOrderLayoutEventHandler?.supports(event.event_type) ?? false;
    const isSupplierOrderEvent =
      this.supplierOrderEventHandler?.supports(event.event_type) ?? false;
    const isSupplierEvent =
      this.proveedorEventHandler?.supports(event.event_type) ?? false;
    const isClienteEvent =
      this.clienteEventHandler?.supports(event.event_type) ?? false;
    const isSaleEvent =
      this.ventaEventHandler?.supports(event.event_type) ?? false;
    const isCategoryEvent =
      this.categoriaEventHandler?.supports(event.event_type) ?? false;
    const isProductEvent =
      this.productoEventHandler?.supports(event.event_type) ?? false;
    const isInventoryEvent =
      this.inventoryEventHandler?.supports(event.event_type) ?? false;
    const isFinancialCategoryEvent =
      this.financialCategoryEventHandler?.supports(event.event_type) ?? false;
    const isFinancialEntryEvent =
      this.financialEntryEventHandler?.supports(event.event_type) ?? false;
    const isBankBalanceEvent =
      this.accountBalanceBaselineEventHandler?.supports(event.event_type) ??
      false;
    if (
      event.event_type !== 'espacio_creado' &&
      !isCategoryEvent &&
      !isProductEvent &&
      !isInventoryEvent &&
      !isSaleEvent &&
      !isAdjustment &&
      !isClienteEvent &&
      !isSupplierEvent &&
      !isCustomerCardEvent &&
      !isSupplierOrderLayoutEvent &&
      !isSupplierOrderEvent &&
      !isPaymentEvent &&
      !isFinancialCategoryEvent &&
      !isFinancialEntryEvent &&
      !isBankBalanceEvent &&
      !isCashEvent
    ) {
      return this.rejectedResult(
        event.event_id,
        `Evento no soportado: ${event.event_type}`,
      );
    }

    if (event.aggregate_type === 'category' && !this.categoriaEventHandler) {
      return this.rejectedResult(
        event.event_id,
        'No está registrado el handler de eventos de categoría.',
      );
    }
    if (event.aggregate_type === 'product' && !this.productoEventHandler) {
      return this.rejectedResult(
        event.event_id,
        'No está registrado el handler de eventos de producto.',
      );
    }
    if (
      event.aggregate_type === RecursoInventarioCreadoPayload.aggregateType &&
      !this.inventoryEventHandler
    ) {
      return this.rejectedResult(
        event.event_id,
        'No está registrado el handler de eventos de inventario.',
      );
    }
    if (
      event.aggregate_type === CategoriaFinancieraCreadaPayload.aggregateType &&
      !this.financialCategoryEventHandler
    ) {
      return this.rejectedResult(
        event.event_id,
        'No está registrado el handler de eventos de categoría financiera.',
      );
    }
    if (
      event.aggregate_type ===
        MovimientoFinancieroRegistradoPayload.aggregateType &&
      !this.financialEntryEventHandler
    ) {
      return this.rejectedResult(
        event.event_id,
        'No está registrado el handler de eventos de registro financiero.',
      );
    }

    try {
      return await this.dataSource.transaction(async (manager) => {
        // Financial retries must recheck after acquiring the event lock. An
        // optimistic read before the transaction lets two saves race: the loser
        // can overwrite the accepted event with a conflict outcome.
        if (
          isCustomerCardEvent ||
          isSupplierOrderLayoutEvent ||
          isSupplierOrderEvent ||
          isSupplierEvent ||
          isProductEvent ||
          isAdjustment ||
          isFinancialEntryEvent
        ) {
          await manager.query(
            'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
            ['event:' + event.event_id.toLowerCase()],
          );
          const prior = await manager.findOneBy(EventEntity, {
            eventId: event.event_id,
          });
          if (prior) {
            return supplierDuplicateMatches(event, prior) &&
              adjustmentDuplicateMatches(event, prior)
              ? this.toResult(
                  prior,
                  'duplicate',
                  prior.rejectionReason ?? undefined,
                  { originalSyncStatus: prior.syncStatus },
                )
              : this.rejectedResult(
                  event.event_id,
                  'El event_id ya existe con otro contenido.',
                );
          }
        }
        if (isCashEvent)
          return this.cashEventHandler!.apply(
            manager,
            event,
            allowCashException,
          );
        const loyaltyOperation =
          isSaleEvent || isPaymentEvent || isAdjustment || isCustomerCardEvent;
        if (loyaltyOperation)
          await manager.query(
            'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
            ['customer_loyalty_v1'],
          );
        let carriesLoyalty = false;
        if (isSaleEvent) {
          try {
            carriesLoyalty =
              VentaConfirmadaPayload.fromJson(event.payload).loyalty != null;
          } catch {
            carriesLoyalty = false; /* The sale handler returns the typed rejection. */
          }
        }
        if (
          carriesLoyalty &&
          !(await CustomerLoyaltyProjector.isInstalled(manager))
        ) {
          return this.rejectedResult(
            event.event_id,
            'Instala la migración de asignaciones y puntos antes de recibir ventas con puntos.',
          );
        }
        const applyOperation = () => {
          if (isCustomerCardEvent)
            return this.customerCardEventHandler!.apply(manager, event);
          if (isAdjustment)
            return this.saleAdjustmentEventHandler!.apply(manager, event);
          if (isPaymentEvent)
            return this.abonoClienteEventHandler!.apply(manager, event);
          if (isSupplierOrderLayoutEvent)
            return this.supplierOrderLayoutEventHandler!.apply(manager, event);
          if (isSupplierOrderLayoutEvent)
            return this.dataSource.transaction((manager) =>
              this.supplierOrderLayoutEventHandler!.saveUniqueViolationConflict(
                manager,
                event,
              ),
            );
          if (isSupplierOrderEvent)
            return this.supplierOrderEventHandler!.apply(manager, event);
          if (isSupplierEvent)
            return this.proveedorEventHandler!.apply(manager, event);
          if (isClienteEvent)
            return this.clienteEventHandler!.apply(manager, event);
          if (isSaleEvent) return this.ventaEventHandler!.apply(manager, event);
          if (isCategoryEvent) {
            return this.categoriaEventHandler!.apply(manager, event);
          }
          if (isProductEvent) {
            return this.productoEventHandler!.apply(manager, event);
          }
          if (isInventoryEvent) {
            return this.inventoryEventHandler!.apply(manager, event);
          }
          if (isFinancialCategoryEvent) {
            return this.financialCategoryEventHandler!.apply(manager, event);
          }
          if (isFinancialEntryEvent) {
            return this.financialEntryEventHandler!.apply(manager, event);
          }
          if (isBankBalanceEvent) {
            return this.accountBalanceBaselineEventHandler!.apply(
              manager,
              event,
            );
          }
          return this.applyEspacioCreado(manager, event);
        };
        const result = await (this.cashEventHandler
          ? this.cashEventHandler.operation(manager, event, applyOperation)
          : applyOperation());
        if (
          loyaltyOperation &&
          ['accepted', 'duplicate'].includes(result.status)
        )
          await new CustomerLoyaltyProjector().rebuild(manager);
        return result;
      });
    } catch (error) {
      if (!this.isUniqueViolation(error)) throw error;

      const duplicateAfterRace = await this.dataSource
        .getRepository(EventEntity)
        .findOneBy({ eventId: event.event_id });

      if (duplicateAfterRace) {
        if (
          !adjustmentDuplicateMatches(event, duplicateAfterRace) ||
          !cashDuplicateMatches(event, duplicateAfterRace) ||
          !supplierDuplicateMatches(event, duplicateAfterRace)
        ) {
          return this.rejectedResult(
            event.event_id,
            'El event_id ya existe con otro contenido.',
          );
        }
        return this.toResult(
          duplicateAfterRace,
          'duplicate',
          duplicateAfterRace.rejectionReason ?? undefined,
          { originalSyncStatus: duplicateAfterRace.syncStatus },
        );
      }

      if (isAdjustment)
        return this.dataSource.transaction((m) =>
          this.saleAdjustmentEventHandler!.outcome(
            m,
            event,
            'rejected',
            'Identidad de operación o efecto ya utilizada.',
          ),
        );
      if ((isSupplierEvent || isProductEvent) && event.local_sequence != null) {
        const sameSequence = await this.dataSource
          .getRepository(EventEntity)
          .findOneBy({
            deviceId: event.device_id,
            localSequence: event.local_sequence,
          });
        if (sameSequence) {
          return this.rejectedResult(
            event.event_id,
            'La secuencia local ya pertenece a otro evento.',
          );
        }
      }
      if (
        this.cashEventHandler &&
        (isCashEvent || CashOperationPayload.fromEvent(event) != null)
      )
        return this.dataSource.transaction((manager) =>
          this.cashEventHandler!.conflict(
            manager,
            event,
            'Identidad de caja o movimiento ya utilizada.',
            isCashEvent
              ? event.aggregate_id
              : CashOperationPayload.fromEvent(event)!.cash.sessionId,
          ),
        );
      if (isPaymentEvent)
        return this.dataSource.transaction((manager) =>
          this.abonoClienteEventHandler!.saveUniqueViolationConflict(
            manager,
            event,
          ),
        );
      if (isCustomerCardEvent)
        return this.dataSource.transaction((manager) =>
          this.customerCardEventHandler!.saveUniqueViolationConflict(
            manager,
            event,
          ),
        );
      if (isSupplierOrderLayoutEvent)
        return this.dataSource.transaction((manager) =>
          this.supplierOrderLayoutEventHandler!.saveUniqueViolationConflict(
            manager,
            event,
          ),
        );
      if (isSupplierOrderEvent)
        return this.dataSource.transaction((manager) =>
          this.supplierOrderEventHandler!.saveUniqueViolationConflict(
            manager,
            event,
          ),
        );
      if (isSupplierEvent)
        return this.dataSource.transaction((manager) =>
          this.proveedorEventHandler!.saveUniqueViolationConflict(
            manager,
            event,
          ),
        );
      if (isClienteEvent)
        return this.dataSource.transaction((manager) =>
          this.clienteEventHandler!.saveUniqueViolationConflict(manager, event),
        );
      if (isSaleEvent)
        return this.dataSource.transaction((manager) =>
          this.ventaEventHandler!.saveUniqueViolationConflict(manager, event),
        );
      if (isCategoryEvent && event.event_type !== 'categoria_creada') {
        return this.rejectedResult(
          event.event_id,
          'El evento de actualización violó una restricción única.',
        );
      }

      if (isProductEvent) {
        return this.dataSource.transaction((manager) =>
          this.productoEventHandler!.saveUniqueViolationConflict(
            manager,
            event,
          ),
        );
      }
      if (isInventoryEvent) {
        return this.dataSource.transaction((manager) =>
          this.inventoryEventHandler!.saveUniqueViolationConflict(
            manager,
            event,
          ),
        );
      }
      if (isFinancialCategoryEvent) {
        return this.dataSource.transaction((manager) =>
          this.financialCategoryEventHandler!.saveUniqueViolationConflict(
            manager,
            event,
          ),
        );
      }
      if (isFinancialEntryEvent) {
        return this.dataSource.transaction((manager) =>
          this.financialEntryEventHandler!.saveUniqueViolationConflict(
            manager,
            event,
          ),
        );
      }

      if (isBankBalanceEvent) {
        return this.dataSource.transaction((manager) =>
          this.accountBalanceBaselineEventHandler!.saveUniqueViolationConflict(
            manager,
            event,
          ),
        );
      }

      return this.dataSource.transaction((manager) => {
        if (event.event_type === 'categoria_creada') {
          return this.categoriaEventHandler!.saveUniqueViolationConflict(
            manager,
            event,
          );
        }
        return this.saveUniqueViolationConflict(manager, event);
      });
    }
  }

  private async processReportedConflict(
    requestDeviceId: string,
    event: ReportConflictEventDto,
  ): Promise<ReportConflictResultDto> {
    if (isSaleAdjustment(event?.event_type)) {
      const error = this.validateBaseEvent(requestDeviceId, event);
      if (error) return this.rejectedReportResult(event?.event_id, error);
    }
    const duplicate = await this.dataSource
      .getRepository(EventEntity)
      .findOneBy({ eventId: event.event_id });

    if (duplicate) {
      if (!adjustmentDuplicateMatches(event, duplicate))
        return this.rejectedReportResult(
          event.event_id,
          'El event_id ya existe con otro contenido.',
        );
      return this.toReportResult(
        duplicate,
        'duplicate',
        duplicate.rejectionReason ?? undefined,
        { originalSyncStatus: duplicate.syncStatus },
      );
    }

    const validationError = this.validateBaseEvent(requestDeviceId, event);
    if (validationError) {
      return this.rejectedReportResult(event.event_id, validationError);
    }

    if (
      event.event_type !== 'espacio_creado' &&
      !isSaleAdjustment(event.event_type) &&
      event.event_type !== CajaCompartidaActualizadaPayload.eventType &&
      event.event_type !== CajaAbiertaPayload.eventType &&
      event.event_type !== CajaCerradaPayload.eventType &&
      event.event_type !== CategoriaFinancieraCreadaPayload.eventType &&
      event.event_type !== MovimientoFinancieroRegistradoPayload.eventType &&
      event.event_type !== ClienteCreadoPayload.eventType &&
      event.event_type !== ClienteActualizadoPayload.eventType &&
      event.event_type !== AbonoClienteRegistradoPayload.eventType &&
      event.event_type !== VentaConfirmadaPayload.eventType &&
      event.event_type !== 'categoria_creada' &&
      event.event_type !== 'categoria_actualizada' &&
      event.event_type !== 'categoria_movida' &&
      event.event_type !== CategoriaEliminadaPayload.eventType &&
      event.event_type !== 'producto_creado' &&
      event.event_type !== 'producto_actualizado' &&
      event.event_type !== RecursoInventarioCreadoPayload.eventType &&
      event.event_type !== RecursoInventarioActualizadoPayload.eventType &&
      event.event_type !== MovimientoInventarioRegistradoPayload.eventType
    ) {
      return this.rejectedReportResult(
        event.event_id,
        `Evento no soportado: ${event.event_type}`,
      );
    }

    return this.dataSource.transaction(async (manager) => {
      if (isSaleAdjustment(event.event_type)) {
        await manager.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
          ['event:' + event.event_id.toLowerCase()],
        );
        const prior = await manager.findOneBy(EventEntity, {
          eventId: event.event_id,
        });
        if (prior)
          return adjustmentDuplicateMatches(event, prior)
            ? this.toReportResult(
                prior,
                'duplicate',
                prior.rejectionReason ?? undefined,
                { originalSyncStatus: prior.syncStatus },
              )
            : this.rejectedReportResult(
                event.event_id,
                'El event_id ya existe con otro contenido.',
              );
      }
      return this.saveReportedConflict(manager, event);
    });
  }

  private async saveReportedConflict(
    manager: EntityManager,
    event: ReportConflictEventDto,
  ): Promise<ReportConflictResultDto> {
    const reason = this.readConflictReason(event.reason);
    const refs = this.normalizeReportedRefs(event);
    const savedEvent = await this.saveEvent(
      manager,
      event,
      EventSyncStatus.CONFLICT,
      reason,
    );
    await this.saveReportedEventRefs(
      manager,
      event,
      savedEvent.serverSequence,
      refs,
    );
    const target = await this.resolveConflictTarget(manager, event, refs);
    const conflict = await this.syncConflictService.recordConflict(manager, {
      conflictType: target.conflictType,
      refType: target.refType,
      refId: target.refId,
      reason,
      losingEvent: savedEvent,
      defaultWinnerEventId: target.defaultWinnerEventId,
    });

    return this.toReportResult(savedEvent, 'conflict', reason, {
      conflictId: conflict.conflictId,
    });
  }

  private async saveUniqueViolationConflict(
    manager: EntityManager,
    event: PushEventDto,
  ): Promise<PushEventResultDto> {
    const payload = this.parseEspacioCreadoPayload(event.payload);
    if ('error' in payload) {
      return this.saveRejectedEvent(manager, event, payload.error);
    }

    const existingByIdentification = payload.identificacion
      ? await manager.findOneBy(EspacioEntity, {
          identificacion: payload.identificacion,
        })
      : null;

    if (
      payload.identificacion &&
      existingByIdentification &&
      existingByIdentification.id !== event.aggregate_id
    ) {
      const reason = `Ya existe un espacio con identificacion ${payload.identificacion}.`;
      return this.saveConflictEvent(manager, event, payload, reason, {
        conflictType: 'unique_key_conflict',
        refType: 'espacio_identificacion',
        refId: payload.identificacion,
        defaultWinnerEventId: existingByIdentification.createdEventId,
      });
    }

    const existingById = await manager.findOneBy(EspacioEntity, {
      id: event.aggregate_id,
    });
    const reason = `El evento choco con una restriccion unica del servidor.`;

    return this.saveConflictEvent(manager, event, payload, reason, {
      conflictType: 'aggregate_id_conflict',
      refType: 'espacio',
      refId: event.aggregate_id,
      defaultWinnerEventId: existingById?.createdEventId ?? null,
    });
  }

  private async applyEspacioCreado(
    manager: EntityManager,
    event: PushEventDto,
  ): Promise<PushEventResultDto> {
    const payload = this.parseEspacioCreadoPayload(event.payload);

    if ('error' in payload) {
      return this.saveRejectedEvent(manager, event, payload.error);
    }

    const existingById = await manager.findOneBy(EspacioEntity, {
      id: event.aggregate_id,
    });

    if (existingById && existingById.createdEventId !== event.event_id) {
      const reason = `Ya existe un espacio con id ${event.aggregate_id}.`;
      return this.saveConflictEvent(manager, event, payload, reason, {
        conflictType: 'aggregate_id_conflict',
        refType: 'espacio',
        refId: event.aggregate_id,
        defaultWinnerEventId: existingById.createdEventId,
      });
    }

    if (payload.identificacion) {
      const existingByIdentification = await manager.findOneBy(EspacioEntity, {
        identificacion: payload.identificacion,
      });

      if (
        existingByIdentification &&
        existingByIdentification.id !== event.aggregate_id
      ) {
        const reason = `Ya existe un espacio con identificacion ${payload.identificacion}.`;
        return this.saveConflictEvent(manager, event, payload, reason, {
          conflictType: 'unique_key_conflict',
          refType: 'espacio_identificacion',
          refId: payload.identificacion,
          defaultWinnerEventId: existingByIdentification.createdEventId,
        });
      }
    }

    const savedEvent = await this.saveEvent(
      manager,
      event,
      EventSyncStatus.SYNCED,
    );
    await this.saveEventRefs(
      manager,
      event,
      savedEvent.serverSequence,
      payload,
    );

    if (!existingById) {
      await manager.save(
        manager.create(EspacioEntity, {
          id: event.aggregate_id,
          nombre: payload.nombre,
          identificacion: payload.identificacion,
          visibilidad: payload.visibilidad,
          active: true,
          version: event.base_version ?? 1,
          createdEventId: event.event_id,
          lastEventId: event.event_id,
          lastServerSequence: savedEvent.serverSequence,
        }),
      );
    }

    return this.toResult(savedEvent, 'accepted');
  }

  private async saveRejectedEvent(
    manager: EntityManager,
    event: PushEventDto,
    reason: string,
  ): Promise<PushEventResultDto> {
    const savedEvent = await this.saveEvent(
      manager,
      event,
      EventSyncStatus.REJECTED,
      reason,
    );

    return this.toResult(savedEvent, 'rejected', reason);
  }

  private async saveConflictEvent(
    manager: EntityManager,
    event: PushEventDto,
    payload: EspacioCreadoPayload,
    reason: string,
    target: ConflictTarget,
  ): Promise<PushEventResultDto> {
    const savedEvent = await this.saveEvent(
      manager,
      event,
      EventSyncStatus.CONFLICT,
      reason,
    );
    await this.saveEventRefs(
      manager,
      event,
      savedEvent.serverSequence,
      payload,
    );
    const conflict = await this.syncConflictService.recordConflict(manager, {
      conflictType: target.conflictType,
      refType: target.refType,
      refId: target.refId,
      reason,
      losingEvent: savedEvent,
      defaultWinnerEventId: target.defaultWinnerEventId,
    });

    return this.toResult(savedEvent, 'conflict', reason, {
      conflictId: conflict.conflictId,
    });
  }

  private saveEvent(
    manager: EntityManager,
    event: PushEventDto,
    syncStatus: EventSyncStatus,
    rejectionReason: string | null = null,
  ): Promise<EventEntity> {
    return manager.save(
      manager.create(EventEntity, {
        eventId: event.event_id,
        aggregateType: event.aggregate_type,
        aggregateId: event.aggregate_id,
        eventType: event.event_type,
        deviceId: event.device_id,
        userId: event.user_id,
        localSequence: event.local_sequence ?? null,
        baseServerSequence: this.toNullableString(event.base_server_sequence),
        baseVersion: event.base_version ?? null,
        createdAtLocal: new Date(event.created_at_local),
        payload: event.payload,
        syncStatus,
        rejectionReason,
      }),
    );
  }

  private async saveEventRefs(
    manager: EntityManager,
    event: PushEventDto,
    serverSequence: string,
    payload: EspacioCreadoPayload,
  ): Promise<void> {
    const refs = [
      manager.create(EventRefEntity, {
        eventRefId: randomUUID(),
        eventId: event.event_id,
        refType: 'espacio',
        refId: event.aggregate_id,
        relationship: 'affects',
        serverSequence,
        source: 'server',
      }),
    ];

    if (payload.identificacion) {
      refs.push(
        manager.create(EventRefEntity, {
          eventRefId: randomUUID(),
          eventId: event.event_id,
          refType: 'espacio_identificacion',
          refId: payload.identificacion,
          relationship: 'requires_unique',
          serverSequence,
          source: 'server',
        }),
      );
    }

    await manager.save(refs);
  }

  private async saveReportedEventRefs(
    manager: EntityManager,
    event: PushEventDto,
    serverSequence: string,
    refs: ConflictRef[],
  ): Promise<void> {
    await manager.save(
      refs.map((ref) =>
        manager.create(EventRefEntity, {
          eventRefId: randomUUID(),
          eventId: event.event_id,
          refType: ref.type,
          refId: ref.id,
          relationship: ref.relationship ?? 'affects',
          serverSequence,
          source: 'server',
        }),
      ),
    );
  }

  private normalizeReportedRefs(event: ReportConflictEventDto): ConflictRef[] {
    const refsByKey = new Map<string, ConflictRef>();

    this.addConflictRef(refsByKey, {
      type: event.aggregate_type,
      id: event.aggregate_id,
      relationship: 'affects',
    });

    for (const ref of event.refs ?? []) {
      const type = this.readReportRefType(ref);
      const id = this.readReportRefId(ref);
      this.addConflictRef(refsByKey, {
        type,
        id,
        relationship: ref.relationship ?? null,
      });
    }

    return [...refsByKey.values()];
  }

  private addConflictRef(
    refsByKey: Map<string, ConflictRef>,
    ref: ConflictRef,
  ): void {
    const type = typeof ref.type === 'string' ? ref.type.trim() : '';
    const id = typeof ref.id === 'string' ? ref.id.trim() : '';
    if (!type || !id) return;

    refsByKey.set(`${type}\u0000${id}`, {
      type,
      id,
      relationship: ref.relationship ?? null,
    });
  }

  private readReportRefType(ref: ReportConflictRefDto): string {
    if (typeof ref.type === 'string') return ref.type;
    if (typeof ref.ref_type === 'string') return ref.ref_type;
    return '';
  }

  private readReportRefId(ref: ReportConflictRefDto): string {
    if (typeof ref.id === 'string') return ref.id;
    if (typeof ref.ref_id === 'string') return ref.ref_id;
    return '';
  }

  private async resolveConflictTarget(
    manager: EntityManager,
    event: PushEventDto,
    refs: ConflictRef[],
  ): Promise<ConflictTarget> {
    const uniqueRef = refs.find(
      (ref) => ref.relationship === 'requires_unique',
    );
    const selectedRef = uniqueRef ??
      refs.find((ref) => ref.relationship === 'affects') ?? {
        type: event.aggregate_type,
        id: event.aggregate_id,
        relationship: 'affects',
      };
    const defaultWinnerEventId = await this.findSyncedWinnerEventId(
      manager,
      selectedRef.type,
      selectedRef.id,
    );

    return {
      conflictType: uniqueRef ? 'unique_key_conflict' : 'aggregate_id_conflict',
      refType: selectedRef.type,
      refId: selectedRef.id,
      defaultWinnerEventId,
    };
  }

  private async findSyncedWinnerEventId(
    manager: EntityManager,
    refType: string,
    refId: string,
  ): Promise<string | null> {
    const event = await manager
      .getRepository(EventEntity)
      .createQueryBuilder('event')
      .innerJoin(EventRefEntity, 'ref', 'ref.event_id = event.event_id')
      .where('event.sync_status = :syncStatus', {
        syncStatus: EventSyncStatus.SYNCED,
      })
      .andWhere('ref.ref_type = :refType', { refType })
      .andWhere('ref.ref_id = :refId', { refId })
      .orderBy('event.server_sequence', 'ASC')
      .getOne();

    return event?.eventId ?? null;
  }

  private readConflictReason(reason: string | null | undefined): string {
    if (typeof reason === 'string' && reason.trim() !== '') {
      return reason.trim();
    }

    return 'Conflicto detectado localmente por el dispositivo.';
  }

  private validateBaseEvent(
    requestDeviceId: string,
    event: PushEventDto,
  ): string | null {
    if (!event?.event_id) return 'event_id es obligatorio.';
    if (!event.aggregate_type) return 'aggregate_type es obligatorio.';
    if (!event.aggregate_id) return 'aggregate_id es obligatorio.';
    if (!event.event_type) return 'event_type es obligatorio.';
    if (!event.device_id) return 'device_id es obligatorio.';
    if (!event.user_id) return 'user_id es obligatorio.';
    if (!event.created_at_local) return 'created_at_local es obligatorio.';
    if (!event.payload || typeof event.payload !== 'object') {
      return 'payload debe ser un objeto.';
    }
    // Contrato rev. 1 §6.3: el descarte es un evento de `standalone`, emitido
    // con `delivery_status = not_required`. El servidor no lo registra como
    // emisor ni como evento aplicable, así que se rechaza de forma funcional
    // antes de abrir transacción: no se borra recurso, balance, movimientos ni
    // memoria, y al no persistirse tampoco se distribuye por pull. No existe
    // conversión automática del historial standalone para enviarlo.
    if (event.event_type === RecursoInventarioDescartadoPayload.eventType) {
      return (
        `${RecursoInventarioDescartadoPayload.eventType} es un evento de ` +
        'descarte local: el servidor lo rechaza y no lo aplica.'
      );
    }
    if (requestDeviceId && requestDeviceId !== event.device_id) {
      return 'device_id del request no coincide con el evento.';
    }
    if (Number.isNaN(new Date(event.created_at_local).getTime())) {
      return 'created_at_local no es una fecha valida.';
    }
    if (
      (event.event_type === ClienteCreadoPayload.eventType ||
        event.event_type === ClienteActualizadoPayload.eventType) &&
      event.aggregate_type !== ClienteCreadoPayload.aggregateType
    ) {
      return 'Los eventos de cliente deben usar aggregate_type cliente.';
    }
    if (
      event.event_type === 'espacio_creado' &&
      event.aggregate_type !== 'espacio'
    ) {
      return 'espacio_creado debe usar aggregate_type espacio.';
    }
    if (
      (event.event_type === 'categoria_creada' ||
        event.event_type === 'categoria_actualizada' ||
        event.event_type === 'categoria_movida' ||
        event.event_type === CategoriaEliminadaPayload.eventType) &&
      event.aggregate_type !== 'category'
    ) {
      return `${event.event_type} debe usar aggregate_type category.`;
    }
    if (
      event.event_type === 'producto_creado' &&
      event.aggregate_type !== 'product'
    ) {
      return 'producto_creado debe usar aggregate_type product.';
    }
    if (
      event.event_type === RecursoInventarioCreadoPayload.eventType &&
      event.aggregate_type !== RecursoInventarioCreadoPayload.aggregateType
    ) {
      return `${event.event_type} debe usar aggregate_type inventory_item.`;
    }
    if (
      event.event_type === CategoriaFinancieraCreadaPayload.eventType &&
      event.aggregate_type !== CategoriaFinancieraCreadaPayload.aggregateType
    ) {
      return 'Sobre de categoría financiera inválido.';
    }
    if (
      event.event_type === MovimientoFinancieroRegistradoPayload.eventType &&
      event.aggregate_type !==
        MovimientoFinancieroRegistradoPayload.aggregateType
    ) {
      return 'Sobre de registro financiero inválido.';
    }

    return null;
  }

  private parseEspacioCreadoPayload(
    payload: Record<string, unknown>,
  ): EspacioCreadoPayload | { error: string } {
    if (typeof payload.nombre !== 'string' || payload.nombre.trim() === '') {
      return { error: 'payload.nombre es obligatorio.' };
    }

    if (
      payload.identificacion !== null &&
      payload.identificacion !== undefined &&
      typeof payload.identificacion !== 'string'
    ) {
      return { error: 'payload.identificacion debe ser string o null.' };
    }

    const visibilidad = this.parseVisibilidadEspacio(payload.visibilidad);

    if ('error' in visibilidad) {
      return { error: visibilidad.error };
    }

    return {
      nombre: payload.nombre.trim(),
      identificacion:
        typeof payload.identificacion === 'string' &&
        payload.identificacion.trim() !== ''
          ? payload.identificacion.trim()
          : null,
      visibilidad: visibilidad.value,
    };
  }

  private parseVisibilidadEspacio(
    value: unknown,
  ): { value: number } | { error: string } {
    if (typeof value === 'string') {
      const normalized = value.trim();

      if (normalized in VISIBILIDAD_ESPACIO_EVENT_VALUES) {
        return {
          value:
            VISIBILIDAD_ESPACIO_EVENT_VALUES[
              normalized as keyof typeof VISIBILIDAD_ESPACIO_EVENT_VALUES
            ],
        };
      }

      return {
        error: `payload.visibilidad desconocida: ${value}.`,
      };
    }

    if (typeof value === 'number' && Number.isInteger(value)) {
      if (value === 0 || value === 1) {
        return { value };
      }

      return {
        error: `Indice legado de payload.visibilidad desconocido: ${value}.`,
      };
    }

    return {
      error:
        'payload.visibilidad debe ser sin_restriccion, solo_restringido, 0 o 1.',
    };
  }

  private toResult(
    event: EventEntity,
    status: PushEventResultDto['status'],
    reason?: string,
    options: EventResultOptions = {},
  ): PushEventResultDto {
    return {
      event_id: event.eventId,
      status,
      server_sequence: Number(event.serverSequence),
      created_at_server: event.createdAtServer.toISOString(),
      ...(reason ? { reason } : {}),
      ...(options.conflictId ? { conflict_id: options.conflictId } : {}),
      ...(options.originalSyncStatus
        ? { original_sync_status: options.originalSyncStatus }
        : {}),
    };
  }

  private toReportResult(
    event: EventEntity,
    status: ReportConflictResultDto['status'],
    reason?: string,
    options: EventResultOptions = {},
  ): ReportConflictResultDto {
    return {
      event_id: event.eventId,
      status,
      server_sequence: Number(event.serverSequence),
      created_at_server: event.createdAtServer.toISOString(),
      ...(reason ? { reason } : {}),
      ...(options.conflictId ? { conflict_id: options.conflictId } : {}),
      ...(options.originalSyncStatus
        ? { original_sync_status: options.originalSyncStatus }
        : {}),
    };
  }

  private toPullEvent(event: EventEntity): PullEventDto {
    return {
      event_id: event.eventId,
      aggregate_type: event.aggregateType,
      aggregate_id: event.aggregateId,
      event_type: event.eventType,
      device_id: event.deviceId,
      user_id: event.userId,
      local_sequence: event.localSequence,
      server_sequence: Number(event.serverSequence),
      base_server_sequence: this.toNullableNumber(event.baseServerSequence),
      base_version: event.baseVersion,
      created_at_local: event.createdAtLocal.toISOString(),
      created_at_server: event.createdAtServer.toISOString(),
      payload: event.payload,
      sync_status: 'synced',
    };
  }

  private rejectedResult(
    eventId: string | undefined,
    reason: string,
  ): PushEventResultDto {
    return {
      event_id: eventId ?? '',
      status: 'rejected',
      server_sequence: null,
      created_at_server: null,
      reason,
    };
  }

  private rejectedReportResult(
    eventId: string | undefined,
    reason: string,
  ): ReportConflictResultDto {
    return {
      event_id: eventId ?? '',
      status: 'rejected',
      server_sequence: null,
      created_at_server: null,
      reason,
    };
  }

  private maxServerSequence(events: EventEntity[]): number {
    return Math.max(
      ...events.map((event) => Number(event.serverSequence)).filter(Boolean),
    );
  }

  private async participantsForConflicts(
    conflictIds: string[],
  ): Promise<Map<string, SyncConflictParticipantEntity[]>> {
    const participantsByConflict = new Map<
      string,
      SyncConflictParticipantEntity[]
    >();
    if (conflictIds.length === 0) return participantsByConflict;

    const participants = await this.dataSource
      .getRepository(SyncConflictParticipantEntity)
      .find({
        where: { conflictId: In(conflictIds) },
        order: {
          conflictId: 'ASC',
          createdAtServer: 'ASC',
        },
      });

    for (const participant of participants) {
      const group = participantsByConflict.get(participant.conflictId) ?? [];
      group.push(participant);
      participantsByConflict.set(participant.conflictId, group);
    }

    return participantsByConflict;
  }

  private toListConflict(
    conflict: SyncConflictEntity,
    participants: SyncConflictParticipantEntity[] = [],
  ): ListConflictDto {
    return {
      conflict_id: conflict.conflictId,
      conflict_type: conflict.conflictType,
      ref_type: conflict.refType,
      ref_id: conflict.refId,
      status: conflict.status,
      default_winner_event_id: conflict.defaultWinnerEventId,
      resolution_event_id: conflict.resolutionEventId,
      reason: conflict.reason,
      created_at_server: conflict.createdAtServer.toISOString(),
      updated_at_server: conflict.updatedAtServer.toISOString(),
      participants: participants.map((participant) =>
        this.toListParticipant(participant),
      ),
    };
  }

  private toListParticipant(
    participant: SyncConflictParticipantEntity,
  ): ListConflictParticipantDto {
    return {
      participant_id: participant.participantId,
      event_id: participant.eventId,
      participant_role: participant.participantRole,
      aggregate_type: participant.aggregateType,
      aggregate_id: participant.aggregateId,
      event_type: participant.eventType,
      sync_status: participant.syncStatus,
      server_sequence: this.toNullableNumber(participant.serverSequence),
      reason: participant.reason,
      created_at_server: participant.createdAtServer.toISOString(),
    };
  }

  private async getLatestServerSequence(): Promise<number> {
    const result = await this.dataSource
      .getRepository(EventEntity)
      .createQueryBuilder('event')
      .select('MAX(event.server_sequence)', 'latest_server_sequence')
      .where('event.sync_status = :syncStatus', {
        syncStatus: EventSyncStatus.SYNCED,
      })
      .getRawOne<{ latest_server_sequence: string | number | null }>();

    return Math.max(
      Number(result?.latest_server_sequence ?? 0),
      this.recoveryState
        ? Number((await this.recoveryState.status()).baseline_high_watermark)
        : 0,
    );
  }

  private toNullableString(value: string | number | null | undefined) {
    return value === null || value === undefined ? null : String(value);
  }

  private toNullableNumber(value: string | number | null | undefined) {
    if (value === null || value === undefined) return null;
    return Number(value);
  }

  private parseCursor(
    value: string | number | null | undefined,
    fieldName: string,
  ): number {
    if (value === null || value === undefined || value === '') return 0;

    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new BadRequestException(`${fieldName} debe ser un entero >= 0.`);
    }

    return parsed;
  }

  private parseLimit(value: string | number | null | undefined): number {
    if (value === null || value === undefined || value === '') {
      return DEFAULT_PULL_LIMIT;
    }

    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new BadRequestException('limit debe ser un entero > 0.');
    }

    return Math.min(parsed, MAX_PULL_LIMIT);
  }

  private parseConflictLimit(
    value: string | number | null | undefined,
  ): number {
    if (value === null || value === undefined || value === '') {
      return DEFAULT_CONFLICT_LIMIT;
    }

    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new BadRequestException('limit debe ser un entero > 0.');
    }

    return Math.min(parsed, MAX_CONFLICT_LIMIT);
  }

  private parsePreflightLimit(
    value: string | number | null | undefined,
  ): number {
    if (value === null || value === undefined || value === '') {
      return DEFAULT_PREFLIGHT_LIMIT;
    }

    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new BadRequestException('max_events debe ser un entero > 0.');
    }

    return Math.min(parsed, MAX_PREFLIGHT_LIMIT);
  }

  private normalizeConflictStatus(
    value: string | SyncConflictStatus | null | undefined,
  ): SyncConflictStatus | null {
    if (!value) return null;

    const normalized = String(value).trim();
    const statuses = Object.values(SyncConflictStatus);
    if (statuses.includes(normalized as SyncConflictStatus)) {
      return normalized as SyncConflictStatus;
    }

    throw new BadRequestException('status de conflicto desconocido.');
  }

  private isUniqueViolation(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;

    return 'code' in error && error.code === '23505';
  }

  private normalizePreflightRefs(
    pendingRefs: PreflightEventsDto['pending_refs'],
  ): PreflightEventRefDto[] {
    const refsByKey = new Map<string, PreflightEventRefDto>();

    for (const pendingRef of pendingRefs) {
      this.addPreflightRef(refsByKey, {
        type: pendingRef.aggregate_type,
        id: pendingRef.aggregate_id,
        relationship: 'affects',
      });

      for (const ref of pendingRef.refs ?? []) {
        this.addPreflightRef(refsByKey, ref);
      }
    }

    return [...refsByKey.values()];
  }

  private addPreflightRef(
    refsByKey: Map<string, PreflightEventRefDto>,
    ref: PreflightEventRefDto,
  ): void {
    const type = typeof ref.type === 'string' ? ref.type.trim() : '';
    const id = typeof ref.id === 'string' ? ref.id.trim() : '';
    if (!type || !id) return;

    refsByKey.set(`${type}\u0000${id}`, {
      type,
      id,
      relationship: ref.relationship ?? null,
    });
  }
}
