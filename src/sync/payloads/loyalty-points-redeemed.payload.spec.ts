import { randomUUID } from 'node:crypto';
import { LoyaltyPointsRedeemedPayload } from './loyalty-points-redeemed.payload';

describe('Contrato de canje de puntos', () => {
  const payload = () => ({
    cliente_id: randomUUID(),
    cliente_event_id: randomUUID(),
    program_event_id: randomUUID(),
    occurred_at_ms: 1796900000000,
    program: {
      name: 'Frecuentes',
      rate_micros: 1000000,
      target_points: 3,
      benefit: 'Café',
    },
    balance_event_ids: [randomUUID()],
  });
  test('congela beneficio/meta y usa débito exacto, incluso sobre el límite int64', () => {
    const json = payload();
    expect(LoyaltyPointsRedeemedPayload.fromJson(json).toJson()).toEqual(json);
    const p = LoyaltyPointsRedeemedPayload.fromJson({
      ...json,
      program: { ...json.program, target_points: Number.MAX_SAFE_INTEGER },
    });
    expect(p.pointsAtoms).toBe(900719925474099100000000n);
    expect(p.dependencies).toEqual([
      json.cliente_event_id,
      json.program_event_id,
      ...json.balance_event_ids,
    ]);
  });
  test.each([
    { cliente_id: 'cliente' },
    { program_event_id: null },
    { occurred_at_ms: 0 },
    { occurred_at_ms: '1000' },
    { program: null },
    { balance_event_ids: null },
    { balance_event_ids: ['sale'] },
  ])('rechaza campos inválidos %j', (change) => {
    expect(() =>
      LoyaltyPointsRedeemedPayload.fromJson({ ...payload(), ...change }),
    ).toThrow();
  });
  test('rechaza antecedentes duplicados y metas fraccionarias', () => {
    const json = payload();
    expect(() =>
      LoyaltyPointsRedeemedPayload.fromJson({
        ...json,
        balance_event_ids: [json.program_event_id, json.program_event_id],
      }),
    ).toThrow();
    expect(() =>
      LoyaltyPointsRedeemedPayload.fromJson({
        ...json,
        program: { ...json.program, target_points: 1.5 },
      }),
    ).toThrow();
  });
});
