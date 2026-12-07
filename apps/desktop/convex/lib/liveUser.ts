import { v } from 'convex/values'

/**
 * The person a frame carries, normalized once.
 *
 * The vendor sends the same `data.user` object on every user-bearing event, and its own field names
 * disagree with the docs it publishes: the payload uses `avatarUrl` where the docs say
 * `profilePictureUrl`, and anonymity arrives as `isAnonymous` on gifts but as
 * `enigmaInfo.isEnigmaMaskOn` on chat. Both sources land in `isAnonymous` here, so a consumer never
 * has to know which event type it is reading.
 *
 * This is the minimum the comment rail renders, not the whole vendor object: the complete `user` of
 * a non-chat event survives in `liveEvents.payload`, and a comment does not need `followStatus`,
 * fan-club fields or badges to be read.
 */
export const liveUser = v.object({
  /** `user.id`: TikTok's numeric account id, as a string because it exceeds 2^53. */
  userId: v.string(),
  /** `user.uniqueId`: the public handle, without the arroba. It can be renamed by its owner. */
  handle: v.string(),
  /** `user.nickname`: the display name the comment was said under, snapshotted. */
  nickname: v.string(),
  /** `user.avatarUrl` on the wire, `profilePictureUrl` in the docs. */
  avatarUrl: v.optional(v.string()),
  /**
   * `user.secUid`: the anchor that survives a rename. Optional because it is a Basic+ field and
   * because TikTok ships a lightweight user on a share of gifts, so absent means "not sent", not
   * "no account".
   */
  secUid: v.optional(v.string()),
  /** `isAnonymous`, or `enigmaInfo.isEnigmaMaskOn` on chat: the gifter hid their identity. */
  isAnonymous: v.boolean(),
  /** `user.level` on the raw socket, `user.payGrade` in the SDK: gifter level, 1 to 50. */
  level: v.optional(v.number()),
  /**
   * `user.followStatus` of the viewer against the host, copied out of the vendor frame because the
   * payload's own `data.user` is trimmed away before the row is written: without this field the
   * value would be lost. It is **not documented** — tik.tools/docs lists id, uniqueId, nickname,
   * profilePictureUrl, secUid, isAnonymous, badges and payGrade/level, and not this one — so the
   * number is recorded as it arrived, with no meaning invented for it. Absent means "not recorded"
   * (older rows included), never "does not follow": a recorded zero is a value of its own.
   */
  followStatus: v.optional(v.number()),
})

export type LiveUser = {
  userId: string
  handle: string
  nickname: string
  avatarUrl?: string
  secUid?: string
  isAnonymous: boolean
  level?: number
  followStatus?: number
}