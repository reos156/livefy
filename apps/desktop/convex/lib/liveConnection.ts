import { v } from 'convex/values'

/**
 * The six states the panel distinguishes for a live (S9 of the panel contract).
 *
 * One definition, imported by the dashboard projection and by the stored transmission: a seventh
 * state cannot appear on one side alone, and neither can the two drift into different names. A
 * `null` connection is not a seventh state — it means the operator has no live at all.
 *
 * The four readings issue #45 requires to stay apart map onto these and onto emptiness, never onto
 * a new literal: no live is `offline`, a finished live is `ended`, "could not read" is
 * `reconnecting` while retrying or `suspended-risk`/`disconnected` once it stopped, and "no
 * comments" is not a state at all — it is a `connected` transmission with an empty comment list.
 */
export const liveConnection = v.union(
  v.literal('connected'),
  v.literal('reconnecting'),
  v.literal('offline'),
  v.literal('suspended-risk'),
  v.literal('disconnected'),
  v.literal('ended'),
)

export type LiveConnectionState =
  | 'connected'
  | 'reconnecting'
  | 'offline'
  | 'suspended-risk'
  | 'disconnected'
  | 'ended'