// Contrato S1 rev. 2. No transporte, entidades ni acceso a bases.
export class ContractError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
export const fail = (code = 'invalid_contract'): never => {
  throw new ContractError(code);
};
export function obj(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail();
  return v as Record<string, unknown>;
}
export function keys(
  v: Record<string, unknown>,
  required: string[],
  strict = false,
): void {
  if (
    required.some((k) => !Object.hasOwn(v, k)) ||
    (strict && Object.keys(v).some((k) => !required.includes(k)))
  )
    fail();
}
export function text(v: unknown, max = 120): string {
  if (
    typeof v !== 'string' ||
    !v ||
    [...v].length > max ||
    [...v].some((c) => forbidden(c.codePointAt(0)!))
  )
    return fail();
  return v;
}
export function uuid(v: unknown): string {
  const s = text(v, 36);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s))
    return fail();
  return s;
}
export function decimal(v: unknown, zero = false): string {
  if (
    typeof v !== 'string' ||
    !/^(0|[1-9][0-9]{0,18})$/.test(v) ||
    BigInt(v) > 9223372036854775807n ||
    (!zero && v === '0')
  )
    return fail();
  return v;
}
export function version(v: unknown): number {
  if (v !== 1) return fail('unsupported_contract');
  return 1;
}
const ws = '[\\u0020\\u00a0\\u1680\\u2000-\\u200a\\u202f\\u205f\\u3000]';
const trim = (s: string): string =>
  s.replace(new RegExp('^' + ws + '+|' + ws + '+$', 'g'), '');
export const fold = (s: string): string =>
  s.replace(/[A-Z]/g, (c) => c.toLowerCase());
function forbidden(c: number): boolean {
  return (
    c <= 0x1f ||
    (c >= 0x7f && c <= 0x9f) ||
    (c >= 0xd800 && c <= 0xdfff) ||
    [
      0xad, 0x61c, 0x200b, 0x200e, 0x200f, 0x2028, 0x2029, 0x2060, 0xfeff,
    ].includes(c) ||
    (c >= 0x202a && c <= 0x202e) ||
    (c >= 0x2066 && c <= 0x2069)
  );
}
export function alias(v: unknown): string | null {
  if (v === null) return null;
  if (
    typeof v !== 'string' ||
    [...v].length > 1024 ||
    [...v].some((c) => forbidden(c.codePointAt(0)!))
  )
    return fail('invalid_name');
  const s = trim(v.normalize('NFC'));
  if ([...s].length > 80) return fail('name_too_long');
  return s || null;
}
export function metadataText(v: unknown, max: number): string | null {
  if (v === null) return null;
  if (
    typeof v !== 'string' ||
    [...v].length > 1024 ||
    [...v].some((c) => forbidden(c.codePointAt(0)!))
  )
    return fail('invalid_metadata');
  const s = trim(v.normalize('NFC')).replace(new RegExp(ws + '+', 'g'), ' ');
  if ([...s].length > max) return fail('invalid_metadata');
  if (
    [
      '',
      'unknown',
      'null',
      'undefined',
      'n/a',
      'not specified',
      'default string',
      'to be filled by o.e.m.',
      'system product name',
    ].includes(fold(s))
  )
    return null;
  return s;
}
export const fallbacks: Record<string, string> = {
  android: 'Equipo Android',
  ios: 'Equipo iOS',
  macos: 'Equipo macOS',
  windows: 'Equipo Windows',
  unknown: 'Dispositivo',
};
export function canonicalModel(m: {
  platform: string;
  manufacturer: string | null;
  model_code: string | null;
  model_label: string | null;
}) {
  if (!Object.hasOwn(fallbacks, m.platform)) return fail('invalid_metadata');
  const code = m.model_code,
    maker = code ? m.manufacturer : null;
  const label = code ? (m.model_label ?? code) : fallbacks[m.platform];
  const prefixed =
    code &&
    maker &&
    fold(label) !== fold(maker) &&
    !fold(label).startsWith(fold(maker) + ' ')
      ? maker + ' ' + label
      : label;
  return {
    model_key_version: 1,
    model_key: JSON.stringify([
      1,
      m.platform,
      code ? 'known' : 'unknown',
      maker === null ? null : fold(maker),
      code === null ? null : fold(code),
    ]),
    model_label: prefixed,
  };
}
export function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
export function cursor(v: unknown): string | null {
  if (v === null) return null;
  const s = text(v, 2048);
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return fail();
  return s;
}
