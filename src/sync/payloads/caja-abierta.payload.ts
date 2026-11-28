import { requiredUuidV4 } from './inventory-movement.payload';
import { financialOptionalText } from './movimiento-financiero-registrado.payload';
import { integer } from './venta-confirmada.payload';
export class CajaAbiertaPayload {
  static readonly aggregateType = 'cash_session';
  static readonly eventType = 'caja_abierta';
  private constructor(
    readonly openingMinor: number,
    readonly openedAtMs: number,
    readonly previousCloseEventId: string | null,
    readonly sharedName: string | null,
    readonly releaseEventIds: string[],
  ) {}
  static fromJson(p: Record<string, unknown>): CajaAbiertaPayload {
    const releases = p.release_event_ids ?? [];
    if (
      !Array.isArray(releases) ||
      releases.length > 2 ||
      new Set(releases).size !== releases.length
    )
      throw new Error('Liberación de caja inválida.');
    const releaseEventIds = releases.map((id) =>
      requiredUuidV4(id, 'release_event_ids'),
    );
    return new CajaAbiertaPayload(
      integer(p.opening_minor),
      integer(p.opened_at_ms, 1),
      p.previous_close_event_id == null
        ? null
        : requiredUuidV4(p.previous_close_event_id, 'previous_close_event_id'),
      financialOptionalText(p.shared_name, 'shared_name', 100),
      releaseEventIds,
    );
  }
  get dependencyEventIds(): string[] {
    return [
      ...new Set([
        ...(this.previousCloseEventId ? [this.previousCloseEventId] : []),
        ...this.releaseEventIds,
      ]),
    ];
  }
  toJson(): Record<string, unknown> {
    return {
      opening_minor: this.openingMinor,
      opened_at_ms: this.openedAtMs,
      previous_close_event_id: this.previousCloseEventId,
      ...(this.sharedName ? { shared_name: this.sharedName } : {}),
      ...(this.releaseEventIds.length
        ? { release_event_ids: this.releaseEventIds }
        : {}),
    };
  }
}
