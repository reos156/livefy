import { makeFunctionReference } from 'convex/server'
import { ConvexError, v } from 'convex/values'
import { action, internalMutation, internalQuery } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { requireUser } from './lib/requireUser'
import {
  QR_TTL_MS,
  checkQrCode,
  exchangeCode,
  readTikTokUser,
  requestQrCode,
  sealRefreshToken,
} from './lib/tiktokQr'
import type { TiktokCode, TiktokTransport } from './lib/tiktokQr'

// H2 (issue #49): the shop's declared channel is proven against the TikTok account its owner
// authorises by scanning a QR with the TikTok app (decision L33, measured in L34). The decision
// lives in `lib/tiktokQr.ts`, which touches no database and no environment; this module is the
// thin part that reads the shop, keeps the attempt, seals what TikTok hands back and stores it.
//
// Codes this module adds to the set `lib/tiktokQr.ts` closes, because they are about the shop
// and not about TikTok: `shop-not-found`, `shop-channel-missing` (there is no channel to prove),
// `tiktok-connection-missing` (a poll with no attempt in flight), `shop-channel-changed` (the
// owner replaced the channel between the confirmation and the write) and
// `tiktok-handle-mismatch` (the account TikTok returned is not the declared one, which needs
// both handles and so is decided here).
//
// Cross-function calls use explicit references instead of `internal.tiktok.*` because
// `_generated/api.d.ts` only gains this module on a codegen/deploy run, and this change must not
// deploy. The names below are the deployed paths, so codegen later produces the same values.
const shopForOwnerRef = makeFunctionReference<
  'query',
  { ownerId: string },
  { shopId: Id<'shops'>; handle: string | null } | null
>('tiktok:shopForOwner')
const pendingForShopRef = makeFunctionReference<
  'query',
  { shopId: Id<'shops'> },
  { token: string; ticket: string; expiresAt: number } | null
>('tiktok:pendingForShop')
const storePendingRef = makeFunctionReference<
  'mutation',
  { shopId: Id<'shops'>; token: string; ticket: string; startedAt: number; expiresAt: number },
  null
>('tiktok:storePending')
const dropPendingRef = makeFunctionReference<
  'mutation',
  { shopId: Id<'shops'>; token: string },
  null
>('tiktok:dropPending')
const recordRef = makeFunctionReference<
  'mutation',
  {
    ownerId: string
    handle: string
    openId: string
    displayName: string
    verifiedAt: number
    refreshTokenSealed: string
    token: string
  },
  null
>('tiktok:record')

// The only seam to the network. A deployment hands in `fetch`; the tests stub it, which is what
// keeps every case here deterministic and offline.
const liveTransport: TiktokTransport = (url, init) => globalThis.fetch(url, init)

function configured(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * The ticket that proves a confirmation is ours: it replaces TikTok's `tobefilled` placeholder
 * in the scan URL and is compared with what `check_qrcode` echoes back. It has to be
 * unguessable, so it comes from the platform's CSPRNG and not from a counter.
 */
function randomTicket(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

const pendingView = v.union(
  v.object({
    token: v.string(),
    ticket: v.string(),
    expiresAt: v.number(),
  }),
  v.null(),
)

/**
 * The channel the owner declared, read by owner and never by a client-supplied id (S8). A shop
 * without a channel answers `handle: null`, which is a different answer from no shop at all.
 */
export const shopForOwner = internalQuery({
  args: { ownerId: v.string() },
  returns: v.union(v.object({ shopId: v.id('shops'), handle: v.union(v.string(), v.null()) }), v.null()),
  handler: async (ctx, args) => {
    const shop = await ctx.db
      .query('shops')
      .withIndex('by_owner', q => q.eq('ownerId', args.ownerId))
      .first()
    return shop ? { shopId: shop._id, handle: shop.tiktokBotHandle ?? null } : null
  },
})

/** The attempt in flight for that shop, or nothing. */
export const pendingForShop = internalQuery({
  args: { shopId: v.id('shops') },
  returns: pendingView,
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query('tiktokConnections')
      .withIndex('by_shop', q => q.eq('shopId', args.shopId))
      .first()
    return row ? { token: row.token, ticket: row.ticket, expiresAt: row.expiresAt } : null
  },
})

/**
 * Keeps exactly one attempt per shop. Starting again replaces it: two live QRs for one shop
 * would let the older one confirm after the newer one replaced it on screen, and the operator
 * would see a QR that no longer matches what the backend polls.
 */
export const storePending = internalMutation({
  args: {
    shopId: v.id('shops'),
    token: v.string(),
    ticket: v.string(),
    startedAt: v.number(),
    expiresAt: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const previous = await ctx.db
      .query('tiktokConnections')
      .withIndex('by_shop', q => q.eq('shopId', args.shopId))
      .collect()
    for (const row of previous) await ctx.db.delete(row._id)
    await ctx.db.insert('tiktokConnections', {
      shopId: args.shopId,
      token: args.token,
      ticket: args.ticket,
      startedAt: args.startedAt,
      expiresAt: args.expiresAt,
    })
    return null
  },
})

/** Ends the attempt that produced an outcome, identified by the QR token it polled. */
export const dropPending = internalMutation({
  args: { shopId: v.id('shops'), token: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query('tiktokConnections')
      .withIndex('by_shop', q => q.eq('shopId', args.shopId))
      .collect()
    // Only the attempt that produced this outcome: the owner may have started a new QR while
    // this one was being exchanged, and dropping that one would leave the screen polling a token
    // the backend no longer keeps.
    for (const row of rows) if (row.token === args.token) await ctx.db.delete(row._id)
    return null
  },
})

/**
 * Writes what TikTok answered, for the owner it was checked for (S11). It is internal because
 * only `checkConnection` may call it: the handle it stores is the one TikTok returned, never one
 * a client sent (S9). The attempt lives and dies in the same transaction as this write, so a
 * refusal here leaves both the shop and the attempt exactly as they were.
 */
export const record = internalMutation({
  args: {
    ownerId: v.string(),
    // TikTok's own casing, which is what the panel shows and what the next verification compares.
    handle: v.string(),
    openId: v.string(),
    // The name TikTok shows for that account, as it reported it (never blank: the pure module
    // falls back to the handle).
    displayName: v.string(),
    verifiedAt: v.number(),
    // Only ever the sealed envelope: the plaintext never reaches this function.
    refreshTokenSealed: v.string(),
    // The QR token of the attempt that produced this write, so only that attempt is ended.
    token: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const shop = await ctx.db
      .query('shops')
      .withIndex('by_owner', q => q.eq('ownerId', args.ownerId))
      .first()
    // Ownership is re-checked here, not trusted from the action: an internal function still has
    // exactly one owner per shop and no write may land on another one.
    if (!shop || shop.ownerId !== args.ownerId) throw new ConvexError({ code: 'shop-not-found' })

    // Between the confirmation and this write the owner may have replaced the channel, and
    // storing the verification then would attest an account the shop no longer declares. The
    // comparison is case-insensitive because TikTok's casing is not stable, and the stored value
    // becomes TikTok's own.
    if (
      shop.tiktokBotHandle === undefined ||
      shop.tiktokBotHandle.toLowerCase() !== args.handle.toLowerCase()
    ) {
      throw new ConvexError({ code: 'shop-channel-changed' })
    }

    // `updatedAt` is the operator's save and is deliberately not touched: this is not an edit of
    // the shop. The anchor, the date, the identity and the sealed token are what S11 asks for.
    await ctx.db.patch(shop._id, {
      tiktokBotHandle: args.handle,
      tiktokOpenId: args.openId,
      tiktokDisplayName: args.displayName,
      tiktokVerifiedAt: args.verifiedAt,
      tiktokVerifiedBy: args.ownerId,
      tiktokRefreshTokenSealed: args.refreshTokenSealed,
      // The verification read this account from TikTok, so it is also the freshest check the shop
      // has: a stale «hay que reconectar» from an earlier revoked access stops applying here.
      tiktokCheckedAt: args.verifiedAt,
      tiktokReconnectRequired: undefined,
    })

    // The QR that produced this write is spent, so the attempt goes with it. It is deleted here
    // rather than by the action so that a refusal above cannot leave half a write behind, and it
    // is matched by token so a QR started meanwhile survives.
    const attempts = await ctx.db
      .query('tiktokConnections')
      .withIndex('by_shop', q => q.eq('shopId', shop._id))
      .collect()
    for (const attempt of attempts) if (attempt.token === args.token) await ctx.db.delete(attempt._id)
    return null
  },
})

/**
 * Opens a QR attempt for the caller's shop. The caller is derived from the token: no argument
 * names a user, a shop or a handle (S7, S8), and the QR is requested by this deployment, so the
 * owner never touches the TikTok developer portal (S3).
 */
export const startConnection = action({
  args: {},
  returns: v.object({ scanUrl: v.string(), expiresAt: v.number() }),
  handler: async ctx => {
    const ownerId = await requireUser(ctx)

    const shop = await ctx.runQuery(shopForOwnerRef, { ownerId })
    if (shop === null) throw new ConvexError({ code: 'shop-not-found' })
    // Nothing to prove without a declared channel: S9 compares TikTok's handle with this one.
    if (shop.handle === null) throw new ConvexError({ code: 'shop-channel-missing' })

    const clientKey = process.env.TIKTOK_CLIENT_KEY
    const clientSecret = process.env.TIKTOK_CLIENT_SECRET
    // Both are needed for one attempt to close: the key asks for the QR and the secret polls it.
    // Handing out a QR this deployment could never poll would look like a dead screen.
    if (!configured(clientKey) || !configured(clientSecret)) {
      throw new ConvexError({ code: 'tiktok-not-configured' })
    }

    const ticket = randomTicket()
    const qr = await requestQrCode({ clientKey, ticket, transport: liveTransport })
    if (!qr.ok) throw new ConvexError({ code: qr.code })

    const startedAt = Date.now()
    const expiresAt = startedAt + QR_TTL_MS
    await ctx.runMutation(storePendingRef, {
      shopId: shop.shopId,
      token: qr.token,
      ticket,
      startedAt,
      expiresAt,
    })

    return { scanUrl: qr.scanUrl, expiresAt }
  },
})

const connectedView = v.union(
  v.object({ state: v.literal('pending') }),
  v.object({ state: v.literal('scanned') }),
  v.object({
    state: v.literal('verified'),
    handle: v.string(),
    displayName: v.string(),
    verifiedAt: v.number(),
  }),
)

/**
 * Polls the attempt in flight. It answers the two states that are still waiting and the one that
 * finished; everything else is a failure with its own code, so the screen can paint the designed
 * states (vencido, usado, no coincide, permiso faltante, revocado) without guessing.
 *
 * The pending row, split by outcome, and why:
 * - waiting (`pending`, `scanned`) and TikTok having failed to answer (`tiktok-check-failed`,
 *   `tiktok-unavailable`): kept. `server_error` is measured to arrive within seconds of creating
 *   the QR and to be transient, so the next poll may still confirm the same QR.
 * - expired (TikTok's answer or our own clock past `expiresAt`): dropped. TikTok can never
 *   confirm that QR again, and keeping it would leave the screen polling a dead token forever.
 * - used and every failure after a confirmation (untrusted ticket, no code, exchange refused,
 *   account unreadable, handle mismatch): dropped. The confirmation spends the code, so the
 *   attempt cannot be retried; restarting is one action away and is what the screen offers.
 */
export const checkConnection = action({
  args: {},
  returns: connectedView,
  handler: async ctx => {
    const ownerId = await requireUser(ctx)

    const shop = await ctx.runQuery(shopForOwnerRef, { ownerId })
    if (shop === null) throw new ConvexError({ code: 'shop-not-found' })
    if (shop.handle === null) throw new ConvexError({ code: 'shop-channel-missing' })

    const pending = await ctx.runQuery(pendingForShopRef, { shopId: shop.shopId })
    // A poll with nothing to poll is its own answer: the screen either never started or already
    // finished, and starting is one action away.
    if (pending === null) throw new ConvexError({ code: 'tiktok-connection-missing' })

    const clientKey = process.env.TIKTOK_CLIENT_KEY
    const clientSecret = process.env.TIKTOK_CLIENT_SECRET
    if (!configured(clientKey) || !configured(clientSecret)) {
      throw new ConvexError({ code: 'tiktok-not-configured' })
    }

    // Our own clock first: the measured life is 183 seconds, so a poll past it is a round trip
    // TikTok can only answer `expired`.
    if (Date.now() > pending.expiresAt) {
      await ctx.runMutation(dropPendingRef, { shopId: shop.shopId, token: pending.token })
      throw new ConvexError({ code: 'tiktok-qr-expired' })
    }

    const check = await checkQrCode({
      clientKey,
      clientSecret,
      token: pending.token,
      ticket: pending.ticket,
      transport: liveTransport,
    })

    if (!check.ok) {
      if (check.code === 'tiktok-check-failed' || check.code === 'tiktok-unavailable') {
        // Retryable: the attempt stays and the caller polls again.
        throw new ConvexError({ code: check.code, retryable: true })
      }
      await ctx.runMutation(dropPendingRef, { shopId: shop.shopId, token: pending.token })
      throw new ConvexError({ code: check.code })
    }

    if (check.state === 'pending') return { state: 'pending' } as const
    if (check.state === 'scanned') return { state: 'scanned' } as const

    if (check.state === 'expired' || check.state === 'used') {
      await ctx.runMutation(dropPendingRef, { shopId: shop.shopId, token: pending.token })
      const code: TiktokCode = check.state === 'expired' ? 'tiktok-qr-expired' : 'tiktok-qr-used'
      throw new ConvexError({ code })
    }

    // Confirmed: the ticket matched and TikTok handed us a code, so the account is reachable
    // from here without the owner doing anything else (S3).
    const exchanged = await exchangeCode({
      clientKey,
      clientSecret,
      code: check.code,
      // Measured as possibly required, never as required in the QR flow: the module asks without
      // it first and only retries with it when TikTok's rejection names a redirect.
      redirectUri: process.env.TIKTOK_REDIRECT_URI,
      transport: liveTransport,
    })
    if (!exchanged.ok) {
      await ctx.runMutation(dropPendingRef, { shopId: shop.shopId, token: pending.token })
      throw new ConvexError({ code: exchanged.code })
    }

    // The access token lives only inside this action: it is never stored, never returned and
    // never logged, because everything it could say is read once, right here.
    const user = await readTikTokUser({ accessToken: exchanged.accessToken, transport: liveTransport })
    if (!user.ok) {
      await ctx.runMutation(dropPendingRef, { shopId: shop.shopId, token: pending.token })
      throw new ConvexError({ code: user.code })
    }

    // S9: the handle is TikTok's, and a different account is a rejection with both handles and
    // nothing written. The attempt is dropped because the QR was already spent confirming it.
    if (user.handle.toLowerCase() !== shop.handle.toLowerCase()) {
      await ctx.runMutation(dropPendingRef, { shopId: shop.shopId, token: pending.token })
      throw new ConvexError({
        code: 'tiktok-handle-mismatch',
        connected: user.handle,
        declared: shop.handle,
      })
    }

    // The refresh token is the only long-lived secret here (365 days, rotated on every use), so
    // it is sealed before it is written and the plaintext never reaches the database.
    const sealed = await sealRefreshToken({
      key: process.env.TIKTOK_TOKEN_KEY,
      binding: `${shop.shopId}:${user.openId}`,
      plaintext: exchanged.refreshToken,
    })
    if (!sealed.ok) {
      await ctx.runMutation(dropPendingRef, { shopId: shop.shopId, token: pending.token })
      throw new ConvexError({ code: sealed.code })
    }

    const verifiedAt = Date.now()
    await ctx.runMutation(recordRef, {
      ownerId,
      handle: user.handle,
      openId: user.openId,
      displayName: user.displayName,
      verifiedAt,
      refreshTokenSealed: sealed.sealed,
      token: pending.token,
    })

    return { state: 'verified', handle: user.handle, displayName: user.displayName, verifiedAt } as const
  },
})