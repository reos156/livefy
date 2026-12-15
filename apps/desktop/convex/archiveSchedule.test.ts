// @vitest-environment node
/// <reference types="vite/client" />
import { describe, expect, it, afterEach } from 'vitest'
import { convexTest } from 'convex-test'
import schema from './schema'
import type { Id } from './_generated/dataModel'
import { enqueueArchive, isArchiveOnClose, scheduleArchive, setArchiveOnClose } from './archiveSchedule'

// V9 (issue #124): the archive on close is off while the project runs on the Starter plan, which
// charges per gigabyte. What this file pins is the *shape* of the switch, not the value it happens
// to have: the closing transitions follow the switch, and the backfill's manual sweep never does —
// it is the tool that archives a backlog before the retention sweep may return, so a deployment
// with the trigger off still needs it to enqueue.

const modules = { ...import.meta.glob('./**/*.ts'), './_generated/schema.ts': () => import('./schema') }

type Test = ReturnType<typeof convexTest>

const shopRow = (ownerId: string) => ({
  ownerId,
  name: 'Tienda Uno',
  description: 'Ropa urbana',
  categorySlugs: ['ropa-y-accesorios'],
  paymentMethodSlugs: ['nequi'],
  paymentData: [{ slug: 'nequi', value: '3001234567' }],
  whatsapp: { dialCode: '+57', number: '3001234567' },
  wizardCompletedAt: 1,
  updatedAt: 1,
})

/** A closed transmission, which is the only kind any of this touches. */
async function seed(t: Test): Promise<Id<'lives'>> {
  const shopId = await t.run(async ctx => ctx.db.insert('shops', shopRow('user_archive_switch')))
  return await t.run(async ctx =>
    ctx.db.insert('lives', {
      shopId,
      roomId: 'room-archive-switch',
      channelHandle: 'balespi.import1',
      status: 'ended',
      startedAt: Date.now() - 10 * 24 * 60 * 60 * 1000,
    }),
  )
}

/** The jobs the deployment has queued, straight from the system table. */
async function queued(t: Test) {
  return await t.run(async ctx => await ctx.db.system.query('_scheduled_functions').collect())
}

describe('the archive trigger and its switch (V9, #124)', () => {
  afterEach(() => setArchiveOnClose(false))

  it('a closing transition follows the switch, both ways', async () => {
    const t = convexTest(schema, modules)
    const liveId = await seed(t)

    // The delivered state: a closed transmission enqueues nothing.
    expect(isArchiveOnClose()).toBe(false)
    await t.run(async ctx => {
      await scheduleArchive(ctx, liveId)
    })
    expect(await queued(t)).toHaveLength(0)

    // With the switch on, the same transition enqueues exactly one archive.
    setArchiveOnClose(true)
    await t.run(async ctx => {
      await scheduleArchive(ctx, liveId)
    })
    expect(await queued(t)).toHaveLength(1)
  })

  it('the backfill schedules a closed transmission whatever the switch says', async () => {
    const t = convexTest(schema, modules)
    const liveId = await seed(t)

    await t.run(async ctx => {
      await enqueueArchive(ctx, liveId)
    })

    const jobs = await queued(t)
    expect(jobs).toHaveLength(1)
    expect(JSON.stringify(jobs[0])).toContain('archiveLive')
  })
})
