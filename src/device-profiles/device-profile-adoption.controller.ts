import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
  UseFilters,
} from '@nestjs/common';
import type { Request } from 'express';
import { DeviceProfileAdoptionService } from './device-profile-adoption.service';
import { DeviceProfileExceptionFilter } from './device-profile-exception.filter';
import { profileAccess } from './device-profile.controller';

@Controller('sync/device-profile-adoptions')
@UseFilters(DeviceProfileExceptionFilter)
export class DeviceProfileAdoptionController {
  constructor(private readonly adoptions: DeviceProfileAdoptionService) {}
  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  request(
    @Headers() h: Record<string, string>,
    @Body() b: unknown,
    @Req() req: Request,
  ) {
    return this.adoptions.request(
      profileAccess(h),
      b,
      req.socket.remoteAddress ?? 'unknown',
    );
  }
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  status(@Headers() h: Record<string, string>, @Param('id') id: string) {
    return this.adoptions.status(profileAccess(h), id);
  }
}
