import type { DataModelFromSchemaDefinition, GenericActionCtx, GenericQueryCtx } from 'convex/server'
import { ConvexError } from 'convex/values'
import schema from '../schema'

type DataModel = DataModelFromSchemaDefinition<typeof schema>

// Queries, mutations and actions all expose the same `auth`, so one reader serves all three:
// the identity comes from the verified token and never from an argument.
type AuthenticatedCtx =
  | Pick<GenericQueryCtx<DataModel>, 'auth'>
  | Pick<GenericActionCtx<DataModel>, 'auth'>

/** Return only Convex's server-validated identity, never a caller-provided key. */
export async function requireUser(ctx: AuthenticatedCtx) {
  const identity = await ctx.auth.getUserIdentity()
  if (identity === null) throw new ConvexError('Unauthorized')
  return identity.tokenIdentifier
}