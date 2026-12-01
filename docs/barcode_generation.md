# Generación y procedencia de códigos

Implementación del 2026-12-01. Código interno numérico de 32 posiciones para
Code 128: `2900000000000000` más contador decimal de 16 posiciones. Se almacena
como texto; no representa un GTIN GS1. Contador de 1 a 9999999999999999; agotamiento
explícito, sin reinicio ni asignación mediante `MAX(barcode)`.

`POST /sync/barcodes/reserve` recibe `installation_id`, `request_id` UUID y
`kind: single | block`. El binding operativo exige la misma instalación; se
mantienen las compuertas de estado/recuperación del servidor. Devuelve propietario,
block_id, kind y extremos del rango como texto; single incluye barcode. Repetir
instalación/request_id devuelve la misma reserva; cambiar kind la rechaza.

Un asignador global, transacciones, advisory lock y exclusión GiST administran
singles y bloques exclusivos de 1000. Flutter usa singles online y bloques offline,
con reposición online al quedar 100 o menos. Cancelar consume el código; guardar
lo asigna mediante comando/evento. La primera variante de una emisión y la
ocupación histórica permanecen aunque se retire o borre su proyección.

`barcode_source` viaja con barcode: generated/scanned/manual/unknown, null sin
código. El legado se interpreta como unknown. Solo el registro de emisiones
acredita generated; prefijos internos están reservados frente a captura manual e
importación. Se preservan duplicados históricos, sin índice único retroactivo:
sus propietarios pueden conservar el código, pero no se admiten nuevos propietarios.
La migración y recuperación lógica reconstruyen también códigos retirados desde
eventos aceptados, sin reescribir los eventos. Comparar código/origen y la base de
edición evita sobrescribir una asignación concurrente silenciosamente.

## Migración y operación

`CreateBarcodeAllocation1796083200000` es aditiva y requiere transacción. Añade
barcode_source, barcode_allocator, barcode_blocks, barcode_issues y barcode_claims;
actualiza la huella de recuperación y rechaza recuperación activa. Refleja permisos
SELECT/INSERT/UPDATE de los escritores existentes del catálogo sobre tablas técnicas,
sin DELETE ni PUBLIC. down se rechaza para preservar reservas. Está registrada en
AppModule, con migrationsRun y synchronize desactivados: requiere aplicación
explícita antes de arrancar la nueva versión. No se aplicó a la base operativa.

Configurar `POS_BARCODE_FENCE_FILE`, por defecto
`runtime/barcode-allocation-fence.json` relativo al directorio de trabajo. Debe ser
persistente, escribible y exclusivo del asignador, fuera del restore PostgreSQL.
Conserva allocator_id, máximo y respuestas; se sincroniza a disco antes del commit.
Al arrancar/reservar reconcilia reservas perdidas por rollback de PostgreSQL.
Si falta con numeración usada o identifica otro asignador, falla conservando datos.
No borrar este archivo al actualizar ni clonarlo a otro servidor activo.

La recuperación lógica desde una tablet congela el asignador: no acredita todas
las reservas globales. Requiere restaurar/verificar el registro global completo.
Nunca reconstruir el siguiente valor desde las variantes ni liberar bloques de
instalaciones retiradas. Las asociaciones offline borradas antes de sincronizar
no se recuperan. Clones completos con credenciales y registros externos duplicados
no constituyen un modo admitido. Standalone Flutter opera exclusivamente local;
un borrado total no garantiza unicidad con etiquetas históricas.

## Verificación

`RUN_BARCODE_POSTGRES=1 npm test -- --runInBand`: 689 aprobadas, 407 omitidas;
40 suites aprobadas, 35 omitidas. La integración del handler de productos con
`RUN_POSTGRES_INTEGRATION=1` y PostgreSQL aislado: 10 aprobadas. Build y ESLint de
src/barcodes y la migración aprobados. PostgreSQL real de ensayo en 127.0.0.1:55439,
base postgres, rol pos_barcode_test; los tests crean/eliminan esquemas y roles.
No ejecutarlos contra bases comerciales. Se cubren concurrencia, idempotencia,
propietarios, agotamiento, roles restringidos, historial, HTTP, rollback y restore.

El ER del proyecto de análisis distingue PostgreSQL instalado (49 tablas, captura
de solo lectura) de esta migración pendiente, y SQLite v13 definido/ensayado
(48 tablas). Consulta operativa: 105 códigos duplicados, 221 variantes afectadas;
ninguna reasignación ni limpieza destructiva. El detalle Flutter y sus pruebas está
en pos_flutter/docs/architecture/barcode_generation.md y docs/testing/barcode_generation.md.
Su suite completa permanece sin aprobar por el fallo de lector reproducido en
baseline y una ejecución con timeout/errores posteriores del framework; las pruebas
específicas sí pasan. No se implementó impresión.
