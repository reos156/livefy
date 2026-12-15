import { cronJobs } from 'convex/server'
import { internal } from './_generated/api'

// V1 (issue #102). Before this file the deployment had no cron at all: nothing ever ran on a clock,
// so retention could not exist as a behaviour — only as a command somebody remembered to run.
//
// Every six hours is the compromise between "the storage stops growing" and "the sweep does not wake a
// deployment that is idle": one run picks one transmission at a time and reschedules itself while it
// has work, so the interval is how often the whole backlog is revisited, not how much one run sweeps.
const crons = cronJobs()

// V9 (issue #124): the retention sweep of #102 is off while the project runs on the Starter plan. It
// cost 234,5 MB of Database I/O for 24.508 rows (~9,5 KB per row deleted) and freed ~0,76 GB of
// storage per GB of I/O spent — on a plan that charges both at $0,22/GB it does not pay for itself.
//
// Reactivating needs the archive first: `ARCHIVE_ON_CLOSE` in `archiveSchedule.ts` plus a backfill
// run of `liveArchiveBackfill.archiveClosedBatch`. A sweep without an archive blocks every closed
// transmission with `purge-blocked-no-archive` and deletes nothing.
//
// crons.interval(
//   'sweep liveEvents past its retention window',
//   { hours: 6 },
//   internal.liveEventsRetention.purgeTick,
//   {},
// )

// V1 (issue #118), S7: a transmission that stopped receiving frames is closed an hour after it
// stopped, not thirteen days after somebody notices.
//
// Why an hour and not the six of the sweep above: these two crons answer different questions. The
// retention sweep asks «is the storage still growing?» and its interval is how often a backlog is
// revisited, so six hours of lag cost nothing — the frames are already over and the space is not
// needed this afternoon. This one asks «is this live still alive?», and everything that reads it is
// wrong until it runs: the panel shows a live that ended, the shop keeps offering a product nobody
// is watching, and the transmission is missing from the archive and the purge. An hour is the
// longest lag a dead live may have and still be the live the operator was watching.
crons.interval(
  'close transmissions that stopped receiving frames',
  { hours: 1 },
  internal.liveStallSweep.closeStalledBatch,
  {},
)

export default crons
