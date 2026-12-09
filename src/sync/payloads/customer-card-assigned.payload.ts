import { SupplierJson } from './supplier-json';
export class CustomerCardAssignedPayload {
  static readonly aggregateType = 'customer_card_assignment';
  static readonly eventType = 'customer_card_assigned';
  static readonly capability = 'customer_loyalty_v1';
  private constructor(
    readonly cardId: string,
    readonly issuedEventId: string,
    readonly clienteId: string,
    readonly clienteEventId: string,
  ) {}
  static fromJson(v: unknown) {
    const j = SupplierJson.object(v, 'asignación');
    return new CustomerCardAssignedPayload(
      SupplierJson.uuid(j.card_id, 'card_id'),
      SupplierJson.uuid(j.issued_event_id, 'issued_event_id'),
      SupplierJson.uuid(j.cliente_id, 'cliente_id'),
      SupplierJson.uuid(j.cliente_event_id, 'cliente_event_id'),
    );
  }
  get dependencies() {
    return [this.issuedEventId, this.clienteEventId];
  }
  toJson() {
    return {
      card_id: this.cardId,
      issued_event_id: this.issuedEventId,
      cliente_id: this.clienteId,
      cliente_event_id: this.clienteEventId,
    };
  }
}
