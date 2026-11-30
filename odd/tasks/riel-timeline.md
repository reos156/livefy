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

- T1 — Real `gift`, `member` and `like` fixtures taken from the operator's stored reading and sanitized by the same tool as the capture. `S4` — worker — commit: pending
- T2 — `convex/lib/liveTimeline.ts`: the typed projection, one case per type, and `null` for anything unmodelled. `S2, S5` — worker — commit: pending
- T3 — `liveFeed:feed` returns one timeline ordered by time, keeping its identity scoping. `S1, S6` — worker — commit: pending
- T4 — The rail draws each kind: comment as today, gift with its name and count, join with its phrase, likes grouped. `S1, S2, S3` — inline — commit: pending
- T5 — Tests of the rail per kind, the like burst and the unknown type. `S3, S5, S7` — inline — commit: pending
- T6 — Checks, deploy to dev, Windows mirror sync, and the human's acceptance. `S7` — pending — commit: pending

## Log

- L1 — User request, verbatim: «funcionan la lectura de los comentarios, pero los otros eventos como la notificacion que se unio un usuario o que envio gifts no esta, es por alcance? se podria implementar ya o lo dejamos para otro issue».
- L2 — The answer to that question, corrected once: it is scope (issue #58 excludes it), and the data is already stored, so only projection and rendering were missing. I first said gift fixtures did not exist, which read as "gifts are not received"; the user challenged it and was right — the capture simply had no gifts, while the operator's own stored reading does.
- L3 — User decision on the route, verbatim: «Issue nuevo, sin artboards (decido yo y apruebas)». The artboard-first premise is excepted for this scope, recorded in the issue itself so the exception is explicit rather than tacit.
- L4 — Issue #59 opened with that exception written into it: the agent decides the design and the human approves the result in the app, not the options.
- L5 — Gift shape confirmed from the operator's own stored reading rather than assumed: `giftName`, `diamondCount`, `repeatCount`, `giftId`, `giftPictureUrl`, `giftType`, `groupId`, `transactionId`, `repeatEnd` inside the payload. That is what the fixtures and the projection are built against.