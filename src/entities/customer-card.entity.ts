import {
  Entity,
  PrimaryColumn,
  Column,
  Check,
  Unique,
  ForeignKey,
} from 'typeorm';
import { SyncProjectionEntity } from './sync-projection.entity';
import { CustomerCardBatchEntity } from './customer-card-batch.entity';
/** Tarjeta emitida; su titular se conserva en customer_card_assignments. */
@Entity({ name: 'customer_cards' })
@Unique('ux_customer_card_code', ['code'])
@Unique('ux_customer_card_position', ['batchId', 'position'])
@ForeignKey(() => CustomerCardBatchEntity, ['batchId'], ['id'], {
  onDelete: 'RESTRICT',
})
@Check('ck_customer_card_code', "code ~ '^TC([0-9]{12}|[0-9]{24})$'")
@Check('ck_customer_card_position', 'position BETWEEN 0 AND 199')
@Check('ck_customer_card_version', 'version = 1')
export class CustomerCardEntity extends SyncProjectionEntity {
  @PrimaryColumn('uuid') id: string;
  @Column({
    name: 'batch_id',
    type: 'uuid',
    comment: 'Lote propietario, no se liberan sus códigos.',
  })
  batchId: string;
  @Column({
    type: 'text',
    comment:
      'Código TC y 12 dígitos aleatorios (24 en tarjetas anteriores), independiente de productos.',
  })
  code: string;
  @Column({ type: 'integer', comment: 'Posición estable base cero.' })
  position: number;
}
