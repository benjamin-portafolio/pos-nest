import { keys, obj, uuid } from './validation';

export interface DeviceScope {
  readonly registry_id: string;
  readonly server_instance_id: string;
  readonly generation_id: string;
}
export function parseDeviceScope(value: unknown): DeviceScope {
  const j = obj(value);
  keys(j, ['registry_id', 'server_instance_id', 'generation_id'], true);
  const result: DeviceScope = {
    registry_id: uuid(j['registry_id']),
    server_instance_id: uuid(j['server_instance_id']),
    generation_id: uuid(j['generation_id']),
  };
  return result;
}
