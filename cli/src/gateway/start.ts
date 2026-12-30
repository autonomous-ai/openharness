import { VERSION, IS_RELEASE_BUILD } from '../version.js'
import { gatewayResourceSample } from './productHealth.js'
import { nodeStatus } from '../lib/nodeStatus.js'
/**
 * The gateway, started: everything that holds this machine's keys or speaks for them, built in one place
 * so that it runs the same in the core's process (`HARNESSD_SERVICES=none`, or a master that does not run
 * it) and in its own (gateway/gatewayProcess.ts). It is what `runForeground` wired by hand before the relay
 * left the core (docs/design/2026-10-06-core-boundary-next.md, step 10, R2), moved as it was:
 *
 *   - the relay (gateway/gateway.ts): the backend link, the E2EE manager and its sessions, P2P;
 *   - the windows' own sessions to the owner's other machines (lib/remoteRelay.ts `RemoteRelayPool`);
 *   - the trust group (lib/e2ee/groupSyncer.ts) and the account's device key log (deviceLogSyncer.ts);
 *   - the Wi-Fi device's direct links (lib/autonomous-device/direct.ts), which carry its E2EE sessions, and its
 *     routes of the door about them (`harness autonomous-device discover`, `pair`, `list`, `status`, `revoke`);
 *   - the daemon's own commands about the keys (`harness pair`, `unpair`, `group`, `devices`, …).
 *
 * The core gives it what it cannot hold itself: its events (`GatewayEvents`) and a few facts that it says again
 * whenever they change (`GatewayOps.account`, `reachable`, …). The account's tokens are its own to renew
 * (lib/authRefresh.ts): it is the one part of the daemon that meets the backend, and the core asks it for a token
 * (`GatewayOps.accessToken`), so the core calls no other host (the core audit of 2026-11-12, decision 4).
 */
import { hostname } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { createAccountUsage } from './accountUsage.js'
import { createProductUsage } from './productUsage.js'
import { DIAL_USAGE_FILE } from '../lib/dialUsageContract.js'
import { env } from '../config/env.js'
import type { GatewayAccount, GatewayEvents, GatewayOps, HttpAnswer, ServiceRequests, WindowRelay } from '../core/api.js'
import { AutonomousDeviceDirect } from '../lib/autonomous-device/direct.js'
import { deviceRefusal, deviceRoutes } from '../lib/autonomous-device/localHttp.js'
import { startDevicePart } from '../lib/autonomous-device/parts.js'
import { AuthSessionManager } from '../lib/authRefresh.js'
import { backendHttpBase } from '../lib/backendHttpBase.js'
import { thisDeviceLabel } from '../lib/daemonState.js'
import { switchAccountTrust } from '../lib/e2ee/accountTrust.js'
import { b64d, b64e, fingerprint, type Identity } from '../lib/e2ee/core.js'
import { DeviceLogStore } from '../lib/e2ee/deviceLogStore.js'
import type { DevLogMember } from '../lib/e2ee/deviceLog.js'
import {
  DeviceLogSyncer, type DeviceKeysSeen, type DeviceLogFetched, type DeviceLogTrustOutcome, type DeviceRemovalNotice,
} from '../lib/e2ee/deviceLogSyncer.js'
import { GroupSyncer, relayRequester, SELF_STAMP } from '../lib/e2ee/groupSyncer.js'
import { MachinePeerStore } from '../lib/e2ee/machinePeers.js'
import { applySharedTrust, isSharedKey } from './sharedTrust.js'
import { OwnKeysStore } from '../lib/e2ee/ownKeys.js'
import { E2eeStore, linkedByPerson, putIdentityAside } from '../lib/e2ee/store.js'
import { TrustGroupStore, type GroupMember } from '../lib/e2ee/trustGroup.js'
import { codeOrLength, errorKind } from '../lib/log.js'
import { RemoteRelayPool } from '../lib/remoteRelay.js'
import { HarnessShareRelay, type SharedMachineReference } from '../sharing/relay.js'
import { RelayGateway } from './gateway.js'
import { LaneSessions } from './lane.js'
import { observerKey } from './observerKey.js'
import { TabSessions } from './tabKey.js'
import { TabRelaySockets } from './tabRelay.js'
import { openVault, sealVault } from '../lib/e2ee/connectorVault.js'
import { shareWindows } from './share.js'
import { createAccountHttp } from './accountHttp.js'
import { accountRoutes, gatewayHttp } from './accountRoutes.js'
import { keyRoutes, type KeyOps } from './keyRoutes.js'

/** What the gateway needs of the core, in whichever process it runs. */
export interface GatewayHost {
  events: GatewayEvents
  /** The id this daemon serves under: the account's machine id signed in, the computer's own signed out. */
  machineId: string
  computerId: string
  autonomousEnv: string
  /** Signed in when the core started: the trust group syncs, and the device key log registers this machine. */
  signedIn: boolean
  /** Who renews the account's tokens: its process's one manager (gateway/gatewayProcess.ts), so a renewal in flight is
   *  shared by every start; absent, one of its own, when the gateway runs in the core's process. */
  tokens?: Pick<AuthSessionManager, 'accessToken'>
  /** Local identity for the guest list; the core reports these facts without doing network work. */
  machineName: string
  hostname: string
  machines?(state: import('../core/api.js').GatewayMachines): void
  /** The account's sign-in as it stood when the core started; `GatewayOps.account` says it again. */
  account: GatewayAccount
  /** Whether the Wi-Fi device's service serves, its process asked for and waited for a while (core/wifi.ts `serving`):
   *  its direct links run only while it does. Absent: nothing to wait for. */
  wifiServing?(): Promise<boolean>
  /** Build the gateway afresh: this computer's key was replaced, and what runs holds the one it had. Absent in the core's
   *  process: the daemon's next start does it. */
  startAgain?(): void
}

export interface StartedGateway {
  port: RelayGateway
  ops: GatewayOps
  windowRelay: Required<WindowRelay>
  /** Its routes of the door (core/api.ts `SERVICE_HTTP_ROUTES`): the Wi-Fi device's and the account's, as the core hands
   *  them on. */
  requests: ServiceRequests
  stop(): Promise<void>
}

/** A key is looked up in the device key log at most this often for a hello: a client that retries its
 *  hello every few seconds, or a relay replaying one, reads the log once, not each time. */
const UNKNOWN_HELLO_EVERY_MS = 10_000

/** How long a read of the log waits for the acknowledgements ("It's mine" said on another device): it is
 *  part of every read while a key is new here, and a hello from a key not paired here waits on a read
 *  (`trustFromLog`), so a backend slow to answer them must not hold that up for long. */
const ACK_READ_TIMEOUT_MS = 5_000
/** How long "It's mine" waits for the backend to keep it; the person's own dismissal is already saved. */
const ACK_POST_TIMEOUT_MS = 10_000

/** What `trustFromLog` found, as the log line says it. */
const TRUST_OUTCOME: Record<DeviceLogTrustOutcome, string> = {
  trusted: 'trusted: it is on the account\'s device list',
  self: 'not trusted: it is this machine\'s own key',
  absent: 'not on the account\'s device list',
  suspended: 'not trusted: suspended on the device list until it is reviewed (harness devices)',
  blocked: 'not trusted: blocked, it was unpaired here',
  tombstoned: 'not trusted: removed from this machine\'s trust group',
  otherKey: 'not trusted: this machine has another key here, only a link changes it (harness link connect)',
  noRoom: 'not trusted: this machine\'s trust group is full, or cannot be read',
  frozen: 'not trusted: the device log is frozen here until it is reviewed (harness devices)',
  unavailable: 'not trusted: the device log could not be read',
}

/**
 * The gateway's `onUnknownHello`: a hello from a key not paired here re-reads the account's device key log,
 * which trusts the key if it is on it. A web viewer that signs in before this machine does is added to the
 * log before this machine joins it; its hello was denied as unpaired until the next scheduled read, and
 * the person saw "Link required" for up to ten minutes with nothing in the log to say why.
 */
export function unknownHelloReader(
  devlog: Pick<DeviceLogSyncer, 'trustFromLog'>, log: (line: string) => void, now: () => number = Date.now,
): (identityPub: string) => Promise<void> {
  // A hello said again while its key's read is still on its way waits for that read rather than being
  // denied at once: the browser dials again a second after a denial, and the read that trusts it may
  // well take longer than that.
  const lastRead = new Map<string, { at: number; read: Promise<void> }>()
  return (identityPub) => {
    const at = now()
    for (const [pub, r] of lastRead) if (at - r.at >= UNKNOWN_HELLO_EVERY_MS) lastRead.delete(pub)
    const earlier = lastRead.get(identityPub)
    if (earlier) return earlier.read
    const who = fingerprint(b64d(identityPub))
    log(`[e2ee] hello from ${who} is not paired here — re-reading the device log`)
    const read = devlog.trustFromLog(identityPub).then((outcome) => { log(`[e2ee] ${who}: ${TRUST_OUTCOME[outcome]}`) })
    lastRead.set(identityPub, { at, read })
    return read
  }
}

/**
 * The gateway's `onUnpaired`: the trust group keeps the key out here, and the account's device key log takes it out
 * too, whatever the group's side throws (a block list that cannot be written): left in the log, its next read would
 * trust the key again. The throw goes on to the manager, which says it.
 */
export function unpairedHandler(
  group: Pick<GroupSyncer, 'unpaired'>, devlog: () => Pick<DeviceLogSyncer, 'remove'> | null,
): (identityPub: string) => void {
  return (identityPub) => {
    try {
      group.unpaired(identityPub)
    } finally {
      void devlog()?.remove(identityPub)
    }
  }
}

/** The device key log's `switchAccount`: the trust files of the account left are put away, and the next one's come. */
export function accountTrustSwitcher(
  { e2ee, syncer, relayPool }: {
    e2ee: Pick<RelayGateway['e2ee'], 'finishUnpairing' | 'reloadPaired'>
    syncer: Pick<GroupSyncer, 'settleBlocks' | 'reset'>
    relayPool: Pick<RemoteRelayPool, 'close'>
  },
  move: typeof switchAccountTrust = switchAccountTrust,
): (from: string, to: string) => void {
  return (from, to) => {
    // What waits for the disk is the account's being left: into its files, before they are put away.
    e2ee.finishUnpairing()
    syncer.settleBlocks()
    // Run once, whatever it throws: the log goes on to the new account either way, and its devices
    // come back from that log. Run again, a half-done switch would put away what it already restored.
    try {
      move(from, to)
    } catch (err) {
      console.log(`[devlog] could not swap the trust stores to the new account: ${errorKind(err)}`)
    }
    e2ee.reloadPaired()
    // Sessions to the old account's machines, and who the group last synced with, are that account's.
    relayPool.close()
    syncer.reset()
  }
}

/**
 * The account's connections, sealed for its machines and opened from them (lib/e2ee/connectorVault.ts): every one that is in
 * by the verified log, this one included (deviceLogSyncer `sealsFor`).
 *
 * An envelope is given up (`stranded`: the connectors service writes its own over it) only by a list read to its end after
 * the envelope came. The caller does not wait for that read: it is answered null, and `tell` has it ask again.
 */
export function accountVault(
  devlog: Pick<DeviceLogSyncer, 'list' | 'hasList' | 'readToHead' | 'sealsFor'>, me: () => Identity, tell: () => void,
  log: (line: string) => void = console.log,
): GatewayOps['connectorVault'] {
  let reading = false, waiting = false
  /** The envelope the list was read for, by its hash. */
  let readFor: string | null = null
  const readList = (envelope: string | null): void => {
    if (reading) return
    reading = true
    void devlog.readToHead().catch(() => false).then((whole) => {
      reading = false
      if (!whole) return
      readFor = envelope
      waiting = false
      tell()
    })
  }
  return {
    seal: async (plaintext) => {
      if (devlog.list().frozen) throw new Error('the device key log is frozen: review your devices first')
      if (!devlog.hasList()) readList(null)
      return { ...sealVault(plaintext, me(), devlog.sealsFor()) }
    },
    open: async (envelope) => {
      const identity = me()
      const machines = devlog.sealsFor()
      const { sender, keys = {} } = (envelope ?? {}) as { sender?: unknown; keys?: Record<string, unknown> }
      const sealedFor = new Set(Object.keys(keys))
      const plaintext = openVault(envelope, identity, new Set([...machines, b64e(identity.pub)]))
      const listed = devlog.hasList()
      // This computer's own before it has the list: one sealed for others too would be written over for this one alone.
      if (plaintext !== null && (listed || sealedFor.size === 1)) {
        if (!listed) readList(null)
        return { plaintext, complete: machines.every((pub) => sealedFor.has(pub)) }
      }
      // Signed by a key the log no longer holds, or sealed for none of the account's machines: no machine
      // of the account will ever open it (one signed in again has a new key), so it is waited on by
      // none. Said so, the connectors service writes its own connections over it. Not a way in for the
      // backend: it could already drop the envelope, and what is written is sealed for the log's machines.
      // A key still in the log, even one that is new or waits for its link, may come in and open it: waited on.
      // So is one removed here that the log still has: it alone may hold what it kept there.
      const inLog = new Set(devlog.list().members.filter((m) => m.kind === 'machine').map((m) => m.pub))
      if (listed && typeof sender === 'string' && inLog.has(sender) && [...sealedFor].some((pub) => inLog.has(pub))) return null
      const one = createHash('sha256').update(JSON.stringify(envelope)).digest('hex')
      if (listed && readFor === one) return { stranded: true as const }
      if (!waiting) log('[connectors] the account\'s saved connections wait until its device list was read')
      waiting = true
      readList(one)
      return null
    },
  }
}

/** `POST /api/devices/dismiss`. `shared`: an "It's mine" (`confirm`) reached the backend for the account's other devices. One
 *  device named that waits for its link is not marked, and the answer says so; one the word took out of suspension may
 *  wait from then on (`waits`). An "It's mine" that found no room for its device is refused too. */
export async function markDevicesSeen(devlog: Pick<DeviceLogSyncer, 'dismiss' | 'waits' | 'stillOut'>, body: Parameters<KeyOps['devicesDismiss']>[0]): Promise<HttpAnswer> {
  const one = body.pub ?? (body.pubs?.length === 1 ? body.pubs[0] : undefined)
  const waits = (): boolean => one !== undefined && devlog.waits(one)
  const waited = waits()
  const shared = await devlog.dismiss(body)
  if (waited) return { status: 409, body: { error: 'WAITS_FOR_LINK' } }
  if (body.confirm && one !== undefined && devlog.stillOut(one)) return { status: 409, body: { error: 'NO_ROOM' } }
  return { status: 200, body: { ok: true, ...(body.confirm ? { shared } : {}), ...(waits() ? { waits: true } : {}) } }
}

/**
 * The device key log's `postAck`: the backend keeps "It's mine". A refusal names the backend's code; anything else
 * there is the backend's own text, logged by its length.
 */
export async function postDeviceAck(http: Pick<ReturnType<typeof createAccountHttp>, 'backend'>, ack: unknown): Promise<boolean> {
  const r = await http.backend('POST', '/api/device-keys/acks', { ack }, ACK_POST_TIMEOUT_MS)
  if (r.status !== 200 && r.status !== 404) console.log(`[devlog] the backend did not keep "It's mine" (${r.status}: ${codeOrLength((r.body.error as { code?: unknown } | undefined)?.code)})`)
  return r.status === 200
}

/**
 * The device key log's `announce`. A device's label is what a person named it, and Export logs sends the log off the
 * machine: the line says its kind and fingerprint, and only the windows get the label.
 */
export function announceNewDevice(events: Pick<GatewayEvents, 'toWindows'>, m: DevLogMember): void {
  const fp = fingerprint(b64d(m.pub))
  console.log(`[devlog] NEW DEVICE on this account: ${fp} (${m.kind}) — not yours? harness devices remove ${fp}`)
  events.toWindows({ type: 'device_key_added', payload: { pub: m.pub, label: m.label, kind: m.kind, machineId: m.machineId, at: m.addedAt, fingerprint: fp } })
}

/** The device key log's `removed`: as `announceNewDevice`, the line names both devices by their fingerprints. */
export function reportRemovedDevice(events: Pick<GatewayEvents, 'toWindows'>, n: DeviceRemovalNotice): void {
  if (n.selfRemoved) console.log(`[devlog] ${n.fingerprint} (${n.kind}) signed out of this account`)
  else if (n.signerPending) console.log(`[devlog] ⚠ ${n.fingerprint} (${n.kind}) was removed by a NEW device you have not looked at: ${n.signerFingerprint} — not yours? harness devices remove ${n.signerFingerprint}`)
  else if (n.toldBy?.flagged) console.log(`[devlog] ⚠ ${n.fingerprint} (${n.kind}) was removed from this account by ${n.signerFingerprint}, told by ${n.toldBy.label ? 'a NEW' : 'an unknown'} device${n.toldBy.fingerprint && `: ${n.toldBy.fingerprint}`}${n.toldBy.label && n.toldBy.pub !== n.pub ? ` — not yours? harness devices remove ${n.toldBy.fingerprint}` : ''}`)
  else console.log(`[devlog] ${n.fingerprint} (${n.kind}) was removed from this account by ${n.signerFingerprint}${n.toldBy ? `, told by ${n.toldBy.fingerprint}` : ''}`)
  events.toWindows({ type: 'device_key_removed', payload: { ...n } })
}

/** A removal the trust group carried in — typically `harness group remove` on a machine that predates the log — goes into
 *  the log as well, signed by this machine, so a device that only reads the log stops trusting that key too: whoever told
 *  it, and naming who did. One told by another device may be older than a link this machine has not heard of, as it was off
 *  meanwhile: the other computers are asked first, as before each later try. A key the log no longer has is left alone. */
export function signDropped(devlog: Pick<DeviceLogSyncer, 'list' | 'remove'>, group: Pick<GroupSyncer, 'syncAll' | 'tombstoned' | 'toldAgain' | 'isBlocked'>): (pub: string, teller?: string) => void {
  return (pub, teller) => {
    if (!devlog.list().members.some((m) => m.pub === pub && !m.self)) return
    if (teller === undefined) { void devlog.remove(pub); return }
    void group.syncAll(true).catch(() => { /* nobody to ask */ }).then(() => {
      if ((group.tombstoned(pub) || group.isBlocked(pub)) && !group.toldAgain().has(pub)) return devlog.remove(pub, teller)
    }).catch(() => { /* its files cannot be read: kept here, and asked at the next check */ })
  }
}

/** Pairing errors as `harness pair` maps them to HTTP. */
const PAIR_STATUS: Record<string, number> = {
  NO_INTENT: 409, EXPIRED: 409, CODE_MISMATCH: 403, BACKEND_DOWN: 503,
  RATE_LIMITED: 429, BUSY: 409, TIMEOUT: 504,
}

export function startGateway(given: GatewayHost): StartedGateway {
  const host = { ...given, tokens: given.tokens ?? new AuthSessionManager(backendHttpBase()) }
  let account = host.account
  let reachable: Set<string> | null = null
  const accountHttp = createAccountHttp({
    tokens: host.tokens, account: () => account,
    computer: { id: host.computerId, name: host.machineName, hostname: host.hostname }, environment: host.autonomousEnv,
    changed: host.machines,
    reachable: (ids) => { reachable = ids ? new Set(ids) : null },
    // Called on a list read, never while this is built: the pool below exists by then.
    offline: (ids) => { relayPool.listed(ids) },
    // A machine marked gone (deleted, remoteRelay.ts) that the list names again is back: pin it again from the roster now.
    listed: (machineIds) => { if (relayPeers.restore(machineIds)) groupSyncer?.resume() },
    log: (line) => console.log(`[gateway] ${line}`),
  })
  const gateway = new RelayGateway({
    machineId: host.machineId, auth: host.tokens, computerId: host.computerId, autonomousEnv: host.autonomousEnv, core: host.events,
    // `shareRelay` is made below; the gateway calls this only on a backend frame, after start has returned.
    sharesChanged: () => shareRelay.invalidate(),
  })
  const system = process.platform === 'darwin' ? 'macos' : process.platform === 'linux' ? 'linux' : process.platform === 'win32' ? 'windows' : 'other'
  // Signed out too, for the days an account left here: with no collector nothing drives its sends.
  const byAccount = createAccountUsage({
    dataDir: env.ADAPTER_DATA_DIR, machineId: host.machineId, system,
    request: (method, path, body) => accountHttp.backend(method, path, body, 5_000),
    failed: () => usage?.accountSendFailed(), choiceStale: () => { void usage?.choiceChanged() },
    log: (line) => console.log(`[gateway] ${line}`),
  })
  const tidyTimer = setInterval(() => { void byAccount.tidy() }, 3_600_000)
  tidyTimer.unref()
  // Account separation is local only. Neither this filename nor the machine identity is uploaded.
  const usage = host.signedIn ? createProductUsage({
    file: join(env.ADAPTER_DATA_DIR, 'product-usage', createHash('sha256').update(host.autonomousEnv + ':' + host.machineId).digest('hex') + '.json'),
    request: (method, path, body) => accountHttp.backend(method, path, body, 5_000),
    context: { surface: 'cli', release: VERSION, platform: system, channel: host.autonomousEnv === 'prod' && IS_RELEASE_BUILD ? 'production' : 'development' },
    sample: gatewayResourceSample(),
    // The gateway runs on the daemon's Node, as every service of the master does.
    node: () => nodeStatus(),
    // The devices count the dial's day into their own file in the same data folder (their core.dataDir is the core's):
    // read here, so no dial count goes through the core.
    dialFile: join(env.ADAPTER_DATA_DIR, DIAL_USAGE_FILE),
    account: byAccount,
  }) : null
  // The choice is read at once, so collection starts with the gateway; its first report waits for its first
  // tick, a random 10 to 60 seconds on (gateway/productUsage.ts), rather than the second a release started it.
  if (usage) { gateway.productUsage = usage; void usage.sync(false) }

  /** The identity this machine was removed under is never used again: the next start mints a new one. */
  const spendIdentity = (): void => { putIdentityAside(b64e(relayIdentityStore.getIdentity().pub)) }
  // Same on-disk identity `harness remote-password set`/`link connect` use (E2eeStore.init() is
  // idempotent per file, so a separate in-memory instance here just reads the one this machine
  // already has).
  const relayIdentityStore = new E2eeStore()
  relayIdentityStore.init()
  const relayPeers = new MachinePeerStore()
  // The fleet's lane's sessions, sealed with the same identity (gateway/lane.ts).
  const lane = new LaneSessions(() => relayIdentityStore.getIdentity())
  // Share's owner's welcomes, signed with the same identity (gateway/observerKey.ts).
  const ownerKey = observerKey(() => relayIdentityStore.getIdentity())
  // Shared tabs' rosters and their sessions to other accounts' machines, with the same identity (gateway/tabKey.ts).
  const tabKey = new TabSessions(() => relayIdentityStore.getIdentity(), () => host.machineId)
  // Their relay: a socket per shared tab, signed in as this machine, what it hears told to the core (gateway/tabRelay.ts).
  const tabRelay = new TabRelaySockets({
    base: env.BACKEND_WS_URL, environment: host.autonomousEnv, machineId: () => host.machineId,
    accessToken: (o) => host.tokens.accessToken(o), emit: (e) => host.events.tabFrame(e),
  })
  // The trust group and the device key log are built below; the pool's callbacks reach them through these.
  let groupSyncer: GroupSyncer | null = null
  let devLogSyncer: DeviceLogSyncer | null = null
  const relayPool = new RemoteRelayPool(
    host.tokens,
    env.BACKEND_WS_URL.replace(/\/$/, ''),
    relayIdentityStore.getIdentity(),
    relayPeers,
    {
      onSessionReady: (machineId) => groupSyncer?.sessionOpened(machineId),
      recheckList: (maxAgeMs) => accountHttp.recheck(maxAgeMs),
      // A machine the account's device key log names under this very key will trust us as soon as it
      // reads the log: keep its pin through a few denials, and nudge it (and us) to read.
      expectsTrust: (machineId, pub) => {
        // A machine shared with this account trusts it once its own daemon has read who it is shared
        // with (gateway/sharedTrust.ts): its pin stays until sharing takes it back.
        if (relayPeers.get(machineId)?.shared && relayPeers.get(machineId)?.pub === pub) return true
        const m = devLogSyncer?.list().members.find((x) => x.pub === pub)
        const expected = !!m && m.kind === 'machine' && m.machineId === machineId && !devLogSyncer?.suspendedKeys().includes(pub)
        if (expected) void devLogSyncer?.refresh()
        return expected
      },
      unlinkedWhy: (machineId) => devLogSyncer?.unlinkedWhy(machineId) ?? null,
    },
  )
  // The Share relay: a window here watching a harness someone shared with this account, over its own
  // socket to the backend (`/api/observer-ws`), signed in with the account's token. It finds the share
  // among those the backend lists for this account first, a list kept a minute for this sign-in (sharing/relay.ts).
  const shareRelay = new HarnessShareRelay(host.tokens, env.BACKEND_WS_URL, host.autonomousEnv, async () => {
    const result = await accountHttp.backend('GET', '/api/harness-shares')
    if (result.status !== 200) throw new Error('Shared harnesses are temporarily unavailable.')
    return ((result.body as { data?: { machines?: SharedMachineReference[] } }).data?.machines ?? [])
  }, () => JSON.stringify([account.machineId, account.autonomousEnv ?? null, account.signIn?.epoch ?? null, account.signIn?.acct ?? null]))
  const windowRelay: Required<WindowRelay> = {
    acquire: (...args) => relayPool.acquire(...args),
    acquireIsolated: (...args) => relayPool.acquireIsolated(...args),
    invalidate: (machineId) => relayPool.invalidate(machineId),
    invalidateIsolated: (machineId) => relayPool.invalidateIsolated(machineId),
    acquireShare: shareWindows(shareRelay),
  }
  // The same windows for one of the account's own remote apps, the phone's (#5592): one Share relay, one list of shares.
  gateway.serveShareWindows(windowRelay.acquireShare)
  const ownKeys = new OwnKeysStore()
  /** This machine as its trust group knows it — see groupSyncer.ts's SELF_STAMP for the stamp. */
  const groupSelf = (): GroupMember => {
    const machineId = account.machineId
    return { pub: b64e(relayIdentityStore.getIdentity().pub), kind: 'machine', label: hostname(), at: SELF_STAMP, ...(machineId ? { machineId } : {}) }
  }
  /** A machine's key here went or changed. Once whoever changed it is done, so that a window hears what then holds. */
  const cutRelay = (machineId: string): void => queueMicrotask(() => relayPool.cut(machineId))
  // Every machine and phone linked to this one, directly or through another member, trusts every other:
  // rosters are swapped over any session that opens, and pushed on whenever they change.
  const syncer = new GroupSyncer({
    store: new TrustGroupStore(),
    peers: new MachinePeerStore(),
    self: groupSelf,
    trust: (peer, linkedAt) => gateway.trustPeer(peer, linkedAt),
    untrust: (pub) => { gateway.untrustPeer(pub) },
    paired: () => gateway.pairedPeers(),
    request: relayRequester(relayPool, () => host.autonomousEnv),
    dropSessions: cutRelay,
    dropKey: (pub) => queueMicrotask(() => relayPool.cutKey(pub)),
    suspended: () => new Set([...(devLogSyncer?.suspendedKeys() ?? []), ...ownKeys.former().map((k) => k.pub)]),
    named: () => devLogSyncer?.named() ?? null,
    listed: () => devLogSyncer?.listed() ?? null,
    // Only a list the backend answered says who is offline; otherwise try every member.
    reachable: () => reachable,
    shared: (pub) => isSharedKey(gateway.pairedPeers(), pub),
    ready: () => devLogSyncer?.current() ?? false,
    log: (line) => console.log(line),
  })
  groupSyncer = syncer
  gateway.groupSync = syncer
  gateway.onPeerLinked = (peer) => syncer.linked(peer)
  gateway.onLinkedByCode = (pub) => syncer.linkedByCode(pub)
  gateway.onUnpaired = unpairedHandler(syncer, () => devLogSyncer)
  // Started once this machine is signed in: at start, or on the first link-up after a sign-in that the
  // core told it of (`ops.account`).
  let groupStarted = false
  const startGroup = (): void => {
    if (groupStarted || !account.machineId) return
    groupStarted = true
    syncer.start()
  }
  // When each key last opened a session or read the log, from the backend, and since when that record
  // runs: the Devices list's "last active", and what `sweepStale` judges an unused app key by. null when
  // it could not be asked; `since` null from a backend that does not say.
  const deviceKeysSeen = async (): Promise<DeviceKeysSeen | null> => {
    const r = await accountHttp.backend('GET', '/api/device-keys/seen').catch(() => null)
    const data = r?.status === 200 ? r.body.data as { seen?: unknown; since?: unknown } | undefined : undefined
    if (!data?.seen || typeof data.seen !== 'object') return null
    return { seen: data.seen as Record<string, number>, since: Number.isSafeInteger(data.since) ? data.since as number : null }
  }
  const devlog = new DeviceLogSyncer({
    store: new DeviceLogStore(),
    identity: () => { const id = relayIdentityStore.getIdentity(); return { pub: b64e(id.pub), priv: id.priv } },
    self: () => ({ machineId: account.machineId, label: thisDeviceLabel() }),
    // Which sign-in by hand this machine is under (minted by `harness login`, never a backend answer —
    // the machine id is one): the device log can start over only when THIS changes.
    signIn: () => account.signIn,
    switchAccount: accountTrustSwitcher({ e2ee: gateway.e2ee, syncer, relayPool }),
    fetch: async (since) => {
      // `self`: this read counts as this machine's key being used (a backend from before it ignores it).
      const self = encodeURIComponent(b64e(relayIdentityStore.getIdentity().pub))
      const r = await accountHttp.backend('GET', `/api/device-keys?since=${since}&self=${self}`)
      const data = r.status === 200 ? r.body.data as Partial<DeviceLogFetched> | undefined : undefined
      const head = data?.head as { seq?: unknown; hash?: unknown } | undefined
      if (!data || typeof data.acct !== 'string' || !Array.isArray(data.entries) || typeof head?.seq !== 'number'
        || !Number.isSafeInteger(head.seq) || head.seq < 0 || typeof head.hash !== 'string') return null
      return { acct: data.acct, head: { seq: head.seq, hash: head.hash }, entries: data.entries }
    },
    // "It's mine", once for the account (deviceAck.ts): beside the log, over REST like its reads. Not over
    // this machine's socket like an append: an acknowledgement's authority is its signature by a key
    // active on the log, which every device checks itself, so the channel ties nothing to it.
    fetchAcks: async (since) => {
      // A short deadline: the read of the log that asked waits on it (ACK_READ_TIMEOUT_MS).
      const r = await accountHttp.backend('GET', `/api/device-keys/acks?since=${since}`, undefined, ACK_READ_TIMEOUT_MS)
      const acks = r.status === 200 ? (r.body.data as { acks?: unknown } | undefined)?.acks : undefined
      return Array.isArray(acks) ? acks : null
    },
    postAck: (ack) => postDeviceAck(accountHttp, ack),
    append: async (entry) => {
      const p = await gateway.appendDeviceLog(entry as unknown as Record<string, unknown>)
      if (!p) return null
      const head = p.head as { seq?: unknown; hash?: unknown } | undefined
      const parsedHead = typeof head?.seq === 'number' && typeof head.hash === 'string' ? { seq: head.seq, hash: head.hash } : undefined
      if (typeof p.error === 'string') return { error: p.error, ...(parsedHead ? { head: parsedHead } : {}) }
      return parsedHead ? { head: parsedHead } : null
    },
    adopt: (members) => syncer.adoptFromLog(members),
    drop: (pub, teller) => { syncer.remove(pub, teller) },
    // Snapshotted once, when this machine joins the log: what it already trusts then is never news.
    trustedNow: () => [...new Set([
      ...gateway.pairedPeers().map((p) => p.identityPub),
      ...relayPeers.list().map((p) => p.pub),
      ...syncer.roster().members.map((m) => m.pub),
    ])],
    tombstoned: (pub) => !!syncer.tombstoned(pub),
    toldAgain: () => syncer.toldAgain(),
    takeBack: (m) => syncer.takeBack(m),
    teller: (pub) => syncer.teller(pub),
    machineKeys: () => relayPeers.keys(linkedByPerson(gateway.pairedPeers())),
    letGo: (former) => syncer.letGo(former),
    askGroup: () => syncer.syncAll(true),
    blocked: (pub) => !!syncer.isBlocked(pub),
    ownKeys,
    replaceKey: (pub) => {
      if (!putIdentityAside(pub)) return false
      host.startAgain?.()
      return true
    },
    isTrusted: (pub) => gateway.pairedPeers().some((p) => p.identityPub === pub),
    announce: (m) => announceNewDevice(host.events, m),
    removed: (n) => reportRemovedDevice(host.events, n),
    conflict: (c) => {
      host.events.toWindows({ type: 'device_conflict', payload: { pub: c.pub, label: c.label, fingerprint: c.fingerprint, addedAt: c.addedAt, afterJoin: c.afterJoin } })
    },
    suspend: (pubs) => syncer.suspend(pubs),
    resume: () => syncer.resume(),
    signedOut: () => {
      // This machine's key was removed from the account: it is signed out, and comes back — after a
      // new `harness login` — with a NEW key, which every other device announces as a new device.
      console.log('[devlog] this machine was removed from the account\'s devices — signing out')
      spendIdentity()
      host.events.revoked()
    },
    seen: deviceKeysSeen,
    // The windows read their Devices list again, and the connectors service whom to seal for and whose envelope it opens.
    changed: () => host.events.notice({ type: 'device_keys_changed' }),
    log: (line) => console.log(line),
  })
  // Each register is also the offer of a sweep of unused app keys (at most one per 6 hours, on one
  // machine of the account: deviceLogSyncer `sweepStale`).
  const registerAndSweep = (): void => { void devlog.register().then(() => devlog.sweepStale()) }
  devLogSyncer = devlog
  syncer.devlog = devlog
  // Removed while online: the backend's `machine_revoked` arrives before this machine reads the log, and
  // stops it. The key is spent all the same, or the next `harness login` would come back under a banned
  // key and be signed out again.
  gateway.onDeviceRemoved = (pub) => {
    if (pub === b64e(relayIdentityStore.getIdentity().pub)) spendIdentity()
  }
  // A removal of another key under this machine id — the earlier install a reinstall waits behind — is
  // not this machine signed out: the log re-read that follows registers this key (deviceLogSyncer).
  gateway.isOwnDeviceKey = (pub) => pub === b64e(relayIdentityStore.getIdentity().pub)
  syncer.onDropped = signDropped(devlog, syncer)
  syncer.onToldAgain = () => devlog.showToldAgain()
  // Only now: which keys the device log holds back is known, and no member is trusted before that.
  if (host.signedIn) { groupStarted = true; syncer.start() }
  gateway.onDeviceKeysChanged = () => { void devlog.refresh() }
  // Every time the link comes up: a sign-in from before the log existed joins it with no one doing
  // anything, and one that joined already reads what it missed while offline and asks again for the
  // removals the backend did not take. Wired signed out too, and register() rather than refresh() on the timer: a daemon that was signed out when it started
  // never registered after `harness login` signed it in (register does nothing while signed out).
  gateway.onLinkUp = () => {
    startGroup()
    registerAndSweep()
  }
  const devlogTimer = setInterval(registerAndSweep, 10 * 60_000)
  devlogTimer.unref()
  // Signed out there is no account, and no device log of one, to find a key on.
  const readForHello = unknownHelloReader(devlog, (line) => console.log(line))
  gateway.onUnknownHello = (pub) => account.machineId ? readForHello(pub) : Promise.resolve()

  // The Wi-Fi device's direct links, which carry its E2EE sessions: only while its service runs in the
  // core, or a device it connected would be answered by nothing.
  let direct: AutonomousDeviceDirect | undefined
  gateway.onDirectDeviceRevoked = fp => direct?.revoked(fp)
  const startDirect = (): void => {
    if (direct) return
    direct = startDevicePart('Wi-Fi device link', () => new AutonomousDeviceDirect({
      machineId: host.machineId, label: hostname(),
      receive: (connId, frame, pairing) => gateway.receiveDirectDevice(connId, frame, pairing),
      attach: (connId, send) => gateway.attachDirectDevice(connId, send),
      detach: connId => gateway.detachDirectDevice(connId),
      pending: () => gateway.pendingPair(), pendingConnection: () => gateway.e2ee.pendingConnection(),
      authenticatedFingerprint: connId => { const pub = gateway.e2ee.sessionIdentity(connId); return pub ? fingerprint(b64d(pub)) : null },
      pairedFingerprint: connId => gateway.pairedDirectFingerprint(connId),
      pair: code => gateway.pair(code), paired: () => gateway.listPairs(),
    }, env.ADAPTER_DATA_DIR))
    direct?.start()
  }

  /** A trust-group member by machine id, list number, or fingerprint (full or unique prefix). */
  const findGroupMember = (selector: string): { ok: true; pub: string; label: string; fingerprint: string } | { ok: false; error: 'NOT_FOUND' | 'AMBIGUOUS' } => {
    const listed = new TrustGroupStore().list()
    // One that gave up its place on a full list is linked all the same (groupSyncer.ts).
    const members = [...listed, ...relayPeers.list().filter((p) => !p.shared && !listed.some((m) => m.pub === p.pub))]
    const norm = (v: string): string => v.toUpperCase().replace(/[·\s-]/g, '')
    const byIndex = /^\d+$/.test(selector) ? members[Number(selector) - 1] : undefined
    const byMachine = members.find((m) => m.machineId === selector)
    const hit = byMachine ?? byIndex ?? (() => {
      const matches = members.filter((m) => norm(m.fingerprint).startsWith(norm(selector)))
      return matches.length > 1 ? 'AMBIGUOUS' as const : matches[0]
    })()
    if (hit === 'AMBIGUOUS') return { ok: false, error: 'AMBIGUOUS' }
    if (!hit || !selector.trim()) return { ok: false, error: 'NOT_FOUND' }
    return { ok: true, pub: hit.pub, label: hit.label, fingerprint: hit.fingerprint }
  }
  const devicePairs = () => gateway.listPairs().filter((p) => p.role === 'device')
  /** The direct links, once the Wi-Fi device's service serves: a device they connected to a service that is not there
   *  would be answered by nothing. Waited for first, as the core asks for that service's process. */
  const directLink = async (): Promise<AutonomousDeviceDirect> => {
    if (!direct) await host.wifiServing?.().catch(() => false)
    if (!direct) throw deviceRefusal('UNAVAILABLE', 'The Wi-Fi device link is not running on this computer: its state could not be read. See the daemon\'s log.')
    return direct
  }
  /** A failure of the links or the pairings without a code of its own is said as an internal one, as it always was. */
  const coded = async <T>(run: () => T | Promise<T>): Promise<T> => {
    try { return await run() } catch (error) {
      throw typeof (error as { code?: unknown } | null)?.code === 'string' ? error : deviceRefusal('INTERNAL', error instanceof Error ? error.message : String(error))
    }
  }
  /** The keys' routes of the door (gateway/keyRoutes.ts): `harness pair`, `unpair`, `remote-password`, `link connect`'s
   *  mutual half, `group` and `devices`, and the window's Devices list. */
  const keyOps: KeyOps = {
    // `harness pair <code>` → run CPace toward the waiting browser; map the result to an HTTP outcome.
    pair: async (code) => {
      const r = await gateway.pair(code)
      if (r.ok) return { status: 200, body: { label: r.label, fingerprint: r.fingerprint } }
      return { status: PAIR_STATUS[r.error] ?? 400, body: { error: r.error } }
    },
    listPairs: async () => ({ status: 200, body: { pairs: gateway.listPairs() } }),
    revoke: async (id) => {
      const r = gateway.revoke(id)
      if (r.ok) return { status: 200, body: { label: r.label, fingerprint: r.fingerprint } }
      return { status: r.error === 'AMBIGUOUS' ? 409 : 404, body: { error: r.error } }
    },
    revokeAll: async () => ({ status: 200, body: gateway.revokeAll() }),
    // `harness remote-password set|clear|status` — mutate/read the running daemon's live E2EE state
    // directly, so `harness link connect` from another machine sees a just-set password immediately.
    setRemotePassword: async (password) => ({ status: 200, body: await gateway.setRemotePassword(password) }),
    clearRemotePassword: async () => { gateway.clearRemotePassword(); return { status: 200, body: { ok: true } } },
    remotePasswordStatus: async () => ({ status: 200, body: gateway.remotePasswordStatus() }),
    trustLinkedPeer: async (peer) => {
      gateway.trustPeer({ ...peer, kind: 'machine' })
      syncer.linked({ ...peer, kind: 'machine' })
      return { status: 200, body: { ok: true } }
    },
    groupList: async () => ({ status: 200, body: { self: groupSelf(), members: new TrustGroupStore().list() } }),
    groupSync: async () => { void syncer.syncAll(); return { status: 200, body: { ok: true } } },
    groupRemove: async (selector) => {
      const found = findGroupMember(selector)
      if (!found.ok) return { status: found.error === 'AMBIGUOUS' ? 409 : 404, body: { error: found.error } }
      syncer.remove(found.pub)
      // And out of the device key log, or the next read of it would put the device back.
      void devlog.remove(found.pub)
      return { status: 200, body: { label: found.label, fingerprint: found.fingerprint } }
    },
    devicesList: async () => {
      // When each key last opened a session, from the backend — a hint for removing apps not used in a
      // long while. Without it the list is still the list.
      return { status: 200, body: { ...devlog.list(), lastSeen: (await deviceKeysSeen())?.seen ?? {} } }
    },
    devicesRemove: async (pub) => {
      syncer.remove(pub)
      const r = await devlog.remove(pub)
      if (r.ok) return { status: 200, body: { ok: true } }
      const status = r.error === 'NOT_IN_LOG' ? 404 : r.error === 'UNAVAILABLE' ? 503 : r.error === 'UNCONFIRMED' ? 504 : 409
      return { status, body: { error: r.error, ...(r.detail ? { detail: r.detail } : {}) } }
    },
    devicesHistory: async () => ({ status: 200, body: { ...(await devlog.history()) } }),
    devicesDismiss: (body) => markDevicesSeen(devlog, body),
    devicesRebaseline: async (confirm, head) => {
      const r = await devlog.rebaseline(confirm, head)
      if (r && 'error' in r) return { status: 409, body: { error: r.error } }
      return r ? { status: 200, body: { ...r, applied: confirm } } : { status: 502, body: { error: 'LOG_UNAVAILABLE' } }
    },
  }

  const ops: GatewayOps = {
    accessToken: (options) => host.tokens.accessToken(options),
    backend: (async (method: string, path: string, body?: unknown) => {
      const answer = await accountHttp.backend(method, path, body)
      // Whatever the answer: a request that timed out may still have changed the choice.
      if (method === 'POST' && path === '/api/product-usage/settings') void usage?.choiceChanged()
      return answer
    }) as GatewayOps['backend'],
    machines: accountHttp.machines,
    mintGridName: accountHttp.mintGridName,
    status: async () => ({ fingerprint: gateway.fingerprint(), pairs: gateway.listPairs(), pending: gateway.pendingPair() as Record<string, unknown> | null }),
    wifiService: (on) => {
      if (on) { startDirect(); return }
      direct?.stop()
      direct = undefined
    },
    revokeIdentity: (identity) => { gateway.e2ee.revoke(fingerprint(b64d(identity))) },
    account: (next) => {
      // Tokens may change before this process restarts. Never send the previous account's queue
      // under a new sign-in, even when both accounts happen to have the same preference revision.
      if (next.machineId !== account.machineId || next.autonomousEnv !== account.autonomousEnv
          || next.signIn?.epoch !== account.signIn?.epoch || next.signIn?.acct !== account.signIn?.acct) { byAccount.stop(); void usage?.stop(true) }
      account = next
      startGroup()
      registerAndSweep()
    },
    reachable: (machineIds) => { reachable = machineIds ? new Set(machineIds) : null },
    lane,
    observerKey: ownerKey,
    tabKey,
    tabRelay,
    sharedTrust: async (desired) => applySharedTrust({
      peers: relayPeers,
      paired: () => gateway.pairedPeers(),
      trust: (peer) => gateway.trustPeer(peer),
      untrust: (pub) => { gateway.untrustPeer(pub) },
      dropSessions: cutRelay,
      selfPub: () => b64e(relayIdentityStore.getIdentity().pub),
    }, desired),
    connectorVault: accountVault(devlog, () => relayIdentityStore.getIdentity(), () => host.events.notice({ type: 'device_keys_changed' })),
  }

  // The Wi-Fi device's routes about its pairings and direct links (lib/autonomous-device/localHttp.ts checks them).
  const deviceHttp = deviceRoutes({
    discover: () => coded(async () => ({ devices: await (await directLink()).discover() })),
    pairStart: ({ code, device }) => coded(async () => (await directLink()).pair(device, code)),
    pairStatus: () => coded(() => {
      const pending = gateway.pendingPair()
      return pending?.role === 'device' ? { state: pending.active ? 'running' : 'waiting', pairId: pending.pairId, deviceLabel: pending.label, expiresAt: pending.expiresAt } : { state: 'idle' }
    }),
    list: () => coded(() => ({ devices: devicePairs().map(p => ({ ...p, id: p.fingerprint })) })),
    // The sessions on a direct link whose app said hello, each still its identity's device's.
    status: () => coded(() => {
      const sessions = gateway.directDeviceSessions()
      return { transport: 'direct', connected: sessions > 0, paired: devicePairs().length, sessions, proto: 1 }
    }),
    revoke: ({ id }) => coded(() => {
      if (!devicePairs().some(p => p.fingerprint === id)) throw deviceRefusal('UNKNOWN_DEVICE', 'Device pairing not found')
      const result = gateway.revoke(id)
      if (!result.ok) throw deviceRefusal(result.error, result.error)
      return { revoked: 1 }
    }),
  })
  // The keys' (gateway/keyRoutes.ts), and the account's (gateway/accountRoutes.ts), through `ops.backend`: a choice written
  // there is read again at once.
  const requests: ServiceRequests = {
    gateway_http: gatewayHttp(deviceHttp, keyRoutes(keyOps), accountRoutes((method, path, body) => ops.backend(method, path, body))),
  }

  return {
    port: gateway,
    ops,
    windowRelay,
    requests,
    stop: async () => {
      // Shutdown never waits for the optional disk queue. The stopped collector cannot upload. Its final, clean
      // state is on disk when stop() returns (written synchronously), so a process that exits next keeps it. A write
      // already on its way can still rename an older snapshot over it and put the final state back after: waited for
      // below, at most half a second, so an exit in between does not read as an unclean restart (review of #1393).
      byAccount.stop()
      const usageStopped = usage?.stop()
      clearInterval(tidyTimer)
      clearInterval(devlogTimer)
      syncer.stop()
      direct?.stop()
      relayPool.close()
      shareRelay.close()
      lane.clear()
      tabKey.clear()
      tabRelay.closeAll()
      await gateway.stop()
      if (usageStopped) {
        await Promise.race([usageStopped.catch(() => false),
          new Promise<void>(resolve => { setTimeout(resolve, 500).unref?.() })])
      }
    },
  }
}
