import { cashRoundingAdjustment } from './cash-rounding';
import { VentaConfirmadaPayload } from './venta-confirmada.payload';

function sale(amount: number): Record<string, unknown> {
  const id = '00000000-0000-4000-8000-000000000001';
  return {
    payment_id: id,
    payment_method: 'cash',
    total_minor: amount,
    received_minor: 20000,
    change_minor: 20000 - amount,
    currency: 'MXN',
    dependency_event_ids: [id],
    lines: [
      {
        sale_item_id: id,
        product_id: id,
        configuration_event_id: id,
        consumption_mode: 'none',
        sale_unit_id: null,
        consumptions: [],
        snapshot: {
          variant_id: id,
          product_name_snapshot: 'Producto',
          variant_name_snapshot: null,
          sale_mode_snapshot: 'unit',
          quantity: 1,
          measured_quantity_atomic: null,
          unit_price_minor: amount,
          standard_cost_minor_snapshot: null,
          price_reference_quantity_atomic_snapshot: null,
          sale_unit_code_snapshot: null,
          sale_unit_symbol_snapshot: null,
          sale_unit_atomic_factor_snapshot: null,
        },
      },
    ],
  };
}
describe('redondeo de efectivo exacto e histórico', () => {
  it.each([
    [0, 0],
    [1, -1],
    [49, -49],
    [50, 50],
    [99, 1],
    [100, 0],
    [12549, -49],
    [12550, 50],
    [12570, 30],
  ])('regla %s y delta %s', (total, delta) => {
    expect(cashRoundingAdjustment(total)).toBe(delta);
  });
  it('rechaza fuera de rango, decimales y desbordamiento del importe redondeado', () => {
    for (const value of [-1, NaN, Infinity, 1.1, Number.MAX_SAFE_INTEGER])
      expect(() => cashRoundingAdjustment(value)).toThrow();
  });
  it('contrato legando conserva centavos y no inventa redondeo', () => {
    const parsed = VentaConfirmadaPayload.fromJson(sale(12570));
    expect(parsed.cashRoundingMinor).toBeNull();
    expect(parsed.totalMinor).toBe(12570);
    expect(parsed.toJson()).not.toHaveProperty('cash_rounding_minor');
  });
  it('roundtrip conserva original, cambio, delta y caja; rechaza manipulación', () => {
    const p = sale(12570),
      id = p.payment_id;
    p.cash = { session_id: id, opening_event_id: id, movement_id: id };
    p.cash_rounding_minor = 30;
    p.change_minor = 7400;
    const parsed = VentaConfirmadaPayload.fromJson(p);
    expect(parsed.totalMinor).toBe(12570);
    expect(parsed.cashAmountMinor).toBe(12600);
    expect(
      VentaConfirmadaPayload.fromJson(parsed.toJson()).cashRoundingMinor,
    ).toBe(30);
    for (const changed of [
      { cash_rounding_minor: 29 },
      { change_minor: 7430 },
      { cash: null },
      { payment_method: 'transfer' },
      { cash_rounding_minor: '30' },
      { cash_rounding_minor: 30.1 },
    ]) {
      expect(() =>
        VentaConfirmadaPayload.fromJson({ ...p, ...changed }),
      ).toThrow();
    }
  });
});
