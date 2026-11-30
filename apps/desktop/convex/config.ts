import { v } from 'convex/values'
import { query } from './_generated/server'

// Deployment-scoped switches the renderer reads. They live here, not in the client, because a
// client-side switch is a permanent backdoor: anyone could turn it on. The environment is the
// only thing that decides, and it is set per deployment.
//
// `LIVEFY_ALLOW_UNVERIFIED_LIVE=1` is the workshop key for the MVP: the panel opens a live for a
// channel the shop declared but never verified, which is what the capture tests need while the
// TikTok app is only approved in sandbox. It is absent by default, so production stays strict
// unless someone sets it there on purpose, and the panel announces the state while it is on.
export const liveGate = query({
  args: {},
  returns: v.object({ allowUnverifiedChannel: v.boolean() }),
  handler: async () => ({ allowUnverifiedChannel: process.env.LIVEFY_ALLOW_UNVERIFIED_LIVE === '1' }),
})