import {
  Check,
  Column,
  Entity,
  ForeignKey,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { SyncProjectionEntity } from './sync-projection.entity';
import { SupplierEntity } from './supplier.entity';

/** Una frontera de concurrencia para el orden predeterminado de cada proveedor. */
@Entity({ name: 'supplier_order_layouts' })
@Unique('ux_supplier_order_layout_supplier', ['supplierId'])
@ForeignKey(() => SupplierEntity, ['supplierId'], ['id'], {
  onDelete: 'RESTRICT',
})
@Check('ck_supplier_order_layout_identity', 'id = supplier_id')
@Check('ck_supplier_order_layout_version', 'version >= 1')
export class SupplierOrderLayoutEntity extends SyncProjectionEntity {
  @PrimaryColumn('uuid') id: string;
  @Column({
    name: 'supplier_id',
    type: 'uuid',
    comment: 'Proveedor propietario; coincide con id.',
  })
  supplierId: string;
}
