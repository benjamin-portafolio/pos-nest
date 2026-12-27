import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Post,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { RecoveryAdminGuard } from '../recovery/recovery-admin.guard';
import { DeviceProfileAdministrationService } from './device-profile-administration.service';
import { DeviceProfileExceptionFilter } from './device-profile-exception.filter';

@Controller('recovery-admin/device-profiles')
@UseGuards(RecoveryAdminGuard)
@UseFilters(DeviceProfileExceptionFilter)
export class DeviceProfileAdministrationController {
  constructor(private readonly admin: DeviceProfileAdministrationService) {}
  @Get('status')
  @Header('Cache-Control', 'no-store')
  status(@Headers() h: Record<string, string>) {
    return this.admin.status({
      protocol: h['x-pos-protocol'],
      server: h['x-pos-server'],
      generation: h['x-pos-generation'],
    });
  }
  @Post('actions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  execute(@Headers() h: Record<string, string>, @Body() b: unknown) {
    return this.admin.execute(
      {
        protocol: h['x-pos-protocol'],
        server: h['x-pos-server'],
        generation: h['x-pos-generation'],
      },
      b,
    );
  }
}
