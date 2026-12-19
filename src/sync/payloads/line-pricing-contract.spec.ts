import { readFileSync } from 'fs';
import { join } from 'path';
import { createHash } from 'crypto';
import { VentaConfirmadaPayload } from './venta-confirmada.payload';
import { ConfirmedSaleHistory } from './confirmed-sale-history';
const bytes = readFileSync(
  join(__dirname, '../../../contracts/line_pricing/v1.json'),
);
const corpus = JSON.parse(bytes.toString());
const old = JSON.parse(
  readFileSync(
    join(__dirname, '../../../contracts/offer_pricing/v2.json'),
    'utf8',
  ),
);
describe('S2: parsers productivos contra corpus S1 congelado', () => {
  it('conserva el hash del corpus', () =>
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(
      'c696cac9cc00f80ae11991cbfa49f48fe312c5c84442b95b3a19fa6e992e5824',
    ));
  for (const c of corpus.cases.filter((c: any) =>
    ['snapshot', 'sale'].includes(c.kind),
  )) {
    it(c.id, () => {
      const parse = () => {
        if (c.kind === 'sale') return VentaConfirmadaPayload.fromJson(c.input);
        const s = c.input,
          total = c.expected.value ?? 5000;
        return VentaConfirmadaPayload.fromJson({
          ...(Object.hasOwn(s, 'price_snapshot_version') &&
          s.price_snapshot_version != null
            ? {
                pricing_contract_version: s.price_snapshot_version,
                pricing_mode: c.pricing_mode ?? 'normal',
              }
            : {}),
          payment_id: '00000000-0000-4000-8000-000000000010',
          payment_method: 'cash',
          currency: 'MXN',
          total_minor: total,
          received_minor: Number.MAX_SAFE_INTEGER,
          change_minor: Number.MAX_SAFE_INTEGER - total,
          lines: [
            {
              sale_item_id: '00000000-0000-4000-8000-000000000003',
              product_id: '00000000-0000-4000-8000-000000000011',
              configuration_event_id: '00000000-0000-4000-8000-000000000009',
              snapshot: s,
              consumption_mode: 'none',
              sale_unit_id:
                s.sale_mode_snapshot === 'measured'
                  ? '00000000-0000-4000-8000-000000000099'
                  : null,
              consumptions: [],
            },
          ],
          dependency_event_ids: [
            '00000000-0000-4000-8000-000000000005',
            '00000000-0000-4000-8000-000000000009',
          ],
        });
      };
      if (c.expected.error) expect(parse).toThrow();
      else {
        const p = parse();
        expect(p.totalMinor).toBe(c.expected.value);
        expect(VentaConfirmadaPayload.fromJson(p.toJson()).toJson()).toEqual(
          p.toJson(),
        );
        if (c.kind === 'snapshot' && c.input.price_snapshot_version === 3)
          expect(p.lines[0].snapshot).toEqual(c.input);
      }
    });
  }
  for (const c of corpus.cases.filter((c: any) => c.kind === 'history')) {
    it('historia: ' + c.id, async () => {
      const v = c.input,
        h = v.price_history;
      const product = structuredClone(old.product);
      if (h) {
        product.variants[0].sale_price_minor = h.normal_price_minor_snapshot;
        product.variants[0].offer_price_minor = h.offer_price_minor_snapshot;
        product.variants[0].standard_cost_minor =
          h.standard_cost_minor_snapshot;
      }
      const manager: any = {
        findOneBy: jest.fn(async (_: unknown, query: any) =>
          h && query.eventId === h.event_id
            ? {
                eventId: h.event_id,
                aggregateType: 'product',
                aggregateId: h.product_id,
                syncStatus: 'synced',
                eventType: 'producto_creado',
                payload: product,
              }
            : null,
        ),
      };
      const line = {
        ...structuredClone(old.sale.lines[0]),
        snapshot: v.snapshot,
        product_id: v.product_id,
        configuration_event_id: v.consumption_event_id,
      };
      const result = await ConfirmedSaleHistory.validatePriceHistory(
        manager,
        line,
      );
      if (c.expected.error) expect(result).not.toBeNull();
      else expect(result).toBeNull();
      expect(manager.findOneBy).toHaveBeenCalledWith(expect.anything(), {
        eventId: v.snapshot.price_configuration_event_id,
      });
    });
  }
});
