# Origen v18 acreditado

Paquete sintético generado por Flutter desde una base temporal con un proveedor,
un evento entregado y las cinco unidades oficiales. No contiene datos del operador.
`source-signatures.json` acredita las rutas históricas que migran a v18 y la
creación Drift v18; la huella conserva el DDL completo, índices y triggers.

Desde el repositorio Flutter, reproducir las firmas y el paquete:

```sh
POS_RECOVERY_SOURCE_SIGNATURES=/tmp/pos-recovery-v18-signatures.json flutter test --no-pub test/data/local/recovery/recovery_source_schema_test.dart
POS_RECOVERY_PACKAGE_FIXTURE=/ruta/pos-nest/test/fixtures/recovery_v18 flutter test --no-pub test/data/local/recovery/recovery_capture_test.dart --plain-name 'mismo snapshot'
```

La primera prueba compara las firmas con su fixture fijado en Flutter. NestJS las
contrasta con la lista admitida mediante `recovery-source-schema.spec.ts`.
`recovery-import.postgres.spec.ts` ensaya este paquete con el módulo HTTP real,
validación comercial y publicación en el clúster exclusivo S4. Mantiene también
la regresión del paquete anterior v10 y el rechazo de firmas/versiones desconocidas.

Para ensayar un paquete del operador sin incorporarlo al repositorio, definir
`POS_RECOVERY_PACKAGE_UNDER_TEST=/ruta/al/paquete` al ejecutar la prueba
`operator package`. Esta prueba exige el mismo clúster aislado S4 (127.0.0.1:55484,
base `pos_nest_test_recovery_s4` y directorio `/tmp/pos-recovery-s4-pg`); nunca usa
las credenciales ni la base de negocio del `.env`. La cerca externa de códigos
se crea en un directorio temporal propio de cada ejecución.
