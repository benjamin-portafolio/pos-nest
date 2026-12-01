import {
  Body,
  Controller,
  Headers,
  Post,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { BarcodeReservationService } from './barcode-reservation.service';
import { ServerStateService } from '../recovery/server-state.service';
@Controller('sync/barcodes')
export class BarcodeController {
  constructor(
    private readonly reservations: BarcodeReservationService,
    private readonly state: ServerStateService,
  ) {}
  @Post('reserve')
  reserve(
    @Body()
    body: {
      installation_id: string;
      request_id: string;
      kind: 'single' | 'block';
    },
    @Headers() h: Record<string, string>,
  ) {
    if (
      !body ||
      typeof body.installation_id !== 'string' ||
      typeof body.request_id !== 'string'
    )
      throw new BadRequestException('Reserva inválida.');
    return this.state.business(
      {
        protocol: h['x-pos-protocol'],
        server: h['x-pos-server'],
        generation: h['x-pos-generation'],
        device: h['x-pos-device'],
        token: h.authorization?.replace(/^Bearer /, ''),
      },
      async (_s, rawBinding) => {
        const b = rawBinding as { device_id: string } | null;
        if (b && b.device_id !== body.installation_id)
          throw new ForbiddenException('Instalación ajena.');
        return this.reservations.reserve(
          body.installation_id,
          body.request_id,
          body.kind,
        );
      },
    );
  }
}
