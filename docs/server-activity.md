# Últimos cambios del servidor

El panel de administración de Flutter ofrece **Últimos cambios** en computadoras
en modo `server_sync`. La consulta usa la contraseña administrativa existente,
sin guardarla, y lee exclusivamente los eventos ya recibidos por NestJS. No
inicia push/pull ni modifica datos, referencias, estados o cursores de sync.
En `standalone` se bloquean la pantalla y el transporte, antes de crear un cliente
HTTP o consultar health.

## Contrato HTTP

Ambos endpoints usan `RecoveryAdminGuard`, `Cache-Control: no-store` y las mismas
cabeceras de identidad que `/recovery-admin/status`:

- `Authorization`: Basic `admin:contraseña` o Bearer de la credencial anterior.
- `X-POS-Protocol: 1`.
- `X-POS-Server` y `X-POS-Generation`: UUID del destino consultado.

Flutter consulta `/sync/health` sin credencial al actualizar el historial, valida
la identidad y protocolos, y envía la credencial únicamente al destino validado.
Las páginas siguientes y los detalles conservan esa identidad. NestJS mantiene
el bloqueo compartido de `server_state` durante cada lectura; rechaza una
generación diferente con 409 y una recuperación en curso con 423.

### `GET /recovery-admin/events?before=<server_sequence>`

Devuelve `protocol_version`, `server_instance_id`, `generation_id`, `events` y
`next_before`. Cada evento incluye:

- `event_id`, `event_type`, `aggregate_type`, `aggregate_id`.
- `user_id`, `device_id` (identificadores almacenados, no nombres inferidos).
- `server_sequence` como cadena decimal para conservar precisión bigint.
- `created_at_local`, `created_at_server`, `sync_status`, `rejection_reason`.

Máximo 30 filas por página; se lee una fila adicional para determinar si hay
otra página. `next_before` es la secuencia de la última fila devuelta o `null`
al terminar. `before` es exclusivo y debe ser una cadena decimal canónica entre
0 y 9223372036854775807. No se usa OFFSET ni un recuento global.

El orden es `events.server_sequence DESC` sobre el bigint original, no sobre
el alias serializado a texto. Corresponde al orden asignado por el servidor,
no a la hora local de los dispositivos. Las nuevas entradas se consultan con
**Actualizar**; la paginación continúa hacia secuencias menores. Los estados
son una lectura del momento, no una instantánea de todas las páginas.

El listado excluye `payload`; el índice único existente de `server_sequence`
permite recorrer el historial sin agregar índices ni migraciones.

### `GET /recovery-admin/events/:id`

Devuelve la misma identidad y `event: { event_id, payload, payload_omitted }`.
El contenido se consulta solo al desplegar el evento. Un UUID inválido produce
400 y un evento inexistente, 404. Cuando `payload::text` supera 1 MiB se devuelve
`payload: null, payload_omitted: true`; Flutter muestra el límite explícitamente.
La respuesta administrativa completa conserva el límite de transporte de 2 MiB.

## Presentación y alcance

La pantalla muestra el tipo de evento, su estado (Aplicado, Pendiente, Rechazado,
En conflicto), usuario y dispositivo. Al desplegarlo muestra ambas fechas, el
recurso, el motivo registrado y los datos del evento como JSON legible. Las horas
se convierten a la zona horaria de la computadora. La sección técnica conserva
tipo original, UUID y secuencia para diagnóstico.

Los datos son el contenido registrado por el evento; pueden representar estados
completos y no solo campos modificados. No se reconstruye un valor anterior si
no fue registrado, ni se sustituye contenido histórico por la proyección actual.
No es una auditoría de cambios SQL directos ni un historial de versiones del
software. El historial disponible depende de los eventos conservados en el
servidor; no incluye actividad standalone que nunca fue importada.

Cambiar URL o contraseña borra las filas y detalles cargados. Las solicitudes
se cancelan al salir. Los fallos de paginación y detalle permiten reintentar sin
duplicar la página ni perder las filas ya cargadas.

## Verificación

- `src/recovery/recovery-administration.spec.ts`: autorización, destino,
  recuperación, cursores bigint, paginación, datos acotados y ausencia de escrituras.
- Flutter: `test/data/local/recovery/http_server_activity_client_test.dart` y
  `test/presentation/pages/recovery/server_activity_screen_test.dart`: transporte,
  identidad, standalone, navegación, detalle diferido, reintentos, actualización,
  vaciado de datos, ancho reducido y cancelación.
- Consultas de listado/detalle validadas contra el PostgreSQL conectado mediante
  SELECT sin resultados de negocio; orden numérico comprobado con VALUES para
  2, 9, 10 y secuencias mayores que el entero seguro de JavaScript.

No se cambió el esquema físico ni se ejecutaron migraciones.

### Resultado del 30 de noviembre de 2026

- NestJS: build y ESLint de los archivos modificados correctos; 29 pruebas de
  administración correctas. Suite general: 666 correctas y 407 omitidas por la
  configuración de los tests PostgreSQL.
- Flutter: `dart analyze` sin incidencias; 31 pruebas de historial, transporte y
  panel correctas. Las 15 pruebas del menú también pasan después de ajustar el
  desplazamiento de la prueba de Recuperación al panel más largo.
- La suite general Flutter terminó con 3720 correctas, 41 omitidas y 3 fallos.
  El del menú quedó corregido y verificado. La prueba F5 de respaldo de proveedores
  pasó en sus dos casos al aislarla. La prueba `segundo plano conserva asignación
  y exige reanudar antes de agregar`, en `physical_barcode_assignment_test.dart`,
  sigue fallando aislada (espera una línea y obtiene dos); no se modificó ese flujo.
  Por tanto, no se declara verde la suite global.
- No se probó una sesión manual de la app contra un servidor desplegado con
  estos cambios. Para usar la pantalla se requiere recompilar Flutter y ejecutar
  el backend actualizado; no hay migraciones que aplicar.
