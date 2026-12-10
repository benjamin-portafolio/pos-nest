import { SupplierJson } from './supplier-json';
import {
  LoyaltyProgram,
  LoyaltyProgramSavedPayload,
} from './loyalty-program-saved.payload';

/** An immutable debit recorded in events; never resets earned points. */
export class LoyaltyPointsRedeemedPayload {
  static readonly aggregateType = 'customer_loyalty';
  static readonly eventType = 'loyalty_points_redeemed';
  static readonly capability = 'loyalty_redemptions_v1';
  private constructor(
    readonly clienteId: string,
    readonly clienteEventId: string,
    readonly programEventId: string,
    readonly program: LoyaltyProgram,
    readonly occurredAtMs: number,
    readonly balanceEventIds: string[],
  ) {}
  static fromJson(value: unknown): LoyaltyPointsRedeemedPayload {
    const j = SupplierJson.object(value, 'canje');
    if (
      !Number.isSafeInteger(j.occurred_at_ms) ||
      Number(j.occurred_at_ms) <= 0 ||
      !Array.isArray(j.balance_event_ids)
    )
      throw new Error('Fecha o antecedentes del canje inválidos.');
    const ids = j.balance_event_ids.map((id: unknown) =>
      SupplierJson.uuid(id, 'balance_event_ids'),
    );
    if (new Set(ids).size !== ids.length)
      throw new Error('Antecedentes duplicados.');
    const program = LoyaltyProgramSavedPayload.fromJson({
      after: j.program,
    }).after;
    if (!program) throw new Error('Programa de canje obligatorio.');
    return new LoyaltyPointsRedeemedPayload(
      SupplierJson.uuid(j.cliente_id, 'cliente_id'),
      SupplierJson.uuid(j.cliente_event_id, 'cliente_event_id'),
      SupplierJson.uuid(j.program_event_id, 'program_event_id'),
      program,
      Number(j.occurred_at_ms),
      ids,
    );
  }
  get pointsAtoms(): bigint {
    return BigInt(this.program.target_points) * 100000000n;
  }
  get dependencies(): string[] {
    return [
      ...new Set([
        this.clienteEventId,
        this.programEventId,
        ...this.balanceEventIds,
      ]),
    ];
  }
  toJson(): Record<string, unknown> {
    return {
      cliente_id: this.clienteId,
      cliente_event_id: this.clienteEventId,
      program_event_id: this.programEventId,
      program: this.program,
      occurred_at_ms: this.occurredAtMs,
      balance_event_ids: this.balanceEventIds,
    };
  }
}
