# #110 (V4) — `watch` y `lineup` dejan de pagar el lote

Feature: separar de `lives` los campos que cambian por lote (contadores, audiencia, liveness) a un
documento propio que sólo lea quien los necesita, para que `liveFeed.watch` y `lineup.current` se
re-ejecuten en transiciones y no cada ~10 s durante todo un vivo. Rama
`feat/watch-fila-por-transicion`, cortada de `https-origin/main` (`a9ad3af`).

## Specs

- **S1 (aislamiento por transición)** Un lote de ingesta **no** modifica el documento de `lives`.
  Los campos que cambian por lote —`stats`, `viewers`, `lastEventAt`— viven en la tabla nueva
  `liveRuntime`, un documento por vivo. `lives` sólo se escribe cuando cambia algo de identidad o de
  estado (`status`, `endedAt`, `endReason`, `failure`).
- **S2 (`watch` = identidad y estado)** `liveFeed.watch` no lee ningún documento que cambie por lote y
  su vista conserva `status`, `endedAt`, `endReason` y `failure`; deja de exponer `comments`.
- **S3 (contador)** El contador que muestra el riel sale del bridge cuando hay sesión local
  (`IngestFacts.comments`) y, cuando no la hay, de `liveFeed.counter`, una query que lee únicamente
  `liveRuntime`. En los dos caminos el número coincide con el guardado.
- **S4 (las tres preguntas intactas)** Siguen vivas y cubiertas por tests, sin cambio de
  comportamiento: liberar el socket cuando la lectura terminó en otra ventana (#96/B3), curar un
  socket obsoleto al montar, y publicar los hechos del registro cuando esta ventana no tiene sesión.
- **S5 (`lineup.current` sin lote)** `lineup.current` no se re-ejecuta por un lote: resuelve «la lista
  es la del vivo» leyendo `lives.status`, que ya no se reescribe por lote.
- **S6 (`lastEventAt` y `viewers` conservados, sin lector)** Ambos se guardan en `liveRuntime`.
  Ningún lector nuevo en este issue: no hay quien los muestre hoy y este issue no inventa uno.
- **S7 (un solo dueño del dato)** Una mutation interna de backfill, por lotes y por vivo, crea el
  `liveRuntime` de cada `lives` existente con sus `stats`/`viewers`/`lastEventAt` y **limpia** esos
  campos de `lives`. Es idempotente: una segunda corrida no inserta ni borra nada.
- **S8 (medición)** Medición antes/después con la misma ventana de 3 minutos y el desglose por función
  del dashboard, registrada en el issue #110.
- **S9 (no objetivos)** No se toca el riel, el stream local, la transcripción ni los seis estados, y
  no cambia el comportamiento de las tres preguntas de S4.

## Tasks

| id | qué | route | commit |
|---|---|---|---|
| T1 | `schema.ts`: tabla `liveRuntime` (`by_live`); los tres campos siguen declarados hasta el commit del release (S1, S6) | parent | `06dbb35` |
| T2 | `liveIngestWrites.ts`: patch de `lives` sólo en transición + upsert de `liveRuntime` por lote (S1, S6) | parent | `06dbb35` |
| T3 | `liveRuntimeBackfill.ts` + tests (schema real y fixture congelado): copia, merge y limpieza (S7) | parent | `6d04f69` |
| T4 | `liveFeed.watch` sin `comments`, `liveFeed.counter` nuevo, `feed` leyendo `liveRuntime` (S2, S5) | parent | `f307a7f` |
| T5 | Renderer: contador desde el bridge o desde `counter`, `recordFacts` con el contador, tests del panel (S3, S4) | parent | `f307a7f` |
| T6 | `schema.ts` sin los tres campos: segunda mitad del release (S7) | parent | `f81f98d` |
| T7 | Deploy a dev en tres pasos, backfill y medición de 3 min (S7, S8) | parent | — |

## Log

- **L1** (humano, 2026-12-08): «alinea a main y comencemos con #110».
- **L2** (humano, 2026-12-08, sobre los campos sin lector): «Moverlos a `liveRuntime` sin lector» —
  `lastEventAt` y `viewers` se conservan en el documento nuevo, sin lector.
- **L3** (humano, 2026-12-08, sobre los contadores ya guardados): «Backfill: copiar y limpiar» —
  mutation interna que crea el `liveRuntime` y limpia los campos de `lives`.
- **L4** (evidencia, explore, 2026-12-08): el patch por lote está en
  `apps/desktop/convex/liveIngestWrites.ts:301-309` y escribe `status` y `stats` **siempre**; Convx
  invalida por documento, así que `liveFeed.watch` (47 llamadas, 46,8 KB) y `lineup.current`
  (`lib/products.ts:136-146`, 47 llamadas, 98,3 KB) se re-ejecutan cada lote. `lives.viewers` y
  `lives.lastEventAt` no tienen lector. La detección de lectura muerta vive en `src/panel.tsx:47-56`
  (`DEAD_READING_MS = 10_000`) y `useLiveRetraction`, sobre el estado del ingestor local.
- **L5** (riesgo asumido): este cambio toca un contrato compartido (`lives.stats`) y datos existentes
  (backfill). Riesgo items 1 y 3 → verificación independiente al cerrar.
- **L6** (hallazgo, parent, 2026-12-08): quitar `stats`/`viewers`/`lastEventAt` del schema **en el
  mismo deploy** que deja de escribirlos es rechazado por el propio deployment: «Document with ID
  "m171t72xy7f7s3nj06zhzqwkwn8kbjz7" in table "lives" does not match the schema: Object contains
  extra field `stats` that is not in the validator». El orden obligatorio es en tres pasos, y es
  procedimiento de release, no un detalle: (1) deploy con los tres campos todavía aceptados, (2)
  correr `liveRuntimeBackfill:backfillBatch`, (3) deploy sin los campos. Ejecutado en dev
  `polite-parrot-887`: `backfillPlan` 14 pendientes → `backfillBatch` `{visited: 14, created: 14,
  cleaned: 14, pending: 0}` → `backfillPlan` `{pending: 0, alreadyMoved: 14}` → tercer deploy en
  verde. En producción hay que repetir los tres pasos en ese orden.
- **L7** (verificación, parent, 2026-12-08): `tsc -p convex/tsconfig.json` limpio, `tsc --noEmit` de
  la app limpio, suite completa en verde (**53 archivos, 1457 tests**). Nota de harness para tests
  futuros: `type Test = ReturnType<typeof convexTest>` pierde el data model del schema, así que un
  `withIndex` sobre `liveRuntime` dentro de `t.run` no tipa; los helpers leen la tabla con
  `collect()` y filtran.
- **L8** (pendiente): la medición de S8 (ventana de 3 minutos, desglose por función) necesita un
  vivo real en el espejo de Windows; queda a la espera de que el humano lo abra.
- **L9** (entrega, parent): cuatro commits y **791 líneas autoradas** en
  `feat/watch-fila-por-transicion`: `6555d7c` (schema + writer, 270), `081ac5a` (backfill, 215),
  `6a09538` (queries + renderer, 200), `0be404d` (este registro). Es una rebanada por encima de las
  ~400 líneas: se entrega como **un PR** con los cuatro commits, y el riesgo compartido (item 3) va
  en `6555d7c`+`6a09538`, que sí se pueden tomar por separado. Espejo de Windows sincronizado
  (`--apply`); `package.json` no cambió, no hace falta instalar nada en Windows.- **L10** (verificación independiente, 2026-12-08 — `gentle-ai-verify`, veredicto `fail`): dos defectos
  reales sobre el backfill y uno de entrega. (a) **Bloqueante, pérdida de contadores**: si el vivo ya
  tenía `liveRuntime`, el brazo existente borraba `stats`/`viewers`/`lastEventAt` de la fila **sin
  copiarlos**, y ese caso es alcanzable en el release documentado — entre el deploy 1 y el paso 2
  cualquier vivo leído crea su `liveRuntime` primero. Reproducido: fila con 40 comentarios +
  documento con 3 → la corrida dejaba 3 y borraba los 40. (b) Decía «por lotes y por vivo» pero
  recorría todas las filas en **una** transacción. (c) El paso 1 del release no era un artefacto
  reproducible: ningún commit tenía el schema tolerante. Corregido: el brazo existente **suma** los
  contadores (los dos conjuntos son disjuntos: la fila contó lo anterior al split, el documento lo
  posterior) y la audiencia y el último frame quedan en su observación más nueva; la mutation toma
  `limit` (100 por defecto) y `pending` es lo que dice si hay que volver; el release se ordenó en
  commits: `06dbb35` (schema tolerante + writer) → `6d04f69` (backfill) → `f307a7f` (rail nuevo) →
  `f81f98d` (quita los campos). La copia quedó cubierta por
  `liveRuntimeBackfill.legacy.test.ts` sobre `lib/legacyLiveSchema.ts`, un fixture congelado del
  schema anterior (el actual rechaza esas filas, por eso hacía falta).
- **L11** (verificación, 2026-12-08, tras la corrección): `tsc -p convex/tsconfig.json` limpio,
  `tsc --noEmit` de la app limpio, suite completa en verde (**54 archivos, 1461 tests**), y cada
  commit de la serie quedó verde por separado. **1049 líneas autoradas en 5 commits** (los cuatro de código más este registro): es una rebanada
  por encima de las ~400, así que se entrega como **un PR** cuya descripción nombra las dos mitades
  del deploy; el riesgo compartido (item 3) está en `06dbb35`+`f307a7f` y el de datos (item 1) en
  `6d04f69`, que se pueden tomar por separado.
- **L12** (pendiente): la medición de S8 sigue sin correr — necesita un vivo real de ~3 minutos
  abierto desde el espejo de Windows.
- **L13** (re-verificación independiente, 2026-12-08 — veredicto `pass`, sin bloqueantes): los cinco
  puntos de L10 quedaron cerrados. Los números que reprodujo: merge sobre un documento existente →
  `{comments: 43, …}`, audiencia y último frame en la observación nueva, segunda corrida `{0,0,0,0}`
  (sin doble conteo); `limit: 1` sobre dos vivos → `pending: 1` y luego `0`; el árbol del paso 1
  (`6d04f69`) despliega y su propia suite pasa. Advertencias aplicadas: (i) **el paso 1 del release
  es `f307a7f`, no `6d04f69`** — con el árbol del backfill solo, el riel viejo lee `lives.stats`, que
  nadie escribe desde `06dbb35`, así que el contador sin sesión local queda congelado durante la
  ventana entre los dos deploys; (ii) el merge **suma** porque los dos conjuntos son disjuntos: una
  migración que solo copie, sin borrar, haría doble conteo, así que el runbook la prohíbe antes de
  este paso; (iii) `limit` se acota a [1, 500] —un `0` de tipeo ya no es una corrida que no avanza— y
  `pending` se deriva de lo que la llamada no tomó, con lo que deja de leer toda la tabla dos veces;
  (iv) el fixture `lib/legacyLiveSchema` viaja como módulo del deployment y no lo importa nadie del
  backend. S8 sigue sin medir (L12).
- **L13** (verificación independiente, segunda pasada, 2026-12-08): **`pass`**, sin bloqueantes.
  Reproducido su propio caso del bloqueante —fila con 40 comentarios + documento con 3— y ahora el
  documento queda en 43; segunda corrida `{0,0,0,0}` sin volver a sumar. `limit: 1` sobre dos vivos
  contesta `pending` 1 y luego 0. El release es ejecutable sólo con commits. Checks: `tsc` de convex
  limpio, `tsc` de la app limpio, **54 archivos / 1463 tests** en verde, y los tests del fixture
  (6 casos) cubren copia, merge, fallback de audiencia, paginado y el borde de `limit`. El fixture no
  esconde nada: sus números coinciden con los de un schema derivado del real.
- **L14** (corrección de runbook, tras L13): el **paso 1 es `f307a7f`, no `6d04f69`**. En `6d04f69`
  el riel viejo todavía lee `live.stats?.comments` (`liveFeed.ts:220` de ese árbol) y desde `06dbb35`
  nada escribe esos contadores: un vivo sin sesión local mostraría el número congelado durante la
  ventana entre el paso 1 y el paso 2. `f307a7f` ya trae el riel leyendo el documento nuevo.
  Orden final: deploy `f307a7f` → `backfillBatch` hasta `pending: 0` → deploy `f81f98d`.
  Dos avisos del verificador que van al runbook: (a) **ningún script de copia-sólo** puede preceder
  al backfill — su merge asume contadores disjuntos y sumaría doble si el documento ya los tuviera;
  (b) `pending` sigue leyendo toda la tabla `lives` en cada llamada: las escrituras están acotadas,
  las lecturas no, y eso importa en un deployment con muchos vivos.
- **L15** (estado de la rama): `9238692` acota `limit` a `[1, 500]` y deriva `pending` de lo que la
  llamada no tomó (un `limit: 0` desde la shell era una migración que nunca avanzaba); queda después
  del commit que quita los campos, así que el paso 1 ejecuta la versión anterior del backfill, cuya
  semántica es la misma. `convex/lib/legacyLiveSchema.ts` viaja como módulo inerte del deployment.
