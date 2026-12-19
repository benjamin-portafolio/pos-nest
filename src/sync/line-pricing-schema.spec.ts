import { EntityManager } from 'typeorm';
import { hasLinePricingSchema } from './line-pricing-schema';

describe('line pricing installed capability', () => {
  it.each([undefined, false, true])(
    'requires a positive catalog result: %s',
    async (installed) => {
      const manager = {
        query: jest
          .fn()
          .mockResolvedValue(installed === undefined ? [] : [{ installed }]),
      } as unknown as EntityManager;
      expect(await hasLinePricingSchema(manager)).toBe(installed === true);
    },
  );
});
