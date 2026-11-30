# The rail as a timeline (issue #59, R3.4)

Show what the operator sees in the TikTok viewer: comments, gifts, joins and likes in one thread ordered by time. The data is already stored; this projects and draws it.

Feature: issue #59. Design: none — the human excepted the artboard-first premise for this scope, recorded in the issue.

## Specs

S1 — The rail shows gifts, joins and likes beside the comments, ordered by time.
> El riel muestra regalos, uniones y likes junto a los comentarios, ordenados por hora.

S2 — Each type carries its minimum fact.
> Un regalo muestra como mínimo el nombre y la cantidad; una unión, que la persona se unió; un like, que hubo likes.

S3 — A burst of likes must not bury the comments.
> Una ráfaga de likes no tapa los comentarios: se agrupa o se resume.

S4 — All three types come from real sanitized fixtures, and the tests run with no network and no key.
> Los tres tipos vienen de fixtures reales saneadas, y los tests corren sin red y sin key.

S5 — An unknown type never breaks the rail.
> Un tipo no reconocido no rompe el riel: se ignora.

S6 — The query still accepts no shop.
> La consulta no acepta una tienda por argumento.

S7 — Checks green, and the human exercises the screen.
> `bun run typecheck` y `bun run test` en verde.
> **Aceptación humana**: la pantalla la ejercita el humano en la app de escritorio.

S8 — Non-objectives, verbatim.
> - Enviar nada al live, `/chat-send` ni identidades de publicación.
> - Los tipos que no son de audiencia: batallas, encuestas, anuncios del cuarto, resúmenes de IA. Se siguen guardando crudos y no se muestran.
> - Métricas y agregados del dashboard: el contador de espectadores y los totales son de R4.
> - Cambiar el modelo de datos, el productor o el contrato de estados de R3.1.
> - Cambiar el visor de TikTok.

## Tasks

- T1 — Real `gift`, `member` and `like` fixtures taken from the operator's stored reading and sanitized by the same tool as the capture. `S4` — worker — commit: dd428d7
- T2 — `convex/lib/liveTimeline.ts`: the typed projection, one case per type, and `null` for anything unmodelled. `S2, S5` — worker — commit: dd428d7
- T3 — `liveFeed:feed` returns one timeline ordered by time, keeping its identity scoping. `S1, S6` — worker — commit: dd428d7
- T4 — The rail draws each kind: comment as today, gift with its name and count, join with its phrase, likes grouped. `S1, S2, S3` — inline — commit: 83ae7ec
- T5 — Tests of the rail per kind, the like burst and the unknown type. `S3, S5, S7` — inline — commit: 83ae7ec
- T6 — Checks, deploy to dev, Windows mirror sync, and the human's acceptance. `S7` — pending — commit: pending

## Log

- L1 — User request, verbatim: «funcionan la lectura de los comentarios, pero los otros eventos como la notificacion que se unio un usuario o que envio gifts no esta, es por alcance? se podria implementar ya o lo dejamos para otro issue».
- L2 — The answer to that question, corrected once: it is scope (issue #58 excludes it), and the data is already stored, so only projection and rendering were missing. I first said gift fixtures did not exist, which read as "gifts are not received"; the user challenged it and was right — the capture simply had no gifts, while the operator's own stored reading does.
- L3 — User decision on the route, verbatim: «Issue nuevo, sin artboards (decido yo y apruebas)». The artboard-first premise is excepted for this scope, recorded in the issue itself so the exception is explicit rather than tacit.
- L4 — Issue #59 opened with that exception written into it: the agent decides the design and the human approves the result in the app, not the options.
- L5 — Gift shape confirmed from the operator's own stored reading rather than assumed: `giftName`, `diamondCount`, `repeatCount`, `giftId`, `giftPictureUrl`, `giftType`, `groupId`, `transactionId`, `repeatEnd` inside the payload. That is what the fixtures and the projection are built against.- L6 — The worker stopped on a failing check that was not its own: `tsc -p convex/tsconfig.json` reported that `newestTransmissionRef` declared `Id<'lives'> | null` while the query returns `{ liveId, status }`. That was my defect from the retry guard in #58 — the runtime is untyped, so no test had seen it. Fixed as `5c5d559`.
- L7 — Fixtures: 15 real frames (gift 4, member 6, like 5) from the operator's own stored reading. The sanitizer gained `senderUserId`/`receiverUserId`/`anchorUserId`, which gift frames use to name people and which the anchored key pattern did not see; gift, group and transaction ids stay because they identify a gift, not a person. The raw extract was deleted after sanitizing.
- L8 — Rendering decisions, taken under the exception the human recorded: the comment keeps its current shape, the gift names what was sent and how many, the join is quieter than a comment, and a run of likes collapses into one row so a burst cannot bury a comment. Everything unmodelled is dropped on the server, before it could become a row.
- L9 — The operator reported the rail showing a past live while the viewer played another, verbatim: «esta trayendo los comentarios de un live pasado y no del actual». It was my defect from the #58 retry guard: `already-reading` compared the status only, so a transmission of a previous live still marked `connected` answered it for every future one. The data confirmed it — the shop's channel was `theprincesseslive` and the single transmission belonged to `maiky.detalles`.
- L10 — Fixed in `167ce83`: the room the vendor reports now decides, a stale transmission of another room is closed with `SUPERSEDED` (neither a failure nor a stop, and closing it is what ends its window chain), and a channel that is off the air closes the stale row too so the rail can say «no hay live». The vendor is asked once before the guard, which is the only way to know whether the row belongs to this live; the test that asserted "no network call" was corrected to "one call, and no write", because the requirement is not to duplicate the reading, not to avoid asking.
- L11 — The operator reported the rail still filling after the stream ended, verbatim: «cuando se detenga el live se deben detener la captura de la api de tiktools y en este momento no esta funcionando asi». Ending depended on the socket sending a terminal close, and a live that goes quiet does not always send one, so the window chain kept opening sockets against a room nobody was broadcasting. Fixed in `5981381` with two mechanisms: the `streamEnd` announcement now ends the session on the terminal path, and before a window schedules its continuation the producer asks the vendor whether the room is still on the air — one request per window, and the reading ends as `STREAM_END` when the answer is no.
- L12 — The operator corrected my reading of the previous report, verbatim: «yo me referia cuando se detiene el live desde la app desde el boton de power on/off no que el live en tiktok realmente se acabe». The capture was tied to the panel rather than to the surface, so closing the viewer left it reading. Fixed in `5e41683`: `lives:stopReading` takes no arguments, resolves the shop from the identity and the transmission from its newest row, and writes the stop the writer already owns. The power control now drives both ends — opening starts the reading, closing stops it — and `open()` answers whether the surface actually mounted so a reading only starts for a viewer that exists.
