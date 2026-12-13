# #116 (V6) — archivo durable de cada vivo cerrado en R2

Feature: al cerrarse una transmisión, sus filas derivadas se escriben como un archivo inmutable en
Cloudflare R2, con prefijo por tienda, y `lives` queda con el puntero. La purga de #102 (#102 se
niega a borrar un vivo sin `archivedAt`) convierte el acople «archivar y purgar» en una guarda del
código. Rama `feat/archivo-vivo-cerrado`, cortada de `https-origin/main` (`9cc18ac`).

## Specs

- **S1 (los tres objetos)** Archivar un vivo escribe en R2, bajo `shop=<shopId>/live=<yyyymmddhhmmss>/`:
  `meta.json` (objeto único), `comments.jsonl.gz` y `events.jsonl.gz`.
- **S2 (formato)** UTF-8 sin BOM; `.jsonl.gz` es JSON Lines con gzip, un objeto por línea terminado
  en `\n`, sin array envolvente; `meta.json` es un objeto JSON sin comprimir. Los nombres de campo
  son los del schema de Convex, sin renombrar ni aplanar; los ausentes **se omiten**, nunca `null`;
  los `_id` van como string y los timestamps como número; `payload` va **anidado** como objeto.
  `meta.json` lleva `formatVersion: 1`, `archivedAt`, `shop`, `live`, `runtime` y `counts`.
- **S3 (orden determinista)** `comments.jsonl.gz` va ascendente por `sentAt` (desempate por `_id`);
  `events.jsonl.gz` ascendente por `sequence`. Dos corridas producen el mismo contenido.
- **S4 (puntero sólo al final)** `lives.archivedAt` y `lives.archivePrefix` se escriben **sólo**
  cuando los tres objetos quedaron escritos. Un fallo en cualquiera no los escribe.
- **S5 (idempotente)** Correr el archivado dos veces reescribe los mismos objetos y deja el mismo
  puntero; no duplica nada.
- **S6 (fallo visible)** Un fallo de subida deja un documento propio con `liveId`, la hora, el
  código, el mensaje y el número de intento, y **no** marca el archivo. Un archivado exitoso borra
  ese documento.
- **S7 (guardas)** Un vivo en curso (`isReading(status)`) se rechaza con `live-in-progress`; un
  `liveId` inexistente con `live-not-found`; sin credenciales de R2 con `archive-not-configured`
  sin tocar la red.
- **S8 (lectura con DuckDB)** El formato se lee con `read_json(..., columns = { type: 'VARCHAR',
  payload: 'JSON', ... })`: `payload` heterogéneo por tipo no inventa columnas.
- **S9 (no objetivos)** No se purga nada acá; no se vuelve a guardar `extras`; no hay Parquet ni
  DuckDB en el producto; no se archivan vivos en curso; no se define retención de los archivos.

## Tasks

| id | qué | route | commit |
|---|---|---|---|
| T1 | `schema.ts`: `lives.archivedAt`/`archivePrefix` + tabla `archiveFailures` (`by_live`) (S4, S6) | parent | `pendiente` |
| T2 | `lib/liveArchive.ts`: claves, `meta.json`, líneas JSONL y gzip determinista (S2, S3, S8) | parent | pendiente |
| T3 | `liveArchive.ts`: `internalAction` que pagina, sube los tres objetos y marca o falla (S1, S4-S7) | parent | pendiente |
| T4 | Tests: formato, idempotencia, guardas, fallo que no marca, éxito que limpia el fallo (S1-S7) | parent | pendiente |
| T5 | Deploy a dev y corrida real contra un vivo cerrado, con el objeto leído de vuelta (S1, S5) | parent | pendiente |

## Log

- **L1** (humano, 2026-12-09): «aceptado, dale con la implementacion» sobre el issue #116, con las
  tres decisiones previas: R2 de Cloudflare con prefijo por tienda, se archivan las filas
  **derivadas** (no se recupera `extras`), y la purga **bloquea y avisa**.
- **L2** (decisión de implementación, parent): la action pagina con `internalQuery` cada colección
  (comentarios por `by_live_time`, eventos por `by_live_sequence`) en vez de materializar el vivo
  entero: una acción que devuelve todo choca con los límites de lectura y de tamaño de respuesta.
- **L3** (decisión de implementación, parent): una fila de fallo **por vivo** (upsert), no una por
  intento: es lo que un panel puede mostrar sin crecer sin techo. `attempts` cuenta los intentos.
- **L4** (riesgo asumido): `R2_*` no está configurado todavía; sin credenciales la action responde
  `archive-not-configured` y la corrida real (T5) queda a la espera de que el humano cree el bucket
  y cargue las variables.- **L5** (hallazgo, parent, 2026-12-09): un módulo `"use node"` **sólo puede definir actions**. El
  primer deploy lo rechazó: «`archiveSource` defined in `liveArchive.js` is a Query function. Only
  actions can be defined in Node.js». Los datos viven en `convex/liveArchiveData.ts` (queries y
  mutations, runtime normal) y `convex/liveArchive.ts` queda con la action y el bundle de Node.
- **L6** (hallazgo, parent, 2026-12-09): `aws4fetch` **reintenta por defecto diez veces** con backoff
  exponencial desde 50 ms. Con eso, una respuesta 500 no devuelve nunca —el cliente se queda
  reintentando— y el fallo jamás llega al registro que existe para mostrarlo. El cliente se crea con
  `retries: 0`: el reintento es del cron de #102, no del cliente HTTP. Un test que espera un 500 lo
  detectó como timeout, no como error.
- **L7** (decisión, parent): una action que falla **responde** `{ archived: false, code }` en vez de
  lanzar. El llamador es un job programado que necesita el resultado para decidir el reintento, y
  `convex-test` además no propaga el rechazo de una action: el test quedaba colgado, lo que hizo
  visible que el contrato de excepción no servía a nadie.
- **L8** (estado): `tsc` de convex limpio, `tsc` de la app limpio, **56 archivos / 1486 tests** en
  verde, dev desplegado. La corrida real contra un vivo cerrado responde `archive-not-configured`,
  que es S7 funcionando. **T5 (subida real) queda esperando el bucket y las credenciales.**
- **L9** (verificación, parent, 2026-12-13): R2 habilitado por el humano, bucket `livefy-archive`
  creado, las cuatro `R2_*` cargadas. Corrida real sobre `m170te47pfzz…`: `{archived: true,
  comments: 32, events: 245}`; los tres objetos descargados del bucket remoto miden 643 B / 5.938 B /
  40.267 B y sus líneas son exactamente 32 y 245, como declara `meta.json`. `events` viene ascendente
  de 1 a 245; los `roomUserSeq` del archivo **no traen `avatarUrl`** (el recorte de #112 viaja al
  archivo); las filas de comentarios **sí** llevan `user.avatarUrl`, porque es la columna `liveUser`.
  Consultas de DuckDB sobre el objeto descargado: comentarios por minuto (7/8/13/4) y pico de
  audiencia 222 en 85 frames, sin columnas inventadas.
- **L10** (trampa de herramienta): `wrangler r2 object get` usa un R2 **local simulado** por defecto;
  sin `--remote` escribe archivos de 0 B, que parecen un archivado fallido.
- **L11** (ajuste del humano, 2026-12-14, tres iteraciones del prefijo): primero «con el nombre de la
  tienda» y la fecha; después «no sea el nombre … sino el canal de tiktok desde el cual se hace el
  live»; y al final «volvamos al shop= con el ID de la tienda de convex, y podemos mantener el live=
  con el timestamp … y mantengamos el meta.json». Estado final: `shop=<shopId>/live=<yyyymmddhhmmss>/`,
  con el `stamp` en el reloj del operador (UTC-5 fijo) y el `meta.json` conservando `shop.id`,
  `shop.handle`, `live.id`, `live.channelHandle` y `live.roomId`. Los tres prefijos de las iteraciones
  anteriores se borraron del bucket para no dejar formatos conviviendo. Verificado en dev: el mismo
  vivo quedó en `shop=k173…/live=20261209164951/` con 32 comentarios y 245 eventos.
