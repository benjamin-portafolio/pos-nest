# Precio por línea v1 — contratos de S1, plan revisión 2

Corpus común Flutter/NestJS: `v1.json`. Especifica snapshots **v3**, cabeceras
2/3, legado, selecciones, eventos locales y cambio global. El nombre `v1` es la
versión del corpus/capacidad, no la versión de snapshot. Mantener idénticos
`v1.json`, `verify.py` y este README en ambos repositorios.

SHA-256 congelado de `v1.json`: `c696cac9cc00f80ae11991cbfa49f48fe312c5c84442b95b3a19fa6e992e5824`.

Desde la raíz de cualquiera de los repositorios:

```sh
python3 contracts/line_pricing/verify.py --self-test
```

Comparar también con la otra raíz (admite rutas con espacios):

```sh
python3 contracts/line_pricing/verify.py --self-test --peer '/ruta/absoluta/al/otro/repositorio'
```

162 casos con esperados explícitos: 67 snapshots, 8 normalizaciones de motivo,
16 ventas, 31 transiciones de intención, 11 eventos, 15 cambios globales,
7 historias de precio y 7 requisitos de disponibilidad. `acceptance_specs`
contiene recorridos futuros M46–M56; no se ejecutan como pruebas de interfaz.
Cada caso tiene ID, IDs de matriz, entrada y `expected.value` o `expected.error`.
Las transiciones incluyen base, intención, before/after y resultado esperado.
No se generan esperados con el verificador. Los códigos de error son categorías
del oráculo de fixtures, no mensajes públicos ni códigos HTTP nuevos.

`verify.py` es un oráculo documental aislado con biblioteca estándar de Python 3;
no importa el POS, no es un parser reutilizable por la app, no ejecuta comandos
de negocio, handlers, SQL ni red, ni escribe archivos. Verifica forma,
invariantes, aritmética entera, transiciones suministradas y coincidencia del
resultado esperado. `--self-test` comprueba que detecta mutaciones de importe,
selección, evidencia y veredicto. `--peer` compara los tres archivos por bytes.
El round-trip probado es igualdad estructural JSON, incluida presencia/null;
no promete orden de claves ni bytes JSONB. Las pruebas productivas Dart/TS v3
se incorporarán en S2 consumiendo este mismo corpus, conservando los fixtures
históricos `contracts/offer_pricing/v2.json` sin cambios.

Los ejemplos de venta usan efectivo y consumo none con dependencias de precio y
consumo deliberadamente diferentes. No acreditan validación de recetas, pagos,
crédito, puntos, atomicidad, migraciones, HTTP, pull, bootstrap o restore v3.
El evento de ejemplo usa el sobre local real (`created_at_local` ISO UTC y
`delivery_status=not_required`), no debe pasarse a push. En las intenciones,
`user_id`, `device_id`, `changed_at_ms` provienen de contexto/reloj de aplicación,
no de campos editables de la UI. Los IDs son ficticios.

Contrato normativo y evidencia: `08 - Roadmap/Precio manual por linea/Contrato
funcional y de eventos.md` y `Evidencia/S1/Cierre S1.md` en el vault de análisis
(carpeta `analisis ` con espacio final). S1 no habilita v3 en producción.
