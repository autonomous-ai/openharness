import type { FastifyInstance } from 'fastify'
import { Prisma, type HarnessShare, type PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { prisma, machineAlive } from '../lib/prisma.js'
import { saveChoice, takenBack } from '../lib/saveChoice.js'
import { getAgentPresenceMany, publishDeviceMachineListChanged, publishShareChanged } from '../lib/bus.js'
import { machineBillingAllowsDataPlane } from '../lib/billingState.js'
import { validateBody, validateParams } from '../middlewares/validation.js'
import { sendError, sendSuccess } from '../utils/response.js'
import type { AuthUser } from '../lib/ssoAuth.js'
import { logger } from '../utils/logger.js'

const params = z.object({ id: z.string().uuid() })
// Strict: an older daemon's share for a Swarm names its `superTabId`, and is refused with a 400, which that daemon takes as final.
const body = z.object({
  machineId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  agentId: z.string().min(1).max(160),
  recipientEmail: z.string().trim().toLowerCase().email().max(254),
  name: z.string().trim().min(1).max(160),
  engine: z.string().max(64).nullable(),
  ownerPublicKey: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
  // Sent by the owner's daemon only for write: a switch back to read is a PUT without it.
  permission: z.enum(['read', 'write']).optional(),
  expiresAt: z.string().datetime().refine(value => {
    const delta = Date.parse(value) - Date.now()
    return delta > 0 && delta <= 91 * 24 * 60 * 60_000
  }, 'Choose an expiry within 90 days.'),
}).strict()

/** Used again at socket admission and throughout a live connection. Never disclose another grant. */
/**
 * Shared harnesses arrive in the invited account's machine list, so an invitation given or taken back
 * is a list change for THAT account: poke its open apps (web tabs, and each computer's daemon → app)
 * to re-read. This is what lets the app stop polling `/api/harness-shares` to discover invitations. The
 * reason says so: an app reads `/api/harness-shares` (seconds, through the owner's daemon) only when told
 * it changed, and every few minutes otherwise.
 * Best effort — the invitation is already persisted, and an address with no account has nobody to tell.
 */
/** How often at most a recipient's apps are told their shares changed (task #3925): told at once, then once more after a burst.
 *  Agent restarts once made a share per new agent for each member, and each told every app of theirs to read its shares
 *  again: harness-shares became the backend's top database cost (Ken's scan, 11-06 16:20 VN). */
export const SHARES_TOLD_MS = 10_000

/** Tells a recipient's apps their shares changed: at once, then at most once a SHARES_TOLD_MS, with one more at the end of a
 *  burst so the last change is never lost. Per server process, which a recipient's apps each hear through the bus. */
function shareListTeller(): (recipientId: string) => Promise<void> {
  const held = new Map<string, { again: boolean }>()
  const tell = async (recipientId: string): Promise<void> => {
    const window = held.get(recipientId)
    if (window) { window.again = true; return }
    const next = { again: false }
    held.set(recipientId, next)
    setTimeout(() => {
      held.delete(recipientId)
      // The bus never rejects a publish (bus.ts safePublish): nothing to catch.
      if (next.again) void tell(recipientId)
    }, SHARES_TOLD_MS).unref?.()
    await publishDeviceMachineListChanged(recipientId, { reason: 'harness_shares' })
  }
  return tell
}

async function tellRecipient(shareId: string, tell: (recipientId: string) => Promise<void>): Promise<void> {
  try {
    const share = await prisma.harnessShare.findUnique({ where: { id: shareId } })
    if (!share) return
    const recipient = await prisma.user.findUnique({ where: { email: share.recipientEmail }, select: { id: true } })
    if (recipient) {
      await tell(recipient.id)
      logger.info('harness share: told the recipient it changed', { shareId, recipientId: recipient.id })
    }
    // A private link admits the recipient only through this invitation (harnessLinks.ts recipientLink): its viewers check again.
    const links = await prisma.harnessLink.findMany({ where: { ownerId: share.ownerId, machineId: share.machineId, agentId: share.agentId,
      autonomousEnv: share.autonomousEnv, revokedAt: null, visibility: { not: 'public' } }, select: { id: true } })
    for (const link of links) await publishShareChanged(link.id)
  } catch { /* best effort */ }
}

export async function recipientShare(id: string, user: AuthUser, db: PrismaClient = prisma) {
  const share = await db.harnessShare.findFirst({ where: {
    id, recipientEmail: user.email.trim().toLowerCase(), autonomousEnv: user.autonomousEnv,
    revokedAt: null, expiresAt: { gt: new Date() },
  } })
  // A share an older daemon made for a Swarm opens nothing: Swarms are gone (lib/db/swarmDataRemoval.ts removes them).
  if (!share || share.superTabId) return null
  const machine = await db.machine.findFirst({ where: {
    machineId: share.machineId, userId: share.ownerId, autonomousEnv: user.autonomousEnv, ...machineAlive,
  } })
  if (!machine || !machineBillingAllowsDataPlane(machine)) return null
  return share
}

export async function harnessShareRoutes(app: FastifyInstance): Promise<void> {
  const tellShareList = shareListTeller()
  app.get('/api/harness-shares', async (req, reply) => {
    const shares = await prisma.harnessShare.findMany({ where: {
      recipientEmail: req.user!.email.trim().toLowerCase(), autonomousEnv: req.user!.autonomousEnv,
      revokedAt: null, expiresAt: { gt: new Date() },
    }, orderBy: { createdAt: 'asc' }, take: 1000 })
    const visible = shares.filter(share => !share.superTabId)
    // Most people have no share: an empty list would scan all machines (`$or: []`, prod 2026-11-04).
    const machines = visible.length ? await prisma.machine.findMany({ where: {
      machineId: { in: [...new Set(visible.map(s => s.machineId))] },
      autonomousEnv: req.user!.autonomousEnv, ...machineAlive,
    } }) : []
    const allowed = machines.filter(machineBillingAllowsDataPlane)
    const owners = allowed.length ? await prisma.user.findMany({ where: { id: { in: [...new Set(allowed.map(m => m.userId))] } },
      select: { id: true, name: true, email: true } }) : []
    const presence = await getAgentPresenceMany(allowed.map(m => m.machineId))
    sendSuccess(reply, { machines: allowed.flatMap(machine => {
      const grants = visible.filter(s => s.machineId === machine.machineId && s.ownerId === machine.userId)
      if (grants.length === 0) return []
      const owner = owners.find(o => o.id === machine.userId)
      return [{ machineId: machine.machineId, name: machine.name, authMode: 'remote',
        status: presence.get(machine.machineId) ? 'running' : 'offline',
        shared: true, ownerName: owner?.name || owner?.email || 'Harness user',
        shares: grants.map(s => ({ id: s.id, agentId: s.agentId, name: s.name, engine: s.engine,
          ownerPublicKey: s.ownerPublicKey, expiresAt: s.expiresAt.toISOString(),
          permission: s.permission === 'write' ? 'write' : 'read' })) }]
    }) })
  })

  app.put<{ Params: z.infer<typeof params>; Body: z.infer<typeof body> }>(
    '/api/harness-shares/:id', { preHandler: [validateParams(params), validateBody(body)] },
    async (req, reply) => {
      const input = req.body
      const machine = await prisma.machine.findFirst({ where: {
        machineId: input.machineId, userId: req.user!.sub, autonomousEnv: req.user!.autonomousEnv, ...machineAlive,
      } })
      if (!machine || !machineBillingAllowsDataPlane(machine)) {
        return sendError(reply, 'This machine is not available to share.', 'FORBIDDEN', 403)
      }
      if (input.recipientEmail === req.user!.email.trim().toLowerCase()) {
        return sendError(reply, 'You already own this harness.', 'SELF_INVITE', 400)
      }
      // Stored as 'write' or null only, so the row and the "told" check below read one value for read.
      const data = { ...input, permission: input.permission === 'write' ? 'write' : null, expiresAt: new Date(input.expiresAt),
        revokedAt: null, ownerId: req.user!.sub, autonomousEnv: req.user!.autonomousEnv }
      let existing: HarnessShare | null
      try {
        const revoked = takenBack()
        const saved = await saveChoice(async tx => {
          const before = await tx.harnessShare.findUnique({ where: { id: req.params.id } })
          if (revoked(before)) return null
          if (before && (before.ownerId !== req.user!.sub || before.machineId !== input.machineId
            || before.agentId !== input.agentId || before.recipientEmail !== input.recipientEmail)) return null
          await tx.harnessShare.upsert({ where: { id: req.params.id }, create: { id: req.params.id, ...data }, update: data })
          return { before }
        })
        if (!saved) return sendError(reply, 'This invitation cannot be changed.', 'FORBIDDEN', 403)
        existing = saved.before
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error
        // This machine, agent and recipient already have an invitation under another id: a daemon that lost its grants
        // file sends a new one, and a 500 had it retry forever (Diego's issue file, 2026-10-27). It is named only to its owner.
        const taken = await prisma.harnessShare.findFirst({ where: { machineId: input.machineId, agentId: input.agentId,
          recipientEmail: input.recipientEmail }, select: { id: true, ownerId: true } })
        return sendError(reply, 'This harness is already shared with that person.', 'SHARE_EXISTS', 409,
          taken?.ownerId === req.user!.sub ? { id: taken.id } : undefined)
      }
      // Told only when what the recipient sees changes. A renewal moves only the expiry, and an owner daemon that
      // renewed every few seconds (diego@'s 0.4.55 dev build, 2026-10-26) poked every member's every app to re-read
      // its machines and shares three times a second, with the backend pinned at its CPU limit.
      // A change of permission is told too: the observer relay checks the share again on it, so a switch to read stops input at once.
      if (!existing || existing.revokedAt != null || existing.name !== data.name || existing.engine !== data.engine
        || existing.ownerPublicKey !== data.ownerPublicKey || (existing.permission ?? null) !== data.permission) {
        await publishShareChanged(req.params.id)
        await tellRecipient(req.params.id, tellShareList)
      }
      sendSuccess(reply, { id: req.params.id })
    },
  )

  app.delete<{ Params: z.infer<typeof params> }>('/api/harness-shares/:id',
    { preHandler: [validateParams(params)] }, async (req, reply) => {
      const mine = { id: req.params.id, ownerId: req.user!.sub, autonomousEnv: req.user!.autonomousEnv }
      // Only a live invitation is taken back and told: taking one back again changes nothing, and is answered so.
      const changed = await prisma.harnessShare.updateMany({ where: { ...mine, OR: [{ revokedAt: null }, { revokedAt: { isSet: false } }] },
        data: { revokedAt: new Date() } })
      if (!changed.count) {
        if (await prisma.harnessShare.findFirst({ where: mine, select: { id: true } })) return sendSuccess(reply, { removed: true })
        return sendError(reply, 'Invitation not found.', 'NOT_FOUND', 404)
      }
      await publishShareChanged(req.params.id)
      await tellRecipient(req.params.id, tellShareList)
      sendSuccess(reply, { removed: true })
    })
}
