/** Internal Code 128 data, not a GS1 GTIN. All identifiers stay strings. */
export const BARCODE_PREFIX = '2900000000000000';
export const BARCODE_LIMIT = 9999999999999999n;
export function internalBarcode(value: bigint): string {
  if (value < 1n || value > BARCODE_LIMIT)
    throw new Error('Espacio de códigos agotado.');
  return BARCODE_PREFIX + value.toString().padStart(16, '0');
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
