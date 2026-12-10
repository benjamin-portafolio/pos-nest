import { CustomerLoyaltyProjector } from '../sync/customer-loyalty.projector';
import { LoyaltyPointsRedeemedPayload } from '../sync/payloads/loyalty-points-redeemed.payload';
import { CustomerCardAssignedPayload } from '../sync/payloads/customer-card-assigned.payload';
import { EntityManager } from 'typeorm';
import { CustomerCardBatchIssuedPayload } from '../sync/payloads/customer-card-batch-issued.payload';
import {
  LoyaltyProgramSavedPayload,
  LoyaltyProgram,
} from '../sync/payloads/loyalty-program-saved.payload';
import {
  recoveryAssert as check,
  recoveryHistory as history,
} from './recovery-business-validation';
import { canonical } from './recovery-contract';
export async function validateRecoveryCustomerCards(m: EntityManager) {
  for await (const e of history(
    m,
    "event_type='loyalty_points_redeemed'",
    [],
  )) {
    const p = LoyaltyPointsRedeemedPayload.fromJson(e.payload);
    const [customer] = await m.query<Record<string, unknown>[]>(
      'SELECT created_event_id FROM clientes WHERE cliente_id=$1',
      [p.clienteId],
    );
    const [program] = await m.query<Record<string, unknown>[]>(
      'SELECT event_type,payload FROM events WHERE event_id=$1',
      [p.programEventId],
    );
    check(
      e.aggregate_type === LoyaltyPointsRedeemedPayload.aggregateType &&
        e.aggregate_id === p.clienteId &&
        e.base_version === 1 &&
        e.base_server_sequence == null &&
        !p.dependencies.includes(String(e.event_id)) &&
        customer?.created_event_id === p.clienteEventId &&
        program?.event_type === LoyaltyProgramSavedPayload.eventType &&
        LoyaltyProgramSavedPayload.same(
          LoyaltyProgramSavedPayload.fromJson(program.payload).after,
          p.program,
        ),
      'events',
      String(e.event_id),
      'redemption_history',
    );
    for (const id of p.dependencies) {
      const [dep] = await m.query<{ sync_status: string }[]>(
        'SELECT sync_status FROM events WHERE event_id=$1',
        [id],
      );
      check(
        dep?.sync_status === 'synced',
        'events',
        String(e.event_id),
        'redemption_dependency',
      );
    }
  }
  const assignments = await m.query<Record<string, unknown>[]>(
    'SELECT * FROM customer_card_assignments',
  );
  const seenAssignments = new Set<string>();
  for (const a of assignments) {
    const [e] = await m.query<Record<string, unknown>[]>(
      'SELECT * FROM events WHERE event_id=$1',
      [a.created_event_id],
    );
    check(!!e, 'customer_card_assignments', String(a.id), 'event');
    const p = CustomerCardAssignedPayload.fromJson(e.payload);
    const [card] = await m.query<Record<string, unknown>[]>(
      'SELECT created_event_id FROM customer_cards WHERE id=$1',
      [p.cardId],
    );
    const [customer] = await m.query<Record<string, unknown>[]>(
      'SELECT created_event_id FROM clientes WHERE cliente_id=$1',
      [p.clienteId],
    );
    check(
      e.event_type === CustomerCardAssignedPayload.eventType &&
        e.aggregate_type === CustomerCardAssignedPayload.aggregateType &&
        e.aggregate_id === p.cardId &&
        e.base_version === 1 &&
        e.base_server_sequence == null &&
        a.id === p.cardId &&
        a.card_id === p.cardId &&
        a.cliente_id === p.clienteId &&
        a.created_event_id === a.last_event_id &&
        a.last_server_sequence === e.server_sequence &&
        a.version === 1 &&
        a.active &&
        card?.created_event_id === p.issuedEventId &&
        customer?.created_event_id === p.clienteEventId,
      'customer_card_assignments',
      String(a.id),
      'history',
    );
    seenAssignments.add(String(e.event_id));
  }
  for await (const e of history(m, "event_type='customer_card_assigned'", []))
    check(
      seenAssignments.has(String(e.event_id)),
      'customer_card_assignments',
      String(e.event_id),
      'missing',
    );
  await m.transaction(async (m) => {
    await m.query('SAVEPOINT loyalty_validation');
    try {
      const sql =
        'SELECT id,active,version,created_event_id,last_event_id,last_server_sequence,sale_id,cliente_id,kind,points_atoms::text,state,partial_cost,occurred_at_ms FROM loyalty_movements ORDER BY id';
      const before: unknown = await m.query(sql);
      await new CustomerLoyaltyProjector().rebuild(m);
      const after: unknown = await m.query(sql);
      check(
        canonical(before) === canonical(after),
        'loyalty_movements',
        'ledger',
        'history',
      );
    } finally {
      await m.query('ROLLBACK TO SAVEPOINT loyalty_validation');
      await m.query('RELEASE SAVEPOINT loyalty_validation');
    }
  });
  const seen = new Set<string>();
  for await (const raw of history(
    m,
    "event_type='customer_card_batch_issued'",
    [],
  )) {
    const e = raw as Record<string, unknown>;
    const p = CustomerCardBatchIssuedPayload.fromJson(e.payload);
    seen.add(p.intentId);
    const [b] = await m.query<Record<string, unknown>[]>(
      'SELECT * FROM customer_card_batches WHERE id=$1',
      [p.intentId],
    );
    check(
      b &&
        e.aggregate_type === CustomerCardBatchIssuedPayload.aggregateType &&
        e.aggregate_id === p.intentId &&
        e.base_version === 1 &&
        e.base_server_sequence == null &&
        b.intent_id === p.intentId &&
        b.card_count === p.cards.length &&
        canonical(JSON.parse(b.snapshot_json as string)) ===
          canonical(p.snapshot) &&
        b.occurred_at_ms === String(p.occurredAtMs) &&
        b.device_id === e.device_id &&
        b.version === 1 &&
        b.active &&
        b.created_event_id === e.event_id &&
        b.last_event_id === e.event_id &&
        b.last_server_sequence === e.server_sequence,
      'customer_card_batches',
      p.intentId,
      'history',
    );
    const cards = await m.query<Record<string, unknown>[]>(
      'SELECT * FROM customer_cards WHERE batch_id=$1 ORDER BY position',
      [p.intentId],
    );
    check(
      cards.length === p.cards.length,
      'customer_cards',
      p.intentId,
      'count',
    );
    cards.forEach((c, i) =>
      check(
        c.id === p.cards[i].id &&
          c.code === p.cards[i].code &&
          c.position === i &&
          c.version === 1 &&
          c.active &&
          c.created_event_id === e.event_id &&
          c.last_event_id === e.event_id &&
          c.last_server_sequence === e.server_sequence,
        'customer_cards',
        String(c.id),
        'history',
      ),
    );
  }
  const batches = await m.query<Record<string, unknown>[]>(
    'SELECT id FROM customer_card_batches',
  );
  for (const b of batches)
    check(
      seen.has(String(b.id)),
      'customer_card_batches',
      String(b.id),
      'orphan',
    );
  let last: Record<string, unknown> | null = null,
    version = 0,
    program: LoyaltyProgram | null = null,
    creator: string | null = null;
  for await (const raw of history(
    m,
    "event_type='loyalty_program_saved'",
    [],
  )) {
    const e = raw as Record<string, unknown>;
    const p = LoyaltyProgramSavedPayload.fromJson(e.payload);
    check(
      e.aggregate_type === LoyaltyProgramSavedPayload.aggregateType &&
        e.aggregate_id === LoyaltyProgramSavedPayload.programId &&
        p.baseEventId === (last?.event_id ?? null) &&
        e.base_version === (version || 1) &&
        LoyaltyProgramSavedPayload.same(p.before, program) &&
        (last
          ? e.base_server_sequence == null ||
            e.base_server_sequence === last.server_sequence
          : e.base_server_sequence == null),
      'loyalty_programs',
      String(e.aggregate_id),
      'chain',
    );
    creator ??= e.event_id as string;
    last = e;
    version++;
    program = p.after;
  }
  const rows = await m.query<Record<string, unknown>[]>(
    'SELECT * FROM loyalty_programs',
  );
  check(
    rows.length === (last ? 1 : 0),
    'loyalty_programs',
    'singleton',
    'count',
  );
  if (last) {
    const b = rows[0];
    check(
      b.id === LoyaltyProgramSavedPayload.programId &&
        b.version === version &&
        b.active &&
        b.created_event_id === creator &&
        b.last_event_id === last.event_id &&
        b.last_server_sequence === last.server_sequence &&
        LoyaltyProgramSavedPayload.same(
          b.program_json == null
            ? null
            : (JSON.parse(b.program_json as string) as LoyaltyProgram),
          program,
        ),
      'loyalty_programs',
      String(b.id),
      'projection',
    );
  }
}
