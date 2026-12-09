import {
  Entity,
  PrimaryColumn,
  Column,
  ForeignKey,
  Unique,
  Check,
} from 'typeorm';
import { SyncProjectionEntity } from './sync-projection.entity';
import { CustomerCardEntity } from './customer-card.entity';
import { ClienteEntity } from './cliente.entity';
@Entity('customer_card_assignments')
@Unique('ux_customer_card_assignment', ['cardId'])
@ForeignKey(() => CustomerCardEntity, ['cardId'], ['id'], {
  onDelete: 'RESTRICT',
})
@ForeignKey(() => ClienteEntity, ['clienteId'], ['id'], {
  onDelete: 'RESTRICT',
})
@Check('ck_customer_card_assignment_identity', 'id = card_id')
@Check('ck_customer_card_assignment_version', 'version = 1')
export class CustomerCardAssignmentEntity extends SyncProjectionEntity {
  @PrimaryColumn('uuid') id: string;
  /** One immutable owner per issued card. */
  @Column('uuid', { name: 'card_id' }) cardId: string;
  @Column('uuid', { name: 'cliente_id' }) clienteId: string;
}
