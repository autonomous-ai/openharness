// The dial skill in every home an engine's sessions use, set up from the devices' own process once a dial has attached
// on this computer, or another machine of the account showed one (docs/plans/2026-12-17-notify-across-machines-design.md
// §3): before that no home is looked at. It writes the daemon's own, adopted and Orca's account homes at
// the service's start and at each attach, a default home made since at the next scan, and each Codex home the open
// scan finds a session in, but a temporary one (codexTemporaryHome.ts).
// Each skills folder it writes is in dial-setup.json, its own record, so a `disable` finds it,
// and a moment that reads the engine removed takes them out again itself, which catches up on a `disable` a write
// raced. A recorded folder is written once: after that only Harness's own file is brought current, and one the person
// removed stays so. Claude Code's homes are written while its plugin reads on, or while Harness runs a Claude agent of
// its own (docs/plans/2026-11-22-needs-you-notify-design.md).
import { realpathSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ownDirectory, readClaudePlugin, refreshSkill, removeSkill, skillsFolderOf, writeSkill, type DropFailed } from '../devices/dialSkill.js'
import { DIAL_SKILL_FILE, MAX_HOMES, listable, readSetup, readWritten, writeSetup, type DialEngine, type DialRemoved, type DialSetupRecord, type Read, type SetupCount } from '../devices/dialSkillFiles.js'
import { rolloutHome, takesOwner, type RolloutOwner } from './codexRolloutHome.js'
import { samePath, underRoot, type TemporaryRoots } from './codexTemporaryHome.js'

/** Whether the core lists a Claude Code agent of Harness's on this computer: one listed, none, or not known yet. */
export type ClaudeAgents = 'listed' | 'none' | 'unknown'

export interface DialHomeSetupDeps {
  dataDir: string
  uid: number
  /** The daemon's own homes: dirname(env.CLAUDE_PROJECTS_DIR), env.CODEX_HOME. */
  claudeHome: string
  codexHome: string
  /** The adopted homes (lib/engineHomes.ts movedEngineHomes) and Orca's account homes (devices/orcaHomes.ts), read at
   *  each start pass. */
  adopted(): { claude: string[]; codex: string[] }
  /** The folders a home the scan found is left alone in, worked out once a process start. */
  temporary: TemporaryRoots
  /** dial-skill.json's removals, read anew at each call. */
  removed(): Read<DialRemoved>
  /** Whether the core lists a Claude Code agent of Harness's on this computer; 'unknown' before the devices' first view
   *  of the core's agents. */
  claudeAgents(): ClaudeAgents
  /** A monotonic clock in ms. */
  now(): number
  /** One event in the day's tally; [reason] a fixed word, never a path. */
  count(engine: DialEngine, kind: SetupCount, reason?: string): void
  log(line: string): void
  /** Whether another linked machine of the account shows a dial now (lib/accountDial.ts), read at each start. */
  accountDial(): boolean
}

export interface DialHomeSetup {
  /** The devices service started, or a read of Orca's account homes changed them: each pass writes every home `adopted`
   *  names, and a home already holding the skill is written nothing. */
  started(): void
  /** The first dial of the fleet attached. */
  attached(): void
  /** Another machine of the account showed a dial: as attached(), but recorded as the account's, never as one here.
   *  Whether it was recorded now: once it is, the dials coming and going on the list set nothing up anew. */
  accountDialSeen(): boolean
  /** The open scan read these owners. */
  scanned(owners: Iterable<RolloutOwner>): void
  /** A dial attached here once or another machine of the account showed one, and `disable` has not removed [engine];
   *  undefined when dial-skill.json is there but
   *  could not be read, so whether it did is not known. */
  wanted(engine: DialEngine): boolean | undefined
  /** The CLI version that last set the plugin up or brought it current; undefined: never on this computer. */
  plugin(): string | undefined
  /** false when the record could not be saved. */
  recordPlugin(version: string): boolean
  /** The Orca homes the devices turned the plugin on in, by real path. */
  pluginHomes(): readonly string[]
  /** Replaces that list and saves the whole record; false when it could not be saved, and the list is as before. */
  recordPluginHomes(homes: string[]): boolean
  /** Whether a dial attached here once, and the CLI version that last set Harness's VS Code extension up or found it
   *  (vscodeExtensionSetup.ts); undefined until the record could be read, so nothing is saved over one not known. */
  vscode(): { dial: boolean; version?: string } | undefined
  /** false when the record could not be saved. */
  recordVscode(version: string): boolean
  /** As vscode(), for the extension in Cursor, which keeps its own version: either editor may be there alone. */
  cursor(): { dial: boolean; version?: string } | undefined
  /** false when the record could not be saved. */
  recordCursor(version: string): boolean
  /** Whether a dial attached here once, the version of Orca's plugin that last set it up or found it removed, and the
   *  version held for asking more access; undefined until the record could be read. */
  orca(): { dial: boolean; version?: string; held?: string } | undefined
  /** false when the record could not be saved, and the record is as before. */
  recordOrca(version: string): boolean
  /** As recordOrca(), for the held version. */
  recordOrcaHeld(version: string): boolean
  /** The Codex homes the last pass handled while Codex was on: the default, the adopted and Orca's, and each a scan
   *  found; empty while Codex is removed. */
  codexHomes(): readonly string[]
  /** A Codex home's real path to the CLI version that last set Harness Device's plugin up there, or to
   *  CODEX_NOT_SET_UP. */
  codexPlugin(): Readonly<Record<string, string>>
  /** [version] null removes [home]'s entry. false when the record could not be saved, or already holds MAX_HOMES homes
   *  and not [home], and the record is as before. */
  recordCodexPlugin(home: string, version: string | null): boolean
}

type Counts = Record<DialEngine, { wrote: number; removed: number; failed: number }>
/** What became of one home: written, found holding a skill, or left as the person made it (`done`); given none for a
 *  reason the next try would meet again (`refused`); or the engine read removed and was handled as off, or read not
 *  known yet and left as it is (`off`). */
type Outcome = 'done' | 'refused' | 'off'

const ENGINES: readonly DialEngine[] = ['claude', 'codex']
const OTHER: Record<DialEngine, DialEngine> = { claude: 'codex', codex: 'claude' }

/** Lines a run says once: the refused shape, a temporary home, a full list per engine, and each refused home, so the log
 *  stays bounded. */
const MAX_SAID = 2 * MAX_HOMES
/** A home that could not be written waits this long before a scan tries it again. */
const RETRY_MS = 3_600_000
/** How long the core must list no Claude agent before that none is acted on: the open scan's interval
 *  (services/devices.ts OPEN_SCAN_MS), so at least one scan apart. A core that starts or restarts lists none of its
 *  agents until it has restored them, and a moment runs two passes within milliseconds. */
const NONE_HELD_MS = 60_000
/** Passes further apart than two scans saw nothing of the core between them (no dial attached, so no scan): a none read
 *  after such a gap starts its wait over, as a dial that attaches while a restarted core restores its agents reads a
 *  new none, not the one read before the dial went. */
const NONE_GAP_MS = 2 * NONE_HELD_MS

/** dial-skill.json is there but could not be read: what was removed is not known, so the pass stops, writing nothing
 *  more. */
class RemovalsUnread extends Error {}

export function createDialHomeSetup(deps: DialHomeSetupDeps): DialHomeSetup {
  const removedFile = join(deps.dataDir, DIAL_SKILL_FILE)
  const settingsFile = join(deps.claudeHome, 'settings.json')
  // lsof names a rollout by its real path, so the data dir is too: it can be reached through a link (macOS's /var is
  // /private/var).
  const realDataDir = realOr(deps.dataDir)
  const defaultHome: Record<DialEngine, string> = { claude: deps.claudeHome, codex: deps.codexHome }
  // The devices process is the record's one writer: it is read at the start and at an attach, and saved whole.
  let record: DialSetupRecord = { dial: false, homes: { claude: [], codex: [] }, pluginHomes: [] }
  /** Whether a read gave the record: before one, the record above is a stand-in, which no save may be made from. */
  let known = false
  /** Homes done while their engine was on: a scan passes them with a set lookup. */
  const handled: Record<DialEngine, Set<string>> = { claude: new Set(), codex: new Set() }
  /** Homes, and recorded folders, given no skill for a reason the next try would meet again (no skills folder, a full
   *  list, a write that failed), each with when: passed the same way, through a start or an attach too, until its own
   *  hour is up or an engine is turned off or on. */
  const refused = new Map<string, number>()
  /** Whether each engine was on at the last start pass. */
  let onBefore = ''
  /** Engines on at the last pass: a scan looks at their default home, and Codex's at its sessions' homes, without
   *  reading whether they still are, which only a changed stamp can change. */
  const onAtPass = new Set<DialEngine>()
  /** Whether the last start pass read Claude Code held: a scan that still finds it so says it once a run, as a start
   *  before the core's agents are read is no news. */
  let claudeHeld = false
  /** Recorded folders counted left removed in this run, by engine. */
  const leftCounted = new Set<string>()
  /** Engines whose removal was counted, until one is read not removed: dial-skill.json written again for another
   *  removal (VS Code's, the other engine's) or by a second disable is not a new one. */
  const removalCounted = new Set<DialEngine>()
  const said = new Set<string>()
  let stamp = ''
  /** The Codex homes the person or Orca chose: never temporary. As the last start pass read them. */
  let chosen: string[] = [deps.codexHome]

  /** Claude Code's plugin as last read: settings that say nothing (half written, edited by hand) change nothing, so a
   *  moment's bad file does not take the skill out. Off until a read says on. */
  let pluginOn = false
  /** Whether the person turned the plugin off, latched with it: their no wins over a Harness Claude agent. */
  let turnedOff = false
  /** The core's Claude agents as last known. A Harness Claude agent brings Claude Code's skill without waiting for the
   *  plugin, whose install runs `claude` and reaches GitHub, and can hang on either. Not known before the devices' first
   *  view of the core's agents: read as none then, a devices start with the plugin off would strip the skill a Harness
   *  agent brought. So not known turns nothing on and nothing off, and a read that does not know keeps what was known.
   *  A none is taken only once it has held NONE_HELD_MS: until then the answer before it stands. */
  let agents: ClaudeAgents = 'unknown'
  /** When a read first said none since the last that listed one, and when the last said none; undefined while the core
   *  lists one. */
  let noneSince: number | undefined
  let noneLast = 0

  /** Read only inside a pass. */
  const removedNow = (): DialRemoved => {
    const removed = deps.removed()
    if (removed.unread) throw new RemovalsUnread()
    return removed
  }

  /** Read once a pass and kept with the stamp, so one pass never flips halfway: the first Claude agent made in the app,
   *  or the last one gone, is a new stamp, and the next scan runs the start pass again. */
  const readAgents = (): void => {
    const read = deps.claudeAgents()
    if (read === 'unknown') return
    if (read === 'listed') {
      noneSince = undefined
      agents = 'listed'
      return
    }
    const now = deps.now()
    if (noneSince === undefined || now - noneLast > NONE_GAP_MS) noneSince = now
    noneLast = now
    if (now - noneSince >= NONE_HELD_MS) agents = 'none'
  }

  /** Read only once a dial is recorded: a pass never runs before. 'held': Claude Code's answer is not known yet, and its
   *  homes are left exactly as they are, nothing written and nothing removed. */
  const on = (engine: DialEngine): boolean | 'held' => {
    if (removedNow()[engine] === true) return false
    removalCounted.delete(engine)
    if (engine === 'codex') return true
    const state = readClaudePlugin(settingsFile)
    if (state !== 'unknown') {
      pluginOn = state === 'on'
      turnedOff = state === 'turned-off'
    }
    if (turnedOff) return false
    if (pluginOn || agents === 'listed') return true
    return agents === 'none' ? false : 'held'
  }

  /** A file's inode, size and time, so a rewrite is a new stamp whatever it holds. */
  const stampOf = (file: string): string => {
    try {
      const info = statSync(file)
      return `${info.ino} ${info.size} ${info.mtimeMs}`
    } catch {
      return 'missing'
    }
  }

  /** dial-skill.json and Claude Code's settings as of now, and the core's Claude agents as last read: a removal then
   *  enable between two scans, the plugin uninstalled through /plugin, or the last Harness Claude agent gone, is a new
   *  stamp. */
  const stampNow = (): string => `${stampOf(removedFile)} ${stampOf(settingsFile)} ${agents}`

  const sayOnce = (key: string, line: string): void => {
    if (said.has(key) || said.size >= MAX_SAID) return
    said.add(key)
    deps.log(line)
  }

  /** Harness's older file under the other engine's name that stayed, said once a run: every pass after tries it again. */
  const dropFailed: DropFailed = (name, code) => sayOnce(`drop ${name}`, `dial skill: old ${name} not removed (${code})`)

  /** A recorded folder the person emptied, counted once a run: every pass after leaves it so. */
  const leftRemoved = (engine: DialEngine, skills: string): void => {
    const key = `${engine} ${skills}`
    if (leftCounted.has(key) || leftCounted.size >= MAX_SAID) return
    leftCounted.add(key)
    deps.count(engine, 'left removed')
  }

  /** While its plugin reads on, Claude Code's setup is the plugin's, which the plugin's own pass counts: its skill only
   *  follows it, so the day's tally counts no write of it but a failed one. A skill a Harness Claude agent brought with
   *  the plugin not on is a setup of its own, counted set up with `agent` (writeHome). */
  const countsWrites = (engine: DialEngine): boolean => engine === 'codex'

  /** One file's result, in the pass's line and the day's tally. */
  const tally = (counts: Counts, engine: DialEngine, result: string): void => {
    if (result === 'written' || result === 'updated') counts[engine].wrote++
    else if (result === 'removed') counts[engine].removed++
    else if (result === 'failed') {
      counts[engine].failed++
      deps.count(engine, 'failed', 'write')
    }
    if (result === 'updated' && countsWrites(engine)) deps.count(engine, 'updated')
  }

  /** The whole record, so the dial and the plugin's version stay beside the homes. */
  const save = (counts: Counts, engine: DialEngine): boolean => {
    if (writeSetup(deps.dataDir, record) === undefined) return true
    counts[engine].failed++
    deps.count(engine, 'failed', 'save')
    return false
  }

  /** Refused within its own hour; one whose hour is up leaves, and is tried again. */
  const isRefused = (key: string): boolean => {
    const at = refused.get(key)
    if (at === undefined) return false
    if (deps.now() - at < RETRY_MS) return true
    refused.delete(key)
    return false
  }

  /** A home is passed by the scans after while it is done, or refused until its hour is up. A full refused list makes
   *  room from the ones whose hour is up. */
  const settle = (engine: DialEngine, home: string, outcome: 'done' | 'refused'): void => {
    if (outcome === 'done') {
      if (handled[engine].size < MAX_HOMES) handled[engine].add(home)
      return
    }
    if (refused.size >= MAX_HOMES) for (const key of [...refused.keys()]) isRefused(key)
    if (refused.size < MAX_HOMES) refused.set(home, deps.now())
  }

  /** A recorded folder leaves the record only with its home, a throwaway one that is gone: a skills folder the person
   *  deleted in a home still there stays, so it is not made again. */
  const homeGone = (skills: string, state = ownDirectory(skills, deps.uid)): boolean =>
    state === 'missing' && ownDirectory(dirname(skills), deps.uid) === 'missing'

  /** [path] where it really is, when that is under a temporary root; else undefined. Resolved only when it is not plainly
   *  under one, and not at all with no root. */
  const temporaryPlace = (path: string): string | undefined => {
    if (deps.temporary.roots.length === 0) return undefined
    if (underRoot(path, deps.temporary)) return path
    const real = realOr(path)
    return underRoot(real, deps.temporary) ? real : undefined
  }

  /** The folders [engine]'s skill may be in: its record, the folders the command recorded and its default home's. */
  const foldersOf = (engine: DialEngine): Set<string | null> =>
    new Set([...record.homes[engine], ...readWritten(deps.dataDir)[engine], skillsFolderOf(defaultHome[engine], false, deps.uid)])

  /** Whose text goes into [engine]'s folders: a folder Claude Code's skill may be in too (~/.codex/skills linked to
   *  ~/.claude/skills) keeps Claude Code's, whether Claude Code reads on or off: Claude Code reads that folder either
   *  way, and ruled by its state each turn on or off (a Harness Claude agent coming and going) would be a rewrite and an
   *  `updated` counted. The command writes by the same rule (deviceClaude/command.ts turnOn). */
  const textOf = (engine: DialEngine): ((skills: string) => DialEngine) => {
    const claude = engine === 'codex' ? foldersOf('claude') : new Set()
    return (skills) => claude.has(skills) ? 'claude' : engine
  }

  /** Off: ours goes from every folder it may be in, the ones no record of this service holds too (the command wrote
   *  them, and a plugin uninstalled through /plugin runs no disable). After a disable only a recorded folder whose
   *  removal failed stays recorded, so a later disable still finds it. With the plugin off only what Harness took out
   *  leaves the record: a skill the person had deleted stays deleted once the plugin is back. A folder the other engine
   *  holds its skill in while on or not known yet (~/.codex/skills linked to ~/.claude/skills) keeps it, and a disable
   *  only takes it from this engine's record. */
  const turnOff = (engine: DialEngine, counts: Counts): void => {
    onAtPass.delete(engine)
    handled[engine].clear()
    const removal = removedNow()[engine] === true
    if (removal && !removalCounted.has(engine)) {
      removalCounted.add(engine)
      deps.count(engine, 'left removed')
    }
    const shared = on(OTHER[engine]) !== false ? foldersOf(OTHER[engine]) : new Set()
    const results = new Map<string, string>()
    for (const skills of foldersOf(engine)) {
      if (skills === null || shared.has(skills)) continue
      const result = removeSkill(skills)
      tally(counts, engine, result)
      results.set(skills, result)
    }
    const kept = record.homes[engine].filter((skills) =>
      removal ? results.get(skills) === 'failed' : results.get(skills) !== 'removed')
    if (kept.length === record.homes[engine].length) return
    record.homes[engine] = kept
    save(counts, engine)
  }

  /** After a write: a disable between the read that let it in and the write removed from the folders as they stood,
   *  so what was written is taken out here instead; read not known yet, it is kept. false: the engine read removed, and
   *  was handled as off. */
  const stillOn = (engine: DialEngine, counts: Counts): boolean => {
    if (on(engine) !== false) return true
    turnOff(engine, counts)
    return false
  }

  /** A home whose skills folder no record could hold: said once a run, counted at each try. */
  const shapeRefused = (engine: DialEngine, counts: Counts): 'refused' => {
    sayOnce('shape', 'dial skill: path refused (shape)')
    counts[engine].failed++
    deps.count(engine, 'failed', 'shape')
    return 'refused'
  }

  /** One existing home. */
  const writeHome = (engine: DialEngine, home: string, counts: Counts): Outcome => {
    // Read before anything is made in the home: while off a home is not handled, and nothing goes into it; while not
    // known yet nothing is taken out either.
    const now = on(engine)
    if (now === false) turnOff(engine, counts)
    if (now !== true) return 'off'
    const listed = record.homes[engine]
    const found = skillsFolderOf(home, false, deps.uid)
    // Homes linked to one skills folder (an Orca profile's) are one write, recorded once. Recorded, it is only brought
    // current: a skill the person deleted stays deleted.
    if (found !== null && listed.includes(found)) {
      // Refused at the pass's look at the record: not tried again before its hour.
      if (isRefused(found)) return 'refused'
      const result = refreshSkill(found, textOf(engine)(found), dropFailed)
      tally(counts, engine, result)
      if (result === 'gone') leftRemoved(engine, found)
      if (result === 'failed') return 'refused'
      return result === 'updated' && !stillOn(engine, counts) ? 'off' : 'done'
    }
    // The person deleted the recorded skills folder itself: it is not made again.
    // A home wiped and made again between two passes reads the same, and is not set up again (accepted).
    const toMake = found === null ? join(realOr(home), 'skills') : null
    if (toMake !== null && listed.includes(toMake)) {
      leftRemoved(engine, toMake)
      return 'done'
    }
    // A throwaway home that is gone makes room first; a record still full writes nothing, so every file Harness wrote
    // stays in it.
    record.homes[engine] = listed.filter((folder) => !homeGone(folder))
    if (record.homes[engine].length >= MAX_HOMES) {
      sayOnce(`full ${engine}`, `dial skill: ${engine} list full (${MAX_HOMES})`)
      deps.count(engine, 'failed', 'full')
      return 'refused'
    }
    // Made only now: a home the record has no room for, or whose folder no record could hold, gets no empty folder
    // either.
    if (toMake !== null && !listable(toMake)) return shapeRefused(engine, counts)
    const skills = found ?? skillsFolderOf(home, true, deps.uid)
    if (!skills) {
      deps.count(engine, 'failed', 'write')
      return 'refused'
    }
    // Through its link the folder can be one no record holds: written, it would be one a disable never finds.
    if (!listable(skills)) return shapeRefused(engine, counts)
    const result = writeSkill(skills, textOf(engine)(skills), dropFailed)
    tally(counts, engine, result)
    if (result === 'failed') return 'refused'
    if (result === 'theirs') return 'done'
    record.homes[engine].push(skills)
    if (!save(counts, engine)) {
      record.homes[engine].pop()
      // Unrecorded, a disable would never find what this wrote. One already there may be the command's, which its own
      // disable finds.
      if (result === 'written') tally(counts, engine, removeSkill(skills))
      return 'refused'
    }
    if (result === 'written' && countsWrites(engine)) deps.count(engine, 'set up')
    else if (result === 'written' && !pluginOn) deps.count(engine, 'set up', 'agent')
    return stillOn(engine, counts) ? 'done' : 'off'
  }

  /** Every home read anew: at the start, at an attach, and at a scan that finds the stamp changed. */
  const startPass = (counts: Counts): void => {
    // Taken before on is read, so a disable after it is a changed file at the next scan.
    stamp = stampNow()
    const engineOn = { claude: on('claude'), codex: on('codex') }
    claudeHeld = engineOn.claude === 'held'
    // A replug, or Claude Code saving another setting, does not try a refused home again before its hour; a removal, an
    // enable or the plugin turned on or off does.
    const onNow = `${engineOn.claude} ${engineOn.codex}`
    if (onNow !== onBefore) refused.clear()
    onBefore = onNow
    for (const engine of ENGINES) handled[engine].clear()
    onAtPass.clear()
    const adopted = deps.adopted()
    chosen = [deps.codexHome, ...adopted.codex]
    for (const engine of ENGINES) {
      if (engineOn[engine] === false) {
        turnOff(engine, counts)
        continue
      }
      // Not known yet: left as it is, and out of the scans' look until a stamp changes.
      if (engineOn[engine] === 'held') continue
      onAtPass.add(engine)
      // A recorded folder is brought current, never written anew; one that cannot be looked at now stays, unwritten.
      let wrote = false
      const text = textOf(engine)
      const kept = record.homes[engine].filter((skills) => {
        const state = ownDirectory(skills, deps.uid)
        if (state === 'missing') {
          if (homeGone(skills, state)) return false
          leftRemoved(engine, skills)
          return true
        }
        if (state !== 'ok' || isRefused(skills)) return true
        // A scan recorded this temporary home before they were skipped: it is left as it is, and stays recorded for a
        // disable. A chosen home's skills can be a link into a temporary folder, which keeps it the person's.
        if (engine === 'codex' && temporaryPlace(dirname(skills)) !== undefined
          && !chosen.some((home) => samePath(skillsFolderOf(home, false, deps.uid) ?? '', skills, deps.temporary))) return true
        const result = refreshSkill(skills, text(skills), dropFailed)
        tally(counts, engine, result)
        if (result === 'gone') leftRemoved(engine, skills)
        if (result === 'failed') settle(engine, skills, 'refused')
        wrote ||= result === 'updated'
        return true
      })
      if (kept.length !== record.homes[engine].length) {
        record.homes[engine] = kept
        save(counts, engine)
      }
      if (wrote && !stillOn(engine, counts)) continue
      // Only the command makes a default home that is missing: the scans write it once it is there.
      for (const home of [defaultHome[engine], ...adopted[engine]]) {
        if (isRefused(home) || ownDirectory(home, deps.uid) !== 'ok') continue
        const outcome = writeHome(engine, home, counts)
        if (outcome === 'off') break
        settle(engine, home, outcome)
      }
    }
  }

  const report = (counts: Counts): void => {
    if (!ENGINES.some((engine) => counts[engine].wrote || counts[engine].removed || counts[engine].failed)) return
    deps.log(`dial skill: ${ENGINES.map((engine) => {
      const { wrote, removed, failed } = counts[engine]
      return `${engine} wrote ${wrote} removed ${removed} failed ${failed}`
    }).join(', ')}`)
  }

  const zero = (): Counts => ({ claude: { wrote: 0, removed: 0, failed: 0 }, codex: { wrote: 0, removed: 0, failed: 0 } })

  /** One pass, and its line. */
  const run = (work: (counts: Counts) => void): void => {
    const counts = zero()
    try {
      work(counts)
    } catch (error) {
      if (!(error instanceof RemovalsUnread)) throw error
      sayOnce('unread', 'dial skill: removals not read')
      // The next scan reads it again, though neither file's stamp has changed.
      stamp = ''
    }
    report(counts)
  }

  /** Claude Code and Codex are set up: a dial attached here once, or another machine of the account showed one. The
   *  editor extensions and the app plugins read `dial` alone. */
  const setUp = (): boolean => record.dial || record.accountDial === true

  /** [mark] saved before any home is touched, so a home is written only on a computer that has had a dial, here or on
   *  its account; false, and said, when it could not be saved. */
  const marked = (mark: 'dial' | 'accountDial'): boolean => {
    if (mark === 'dial' ? record.dial : record.accountDial) return true
    const next: DialSetupRecord = mark === 'dial' ? { ...record, dial: true } : { ...record, accountDial: true }
    if (writeSetup(deps.dataDir, next) !== undefined) {
      deps.log('dial setup: record not saved')
      return false
    }
    record = next
    return true
  }

  /** The record read anew; false, and said, when it could not be read: written from that read, it would lose the
   *  plugin's version and the homes. */
  const readRecord = (): boolean => {
    const read = readSetup(deps.dataDir)
    if (read.unread) {
      deps.log('dial setup: record not read')
      return false
    }
    record = read
    known = true
    return true
  }

  return {
    started() {
      if (!readRecord()) return
      if (!setUp() && (!deps.accountDial() || !marked('accountDial'))) return
      readAgents()
      run(startPass)
    },

    attached() {
      if (!readRecord() || !marked('dial')) return
      readAgents()
      run(startPass)
    },

    accountDialSeen() {
      if (!readRecord() || record.accountDial || !marked('accountDial')) return false
      readAgents()
      run(startPass)
      return true
    },

    scanned(owners) {
      if (!setUp()) return
      // The scan's one read, which the start pass a changed stamp runs takes as its own.
      readAgents()
      run((counts) => {
        // A removal or enable since, or the plugin turned on or off: every home is written again, or taken out, without
        // a restart.
        if (stampNow() !== stamp) startPass(counts)
        if (claudeHeld) sayOnce('held', 'dial skill: claude held (agents not known)')
        // An engine installed since the pass: its default home is written once it is there.
        for (const engine of ENGINES) {
          const home = defaultHome[engine]
          if (!onAtPass.has(engine) || handled[engine].has(home) || isRefused(home) || ownDirectory(home, deps.uid) !== 'ok') continue
          const outcome = writeHome(engine, home, counts)
          if (outcome !== 'off') settle(engine, home, outcome)
        }
        // The chosen homes as lsof names one, so the person's own reached through a link is still theirs: resolved at the
        // scan's first temporary home, once, as those are met again at every scan.
        let own: string[] | undefined
        // Codex only: Claude Code's sessions are read only under the default and adopted homes. Codex read off is
        // passed until a stamp changes: off, a home only has ours taken out again, which that read did.
        for (const owner of onAtPass.has('codex') ? owners : []) {
          if (!takesOwner(owner)) continue
          const home = rolloutHome(owner.record, realDataDir)
          if (home === null) {
            sayOnce('shape', 'dial skill: path refused (shape)')
            continue
          }
          if (handled.codex.has(home) || isRefused(home) || handled.codex.size >= MAX_HOMES) continue
          // Before anything in it is read, and neither settled nor refused, so it takes no place.
          const place = temporaryPlace(home)
          if (place !== undefined && !(own ??= chosen.map(realOr)).some((path) => samePath(path, place, deps.temporary))) {
            sayOnce('temporary', '[device] dial setup · codex · skipped · temporary')
            continue
          }
          const state = ownDirectory(home, deps.uid)
          if (state !== 'ok') {
            sayOnce(home, `dial skill: path refused (${state})`)
            continue
          }
          const outcome = writeHome('codex', home, counts)
          if (outcome === 'off') break
          settle('codex', home, outcome)
        }
      })
    },

    wanted(engine) {
      if (!setUp()) return false
      const removed = deps.removed()
      return removed.unread ? undefined : removed[engine] !== true
    },

    plugin: () => record.plugin,

    recordPlugin(version) {
      const next = { ...record, plugin: version }
      if (writeSetup(deps.dataDir, next) !== undefined) return false
      record = next
      return true
    },

    pluginHomes: () => record.pluginHomes,

    recordPluginHomes(homes) {
      // A copy: the caller's list changing later must not change the record without a save.
      const next = { ...record, pluginHomes: [...homes] }
      if (writeSetup(deps.dataDir, next) !== undefined) return false
      record = next
      return true
    },

    vscode: () => known ? { dial: record.dial, version: record.vscode } : undefined,

    recordVscode(version) {
      const next = { ...record, vscode: version }
      if (writeSetup(deps.dataDir, next) !== undefined) return false
      record = next
      return true
    },

    cursor: () => known ? { dial: record.dial, version: record.cursor } : undefined,

    recordCursor(version) {
      const next = { ...record, cursor: version }
      if (writeSetup(deps.dataDir, next) !== undefined) return false
      record = next
      return true
    },

    orca: () => known ? { dial: record.dial, version: record.orca, held: record.orcaHeld } : undefined,

    recordOrca(version) {
      const next = { ...record, orca: version }
      if (writeSetup(deps.dataDir, next) !== undefined) return false
      record = next
      return true
    },

    recordOrcaHeld(version) {
      const next = { ...record, orcaHeld: version }
      if (writeSetup(deps.dataDir, next) !== undefined) return false
      record = next
      return true
    },

    codexHomes: () => [...handled.codex],

    codexPlugin: () => record.codexPlugin ?? {},

    recordCodexPlugin(home, version) {
      const codexPlugin = { ...record.codexPlugin }
      // A save would drop a 65th home, so it would read as never set up.
      if (version !== null && !Object.hasOwn(codexPlugin, home) && Object.keys(codexPlugin).length >= MAX_HOMES) return false
      if (version === null) delete codexPlugin[home]
      else codexPlugin[home] = version
      const next = { ...record, codexPlugin }
      if (writeSetup(deps.dataDir, next) !== undefined) return false
      record = next
      return true
    },
  }
}

/** [path] through its links, or as it is when it cannot be resolved. */
function realOr(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}
