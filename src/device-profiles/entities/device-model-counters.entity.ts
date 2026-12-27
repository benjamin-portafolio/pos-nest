import { Entity, PrimaryColumn, Column } from 'typeorm';
/** Mapeo técnico. DDL, FK, checks e índices se instalan exclusivamente por migración. */
@Entity({ name: 'device_model_counters', synchronize: false })
export class DeviceModelCounterEntity {
  @PrimaryColumn({ type: 'uuid' }) registry_id: string;
  @PrimaryColumn({ type: 'smallint' }) model_key_version: number;
  @PrimaryColumn({ type: 'text', collation: 'C' }) model_key: string;
  @Column({ type: 'bigint' }) last_assigned: string;
}
