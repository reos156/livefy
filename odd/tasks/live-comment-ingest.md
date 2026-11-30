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

S11 — The data model must support per-shop publishing identities from the start, even while only one is used. Quoted from the issue's deferred section, per the user's decision on 2026-11-30.
> El modelo de datos deberá soportar identidades por tienda desde el principio, aunque en su momento se use una sola. Los alias de correo ya existen y funcionan: `mundokawaii@livefy.co` y `operador@livefy.co`.

S12 — A comment carries the person who said it under one shared validator and one name, `user`, required on a comment and optional on an event. Decided by the user after this document was first presented.
> la tabla liveEvents trae el campo actor pero no veo eso en liveComments, explicame mejor [...] de resto estoy de acuerdo

## Tasks

- T1 — Capture script that saves raw frames and reports counts per event type; run it against a real live channel. `S1, S4, S10` — inline — commit: 7998044
- T2 — Sanitize the capture into versioned fixtures (stable synthetic ids, structure and types preserved, edge cases kept). `S4, S7` — inline — commit: 7998044
- T3 — Data model: `lives`, `liveComments`, `liveEvents` and `channelAccounts`, the shared `liveUser` and `liveConnection` validators, and the schema tests. `S3, S5, S11, S12` — worker — commit: 2319c14
- T4a — Pure ingestor module: frame normalization, close-code classification, the four S5 states and the backoff with a cap; tests over the versioned fixtures, no network, no key. `S2, S5, S6, S7` — worker — commit: ea429d3
- T4b — Producer inside Convex: a `"use node"` action that opens the vendor WebSocket, normalizes with the logic proven in `electron/live-ingest.cjs`, writes through internal mutations and reschedules itself inside the runtime's duration limit. The key stays in the deployment env where it already lives. `S2, S3, S5, S6, S7` — worker — commit: 1c8cd58
- T4c — Wire `lives.viewers` from the `roomUserSeq` reading. The count is already stored as an event with its payload, so nothing is lost; the denormalized field is what a dashboard reads in one document. `S2` — worker — commit: ae83a3e
- T4d — Give the transmission a birth: `openTransmission` (idempotent per shop and room, born `reconnecting`) and `stopReading`. Without it the producer had no `liveId` to read into and criterion 2 had no entry point. `S3, S5` — worker — commit: ae83a3e
- T4e — Make the stop real: `isReading` gates every continuation and `ingestBatch` never resurrects a `disconnected` transmission. Found by the live proof, not by a test. `S5, S6` — inline — commit: 218e4a1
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
- L7 — Real capture, `@aljazeera`, 2026-11-30T02:5xZ, 150 s window, 445 frames: `member 282`, `roomUserSeq 68`, `like 52`, `chat 26`, `social 7`, `ping 5`, `roomInfo 1`, `aiSummary 1`, `gameServerFeature 1`, `hotRoom 1`, `privilegeAdvance 1`. `roomInfo` carried `roomId=7711752005601594113`. Close `code=1005` (no status), which is the client closing the socket itself at the end of the window, not a vendor fault. Note: the issue named five event types; the wire carries six more, and `ping` proves the session emits keepalives that must not be stored as comments.
- L8 — First sanitizer run leaked twice, both caught before committing: `avatarUrl` survived because the docs name the field `profilePictureUrl` and the payload uses a different key, and one comment carried a third party's handle in its own text (`"@Nawaf88877777"`). Fixed by matching identity keys by pattern instead of an exact list, by replacing any `tiktokcdn` URL whatever key holds it, and by scrubbing at-sign mentions inside comment text. The script now refuses to write a fixture whose serialized JSON still matches a key, a CDN URL or a mention. Final fixture: 41 frames kept (all 26 `chat`, the handshake, one or two of every other type), 71 KiB.
- L9 — Commit `7998044` holds T1 and T2: 1785 added lines, of which 1288 are the JSON fixture; the authored code and the feature document are 497. Recorded here because the slice rule counts authored lines, not data.
- L10 — Open dependency confirmed by `gh issue list`: no R4 issue exists yet, so the `lives` modelling the issue points at has no owner to decide it. Whatever shape T3 picks is a durable schema choice for a table R4 will later fill.
- L11 — The first fixture was still contaminated and a plain text scan could not see it: the vendor ships opaque protobuf hex under `extras`/`rawTag`, and decoding the 70 blobs of this capture exposed 26 CDN avatar URLs and 8 real `secUid` values. Those fields are now removed instead of sanitized, and the leak check decodes every hex or base64 run it finds before writing. This is the third leak the sanitizer caught (avatarUrl, in-comment handle, encoded blob), which is why the check is pattern-plus-decode rather than a field list.
- L12 — User decision on the open dependency, verbatim: «podemos definir lives completo ahora, basate en la api de tiktools debemos soportar todo lo que nos ofrece la api y ten en cuenta las dos tablas que hacen cumplir S3, antes de implementar dime como lo abordaras y no se si me lo presentas en un esquema de bd o alguna manera de facil entendimiento». T3 becomes the full `lives` model instead of the minimal pair, and the shape is presented for approval before any schema is written. `S9` still excludes writing to the live, so `/chat-send` and the publishing identity stay out.
- L13 — User, verbatim, on the naming defect the first presentation carried: «la tabla liveEvents trae el campo actor pero no veo eso en liveComments, explicame mejor 1. de resto estoy de acuerdo». Resolved as S12: one validator, one name `user`, the difference expressed by optionality. Two names for the same vendor object was a defect in this document, not a distinction.
- L14 — User, verbatim: «este modelos soportaria la futura implementacion de /chat_send». It did not: it had no place for a publishing identity, no direction on a comment and no delivery state. User then chose to carry the shape now, so T3 adds `channelAccounts` plus `direction`, `delivery` and `channelAccountId` on `liveComments`. No sending is implemented — S9 still holds — and `direction` is required only because the table is born now and has no rows to backfill.
- L15 — Two assertions inside the six frozen RED tests of this document's own test text were unsatisfiable and both were defects in the spec, not in the implementation: the hand-written `lives` field list put `endedAt` before `endReason` while default `Array.sort` puts `endReason` first, and `liveComments.user.isOptional` was expected to be `undefined` while convex 1.46.0 encodes a required object field as `'required'`. Both corrected by the parent keeping the same requirement (the same twelve names; `user` still required).
- L16 — T3 committed as `2319c14` with `typecheck` exit 0 and 835 tests green (827 before the slice). The schema is inert until `convex dev` runs against an environment; nothing was deployed.
- L17 — T4a committed as `ea429d3`: 25 fixture-driven tests, 860 green. Two defects were corrected in review of the worker's output: `createIngestor` gave only four retry delays while `backoffDelay` defines five (the comparison was `>=` where the budget means `>`), and a comment on `MAX_ATTEMPTS` stated the opposite of what the code did. Both fixed by the parent, with the affected test rewritten to assert the five delays and the ending on the sixth close.
- L18 — The approved placement (socket and key in the Electron main process) turned out to be the most expensive of the three, and it was never verified when it was proposed. An exploration of the existing seams found: main cannot mint a Clerk JWT (the SDK exposes only `cleanup`/`isPrimaryInstance`, and main holds the encrypted token cache, not a minter), main reads no environment variable at all, and a renderer WebSocket is blocked by the CSP `connect-src` with no `api.tik.tools` entry. User chose the third option, verbatim: producer inside Convex, so the key stays in the deployment env and no new secret or IPC seam is introduced.
- L19 — Evidence that the relayed edge does not bill one request per event against the API counters, which is what makes a Convex-hosted relayed producer affordable on the Basic tier: `GET /webcast/rate_limits` reported `daily.used: 17` immediately after a capture that carried 445 events, so 445 forwarded events did not move the daily counter by 445. The 30 request/minute limit therefore does not bind the reading.
- L20 — Raw capture deleted from `/tmp` once the sanitized fixtures were committed: it held third-party personal data and the fixtures are the artefact that survives.
- L21 — T4b moved the pure ingestor from `electron/live-ingest.cjs` to `convex/lib/liveIngest.ts`: Convex bundles only files inside `convex/`, so an action cannot import a CommonJS module from `electron/`. The 25 assertions moved unchanged, which is the proof the move altered no behaviour.
- L22 — The spec's de-duplication rule was wrong and the fixture proved it: `messageUuid` is not unique per comment. The capture carries **26 chats under 6 uuids**, so deduplicating on `(liveId, messageUuid)` would have silently dropped 20 real comments — a violation of S3, not a saving. Identity is now `(messageUuid, sentAt, text)`: a replayed frame matches all three and is a counted no-op, while two different comments that share a uuid are both kept. Pinned by a test that replays the whole fixture twice.
- L23 — Runtime facts behind T4b, verified rather than assumed: a `"use node"` action is killed at 10 minutes (the runtime page says 30 for the default runtime and the limits page says 10 flatly; the conservative figure is used), the Node runtime is Node 24 so `WebSocket` is global and no dependency is needed, actions have no `ctx.db` so writes batch through `internalMutation`, and `ctx.scheduler.runAfter` is available in actions with scheduled runs executed at most once and never retried. What is **not** documented anywhere is whether the sandbox tolerates a socket open for minutes; the window is therefore 240 s with a 300 s ceiling, and only a deploy against a real live can answer it.
- L24 — T4b committed as `1c8cd58`; 878 tests green, root `tsc` and `convex/tsconfig.json` both clean. The producer scrubs the deployment key out of any close reason before it can become a stored `failure.message`, because the key travels inside the socket URL (S7).
- L25 — Slice boundaries on `feat/live-comment-ingest`, four commits: `7998044` capture + sanitizer + fixture, `2319c14` schema, `ea429d3` pure ingestor, `1c8cd58` producer + writer. The 4679 counted lines are dominated by the JSON fixture; the reviewable surface is the TypeScript modules and their tests.
- L26 — Deploy authorised by the user, verbatim: «Corrélo vos: `bunx convex dev --once`». Target announced before running and confirmed from the CLI's own output: `polite-parrot-887` (`reos156:livefy:dev`). Ten indexes were added and the functions were ready in 19 s. Production (`deafening-hummingbird-262`) is a different deployment and was never touched.
- L27 — The deployment held the **old invalid key**: the stored `TIKTOOLS_API_KEY` answered `http=401` while the regenerated one answered 200. It was replaced with `convex env set`, passing the value from `docs/credentials_tiktools.txt` without printing it. A `suspended-risk` with `failure.code: close-4401` in the database means this configuration, not a code defect.
- L28 — **Security incident, disclosed to the user:** to identify the deploy target I ran `bunx convex env list`, and this CLI version prints values, so the Clerk `JWT_PRIVATE_KEY` and `JWKS` of the dev deployment appeared in the session transcript. The user was told to rotate that key pair. `env list` must never be run in this repository; use `convex env get <NAME>`.
- L29 — Trying to prove criterion 2 exposed that the transmission had no birth: `runSession` requires a `liveId` and nothing created one. Closed as T4d, which is also what makes S10 literal — the reading is now startable from a command.
- L30 — **Criterion 2 proven against a real live.** `@aljazeera`, room `7711752005601594113`, live at the time. `openTransmission` created `m17cdwggqhhs04e457bsnv08458k6vc3`; `bunx convex run liveProducer:runSession` read one 60-second window with exit 0; the database then held **8 comments and 174 events** for that transmission, with `viewers: { viewerCount: 6209, totalViewers: 11722451 }` and a stored comment carrying `direction: 'in'`, a user and its `sentAt`. Nothing about this was simulated: the deployment's own key opened the vendor socket and the frames landed in the tables.
- L31 — The same proof exposed a defect no test had: **the reading could not be switched off.** A check minutes later showed 9 comments and 215 events and `status: connected` — the window chain had rescheduled itself and `stopReading` only painted the row, which the next flush painted back. Fixed as T4e, since an operator must be able to stop what they started (S6).
- L32 — Verifying the fix needed three attempts and the first two were read wrong: `stopReading` landed mid-window, and both counts were taken while that window was still flushing, which looked like a chain that would not die. The honest measurement is the silence: the last stored event is 02:04:05, one window after the stop, and nothing has arrived since. Confirmed over 300 s: 13 comments and 945 events before and after, `lastEventAt` unchanged, `status: disconnected`. Known limitation, recorded rather than hidden: the stop takes effect at the next window boundary (up to 240 s), because the guard is asked when rescheduling and the already-scheduled function cannot be cancelled — its id is not stored.
- L33 — Evidence posted in issue #45 (comment 7269432550), as the user asked once the live proof existed. It states the key tier, the capture counts, the three vendor surprises, the model, the live proof, the defect the proof found, the confirmed stop, the checks and the deployment scope, and leaves the UI to its own issue.