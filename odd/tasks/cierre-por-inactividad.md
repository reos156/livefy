# Cierre por inactividad de una transmisión que nunca terminó (#118)

Feature: que una transmisión que dejó de recibir frames sin que nadie la cierre no quede en `connected`
para siempre. El caso real: `m175qyhw…` leyó 2 h 22 min el 2026-12-01 y quedó en `connected` con
`endedAt` ausente durante trece días, sin archivar y sin poder purgarse. Sus registros se borraron el
2026-12-14 con la evidencia capturada en el issue.

## Specs

- **S1 (qué se cierra)** Una transmisión en `connected` o `reconnecting` cuyo último frame es anterior a
  **`STALL_MS` = 30 minutos** se cierra. El silencio se mide sobre `liveRuntime.lastEventAt`; si esa
  transmisión nunca recibió un frame (no hay `liveRuntime`), sobre `lives.startedAt`. La ventana vive en
  una sola constante exportada.
- **S2 (cómo se cierra)** `status: 'disconnected'`, `endedAt:` **el instante del último frame** (o
  `startedAt` si no hubo ninguno), `endReason: 'NO-FRAMES'`. No se inventa un estado nuevo: el
  vocabulario de seis de `lib/liveConnection.ts` no cambia, y `disconnected` ya está en `OVER_STATES`,
  que es lo que hace la transmisión archivable y purgable.
- **S3 (mismo cierre que los otros)** La misma transacción vacía la oferta y la lista del vivo, igual
  que las otras cinco rutas de cierre, y encola el archivo con `scheduleArchive`. Es la **sexta** ruta de
  cierre: una que no archive deja un vivo que nunca entra a la purga, que es el hueco que #119 cerró.
- **S4 (lotes y dry run)** `stallPlan` (internalQuery) informa por transmisión en lectura cuánto hace que
  no llega un frame y si se cerraría, sin escribir nada. `closeStalledBatch` (internalMutation) cierra
  **hasta `STALL_BATCH` = 25 por invocación** y devuelve cuántas cerró, para encadenar sin una
  transacción grande.
- **S5 (idempotencia)** Una segunda corrida no cierra nada: la transmisión ya no está en lectura. Correr
  el barrido dos veces no reescribe `endedAt` ni el motivo.
- **S6 (no toca lo demás)** Una transmisión terminal no se toca, una que recibió un frame hace menos de
  la ventana tampoco, y ninguna pantalla cambia de contrato: `liveFeed`, `lives` y el riel no modifican
  su comportamiento.
- **S7 (cron)** `convex/crons.ts` registra el barrido **cada hora**. Un vivo que muere se nota como
  mucho una hora después, no trece días.
- **S8 (índice)** `lives` gana el índice `by_status` para encontrar las transmisiones en lectura sin
  recorrer la tabla. El dry run y el barrido lo usan.

## Tasks

| id | qué | route | commit |
|---|---|---|---|
| T1 | `convex/liveStallSweep.ts`: `STALL_MS`, `stallPlan`, `closeStalledBatch` (S1-S5) | worker | — |
| T2 | `schema.ts`: índice `by_status` en `lives`; `schema.test.ts` al día (S8) | worker | — |
| T3 | `crons.ts`: el barrido cada hora (S7) | worker | — |
| T4 | `convex/liveStallSweep.test.ts`: cierra el callado, respeta el reciente y el terminal, usa `startedAt` cuando no hubo frames, es idempotente, encola el archivo y no toca el contrato (S1-S6) | worker | — |
| T5 | Verificación: suite `convex`, `tsc -p convex/tsconfig.json`, `tsc --noEmit` (parent) | parent | — |
| T6 | Deploy a dev y `stallPlan` sobre `polite-parrot-887` (parent) | parent | — |

## Log

- **L1** (humano, 2026-12-14): «para esto "necesita una decisión de diseño: cerrar por inactividad
  contra lastEventAt, o marcar disconnected la transmisión anterior al abrir la siguiente" podemos hacer
  el cierre por inactividad con un nuevo estado para identificarlo y que permita su archivado y purga».
- **L2** (decisión, humana, 2026-12-14): entre un séptimo estado y una razón de cierre, elige
  **`disconnected` + `endReason: 'NO-FRAMES'`**: identifica el caso, y `disconnected` ya es terminal para
  el archivo y la purga. No se toca el vocabulario de seis estados ni el mapa de etiquetas del panel.
- **L3** (evidencia, parent, 2026-12-14): el caso real quedó con los últimos 12 frames normales
  (`member`, `roomUserSeq`, `like`), sin `endReason`, sin `failure` y sin `room.finishTime`: la forma de
  un corte duro, no de un cierre del vendor. Los registros de esa transmisión se borraron después de
  capturar la evidencia en el issue.
- **L4** (decisión, parent): la ventana es de 30 minutos y no la del renderer (`DEAD_READING_MS`, mucho
  más corta y pensada para la pantalla): el backend decide sobre una transmisión, no sobre un socket, y
  cerrar demasiado rápido convertiría un hipo de red en un vivo terminado.
- **L5** (límite de rebanada, parent): un commit (`4c03779`, 604 líneas), de las cuales ~330 son el
  test. No se parte por la misma razón que V1 y V8: tests y código de una conducta van juntos, y el
  primer slice quedaría sin verificación. Se publica como un PR.
- **L6** (verificación en dev, parent): deployado a `polite-parrot-887`; el índice `lives.by_status` se
  creó y `stallPlan` responde `{ lives: [], stallMs: 1800000 }` — cero transmisiones en lectura, porque
  el único caso real se borró con su evidencia capturada. El barrido no inventa trabajo donde no lo
  hay; la conducta la fijan los 8 tests.

