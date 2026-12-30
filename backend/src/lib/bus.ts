/**
 * Cross-instance data bus over Redis pub/sub.
 *
 * Behind a load balancer a given agent's web socket(s) and its single manager socket can land on
 * DIFFERENT backend instances. Redis bridges that gap (this is the ONLY cross-instance state — see
 * docs/plans/2026-07-09_invert-ws-transport-backend-hub-redis.md):
 *
 *  - up:{machineId}   — node→client events. Published by the backend holding the manager socket (B_m);
 *                     delivered by every backend with ≥1 local client for the agent (≤ M subscribers).
 *  - down:{machineId} — client→node messages. Published by any client-holding backend; delivered by the
 *                     single backend holding the manager socket (exactly 1 subscriber, B_m).
 *  - mgr:{managerId} — control/provisioning commands to a specific manager (Phase 3), delivered by the
 *                     backend holding that manager's socket.
 *
 * ioredis requires a connection in subscribe mode to be dedicated (it can't run other commands), so
 * we keep one `sub` connection for SUBSCRIBE and one `pub` connection for PUBLISH/keys.
 */
import { Redis } from 'ioredis'
import { env } from '../config/env.js'
import { logger } from '../utils/logger.js'
import { createCircuitBreaker } from './circuitBreaker.js'
import { guardRedisCommands, isRedisFailure, wasNotSent } from './redisGuard.js'
import type { Frame, UpBusMsg, DownBusMsg } from './tunnel.js'
import { busKind, markCpuKind } from './selfProfile.js'

// A connection in subscriber mode must never fail its (re)SUBSCRIBE commands, so the sub side keeps
// ioredis' "retry forever" setting.
const subOpts = { maxRetriesPerRequest: null as null, lazyConnect: false }
// The pub/KV side is the opposite: a command that cannot reach Redis must FAIL FAST, not wait. With the
// default offline queue, every `publish` issued during a Redis outage (every up-frame from every manager
// socket, every terminal packet) was stringified and parked in this process' heap until reconnect, and
// every `await pub.set(...)` in an attach path hung — pinning its closure — for the whole outage.
// A Redis that is up but stuck is the other half: each command waits out `commandTimeout`, so it is short, and a circuit
// breaker (lib/redisGuard.ts) refuses commands outright after a few in a row have failed (Stability 3.5).
const pubOpts = {
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  commandTimeout: env.REDIS_COMMAND_TIMEOUT_MS,
  lazyConnect: false,
}

export const pub = new Redis(env.REDIS_URL, pubOpts)
guardRedisCommands(pub, createCircuitBreaker({
  name: 'redis',
  failureThreshold: 5,
  openMs: 5_000,
  isFailure: isRedisFailure,
  onStateChange: (state) => {
    if (state === 'open') logger.warn('[bus] Redis commands failing; refusing them for 5 s')
    else logger.info('[bus] Redis commands', { state })
  },
}))
const sub = new Redis(env.REDIS_URL, subOpts)
const terminalSub = new Redis(env.REDIS_URL, subOpts)
// App-proxy replies (`appup:{streamId}`) can be multi-MiB base64 bodies. Redis cuts a subscriber that
// exceeds `client-output-buffer-limit pubsub`; on the shared connection that took every chat / presence
// subscription of this instance down with it (ioredis re-subscribes, but everything in between is lost).
// Isolated here, a heavy app stream can only hurt app streams.
const appSub = new Redis(env.REDIS_URL, subOpts)

/**
 * Every fan-out publish is best-effort. Callers read 0 as "nobody holds this machine right now".
 *
 * Single-pod mode: while Redis cannot take a publish at all (no connection, or its circuit is open), the publish goes
 * straight to this pod's own subscribers, so everything whose two ends share a pod keeps working; that is the whole
 * deployment when it runs one pod. Only a publish that certainly never reached Redis is delivered here: one that timed
 * out may still be delivered by Redis, and a terminal keystroke must not arrive twice. That one is dropped, as before.
 */
let singlePod = false
async function safePublish(channel: string, payload: string | Buffer): Promise<number> {
  try {
    const receivers = await pub.publish(channel, payload)
    if (singlePod) {
      singlePod = false
      logger.info('[bus] Redis takes publishes again; single-pod mode is over')
    }
    return receivers
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    if (!wasNotSent(err)) {
      logger.warn('[bus] publish dropped', { channel, error })
      return 0
    }
    if (!singlePod) {
      singlePod = true
      logger.warn('[bus] Redis cannot take publishes; single-pod mode: they reach only this pod\'s subscribers', { error })
    }
    return deliverLocally(channel, payload)
  }
}

/** A publish handed to this pod's subscribers as Redis would hand it back: later, parsed afresh. 1 if any listen. */
function deliverLocally(channel: string, payload: string | Buffer): number {
  if (typeof payload !== 'string') {
    if (!binarySubs.get(channel)?.size) return 0
    queueMicrotask(() => dispatchBinary(channel, payload))
    return 1
  }
  const registry = [mainSubscriber, appSubscriber].find((r) => r.channelSubs.get(channel)?.size)
  if (!registry) return 0
  queueMicrotask(() => dispatchJson(registry, channel, payload))
  return 1
}

/** How long a new subscription waits for Redis to confirm it. Past that it is registered here anyway and Redis
 *  confirms it when it can (ioredis queues it and re-subscribes on reconnect): a socket attach must not wait out an
 *  outage, and in single-pod mode local publishes reach it at once. */
const SUBSCRIBE_WAIT_MS = 1_000

/** Resolves when `work` does or after `ms`, whichever is first; rejects only if `work` fails within `ms`. */
function settledWithin(work: Promise<unknown>, ms: number): Promise<void> {
  work.catch(() => { /* a late failure is logged where the subscription is made */ })
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
    work.then(() => { clearTimeout(timer); resolve() }, (err) => { clearTimeout(timer); reject(err) })
  })
}

pub.on('error', (err: Error) => logger.error('[bus] pub redis error', err))
sub.on('error', (err: Error) => logger.error('[bus] sub redis error', err))
terminalSub.on('error', (err: Error) => logger.error('[bus] terminal sub redis error', err))
appSub.on('error', (err: Error) => logger.error('[bus] app sub redis error', err))

export async function closeBus(): Promise<void> {
  await Promise.allSettled([pub.quit(), sub.quit(), terminalSub.quit(), appSub.quit()])
}

type Cb = (msg: unknown) => void

/** One refcounted JSON subscriber registry per subscribe-mode connection. */
interface JsonSubscriber {
  conn: Redis
  label: string
  channelSubs: Map<string, Set<Cb>>
  channelSubscribePromises: Map<string, Promise<void>>
}

function dispatchJson(registry: JsonSubscriber, channel: string, payload: string): void {
  const set = registry.channelSubs.get(channel)
  if (!set || set.size === 0) return
  let msg: unknown
  try {
    msg = JSON.parse(payload)
  } catch (err) {
    logger.error(`[bus] bad JSON on channel (${registry.label})`, err, { channel })
    return
  }
  for (const cb of set) {
    try {
      cb(msg)
    } catch (err) {
      logger.error(`[bus] subscriber callback threw (${registry.label})`, err, { channel })
    }
  }
}

function createJsonSubscriber(conn: Redis, label: string): JsonSubscriber {
  const registry: JsonSubscriber = { conn, label, channelSubs: new Map(), channelSubscribePromises: new Map() }
  conn.on('message', (channel: string, payload: string) => { markCpuKind(busKind(label, channel)); dispatchJson(registry, channel, payload) })
  return registry
}

const mainSubscriber = createJsonSubscriber(sub, 'main')
const appSubscriber = createJsonSubscriber(appSub, 'app')

/** Refcounted subscribe: SUBSCRIBEs on the first callback for a channel, UNSUBSCRIBEs on the last. */
async function addSubOn(reg: JsonSubscriber, channel: string, cb: Cb): Promise<() => void> {
  const { conn, channelSubs, channelSubscribePromises } = reg
  let set = channelSubs.get(channel)
  let subscribePromise = channelSubscribePromises.get(channel)
  if (!set) {
    set = new Set()
    channelSubs.set(channel, set)
    subscribePromise = conn.subscribe(channel)
      .then(() => undefined)
      .catch((err) => {
        logger.error('[bus] subscribe failed', err, { channel })
        if (channelSubs.get(channel) === set) channelSubs.delete(channel)
        throw err
      })
      .finally(() => {
        if (channelSubscribePromises.get(channel) === subscribePromise) channelSubscribePromises.delete(channel)
      })
    channelSubscribePromises.set(channel, subscribePromise)
  }
  set.add(cb)
  if (subscribePromise) {
    try {
      await settledWithin(subscribePromise, SUBSCRIBE_WAIT_MS)
    } catch (err) {
      const s = channelSubs.get(channel)
      if (s === set) {
        s.delete(cb)
        if (s.size === 0) channelSubs.delete(channel)
      }
      throw err
    }
  }
  return () => {
    const s = channelSubs.get(channel)
    if (!s) return
    s.delete(cb)
    if (s.size === 0) {
      channelSubs.delete(channel)
      conn.unsubscribe(channel).catch(() => { /* ignore */ })
    }
  }
}

const addSub = (channel: string, cb: Cb): Promise<() => void> => addSubOn(mainSubscriber, channel, cb)

const upChannel = (machineId: string): string => `up:${machineId}`
// Transition-only mirror of `up:`. The machine-list watchers (webWs.watchAgents / deviceWs.watchMachines)
// used to subscribe `up:{machineId}` for EVERY machine the user owns just to pick out node_status —
// which meant parsing and dispatching the full turn/delta stream of machines nobody was looking at.
const statusChannel = (machineId: string): string => `status:${machineId}`
const STATUS_TYPES = new Set(['node_status', 'machine_app_status'])
const downChannel = (machineId: string): string => `down:${machineId}`
const mgrChannel = (managerId: string): string => `mgr:${managerId}`
const appDownChannel = (machineId: string): string => `appdown:${machineId}`
const appUpChannel = (streamId: string): string => `appup:${streamId}`
const presenceKey = (machineId: string): string => `machine:${machineId}:mgr`
const terminalUpChannel = (machineId: string): string => `termup:${machineId}`
const terminalDownChannel = (machineId: string): string => `termdown:${machineId}`

type BinaryCb = (payload: Buffer) => void
const binarySubs = new Map<string, Set<BinaryCb>>()
function dispatchBinary(channel: string, payload: Buffer): void {
  const callbacks = binarySubs.get(channel)
  if (!callbacks) return
  for (const callback of callbacks) {
    try { callback(Buffer.from(payload)) } catch (err) { logger.error('[bus] binary subscriber callback threw', err) }
  }
}
terminalSub.on('messageBuffer', (channelRaw: Buffer, payload: Buffer) => {
  const channel = channelRaw.toString('utf8')
  markCpuKind(busKind('terminal', channel))
  dispatchBinary(channel, payload)
})

async function addBinarySub(channel: string, callback: BinaryCb): Promise<() => void> {
  let callbacks = binarySubs.get(channel)
  if (!callbacks) {
    callbacks = new Set()
    binarySubs.set(channel, callbacks)
    const subscribed = terminalSub.subscribe(channel)
    subscribed.catch((err: unknown) => logger.error('[bus] terminal subscribe failed', err, { channel }))
    await settledWithin(subscribed, SUBSCRIBE_WAIT_MS)
  }
  callbacks.add(callback)
  return () => {
    const current = binarySubs.get(channel)
    if (!current) return
    current.delete(callback)
    if (current.size === 0) {
      binarySubs.delete(channel)
      void terminalSub.unsubscribe(channel)
    }
  }
}

export function subscribeTerminalUp(machineId: string, callback: BinaryCb): Promise<() => void> {
  return addBinarySub(terminalUpChannel(machineId), callback)
}
export function subscribeTerminalDown(machineId: string, callback: BinaryCb): Promise<() => void> {
  return addBinarySub(terminalDownChannel(machineId), callback)
}
export function publishTerminalUp(machineId: string, payload: Uint8Array): Promise<number> {
  return safePublish(terminalUpChannel(machineId), Buffer.from(payload))
}
export function publishTerminalDown(machineId: string, payload: Uint8Array): Promise<number> {
  return safePublish(terminalDownChannel(machineId), Buffer.from(payload))
}

// ── per-process channels for frames addressed to one viewer (lib/terminalRoute.ts) ─────────────────

/** How long a viewer's record lives without its process renewing it (hub heartbeat every 25 s). */
export const CONN_OWNER_TTL_MS = 60_000
const connOwnerKey = (connId: string): string => `conn:${connId}`
const podHopChannel = (processId: string): string => `termpod:${processId}`
const podJsonChannel = (processId: string): string => `uppod:${processId}`

/** Records that these viewer connections live on `processId`, in one pipeline. A failure leaves them unrecorded: frames
 *  for them then go through the machine's channels, as before records existed. */
export async function recordConnOwners(connIds: readonly string[], processId: string): Promise<void> {
  if (connIds.length === 0) return
  const p = pub.pipeline()
  for (const connId of connIds) p.set(connOwnerKey(connId), processId, 'PX', CONN_OWNER_TTL_MS)
  try { await p.exec() } catch (err) { logger.debug('[bus] conn owner record failed', { error: String(err) }) }
}
export async function forgetConnOwner(connId: string): Promise<void> {
  try { await pub.del(connOwnerKey(connId)) } catch { /* expires on its own */ }
}
/** The process holding this viewer connection, or null when none is recorded (or Redis cannot say). */
export async function connOwner(connId: string): Promise<string | null> {
  try { return await pub.get(connOwnerKey(connId)) } catch { return null }
}

/** A terminal hop for one process: the machine id (2-byte length + UTF-8) before the hop, so the receiver delivers only
 *  to that machine's viewer with the hop's connection id. */
export function encodePodHop(machineId: string, packet: Uint8Array): Buffer {
  const id = Buffer.from(machineId, 'utf8')
  const out = Buffer.allocUnsafe(2 + id.length + packet.length)
  out.writeUInt16BE(id.length, 0)
  id.copy(out, 2)
  out.set(packet, 2 + id.length)
  return out
}
export function decodePodHop(payload: Buffer): { machineId: string; packet: Uint8Array } | null {
  if (payload.length < 2) return null
  const length = payload.readUInt16BE(0)
  if (payload.length < 2 + length) return null
  return { machineId: payload.toString('utf8', 2, 2 + length), packet: payload.subarray(2 + length) }
}
export function publishPodHop(processId: string, machineId: string, packet: Uint8Array): Promise<number> {
  return safePublish(podHopChannel(processId), encodePodHop(machineId, packet))
}
export function publishPodJson(processId: string, machineId: string, msg: UpBusMsg): Promise<number> {
  return safePublish(podJsonChannel(processId), JSON.stringify({ machineId, msg }))
}
/** This process's own channels: hops on the terminal subscriber connection, JSON frames on the main one, the same
 *  connections the machine's channels use, so a viewer's frames keep their order on each. */
export async function subscribePod(processId: string, on: { hop(machineId: string, packet: Uint8Array): void; json(machineId: string, msg: UpBusMsg): void }): Promise<() => void> {
  const subscribed = await Promise.allSettled([
    addBinarySub(podHopChannel(processId), payload => { const hop = decodePodHop(payload); if (hop) on.hop(hop.machineId, hop.packet) }),
    // Only a frame for one connection comes here; anything else would reach every viewer of the machine on this process.
    addSub(podJsonChannel(processId), message => {
      const { machineId, msg } = (message ?? {}) as { machineId?: unknown; msg?: UpBusMsg }
      if (typeof machineId === 'string' && msg && typeof msg.targetConnId === 'string') on.json(machineId, msg)
    }),
  ])
  const stops = subscribed.flatMap(each => each.status === 'fulfilled' ? [each.value] : [])
  const failed = subscribed.find((each): each is PromiseRejectedResult => each.status === 'rejected')
  if (failed) { for (const stop of stops) stop(); throw failed.reason }
  return () => { for (const stop of stops) stop() }
}

// ── up / down data channels ──────────────────────────────────────────────────────────────────────

export function subscribeUp(machineId: string, cb: (msg: UpBusMsg) => void): Promise<() => void> {
  return addSub(upChannel(machineId), cb as Cb)
}

export function subscribeDown(machineId: string, cb: (msg: DownBusMsg) => void): Promise<() => void> {
  return addSub(downChannel(machineId), cb as Cb)
}

/** A grant change invalidates observer sockets across backend instances. No content on this channel. */
export function subscribeShareChanged(id: string, cb: () => void): Promise<() => void> {
  return addSub(`harness-share:${id}`, cb)
}
export function publishShareChanged(id: string): Promise<number> {
  return safePublish(`harness-share:${id}`, '{}')
}

/** A shared tab changed (roster, member, stop): its relay sockets re-check who may stay. No content. */
export function subscribeAgentMessageShareChanged(id: string, cb: () => void): Promise<() => void> {
  return addSub(`amsg-share:${id}`, cb)
}
export function publishAgentMessageShareChanged(id: string): Promise<number> {
  return safePublish(`amsg-share:${id}`, '{}')
}

/** Frames between daemons of a shared tab, by tab and machine: sealed, never read here. */
export function subscribeTabRelay(share: string, machineId: string, cb: (msg: unknown) => void): Promise<() => void> {
  return addSub(`amsg:${share}:${machineId}`, cb as Cb)
}
export function publishTabRelay(share: string, machineId: string, msg: unknown): Promise<number> {
  return safePublish(`amsg:${share}:${machineId}`, JSON.stringify(msg))
}

/** A machine's sharing changed (routes/machineShares.ts): a session another account holds to it on any
 *  instance asks again whether it may stay (lib/webWs.ts). No content on this channel. */
export function subscribeMachineShareChanged(machineId: string, cb: () => void): Promise<() => void> {
  return addSub(`machine-share:${machineId}`, cb)
}
export function publishMachineShareChanged(machineId: string): Promise<number> {
  return safePublish(`machine-share:${machineId}`, '{}')
}

export function publishUp(machineId: string, msg: UpBusMsg): Promise<number> {
  const type = (msg.frame as { type?: unknown } | undefined)?.type
  if (typeof type === 'string' && STATUS_TYPES.has(type)) void safePublish(statusChannel(machineId), JSON.stringify(msg.frame))
  return safePublish(upChannel(machineId), JSON.stringify(msg))
}

/** node_status / machine_app_status frames only (the bare frame, not the UpBusMsg envelope). */
export function subscribeStatus(machineId: string, cb: (frame: Frame) => void): Promise<() => void> {
  return addSub(statusChannel(machineId), cb as Cb)
}

export function publishDown(machineId: string, msg: DownBusMsg): Promise<number> {
  return safePublish(downChannel(machineId), JSON.stringify(msg))
}

// ── app-proxy tunnel channels ────────────────────────────────────────────────────────────────────
// App traffic is routed by MACHINEID (not managerId): an app belongs to a machine, and the machine's
// node manager socket has exactly ONE backend subscriber (B_m), so appdown:{machineId} has a single
// delivery path (no duplication under clustering) and rides the machine's sharded pool socket. Responses flow back
// on a per-STREAM channel so they reach the exact backend instance terminating the public request.

/** client→app frames (app_req, app_body, app_ws_open/msg/close, app_abort), delivered by B_m. */
export function subscribeAppDown(machineId: string, cb: (msg: unknown) => void): Promise<() => void> {
  return addSub(appDownChannel(machineId), cb)
}
export function publishAppDown(machineId: string, msg: unknown): Promise<number> {
  return safePublish(appDownChannel(machineId), JSON.stringify(msg))
}

/** app→client frames (app_res, app_res_body, app_ws_msg/close, app_abort) → the origin instance. */
export function subscribeAppUp(streamId: string, cb: (msg: unknown) => void): Promise<() => void> {
  return addSubOn(appSubscriber, appUpChannel(streamId), cb)
}
export function publishAppUp(streamId: string, msg: unknown): Promise<number> {
  return safePublish(appUpChannel(streamId), JSON.stringify(msg))
}

// ── manager command channel (Phase 3) ──────────────────────────────────────────────────────────

export function subscribeMgr(managerId: string, cb: (msg: unknown) => void): Promise<() => void> {
  return addSub(mgrChannel(managerId), cb)
}

export function publishMgr(managerId: string, msg: unknown): Promise<number> {
  return safePublish(mgrChannel(managerId), JSON.stringify(msg))
}

// Per-request reply channel for the provisioning RPC (backend → mgr:{managerId} → manager → reply).
const replyChannel = (requestId: string): string => `mgrreply:${requestId}`

export function subscribeReply(requestId: string, cb: (msg: unknown) => void): Promise<() => void> {
  return addSub(replyChannel(requestId), cb)
}

export function publishReply(requestId: string, msg: unknown): Promise<number> {
  return safePublish(replyChannel(requestId), JSON.stringify(msg))
}

// ── the servers that learn how each person decides (lib/decideServer.ts) ─────────────────────────

// On the app-proxy's connection: a night's calls are up to 11 MB, and must not cost this pod its chats and presence.
const decideChannel = (of: string): string => `chiefdecide:${of}`

export function subscribeDecideWork(server: string, cb: (msg: unknown) => void): Promise<() => void> {
  return addSubOn(appSubscriber, decideChannel(`work:${server}`), cb)
}
export function publishDecideWork(server: string, msg: unknown): Promise<number> {
  return safePublish(decideChannel(`work:${server}`), JSON.stringify(msg))
}
export function subscribeDecideAnswer(id: string, cb: (msg: unknown) => void): Promise<() => void> {
  return addSubOn(appSubscriber, decideChannel(id), cb)
}
export function publishDecideAnswer(id: string, msg: unknown): Promise<number> {
  return safePublish(decideChannel(id), JSON.stringify(msg))
}

// ── agent→manager presence (which manager currently owns an agent's node) ─────────────────────────

/** Set/refresh the presence key. Called on register + on each manager ping. */
export async function setAgentPresence(machineId: string, managerId: string, ttlSec = 30): Promise<void> {
  try {
    await pub.set(presenceKey(machineId), managerId, 'EX', ttlSec)
  } catch (err) {
    logger.error('[bus] setAgentPresence failed', err, { machineId })
  }
}

/** The 15 s refresh of a computer's own connection, whose entry is `remote:<connection>`: writes only while the entry is gone
 *  or still its own, so an older connection on another process never takes it back from a newer one. A plain `remote` is an
 *  entry the release before wrote (it goes with that release's last process); it is taken over. */
export async function refreshAgentPresence(machineId: string, holder: string, ttlSec = 30): Promise<void> {
  try {
    await pub.eval(
      "local v = redis.call('get', KEYS[1]) if not v or v == ARGV[1] or v == 'remote' then return redis.call('set', KEYS[1], ARGV[1], 'EX', ARGV[2]) end return 0",
      1, presenceKey(machineId), holder, String(ttlSec),
    )
  } catch (err) {
    logger.error('[bus] refreshAgentPresence failed', err, { machineId })
  }
}

/** Clears the entry unless another connection holds it now: false then, and the computer is online there. True when this was
 *  the last one, or when Redis cannot say: this connection saw the computer until now. */
export async function releaseAgentPresence(machineId: string, holder: string): Promise<boolean> {
  try {
    return await pub.eval(
      "local v = redis.call('get', KEYS[1]) if v and v ~= ARGV[1] and v ~= 'remote' then return 0 end redis.call('del', KEYS[1]) return 1",
      1, presenceKey(machineId), holder,
    ) === 1
  } catch (err) {
    logger.error('[bus] releaseAgentPresence failed', err, { machineId })
    return true
  }
}

export async function getAgentPresence(machineId: string): Promise<string | null> {
  return (await presenceValue(machineId)) ?? null
}

/** The presence key's value, or undefined when the store could not be read (logged). */
async function presenceValue(machineId: string): Promise<string | null | undefined> {
  try {
    return await pub.get(presenceKey(machineId))
  } catch (err) {
    logger.error('[bus] presence read failed', err, { machineId })
    return undefined
  }
}

/**
 * Whether the machine's daemon is connected: true present, false absent — and null when the presence store
 * could not be READ, which [getAgentPresence] folds into "absent". A reader that turns absence into a
 * verdict (the machine list's `offline`, which a daemon labels models "seems offline" by) must not also
 * turn an outage of this store into one.
 */
export async function readAgentPresence(machineId: string): Promise<boolean | null> {
  const value = await presenceValue(machineId)
  return value === undefined ? null : !!value
}

/** One MGET for a whole machine list (the watchers seed N machines at once). Missing/failed → null. */
export async function getAgentPresenceMany(machineIds: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>()
  if (machineIds.length === 0) return out
  try {
    const vals = await pub.mget(...machineIds.map(presenceKey))
    machineIds.forEach((id, i) => out.set(id, vals[i] ?? null))
  } catch (err) {
    logger.error('[bus] getAgentPresenceMany failed', err, { count: machineIds.length })
    for (const id of machineIds) out.set(id, null)
  }
  return out
}

// A device's last-selected machine, so the backend can restore the active machine after a reconnect. A
// multi_machine device renders agents by attaching to every machine WITHOUT sending machine_select, so on a
// fresh connection `activeMachineId` would otherwise stay null and voice/RPCs fail with "no machine selected".
const deviceLastMachineKey = (deviceId: string): string => `devlastmachine:${deviceId}`
export async function setDeviceLastMachine(deviceId: string, machineId: string, ttlSec = 30 * 24 * 3600): Promise<void> {
  try { await pub.set(deviceLastMachineKey(deviceId), machineId, 'EX', ttlSec) } catch (err) { logger.error('[bus] setDeviceLastMachine failed', err, { deviceId }) }
}
export async function getDeviceLastMachine(deviceId: string): Promise<string | null> {
  try { return await pub.get(deviceLastMachineKey(deviceId)) } catch { return null }
}

// ── provider-machine recap cache (the device's tile text) ─────────────────────────────────────────
// Redis rather than a process Map because the backend runs FOUR cluster workers: the worker that ran
// the turn is usually not the one the device's `agent_recent` lands on, so an in-heap cache would
// answer "no recap" most of the time and every worker restart would blank the tiles. Only the
// provider path writes here — every other machine kind persists its own recap node-side.
// A whole small array under one key, not LPUSH/LTRIM: `n` is capped at 5 by the schema, so the value
// is tiny, and every other value in this file is a plain JSON `set`. Two turns finishing on the SAME
// agent at once can lose an entry in the read-modify-write; that is no worse than `activeTasks`,
// which is already one-per-machine, and a lost tile self-heals on the next turn.
const machineRecapKey = (machineId: string, agentId: string): string => `machine:${machineId}:recap:${agentId}`
const MACHINE_RECAP_KEEP = 5

export async function pushMachineRecap<T>(machineId: string, agentId: string, entry: T, ttlSec = 30 * 24 * 3600): Promise<void> {
  if (!agentId) return
  try {
    const existing = await getMachineRecaps<T>(machineId, agentId, MACHINE_RECAP_KEEP)
    const next = [entry, ...existing].slice(0, MACHINE_RECAP_KEEP)
    await pub.set(machineRecapKey(machineId, agentId), JSON.stringify(next), 'EX', ttlSec)
  } catch (err) {
    // Best-effort: a recap that fails to cache costs a tile after a device reboot, never a turn.
    logger.error('[bus] pushMachineRecap failed', err, { machineId, agentId })
  }
}

export async function getMachineRecaps<T>(machineId: string, agentId: string, n: number): Promise<T[]> {
  if (!agentId) return []
  try {
    const raw = await pub.get(machineRecapKey(machineId, agentId))
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? (parsed.slice(0, n) as T[]) : []
  } catch {
    return []
  }
}

// ── Resumable voice upload: park a partial live-stream so it survives a WS drop + reconnect ──────────
// Streaming voice has no local device copy; a WS blip mid-recording used to lose the whole (up to ~10-min)
// ramble. On a drop the backend PARKS the accumulated audio here keyed by the STABLE deviceId (not the
// per-connection closure), so a reconnect — which may land on a DIFFERENT backend instance (prod is
// multi-instance, non-sticky) — can `resumeVoiceUpload` and continue appending. Grace TTL ~60s. Written
// once per DROP (not per chunk). meta is the commit marker (set AFTER the pcm), so a torn write reads as
// absent. See docs/plans resumable-voice-upload.
export interface ParkedVoiceMeta {
  uploadId: string
  mode: 'turn' | 'ask'
  route: boolean
  goal: boolean
  loop: boolean
  autonomy: 'plan' | 'auto'
  agentId: string | null
  sessionId: string | null
  requestId: string | null
  sr: number
  lang: string
  size: number
  machineId: string | null
}
const voiceUploadPcmKey = (deviceId: string): string => `voiceupload:${deviceId}:pcm`
const voiceUploadMetaKey = (deviceId: string): string => `voiceupload:${deviceId}:meta`
export async function parkVoiceUpload(deviceId: string, meta: ParkedVoiceMeta, pcm: Buffer, ttlSec = 60): Promise<void> {
  try {
    await pub.set(voiceUploadPcmKey(deviceId), pcm, 'EX', ttlSec)            // binary value (ioredis Buffer)
    await pub.set(voiceUploadMetaKey(deviceId), JSON.stringify(meta), 'EX', ttlSec)  // commit marker last
  } catch (err) { logger.error('[bus] parkVoiceUpload failed', err, { deviceId, size: pcm.length }) }
}
export async function resumeVoiceUpload(deviceId: string): Promise<{ meta: ParkedVoiceMeta; pcm: Buffer } | null> {
  try {
    const metaStr = await pub.get(voiceUploadMetaKey(deviceId))
    if (!metaStr) return null
    const pcm = await pub.getBuffer(voiceUploadPcmKey(deviceId))
    if (!pcm) return null
    // A parked meta is an object this file wrote: any other stored value is nothing parked.
    const meta: unknown = JSON.parse(metaStr)
    if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return null
    return { meta: meta as ParkedVoiceMeta, pcm }
  } catch (err) { logger.error('[bus] resumeVoiceUpload failed', err, { deviceId }); return null }
}
export async function evictVoiceUpload(deviceId: string): Promise<void> {
  try { await pub.del(voiceUploadMetaKey(deviceId), voiceUploadPcmKey(deviceId)) } catch { /* best effort */ }
}

export async function clearAgentPresence(machineId: string): Promise<void> {
  try {
    await pub.del(presenceKey(machineId))
  } catch (err) {
    logger.error('[bus] clearAgentPresence failed', err, { machineId })
  }
}

// ── one writer per fact and time (lib/writeOnce.ts) ───────────────────────────────────────────────
const writeKey = (fact: string): string => `write:${fact}`

/** Takes the key of `fact` for `seconds`; false when somebody holds it. Throws when Redis cannot say. */
export async function takeWriteKey(fact: string, seconds: number): Promise<boolean> {
  return await pub.set(writeKey(fact), '1', 'EX', seconds, 'NX') === 'OK'
}
/** Best effort, both: without Redis the process's own memory decides. */
export async function keepWriteKey(fact: string, seconds: number): Promise<void> {
  // Only a key that is still there: one let go meanwhile (the person's marks were deleted) stays gone.
  try { await pub.set(writeKey(fact), '1', 'EX', seconds, 'XX') } catch { /* its first time stands */ }
}
export async function dropWriteKey(facts: string[]): Promise<void> {
  if (facts.length) try { await pub.del(...facts.map(writeKey)) } catch { /* it expires by itself */ }
}

// ── one-computer-per-machine ownership ────────────────────────────────────────────────────────────
// A SEPARATE key from presence (`machine:{id}:mgr`, which names the connection, for the online/status path):
// `machine:{id}:owner` = the connecting COMPUTER's stable id. Atomic compare-and-set so a SECOND
// computer (different computerId) is rejected while the first holds the machine, but the SAME computer
// reconnecting after a blip/restart (its 30s key may still be alive) always reclaims. The value is the
// computerId — not a shared token — so the delete on teardown is conditional (a superseded/other socket
// can't free the real owner's claim). Mirrors the device-presence compare-and-delete pattern below.
const ownerKey = (machineId: string): string => `machine:${machineId}:owner`

/** Claim or refresh ownership. Returns true when this computer owns the machine afterwards (it was free
 *  or already ours), false when a DIFFERENT computer currently holds it. Also used as the refresh call. */
export async function claimMachineOwner(machineId: string, computerId: string, ttlSec = 30): Promise<boolean> {
  try {
    const res = await pub.eval(
      "local cur = redis.call('get', KEYS[1]) " +
      "if (not cur) or (cur == ARGV[1]) then redis.call('set', KEYS[1], ARGV[1], 'EX', ARGV[2]) return 1 else return 0 end",
      1, ownerKey(machineId), computerId, String(ttlSec),
    )
    return res === 1
  } catch (err) {
    // On a Redis error, fail OPEN (allow) — losing the backend link should never lock a user out of
    // their own machine; single-computer enforcement is best-effort liveness, not a security boundary.
    logger.error('[bus] claimMachineOwner failed', err, { machineId })
    return true
  }
}

/** Conditional delete: only frees the claim if it still holds THIS computerId (compare-and-delete). */
export async function releaseMachineOwner(machineId: string, computerId: string): Promise<void> {
  try {
    await pub.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      1, ownerKey(machineId), computerId,
    )
  } catch (err) {
    logger.error('[bus] releaseMachineOwner failed', err, { machineId })
  }
}

// ── desktop-app state on a remote machine ─────────────────────────────────────────────────────────
// `machine:{id}:app` = "<engine>:<state>" — which desktop app this COMPUTER drives and whether it is
// running right now (see docs/specs/machine-adapter-cursor-desktop-integration.md). Written by the
// adapter socket, refreshed on the same 15s heartbeat that renews presence, and given the SAME 30s
// TTL as `machine:{id}:mgr` so the claim can never outlive the socket that made it: if a worker is
// killed without running cleanup, both keys expire together and the machine reads offline rather
// than "Cursor open" forever. Deliberately NOT a Prisma column — the value's useful life is 30s and
// a DB row would survive a crashed worker and lie.
const appStateKey = (machineId: string): string => `machine:${machineId}:app`

export async function setMachineAppState(
  machineId: string, engine: string, state: string, ttlSec = 30,
): Promise<void> {
  try {
    await pub.set(appStateKey(machineId), `${engine}:${state}`, 'EX', ttlSec)
  } catch (err) {
    logger.error('[bus] setMachineAppState failed', err, { machineId })
  }
}

/** null when unknown (no adapter, legacy adapter, or the key expired). */
export async function getMachineAppState(
  machineId: string,
): Promise<{ engine: string; state: string } | null> {
  try {
    const raw = await pub.get(appStateKey(machineId))
    if (!raw) return null
    const sep = raw.indexOf(':')
    if (sep <= 0 || sep === raw.length - 1) return null
    return { engine: raw.slice(0, sep), state: raw.slice(sep + 1) }
  } catch (err) {
    logger.error('[bus] getMachineAppState failed', err, { machineId })
    return null
  }
}

function parseAppState(raw: string | null): { engine: string; state: string } | null {
  if (!raw) return null
  const sep = raw.indexOf(':')
  if (sep <= 0 || sep === raw.length - 1) return null
  return { engine: raw.slice(0, sep), state: raw.slice(sep + 1) }
}

/** MGET variant of getMachineAppState for the list seeds. */
export async function getMachineAppStateMany(machineIds: string[]): Promise<Map<string, { engine: string; state: string } | null>> {
  const out = new Map<string, { engine: string; state: string } | null>()
  if (machineIds.length === 0) return out
  try {
    const vals = await pub.mget(...machineIds.map(appStateKey))
    machineIds.forEach((id, i) => out.set(id, parseAppState(vals[i] ?? null)))
  } catch (err) {
    logger.error('[bus] getMachineAppStateMany failed', err, { count: machineIds.length })
    for (const id of machineIds) out.set(id, null)
  }
  return out
}

export async function clearMachineAppState(machineId: string): Promise<void> {
  try {
    await pub.del(appStateKey(machineId))
  } catch (err) {
    logger.error('[bus] clearMachineAppState failed', err, { machineId })
  }
}

// ── new-id quota (how fast one account may mint machine / device rows) ────────────────────────────────
// Both are resolved-or-created from a SELF-DECLARED computer id, so a valid token plus a loop of fresh
// ids would otherwise mint rows without bound. Fixed windows, one hour and one day, counted in Redis
// because every replica must share them. Called only on the CREATE path — a reconnect never spends one.
const NEW_ID_WINDOWS = [
  { suffix: 'h', ms: 60 * 60_000 },
  { suffix: 'd', ms: 24 * 60 * 60_000 },
] as const

// INCR every window, arming its expiry on first use; return the counts in KEYS order. One round trip,
// and atomic, so two replicas cannot both read "under the limit" off the same count.
const NEW_ID_QUOTA_SCRIPT = `
local out = {}
for i, key in ipairs(KEYS) do
  local n = redis.call('incr', key)
  if n == 1 then redis.call('pexpire', key, ARGV[i]) end
  out[i] = n
end
return out`

export type NewIdKind = 'machine' | 'device'

function newIdLimits(kind: NewIdKind): [number, number] {
  return kind === 'machine'
    ? [env.HARNESS_NEW_MACHINE_PER_HOUR, env.HARNESS_NEW_MACHINE_PER_DAY]
    : [env.HARNESS_NEW_DEVICE_PER_HOUR, env.HARNESS_NEW_DEVICE_PER_DAY]
}

/**
 * Spend one new-id for `userId`; false when any window is over its limit (0 = window disabled).
 * Fails OPEN on a Redis error: the per-account row ceilings still hold, and refusing every first login
 * during a Redis blip would be worse than a few extra rows.
 */
export async function consumeNewIdQuota(kind: NewIdKind, userId: string): Promise<boolean> {
  const limits = newIdLimits(kind)
  if (limits.every((l) => l <= 0)) return true
  try {
    const keys = NEW_ID_WINDOWS.map((w) => `newid:${kind}:${userId}:${w.suffix}`)
    const counts = await pub.eval(NEW_ID_QUOTA_SCRIPT, keys.length, ...keys, ...NEW_ID_WINDOWS.map((w) => w.ms)) as number[]
    return counts.every((n, i) => limits[i]! <= 0 || n <= limits[i]!)
  } catch (err) {
    logger.error('[bus] consumeNewIdQuota failed — allowing', err, { kind, userId })
    return true
  }
}

// ── device presence (is a paired device's socket currently connected?) ─────────────────────────────
// One key PER DEVICE (`device:{deviceId}:conn`) — a user with many devices has one independent key,
// refresh loop and supersede scope per device. The VALUE is the connection's own token so that when
// a device reconnects (new socket, possibly on another worker) the OLD socket's teardown cannot
// delete the NEW socket's key: the delete is conditional on the token still being ours.
const devicePresenceKey = (deviceId: string): string => `device:${deviceId}:conn`
const deviceStatusChannel = (userId: string): string => `devstatus:${userId}`
const deviceMachineListChannel = (userId: string): string => `devmachines:${userId}`
const deviceE2eePairChannel = (userId: string): string => `deve2eepair:${userId}`

/** Set/refresh this connection's presence. Called on device-ws open + every ~15s while connected. */
export async function setDevicePresence(deviceId: string, connToken: string, ttlSec = 45): Promise<void> {
  try {
    await pub.set(devicePresenceKey(deviceId), connToken, 'EX', ttlSec)
  } catch (err) {
    logger.error('[bus] setDevicePresence failed', err, { deviceId })
  }
}

/**
 * What a conditional clear observed. The caller needs all three apart, because they justify
 * different things (see deviceWs.ts closeBoth):
 *  - `cleared`    the key is gone — this socket really was the device's last one.
 *  - `superseded` the key is held by a NEWER connection: the device is ONLINE on another socket and
 *                 this one no longer speaks for it. Reached whenever a device reconnects before its
 *                 previous socket is reaped, which is ordinary, not exceptional.
 *  - `unknown`    Redis could not be reached, so neither of the above is established.
 */
export type DevicePresenceClear = 'cleared' | 'superseded' | 'unknown'

/** Conditional delete: only removes the key if it still holds THIS connection's token. */
export async function clearDevicePresence(deviceId: string, connToken: string): Promise<DevicePresenceClear> {
  try {
    await pub.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      1, devicePresenceKey(deviceId), connToken,
    )
    return (await pub.get(devicePresenceKey(deviceId))) ? 'superseded' : 'cleared'
  } catch (err) {
    logger.error('[bus] clearDevicePresence failed', err, { deviceId })
    return 'unknown'
  }
}

// The dials a harness CLI's device socket says it has (#5597). A key of their own beside the presence key, never in its
// value, which the compare-and-delete above reads as the connection's token. The value is `${dials}:${connToken}`, so a
// reconnect's newer socket keeps its count when the old socket closes. Same TTL and refresh as the presence key.
const deviceDialsKey = (deviceId: string): string => `device:${deviceId}:dials`

export async function setDeviceDials(deviceId: string, connToken: string, dials: number, ttlSec = 45): Promise<void> {
  try {
    await pub.set(deviceDialsKey(deviceId), `${dials}:${connToken}`, 'EX', ttlSec)
  } catch (err) {
    logger.error('[bus] setDeviceDials failed', err, { deviceId })
  }
}

/** The 15 s refresh: writes only while the key is gone or still holds THIS connection's token. A superseded socket's last
 *  tick would otherwise overwrite its successor's count, and its close would then delete it until the next tick. */
export async function refreshDeviceDials(deviceId: string, connToken: string, dials: number, ttlSec = 45): Promise<void> {
  try {
    await pub.eval(
      "local v = redis.call('get', KEYS[1]) if not v or string.match(v, '^%d+:(.*)$') == ARGV[1] then return redis.call('set', KEYS[1], ARGV[2], 'EX', ARGV[3]) end return 0",
      1, deviceDialsKey(deviceId), connToken, `${dials}:${connToken}`, ttlSec,
    )
  } catch (err) {
    logger.error('[bus] refreshDeviceDials failed', err, { deviceId })
  }
}

/** Conditional delete: only removes the key while it still holds THIS connection's token. */
export async function clearDeviceDials(deviceId: string, connToken: string): Promise<void> {
  try {
    await pub.eval(
      "local v = redis.call('get', KEYS[1]) if v and string.match(v, '^%d+:(.*)$') == ARGV[1] then return redis.call('del', KEYS[1]) end return 0",
      1, deviceDialsKey(deviceId), connToken,
    )
  } catch (err) {
    logger.error('[bus] clearDeviceDials failed', err, { deviceId })
  }
}

/** The dials each device's socket says now, in one MGET. A value it cannot parse, or Redis being down, is no entry. */
export async function readDeviceDials(deviceIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (!deviceIds.length) return out
  try {
    const values = await pub.mget(...deviceIds.map(deviceDialsKey))
    deviceIds.forEach((id, i) => {
      const dials = /^(\d+):/.exec(values[i] ?? '')?.[1]
      if (dials !== undefined) out.set(id, Number(dials))
    })
  } catch (err) {
    logger.error('[bus] readDeviceDials failed', err, { count: deviceIds.length })
  }
  return out
}

// A revoked computer opens no send-only lane until it pairs again (#5597, security review), as its device row is gone until
// then. A lane has no device row for the revoke to delete, so this mark is what refuses it, and the row made again clears
// it (DeviceService.resolveOrCreateForComputer). The day only bounds the key.
const deviceRevokedKey = (deviceId: string): string => `device:${deviceId}:revoked`
const DEVICE_REVOKED_TTL_SEC = 24 * 60 * 60

/** Throws when Redis does not take the mark: the revoke then fails and keeps the device row, for the owner to retry,
 *  rather than leave the computer's send-only lane let in (#5597, security recheck). */
export async function markDeviceRevoked(deviceId: string): Promise<void> {
  try {
    await pub.set(deviceRevokedKey(deviceId), '1', 'EX', DEVICE_REVOKED_TTL_SEC)
  } catch (err) {
    logger.error('[bus] markDeviceRevoked failed', err, { deviceId })
    throw err
  }
}

export async function clearDeviceRevoked(deviceId: string): Promise<void> {
  try {
    await pub.del(deviceRevokedKey(deviceId))
  } catch (err) {
    logger.error('[bus] clearDeviceRevoked failed', err, { deviceId })
  }
}

/** Throws when Redis cannot say: a send-only lane is then refused as a dependency down (deviceWs.ts), never let in as
 *  not revoked (#5597, security recheck). */
export async function isDeviceRevoked(deviceId: string): Promise<boolean> {
  try {
    return (await pub.exists(deviceRevokedKey(deviceId))) === 1
  } catch (err) {
    logger.error('[bus] isDeviceRevoked failed', err, { deviceId })
    throw err
  }
}

export async function getDevicePresence(deviceId: string): Promise<boolean> {
  try {
    return !!(await pub.get(devicePresenceKey(deviceId)))
  } catch (err) {
    logger.error('[bus] getDevicePresence failed', err, { deviceId })
    return false
  }
}

export interface DeviceStatusMsg {
  deviceId: string
  online: boolean
  lastSeenAt?: string
  /** The device was revoked (lib/deviceRevoke.ts): a web socket drops it from its copy of the account's devices. It
   *  still says `online: false`, so a server that predates the field reads it as the device going offline. */
  removed?: true
}

/** Per-USER transition channel (one sub per watching web socket); messages are PER-DEVICE. */
export function publishDeviceStatus(userId: string, msg: DeviceStatusMsg): Promise<number> {
  return safePublish(deviceStatusChannel(userId), JSON.stringify(msg))
}

export function subscribeDeviceStatus(userId: string, cb: (msg: DeviceStatusMsg) => void): Promise<() => void> {
  return addSub(deviceStatusChannel(userId), cb as Cb)
}

// Per-USER machine-list invalidation for connected devices (and web machine-list watchers). Machine
// create/delete/rename happens on normal REST workers, while device/web sockets may live on another
// worker, so Redis fans out "re-query the DB now".
export interface DeviceMachineListChangedMsg {
  /** `harness_shares`: a harness shared with the account was invited or taken back (routes/harnessShares.ts). */
  reason: 'created' | 'deleted' | 'renamed' | 'updated' | 'harness_shares' | 'environment_changed'
  autonomousEnv?: 'prod' | 'stag'
}

export function publishDeviceMachineListChanged(userId: string, msg: DeviceMachineListChangedMsg): Promise<number> {
  return safePublish(deviceMachineListChannel(userId), JSON.stringify(msg))
}

export function subscribeDeviceMachineListChanged(userId: string, cb: (msg: DeviceMachineListChangedMsg) => void): Promise<() => void> {
  return addSub(deviceMachineListChannel(userId), cb as Cb)
}

// Per-USER desk invalidation: the account's tabs changed (routes/desk.ts) on some REST worker; every
// adapter socket of that user — one per computer, possibly on other workers — is told to re-fetch.
export interface DeskChangedMsg { revision: number }

const deskChannel = (userId: string): string => `desk:${userId}`

export function publishDeskChanged(userId: string, msg: DeskChangedMsg): Promise<number> {
  return safePublish(deskChannel(userId), JSON.stringify(msg))
}

export function subscribeDeskChanged(userId: string, cb: (msg: DeskChangedMsg) => void): Promise<() => void> {
  return addSub(deskChannel(userId), cb as Cb)
}

// ── a terminal app open on the account (docs/plans/2026-10-31-live-events-relay-design.md, change 5) ─────────────────
// Few people run `harness tui` (or Harness OS, which runs it), and only it reads some transcript events in full: a daemon
// holds those back from the relay while none of its account's is open (one Desktop's day, 2026-10-30: about 12,700 of
// its 170,666 frames). A daemon with one attached sends app_presence `open` at once and a `ping` at most once a minute
// (cli gateway/upstream.ts APP_PRESENCE_UP_MS); the key outlives two and a half pings, and the daemons are told at once on
// an open and at most once a minute after, each word good for three minutes: closing one needs no message.
const tuiOpenKey = (userId: string): string => `tui_open:${userId}`
const tuiSaidKey = (userId: string): string => `tui_open_said:${userId}`
const tuiChannel = (userId: string): string => `tui:${userId}`
/** How long a daemon takes one word that a terminal app is open (cli gateway.ts `__tui_open`). */
export const TUI_OPEN_FOR_MS = 180_000
const TUI_OPEN_KEY_SEC = 150
const TUI_SAID_SEC = 60

/** A terminal app of [userId]'s is open (its daemon's `open`) or still is (`ping`). Never throws. Without Redis its keys
 *  cannot be kept, but the daemons are told anyway (final review: in single-pod mode `safePublish` still reaches this
 *  pod's daemons, and holding a terminal app's events back is what must not happen silently). */
export async function noteTuiPresence(userId: string, kind: 'open' | 'ping'): Promise<void> {
  let tell = kind === 'open'
  try {
    await pub.set(tuiOpenKey(userId), '1', 'EX', TUI_OPEN_KEY_SEC)
    if (!tell) tell = await pub.set(tuiSaidKey(userId), '1', 'EX', TUI_SAID_SEC, 'NX') === 'OK'
  } catch (err) {
    tell = true
    logger.warn('[bus] terminal app presence not kept', { userId, error: err instanceof Error ? err.message : String(err) })
  }
  if (tell) await safePublish(tuiChannel(userId), '1')
}

/** Whether a terminal app of [userId]'s is open now; null when Redis cannot say, and then the daemon is told nothing and
 *  relays every event, which costs frames, never a terminal app its events. */
export async function tuiOpenNow(userId: string): Promise<boolean | null> {
  try {
    return await pub.exists(tuiOpenKey(userId)) > 0
  } catch (err) {
    logger.warn('[bus] terminal app presence unreadable', { userId, error: err instanceof Error ? err.message : String(err) })
    return null
  }
}

export function subscribeTuiOpen(userId: string, cb: () => void): Promise<() => void> {
  return addSub(tuiChannel(userId), (() => cb()) as Cb)
}

// Per-USER zoo invalidation: the account's daemons or eggs changed (routes/zoo.ts). The same path as
// the desk and a separate channel, so a desk change never re-fetches the zoo and the other way round.
export interface ZooChangedMsg { revision: number }

const zooChannel = (userId: string): string => `zoo:${userId}`

export function publishZooChanged(userId: string, msg: ZooChangedMsg): Promise<number> {
  return safePublish(zooChannel(userId), JSON.stringify(msg))
}

export function subscribeZooChanged(userId: string, cb: (msg: ZooChangedMsg) => void): Promise<() => void> {
  return addSub(zooChannel(userId), cb as Cb)
}

// Per-USER connector vault invalidation: some computer wrote the account's sealed connections
// (routes/connectorVault.ts); every daemon of that user re-reads and merges it.
export interface ConnectorsChangedMsg { revision: number }

const connectorsChannel = (userId: string): string => `connvault:${userId}`

export function publishConnectorsChanged(userId: string, msg: ConnectorsChangedMsg): Promise<number> {
  return safePublish(connectorsChannel(userId), JSON.stringify(msg))
}

export function subscribeConnectorsChanged(userId: string, cb: (msg: ConnectorsChangedMsg) => void): Promise<() => void> {
  return addSub(connectorsChannel(userId), cb as Cb)
}

// Per-USER device key log invalidation: an entry was appended to the account's log (lib/deviceKeyLog.ts).
// Every device re-reads from its own head, so the message only needs the new head to decide whether to.
export interface DeviceKeysChangedMsg { seq: number; hash: string }

const deviceKeysChannel = (userId: string): string => `devkeys:${userId}`

export function publishDeviceKeysChanged(userId: string, msg: DeviceKeysChangedMsg): Promise<number> {
  return safePublish(deviceKeysChannel(userId), JSON.stringify(msg))
}

export function subscribeDeviceKeysChanged(userId: string, cb: (msg: DeviceKeysChangedMsg) => void): Promise<() => void> {
  return addSub(deviceKeysChannel(userId), cb as Cb)
}

export interface DeviceE2eePairMsg {
  kind: 'pending' | 'cleared'
  machineId: string
  machineName?: string | null
  label?: string
  pairId: string
  expiresAt?: number
  computerFingerprint?: string | null
  result?: 'paired' | 'failed' | 'cancelled'
}

export function publishDeviceE2eePair(userId: string, msg: DeviceE2eePairMsg): Promise<number> {
  return safePublish(deviceE2eePairChannel(userId), JSON.stringify(msg))
}

export function subscribeDeviceE2eePair(userId: string, cb: (msg: DeviceE2eePairMsg) => void): Promise<() => void> {
  return addSub(deviceE2eePairChannel(userId), cb as Cb)
}

// ── per-device control channel (backend → the one connected device socket, any worker) ────────────
// Unlike pushDeviceRevoked (rides up:{machineId}, reaches only a hub-ATTACHED commander conn — i.e. a
// device that has selected a machine), this reaches the device-ws relay itself, so a device parked on
// the machine PICKER is covered too.
const deviceControlChannel = (deviceId: string): string => `devctl:${deviceId}`

export interface DeviceControlMsg { action: 'revoked' | 'superseded'; by?: string }

export function publishDeviceControl(deviceId: string, msg: DeviceControlMsg): Promise<number> {
  return safePublish(deviceControlChannel(deviceId), JSON.stringify(msg))
}

export function subscribeDeviceControl(deviceId: string, cb: (msg: DeviceControlMsg) => void): Promise<() => void> {
  return addSub(deviceControlChannel(deviceId), cb as Cb)
}

// ── instance-affinity for the data-plane mesh (Phase 2) ────────────────────────────────────────────
// machine:{machineId}:appinst → the backend INSTANCE id holding that agent's app-pool manager socket.
// inst:{instanceId}:mesh   → that instance's internal mesh endpoint (host:port). Both TTL-refreshed.
const appInstKey = (machineId: string): string => `machine:${machineId}:appinst`
const meshKey = (instanceId: string): string => `inst:${instanceId}:mesh`

export async function setAppInstance(machineId: string, instanceId: string, ttlSec = 30): Promise<void> {
  try { await pub.set(appInstKey(machineId), instanceId, 'EX', ttlSec) } catch (err) { logger.error('[bus] setAppInstance failed', err, { machineId }) }
}
export async function getAppInstance(machineId: string): Promise<string | null> {
  try { return await pub.get(appInstKey(machineId)) } catch (err) { logger.error('[bus] getAppInstance failed', err, { machineId }); return null }
}
export async function clearAppInstance(machineId: string): Promise<void> {
  try { await pub.del(appInstKey(machineId)) } catch (err) { logger.error('[bus] clearAppInstance failed', err, { machineId }) }
}
export async function setMeshEndpoint(instanceId: string, endpoint: string, ttlSec = 30): Promise<void> {
  try { await pub.set(meshKey(instanceId), endpoint, 'EX', ttlSec) } catch (err) { logger.error('[bus] setMeshEndpoint failed', err, { instanceId }) }
}
export async function getMeshEndpoint(instanceId: string): Promise<string | null> {
  try { return await pub.get(meshKey(instanceId)) } catch (err) { logger.error('[bus] getMeshEndpoint failed', err, { instanceId }); return null }
}

// ── global per-agent client-count registry ─────────────────────────────────────────────────────────
// Drives the node's `__clients` aggregate lifecycle. `registry.clientCounts` is PER-PROCESS, but the
// node needs the CROSS-INSTANCE total (web on B1 + device on B2 must both count). We keep a HASH per
// agent, field = backend INSTANCE_ID → "ui,commander". Each field carries a per-field TTL (HEXPIRE,
// Redis ≥7.4) so a CRASHED instance's contribution ages out on its own — else the node would keep a
// commander/web aggregate warm for a dead client-holder. Live instances refresh on the hub heartbeat
// (25s < 45s TTL). Only B_m reads the sum and emits the frame (see hub.recomputeAndSendClients).
const clientsKey = (machineId: string): string => `machine:${machineId}:clients`
const commanderJoinGenerationKey = (machineId: string): string => `machine:${machineId}:commander-join-generation`
const CLIENT_COUNT_TTL_SEC = 45

/** Write THIS instance's local {ui,commander,commanderActive} for an agent (HDEL when zero), with a fresh
 *  per-field TTL. Field format is `ui,commander,commanderActive`; the trailing field is optional so an old
 *  instance's `ui,commander` still parses (missing → 0). */
export async function setAgentClientCount(machineId: string, instanceId: string, ui: number, commander: number, commanderActive = 0): Promise<void> {
  const key = clientsKey(machineId)
  try {
    if (ui === 0 && commander === 0) { await pub.hdel(key, instanceId); return }
    await pub.hset(key, instanceId, `${ui},${commander},${commanderActive}`)
  } catch (err) {
    logger.error('[bus] setAgentClientCount failed', err, { machineId, instanceId })
    return
  }
  // Per-field expiry (Redis 7.4+): FIELDS 1 <field>. Refreshed each heartbeat; a dead instance's field
  // simply expires. `pub.call` avoids depending on ioredis' typed hexpire signature. On Redis < 7.4
  // (HEXPIRE unknown) fall back to a whole-key TTL — coarser (any live instance's heartbeat keeps the
  // whole key warm), but enough that a crashed sole instance still ages out. The count was already
  // written above, so a TTL failure must NOT surface as a "client count failed" error.
  try {
    await pub.call('HEXPIRE', key, String(CLIENT_COUNT_TTL_SEC), 'FIELDS', '1', instanceId)
  } catch {
    try { await pub.expire(key, CLIENT_COUNT_TTL_SEC) } catch { /* best-effort */ }
  }
}

/** Heartbeat variant: every local agent's counts in ONE pipeline instead of 2 round trips per agent.
 *  Same field format and per-field TTL as setAgentClientCount; HEXPIRE failures fall back to a key TTL. */
export async function setAgentClientCountsBatch(
  instanceId: string,
  rows: Array<{ machineId: string; ui: number; commander: number; commanderActive: number }>,
): Promise<void> {
  if (rows.length === 0) return
  const p = pub.pipeline()
  // Remember which pipeline result index each HEXPIRE lands at, so the fallback only re-expires the keys
  // whose HEXPIRE actually failed (rather than every key on any single failure).
  const hexpireByKey: Array<{ key: string; index: number }> = []
  let cmdIndex = 0
  for (const r of rows) {
    const key = clientsKey(r.machineId)
    if (r.ui === 0 && r.commander === 0) { p.hdel(key, instanceId); cmdIndex += 1; continue }
    p.hset(key, instanceId, `${r.ui},${r.commander},${r.commanderActive}`)
    p.call('HEXPIRE', key, String(CLIENT_COUNT_TTL_SEC), 'FIELDS', '1', instanceId)
    hexpireByKey.push({ key, index: cmdIndex + 1 }) // hset is cmdIndex, HEXPIRE is the next command
    cmdIndex += 2
  }
  let results: Array<[Error | null, unknown]> | null
  try {
    results = await p.exec()
  } catch (err) {
    logger.error('[bus] setAgentClientCountsBatch failed', err, { count: rows.length })
    return
  }
  // A HEXPIRE error (Redis < 7.4) → coarser whole-key TTL, exactly like the single-row path. Only the
  // keys whose own HEXPIRE errored need it; a null result set (shouldn't happen post-exec) falls back for all.
  const failedKeys = results
    ? hexpireByKey.filter(({ index }) => results![index]?.[0]).map(({ key }) => key)
    : hexpireByKey.map(({ key }) => key)
  if (failedKeys.length > 0) {
    const fb = pub.pipeline()
    for (const key of failedKeys) fb.expire(key, CLIENT_COUNT_TTL_SEC)
    try { await fb.exec() } catch { /* best-effort */ }
  }
}

function sumClientFields(h: Record<string, string>): { ui: number; commander: number; commanderActive: number } {
  let ui = 0
  let commander = 0
  let commanderActive = 0
  for (const v of Object.values(h)) {
    const [u, c, a] = String(v).split(',')
    ui += parseInt(u, 10) || 0
    commander += parseInt(c, 10) || 0
    commanderActive += parseInt(a, 10) || 0
  }
  return { ui, commander, commanderActive }
}

/** Sum of every live instance's counts for an agent (expired fields already dropped Redis-side). */
export async function getAgentClientTotals(machineId: string): Promise<{ ui: number; commander: number; commanderActive: number }> {
  try {
    return sumClientFields(await pub.hgetall(clientsKey(machineId)))
  } catch (err) {
    logger.error('[bus] getAgentClientTotals failed', err, { machineId })
    return { ui: 0, commander: 0, commanderActive: 0 }
  }
}

/** Totals + commander join generation in one round trip (the `__clients` recompute reads both). */
export async function getAgentClientState(machineId: string): Promise<{
  totals: { ui: number; commander: number; commanderActive: number }
  commanderJoinGeneration: number | undefined
  /** The counts could not be read: the zeros stand for "unknown", never for "nobody". */
  failed?: true
}> {
  try {
    const res = await pub.pipeline().hgetall(clientsKey(machineId)).get(commanderJoinGenerationKey(machineId)).exec()
    const [hErr, h] = res?.[0] ?? [null, {}]
    const [gErr, g] = res?.[1] ?? [null, null]
    if (hErr) throw hErr
    if (gErr) throw gErr
    const generation = g == null ? undefined : Number(g)
    return {
      totals: sumClientFields((h ?? {}) as Record<string, string>),
      commanderJoinGeneration: generation != null && Number.isSafeInteger(generation) && generation >= 0 ? generation : undefined,
    }
  } catch (err) {
    logger.error('[bus] getAgentClientState failed', err, { machineId })
    return { totals: { ui: 0, commander: 0, commanderActive: 0 }, commanderJoinGeneration: undefined, failed: true }
  }
}

/** Monotonic machine-wide generation. Unlike the aggregate count, this changes for EVERY commander attach,
 * including a leave/rejoin that is coalesced to the same total before the node sees a count snapshot. */
export async function bumpCommanderJoinGeneration(machineId: string): Promise<number | undefined> {
  try {
    return await pub.incr(commanderJoinGenerationKey(machineId))
  } catch (err) {
    logger.error('[bus] bumpCommanderJoinGeneration failed', err, { machineId })
    return undefined
  }
}

export async function getCommanderJoinGeneration(machineId: string): Promise<number | undefined> {
  try {
    const raw = await pub.get(commanderJoinGenerationKey(machineId))
    if (raw == null) return undefined
    const generation = Number(raw)
    return Number.isSafeInteger(generation) && generation >= 0 ? generation : undefined
  } catch (err) {
    logger.error('[bus] getCommanderJoinGeneration failed', err, { machineId })
    return undefined
  }
}

// ── validated SSO tokens (so N processes ask the profile API once, not N times) ────────────────────
//
// Not try/caught like the presence keys above: the cache treats a throw as a miss, and swallowing it
// here would also swallow the difference between "absent" and "Redis is down" for anyone reading logs.
// The key is a digest of the token — see `ssoProfileCache.ts` — and the value holds no credential.

/**
 * A fixed-window counter shared by every process and pod: the count after this one. The window is in the
 * key, so the key's expiry only cleans up. ⌘B's Jev caps (routes/jevRoute.ts) count here, because a
 * process-local count multiplies by workers × pods and resets on every deploy.
 */
export async function redisCount(key: string, ttlMs: number): Promise<number> {
  const results = await pub.multi().set(key, '0', 'PX', Math.max(1, Math.floor(ttlMs)), 'NX').incr(key).exec()
  const counted = results?.[1]
  if (!counted || counted[0]) throw counted?.[0] ?? new Error('redis count failed')
  return Number(counted[1])
}

export const redisSsoProfileStore = {
  get: (key: string): Promise<string | null> => pub.get(key),
  async set(key: string, value: string, ttlMs: number): Promise<void> {
    const px = Math.floor(ttlMs)
    if (px > 0) await pub.set(key, value, 'PX', px)
  },
}
