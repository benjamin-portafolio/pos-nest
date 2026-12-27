import { Entity, PrimaryColumn, Column } from 'typeorm';
/** Mapeo técnico. DDL, FK, checks e índices se instalan exclusivamente por migración. */
@Entity({ name: 'device_profiles', synchronize: false })
export class DeviceProfileEntity {
  @PrimaryColumn({ type: 'uuid' }) registry_id: string;
  @PrimaryColumn({ type: 'text', collation: 'C' }) device_id: string;
  @Column({ type: 'text', collation: 'C' }) platform: string;
  @Column({ type: 'smallint' }) model_key_version: number;
  @Column({ type: 'text', collation: 'C' }) model_key: string;
  @Column({ type: 'text', nullable: true }) manufacturer: string | null;
  @Column({ type: 'text', nullable: true }) model_code: string | null;
  @Column({ type: 'text', nullable: true }) reported_model_label: string | null;
  @Column({ type: 'text' }) model_label: string;
  @Column({ type: 'bigint' }) model_sequence: string;
  @Column({ type: 'text', nullable: true }) custom_name: string | null;
  @Column({ type: 'bigint' }) profile_revision: string;
  @Column({ type: 'timestamptz' }) created_at: Date;
  @Column({ type: 'timestamptz' }) updated_at: Date;
}
