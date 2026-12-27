import { keys, obj, text, uuid, version, fail } from './validation';
import { DeviceProfile, parseDeviceProfile } from './device_profile';

export interface DeviceError {
  readonly contract_version: number;
  readonly code: string;
  readonly request_id: string | null;
  readonly current_profile: DeviceProfile | null;
  readonly retry_after_seconds: number | null;
}
export function parseDeviceError(value: unknown): DeviceError {
  const j = obj(value);
  keys(j, [
    'contract_version',
    'code',
    'request_id',
    'current_profile',
    'retry_after_seconds',
  ]);
  const retry = j['retry_after_seconds'];
  if (
    retry !== null &&
    (typeof retry !== 'number' ||
      !Number.isInteger(retry) ||
      retry < 0 ||
      retry > 300)
  )
    fail();
  return {
    contract_version: version(j['contract_version']),
    code: text(j['code'], 80),
    request_id: j['request_id'] === null ? null : uuid(j['request_id']),
    current_profile:
      j['current_profile'] === null
        ? null
        : parseDeviceProfile(j['current_profile']),
    retry_after_seconds: retry as number | null,
  };
}
