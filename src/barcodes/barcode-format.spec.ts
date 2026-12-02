import { EventEntity } from '../entities/event.entity';
import type { PushEventDto } from '../sync/dto/push-events.dto';
import {
  supplierDuplicateMatches,
  isSupplierContractEvent,
} from '../sync/payloads/supplier-event-identity';
import {
  barcodeSource,
  internalBarcode,
  BARCODE_LIMIT,
} from './barcode-format';
import { ProductoCreadoPayload } from '../sync/payloads/producto-creado.payload';
describe('barcode provenance contract', () => {
  const fixture = (source?: unknown, code: unknown = '00123') => ({
    product: { name: 'A' },
    variants: [
      {
        variant_id: '00000000-0000-4000-8000-000000000001',
        name: null,
        barcode: code,
        ...(source === undefined ? {} : { barcode_source: source }),
        sale_price_minor: 100,
        sort_order: 0,
      },
    ],
    dependencies: [],
  });
  it('legacy events become unknown, zeros remain text, empty codes have null origin', () => {
    expect(
      ProductoCreadoPayload.fromJson(fixture()).variants[0].barcodeSource,
    ).toBe('unknown');
    expect(ProductoCreadoPayload.fromJson(fixture()).toJson().variants).toEqual(
      [
        expect.objectContaining({
          barcode: '00123',
          barcode_source: 'unknown',
        }),
      ],
    );
    expect(
      ProductoCreadoPayload.fromJson(fixture(undefined, null)).variants[0]
        .barcodeSource,
    ).toBeNull();
  });
  it.each(['generated', 'scanned', 'manual', 'unknown'])(
    'round trips %s',
    (source) => {
      expect(
        ProductoCreadoPayload.fromJson(fixture(source)).variants[0]
          .barcodeSource,
      ).toBe(source);
    },
  );
  it('rejects contradictory or fabricated source enum values', () => {
    expect(() => barcodeSource(null, 'generated')).toThrow();
    expect(() => barcodeSource('123', 'prefix')).toThrow();
  });
  it('uses exactly 32 internal numeric digits and rejects exhaustion', () => {
    expect(internalBarcode(1n)).toMatch(/^2900000000000000[0-9]{16}$/);
    expect(internalBarcode(BARCODE_LIMIT).length).toBe(32);
    expect(() => internalBarcode(BARCODE_LIMIT + 1n)).toThrow('agotado');
  });
});

describe('barcode event retry identity', () => {
  it('treats origin as immutable intent even without supplier or stock fields', () => {
    const payload = {
      product: { name: 'A' },
      variants: [
        {
          variant_id: '00000000-0000-4000-8000-000000000001',
          name: null,
          barcode: '29000000000000000000000000000001',
          barcode_source: 'generated',
          sale_price_minor: 100,
          sort_order: 0,
        },
      ],
      dependencies: [],
    };
    const event: PushEventDto = {
      event_id: '00000000-0000-4000-8000-000000000002',
      aggregate_type: 'product',
      aggregate_id: '00000000-0000-4000-8000-000000000010',
      event_type: 'producto_creado',
      device_id: 'tablet',
      user_id: 'u',
      local_sequence: 1,
      base_version: 1,
      created_at_local: '2026-12-01T12:00:00.000Z',
      payload,
    };
    const prior = Object.assign(new EventEntity(), {
      eventType: event.event_type,
      aggregateType: event.aggregate_type,
      aggregateId: event.aggregate_id,
      deviceId: event.device_id,
      userId: event.user_id,
      localSequence: 1,
      baseVersion: 1,
      baseServerSequence: null,
      createdAtLocal: new Date(event.created_at_local),
      payload,
    });
    expect(isSupplierContractEvent(event)).toBe(true);
    expect(supplierDuplicateMatches(event, prior)).toBe(true);
    const changed = structuredClone(event);
    (
      changed.payload.variants as Array<Record<string, unknown>>
    )[0].barcode_source = 'manual';
    expect(supplierDuplicateMatches(changed, prior)).toBe(false);
  });
});

describe('effective issuance date contract', () => {
  const wire = (date: unknown) => ({
    product: { name: 'Dated' },
    variants: [
      {
        variant_id: '00000000-0000-4000-8000-000000000001',
        name: null,
        barcode: '00123',
        barcode_source: 'generated',
        barcode_generated_at_ms: date,
        sale_price_minor: 100,
        sort_order: 0,
      },
    ],
    dependencies: [],
  });
  it('retains known UTC ms and preserves legacy unknown without arrival-time defaults', () => {
    const dated = ProductoCreadoPayload.fromJson(wire(1796000000123));
    expect(dated.variants[0].barcodeGeneratedAtMs).toBe(1796000000123);
    expect((dated.toJson().variants as any[])[0].barcode_generated_at_ms).toBe(
      1796000000123,
    );
    expect(
      ProductoCreadoPayload.fromJson(wire(null)).variants[0]
        .barcodeGeneratedAtMs,
    ).toBeNull();
    expect(() =>
      ProductoCreadoPayload.fromJson(wire('1796000000123')),
    ).toThrow();
    expect(() => ProductoCreadoPayload.fromJson(wire(-1))).toThrow();
  });
});
