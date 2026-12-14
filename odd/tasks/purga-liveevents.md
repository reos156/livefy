# Retención y purga de `liveEvents` (V1, issue #102)

Feature: devolver el consumo de Convex a un techo previsible. Hoy `liveEvents` guarda el frame de
cada evento y nada lo purga nunca, así que la tabla crece de forma monotónica. Esta unidad agrega la
retención por vivo terminado, un cron que la ejecuta y la guarda que la ata al archivo durable de
#116. El archivo masivo de los vivos viejos queda **fuera**: es su propio alcance (#119).

## Specs

- **S1 (ventana)** La retención es de **24 horas desde `endedAt`**, en una sola constante exportada
  (`RETENTION_MS`). Un vivo es candidato si y sólo si: `endedAt` **existe** y es anterior a
  `ahora − RETENTION_MS`, y `status` está en `OVER_STATES` (`lib/liveConnection.ts:57`:
  `offline`, `ended`, `disconnected`, `suspended-risk`). `connected` y `reconnecting` no son
  elegibles nunca. Un vivo con `status` terminal y **sin** `endedAt` no se purga jamás (significa
  «nadie vio el final», no «está corriendo»), y `purgePlan` lo informa con ese motivo.
- **S2 (archivo)** Un candidato sin `archivedAt` no se toca: la corrida lo saltea y hace upsert de
  una fila en `archiveFailures` con `code: 'purge-blocked-no-archive'`, reutilizando el upsert de
  #116 (una fila por vivo, `attempts` cuenta corridas). Sin archivo no hay borrado, ni siquiera a
  mano.
- **S3 (barrido por lotes)** Por vivo se borran hasta **200** filas por invocación, las de menor
  `sequence`, encadenando corridas con `ctx.scheduler`. Nunca una transacción sobre la tabla entera:
  leer todas las filas de un vivo es justamente lo que hoy falla con el límite de 16 MB.
- **S4 (piso del riel)** No se borra ninguno de los **40 eventos más nuevos por tipo de los tipos
  que lee el riel** (`INTERACTION_TYPES` de `liveFeed.ts`: `gift`, `like`). El piso se calcula con el
  índice `by_live_type` en orden descendente y tope 40, sin escanear la tabla.
- **S5 (marca de purgado)** Cuando un vivo ya no tiene nada fuera del piso, se marca `lives.purgedAt`
  y sale del conjunto de candidatos. Sin esa marca el barrido elegiría siempre el mismo vivo y nunca
  avanzaría al siguiente (inanición).
- **S6 (idempotencia)** Una segunda corrida sobre un vivo ya purgado borra 0 filas y no reescribe
  nada. Correr el barrido sobre el mismo vivo dos veces no rompe nada.
- **S7 (cron)** `apps/desktop/convex/crons.ts` (que hoy no existe) registra la corrida **cada 6
  horas**. El tick se reencadena sólo mientras haya trabajo y con un tope de profundidad, para no
  encadenar sin fin si algo falla.
- **S8 (plan)** `purgePlan` es una `internalQuery` que informa, por vivo, `status`, `endedAt`,
  `archivedAt`, `purgedAt`, último `sequence` y elegibilidad con su motivo, **sin borrar nada**.
- **S9 (contrato del riel)** `liveFeed` no cambia de comportamiento. Sólo se exportan sus dos
  constantes (`LIMIT`, `INTERACTION_TYPES`) para que el piso de S4 no derive de un número duplicado.

## Tasks

| id | qué | route | commit |
|---|---|---|---|
| T1 | Tests RED de retención: candidato viejo, ventana, estados no elegibles, `endedAt` ausente, guarda de archivo, piso de 40, lotes e idempotencia (S1-S6) | parent | — |
| T2 | `convex/liveEventsRetention.ts`: constantes, `purgePlan`, `purgeTick`, `purgeBatch` (S1-S6, S8) | parent | — |
| T3 | `schema.ts`: `lives.purgedAt` e índice `by_ended_at` (S1, S5) | parent | — |
| T4 | `liveArchiveData.ts`: extraer el upsert de fallos para que la purga no lo duplique (S2) | parent | — |
| T5 | `crons.ts` con la corrida cada 6 h (S7) | parent | — |
| T6 | Verificación: suite `convex` completa, `tsc -p convex/tsconfig.json`, suite de la app | parent | — |
| T7 | Deploy a dev (`polite-parrot-887`), `purgePlan` y medición antes/después en el issue (criterio 7) | parent | — |
| T8 | Cursor de rango (`before`) en el tick y su test: sin él los bloqueados tapan a los elegibles (S5, S7) | parent | — |

## Log

- **L1** (humano, 2026-12-13): «vamos con tu sugerencia de esa particion». La partición aprobada:
  #102 implementa retención + cron + guarda, y su verificación prueba la guarda **en negativo**;
  archivar los 16 vivos viejos es un alcance aparte.
- **L2** (humano, 2026-12-13): «que estado del live "live.status" se considera para purga, en convex
  veo disconnected, connected y ended, ese estado de "connected" no tiene sentido marcalo para
  investigarlo como una tarea mas adelante no de este issue». El estado pegado se separó en **#118
  (V7)** y no se toca acá.
- **L3** (medición, parent, 2026-12-13, solo lectura sobre dev `polite-parrot-887`): 17 `lives` — 14
  `disconnected`, 2 `ended`, 1 `connected`. La fila `m175qyhw…` está en `connected` desde
  2026-12-01T01:47:54Z con último frame 04:10:00Z y sin `endedAt` (es #118). **16 de las 17 no
  tienen `archivedAt`**: con S2, hoy sólo una sería purgable. Eso es exactamente lo que el alcance
  aparte (#119) desbloquea.
- **L4** (decisión, parent): el piso de S4 se calcula por los **tipos que lee el riel**, no por todos
  los tipos presentes. La letra del criterio dice «por tipo», pero computar el tope de 40 de un tipo
  arbitrario exige recorrer todas sus filas — el muro de 16 MB que este issue existe para evitar — y
  ningún otro tipo tiene lector después del archivo (S2). Queda como desvío declarado en el PR.
- **L5** (decisión, parent): `purgedAt` es un campo nuevo y no derivable. Sin él, un vivo purgado
  sigue siendo candidato y el barrido se queda mirándolo para siempre (S5).
- **L6** (decisión, parent): el barrido informa los bloqueos por archivo faltante en
  `archiveFailures` con `code: 'purge-blocked-no-archive'`, que es la forma en que la decisión del
  humano («bloquear y avisar») queda visible. Consecuencia aceptada y anotada: son 16 filas con
  `attempts` que sube en cada corrida del cron.
- **L7** (entrega parcial, parent, 2026-12-13): el alcance aparte de la partición quedó abierto como
  **#119 (V8)** — archivar en R2 las transmisiones cerradas antes de #116 — con los números medidos:
  16 de 17 sin archivo, así que hoy la purga podría barrer una sola.
- **L8** (corrección de test, parent): el caso del piso esperaba 106..145 para 45 gifts (100..144); lo
  correcto es 105..144. Era un error del test, no del barrido: la implementación recortaba bien.
- **L9** (hallazgo en dev, parent, 2026-12-13): al deployar, el cron barrió la única transmisión
  archivada (`m170te47…`): 244 frames → **29 filas** conservadas, todas `like` (el vivo tenía 29
  likes, menos que el piso, así que el piso completo sobrevivió) y **10** filas
  `purge-blocked-no-archive` en `archiveFailures`, una por vivo examinado. La tabla seguía con 17
  vivos.
- **L10** (defecto encontrado por la corrida real, parent): con `CANDIDATES = 10` y sin cursor de
  rango, los 10 vivos bloqueados más nuevos tapan para siempre a un vivo archivado detrás de ellos —
  inanición, no una hipótesis: dev tiene exactamente esa forma. El tick gana un argumento `before`
  (`lt('endedAt', before ?? cutoff)`) y devuelve el `cursor` con el que se reencadena: una página sin
  nada barrible se deja atrás, y cuando hay objetivo el cursor baja al `endedAt` del barrido para no
  encallar el resto de la página. Un test carga 12 bloqueados delante de un archivado y prueba que
  se alcanza.
- **L11** (límite de rebanada, parent): la unidad entera entró en **un commit** (`30cbbc2`, 848 líneas
  agregadas: 254 del módulo, 434 del test, 93 de este documento, 68 de soporte). Pasa la guía de ~400
  líneas por el tamaño del test, no del comportamiento; no se parte porque separar los tests del
  código que prueban deja el primer commit sin verificación. La forma de entrega —un PR o dos
  rebanadas— se decide al publicar, y queda anotada acá.
- **L12** (verificación independiente, parent, 2026-12-13): `gentle-ai-verify` falló con un defecto del
  proveedor (`400 reasoning_effort must be one of 'low','high','max'`), no con el código; corrió
  `jd-judge-a` en su lugar, read-only. Veredicto: 577/577 tests, `tsc` de convex y de la app en 0,
  **cero defectos bloqueantes**, S1-S9 conformes, y un WARNING real: el cursor con `<` estricto saltea
  para siempre toda transmisión que comparta el milisegundo exacto de `endedAt` con el borde de la
  página. Más tres sugerencias: cota de 16 MB por filas y no por bytes, la fila de `archiveFailures`
  que la purga podía reescribir, y huecos de test (empates, tope de profundidad, el encadenado real).
- **L13** (correcciones del parent sobre esos hallazgos): el cursor gana `seen` (ids ya examinados en
  el borde) y pasa a `lte`, así que un empate se recorre en vez de saltearse; el upsert compartido ya
  **no reescribe** una fila con otro `code` (gana el diagnóstico que llegó primero); y se agregan tres
  tests: empate de 12 transmisiones con un archivado dentro, tope de profundidad, y el encadenado real
  del `ctx.scheduler` con temporizadores falsos. Queda declarado como riesgo residual que la cota de
  16 MB es por cantidad de filas: un `payload` promedio mayor a ~57 KB la rompería, y el vocabulario
  de TikTok está muy lejos de eso.
- **L14** (forma de entrega, parent): dos commits en la rama — `99ae4e5` el barrido (848 líneas) y
  `61602e3` las correcciones de la verificación (186). El primer slice pasa la guía de ~400 líneas por
  el tamaño del test, no del comportamiento; el segundo es revisable solo. Un PR, dos commits.

