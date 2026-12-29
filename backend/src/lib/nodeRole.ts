/**
 * The NODE ROLE, shared by every backer of a machine.
 *
 * A machine needs exactly one thing on the far side of its `machineId`: something that consumes
 * `down:{machineId}` and publishes back up. Three things play that part —
 *
 *   - `agent-manager`, for a docker agent-node   (`managerWs.ts`, multiplexed, dials in)
 *   - `machine-adapter`, for the user's own machine (`adapterWs.ts`, one socket, dials in)
 *   - `providerLink`,  for a third-party provider endpoint (dials OUT over HTTP+SSE)
 *
 * Everything they share lives here: the down subscription with its two control-frame intercepts, the
 * presence key and its refresh, the `__clients` recompute, and the `node_status` transitions. What
 * differs — how a frame actually reaches the backer, and how the backer is torn down — arrives as
 * callbacks, because that is the only part that is genuinely transport-specific.
 *
 * Extracted from `adapterWs.ts` so `providerLink` does not become a second copy of it.
 */
import { randomUUID } from 'node:crypto'
import {
  publishUp,
  refreshAgentPresence,
  releaseAgentPresence,
  setAgentPresence,
  subscribeDown,
} from './bus.js'
import { CLIENTS_DIRTY, recomputeAndSendClients } from './hub.js'
import { REMOTE_BILLING_SUSPENDED_FRAME } from './billingState.js'
import type { DownBusMsg } from './tunnel.js'

/** Presence TTL, refreshed on the backer's own heartbeat. Mirrors the manager cadence. */
export const PRESENCE_TTL_SEC = 30
export const PRESENCE_REFRESH_MS = 15_000

/** Written into `machine:{machineId}:mgr`, before the connection's own id: which kind of backer holds the machine. */
export type NodeRoleOwner = 'remote' | 'provider'

export interface NodeRoleOptions {
  machineId: string
  owner: NodeRoleOwner
  /**
   * Deliver a client frame to the backer. Control frames never reach this — they are handled here.
   * Returning nothing is fine; a dead transport should simply drop.
   */
  deliver: (msg: DownBusMsg) => void
  /**
   * Billing suspended this machine mid-session. A socket-backed role closes the socket; a
   * request-based one has nothing to close and marks itself instead.
   */
  onBillingSuspended: () => void
  /** Extra work on each presence refresh — the adapter renews its one-machine claim here. */
  onHeartbeat?: () => void
  /** Whether this backer is still the machine's newest here. One that was replaced, or closed, while it was being
   *  attached must not take the presence entry from a newer one. */
  isCurrent: () => boolean
  /** Reason attached to the offline `node_status` when the role detaches. */
  offlineReason: string
}

export interface NodeRoleHandle {
  /** Refresh presence now — call from an application-level ping. Nothing once released. */
  touch: () => void
  /** Stop this role's own timer and subscription, and say nothing: a newer connection holds the machine. */
  release: () => void
  /** Release the down subscription, stop the timer, and mark the machine offline, unless a newer connection holds it on
   *  another process: false then, and nothing was said. */
  detach: () => Promise<boolean>
}

/**
 * Take the node role for one machine.
 *
 * `node_status { online: true }` goes out to web AND device: the device shows an "Offline" badge in
 * place of "Reconnecting…" when its backer is down, so it needs the transitions just as the web does.
 */
export async function attachNodeRole(opts: NodeRoleOptions): Promise<NodeRoleHandle> {
  const { machineId, owner } = opts
  const holder = `${owner}:${randomUUID()}` // which connection holds the machine: read as "somebody does" everywhere else

  const unsub = await subscribeDown(machineId, (msg: DownBusMsg) => {
    const type = (msg.frame as { type?: string })?.type

    // A client (re)joining pokes B_m to recompute cross-instance client counts. For a machine whose
    // backer is attached HERE, this endpoint *is* B_m — play the part: recompute and emit the summed
    // `__clients` frame. Never forward the poke itself.
    if (type === CLIENTS_DIRTY) {
      void recomputeAndSendClients(machineId)
      return
    }
    if (type === REMOTE_BILLING_SUSPENDED_FRAME) {
      opts.onBillingSuspended()
      return
    }
    opts.deliver(msg)
  })

  if (opts.isCurrent()) {
    await setAgentPresence(machineId, holder, PRESENCE_TTL_SEC)
    void publishUp(machineId, {
      webEligible: true,
      commanderEligible: true,
      frame: { type: 'node_status', payload: { online: true } },
    })
  }
  // Learn the current client counts on attach — a device may already be waiting, and the backer
  // needs them to replay live state to it.
  void recomputeAndSendClients(machineId)

  const timer = setInterval(() => {
    void refreshAgentPresence(machineId, holder, PRESENCE_TTL_SEC)
    opts.onHeartbeat?.()
    // Periodic B_m resync: re-emit the summed `__clients` so a client-instance crash (its fields
    // expire with no attach/detach poke) or a lost frame converges, instead of leaving the backer on
    // a ghost count. The value is absolute, so re-sending is idempotent.
    void recomputeAndSendClients(machineId)
  }, PRESENCE_REFRESH_MS)

  let released = false
  const release = (): void => {
    if (released) return
    released = true
    clearInterval(timer)
    unsub()
  }
  return {
    touch: () => {
      if (released) return
      void refreshAgentPresence(machineId, holder, PRESENCE_TTL_SEC)
      opts.onHeartbeat?.()
    },
    release,
    detach: async () => {
      if (released) return false
      release()
      if (!await releaseAgentPresence(machineId, holder)) return false
      void publishUp(machineId, {
        webEligible: true,
        commanderEligible: true,
        frame: { type: 'node_status', payload: { online: false, reason: opts.offlineReason } },
      })
      return true
    },
  }
}
