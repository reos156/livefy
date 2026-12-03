# B2 — el socket que nace después de que el lector dejó de correr

Feature de #83. Rama `fix/ingest-socket-huerfano`, cortada de `https-origin/main` con B1 ya mergeado. Documento corto porque el alcance es de una pieza: el lector de ingesta y su test.

## Specs

**S1.** Primero se reproduce el camino alcanzable, y el test que lo fija se escribe **antes** del arreglo: un `livefy:ingest-stop` que llega mientras `connect()` está dentro de `await ticket()`. Hoy ese camino está inferido, no medido, y el issue #83 pide la reproducción antes de darlo por hecho. Reproducción en rojo sobre el código actual, o una explicación medida de por qué no se alcanza.

**S2.** El socket no puede nacer después de que el lector dejó de correr. Si `running` ya es falso cuando el ticket resuelve, el socket que se acaba de construir se cierra en el acto y no se asigna: hoy se asigna, los handlers lo dejan sordo y nada vuelve a tocarlo. La condición se re-chequea **después** del `await`, en `connect()`, no sólo en quien lo llama.

**S3.** El invariante se prueba contando conexiones, no estados: después de detener un lector que estaba conectando, no queda ningún socket abierto, ni antes ni después de cerrar la ventana. Un test que mire banderas no detecta un socket que ya es inalcanzable.

**S4.** No cambia ningún contrato. `livefy:ingest-stop`, `livefy:ingest-start`, `livefy:ingest-readers` y `sessions()` conservan su forma y su semántica; el replay del outbox no se toca. El arreglo es interno al lector.

## Tasks

- [ ] **T1** (S1) Reproducir en rojo: test que para un lector durante la conexión y cuenta sockets vivos. Ruta: worker (`electron/ingest-reader.cjs` si hace falta un punto de control, `electron/main-ingest.test.js`). Commit: pendiente.
- [ ] **T2** (S2) Cerrar el socket que nace tarde y no asignarlo. Ruta: worker (`electron/ingest-reader.cjs`). Commit: pendiente.
- [ ] **T3** (S4) Prueba diferencial del camino normal: arrancar, leer, detener y reconectar se comportan igual que antes. Ruta: parent. Commit: pendiente.
- [ ] **T4** (todas) Verificación, espejo a Windows y aceptación humana. Ruta: parent. Commit: pendiente.

## Log

**L1.** «dale con B2» — el operador aprueba arrancar el alcance de #83, cuyas definiciones quedaron escritas en el issue.

**L2.** Contexto de origen, verbatim del issue #83: el defecto apareció verificando B1 (#82). En T4 se agregó un bucle en `startIngest` que liberaba el lector anterior de la misma ventana, y eso habilitó por primera vez el estado que alcanza la ventana entre `await ticket()` y `socket = current`. Medición con dos `livefy:ingest-start` en vuelo y la ventana cerrada: línea base **0** sockets abiertos, variante con el bucle **1**, con `closeCalls=0` y sin aparecer en `livefy:ingest-readers`. El bucle se revirtió en #86; el defecto de fondo es de `connect()` y quedó acá.

**L3.** Límite de la evidencia: con el bucle revertido, el único camino restante sería un `stop` que caiga dentro de `await ticket()`. La forma del código es la misma, pero **no está medido**. Por eso S1 pone la reproducción antes del arreglo: si no se alcanza, el arreglo se justifica por el invariante y no por un fallo reproducido, y eso hay que decirlo.