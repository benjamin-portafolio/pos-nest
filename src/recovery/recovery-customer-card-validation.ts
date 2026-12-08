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
