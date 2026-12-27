import { Entity, PrimaryColumn, Column } from 'typeorm';
/** Mapeo técnico. DDL, FK, checks e índices se instalan exclusivamente por migración. */
@Entity({ name: 'device_profile_adoptions', synchronize: false })
export class DeviceProfileAdoptionEntity {
  @PrimaryColumn({ type: 'uuid' }) request_id: string;
  @Column({ type: 'uuid' }) registry_id: string;
  @Column({ type: 'uuid' }) server_instance_id: string;
  @Column({ type: 'uuid' }) generation_id: string;
  @Column({ type: 'text', collation: 'C' }) device_id: string;
  @Column({ type: 'char', length: 64, collation: 'C' }) token_hash: string;
  @Column({ type: 'text' }) state: string;
  @Column({ type: 'timestamptz' }) expires_at: Date;
  @Column({ type: 'timestamptz' }) created_at: Date;
  @Column({ type: 'timestamptz', nullable: true }) approved_at: Date | null;
  @Column({ type: 'text', nullable: true }) approved_by: string | null;
  @Column({ type: 'text', nullable: true }) reason: string | null;
}
