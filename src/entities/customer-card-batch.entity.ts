import { Entity, PrimaryColumn, Column, Check, Unique } from 'typeorm';
import { SyncProjectionEntity } from './sync-projection.entity';
/** Intención emitida, inmutable; no contiene PDF binario. */
@Entity({ name: 'customer_card_batches' })
@Unique('ux_customer_card_intent', ['intentId'])
@Check('ck_customer_card_intent', 'id = intent_id')
@Check('ck_customer_card_batch_count', 'card_count BETWEEN 1 AND 200')
@Check('ck_customer_card_batch_version', 'version = 1')
export class CustomerCardBatchEntity extends SyncProjectionEntity {
  @PrimaryColumn('uuid') id: string;
  @Column({
    name: 'intent_id',
    type: 'uuid',
    comment: 'Identidad persistente del intento, igual a id.',
  })
  intentId: string;
  @Column({
    name: 'snapshot_json',
    type: 'text',
    comment: 'Comercio, papel, textos y versión de diseño congelados.',
  })
  snapshotJson: string;
  @Column({
    name: 'occurred_at_ms',
    type: 'bigint',
    comment: 'Momento UTC de la intención, milisegundos.',
  })
  occurredAtMs: string;
  @Column({
    name: 'device_id',
    type: 'text',
    comment: 'Instalación emisora; no acredita impresión.',
  })
  deviceId: string;
  @Column({
    name: 'card_count',
    type: 'integer',
    comment: 'Recuento inmutable de tarjetas, 1 a 200.',
  })
  cardCount: number;
}
