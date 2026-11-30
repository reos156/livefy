# TikTok for Developers — app review submission

Material for the App review form of the Livefy app on TikTok for Developers.
Paste the text below into **App review → Explain how each product and scope works**
(3000 character limit), once the QR authorization flow works end to end.

## Explanation for the reviewer

Livefy is a desktop application for shops that sell on TikTok Live. Each shop owner
configures the shop once, and one of those steps is telling Livefy which TikTok account
broadcasts that shop's live. The live itself runs on TikTok, on the shop's own account:
Livefy never broadcasts, posts, comments or moderates.

Login Kit is used only for that step, through the QR-code authorization flow
(`/v2/oauth/get_qrcode/` and `/v2/oauth/check_qrcode/`). The owner opens the shop
configuration and presses "Connect with TikTok". A QR code is displayed; the owner scans it
with the TikTok app on their phone and approves the scopes. Our server polls the QR status,
exchanges the returned authorization code for an access token and a refresh token
(`/v2/oauth/token/`), and then calls `/v2/user/info/`.

Scopes requested:

- **user.info.basic** — we read `open_id` and `display_name`. `open_id` is the stable
  identifier of the account and is stored so that a later rename of the handle can be
  detected. `display_name` is shown next to the handle in the configuration screen, so the
  owner can see which account is connected.
- **user.info.profile** — we read `username`, the account handle. It is compared with the
  handle the shop declared as its live channel. If they differ, Livefy refuses the
  connection and explains the mismatch; if they match, the handle is stored as the verified
  channel and the operator panel can open that shop's live.

No other scopes are requested: no video list, no posting, no comments, no analytics. The
access token is used only for that single `/v2/user/info/` call and is refreshed when it
expires; both tokens are stored server-side and never reach the application window. The
account can be disconnected from TikTok's own settings at any time, and the shop then loses
the verified channel until it connects an account again.

The demo video shows the flow in that order: opening the Livefy application, the shop
configuration step, connecting the account with the QR code, and the handle appearing as
verified in the same screen.

## Demo video requirements

From the App review form: mp4, up to 5 files of 50 MB each; it must show the TikTok SDK
interfaces, every requested scope demonstrated in the video, the flow end to end, and the
user interface. For a web integration the website domain shown in the video must match the
Web URL provided — Livefy provides `https://livefy.co` and its application window does not
show a browser URL bar, so the video should show the shop configuration screen where the
handle and its verification are visible.

Recorded only after the flow works end to end in Sandbox mode.