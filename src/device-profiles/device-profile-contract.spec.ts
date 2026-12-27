import { readFileSync } from 'node:fs';
import { alias, canonicalModel, ContractError } from './dto/validation';
import { parseDeviceMetadata } from './dto/device_metadata';
import { parseDeviceRegister } from './dto/device_register';
import { parseDeviceEdit } from './dto/device_edit';
import { parseDeviceProfile } from './dto/device_profile';
import { parseDeviceConfirmation } from './dto/device_confirmation';
import { parseDeviceDirectory } from './dto/device_directory';
import { parseDeviceError } from './dto/device_error';
import { deviceProfileRuntimeCompatible } from './device-profile-runtime';
const fixtures = JSON.parse(
  readFileSync('test/fixtures/device-profiles/s1.json', 'utf8'),
);
const parsers = {
  alias,
  register: parseDeviceRegister,
  edit: parseDeviceEdit,
  profile: parseDeviceProfile,
  confirmation: parseDeviceConfirmation,
  directory: parseDeviceDirectory,
  error: parseDeviceError,
  model: (v: unknown) => {
    const m = parseDeviceMetadata(v);
    return { metadata: m, ...canonicalModel(m) };
  },
};
describe('Contrato S1 rev.2 sin divergencia', () => {
  it.each(fixtures.cases)('$id', (c) => {
    const parse = parsers[c.kind];
    if (c.error) {
      try {
        parse(c.input);
        throw Error('Accepted invalid fixture');
      } catch (e) {
        expect(e).toBeInstanceOf(ContractError);
        expect(e.code).toBe(c.error);
      }
    } else expect(parse(c.input)).toEqual(c.expected);
  });
  it('exige Unicode 17.0 e ICU 78+; rechaza actualización silenciosa', () => {
    expect(deviceProfileRuntimeCompatible()).toBe(true);
    expect(
      deviceProfileRuntimeCompatible({ unicode: '16.0', icu: '77.1' }),
    ).toBe(false);
    expect(
      deviceProfileRuntimeCompatible({ unicode: '18.0', icu: '80.0' }),
    ).toBe(false);
    expect(deviceProfileRuntimeCompatible({ unicode: '17.0' })).toBe(false);
  });
  it('cumple todos los vectores NFC oficiales de Unicode 17.0.0', () => {
    const raw = readFileSync(
      'test/fixtures/device-profiles/NormalizationTest-17.0.0.txt',
      'utf8',
    );
    expect(raw.startsWith('# NormalizationTest-17.0.0.txt')).toBe(true);
    let cases = 0;
    const part1 = new Set<number>();
    let inPart1 = false;
    for (const line of raw.split('\n')) {
      const data = line.split('#')[0].trim();
      if (!data) continue;
      if (data.startsWith('@')) {
        inPart1 = data.startsWith('@Part1');
        continue;
      }
      if (inPart1) part1.add(parseInt(data.split(';')[0], 16));
      const c = data
        .split(';')
        .slice(0, 5)
        .map((s) =>
          String.fromCodePoint(
            ...s
              .trim()
              .split(' ')
              .map((v) => parseInt(v, 16)),
          ),
        );
      for (const n of [0, 1, 2]) expect(c[n].normalize('NFC')).toBe(c[1]);
      for (const n of [3, 4]) expect(c[n].normalize('NFC')).toBe(c[3]);
      cases++;
    }
    expect(cases).toBe(20034);
    // UAX #15 segunda condición de NFC: todo escalar no listado en Part1 es estable.
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if ((cp >= 0xd800 && cp <= 0xdfff) || part1.has(cp)) continue;
      const scalar = String.fromCodePoint(cp);
      if (scalar.normalize('NFC') !== scalar)
        throw Error('NFC scalar U+' + cp.toString(16));
    }
  });
});
