import { SupplierJson } from './supplier-json';
import {
  LoyaltyProgram,
  LoyaltyProgramSavedPayload,
} from './loyalty-program-saved.payload';
export class LoyaltySaleSnapshot {
  private constructor(
    readonly programEventId: string,
    readonly program: LoyaltyProgram,
    readonly cardId: string | null,
    readonly assignmentEventId: string | null,
  ) {}
  static fromJson(v: unknown): LoyaltySaleSnapshot {
    const j = SupplierJson.object(v, 'loyalty');
    if (
      j.schema_version !== 1 ||
      (j.card_id == null) !== (j.assignment_event_id == null)
    )
      throw new Error('Contrato de puntos inválido.');
    const program = LoyaltyProgramSavedPayload.fromJson({
      base_event_id: null,
      before: null,
      after: j.program,
    }).after;
    if (!program) throw new Error('Falta programa de puntos.');
    return new LoyaltySaleSnapshot(
      SupplierJson.uuid(j.program_event_id, 'program_event_id'),
      program,
      j.card_id == null ? null : SupplierJson.uuid(j.card_id, 'card_id'),
      j.assignment_event_id == null
        ? null
        : SupplierJson.uuid(j.assignment_event_id, 'assignment_event_id'),
    );
  }
  toJson() {
    return {
      schema_version: 1,
      program_event_id: this.programEventId,
      program: this.program,
      ...(this.cardId
        ? { card_id: this.cardId, assignment_event_id: this.assignmentEventId }
        : {}),
    };
  }
}
