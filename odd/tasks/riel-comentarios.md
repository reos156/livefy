# Comments rail with the real reading (issue #58, R3.3)

Show the comments TikTools reads in the panel's rail, and make the four reading states unmistakable. Depends on R3.1, which already reads and persists.

Branch: `feat/live-comment-ingest` (see L2 for why). Design: `design/riel-comentarios/01-estados-en-el-riel.html`, chosen by the user.

## Specs

S1 — The rail shows real comments from the authenticated shop's reading.
> El riel muestra comentarios reales provenientes de `liveComments` de la tienda autenticada.

S2 — Author, text and time per comment; long text and emoji do not break it.
> Un comentario muestra autor, texto y hora; un comentario largo no rompe el layout y el emoji se ve como emoji.

S3 — Reading, with no comments, says so and is not an error.
> Con la lectura activa y sin comentarios, el riel dice que no hay comentarios todavía y **no** muestra un error.

S4 — The four states have distinct copy.
> Sin live, el riel dice que no hay live; con el live terminado, que terminó; si la lectura falló, que no se pudo leer y por qué. Los cuatro textos son distintos.

S5 — A new comment appears without reloading.
> Un comentario nuevo aparece sin recargar la pantalla.

S6 — The shop cannot be supplied by the client.
> La consulta no acepta una tienda por argumento: pedir otra tienda no es posible desde el cliente.

S7 — Many comments scroll; the newest is reachable.
> Con muchos comentarios el riel hace scroll y el más nuevo es alcanzable sin perderse.

S8 — Checks green, and the human exercises the screen.
> `bun run typecheck` y `bun run test` en verde, con tests de la consulta y de los estados del riel.
> **Aceptación humana**: la pantalla la ejercita el humano en la app de escritorio. Los tests prueban comportamiento; no prueban aceptación.

S9 — Non-objectives, verbatim from the issue.
> - Responder en el live, manual o automático; `/chat-send`; identidades de publicación. La tabla `channelAccounts` existe desde R3.1, pero este alcance no envía nada.
> - Regalos, likes, espectadores u otras métricas: se guardan como eventos, pero mostrarlos es otra iteración.
> - Cambiar el modelo de datos, el productor o el contrato de estados. Si algo de R3.1 no alcanza, se dice acá y se resuelve en su propio issue.
> - Cambiar el visor de TikTok, su superficie aislada o el retraimiento de R3.2.
> - Facturación y planes.

## Tasks

- T1 — `convex/liveFeed.ts`: one query, identity-scoped, returning the newest transmission of the shop with its state and its most recent comments in the order the rail renders. `S1, S4, S5, S6` — worker — commit: 180c957
- T2 — `convex/lives.ts`: a public mutation that retries the reading of the transmission that failed, reusing the room already known. The rail's failure state needs an action that exists. `S4` — worker — commit: 180c957
- T3 — `src/live.tsx`: the rail renders the feed and the four states, with the artboard as the visual spec and the design system tokens. `S2, S3, S4, S7` — inline — commit: d058ac6
- T4 — Tests: the query scoped and ordered, the retry mutation, and the four rail states. `S8` — worker + inline — commit: 180c957, d058ac6
- T5 — Checks, Windows mirror sync, and the human's acceptance. `S8` — pending — commit: pending
- T6 — Amendment: the reading is the shop's own live. `lives:startReading` resolves the shop's channel, asks the vendor whether it is on air, creates no transmission when it is not, and the panel fires it on open behind the same gate the viewer uses. `S1, S4` — worker + inline — commit: 553a139, bebbd8f

## Log

- L1 — User request, verbatim: «Implement the design artboard design/riel-comentarios/01-estados-en-el-riel.html».
- L2 — Branch decision: `feat/live-comment-ingest` is unpublished and carries the tables and the reading this scope consumes, so #58 cannot branch from `main` yet. Rather than stack a second branch, the work continues here and the delivery is split into two pull requests, #45 first. Recorded because the repo's rule is one branch per scope.
- L3 — The artboard carries a «Reintentar» button in the failure state. Shipping a button that does nothing is worse than shipping none, so T2 makes it real for the transmission that already has a room; starting a reading for a shop that never had one stays out of scope and is named as such.
- L4 — T1/T2 committed as `180c957`: the query takes no arguments at all, which is how S6 is satisfied by construction rather than by a rule someone has to remember. Tests: 8 for the query (including two shops isolated), 5 for the mutation, the 12 existing `checkStatus` cases untouched.
- L5 — T3 committed as `d058ac6`. Two decisions worth the record: `reconnecting` is not a failure state, because the producer reschedules itself between windows and reading it as a failure would flash «no pudimos leer» every four minutes; and a fifth copy exists for a reading somebody stopped on purpose, since «no pudimos leer» would be a lie there.
- L6 — The worker flagged `hasMore` as computed before the inbound filter; fixed in review so the flag describes the page the rail will actually show. Latent only today, because no outbound comment can exist yet.
- L7 — Checks: 908 tests green, `tsc` clean at the root and under `convex/tsconfig.json`. Windows mirror synced so the screen can be exercised; the change touches `package.json`'s typecheck script but adds no dependency, so that side needs no install.
- L8 — Independent verification (Risk item 2) returned scoping and ordering correct, the four states distinct and reachable, S3 proved and S7 met, with an explicit caveat that S5 (reactivity) needs a deployed backend to observe. It found one real copy defect and one test gap, both fixed in `b2b2789`: a socket that closes normally stores `disconnected` without a failure, so the rail claimed «alguien la detuvo» for a close nobody caused — the copy now reads the recorded reason; and no test would have caught an optional shop id added later, so one now refuses an argument that tries to name a shop. Its advisories, recorded and not acted on: `restartReading` reopens any newest transmission and not only a failed one (only the owning shop can, and the button shows on failure only), and a `suspended-risk` row without a failure would render as reading (the producer always writes one).
- L9 — Deployed to development (`polite-parrot-887`) so the panel's query exists; until then the rail would call a function the deployment never had.
- L10 — The user asked why the rail read a hardcoded live instead of the one the app shows, verbatim: «pero porque se lee unos comentarios de un live harcodeado y no del live que se visualiza en la app». Both halves were true: `aljazeera` was demo data I had attached to their shop by hand, and the product had no path from «the live the viewer opens» to «the live being read». Issue #58 was amended and the scope agreed before any code.
- L11 — The amendment shipped as `553a139` and `bebbd8f`. The review caught a defect that would have been fatal and silent: the guard asked `isReading`, which answers true for anything but `disconnected`, so once the first live ended `startReading` would answer «already reading» forever and the shop would be read exactly once. The guard is now `connected` or `reconnecting`, with a regression test that fails without it.
- L12 — The demo transmission was deleted from the development database in batches, because a single transaction could not read the stored event payloads under the 16 MB limit. Its chain had to be stopped first: reopening it had restarted the reading, which is why deletions were racing inserts. Nothing about that tooling was committed.