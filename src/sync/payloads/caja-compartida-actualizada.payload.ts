import { requiredUuidV4 } from './inventory-movement.payload';
import { CajaCerradaPayload } from './caja-cerrada.payload';
import { financialOptionalText } from './movimiento-financiero-registrado.payload';

/** Acknowledgements name the exact operations of one writer, never a wall clock. */
export class CajaCompartidaActualizadaPayload {
  static readonly aggregateType = 'cash_session';
  static readonly eventType = 'caja_compartida_actualizada';
  private constructor(
    readonly openingEventId: string,
    readonly action:
      | 'subscribe'
      | 'finish'
      | 'propose'
      | 'reconcile'
      | 'exception',
    readonly eventIds: string[],
    readonly close: CajaCerradaPayload | null,
    readonly proposalId: string | null,
    readonly reason: string | null,
  ) {}
  static fromJson(
    p: Record<string, unknown>,
  ): CajaCompartidaActualizadaPayload {
    const actions = [
      'subscribe',
      'finish',
      'propose',
      'reconcile',
      'exception',
    ];
    if (!actions.includes(p.action as string))
      throw new Error('Acción de caja compartida inválida.');
    const action = p.action as CajaCompartidaActualizadaPayload['action'];
    const ids = p.event_ids ?? [];
    if (!Array.isArray(ids) || ids.length > 100000)
      throw new Error('Evidencia de fin inválida.');
    const eventIds = ids.map((v) => requiredUuidV4(v, 'event_ids')).sort();
    if (new Set(eventIds).size !== eventIds.length)
      throw new Error('Evidencia repetida.');
    const close =
      p.close == null
        ? null
        : CajaCerradaPayload.fromJson(p.close as Record<string, unknown>);
    const proposalId =
      p.proposal_id == null
        ? null
        : requiredUuidV4(p.proposal_id, 'proposal_id');
    const reason = financialOptionalText(p.reason, 'reason', 500);
    if (
      (action === 'propose' ||
        action === 'reconcile' ||
        action === 'exception') !==
      (close !== null)
    )
      throw new Error('Falta o sobra el conteo.');
    if (
      (action === 'reconcile' || action === 'exception') !==
      (proposalId !== null)
    )
      throw new Error('Selecciona un corte provisional.');
    if (action === 'exception' && !reason)
      throw new Error('El cierre excepcional requiere motivo.');
    const opening = requiredUuidV4(p.opening_event_id, 'opening_event_id');
    if (close && close.openingEventId !== opening)
      throw new Error('El corte corresponde a otra apertura.');
    return new CajaCompartidaActualizadaPayload(
      opening,
      action,
      eventIds,
      close,
      proposalId,
      reason,
    );
  }
  get dependencyEventIds(): string[] {
    return [
      ...new Set([
        this.openingEventId,
        ...this.eventIds,
        ...(this.close?.dependencyEventIds ?? []),
        ...(this.proposalId ? [this.proposalId] : []),
      ]),
    ];
  }
  toJson(): Record<string, unknown> {
    return {
      opening_event_id: this.openingEventId,
      action: this.action,
      event_ids: this.eventIds,
      close: this.close?.toJson() ?? null,
      proposal_id: this.proposalId,
      reason: this.reason,
    };
  }
}
