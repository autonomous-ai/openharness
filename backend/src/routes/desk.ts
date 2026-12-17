/**
 * The account's desk — its tabs, the same on every computer (lib/desk.ts for the rules).
 *
 *   GET  /api/desk       → { revision, tabs }
 *   POST /api/desk/ops   → { ops } applied in order under `revision`, answers the new { revision, tabs }
 *
 * A write that lost a race with another window (the revision moved under it) is retried from the
 * fresh document: the ops are idempotent and drop-on-missing, so replaying them is the merge. After
 * a change every adapter socket of the user hears `desk_changed` (lib/adapterWs.ts) and re-fetches.
 */
import type { FastifyInstance } from 'fastify'
import { Prisma } from '@prisma/client'
import type { z } from 'zod'
import { prisma } from '../lib/prisma.js'
import { publishDeskChanged } from '../lib/bus.js'
import { applyDeskOps, deskOpsBodySchema, servedTabs, storedTabs, tabsToStore, type DeskDropped, type StoredTab } from '../lib/desk.js'
import { validateBody } from '../middlewares/validation.js'
import { logger } from '../utils/logger.js'
import { sendError, sendSuccess } from '../utils/response.js'

const WRITE_ATTEMPTS = 5
// A seed of the fullest desk the schema takes (24 tabs of 128 panes, the longest ids) is ~2.0 MB, over Fastify's
// default 1 MiB; a realistic one is ~0.95 MB (desk.test.ts measures both).
const OPS_BODY_LIMIT = 2 * 1024 * 1024

// Once a request, from the attempt that answered it: counts only, never whose desk, tab or pane.
function logDropped({ panes, layoutEntries }: DeskDropped): void {
  if (panes || layoutEntries) logger.info('desk write dropped what is over the cap', { panes, layoutEntries })
}

/** Every stored tab, an UnreadTab too: a write stores them all (lib/desk.ts), an answer serves what it reads. */
async function readDesk(userId: string): Promise<{ revision: number; tabs: StoredTab[] }> {
  const row = await prisma.desk.findUnique({ where: { userId } })
  return row ? { revision: row.revision, tabs: storedTabs(row.tabs) } : { revision: 0, tabs: [] }
}

const served = ({ revision, tabs }: { revision: number; tabs: StoredTab[] }) => ({ revision, tabs: servedTabs(tabs) })

export async function deskRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/desk', async (req, reply) => {
    sendSuccess(reply, served(await readDesk(req.user!.sub)))
  })

  app.post<{ Body: z.infer<typeof deskOpsBodySchema> }>(
    '/api/desk/ops', { bodyLimit: OPS_BODY_LIMIT, preHandler: [validateBody(deskOpsBodySchema)] },
    async (req, reply) => {
      const userId = req.user!.sub
      for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
        const current = await readDesk(userId)
        const dropped: DeskDropped = { panes: 0, layoutEntries: 0 }
        const applied = applyDeskOps(current.tabs, req.body.ops, dropped)
        // Nothing moved — the same click twice, or ops on tabs already gone. Say where we are.
        if (!applied.changed) {
          logDropped(dropped)
          return sendSuccess(reply, served(current))
        }
        const next = { revision: current.revision + 1, tabs: applied.tabs }
        const tabs = tabsToStore(next.tabs) as Prisma.InputJsonValue
        // Compare-and-set on the revision: whoever wrote first wins, the other re-reads and replays.
        const bumped = await prisma.desk.updateMany({ where: { userId, revision: current.revision }, data: { revision: next.revision, tabs } })
        if (bumped.count !== 1) {
          if (current.revision !== 0) continue
          // No row yet (the only way revision 0 and no update): make it. A second window making it at
          // the same moment trips the unique index and re-reads what the first one wrote.
          try {
            await prisma.desk.create({ data: { userId, revision: next.revision, tabs } })
          } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') continue
            throw error
          }
        }
        logDropped(dropped)
        void publishDeskChanged(userId, { revision: next.revision })
        return sendSuccess(reply, served(next))
      }
      return sendError(reply, 'The desk is changing too quickly; try again.', 'DESK_BUSY', 409)
    },
  )
}
