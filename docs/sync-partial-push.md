# Envío parcial de eventos y corrección de códigos

Diagnóstico y verificación: 2026-12-17.

## Defecto reproducido

`ProductEntity.id` es una propiedad TypeORM cuyo nombre físico es
`products.product_id`. Las consultas SQL de `validateBarcodeAssignments` y el
cuerpo de `protect_variant_barcode()` usaban `p.id=v.product_id`. PostgreSQL
devuelve `42703: column p.id does not exist` al ejecutar ese SQL. La función puede
instalarse sin error porque PostgreSQL prepara sus consultas al ejecutarlas.

La prueba anterior de reasignaciones creaba una tabla sintética `products(id)`;
por eso no detectaba el desacuerdo. Ahora usa `product_id`, igual que la entidad
y el catálogo instalado. Se ensaya también reparar una función defectuosa ya
instalada, rollback de la reparación y repetición conservando todas sus filas.

## Comportamiento de push

Cada evento conserva su transacción independiente. `accepted`, `duplicate`,
`rejected` y `conflict` mantienen su significado. Una excepción inesperada se
registra en el servidor con `event_id` y vuelve como resultado `pending`, con
secuencias/fecha de servidor nulas y un motivo de diagnóstico. Los siguientes
eventos del lote continúan; no se inventa un rechazo de negocio ni se elimina el
evento fallido. Un fallo al preparar/publicar el aviso WebSocket tampoco oculta
confirmaciones ya persistidas.

Flutter ya interpreta esos resultados individualmente: guarda el motivo de los
pendientes y confirma los aceptados. Su selección causal sigue reteniendo los
eventos que dependen de una base pendiente; un fallo técnico no los convierte en
conflicto. Un test nuevo acredita categoría pendiente, producto dependiente en
espera y espacio independiente entregado, conservando las proyecciones locales.
El cliente puede volver a intentar los pendientes en ciclos posteriores.

La selección causal de Flutter es necesaria: esta corrección no autoriza a un
cliente alternativo a ignorar dependencias y enviar operaciones dependientes de
un evento fallido como si fueran independientes. Preflight, pull y verificación
de capacidades conservan sus requisitos previos.

## Instalación

Actualizar la API y aplicar explícitamente
`FixBarcodeReassignmentProductKey1797465600000` mediante el mecanismo habitual
de actualización del servidor. Está registrada en AppModule, recovery-admin y
la lista de migraciones admitidas. Reutiliza las guardas transaccionales de la
migración anterior, el bloqueo durante recuperación y la renovación de la huella.
No reescribe eventos, emisiones ni reclamaciones históricas. Reemplazar solo el
binario no corrige la función SQL que ya está instalada.

No se aplicó esta migración a ningún servidor operativo durante el diagnóstico.
No cambia SQLite, delivery_status de standalone ni sus reglas de referencias.

Entrega preparada el 2026-12-17:
`/Volumes/PUNTO AGIL/POS-Actualizacion-2026-12-17-desde-2026-12-16`.
Base requerida `pos-1440bb9a0798f41c`; destino `pos-104367f8af3abfd0`.
Seguir `LEEME-ACTUALIZAR.txt`; incluye `ALCANCE-Y-ENVIO-AUTOMATICO.txt` y
evidencia de alcance, conservación y pruebas HTTP contra la API del ZIP.
La comparación acredita seis JavaScript de runtime modificados y una migración
nueva. Las entidades, las migraciones históricas y las dependencias no cambian.
El ensayo de entrega usa PostgreSQL 17.11 y Node 24.21.0 en Linux arm64 aislado;
los servicios Windows y la sincronización final se verifican en el equipo destino.

## Verificación

- Suite general NestJS: 728 pruebas aprobadas; 460 de integración condicionadas
  omitidas por sus flags habituales.
- Suite focalizada con PostgreSQL temporal: 24 pruebas aprobadas, incluyendo
  seis de reasignación/reparación y tres de resultados parciales/avisos.
- Reproducción aislada con entidades NestJS reales, historia aceptada consultada
  por GET al servidor y los 11 pendientes de la copia del dispositivo: SQL previo
  reproduce `p.id`; corregido acepta 11/11. Un fallo técnico simulado en el primero
  deja 1 pendiente y acepta 10; una base inválida produce 1 conflicto y acepta 10.
- Flutter: 29 pruebas de push/preflight aprobadas y `dart analyze` sin problemas.
  El caso nuevo conserva la dependencia pendiente y la confirmación independiente.
- Suite global Flutter: 4175 aprobadas, 44 omitidas y 9 fallidas en migraciones de
  tarjetas/fidelización, orden de pedidos y pruebas de escaneo/pesaje de Caja.
  Esos archivos y el código funcional Flutter no fueron modificados por esta
  tarea. No se declara aprobada la suite global.
- ESLint pasa para el código de envío/códigos y las pruebas nuevas. El archivo
  `recovery-admin.ts`, donde solo se registra la migración, mantiene 23 errores
  previos de tipos `any`; se comprobó el mismo resultado usando su contenido HEAD.

El servidor real se consultó únicamente mediante health/pull. La reproducción
no sustituye revisar su log interno ni acredita que ya recibió la corrección.
