# Descarga inicial del estado actual del servidor

Implementado el 11 de diciembre de 2026. Exclusivo de `server_sync` y destinos
locales vacíos. La opción **Descargar base inicial del servidor** está activada
por defecto en configuración inicial y conexión; desactivarla conserva el flujo
previo. No vacía equipos con datos ni convierte historial standalone.

## Preparación del servidor

Instalar explícitamente `AddCurrentBootstrap1796947200000` con el operador de
migraciones habitual y el servidor detenido según el procedimiento de entrega.
Está registrada en AppModule y en `recovery-admin migrate`; el arranque no ejecuta
migraciones. No se debe ejecutar el CLI sobre una instalación con un registro de
migraciones desconocido: utilizar su actualizador habitual. Esta tarea no desplegó
código ni aplicó migraciones a servidores operativos.

En **Administración del servidor → Alta de dispositivos**, habilitar el alta con
la credencial administrativa existente. Funciona en servidores normales activos,
sin exigir una recuperación previa. La app verifica health y rechaza la descarga
seleccionada si falta soporte, con opción de actualizar o desactivar la preferencia.

## Contrato y garantías

`POST /sync/bootstrap/current` recibe identidad/generación y una prueba privada.
Con el alta habilitada, el servidor drena escritores, fija H y persiste una copia
inmutable de las proyecciones y de los eventos confirmados, sin handlers
históricos. La paginación usa las claves primarias. El lock no abarca descargas.
Se reutilizan GET `/sync/bootstrap`, GET `/sync/bootstrap/chunks/:index` y POST
`/sync/bindings`, con hashes, caché y ACK idempotente. La misma prueba reanuda el
mismo corte. No se cambia la generación o dataset canónico del servidor.

El instalador verifica contenido/dependencias/SQLite y vuelve a comprobar que la
base esté vacía al sustituirla con diario recuperable. Conserva configuración
local y recibe su propio device_id. Las filas de eventos se instalan aplicadas y
entregadas. Guarda H en full pull/preflight; `needs_pull` impide push antes de
recibir los eventos posteriores. El primer pull y reinicio conservan identidad y
contenido. La copia incluye historia comercial; no promete el tamaño exacto del
SQLite origen ni un tiempo específico en hardware del usuario.

## Ensayo reproducible

Solo PostgreSQL temporal loopback:55529, usuario `snapshot_test`, base
`pos_snapshot_test`, sin `.env` de producción. Crear esta instancia aparte; el
ensayo crea/elimina únicamente su esquema `bootstrap_*`. Desde pos-nest:

```sh
RUN_CURRENT_BOOTSTRAP_PG=1 POS_FLUTTER_PATH=/ruta/pos_flutter npx jest src/recovery/current-bootstrap.postgres.spec.ts --runInBand
```

El ensayo usa datos comerciales creados por los receptores reales, más de 500
proveedores y HTTP de NestJS. Flutter materializa el SQLite, lo reabre y aplica
exactamente un evento posterior al corte. También verifica migración/rollback,
SHA-256, reintento estable, identidad nueva, ACK repetido, avance posterior,
compatibilidad del cliente anterior, cambio de generación, escritor en curso y
rechazo de corrupción/alta deshabilitada. El worker Flutter es
`test/support/current_bootstrap_http_worker.dart`, omitido sin URL de ensayo.

La captura ER del ensayo se puede generar indicando `CURRENT_BOOTSTRAP_ER_SQL`
y `CURRENT_BOOTSTRAP_ER_OUTPUT`, rutas al SQL de metadatos y salida de ensayo.
Nunca reemplazar por ella una captura de un servidor operativo.

## Resultado de validación — 2026-12-11

- `dart analyze`: sin incidencias. Build NestJS aprobado con salida temporal fuera
  de Google Drive (el borrado de dist por el build habitual encontró ENOTEMPTY).
- Pruebas Flutter del flujo, reinstalación/reubicación, pantallas y compatibilidad:
  53 casos aprobados; la inicialización contra servidor vacío también se comprobó
  por separado.
- NestJS: 713 pruebas unitarias aprobadas; suites optativas de integración omitidas
  en ese comando. Ensayo PostgreSQL/HTTP/Flutter de esta funcionalidad: seis
  pruebas aprobadas, incluyendo espera de escritor, corrupción y compatibilidad
  simultánea de bindings de recuperación y de snapshots actuales.
- ER regenerado y comprobado con `--check`. La migración se aplicó únicamente en
  el esquema de ensayo y se verificó su rollback. No se actualizó una base operativa.
- `flutter test` completo: 4091 aprobadas, 44 omitidas y un fallo en
  `physical_barcode_assignment_test.dart`, caso «segundo plano conserva asignación
  y exige reanudar antes de agregar». Espera una línea y obtiene dos. Se reprodujo
  el mismo fallo en una copia aislada de HEAD anterior al cambio
  `c71343017d4105e24f7943a2b76f58d10ae20c78`; no se modificó ese flujo.

No se midió el tiempo con la base real de 60 MB ni se generó/desplegó una nueva
instalación Windows. Para usar la función se requieren el servidor/migración y
la app actualizados. El esquema SQLite no cambia en esta entrega.
