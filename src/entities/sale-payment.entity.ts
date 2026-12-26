import {
  CASH_ROUNDING_CHECK,
  ROUNDING_PAYMENT_CHANGE_CHECK,
} from '../sync/cash-rounding-schema';
import {
  CARD_PAYMENT_CHECK,
  PAYMENT_METHOD_CHECK,
} from '../sync/card-payment-schema';
import {
  Check,
  Column,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryColumn,
} from 'typeorm';
import { SyncProjectionEntity } from './sync-projection.entity';
import { SaleEntity } from './sale.entity';
@Entity({ name: 'sale_payments' })
@Check('ck_cash_payment', ROUNDING_PAYMENT_CHANGE_CHECK)
@Check('ck_cash_rounding', CASH_ROUNDING_CHECK)
@Check('ck_direct_payment_method', PAYMENT_METHOD_CHECK)
@Check('ck_card_payment', `COALESCE((${CARD_PAYMENT_CHECK}),false)`)
export class SalePaymentEntity extends SyncProjectionEntity {
  @PrimaryColumn('uuid', { name: 'payment_id' }) id: string;
  @Column('uuid', { name: 'sale_id', unique: true }) saleId: string;
  @OneToOne(() => SaleEntity, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'sale_id' })
  sale: SaleEntity;
  @Column({ type: 'varchar', default: 'cash' }) method: string;
  @Column({ type: 'varchar', length: 3 }) currency: string;
  @Column({ type: 'varchar', length: 500, nullable: true }) reference:
    | string
    | null;
  /** Desglose histórico del proveedor; NULL para efectivo/transferencia. */
  @Column({ name: 'card_payment', type: 'jsonb', nullable: true })
  cardPayment: Record<string, unknown> | null;
  /** NULL = histórico/sin redondeo; cero conserva la elección activa. */
  @Column({ name: 'cash_rounding_minor', type: 'integer', nullable: true })
  cashRoundingMinor: number | null;
  @Column({ name: 'amount_minor', type: 'bigint' }) amountMinor: string;
  @Column({ name: 'received_minor', type: 'bigint' }) receivedMinor: string;
  @Column({ name: 'change_minor', type: 'bigint' }) changeMinor: string;
}
