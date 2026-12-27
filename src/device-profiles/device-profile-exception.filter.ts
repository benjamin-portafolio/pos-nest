import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ContractError } from './dto/validation';
import { deviceErrorBody } from './device-profile-error';

@Catch()
export class DeviceProfileExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const req = host.switchToHttp().getRequest<Request>();
    const id =
      typeof req.body?.request_id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
        req.body.request_id,
      )
        ? req.body.request_id
        : null;
    let status = 503,
      body = deviceErrorBody('registry_unavailable', id);
    if (error instanceof ContractError) {
      status =
        error.code === 'name_too_long'
          ? 422
          : error.code === 'unsupported_contract'
            ? 426
            : 400;
      body = deviceErrorBody(error.code, id);
    } else if (error instanceof HttpException) {
      status = error.getStatus();
      const old = error.getResponse() as any;
      const code =
        old.code === 'client_upgrade_required'
          ? 'unsupported_contract'
          : old.code === 'bootstrap_required'
            ? 'profile_authorization_required'
            : old.code;
      if (typeof code === 'string')
        body = {
          ...deviceErrorBody(code, id),
          ...(old.contract_version === 1 ? old : {}),
        };
    }
    res.setHeader('Cache-Control', 'no-store');
    if (status === 429) {
      body.retry_after_seconds = 60;
      res.setHeader('Retry-After', '60');
    }
    res.status(status).json(body);
  }
}
