import { SupplierJson } from './supplier-json';
export type LoyaltyProgram = {
  name: string;
  rate_micros: number;
  target_points: number;
  benefit: string;
};
export class LoyaltyProgramSavedPayload {
  static readonly aggregateType = 'loyalty_program';
  static readonly eventType = 'loyalty_program_saved';
  static readonly capability = 'customer_cards_v1';
  static readonly programId = '00000000-0000-4000-8000-000000000001';
  private constructor(
    readonly baseEventId: string | null,
    readonly before: LoyaltyProgram | null,
    readonly after: LoyaltyProgram | null,
  ) {}
  private static program(v: unknown): LoyaltyProgram | null {
    if (v == null) return null;
    const j = SupplierJson.object(v, 'program');
    if (
      typeof j.name !== 'string' ||
      !j.name.trim() ||
      j.name.trim().length > 120 ||
      typeof j.benefit !== 'string' ||
      !j.benefit.trim() ||
      j.benefit.trim().length > 500 ||
      !Number.isSafeInteger(j.rate_micros) ||
      Number(j.rate_micros) < 1 ||
      !Number.isSafeInteger(j.target_points) ||
      Number(j.target_points) < 1
    )
      throw new Error('Programa inválido.');
    return {
      name: j.name.trim(),
      rate_micros: j.rate_micros as number,
      target_points: j.target_points as number,
      benefit: j.benefit.trim(),
    };
  }
  static fromJson(v: unknown): LoyaltyProgramSavedPayload {
    const j = SupplierJson.object(v, 'payload');
    const p = new LoyaltyProgramSavedPayload(
      j.base_event_id == null
        ? null
        : SupplierJson.uuid(j.base_event_id, 'base_event_id'),
      this.program(j.before),
      this.program(j.after),
    );
    if (!p.baseEventId && p.before)
      throw new Error('Programa nuevo con estado anterior.');
    return p;
  }
  static same(a: LoyaltyProgram | null, b: LoyaltyProgram | null) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  toJson(): Record<string, unknown> {
    return {
      base_event_id: this.baseEventId,
      before: this.before,
      after: this.after,
    };
  }
}
