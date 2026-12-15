# Streaming guide — implementation brief

Three design directions for the streaming guide (`odd/tasks/guia-transmision.md`, T0) and for its entry
point in step 4 of the shop configuration. Board for board, the tradeoff each one makes is in
`design.json`.

## The job

The operator sells on a TikTok LIVE. The product they are offering is composed onto the video by the
program that encodes the stream — TikTok LIVE Studio on a PC, or OBS on a PC. The app cannot automate
either of them (LIVE Studio exposes no API), so what the operator needs is not more integration: it is
**not having to guess**. The guide lives inside the app, is reached from step 4 without leaving it, and
answers "what do I see, and what do I do if I see something else".

Two audiences, one screen: the operator whose camera is the phone (LIVE Studio, camera arrives through
Cast) and the operator whose camera is the PC (OBS). Step 4 is the same for both.

## Scope of these directions

- Boards are drawn at a **1080 px window**, the narrow desktop width every direction has to survive, so
  the three can be compared frame to frame. The real shell is `VisualShell wide` (card `max-w-[64rem]`,
  `main.visual-shell` padding `clamp(1rem, 4vw, 3rem)`); at 1080 the card fills the window.
- The guide is a **screen of the app** (`/app/store/guia` or a sibling of `/app/store`), reached from
  step 4 and left with "Volver al paso 4". Direction 02 resolves the same requirement without a route:
  a sheet over step 4.
- Nothing here documents OBS step by step: that belongs to E1 and the README. The guide says only what
  changes when the operator wants the product visible (Browser source, address works verbatim, 1080 ×
  1920, source order).
- Nothing here touches the overlay, the overlay page, or the shop's data. The guide reads the address
  that step 4 already composes; it never issues or rotates a token.

## Content the guide must carry (S1–S4)

| Spec | Where it lands |
| --- | --- |
| S1 | Title and lead name the two paths by camera; the step-4 entry row is the only way in. |
| S2 | Every step states **what you see** and carries a **"Si ves otra cosa"** block. No step is a bare command. |
| S3 | The alpha result is a step of its own, attributed: measured in TikTok LIVE Studio **1.41.2**, the Link source keeps the transparent background and the piece floats over the video with no rectangle. The `nip.io` dependency is declared in the same breath: it is not ours, and if it stops resolving nothing of the shop is broken. |
| S4 | A warning-tinted alert before the first step: transmitting only from the phone, with no PC that encodes, has **no product on screen**. The phone does not compose it. |

The two measured traps are steps with their own "si ves otra cosa", never footnotes:

1. **`127.0.0.1` is refused.** LIVE Studio's "Añadir enlace" answers `Introduce una URL válida` before
   loading anything. The fix is a public name that resolves to loopback: `127.0.0.1.nip.io`. It is not
   the scheme, not the port, and not the token — `https://example.com` and `http://neverssl.com` are
   accepted by the same validator.
2. **The source is born at ~302 × 342 px.** Inside it only a crop of the 1080-wide canvas is visible,
   which looks like a broken overlay. It has to be taken to **1080 × 1920**.

Operational limits that fail a transmission and are not the product's:
**Do not disturb**, **locked orientation**, **battery**, and **same network or cable**.

## Copy rules

- Rioplatense Spanish, voseo, second person. The operator reads it; the code stays English.
- **Never "overlay" in screen copy.** Say "el producto en pantalla", "la dirección para conectar tu
  programa", "la fuente". `overlay` survives only inside the technical address
  (`http://127.0.0.1.nip.io:4391/overlay?token=…`) and in identifiers: `overlayAnchor`, `overlayLink`,
  the route name, the CSS slot names.
- EXACT strings that must not drift, because they are quoted from the measured reality:
  - the validator's message, verbatim: `Introduce una URL válida`
  - the dialog's button, verbatim: `Añadir enlace`
  - the two source sizes: `~302 × 342 px` and `1080 × 1920`
  - the version: `TikTok LIVE Studio 1.41.2`
  - the two addresses: `http://127.0.0.1:4391/overlay?token=…` and
    `http://127.0.0.1.nip.io:4391/overlay?token=…`
- Screens that quote a foreign UI say so: "en LIVE Studio" / "en OBS". The operator must never think the
  Livefy window is showing Livefy's own control.

## States that must exist in the implementation

- **Address available** (an existing shop): the guide offers "Copiar la dirección" and the copy reports
  success and failure separately, as step 4 already does.
- **First run** (no shop yet): there is no address. The guide says it appears when the shop is saved,
  instead of offering a copy that would fail. Boards in this folder show the address-available state.
- **Camera answered / not answered** (direction 03 only): the question is asked first, and only the
  matching path is drawn. Changing the answer swaps the path without losing the place.
- **Which program is not installed**: the guide does not detect it (it cannot). It stays the operator's
  claim, so every step says what it assumes.

## Visual contract

- Tokens only, copied verbatim from `apps/desktop/src` (`theme.css` / `styles.css`); the boards define
  the light set in `:root` and use nothing else. No hardcoded hex outside those values, no remote fonts:
  the chain is the declared `'Geist Variable', ui-sans-serif, sans-serif, system-ui`, which renders with
  the system UI font in a self-contained board (`design/system.md`, "Known gaps").
- `--primary` (lime) carries nothing on a light card alone (1.17:1). It is used as a fill behind
  `--primary-foreground`, or paired with a `--foreground` element — never as a state colour by itself.
- Foreign-UI schematics (the LIVE Studio dialog, the source size) are drawn in token greys, never as a
  fake screenshot of a brand. The red is `--destructive` on quoted error text.
- Alerts: `--destructive` for errors, `--warning` for "works, but not the way you expect" — which is
  what S4 and the two traps are.
- **One deliberate deviation from `design/system.md`, to keep AA.** The recorded call-site pattern for a
  non-error status is `border-warning/40 bg-warning/10 text-warning` with the description at
  `text-warning/90`. Measured on that tint, `--warning` gives 4.37:1 and the description 3.58:1 — below
  the 4.5:1 normal text needs, and these alerts carry the two sentences the operator must read. The
  boards keep the warning border, tint and icon and paint the text in `--foreground` (14.35:1 on card,
  12.0:1 on the tint) and `--muted-foreground` (5.03:1 on the tint), which is also what the `Alert`
  primitive does by default. If the recorded pattern is kept in code, this is the reason to change it,
  and it is one call site, not a new variant.
- Accessible markup: one `h1`, numbered steps as `<ol>`, disclosures as `<details>` or visible blocks
  (a "si ves otra cosa" is information, not a hint), `aria-current="step"` on the wizard progress,
  visible `:focus-visible` in `--ring`, and the sheet/dialog states expose `aria-modal`/`aria-expanded`.
  No motion is required by any direction; where a direction animates, it respects
  `prefers-reduced-motion`.

## What the operator decides when choosing a direction

1. **01 — numbered steps, both paths side by side.** Everything is visible and comparable in one scroll,
   nothing is asked before the first instruction. Cost: two columns of similar numbered steps invite the
   operator to read the wrong one, and the guide is long.
2. **02 — sheet over step 4.** The guide arrives where the address and the position already are, without
   losing the form. Cost: a 400 px column for a procedure with quoted foreign UI, and the sheet covers
   the right side of the card it was opened from.
3. **03 — assistant that asks first.** The operator answers one question and reads only their path, with
   room for each trap. Cost: a question stands between the operator and the first instruction, and the
   other path disappears for whoever changes camera later.
