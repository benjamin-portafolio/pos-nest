import { EntityManager } from 'typeorm';
export const CARD_PAYMENTS_CAPABILITY = 'card_payments_v1';
export async function hasCardPaymentSchema(manager: EntityManager) {
  const [row] = await manager.query<{ installed: boolean }[]>(`SELECT EXISTS (
    SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('sale_payments') AND attname='card_payment' AND atttypid='jsonb'::regtype AND NOT attisdropped
  ) AND EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('sale_payments') AND conname='ck_card_payment' AND convalidated
  ) AND EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('sale_payments') AND conname='ck_direct_payment_method' AND convalidated AND position('card' in pg_get_constraintdef(oid))>0
  ) AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('sale_payments') AND conname='ck_cash_payment' AND convalidated AND position('card' in pg_get_constraintdef(oid))>0) AS installed`);
  return row?.installed === true;
}
export const CARD_PAYMENT_CHECK = `(method <> 'card' AND card_payment IS NULL) OR
 (method = 'card' AND card_payment IS NOT NULL AND jsonb_typeof(card_payment)='object'
 AND jsonb_typeof(card_payment->'commission_bps')='number'
 AND (card_payment->>'commission_bps')::numeric BETWEEN 0 AND 9999
 AND trunc((card_payment->>'commission_bps')::numeric)=(card_payment->>'commission_bps')::numeric
 AND jsonb_typeof(card_payment->'charge_customer')='boolean'
 AND jsonb_typeof(card_payment->'charged_minor')='number'
 AND (card_payment->>'charged_minor')::numeric=received_minor
 AND jsonb_typeof(card_payment->'fee_minor')='number'
 AND (card_payment->>'fee_minor')::numeric=round(received_minor::numeric*(card_payment->>'commission_bps')::numeric/10000)
 AND jsonb_typeof(card_payment->'net_minor')='number'
 AND (card_payment->>'net_minor')::numeric=received_minor-(card_payment->>'fee_minor')::numeric
 AND ((card_payment->>'charge_customer')::boolean AND (card_payment->>'net_minor')::numeric=amount_minor
 OR NOT (card_payment->>'charge_customer')::boolean AND received_minor=amount_minor))`;
export const PAYMENT_CHANGE_CHECK = `"amount_minor" >= 0 AND "received_minor" >= "amount_minor" AND "received_minor" <= 9007199254740991 AND (("method" = 'card' AND "change_minor" = 0) OR ("method" <> 'card' AND "change_minor" = "received_minor" - "amount_minor"))`;
export const PAYMENT_METHOD_CHECK = `"method" IN ('cash', 'transfer', 'card') AND "currency" = 'MXN' AND ("method" <> 'transfer' OR ("received_minor" = "amount_minor" AND "change_minor" = 0))`;
