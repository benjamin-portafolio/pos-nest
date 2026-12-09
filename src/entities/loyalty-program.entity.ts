import { Entity, PrimaryColumn, Column, Check } from 'typeorm';
import { SyncProjectionEntity } from './sync-projection.entity';
/** Configuración versionada; el libro de puntos conserva su ejecución histórica. */
@Entity({ name: 'loyalty_programs' })
@Check(
  'ck_loyalty_program_identity',
  "id = '00000000-0000-4000-8000-000000000001'::uuid",
)
@Check('ck_loyalty_program_version', 'version >= 1')
export class LoyaltyProgramEntity extends SyncProjectionEntity {
  @PrimaryColumn('uuid') id: string;
  @Column({
    name: 'program_json',
    type: 'text',
    nullable: true,
    comment: 'Snapshot canónico; null significa sin configurar.',
  })
  programJson: string | null;
}
