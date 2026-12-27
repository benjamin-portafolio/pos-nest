import { Entity, PrimaryColumn, Column } from 'typeorm';
/** Mapeo técnico. DDL, FK, checks e índices se instalan exclusivamente por migración. */
@Entity({ name: 'device_profile_requests', synchronize: false })
export class DeviceProfileRequestEntity {
  @PrimaryColumn({ type: 'uuid' }) registry_id: string;
  @PrimaryColumn({ type: 'text', collation: 'C' }) device_id: string;
  @PrimaryColumn({ type: 'uuid' }) request_id: string;
  @Column({ type: 'text' }) operation: string;
  @Column({ type: 'text' }) request_canonical: string;
  @Column({ type: 'smallint' }) http_status: number;
  @Column({ type: 'jsonb' }) response_json: Record<string, unknown>;
  @Column({ type: 'timestamptz' }) created_at: Date;
}
