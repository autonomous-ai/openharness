/**
 * Self-update mechanics — PURE (no process-control; the daemon decides when to restart).
 *
 * The daemon polls a GCS `metadata.json` (same shape as the device OTA manifest), and when a strictly
 * newer build is published it downloads `cli.js` + `notify.mjs`, verifies sha256 IN MEMORY (so a bad
 * download never touches disk), canary-runs the new bundle, then atomically swaps them into the install
 * dir (keeping a `.prev` for rollback). Firing the restart, supervising the new process, and rolling
 * back are all the CALLER's job (`restartForUpdate` in cli.ts) — this module only stages. On Windows it also
 * downloads, canaries and stages `inbox.mjs` when the manifest names one: the dial's inbox follower, which harness.exe
 * starts instead of cli.js (docs/plans/2026-11-27-windows-follower-ram-design.md, section 5).
 *
 * Manifest entry shape (key = ADAPTER_UPDATE_KEY, coexists with the device `commander` key):
 *   { "adapter": { "version": "0.0.2",
 *                  "cli":    { "url": "…/cli.js",    "sha256": "…", "size": N },
 *                  "notify": { "url": "…/notify.mjs","sha256": "…", "size": M },
 *                  "inbox":  { "url": "…/inbox.mjs", "sha256": "…", "size": K } } }
 *   `inbox` is optional, and only Windows downloads it: one manifest serves every OS.
 */

import { createHash } from 'crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { execFile } from 'child_process'
import { dirname, join, sep } from 'path'
import { env } from '../config/env.js'
import { SpawnLockBusyError, describeSpawnLockOwner } from './daemonSpawnLock.js'
import { errorKind } from './log.js'
import { MINIMUM_NODE_MAJOR, managedNodePath, nodeMajorOf, nodeVersionOf } from './nodeRuntime.js'
import { atomicWriteFile, jsonArray, readState, requireState } from './secureState.js'
import { NODE_TRIES, failedNode, nodeTries, recordNodeMigration, recordNodePin, type NodeMigration } from './nodeMigration.js'
import type { NodeMigrationReason } from './runtimeInstall.js'
import { endHeldOutput, patientDeadline } from './patientExec.js'
import { removeQuietly } from './removePath.js'
import { PTY_PROTOCOL } from './ptyHost/protocol.js'
import { currentCli } from './windows/installLayout.js'
import { isVersionFolder, retireUnused, switchTo, versionsOnDisk, writeVersionFolder, type RetireDeps } from './windows/cliVersions.js'

export interface FileRef {
  url: string
  sha256: string
  size?: number
}
export interface UpdateEntry {
  version: string
  cli: FileRef
  notify: FileRef
  /** The build's inbox.mjs; absent from a manifest from before it, and then the follower runs on cli.js. */
  inbox?: FileRef
}

const CLI = 'cli.js'
const NOTIFY = 'notify.mjs'
const INBOX = 'inbox.mjs'
const PACKAGE = 'package.json'
const RUNTIME_PACKAGE = `${JSON.stringify({ type: 'module' })}\n`
/** The version a staged update put in place, until it is kept (`confirm`) or rolled back (`restore`). */
const PENDING = 'update-pending.json'
/** Versions this machine rolled back. The background updater never stages them again; a newer build,
 *  or `harness update` on purpose, moves past them. */
const REJECTED = 'update-rejected.json'
const REJECTED_KEPT = 10

function readJson(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
}

/** Written whole; a write cut short (a full disk) leaves nothing behind. */
function writeJson(file: string, value: unknown): void {
  atomicWriteFile(file, `${JSON.stringify(value)}\n`, 'cache')
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

/** The update a stage left to be kept or rolled back: its version, the sha256 of the cli.js it put in place,
 *  (Windows) the version to roll back to, and the Node the daemon ran on before it, which a rollback goes back to. */
interface Pending { version: string; sha256: string | null; previous: string | null; previousNode: string | null }

function readPending(dir: string): Pending | null {
  const pending = readJson(join(dir, PENDING)) as { version?: unknown; sha256?: unknown; previous?: unknown; previousNode?: unknown } | null
  if (typeof pending?.version !== 'string') return null
  return {
    version: pending.version,
    sha256: typeof pending.sha256 === 'string' ? pending.sha256 : null,
    previous: typeof pending.previous === 'string' ? pending.previous : null,
    previousNode: typeof pending.previousNode === 'string' ? pending.previousNode : null,
  }
}

/** The cli.js the daemon starts from now: here on macOS and Linux; on Windows the build `cli\current` names. */
function liveCli(dir: string, platform: NodeJS.Platform): string | null {
  return platform === 'win32' ? currentCli(dirname(dir))?.cliJs ?? null : join(dir, CLI)
}

const liveSha256 = (dir: string, platform: NodeJS.Platform): string | null => {
  const file = liveCli(dir, platform)
  return file === null ? null : fileSha256(file)
}

/** The version of a staged build not yet kept or rolled back (its pending note), or null when there is none. */
export function pendingVersion(dir: string): string | null {
  return readPending(dir)?.version ?? null
}

/**
 * The version of the update the bundle on disk is, when it is one still waiting to be kept or rolled
 * back: the pending marker names the cli.js with this sha256 (`fingerprint`, the bytes a master runs).
 * A master that starts on such a bundle (launchd after a crash, `harness start` after a power cut,
 * mid-probation) judges it as the master before it would have, instead of running it unwatched.
 */
export function unjudgedUpdate(dir: string, fingerprint: string | null): string | null {
  const pending = readPending(dir)
  return pending && fingerprint && pending.sha256 === fingerprint ? pending.version : null
}

/** The versions this machine rolled back, oldest first. */
export function rejectedVersions(dir: string): string[] {
  const rejected = readState(join(dir, REJECTED), 'cache', jsonArray)
  return versionsIn(rejected.state === 'ok' ? rejected.value : [])
}

/** The list a new rejection is added to. One that cannot be read now throws (StateFileUnreadable): read as none, the
 *  write would forget every version rolled back before, and the updater would offer them again. */
function rejectedToChange(dir: string): string[] {
  return versionsIn(requireState(join(dir, REJECTED), jsonArray, 'cache') ?? [])
}

const versionsIn = (list: unknown[]): string[] => list.filter((version): version is string => typeof version === 'string')

/** Strict semver-greater on the `X.Y.Z` core (ignores pre-release/build). Unparseable → false, so a
 *  malformed manifest or the `0.0.0-dev` dev sentinel never triggers a downgrade/oscillation.
 *
 *  Ordering only — it is NOT the permission to update. Automatic updates go through
 *  {@link shouldAutoUpdate}, which also refuses to overwrite a local build. */
export function semverGt(a: string, b: string): boolean {
  const parse = (v: string): number[] | null => {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v)
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
  }
  const x = parse(a)
  const y = parse(b)
  if (!x || !y) return false
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]
  return false
}

/** A build made from a working tree rather than downloaded from the release channel: the
 *  `<published-core>-dev.<sha>[.dirty]` label that scripts/lib/build-label.sh stamps on every local
 *  install, plus the `0.0.0-dev` sentinel version.ts falls back to. */
export function isLocalDevBuild(version: string): boolean {
  return /^\d+\.\d+\.\d+-dev(\.|$)/.test(version.trim())
}

/**
 * The gate every AUTOMATIC update passes: the daemon's background poll and `harness start`'s
 * update-before-connect. Newer, AND not on top of a local build.
 *
 * Install-if-missing, never upgrade-over-a-dev-build. The old rule was ordering alone, and because
 * `install-cli.sh` labels a local build `<published-core>-dev.<sha>`, the very next release outranked
 * it: a machine developing against unreleased CLI code had its bundle silently replaced mid-session,
 * and the only symptom was the unreleased feature quietly not working. Being carried forward is not
 * worth that — a developer who wants the release can ask for it (`harness update --force`) and a
 * release install, which is every user's, still updates exactly as before.
 */
export function shouldAutoUpdate(candidate: string, current: string): boolean {
  if (isLocalDevBuild(current)) return false
  return semverGt(candidate, current)
}

/**
 * How long a transfer may go without a byte (`idleMs`) and take in all (`deadlineMs`). A link that
 * stalls without dropping (a lid closed, a network changed, a proxy that holds the connection) answered
 * nothing and closed nothing: the check waited on undici's own five-minute body timeout, and a trickle
 * held it for as long as the trickle lasted, every later check skipped meanwhile, with a fix waiting
 * (e2e/updateHostile.e2e.ts). Each is now its own failure, retried at the next check.
 */
export interface TransferLimits {
  idleMs: number
  deadlineMs: number
  /**
   * The slowest a transfer of a known size (Content-Length, or the size the manifest names) may average:
   * its deadline grows to what that rate needs, when that is longer. A link that keeps sending, however
   * slowly, finishes; one that trickles a byte a minute to stay under the idle limit still ends.
   */
  floorBytesPerSecond?: number
}
/** A bundle: a minute without a byte, and a quarter of an hour in all or whatever 1 KB/s needs, the longer
 *  (4.4 MB: about 75 minutes). The fixed quarter of an hour left a link under 5 KB/s never updating: each
 *  check started again from nothing and kept the link full. */
export const DOWNLOAD_LIMITS: TransferLimits = { idleMs: 60_000, deadlineMs: 15 * 60_000, floorBytesPerSecond: 1_024 }
/** The manifest is a few hundred bytes. */
export const MANIFEST_LIMITS: TransferLimits = { idleMs: 30_000, deadlineMs: 60_000 }
/**
 * A managed runtime (lib/runtimeInstall.ts): tens of MB every daemon runs on, which a slow link must be
 * able to finish however long it takes, so no deadline; five minutes without a byte, undici's own body
 * timeout and what these downloads always had.
 */
export const RUNTIME_DOWNLOAD_LIMITS: TransferLimits = { idleMs: 300_000, deadlineMs: Number.POSITIVE_INFINITY }

/** The transfer went quiet for too long, or took too long in all: the code says which, as the log names it by its code. */
export class TransferStalledError extends Error {
  constructor(message: string, readonly code: 'TRANSFER_STALLED' | 'TRANSFER_DEADLINE') { super(message) }
}

/** GET `url` whole within `limits`: the status, and the body once it has all arrived. */
export async function fetchWithin(url: string, limits: TransferLimits, expectedBytes?: number): Promise<{ ok: boolean; status: number; body: Buffer }> {
  const controller = new AbortController()
  let stalled!: (error: TransferStalledError) => void
  const gaveUp = new Promise<never>((_, reject) => { stalled = reject })
  gaveUp.catch(() => {})
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  const giveUp = (why: string, code: TransferStalledError['code']): void => {
    stalled(new TransferStalledError(`${url} ${why}`, code))
    controller.abort()
    void reader?.cancel().catch(() => {})
  }
  const timer = (ms: number, why: string, code: TransferStalledError['code']): NodeJS.Timeout => {
    const handle = setTimeout(() => giveUp(why, code), ms)
    handle.unref?.()
    return handle
  }
  // No deadline at all for an infinite one: a timer given Infinity fires at once.
  const startedAt = performance.now()
  let deadline = Number.isFinite(limits.deadlineMs) ? timer(limits.deadlineMs, `took longer than ${limits.deadlineMs} ms in all`, 'TRANSFER_DEADLINE') : undefined
  /** Once the size is known: the deadline the floor rate needs, when that is the longer. */
  const scaleDeadline = (bytes: number): void => {
    if (!deadline || !limits.floorBytesPerSecond || !(bytes > 0)) return
    const needed = Math.ceil(bytes / limits.floorBytesPerSecond * 1000)
    if (needed <= limits.deadlineMs) return
    clearTimeout(deadline)
    deadline = timer(Math.max(0, needed - (performance.now() - startedAt)), `took longer than ${needed} ms in all (${bytes} bytes at ${limits.floorBytesPerSecond} B/s)`, 'TRANSFER_DEADLINE')
  }
  if (expectedBytes !== undefined) scaleDeadline(expectedBytes)
  let idle = timer(limits.idleMs, `sent nothing for ${limits.idleMs} ms`, 'TRANSFER_STALLED')
  const heard = (): void => { clearTimeout(idle); idle = timer(limits.idleMs, `sent nothing for ${limits.idleMs} ms`, 'TRANSFER_STALLED') }
  try {
    const res = await Promise.race([fetch(url, { signal: controller.signal }), gaveUp])
    heard()
    if (expectedBytes === undefined) scaleDeadline(Number(res.headers?.get?.('content-length')))
    // Read as it arrives, so the idle timer hears every chunk. A response with no stream (a body-less
    // status, or a Response-like object that only buffers) is read whole, within the same limits.
    if (!res.body) {
      const whole = res.ok && typeof res.arrayBuffer === 'function' ? Buffer.from(await Promise.race([res.arrayBuffer(), gaveUp])) : Buffer.alloc(0)
      return { ok: res.ok, status: res.status, body: whole }
    }
    const chunks: Buffer[] = []
    reader = res.body.getReader()
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), gaveUp])
      if (done) break
      chunks.push(Buffer.from(value))
      heard()
    }
    return { ok: res.ok, status: res.status, body: Buffer.concat(chunks) }
  } finally {
    clearTimeout(deadline)
    clearTimeout(idle)
  }
}

/** Fetch + parse the manifest; return this adapter's entry, or null (unreachable / malformed / absent). */
export async function fetchManifest(url: string, key: string, limits: TransferLimits = MANIFEST_LIMITS): Promise<UpdateEntry | null> {
  // No `cache` option needed: undici doesn't HTTP-cache by default and GCS serves the manifest no-cache.
  const res = await fetchWithin(url, limits)
  if (!res.ok) return null
  const json = JSON.parse(res.body.toString('utf8')) as Record<string, unknown>
  const entry = json?.[key] as Partial<UpdateEntry> | undefined
  const okFile = (f: unknown): f is FileRef =>
    !!f && typeof (f as FileRef).url === 'string' && typeof (f as FileRef).sha256 === 'string'
  if (!entry || typeof entry.version !== 'string' || !okFile(entry.cli) || !okFile(entry.notify)) return null
  // An inbox of any other shape is read as none, never as a bad entry: the build still updates, its follower on cli.js.
  return { version: entry.version, cli: entry.cli, notify: entry.notify, ...(okFile(entry.inbox) ? { inbox: entry.inbox } : {}) }
}

/** The whole download arrived, and it is not what the manifest names. */
export class DigestMismatchError extends Error {}

/** Download one file within `limits` and verify its sha256 in memory; throws on a non-2xx, a stall or a
 *  digest mismatch. */
export async function downloadVerified(ref: FileRef, limits: TransferLimits = DOWNLOAD_LIMITS): Promise<Buffer> {
  const res = await fetchWithin(ref.url, limits, ref.size)
  if (!res.ok) throw new Error(`download ${ref.url} → HTTP ${res.status}`)
  const got = sha256(res.body)
  if (got.toLowerCase() !== ref.sha256.toLowerCase()) {
    throw new DigestMismatchError(`sha256 mismatch for ${ref.url}: expected ${ref.sha256}, got ${got}`)
  }
  return res.body
}

/** A build's files, downloaded and verified in memory. `inboxBuf`: its inbox.mjs, or null where none is staged. */
export interface CliBuild { cliBuf: Buffer; notifyBuf: Buffer; inboxBuf: Buffer | null }

/** The manifest's inbox.mjs [platform] stages: only harness.exe runs it, so only Windows fetches it. */
function inboxOf(entry: UpdateEntry, platform: NodeJS.Platform): FileRef | undefined {
  return platform === 'win32' ? entry.inbox : undefined
}

/** Download [entry]'s build for [platform], one file after another; throws as `downloadVerified` does, a
 *  DigestMismatchError for any file that is not what the manifest names. */
export async function downloadBuild(entry: UpdateEntry, platform: NodeJS.Platform, limits: TransferLimits = DOWNLOAD_LIMITS): Promise<CliBuild> {
  const cliBuf = await downloadVerified(entry.cli, limits)
  const notifyBuf = await downloadVerified(entry.notify, limits)
  const inbox = inboxOf(entry, platform)
  return { cliBuf, notifyBuf, inboxBuf: inbox ? await downloadVerified(inbox, limits) : null }
}

/**
 * What the canary found. `unwritable`: it could not be set up (a full disk, a folder it may not write),
 * which says nothing about the build; `failed`: the build ran and failed; `wrong-version`: it ran and
 * said it is another version than the manifest names. A build that ran says which terminal host protocol it
 * needs (`ptyProtocol`, its `PTY_PROTOCOL`): the updater's protocol rule (`installedPtyProtocol`).
 * `ended` says how, for the updater's log: an error's kind, an exit code or signal, never an error's message, which
 * names the install folder and the interpreter under the person's home.
 */
export type CanaryResult = { ok: true; ptyProtocol: number } | { ok: false; problem: 'unwritable' | 'failed' | 'wrong-version'; ended: string }

/** The protocol a build that prints only its version speaks: every build from before `version --json`. */
const PLAIN_VERSION_PTY_PROTOCOL = 2

/** A build's last line of output. */
const lastLine = (stdout: string): string => stdout.trim().split('\n').at(-1)!.trim()

/** A G build's `version --json` line, `{"version","ptyProtocol"}`; null for any other line. */
function versionJson(line: string): { version: string; ptyProtocol: number } | null {
  try {
    const parsed: unknown = JSON.parse(line)
    const { version, ptyProtocol } = (parsed ?? {}) as { version?: unknown; ptyProtocol?: unknown }
    if (typeof version === 'string' && Number.isSafeInteger(ptyProtocol) && (ptyProtocol as number) >= 1) {
      return { version, ptyProtocol: ptyProtocol as number }
    }
  } catch { /* plain output */ }
  return null
}

/** What a build's last `version --json` line says: a G build's `{"version","ptyProtocol"}`, or, for any other line (a
 *  build from before, which ignores the flag and prints its version alone), that line as its version, at protocol 2. */
function readVersionAnswer(line: string): { version: string; ptyProtocol: number } {
  return versionJson(line) ?? { version: line, ptyProtocol: PLAIN_VERSION_PTY_PROTOCOL }
}

/** What a version a canary says looks like, to be said in the log as it is. */
const VERSION_SHAPE = /^\d+\.\d+\.\d+[\w.+-]*$/

/** How long the canary may take to answer. */
export const CANARY_TIMEOUT_MS = 15_000
/** How long a canary that outlived its deadline has between SIGTERM and SIGKILL. */
export const CANARY_KILL_GRACE_MS = 2_000
/** What the inbox follower prints, exiting 0, for a session id it refuses (../deviceClaude/inbox.ts). */
const INBOX_OFF = '{"off":true}'

/** Run [args] on [node] within [timeoutMs]: its stdout once it exits 0, else how it ended (an exit code, a signal, no
 *  answer in time, or an error's kind), with no output. [whole] says whether what was read of an answer is all of it. */
function runWithin(node: string, args: string[], timeoutMs: number, whole: (stdout: string) => boolean): Promise<{ failure: string | null; stdout: string }> {
  // The deadline counts only time this process's event loop ran (patientDeadline): Node's own timeout,
  // fired late after a held loop, threw a build's answer away and took it for no answer. A build that
  // outlives it is sent SIGTERM, and SIGKILL [CANARY_KILL_GRACE_MS] later: one that ignores SIGTERM held
  // the check open for good, and with it every later check (`checking`), a fixed release's included.
  return new Promise<{ failure: string | null; stdout: string }>((resolve) => {
    let timedOut = false, held = false
    let grace: ReturnType<typeof setTimeout> | undefined
    let cancel = (): void => {}
    const child = execFile(node, args, { encoding: 'utf8' }, (error, stdout) => {
      cancel()
      clearTimeout(grace)
      // An answer is an answer, even one that raced the kill. One whose output another process held may not all have been
      // read (#5749): it is an answer only where [whole] proves it is all the build said.
      if (!error && (!held || whole(stdout))) { resolve({ failure: null, stdout }); return }
      const failed = error as NodeJS.ErrnoException & { signal?: NodeJS.Signals | null; code?: number | string }
      resolve({
        failure: timedOut ? `no answer within ${timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} s` : `${timeoutMs} ms`}`
          : typeof failed.code === 'number' ? `exit ${failed.code}`
          : failed.signal ? `signal ${failed.signal}`
          : errorKind(failed),
        stdout: '',
      })
    })
    cancel = patientDeadline(timeoutMs, () => {
      timedOut = true
      child.kill('SIGTERM')
      grace = setTimeout(() => child.kill('SIGKILL'), CANARY_KILL_GRACE_MS)
      endHeldOutput(node, child, () => { held = true })
    })
  })
}

/** Cheap runnability check: write the new bundle into a temp install-shaped dir and run
 *  `node cli.js version --json`. This catches broken ESM/CJS packaging before the live install is touched,
 *  and learns the terminal host protocol the build needs without staging it (spec §5, the protocol rule).
 *
 *  Given the version the manifest names, the build must also say it is that version. A manifest that
 *  named an older build's bytes under a newer version (published by mistake, e2e/updateHostile.e2e.ts)
 *  was otherwise installed, came up, still reported the older version, found the newer one in the
 *  manifest again and installed it again: a restart a minute on every machine until it was fixed.
 *
 *  Given [inboxBuf] (Windows: the build's inbox.mjs), once cli.js passed it runs that too, as harness.exe starts the
 *  follower, with `canary` for a session id it refuses: it must answer `{"off":true}` and exit 0, on the same Node,
 *  within a time limit of its own as long as cli.js's, with the same kill. The dial's mod has no fallback of its own:
 *  a follower that fails is not started again (device.js `restartAfter`), so a build whose follower does not run is
 *  refused as one whose cli.js does not (docs/plans/2026-11-27-windows-follower-ram-design.md, section 5).
 *
 *  Asynchronous. It ran with `spawnSync` inside the daemon's own updater, on the core's event loop: for
 *  as long as the new build took to load and answer, up to its 15 s timeout, no terminal byte, hook,
 *  heartbeat or request was handled, and the master kills a core that stops beating as hung. */
export async function runCanary(
  cliBuf: Buffer, dir: string, version?: string, timeoutMs = CANARY_TIMEOUT_MS, node: string = managedNodePath(),
  inboxBuf: Buffer | null = null,
): Promise<CanaryResult> {
  const tmpDir = join(dir, `.canary-${process.pid}-${Date.now()}`)
  const tmpCli = join(tmpDir, CLI)
  try {
    try {
      mkdirSync(tmpDir, { recursive: true })
      // not a state file: the canary's own folder, run once and removed
      writeFileSync(join(tmpDir, PACKAGE), RUNTIME_PACKAGE)
      writeFileSync(tmpCli, cliBuf) // not a state file: the canary's own folder
    } catch (error) {
      return { ok: false, problem: 'unwritable', ended: errorKind(error) }
    }
    // The interpreter the NEXT daemon will run on — managedNodePath(), or the Node an update moves it to
    // (`startSelfUpdater`'s `node`). Canarying on this process's interpreter would assert about a Node the
    // new build may never be started with.
    // Its `version --json` line is whole once it parses: one cut short never does. A plain version cut short is still one.
    const r = await runWithin(node, [tmpCli, 'version', '--json'], timeoutMs, stdout => versionJson(lastLine(stdout)) !== null)
    if (r.failure !== null) return { ok: false, problem: 'failed', ended: r.failure }
    const said = readVersionAnswer(lastLine(r.stdout))
    if (version !== undefined && said.version !== version) {
      // Not JSON, the version is the build's whole last line of output, which can name the person's folders.
      const shown = !said.version ? 'nothing' : VERSION_SHAPE.test(said.version) ? said.version : `text(${said.version.length})`
      return { ok: false, problem: 'wrong-version', ended: `it says it is ${shown}` }
    }
    if (inboxBuf) {
      const tmpInbox = join(tmpDir, INBOX)
      try {
        writeFileSync(tmpInbox, inboxBuf) // not a state file: the canary's own folder
      } catch (error) {
        return { ok: false, problem: 'unwritable', ended: errorKind(error) }
      }
      const followed = await runWithin(node, [tmpInbox, 'device', 'claude', 'inbox', 'canary'], timeoutMs, stdout => stdout.trim() === INBOX_OFF)
      if (followed.failure !== null) return { ok: false, problem: 'failed', ended: `${INBOX}: ${followed.failure}` }
      // Said as another answer, never quoted: the log names kinds, not a build's output.
      if (followed.stdout.trim() !== INBOX_OFF) return { ok: false, problem: 'failed', ended: `${INBOX}: another answer` }
    }
    return { ok: true, ptyProtocol: said.ptyProtocol }
  } finally {
    removeQuietly(tmpDir)
  }
}

export async function canary(cliBuf: Buffer, dir: string, version?: string): Promise<boolean> {
  return (await runCanary(cliBuf, dir, version)).ok
}

/**
 * Swap the new bytes into `dir`, backing up the current files to `.prev` for rollback, and note
 * `version` as pending until it is kept or rolled back, with the Node the daemon ran on before it
 * ([previousNode]) for the rollback to go back to. (Verified in memory first, so only bytes we
 * already trust are ever written.)
 *
 * All or nothing, because a full disk found the gaps (e2e/updateHostile.e2e.ts): everything new is
 * written beside what it replaces first, and only renames, which need no room and cannot tear a file,
 * touch what the daemon runs. Before, a write that failed left its temporary file (up to a whole
 * bundle, on a disk already full) behind, package.json was rewritten in place, and a failure after
 * cli.js was swapped left a mixed bundle with no pending note, which the retry then backed up over the
 * backup of the build before.
 *
 * The backups are hard links where the disk allows them: no second copy of the bundle to find room
 * for, and never a partial one. While the bundle on disk is itself an update still being judged (a
 * newer build staged during its probation), the backups already hold the last build that was kept,
 * and stay: a rollback goes back to a build that proved itself, not to one that never did.
 *
 * [inboxBuf], the build's inbox.mjs, goes into its Windows version folder; off Windows nothing runs it, and it is not read.
 */
export function stage(
  dir: string, cliBuf: Buffer, notifyBuf: Buffer, version?: string, platform: NodeJS.Platform = process.platform, previousNode: string | null = null,
  inboxBuf: Buffer | null = null,
): void {
  if (platform === 'win32') { stageVersion(dir, cliBuf, notifyBuf, version, previousNode, inboxBuf); return }
  mkdirSync(dir, { recursive: true })
  const path = (name: string): string => join(dir, name)
  const temporary = (name: string): string => `${path(name)}.tmp`
  // The files this call wrote, removed again if it fails before the swap.
  const written: string[] = []
  const write = (file: string, bytes: string | Buffer): void => {
    written.push(file)
    // not a state file: the bundle staged beside the old one, checked and swapped in as a whole
    writeFileSync(file, bytes)
  }
  const unjudged = (): boolean => {
    const pending = readPending(dir)
    return !!pending?.sha256 && existsSync(`${path(CLI)}.prev`) && existsSync(`${path(NOTIFY)}.prev`)
      && pending.sha256 === fileSha256(path(CLI))
  }
  const renames: Array<[string, string]> = []
  try {
    const judging = unjudged()
    // Like the backups: while the bundle on disk is still being judged, the Node to go back to is the one before it.
    const node = judging ? readPending(dir)?.previousNode ?? null : previousNode
    if (readText(path(PACKAGE)) !== RUNTIME_PACKAGE) {
      write(temporary(PACKAGE), RUNTIME_PACKAGE)
      renames.push([temporary(PACKAGE), path(PACKAGE)])
    }
    write(temporary(CLI), cliBuf)
    write(temporary(NOTIFY), notifyBuf)
    renames.push([temporary(CLI), path(CLI)], [temporary(NOTIFY), path(NOTIFY)])
    if (!judging) {
      for (const name of [CLI, NOTIFY]) {
        if (!existsSync(path(name))) continue
        const backup = `${path(name)}.prev`
        written.push(backup)
        rmSync(backup, { force: true })
        try {
          linkSync(path(name), backup)
        } catch {
          // A filesystem without hard links: a whole copy, renamed into place, never a partial one.
          write(`${backup}.tmp`, readFileSync(path(name)))
          renameSync(`${backup}.tmp`, backup)
        }
      }
    }
    // Before the swap: a process that dies between here and the end leaves an update the next master
    // finds and judges (`unjudgedUpdate`), not a bundle no one knows is new. Written whole or not at
    // all, so a marker it would replace is never lost to a failed write.
    if (version) writeJson(path(PENDING), { version, sha256: sha256(cliBuf), at: Date.now(), ...(node ? { previousNode: node } : {}) })
  } catch (error) {
    // Not recursive: a folder at a `.prev` name is not ours to delete.
    for (const file of written) { try { rmSync(file, { force: true }) } catch { /* left if it will not go: the stage's error is thrown */ } }
    throw error
  }
  for (const [from, to] of renames) renameSync(from, to) // atomic within the same filesystem
}

/**
 * Windows: the build goes into its own folder and `cli\current` moves to it (./windows/cliVersions.ts); nothing that
 * runs is touched. The pending note names the build to roll back to, as `.prev` holds it on a Mac: the build in use,
 * or, while that build is itself an update still being judged, the last one kept — a rollback goes back to a build
 * that proved itself, not to one that never did. The note is written before the pointer moves, as on a Mac before the
 * swap; if the pointer cannot be moved, the note goes back to what it was.
 */
function stageVersion(
  dir: string, cliBuf: Buffer, notifyBuf: Buffer, version: string | undefined, previousNode: string | null, inboxBuf: Buffer | null,
): void {
  if (!version) throw new Error('a Windows install stages a build into its own version folder, which needs its version')
  const live = currentCli(dirname(dir))
  const pending = readPending(dir)
  const judged = live !== null && !!pending?.sha256 && pending.sha256 === fileSha256(live.cliJs)
  const previous = judged ? pending!.previous : live?.version ?? null
  const node = judged ? pending!.previousNode : previousNode
  writeVersionFolder(dir, version, cliBuf, notifyBuf, inboxBuf)
  const note = join(dir, PENDING)
  const before = readText(note)
  writeJson(note, {
    version, sha256: sha256(cliBuf), at: Date.now(), ...(previous && previous !== version ? { previous } : {}), ...(node ? { previousNode: node } : {}),
  })
  try {
    switchTo(dir, version)
  } catch (error) {
    try {
      if (before === null) rmSync(note, { force: true })
      else atomicWriteFile(note, before, 'cache')
    } catch { /* the pointer did not move: the build in use is unchanged either way */ }
    throw error
  }
}

function readText(file: string): string | null {
  try { return readFileSync(file, 'utf8') } catch { return null }
}

function fileSha256(file: string): string | null {
  try { return sha256(readFileSync(file)) } catch { return null }
}

/**
 * Roll a failed update back to the `.prev` bytes (called by the supervisor when the new build crashes),
 * and remember the version that failed. Without that, the restored daemon's updater found the same
 * build in the manifest a minute later and staged it again: a release that passed its canary but
 * crashed the daemon restarted every machine once a minute until a fix was published.
 *
 * An update that moved the daemon to another Node (`startSelfUpdater`'s `node`) goes back to the Node before it too:
 * `current-node` names it again, the status says so (`nodeMigration`), and the Node is returned, for the master to
 * re-execute on (../harnessd/master.ts). Null when the Node stays as it is.
 */
export function restore(dir: string, platform: NodeJS.Platform = process.platform): string | null {
  // Read before the note goes.
  const previousNode = readPending(dir)?.previousNode ?? null
  let movedBack = true
  if (platform === 'win32') movedBack = restoreVersion(dir)
  else {
    for (const name of [CLI, NOTIFY]) {
      const prev = join(dir, `${name}.prev`)
      if (existsSync(prev)) { try { renameSync(prev, join(dir, name)) } catch { /* ignore */ } }
    }
  }
  const failed = pendingVersion(dir)
  try {
    if (failed) writeJson(join(dir, REJECTED), [...rejectedToChange(dir).filter((version) => version !== failed), failed].slice(-REJECTED_KEPT))
    // A pointer that did not move back leaves the failed build in use: its note stays, so the next master to start
    // judges it again (`unjudgedUpdate`) and rolls it back once more.
    if (movedBack) rmSync(join(dir, PENDING), { force: true })
  } catch { /* the rollback itself is what matters */ }
  return putNodeBack(dir, previousNode, 'rolled-back', platform)
}

/** `current-node` on [node], as runtimeInstall writes it: the path and the platform's line end, readable by this
 *  account alone, whole or not at all, and flushed. Throws when it cannot be written. */
function nameNode(node: string, platform: NodeJS.Platform): void {
  atomicWriteFile(join(env.ADAPTER_RUNTIME_DIR, 'current-node'), `${node}${platform === 'win32' ? '\r\n' : '\n'}`, 'cache', { durable: true })
}

/**
 * `current-node` back on [previous], the Node the daemon ran on before it was moved to the one named now, which what
 * starts the daemon next reads (the master's re-execution onto the build put back; on Windows, harness-launch.exe):
 * a rolled-back update ('rolled-back'), or a master whose lean bundle did not answer on the new Node ('does-not-run',
 * ../masterProcess.ts). The Node it moves off is recorded beside [reason], and moved to again only after a rollback,
 * once (`startSelfUpdater`, NODE_TRIES);
 * except for 'cannot-switch' (a master that cannot re-execute at all), which blames no Node. Only a Node inside the
 * managed runtime, as `managedNodePath` trusts; nothing when it is already the one named. Returns [previous] once
 * named, else null, and says so in one line with [reason].
 */
export function putNodeBack(dir: string, previous: string | null, reason: NodeMigration, platform: NodeJS.Platform = process.platform): string | null {
  const moved = managedNodePath()
  if (!previous || !previous.startsWith(env.ADAPTER_RUNTIME_DIR + sep) || previous === moved) return null
  try {
    nameNode(previous, platform)
  } catch (error) {
    console.error(`[harnessd] could not put current-node back on the Node before (${errorKind(error)}) — the daemon stays on the Node it names`)
    return null
  }
  // 'cannot-switch' keeps the Node recorded before (left out, recordNodeMigration reads it).
  recordNodeMigration(dir, reason, reason === 'cannot-switch' ? undefined : moved)
  // One line with the code, and no path: the log leaves the machine with an export.
  console.error(`[update] ✗ Node back on the one before: ${reason}`)
  return previous
}

/** Windows: `cli\current` back to the build the pending note names. False when the pointer could not be moved there;
 *  true once it is, and when there is no such build to go back to. */
function restoreVersion(dir: string): boolean {
  const previous = readPending(dir)?.previous
  if (!previous || !isVersionFolder(dir, previous)) return true
  try {
    switchTo(dir, previous)
    return true
  } catch {
    return false
  }
}

/**
 * A build a rollback could not remember: a full disk kept `restore` from writing the rejected list, so
 * its pending note is still there, naming a cli.js no longer on disk. Put it on the list now if it can
 * be, and return its version either way, so the updater does not stage it again meanwhile: before, it
 * was staged again once there was room, and crashed the daemon once more (e2e/updateHostile.e2e.ts).
 * Null when there is no such note.
 */
export function settleRolledBack(dir: string, platform: NodeJS.Platform = process.platform): string | null {
  const pending = readPending(dir)
  if (!pending?.sha256 || pending.sha256 === liveSha256(dir, platform)) return null
  try {
    const listed = rejectedToChange(dir)
    if (!listed.includes(pending.version)) writeJson(join(dir, REJECTED), [...listed, pending.version].slice(-REJECTED_KEPT))
    rmSync(join(dir, PENDING), { force: true })
  } catch { /* still no room: the note stays, and still names it */ }
  return pending.version
}

/** Drop the `.prev` backups once the new build is confirmed healthy; a version kept is not rejected. */
export function confirm(dir: string): void {
  for (const name of [CLI, NOTIFY]) {
    // Not recursive: a folder at a `.prev` name is not ours to delete.
    try { rmSync(join(dir, `${name}.prev`), { force: true }) } catch { /* ignore */ }
  }
  const kept = pendingVersion(dir)
  try {
    // Read once: a second read that failed would be written back as no version rolled back at all.
    const listed = kept ? rejectedVersions(dir) : []
    if (kept && listed.includes(kept)) writeJson(join(dir, REJECTED), listed.filter((version) => version !== kept))
    rmSync(join(dir, PENDING), { force: true })
  } catch { /* the new build runs either way */ }
}

/**
 * Windows: remove the builds no longer needed (./windows/cliVersions.ts `retireUnused`). Kept: the build in use, and
 * the one a rollback would go back to — the pending note's while an update is on probation, otherwise the newest
 * other build that was not rolled back. Without a pointer, nothing: nothing proves which build is in use. Both are
 * read again after the process table is, as a stage may have moved them meanwhile.
 */
export function retireCliVersions(dir: string, deps: RetireDeps): Promise<string[]> {
  return retireUnused(dir, () => buildsToKeep(dir), deps)
}

function buildsToKeep(dir: string): Set<string> | null {
  const current = currentCli(dirname(dir))
  if (!current) return null
  const rejected = new Set(rejectedVersions(dir))
  const others = versionsOnDisk(dir).filter((version) => version !== current.version && !rejected.has(version))
    .sort((a, b) => (semverGt(a, b) ? -1 : semverGt(b, a) ? 1 : 0))
  const pending = readPending(dir)
  const previous = pending?.previous && pending.previous !== current.version ? pending.previous : others[0]
  return new Set([current.version, ...(previous ? [previous] : [])])
}

export interface Poller { stop(): void }

/** The longest a build that failed on its own merits waits to be tried again. */
export const REFUSED_RETRY_MAX_MS = 60 * 60_000

/**
 * Milliseconds from `nowMs` to the next tick. With a slot, ticks land on the wall-clock instant
 * `slotSecond` seconds past each `intervalMs` boundary (`:45` of every minute for the defaults) —
 * strictly in the future, so a call made exactly on the slot waits a whole interval rather than
 * firing twice. Without a usable slot (negative, or an interval that does not divide a minute) it is
 * the plain interval.
 */
export function msUntilSlot(nowMs: number, slotSecond: number | undefined, intervalMs: number): number {
  if (slotSecond === undefined || slotSecond < 0 || intervalMs <= 0 || 60_000 % intervalMs !== 0) return intervalMs
  const slotMs = (slotSecond * 1000) % intervalMs
  const phase = ((nowMs % intervalMs) + intervalMs) % intervalMs
  const wait = slotMs - phase
  return wait > 0 ? wait : wait + intervalMs
}

/**
 * Poll on an interval; on the first build {@link shouldAutoUpdate} allows that also verifies and
 * passes its canary, STAGE it and call `onStaged(version, ptyVersion)` exactly once, then stop polling (the
 * caller restarts immediately). Every failure
 * (fetch/parse/sha/canary/disk) is swallowed and simply retried next tick — the daemon never crashes
 * on a bad update.
 *
 * Retried, but not at every tick when the build itself is what failed: bytes that do not match the
 * manifest, or a build that fails its canary, fail again the same way, and each try is a whole
 * download. A release published broken was fetched once a minute by every machine until it was
 * replaced (e2e/updateHostile.e2e.ts counted one a second at a one-second interval). Such a build is
 * tried again after two intervals, then four, eight, … up to {@link REFUSED_RETRY_MAX_MS}; a new entry in
 * the manifest is tried at once. What was only this machine's moment (a dropped link, a full disk that
 * cannot hold the canary) is retried at the next tick, without downloading again what already arrived.
 *
 * Ticks are SCHEDULED, not immediate: the first one lands on the next slot (see {@link msUntilSlot}),
 * and each tick books the next from the clock rather than from its own end, so a slow download does
 * not drift the slot. `harness start` already staged the newest build before spawning this daemon,
 * which is why nothing is lost by not checking at start.
 */
export function startSelfUpdater(opts: {
  currentVersion: string
  url: string
  key: string
  dir: string
  intervalMs: number
  /** Wall-clock second the ticks land on; omit or negative for a plain interval. */
  slotSecond?: number
  /** The clock (tests). */
  now?: () => number
  /** Awaited: the section from the byte swap through whatever `onStaged` does (the daemon's restart
   *  handoff) is ONE critical section, and the lock `withLock` takes must outlive all of it. `ptyVersion`: the
   *  terminal host `beforeStage` installed into the same handover, or null. */
  onStaged: (version: string, ptyVersion: string | null) => void | Promise<void>
  /** Asked under the lock, the last thing before anything goes in: whether [version] waits (a voice message is open,
   *  ./voiceOpen.ts). It is kept, checked, and asked for again at the next check. Before the stage, never after it: any
   *  start of the daemon meanwhile would run a build that is staged. */
  holdStage?: (version: string) => boolean
  /** Called under the lock right before `stage`: what else goes into this handover, first (Windows: a terminal host
   *  payload already prepared, ./windows/ptyUpdate.ts `readyToStage`). Its version reaches `onStaged`. It hears the
   *  host protocol the build needs, so a paired host goes in only with the build that needs it, and says the protocol
   *  of a host it installed (from that host's canary), which the rule then trusts. */
  beforeStage?: (ptyProtocol: number) => Promise<{ version: string; protocol: number } | null>
  /** Wrap the swap + `onStaged` in a mutual exclusion with every other process that writes the
   *  bundle or spawns the daemon. Default: none (tests, and callers that hold their own). */
  withLock?: <T>(fn: () => Promise<T>) => Promise<T>
  /** How long a download may go without a byte, and take in all; the manifest gets at most its own. */
  limits?: TransferLimits
  /**
   * Whether a newer build may be staged while the bundle on disk is itself an update still being judged.
   * A master from before #807 (v0.3.58) rolls back on ANY exit of a core on probation, the exit for the
   * newer build included: it put back the backup, which #807's `stage` keeps as the last build kept (two
   * builds back), and rejected the newer one for good. A core such a master runs waits for its own build
   * to be kept, then stages. True when left out, and for every master that says it judges such an exit
   * itself (HARNESSD_JUDGES_SUPERSEDED).
   */
  stageWhileJudged?: boolean
  /** Whose layout `dir` has; this process's when left out. */
  platform?: NodeJS.Platform
  /**
   * Windows: the protocol of the terminal host `current-pty` names (lib/windows/ptyUpdate.ts `installedPtyProtocol`).
   * A build whose canary says it needs a higher one is not staged: it would come up with no host it can open a pane
   * on. It waits, verified, until a payload of that protocol is installed (install.ps1), or is ready to go in first
   * (`readyPtyProtocol`). On Windows a host that cannot be read (no pointer, a `version` that failed or timed out)
   * counts as this CLI's own `PTY_PROTOCOL`: unknown must not let a build that raises it through. Left out (macOS and
   * Linux), nothing is held back.
   */
  installedPtyProtocol?: () => number | null
  /** The protocol of a terminal host payload prepared and waiting to go into this handover first (`beforeStage`), or
   *  null. A build that needs exactly that protocol goes ahead with it, as one pair. */
  readyPtyProtocol?: () => number | null
  /**
   * The Node the next daemon moves to, laid down once per build before its canary (lib/runtimeInstall.ts
   * `ensureNodeFollowsPin`, which leaves `current-node` alone), and the build's canary runs on it. `current-node`
   * names it only once the build is staged, on that build's probation: the handover after the stage starts the master
   * on it (on macOS and Linux `startMasterFromBundle`, ../masterProcess.ts, re-executes onto `current-node`; on Windows
   * harness-launch.exe reads it), and a rollback puts it back (`restore`). A build that is not staged leaves the next
   * start on the Node the daemon runs on. A build that runs on that Node and not on the new one is staged without the
   * switch, which is recorded as 'does-not-run'; a Node that did not hold up here before is not moved to again,
   * but for one more try after a rollback (`failedNode`, `nodeTries`). Why the Node stays is recorded (`nodeMigration`), and the build is staged either way. The pin it
   * saw is recorded for every outcome (`nodePin`).
   * `running`: the Node this daemon runs on, which the pending note names for a rollback to go back to.
   * Left out, the Node is left as it is.
   */
  node?: { ensure(): Promise<{ node: string | null; reason: NodeMigrationReason | null; pin: string | null }>; running: string }
}): Poller {
  let checking = false
  let done = false
  let timer: NodeJS.Timeout | null = null
  const withLock = opts.withLock ?? ((fn) => fn())
  // The bytes of the manifest's build once downloaded and verified, kept across ticks with whether
  // they passed their canary: when the lock was busy (a `harness start` or `harness update`
  // mid-flight), or the canary could not be written, the next tick should try again from there, not
  // from the whole download.
  // `node`: the Node the build moves the daemon to, null to stay, undefined until asked.
  let verified: (CliBuild & { entry: string; version: string; canaried: boolean; ptyProtocol: number; node: string | null | undefined }) | null = null
  // The manifest's build, when it failed in a way it would fail again, and when it may be tried again.
  let refused: { entry: string; tries: number; until: number } | null = null
  // Said once per version: the check repeats every interval.
  let toldRejected: string | null = null
  let toldWaiting: string | null = null
  let toldProtocol: string | null = null
  /** What the protocol rule says of a build that needs host protocol [needs]: null when it may be staged, else the
   *  protocol the installed host speaks. */
  const hostShortOf = (needs: number): number | null => {
    if (!opts.installedPtyProtocol) return null
    const host = opts.installedPtyProtocol() ?? (platform === 'win32' ? PTY_PROTOCOL : null)
    return host !== null && needs > host ? host : null
  }
  const waitForHost = (version: string, needs: number, host: number): void => {
    if (toldProtocol !== version) console.log(`[update] ${version} needs pty protocol ${needs}; this machine's host speaks ${host} — waiting for its payload`)
    toldProtocol = version
  }
  /**
   * The Node the build moves the daemon to, or null to stay: one at the minimum that has not failed here before, or one
   * a rollback moved the daemon off fewer than [NODE_TRIES] times. A rollback cannot tell whether the build or the Node
   * failed, and the release that moves the Node may be rolled back for its own fault. Each try and each hold is one
   * line: the pin and the try, nothing else (the log leaves the machine with an export).
   */
  const nodeToMoveTo = async ({ ensure, running }: NonNullable<typeof opts.node>): Promise<string | null> => {
    const ensured = await ensure()
    // Whatever comes of it: what `harness status` and the counts compare the daemon's Node with.
    if (ensured.pin !== null) recordNodePin(opts.dir, ensured.pin)
    const pin = ensured.pin ?? (ensured.node === null ? null : nodeVersionOf(ensured.node))
    const failed = failedNode(opts.dir)
    // A record that still names the Node the daemon runs on is one its core has not settled yet: no move, no try.
    if (ensured.node !== null && ensured.node === failed && ensured.node !== running) {
      const tries = nodeTries(opts.dir, failed)
      // No rollback counts for a Node the build did not run on: it is held at once. The count, not the reason, says
      // so: a build checked while the manifest could not be read records its own reason over the rollback's.
      if (tries === 0 || tries >= NODE_TRIES) {
        // The record stands, reason and all, until the manifest offers another Node.
        console.log(`[update] node-held: ${pin}, after try ${Math.max(tries, 1)} of ${NODE_TRIES}`)
        return null
      }
      // The record stands too: the next rollback counts against this Node.
      console.log(`[update] node-try: ${pin}, try ${tries + 1} of ${NODE_TRIES}`)
      return ensured.node
    }
    recordNodeMigration(opts.dir, ensured.reason)
    const next = ensured.node !== null && (nodeMajorOf(ensured.node) ?? 0) >= MINIMUM_NODE_MAJOR ? ensured.node : null
    if (next !== null && next !== running) {
      const tries = nodeTries(opts.dir, next)
      console.log(`[update] node-try: ${pin}, try ${tries + 1} of ${NODE_TRIES}`)
    }
    return next
  }

  const now = opts.now ?? Date.now
  const platform = opts.platform ?? process.platform
  /** Windows: the version `cli\current` names now. Null on macOS and Linux, and when the pointer cannot be read. */
  const pointed = (): string | null => platform === 'win32' ? currentCli(dirname(opts.dir))?.version ?? null : null
  const download = opts.limits ?? DOWNLOAD_LIMITS
  const manifest: TransferLimits = {
    idleMs: Math.min(download.idleMs, MANIFEST_LIMITS.idleMs), deadlineMs: Math.min(download.deadlineMs, MANIFEST_LIMITS.deadlineMs),
  }
  const stop = (): void => { if (timer) { clearTimeout(timer); timer = null } }
  // Stopped from outside: a check under way goes no further than the step it is on. Before, only the
  // next check was cancelled, and one waiting on a download or a canary went on to swap the bundle and
  // hand the machine over (`onStaged`) on a daemon that was shutting down.
  let halted = false
  const schedule = (): void => {
    stop()
    timer = setTimeout(() => void tick(), msUntilSlot(now(), opts.slotSecond, opts.intervalMs))
    timer.unref?.()
  }

  // No `done` check here or in `schedule`: `done` is set only next to `stop()`, so no tick fires after it.
  const tick = async (): Promise<void> => {
    // Booked before the work, from the clock: the next tick is on the next slot whatever this one
    // costs; a tick that stages calls `stop()` below and cancels it. Booked even when this slot is
    // skipped because the previous check is still running (a download on a slow link can outlast a
    // minute) — otherwise the chain would end there and the daemon would never look again.
    schedule()
    if (checking) return
    checking = true
    try {
      const entry = await fetchManifest(opts.url, opts.key, manifest)
      if (halted || !entry) return
      // On Windows a master superseded by a newer build (one another process staged, or the installer put in)
      // still runs from its own version folder, and its own version is older than what is installed: judged
      // against it, it would stage an older build over the newer one and move the pointer back (found in
      // review). What is installed is the build `cli\current` names; this process's own version only when the
      // pointer cannot be read. The dev-build rule then applies to that build, the one a developer installed.
      const installed = pointed() ?? opts.currentVersion
      if (!shouldAutoUpdate(entry.version, installed)) return
      const unremembered = settleRolledBack(opts.dir, platform)
      if (unremembered === entry.version || rejectedVersions(opts.dir).includes(entry.version)) {
        if (toldRejected !== entry.version) console.log(`[update] ${entry.version} was rolled back on this machine — waiting for a newer build (\`harness update\` installs it anyway)`)
        toldRejected = entry.version
        return
      }
      // The inbox.mjs this platform stages is part of the build: a release that changes only it is downloaded again.
      const key = `${entry.version} ${entry.cli.sha256} ${entry.notify.sha256} ${inboxOf(entry, platform)?.sha256 ?? '-'}`
      if (refused?.entry === key && now() < refused.until) return
      const refuse = (why: string): void => {
        const tries = refused?.entry === key ? refused.tries + 1 : 1
        const wait = Math.min(opts.intervalMs * 2 ** tries, REFUSED_RETRY_MAX_MS)
        refused = { entry: key, tries, until: now() + wait }
        verified = null
        console.error(`[update] ${entry.version} ${why} — not trying it again for ${wait >= 1000 ? `${Math.round(wait / 1000)} s` : `${wait} ms`}`)
      }
      if (verified?.entry !== key) {
        console.log(`[update] newer build available: ${installed} → ${entry.version}`)
        verified = null
        let build: CliBuild
        try {
          build = await downloadBuild(entry, platform, download)
        } catch (error) {
          if (!(error instanceof DigestMismatchError)) throw error
          refuse(`does not match its manifest (${errorKind(error)})`)
          return
        }
        verified = { ...build, entry: key, version: entry.version, canaried: false, ptyProtocol: PLAIN_VERSION_PTY_PROTOCOL, node: undefined }
      }
      if (halted) return
      if (!verified.canaried) {
        // Asked once a build. A canary that could not be written (a full disk) is tried again at the next check, and
        // the Node asked again there fetched its archive each minute while the disk had no room for it.
        if (verified.node === undefined) verified.node = opts.node ? await nodeToMoveTo(opts.node) : null
        let next = verified.node
        if (halted) return
        let result = await runCanary(verified.cliBuf, opts.dir, entry.version, CANARY_TIMEOUT_MS, next ?? managedNodePath(), verified.inboxBuf)
        if (halted) return
        if (next && !result.ok && result.problem !== 'unwritable') {
          // The build or the new Node: asked on the Node the next start runs on without the switch.
          const without = await runCanary(verified.cliBuf, opts.dir, entry.version, CANARY_TIMEOUT_MS, managedNodePath(), verified.inboxBuf)
          if (halted) return
          if (without.ok) {
            console.error(`[update] ${entry.version} does not run on the new Node (${result.ended}) — it goes in on the Node the daemon runs on`)
            recordNodeMigration(opts.dir, 'does-not-run', next)
            next = null
            result = without
          }
        }
        if (!result.ok && result.problem === 'unwritable') {
          console.error(`[update] could not write the canary for ${entry.version} (${result.ended}) — trying again next check`)
          return
        }
        if (!result.ok) { refuse(`failed its canary (${result.ended})`); return }
        verified.canaried = true
        verified.ptyProtocol = result.ptyProtocol
        verified.node = next
      }
      const ready = verified
      // The protocol rule: no CLI that no installed host can serve. Asked at every check, with the bytes kept, so the
      // build goes ahead at the first check after its payload is installed, or once one of that protocol is ready to go
      // in first, in this handover (the pairing rule).
      const short = hostShortOf(ready.ptyProtocol)
      if (short !== null && opts.readyPtyProtocol?.() !== ready.ptyProtocol) { waitForHost(ready.version, ready.ptyProtocol, short); return }
      if (opts.stageWhileJudged === false && unjudgedUpdate(opts.dir, liveSha256(opts.dir, platform))) {
        if (toldWaiting !== ready.version) console.log(`[update] ${ready.version} is ready — waiting for this build to be kept before staging it`)
        toldWaiting = ready.version
        return
      }
      // Downloaded and verified OUTSIDE the lock (that can take a while on a slow link and touches
      // nothing shared); swapped and handed off INSIDE it.
      await withLock(async () => {
        if (halted) return
        // Asked again under the lock: the download and the canary took seconds or minutes since the check
        // above, and the installer or another process may have put a newer build in meanwhile. The next
        // check's gate then refuses it, so this is said once.
        const pointedNow = pointed()
        if (pointedNow !== null && !shouldAutoUpdate(ready.version, pointedNow)) {
          console.log(`[update] ${ready.version} is no longer an update: the installed build is now ${pointedNow}. Nothing was staged.`)
          return
        }
        if (opts.holdStage?.(ready.version)) return
        // The terminal host first, in this same lock hold and handover (spec §5): one restart for both.
        const host = opts.beforeStage ? await opts.beforeStage(ready.ptyProtocol) : null
        const ptyVersion = host?.version ?? null
        // Asked again with the host this build would come up on: the paired one may have failed to go in, or a rollback
        // may have moved the pointer since the check. A host that just went in is known from its canary: its binary,
        // read again now, could fail and count as this CLI's protocol. One that went in is the caller's (`withLock`).
        const shortNow = host ? (ready.ptyProtocol > host.protocol ? host.protocol : null) : hostShortOf(ready.ptyProtocol)
        if (shortNow !== null) { waitForHost(ready.version, ready.ptyProtocol, shortNow); return }
        stage(opts.dir, ready.cliBuf, ready.notifyBuf, ready.version, platform, opts.node?.running ?? null, ready.inboxBuf)
        // Named only now, on the probation the stage began: a rollback puts it back.
        if (ready.node) {
          try { nameNode(ready.node, platform) } catch (error) {
            console.error(`[update] could not name the new Node in current-node (${errorKind(error)}) — ${ready.version} comes up on the Node the daemon runs on`)
            recordNodeMigration(opts.dir, 'cannot-switch')
          }
        }
        done = true
        stop()
        console.log(`[update] staged ${ready.version} — restarting now`)
        await opts.onStaged(ready.version, ptyVersion)
      }).catch((err: unknown) => {
        // A busy lock is not a failed check: the bytes are good and waiting, and the next tick tries
        // the swap again. Say so, or a minute of "check failed" reads as the updater being broken. A lock this CLI did
        // not make is said in fixed words: its `reason` quotes the lock's path and an error's message.
        if (!(err instanceof SpawnLockBusyError)) throw err
        console.log(`[update] ${ready.version} is ready but the daemon spawn lock is ${err.owner ? `held (${describeSpawnLockOwner(err.owner)})` : err.reason ? 'not a lock this CLI made — remove it by hand' : 'held by an unknown process'} — trying again next check`)
      })
    } catch (err) {
      console.error('[update] check failed (will retry):', errorKind(err))
    } finally {
      checking = false
    }
  }

  schedule()
  return { stop: () => { halted = true; stop() } }
}
