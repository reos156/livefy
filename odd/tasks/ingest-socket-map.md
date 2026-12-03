# B3 — la lectura termina cuando el live termina, y cada dial es dueño de su socket

Feature de #90. Rama `fix/ingest-socket-map`, cortada de `https-origin/main` en `abac7e1`. Dos piezas, una por unidad de comportamiento: el heal del riel (renderer) y la propiedad del dial (lector de ingesta). El alcance sale del mapa live → sesión → socket que quedó guardado como `architecture/ingest-socket-map`.

## Specs

**S1.** Cuando el feed dice que la transmisión terminó —`status: 'ended'`, o `'disconnected'`, que es el `stopped` del riel (`src/lib/live-feed.ts:147`)—, esta ventana suelta la lectura que todavía tiene. Hoy el riel pinta el final y el socket sigue abierto: los únicos cierres locales son el frame `streamEnd`, el close del vendor y el control de encendido. Se detiene **una vez por transición al final**, no una vez por montaje: el reclamo pertenece al paso al final, así que un panel que arranca sobre un live ya terminado no gasta nada y todavía suelta el live que termine más tarde en ese mismo montaje. Y **no** se marca la transmisión: el final ya está escrito en el feed y marcarla de nuevo inventaría una detención que nadie pidió.

**S2.** Un panel que nunca abrió un live no emite ningún `stop` al main process. El `stop` del bridge sobre una sesión que no existe es un no-op (el puente arranca sin `current`), y ningún canal IPC se llama en vano.

**S3.** El heal de lectura obsoleta conserva su regla tal cual: sólo `connected`/`reconnecting`, sólo cuando main contesta que **ningún** lector vive, y como máximo una vez por montaje. `null` es respuesta desconocida y nunca «nadie está leyendo», porque un renderer que adivina cierra el live de otro. La regla nueva convive con ésta: el reclamo de una no cancela el reclamo de la otra.

**S4.** En el lector, con un ticket diferido: `start → stop → start` produce **una** llamada a `socketFactory`, un socket abierto y ninguno cerrado por accidente. Hoy el último dial pisa `socket` y el primero queda sin referencia y con los listeners mudos (`alive()` compara `connection`): un socket vivo que nadie puede cerrar.

**S5.** Un dial superado por un `start` o un `stop` posterior no puede matar la lectura que lo reemplazó, ni cuando su ticket resuelve ni cuando rechaza. Hoy su falla entra a `fail()` y deja en `failed` una lectura que nunca falló.

**S6.** No cambia nada del comportamiento existente del lector: la reconexión antes del vencimiento sigue reemplazando el socket, un `stop` dentro del `await ticket()` sigue sin construir nada (#83), y el batcheo, el replay y el outbox quedan iguales.

**S7.** Ningún contrato cambia: `livefy:ingest-*` conservan forma y semántica, y no se toca Convex —sin schema, sin funciones, sin deploy—. `bun run test` y `bun run typecheck` en verde.

## Tasks

- [x] **T1** (S1, S2, S3) El riel suelta su lectura cuando el feed dice que la transmisión terminó, sin tocar la regla del heal obsoleto. Ruta: parent (`apps/desktop/src/live.tsx`, `apps/desktop/src/panel.test.tsx`). Commit: `fa8424a`, corregido en `8f66e74`.
- [x] **T2** (S4, S5, S6) El dial es dueño de su socket: contador de generación comparado después del `await ticket()`, y una falla superada no toca la lectura vigente. Ruta: parent (`apps/desktop/electron/ingest-reader.cjs`, `apps/desktop/electron/ingest-reader.test.js`). Commit: `eb8953f`, corregido en `d0925fa`.
- [x] **T3** (S7, todas) Verificación, espejo a Windows y entrega. Ruta: parent. Commit: el commit del documento. Verificación y espejo hechos; el merge del PR queda del humano.

## Log

**L1.** «listo, vamos asi 1 y 4 en uno issue y pr, luego en otro issue 2 y guardemos como trabajo futuro 3. Ledger de sockets en main — socketId → {session, liveId, openedAt} + sweep. Es el invariante de observabilidad que pediste; detecta, no previene, y agrega estado a mantener en sincronía.»

**L2.** Origen del alcance: `architecture/ingest-socket-map`, y la verificación de hoy sobre `abac7e1`. El hueco del punto 1 quedó verificado leyendo código: `live.tsx:169` es el único `ingest.stop()` y el heal de `live.tsx:499-513` sólo entra con `connected`/`reconnecting`. El punto 2 (la carrera del dial) se aclaró al medir el caller: el ticket de `main` es sincrónico y de un solo uso, así que hoy el segundo dial tira `a fresh ticket is needed` y `fail()` mata la lectura vigente — el resultado observable es una lectura muerta, no un huérfano. De ahí que S5 exija que una falla superada no toque la lectura vigente: la garantía tiene que ser del lector y no del accidente de que el caller sea sincrónico.

**L3.** Residuo conocido, fuera de alcance: un panel desmontado y remontado durante el refresco de auth pierde la referencia a su sesión, porque el bridge nuevo arranca sin `current`; esa lectura no la puede cerrar el renderer. Es materia de la opción 2 (attach-first) o de la 3 (ledger), no de esta feature.

**L4.** Verificación independiente sobre el diff (S1-S7, el `connect` es código compartido con la reconexión): los siete specs cumplidos, con el rojo de los tests nuevos reproducido sobre el baseline en un worktree aparte y las suites corridas con `--force`, porque la primera corrida devolvió *cache replay*. Dos avisos, ambos aplicados en `8f66e74` y `d0925fa`. El primero era real: el reclamo por montaje se gastaba con un live ya terminado y dejaba sin soltar el que terminara después; la regla pasó a la transición hacia el final. El segundo es higiene y se dice así: el token escrito antes del guard dejaba al `scrub()` apuntando a un ticket que ya no era de nadie, pero ningún mensaje puede llevar un token salvo el de `socketFactory`, que siempre reasigna primero, así que no hay fuga reproducible que pinchar con un test. Evidencia final: `bun run test --force` 1304 tests en 50 archivos, `bun run typecheck --force` limpio, espejo a Windows sincronizado.