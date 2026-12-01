# Project agent guidance

## TikTools documentation

When working on TikTools integrations (`api.tik.tools`, `@tiktool/live`, or the TikTools MCP server), consult the relevant section of the official documentation at https://tik.tools/docs before relying on API shapes, event fields, authentication, or plan limits. Search for the specific topic and read only the relevant section; do not load or paste the entire documentation into the agent context. Record the source URL and access date in findings, and check the installed SDK version against version-specific guidance when applicable. Treat MCP tool descriptions and examples as distinct from the full REST/WebSocket/SDK reference. If the official documentation is unavailable, state what could not be verified rather than guessing.

## Frontend and UI — standing premise

Every Livefy screen is built on the official shadcn/ui components. Adding an official registry component is authorized; building a competing hand-made visual control is not. This holds for every UI change, including small ones: a hand-rolled control is never the fallback when a registry item is missing — install it, or stop and ask.

- **A UI change starts from a design direction the human picks, never from code.** Run the Gentle design skills — `gentle-design` for the directions and the canvas, `gentle-ui-design` for UX quality and whichever references the brief needs — write the directions as artboards under `design/<slug>/`, open them on the canvas, then stop and wait for the human to choose one. Implement only the chosen direction; a second look, a different layout or an unrequested restyle is not part of the task.
- Read `.pi/skills/shadcn/SKILL.md` and the `rules/` page that matches the work before implementing any frontend surface. It governs loading states (`Spinner`, `Skeleton`, `Progress`; no `animate-pulse` divs), buttons (`Button` has no `isPending`; compose `Spinner` + `data-icon` + `disabled`), feedback, overlays and composition.
- Compose with the primitives installed under `apps/desktop/src/components/ui` (today: alert, button, card, field, input, label, separator) plus any official registry item the work genuinely needs. Name the component to install; never emulate a primitive with custom CSS.
- Follow the shared visual contract in `apps/desktop/README.md` (section "Contrato visual compartido y aceptación de pantallas"): semantic tokens from `src/styles.css` only, `.dark` for the dark theme, the installed primitives, and the per-screen acceptance matrix.
- Application-specific composition, layout and product logic stay ours; this premise does not authorize installing the whole catalog or rewriting business logic.
- **The human exercises the UI and accepts it.** Automated tests prove behaviour; they never prove acceptance. A screen counts as accepted only after the human runs it, unless they explicitly ask for that verification to be done with Playwright.

## Desktop app validation — standing premise

A change the human will exercise in the desktop app ends with the Windows mirror synced. A change that exists only in this worktree is not testable by them, and acceptance is theirs.

- Run `scripts/sync-windows.local.sh` with no argument first: it previews and writes nothing. Apply with `scripts/sync-windows.local.sh --apply`. It mirrors this worktree into `C:\Livefy\mvp`, overridable with `LIVEFY_WIN_ROOT`.
- The script deliberately never copies nor deletes `node_modules`, `dist`, `.env.local`, `.turbo` or logs, and it deletes in the destination only inside `apps/desktop/src` and `apps/desktop/electron`, where code is renamed or removed. Say so when a change relies on one of the excluded paths.
- Sync after the checks pass and before handing the change over, then give the run commands: from `apps/desktop`, `bun run dev` for the renderer on `127.0.0.1:5173` and `bun run desktop:dev` for Electron.
- When `package.json` or the lockfile changes, say it explicitly: the Windows side needs its own install before it can run.
- The script carries files, not history. The Windows checkout is a validation surface, not the source of truth, and its git state says nothing about what was delivered.

## Convex deployment — standing premise

Shipping files is not deploying a backend. The `convex/` functions reach an environment only through a deploy, so a change to a mutation's arguments, a validator, a schema or a function body is inert until that runs.

- Development runs `bunx convex dev` (or `convex dev --once`) against the development deployment; production needs its own `convex deploy` at release time. **Production lags development until that command runs.**
- Pointing an environment at code whose functions were never deployed fails like a code defect, not like a deployment gap: `ArgumentValidationError: Object contains extra field '…' that is not in the validator`. That once made a save button look dead while the console held the real cause. Read the deployed validator (`functionSpec`) before diagnosing a runtime rejection as a bug.
- `scripts/sync-windows.local.sh` carries files, not deployments. A synced Windows mirror over an undeployed backend reproduces the same failure and misleads twice.
- Git state says nothing about a deployment: functions, schema and data can all be older than the repository. Never infer deployment state from the working tree or from the Windows mirror.
- When a change touches a function signature, say in the handover that a deploy is required and to which environment, and announce the target before any deployment-affecting command.

## Git and delivery — standing premises

- **No work starts before the issue exists and the human approves it.** Open the issue from `.github/ISSUE_TEMPLATE/mvp-task.yml` describing the requirement or the adjustment, then stop and wait for approval before writing code, producing a design brief, or cutting a branch. The issue is the agreement on what will be done: it is what confirms the scope is understood the same way the human understands it, and an ambiguity caught after work started costs a rewrite instead of a message.
- **Push, pull request and merge are the human's decisions, each with explicit approval.** Implement, verify and commit inside the approved scope; then prepare the branch and the pull request and stop there. A previous "continue", a premise in this same file, or a delivery that looks routine never substitutes for that approval. Never merge on your own initiative, and never read a delivery shape described here as authority to run it.
- **An issue closes with the pull request that resolves it**, never on the agent's own initiative. Reference it from the PR that carries the work (`Closes #N`) and let the merge close it. A premature close must be reopened, not argued.
- **Every pull request carries its own issue, opened and approved first.** Use `.github/ISSUE_TEMPLATE/mvp-task.yml` for the scope being delivered, reference it from the PR body, and let the merge close it. The rule above governs who closes an issue; this one governs that a delivery has an issue at all. A PR that resolves an existing issue from another scope references it explicitly instead of implying it, and delivering without one is a gap to fix rather than a judgement call.
- **Publish only in the approved form**: `git -C <absolute worktree path> push <named-https-remote> <branch>`. The delivery guard rejects compound forms such as `cd <path> && git push`, and the SSH remote `origin` is not usable by the agent, so push through the named HTTPS remote authenticated by the `gh` credential helper. Never read, copy or relocate the user's SSH keys.
- **Never discard the error output of a command whose number decides a delivery.** A fetch with its stderr redirected reported a stale remote ref, which produced a wrong "commits unpublished" count and a pull-request branch with no commits of its own. Let the error surface or check the exit status, and re-read the remote ref before sizing or slicing a delivery.
- **A merged scope is cleaned up and everything realigns to `main`.** Deleting the PR branch on GitHub is not proof it happened: a stale remote ref once reported a delete that had not occurred, and a local branch outlives its merge silently. After the merge, delete the remote branch with `git -C <absolute worktree path> push <named-https-remote> --delete <branch>`, delete the local one, and align local `main` to the updated `https-origin/main` with a fast-forward (`git -C <absolute worktree path> merge --ff-only https-origin/main`), never a `reset --hard`; then cut the next scope from that aligned `main`. Read back the branch list and confirm only `main` remains, so a merged scope leaves no half-alive branch behind.
- **One branch per scope, delivered as one pull request.** Cut each scope from an updated remote `main` (`git switch -c <type>/<scope> https-origin/main`), deliver it as its own PR, and merge it — once the human approves — before starting the next scope. The access milestone shipped as one branch with 78 commits and roughly 17k changed lines; that shape is acceptable only to close an already-verified milestone and never as the default, because a diff of that size is approved rather than reviewed and a rollback stops being surgical. Keep a branch short-lived, never stack dependent branches (schema → wizard → dashboard is a sequence of merges, not a chain of branches), and keep a work unit that lands on a high-risk item in its own commit so a reviewer can take it alone. A scope may span several units when it closes in days and stays reviewable. Reuse the sequential worktree and switch branches; open a separate worktree only for scopes that truly run in parallel.

## TikTools and Convex — operational premises

Facts paid for with a real live, a real deployment or a leaked credential. They are premises, not suggestions: they repeat because someone had to discover them.

### What the vendor actually sends
- **`messageUuid` is not unique per comment.** A 445-frame capture carried 26 chats under 6 uuids. Identity is `(messageUuid, sentAt, text)`; keying on the uuid alone silently drops real comments.
- **The payload disagrees with the documentation.** Chat avatars arrive as `avatarUrl` where the docs say `profilePictureUrl`, and anonymity arrives as `isAnonymous` on gifts but as `enigmaInfo.isEnigmaMaskOn` on chat.
- **`ping` is a keepalive, not an event.** Stored, it inflates every count.
- **Gift frames name people in `senderUserId`, `receiverUserId` and `anchorUserId`** — real ids an anchored key pattern does not catch.
- **`extras` and `rawTag` are opaque hex.** Decoding the 70 blobs of one capture produced 26 CDN avatar URLs and 8 real `secUid` values. A text scan of the JSON sees none of it; a sanitizer must decode before it verifies.
- **The wire carries more types than the docs list** — 11 in one session against the five an issue named. Record what arrives under its own type instead of enumerating the ones you expect.

### Ticketing a socket
- **`POST /authentication/jwt` works on BASIC** and answers `{ status_code: 0, data: { token } }`.
- **`allowed_creators` is mandatory in practice.** A JWT minted without it is account-wide for an hour; with it, another channel closes `4403 JWT does not allow access to @other`. Pair it with `max_websockets: 1`.
- **`expire_after` is honoured** (300 s requested, 300 s granted; default 3600) and there is **no mid-socket renewal**: a new token means a new connection.
- **`jwtKey` on the relayed edge delivers the same stream as `apiKey`** — same `roomInfo`, same event types.

### What costs quota
- **Event volume does not consume requests.** 2 000+ stored events moved the dashboard's total to 78. WebSocket *connections* are what the plan meters: 300 per day and 20 concurrent on BASIC.
- Therefore **a window that reconnects every 240 s costs 15 connections per live-hour**, and one socket per live costs one. Measure with a continuous live, never with open/close/restart cycles.

### Convex and the runtime
- **`bunx convex env list` prints VALUES**, not just names. One run exposed the Clerk `JWT_PRIVATE_KEY` in a session transcript. Never run it here: use `bunx convex env get <NAME>` for a single variable.
- **`convex run --inline-query`** is the read-only way to inspect a deployment; keep `take()` small, because a transaction that reads more than 16 MB fails with `Too many bytes read`.
- **`ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron -e "…"`** answers runtime questions about the packaged Electron without a display. That is how `node:sqlite` was verified (Electron 41 / Node 24, WAL included).
- **Development is `polite-parrot-887`; production is a different deployment** and stays untouched until a release deploy is asked for.

### Git and GitHub, learned the hard way
- **Deleting a pull request's base branch closes the child PR.** Retarget the child to `main` first, then delete the base.
- **Only `Closes #N` closes an issue on merge.** A Spanish equivalent in the PR body reads well and closes nothing.

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
