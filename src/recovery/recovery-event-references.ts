import { CustomerCardAssignedPayload } from '../sync/payloads/customer-card-assigned.payload';
import { LoyaltyPointsRedeemedPayload } from '../sync/payloads/loyalty-points-redeemed.payload';
import { LoyaltyProgramSavedPayload } from '../sync/payloads/loyalty-program-saved.payload';
import { CustomerCardBatchIssuedPayload } from '../sync/payloads/customer-card-batch-issued.payload';
import { SupplierOrderLayoutSavedPayload } from '../sync/payloads/supplier-order-layout-saved.payload';
import { CajaCompartidaActualizadaPayload } from '../sync/payloads/caja-compartida-actualizada.payload';
import { SupplierReceiptConfirmedPayload } from '../sync/payloads/supplier-receipt-confirmed-payload';
import { SupplierOrderDraftSavedPayload } from '../sync/payloads/supplier-order-draft-saved-payload';
import { VentaConfirmadaPayload } from '../sync/payloads/venta-confirmada.payload';
import { VentaAnuladaPayload } from '../sync/payloads/venta-anulada.payload';
import { DevolucionVentaRegistradaPayload } from '../sync/payloads/devolucion-venta-registrada.payload';
import { SaleAdjustmentRules } from '../sync/payloads/sale-adjustment-rules';
import { parseSaleAdjustmentPayload } from '../sync/payloads/sale-adjustment-data';
import { OperacionVentaConciliadaPayload } from '../sync/payloads/operacion-venta-conciliada.payload';
import { CajaAbiertaPayload } from '../sync/payloads/caja-abierta.payload';
import { CashOperationPayload } from '../sync/payloads/cash-operation.payload';
import { EntityManager } from 'typeorm';
import {
  ProductoCreadoPayload,
  productVariantNameRefId,
} from '../sync/payloads/producto-creado.payload';
import { ProductoActualizadoPayload } from '../sync/payloads/producto-actualizado.payload';
import {
  CategoriaEventContract,
  CATEGORIA_MOVIDA,
} from '../sync/payloads/categoria-event-contract';
import { CategoriaEliminadaPayload } from '../sync/payloads/categoria-eliminada.payload';
import { AbonoClienteRegistradoPayload } from '../sync/payloads/abono-cliente-registrado.payload';
import { MovimientoFinancieroRegistradoPayload } from '../sync/payloads/movimiento-financiero-registrado.payload';
import { SaldoCuentaInicialDeclaradoPayload } from '../sync/payloads/saldo-cuenta-inicial-declarado.payload';
import { createHash } from 'node:crypto';
import { canonical } from './recovery-contract';
import { RecursoInventarioCreadoPayload } from '../sync/payloads/recurso-inventario-creado.payload';
import { MovimientoInventarioRegistradoPayload } from '../sync/payloads/movimiento-inventario-registrado.payload';

/** Semantic set shared by validation and publication; never executes an event. */
export function recoveryEventReferences(
  e: any,
  context: {
    supplierOrderRefs?: any[];
    deletedVariants?: any[];
    originalSale?: VentaConfirmadaPayload;
  } = {},
) {
  const orderRefs = context.supplierOrderRefs ?? [];
  const deletedVariants = context.deletedVariants ?? [];
  const refs = [
    {
      ref_type: e.aggregate_type,
      ref_id: e.aggregate_id,
      relationship: 'affects',
    },
  ];
  if (e.event_type === CustomerCardAssignedPayload.eventType) {
    const p = CustomerCardAssignedPayload.fromJson(e.payload);
    refs.push(
      { ref_type: 'customer_card', ref_id: p.cardId, relationship: 'uses' },
      { ref_type: 'cliente', ref_id: p.clienteId, relationship: 'uses' },
    );
  }
  if (e.event_type === LoyaltyPointsRedeemedPayload.eventType) {
    const p = LoyaltyPointsRedeemedPayload.fromJson(e.payload);
    refs.push(
      { ref_type: 'cliente', ref_id: p.clienteId, relationship: 'uses' },
      {
        ref_type: LoyaltyProgramSavedPayload.aggregateType,
        ref_id: LoyaltyProgramSavedPayload.programId,
        relationship: 'uses',
      },
    );
  }
  if (e.event_type === CustomerCardBatchIssuedPayload.eventType) {
    const p = CustomerCardBatchIssuedPayload.fromJson(e.payload);
    for (const c of p.cards)
      refs.push(
        { ref_type: 'customer_card', ref_id: c.id, relationship: 'affects' },
        {
          ref_type: 'customer_card_code',
          ref_id: c.code,
          relationship: 'requires_unique',
        },
      );
  }
  if (e.event_type === SupplierOrderLayoutSavedPayload.eventType) {
    const p = SupplierOrderLayoutSavedPayload.fromJson(e.payload);
    refs.push(
      { ref_type: 'supplier', ref_id: p.supplierId, relationship: 'uses' },
      ...p.after.map((id) => ({
        ref_type: 'product_variant',
        ref_id: id,
        relationship: 'uses',
      })),
    );
  }
  if (e.event_type === RecursoInventarioCreadoPayload.eventType) {
    const p = RecursoInventarioCreadoPayload.fromJson(e.payload);
    refs.push({
      ref_type: 'unit',
      ref_id: p.defaultUnitId,
      relationship: 'uses',
    });
    if (p.initialMovement)
      refs.push({
        ref_type: 'inventory_movement',
        ref_id: p.initialMovement.movementId,
        relationship: 'affects',
      });
  }
  if (e.event_type === MovimientoInventarioRegistradoPayload.eventType) {
    const p = MovimientoInventarioRegistradoPayload.fromJson(e.payload);
    refs.push({
      ref_type: 'inventory_movement',
      ref_id: p.movement.movementId,
      relationship: 'affects',
    });
  }
  if (e.event_type === AbonoClienteRegistradoPayload.eventType) {
    const p = AbonoClienteRegistradoPayload.fromJson(e.payload);
    refs.push(
      {
        ref_type: 'customer_account',
        ref_id: p.clienteId,
        relationship: 'affects',
      },
      { ref_type: 'cliente', ref_id: p.clienteId, relationship: 'uses' },
    );
  }
  if (e.event_type === MovimientoFinancieroRegistradoPayload.eventType) {
    const p = MovimientoFinancieroRegistradoPayload.fromJson(e.payload);
    refs.push({
      ref_type: 'financial_category',
      ref_id: p.categoryId,
      relationship: 'uses',
    });
  }
  if (e.event_type === SaldoCuentaInicialDeclaradoPayload.eventType)
    refs.push({
      ref_type: SaldoCuentaInicialDeclaradoPayload.slotRefType,
      ref_id: SaldoCuentaInicialDeclaradoPayload.slotRefId,
      relationship: 'requires_unique',
    });
  if (
    e.event_type === 'espacio_creado' &&
    typeof e.payload.identificacion === 'string' &&
    e.payload.identificacion.trim()
  )
    refs.push({
      ref_type: 'espacio_identificacion',
      ref_id: e.payload.identificacion.trim(),
      relationship: 'requires_unique',
    });
  if (e.event_type === CATEGORIA_MOVIDA) {
    const p = CategoriaEventContract.parseCategoriaMovidaPayload(e.payload);
    if (!('error' in p))
      refs.push({
        ref_type: 'category',
        ref_id: p.displacedCategoryId,
        relationship: 'affects',
      });
  }
  if (e.event_type === CategoriaEliminadaPayload.eventType) {
    const p = CategoriaEliminadaPayload.fromJson(e.payload);
    for (const x of p.shiftedCategories)
      refs.push({
        ref_type: 'category',
        ref_id: x.categoryId,
        relationship: 'affects',
      });
    for (const x of p.linkedProducts)
      refs.push({
        ref_type: 'product',
        ref_id: x.productId,
        relationship: 'affects',
      });
    if (p.productResolution.type === 'move')
      refs.push({
        ref_type: 'category',
        ref_id: p.productResolution.destinationCategory.categoryId,
        relationship: 'uses',
      });
  }
  if (
    [
      ProductoCreadoPayload.eventType,
      ProductoActualizadoPayload.eventType,
    ].includes(e.event_type)
  ) {
    const update =
      e.event_type === ProductoActualizadoPayload.eventType
        ? ProductoActualizadoPayload.fromJson(e.payload)
        : null;
    const p = update?.after ?? ProductoCreadoPayload.fromJson(e.payload);
    const add = (ref_type: string, ref_id: string, relationship = 'affects') =>
      refs.push({ ref_type, ref_id, relationship });
    for (const state of update
      ? [update.before, ...(update.deleteProduct ? [] : [update.after])]
      : [p])
      for (const v of state.variants) {
        if (v.suppliers != null) {
          add('variant_suppliers', v.id);
          for (const supplier of v.suppliers)
            add('supplier', supplier.supplierId, 'uses');
        }
      }
    for (const v of [...(update?.removedVariants ?? []), ...deletedVariants]) {
      add('product_variant', v.id ?? v.variant_id);
      add('recipe', v.id ?? v.variant_id);
    }
    if (update?.deleteProduct && update.before.knowsSuppliers)
      for (const v of deletedVariants) {
        add('variant_suppliers', v.variant_id);
        for (const x of v.suppliers ?? [])
          add('supplier', x.supplier_id, 'uses');
      }
    if (!update?.deleteProduct) {
      for (const v of p.variants) {
        add('product_variant', v.id);
        if (v.nameKey !== null)
          add(
            'product_variant_name',
            productVariantNameRefId(e.aggregate_id, v.nameKey),
            'requires_unique',
          );
        if (v.recipeComponents.length || update) add('recipe', v.id);
      }
      for (const d of p.inventoryDependencies)
        add('inventory_item', d.refId, 'uses');
      if (p.categoryId) add('category', p.categoryId, 'uses');
      if (p.saleConfiguration.mode === 'measured')
        add('unit', p.saleConfiguration.saleUnitId, 'uses');
    }
  }
  const add = (ref_type: string, ref_id: string, relationship = 'affects') =>
    refs.push({ ref_type, ref_id, relationship });
  if (e.event_type === VentaConfirmadaPayload.eventType) {
    const p = VentaConfirmadaPayload.fromJson(e.payload);
    if (p.loyalty)
      refs.push({
        ref_type: 'loyalty_account',
        ref_id: p.clienteId!,
        relationship: 'affects',
      });
    if (p.paymentId) add('payment', p.paymentId);
    if (p.clienteId) add('cliente', p.clienteId, 'uses');
    if (p.paymentMethod === 'credit') {
      add('credit', e.aggregate_id);
      add('customer_account', p.clienteId!);
    }
    for (const l of p.lines) {
      add('sale_item', l.sale_item_id);
      add('product', l.product_id, 'uses');
      add('product_variant', l.snapshot.variant_id, 'uses');
      add('recipe', l.snapshot.variant_id, 'uses');
      if (l.sale_unit_id) add('unit', l.sale_unit_id, 'uses');
      for (const c of l.consumptions) {
        add('inventory_item', c.inventory_item_id, 'uses');
        if (c.movement_id) add('inventory_movement', c.movement_id);
      }
    }
  }
  if (
    [
      VentaAnuladaPayload.eventType,
      DevolucionVentaRegistradaPayload.eventType,
    ].includes(e.event_type)
  ) {
    if (!context.originalSale)
      throw new Error(
        'Historical confirmation is required for adjustment refs',
      );
    refs.push(
      ...SaleAdjustmentRules.refs(
        parseSaleAdjustmentPayload(e.payload),
        context.originalSale,
      ),
    );
  }
  if (e.event_type === OperacionVentaConciliadaPayload.eventType)
    refs.push(...OperacionVentaConciliadaPayload.fromJson(e.payload).refs());
  if (e.event_type === CajaAbiertaPayload.eventType)
    add('cash_device', e.device_id, 'requires_unique');
  if (e.event_type === CajaCompartidaActualizadaPayload.eventType) {
    const sharedEvent = e as {
      payload: Record<string, unknown>;
      aggregate_id: string;
      device_id: string;
    };
    const p = CajaCompartidaActualizadaPayload.fromJson(sharedEvent.payload);
    // CajaCommandService declara ambas relaciones: modifica la sesión y usa
    // su apertura existente. La recuperación conserva esa evidencia local.
    add('cash_session', sharedEvent.aggregate_id, 'uses');
    if (p.action === 'subscribe')
      add('cash_device', sharedEvent.device_id, 'requires_unique');
  }
  if (
    [
      VentaConfirmadaPayload.eventType,
      AbonoClienteRegistradoPayload.eventType,
      MovimientoFinancieroRegistradoPayload.eventType,
      VentaAnuladaPayload.eventType,
      DevolucionVentaRegistradaPayload.eventType,
    ].includes(e.event_type)
  ) {
    const cash = CashOperationPayload.fromEvent(e);
    if (cash) {
      add('cash_session', cash.cash.sessionId, 'uses');
      add('cash_movement', cash.cash.movementId);
    }
  }
  refs.push(...orderRefs);
  return [...new Map(refs.map((r) => [canonical(r), r])).values()].map((r) => ({
    ...r,
    event_ref_id: recoveryReferenceId([
      e.event_id,
      r.ref_type,
      r.ref_id,
      r.relationship,
    ]),
    event_id: e.event_id,
    server_sequence: String(e.server_sequence),
    source: 'server',
  }));
}

export function recoveryReferenceId(values: string[]) {
  const bytes = createHash('sha1')
    .update(Buffer.from('edca57ade7135b349658a340690a788f', 'hex'))
    .update(canonical(values))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 80;
  bytes[8] = (bytes[8] & 63) | 128;
  const h = bytes.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export async function recoveryReferenceContext(m: EntityManager, e: any) {
  const result: {
    supplierOrderRefs?: any[];
    deletedVariants?: any[];
    originalSale?: VentaConfirmadaPayload;
  } = {};
  if (e.aggregate_type === 'supplier_order') {
    const refs: any[] = [];
    const add = (ref_type: string, ref_id: string) =>
      refs.push({ ref_type, ref_id, relationship: 'uses' });
    if (
      [
        'supplier_order_cancelled',
        'supplier_order_closed',
        'supplier_receipt_confirmed',
      ].includes(e.event_type)
    ) {
      const [o] = await m.query(
        'SELECT supplier_id FROM supplier_orders WHERE id=$1',
        [e.aggregate_id],
      );
      if (o) add('supplier', o.supplier_id);
      if (e.event_type === 'supplier_receipt_confirmed') {
        const p = SupplierReceiptConfirmedPayload.fromJson(e.payload);
        refs.push({
          ref_type: 'supplier_receipt',
          ref_id: p.receiptId,
          relationship: 'affects',
        });
        for (const line of p.items) {
          const [l] = await m.query(
            'SELECT l.*,v.product_id FROM supplier_order_items l JOIN product_variants v ON v.variant_id=l.variant_id WHERE l.id=$1 AND l.order_id=$2',
            [line.orderItemId, p.orderId],
          );
          if (l) {
            add('product', l.product_id);
            add('product_variant', l.variant_id);
            add('unit', l.unit_id);
            refs.push({
              ref_type: 'inventory_item',
              ref_id: l.inventory_item_id,
              relationship: 'affects',
            });
          }
          refs.push({
            ref_type: 'inventory_movement',
            ref_id: line.movementId,
            relationship: 'affects',
          });
        }
      }
    } else {
      const p = SupplierOrderDraftSavedPayload.fromJson(e.payload);
      add('supplier', p.supplierId);
      for (const line of p.items) {
        const [v] = await m.query(
          'SELECT product_id FROM product_variants WHERE variant_id=$1',
          [line.variantId],
        );
        if (v) add('product', v.product_id);
        add('product_variant', line.variantId);
        add('inventory_item', line.inventoryItemId);
        add('unit', line.unitId);
      }
    }
    result.supplierOrderRefs = refs;
  }
  if (
    [
      VentaAnuladaPayload.eventType,
      DevolucionVentaRegistradaPayload.eventType,
    ].includes(e.event_type)
  ) {
    const a = parseSaleAdjustmentPayload(e.payload),
      [confirmation] = await m.query(
        'SELECT payload FROM events WHERE event_id=$1',
        [a.confirmation_event_id],
      );
    if (confirmation)
      result.originalSale = VentaConfirmadaPayload.fromJson(
        confirmation.payload,
      );
  }
  if (
    e.event_type === ProductoActualizadoPayload.eventType &&
    ProductoActualizadoPayload.fromJson(e.payload).deleteProduct
  ) {
    const rows = await m.query(
      'SELECT variant_id FROM product_variants WHERE product_id=$1',
      [e.aggregate_id],
    );
    for (const row of rows)
      row.suppliers = await m.query(
        'SELECT supplier_id FROM variant_suppliers WHERE variant_id=$1',
        [row.variant_id],
      );
    result.deletedVariants = rows;
  }
  return result;
}
