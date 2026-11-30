// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import schema from './schema'

const modules = { ...import.meta.glob('./**/*.ts'), './_generated/schema.ts': () => import('./schema') }
const liveGate = makeFunctionReference<'query'>('config:liveGate')

afterEach(() => {
  delete process.env.LIVEFY_ALLOW_UNVERIFIED_LIVE
})

describe('deployment switches', () => {
  // The verification gate must be closed unless the deployment itself opens it: no client value
  // reaches this, which is what keeps a workshop key from becoming a backdoor in production.
  it('keeps the verification gate closed unless the deployment sets the key', async () => {
    const t = convexTest(schema, modules)

    expect(await t.query(liveGate, {})).toEqual({ allowUnverifiedChannel: false })

    process.env.LIVEFY_ALLOW_UNVERIFIED_LIVE = '1'
    expect(await t.query(liveGate, {})).toEqual({ allowUnverifiedChannel: true })

    // Only the exact value opens it: a stray "0" or "true" is not a key.
    process.env.LIVEFY_ALLOW_UNVERIFIED_LIVE = '0'
    expect(await t.query(liveGate, {})).toEqual({ allowUnverifiedChannel: false })
    process.env.LIVEFY_ALLOW_UNVERIFIED_LIVE = 'true'
    expect(await t.query(liveGate, {})).toEqual({ allowUnverifiedChannel: false })
  })
})
