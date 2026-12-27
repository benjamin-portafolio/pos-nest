import { Entity, PrimaryColumn, Column } from 'typeorm';
/** Mapeo técnico. DDL, FK, checks e índices se instalan exclusivamente por migración. */
@Entity({ name: 'device_registry_state', synchronize: false })
export class DeviceRegistryStateEntity {
  @PrimaryColumn({ type: 'boolean' }) singleton: boolean;
  @Column({ type: 'uuid' }) registry_id: string;
  @Column({ type: 'bigint' }) directory_revision: string;
  @Column({ type: 'text', collation: 'C' }) status: string;
  @Column({ type: 'timestamptz' }) created_at: Date;
}
