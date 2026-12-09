import { parseSaleAdjustmentPayload } from './payloads/sale-adjustment-data';
import { EntityManager } from 'typeorm';
import { EventEntity } from '../entities/event.entity';
import { SaleEntity } from '../entities/sale.entity';
import { CustomerCardAssignmentEntity } from '../entities/customer-card-assignment.entity';
import { LoyaltyMovementEntity } from '../entities/loyalty-movement.entity';
import { SaleAdjustmentEntity } from '../entities/sale-adjustment.entity';
import {
  VentaConfirmadaPayload,
  lineTotal,
} from './payloads/venta-confirmada.payload';
import { LoyaltyProgramSavedPayload } from './payloads/loyalty-program-saved.payload';
import { EventSyncStatus } from '../enums/event-sync-status.enum';
/** Rebuilds only documented points. Historical sales without a snapshot earn none. */
export class CustomerLoyaltyProjector {
  static async isInstalled(m: EntityManager): Promise<boolean> {
    const rows = await m.query<{ table_name: string; column_name: string }[]>(
      "SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name IN ('customer_card_assignments','loyalty_movements')",
    );
    const expected = {
      customer_card_assignments: [
        'id',
        'card_id',
        'cliente_id',
        'created_event_id',
        'last_event_id',
        'last_server_sequence',
        'version',
        'active',
      ],
      loyalty_movements: [
        'id',
        'sale_id',
        'cliente_id',
        'kind',
        'points_atoms',
        'state',
        'partial_cost',
        'occurred_at_ms',
        'created_event_id',
        'last_event_id',
        'last_server_sequence',
        'version',
        'active',
      ],
    };
    if (
      !Object.entries(expected).every(([t, cols]) =>
        cols.every((c) =>
          rows.some((r) => r.table_name === t && r.column_name === c),
        ),
      )
    )
      return false;
    const cs = await m.query<{ t: string; k: string; d: string }[]>(
      "SELECT c.relname t,x.contype k,pg_get_constraintdef(x.oid) d FROM pg_constraint x JOIN pg_class c ON c.oid=x.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=current_schema() AND c.relname IN ('customer_card_assignments','loyalty_movements')",
    );
    return (
      ['customer_card_assignments', 'loyalty_movements'].every(
        (t) =>
          cs.some((c) => c.t === t && c.k === 'p') &&
          cs.filter((c) => c.t === t && c.k === 'f').length >= 2,
      ) &&
      cs.some(
        (c) =>
          c.t === 'customer_card_assignments' &&
          c.k === 'u' &&
          c.d === 'UNIQUE (card_id)',
      )
    );
  }
  static cost(cost: number, quantity: number, reference: number): bigint {
    return (
      (BigInt(cost) * BigInt(quantity) * 2n + BigInt(reference)) /
      (BigInt(reference) * 2n)
    );
  }
  static points(margin: bigint, rate: number): bigint {
    return margin < 0n ? 0n : margin * BigInt(rate);
  }
  async rebuild(m: EntityManager): Promise<void> {
    if (!(await CustomerLoyaltyProjector.isInstalled(m))) return;
    const sales = await m.find(SaleEntity, { where: { status: 'confirmada' } });
    const assignments = new Map(
      (await m.find(CustomerCardAssignmentEntity)).map((a) => [a.cardId, a]),
    );
    const adjustments = await m.find(SaleAdjustmentEntity, {
      order: { revision: 'ASC' },
    });
    const existing = new Map(
      (await m.find(LoyaltyMovementEntity)).map((a) => [a.id, a]),
    );
    const keep = new Set<string>();
    for (const sale of sales) {
      const e = await m.findOneBy(EventEntity, {
        eventId: sale.createdEventId!,
      });
      if (!e || e.syncStatus !== EventSyncStatus.SYNCED) continue;
      const p = VentaConfirmadaPayload.fromJson(e.payload),
        loyalty = p.loyalty;
      if (!loyalty || !p.clienteId) continue;
      let state = 'available';
      const program = await m.findOneBy(EventEntity, {
        eventId: loyalty.programEventId,
      });
      if (
        !program ||
        program.syncStatus !== EventSyncStatus.SYNCED ||
        program.eventType !== LoyaltyProgramSavedPayload.eventType ||
        !LoyaltyProgramSavedPayload.same(
          LoyaltyProgramSavedPayload.fromJson(program.payload).after,
          loyalty.program,
        )
      )
        state = 'program_conflict';
      else if (
        loyalty.cardId &&
        (assignments.get(loyalty.cardId)?.clienteId !== p.clienteId ||
          assignments.get(loyalty.cardId)?.createdEventId !==
            loyalty.assignmentEventId)
      )
        state = 'card_conflict';
      else if (p.paymentMethod === 'credit') {
        const [credit] = await m.query<{ pending: string }[]>(
          `SELECT (c.amount_minor-
          COALESCE((SELECT SUM(r.amount_minor) FROM sale_credit_reductions r WHERE r.credit_id=c.id),0)-
          COALESCE((SELECT SUM(a.amount_minor) FROM credit_allocations a WHERE a.credit_id=c.id),0)-
          COALESCE((SELECT SUM(a.amount_minor) FROM sale_reconciliation_credit_allocations a WHERE a.target_id=c.id),0))::text pending
          FROM credit_sales c WHERE c.sale_id=$1`,
          [sale.id],
        );
        if (!credit || BigInt(credit.pending) > 0n) state = 'credit_pending';
      }
      const costs = new Map<string, bigint>(),
        quantities = new Map<string, number>();
      let margin = 0n,
        partial = false;
      for (const l of p.lines) {
        const s = l.snapshot,
          q = s.quantity ?? s.measured_quantity_atomic!;
        quantities.set(l.sale_item_id, q);
        if (s.standard_cost_minor_snapshot == null) {
          partial = true;
          continue;
        }
        const cost = CustomerLoyaltyProjector.cost(
          s.standard_cost_minor_snapshot,
          q,
          s.quantity == null ? s.price_reference_quantity_atomic_snapshot! : 1,
        );
        costs.set(l.sale_item_id, cost);
        margin += BigInt(lineTotal(s)) - cost;
      }
      const initial = CustomerLoyaltyProjector.points(
        margin,
        loyalty.program.rate_micros,
      );
      const save = async (
        id: string,
        kind: string,
        atoms: bigint,
        at: string,
        sequence: string | null,
      ) => {
        keep.add(id);
        const old = existing.get(id);
        if (
          old &&
          old.pointsAtoms === String(atoms) &&
          old.state === state &&
          old.partialCost === partial &&
          old.lastServerSequence === sequence
        )
          return;
        await m.save(LoyaltyMovementEntity, {
          id,
          saleId: sale.id,
          clienteId: p.clienteId!,
          kind,
          pointsAtoms: String(atoms),
          state,
          partialCost: partial,
          occurredAtMs: at,
          active: true,
          version: 1,
          createdEventId: id,
          lastEventId: id,
          lastServerSequence: sequence,
        });
      };
      await save(
        e.eventId,
        'earn',
        initial,
        String(e.createdAtLocal.getTime()),
        e.serverSequence,
      );
      let previous = initial;
      const returned = new Map<string, number>(),
        refunded = new Map<string, number>();
      for (const a of adjustments.filter((a) => a.saleId === sale.id)) {
        const adjustmentEvent = await m.findOneByOrFail(EventEntity, {
          eventId: a.eventId,
        });
        const lines = parseSaleAdjustmentPayload(adjustmentEvent.payload).lines;
        for (const l of lines) {
          returned.set(
            l.sale_item_id,
            (returned.get(l.sale_item_id) ?? 0) + l.quantity_atomic,
          );
          refunded.set(
            l.sale_item_id,
            (refunded.get(l.sale_item_id) ?? 0) + l.amount_minor,
          );
        }
        let remaining = 0n;
        for (const l of p.lines.filter((l) => costs.has(l.sale_item_id))) {
          const id = l.sale_item_id,
            q = quantities.get(id)!,
            rq = returned.get(id) ?? 0;
          if (rq > q) throw new Error('Devolución excesiva en puntos.');
          const cost = costs.get(id)!;
          remaining +=
            BigInt(lineTotal(l.snapshot) - (refunded.get(id) ?? 0)) -
            cost +
            (cost * BigInt(rq)) / BigInt(q);
        }
        let next = CustomerLoyaltyProjector.points(
          remaining,
          loyalty.program.rate_micros,
        );
        if (next > previous) next = previous;
        await save(
          a.eventId,
          'reverse',
          next - previous,
          a.occurredAtMs,
          a.lastServerSequence,
        );
        previous = next;
      }
    }
    for (const id of existing.keys())
      if (!keep.has(id)) await m.delete(LoyaltyMovementEntity, { id });
  }
}
