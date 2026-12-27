import {
  alias,
  canonicalModel,
  decimal,
  fail,
  keys,
  obj,
  text,
  version,
} from './validation';
import { DeviceScope, parseDeviceScope } from './device_scope';
import { DeviceMetadata, parseDeviceMetadata } from './device_metadata';

export interface DeviceProfile {
  readonly contract_version: number;
  readonly scope: DeviceScope;
  readonly device_id: string;
  readonly metadata: DeviceMetadata;
  readonly model_key_version: number;
  readonly model_key: string;
  readonly model_label: string;
  readonly model_sequence: string;
  readonly automatic_name: string;
  readonly custom_name: string | null;
  readonly display_name: string;
  readonly profile_revision: string;
}
export function parseDeviceProfile(value: unknown): DeviceProfile {
  const j = obj(value);
  keys(
    j,
    [
      'contract_version',
      'scope',
      'device_id',
      'metadata',
      'model_key_version',
      'model_key',
      'model_label',
      'model_sequence',
      'automatic_name',
      'custom_name',
      'display_name',
      'profile_revision',
    ],
    false,
  );
  const result: DeviceProfile = {
    contract_version: version(j['contract_version']),
    scope: parseDeviceScope(j['scope']),
    device_id: text(j['device_id']),
    metadata: parseDeviceMetadata(j['metadata']),
    model_key_version: version(j['model_key_version']),
    model_key: text(j['model_key'], 2048),
    model_label: text(j['model_label'], 201),
    model_sequence: decimal(j['model_sequence']),
    automatic_name: text(j['automatic_name'], 222),
    custom_name: alias(j['custom_name']),
    display_name: text(j['display_name'], 222),
    profile_revision: decimal(j['profile_revision']),
  };
  const model = canonicalModel(result.metadata);
  if (
    result.model_key !== model.model_key ||
    result.model_label !== model.model_label ||
    result.automatic_name !==
      `${result.model_label} #${result.model_sequence}` ||
    result.display_name !== (result.custom_name ?? result.automatic_name)
  )
    fail();
  return result;
}
