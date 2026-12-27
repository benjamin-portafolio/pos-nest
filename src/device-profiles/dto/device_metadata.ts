import { canonicalModel, keys, metadataText, obj, text } from './validation';

export interface DeviceMetadata {
  readonly platform: string;
  readonly manufacturer: string | null;
  readonly model_code: string | null;
  readonly model_label: string | null;
}
export function parseDeviceMetadata(value: unknown): DeviceMetadata {
  const j = obj(value);
  keys(j, ['platform', 'manufacturer', 'model_code', 'model_label'], true);
  const result: DeviceMetadata = {
    platform: text(j['platform']),
    manufacturer: metadataText(j['manufacturer'], 80),
    model_code: metadataText(j['model_code'], 120),
    model_label: metadataText(j['model_label'], 120),
  };
  canonicalModel(result);
  return result;
}
