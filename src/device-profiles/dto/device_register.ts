import { decimal, keys, obj, uuid, version } from './validation';
import { DeviceScope, parseDeviceScope } from './device_scope';
import { DeviceMetadata, parseDeviceMetadata } from './device_metadata';

export interface DeviceRegister {
  readonly contract_version: number;
  readonly request_id: string;
  readonly local_revision: string;
  readonly scope: DeviceScope;
  readonly metadata: DeviceMetadata;
}
export function parseDeviceRegister(value: unknown): DeviceRegister {
  const j = obj(value);
  keys(
    j,
    ['contract_version', 'request_id', 'local_revision', 'scope', 'metadata'],
    true,
  );
  const result: DeviceRegister = {
    contract_version: version(j['contract_version']),
    request_id: uuid(j['request_id']),
    local_revision: decimal(j['local_revision']),
    scope: parseDeviceScope(j['scope']),
    metadata: parseDeviceMetadata(j['metadata']),
  };
  return result;
}
