import { decimal, keys, obj, uuid, version } from './validation';
import { DeviceProfile, parseDeviceProfile } from './device_profile';

export interface DeviceConfirmation {
  readonly contract_version: number;
  readonly request_id: string;
  readonly local_revision: string;
  readonly profile: DeviceProfile;
  readonly directory_revision: string;
}
export function parseDeviceConfirmation(value: unknown): DeviceConfirmation {
  const j = obj(value);
  keys(
    j,
    [
      'contract_version',
      'request_id',
      'local_revision',
      'profile',
      'directory_revision',
    ],
    false,
  );
  const result: DeviceConfirmation = {
    contract_version: version(j['contract_version']),
    request_id: uuid(j['request_id']),
    local_revision: decimal(j['local_revision']),
    profile: parseDeviceProfile(j['profile']),
    directory_revision: decimal(j['directory_revision']),
  };
  return result;
}
