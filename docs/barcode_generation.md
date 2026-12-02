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


## Fecha de emisión: migración pendiente y error 42703 (2026-12-01)

El backend que conserva fecha de emisión requiere
`AddBarcodeGenerationDate1796169600000`. Si no se aplica explícitamente,
`POST /sync/barcodes/reserve` falla con `column generated_at_ms of relation
barcode_blocks does not exist` (42703). No es un problema de los códigos previos;
renombrarlos o reemplazarlos no instala columnas. La migración añade fechas
nullable y conserva códigos, variantes, emisiones, claims y fechas desconocidas.
`migrationsRun:false` y `synchronize:false` siguen vigentes: reiniciar el backend
no aplica la migración por sí mismo.

Se ajustó la migración antes de su aplicación productiva para exigir transacción,
bloquear cambios durante recuperación activa y renovar la huella física y revisión
de `server_state`, siguiendo el mismo mecanismo de las migraciones anteriores.
Su reversión también actualiza la huella dentro de una transacción. Ensayo aislado:
27 pruebas de códigos/HTTP/migración aprobadas; TypeScript y ESLint aprobados.

Inspección productiva de solo lectura: las tres columnas faltan y solo consta
CreateBarcodeAllocation entre las dos migraciones de códigos; estado active,
sin recuperación activa, revisión 11. No se ejecutó DDL ni se cambiaron productos.
La aplicación operativa queda pendiente de autorización, respaldo PostgreSQL y
conservación del registro externo de reservas. Un fallo tras guardar el recibo
externo puede dejar una reserva pendiente para reconciliar: no se reinicia el
contador ni se elimina el registro. Tras migrar, el flujo conserva sus request_id
y sus reglas existentes de reintento/no reutilización.


## Aplicación autorizada de fecha de emisión (2026-12-01, hora de México)

Con autorización del usuario se aplicó únicamente
`AddBarcodeGenerationDate1796169600000` en `pos_nest/public`, PostgreSQL 18.4
local. La clase se ejecutó mediante MigrationExecutor con una transacción existente
y un registro limitado a esa migración; no se ejecutaron migraciones pendientes
ajenas ni se habilitaron synchronize/migrationsRun al arrancar.

Antes del DDL se adquirieron el bloqueo de generación y el control de recuperación;
se exportó una instantánea consistente para pg_dump y se copió el registro externo
sin modificarlo. El respaldo custom de 42 242 328 bytes se restauró completamente
en una instancia temporal por socket privado, fuera de la base productiva. Se
compararon inventario de 53 tablas y hashes/conteos de filas del respaldo restaurado.
Se eliminó la instancia de ensayo después de verificarla.

La migración confirmó las tres columnas bigint nullable, conservó null en todo
el historial previo y actualizó la huella de recuperación y revisión 11→12.
Se verificó dentro de la transacción que los valores anteriores de las 53 tablas
coinciden (exceptuando únicamente huella/revisión del control y el nuevo registro
de migración). Se conservaron 1691 productos, 2017 variantes y 7139 eventos, así
como el asignador y los claims. El archivo externo mantuvo su SHA-256. No se
emitió ningún código adicional como prueba.

Respaldo privado y evidencia: `/Users/benjamin/Library/Application Support/POS Backups/pos_nest-before-barcode-date-2026-12-02T04-00-41-690Z/manifest.json`.
La carpeta contiene `pos_nest.dump`, `barcode-allocation-fence.json`, inventario
del archivo y el operador usado (sin credenciales incrustadas). El manifiesto
registra SHA-256, validación de restore y hashes anteriores/posteriores por tabla.
La inspección independiente confirmó la migración aplicada y las tres columnas.
La consulta HTTP posterior encontró la API detenida en localhost:3000: queda
reiniciar el proceso de Nest del usuario para reintentar GENERAR. No se iniciaron
procesos API duplicados ni se cambió la configuración de sus watchers existentes.
El registro externo se conserva para que el flujo existente reconcilie la reserva
incierta del error anterior; no se reinició numeración.


## Formato compacto y aplicación operativa (revisión 2026-12-02)

`POST /sync/barcodes/reserve` admite `format_version=2`: identificador interno
Code 128 de 12 dígitos (`2900` + contador de ocho), bloques de 100 y límite
99 999 999. La versión ausente es 1, con 32 dígitos/bloques de 1000. Ambos formatos
comparten contador global monótono, exclusión de rangos y registro externo. No se
reciclan números ni se convierten códigos emitidos. Un request_id ya reservado
devuelve su recibo original, incluida versión/fecha, aun si cambia la preferencia
del cliente. El consumo offline valida la versión real del bloque: un número corto
no puede representar un rango largo autorizado. Standalone actualizado utiliza
18 dígitos y namespaces de doce dígitos, sin sincronización adicional.

`AddCompactBarcodes1796256000000` se aplicó de forma transaccional y aislada de
otras migraciones en pos_nest/public el 2026-12-01, hora de México. Agrega
`barcode_blocks.format_version NOT NULL DEFAULT 1`, tamaños/límites por versión,
aceptación de emisiones cortas y amplía exclusivamente la expresión de espacios
reservados del trigger. Conserva las fechas y protecciones existentes. Rechaza
recuperación activa y down destructivo; renueva fingerprint/revisión.

El pg_dump custom de 42 245 294 bytes se restauró completamente en una instancia
temporal por socket privado; hashes y cantidades de las 53 tablas coincidieron.
Antes de confirmar se comprobaron nuevamente todos los valores previos, excluyendo
solo la columna añadida, el nuevo registro de migración y fingerprint/revisión.
Se conservaron 1691 productos, 2017 variantes, 7140 eventos y ambos bloques
históricos como versión 1. El contador permanece en 1002 y el SHA-256 del archivo
externo no cambió. Estado active, revisión 12→13; comprobación independiente por
SELECT confirmó migración, versión y contador. No se emitió un código de prueba.

Respaldo y manifiesto privado:
`/Users/benjamin/Library/Application Support/POS Backups/pos_nest-before-compact-barcodes-2026-12-02T04-55-06-461Z/manifest.json`.
La fecha del nombre está en UTC. Se conservaron dump, archivo externo y operador
sin credenciales incrustadas. Es necesario ejecutar el backend actualizado; no se
activaron synchronize ni migrationsRun. SQLite v15 requiere reapertura completa
del POS. La actualización no reasigna códigos de productos.

Verificación: TypeScript/ESLint aprobados; Jest general 675 aprobadas y 432 omitidas;
34 pruebas PostgreSQL reales en cluster desechable, incluidos formato mixto,
concurrencia, colisiones, autorización offline, límites, reintentos y migración
con conservación/rollback. La suite no se ejecutó contra datos del negocio.

Comprobación HTTP posterior (2026-12-02): GET /sync/health=200 y solicitud ficticia
con format_version=3 devuelve 400 «Formato de código incompatible» antes del
asignador. Confirma el contrato actualizado sin reservar un número. Cerrar y abrir
completamente el POS sigue siendo necesario para preparar SQLite v15.
