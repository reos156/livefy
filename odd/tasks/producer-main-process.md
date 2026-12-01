# Producer in the main process (issue #60, R3.5)

Move the TikTools reader out of Convex and into Electron's main process, with a scoped ticket instead of the master key, and a durable outbox. One socket per live instead of sixty.

Feature: issue #60. Design: none — this is backend and IPC, no screen changes beyond the rail already built.

## Specs

S1 — Turning the live on opens **one** socket and the rail receives the events.
> Encender el live abre **un solo** socket y el riel recibe los eventos.

S2 — A four-hour live costs at most five connections.
> Un live de 4 h consume a lo sumo **5 conexiones** (reconexión antes del vencimiento del token).

S3 — The master key never reaches the renderer, a log or the repository; the token that reaches the client is scoped to the channel, to one socket, and expires.
> La key maestra no aparece en el proceso renderer, en logs ni en el repositorio; el token que llega al cliente está acotado al canal, a un socket y vence.

S4 — A comment written with the app open reaches `liveComments`; if the renderer unmounts and comes back, nothing is lost and nothing is duplicated.
> Un comentario escrito con la app abierta llega a `liveComments`; si el renderer se desmonta y vuelve, **nada se pierde ni se duplica**.

S5 — Killing the app mid-batch does not lose what the outbox already wrote: reopening replays it.
> Matar la app a mitad de un lote no pierde lo ya escrito en el outbox: al reabrir se reproduce.

S6 — A full outbox cuts the socket and says so, instead of filling the disk.
> Si el outbox supera su tope, el socket se corta y el estado lo dice, en vez de llenar el disco.

S7 — The ingest mutation derives the shop from the identity and refuses another shop's transmission.
> La mutation de ingesta deriva la tienda de la identidad y rechaza escribir en la transmisión de otra tienda.

S8 — Checks green, and the human exercises the app.
> `bun run typecheck` y `bun run test` en verde.
> **Aceptación humana**: se ejercita en la app de escritorio.

S9 — Non-objectives, verbatim.
> - Enviar nada al live (`/chat-send`), identidades de publicación, IA.
> - Cambiar el contrato de estados de seis valores, el modelo de datos o las pantallas.
> - Redis, colas externas o un servidor propio: quedan anotados como tema abierto, no se implementan.
> - Leer con la app cerrada: con el socket en main, la lectura vive mientras la app está abierta.

## Tasks

- T1 — `lib/tiktools.ts`: `mintSocketTicket`, scoped to one creator and one socket, never account-wide. `S3` — worker — commit: pending
- T2 — `lives:mintTicket`: public action, identity-scoped, returns the token to that caller only. `S3` — worker — commit: pending
- T3 — `liveIngest:open` and `liveIngest:append`: the public write path, sharing one batch implementation with the internal one. `S7` — worker — commit: pending
- T4 — `electron/ingest-*.cjs`: the socket reader in main, batching, reconnect before expiry, and the SQLite outbox with atomic ack. `S1, S2, S5, S6` — pending — commit: pending
- T5 — IPC contract and preload bridge, through `requireRenderer` like the existing channels. `S1, S4` — pending — commit: pending
- T6 — Renderer: subscribe to batches, normalize with the proven module, append through the public mutation, ack. `S4` — pending — commit: pending
- T7 — Power control wiring: on mints and starts, off stops. `S1` — pending — commit: pending
- T8 — Retire the Convex producer, keeping the pure module and its tests. `S2` — pending — commit: pending
- T9 — Checks, deploy, Windows sync, connection count measured on a real live, human acceptance. `S8` — pending — commit: pending

## Log

- L1 — User decision, verbatim: «dale, procedamos con mover el productor con node:sqlite».
- L2 — The gate I had set for myself passed before anything was written: `ELECTRON_RUN_AS_NODE=1` on the packaged Electron reported `node: 24.18.0`, `node:sqlite: SI`, a working insert/select roundtrip and `journal_mode=WAL`. Without that, the plan would have needed `better-sqlite3` and a native rebuild on both platforms.
- L3 — The economics behind it: 300 WS connections per day are shared by every client of the BASIC key. Windows inside Convex cost 15 sockets per live-hour (~20 live-hours/day, ~5 clients); one socket per live costs 5 per four-hour live (~240 live-hours/day, ~50 clients).
- L4 — Security of the ticket, verified rather than assumed: a JWT minted with `allowed_creators`, `max_websockets: 1` and `expire_after: 300` carries those claims, works for the allowed channel and closes `4403` for any other. A token minted **without** `allowed_creators` is account-wide, which is why T1 forbids sending a body without it.