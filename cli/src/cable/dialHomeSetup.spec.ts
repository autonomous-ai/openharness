/**
 * The dial skill in each home, from the devices' own process, in throwaway homes and a throwaway data folder each:
 * nothing before a dial attached on this computer once; then the daemon's own and adopted homes at the service's start
 * and at each attach, each Codex home the open scan finds a session in but a temporary one, and every copy it wrote
 * taken out again once `disable` removed that engine. The person's ~/.claude and ~/.codex are never touched.
 */
import * as fs from 'node:fs'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DIAL_PLUGIN_ID, DIAL_SKILLS, DIAL_SKILL_NAMES, removeSkill, writeSkill } from '../devices/dialSkill.js'
import { DIAL_SETUP_FILE, DIAL_SKILL_FILE, MAX_HOMES, readRemoved, readSetup, writeRemoved, writeSetup, type DialEngine, type DialRemoved, type DialSkillHomes } from '../devices/dialSkillFiles.js'
import type { RolloutOwner } from './codexRolloutHome.js'
import { createDialHomeSetup, type ClaudeAgents, type DialHomeSetupDeps } from './dialHomeSetup.js'

// A copy of the module, so a test can watch the file calls a scan makes.
vi.mock('node:fs', async (original) => ({ ...await original<object>() }))

const uid = process.getuid!()

const folders: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of folders.splice(0)) {
    // A test made it read-only: open it again so it can be removed.
    if (existsSync(dir)) chmodSync(dir, 0o700)
    rmSync(dir, { recursive: true, force: true })
  }
})

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dial-homes-'))
  folders.push(dir)
  return dir
}

/** The skill's file in [home], under [engine]'s name: most homes here are Codex's. */
const skillFile = (home: string, engine: DialEngine = 'codex'): string => join(home, 'skills', DIAL_SKILL_NAMES[engine], 'SKILL.md')
/** [home] holds [engine]'s text of the skill, under its name. */
const hasSkill = (home: string, engine: DialEngine = 'codex'): boolean =>
  existsSync(skillFile(home, engine)) && readFileSync(skillFile(home, engine), 'utf8') === DIAL_SKILLS[engine]
/** No skill of Harness's in [home] under either engine's name. */
const skillGone = (home: string): boolean => !existsSync(skillFile(home, 'claude')) && !existsSync(skillFile(home, 'codex'))
/** The skill file 0.6.58 wrote, its marker line the old one. */
const OLD_SKILL = '---\nname: dial\ndescription: older\n# Written by Harness. Turn off the agent in Harness Device to remove it.\n---\n\nOlder.\n'
const oldSkillIn = (skills: string): void => {
  mkdirSync(join(skills, 'dial'), { recursive: true })
  writeFileSync(join(skills, 'dial', 'SKILL.md'), OLD_SKILL)
}
/** A home's skills folder as the record holds it, through its link. */
const skillsOf = (home: string): string => realpathSync(join(home, 'skills'))
/** A home with a real, empty skills folder, resolved. */
function skillsAt(home = folder()): string {
  mkdirSync(join(home, 'skills'), { mode: 0o700 })
  return skillsOf(home)
}

/** A Codex session's rollout in [home], held open in a terminal unless [tty] says otherwise. */
const ownerIn = (home: string, tty: string | null = '/dev/ttys003'): RolloutOwner =>
  ({ engine: 'codex', record: join(home, 'sessions', '2026', '11', '16', 'rollout-a.jsonl'), tty })

const pluginOn = (claudeHome: string): void =>
  writeFileSync(join(claudeHome, 'settings.json'), JSON.stringify({ enabledPlugins: { [DIAL_PLUGIN_ID]: true } }))

/** A dial attached on this computer once, with [homes] recorded. */
const dialOnce = (dataDir: string, homes: DialSkillHomes = { claude: [], codex: [] }): void => {
  writeSetup(dataDir, { dial: true, homes, pluginHomes: [] })
}

const sorted = (list: string[]): string[] => [...list].sort()
/** The pass's line: wrote, removed and failed per engine, failed 0 unless given. */
const counts = (claude: [number, number, number?], codex: [number, number, number?]): string =>
  `dial skill: claude wrote ${claude[0]} removed ${claude[1]} failed ${claude[2] ?? 0}, codex wrote ${codex[0]} removed ${codex[1]} failed ${codex[2] ?? 0}`

/** Every synchronous file call from here on, by name and first argument, until the test ends. */
function fileCalls(): [string, unknown][] {
  const calls: [string, unknown][] = []
  const module = fs as unknown as Record<string, (...args: unknown[]) => unknown>
  for (const [name, real] of Object.entries(module)) {
    if (typeof real !== 'function' || !name.endsWith('Sync')) continue
    vi.spyOn(module, name).mockImplementation((...args) => {
      calls.push([name, args[0]])
      return real(...args)
    })
  }
  return calls
}

/** A setup over throwaway homes, on a computer a dial attached on once unless [dial] is false or the test gives its own
 *  data dir, whose record it writes itself. `removed` reads the real dial-skill.json unless the test gives its own;
 *  every call to it is counted. The day's tally is `counted`, and `clock.at` the monotonic clock. The core's Claude
 *  agents are `agents.now`, none unless the test says so, each read counted in `agents.reads`: a none from the start
 *  holds Claude Code with its plugin not on until it has held a minute, and a scan says so once. */
function rig(over: Partial<DialHomeSetupDeps> = {}, dial = true) {
  const dataDir = over.dataDir ?? folder()
  if (!over.dataDir && dial) dialOnce(dataDir)
  const removed = over.removed ?? ((): DialRemoved => readRemoved(dataDir))
  const lines: string[] = []
  const counted: string[][] = []
  const clock = { at: 0 }
  const read = { removed: 0 }
  const agents: { now: ClaudeAgents; reads: number } = { now: 'none', reads: 0 }
  const deps: DialHomeSetupDeps = {
    uid,
    claudeHome: folder(),
    codexHome: folder(),
    adopted: () => ({ claude: [], codex: [] }),
    claudeAgents: () => {
      agents.reads++
      return agents.now
    },
    log: (line) => lines.push(line),
    now: () => clock.at,
    count: (engine, kind, reason) => { counted.push(reason === undefined ? [engine, kind] : [engine, kind, reason]) },
    temporary: { roots: [], ignoreCase: false },
    accountDial: () => false,
    ...over,
    dataDir,
    removed: () => {
      read.removed++
      return removed()
    },
  }
  return { ...deps, lines, counted, clock, read, agents, writer: createDialHomeSetup(deps) }
}

describe('a computer that never had a dial', () => {
  it('gets nothing: a start and a scan write no skill and no record', () => {
    const other = folder()
    const r = rig({}, false)
    pluginOn(r.claudeHome)

    r.writer.started()
    r.writer.scanned([ownerIn(other)])

    for (const home of [r.claudeHome, r.codexHome, other]) expect(existsSync(join(home, 'skills'))).toBe(false)
    expect(existsSync(join(r.dataDir, DIAL_SETUP_FILE))).toBe(false)
    expect(r.read.removed).toBe(0)
    expect(r.lines).toEqual([])
  })

  it('the first attach records the dial, then writes Codex\'s default and adopted homes, with no answer anywhere', () => {
    const [adopted, other] = [folder(), folder()]
    const r = rig({ adopted: () => ({ claude: [], codex: [adopted] }) }, false)
    r.writer.started()

    r.writer.attached()

    expect(hasSkill(r.codexHome)).toBe(true)
    expect(hasSkill(adopted)).toBe(true)
    expect(readSetup(r.dataDir)).toEqual({ dial: true, homes: { claude: [], codex: [skillsOf(r.codexHome), skillsOf(adopted)] }, pluginHomes: [] })
    expect(r.lines).toEqual([counts([0, 0], [2, 0])])

    // The scans after it set up too.
    r.writer.scanned([ownerIn(other)])
    expect(hasSkill(other)).toBe(true)
  })

  it('a record that cannot be saved at the first attach writes nothing', () => {
    const other = folder()
    const r = rig({}, false)
    chmodSync(r.dataDir, 0o500)

    r.writer.attached()
    r.writer.scanned([ownerIn(other)])

    for (const home of [r.codexHome, other]) expect(existsSync(join(home, 'skills'))).toBe(false)
    expect(existsSync(join(r.dataDir, DIAL_SETUP_FILE))).toBe(false)
    expect(r.lines).toEqual(['dial setup: record not saved'])
  })
})

describe('a computer whose account has a dial on another machine', () => {
  it('sets Claude Code and Codex up on a computer whose account has a dial', () => {
    const other = folder()
    const account = { dial: true }
    const r = rig({ accountDial: () => account.dial }, false)
    pluginOn(r.claudeHome)

    r.writer.started()

    // Saved before any home is touched, and never as a dial attached here.
    expect(readSetup(r.dataDir)).toEqual({ dial: false, accountDial: true, homes: { claude: [skillsOf(r.claudeHome)], codex: [skillsOf(r.codexHome)] }, pluginHomes: [] })
    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    expect(hasSkill(r.codexHome)).toBe(true)
    expect(r.writer.wanted('claude')).toBe(true)
    expect(r.writer.wanted('codex')).toBe(true)
    r.writer.scanned([ownerIn(other)])
    expect(hasSkill(other)).toBe(true)

    // Seen while the devices run: the same, on a computer that started with no dial anywhere.
    const seen = rig({}, false)
    seen.writer.started()
    expect(existsSync(join(seen.codexHome, 'skills'))).toBe(false)
    seen.writer.accountDialSeen()
    expect(readSetup(seen.dataDir)).toEqual({ dial: false, accountDial: true, homes: { claude: [], codex: [skillsOf(seen.codexHome)] }, pluginHomes: [] })
    expect(seen.writer.wanted('codex')).toBe(true)
  })

  it('keeps them set up when the list cannot be read later', () => {
    const other = folder()
    const r = rig({ accountDial: () => false }, false)
    writeSetup(r.dataDir, { dial: false, accountDial: true, homes: { claude: [], codex: [] }, pluginHomes: [] })

    r.writer.started()
    r.writer.scanned([ownerIn(other)])

    expect(hasSkill(r.codexHome)).toBe(true)
    expect(hasSkill(other)).toBe(true)
    expect(r.writer.wanted('claude')).toBe(true)
    // Nothing clears it.
    expect(readSetup(r.dataDir).accountDial).toBe(true)
  })

  it('keeps a person\'s disable', () => {
    const r = rig({ accountDial: () => true }, false)
    pluginOn(r.claudeHome)
    writeRemoved(r.dataDir, 'codex', true)

    r.writer.started()
    r.writer.accountDialSeen()

    expect(existsSync(join(r.codexHome, 'skills'))).toBe(false)
    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    expect(r.writer.wanted('codex')).toBe(false)
    expect(r.writer.wanted('claude')).toBe(true)
  })

  it('leaves the editor extensions and the app plugins to a dial attached here', () => {
    const r = rig({ accountDial: () => true }, false)
    r.writer.started()
    r.writer.accountDialSeen()

    expect(r.writer.vscode()).toEqual({ dial: false })
    expect(r.writer.cursor()).toEqual({ dial: false })
    expect(r.writer.orca()).toEqual({ dial: false })

    // A dial attached here later is recorded beside it.
    r.writer.attached()
    expect(readSetup(r.dataDir)).toMatchObject({ dial: true, accountDial: true })
    expect(r.writer.vscode()).toEqual({ dial: true })
  })

  it('sets nothing up with no dial here or on the account', () => {
    const other = folder()
    const r = rig({ accountDial: () => false }, false)
    pluginOn(r.claudeHome)

    r.writer.started()
    r.writer.scanned([ownerIn(other)])

    for (const home of [r.claudeHome, r.codexHome, other]) expect(existsSync(join(home, 'skills'))).toBe(false)
    expect(existsSync(join(r.dataDir, DIAL_SETUP_FILE))).toBe(false)
    expect(r.writer.wanted('claude')).toBe(false)
    expect(r.lines).toEqual([])
  })

  it('a record that cannot be saved when the account\'s dial is seen writes nothing', () => {
    const r = rig({ accountDial: () => true }, false)
    chmodSync(r.dataDir, 0o500)

    r.writer.started()
    r.writer.accountDialSeen()

    expect(existsSync(join(r.codexHome, 'skills'))).toBe(false)
    expect(r.writer.wanted('codex')).toBe(false)
    expect(r.lines).toEqual(['dial setup: record not saved', 'dial setup: record not saved'])
  })
})

describe('the devices set the dial skill up', () => {
  it('once a dial attached, a start sets up with no dial attached', () => {
    const r = rig({}, false)
    writeFileSync(join(r.dataDir, DIAL_SETUP_FILE), '{"dial":true}')

    r.writer.started()

    expect(hasSkill(r.codexHome)).toBe(true)
  })

  it('the old menu\'s false is not a removal, and its homes list is not read', () => {
    const oldListed = folder()
    const r = rig()
    writeFileSync(join(r.dataDir, DIAL_SKILL_FILE), '{"codex":false}')
    writeFileSync(join(r.dataDir, 'dial-skill-homes.json'), JSON.stringify({ claude: [], codex: [skillsAt(oldListed)] }))

    r.writer.started()

    expect(hasSkill(r.codexHome)).toBe(true)
    expect(existsSync(join(oldListed, 'skills', DIAL_SKILL_NAMES.codex))).toBe(false)
    expect(readSetup(r.dataDir).homes.codex).toEqual([skillsOf(r.codexHome)])
  })

  it('at start it writes the default and adopted homes of an engine that is on, and brings its recorded ones current', () => {
    const dataDir = folder()
    const [claudeAdopted, codexAdopted, claudeListed, codexListed] = [folder(), folder(), folder(), folder()]
    const recorded = { claude: [skillsAt(claudeListed)], codex: [skillsAt(codexListed)] }
    for (const skills of [...recorded.claude, ...recorded.codex]) oldSkillIn(skills)
    dialOnce(dataDir, recorded)
    const r = rig({ dataDir, adopted: () => ({ claude: [claudeAdopted], codex: [codexAdopted] }) })
    pluginOn(r.claudeHome)

    r.writer.started()

    for (const home of [r.claudeHome, claudeAdopted, claudeListed]) expect(hasSkill(home, 'claude')).toBe(true)
    for (const home of [r.codexHome, codexAdopted, codexListed]) expect(hasSkill(home)).toBe(true)
    const listed = readSetup(dataDir).homes
    expect(sorted(listed.claude)).toEqual(sorted([r.claudeHome, claudeAdopted, claudeListed].map(skillsOf)))
    expect(sorted(listed.codex)).toEqual(sorted([r.codexHome, codexAdopted, codexListed].map(skillsOf)))
    expect(r.lines).toEqual([counts([3, 0], [3, 0])])
    // Claude Code's setup is its plugin's, which the plugin's own pass counts: the skill only follows it.
    expect(r.counted).toEqual([['codex', 'updated'], ['codex', 'set up'], ['codex', 'set up']])
  })

  it('a default home that is missing is not made: only the command makes one', () => {
    const r = rig()
    rmSync(r.codexHome, { recursive: true })

    r.writer.started()

    expect(existsSync(r.codexHome)).toBe(false)
    expect(r.lines).toEqual([])
  })

  it('Claude Code on needs the strict plugin entry', () => {
    const settings = [
      undefined,
      { enabledPlugins: {} },
      { enabledPlugins: { [DIAL_PLUGIN_ID]: 'true' } },
    ]
    for (const entry of settings) {
      const r = rig()
      if (entry) writeFileSync(join(r.claudeHome, 'settings.json'), JSON.stringify(entry))
      r.writer.started()
      expect(existsSync(join(r.claudeHome, 'skills'))).toBe(false)
      expect(r.lines).toEqual([counts([0, 0], [1, 0])])
    }
    // A true entry, but the person removed Claude Code with `disable`.
    const removed = rig({ removed: () => ({ claude: true }) })
    pluginOn(removed.claudeHome)
    removed.writer.started()
    expect(existsSync(join(removed.claudeHome, 'skills'))).toBe(false)
    // The same entry with nothing removed is on.
    const on = rig()
    pluginOn(on.claudeHome)
    on.writer.started()
    expect(hasSkill(on.claudeHome, 'claude')).toBe(true)
  })

  it('Claude Code\'s homes are written only while its plugin is on', () => {
    const r = rig()
    r.writer.started()
    expect(existsSync(join(r.claudeHome, 'skills'))).toBe(false)

    pluginOn(r.claudeHome)
    r.writer.scanned([])

    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    expect(readSetup(r.dataDir).homes.claude).toEqual([skillsOf(r.claudeHome)])
  })

  it('a Codex owner in a new CODEX_HOME gets the skill, and its home is recorded', () => {
    const [inTerminal, server] = [folder(), folder()]
    const r = rig()
    r.writer.started()
    r.lines.length = 0

    // Codex 0.167.1's app-server holds a terminal session's rollout with no terminal of its own.
    r.writer.scanned([ownerIn(inTerminal), ownerIn(server, null)])

    expect(hasSkill(inTerminal)).toBe(true)
    expect(hasSkill(server)).toBe(true)
    expect(sorted(readSetup(r.dataDir).homes.codex)).toEqual(sorted([r.codexHome, inTerminal, server].map(skillsOf)))
    expect(r.lines).toEqual(['dial skill: claude held (agents not known)', counts([0, 0], [2, 0])])
  })

  it('a profile linked to another home\'s skills is one write', () => {
    const profile = folder()
    const r = rig({ adopted: () => ({ claude: [], codex: [profile] }) })
    const shared = skillsAt(r.codexHome)
    symlinkSync(shared, join(profile, 'skills'))

    r.writer.started()
    r.writer.scanned([ownerIn(profile)])

    expect(hasSkill(profile)).toBe(true)
    expect(readSetup(r.dataDir).homes.codex).toEqual([shared])
    expect(r.lines).toEqual([counts([0, 0], [1, 0]), 'dial skill: claude held (agents not known)'])
  })

  it('an Orca Codex home gets the skill, and a second start pass writes nothing twice', () => {
    // The devices run the start pass again when a read of Orca's account homes changes them (services/devices.ts).
    const orca = folder()
    let orcaHomes: string[] = []
    const r = rig({ adopted: () => ({ claude: [], codex: orcaHomes }) })

    r.writer.started()
    expect(hasSkill(orca)).toBe(false)
    orcaHomes = [orca]
    r.writer.started()
    expect(hasSkill(orca)).toBe(true)
    r.writer.started()

    expect(readSetup(r.dataDir).homes.codex).toEqual([r.codexHome, orca].map(skillsOf))
    expect(r.lines).toEqual([counts([0, 0], [1, 0]), counts([0, 0], [1, 0])])
  })

  it('disable\'s removal takes the skill out of every recorded home and empties that engine\'s record', () => {
    // At the start: ours go from each recorded folder, a person's stays.
    const [a, b, theirs] = [folder(), folder(), folder()]
    const dataDir = folder()
    const listed = [skillsAt(a), skillsAt(b), skillsAt(theirs)]
    writeSkill(listed[0], 'codex')
    writeSkill(listed[1], 'codex')
    mkdirSync(join(listed[2], DIAL_SKILL_NAMES.codex))
    writeFileSync(join(listed[2], DIAL_SKILL_NAMES.codex, 'SKILL.md'), '---\nname: dial\n---\nMine.\n')
    writeSetup(dataDir, { dial: true, plugin: '0.6.59', homes: { claude: [], codex: listed }, pluginHomes: [] })
    writeRemoved(dataDir, 'codex', true)
    const r = rig({ dataDir })

    r.writer.started()

    expect(skillGone(a)).toBe(true)
    expect(skillGone(b)).toBe(true)
    expect(readFileSync(skillFile(theirs), 'utf8')).toBe('---\nname: dial\n---\nMine.\n')
    expect(readSetup(dataDir)).toEqual({ dial: true, plugin: '0.6.59', homes: { claude: [], codex: [] }, pluginHomes: [] })
    expect(r.lines).toEqual([counts([0, 0], [0, 2])])

    // At a scan: the removal, read for a new home, takes out what the start wrote.
    let removed = false
    const later = rig({ removed: () => (removed ? { codex: true } : {}) })
    later.writer.started()
    expect(hasSkill(later.codexHome)).toBe(true)
    removed = true
    const fresh = folder()
    later.writer.scanned([ownerIn(fresh)])
    expect(skillGone(later.codexHome)).toBe(true)
    expect(existsSync(join(fresh, 'skills'))).toBe(false)
    expect(readSetup(later.dataDir).homes.codex).toEqual([])
    expect(later.lines.at(-1)).toBe(counts([0, 0], [0, 1]))
  })

  it('a skills folder both engines share keeps the skill until both are removed', () => {
    const r = rig()
    pluginOn(r.claudeHome)
    // Codex's skills linked to Claude Code's, as a person may link them.
    const shared = skillsAt(r.claudeHome)
    symlinkSync(shared, join(r.codexHome, 'skills'))
    r.writer.started()
    expect(readSetup(r.dataDir).homes).toEqual({ claude: [shared], codex: [shared] })

    // Codex removed: the folder leaves Codex's record, and Claude Code keeps its skill.
    writeRemoved(r.dataDir, 'codex', true)
    r.writer.scanned([])
    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    expect(readSetup(r.dataDir).homes).toEqual({ claude: [shared], codex: [] })

    // Claude Code removed too: the last one takes it.
    writeRemoved(r.dataDir, 'claude', true)
    r.writer.scanned([])
    expect(existsSync(join(shared, 'dial'))).toBe(false)
    expect(readSetup(r.dataDir).homes).toEqual({ claude: [], codex: [] })
  })

  it('a skills folder both engines share holds Claude Code\'s text, and no pass writes it over', () => {
    // Claude Code's plugin on, then not known yet: either way Codex leaves the folder to Claude Code's text.
    for (const claude of ['on', 'not known'] as const) {
      const r = rig()
      if (claude === 'on') pluginOn(r.claudeHome)
      else r.agents.now = 'unknown'
      // Codex's skills linked to Claude Code's, as a person may link them, holding the text Codex's command wrote.
      const shared = skillsAt(r.claudeHome)
      symlinkSync(shared, join(r.codexHome, 'skills'))
      writeSkill(shared, 'codex')

      r.writer.started()
      expect(hasSkill(r.claudeHome, 'claude'), claude).toBe(true)
      const { ino, mtimeMs } = statSync(skillFile(r.claudeHome, 'claude'))
      const lines = r.lines.length

      r.writer.started()
      r.writer.attached()

      expect(statSync(skillFile(r.claudeHome, 'claude')), claude).toMatchObject({ ino, mtimeMs })
      expect(hasSkill(r.claudeHome, 'claude'), claude).toBe(true)
      expect(r.lines.length, claude).toBe(lines)
      expect(r.counted.filter(([, kind]) => kind === 'updated'), claude).toEqual([])
    }
  })

  it('a skills folder both engines share keeps Claude Code\'s text once Claude Code is off: Codex never writes it over', () => {
    // Claude Code still reads the folder, and a Harness Claude agent coming and going turns it on and off: each turn
    // would be a write and an `updated` counted.
    for (const off of ['turned off', 'removed'] as const) {
      const r = rig()
      pluginOn(r.claudeHome)
      const shared = skillsAt(r.claudeHome)
      symlinkSync(shared, join(r.codexHome, 'skills'))
      r.writer.started()
      expect(hasSkill(r.claudeHome, 'claude'), off).toBe(true)
      const { ino } = statSync(skillFile(r.claudeHome, 'claude'))

      if (off === 'turned off') writeFileSync(join(r.claudeHome, 'settings.json'), JSON.stringify({ enabledPlugins: { [DIAL_PLUGIN_ID]: false } }))
      else writeRemoved(r.dataDir, 'claude', true)
      r.writer.scanned([])
      r.writer.attached()

      expect(statSync(skillFile(r.claudeHome, 'claude')).ino, off).toBe(ino)
      expect(hasSkill(r.claudeHome, 'claude'), off).toBe(true)
      expect(r.counted.filter(([, kind]) => kind === 'updated'), off).toEqual([])
    }
  })

  it('a Codex home linked to a skills folder only Claude Code\'s records hold keeps Claude Code\'s text there, Claude Code off', () => {
    // Not the default home: an adopted home the devices recorded, or one Claude Code's enable wrote.
    for (const by of ['devices', 'command'] as const) {
      const dataDir = folder()
      const shared = skillsAt()
      writeSkill(shared, 'claude')
      dialOnce(dataDir, { claude: by === 'devices' ? [shared] : [], codex: [] })
      if (by === 'command') writeRemoved(dataDir, 'claude', false, [shared])
      const r = rig({ dataDir })
      symlinkSync(shared, join(r.codexHome, 'skills'))
      const { ino } = statSync(join(shared, 'dial', 'SKILL.md'))

      r.writer.started()
      r.writer.attached()

      expect(statSync(join(shared, 'dial', 'SKILL.md')).ino, by).toBe(ino)
      expect(hasSkill(r.codexHome, 'claude'), by).toBe(true)
      expect(r.counted.filter(([, kind]) => kind === 'updated' || kind === 'set up'), by).toEqual([])
    }
  })

  it('off takes ours from the default home and the command\'s folders too, which no record of its own holds', () => {
    // The command wrote both at enable; the plugin was then uninstalled through /plugin, which runs no disable.
    const r = rig()
    const recorded = folder()
    writeSkill(skillsAt(r.claudeHome), 'claude')
    writeSkill(skillsAt(recorded), 'claude')
    writeRemoved(r.dataDir, 'claude', false, [skillsOf(recorded)])

    r.writer.started()
    // Off once the core's none has held a minute: at the start it is not known yet.
    r.clock.at = 60_000
    r.writer.scanned([])

    expect(existsSync(join(r.claudeHome, 'skills', 'dial'))).toBe(false)
    expect(existsSync(join(recorded, 'skills', 'dial'))).toBe(false)
    expect(r.lines).toEqual([counts([0, 0], [1, 0]), counts([0, 2], [0, 0])])
  })

  it('the plugin uninstalled through /plugin takes the skill at the next scan', () => {
    const r = rig()
    pluginOn(r.claudeHome)
    r.writer.started()
    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)

    // Claude Code writes its settings again, without the entry, a minute on, once the core's none has held;
    // dial-skill.json is untouched.
    writeFileSync(join(r.claudeHome, 'settings.json'), JSON.stringify({ enabledPlugins: {} }))
    r.clock.at = 60_000
    r.writer.scanned([])

    expect(skillGone(r.claudeHome)).toBe(true)
    expect(readSetup(r.dataDir).homes.claude).toEqual([])
  })

  it('the race: a removal between the write and the recheck takes the new one out', () => {
    // The person runs disable the moment the skill lands: every read after that says removed.
    let removed = false
    const r = rig({
      removed: () => {
        if (existsSync(skillFile(r.codexHome))) removed = true
        return removed ? { codex: true } : {}
      },
    })

    r.writer.started()

    expect(skillGone(r.codexHome)).toBe(true)
    expect(readSetup(r.dataDir).homes.codex).toEqual([])
    expect(r.lines).toEqual([counts([0, 0], [1, 1])])
  })

  it('the race: a removal while the start pass brings a recorded folder current takes it out', () => {
    const listedHome = folder()
    let removed = false
    const r = rig({
      removed: () => {
        if (hasSkill(listedHome)) removed = true
        return removed ? { codex: true } : {}
      },
    })
    // No default home: the recorded folder is the pass's one write.
    rmSync(r.codexHome, { recursive: true })
    oldSkillIn(skillsAt(listedHome))
    dialOnce(r.dataDir, { claude: [], codex: [skillsOf(listedHome)] })

    r.writer.started()

    expect(skillGone(listedHome)).toBe(true)
    expect(readSetup(r.dataDir).homes.codex).toEqual([])
  })

  it('the race: a removal while a scan brings a recorded home current takes it out', () => {
    const other = folder()
    let armed = false
    let removed = false
    const r = rig({
      removed: () => {
        if (armed && hasSkill(other)) removed = true
        return removed ? { codex: true } : {}
      },
    })
    writeSkill(skillsAt(other), 'codex')
    dialOnce(r.dataDir, { claude: [], codex: [skillsOf(other)] })
    r.writer.started()
    // 0.6.58's command wrote its file there since: the scan brings it current, and the person runs disable the moment
    // it lands.
    writeFileSync(skillFile(other), OLD_SKILL)
    armed = true

    r.writer.scanned([ownerIn(other)])

    expect(skillGone(other)).toBe(true)
    expect(readSetup(r.dataDir).homes.codex).toEqual([])
  })

  it('a scan with every home handled does no file work but the two stamps', () => {
    const other = folder()
    const r = rig()
    pluginOn(r.claudeHome)
    r.writer.started()
    r.writer.scanned([ownerIn(other)])
    expect(hasSkill(other)).toBe(true)
    const reads = r.read.removed
    const [lines, counted] = [r.lines.length, r.counted.length]
    const calls = fileCalls()

    r.writer.scanned([ownerIn(other)])

    expect(calls).toEqual([['statSync', join(r.dataDir, DIAL_SKILL_FILE)], ['statSync', join(r.claudeHome, 'settings.json')]])
    expect(r.read.removed).toBe(reads)
    expect([r.lines.length, r.counted.length]).toEqual([lines, counted])

    // While a default home is missing, one stat for it besides.
    const later = rig()
    rmSync(later.codexHome, { recursive: true })
    later.writer.started()
    calls.length = 0

    later.writer.scanned([])

    expect(calls).toEqual([
      ['statSync', join(later.dataDir, DIAL_SKILL_FILE)], ['statSync', join(later.claudeHome, 'settings.json')], ['statSync', later.codexHome],
    ])

    // An engine a scan read removed is looked at no more until a stamp changes, its open sessions' homes included.
    let removed = false
    const off = rig({ removed: () => (removed ? { codex: true } : {}) })
    const open = folder()
    off.writer.started()
    removed = true
    off.writer.scanned([ownerIn(open)])
    calls.length = 0
    const offReads = off.read.removed

    off.writer.scanned([ownerIn(open)])

    expect(calls).toEqual([['statSync', join(off.dataDir, DIAL_SKILL_FILE)], ['statSync', join(off.claudeHome, 'settings.json')]])
    expect(off.read.removed).toBe(offReads)
  })

  it('a home is not handled while its engine is removed', () => {
    const other = folder()
    const r = rig()
    writeRemoved(r.dataDir, 'codex', true)
    r.writer.started()
    r.writer.scanned([ownerIn(other)])
    expect(existsSync(join(other, 'skills'))).toBe(false)

    // enable clears the removal in dial-skill.json.
    writeRemoved(r.dataDir, 'codex', false)
    r.writer.scanned([ownerIn(other)])

    expect(hasSkill(other)).toBe(true)
  })

  describe('a changed dial-skill.json runs the start pass again', () => {
    /** disable as the command does it: the removal saved first, then ours taken from the default home and every
     *  recorded one. */
    const disable = (r: ReturnType<typeof rig>): void => {
      writeRemoved(r.dataDir, 'codex', true)
      for (const skills of [skillsOf(r.codexHome), ...readSetup(r.dataDir).homes.codex]) removeSkill(skills)
    }

    /** enable as the command does it: the removal cleared, then the skill written into the default home and every
     *  folder the record holds. */
    const enable = (r: ReturnType<typeof rig>): void => {
      writeRemoved(r.dataDir, 'codex', false)
      for (const skills of [skillsOf(r.codexHome), ...readSetup(r.dataDir).homes.codex]) writeSkill(skills, 'codex')
    }

    it('a removal then enable before the next scan leaves every home as enable wrote it, and a scan with the file untouched reads it no more', () => {
      const other = folder()
      const r = rig()
      r.writer.started()
      r.writer.scanned([ownerIn(other)])
      disable(r)
      enable(r)
      r.lines.length = 0
      r.counted.length = 0

      r.writer.scanned([ownerIn(other)])

      expect(hasSkill(r.codexHome)).toBe(true)
      expect(hasSkill(other)).toBe(true)
      expect(r.lines).toEqual([])
      expect(r.counted).toEqual([])

      const reads = r.read.removed
      r.writer.scanned([ownerIn(other)])
      expect(r.read.removed).toBe(reads)
    })

    it('once the removal is cleared in dial-skill.json, the next scan writes that engine\'s homes again', () => {
      const other = folder()
      const r = rig()
      r.writer.started()
      r.writer.scanned([ownerIn(other)])
      disable(r)

      // A scan between the removal and enable empties the record.
      r.writer.scanned([ownerIn(other)])
      expect(readSetup(r.dataDir).homes.codex).toEqual([])
      expect(skillGone(other)).toBe(true)

      writeRemoved(r.dataDir, 'codex', false)
      r.lines.length = 0
      r.counted.length = 0
      r.writer.scanned([ownerIn(other)])

      expect(hasSkill(r.codexHome)).toBe(true)
      expect(hasSkill(other)).toBe(true)
      expect(sorted(readSetup(r.dataDir).homes.codex)).toEqual(sorted([r.codexHome, other].map(skillsOf)))
      expect(r.lines).toEqual([counts([0, 0], [2, 0])])
      expect(r.counted).toEqual([['codex', 'set up'], ['codex', 'set up']])
    })
  })

  it('an engine disable removed counts left removed once, until the engine is read on again', () => {
    const other = folder()
    const r = rig()
    writeRemoved(r.dataDir, 'codex', true)
    const leftRemoved = () => r.counted.filter(([, kind]) => kind === 'left removed')

    r.writer.started()
    r.writer.attached()
    r.writer.scanned([ownerIn(other)])
    r.writer.scanned([ownerIn(other)])
    expect(r.counted).toEqual([['codex', 'left removed']])

    // VS Code's disable and enable, Claude Code's enable and a second disable of Codex each write the file again: none
    // is a new removal of Codex, and the day's line counts it once.
    for (const [what, removed] of [['vscode', true], ['vscode', false], ['claude', false], ['codex', true]] as const) {
      writeRemoved(r.dataDir, what, removed)
      r.writer.scanned([])
    }
    expect(leftRemoved()).toEqual([['codex', 'left removed']])

    // An enable a scan read, then a disable, is one.
    writeRemoved(r.dataDir, 'codex', false)
    r.writer.scanned([])
    writeRemoved(r.dataDir, 'codex', true)
    r.writer.scanned([])
    expect(leftRemoved()).toEqual([['codex', 'left removed'], ['codex', 'left removed']])
  })

  /** [count] existing skills folders, each in a home of its own under one throwaway folder. */
  function listedFolders(count: number): string[] {
    const parent = folder()
    return Array.from({ length: count }, (_, i) => {
      mkdirSync(join(parent, `home-${i}`))
      return skillsAt(join(parent, `home-${i}`))
    })
  }

  it('a full record writes no new home, and says so once', () => {
    const dataDir = folder()
    dialOnce(dataDir, { claude: [], codex: listedFolders(MAX_HOMES) })
    const r = rig({ dataDir })
    const fresh = folder()

    r.writer.started()
    r.writer.scanned([ownerIn(fresh)])
    r.writer.scanned([ownerIn(fresh)])

    // Not even an empty skills folder.
    expect(existsSync(join(r.codexHome, 'skills'))).toBe(false)
    expect(existsSync(join(fresh, 'skills'))).toBe(false)
    expect(readSetup(dataDir).homes.codex.length).toBe(MAX_HOMES)
    expect(r.lines.filter((line) => line === 'dial skill: codex list full (64)')).toHaveLength(1)
    // Each try: the default home at the start, the new one at the first scan; the second scan tries nothing.
    expect(r.counted.filter(([, kind]) => kind === 'failed')).toEqual([['codex', 'failed', 'full'], ['codex', 'failed', 'full']])
  })

  it('a skills folder the person deleted makes no room in a full record', () => {
    const dataDir = folder()
    const listed = listedFolders(MAX_HOMES)
    dialOnce(dataDir, { claude: [], codex: listed })
    const r = rig({ dataDir })
    r.writer.started()
    // Its home stays.
    rmSync(listed[5], { recursive: true })
    const fresh = folder()

    r.writer.scanned([ownerIn(fresh)])

    expect(existsSync(join(fresh, 'skills'))).toBe(false)
    expect(existsSync(listed[5])).toBe(false)
    expect(readSetup(dataDir).homes.codex).toEqual(listed)
  })

  it('a refused home costs no file work on the next scan, until an engine is turned off or on', () => {
    const r = rig()
    // No skills folder to be had: a file in its place.
    const noFolder = folder()
    writeFileSync(join(noFolder, 'skills'), 'mine')
    // A write that fails: a dial folder that takes no file.
    const shut = folder()
    mkdirSync(join(skillsAt(shut), DIAL_SKILL_NAMES.codex))
    chmodSync(join(shut, 'skills', DIAL_SKILL_NAMES.codex), 0o500)
    const owners = [ownerIn(noFolder), ownerIn(shut)]
    r.writer.started()
    r.writer.scanned(owners)
    const reads = r.read.removed

    r.writer.scanned(owners)
    expect(r.read.removed).toBe(reads)
    // Each tried once: the default home set up, then the two that could not be written.
    expect(r.counted).toEqual([['codex', 'set up'], ['codex', 'failed', 'write'], ['codex', 'failed', 'write']])

    // dial-skill.json written with nothing changed in it, as an enable with nothing removed writes it: neither is tried.
    chmodSync(join(shut, 'skills', DIAL_SKILL_NAMES.codex), 0o700)
    writeRemoved(r.dataDir, 'codex', false)
    r.writer.scanned(owners)
    expect(skillGone(shut)).toBe(true)

    // A disable, then an enable: each is tried once more.
    writeRemoved(r.dataDir, 'codex', true)
    r.writer.scanned(owners)
    writeRemoved(r.dataDir, 'codex', false)
    r.writer.scanned(owners)
    expect(hasSkill(shut)).toBe(true)

    // A full record refuses a new home the same way.
    const dataDir = folder()
    dialOnce(dataDir, { claude: [], codex: listedFolders(MAX_HOMES) })
    const full = rig({ dataDir })
    const fresh = folder()
    full.writer.started()
    full.writer.scanned([ownerIn(fresh)])
    const fullReads = full.read.removed
    full.writer.scanned([ownerIn(fresh)])
    expect(full.read.removed).toBe(fullReads)
  })

  it('refused paths give a reason and no path', () => {
    const r = rig({ uid: uid + 1 })
    const [someone, gone] = [folder(), folder()]
    rmSync(gone, { recursive: true })
    const owners = [
      { ...ownerIn(someone), record: join(someone, 'archived_sessions', '2026', '11', '16', 'rollout-a.jsonl') },
      // By its real path, as lsof names it.
      ownerIn(join(realpathSync(r.dataDir), 'codex')),
      // Owned by this test's user, which is not the setup's.
      ownerIn(someone),
      ownerIn(gone),
    ]

    r.writer.started()
    r.writer.scanned(owners)
    r.writer.scanned(owners)

    expect(r.lines).toEqual(['dial skill: claude held (agents not known)', 'dial skill: path refused (shape)', 'dial skill: path refused (owner)', 'dial skill: path refused (missing)'])
    expect(r.lines.join('\n')).not.toContain('/')
    expect(existsSync(join(someone, 'skills'))).toBe(false)
    expect(existsSync(gone)).toBe(false)
  })

  it('a rollout in the data dir by its real path gives no home', () => {
    // lsof names a file by its real path, and the data dir can be reached through a link (macOS's /var is /private/var).
    const real = folder()
    const dataDir = join(folder(), 'data')
    symlinkSync(real, dataDir)
    dialOnce(dataDir)
    const r = rig({ dataDir })
    const inData = join(realpathSync(real), 'codex')
    mkdirSync(inData)

    r.writer.started()
    r.writer.scanned([ownerIn(inData)])

    expect(existsSync(join(inData, 'skills'))).toBe(false)
    expect(r.lines).toContain('dial skill: path refused (shape)')
  })

  describe('a recorded folder that is gone is dropped at each pass, and nothing is made again', () => {
    it('at the start pass', () => {
      const r = rig()
      const gone = folder()
      // The default home already recorded: the pass records nothing new.
      dialOnce(r.dataDir, { claude: [], codex: [skillsAt(gone), skillsAt(r.codexHome)] })
      rmSync(gone, { recursive: true })

      r.writer.started()

      expect(existsSync(gone)).toBe(false)
      expect(readSetup(r.dataDir).homes.codex).toEqual([skillsOf(r.codexHome)])
    })

    it('at a scan that records a new home', () => {
      const dataDir = folder()
      const listed = listedFolders(MAX_HOMES)
      dialOnce(dataDir, { claude: [], codex: listed })
      const r = rig({ dataDir })
      r.writer.started()
      rmSync(join(listed[5], '..'), { recursive: true })
      const fresh = folder()

      r.writer.scanned([ownerIn(fresh)])

      expect(hasSkill(fresh)).toBe(true)
      expect(existsSync(listed[5])).toBe(false)
      const now = readSetup(dataDir).homes.codex
      expect(now).toHaveLength(MAX_HOMES)
      expect(now).toContain(skillsOf(fresh))
      expect(now).not.toContain(listed[5])
    })
  })

  it('a recorded folder that cannot be looked at now stays recorded, unwritten', () => {
    const r = rig()
    const [shut, gone] = [folder(), folder()]
    const listed = [skillsAt(shut), skillsAt(gone)]
    dialOnce(r.dataDir, { claude: [], codex: listed })
    rmSync(gone, { recursive: true })
    // No search permission on the home: stat of its skills folder fails with EACCES, which says nothing of it being gone.
    chmodSync(shut, 0o600)

    r.writer.started()

    chmodSync(shut, 0o700)
    expect(readSetup(r.dataDir).homes.codex).toEqual([listed[0], skillsOf(r.codexHome)])
    expect(existsSync(join(listed[0], DIAL_SKILL_NAMES.codex))).toBe(false)
  })

  it('a home whose skills folder no record could hold gets no skill, not even an empty folder, and is counted', () => {
    // U+0085 is a control character the record refuses: written, the skill would be one a disable never finds.
    const codexHome = join(folder(), 'co\u0085dex')
    mkdirSync(codexHome)
    const r = rig({ codexHome })

    r.writer.started()

    expect(existsSync(join(codexHome, 'skills'))).toBe(false)
    expect(readSetup(r.dataDir).homes.codex).toEqual([])
    expect(r.lines).toEqual(['dial skill: path refused (shape)', counts([0, 0], [0, 0, 1])])
    expect(r.counted).toEqual([['codex', 'failed', 'shape']])

    // Its skills folder a link to one whose path no record could hold.
    const linked = folder()
    const target = join(folder(), 'sk\u0085ills')
    mkdirSync(target)
    symlinkSync(target, join(linked, 'skills'))
    const viaLink = rig({ codexHome: linked })

    viaLink.writer.started()

    expect(existsSync(join(target, DIAL_SKILL_NAMES.codex))).toBe(false)
    expect(viaLink.lines).toEqual(['dial skill: path refused (shape)', counts([0, 0], [0, 0, 1])])
    expect(viaLink.counted).toEqual([['codex', 'failed', 'shape']])
  })

  it('a home whose record cannot be saved keeps no skill', () => {
    const r = rig()
    chmodSync(r.dataDir, 0o500)
    const other = folder()

    r.writer.started()
    r.writer.scanned([ownerIn(other)])

    expect(skillGone(r.codexHome)).toBe(true)
    expect(skillGone(other)).toBe(true)
    expect(readSetup(r.dataDir)).toEqual({ dial: true, homes: { claude: [], codex: [] }, pluginHomes: [] })
  })

  it('a home whose record cannot be saved keeps a skill this pass did not write', () => {
    // The command wrote the default home's at enable, and its own disable finds it.
    const r = rig()
    writeSkill(skillsAt(r.codexHome), 'codex')
    chmodSync(r.dataDir, 0o500)

    r.writer.started()

    expect(hasSkill(r.codexHome)).toBe(true)
  })

  it('a write, a removal or a record that fails is counted, with no path', () => {
    // A skill folder that takes no file.
    const r = rig()
    mkdirSync(join(skillsAt(r.codexHome), DIAL_SKILL_NAMES.codex))
    chmodSync(join(r.codexHome, 'skills', DIAL_SKILL_NAMES.codex), 0o500)
    r.writer.started()
    expect(r.lines).toEqual([counts([0, 0], [0, 0, 1])])
    expect(r.counted).toEqual([['codex', 'failed', 'write']])

    // Removed, and ours in a recorded folder that lets nothing go.
    const stuck = folder()
    const dataDir = folder()
    writeSkill(skillsAt(stuck), 'codex')
    chmodSync(join(stuck, 'skills', DIAL_SKILL_NAMES.codex), 0o500)
    dialOnce(dataDir, { claude: [], codex: [skillsOf(stuck)] })
    const off = rig({ dataDir, removed: () => ({ codex: true }) })
    off.writer.started()
    chmodSync(join(stuck, 'skills', DIAL_SKILL_NAMES.codex), 0o700)
    expect(off.lines).toEqual([counts([0, 0], [0, 0, 1])])
    expect(off.counted).toEqual([['codex', 'left removed'], ['codex', 'failed', 'write']])

    // A record that cannot be saved: what was written goes again.
    const unsaved = rig()
    chmodSync(unsaved.dataDir, 0o500)
    unsaved.writer.started()
    expect(unsaved.lines).toEqual([counts([0, 0], [1, 1, 1])])
    expect(unsaved.counted).toEqual([['codex', 'failed', 'save']])

    expect([...r.lines, ...off.lines, ...unsaved.lines].join('\n')).not.toContain('/')
  })

  it('on Windows a start, an attach and a scan write the skill into a home in the profile, and none outside it', () => {
    // Windows gives no uid: there a home is this account's when it is a real folder in the profile (dialSkill.ts).
    const profile = folder()
    const inProfile = (name: string): string => {
      mkdirSync(join(profile, name))
      return join(profile, name)
    }
    const [claudeHome, codexHome, other, outside] = [inProfile('.claude'), inProfile('.codex'), inProfile('codex-b'), folder()]
    // os.homedir() reads HOME first.
    vi.stubEnv('HOME', profile)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    try {
      // A dial attached here once: a start writes the default homes, and a scan the home a Codex session is in.
      const r = rig({ uid: -1, claudeHome, codexHome })
      pluginOn(claudeHome)
      r.writer.started()
      r.writer.scanned([ownerIn(other), ownerIn(outside)])
      expect(hasSkill(claudeHome, 'claude')).toBe(true)
      for (const home of [codexHome, other]) expect(hasSkill(home)).toBe(true)
      expect(existsSync(join(outside, 'skills', DIAL_SKILL_NAMES.codex))).toBe(false)

      // Never one: the first attach records the dial and writes.
      const first = rig({ uid: -1, claudeHome: inProfile('.claude-b'), codexHome: inProfile('.codex-b') }, false)
      first.writer.attached()
      expect(readSetup(first.dataDir).dial).toBe(true)
      expect(hasSkill(first.codexHome)).toBe(true)
    } finally {
      Object.defineProperty(process, 'platform', platform)
      vi.unstubAllEnvs()
    }
  })
})

describe('what the person removed stays removed, and Harness\'s own is kept current', () => {
  /** A rig whose Claude Code answer is its plugin's, on: it stays as the clock runs, where the core's none coming to hold
   *  a minute on would turn Claude Code off, and an engine turned off tries every refused home again. */
  const steady = (): ReturnType<typeof rig> => {
    const r = rig()
    pluginOn(r.claudeHome)
    return r
  }

  it('a recorded home whose skill was deleted is not written again: at a start, an attach and a scan', () => {
    const r = rig()
    const home = folder()
    writeSkill(skillsAt(r.codexHome), 'codex')
    writeSkill(skillsAt(home), 'codex')
    const listed = [skillsOf(r.codexHome), skillsOf(home)]
    dialOnce(r.dataDir, { claude: [], codex: listed })
    rmSync(skillFile(home))

    r.writer.started()
    r.writer.attached()
    r.writer.scanned([ownerIn(home)])

    expect(skillGone(home)).toBe(true)
    expect(readSetup(r.dataDir).homes.codex).toEqual(listed)
    expect(r.counted).toEqual([['codex', 'left removed']])
    expect(r.lines).toEqual(['dial skill: claude held (agents not known)'])
  })

  it('a Claude Code skill the person deleted stays deleted through the plugin turned off and on again', () => {
    const adopted = folder()
    const r = rig({ adopted: () => ({ claude: [adopted], codex: [] }) })
    pluginOn(r.claudeHome)
    r.writer.started()
    rmSync(skillFile(adopted, 'claude'))

    // Turned off, then on again, through /plugin.
    writeFileSync(join(r.claudeHome, 'settings.json'), JSON.stringify({ enabledPlugins: {} }))
    r.writer.scanned([])
    pluginOn(r.claudeHome)
    r.writer.scanned([])

    expect(skillGone(adopted)).toBe(true)
    // The one Harness took out at off is written again.
    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    expect(sorted(readSetup(r.dataDir).homes.claude)).toEqual(sorted([r.claudeHome, adopted].map(skillsOf)))
  })

  it('Claude Code settings that say nothing change nothing: the skill stays while the plugin was last read on', () => {
    const r = rig()
    pluginOn(r.claudeHome)
    r.writer.started()

    // Half written, or edited by hand.
    writeFileSync(join(r.claudeHome, 'settings.json'), '{ "enabledPlugins": ')
    r.writer.scanned([])

    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    expect(readSetup(r.dataDir).homes.claude).toEqual([skillsOf(r.claudeHome)])
  })

  it('a recorded home whose skills folder was deleted is not made again while its home is there', () => {
    const r = rig()
    const other = folder()
    const listed = [skillsAt(r.codexHome), skillsAt(other)]
    dialOnce(r.dataDir, { claude: [], codex: listed })
    for (const home of [r.codexHome, other]) rmSync(join(home, 'skills'), { recursive: true })

    r.writer.started()
    r.writer.attached()
    r.writer.scanned([ownerIn(other)])

    for (const home of [r.codexHome, other]) expect(existsSync(join(home, 'skills'))).toBe(false)
    expect(readSetup(r.dataDir).homes.codex).toEqual(listed)
    expect(r.counted).toEqual([['codex', 'left removed'], ['codex', 'left removed']])
  })

  it('a recorded folder whose home is gone leaves the record, and that home made again is a new home', () => {
    const r = rig()
    const home = folder()
    writeSkill(skillsAt(home), 'codex')
    const listed = skillsOf(home)
    dialOnce(r.dataDir, { claude: [], codex: [listed] })
    rmSync(home, { recursive: true })

    r.writer.started()
    expect(readSetup(r.dataDir).homes.codex).toEqual([skillsOf(r.codexHome)])

    mkdirSync(home)
    r.writer.scanned([ownerIn(home)])

    expect(hasSkill(home)).toBe(true)
    expect(readSetup(r.dataDir).homes.codex).toEqual([skillsOf(r.codexHome), listed])
    expect(r.counted).toEqual([['codex', 'set up'], ['codex', 'set up']])
  })

  it('0.6.58\'s file, the old marker line, in a recorded home is written again', () => {
    const r = rig()
    oldSkillIn(skillsAt(r.codexHome))
    dialOnce(r.dataDir, { claude: [], codex: [skillsOf(r.codexHome)] })

    r.writer.started()

    expect(hasSkill(r.codexHome)).toBe(true)
    expect(r.counted).toEqual([['codex', 'updated']])
    expect(r.lines).toEqual([counts([0, 0], [1, 0])])
  })

  // Codex lists every skill folder: its dial skill under the old name and the new one would be two.
  it('Codex\'s skill an older release wrote as dial moves to its own name, in a recorded home and a scanned one', () => {
    const r = rig()
    const older = DIAL_SKILLS.codex.replace(`name: ${DIAL_SKILL_NAMES.codex}`, 'name: dial').replace('a Harness dial.', 'a Harness dial on their desk.')
    const scanned = folder()
    for (const skills of [skillsAt(r.codexHome), skillsAt(scanned)]) {
      mkdirSync(join(skills, 'dial'))
      writeFileSync(join(skills, 'dial', 'SKILL.md'), older)
    }
    dialOnce(r.dataDir, { claude: [], codex: [skillsOf(r.codexHome)] })

    r.writer.started()
    r.writer.scanned([ownerIn(scanned)])

    for (const home of [r.codexHome, scanned]) {
      expect(readdirSync(join(home, 'skills')), home).toEqual([DIAL_SKILL_NAMES.codex])
      expect(hasSkill(home), home).toBe(true)
    }
    expect(r.counted).toEqual([['codex', 'updated'], ['codex', 'set up']])
  })

  it('an older dial skill that cannot be taken out is said once a run, by its name and code, never its path', () => {
    const r = rig()
    const skills = skillsAt(r.codexHome)
    writeSkill(skills, 'codex')
    oldSkillIn(skills)
    // A folder that lets no file in it go.
    chmodSync(join(skills, 'dial'), 0o500)
    dialOnce(r.dataDir, { claude: [], codex: [skills] })

    // Each pass brings the recorded folder current, and tries the older one again.
    r.writer.started()
    r.writer.started()
    r.writer.attached()
    chmodSync(join(skills, 'dial'), 0o700)

    expect(r.lines).toEqual(['dial skill: old dial not removed (EACCES)'])
    expect(hasSkill(r.codexHome)).toBe(true)
    expect(existsSync(join(skills, 'dial', 'SKILL.md'))).toBe(true)
    expect(readSetup(r.dataDir).homes.codex).toEqual([skills])
  })

  it('a new home counts set up; one already holding Codex\'s text is recorded and counts nothing', () => {
    const r = rig()
    const holding = folder()
    writeSkill(skillsAt(holding), 'codex')

    r.writer.started()
    r.writer.scanned([ownerIn(holding)])

    expect(readSetup(r.dataDir).homes.codex).toEqual([skillsOf(r.codexHome), skillsOf(holding)])
    expect(r.counted).toEqual([['codex', 'set up']])
  })

  it('a Codex default home that appears after the start is written at the next scan', () => {
    const r = rig()
    rmSync(r.codexHome, { recursive: true })
    r.writer.started()
    expect(existsSync(r.codexHome)).toBe(false)

    // Codex installed since.
    mkdirSync(r.codexHome)
    r.writer.scanned([])

    expect(hasSkill(r.codexHome)).toBe(true)
    expect(readSetup(r.dataDir).homes.codex).toEqual([skillsOf(r.codexHome)])
    expect(r.counted).toEqual([['codex', 'set up']])
  })

  it('a home that could not be written is tried again no sooner than an hour later', () => {
    const r = steady()
    // A skill folder that takes no file.
    const dial = join(skillsAt(r.codexHome), DIAL_SKILL_NAMES.codex)
    mkdirSync(dial)
    chmodSync(dial, 0o500)
    r.writer.started()
    expect(r.counted).toEqual([['codex', 'failed', 'write']])
    chmodSync(dial, 0o700)

    // Its sessions are in the scan too: neither the default home's look nor the owners' tries it before the hour.
    r.clock.at = 3_599_999
    r.writer.scanned([ownerIn(r.codexHome)])
    expect(skillGone(r.codexHome)).toBe(true)

    r.clock.at = 3_600_000
    r.writer.scanned([ownerIn(r.codexHome)])
    expect(hasSkill(r.codexHome)).toBe(true)
    expect(r.counted).toEqual([['codex', 'failed', 'write'], ['codex', 'set up']])
  })

  it('each refused home waits out its own hour', () => {
    const r = steady()
    // No skills folder to be had: a file in its place.
    const [a, b] = [folder(), folder()]
    for (const home of [a, b]) writeFileSync(join(home, 'skills'), 'mine')
    const tries = (): number => r.counted.filter(([, kind]) => kind === 'failed').length
    r.writer.started()

    r.writer.scanned([ownerIn(a)])
    r.clock.at = 59 * 60_000
    r.writer.scanned([ownerIn(a), ownerIn(b)])
    expect(tries()).toBe(2)

    // A's hour is up, B's is not.
    r.clock.at = 60 * 60_000
    r.writer.scanned([ownerIn(a), ownerIn(b)])
    expect(tries()).toBe(3)

    r.clock.at = 119 * 60_000
    r.writer.scanned([ownerIn(a), ownerIn(b)])
    expect(tries()).toBe(4)
  })

  it('Claude Code saving another setting tries no refused home again', () => {
    const r = steady()
    const noFolder = folder()
    writeFileSync(join(noFolder, 'skills'), 'mine')
    r.writer.started()
    r.writer.scanned([ownerIn(noFolder)])

    r.clock.at = 60_000
    writeFileSync(join(r.claudeHome, 'settings.json'), JSON.stringify({ theme: 'dark', enabledPlugins: { [DIAL_PLUGIN_ID]: true } }))
    r.writer.scanned([ownerIn(noFolder)])

    expect(r.counted.filter(([, kind]) => kind === 'failed')).toEqual([['codex', 'failed', 'write']])
  })

  it('a home that could not be written waits out its hour through an attach', () => {
    const r = steady()
    // A skill folder that takes no file.
    const dial = join(skillsAt(r.codexHome), DIAL_SKILL_NAMES.codex)
    mkdirSync(dial)
    chmodSync(dial, 0o500)
    r.writer.attached()
    // A replug two minutes later neither tries it nor counts it again.
    r.clock.at = 120_000
    r.writer.attached()
    chmodSync(dial, 0o700)
    expect(r.counted).toEqual([['codex', 'failed', 'write']])

    r.clock.at = 3_600_000
    r.writer.scanned([])
    expect(hasSkill(r.codexHome)).toBe(true)
    expect(r.counted).toEqual([['codex', 'failed', 'write'], ['codex', 'set up']])
  })

  it('a recorded folder whose skill cannot be brought current is tried once, and waits out its hour through an attach', () => {
    const r = steady()
    // The default home's, so the pass's look at the record and at the home both meet it.
    const skills = skillsAt(r.codexHome)
    oldSkillIn(skills)
    dialOnce(r.dataDir, { claude: [], codex: [skills] })
    // A skills folder that takes no new folder, as the old file moves to Codex's name.
    chmodSync(skills, 0o500)
    r.writer.attached()
    r.clock.at = 120_000
    r.writer.attached()
    r.writer.scanned([ownerIn(r.codexHome)])
    chmodSync(skills, 0o700)
    expect(r.counted).toEqual([['codex', 'failed', 'write']])

    r.clock.at = 3_600_000
    r.writer.attached()
    expect(hasSkill(r.codexHome)).toBe(true)
    expect(r.counted).toEqual([['codex', 'failed', 'write'], ['codex', 'updated']])
  })
})

describe('Claude Code while Harness runs a Claude agent of its own (docs/plans/2026-11-22-needs-you-notify-design.md)', () => {
  /** The plugin turned off by the person, as `claude plugin disable` and /plugin leave it. */
  const pluginOff = (claudeHome: string): void =>
    writeFileSync(join(claudeHome, 'settings.json'), JSON.stringify({ enabledPlugins: { [DIAL_PLUGIN_ID]: false } }))
  /** The plugin uninstalled through /plugin: its entry gone, which says nothing of the person's wish. */
  const pluginGone = (claudeHome: string): void =>
    writeFileSync(join(claudeHome, 'settings.json'), JSON.stringify({ enabledPlugins: {} }))
  /** The open scan's interval (services/devices.ts OPEN_SCAN_MS): how long a none must hold before it is acted on. */
  const SCAN_MS = 60_000

  it('Claude Code on with its plugin not on while Harness lists a Claude agent of its own', () => {
    const r = rig()
    r.agents.now = 'listed'

    r.writer.started()

    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    expect(readSetup(r.dataDir).homes.claude).toEqual([skillsOf(r.claudeHome)])
  })

  it('a write a Harness Claude agent brought with the plugin not on counts set up, with agent', () => {
    const adopted = folder()
    const r = rig({ adopted: () => ({ claude: [adopted], codex: [] }) })
    writeSkill(skillsAt(adopted), 'claude')
    r.agents.now = 'listed'

    r.writer.started()

    // The adopted home already held it: only the default home's is a write.
    expect(r.counted).toEqual([['claude', 'set up', 'agent'], ['codex', 'set up']])
  })

  it('the last Harness Claude agent gone with the plugin not on takes our skill once none has held a scan\'s minute', () => {
    // A core restarting lists none of its agents until it has restored them: acted on at once, that none would take
    // the skill out of every Claude Code home.
    const r = rig()
    r.agents.now = 'listed'
    r.writer.started()
    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)

    // Two passes back to back, as a moment runs them, and a scan within the minute keep it.
    r.agents.now = 'none'
    r.writer.scanned([])
    r.writer.scanned([])
    r.clock.at += SCAN_MS - 1
    r.writer.scanned([])
    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    expect(readSetup(r.dataDir).homes.claude).toEqual([skillsOf(r.claudeHome)])

    r.clock.at += 1
    r.writer.scanned([])
    expect(skillGone(r.claudeHome)).toBe(true)
    expect(readSetup(r.dataDir).homes.claude).toEqual([])
  })

  it('a Claude agent listed again within the minute starts the wait over', () => {
    const r = rig()
    r.agents.now = 'listed'
    r.writer.started()
    r.agents.now = 'none'
    r.writer.scanned([])
    r.clock.at += SCAN_MS / 2
    r.agents.now = 'listed'
    r.writer.scanned([])

    r.clock.at += SCAN_MS / 2
    r.agents.now = 'none'
    r.writer.scanned([])
    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)

    r.clock.at += SCAN_MS
    r.writer.scanned([])
    expect(skillGone(r.claudeHome)).toBe(true)
  })

  it('a none read again after no pass for longer than two scans starts its wait over', () => {
    // No dial for hours, then one attaches while a restarted core restores its agents: the none it lists then is new,
    // not the one read before the dial went, and no read in between saw the core list none.
    const r = rig()
    r.agents.now = 'listed'
    r.writer.started()
    r.agents.now = 'none'
    r.writer.scanned([])

    r.clock.at += 2 * 3_600_000
    r.writer.attached()
    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    expect(readSetup(r.dataDir).homes.claude).toEqual([skillsOf(r.claudeHome)])

    r.clock.at += SCAN_MS
    r.writer.scanned([])
    expect(skillGone(r.claudeHome)).toBe(true)
  })

  it('none right after not known leaves everything as it is until it has held a scan\'s minute', () => {
    // A devices start beside a core restoring its agents, with the plugin not on: its first view lists none of them yet.
    const r = rig()
    const skills = skillsAt(r.claudeHome)
    oldSkillIn(skills)
    dialOnce(r.dataDir, { claude: [skills], codex: [] })
    r.agents.now = 'unknown'
    r.writer.started()

    r.agents.now = 'none'
    r.writer.scanned([])
    r.writer.scanned([])

    expect(existsSync(skillFile(r.claudeHome, 'claude')) && readFileSync(skillFile(r.claudeHome, 'claude'), 'utf8')).toBe(OLD_SKILL)
    expect(readSetup(r.dataDir).homes.claude).toEqual([skills])

    r.clock.at += SCAN_MS
    r.writer.scanned([])
    expect(skillGone(r.claudeHome)).toBe(true)
    expect(readSetup(r.dataDir).homes.claude).toEqual([])
  })

  it('the person\'s own plugin off wins over a Harness Claude agent', () => {
    const r = rig()
    pluginOff(r.claudeHome)
    r.agents.now = 'listed'
    r.writer.started()
    expect(existsSync(join(r.claudeHome, 'skills'))).toBe(false)

    // The skill there from a Harness Claude agent, then the person turns the plugin off.
    const later = rig()
    later.agents.now = 'listed'
    later.writer.started()
    expect(hasSkill(later.claudeHome, 'claude')).toBe(true)
    pluginOff(later.claudeHome)
    later.writer.scanned([])
    expect(skillGone(later.claudeHome)).toBe(true)
    expect(readSetup(later.dataDir).homes.claude).toEqual([])
  })

  it('the person\'s plugin off is one read: settings half written right after it still keep the skill out', () => {
    // Claude Code writing its settings again during the pass: a second read would find them saying nothing.
    const r = rig()
    pluginOff(r.claudeHome)
    r.agents.now = 'listed'
    const settings = join(r.claudeHome, 'settings.json')
    const module = fs as unknown as Record<string, (...args: unknown[]) => unknown>
    const open = module.openSync
    let opens = 0
    vi.spyOn(module, 'openSync').mockImplementation((...args) => {
      if (args[0] === settings && ++opens === 2) writeFileSync(settings, '{"enabledPlugins":{')
      return open(...args)
    })

    r.writer.started()

    expect(existsSync(join(r.claudeHome, 'skills'))).toBe(false)
  })

  it('claude: false wins over a Harness Claude agent', () => {
    const r = rig({ removed: () => ({ claude: true }) })
    r.agents.now = 'listed'

    r.writer.started()

    expect(existsSync(join(r.claudeHome, 'skills'))).toBe(false)
  })

  it('not known yet at a start changes nothing', () => {
    // A devices restart with the plugin off, before the core's agents are read: the skill a Harness Claude agent brought
    // is neither taken out nor brought current, and a home without one gets none.
    const adopted = folder()
    const r = rig({ adopted: () => ({ claude: [adopted], codex: [] }) })
    const skills = skillsAt(r.claudeHome)
    oldSkillIn(skills)
    dialOnce(r.dataDir, { claude: [skills], codex: [] })
    r.agents.now = 'unknown'

    r.writer.started()

    expect(existsSync(skillFile(r.claudeHome, 'claude')) && readFileSync(skillFile(r.claudeHome, 'claude'), 'utf8')).toBe(OLD_SKILL)
    expect(readSetup(r.dataDir).homes.claude).toEqual([skills])
    expect(existsSync(join(adopted, 'skills'))).toBe(false)

    // The first view lands, with a Claude agent listed: a new stamp, so the next scan sets Claude Code up.
    r.agents.now = 'listed'
    r.writer.scanned([])

    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    expect(hasSkill(adopted, 'claude')).toBe(true)
    expect(sorted(readSetup(r.dataDir).homes.claude)).toEqual(sorted([skills, skillsOf(adopted)]))
  })

  it('a scan that still finds Claude Code held says so once; the start pass does not', () => {
    const r = rig()
    r.agents.now = 'unknown'
    r.writer.started()
    r.writer.attached()
    expect(r.lines).toEqual([counts([0, 0], [1, 0])])

    r.writer.scanned([])
    r.writer.scanned([])

    expect(r.lines).toEqual([counts([0, 0], [1, 0]), 'dial skill: claude held (agents not known)'])
  })

  it('an unknown read after a known one keeps the known answer', () => {
    const r = rig()
    rmSync(r.claudeHome, { recursive: true })
    r.agents.now = 'listed'
    r.writer.started()

    // Claude Code installed since, and a read that does not know: the scan writes its home as the known answer says.
    mkdirSync(r.claudeHome)
    r.agents.now = 'unknown'
    r.writer.scanned([])

    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    expect(readSetup(r.dataDir).homes.claude).toEqual([skillsOf(r.claudeHome)])
  })

  it('a Codex disable keeps a folder it shares with Claude while Claude is not known yet', () => {
    const r = rig({ removed: () => ({ codex: true }) })
    // Codex's skills linked to Claude Code's, as a person may link them, holding the skill a Harness Claude agent brought.
    const shared = skillsAt(r.claudeHome)
    symlinkSync(shared, join(r.codexHome, 'skills'))
    writeSkill(shared, 'claude')
    dialOnce(r.dataDir, { claude: [shared], codex: [shared] })
    r.agents.now = 'unknown'

    r.writer.started()

    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    expect(readSetup(r.dataDir).homes).toEqual({ claude: [shared], codex: [] })
  })

  it('the race: the plugin read gone within a pass while not known yet writes nothing more and takes nothing out', () => {
    // The recorded folder is the person's other home's; the default home has none yet.
    const listedHome = folder()
    let reads = 0
    const r = rig({
      removed: () => {
        // Uninstalled through /plugin right after the pass read it on: Codex's read is the second.
        if (++reads === 2) pluginGone(r.claudeHome)
        return {}
      },
    })
    pluginOn(r.claudeHome)
    const listed = skillsAt(listedHome)
    writeSkill(listed, 'claude')
    dialOnce(r.dataDir, { claude: [listed], codex: [] })
    r.agents.now = 'unknown'

    r.writer.started()

    expect(existsSync(join(r.claudeHome, 'skills'))).toBe(false)
    expect(hasSkill(listedHome, 'claude')).toBe(true)
    expect(readSetup(r.dataDir).homes.claude).toEqual([listed])
  })

  it('the race: the plugin read gone right after a write while not known yet keeps what was written', () => {
    const r = rig({
      removed: () => {
        if (existsSync(skillFile(r.claudeHome, 'claude'))) pluginGone(r.claudeHome)
        return {}
      },
    })
    pluginOn(r.claudeHome)
    r.agents.now = 'unknown'

    r.writer.started()

    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    expect(readSetup(r.dataDir).homes.claude).toEqual([skillsOf(r.claudeHome)])
  })

  it('the agents are read once a pass, and not before a dial', () => {
    const never = rig({}, false)
    never.writer.started()
    never.writer.scanned([])
    expect(never.agents.reads).toBe(0)

    const r = rig()
    r.writer.started()
    expect(r.agents.reads).toBe(1)
    r.writer.attached()
    expect(r.agents.reads).toBe(2)
    r.writer.scanned([])
    expect(r.agents.reads).toBe(3)

    // A changed answer is a new stamp: the scan's one read is the start pass's too.
    r.agents.now = 'listed'
    r.writer.scanned([])
    expect(r.agents.reads).toBe(4)
    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
  })
})

describe('the record the plugin\'s setup reads', () => {
  it('the plugin\'s version is saved beside the dial and the homes, and a home recorded later keeps it', () => {
    const other = folder()
    const r = rig()
    r.writer.started()
    expect(r.writer.plugin()).toBeUndefined()

    expect(r.writer.recordPlugin('0.6.59')).toBe(true)

    expect(r.writer.plugin()).toBe('0.6.59')
    expect(readSetup(r.dataDir)).toEqual({ dial: true, plugin: '0.6.59', homes: { claude: [], codex: [skillsOf(r.codexHome)] }, pluginHomes: [] })
    r.writer.scanned([ownerIn(other)])
    expect(readSetup(r.dataDir)).toEqual({ dial: true, plugin: '0.6.59', homes: { claude: [], codex: [skillsOf(r.codexHome), skillsOf(other)] }, pluginHomes: [] })

    // The next start reads it back.
    const again = rig({ dataDir: r.dataDir, codexHome: r.codexHome })
    again.writer.started()
    expect(again.writer.plugin()).toBe('0.6.59')

    // Not saved: false, and the version saved stays the one read.
    chmodSync(r.dataDir, 0o500)
    expect(r.writer.recordPlugin('0.6.60')).toBe(false)
    expect(r.writer.plugin()).toBe('0.6.59')

    // A value a read would drop is not saved either: after a restart the plugin would read as never set up.
    chmodSync(r.dataDir, 0o700)
    expect(r.writer.recordPlugin('0.6.60 beta')).toBe(false)
    expect(r.writer.plugin()).toBe('0.6.59')
  })

  it('recordPluginHomes saves the whole record', () => {
    const r = rig()
    r.writer.started()
    expect(r.writer.recordPlugin('0.6.59')).toBe(true)
    expect(r.writer.pluginHomes()).toEqual([])
    const homes = [folder(), folder()]

    expect(r.writer.recordPluginHomes(homes)).toBe(true)

    expect(r.writer.pluginHomes()).toEqual(homes)
    expect(readSetup(r.dataDir)).toEqual({ dial: true, plugin: '0.6.59', homes: { claude: [], codex: [skillsOf(r.codexHome)] }, pluginHomes: homes })
    // The next start reads it back.
    const again = rig({ dataDir: r.dataDir, codexHome: r.codexHome })
    again.writer.started()
    expect(again.writer.pluginHomes()).toEqual(homes)
  })

  it('Orca\'s plugin: its version and its held version are kept in the record beside the dial and the editors\'', () => {
    const other = folder()
    const r = rig()
    // Not read yet: nothing is known, so nothing is written over the record.
    expect(r.writer.orca()).toBeUndefined()
    r.writer.started()
    expect(r.writer.orca()).toEqual({ dial: true })
    expect(r.writer.recordVscode('0.6.60')).toBe(true)

    expect(r.writer.recordOrca('0.6.70')).toBe(true)
    expect(r.writer.recordOrcaHeld('0.6.71')).toBe(true)

    expect(r.writer.orca()).toEqual({ dial: true, version: '0.6.70', held: '0.6.71' })
    expect(readSetup(r.dataDir)).toEqual({ dial: true, vscode: '0.6.60', orca: '0.6.70', orcaHeld: '0.6.71', homes: { claude: [], codex: [skillsOf(r.codexHome)] }, pluginHomes: [] })
    // The skill's own save keeps them.
    r.writer.scanned([ownerIn(other)])
    expect(readSetup(r.dataDir)).toMatchObject({ vscode: '0.6.60', orca: '0.6.70', orcaHeld: '0.6.71', homes: { codex: [r.codexHome, other].map(skillsOf) } })
    // The next start reads them back.
    const again = rig({ dataDir: r.dataDir, codexHome: r.codexHome })
    again.writer.started()
    expect(again.writer.orca()).toEqual({ dial: true, version: '0.6.70', held: '0.6.71' })

    // A value a read would drop is not saved: after a restart the plugin would read as never set up, or never held.
    const saved = readFileSync(join(r.dataDir, DIAL_SETUP_FILE), 'utf8')
    expect(r.writer.recordOrca('0.6.72 beta')).toBe(false)
    expect(r.writer.recordOrcaHeld('0.6.72 beta')).toBe(false)
    expect(r.writer.orca()).toEqual({ dial: true, version: '0.6.70', held: '0.6.71' })
    expect(readFileSync(join(r.dataDir, DIAL_SETUP_FILE), 'utf8')).toBe(saved)
  })

  it('a record that cannot be saved keeps the list as before and says false', () => {
    const r = rig()
    r.writer.started()
    const before = [folder()]
    expect(r.writer.recordPluginHomes(before)).toBe(true)
    const file = join(r.dataDir, DIAL_SETUP_FILE)
    const saved = readFileSync(file, 'utf8')
    chmodSync(r.dataDir, 0o500)

    expect(r.writer.recordPluginHomes([...before, folder()])).toBe(false)

    expect(r.writer.pluginHomes()).toEqual(before)
    expect(readFileSync(file, 'utf8')).toBe(saved)
  })

  it('the skill\'s own saves keep the plugin homes', () => {
    const homes = [folder(), folder()]
    const other = folder()
    const r = rig()
    r.writer.started()
    expect(r.writer.recordPluginHomes(homes)).toBe(true)

    // A scan that records a Codex home, then the plugin brought current.
    r.writer.scanned([ownerIn(other)])
    expect(r.writer.recordPlugin('0.6.60')).toBe(true)

    expect(readSetup(r.dataDir)).toEqual({ dial: true, plugin: '0.6.60', homes: { claude: [], codex: [r.codexHome, other].map(skillsOf) }, pluginHomes: homes })

    // After a restart, a start pass that records a home.
    const adopted = folder()
    const again = rig({ dataDir: r.dataDir, codexHome: r.codexHome, adopted: () => ({ claude: [], codex: [adopted] }) })
    again.writer.started()
    expect(readSetup(r.dataDir).homes.codex).toContain(skillsOf(adopted))
    expect(readSetup(r.dataDir).pluginHomes).toEqual(homes)

    // The first attach's save, on a record with no dial yet.
    const dataDir = folder()
    writeSetup(dataDir, { dial: false, homes: { claude: [], codex: [] }, pluginHomes: homes })
    rig({ dataDir }).writer.attached()
    expect(readSetup(dataDir)).toMatchObject({ dial: true, pluginHomes: homes })
  })

  it('a record that cannot be read is not written over: an attach and a start write nothing, and say so', () => {
    const r = rig()
    r.writer.started()
    expect(r.writer.recordPlugin('0.6.59')).toBe(true)
    // The person removes it.
    rmSync(skillFile(r.codexHome))
    const file = join(r.dataDir, DIAL_SETUP_FILE)
    const before = readFileSync(file, 'utf8')
    r.lines.length = 0
    // Stands for any read error: EACCES, EIO, EMFILE.
    chmodSync(file, 0o000)

    r.writer.attached()

    chmodSync(file, 0o600)
    expect(readFileSync(file, 'utf8')).toBe(before)
    expect(r.writer.plugin()).toBe('0.6.59')
    expect(skillGone(r.codexHome)).toBe(true)
    expect(r.lines).toEqual(['dial setup: record not read'])

    // A start that cannot read it sets nothing up, and the plugin is not wanted.
    const again = rig({ dataDir: r.dataDir, codexHome: r.codexHome })
    chmodSync(file, 0o000)
    again.writer.started()
    chmodSync(file, 0o600)
    expect(readFileSync(file, 'utf8')).toBe(before)
    expect(again.writer.wanted('claude')).toBe(false)
    expect(again.lines).toEqual(['dial setup: record not read'])
  })

  it('a dial-skill.json that cannot be read writes nothing that pass, and whether the plugin is wanted is not known', () => {
    const r = rig()
    pluginOn(r.claudeHome)
    writeRemoved(r.dataDir, 'codex', true)
    const file = join(r.dataDir, DIAL_SKILL_FILE)
    // Stands for any read error: EACCES, EIO, EMFILE.
    chmodSync(file, 0o000)

    r.writer.started()
    r.writer.scanned([ownerIn(folder())])

    for (const home of [r.claudeHome, r.codexHome]) expect(existsSync(join(home, 'skills'))).toBe(false)
    expect(r.writer.wanted('claude')).toBeUndefined()
    expect(r.lines).toEqual(['dial skill: removals not read'])

    // Read again at the next scan once it can be.
    chmodSync(file, 0o600)
    r.writer.scanned([])
    expect(hasSkill(r.claudeHome, 'claude')).toBe(true)
    expect(existsSync(join(r.codexHome, 'skills'))).toBe(false)
  })

  it('wanted: not before a dial, not after disable', () => {
    const r = rig({}, false)
    r.writer.started()
    expect(r.writer.wanted('codex')).toBe(false)
    expect(r.writer.wanted('claude')).toBe(false)

    r.writer.attached()

    expect(r.writer.wanted('codex')).toBe(true)
    // With no plugin on yet: the plugin's own setup is what is wanted.
    expect(r.writer.wanted('claude')).toBe(true)

    writeRemoved(r.dataDir, 'claude', true)
    expect(r.writer.wanted('claude')).toBe(false)
    expect(r.writer.wanted('codex')).toBe(true)
  })
})

describe('the Codex homes Harness Device\'s plugin is set up in', () => {
  it('codexHomes lists the default, adopted and scanned Codex homes handled while Codex is on', () => {
    const [adopted, scanned] = [folder(), folder()]
    const r = rig({ adopted: () => ({ claude: [], codex: [adopted] }) })
    expect(r.writer.codexHomes()).toEqual([])

    r.writer.started()
    expect(sorted([...r.writer.codexHomes()])).toEqual(sorted([r.codexHome, adopted]))

    r.writer.scanned([ownerIn(scanned)])
    expect(sorted([...r.writer.codexHomes()])).toEqual(sorted([r.codexHome, adopted, scanned]))
  })

  it('codexHomes is empty once Codex is removed', () => {
    let removed: DialRemoved = {}
    const r = rig({ removed: () => removed })
    r.writer.started()
    r.writer.scanned([ownerIn(folder())])
    expect(r.writer.codexHomes()).not.toEqual([])

    removed = { codex: true }
    r.writer.started()

    expect(r.writer.codexHomes()).toEqual([])
    // A scan while removed adds none.
    r.writer.scanned([ownerIn(folder())])
    expect(r.writer.codexHomes()).toEqual([])
  })

  it('recordCodexPlugin saves the whole record, and a new setup reads it back', () => {
    const other = folder()
    const r = rig()
    r.writer.started()
    expect(r.writer.recordPlugin('0.6.59')).toBe(true)
    expect(r.writer.codexPlugin()).toEqual({})

    expect(r.writer.recordCodexPlugin(r.codexHome, '0.6.95')).toBe(true)

    expect(r.writer.codexPlugin()).toEqual({ [r.codexHome]: '0.6.95' })
    expect(readSetup(r.dataDir)).toEqual({ dial: true, plugin: '0.6.59', homes: { claude: [], codex: [skillsOf(r.codexHome)] }, pluginHomes: [], codexPlugin: { [r.codexHome]: '0.6.95' } })
    // The skill's own save keeps it.
    r.writer.scanned([ownerIn(other)])
    expect(readSetup(r.dataDir).codexPlugin).toEqual({ [r.codexHome]: '0.6.95' })
    // The next start reads it back.
    const again = rig({ dataDir: r.dataDir, codexHome: r.codexHome })
    again.writer.started()
    expect(again.writer.codexPlugin()).toEqual({ [r.codexHome]: '0.6.95' })
  })

  it('recordCodexPlugin(home, null) removes the entry', () => {
    const other = folder()
    const r = rig()
    r.writer.started()
    expect(r.writer.recordCodexPlugin(r.codexHome, '0.6.95')).toBe(true)
    expect(r.writer.recordCodexPlugin(other, '0.6.95')).toBe(true)

    expect(r.writer.recordCodexPlugin(r.codexHome, null)).toBe(true)

    expect(r.writer.codexPlugin()).toEqual({ [other]: '0.6.95' })
    expect(readSetup(r.dataDir).codexPlugin).toEqual({ [other]: '0.6.95' })
    // The last one gone, the record holds none.
    expect(r.writer.recordCodexPlugin(other, null)).toBe(true)
    expect(r.writer.codexPlugin()).toEqual({})
    expect(JSON.parse(readFileSync(join(r.dataDir, DIAL_SETUP_FILE), 'utf8'))).not.toHaveProperty('codexPlugin')
  })

  it('a record that could not be saved leaves codexPlugin as it was', () => {
    const r = rig()
    r.writer.started()
    expect(r.writer.recordCodexPlugin(r.codexHome, '0.6.95')).toBe(true)
    const file = join(r.dataDir, DIAL_SETUP_FILE)
    const saved = readFileSync(file, 'utf8')

    // A version a read would drop is not saved.
    expect(r.writer.recordCodexPlugin(r.codexHome, '0.6.96 beta')).toBe(false)
    chmodSync(r.dataDir, 0o500)
    expect(r.writer.recordCodexPlugin(r.codexHome, '0.6.96')).toBe(false)
    expect(r.writer.recordCodexPlugin(r.codexHome, null)).toBe(false)

    expect(r.writer.codexPlugin()).toEqual({ [r.codexHome]: '0.6.95' })
    expect(readFileSync(file, 'utf8')).toBe(saved)
  })

  it('recordCodexPlugin refuses a 65th home: false, the record and the file as before', () => {
    const r = rig()
    r.writer.started()
    const homes = Array.from({ length: MAX_HOMES + 1 }, (_, i) => `/Users/someone/codex ${i}`)
    for (const home of homes.slice(0, MAX_HOMES)) expect(r.writer.recordCodexPlugin(home, '0.6.95')).toBe(true)
    const file = join(r.dataDir, DIAL_SETUP_FILE)
    const saved = readFileSync(file, 'utf8')
    const recorded = { ...r.writer.codexPlugin() }

    expect(r.writer.recordCodexPlugin(homes[MAX_HOMES], '0.6.95')).toBe(false)

    expect(r.writer.codexPlugin()).toEqual(recorded)
    expect(readFileSync(file, 'utf8')).toBe(saved)
    // A recorded home's version still changes.
    expect(r.writer.recordCodexPlugin(homes[0], '0.6.96')).toBe(true)
    expect(readSetup(r.dataDir).codexPlugin?.[homes[0]]).toBe('0.6.96')
    // One removed makes room for it.
    expect(r.writer.recordCodexPlugin(homes[1], null)).toBe(true)
    expect(r.writer.recordCodexPlugin(homes[MAX_HOMES], '0.6.95')).toBe(true)
    expect(readSetup(r.dataDir).codexPlugin?.[homes[MAX_HOMES]]).toBe('0.6.95')
    expect(Object.keys(r.writer.codexPlugin())).toHaveLength(MAX_HOMES)
  })
})

const SKIPPED = '[device] dial setup · codex · skipped · temporary'
/** A temporary root of the test's own, and a home in it, by their real paths as lsof names one. */
function temporaryHome() {
  const root = realpathSync(folder())
  const home = join(root, 'codex')
  mkdirSync(home)
  return { home, temporary: { roots: [root], ignoreCase: false } }
}

describe('a temporary Codex home the scan finds', () => {
  const said = (r: { lines: string[] }): number => r.lines.filter((line) => line === SKIPPED).length

  it('gets nothing, and is said once, by a scan', () => {
    const { home, temporary } = temporaryHome()
    const r = rig({ temporary })
    r.writer.started()
    expect(said(r)).toBe(0)

    r.writer.scanned([ownerIn(home)])
    r.writer.scanned([ownerIn(home)])

    expect(readdirSync(home)).toEqual([])
    expect(r.writer.codexHomes()).toEqual([r.codexHome])
    expect(readSetup(r.dataDir).homes.codex).toEqual([skillsOf(r.codexHome)])
    expect(r.counted).toEqual([['codex', 'set up']])
    expect(said(r)).toBe(1)
  })

  it('is read by nothing', () => {
    const { home, temporary } = temporaryHome()
    const [root] = temporary.roots
    const r = rig({ temporary })
    r.writer.started()
    const calls = fileCalls()

    // A home that is gone is judged by its path too, so it is not said refused either.
    r.writer.scanned([ownerIn(home), ownerIn(join(root, 'gone'))])

    // The scan's own stamps were seen, so none under the root is not a watch that saw nothing.
    expect(calls).not.toEqual([])
    expect(calls.filter(([, path]) => String(path).startsWith(root))).toEqual([])
    expect(said(r)).toBe(1)
    expect(r.lines.filter((line) => line.includes('path refused'))).toEqual([])
  })

  it('takes none of the 64 places', () => {
    const { temporary } = temporaryHome()
    const homes = Array.from({ length: MAX_HOMES + 1 }, (_, i) => join(temporary.roots[0], `h${i}`))
    for (const home of homes) mkdirSync(home)
    const last = folder()
    const r = rig({ temporary })
    r.writer.started()

    r.writer.scanned([...homes, last].map((home) => ownerIn(home)))

    expect(hasSkill(last)).toBe(true)
    expect(r.writer.codexHomes()).toEqual([r.codexHome, last])
  })

  it('reached through a link is judged by where it is', () => {
    const { home, temporary } = temporaryHome()
    const link = join(folder(), 'codex')
    symlinkSync(home, link)
    const r = rig({ temporary })
    r.writer.started()

    r.writer.scanned([ownerIn(link)])

    expect(readdirSync(home)).toEqual([])
    expect(r.writer.codexHomes()).toEqual([r.codexHome])
    expect(said(r)).toBe(1)
  })

  it('one outside the roots that is gone is refused as before', () => {
    const { temporary } = temporaryHome()
    const r = rig({ temporary })
    r.writer.started()

    r.writer.scanned([ownerIn(join(folder(), 'gone'))])

    expect(r.lines).toContain('dial skill: path refused (missing)')
    expect(said(r)).toBe(0)
  })

  it.each<[string, (link: string) => Partial<DialHomeSetupDeps>]>([
    ['the default', (link) => ({ codexHome: link })],
    ['adopted or Orca\'s', (link) => ({ adopted: () => ({ claude: [], codex: [link] }) })],
  ])('the person\'s own is served: %s, through a link', (_, given) => {
    const { home, temporary } = temporaryHome()
    const link = join(folder(), 'codex')
    symlinkSync(home, link)
    const r = rig({ temporary, ...given(link) })
    r.writer.started()

    r.writer.scanned([ownerIn(home)])

    expect(hasSkill(home)).toBe(true)
    expect(r.writer.codexHomes()).toContain(home)
    expect(said(r)).toBe(0)
  })

  it('the person\'s own is served: the default, in another case where the platform ignores it', () => {
    const { home, temporary } = temporaryHome()
    const r = rig({ temporary: { ...temporary, ignoreCase: true }, codexHome: home.toUpperCase() })
    r.writer.started()

    r.writer.scanned([ownerIn(home)])

    expect(hasSkill(home)).toBe(true)
    expect(r.writer.codexHomes()).toContain(home)
    expect(said(r)).toBe(0)
  })

  it('the person\'s own homes are resolved once a scan, however many it finds temporary', () => {
    const { home, temporary } = temporaryHome()
    const second = join(temporary.roots[0], 'second')
    mkdirSync(second)
    const r = rig({ temporary })
    r.writer.started()
    const calls = fileCalls()
    const resolved = (): number => calls.filter(([name, path]) => name === 'realpathSync' && path === r.codexHome).length

    r.writer.scanned([])
    expect(resolved()).toBe(0)

    r.writer.scanned([ownerIn(home), ownerIn(second), ownerIn(home)])
    expect(resolved()).toBe(1)
  })

  it('a link of the person\'s own moved between two scans is judged where it leads at each', () => {
    const { home, temporary } = temporaryHome()
    const link = join(folder(), 'codex')
    symlinkSync(folder(), link)
    const r = rig({ temporary, adopted: () => ({ claude: [], codex: [link] }) })
    r.writer.started()
    r.writer.scanned([ownerIn(home)])
    expect(readdirSync(home)).toEqual([])

    fs.unlinkSync(link)
    symlinkSync(home, link)
    r.writer.scanned([ownerIn(home)])

    expect(hasSkill(home)).toBe(true)
    expect(r.writer.codexHomes()).toContain(home)
  })

  it('a home adopted since waits for the next start pass', () => {
    const { home, temporary } = temporaryHome()
    let codex: string[] = []
    const r = rig({ temporary, adopted: () => ({ claude: [], codex }) })
    r.writer.started()
    codex = [home]
    r.writer.scanned([ownerIn(home)])
    expect(readdirSync(home)).toEqual([])
    expect(said(r)).toBe(1)

    r.writer.started()
    r.writer.scanned([ownerIn(home)])

    expect(hasSkill(home)).toBe(true)
    expect(r.writer.codexHomes()).toContain(home)
  })

  it('the scan gives Claude Code no home', () => {
    const other = folder()
    const r = rig()
    pluginOn(r.claudeHome)
    r.writer.started()

    // Its own transcript's shape, then a Codex rollout's, which would give a home.
    for (const record of [join(other, 'projects', '-w', 's.jsonl'), ownerIn(other).record]) {
      r.writer.scanned([{ engine: 'claude', record, tty: '/dev/ttys003' }])
    }

    expect(readdirSync(other)).toEqual([])
    expect(readSetup(r.dataDir).homes.claude).toEqual([skillsOf(r.claudeHome)])
  })

  /** A temporary home an earlier release set up: an older skill in it, its skills folder in [engine]'s record. */
  function recorded(engine: 'claude' | 'codex' = 'codex') {
    const { home, temporary } = temporaryHome()
    const skills = skillsAt(home)
    oldSkillIn(skills)
    const dataDir = folder()
    dialOnce(dataDir, { claude: [], codex: [], [engine]: [skills] })
    return { home, temporary, skills, dataDir }
  }
  const skillIn = (home: string, engine: DialEngine = 'codex'): string => readFileSync(skillFile(home, engine), 'utf8')
  /** The old file, where every release before #6075 wrote it. */
  const oldIn = (home: string): string => readFileSync(join(home, 'skills', 'dial', 'SKILL.md'), 'utf8')

  it('recorded, is not brought current', () => {
    const { home, temporary, skills, dataDir } = recorded()
    const r = rig({ temporary, dataDir })

    r.writer.started()
    r.writer.attached()

    expect(oldIn(home)).toBe(OLD_SKILL)
    expect(readSetup(dataDir).homes.codex).toEqual([skills, skillsOf(r.codexHome)])
    expect(said(r)).toBe(0)
  })

  it('recorded, disable still removes it', () => {
    const { home, temporary, dataDir } = recorded()
    const r = rig({ temporary, dataDir })
    writeRemoved(dataDir, 'codex', true)

    r.writer.started()

    expect(skillGone(home)).toBe(true)
    expect(readSetup(dataDir).homes.codex).toEqual([])
  })

  it('recorded and gone, leaves the record', () => {
    const { home, temporary, dataDir } = recorded()
    const r = rig({ temporary, dataDir })
    rmSync(home, { recursive: true })

    r.writer.started()

    expect(readSetup(dataDir).homes.codex).toEqual([skillsOf(r.codexHome)])
  })

  it('a Claude Code folder recorded there is still brought current', () => {
    const { home, temporary, dataDir } = recorded('claude')
    const r = rig({ temporary, dataDir })
    pluginOn(r.claudeHome)

    r.writer.started()

    expect(skillIn(home, 'claude')).toBe(DIAL_SKILLS.claude)
  })

  it.each<[string, string, (home: string) => Partial<DialHomeSetupDeps>]>([
    ['the default', 's', (codexHome) => ({ codexHome })],
    ['an adopted', 's', (home) => ({ adopted: () => ({ claude: [], codex: [home] }) })],
    // Recorded in one case and linked in the other: one folder where the platform ignores case, as its roots say.
    ['the default', 'S', (codexHome) => ({ codexHome })],
  ])('%s home\'s skills linked there (%s) is still brought current', (_, named, given) => {
    const { temporary } = temporaryHome()
    const skills = join(temporary.roots[0], 's', 'skills')
    const linked = join(temporary.roots[0], named, 'skills')
    for (const path of [skills, linked]) mkdirSync(path, { recursive: true })
    const home = folder()
    symlinkSync(linked, join(home, 'skills'))
    const r = rig({ temporary: { ...temporary, ignoreCase: named !== 's' }, ...given(home) })
    // The home's own write fails and waits out its hour, so only the look at the record can bring the folder current.
    chmodSync(linked, 0o500)
    try {
      r.writer.started()
    } finally {
      chmodSync(linked, 0o700)
    }
    expect(readdirSync(skills)).toEqual([])
    oldSkillIn(skills)
    dialOnce(r.dataDir, { claude: [], codex: [skills] })

    r.writer.started()

    expect(r.writer.codexHomes()).not.toContain(home)
    expect(skillIn(join(temporary.roots[0], 's'))).toBe(DIAL_SKILLS.codex)
  })

  it('a scanned home\'s skills linked there is brought current at its scan', () => {
    const { skills, temporary, dataDir } = recorded()
    const home = folder()
    symlinkSync(skills, join(home, 'skills'))
    const r = rig({ temporary, dataDir })
    r.writer.started()
    expect(oldIn(home)).toBe(OLD_SKILL)

    r.writer.scanned([ownerIn(home)])

    expect(skillIn(home)).toBe(DIAL_SKILLS.codex)
  })
})
