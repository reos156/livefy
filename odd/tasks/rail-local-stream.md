# El riel se dibuja con el stream local (#104)

Feature en dos unidades. **U1 (esta)**: el bridge del renderer deja de descartar los frames que
normaliza y publica las filas del riel, el conjunto de comentarios retraídos y el estado del ingestor.
No cambia nada visible: el panel sigue leyendo `liveFeed` hasta U2, que es la que mueve el interruptor.
Diseño completo y diagramas en `docs/live-rail-local-stream.md`.

## Specs

- **S1 (filas)** Por cada lote que el bridge normaliza, expone al renderer las filas del riel ya
  proyectadas: comentarios (`{kind:'comment', ...}`) y eventos `gift`/`like` proyectados con
  `projectEvent`, recibiendo el usuario **de la fila normalizada** (`IngestRecord.user`), no del
  payload. Un tipo que la proyección no dibuja no produce fila.
- **S2 (identidad)** Cada fila publicada lleva una clave estable y única dentro del vivo, según el
  doc: `tiktokMsgId ?? messageUuid ?? \`${type}:${eventAt}:${userId ?? '-'}\``. Dos lotes distintos
  nunca producen la misma clave para filas distintas.
- **S3 (retraídos)** El bridge recuerda los comentarios retraídos (`deletedIds` del lote, hoy enviados
  a `withdraw`) en un conjunto que **sobrevive al `ack`**, y lo expone para que el riel pueda ocultar
  esas filas en vez de dibujarlas.
- **S4 (estado del ingestor)** El bridge publica además lo que hoy no sale de él: `startedAt`,
  `endedAt`, `endReason`, `failure` y el contador de comentarios, tomados de `state()`/`stats()` del
  ingestor. Ausente sigue significando "no se sabe", nunca un valor inventado.
- **S5 (entrega por lote, sin polling)** Las filas se entregan al suscribirse, empujadas por lote; el
  renderer no consulta ni hace polling. Desuscribirse corta la entrega.
- **S6 (nada visible cambia)** `src/live.tsx`, `src/panel.tsx` y el resto del renderer **no se tocan**:
  en U1 el panel sigue leyendo `liveFeed`. La suite del panel debe quedar igual de verde que antes.

## Tasks

| id | qué | route | commit |
|---|---|---|---|
| T1 | Sink de filas proyectadas en `ingest-bridge.ts` (S1, S2, S5) | worker | sin commit |
| T2 | Conjunto de retraídos que sobrevive al ack (S3) | worker | sin commit |
| T3 | Publicación de `state()`/`stats()` (S4) | worker | sin commit |
| T4 | Tests del bridge: filas por lote, clave estable, retracción tras ack, estado publicado, desuscripción | worker | sin commit |
| T5 | Verificación integral + entrega en unidades de commit | parent | `f78220c`, `c5ca75e`, `14a66f7` |

## U2a-1 — merge puro (hecha, `14a66f7`)

`src/lib/live-rail.ts`: `railIdentity(item)`, `mergeRail({history, tail, withdrawn, limit})`,
`railStateFor({status, hasHistory})`. 18 tests deterministas. El panel todavía no lo usa.

## U3 — transcripción local (specs nuevas)

Decisión del humano (2026-12-07): el historial del vivo en curso pagina desde SQLite en main, no desde
Convex. Motivo: costo por scroll (~3,1 MB de comentarios + ~13 MB de eventos por vivo recorrido
completo) y resiliencia ante la cuota agotada.

- **S9 (tabla aparte, durabilidad intacta)** La transcripción es una tabla nueva en la misma base
  SQLite del outbox. `batches` conserva **exactamente** su ciclo actual: se borra al ackear. La
  transcripción se escribe **copiando el lote antes de ese borrado**, así que un frame sin ackear
  nunca se pierde y la cola de pendientes no cambia.
- **S10 (paginación por disco)** Main expone por IPC una página de frames de un vivo, ordenada del
  más nuevo al más viejo con un cursor, para que el renderer proyecte igual que con la cola local.
- **S11 (respaldo)** Si la transcripción no tiene el vivo pedido (uno anterior a esta sesión), el
  panel pide la página a Convex como hoy. Una sola interfaz de paginación decide cuál responde.
- **S12 (limpieza)** La transcripción de un vivo se descarta cuando la lectura empieza otro vivo, y
  al arrancar la app se descarta lo que no sea de la sesión actual. Sin esa regla el archivo crece
  sin techo (un vivo de 3 h ≈ 20 MB).
- **S13 (nada visible cambia)** Ni la apariencia del riel ni el comportamiento del scroll dependen
  de cuál fuente respondió.

## Log

- **L1** (humano, 2026-12-07): merge de #103 hecho; el trabajo de #104 puede empezar sobre `main`
  actualizado, sin apilar ramas.
- **L2** (hallazgos del mapeo, `gentle-ai-explore`, 2026-12-04): el bridge **no publica ninguna fila**
  hoy — sólo `{state, roomId, reason, buffered, sending}` (`ingest-bridge.ts:110-118`); los lotes
  normalizados se descartan tras el `ack` (`:397-408`); los eventos no tienen id local (`sequence` lo
  asigna Convex), los comentarios sí (`messageUuid`); `deletedIds` se extrae (`:250-272`) pero no se
  recuerda; `state()`/`stats()` del ingestor existen (`convex/lib/liveIngest.ts:157-167`, `:445-447`) y
  el bridge nunca los llama.
- **L3** (alcance, parent): U1 no toca `src/live.tsx`, ni `convex/`, ni requiere deploy. El único
  consumidor del riel hoy es `src/live.tsx:550`, y el panel debe quedar idéntico al terminar U1.
- **L4** (riesgo asumido, humano 2026-12-04): una fila puede mostrarse antes de estar persistida; se
  muestra igual. En U1 no aplica todavía porque el panel sigue leyendo Convex.
- **L5** (U1 entregada, worker, 2026-12-07): `f78220c` en `feat/rail-local-stream` (512 líneas, 2
  archivos). Bridge: `subscribe(({ rows, withdrawn }) => void): () => void`, `RailRow = { key, item }`,
  `item` es el `TimelineItem` del proyecto sin tocar y `item.id === key`. Una actualización por lote
  escrito (antes del `ack`); un lote replayado no emite fila nueva; `withdrawn` es un snapshot que
  nunca se achica. `IngestStatus` suma `IngestFacts` (`startedAt`, `endedAt`, `endReason`, `failure`,
  `comments`), opcionales y sólo cuando se saben. Verificación: 30/30 del bridge, 174/174 del panel,
  **1365/1365** de la app, `tsc --noEmit` limpio. Dos RED observados antes del verde.
- **L6** (defecto encontrado, worker): un lote reescrito después de un remontaje se contaba **dos
  veces** en el ingestor. Se corrige cacheando los lotes normalizados por ordinal y soltándolos al
  ackearse. No lo buscábamos: apareció al escribir el test de dedupe de la cola local.
- **L7** (límites que U2 tiene que respetar, worker):
  - `failure` no se publica **nunca** por este camino: main reporta un motivo libre sin código de
    cierre, y armarlo sería inventar. U2 lee `state`/`reason` para los fallos.
  - `endedAt`/`endReason` existen porque el bridge ahora llama `ingestor.closed(4005)` cuando main
    reporta `ended`; `stop()` no llama `stopped()`, así que una lectura detenida no publica hechos.
  - El estado `ended` ahora lleva `roomId` (se publica antes de soltar la sesión). Es aditivo y el
    panel no lo lee; los 174 tests del panel siguen verdes.
  - Quirk existente conservado: el último estado de un lote escrito reporta `buffered: 1`.
  - Nada se bufferiza para un suscriptor tardío: no hay replay de historia. Un remontaje reemite los
    lotes pendientes de la cola bajo las mismas claves, y el merge de U2 absorbe por clave.
- **L8** (U1b entregada, worker, 2026-12-07): `c5ca75e` (329 líneas, 5 archivos). Dos huecos cerrados:
  - **Detención.** `stop()` marca la lectura como detenida en el ingestor (`stopped()` → cierre NORMAL,
    sin fallo) y publica sus hechos antes de soltar la sesión. El riel vuelve a distinguir «detenido»
    de «nunca leyó».
  - **Fallo.** El lector conserva el código que el vendor nombra y lo hace viajar; el bridge se lo
    pasa al ingestor (`closed(code)`), que arma el `failure` con su vocabulario (`4403 →
    NO_PERMISSION`) y `factsOf()` lo publica tal cual. **1005 y 1006 no viajan**: por el protocolo
    (RFC 6455 §7.1.5) son «cerró sin estado» y «no llegó frame de cierre», o sea que el vendor no
    nombró ninguno; publicarlos sería un código inventado con aspecto de ajeno.
  - El contrato IPC **no se aflojó**: `electron/main-ingest.test.js` sigue afirmando el objeto exacto
    del status y pasa sin tocarse.
  - Verificación: lector 22/22, bridge 37/37, panel 174/174, **app entera 1378/1378**, `tsc` limpio y
    `node --check` del `.cjs` limpio. Tres RED observados antes del verde.
- **L9** (forma definitiva del status, para U2a): `state` (`idle|connecting|reading|reconnecting|paused|failed|ended|unsupported`) +
  `buffered` + `roomId?` + `reason?` + `sending?` + `startedAt?` + `endedAt?` + `endReason?` +
  `comments?` + `failure?` — y `failure` ahora es alcanzable de verdad:
  `{ reason, code, at, attempts, message? }`. Sin sesión no hay hechos; lectura detenida → `idle` con
  `endReason: 'NORMAL'`; fin del vendor → `ended` con `'STREAM_END'`; cierre con código del vendor →
  `failed` con el `failure` del ingestor; cierre sin código → `failed` sin `failure`.
- **L10** (decisión del humano, 2026-12-07): el historial pagina desde una **transcripción local en
  SQLite**; Convex queda como respaldo para vivos que no están en este equipo. Cambia el criterio 8
  original («una lectura puntual por montaje»). El motor ya existe (el outbox es `node:sqlite` con
  WAL), y la durabilidad no se toca: se copia a la transcripción antes del borrado del `batches`.
- **L11** (U2a-1 entregada, worker, 2026-12-07): `14a66f7`, `src/lib/live-rail.ts` + 18 tests. La
  retracción se cierra **por identidad** además de por el id crudo, porque el historial dibuja bajo
  su `_id` y la retracción nombra el id del wire: sin eso, la copia persistida seguiría en pantalla.
  `unsupported` se mapea a `failed` (no a `no-live`: afirmar «no hay vivo» sobre la tienda sería
  mentir); `connecting` mapea a `reading` para no perder el historial detrás de un spinner.

**Slice de entrega de U1:** 922 líneas autoradas en 3 commits (`f78220c` bridge con filas y
retracciones, `b919b78` documento, `c5ca75e` final de la lectura). Es la mitad «backend local» de
#104 y no cambia nada visible; se entrega junto con U2a cuando el panel deje de suscribirse, porque
solo entonces el cambio se puede ejercitar en pantalla.- **L12** (U3 entregada, worker, 2026-12-07): transcripción local en SQLite. Esquema:
  `transcript(n INTEGER PRIMARY KEY, live_id, created, frames)` con índice `(live_id, n)`; el ack hace
  **copia → watermark → borrado** dentro de una sola transacción, así que `batches`, `pending` y el
  watermark no cambian de significado. Página por cursor `{n, index}` exclusivo, 50 por defecto y 500
  máximo, por el canal `livefy:ingest-transcript`; `frame` viaja como objeto y `at` es el sello del
  lote. Limpieza: al abrir cada archivo y al empezar otro vivo, con `except` explícito — **nunca toca
  la sesión que está leyendo** y sólo borra `transcript`, nunca `batches`. Verificación: 62 tests en
  los tres archivos de electron, **app entera 1410/1410**, `tsc` limpio y `node --check` en los cuatro
  `.cjs`. Invariantes tocados: **ninguno**.
  Aceptado como costo: la limpieza abre archivos de otras sesiones para acotar el disco (~20 MB por
  vivo); si un archivo no se puede abrir, se saltea en silencio.
- **L13** (U2a-2 entregada, worker, 2026-12-07): el interruptor. `src/live.tsx` dejó de suscribirse a
  `liveFeed:feed`: la primera página sale de la transcripción local del vivo en curso (S10), Convex
  responde **una página puntual por montaje y sólo si el disco no la tiene** (S11), las filas nuevas
  llegan por `bridge.subscribe` (S15) y los seis estados por `railStateFor({status, hasHistory})`
  (S16). La única lectura reactiva que queda es `liveFeed:watch` —una fila, cinco hechos, se re-ejecuta
  sólo cuando cambia la fila del vivo—, que sostiene el testigo de B3 (#96), el heal y la adopción con
  sus reglas intactas; nada hace polling (S18). `IngestStatus` publica `session` para que el riel pida
  la página de main, y `projectStoredFrames` comparte la proyección con la cola viva. Verificación:
  panel 177/177, `live-feed` 13/13, `convex/liveFeed` 25/25, **app entera 1431/1431**, `tsc --noEmit`
  limpio. **Requiere deploy**: `liveFeed:watch` no existe en el deployment hasta correr
  `bunx convex dev` (desarrollo) o `convex deploy` (producción), y `useQuery` falla si falta.
  Cuatro límites que esta unidad **no** resuelve, registrados como decisión y no como arreglo
  silencioso:
  - **Build de navegador (sin `window.livefyIngest`).** El bridge publica `unsupported` y
    `railStateFor` lo mapea a `failed`, así que el preview en navegador mostraría «No pudimos leer los
    comentarios» donde antes dibujaba la página del registro. Decisión pendiente del humano.
  - **Otro equipo leyendo el mismo vivo.** Sin sesión local el riel dice «La lectura se detuvo» con los
    hechos del registro. Coherente con §5.2 (multi-máquina no es requisito); queda como decisión.
  - **`lives.failure` heredado.** No se traduce: vocabularios distintos (código string + `meaning` en
    inglés contra cierre numérico + intentos). Esas filas leen `stopped`/`ended`, no `failed`.
  - **«N leídos».** Ahora es el contador de la lectura en curso, no el total guardado del vivo: cambia
    lo que dice el encabezado después de un remontaje que adopta una sesión.

## Entrega: cuatro PRs secuenciales (decidido 2026-12-07)

El riel local son ~1960 líneas sin el panel, así que no va en un solo PR. Se entrega en cuatro
unidades, **mergeadas en secuencia desde `main`**, sin ramas apiladas:

| PR | contenido | líneas aprox. | ¿cambia la pantalla? |
|---|---|---|---|
| 1 | U1: el bridge publica filas, retracciones y el final de la lectura | ~840 | no |
| 2 | U2a-1: `src/lib/live-rail.ts` (merge e identidad) | ~400 | no |
| 3 | U3: transcripción local en SQLite y su IPC | ~700 | no |
| 4 | U2a-2: el panel deja de suscribirse y consume lo anterior | ~500 | **sí** |

Regla de la secuencia: cada PR se corta de `https-origin/main` **después** de que el anterior mergeó.
Los tres primeros son plomería inerte —no cambia nada visible— y por eso se mergean sin ejercitar
pantalla. El cuarto es el interruptor y **lo acepta el humano ejercitando el riel**.
