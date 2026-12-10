import { SupplierJson } from './supplier-json';
export type IssuedCard = { id: string; code: string; position: number };
export type CardSnapshot = {
  business_name: string;
  paper: string;
  layout_version: number;
  title: string;
  message: string;
};
export class CustomerCardBatchIssuedPayload {
  static readonly aggregateType = 'customer_card_batch';
  static readonly eventType = 'customer_card_batch_issued';
  static readonly capability = 'customer_cards_v1';
  static readonly shortCodeCapability = 'customer_card_short_codes_v1';
  private constructor(
    readonly intentId: string,
    readonly occurredAtMs: number,
    readonly snapshot: CardSnapshot,
    readonly cards: IssuedCard[],
  ) {}
  static fromJson(v: unknown): CustomerCardBatchIssuedPayload {
    const j = SupplierJson.object(v, 'payload'),
      s = SupplierJson.object(j.snapshot, 'snapshot');
    if (
      !Number.isSafeInteger(j.occurred_at_ms) ||
      Number(j.occurred_at_ms) < 0 ||
      typeof s.business_name !== 'string' ||
      !s.business_name.trim() ||
      s.business_name.trim().length > 160 ||
      !['letter', 'a4'].includes(String(s.paper)) ||
      s.layout_version !== 1 ||
      s.title !== 'Tarjeta de cliente frecuente' ||
      s.message !== 'Presenta esta tarjeta en cada compra' ||
      !Array.isArray(j.cards) ||
      !j.cards.length ||
      j.cards.length > 200
    )
      throw new Error('Lote o diseño inválido.');
    const ids = new Set(),
      codes = new Set();
    const cards = j.cards.map((v, i) => {
      const c = SupplierJson.object(v, 'card'),
        id = SupplierJson.uuid(c.id, 'card.id');
      if (
        typeof c.code !== 'string' ||
        !/^TC(?:[0-9]{12}|[0-9]{24})$/.test(c.code) ||
        c.position !== i ||
        ids.has(id) ||
        codes.has(c.code)
      )
        throw new Error('Tarjetas duplicadas o inválidas.');
      ids.add(id);
      codes.add(c.code);
      return { id, code: c.code, position: i };
    });
    return new CustomerCardBatchIssuedPayload(
      SupplierJson.uuid(j.intent_id, 'intent_id'),
      j.occurred_at_ms as number,
      {
        business_name: s.business_name.trim(),
        paper: s.paper as string,
        layout_version: 1,
        title: s.title,
        message: s.message,
      },
      cards,
    );
  }
  toJson(): Record<string, unknown> {
    return {
      intent_id: this.intentId,
      occurred_at_ms: this.occurredAtMs,
      snapshot: this.snapshot,
      cards: this.cards,
    };
  }
}
