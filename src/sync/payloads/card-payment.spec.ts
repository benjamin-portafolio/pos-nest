import { CardPayment } from './card-payment';
import { VentaConfirmadaPayload } from './venta-confirmada.payload';
describe('comisión de tarjeta exacta', () => {
  it('ejemplos, mitad arriba y cero', () => {
    expect(CardPayment.calculate(10000, 400, false).toJson()).toEqual({
      commission_bps: 400,
      charge_customer: false,
      charged_minor: 10000,
      fee_minor: 400,
      net_minor: 9600,
    });
    expect(CardPayment.calculate(20000, 600, true).toJson()).toEqual({
      commission_bps: 600,
      charge_customer: true,
      charged_minor: 21277,
      fee_minor: 1277,
      net_minor: 20000,
    });
    expect(CardPayment.calculate(1, 5000, false).feeMinor).toBe(1);
    expect(CardPayment.calculate(20000, 0, true).netMinor).toBe(20000);
  });
  it('rechaza valores inválidos, alteración y desbordamiento', () => {
    for (const rate of [-1, 10000, 1.1, NaN])
      expect(() => CardPayment.calculate(10000, rate, true)).toThrow();
    expect(() =>
      CardPayment.calculate(Number.MAX_SAFE_INTEGER, 9999, true),
    ).toThrow();
    const p = CardPayment.calculate(20000, 600, true);
    expect(() =>
      CardPayment.fromJson({ ...p.toJson(), net_minor: 20001 }, 20000),
    ).toThrow();
    expect(CardPayment.fromJson(p.toJson(), 20000).toJson()).toEqual(
      p.toJson(),
    );
    expect(() =>
      VentaConfirmadaPayload.fromJson({ payment_method: 'card' }),
    ).toThrow();
  });
  it('neto íntegro con extra, incluidos límites exactos de enteros', () => {
    for (const amount of [0, 1, 2, 99, 100, 19999, 20000, 123456789012])
      for (const rate of [0, 1, 400, 600, 3333, 5000, 9999]) {
        const p = CardPayment.calculate(amount, rate, true);
        expect(p.netMinor).toBe(amount);
      }
  });
});
