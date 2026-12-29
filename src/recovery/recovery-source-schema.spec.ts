import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRecognizedRecoverySource } from './recovery-source-schema';

const signatures = JSON.parse(
  readFileSync(
    join(process.cwd(), 'test/fixtures/recovery_v18/source-signatures.json'),
    'utf8',
  ),
) as Record<string, string>;
describe('accredited physical recovery source schema', () => {
  test.each(Object.entries(signatures))(
    'accepts v18 created by Flutter: %s',
    (_, schema_fingerprint) => {
      expect(
        isRecognizedRecoverySource({ schema_version: 18, schema_fingerprint }),
      ).toBe(true);
    },
  );
  test.each([10, 11, 12, 13, 14, 15, 16, 17, 19])(
    'rejects v18 fingerprints relabeled as v%i',
    (schema_version) => {
      expect(
        isRecognizedRecoverySource({
          schema_version,
          schema_fingerprint: signatures.v18_fresh,
        }),
      ).toBe(false);
    },
  );
  test('rejects an unaccredited v18 physical schema', () => {
    expect(
      isRecognizedRecoverySource({
        schema_version: 18,
        schema_fingerprint: 'a'.repeat(64),
      }),
    ).toBe(false);
  });
  test('retains accredited v10, v11 and v12 sources', () => {
    for (const [schema_version, schema_fingerprint] of [
      [10, 'c5a129e2d98ad16a28983fe6b97e2d3e5facbce09e474e8cccc39693fc021254'],
      [11, '22b3497e2ff19dd0cc02e2dc928bb03d4a0ea755a0cb76ab18dffc3fc15a1c26'],
      [12, '456519c74d37d0d18f1ce6fe8e920bad38819158d460d1d55b336366d6504250'],
    ] as const)
      expect(
        isRecognizedRecoverySource({ schema_version, schema_fingerprint }),
      ).toBe(true);
  });
});

const signaturesV19 = JSON.parse(
  readFileSync(
    join(process.cwd(), 'test/fixtures/recovery_v19/source-signatures.json'),
    'utf8',
  ),
) as Record<string, string>;
describe('recovery v19 con códigos cortos', () => {
  test.each(Object.entries(signaturesV19))(
    'acepta Flutter %s y rechaza versión falsa',
    (_, schema_fingerprint) => {
      expect(
        isRecognizedRecoverySource({ schema_version: 19, schema_fingerprint }),
      ).toBe(true);
      expect(
        isRecognizedRecoverySource({ schema_version: 18, schema_fingerprint }),
      ).toBe(false);
    },
  );
  test('rechaza huella v19 desconocida', () => {
    expect(
      isRecognizedRecoverySource({
        schema_version: 19,
        schema_fingerprint: 'a'.repeat(64),
      }),
    ).toBe(false);
  });
});

const signaturesV20 = JSON.parse(
  readFileSync(
    join(process.cwd(), 'test/fixtures/recovery_v20/source-signatures.json'),
    'utf8',
  ),
) as Record<string, string>;
describe('recovery v20 con reasignación de códigos inactivos', () => {
  test.each(Object.entries(signaturesV20))(
    'acepta Flutter %s conservando versiones anteriores',
    (_, schema_fingerprint) => {
      expect(
        isRecognizedRecoverySource({ schema_version: 20, schema_fingerprint }),
      ).toBe(true);
      expect(
        isRecognizedRecoverySource({ schema_version: 19, schema_fingerprint }),
      ).toBe(false);
    },
  );
  test('rechaza una huella desconocida y una v19 renombrada como v20', () => {
    expect(
      isRecognizedRecoverySource({
        schema_version: 20,
        schema_fingerprint: 'a'.repeat(64),
      }),
    ).toBe(false);
    expect(
      isRecognizedRecoverySource({
        schema_version: 20,
        schema_fingerprint: signaturesV19.v19_fresh,
      }),
    ).toBe(false);
  });
});

const signaturesV21 = JSON.parse(
  readFileSync(
    join(process.cwd(), 'test/fixtures/recovery_v21/source-signatures.json'),
    'utf8',
  ),
) as Record<string, string>;
describe('recovery v21 con selección por línea', () => {
  test.each(Object.entries(signaturesV21))(
    'acepta Flutter %s sin admitir versiones falsas',
    (_, schema_fingerprint) => {
      expect(
        isRecognizedRecoverySource({ schema_version: 21, schema_fingerprint }),
      ).toBe(true);
      expect(
        isRecognizedRecoverySource({ schema_version: 20, schema_fingerprint }),
      ).toBe(false);
    },
  );
  test('rechaza una huella desconocida o una v20 reetiquetada', () => {
    expect(
      isRecognizedRecoverySource({
        schema_version: 21,
        schema_fingerprint: 'a'.repeat(64),
      }),
    ).toBe(false);
    expect(
      isRecognizedRecoverySource({
        schema_version: 21,
        schema_fingerprint: signaturesV20.v20_fresh,
      }),
    ).toBe(false);
  });
});

describe('tarjeta v22: huellas acreditadas Flutter', () => {
  const signatures = JSON.parse(
    readFileSync(
      join(process.cwd(), 'test/fixtures/recovery_v22/source-signatures.json'),
      'utf8',
    ),
  ) as Record<string, string>;
  test.each(Object.entries(signatures))('%s', (_, schema_fingerprint) => {
    expect(
      isRecognizedRecoverySource({ schema_version: 22, schema_fingerprint }),
    ).toBe(true);
    expect(
      isRecognizedRecoverySource({ schema_version: 21, schema_fingerprint }),
    ).toBe(false);
  });
});

describe('redondeo v23: huellas físicas acreditadas Flutter', () => {
  const signatures = JSON.parse(
    readFileSync(
      join(process.cwd(), 'test/fixtures/recovery_v23/source-signatures.json'),
      'utf8',
    ),
  ) as Record<string, string>;
  test.each(Object.entries(signatures))(
    'acepta %s exclusivamente como v23',
    (_, schema_fingerprint) => {
      expect(
        isRecognizedRecoverySource({ schema_version: 23, schema_fingerprint }),
      ).toBe(true);
      for (const schema_version of [10, 11, 12, 18, 19, 20, 21, 22, 24]) {
        expect(
          isRecognizedRecoverySource({ schema_version, schema_fingerprint }),
        ).toBe(false);
      }
    },
  );
  test('rechaza huella desconocida y esquemas anteriores reetiquetados v23', () => {
    const previous = JSON.parse(
      readFileSync(
        join(
          process.cwd(),
          'test/fixtures/recovery_v22/source-signatures.json',
        ),
        'utf8',
      ),
    ) as Record<string, string>;
    for (const schema_fingerprint of [
      'f'.repeat(64),
      ...Object.values(previous),
    ]) {
      expect(
        isRecognizedRecoverySource({ schema_version: 23, schema_fingerprint }),
      ).toBe(false);
    }
  });
});
