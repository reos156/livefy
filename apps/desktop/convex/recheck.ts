import { makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import { action, internalMutation, internalQuery } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { requireUser } from './lib/requireUser'
import { openSealedToken, readTikTokUser, refreshAccessToken, sealRefreshToken } from './lib/tiktokQr'
import type { TiktokTransport } from './lib/tiktokQr'

// T10 (issue #49): the sealed refresh token finally gets a reader, and the shop gets a place to
// remember that TikTok stopped accepting it.
//
// Why on app open and not on a cron: every refresh rotates the refresh token and kills the
// previous one, so each re-read is a chance to lose the chain if the rotated value is not
// persisted. A daily cron would rotate 365 times per shop per year to learn something nobody can
// act on until someone opens the app. So: the read happens when the app opens for that shop, at
// most once every 24 hours, and never on the critical path — the panel paints first and this runs
// behind it.
//
// The caller, the shop and the channel all come from the authenticated identity and the stored
// shop, exactly as the other actions of this feature do (S7, S8): the action takes no arguments,
// so no client can name a shop or a handle. The access token lives only inside this action and is
// never stored, returned or logged; the refresh token is stored only as the envelope
// `lib/tiktokQr.ts` produces.
export const RECHECK_INTERVAL_MS = 24 * 60 * 60 * 1000

/**
 * How long a check stays fresh. The default keeps the rotation to one a day; a deployment can
 * shorten it, and `0` means every open reads — that is how a development environment proves the
 * detection without waiting a day. Anything unusable falls back to the default, because a typo
 * must not turn into a rotation storm.
 */
function recheckIntervalMs(configured: string | undefined): number {
  if (configured === undefined || configured.trim() === '') return RECHECK_INTERVAL_MS
  const hours = Number(configured)
  if (!Number.isFinite(hours) || hours < 0) return RECHECK_INTERVAL_MS
  return hours * 60 * 60 * 1000
}

// Cross-function calls use explicit references instead of `internal.recheck.*` because
// `_generated/api.d.ts` only gains this module on a codegen/deploy run, and this change must not
// deploy. The names below are the deployed paths, so codegen later produces the same values.
const shopForRecheckRef = makeFunctionReference<
  'query',
  { ownerId: string },
  {
    shopId: Id<'shops'>
    handle: string | null
    openId: string | null
    sealed: string | null
    verifiedAt: number | null
    checkedAt: number | null
  } | null
>('recheck:shopForRecheck')
const applyRefreshRef = makeFunctionReference<
  'mutation',
  {
    ownerId: string
    openId: string
    handle: string
    displayName: string
    refreshTokenSealed: string
    checkedAt: number
  },
  null
>('recheck:applyRefresh')
const keepRotatedRef = makeFunctionReference<
  'mutation',
  { ownerId: string; openId: string; refreshTokenSealed: string },
  null
>('recheck:keepRotated')
const recordRevokedRef = makeFunctionReference<
  'mutation',
  { ownerId: string; openId: string; checkedAt: number },
  null
>('recheck:recordRevoked')

// The only seam to the network. A deployment hands in `fetch`; the tests stub it, which is what
// keeps every case here deterministic and offline.
const liveTransport: TiktokTransport = (url, init) => globalThis.fetch(url, init)

function configured(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

const shopStateView = v.union(
  v.object({
    shopId: v.id('shops'),
    handle: v.union(v.string(), v.null()),
    openId: v.union(v.string(), v.null()),
    sealed: v.union(v.string(), v.null()),
    verifiedAt: v.union(v.number(), v.null()),
    checkedAt: v.union(v.number(), v.null()),
  }),
  v.null(),
)

/**
 * What the read needs about the caller's shop, and nothing more: the token as the envelope it was
 * stored as (never opened here), the anchor its binding is built from, and when it was last read.
 * The shop is found by the caller's server-derived `tokenIdentifier`, so there is no id to forge.
 */
export const shopForRecheck = internalQuery({
  args: { ownerId: v.string() },
  returns: shopStateView,
  handler: async (ctx, args) => {
    const shop = await ctx.db
      .query('shops')
      .withIndex('by_owner', q => q.eq('ownerId', args.ownerId))
      .first()
    if (!shop) return null
    return {
      shopId: shop._id,
      handle: shop.tiktokBotHandle ?? null,
      openId: shop.tiktokOpenId ?? null,
      sealed: shop.tiktokRefreshTokenSealed ?? null,
      verifiedAt: shop.tiktokVerifiedAt ?? null,
      checkedAt: shop.tiktokCheckedAt ?? null,
    }
  },
})

/**
 * One transaction for the healthy outcome: the rotated token, the date of this read, the name
 * TikTok reports, the handle when this account is the stored one, and the flag cleared.
 *
 * The write re-validates the anchor instead of trusting the action. Between the read and this
 * write the owner may have replaced the channel, which drops the anchor and the sealed token with
 * it; resurrecting this account's audit onto that new channel would attest an account the shop no
 * longer declares. Returning without writing is the answer then, and the rotated token goes with
 * the chain the owner already abandoned.
 */
export const applyRefresh = internalMutation({
  args: {
    ownerId: v.string(),
    // The anchor the envelope was opened for, which must still be the stored one.
    openId: v.string(),
    // TikTok's own casing for the account, adopted only for the anchor checked below.
    handle: v.string(),
    displayName: v.string(),
    refreshTokenSealed: v.string(),
    checkedAt: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const shop = await ctx.db
      .query('shops')
      .withIndex('by_owner', q => q.eq('ownerId', args.ownerId))
      .first()
    if (!shop || shop.ownerId !== args.ownerId) return null
    if (shop.tiktokOpenId !== args.openId) return null

    await ctx.db.patch(shop._id, {
      // The rotated token replaces the one that was just spent: persisting it is what keeps the
      // chain alive, because the previous one no longer works.
      tiktokRefreshTokenSealed: args.refreshTokenSealed,
      tiktokCheckedAt: args.checkedAt,
      tiktokDisplayName: args.displayName,
      // The anchor above is the account this shop proved, so a renamed handle is the same account
      // under another name and the channel follows it.
      tiktokBotHandle: args.handle,
      // The access is confirmed again, so what the last read found is history.
      tiktokReconnectRequired: undefined,
    })
    return null
  },
})

/**
 * Keeps the rotated token when the refresh succeeded and the account could not be read. The
 * previous token is already dead at this point, so not writing would lose the chain the next open
 * needs; nothing else moves and no date is stamped, so that open reads the account again.
 */
export const keepRotated = internalMutation({
  args: {
    ownerId: v.string(),
    openId: v.string(),
    refreshTokenSealed: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const shop = await ctx.db
      .query('shops')
      .withIndex('by_owner', q => q.eq('ownerId', args.ownerId))
      .first()
    if (!shop || shop.ownerId !== args.ownerId) return null
    if (shop.tiktokOpenId !== args.openId) return null
    await ctx.db.patch(shop._id, { tiktokRefreshTokenSealed: args.refreshTokenSealed })
    return null
  },
})

/**
 * The revoked outcome: the shop is told it has to reconnect, and the chain that can no longer work
 * is dropped. The handle, the anchor and the audit stay — the proof is dated and it happened — and
 * `updatedAt` is untouched because this is not an edit of the shop.
 *
 * The anchor is re-checked for the same reason as above: a channel replaced mid-flight must not
 * inherit a flag about the account it replaced.
 */
export const recordRevoked = internalMutation({
  args: {
    ownerId: v.string(),
    openId: v.string(),
    checkedAt: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const shop = await ctx.db
      .query('shops')
      .withIndex('by_owner', q => q.eq('ownerId', args.ownerId))
      .first()
    if (!shop || shop.ownerId !== args.ownerId) return null
    if (shop.tiktokOpenId !== args.openId) return null
    await ctx.db.patch(shop._id, {
      tiktokReconnectRequired: true,
      // TikTok refuses this credential and nothing here can revive it; keeping it would only look
      // like access the shop still has.
      tiktokRefreshTokenSealed: undefined,
      tiktokCheckedAt: args.checkedAt,
    })
    return null
  },
})

/**
 * Re-reads the shop's verified account, at most once every 24 hours. `checked` says whether this
 * call actually asked TikTok, which is a different fact from whether the account is healthy: the
 * flag on the shop says that, and the panel paints it.
 *
 * Nothing here throws at the caller except a missing identity: this is a maintenance read that the
 * panel fires and forgets, so every other outcome — a revoked access, an outage, a missing token,
 * an envelope that does not open — is answered with a closed value and, when it is a decision,
 * written to the shop.
 */
export const recheck = action({
  args: {},
  returns: v.object({ checked: v.boolean() }),
  handler: async ctx => {
    const ownerId = await requireUser(ctx)

    const shop = await ctx.runQuery(shopForRecheckRef, { ownerId })
    if (shop === null) return { checked: false }
    // Nothing to read: the channel was never verified, or the token that would read it is gone
    // (the revoked path below drops it). No later open can change either, so neither is a reason
    // to ask TikTok anything.
    if (shop.sealed === null || shop.openId === null || shop.verifiedAt === null) return { checked: false }

    const now = Date.now()
    // The gate: an open is not a reason to rotate the chain again. Its length is the deployment's
    // decision, and zero means it is not a gate at all.
    const interval = recheckIntervalMs(process.env.TIKTOK_RECHECK_HOURS)
    if (shop.checkedAt !== null && now - shop.checkedAt < interval) return { checked: false }

    // The deployment's credentials, read here and never returned or logged. Missing them is a gap
    // of this environment, not a fact about the shop, so nothing is written and a later open tries
    // again.
    const clientKey = process.env.TIKTOK_CLIENT_KEY
    const clientSecret = process.env.TIKTOK_CLIENT_SECRET
    if (!configured(clientKey) || !configured(clientSecret)) return { checked: false }

    // The envelope is bound to `${shopId}:${openId}`, so opening it is what proves this credential
    // belongs to this shop and this account.
    const opened = await openSealedToken({
      key: process.env.TIKTOK_TOKEN_KEY,
      sealed: shop.sealed,
      binding: `${shop.shopId}:${shop.openId}`,
    })
    if (!opened.ok) {
      // A stored credential that does not open is a credential this shop cannot use: treated as a
      // revocation, because the chain that reads the account is dead either way. A missing key is
      // the deployment's own gap and is not the shop's fault.
      if (opened.code === 'tiktok-token-invalid') {
        await ctx.runMutation(recordRevokedRef, { ownerId, openId: shop.openId, checkedAt: now })
        return { checked: true }
      }
      return { checked: false }
    }

    const refreshed = await refreshAccessToken({
      clientKey,
      clientSecret,
      refreshToken: opened.plaintext,
      transport: liveTransport,
    })
    if (!refreshed.ok) {
      // `invalid_grant` is the revocation the feature exists to notice — the owner removed the app
      // from their TikTok account, or the 365-day chain ended. Everything else is TikTok or the
      // network failing to answer, which a later open may find differently.
      if (refreshed.code === 'tiktok-access-revoked') {
        await ctx.runMutation(recordRevokedRef, { ownerId, openId: shop.openId, checkedAt: now })
        return { checked: true }
      }
      return { checked: false }
    }

    // From here the token that was sent is dead: TikTok rotated it. Every path below therefore
    // persists the new one or records that the chain is gone, because returning quietly would
    // leave a credential that can no longer work while the shop still looked healthy.
    const user = await readTikTokUser({ accessToken: refreshed.accessToken, transport: liveTransport })
    if (!user.ok) {
      const kept = await sealRefreshToken({
        key: process.env.TIKTOK_TOKEN_KEY,
        binding: `${shop.shopId}:${shop.openId}`,
        plaintext: refreshed.refreshToken,
      })
      if (!kept.ok) return { checked: false }
      await ctx.runMutation(keepRotatedRef, {
        ownerId,
        openId: shop.openId,
        refreshTokenSealed: kept.sealed,
      })
      return { checked: false }
    }

    // The anchor is what makes a rename safe to follow; the reverse is not true. TikTok reading the
    // account back as a different `open_id` means this credential is not the account the shop
    // proved, so nothing of it is adopted and the shop is asked to reconnect: it is the same
    // outcome as a revocation, for the same reason — we cannot read the channel we store.
    if (user.openId !== shop.openId) {
      await ctx.runMutation(recordRevokedRef, { ownerId, openId: shop.openId, checkedAt: now })
      return { checked: true }
    }

    // Sealed again before it is written, with the binding of the account it was read for: the
    // plaintext never reaches the database.
    const sealed = await sealRefreshToken({
      key: process.env.TIKTOK_TOKEN_KEY,
      binding: `${shop.shopId}:${user.openId}`,
      plaintext: refreshed.refreshToken,
    })
    if (!sealed.ok) return { checked: false }

    await ctx.runMutation(applyRefreshRef, {
      ownerId,
      openId: shop.openId,
      handle: user.handle,
      displayName: user.displayName,
      refreshTokenSealed: sealed.sealed,
      checkedAt: now,
    })
    return { checked: true }
  },
})