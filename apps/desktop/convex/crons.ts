import { cronJobs } from 'convex/server'
import { internal } from './_generated/api'

// V1 (issue #102). Before this file the deployment had no cron at all: nothing ever ran on a clock,
// so retention could not exist as a behaviour — only as a command somebody remembered to run.
//
// Every six hours is the compromise between "the storage stops growing" and "the sweep does not wake a
// deployment that is idle": one run picks one transmission at a time and reschedules itself while it
// has work, so the interval is how often the whole backlog is revisited, not how much one run sweeps.
const crons = cronJobs()

crons.interval('sweep liveEvents past its retention window', { hours: 6 }, internal.liveEventsRetention.purgeTick, {})

export default crons
