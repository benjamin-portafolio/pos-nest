import { SupplierJson } from './supplier-json';

/** Snapshot con estado anterior para concurrencia y reversión. */
export class SupplierOrderLayoutSavedPayload {
  static readonly aggregateType = 'supplier_order_layout';
  static readonly eventType = 'supplier_order_layout_saved';
  static readonly capability = 'supplier_order_layouts_v1';
  private constructor(
    readonly supplierId: string,
    readonly baseEventId: string | null,
    readonly before: readonly string[],
    readonly after: readonly string[],
    readonly dependencyEventIds: readonly string[],
  ) {}
  private static ids(value: unknown, field: string): readonly string[] {
    if (!Array.isArray(value)) throw new Error(`${field} debe ser una lista.`);
    const ids = value.map((v) => SupplierJson.uuid(v, field));
    if (new Set(ids).size !== ids.length)
      throw new Error(`${field} contiene duplicados.`);
    return Object.freeze(ids);
  }
  static fromJson(value: unknown): SupplierOrderLayoutSavedPayload {
    const j = SupplierJson.object(value, 'payload');
    const p = new SupplierOrderLayoutSavedPayload(
      SupplierJson.uuid(j.supplier_id, 'supplier_id'),
      j.base_event_id == null
        ? null
        : SupplierJson.uuid(j.base_event_id, 'base_event_id'),
      this.ids(j.before, 'before'),
      this.ids(j.after, 'after'),
      this.ids(j.dependency_event_ids, 'dependency_event_ids'),
    );
    if (p.baseEventId === null && p.before.length)
      throw new Error('Un orden nuevo no tiene estado anterior.');
    return p;
  }
  static same(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((id, i) => id === b[i]);
  }
  toJson(): Record<string, unknown> {
    return {
      supplier_id: this.supplierId,
      base_event_id: this.baseEventId,
      before: [...this.before],
      after: [...this.after],
      dependency_event_ids: [...this.dependencyEventIds],
    };
  }
}
