import { makeFunctionReference } from 'convex/server'
import { ConvexError, v } from 'convex/values'
import { action } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { requireUser } from './lib/requireUser'
import { checkLive } from './lib/tiktools'
import type { TikToolsTransport } from './lib/tiktools'

// T9 (issue #49): before the panel mounts TikTok's page it asks whether the shop's account is
// broadcasting, because the page of an account that is not on air is «El LIVE finalizó» plus
// other shops' suggested lives. The question belongs to the server: the TikTools key is a
// deployment secret, and the answer is only meaningful for the channel the shop stores (S1, S7).
//
// The caller, the shop and the channel all come from the authenticated identity and the stored
// shop, so there is no argument a client could use to ask about another account. The decision
// itself lives in `lib/tiktools.ts`, which touches no database and no environment.
//
// Cross-function calls use explicit references instead of `internal.tiktok.*` because
// `_generated/api.d.ts` only gains `lives` on a codegen/deploy run, and this change must not
// deploy. `tiktok:shopForOwner` is the deployed lookup the other actions already use: one owner
// per shop, and the channel read from that row and never from the caller.
const shopForOwnerRef = makeFunctionReference<
  'query',
  { ownerId: string },
  { shopId: Id<'shops'>; handle: string | null } | null
>('tiktok:shopForOwner')

// The only seam to the network. A deployment hands in `fetch`; the tests stub it, which is what
// keeps every case here deterministic and offline.
const liveTransport: TikToolsTransport = (url, init) => globalThis.fetch(url, init)

// The closed answer the panel receives. `unknown` carries why we could not ask, so the screen can
// say that without blaming the shop and open the viewer as it always did.
const statusView = v.union(
  v.object({ state: v.literal('live') }),
  v.object({ state: v.literal('offline') }),
  v.object({
    state: v.literal('unknown'),
    reason: v.union(v.literal('not-configured'), v.literal('unauthorized'), v.literal('failed')),
  }),
)

/**
 * Whether the calling shop's account is broadcasting right now. A shop that cannot be found or
 * that declares no channel is refused the same way the other actions refuse it: there is no
 * channel to ask about, and inventing one would open somebody else's live.
 */
export const checkStatus = action({
  args: {},
  returns: statusView,
  handler: async ctx => {
    const ownerId = await requireUser(ctx)

    const shop = await ctx.runQuery(shopForOwnerRef, { ownerId })
    if (shop === null) throw new ConvexError({ code: 'shop-not-found' })
    if (shop.handle === null) throw new ConvexError({ code: 'shop-channel-missing' })

    // The key is read here, used once and never returned, logged or persisted: everything the
    // renderer learns from this action is the closed state above.
    return await checkLive({
      key: process.env.TIKTOOLS_API_KEY,
      handle: shop.handle,
      fetchImpl: liveTransport,
    })
  },
})