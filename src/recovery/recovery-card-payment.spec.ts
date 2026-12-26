import { RecoveryStagingService } from './recovery-staging.service';
import { CardPayment } from '../sync/payloads/card-payment';
import { RECOVERY_COLUMNS } from './recovery-logical-schema';
describe('compatibilidad de pagos recuperados', () => {
  const service = new RecoveryStagingService();
  const id = '00000000-0000-4000-8000-000000000001';
  function row() {
    return Object.fromEntries(
      Object.keys(RECOVERY_COLUMNS.sale_payments).map((key) => [key, null]),
    );
  }
  const payment = () => ({
    ...row(),
    payment_id: id,
    sale_id: id,
    active: true,
    version: 1,
    amount_minor: '20000',
    received_minor: '20000',
    change_minor: '0',
    method: 'transfer',
    currency: 'MXN',
  });
  it('admite proyecciones cash/transfer anteriores sin agregar datos de negocio', () => {
    const p = payment();
    delete p.card_payment;
    expect(() => service.row('sale_payments', p)).not.toThrow();
    expect(Object.hasOwn(p, 'card_payment')).toBe(false);
  });
  it('pagos anteriores sin cash_rounding_minor se conservan sin inferir redondeo', () => {
    const p: Record<string, unknown> = { ...payment(), method: 'cash' };
    delete p.cash_rounding_minor;
    expect(() => service.row('sale_payments', p)).not.toThrow();
    expect(Object.hasOwn(p, 'cash_rounding_minor')).toBe(false);
  });
  it('tarjeta exige snapshot y admite desglose íntegro', () => {
    const quote = CardPayment.calculate(20000, 600, true).toJson();
    const p = {
      ...payment(),
      method: 'card',
      received_minor: '21277',
      card_payment: quote,
    };
    expect(() => service.row('sale_payments', p)).not.toThrow();
    const missing: Record<string, unknown> = { ...p };
    delete missing.card_payment;
    expect(() => service.row('sale_payments', missing)).toThrow();
  });
});
