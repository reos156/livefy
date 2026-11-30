# Live comment ingest (issue #45, R3.1)

Automate reading TikTok LIVE comments for a shop through the TikTools WebSocket and persist them as Livefy data. Replying is out of scope.

Branch: `feat/live-comment-ingest`. Source of truth: issue #45 (`[MVP] R3.1 — Lectura automática de los comentarios del live`).

## Specs

S1 — A real call with the new key answers 200, and the evidence is posted in the issue.
> Una llamada real a TikTools con la key nueva responde 200, no 401, y la evidencia queda pegada acá.

S2 — Ingest by WebSocket, `chat` normalized, every other type recorded with its type.
> Ingesta de eventos del live por el WebSocket de TikTools (`uniqueId` del canal + apiKey), normalizando al menos `chat`; los demás tipos (`gift`, `like`, `member`, `roomUserSeq`, `roomInfo`) se registran con su tipo aunque no se muestren.

S3 — Comments persisted and linked to both the shop and the transmission.
> Persistencia de los comentarios asociados a la tienda y a la transmisión.

S4 — Real fixtures captured on the first session with a valid key, sanitized before committing, and tests that run with no network and no key.
> **Captura de fixtures reales en la primera sesión con key válida**, no al final.

> Existe un conjunto de fixtures reales **saneadas**, versionadas, y los tests corren **sin red y sin key**.

> Los comentarios reales traen `uniqueId`, `nickname`, `profilePictureUrl`, `userId` y `secUid` de personas reales. Las fixtures se **sanean antes de commitear**: handles, nicknames e ids reemplazados por valores sintéticos estables, conservando estructura, tipos y casos límite. No se publica el dato personal de un tercero por comodidad de test.

S5 — Distinct states: no-live, live ended, cannot-read and no-comments are never confused.
> `roomInfo`, el cierre de conexión y el error de transporte se modelan como estados distintos: «sin live», «live terminado» y «no se pudo leer» no se confunden con «no hay comentarios».

S6 — Reconnection with backoff and a cap; the state stays visible and there is no infinite loop.
> Reconexión con backoff y tope: una caída se reintenta, el estado queda visible y no hay bucle infinito.

S7 — The key never reaches logs, fixtures or the repository.
> La key no aparece en logs, ni en fixtures, ni en el repo.

S8 — Both checks green.
> `bun run typecheck` y `bun run test` en verde.

S9 — Non-objectives, verbatim.
> **No objetivos, explícitos:** responder en el live, manual o automático; `/chat-send`; identidades de publicación por tienda; IA; `convex/http.ts` y Kapso; cualquier cambio de UI en el visor o el panel; planes y facturación.

S10 — Headless verification of the reading, with no UI involvement.
> Verificación headless: la lectura se prueba con un comando y con fixtures, sin UI.

## Tasks

- T1 — Capture script that saves raw frames and reports counts per event type; run it against a real live channel. `S1, S4, S10` — inline — commit: pending
- T2 — Sanitize the capture into versioned fixtures (stable synthetic ids, structure and types preserved, edge cases kept). `S4, S7` — inline — commit: pending
- T3 — Comments and transmission data model, decided with the pending `lives` modelling question. `S3` — pending — commit: pending
- T4 — Ingestor: normalization of `chat` plus type-tagged recording of the rest, distinct connection states, backoff with cap. Tests against fixtures, no network, no key. `S2, S5, S6, S7` — pending — commit: pending
- T5 — Checks (`typecheck`, `test`) plus docs/help text for any command introduced. `S8, S10` — pending — commit: pending
- T6 — Post the capture evidence (counts per event type, 200 on the real call) in issue #45. `S1, S4` — pending — commit: pending

## Log

- L1 — User request, verbatim: «Podemos comenzar con el issue #45».
- L2 — Scope read from issue #45 (body fetched 2026-11-30 with `gh issue view 45`). The issue records the key as invalid since 2026-11-26 and marks it as the blocking dependency.
- L3 — Verified 2026-11-30: `TIKTOOLS_API_KEY` as exported in the shell still returns `http=401 {"status_code":-1,"error":"Invalid API key"}` from `POST /webcast/bulk_live_check`, `GET /webcast/check_alive` and via each documented auth mechanism (`x-api-key`, `Authorization: Bearer`, `?apiKey=`). Header is not the cause.
- L4 — User, verbatim: «Acabe de regenerar "tiktools_livefy_key" la key de tiktools y actualize el docs/credentials_tiktools.txt». The file was not opened; the key is piped into the API client without being printed.
- L5 — Verified with the regenerated key: `POST /webcast/bulk_live_check` → `http=200` `{"status_code":0,...}`. S1 satisfied. The shell `TIKTOOLS_API_KEY` still holds the old invalid value; scripts must not rely on it.
- L6 — Live channel discovery: `/webcast/leaderboard/popular` is masked on this plan (`gated: true`, every row `is_live:false`, `room:null`) and `/webcast/feed`, `/webcast/discover` are `403 Endpoint not available on your plan`. `POST /webcast/bulk_live_check` caps at 10 ids (`Exceeded bulk check limit. Max: 10, Got: 15`). `aljazeera` reported `alive_status: live`, room `7711752005601594113` at 2026-11-30T02:51Z — chosen as the capture target.