import { EntityManager } from 'typeorm';

export const CASH_ROUNDING_CAPABILITY = 'cash_rounding_v1';
export const CASH_ROUNDING_CHECK =
  "cash_rounding_minor IS NULL OR (method = 'cash' AND cash_rounding_minor = ((amount_minor + 50) / 100) * 100 - amount_minor AND amount_minor + cash_rounding_minor <= 9007199254740991)";
export const ROUNDING_PAYMENT_CHANGE_CHECK = `amount_minor >= 0 AND received_minor >= amount_minor + COALESCE(cash_rounding_minor,0) AND received_minor <= 9007199254740991 AND ((method = 'card' AND change_minor = 0) OR (method <> 'card' AND change_minor = received_minor - amount_minor - COALESCE(cash_rounding_minor,0)))`;

export async function hasCashRoundingSchema(
  manager: EntityManager,
): Promise<boolean> {
  const [row] = await manager.query<{ installed: boolean }[]>(`SELECT EXISTS (
    SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('sale_payments') AND attname='cash_rounding_minor' AND atttypid='integer'::regtype AND NOT attisdropped
  ) AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('sale_payments') AND conname='ck_cash_rounding' AND convalidated)
    AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('sale_payments') AND conname='ck_cash_payment' AND convalidated AND position('cash_rounding_minor' in pg_get_constraintdef(oid))>0) AS installed`);
  return row?.installed === true;
}
