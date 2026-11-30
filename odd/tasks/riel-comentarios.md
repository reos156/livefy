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

- T1 — `convex/liveFeed.ts`: one query, identity-scoped, returning the newest transmission of the shop with its state and its most recent comments in the order the rail renders. `S1, S4, S5, S6` — worker — commit: pending
- T2 — `convex/lives.ts`: a public mutation that retries the reading of the transmission that failed, reusing the room already known. The rail's failure state needs an action that exists. `S4` — worker — commit: pending
- T3 — `src/live.tsx`: the rail renders the feed and the four states, with the artboard as the visual spec and the design system tokens. `S2, S3, S4, S7` — inline — commit: pending
- T4 — Tests: the query scoped and ordered, the retry mutation, and the four rail states. `S8` — worker — commit: pending
- T5 — Checks, Windows mirror sync, and the human's acceptance. `S8` — pending — commit: pending

## Log

- L1 — User request, verbatim: «Implement the design artboard design/riel-comentarios/01-estados-en-el-riel.html».
- L2 — Branch decision: `feat/live-comment-ingest` is unpublished and carries the tables and the reading this scope consumes, so #58 cannot branch from `main` yet. Rather than stack a second branch, the work continues here and the delivery is split into two pull requests, #45 first. Recorded because the repo's rule is one branch per scope.
- L3 — The artboard carries a «Reintentar» button in the failure state. Shipping a button that does nothing is worse than shipping none, so T2 makes it real for the transmission that already has a room; starting a reading for a shop that never had one stays out of scope and is named as such.