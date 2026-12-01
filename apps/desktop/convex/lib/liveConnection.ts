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

/**
 * «Connected and reading» (S9, L13): the one state in which a live is happening. The panel's gate
 * and the catalogue read the same word — a socket open and frames arriving — and `reconnecting` is
 * deliberately not it: that is an attempt, and nothing is being read while it is made.
 */
export const READING_STATE: LiveConnectionState = 'connected'

/** Whether a transmission in this state is a live being read right now. */
export function isReading(state: LiveConnectionState): boolean {
  return state === READING_STATE
}

/**
 * The states in which a transmission is over: it stopped reading, it disconnected, or the live
 * reached its end, and it is not coming back. `reconnecting` is absent on purpose — it is the only
 * state that asks for another attempt (`classifyClose`, `lib/liveIngest`).
 *
 * One list for two questions that used to answer it separately. The writer refused to revive a
 * transmission stored in this set (`liveIngestWrites.writeBatch`), and the four endings of the
 * reading (`classifyClose`) agreed with it about `offline`, `ended` and `disconnected` but called a
 * risk suspension an ending too — the socket is not coming back from a refusal. The writer's set
 * was the one that disagreed, and a late frame revived a suspended row; the shared list is the
 * ingestor's, so `suspended-risk` no longer comes back. A real reconnection reopens the row through
 * `openTransmission`, which patches it on purpose and is never blocked by this.
 */
export const OVER_STATES: readonly LiveConnectionState[] = [
  'offline',
  'ended',
  'disconnected',
  'suspended-risk',
]

/** Whether a transmission in this state is over, which is also when its shop stops offering. */
export function isOver(state: LiveConnectionState): boolean {
  return OVER_STATES.includes(state)
}
