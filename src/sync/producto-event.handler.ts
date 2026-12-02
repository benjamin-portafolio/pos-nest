import { validateBarcodeAssignments } from '../barcodes/validate-barcode-assignments';
import { ProductoProveedorDependencia } from './payloads/producto-proveedor-dependencia';
import { SupplierEntity } from '../entities/supplier.entity';
import { VariantSupplierEntity } from '../entities/variant-supplier.entity';
import { ProductoProveedorPrecio } from './payloads/producto-proveedor-precio';
import { ProveedorCreadoPayload } from './payloads/proveedor-creado.payload';
import { supplierBaseSequence } from './payloads/supplier-event-envelope';
import { supplierDuplicateMatches } from './payloads/supplier-event-identity';
import { ProductoActualizadoPayload } from './payloads/producto-actualizado.payload';
import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { CategoryEntity } from '../entities/category.entity';
import { EventEntity } from '../entities/event.entity';
import { EventRefEntity } from '../entities/event-ref.entity';
import { InventoryItemEntity } from '../entities/inventory-item.entity';
import { ProductVariantEntity } from '../entities/product-variant.entity';
import { ProductEntity } from '../entities/product.entity';
import { RecipeComponentEntity } from '../entities/recipe-component.entity';
import { UnitEntity } from '../entities/unit.entity';
import { VariantInventoryMemoryEntity } from '../entities/variant-inventory-memory.entity';
import { EventSyncStatus } from '../enums/event-sync-status.enum';
import { SaleMode } from '../enums/sale-mode.enum';
import type { PushEventDto, PushEventResultDto } from './dto/push-events.dto';
import {
  ProductoCreadoPayload,
  productVariantNameRefId,
  type ProductoCreadoVariantValue,
  type ProductoCreadoDependencyValue,
  type ProductoCreadoInventoryDependencyValue,
} from './payloads/producto-creado.payload';
import { SyncConflictService } from './sync-conflict.service';

interface DependencyIssue {
  kind: 'rejected' | 'conflict';
  reason: string;
}

@Injectable()
export class ProductoEventHandler {
  constructor(private readonly syncConflictService: SyncConflictService) {}

  supports(eventType: string): boolean {
    return (
      eventType === ProductoCreadoPayload.eventType ||
      eventType === ProductoActualizadoPayload.eventType
    );
  }

  async apply(
    manager: EntityManager,
    event: PushEventDto,
  ): Promise<PushEventResultDto> {
    const identityError = this.validateEventIdentity(event);
    if (identityError) {
      return this.rejectedResult(event.event_id, identityError);
    }

    await manager.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      ['event:' + event.event_id.toLowerCase()],
    );
    await manager.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      ['product:' + event.aggregate_id.toLowerCase()],
    );
    const prior = await manager.findOneBy(EventEntity, {
      eventId: event.event_id,
    });
    if (prior) {
      if (!supplierDuplicateMatches(event, prior))
        return this.rejectedResult(
          event.event_id,
          'El event_id ya existe con otro contenido.',
        );
      return this.toResult(
        prior,
        prior.syncStatus === EventSyncStatus.SYNCED ? 'accepted' : 'duplicate',
      );
    }
    try {
      supplierBaseSequence(event.base_server_sequence);
    } catch (error) {
      return this.rejectedResult(event.event_id, this.errorMessage(error));
    }
    let payload: ProductoCreadoPayload;
    let update: ProductoActualizadoPayload | null = null;
    try {
      if (event.event_type === ProductoActualizadoPayload.eventType)
        update = ProductoActualizadoPayload.fromJson(event.payload);
      payload = update?.after ?? ProductoCreadoPayload.fromJson(event.payload);
    } catch (error) {
      return this.saveRejectedEvent(manager, event, this.errorMessage(error));
    }

    const envelopeError = update
      ? event.aggregate_type !== 'product' ||
        !Number.isSafeInteger(event.base_version) ||
        event.base_version! < 1
        ? 'Base de actualización inválida.'
        : null
      : this.validateCreationEnvelope(event);
    if (envelopeError) {
      return this.saveRejectedEvent(manager, event, envelopeError);
    }

    const existingProduct = await manager.findOne(ProductEntity, {
      where: { id: event.aggregate_id },
      lock: { mode: 'pessimistic_write' },
    });
    if (update) {
      if (
        !existingProduct ||
        !existingProduct.active ||
        existingProduct.lastEventId !== update.baseEventId ||
        existingProduct.version !== event.base_version
      ) {
        return this.saveConflict(
          manager,
          event,
          payload,
          'El artículo cambió desde la base de edición.',
          'stale_product_version',
          'product',
          event.aggregate_id,
          existingProduct?.lastEventId ?? null,
        );
      }
      const sale = payload.saleConfiguration;
      if (
        existingProduct.saleMode !== sale.mode ||
        existingProduct.saleUnitId !==
          (sale.mode === SaleMode.MEASURED ? sale.saleUnitId : null) ||
        existingProduct.priceReferenceQuantityAtomic !==
          (sale.mode === SaleMode.MEASURED
            ? String(sale.priceReferenceQuantityAtomic)
            : null)
      ) {
        return this.saveRejectedEvent(
          manager,
          event,
          'No se puede cambiar la forma de venta.',
        );
      }
      const storedVariants = await manager.find(ProductVariantEntity, {
        where: { productId: existingProduct.id },
      });
      const variants = storedVariants.filter((v) => v.active);
      const base = await manager.findOneBy(EventEntity, {
        eventId: update.baseEventId,
      });
      if (
        !base ||
        base.syncStatus !== EventSyncStatus.SYNCED ||
        base.aggregateType !== 'product' ||
        base.aggregateId !== event.aggregate_id ||
        !this.supports(base.eventType) ||
        existingProduct.lastServerSequence !== base.serverSequence ||
        (event.base_server_sequence != null &&
          supplierBaseSequence(event.base_server_sequence) !==
            Number(base.serverSequence))
      )
        return this.saveRejectedEvent(
          manager,
          event,
          'El evento o secuencia base no corresponde al producto aceptado.',
        );
      const baseState =
        base.eventType === ProductoActualizadoPayload.eventType
          ? (base.payload.after ?? base.payload.before)
          : base.payload;
      const known = ProductoCreadoPayload.knowsSuppliersJson(
        baseState as Record<string, unknown>,
      );
      // Solo la base aceptada vigente acredita presencia. Un valor físico,
      // incluso de una variante retirada, también debe quedar protegido si
      // falta metadata histórica; SQL null por sí solo no acredita conocimiento.
      const knowsMinimumStock =
        ProductoCreadoPayload.knowsMinimumStockJson(
          baseState as Record<string, unknown>,
        ) || storedVariants.some((v) => v.minimumStockAtomic != null);
      if (knowsMinimumStock && !update.before.knowsMinimumStock)
        return this.saveRejectedEvent(
          manager,
          event,
          'Actualiza la app para editar o borrar este artículo.',
        );
      const knowsOfferPrice =
        ProductoCreadoPayload.knowsOfferPriceJson(
          baseState as Record<string, unknown>,
        ) || storedVariants.some((v) => v.offerPriceMinor != null);
      if (knowsOfferPrice && !update.before.knowsOfferPrice)
        return this.saveRejectedEvent(
          manager,
          event,
          'Actualiza la app para editar o borrar este artículo: oferta conocida.',
        );
      const oldValues: ProductoCreadoVariantValue[] = [];
      let hasStoredSuppliers = false;
      for (const variant of variants.sort(
        (a, b) => a.sortOrder - b.sortOrder,
      )) {
        const recipe = await manager.find(RecipeComponentEntity, {
          where: { variantId: variant.id },
          order: { inventoryItemId: 'ASC' },
        });
        const suppliers = await manager.find(VariantSupplierEntity, {
          where: { variantId: variant.id },
          order: { supplierId: 'ASC' },
        });
        hasStoredSuppliers ||= suppliers.length > 0;
        oldValues.push({
          id: variant.id,
          name: variant.name,
          nameKey: variant.nameKey,
          barcode: variant.barcode,
          barcodeGeneratedAtMs:
            variant.barcodeGeneratedAtMs == null
              ? null
              : Number(variant.barcodeGeneratedAtMs),
          barcodeSource:
            variant.barcodeSource ?? (variant.barcode ? 'unknown' : null),
          salePriceMinor: Number(variant.salePriceMinor),
          offerPriceMinor: knowsOfferPrice
            ? variant.offerPriceMinor == null
              ? null
              : Number(variant.offerPriceMinor)
            : undefined,
          standardCostMinor:
            variant.standardCostMinor === null
              ? null
              : Number(variant.standardCostMinor),
          inventoryItemId: variant.inventoryItemId,
          currentSupplierId: variant.currentSupplierId,
          targetStockAtomic:
            variant.targetStockAtomic == null
              ? null
              : Number(variant.targetStockAtomic),
          minimumStockAtomic: knowsMinimumStock
            ? variant.minimumStockAtomic == null
              ? null
              : Number(variant.minimumStockAtomic)
            : undefined,
          recipeComponents: recipe.map((c) => ({
            inventoryItemId: c.inventoryItemId,
            quantityAtomic: Number(c.quantityAtomic),
          })),
          suppliers: suppliers.map(
            (row) =>
              new ProductoProveedorPrecio(
                row.supplierId,
                Number(row.quotedPriceMinor),
                Number(row.quotedAtMs),
              ),
          ),
          sortOrder: variant.sortOrder,
        });
      }
      const current = new ProductoCreadoPayload(
        existingProduct.name,
        existingProduct.categoryId,
        payload.saleConfiguration,
        oldValues.map((v) => ({
          ...v,
          suppliers: known || hasStoredSuppliers ? v.suppliers : null,
        })),
        null,
        [],
        [
          ...new Set(
            oldValues.flatMap((v) =>
              (v.suppliers ?? []).map((s) => s.supplierId),
            ),
          ),
        ].map((id) => new ProductoProveedorDependencia(id)),
      );
      if (!ProductoActualizadoPayload.sameEditingBase(current, update.before))
        return this.saveRejectedEvent(
          manager,
          event,
          'El estado anterior no coincide con la base del producto.',
        );
    }
    if (
      !update &&
      existingProduct &&
      existingProduct.createdEventId !== event.event_id
    ) {
      return this.saveConflict(
        manager,
        event,
        payload,
        `Ya existe un artículo con id ${event.aggregate_id}.`,
        'aggregate_id_conflict',
        'product',
        event.aggregate_id,
        existingProduct.createdEventId,
      );
    }

    if (!update && !existingProduct) {
      const previousCreation = await manager.findOne(EventEntity, {
        where: {
          aggregateType: 'product',
          aggregateId: event.aggregate_id,
          eventType: ProductoCreadoPayload.eventType,
          syncStatus: EventSyncStatus.SYNCED,
        },
      });
      if (previousCreation)
        return this.saveConflict(
          manager,
          event,
          payload,
          'El identificador pertenece a un artículo eliminado.',
          'aggregate_id_conflict',
          'product',
          event.aggregate_id,
          previousCreation.eventId,
        );
    }

    const nextVariants = update?.deleteProduct ? [] : payload.variants;
    const existingVariants: ProductVariantEntity[] = [];
    for (const variant of nextVariants) {
      const existingVariant = await manager.findOne(ProductVariantEntity, {
        where: { id: variant.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        variant.targetStockAtomic != null &&
        variant.inventoryItemId == null &&
        String(variant.targetStockAtomic) !== existingVariant?.targetStockAtomic
      ) {
        return this.saveRejectedEvent(
          manager,
          event,
          'Cambiar el objetivo requiere seguimiento directo.',
        );
      }
      if (variant.currentSupplierId != null) {
        const selected = await manager.findOneBy(SupplierEntity, {
          id: variant.currentSupplierId,
        });
        if (
          !selected ||
          (!selected.active &&
            existingVariant?.currentSupplierId !== variant.currentSupplierId)
        )
          return this.saveRejectedEvent(
            manager,
            event,
            'El proveedor actual no está disponible.',
          );
        const hasPair =
          variant.suppliers == null
            ? await manager.existsBy(VariantSupplierEntity, {
                variantId: variant.id,
                supplierId: variant.currentSupplierId,
              })
            : variant.suppliers.some(
                (s) => s.supplierId === variant.currentSupplierId,
              );
        if (!hasPair)
          return this.saveRejectedEvent(
            manager,
            event,
            'El proveedor actual requiere una relación cotizada.',
          );
      }
      if (
        existingVariant &&
        ((!update && existingVariant.createdEventId !== event.event_id) ||
          (update &&
            (!existingVariant.active ||
              existingVariant.productId !== event.aggregate_id)))
      ) {
        return this.saveConflict(
          manager,
          event,
          payload,
          `Ya existe una variante con id ${variant.id}.`,
          'variant_id_conflict',
          'product_variant',
          variant.id,
          existingVariant.createdEventId,
        );
      }
      if (!existingVariant) {
        const historicalRefs = await manager.find(EventRefEntity, {
          where: {
            refType: 'product_variant',
            refId: variant.id,
            relationship: 'affects',
          },
        });
        for (const ref of historicalRefs) {
          const historicalEvent = await manager.findOneBy(EventEntity, {
            eventId: ref.eventId,
          });
          if (historicalEvent?.syncStatus === EventSyncStatus.SYNCED) {
            return this.saveConflict(
              manager,
              event,
              payload,
              'El identificador pertenece a una variante eliminada.',
              'variant_id_conflict',
              'product_variant',
              variant.id,
              historicalEvent.eventId,
            );
          }
        }
      }
      if (variant.inventoryItemId) {
        const existingByInventory = await manager.findOne(
          ProductVariantEntity,
          {
            where: { inventoryItemId: variant.inventoryItemId },
            lock: { mode: 'pessimistic_write' },
          },
        );
        if (
          existingByInventory &&
          existingByInventory.id !== variant.id &&
          existingByInventory.createdEventId !== event.event_id
        ) {
          return this.saveConflict(
            manager,
            event,
            payload,
            `El recurso ${variant.inventoryItemId} ya pertenece a otra variante.`,
            'variant_inventory_item_conflict',
            'inventory_item',
            variant.inventoryItemId,
            existingByInventory.createdEventId,
          );
        }
      }
      if (existingVariant) existingVariants.push(existingVariant);
    }

    if (
      existingProduct?.createdEventId === event.event_id &&
      existingVariants.length === payload.variants.length
    ) {
      const existingEvent = await manager.findOneBy(EventEntity, {
        eventId: event.event_id,
      });
      if (existingEvent) return this.toResult(existingEvent, 'accepted');
    }

    if (!update?.deleteProduct && payload.categoryId) {
      const category = await manager.findOne(CategoryEntity, {
        where: { id: payload.categoryId },
        lock: { mode: 'pessimistic_read' },
      });
      if (!category) {
        return this.saveConflict(
          manager,
          event,
          payload,
          `No existe la categoría ${payload.categoryId}.`,
          'missing_dependency',
          'category',
          payload.categoryId,
          null,
        );
      }
      const dependency = payload.categoryDependency;
      const dependencyIssue =
        dependency?.dependsOnEventId === null || dependency === null
          ? null
          : await this.validateCategoryDependency(manager, dependency);
      if (dependencyIssue?.kind === 'conflict') {
        return this.saveConflict(
          manager,
          event,
          payload,
          dependencyIssue.reason,
          'dependency_failed',
          'category',
          category.id,
          category.lastEventId ?? category.createdEventId,
        );
      }
      if (dependencyIssue) {
        return this.saveRejectedEvent(manager, event, dependencyIssue.reason);
      }
    }

    let saleUnit: UnitEntity | null = null;
    if (
      !update?.deleteProduct &&
      payload.saleConfiguration.mode === SaleMode.MEASURED
    ) {
      saleUnit = await manager.findOne(UnitEntity, {
        where: { unitId: payload.saleConfiguration.saleUnitId },
        lock: { mode: 'pessimistic_read' },
      });
      const unitError = this.validateMeasuredUnit(payload, saleUnit);
      if (unitError) {
        return this.saveRejectedEvent(manager, event, unitError);
      }
    }

    const resourceIds = new Set(
      update?.deleteProduct
        ? []
        : payload.inventoryDependencies.map((dependency) => dependency.refId),
    );
    const inventoryItems = new Map<string, InventoryItemEntity>();
    for (const inventoryItemId of [...resourceIds].sort()) {
      const item = await manager.findOne(InventoryItemEntity, {
        where: { id: inventoryItemId },
        lock: { mode: 'pessimistic_read' },
      });
      if (!item || !item.active) {
        return this.saveConflict(
          manager,
          event,
          payload,
          `No existe el recurso de inventario activo ${inventoryItemId}.`,
          'missing_dependency',
          'inventory_item',
          inventoryItemId,
          item?.lastEventId ?? item?.createdEventId ?? null,
        );
      }
      inventoryItems.set(inventoryItemId, item);
      const dependency = payload.inventoryDependencies.find(
        (candidate) => candidate.refId === inventoryItemId,
      )!;
      if (dependency.dependsOnEventId) {
        const issue = await this.validateInventoryDependency(
          manager,
          dependency,
        );
        if (issue?.kind === 'conflict') {
          return this.saveConflict(
            manager,
            event,
            payload,
            issue.reason,
            'dependency_failed',
            'inventory_item',
            item.id,
            item.lastEventId ?? item.createdEventId,
          );
        }
        if (issue) {
          return this.saveRejectedEvent(manager, event, issue.reason);
        }
      }
      const inventoryUnit = await manager.findOne(UnitEntity, {
        where: { unitId: item.defaultUnitId },
        lock: { mode: 'pessimistic_read' },
      });
      if (!inventoryUnit || !inventoryUnit.active) {
        return this.saveRejectedEvent(
          manager,
          event,
          'La unidad del recurso de inventario no existe o está inactiva.',
        );
      }
    }

    for (const variant of nextVariants) {
      if (!variant.inventoryItemId) continue;
      const item = inventoryItems.get(variant.inventoryItemId)!;
      const originError = this.validateOriginCoherence(variant.id, item);
      if (originError) {
        return this.saveRejectedEvent(manager, event, originError);
      }
      const inventoryUnit = await manager.findOne(UnitEntity, {
        where: { unitId: item.defaultUnitId },
        lock: { mode: 'pessimistic_read' },
      });
      const trackingError = this.validateInventoryTrackingUnit(
        payload,
        inventoryUnit,
        saleUnit,
      );
      if (trackingError) {
        return this.saveRejectedEvent(manager, event, trackingError);
      }
    }

    for (const dependency of update?.deleteProduct
      ? []
      : payload.supplierDependencies) {
      const supplier = await manager.findOne(SupplierEntity, {
        where: { id: dependency.refId },
        lock: { mode: 'pessimistic_read' },
      });
      if (!supplier || !supplier.active)
        return this.saveConflict(
          manager,
          event,
          payload,
          `No existe el proveedor ${dependency.refId}.`,
          'missing_dependency',
          'supplier',
          dependency.refId,
          supplier?.lastEventId ?? null,
        );
      if (dependency.dependsOnEventId) {
        const creation = await manager.findOneBy(EventEntity, {
          eventId: dependency.dependsOnEventId,
        });
        if (!creation || creation.syncStatus !== EventSyncStatus.SYNCED)
          return this.saveConflict(
            manager,
            event,
            payload,
            'El alta del proveedor no fue aceptada por el servidor.',
            'dependency_failed',
            'supplier',
            dependency.refId,
            supplier.createdEventId,
          );
        if (
          creation.eventType !== ProveedorCreadoPayload.eventType ||
          creation.aggregateType !== 'supplier' ||
          creation.aggregateId !== supplier.id ||
          creation.eventId !== supplier.createdEventId
        )
          return this.saveRejectedEvent(
            manager,
            event,
            'La dependencia no corresponde al alta aceptada del proveedor.',
          );
      }
    }

    const barcodeError = await validateBarcodeAssignments(
      manager,
      payload,
      event.device_id,
    );
    if (barcodeError)
      return this.saveRejectedEvent(manager, event, barcodeError);

    const canonicalEvent: PushEventDto = {
      ...event,
      payload: update
        ? update.toJson()
        : payload.toJson({
            includeCategoryDependency: false,
            includeInventoryEventDependencies: false,
          }),
    };
    const savedEvent = await this.saveEvent(
      manager,
      canonicalEvent,
      EventSyncStatus.SYNCED,
    );
    await this.saveEventRefs(
      manager,
      canonicalEvent,
      payload,
      savedEvent.serverSequence,
    );

    if (update && existingProduct) {
      if (update.deleteProduct) {
        // Conservar referencias para ventas offline todavía no recibidas.
        await manager.update(
          ProductVariantEntity,
          { productId: existingProduct.id },
          {
            active: false,
            version: existingProduct.version + 1,
            lastEventId: event.event_id,
            lastServerSequence: savedEvent.serverSequence,
          },
        );
        await manager.update(
          ProductEntity,
          { id: existingProduct.id },
          {
            active: false,
            version: existingProduct.version + 1,
            lastEventId: event.event_id,
            lastServerSequence: savedEvent.serverSequence,
          },
        );
        // La desactivación del producto no es una desvinculación: las variantes
        // conservan su vínculo y su memoria (contrato rev. 1 §4).
        return this.toResult(savedEvent, 'accepted');
      }
      existingProduct.active = true;
      existingProduct.name = payload.name;
      existingProduct.categoryId = payload.categoryId;
      existingProduct.version += 1;
      existingProduct.lastEventId = event.event_id;
      existingProduct.lastServerSequence = savedEvent.serverSequence;
      await manager.save(existingProduct);
      for (const removed of update.removedVariants) {
        // Product lock serializes recipe/link edits. Inspect persisted dependencies,
        // never a deletion mode proposed by the client.
        const row = await manager.findOneOrFail(ProductVariantEntity, {
          where: { id: removed.id },
          lock: { mode: 'pessimistic_write' },
        });
        await manager.update(
          ProductVariantEntity,
          { id: row.id },
          {
            active: false,
            version: existingProduct.version,
            lastEventId: event.event_id,
            lastServerSequence: savedEvent.serverSequence,
          },
        );
      }
      // Free unique name/order/inventory slots before applying swaps, retaining identities.
      const maxOrder = Math.max(...existingVariants.map((v) => v.sortOrder));
      for (let i = 0; i < existingVariants.length; i++) {
        await manager.update(
          ProductVariantEntity,
          { id: existingVariants[i].id },
          {
            name: null,
            nameKey: null,
            inventoryItemId: null,
            sortOrder: maxOrder + i + 1,
          },
        );
        await manager.delete(RecipeComponentEntity, {
          variantId: existingVariants[i].id,
        });
      }
      for (const variant of payload.variants) {
        const previousVariant = existingVariants.find(
          (v) => v.id === variant.id,
        );
        await manager.save(
          manager.create(ProductVariantEntity, {
            ...previousVariant,
            id: variant.id,
            productId: existingProduct.id,
            active: previousVariant?.active ?? true,
            createdEventId: previousVariant?.createdEventId ?? event.event_id,
            name: variant.name,
            nameKey: variant.nameKey,
            barcode: variant.barcode,
            barcodeGeneratedAtMs:
              variant.barcodeGeneratedAtMs == null
                ? null
                : String(variant.barcodeGeneratedAtMs),
            barcodeSource:
              variant.barcodeSource ?? (variant.barcode ? 'unknown' : null),
            salePriceMinor: String(variant.salePriceMinor),
            offerPriceMinor:
              variant.offerPriceMinor == null
                ? null
                : String(variant.offerPriceMinor),
            standardCostMinor:
              variant.standardCostMinor === null
                ? null
                : String(variant.standardCostMinor),
            inventoryItemId: variant.inventoryItemId,
            minimumStockAtomic:
              variant.minimumStockAtomic == null
                ? null
                : String(variant.minimumStockAtomic),
            sortOrder: variant.sortOrder,
            version: existingProduct.version,
            lastEventId: event.event_id,
            lastServerSequence: savedEvent.serverSequence,
          }),
        );
        for (const component of variant.recipeComponents) {
          await manager.save(
            manager.create(RecipeComponentEntity, {
              variantId: variant.id,
              inventoryItemId: component.inventoryItemId,
              quantityAtomic: String(component.quantityAtomic),
            }),
          );
        }
      }
    }

    if (!existingProduct) {
      const product = await manager.save(
        manager.create(ProductEntity, {
          id: event.aggregate_id,
          name: payload.name,
          categoryId: payload.categoryId,
          saleMode: payload.saleConfiguration.mode,
          saleUnitId:
            payload.saleConfiguration.mode === SaleMode.MEASURED
              ? payload.saleConfiguration.saleUnitId
              : null,
          priceReferenceQuantityAtomic:
            payload.saleConfiguration.mode === SaleMode.MEASURED
              ? String(payload.saleConfiguration.priceReferenceQuantityAtomic)
              : null,
          active: true,
          version: 1,
          createdEventId: event.event_id,
          lastEventId: event.event_id,
          lastServerSequence: savedEvent.serverSequence,
        }),
      );
      await manager.save(
        payload.variants.map((variant) =>
          manager.create(ProductVariantEntity, {
            id: variant.id,
            productId: product.id,
            name: variant.name,
            nameKey: variant.nameKey,
            barcode: variant.barcode,
            barcodeGeneratedAtMs:
              variant.barcodeGeneratedAtMs == null
                ? null
                : String(variant.barcodeGeneratedAtMs),
            barcodeSource:
              variant.barcodeSource ?? (variant.barcode ? 'unknown' : null),
            salePriceMinor: String(variant.salePriceMinor),
            offerPriceMinor:
              variant.offerPriceMinor == null
                ? null
                : String(variant.offerPriceMinor),
            standardCostMinor:
              variant.standardCostMinor === null
                ? null
                : String(variant.standardCostMinor),
            inventoryItemId: variant.inventoryItemId,
            minimumStockAtomic:
              variant.minimumStockAtomic == null
                ? null
                : String(variant.minimumStockAtomic),
            sortOrder: variant.sortOrder,
            active: true,
            version: 1,
            createdEventId: event.event_id,
            lastEventId: event.event_id,
            lastServerSequence: savedEvent.serverSequence,
          }),
        ),
      );
      const recipeComponents = payload.variants.flatMap((variant) =>
        variant.recipeComponents.map((component) =>
          manager.create(RecipeComponentEntity, {
            variantId: variant.id,
            inventoryItemId: component.inventoryItemId,
            quantityAtomic: String(component.quantityAtomic),
          }),
        ),
      );
      if (recipeComponents.length !== 0) {
        await manager.save(recipeComponents);
      }
    }

    // Retirada explícita previa permite reemplazar la pareja dentro de la transacción.
    for (const variant of payload.variants) {
      if (variant.currentSupplierId !== undefined)
        await manager.update(
          ProductVariantEntity,
          { id: variant.id },
          { currentSupplierId: null },
        );
    }
    // Solo conjuntos explícitos reemplazan relaciones. La omisión legada nunca retira.
    for (const variant of payload.variants) {
      if (variant.suppliers == null) continue;
      const selected = await manager.findOneByOrFail(ProductVariantEntity, {
        id: variant.id,
      });
      if (
        selected.currentSupplierId !== null &&
        !variant.suppliers.some(
          (s) => s.supplierId === selected.currentSupplierId,
        )
      ) {
        throw new Error('Retire o sustituya primero el proveedor actual');
      }
      if (selected.currentSupplierId !== null) {
        await manager.update(
          ProductVariantEntity,
          { id: variant.id },
          { currentSupplierId: null },
        );
      }
      await manager.delete(VariantSupplierEntity, { variantId: variant.id });
      if (variant.suppliers.length > 0)
        await manager.insert(
          VariantSupplierEntity,
          variant.suppliers.map((supplier) => ({
            variantId: variant.id,
            supplierId: supplier.supplierId,
            quotedPriceMinor: String(supplier.quotedPriceMinor),
            quotedAtMs: String(supplier.quotedAtMs),
          })),
        );
      if (selected.currentSupplierId !== null) {
        await manager.update(
          ProductVariantEntity,
          { id: variant.id },
          { currentSupplierId: selected.currentSupplierId },
        );
      }
    }

    for (const variant of payload.variants) {
      const patch: {
        currentSupplierId?: string | null;
        targetStockAtomic?: string | null;
      } = {};
      if (variant.currentSupplierId !== undefined)
        patch.currentSupplierId = variant.currentSupplierId;
      if (variant.targetStockAtomic !== undefined)
        patch.targetStockAtomic =
          variant.targetStockAtomic == null
            ? null
            : String(variant.targetStockAtomic);
      if (Object.keys(patch).length)
        await manager.update(ProductVariantEntity, { id: variant.id }, patch);
    }
    await this.maintainVariantInventoryMemory(
      manager,
      event,
      payload,
      update,
      existingVariants,
      savedEvent.serverSequence,
    );

    return this.toResult(savedEvent, 'accepted');
  }

  /**
   * Memoria de variante (contrato rev. 1 §5.2), mantenida dentro de la misma
   * transacción y bajo el lock de producto que ya serializa la configuración.
   *
   * Es una proyección derivada: no reserva stock, no habilita consumo y no
   * depende del reloj. Para cada variante se recuerda **el último recurso
   * directo conocido**, tomando el vínculo del estado persistido anterior
   * (`existingVariants`, leído bajo `pessimistic_write`) y no el `before` que
   * propone el cliente: la desvinculación real es la fila persistida.
   *
   * - Vínculo nuevo o recuperado: la memoria apunta al recurso del `after` y se
   *   acredita con este evento.
   * - Vínculo mantenido: la memoria existente se conserva, sin avanzar su
   *   secuencia, para que una edición de nombre, precio o receta no mueva el
   *   recurso recordado.
   * - Desvinculación, incluida la retirada de la variante: se asegura primero
   *   una memoria del vínculo anterior y se conserva. El recurso, su balance y
   *   sus movimientos nunca se borran aquí (contrato rev. 1 §4, `server_sync`).
   *
   * Un eco con base vieja se resuelve antes como conflicto, así que esta
   * escritura nunca retrocede una memoria establecida por una edición posterior.
   */
  private async maintainVariantInventoryMemory(
    manager: EntityManager,
    event: PushEventDto,
    payload: ProductoCreadoPayload,
    update: ProductoActualizadoPayload | null,
    previousVariants: readonly ProductVariantEntity[],
    serverSequence: string,
  ): Promise<void> {
    // Desactivar el producto no desvincula: se conservan vínculo y memoria.
    if (update?.deleteProduct) return;

    const previousLinks = new Map(
      previousVariants.map((variant) => [
        variant.id,
        variant.inventoryItemId ?? null,
      ]),
    );
    const nextLinks = new Map(
      payload.variants.map((variant) => [variant.id, variant.inventoryItemId]),
    );

    for (const variantId of new Set([
      ...previousLinks.keys(),
      ...nextLinks.keys(),
    ])) {
      const remembered =
        nextLinks.get(variantId) ?? previousLinks.get(variantId) ?? null;
      if (remembered === null) continue;
      await this.upsertVariantInventoryMemory(
        manager,
        variantId,
        remembered,
        event.event_id,
        serverSequence,
      );
    }
  }

  /**
   * Escribe la memoria solo cuando corresponde: si la fila ya apunta al mismo
   * recurso se conserva intacta (mismo origen, secuencia y acreditación
   * anterior); si apunta a otro, la reemplaza y la acredita con el evento
   * actual, que es el que deja vigente la configuración.
   */
  private async upsertVariantInventoryMemory(
    manager: EntityManager,
    variantId: string,
    inventoryItemId: string,
    sourceEventId: string,
    sourceServerSequence: string,
  ): Promise<void> {
    const existing = await manager.findOneBy(VariantInventoryMemoryEntity, {
      variantId,
    });
    if (!existing) {
      await manager.save(
        manager.create(VariantInventoryMemoryEntity, {
          variantId,
          inventoryItemId,
          sourceEventId,
          sourceServerSequence,
        }),
      );
      return;
    }
    if (existing.inventoryItemId === inventoryItemId) return;
    await manager.update(
      VariantInventoryMemoryEntity,
      { variantId },
      { inventoryItemId, sourceEventId, sourceServerSequence },
    );
  }

  /**
   * Coherencia de un origen autogenerado con la variante destinataria
   * (contrato rev. 1 §5.1). Solo se comprueba cuando la procedencia existe: un
   * recurso con `origin_variant_id` nulo tiene procedencia desconocida y puede
   * vincularse igual.
   *
   * No se exige que la variante exista antes del recurso: el alta del producto
   * declara la dependencia del recurso y no al revés, así que la referencia no
   * es una FK y el orden causal recurso → producto no se invierte.
   */
  private validateOriginCoherence(
    variantId: string,
    item: InventoryItemEntity,
  ): string | null {
    // `?? null` y no una comparación con `null`: una fila proyectada que no
    // exponga la columna llega con `undefined`, y el contrato trata la ausencia
    // igual que el `null` explícito — procedencia desconocida.
    const originVariantId = item.originVariantId ?? null;
    if (originVariantId === null || originVariantId === variantId) {
      return null;
    }
    return (
      `El recurso ${item.id} fue generado para la variante ` +
      `${originVariantId} y no puede vincularse a ${variantId}.`
    );
  }

  async saveUniqueViolationConflict(
    manager: EntityManager,
    event: PushEventDto,
  ): Promise<PushEventResultDto> {
    let payload: ProductoCreadoPayload;
    let update: ProductoActualizadoPayload | null = null;
    try {
      if (event.event_type === ProductoActualizadoPayload.eventType)
        update = ProductoActualizadoPayload.fromJson(event.payload);
      payload = update?.after ?? ProductoCreadoPayload.fromJson(event.payload);
    } catch (error) {
      return this.saveRejectedEvent(manager, event, this.errorMessage(error));
    }

    if (update)
      return this.saveConflict(
        manager,
        event,
        payload,
        'La actualización viola una restricción única.',
        'product_update_unique_conflict',
        'product',
        event.aggregate_id,
        null,
      );

    const existingProduct = await manager.findOneBy(ProductEntity, {
      id: event.aggregate_id,
    });
    if (existingProduct) {
      return this.saveConflict(
        manager,
        event,
        payload,
        `Ya existe un artículo con id ${event.aggregate_id}.`,
        'aggregate_id_conflict',
        'product',
        event.aggregate_id,
        existingProduct.createdEventId,
      );
    }
    for (const variant of payload.variants) {
      const existingVariant = await manager.findOneBy(ProductVariantEntity, {
        id: variant.id,
      });
      if (existingVariant) {
        return this.saveConflict(
          manager,
          event,
          payload,
          `Ya existe una variante con id ${variant.id}.`,
          'variant_id_conflict',
          'product_variant',
          variant.id,
          existingVariant.createdEventId,
        );
      }
      if (variant.inventoryItemId) {
        const existingByInventory = await manager.findOneBy(
          ProductVariantEntity,
          { inventoryItemId: variant.inventoryItemId },
        );
        if (existingByInventory) {
          return this.saveConflict(
            manager,
            event,
            payload,
            `El recurso ${variant.inventoryItemId} ya pertenece a otra variante.`,
            'variant_inventory_item_conflict',
            'inventory_item',
            variant.inventoryItemId,
            existingByInventory.createdEventId,
          );
        }
      }
    }

    for (const variant of payload.variants) {
      if (variant.nameKey === null) continue;
      const existingByName = await manager.findOne(ProductVariantEntity, {
        where: {
          productId: event.aggregate_id,
          nameKey: variant.nameKey,
        },
      });
      if (existingByName) {
        const refId = productVariantNameRefId(
          event.aggregate_id,
          variant.nameKey,
        );
        return this.saveConflict(
          manager,
          event,
          payload,
          `Ya existe una variante con el nombre ${variant.name}.`,
          'variant_name_conflict',
          'product_variant_name',
          refId,
          existingByName.createdEventId,
        );
      }
    }

    const fallbackVariant = payload.variants[0];
    return this.saveConflict(
      manager,
      event,
      payload,
      'El evento chocó con una restricción única del servidor.',
      'variant_id_conflict',
      'product_variant',
      fallbackVariant.id,
      null,
    );
  }

  private validateCreationEnvelope(event: PushEventDto): string | null {
    if (event.aggregate_type !== ProductoCreadoPayload.aggregateType) {
      return 'producto_creado debe usar aggregate_type product.';
    }
    if (event.base_version !== 1) {
      return 'producto_creado requiere base_version = 1.';
    }
    if (
      event.base_server_sequence !== null &&
      event.base_server_sequence !== undefined
    ) {
      return 'producto_creado requiere base_server_sequence = null.';
    }
    return null;
  }

  private validateMeasuredUnit(
    payload: ProductoCreadoPayload,
    unit: UnitEntity | null,
  ): string | null {
    if (payload.saleConfiguration.mode !== SaleMode.MEASURED) return null;
    if (!unit) return 'No existe la unidad de venta seleccionada.';
    if (!unit.active) return 'La unidad de venta seleccionada no está activa.';
    if (unit.dimension !== 'mass' && unit.dimension !== 'volume') {
      return 'La venta por fracción requiere una unidad de masa o volumen.';
    }
    if (
      Number(unit.atomicFactor) !==
      payload.saleConfiguration.priceReferenceQuantityAtomic
    ) {
      return 'La referencia del precio debe coincidir con atomicFactor.';
    }
    return null;
  }

  private validateInventoryTrackingUnit(
    payload: ProductoCreadoPayload,
    inventoryUnit: UnitEntity | null,
    saleUnit: UnitEntity | null,
  ): string | null {
    if (!inventoryUnit || !inventoryUnit.active) {
      return 'La unidad del recurso de inventario no existe o está inactiva.';
    }
    if (payload.saleConfiguration.mode === SaleMode.UNIT) {
      if (
        inventoryUnit.dimension !== 'count' ||
        Number(inventoryUnit.atomicFactor) !== 1
      ) {
        return 'La venta por unidad requiere seguimiento de inventario en piezas.';
      }
      return null;
    }
    if (!saleUnit || saleUnit.dimension !== inventoryUnit.dimension) {
      return 'La unidad de inventario debe tener la misma dimensión que la venta.';
    }
    return null;
  }

  private validateEventIdentity(event: PushEventDto): string | null {
    if (!this.isUuidV4(event.event_id)) {
      return 'event_id de producto_creado debe ser un UUID v4.';
    }
    if (!this.isUuidV4(event.aggregate_id)) {
      return 'aggregate_id de producto_creado debe ser un UUID v4.';
    }
    return null;
  }

  private async validateCategoryDependency(
    manager: EntityManager,
    dependency: ProductoCreadoDependencyValue,
  ): Promise<DependencyIssue | null> {
    const baseEvent = await manager.findOneBy(EventEntity, {
      eventId: dependency.dependsOnEventId!,
    });
    if (!baseEvent) {
      return dependency.allowsMissingEvent
        ? null
        : {
            kind: 'conflict',
            reason:
              'No existe el evento de creación de la categoría seleccionada.',
          };
    }

    if (!dependency.isLegacy) {
      if (
        baseEvent.eventType !== 'categoria_creada' ||
        baseEvent.aggregateType !== 'category' ||
        baseEvent.aggregateId !== dependency.refId
      ) {
        return {
          kind: 'rejected',
          reason:
            'La dependencia no corresponde a la creación de la categoría seleccionada.',
        };
      }
    } else if (
      baseEvent.aggregateType !== 'category' ||
      baseEvent.aggregateId !== dependency.refId
    ) {
      const matchingRef = await manager.findOneBy(EventRefEntity, {
        eventId: baseEvent.eventId,
        refType: 'category',
        refId: dependency.refId,
        relationship: 'affects',
      });
      if (!matchingRef) {
        return {
          kind: 'rejected',
          reason: 'El evento base no afectó a la categoría seleccionada.',
        };
      }
    }
    if (baseEvent.syncStatus !== EventSyncStatus.SYNCED) {
      return {
        kind: 'conflict',
        reason: 'La creación de la categoría no fue aceptada por el servidor.',
      };
    }
    return null;
  }

  private async validateInventoryDependency(
    manager: EntityManager,
    dependency: ProductoCreadoInventoryDependencyValue,
  ): Promise<DependencyIssue | null> {
    const baseEvent = await manager.findOneBy(EventEntity, {
      eventId: dependency.dependsOnEventId!,
    });
    if (!baseEvent) {
      return {
        kind: 'conflict',
        reason:
          'No existe el evento de creación del recurso de inventario seleccionado.',
      };
    }
    if (
      baseEvent.eventType !== 'recurso_inventario_creado' ||
      baseEvent.aggregateType !== 'inventory_item' ||
      baseEvent.aggregateId !== dependency.refId
    ) {
      return {
        kind: 'rejected',
        reason:
          'La dependencia no corresponde a la creación del recurso de inventario seleccionado.',
      };
    }
    if (baseEvent.syncStatus !== EventSyncStatus.SYNCED) {
      return {
        kind: 'conflict',
        reason: 'La creación del recurso de inventario no fue aceptada.',
      };
    }
    return null;
  }

  private async saveRejectedEvent(
    manager: EntityManager,
    event: PushEventDto,
    reason: string,
  ): Promise<PushEventResultDto> {
    const saved = await this.saveEvent(
      manager,
      event,
      EventSyncStatus.REJECTED,
      reason,
    );
    return this.toResult(saved, 'rejected', reason);
  }

  private async saveConflict(
    manager: EntityManager,
    event: PushEventDto,
    payload: ProductoCreadoPayload,
    reason: string,
    conflictType: string,
    refType: string,
    refId: string,
    defaultWinnerEventId: string | null,
  ): Promise<PushEventResultDto> {
    const barcodeError = await validateBarcodeAssignments(
      manager,
      payload,
      event.device_id,
    );
    if (barcodeError)
      return this.saveRejectedEvent(manager, event, barcodeError);

    const canonicalEvent: PushEventDto = {
      ...event,
      payload:
        event.event_type === ProductoActualizadoPayload.eventType
          ? ProductoActualizadoPayload.fromJson(event.payload).toJson()
          : payload.toJson(),
    };
    const saved = await this.saveEvent(
      manager,
      canonicalEvent,
      EventSyncStatus.CONFLICT,
      reason,
    );
    await this.saveEventRefs(
      manager,
      canonicalEvent,
      payload,
      saved.serverSequence,
    );
    const conflict = await this.syncConflictService.recordConflict(manager, {
      conflictType,
      refType,
      refId,
      reason,
      losingEvent: saved,
      defaultWinnerEventId,
    });
    return this.toResult(saved, 'conflict', reason, conflict.conflictId);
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
        baseServerSequence:
          event.base_server_sequence === null ||
          event.base_server_sequence === undefined
            ? null
            : String(event.base_server_sequence),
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
    payload: ProductoCreadoPayload,
    serverSequence: string,
  ): Promise<void> {
    const update =
      event.event_type === ProductoActualizadoPayload.eventType
        ? ProductoActualizadoPayload.fromJson(event.payload)
        : null;
    const persistedVariantsToDelete = update?.deleteProduct
      ? await manager.find(ProductVariantEntity, {
          where: { productId: event.aggregate_id },
        })
      : [];
    const supplierStates = update
      ? [update.before, ...(update.deleteProduct ? [] : [update.after])]
      : [payload];
    const supplierRefs = supplierStates.flatMap((state) =>
      state.variants.flatMap((variant) =>
        variant.suppliers == null
          ? []
          : [
              {
                refType: 'variant_suppliers',
                refId: variant.id,
                relationship: 'affects',
              },
              ...variant.suppliers.map((supplier) => ({
                refType: 'supplier',
                refId: supplier.supplierId,
                relationship: 'uses',
              })),
            ],
      ),
    );
    // El borrado lógico incluye también variantes históricas ya inactivas.
    if (update?.deleteProduct && update.before.knowsSuppliers) {
      for (const variant of persistedVariantsToDelete) {
        supplierRefs.push({
          refType: 'variant_suppliers',
          refId: variant.id,
          relationship: 'affects',
        });
        const rows = await manager.find(VariantSupplierEntity, {
          where: { variantId: variant.id },
        });
        supplierRefs.push(
          ...rows.map((row) => ({
            refType: 'supplier',
            refId: row.supplierId,
            relationship: 'uses',
          })),
        );
      }
    }
    const rawValues = [
      ...supplierRefs,
      ...[
        ...(update?.removedVariants ?? []),
        ...persistedVariantsToDelete,
      ].flatMap((v) => [
        { refType: 'product_variant', refId: v.id, relationship: 'affects' },
        { refType: 'recipe', refId: v.id, relationship: 'affects' },
      ]),
      {
        refType: 'product',
        refId: event.aggregate_id,
        relationship: 'affects',
      },
      ...(update?.deleteProduct ? [] : payload.variants).flatMap((variant) => [
        {
          refType: 'product_variant',
          refId: variant.id,
          relationship: 'affects',
        },
        ...(variant.nameKey === null
          ? []
          : [
              {
                refType: 'product_variant_name',
                refId: productVariantNameRefId(
                  event.aggregate_id,
                  variant.nameKey,
                ),
                relationship: 'requires_unique',
              },
            ]),
        ...(variant.recipeComponents.length === 0 &&
        event.event_type !== ProductoActualizadoPayload.eventType
          ? []
          : [
              {
                refType: 'recipe',
                refId: variant.id,
                relationship: 'affects',
              },
            ]),
      ]),
      ...(update?.deleteProduct ? [] : payload.inventoryDependencies).map(
        (dependency) => ({
          refType: 'inventory_item',
          refId: dependency.refId,
          relationship: 'uses',
        }),
      ),
      ...(!update?.deleteProduct && payload.categoryId
        ? [
            {
              refType: 'category',
              refId: payload.categoryId,
              relationship: 'uses',
            },
          ]
        : []),
      ...(!update?.deleteProduct &&
      payload.saleConfiguration.mode === SaleMode.MEASURED
        ? [
            {
              refType: 'unit',
              refId: payload.saleConfiguration.saleUnitId,
              relationship: 'uses',
            },
          ]
        : []),
    ];
    const values = [
      ...new Map(
        rawValues.map((value) => [
          `${value.refType}\u0000${value.refId}\u0000${value.relationship}`,
          value,
        ]),
      ).values(),
    ];
    await manager.save(
      values.map((value) =>
        manager.create(EventRefEntity, {
          eventRefId: randomUUID(),
          eventId: event.event_id,
          ...value,
          serverSequence,
          source: 'server',
        }),
      ),
    );
  }

  private toResult(
    event: EventEntity,
    status: PushEventResultDto['status'],
    reason?: string,
    conflictId?: string,
  ): PushEventResultDto {
    return {
      event_id: event.eventId,
      status,
      server_sequence: Number(event.serverSequence),
      created_at_server: event.createdAtServer.toISOString(),
      ...(reason ? { reason } : {}),
      ...(conflictId ? { conflict_id: conflictId } : {}),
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

  private errorMessage(error: unknown): string {
    return error instanceof Error
      ? error.message
      : 'payload de producto_creado inválido.';
  }

  private isUuidV4(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    );
  }
}
