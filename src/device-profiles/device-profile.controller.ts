import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Patch,
  Post,
  Query,
  UseFilters,
} from '@nestjs/common';
import { DeviceProfileService } from './device-profile.service';
import { DeviceProfileExceptionFilter } from './device-profile-exception.filter';

export function profileAccess(h: Record<string, string>) {
  return {
    protocol: h['x-pos-protocol'],
    server: h['x-pos-server'],
    generation: h['x-pos-generation'],
    device: h['x-pos-device'],
    token: /^Bearer [0-9a-f]{64}$/.test(h.authorization ?? '')
      ? h.authorization.slice(7)
      : undefined,
  };
}

@Controller('sync/devices')
@UseFilters(DeviceProfileExceptionFilter)
export class DeviceProfileController {
  constructor(private readonly profiles: DeviceProfileService) {}
  @Post('self/register')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  register(@Headers() h: Record<string, string>, @Body() b: unknown) {
    return this.profiles.mutate(profileAccess(h), 'register', b);
  }
  @Get('self')
  @Header('Cache-Control', 'no-store')
  self(@Headers() h: Record<string, string>) {
    return this.profiles.self(profileAccess(h));
  }
  @Patch('self')
  @Header('Cache-Control', 'no-store')
  edit(@Headers() h: Record<string, string>, @Body() b: unknown) {
    return this.profiles.mutate(profileAccess(h), 'edit', b);
  }
  @Get()
  @Header('Cache-Control', 'no-store')
  directory(@Headers() h: Record<string, string>, @Query() q: unknown) {
    return this.profiles.directory(profileAccess(h), q);
  }
}
