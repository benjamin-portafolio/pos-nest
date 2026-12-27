import { alias, decimal, keys, obj, uuid, version } from './validation';
import { DeviceScope, parseDeviceScope } from './device_scope';

export interface DeviceEdit {
  readonly contract_version: number;
  readonly request_id: string;
  readonly local_revision: string;
  readonly scope: DeviceScope;
  readonly expected_profile_revision: string;
  readonly custom_name: string | null;
}
export function parseDeviceEdit(value: unknown): DeviceEdit {
  const j = obj(value);
  keys(
    j,
    [
      'contract_version',
      'request_id',
      'local_revision',
      'scope',
      'expected_profile_revision',
      'custom_name',
    ],
    true,
  );
  const result: DeviceEdit = {
    contract_version: version(j['contract_version']),
    request_id: uuid(j['request_id']),
    local_revision: decimal(j['local_revision']),
    scope: parseDeviceScope(j['scope']),
    expected_profile_revision: decimal(j['expected_profile_revision']),
    custom_name: alias(j['custom_name']),
  };
  return result;
}
