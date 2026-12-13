// Codex's harness-device plugin, set up from the devices' own process in each Codex home the dial setup serves:
// installed the first time a pass finds Codex there, replaced only when the folder Codex installed is not the copy this
// CLI carries and no Codex session may run, and left as the person left it where they removed or turned it off. A CLI
// update is no reason by itself: a running Codex session holds the trust it read at its start (codex-rs
// hooks/src/engine/discovery.rs) and fingerprints the folder at each hook, so a folder replaced under it fails every
// hook until it ends, and an equal folder is not touched and runs no `codex` beyond the version flag's `--version`, kept
// for each binary until it changes, and for an hour when it failed or hung. Each home waits its own hour after a
// failure, so one that fails does not run `codex` at every scan while the others go on. Two wait none, as a folder
// Harness changed must not stay untrusted: a step a `codex` command of Harness's held runs again as soon as that command
// ends, and a swap whose trust write failed after its add is trusted at the next pass. A home whose `openharness`
// marketplace is the person's own gets nothing (devices/codexPlugin.ts), and one Harness set up whose marketplace became
// theirs since leaves the record, so `disable` takes nothing out of it.
//
// Codex runs the plugin's hooks unasked only while their trust records hold the installed folder's fingerprint, and
// Codex may reinstall that folder at its start, so each home is looked at at a process's first pass and again whenever
// one of two stats changes: a folder that is the carried copy has its records written when they lack it, with no
// `codex`, and one that differs is added again from Harness's folder, then trusted. One that still differs after that is
// left for Codex to ask the person about, said once until it matches again, and added again only after its hour.
//
// A copy that is on and differs waits, with no time limit, while a Codex process that may run a session runs on this
// computer (devices/codexRunning.ts): which home a process serves cannot be read, so each counts for every home. With
// the Codex app open all day, a change waits until it closes. The TUIs' managed daemon alone holds nothing, as with no
// client and no turn nothing in it fingerprints the folder; a turn it runs with no client holds the swap while its last
// activity (its last hook or its transcript's last change) is under 30 minutes old, so a turn whose Stop never came
// cannot hold it for good. The first 10 minutes after the devices start hold it too: their list of outside agents is in
// memory only and empty after a restart, which is when a change arrives
// (docs/plans/2026-12-07-codex-plugin-daemon-design.md). The old copy's hooks only run `harness device codex <event>`,
// which the current CLI answers for every set ever shipped (deviceClaude/command.spec.ts), so they keep working
// meanwhile. A home with no copy installed has no session to break and is set up at once. The process table is read
// only while such a swap is due, once a pass, and the devices' turns only once it found the daemon alone past those 10
// minutes; the log says when a change starts to wait and for what, when the 30 minutes released a turn's hold, and when
// it was applied, never each pass. A copy whose hooks Codex already fails waits for neither: on Codex 0.173.0 or later
// (not its pre-release) one whose hooks file gives a hook a field Harness's trust hash leaves out
// (devices/codexPluginTrust.ts HASHED_HOOK_KEYS) has no working hook to keep, and is replaced at once, said once.
import { existsSync, realpathSync, statSync, type Stats } from 'node:fs'
import { join } from 'node:path'
import type { ClaudePluginFiles, ClaudePluginSource, ClaudeRun } from '../devices/claudePlugin.js'
import { carriedCodexHash, CODEX_RETRY_MS, codexFailureWords, codexHomeState, codexHooksFailing, codexMarketplace, codexRemove, codexSetUp, codexUpdate, codexVersionNow, installedRoot, type CodexFailure } from '../devices/codexPlugin.js'
import type { TrustWrite } from '../devices/codexPluginTrust.js'
import type { CodexRun } from '../devices/codexRunning.js'
import { CODEX_NOT_SET_UP, listable, MAX_HOMES, SETUP_COUNTS } from '../devices/dialSkillFiles.js'
import { outsideRacyWindow } from '../engines/kit/identityScan.js'
import type { DialCodexPluginState, DialCodexVersion } from '../lib/dialUsageContract.js'

/** What a day's tally counts of the Codex plugin's setup: what Claude Code's counts, a folder left for Codex to ask
 *  about, and a home whose marketplace is the person's own. */
export const CODEX_SETUP_COUNTS = [...SETUP_COUNTS, 'untrusted', 'skipped'] as const
export type CodexSetupCount = typeof CODEX_SETUP_COUNTS[number]

export interface DialCodexPluginSetupDeps {
  platform: NodeJS.Platform
  /** This CLI's version. */
  version: string
  /** Codex as the daemon finds it, pointed at [home]; [shell]: the login shell's PATH read anew for it, which starts that
   *  shell. */
  codex(home: string, shell: boolean): Promise<ClaudeRun | null>
  /** The marketplace folder Claude Code's plugin comes from too, and what cli.js carries for it. */
  plugin: ClaudePluginSource
  /** The Codex homes the skill setup's last pass handled while Codex was on; empty while it is removed. */
  homes(): readonly string[]
  /** A dial attached here once, and `disable` has not removed Codex; read anew at each call. undefined: not known
   *  (dial-skill.json could not be read), and nothing is installed, recorded or undone on it. */
  wanted(): boolean | undefined
  /** dial-setup.json's codexPlugin: a home's real path to the CLI version that last set the plugin up there, or to
   *  CODEX_NOT_SET_UP. */
  recorded(): Readonly<Record<string, string>>
  /** [version] null removes [home]'s entry. false when it could not be saved, or the record holds MAX_HOMES homes and
   *  not [home]. */
  record(home: string, version: string | null): boolean
  /** The plugin at [root] trusted in [home]'s config.toml, only when its fingerprint is [expected]
   *  (devices/codexPluginTrust.ts writePluginTrust). */
  trust(home: string, root: string, expected: string): TrustWrite
  /** Whether a command of Codex's runs, or that cannot be known: what a home's files say then is no answer. Asked right
   *  before a home with a record or an installed folder is looked at once its stats changed, as another process can
   *  start one at any time. */
  held(): Promise<boolean>
  /** Which Codex runs on this computer, Harness's own commands aside (devices/codexRunning.ts readCodexRun); 'live' when
   *  that cannot be told. Asked only while a home's swap is due, once a pass. */
  codexRuns(): Promise<CodexRun>
  /** How long ago, in ms, each Codex agent the devices list as working was last active, by its last hook or its
   *  transcript's last change (devices/codexRunning.ts codexTurnAges; at most 64 stats). Asked only when the daemon alone
   *  runs and the start's grace is over, once a pass. */
  codexTurns(): Promise<readonly number[]>
  /** Waits, for a bounded time, while a command of Codex's that Harness runs, in any process, is within its time: true
   *  once none runs, false when one still runs past its time or past that wait, or the record cannot be read. Never
   *  rejects. */
  free(): Promise<boolean>
  /** One line for the devices' log, in fixed words. */
  log(line: string): void
  now(): number
  count(kind: CodexSetupCount, reason?: string): void
  /** A state a pass left a served home's plugin in, for that state's day flag: once a pass for each state, never a home. */
  pluginState(state: DialCodexPluginState): void
  /** Codex's version as the pass read it, for its day flag: once a pass that reached a home, never a home. */
  codexVersion(version: DialCodexVersion): void
}

/** One pass at a time; never rejects. [attached]: a dial attached this moment. */
export interface DialCodexPluginSetup { pass(attached?: boolean): Promise<void> }

/** As Claude Code's plugin setup: a computer with a dial and no Codex looks for it at every scan, so the login shell's
 *  PATH is read for it this often at most, and at once when a dial attaches. */
const SHELL_MS = 600_000
/** Homes said once a process to have the person's own marketplace, at most: the served list comes and goes (a start
 *  pass lists no scanned home until the next scan), so it is not what bounds them. */
const MAX_SAID = 2 * MAX_HOMES
const COUNTED = { installed: 'set up', updated: 'updated', absent: 'left removed' } as const
/** With only the TUIs' managed daemon left, a Codex turn last active this long ago holds a swap no more: its Stop never
 *  came. */
export const TURN_HOLD_MS = 30 * 60_000
/** With only that daemon left, a swap waits this long after the setup's creation, at the devices' start. */
export const TURN_GRACE_MS = 10 * 60_000
/** Fixed words: the log names no home, path, process or session. */
const WAITS = '[device] codex plugin · update waits · codex may run'
const TURN_WAITS = '[device] codex plugin · update waits · codex turn'
const HOLD_ENDED = '[device] codex plugin · codex turn · hold ended · 30 min'
const APPLIED = '[device] codex plugin · update applied'
const FAILING_APPLIED = '[device] codex plugin · update applied · hooks already failing'
const BUSY_ENDED = '[device] codex plugin · busy ended'
/** What a home's step leaves its pass: the next home; no other home runs `codex` in it, as there is none or it is too
 *  old; or the pass ended, as Codex is no longer wanted or that is not known, or a command of Codex's runs, so nothing
 *  more is installed or trusted. */
type Next = 'go' | 'stop' | 'end'
/** A home looked at leaves its pass a Next, or 'swapped': a `codex` step there did its work, and it is looked at once
 *  more. One whose step failed is not: within its hour that does nothing, and with none it would run the step again. */
type Looked = Next | 'swapped'
/** What holds a swap that is due, as the log says it. */
type Wait = typeof WAITS | typeof TURN_WAITS
/** A home's stats as a look took them. [kept]: whether a later look that finds the same may skip the home. */
interface Stamp { stats: string; kept: boolean }

export function createDialCodexPluginSetup(deps: DialCodexPluginSetupDeps): DialCodexPluginSetup {
  /** When the start's grace began: the setup is created as the devices start. */
  const startedAt = deps.now()
  let running = false
  let shellAt = -Infinity
  /** The homes as last listed, and those by real path. */
  let listed: readonly string[] = []
  let served: string[] = []
  /** The carried copy's fingerprint, worked out once a process; null in a run from the sources, which carries none. */
  let carried: string | null | undefined
  /** When each home last failed, or was found gone or the person's own: each waits its own hour. */
  const waitFrom = new Map<string, number>()
  /** When `codex` last answered older than MIN_CODEX: one binary serves every home, so none runs it within that hour. */
  let tooOldAt = -Infinity
  /** Each home's installed folder and config.toml as last looked at; it leaves with the home's entry. */
  const stamps = new Map<string, string>()
  /** Homes whose folder was said to differ from the carried copy after an add, until it matches again. */
  const differs = new Set<string>()
  /** Homes said to have the person's own marketplace. */
  const own = new Set<string>()
  let fullSaid = false
  /** Homes a `disable` that landed during their install left the plugin in, as its removal failed, and homes whose
   *  `plugin add` was left and can end after a `disable`: removed at the passes after their hour while Codex is not
   *  wanted, as nothing else would take out what this setup put in. Only a setup that is done since owes nothing: a
   *  `disable` finds the plugin by itself. */
  const owed = new Set<string>()
  /** Whether held(), or a step of this pass, met a command that is not over or could not be recorded. */
  let heldNow = false
  /** Whether that was held() or a step's command that runs, not a step's command that could not be recorded: the pass
   *  runs again once Codex's turn is free. held() cannot tell a record it cannot read from a command, and free() then
   *  answers false at once. */
  let turnHeld = false
  /** Whether free() is waited for: one wait at a time. */
  let freeing = false
  /** This pass's wanted(), read once a home needs it. */
  let wantedNow: boolean | undefined
  /** Whether a step of this pass found no `codex`, or one too old: no other home runs one in it. */
  let stopped = false
  /** What holds this pass's swaps (hold()), asked at its first home whose swap is due. */
  let holdNow: Promise<Wait | null> | undefined
  /** Whether that answer found every Codex turn last active TURN_HOLD_MS ago or more: the bound released their hold. */
  let released = false
  /** Homes whose swap waits for what holds it; each one's stamp is its stats as the wait began. */
  const waits = new Set<string>()
  /** The log's last line of a wait, until it said the wait ended: what it waits for, or that a turn's hold ended. */
  let said: Wait | typeof HOLD_ENDED | undefined
  /** Whether a `plugin add` replaced an installed copy that differed, the swap a wait is for, since the log said a swap
   *  waits. A home with no copy is set up at once, and its add applies no waiting change. */
  let applied = false
  /** When a step first met Codex busy, while no pass since found its turn free. A command past its time is not waited
   *  for, so each pass meets it again: busy is counted once as it starts and said once as it ends, never each pass. */
  let busySince: number | undefined
  /** The state each home's plugin was last left in (docs/plans/2026-12-07-codex-plugin-daemon-design.md, "Measure (ii)"):
   *  one a pass does not decide again tells it again. A home with none tells nothing; it leaves with the home's entry. */
  const states = new Map<string, DialCodexPluginState>()
  /** Codex's version as this process last read it: a read that was not started tells nothing new. */
  let version: DialCodexVersion | undefined

  const wait = (home: string): void => {
    // Only hours not yet up are kept, so the map holds no more homes than can fail within one.
    for (const [other, at] of waitFrom) if (deps.now() - at >= CODEX_RETRY_MS) waitFrom.delete(other)
    waitFrom.set(home, deps.now())
  }
  const keep = (home: string, stamp: Stamp): void => {
    if (stamp.kept) stamps.set(home, stamp.stats)
  }
  const waiting = (home: string): boolean => {
    const at = waitFrom.get(home)
    return at !== undefined && deps.now() - at < CODEX_RETRY_MS
  }
  /** Fixed words, never Codex's own line, which can name the home's folder. */
  const failed = (home: string, reason: string): void => {
    deps.count('failed', reason)
    wait(home)
    states.set(home, 'failed')
  }
  /** A Codex older than MIN_CODEX is no failure: nothing is counted for it, and it stops the step, asked again after its
   *  hour. A step a command of Codex's held, Harness's own, and a swap whose trust write failed after its add wait no
   *  hour: the first runs again once that command ends, the second at the next pass, as a folder Harness changed must
   *  not stay untrusted for an hour. One that could not be recorded keeps its hour, as the record may stay unwritable. */
  const stepFailed = (home: string, failure: CodexFailure): Next => {
    if (failure.step === 'unsupported') {
      tooOldAt = deps.now()
      return 'stop'
    }
    if (failure.whole) heldNow = true
    const turn = failure.reason === 'busy' || failure.reason === 'still running'
    if (turn) turnHeld = true
    if (failure.reason === 'busy') {
      if (busySince === undefined) {
        busySince = deps.now()
        deps.count('failed', 'busy')
      }
    } else if (turn || (failure.added && failure.step === 'trust')) deps.count('failed', codexFailureWords(failure))
    else failed(home, codexFailureWords(failure))
    // What Harness's own command held is left in no state until it runs, once that command ends; a trust write that
    // failed after its add waits no hour, and is failed all the same.
    if (turn) states.delete(home)
    else if (failure.added && failure.step === 'trust') states.set(home, 'failed')
    return 'go'
  }
  const held = async (): Promise<boolean> => {
    if (!heldNow && await deps.held()) heldNow = turnHeld = true
    return heldNow
  }
  const tooOld = (): boolean => deps.now() - tooOldAt < CODEX_RETRY_MS
  /** What a stop of this pass, or a `codex` too old within its hour, leaves each home it skips in: a pass stops only for
   *  one too old or none found, a cause of its own (not on the login shell's PATH), never a step that failed. */
  const stopState = (): DialCodexPluginState => tooOld() ? 'too_old' : 'no_codex'

  const trusted = (home: string, matched: boolean): void => {
    if (matched) differs.delete(home)
    else if (!differs.has(home)) {
      differs.add(home)
      deps.count('untrusted', 'differs')
    }
  }

  /** [home]'s entry dropped, as it is gone or its marketplace is the person's own; the home then waits its hour. */
  const drop = (home: string): void => {
    stamps.delete(home)
    differs.delete(home)
    waits.delete(home)
    if (Object.hasOwn(deps.recorded(), home) && !deps.record(home, null)) failed(home, 'record')
    else wait(home)
    // What it was left in holds no more: a gone home tells nothing, and skipOwn tells one that is the person's own.
    states.delete(home)
  }

  const skipOwn = (home: string): void => {
    if (!own.has(home) && own.size < MAX_SAID) {
      own.add(home)
      deps.count('skipped', 'own marketplace')
    }
    drop(home)
    states.set(home, 'own_marketplace')
  }

  /** Whether the record has room for one more home: gone homes leave a full one first. */
  const room = (): boolean => {
    if (Object.keys(deps.recorded()).length < MAX_HOMES) return true
    for (const home of Object.keys(deps.recorded())) if (!existsSync(home)) drop(home)
    return Object.keys(deps.recorded()).length < MAX_HOMES
  }

  /** Whether [home] has an entry, or room for one: installed and not recorded, the plugin would be set up again at each
   *  pass, and `disable` would leave it there. */
  const recordable = (home: string): boolean => {
    if (Object.hasOwn(deps.recorded(), home) || room()) return true
    if (!fullSaid) deps.count('failed', 'full')
    fullSaid = true
    wait(home)
    states.set(home, 'failed')
    return false
  }

  /** In memory first: wanted() reads dial-skill.json, which a pass that sets nothing up never reads. [home] is left in no
   *  state while Codex is not wanted, or that is not known. */
  const wants = (home: string): boolean => {
    if (wantedNow ??= deps.wanted() === true) return true
    states.delete(home)
    return false
  }

  /** Whether a lookup reads the login shell's PATH: at once at an attach, else at most every SHELL_MS. */
  const shellNow = (attached: boolean): boolean => {
    const shell = attached || deps.now() - shellAt >= SHELL_MS
    if (shell) shellAt = deps.now()
    return shell
  }

  /** The listed homes by real path, worked out again only when the list changed: each once, and only what a record may
   *  hold. One that does not resolve is not there to set up. */
  function serve(): void {
    const homes = deps.homes()
    if (homes.length === listed.length && homes.every((home, at) => home === listed[at])) return
    listed = [...homes]
    const real = new Set<string>()
    for (const home of homes) {
      const path = realPath(home)
      if (path !== null && listable(path)) real.add(path)
    }
    served = [...real]
  }

  /** [work] with Codex pointed at [home]; no `codex` stops the step with nothing counted, so it is asked again at the next
   *  pass. A throw fails that home alone. */
  async function withCodex(home: string, lookup: (home: string) => Promise<ClaudeRun | null>, work: (run: ClaudeRun) => Promise<Looked>): Promise<Looked> {
    try {
      const run = await lookup(home)
      return run ? await work(run) : 'stop'
    } catch {
      failed(home, 'error')
      return 'go'
    }
  }

  /** [home] owed, and recorded: a `disable` and the uninstall find what is in it, or gets in, once this process is gone,
   *  and what it owes with it. */
  const owe = (home: string): void => {
    owed.add(home)
    if (!Object.hasOwn(deps.recorded(), home) && !deps.record(home, CODEX_NOT_SET_UP)) deps.count('failed', 'record')
  }

  async function undo(home: string, run: ClaudeRun): Promise<Next> {
    const removed = await codexRemove({ run, home, platform: deps.platform })
    if (removed.ok) {
      owed.delete(home)
      // One never set up leaves the record; one that was keeps its version, and the plugin stays out of it.
      if (deps.recorded()[home] === CODEX_NOT_SET_UP && !deps.record(home, null)) failed(home, 'record')
      return 'go'
    }
    owe(home)
    return stepFailed(home, removed)
  }

  async function undoStep(lookup: (home: string) => Promise<ClaudeRun | null>): Promise<void> {
    const due = [...owed].filter((home) => !waiting(home))
    // Wanted again, such a home is set up as any other, and owed until that is done.
    if (!due.length || tooOld() || deps.wanted() !== false) return
    for (const home of due) {
      // Its marketplace became the person's own since: a plugin there is theirs, and nothing is owed.
      if (codexMarketplace(home, deps.plugin.folder) === 'own') {
        owed.delete(home)
        skipOwn(home)
        continue
      }
      if (await withCodex(home, lookup, (run) => undo(home, run)) !== 'go') return
    }
  }

  /** [replaces]: the add replaces an installed copy that is on and differs: 'held', one a wait may have held back, or
   *  'failing', one whose hooks all failed already, which no hold held back. */
  async function setUp(home: string, run: ClaudeRun, files: ClaudePluginFiles, replaces?: 'held' | 'failing'): Promise<Looked> {
    const install = { run, home, platform: deps.platform, folder: deps.plugin.folder, files }
    const version = deps.recorded()[home]
    const done = version === undefined || version === CODEX_NOT_SET_UP ? await codexSetUp(install) : await codexUpdate(install)
    // A step that failed after the add left the plugin in the home: it is recorded or undone as one set up, so the add
    // does not run again each hour, and `disable` finds it.
    if (!done.ok && !done.added) {
      // Any other call that was left puts nothing in.
      if (done.left && done.step === 'install') owe(home)
      return stepFailed(home, done)
    }
    owed.delete(home)
    if (done.ok && done.outcome === 'own') {
      skipOwn(home)
      return 'go'
    }
    // A `disable` that landed while the install or the update ran found nothing to take out here yet: it is taken out
    // now, and nothing recorded. One not known is neither: a moment's read error never removes a plugin the person keeps.
    // Either ends the pass, as the next home would be set up for a dial no longer known to want it.
    const still = deps.wanted()
    const added = !done.ok || done.outcome !== 'absent'
    if (still === false && added) await undo(home, run)
    if (still !== true) return 'end'
    if (added && replaces === 'held') applied = true
    if (added && replaces === 'failing') deps.log(FAILING_APPLIED)
    if (!deps.record(home, deps.version)) {
      failed(home, 'record')
      return 'go'
    }
    // Stats taken now could hold a change made since the install wrote: the home is looked at again as it is, after its
    // hour for a step that failed.
    stamps.delete(home)
    if (!done.ok) return stepFailed(home, done)
    deps.count(COUNTED[done.outcome])
    if (done.outcome === 'absent') return 'swapped'
    trusted(home, done.trusted)
    // Codex's copy is still not the carried one, and the next add would give the same: it waits its hour, not a pass.
    if (!done.trusted) {
      wait(home)
      states.set(home, 'not_trusted')
    }
    return 'swapped'
  }

  /** What holds the swaps that are due: a Codex that may run a session; with only the TUIs' managed daemon, the start's
   *  grace or a Codex turn last active within TURN_HOLD_MS; else nothing. */
  async function hold(): Promise<Wait | null> {
    const runs = await deps.codexRuns()
    if (runs !== 'daemon') return runs === 'live' ? WAITS : null
    if (deps.now() - startedAt < TURN_GRACE_MS) return TURN_WAITS
    const ages = await deps.codexTurns()
    if (ages.some((age) => age < TURN_HOLD_MS)) return TURN_WAITS
    released = ages.length > 0
    return null
  }

  /** Whether every hook of [home]'s installed copy already fails under the Codex its lookup finds (codexHooksFailing);
   *  no `codex`, or a lookup that throws, is not known. */
  async function hooksFailing(home: string, lookup: (home: string) => Promise<ClaudeRun | null>): Promise<boolean> {
    try {
      const run = await lookup(home)
      return run !== null && await codexHooksFailing(home, run)
    } catch {
      return false
    }
  }

  /** [home] brought to the carried copy with `codex`: set up where it is not yet, updated where it is. [stamp]:
   *  [home]'s stats, given for a copy that is installed, on and differs, which a running session may be fingerprinting:
   *  that swap waits while something holds it, and until then only [home]'s stats and the pass's one answer are read. */
  async function swap(home: string, lookup: (home: string) => Promise<ClaudeRun | null>, stamp?: Stamp): Promise<Looked> {
    if (stopped || tooOld()) {
      states.set(home, stopState())
      return 'go'
    }
    if (!wants(home) || !recordable(home)) return 'go'
    // A copy whose every hook Codex already fails has no session to protect: no hold delays its swap, else the
    // computers with Codex open all day would recover last. The cost: a session of a Codex before 0.173.0 on that home
    // (another binary), whose hooks still ran, loses them until it restarts.
    let failing = false
    if (stamp !== undefined && await (holdNow ??= hold()) && !(failing = await hooksFailing(home, lookup))) {
      waits.add(home)
      keep(home, stamp)
      states.set(home, 'update_waiting')
      return 'go'
    }
    // Whatever the step leaves, the home is looked at afresh: one that waited kept its stamp.
    const waited = waits.delete(home)
    stamps.delete(home)
    // The carried copy's fingerprint was worked out from it, so this build carries it.
    const replaces = failing ? 'failing' : stamp !== undefined ? 'held' : undefined
    const next = await withCodex(home, lookup, (run) => setUp(home, run, deps.plugin.files()!, replaces))
    if (next === 'stop') {
      stopped = true
      states.set(home, stopState())
      // No `codex`, or one too old, ran nothing: a swap that waited still waits, and is not said to wait again.
      if (waited && stamp !== undefined) {
        waits.add(home)
        keep(home, stamp)
      }
    }
    return next
  }

  /** [home] out of its hour, looked at when two stats changed since it last was, or at this process's first pass. A
   *  file edited in place may change neither and is not seen here: Codex refuses that folder itself. */
  async function look(home: string, expected: string, lookup: (home: string) => Promise<ClaudeRun | null>): Promise<Looked> {
    if (waiting(home)) return 'go'
    const root = installedRoot(home)
    // Before the stats, as a folder time is compared with it.
    const lookedAt = Date.now()
    // Before the fingerprint: a change after it is a change the next pass sees.
    const stats = statOf(root)
    const folder = stampOf(stats)
    // A folder changed within RACY_WINDOW_MS of this look can change again and keep every stat: a Windows folder's size
    // is 0 and its times move per ~15.6 ms tick, and #4919's probe missed 494 of 500 additions (#4924). Its stamp is not
    // kept, so the next pass looks again, until the folder is that old. Wall-clock time, as the folder's is.
    const stamp: Stamp = {
      stats: `${folder} ${stampOf(statOf(join(home, 'config.toml')))}`,
      kept: typeof stats === 'string' || outsideRacyWindow(stats.mtimeMs, lookedAt),
    }
    if (stamp.stats === stamps.get(home)) return waits.has(home) ? swap(home, lookup, stamp) : 'go'
    const version = deps.recorded()[home]
    const set = version !== undefined && version !== CODEX_NOT_SET_UP
    // While Codex is held nothing is said, dropped or written of a home with files to read, and their stats are still
    // changed at the next pass. One with neither a record nor a folder is set up by `codex` commands, which wait for
    // their own turn.
    if ((set || folder !== 'none') && await held()) return 'end'
    // A stat changed: a home that waited may now be off, removed or the carried copy; it waits again only if it differs.
    waits.delete(home)
    if (!existsSync(home)) {
      drop(home)
      return 'go'
    }
    const config = codexHomeState(home, deps.plugin.folder)
    if (config !== 'unknown' && config.marketplace === 'own') {
      // A plugin there is theirs, and nothing is owed.
      owed.delete(home)
      skipOwn(home)
      return 'go'
    }
    const on = config !== 'unknown' && config.plugin === 'on'
    if (on && folder !== 'none' && folder !== 'unread') {
      // Whatever trust says, a home not set up here gets a record, as a setup does: Codex wanted, and room for it.
      if (!set && (!wants(home) || !recordable(home))) return 'go'
      const trust = deps.trust(home, root, expected)
      if (!trust.ok && trust.kind === 'differs') return swap(home, lookup, stamp)
      if (!trust.ok) {
        // Checked again after its hour, whatever the stats say then.
        stamps.delete(home)
        failed(home, codexFailureWords({ step: 'trust', reason: trust.kind }))
        return 'go'
      }
      trusted(home, true)
      if (!set) {
        // The carried copy, on and trusted, is what an install leaves: nothing is owed, and `disable` finds it.
        owed.delete(home)
        if (!deps.record(home, deps.version)) {
          failed(home, 'record')
          return 'go'
        }
        deps.count('set up')
      }
      // A write changed config.toml since its stat, and a stat taken now could hold another writer's change too: the
      // stamp is left, so the next pass checks the file as it is then.
      if (!trust.changed) keep(home, stamp)
      states.set(home, 'on_trusted')
      return 'go'
    }
    // Not set up yet, or Codex's copy is gone while the plugin is on.
    if (!set || (on && folder === 'none')) return swap(home, lookup)
    // A plugin the person turned off or removed, or a folder or config.toml that cannot be read, is left as it is until a
    // stat changes again, and a folder said to differ is said again once it is back on.
    differs.delete(home)
    keep(home, stamp)
    // One whose files cannot be read is in no state it can tell.
    if (config === 'unknown' || folder === 'unread') states.delete(home)
    else states.set(home, 'absent')
    return 'go'
  }

  /** The served homes the pass reached: one that ended it, and those after it, are left as they were. */
  async function step(expected: string, lookup: (home: string) => Promise<ClaudeRun | null>): Promise<readonly string[]> {
    for (const [at, home] of served.entries()) {
      let next = await look(home, expected, lookup)
      // Its stats are taken before a check, as any home's: what the step left, or another writer changed since, is
      // checked in this pass.
      if (next === 'swapped') next = await look(home, expected, lookup)
      if (next === 'end') return served.slice(0, at)
    }
    return served
  }

  /** The log follows one state, a swap waiting and for what: said when a pass leaves a home waiting for another than
   *  what was said, and left with a line only when a copy was replaced since. [heldBy]: this pass's answer, none where
   *  no swap was due; homes it held none of, which an end or a stop left waiting, wait as was said. The 30 minutes
   *  releasing a turn's hold is said once, as it changes what the wait is for. A wait that ends as the person turned the
   *  plugin off or removed it ends silently. A pass that Harness's own `codex` command held leaves it as it is: what that
   *  command held, a swap that waited too, runs once it ends, and is said then. */
  function tell(heldBy: Wait | null | undefined): void {
    const say = (line: NonNullable<typeof said>): void => {
      deps.log(line)
      said = line
    }
    if (released && said === TURN_WAITS) say(HOLD_ENDED)
    if (waits.size) {
      if (heldBy && heldBy !== said) {
        if (said === undefined) applied = false
        say(heldBy)
      }
    } else if (said !== undefined && !turnHeld) {
      if (applied) deps.log(APPLIED)
      said = undefined
    }
  }

  /** The pass again as soon as Codex's turn is free, not at the next scan: the step held may be the trust write a folder
   *  Harness changed waits for, and a session that starts meanwhile keeps the old trust for its life. A command past its
   *  time is not waited for: free() says so at once, and the next pass finds it ended. */
  function whenFree(): void {
    freeing = true
    void deps.free().then((free) => {
      freeing = false
      if (free) void setup.pass()
    })
  }

  const setup: DialCodexPluginSetup = {
    async pass(attached = false) {
      if (running) return
      running = true
      heldNow = false
      turnHeld = false
      wantedNow = undefined
      stopped = false
      holdNow = undefined
      released = false
      // One answer a pass, so each home's lookup reads the login shell's PATH alike.
      let shell: boolean | undefined
      /** The pass's last lookup: one binary serves every home, so Codex's version is read through it. */
      let found: Promise<ClaudeRun | null> | undefined
      const lookup = (home: string): Promise<ClaudeRun | null> => found = deps.codex(home, shell ??= shellNow(attached))
      try {
        await undoStep(lookup)
        serve()
        if (!served.length) return
        if (carried === undefined) {
          const files = deps.plugin.files()
          carried = files && carriedCodexHash(files, deps.platform)
        }
        // A run from the sources carries no plugin: nothing is set up, trusted or counted.
        if (carried === null) return
        const reached = await step(carried, lookup)
        tell(await holdNow)
        // Each pass tells again: a flag is a day's, and a home with nothing changed is looked at only once a process.
        for (const state of new Set(reached.flatMap((home) => states.get(home) ?? []))) deps.pluginState(state)
        // Read each pass, as a home whose copy is current runs no step: one binary serves every home, and its answer is
        // kept until the binary changes, so this runs one `--version` a binary, and one an hour while it fails or hangs
        // (codexVersionNow). Through a step's lookup, else one more. A home whose marketplace is the person's own gets
        // nothing, not even this. A lookup that throws tells nothing new, as a read that was not started.
        const asked = reached.find((home) => states.get(home) !== 'own_marketplace')
        if (asked !== undefined) {
          version = await (found ?? lookup(asked)).then(codexVersionNow, () => undefined) ?? version
          if (version) deps.codexVersion(version)
        }
      } catch {
        deps.count('failed', 'error')
      } finally {
        running = false
        if (busySince !== undefined && !turnHeld) {
          deps.log(`${BUSY_ENDED} · ${took(deps.now() - busySince)}`)
          busySince = undefined
        }
        if (turnHeld && !freeing) whenFree()
      }
    },
  }
  return setup
}

/** [path]'s stats; one that is missing or cannot be read is a word of its own. */
function statOf(path: string): Stats | 'none' | 'unread' {
  try {
    return statSync(path, { throwIfNoEntry: false }) ?? 'none'
  } catch {
    return 'unread'
  }
}

/** What a change of a path changes: its device, inode, size and time, or the word for one missing or unread. */
function stampOf(stats: Stats | 'none' | 'unread'): string {
  return typeof stats === 'string' ? stats : `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}`
}

/** [ms] in whole seconds under a minute, else in whole minutes. */
function took(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min`
}

/** [path] through its links; null when it does not resolve. */
function realPath(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}
