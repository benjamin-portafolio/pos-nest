import { parseDeviceProfile } from './dto/device_profile';
import type { DeviceProfile } from './dto/device_profile';

/** Valida captura congelada; nunca normaliza silenciosamente datos persistidos. */
export function deviceProfileFromRow(row: any, scope: any): DeviceProfile {
  const automatic = `${row.model_label} #${row.model_sequence}`;
  const result = parseDeviceProfile({
    contract_version: 1,
    scope,
    device_id: row.device_id,
    metadata: {
      platform: row.platform,
      manufacturer: row.manufacturer,
      model_code: row.model_code,
      model_label: row.reported_model_label,
    },
    model_key_version: row.model_key_version,
    model_key: row.model_key,
    model_label: row.model_label,
    model_sequence: String(row.model_sequence),
    automatic_name: automatic,
    custom_name: row.custom_name,
    display_name: row.custom_name ?? automatic,
    profile_revision: String(row.profile_revision),
  });
  if (
    result.metadata.manufacturer !== row.manufacturer ||
    result.metadata.model_code !== row.model_code ||
    result.metadata.model_label !== row.reported_model_label ||
    result.custom_name !== row.custom_name
  )
    throw new Error('Noncanonical stored profile');
  return result;
}
