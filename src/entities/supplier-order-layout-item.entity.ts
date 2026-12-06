import {
  Check,
  Column,
  Entity,
  ForeignKey,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { SupplierOrderLayoutEntity } from './supplier-order-layout.entity';
import { ProductVariantEntity } from './product-variant.entity';

/** Hijo reemplazable sin versión propia; comparte la base del layout. */
@Entity({ name: 'supplier_order_layout_items' })
@ForeignKey(() => SupplierOrderLayoutEntity, ['layoutId'], ['id'], {
  onDelete: 'CASCADE',
})
@ForeignKey(() => ProductVariantEntity, ['variantId'], ['id'], {
  onDelete: 'RESTRICT',
})
@Unique('ux_supplier_order_layout_position', ['layoutId', 'position'])
@Check(
  'ck_supplier_order_layout_position',
  'position BETWEEN 0 AND 9007199254740991',
)
export class SupplierOrderLayoutItemEntity {
  @PrimaryColumn('uuid', { name: 'layout_id' }) layoutId: string;
  @PrimaryColumn('uuid', { name: 'variant_id' }) variantId: string;
  @Column({
    type: 'bigint',
    comment: 'Posición visual dentro del proveedor; no identifica la variante.',
  })
  position: string;
}
