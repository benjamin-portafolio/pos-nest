import { HttpException } from '@nestjs/common';
import type { DeviceProfile } from './dto/device_profile';

export function deviceErrorBody(
  code: string,
  request_id: string | null = null,
  current_profile: DeviceProfile | null = null,
  retry_after_seconds: number | null = null,
) {
  return {
    contract_version: 1,
    code,
    request_id,
    current_profile,
    retry_after_seconds,
  };
}
export function deviceError(
  status: number,
  code: string,
  requestId: string | null = null,
  profile: DeviceProfile | null = null,
): never {
  throw new HttpException(deviceErrorBody(code, requestId, profile), status);
}
