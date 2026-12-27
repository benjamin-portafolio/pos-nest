/** Normalización v1 está fijada: ni aceptar Unicode viejo ni actualizarlo silenciosamente. */
export function deviceProfileRuntimeCompatible(
  versions: { unicode?: string; icu?: string } = {
    unicode: process.versions['unicode'],
    icu: process.versions['icu'],
  },
): boolean {
  return (
    versions.unicode === '17.0' && Number(versions.icu?.split('.')[0]) >= 78
  );
}
