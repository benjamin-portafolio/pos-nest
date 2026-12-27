import { cursor, decimal, fail, keys, obj, same, version } from './validation';
import { DeviceScope, parseDeviceScope } from './device_scope';
import { DeviceProfile, parseDeviceProfile } from './device_profile';

export interface DeviceDirectory {
  readonly contract_version: number;
  readonly scope: DeviceScope;
  readonly directory_revision: string;
  readonly items: DeviceProfile[];
  readonly next_cursor: string | null;
}
export function parseDeviceDirectory(value: unknown): DeviceDirectory {
  const j = obj(value);
  keys(
    j,
    ['contract_version', 'scope', 'directory_revision', 'items', 'next_cursor'],
    false,
  );
  const result: DeviceDirectory = {
    contract_version: version(j['contract_version']),
    scope: parseDeviceScope(j['scope']),
    directory_revision: decimal(j['directory_revision'], true),
    items: Array.isArray(j['items'])
      ? j['items'].map(parseDeviceProfile)
      : fail(),
    next_cursor: cursor(j['next_cursor']),
  };
  if (
    result.items.length > 100 ||
    new Set(result.items.map((p) => p.device_id)).size !==
      result.items.length ||
    result.items.some((p) => !same(p.scope, result.scope)) ||
    (result.next_cursor !== null && result.items.length === 0)
  )
    fail();
  return result;
}
