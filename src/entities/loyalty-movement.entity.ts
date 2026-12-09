import {
  Entity,
  PrimaryColumn,
  Column,
  ForeignKey,
  Index,
  Check,
} from 'typeorm';
import { SyncProjectionEntity } from './sync-projection.entity';
import { SaleEntity } from './sale.entity';
import { ClienteEntity } from './cliente.entity';
@Entity('loyalty_movements')
@ForeignKey(() => SaleEntity, ['saleId'], ['id'], { onDelete: 'RESTRICT' })
@ForeignKey(() => ClienteEntity, ['clienteId'], ['id'], {
  onDelete: 'RESTRICT',
})
@Index('ix_loyalty_customer', ['clienteId', 'occurredAtMs', 'id'])
@Check('ck_loyalty_kind', "kind IN ('earn','reverse')")
@Check(
  'ck_loyalty_state',
  "state IN ('available','credit_pending','card_conflict','program_conflict')",
)
@Check('ck_loyalty_version', 'version = 1')
@Check('ck_loyalty_atoms', 'points_atoms = trunc(points_atoms)')
export class LoyaltyMovementEntity extends SyncProjectionEntity {
  /** Source confirmation/return event UUID; replay cannot create a second award. */
  @PrimaryColumn('uuid') id: string;
  @Column('uuid', { name: 'sale_id' }) saleId: string;
  @Column('uuid', { name: 'cliente_id' }) clienteId: string;
  @Column('text') kind: string;
  /** Exact scaled integer (1e8 atoms per point); no float or bigint overflow. */
  @Column('numeric', { name: 'points_atoms', scale: 0 }) pointsAtoms: string;
  @Column('text') state: string;
  @Column('boolean', { name: 'partial_cost' }) partialCost: boolean;
  @Column('bigint', { name: 'occurred_at_ms' }) occurredAtMs: string;
}
