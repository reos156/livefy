# Disparador del archivo a R2 al cerrar el vivo (#119, V8)

Feature: que ninguna transmisión cerrada se quede sin archivo. Hoy `liveArchive.archiveLive` existe y
funciona — la prueba de #116 escribió 245 eventos y 32 comentarios — y **nadie la llama**: no hay un
`ctx.scheduler`, ni una mutation, ni un proceso de Electron que la encole. Consecuencia medida en
`polite-parrot-887`: 1 de 17 transmisiones con `archivedAt`, y es la archivada a mano. La guarda de
#102 sin archivo no borra nada, así que la retención no podía abrirse nunca sola.

## Specs

- **S1 (disparo en el cierre)** Cuando una transmisión pasa a un estado terminal (`isOver` en
  `convex/lib/liveConnection.ts`), el mismo backend encola `internal.liveArchive.archiveLive` con
  `ctx.scheduler.runAfter(0, …)`. El cierre ocurre en **cinco** rutas y las cinco lo disparan:
  1. `convex/liveIngestWrites.ts` → `writeBatch`, en el bloque `if (isOver(nextStatus))`.
  2. `convex/liveIngestWrites.ts` → `supersedeReading` (patch a `ended`, `SUPERSEDED`).
  3. `convex/liveIngestWrites.ts` → `recordFailure`, cuando `isOver(failure.status)`.
  4. `convex/liveIngestWrites.ts` → `stopReading` (patch a `disconnected`, `STOPPED`).
  5. `convex/liveIngest.ts` → `finish` (patch a `ended`, `STREAM_END`): **el cierre más común**, porque
     lo llama `src/lib/ingest-client.ts` cuando el vendor termina de transmitir.
  Una sola ruta que falte deja un vivo que nunca se archiva: no se acepta.
- **S2 (idempotencia)** Encolar dos veces la misma transmisión no produce dos archivos ni dos prefijos:
  el prefijo sale de `startedAt` y `markArchived` es un patch idempotente. No se agrega ningún estado
  nuevo para deduplicar; la garantía es la de #116 y se prueba, no se asume.
- **S3 (reintento acotado)** `archiveLive` gana un argumento opcional `attempt` (por defecto 0). Cuando
  la respuesta es un fallo **transitorio** (`upload`, `archive-failed`) y `attempt < MAX_ATTEMPTS`, la
  propia acción se reencadena con retraso creciente. Los fallos **semánticos** (`not-found`,
  `in-progress`, `not-configured`) no se reintentan: reintentarlos no cambia la respuesta.
- **S4 (nada se queda en silencio)** Agotados los intentos, la fila de `archiveFailures` (S6 de #116)
  queda con el último `code` y `message`, y el vivo sigue sin `archivedAt` — visible para el operador y
  para el barrido de S5. Un fallo nunca se traga.
- **S5 (barrido de cerradas sin archivo)** Nueva `internalMutation liveArchiveBackfill:archiveClosedBatch`
  que recorre `lives` por lotes acotados, elige las que no tienen `archivedAt` y cuyo estado está
  **`isOver`** — no «no está en lectura»: `reconnecting` es un intento de lectura en curso y archivar
  esa fila congela un archivo que el próximo lote invalida — y encola `archiveLive` para cada una. Es a la vez el archivo masivo de este issue y el
  reintento de última instancia. Devuelve cuántas encoló y si quedan más, para encadenar.
- **S6 (vivo en lectura no se archiva)** `archiveLive` ya se niega con `in-progress`; el barrido no lo
  encola siquiera. Un vivo pegado en `connected` (#118) queda fuera y se informa, no se fuerza.
- **S7 (contrato)** Nada de lo observable cambia: `liveFeed`, `lives`, `lineup` y las pantallas no
  modifican su comportamiento. El disparo es un efecto de la transición, no un cambio de contrato.
- **S8 (verificación)** La suite cubre: que cada una de las cuatro rutas encola el archivo; que un
  archivo repetido es idempotente; que un fallo transitorio se reintenta y uno semántico no; y que el
  barrido elige sólo cerradas sin archivo. En dev, el barrido archiva las 16 pendientes y `purgePlan`
  (ya en `main` desde #102) deja de reportar `no-archive` para ellas.

## Tasks

| id | qué | route | commit |
|---|---|---|---|
| T1 | `convex/archiveSchedule.ts`: helper `scheduleArchive(ctx, liveId)` y sus cuatro llamadas (S1) | worker | — |
| T2 | `convex/liveArchive.ts`: `attempt` + reintento acotado con backoff (S3, S4) | worker | — |
| T3 | `convex/liveArchiveBackfill.ts`: `archiveClosedBatch` (S5, S6) | worker | — |
| T4 | Tests de T1-T3 (S2, S8) | worker | — |
| T5 | Verificación: suite `convex`, `tsc -p convex/tsconfig.json`, `tsc --noEmit` | parent | — |
| T6 | Deploy a dev, correr el barrido, verificar los tres objetos en el bucket y `purgePlan` (S8) | parent | — |

## Log

- **L1** (humano, 2026-12-14): «ese disparador debe vivir cuando se cierra el vivo, agregalo al issue
  #119». Decisión: el disparo es el cierre, no un cron.
- **L2** (humano, 2026-12-14): «ya hice el merge de #120» → #120 mergeado como `15541ca`; #119 se corta
  desde `main` actualizado, sin ramas apiladas, y el criterio 3 se verifica con `purgePlan` ya en `main`.
- **L3** (hallazgo, parent): `liveArchive.archiveLive` no tenía ningún llamador. `grep` sobre
  `apps/desktop` sin `_generated` ni tests: sólo la acción, sus imports y el `recordArchiveFailureRow`
  de la purga.
- **L4** (decisión, parent): el reintento se implementa **dentro de la acción** con `attempt` y tope,
  y no con un cron nuevo: `archiveLive` ya responde `{archived:false, code}` justamente para que el
  trabajo decida, y el barrido de S5 cubre el caso de haber agotado los intentos.
- **L5** (corrección de spec, parent, 2026-12-14): el worker marcó como evidencia dos huecos que eran
  míos, no suyos. (a) había **cinco** rutas de cierre, no cuatro: `liveIngest.finish` patchea `ended`
  con `STREAM_END` y la llama el cliente cuando el vendor termina de transmitir, o sea que es el cierre
  más común — dejarla sin disparador dejaba sin archivo el caso normal. (b) el barrido seleccionaba por
  `!isReading`, que incluye `reconnecting`, un intento en curso: pasa a `isOver`. Las dos correcciones
  van con su test antes de la verificación.
- **L6** (límite de rebanada, parent): un commit (`eebb5ae`, 711 líneas agregadas), de las cuales 453
  son los dos archivos de test y 74 este documento; el comportamiento nuevo son ~180. No se parte
  porque tests y código de la misma conducta van juntos y el primer slice quedaría sin verificación.
  Se publica como un PR, igual que V1.

