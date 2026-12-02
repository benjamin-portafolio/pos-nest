/** Internal Code 128 data, not a GS1 GTIN. Preserve old identifiers verbatim. */
export const BARCODE_PREFIX = '2900000000000000';
export const BARCODE_LIMIT = 9999999999999999n;
export const COMPACT_BARCODE_LIMIT = 99999999n;
export type BarcodeFormatVersion = 1 | 2;
export function barcodeFormatVersion(value: unknown): BarcodeFormatVersion {
  if (value == null) return 1; // historical receipts and older clients
  if (value !== 1 && value !== 2)
    throw new Error('Formato de código incompatible.');
  return value;
}
export function barcodeLimit(version: BarcodeFormatVersion): bigint {
  return version === 2 ? COMPACT_BARCODE_LIMIT : BARCODE_LIMIT;
}
export function barcodeBlockSize(version: BarcodeFormatVersion): bigint {
  return version === 2 ? 100n : 1000n;
}
export function internalBarcode(
  value: bigint,
  version: BarcodeFormatVersion = 1,
): string {
  if (value < 1n || value > barcodeLimit(version))
    throw new Error('Espacio de códigos agotado.');
  return version === 2
    ? '2900' + value.toString().padStart(8, '0')
    : BARCODE_PREFIX + value.toString().padStart(16, '0');
}
export function serverBarcodeIdentity(
  code: string,
): { value: bigint; version: BarcodeFormatVersion } | null {
  if (/^2900[0-9]{8}$/.test(code))
    return { value: BigInt(code.slice(4)), version: 2 };
  if (/^2900000000000000[0-9]{16}$/.test(code))
    return { value: BigInt(code.slice(16)), version: 1 };
  return null;
}
export function reservedBarcode(code: string): boolean {
  return /^(290[01][0-9]{28}|2900[0-9]{8}|29[0-9]{16})$/.test(code);
}
export type BarcodeSource = 'generated' | 'scanned' | 'manual' | 'unknown';
export function barcodeSource(
  code: string | null,
  source: unknown,
): BarcodeSource | null {
  if (
    source != null &&
    !['generated', 'scanned', 'manual', 'unknown'].includes(source as string)
  )
    throw new Error('barcode_source inválido.');
  if (!code) {
    if (source != null)
      throw new Error('Sin código, barcode_source debe ser null.');
    return null;
  }
  return (source ?? 'unknown') as BarcodeSource;
}
