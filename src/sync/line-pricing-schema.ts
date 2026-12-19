import { EntityManager } from 'typeorm';

export const LINE_PRICING_CAPABILITY = 'line_pricing_v1';

/** Advertise the installed receiver, never infer the schema from a release name. */
export async function hasLinePricingSchema(manager: EntityManager) {
  const [row] = await manager.query<{ installed: boolean }[]>(`
    SELECT EXISTS (
      SELECT 1 FROM pg_constraint c
      WHERE c.conrelid=to_regclass('sales')
        AND c.conname='ck_sales_pricing' AND c.contype='c' AND c.convalidated
        AND position('pricing_contract_version = ANY (ARRAY[2, 3])' in pg_get_constraintdef(c.oid)) > 0
    ) AND EXISTS (
      SELECT 1 FROM pg_attribute a
      WHERE a.attrelid=to_regclass('sale_items') AND a.attname='snapshot'
        AND a.atttypid='jsonb'::regtype AND NOT a.attisdropped
    ) AS installed
  `);
  return row?.installed === true;
}
