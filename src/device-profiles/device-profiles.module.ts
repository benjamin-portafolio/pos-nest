import { Module } from '@nestjs/common';
import { ServerStateService } from '../recovery/server-state.service';
import { RecoveryAdminGuard } from '../recovery/recovery-admin.guard';
import { DeviceProfileService } from './device-profile.service';
import { DeviceProfileAccessService } from './device-profile-access.service';
import { DeviceProfileRegistryService } from './device-profile-registry.service';
import { DeviceProfileAdoptionService } from './device-profile-adoption.service';
import { DeviceProfileAdministrationService } from './device-profile-administration.service';
import { DeviceProfileController } from './device-profile.controller';
import { DeviceProfileAdoptionController } from './device-profile-adoption.controller';
import { DeviceProfileAdministrationController } from './device-profile-administration.controller';

@Module({
  controllers: [
    DeviceProfileController,
    DeviceProfileAdoptionController,
    DeviceProfileAdministrationController,
  ],
  providers: [
    ServerStateService,
    RecoveryAdminGuard,
    DeviceProfileRegistryService,
    DeviceProfileAccessService,
    DeviceProfileService,
    DeviceProfileAdoptionService,
    DeviceProfileAdministrationService,
  ],
  exports: [DeviceProfileRegistryService],
})
export class DeviceProfilesModule {}
