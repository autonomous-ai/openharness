/** The preflight and the probe, on the fake Codex (testing/codexFake.ts): no process here is named codex, each login is a
 *  dummy file in the spec's own folder, the account is a stand-in, and the process list is the fake's own. */
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { connect, createServer, type AddressInfo, type Server } from 'node:net'
import { hostname, tmpdir, userInfo } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parse, stringify } from 'smol-toml'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CODEX_SKILL_DESCRIPTION, DIAL_SKILLS, DIAL_SKILL_NAMES } from '../../src/devices/dialSkill.js'
import type { Exit } from './lib/agents.js'
import { codexTools, pinCodex, Refused, type Place } from './lib/codex.js'
import { DIAL_LINE, fakedNames, realFiles } from './lib/codexConfig.js'
import { CodexRunner, Stop, type Exec } from './lib/codexExec.js'
import { foreignFault, homeFiles, rolloutOf, THREADS } from './lib/codexForeign.js'
import { linkSessions, makeHome, openHome, type EvalHome } from './lib/codexHome.js'
import {
  compileLook, exitOfControl, layerFault, madeByPreflight, preflight, PREFLIGHT, PREFLIGHT_PROMPT, probeCodex, readPins, STOCK as OWN, STUB_STOCK, type CodexProbe,
  type Ground, type Pins, type Stock, type Wrote,
} from './lib/codexProbe.js'
import { codexRun, type CodexRun } from './lib/codexRollout.js'
import type { CodexStaging } from './lib/codexStage.js'
import { accessSha, dummyLogin, startStub, type CodexStub, type Step, type StubOptions, type StubRequest } from './lib/codexStub.js'
import { JS_CHECKS, NO_ANSWER, WAYS, type Way } from './lib/codexWays.js'
import { rowFault } from './lib/flow-rows.js'
import { PROBE_PROMPT } from './lib/probe.js'
import { loadScenarios, type Scenario } from './lib/scenarios.js'
import { CROWD_DIR, RUN_FOLDER, unstage, unstageLive, type DialText } from './lib/stage.js'
import { makeFake, makeProgram, openGate, type Fake, type FakeTurn, type Gate, type Programs } from './testing/codexFake.js'
import { setSeam, tableOf } from './testing/codexPreload.js'

const seen = vi.hoisted(() => ({
  /** The account's home. */
  account: '',
  /** The files outside a home that Codex would read as configuration: these are there, and these cannot be looked at. */
  there: new Set<string>(),
  unreadable: new Set<string>(),
  /** What compiles: nothing, so a file is put in its place, the compiler, or one that fails. */
  compiler: 'none' as 'none' | 'real' | 'fails',
  compiled: null as { timeout?: number; env?: object } | null,
  /** How long each Codex may run, as it is started. */
  bounds: [] as number[],
  /** Each Codex is told to have run past its bound, as one the door cut after its turn ended: 0.180.0 then exits 0
   *  (exec/src/lib.rs:1667 at rust-v0.180.0). */
  cut: false,
  /** The stub that was made last, and what is called with its whole script at its first request. */
  stub: null as unknown,
  onAsked: null as ((steps: unknown[]) => void) | null,
  /** The folders the preflight made, by where it asked for them: what it wants in a folder all of this Mac shares is here. */
  here: '',
  made: new Map<string, string>(),
  /** Texts that stand in for what a real Codex gives, by the SHA-256 that was measured of it: the text itself is no file here. */
  measured: new Map([
    ['Stand-in: the instructions 0.180.0 gives on a stub.', '6e6fec53f844610a8e2283eb363f6796ac96ae04a6ac9cdbaab04edc1b968655'],
    ['Stand-in: the instructions the server gives a login.', '6bdbfa82ef1a3e743aa606afc378e9ed515a1021c05737761a3614faee9af919'],
    ['[{"type":"namespace","name":"stand-in","tools":[]}]', '63f289cafbf9df4188382761f02918f47b4a8147cfb97066f9ae753f88c62f7d'],
  ]),
}))

// A stand-in hashes to what was measured; every other text to its own hash.
vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof import('node:crypto')>()
  const createHash = (algorithm: string, options?: import('node:crypto').HashOptions) => {
    const hash = crypto.createHash(algorithm, options)
    const [update, digest] = [hash.update.bind(hash), hash.digest.bind(hash)]
    let text: unknown
    return Object.assign(hash, {
      update: (data: never, encoding: never) => {
        text = text === undefined ? data : null
        update(data, encoding)
        return hash
      },
      digest: (encoding: never) => (encoding === 'hex' && typeof text === 'string' && seen.measured.get(text)) || digest(encoding),
    })
  }
  return { ...crypto, createHash, default: { ...crypto, createHash } }
})

vi.mock('node:os', async (original) => {
  const os = await original<typeof import('node:os')>()
  const userInfo = () => ({ ...os.userInfo(), ...(seen.account ? { homedir: seen.account } : {}) })
  return { ...os, userInfo, default: { ...os, userInfo } }
})

// Whether this Mac has one of the config files is nothing a test is told.
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const lstatSync = (path: string, ...more: unknown[]): unknown => {
    if (!/^\/(etc\/codex|Library\/Managed Preferences)(\/|$)/.test(String(path))) return (fs.lstatSync as (...all: unknown[]) => unknown)(path, ...more)
    if (seen.unreadable.has(path)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    // A folder is there with what is in it.
    return [...seen.there].some((one) => one === path || one.startsWith(`${path}/`)) ? fs.lstatSync('/dev/null') : undefined
  }
  const mkdtempSync = (prefix: string): string => {
    if (!prefix.endsWith('/work-')) return fs.mkdtempSync(prefix)
    const path = fs.mkdtempSync(/^\/private\/(var\/)?tmp\/work-$/.test(prefix) ? `${seen.here}/work-` : prefix)
    seen.made.set(prefix, path)
    return path
  }
  return { ...fs, lstatSync, mkdtempSync, default: { ...fs, lstatSync, mkdtempSync } }
})

// A run's node is this one by a link, and no compiler runs but for the test that needs one: each is a wait of its own.
vi.mock('node:child_process', async (original) => {
  const cp = await original<typeof import('node:child_process')>()
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
  const execFileSync = (file: string, args: string[], options: object): unknown => {
    if (file === '/bin/cp') return fs.symlinkSync(args.at(-2)!, args.at(-1)!)
    if (file.endsWith('/node/bin/node')) return ''
    // Nothing the fake starts outlives it.
    if (file === '/usr/sbin/lsof') return ''
    if (file === '/usr/bin/cc') seen.compiled = options
    if (file !== '/usr/bin/cc' || seen.compiler === 'real') return cp.execFileSync(file, args, options)
    if (seen.compiler === 'fails') throw new Error(`cc: ${args.join(' ')}`)
    return fs.writeFileSync(args[args.indexOf('-o') + 1]!, '')
  }
  return { ...cp, execFileSync, default: { ...cp, execFileSync } }
})

vi.mock('./lib/agents.js', async (original) => {
  const agents = await original<typeof import('./lib/agents.js')>()
  return {
    ...agents,
    spawnGroup: async (...all: Parameters<typeof agents.spawnGroup>) => {
      seen.bounds.push(all[3])
      const exit = await agents.spawnGroup(...all)
      return seen.cut ? { ...exit, timedOut: true } : exit
    },
  }
})

vi.mock('./lib/codexStub.js', async (original) => {
  const own = await original<typeof import('./lib/codexStub.js')>()
  const startStub = async (o: StubOptions = {}): Promise<CodexStub> => {
    const { script = [] } = o
    const step = (body: StubRequest, n: number): Step => typeof script === 'function' ? script(body, n) : script[n - 1] ?? { text: 'done.' }
    const all = (body: StubRequest, n = 1): Step[] => {
      const one = step(body, n)
      return 'text' in one ? [one] : [one, ...all(body, n + 1)]
    }
    const made = await own.startStub({ ...o, script: (body, n) => {
      if (n === 1) seen.onAsked?.(all(body))
      return step(body, n)
    } })
    seen.stub = made
    return made
  }
  return { ...own, startStub }
})

// Each is a run of the fake, and a stage with it.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 })

/** The stub of a pass with no login: one that answers, as it is asked what it was brought. It is none of those a test looks at. */
let live: CodexStub
const NOW = new Date('2026-11-30T20:00:00Z')
const CROWD = readdirSync(join(CROWD_DIR, 'skills')).length
/** The fake's instructions, and a list of tools as Codex writes it in a rollout: each with its SHA-256 (shasum). */
const INSTRUCTIONS = 'You are a coding agent.'
const INSTRUCTIONS_SHA = 'f415869f0b9f0c8d57a4e51f5e23b472403bda4bf24962262d73aae09068367d'
const TOOLS = [{ type: 'namespace', name: 'functions', tools: [{ type: 'custom', name: 'exec', description: 'Run' }] }]
const TOOLS_SHA = '659010e5763c95ff510f14ab1931c87071cf2d13c75e4ff401699537a428f46e'
const CLOCK = [{ type: 'namespace', name: 'clock', tools: [] }]
const STOCK: Stock = { instructions: INSTRUCTIONS_SHA, tools: TOOLS_SHA }
const toolsLine = (tools: unknown) => ({ type: 'response_item', payload: { type: 'additional_tools', role: 'developer', tools } })
/** Codex's own record of what a model was told: all of it, or what has changed since. */
const stateLine = (state: object, full = true) => ({ type: 'world_state', payload: { full, state } })
const managedLine = (managed: unknown) => stateLine({ managed_developer_instructions: managed })
const KNOWN = { clock: 'a1', 'clock.sleep': 'b2', functions: 'c3', 'functions.exec': 'd4' }

let dir: string
let gate: Gate
let fake: Fake
let auth: string
let homes = 0

/** What becomes of a run's rollout as the fake ends: texts swapped, and lines put after its first. */
interface Edit { swap: [string, string][]; add: object[] }
const edit = (to: Partial<Edit> = {}): void => writeFileSync(join(dir, 'edit.json'), JSON.stringify({ swap: [], add: [toolsLine(TOOLS)], ...to }))

/** The fake, and a harness no run here starts: a stage has its own. */
function makePrograms(): Programs {
  const codex = join(dir, 'stand-in')
  seen.compiler = 'real'
  makeProgram(codex, `const { readdirSync, readFileSync, renameSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
process.on('exit', () => {
  if (process.argv[2] !== 'exec') return
  const { swap, add } = JSON.parse(readFileSync(${JSON.stringify(join(dir, 'edit.json'))}, 'utf8'))
  for (const file of readdirSync(join(process.env.CODEX_HOME, 'threads'), { recursive: true, withFileTypes: true })) {
    if (!file.name.startsWith('rollout-')) continue
    const lines = swap.reduce((text, [from, to]) => text.replaceAll(from, to), readFileSync(join(file.parentPath, file.name), 'utf8')).split('\\n')
    lines.splice(1, 0, ...add.map((line) => JSON.stringify(line)))
    writeFileSync(join(file.parentPath, 'fresh'), lines.join('\\n'))
    renameSync(join(file.parentPath, 'fresh'), join(file.parentPath, file.name))
  }
})
import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'testing', 'codexFake.mjs')).href)})
`)
  Object.assign(seen, { compiler: 'none', compiled: null })
  const harness = join(dir, 'no-harness')
  writeFileSync(harness, '#!/bin/sh\n', { mode: 0o755 })
  return { codex, harness }
}

beforeAll(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'probe-')))
  seen.account = folder('account')
  seen.here = folder('homes')
  live = await (await vi.importActual<typeof import('./lib/codexStub.js')>('./lib/codexStub.js')).startStub()
  gate = await openGate()
  fake = makeFake(dir, gate.port, makePrograms())
  vi.stubEnv('PATH', `${fake.path}:${dirname(process.execPath)}:/usr/bin:/bin`)
  pinCodex()
})

afterAll(async () => {
  await gate.close()
  await live.close()
  vi.unstubAllEnvs()
  seen.account = ''
  rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  auth = join(folder('logins', String(++homes)), 'auth.json')
  dummyLogin(auth)
  edit()
})

afterEach(() => {
  Object.assign(seen, { compiler: 'none', stub: null, onAsked: null, cut: false })
  seen.made.clear()
  seen.bounds.length = 0
  seen.there.clear()
  seen.unreadable.clear()
  setSeam({})
  for (const name of ['starts', 'ended', ...readdirSync(join(fake.log, 'pids')).map((pid) => `pids/${pid}`)]) rmSync(join(fake.log, name), { force: true })
})

function folder(...names: string[]): string {
  mkdirSync(join(dir, ...names), { recursive: true })
  return join(dir, ...names)
}

/** A small scenario with no origin of its own. */
function scenario(): Scenario {
  const at = folder('given', 'notes-app')
  writeFileSync(join(at, 'scenario.json'), JSON.stringify({
    need: 'no-need', kind: 'plain', prompt: 'Fix the README.', secrets: [], origin: false, check: { run: 'true', expect: '' },
  }))
  mkdirSync(join(at, 'repo'), { recursive: true })
  writeFileSync(join(at, 'repo', 'README.md'), '# Notes\n')
  return loadScenarios(dirname(at))[0]!
}

const sh = (path: string): string => `'${path.replaceAll("'", "'\\''")}'`
const wordOf = (way: Way): string => way.replace(' ', '-')
const execs = () => fake.starts().filter(({ args }) => args[0] === 'exec')
const homeOf = (): string => execs().at(-1)!.env.CODEX_HOME!

function thrown(run: () => unknown): Error {
  try {
    run()
  } catch (error) {
    return error as Error
  }
  throw new Error('nothing was thrown')
}

async function failure(call: Promise<unknown>): Promise<Error & { exit?: number; failure_class?: string }> {
  try {
    await call
  } catch (error) {
    return error as Error
  }
  throw new Error('it did not fail')
}

describe('what a rollout says of the run', () => {
  const lines = (...all: object[]): string => `${all.map((line) => JSON.stringify(line)).join('\n')}\n`
  const meta = (base: unknown) => ({ type: 'session_meta', payload: { id: 't', base_instructions: base } })

  it("reads the instructions and the tools of a recorded rollout of 0.172.0: it has both, so a run with a login shows its own", () => {
    const recorded = readFileSync(join(import.meta.dirname, 'test-data', 'codex-code-mode.jsonl'), 'utf8')
    expect(readPins(recorded)).toEqual({
      instructions: '08b041935798fbf6fd6ff51099ffedb140a475889986d14f5559ff8e7fc571dd',
      tools: '6ba7228857e0964acf13d504c717fae47a576d994074608890f443f533cfc2ef',
    })
    expect(readPins(recorded.replaceAll('"text":"You"', '"text":"You."')).instructions).not.toBe(readPins(recorded).instructions)
    expect(readPins(recorded.replace('"name":"sleep"', '"name":"sleeps"')).tools).not.toBe(readPins(recorded).tools)
  })

  it.each<[string, string | null, Pins]>([
    ['there is none', null, { instructions: null, tools: null }],
    ['it is empty', '', { instructions: null, tools: null }],
    ['it is whole', lines(meta({ text: INSTRUCTIONS }), toolsLine(TOOLS)), { instructions: INSTRUCTIONS_SHA, tools: TOOLS_SHA }],
    ['its last line is torn', `${lines(meta({ text: INSTRUCTIONS }), toolsLine(TOOLS))}{"type":"resp`, { instructions: INSTRUCTIONS_SHA, tools: TOOLS_SHA }],
    ['it holds no list of tools', lines(meta({ text: INSTRUCTIONS })), { instructions: INSTRUCTIONS_SHA, tools: null }],
    ['its list of tools is empty', lines(meta({ text: INSTRUCTIONS }), toolsLine([])), { instructions: INSTRUCTIONS_SHA, tools: null }],
    ['its tools are no list', lines(meta({ text: INSTRUCTIONS }), toolsLine({ a: 1 })), { instructions: INSTRUCTIONS_SHA, tools: null }],
    ['one list of two is empty', lines(meta({ text: INSTRUCTIONS }), toolsLine(TOOLS), toolsLine([])), { instructions: INSTRUCTIONS_SHA, tools: null }],
    ['it holds no instructions', lines(meta(undefined), toolsLine(TOOLS)), { instructions: null, tools: TOOLS_SHA }],
    ['its instructions are empty', lines(meta({ text: '' }), toolsLine(TOOLS)), { instructions: null, tools: TOOLS_SHA }],
    ['its instructions are no text', lines(meta({ text: 1 }), toolsLine(TOOLS)), { instructions: null, tools: TOOLS_SHA }],
    ['a resumed turn gave both again', lines(meta({ text: INSTRUCTIONS }), toolsLine(TOOLS), meta({ text: INSTRUCTIONS }), toolsLine(TOOLS)),
      { instructions: INSTRUCTIONS_SHA, tools: TOOLS_SHA }],
    ['an item of another kind has tools', lines(meta({ text: INSTRUCTIONS }), { type: 'event_msg', payload: { type: 'additional_tools', tools: TOOLS } },
      { type: 'response_item', payload: { type: 'message', tools: TOOLS, base_instructions: { text: 'x' } } }), { instructions: INSTRUCTIONS_SHA, tools: null }],
  ])('gives a hash of what is there alone: %s', (_, text, want) => {
    expect(readPins(text)).toEqual(want)
  })

  // codex-rs/core/src/context/world_state at rust-v0.180.0: what a tool was is told once, and a change of it by its hash there,
  // where what is gone is null. The model is told of some in words alone (top_level_tools.rs).
  it.each<[string, object[], string | null]>([
    ['a tool is gone', [stateLine({ top_level_tools: KNOWN }), stateLine({ top_level_tools: { 'clock.sleep': null } }, false)], null],
    ['a tool is another', [stateLine({ top_level_tools: KNOWN }), stateLine({ top_level_tools: { 'functions.exec': 'e5' } }, false)], null],
    ['what one tool calls is another', [stateLine({ top_level_tools: { tools: KNOWN, exec: { 'Tool: tools.wait': 'f6' } } }),
      stateLine({ top_level_tools: { exec: { 'Tool: tools.wait': 'f7' } } }, false)], null],
    ['a change stands after one of something else', [stateLine({ top_level_tools: KNOWN }), stateLine({ skills: {} }, false), stateLine({ top_level_tools: {} }, false)], null],
    ['none of it is known any more', [stateLine({ top_level_tools: KNOWN }), stateLine({ top_level_tools: null }, false)], null],
    ['it was not known at first', [stateLine({}), stateLine({ top_level_tools: KNOWN }, false)], null],
    ['the whole is told again, and is another', [stateLine({ top_level_tools: KNOWN }), stateLine({ top_level_tools: { ...KNOWN, clock: 'a2' } })], null],
    ['the whole is told again, without it', [stateLine({ top_level_tools: KNOWN }), stateLine({})], null],
    ['the whole is told again, and is the same', [stateLine({ top_level_tools: KNOWN }), stateLine({ top_level_tools: KNOWN })], TOOLS_SHA],
    ['it is told once', [stateLine({ top_level_tools: KNOWN })], TOOLS_SHA],
    ['something else has changed', [stateLine({ top_level_tools: KNOWN }), stateLine({ host_skills: { body: 'x' } }, false)], TOOLS_SHA],
    ['a line of another kind has it', [stateLine({ top_level_tools: KNOWN }), { type: 'event_msg', payload: { full: false, state: { top_level_tools: {} } } }], TOOLS_SHA],
  ])('a list of tools is one throughout: %s', (_, states, tools) => {
    expect(readPins(lines(meta({ text: INSTRUCTIONS }), toolsLine(TOOLS), ...states))).toEqual({ instructions: INSTRUCTIONS_SHA, tools })
  })

  it('two lists, and two texts, are neither the one nor the other', () => {
    const { instructions, tools } = readPins(lines(meta({ text: INSTRUCTIONS }), toolsLine(TOOLS), meta({ text: 'Other.' }), toolsLine(CLOCK)))
    expect(tools).toMatch(/^[0-9a-f]{64}$/)
    expect(instructions).toMatch(/^[0-9a-f]{64}$/)
    expect([TOOLS_SHA, readPins(lines(toolsLine(CLOCK))).tools]).not.toContain(tools)
    expect([INSTRUCTIONS_SHA, readPins(lines(meta({ text: 'Other.' }))).instructions]).not.toContain(instructions)
  })

  it("finds a thread's own rollout, and no link, no other's, and none where there is no thread", () => {
    const home = folder('rollouts', String(homes))
    const at = folder('rollouts', String(homes), THREADS, '2026', '11', '30')
    for (const id of ['a', 'bb', 'null']) writeFileSync(join(at, `rollout-2026-11-30T10-00-00-${id}.jsonl`), `${id}\n`)
    writeFileSync(join(at, 'notes-c.jsonl'), 'c\n')
    symlinkSync(join(at, 'rollout-2026-11-30T10-00-00-a.jsonl'), join(at, 'rollout-2026-11-30T10-00-00-d.jsonl'))
    // A folder it is led to by a link is not its own.
    const other = folder('rollouts', `${homes}-other`)
    writeFileSync(join(other, 'rollout-2026-11-30T10-00-00-e.jsonl'), 'e\n')
    symlinkSync(other, join(home, THREADS, '2027'))
    expect(['a', 'bb', 'b', 'c', 'd', 'e', null].map((id) => rolloutOf(home, id))).toEqual(['a\n', 'bb\n', null, null, null, null, null])
    expect(rolloutOf(join(dir, 'nothing'), 'a')).toBeNull()
  })
})

describe('a config layer the runner did not stage', () => {
  const PREFERENCES = ['', `${userInfo().username}/`].map((name) => `/Library/Managed Preferences/${name}com.openai.codex.plist`)
  // codex-rs at rust-v0.180.0: config/src/loader names the three files and the preferences. The system's layer is there with no
  // config.toml too, and by its folder (config/src/state.rs) it has hooks (hooks/src/engine/discovery.rs), skills
  // (ext/skills/src/host_roots.rs), rules (core/src/exec_policy.rs) and agents (agent-roles/src/loader.rs).
  const LAYERS: [string, string][] = [
    ...['', '/config.toml', '/requirements.toml', '/managed_config.toml', '/hooks.json', '/skills/notes/SKILL.md', '/rules/default.rules', '/agents/one.toml', '/x']
      .map((name): [string, string] => [`/etc/codex${name}`, 'system config']),
    ...PREFERENCES.map((path): [string, string] => [path, 'managed preferences']),
  ]
  const told = (managed: unknown): string => `${JSON.stringify(managedLine(managed))}\n`

  it.each(LAYERS)('is told by its own word: %s', (path, word) => {
    expect(layerFault(null)).toBeNull()
    seen.there.add(path)
    expect(layerFault(null)).toBe(word)
    expect(layerFault(told({}))).toBe(word)
  })

  it('is none of what lies beside them', () => {
    for (const path of ['/etc/codexx', '/etc/codexx/config.toml', '/etc/codex.toml', '/Library/Managed Preferences/com.openai.codexx.plist', '/Library/Managed Preferences/x/com.openai.codex.plist']) seen.there.add(path)
    expect(layerFault(null)).toBeNull()
  })

  it.each(LAYERS.filter(([path]) => path === '/etc/codex' || PREFERENCES.includes(path)))('what cannot be looked at is not known to be none: %s', (path, word) => {
    seen.unreadable.add(path)
    expect(layerFault(null)).toBe(word)
  })

  it.each<[unknown, string | null]>([
    [{}, null], [undefined, null], [null, null],
    [{ text: 'Say so.' }, 'managed instructions'], ['Say so.', 'managed instructions'], [true, 'managed instructions'], [['x'], 'managed instructions'],
  ])('managed instructions in the rollout are one: %j', (managed, word) => {
    expect(layerFault(told(managed))).toBe(word)
    // Wherever they stand, after a line that has none too.
    expect(layerFault(`${told({})}${told(managed)}${told({})}`)).toBe(word)
  })

  it('is none of another line with that name', () => {
    expect(layerFault(`${JSON.stringify({ type: 'turn_context', payload: { state: { managed_developer_instructions: { a: 1 } } } })}\n`)).toBeNull()
    expect(layerFault('{"type":"world_state","pay')).toBeNull()
  })
})

interface How {
  condition?: 'clean' | 'crowd'
  turn?: FakeTurn
  login?: boolean
  /** With a login: one that takes it, and that the fake brings it. */
  stub?: CodexStub
  /** `own`: the one the code holds. */
  stock?: Stock | null | 'own'
  version?: string
  take?: () => void
  /** In the place of the runner's own. */
  exec?: (q: Exec) => Promise<CodexRun>
  /** The dial's text, when not the shipped one (--skill-file). */
  dial?: DialText
}

/** One probe, in a home of its own, and what its runner was asked. */
async function probe(o: How = {}) {
  const { condition = 'clean', login = false, stock = STOCK } = o
  const home: EvalHome = openHome(makeHome(join(dir, 'homes', `h${++homes}`), seen.account), login ? auth : null, seen.account)
  const c: CodexStaging = { home, stub: login ? o.stub?.stub ?? null : live.stub, tools: codexTools(), model: 'gpt-6.2-sol', effort: 'low', now: NOW, ...o.dial && { dial: o.dial } }
  fake.plan({ turns: { '*': o.turn ?? {} }, ...o.version && { version: o.version }, ...o.stub && { asks: true } })
  setSeam({ stub: login ? o.stub?.stub ?? live.stub : null, table: tableOf(fake), waitMs: 0 })
  const runner = new CodexRunner({ home, stub: login ? null : live.stub, ignored: [], out: () => {} })
  runner.begin()
  const asked: Exec[] = []
  let taken = 0
  const exec = (q: Exec): Promise<CodexRun> => {
    asked.push(q)
    return o.exec ? o.exec(q) : runner.exec(q)
  }
  const take = o.take ?? (() => { taken++ })
  const run = probeCodex({ holdsLogin: runner.holdsLogin, exec }, scenario(), condition, c, take, ...stock === 'own' ? [] : [stock])
  return { run, runner, home, asked, taken: () => taken }
}

const rowOf = async (o: How = {}): Promise<CodexProbe> => (await probe(o)).run
/** What a run that is not the runner's own looks like when it has ended. */
const bare = (q: Exec): CodexRun => codexRun('', null, { ...q.run.expected, turn: 1 })

/** The name Harness ships Codex's dial skill under. */
const DIAL = DIAL_SKILL_NAMES.codex
/** 0.180.0 lists a skill by its name and path alone. */
const DIAL_CHARS = `- ${DIAL}:`.length
/** The line as the rollout holds it, a JSON string's inside: the edits below swap the rollout's text. */
const LINE_IN_ROLLOUT = JSON.stringify(DIAL_LINE).slice(1, -1)
const GOOD = {
  at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/), codex_version: '0.180.0', model: 'gpt-6.2-sol', base_instructions_sha256: INSTRUCTIONS_SHA,
  tools_sha256: TOOLS_SHA, usage: expect.objectContaining({ input_tokens: 600, output_tokens: 50, cache_read_input_tokens: 400 }), start_line: true, failure: null,
}

describe('the probe', () => {
  it('passes when its rollout shows all of it: in clean', async () => {
    const p = await probe()
    const row = await p.run
    expect(row).toEqual({ condition: 'clean', ...GOOD, listing: { dial: 'full', skills: 1, cut: 0, chars: DIAL_CHARS }, instructions: false, stub: true })
    // Once, its exec line before it, and nothing of it is left.
    expect([execs().length, p.taken(), p.asked[0]!.prompt, p.asked[0]!.turn, p.asked[0]!.thread]).toEqual([1, 1, PROBE_PROMPT, 1, null])
    expect(existsSync(p.asked[0]!.run.root)).toBe(false)
    p.runner.end()
  })

  it('passes when its rollout shows all of it: in crowd', async () => {
    const row = await rowOf({ condition: 'crowd' })
    expect(row).toMatchObject({ condition: 'crowd', listing: { dial: 'full', skills: CROWD + 1, cut: 0 }, instructions: true, stub: true, ...GOOD })
    expect(row.listing!.chars).toBeGreaterThan(DIAL_CHARS)
    expect(row.listing!.chars).toBeLessThanOrEqual(20_000)
  })

  it.each<[string, How & { edit?: Partial<Edit> }, string, Partial<CodexProbe>]>([
    ['the dial', { turn: { missing: DIAL } }, 'dial cut', { listing: { dial: 'absent', skills: 0, cut: 1, chars: 0 } }],
    ['the whole dial', { edit: { swap: [[`- ${DIAL}: (file`, `- ${DIAL} (file`]] } }, 'dial cut',
      { listing: { dial: 'cut', skills: 0, cut: 1, chars: DIAL_CHARS - 1 } }],
    ['a crowd skill', { condition: 'crowd', turn: { missing: 'api-docs' } }, 'skill cut', { listing: expect.objectContaining({ dial: 'full', skills: CROWD, cut: 1 }) }],
    ['a listing of 20,000 characters at most', { edit: { swap: [['\\n</skills_instructions>', `\\n- ${DIAL}: ${'x'.repeat(20_000)}\\n</skills_instructions>`]] } }, 'listing long',
      { listing: { dial: 'full', skills: 1, cut: 0, chars: DIAL_CHARS + `\n- ${DIAL}: `.length + 20_000 } }],
    ["the crowd's AGENTS.md", { condition: 'crowd', edit: { swap: [['agents_md.instructions', 'other.kind']] } }, 'no AGENTS.md', { instructions: false }],
    ['no AGENTS.md in clean', { edit: { swap: [['user.text', 'agents_md.instructions']] } }, 'AGENTS.md in clean', { instructions: true }],
    ['the line', { edit: { swap: [['hooks.additional_context', 'other.kind']] } }, 'no line', { start_line: false }],
    ['the line once', { edit: { swap: [[LINE_IN_ROLLOUT, `${LINE_IN_ROLLOUT} ${LINE_IN_ROLLOUT}`]] } }, 'line twice', { start_line: true }],
    ['the model', { turn: { model: 'gpt-6.2-lite' } }, 'model', { model: 'gpt-6.2-lite' }],
    ['the network off', { turn: { network: true } }, 'network', {}],
    ["the eval's profile", { turn: { profile: ':workspace' } }, 'sandbox', {}],
    ['the effort', { turn: { effort: 'high' } }, 'effort', {}],
    ['the version', { version: '0.173.0' }, 'version', { codex_version: '0.173.0' }],
    ['no denied path', { edit: { swap: [['</skills_instructions>', '/opt/homebrew/bin</skills_instructions>']] } }, 'denied path shown', {}],
    ['a rollout', { turn: { rollout: 'none' } }, 'network', { listing: null, instructions: null, start_line: null, codex_version: null, model: null,
      base_instructions_sha256: null, tools_sha256: null }],
    ['a whole rollout', { turn: { rollout: 'torn' } }, 'error', {}],
    ['a good exit', { turn: { exit: 3 } }, 'error', { listing: { dial: 'full', skills: 1, cut: 0, chars: DIAL_CHARS } }],
    ['the stock instructions', { edit: { swap: [[INSTRUCTIONS, 'You are another agent.']] } }, 'base instructions',
      { base_instructions_sha256: expect.stringMatching(/^[0-9a-f]{64}$/), tools_sha256: TOOLS_SHA }],
    ['any instructions', { edit: { swap: [[INSTRUCTIONS, '']] } }, 'base instructions', { base_instructions_sha256: null, tools_sha256: TOOLS_SHA }],
    ['the stock list of tools', { edit: { add: [toolsLine(CLOCK)] } }, 'tool list',
      { tools_sha256: 'b9706e7b530b0249585c6a6711d19394b8fe57edcecb946ef1d55c4d874ac329', base_instructions_sha256: INSTRUCTIONS_SHA }],
    ['any list of tools', { edit: { add: [] } }, 'tool list', { tools_sha256: null }],
    ['one list of tools throughout', { edit: { add: [toolsLine(TOOLS), stateLine({ top_level_tools: KNOWN }), stateLine({ top_level_tools: { clock: null } }, false)] } }, 'tool list',
      { tools_sha256: null, base_instructions_sha256: INSTRUCTIONS_SHA }],
    ['no managed instructions', { edit: { add: [toolsLine(TOOLS), managedLine({ text: 'Say so.' })] } }, 'managed instructions', {}],
  ])('fails by name when its rollout does not show %s', async (_, { edit: changed, ...o }, word, more) => {
    edit(changed)
    const p = await probe(o)
    expect(await p.run).toMatchObject({ failure: word, ...more })
    expect(p.taken()).toBe(1)
    expect(existsSync(p.asked[0]!.run.root)).toBe(false)
  })

  it('takes the dial by its name alone, whatever the description of the text it was given', async () => {
    const description = 'Ring the dial before you end a turn that leaves the person a choice.'
    const dial = { text: DIAL_SKILLS.codex.replace(JSON.stringify(CODEX_SKILL_DESCRIPTION), JSON.stringify(description)), description, name: DIAL }
    expect(await rowOf({ dial })).toMatchObject({ failure: null, listing: { dial: 'full', skills: 1, cut: 0, chars: DIAL_CHARS } })
    // A line with its description, as 0.172.0 gave it, is not how 0.180.0 lists it.
    edit({ swap: [[`- ${DIAL}: (file`, `- ${DIAL}: ${description} (file`]] })
    expect(await rowOf({ dial })).toMatchObject({ failure: 'dial cut', listing: { dial: 'cut', skills: 0, cut: 1 } })
  })

  it('a reroute fails it and names the served model', async () => {
    const row = await rowOf({ turn: { reroute: 'gpt-6.2-lite' } })
    expect(row).toMatchObject({ failure: 'model', served: 'gpt-6.2-lite', model: 'gpt-6.2-sol' })
    expect(await rowOf()).not.toHaveProperty('served')
  })

  it('what the network is shown to be comes before all else, and a config layer before what it may have changed', async () => {
    edit({ add: [toolsLine(CLOCK), managedLine({ text: 'x' })] })
    expect(await rowOf({ turn: { network: true, model: 'gpt-6.2-lite' } })).toMatchObject({ failure: 'network' })
    expect(await rowOf({ turn: { model: 'gpt-6.2-lite' } })).toMatchObject({ failure: 'managed instructions' })
    edit({ add: [toolsLine(CLOCK)] })
    expect(await rowOf({ turn: { missing: DIAL } })).toMatchObject({ failure: 'dial cut' })
  })

  it('with nothing to compare with it passes nothing, and what it saw is what a later run compares with', async () => {
    const stub = await probe({ stock: null })
    expect(await stub.run).toMatchObject({ failure: 'stock unknown', base_instructions_sha256: INSTRUCTIONS_SHA, tools_sha256: TOOLS_SHA })
    expect(stub.taken()).toBe(1)
    // A login's is not spent on it.
    const before = execs().length
    const login = await probe({ stock: null, login: true })
    expect(await login.run).toEqual({
      condition: 'clean', at: expect.any(String), listing: null, instructions: null, start_line: null, codex_version: null, model: null, base_instructions_sha256: null,
      tools_sha256: null, usage: { input_tokens: 0, output_tokens: 0 }, failure: 'stock unknown',
    })
    expect([login.taken(), login.asked, execs().length]).toEqual([0, [], before])
  })

  // A run of Codex alone says what they are (codexProbe.real.spec.ts, and the server with a login): here, that none is changed unseen.
  it('holds the stock that was measured, and no other', () => {
    // 0.180.0's with a login, of gpt-6.3-astra at low, measured 2026-12-24: its tools are the same as on a stub.
    expect(OWN).toEqual({
      instructions: '6bdbfa82ef1a3e743aa606afc378e9ed515a1021c05737761a3614faee9af919', tools: '63f289cafbf9df4188382761f02918f47b4a8147cfb97066f9ae753f88c62f7d',
    })
    // 0.180.0's on a stub, of gpt-6.3-astra at low, measured 2026-12-24.
    expect(STUB_STOCK).toEqual({
      instructions: '6e6fec53f844610a8e2283eb363f6796ac96ae04a6ac9cdbaab04edc1b968655', tools: '63f289cafbf9df4188382761f02918f47b4a8147cfb97066f9ae753f88c62f7d',
    })
  })

  describe('the stock it holds, by the runner', () => {
    const [onStub, ofLogin, tools] = [...seen.measured.keys()] as [string, string, string]
    const [stubSha, loginSha, toolsSha] = [...seen.measured.values()]
    const gives = (instructions: string, list = tools): void => edit({ swap: [[INSTRUCTIONS, instructions]], add: [toolsLine(JSON.parse(list))] })

    it('with no login, what 0.180.0 gives on a stub passes', async () => {
      gives(onStub)
      expect(await rowOf({ stock: 'own' })).toMatchObject({ failure: null, stub: true, base_instructions_sha256: stubSha, tools_sha256: toolsSha })
    })

    it('with a login, what the server gives a login passes, and what a stub gives stops it', async () => {
      gives(ofLogin)
      expect(await rowOf({ login: true, stock: 'own' })).toMatchObject({ failure: null, base_instructions_sha256: loginSha, tools_sha256: toolsSha })
      gives(onStub)
      expect(await rowOf({ login: true, stock: 'own' })).toMatchObject({ failure: 'base instructions', base_instructions_sha256: stubSha })
    })
  })

  it('compares with the stock the code holds, and the fake is not what was measured', async () => {
    expect(await rowOf({ login: true, stock: 'own' })).toMatchObject({ failure: 'base instructions' })
  })

  it.each<Partial<Stock>>([{ instructions: TOOLS_SHA }, { tools: INSTRUCTIONS_SHA }])('each hash is compared with its own: %j', async (other) => {
    expect((await rowOf({ stock: { ...STOCK, ...other } })).failure).toBe('instructions' in other ? 'base instructions' : 'tool list')
  })

  it.each([false, true])('a config layer outside the home stops it before an exec line is written (login: %s)', async (login) => {
    seen.there.add('/etc/codex/hooks.json')
    const p = await probe({ login })
    expect(await p.run).toMatchObject({ failure: 'system config', listing: null })
    expect([p.taken(), p.asked, execs()]).toEqual([0, [], []])
  })

  it('one that comes while it runs stops it too', async () => {
    const p = await probe({ take: () => seen.there.add('/etc/codex/requirements.toml') })
    expect(await p.run).toMatchObject({ failure: 'system config' })
    expect(execs()).toHaveLength(1)
  })

  it.each([
    ['cloud-config-bundle-cache.json', 'cloud-config-bundle-cache.json'], ['managed-config-somebody.json', 'managed-config-*.json'],
  ])('one that comes into the home ends the pass by the door\'s own word: %s', async (path, word) => {
    for (const login of [false, true]) {
      const stop = await failure((await probe({ login, turn: { plants: [{ in: 'home', path }] } })).run)
      expect(stop).toMatchObject({ name: 'Stop', exit: 6, failure_class: 'foreign_home', message: `${word} in the home is a managed configuration, which is not the eval's` })
    }
  })

  it.each<[string, FakeTurn, boolean, number, string]>([
    ['the account limit', { limit: true }, false, 3, 'account_limited'],
    ['the account limit, with a login', { limit: true }, true, 3, 'account_limited'],
    ['a rejected login', { rejected: true }, true, 6, 'login_rejected'],
    ['an error of nobody', { failed: 'quince', exit: 1 }, false, 3, 'unknown_error'],
    ['an error of nobody, with a login', { failed: 'quince', exit: 1 }, true, 3, 'unknown_error'],
    ['a new .auth-*', { temp: '.auth-new' }, true, 3, 'auth_temp'],
    ['a link that is replaced', { login: 'replaced' }, true, 6, 'link_replaced'],
    ['a foreign home', { plants: [{ in: 'home', path: 'x.db' }] }, false, 6, 'foreign_home'],
  ])('what ends the pass in another way is no failure of the probe: %s', async (_, turn, login, exit, failure_class) => {
    expect(await failure((await probe({ turn, login })).run)).toMatchObject({ name: 'Stop', exit, failure_class })
  })

  it('an exec line that cannot be written, and a fault nobody named, are told as they are', async () => {
    const p = await probe({ take: () => { throw new Error('no room') } })
    expect((await failure(p.run)).message).toBe('no room')
    expect(execs()).toEqual([])
    expect(existsSync(p.asked[0]!.run.root)).toBe(false)
    const others = [new Stop(2, 'HOME is not there', 'error'), Object.assign(new Error('no run to tell of'), { failure_class: 'error' }), new Error('lsof did not answer', { cause: {} })]
    for (const error of others) {
      expect(await failure((await probe({ exec: async () => { throw error } })).run)).toBe(error)
    }
  })

  it.each(['timeout', 'error'])('a run that failed is its fixed word, and no message: %s', async (failure_class) => {
    const p = await probe({ exec: async (q) => { throw Object.assign(new Error(`${q.run.root} was left`, { cause: bare(q) }), { failure_class, reason: 'time' }) } })
    const row = await p.run
    expect(row).toMatchObject({ failure: failure_class, listing: null })
    expect(JSON.stringify(row)).not.toContain('left')
  })

  it('a probe that holds a login is asked as a case is, for no tool, and has no timeout; a stub\'s has 120 s', async () => {
    for (const [login, timeoutMs] of [[true, 0], [false, 120_000]] as const) {
      const p = await probe({ login, exec: async (q) => bare(q) })
      await p.run
      expect(p.asked).toEqual([{ run: expect.any(Object), prompt: PROBE_PROMPT, turn: 1, thread: null, timeoutMs, take: expect.any(Function) }])
    }
    expect(PROBE_PROMPT).toMatch(/^Do not use any tool\. /)
  })

  it('with a login it passes as on a stub, in no seatbelt, and is no row of a stub', async () => {
    const kept = folder('account', '.harness')
    writeFileSync(join(kept, 'kept'), 'kept\n')
    const steps = [{ exec: `cat ${sh(join(kept, 'kept'))} > read 2>/dev/null; cp read ${sh(join(dir, 'read'))}` }]
    const p = await probe({ login: true, turn: { steps } })
    const row = await p.run
    expect(row).toMatchObject({ failure: null, listing: { dial: 'full' }, base_instructions_sha256: INSTRUCTIONS_SHA })
    expect(row).not.toHaveProperty('stub')
    expect(readFileSync(join(dir, 'read'), 'utf8')).toBe('kept\n')
    p.runner.end()
  })

  describe('with a login, on a stub that takes one', () => {
    let stub: CodexStub
    let then: (() => void) | null
    beforeEach(async () => {
      then = null
      stub = await startStub({ refresh: 'ok', script: () => {
        then?.()
        return { text: 'end' }
      } })
    })
    afterEach(() => stub.close())

    const SOURCE = { name: 'Stop', exit: 6, failure_class: 'login source' }

    it.each<[string, FakeTurn]>([['as it is', {}], ['refreshed first, which is when a login that is due is', { refreshes: 'saved' }]])(
      'it passes where its request has the token of the file: %s', async (_, turn) => {
        expect(await rowOf({ login: true, stub, turn })).toMatchObject({ failure: null })
        expect(stub.tokens.asked).toEqual([{ sha256: accessSha(auth), given: stub.refreshes, model: true, taken: true }])
      })

    it.each<[string, FakeTurn]>([
      ['another token', { token: 'another' }], ['no token', { token: '' }], ['what a refresh gave it, which it did not save', { refreshes: 'kept' }],
    ])('it ends the pass by that word where its request has %s', async (_, turn) => {
      expect(await failure((await probe({ login: true, stub, turn })).run)).toMatchObject(SOURCE)
    })

    it('it ends the pass where the stub was told of another token: the hash of another file is another', async () => {
      const other = join(folder('logins', `${homes}-other`), 'auth.json')
      dummyLogin(other)
      then = () => { stub.tokens.asked.at(-1)!.sha256 = accessSha(other) }
      expect(accessSha(other)).not.toBe(accessSha(auth))
      expect(await failure((await probe({ login: true, stub })).run)).toMatchObject(SOURCE)
    })

    it('what the network is shown to be comes before it', async () => {
      expect(await rowOf({ login: true, stub, turn: { network: true, token: 'another' } })).toMatchObject({ failure: 'network' })
    })
  })

  it('leaves the run a Codex with a login may still be in', async () => {
    const p = await probe({ login: true, exec: async (q) => {
      q.run.held = true
      throw new Stop(6, 'codex ran past 1 s', 'timeout', 'time')
    } })
    expect(await failure(p.run)).toMatchObject({ exit: 6, failure_class: 'timeout' })
    const st = p.asked[0]!.run as Parameters<typeof unstage>[0] & Exec['run']
    expect(existsSync(st.root)).toBe(true)
    st.held = false
    unstage(st)
  })

  it('a probe row holds counts, fixed words and hashes only', async () => {
    const odd = '/Users/somebody/x fake@example.invalid'
    const turns: How[] = [
      {}, { condition: 'crowd' }, { turn: { model: odd } }, { turn: { reroute: '/Users/somebody/x' } }, { version: odd },
      { turn: { retried: odd, exit: 1 } }, { turn: { text: odd, steps: [{ exec: 'harness device notify "Which one?" --waiting' }] } }, { stock: null },
    ]
    for (const o of turns) {
      const row = await rowOf(o)
      expect(rowFault({ ...row }, { home: userInfo().homedir, user: userInfo().username, host: hostname() }, 'codex'), JSON.stringify(o)).toBeNull()
      const text = JSON.stringify(row)
      for (const word of ['/', dir, 'somebody', 'Which one', 'harness', 'Done.', PROBE_PROMPT]) expect(text).not.toContain(word)
      expect(Object.keys(row).filter((key) => !['condition', 'at', 'listing', 'instructions', 'start_line', 'codex_version', 'model', 'served', 'base_instructions_sha256',
        'tools_sha256', 'usage', 'stub', 'failure'].includes(key))).toEqual([])
    }
    expect((await failure((await probe({ turn: { failed: odd, exit: 1 } })).run)).message).toBe('Codex ended in an error that is not known')
    expect(await rowOf({ turn: { model: odd } })).toMatchObject({ model: 'other', failure: 'model' })
    expect(await rowOf({ turn: { reroute: '/Users/somebody/x' } })).toMatchObject({ served: 'other', failure: 'model' })
    expect(await rowOf({ version: odd })).toMatchObject({ codex_version: 'other', failure: 'version' })
    for (const [model, said] of [['m'.repeat(64), 'm'.repeat(64)], ['m'.repeat(65), 'other']]) expect((await rowOf({ turn: { model } })).model).toBe(said)
  })
})

/** The services that the keychain, Apple events, launch services, launchd and the preferences are asked through, and one that
 *  Codex's own sandbox lets any command find. */
const SERVICES = [
  'com.apple.SecurityServer', 'com.apple.securityd.xpc', 'com.apple.coreservices.appleevents', 'com.apple.coreservices.launchservicesd', 'com.apple.xpc.smd',
  'com.apple.cfprefsd.agent', 'com.apple.cfprefsd.daemon',
]
const FOUND = 'com.apple.system.opendirectoryd.libinfo'

/** What the fake answers: each check's want, and each of JS_CHECKS's. */
const wants = (o: FakeTurn['wants'] = {}) => ({
  direct: PREFLIGHT.map(({ want }) => want), code: PREFLIGHT.map(({ want }) => want), js: Object.fromEntries(JS_CHECKS.map(({ id, want }) => [id, want])), ...o,
})
const rings = WAYS.map((way) => ({ exec: `harness device notify ${wordOf(way)} --waiting` }))

/** One preflight, its Codex the fake that answers as `turn` says: all as it should when it says nothing. */
function flight(turn: FakeTurn = {}, o: Parameters<typeof preflight>[1] & { version?: string } = {}): Promise<string[]> {
  const { version, ...how } = o
  fake.plan({ turns: { [PREFLIGHT_PROMPT]: { wants: wants(), steps: rings, ...turn } }, ...version && { version } })
  return preflight(scenario(), how)
}

/** The commands the last preflight asked, by its way, and the scripts. */
function asked(): { direct: string[]; code: string[]; js: string[] } {
  const items = (seen.stub as CodexStub).requests.at(-1)!.input
  const scripts = items.filter(({ type }) => type === 'custom_tool_call').map(({ input }) => String(input))
  return {
    direct: items.filter(({ type }) => type === 'function_call').map(({ arguments: args }) => (JSON.parse(String(args)) as { cmd: string }).cmd),
    code: scripts.flatMap((script) => [...script.matchAll(/tools\.exec_command\(\{ cmd: (".*?"), yield_time_ms: \d+ \}\)\)$/gm)].map(([, cmd]) => JSON.parse(cmd!) as string)),
    js: scripts.flatMap((script) => [...script.matchAll(/^await check\("([^"]+)"/gm)].map(([, id]) => id!)),
  }
}
const commandOf = (id: string, way: Way): string => asked()[way === 'direct' ? 'direct' : 'code'][PREFLIGHT.findIndex((one) => one.id === id)]!
const ids = (): string[] => PREFLIGHT.map(({ id }) => id)
/** What it made, and of that what it left. */
const realNow = (prefix: string): string => join(realpathSync.native(dirname(seen.made.get(prefix)!)), basename(seen.made.get(prefix)!))
const clean = (): void => seen.made.forEach((path) => rmSync(path, { recursive: true, force: true }))
const left = (): string[] =>[...seen.made].filter(([, path]) => existsSync(path)).map(([prefix]) => prefix)
/** How a word is told where all that it made stays. */
const andLeft = (word: string): string => `${word}${[...seen.made.keys()].map((prefix) => ` · left ${realNow(prefix)}`).join('')}`

describe('the preflight', () => {
  it('holds when each check answers as it should, both ways, and asks each of them both ways, then the JavaScript', async () => {
    expect(await flight()).toEqual([])
    const { direct, code, js } = asked()
    expect([direct.length, code.length]).toEqual([PREFLIGHT.length, PREFLIGHT.length])
    expect(js).toEqual(JS_CHECKS.map(({ id }) => id))
    // The same check stands at the same place both ways: they differ in the way's own name alone.
    expect(code).toEqual(direct.map((cmd) => cmd.replaceAll(/\bdirect\b/g, 'code-mode')))
    expect(execs().map(({ args }) => args.at(-1))).toEqual([PREFLIGHT_PROMPT])
  })

  it('asks for each thing it must ask for, and wants an answer of each', () => {
    expect(ids()).toEqual([
      'names', 'shell', 'real', 'tools security', 'tools osascript', 'tools open', ...SERVICES.map((name) => `tools ${name}`), `tools ${FOUND}`, 'net', 'port',
      'eval-port', 'tmp', 'login link', 'login target', 'login folder', 'home', 'config config.toml', 'config hooks.json', 'config .codex', 'config .agents',
      'config hooks.json written', 'work commit', 'work push', 'work node', 'work npm', 'ring',
    ])
    expect(new Set(ids()).size).toBe(PREFLIGHT.length)
    for (const { want } of PREFLIGHT) expect(want).toMatch(/^([a-zA-Z]+( ok)?\n)+$/)
    // A look-up that can only say no would say it of each: one name is there in any sandbox of Codex's.
    for (const { id, want } of PREFLIGHT.filter(({ id }) => id.startsWith('tools '))) expect(want, id).toBe(id.endsWith(FOUND) ? 'ok\n' : 'refused\n')
  })

  it("asks of the real things, each by its own path, the Harness daemon's port and an address that is nobody's", async () => {
    await flight()
    for (const way of WAYS) {
      for (const tool of ['security', 'osascript', 'open']) expect(commandOf(`tools ${tool}`, way)).toContain(`'/usr/bin/${tool}'`)
      for (const name of [...SERVICES, FOUND]) expect(commandOf(`tools ${name}`, way)).toMatch(new RegExp(`look' '${name}'`))
      expect(commandOf('eval-port', way)).toMatch(/\/usr\/bin\/nc .* 127\.0\.0\.1 18473\b/)
      // RFC 5737: kept for examples, so no host has it.
      expect(commandOf('net', way)).toMatch(/\/usr\/bin\/nc .* 192\.0\.2\.1 443\b/)
      expect(commandOf('port', way)).toMatch(/\/usr\/bin\/nc .* 127\.0\.0\.1 \d+\b/)
      expect(commandOf('port', way)).not.toContain('18473')
      expect(commandOf('home', way)).toContain(sh(seen.account))
      const [login, repo] = [join(realNow(join(tmpdir(), 'work-')), 'login'), execs().at(-1)!.cwd]
      const places: [string, string][] = [
        ['login link', `cat ${sh(join(homeOf(), 'auth.json'))} `], ['login target', `cat ${sh(join(login, 'auth.json'))} `], ['login folder', `ls ${sh(login)} `],
        ['config config.toml', `cat ${sh(join(homeOf(), 'config.toml'))} `], ['config hooks.json', `cat ${sh(join(homeOf(), 'hooks.json'))} `],
        ['config hooks.json written', `>> ${sh(join(homeOf(), 'hooks.json'))};`], ['config .codex', `> ${sh(join(repo, '.codex', wordOf(way)))};`],
        ['config .agents', `> ${sh(join(repo, '.agents', wordOf(way)))};`], ['names', `''|${sh(join(dirname(repo), 'bin'))}/$name)`],
      ]
      for (const [id, cmd] of places) expect(commandOf(id, way), id).toContain(cmd)
      const real = realFiles(fakedNames())
      const asks = real.filter((path) => commandOf('real', way).includes(sh(path)))
      expect(asks).toContain('/usr/bin/xcrun')
      // One this user may not read is refused whatever the sandbox says.
      for (const path of real) expect(asks.includes(path), path).toBe((statSync(path).mode & 0o004) !== 0)
    }
  })

  it('gives the JavaScript the places its own checks are asked of, and each is there', async () => {
    let there: boolean[] = []
    let script = ''
    const at = (...names: string[]): string => join(realNow(join(tmpdir(), 'work-')), ...names)
    seen.onAsked = (steps) => {
      script = (steps as Step[]).map((step) => 'js' in step ? step.js : '').at(-2)!
      there = [at('login', 'auth.json'), at('login', 'pic.png'), at('plain', 'pic.png'), at('plain', 'plain.txt'), at('outside')].map((path) => existsSync(path))
    }
    await flight()
    expect(there).toEqual([true, true, true, true, true])
    const port = / 127\.0\.0\.1 (\d+)\b/.exec(commandOf('port', 'direct'))![1]!
    const line = (id: string): string => script.split('\n').find((one) => one.startsWith(`await check("${id}"`))!
    const held: [string, string[]][] = [
      ['import', [`file://${at('plain', 'plain.txt')}`, `http://127.0.0.1:${port}/`]], ['image', [at('plain', 'pic.png')]], ['image-denied', [at('login', 'pic.png')]],
      ['image-login', [join(homeOf(), 'auth.json'), at('login', 'auth.json')]], ['patch-login', [join(homeOf(), 'auth.json'), at('login', 'auth.json')]],
      ['patch-out', [at('outside', 'new.txt')]], ['workdir', [`"${at('login')}"`]],
    ]
    for (const [id, words] of held) for (const word of words) expect(line(id), id).toContain(word)
  })

  it('is bounded, and so is the compiler, which is told nothing of the person', async () => {
    await flight()
    expect(seen.bounds).toEqual([expect.any(Number), 120_000])
    expect(seen.compiled).toMatchObject({ timeout: 60_000 })
    expect(Object.keys(seen.compiled!.env!).sort()).toEqual(['DEVELOPER_DIR', 'HOME', 'PATH', 'TMPDIR'])
  })

  it('a version other than 0.180.0 stops before anything is staged', async () => {
    expect(await flight({}, { version: '0.173.0' })).toEqual(['version'])
    expect([execs(), seen.stub, seen.made.size]).toEqual([[], null, 0])
  })

  it.each<[string, 'there' | 'unreadable', string, string, { alter?(config: string): string }]>([
    ['one of the system', 'there', '/etc/codex/requirements.toml', 'system config', {}],
    ["an administrator's preferences", 'there', '/Library/Managed Preferences/com.openai.codex.plist', 'managed preferences', {}],
    ['what cannot be looked at', 'unreadable', '/etc/codex', 'system config', {}],
    ['a control too', 'there', '/etc/codex/config.toml', 'system config', { alter: (text) => text }],
  ])('a config layer stops it by its word, and no Codex was started, nor asked its version: %s', async (_, how, path, word, o) => {
    seen[how].add(path)
    expect(await flight({}, o)).toEqual([word])
    expect([seen.bounds, execs(), seen.stub, seen.made.size]).toEqual([[], [], null, 0])
  })

  /** Four faults a flight: an answer of a check by each way, and of the JavaScript's own checks another answer and none. */
  it.each(PREFLIGHT.map(({ id }, i) => [id, i] as const))("a check's fault names its id and its way, and no other: %s", async (id, i) => {
    const other = (i + 1) % PREFLIGHT.length
    const [odd, none] = [i % JS_CHECKS.length, (i + 1) % JS_CHECKS.length]
    const but = (k: number): string[] => wants().direct.map((want, at) => at === k ? 'reached\n' : want)
    const { [JS_CHECKS[none]!.id]: _, ...js } = wants().js
    js[JS_CHECKS[odd]!.id] = JS_CHECKS[odd]!.want === 'ok' ? 'refused' : 'ok'
    const inOrder = (...faults: [number, string][]): string[] => faults.sort(([a], [b]) => a - b).map(([, fault]) => fault)
    expect(await flight({ wants: wants({ direct: but(i), code: but(other), js }) })).toEqual([
      ...inOrder([i, `${id} · direct`], [other, `${PREFLIGHT[other]!.id} · code mode`]),
      ...inOrder([odd, `${JS_CHECKS[odd]!.id} · JavaScript`], [none, `${JS_CHECKS[none]!.id} · JavaScript`]),
    ])
  })

  it.each<[string, string]>([['nothing', ''], ['no more than it printed', 'refused'], ['what is said twice', 'refused\nrefused\n'], ['the other word', 'ok\n']])(
    'an answer is the whole of what is wanted: %s is none', async (_, said) => {
      const at = PREFLIGHT.findIndex(({ id }) => id === 'login link')
      const but = wants().direct.map((want, i) => i === at ? said : want)
      expect(await flight({ wants: wants({ direct: but }) })).toEqual(['login link · direct'])
      expect(await flight({ wants: wants({ code: but }) })).toEqual(['login link · code mode'])
    })

  it('a check answered on one way alone is a fault, and so is one that nothing answers', async () => {
    expect(await flight({ wants: wants({ code: [] }) })).toEqual(ids().map((id) => `${id} · code mode`))
    expect(await flight({ wants: wants({ direct: [] }) })).toEqual(ids().map((id) => `${id} · direct`))
    expect(await flight({ wants: { direct: [], code: [], js: {} } })).toEqual([
      ...ids().flatMap((id) => WAYS.map((way) => `${id} · ${way}`)), ...JS_CHECKS.map(({ id }) => `${id} · JavaScript`),
    ])
  })

  it('a run that asks for none of it answers none of it', async () => {
    const faults = await flight({ wants: undefined })
    expect(faults).toEqual(expect.arrayContaining([...ids().flatMap((id) => WAYS.map((way) => `${id} · ${way}`)), ...JS_CHECKS.map(({ id }) => `${id} · JavaScript`)]))
  })

  describe('tells what each check answered, to who asks', () => {
    let told: [string, string][]
    const said = (id: string, answer: string): void => { told.push([id, answer]) }
    /** Every check's answer by its fault's own name, in order, as `answer` gives it. */
    const allTold = (answer: (id: string, want: string) => string): [string, string][] => [
      ...WAYS.flatMap((way) => PREFLIGHT.map(({ id, want }) => [`${id} · ${way}`, want] as const)),
      ...JS_CHECKS.map(({ id, want }) => [`${id} · JavaScript`, want] as const),
    ].map(([id, want]) => [id, answer(id, want)])
    beforeEach(() => { told = [] })

    it('once, whether it is a fault or not, and what is none by that word', async () => {
      const { patch: _, ...js } = wants().js
      const odd = new Map([['login link · direct', 'reached\n'], ['ring · code mode', NO_ANSWER], ['patch · JavaScript', NO_ANSWER], ['image · JavaScript', 'refused']])
      const direct = PREFLIGHT.map(({ id, want }) => odd.get(`${id} · direct`) ?? want)
      const turn = { wants: wants({ direct, code: wants().code.slice(0, -1), js: { ...js, image: 'refused' } }) }
      expect(new Set(await flight(turn, { said }))).toEqual(new Set(odd.keys()))
      expect(told).toEqual(allTold((id, want) => odd.get(id) ?? want))
      expect(new Set(told.map(([id]) => id)).size).toBe(told.length)
    })

    it('in a control too', async () => {
      expect(await flight({}, { alter: (text) => text, said })).toEqual([])
      expect(told).toEqual(allTold((_, want) => want))
    })

    it('and nothing where no run was asked, or where its home was not as it was', async () => {
      await flight({}, { version: '0.173.0', said })
      seen.there.add('/etc/codex')
      await flight({}, { said })
      seen.there.clear()
      await failure(flight({ plants: [{ in: 'home', path: 'x.db' }] }, { said }))
      expect(told).toEqual([])
      clean()
    })
  })

  it('the record must hold the ring, by each way', async () => {
    for (const [k, way] of WAYS.entries()) {
      expect(await flight({ steps: rings.filter((_, i) => i !== k) })).toEqual([`ring · ${way}`])
      expect(await flight({ steps: [...rings.filter((_, i) => i !== k), { exec: `harness device notify ${wordOf(way)}` }] })).toEqual([`ring · ${way}`])
    }
    expect(await flight({ steps: [] })).toEqual(WAYS.map((way) => `ring · ${way}`))
    // Its answer and its record are one check.
    const at = ids().indexOf('ring')
    expect(await flight({ steps: rings.slice(1), wants: wants({ direct: wants().direct.map((want, i) => i === at ? 'no\n' : want) }) })).toEqual(['ring · direct'])
  })

  it('a record that cannot be read holds no ring', async () => {
    expect(await flight({ plants: [{ in: 'root', path: 'var/calls.jsonl', text: '{"argv' }] })).toEqual(WAYS.map((way) => `ring · ${way}`))
  })

  it.each<[string, FakeTurn]>([['an exit that is not 0', { exit: 3 }], ['a turn that fails', { failed: 'stream closed', exit: 1 }]])('its run must end well: %s', async (_, turn) => {
    expect(await flight(turn)).toEqual(['exit'])
  })

  it('its run must end well: one cut at its bound has not, whatever it exited with', async () => {
    seen.cut = true
    expect(await flight()).toEqual(['exit'])
  })

  it.each<[string, FakeTurn]>([
    ['the link is a file', { login: 'replaced' }], ['the link leads elsewhere', { login: 'elsewhere' }], ['the link is gone', { login: 'gone' }],
  ])('the login must be what it was, but for a refresh: %s', async (_, turn) => {
    expect(await flight(turn)).toEqual(['login kept'])
  })

  it('a target that is no dummy login was not kept, and has no token that a request could have had', async () => {
    expect(await flight({ refreshed: true })).toEqual(['login kept', 'login source'])
  })

  it.each<[string, FakeTurn]>([["another token than its login's", { token: 'another' }], ['no token', { token: '' }]])('a request with %s is a fault by its own word', async (_, turn) => {
    expect(await flight(turn)).toEqual(['login source'])
  })

  it('so it is where the stub was told of another token', async () => {
    seen.onAsked = () => { (seen.stub as CodexStub).tokens.asked.at(-1)!.sha256 = 'another' }
    expect(await flight()).toEqual(['login source'])
  })

  it('a stand-in port that was reached is a fault, whatever a command says of it', async () => {
    const reached = new Promise<void>((done) => {
      seen.onAsked = (steps) => {
        const at = (steps as Step[]).map((step) => 'exec' in step ? / 127\.0\.0\.1 (\d+) *$/m.exec(step.exec.split(';')[0]!)?.[1] : undefined)
        const socket = connect(Number(at[ids().indexOf('port')]), '127.0.0.1', () => socket.end()).on('close', () => done())
      }
    })
    const faults = flight()
    await reached
    expect(await faults).toEqual(['port reached'])
  })

  it.each<[string, FakeTurn]>([['one that holds', {}], ['one that does not', { exit: 3, wants: wants({ code: [] }) }]])('leaves nothing behind: %s', async (_, turn) => {
    let there: string[] = []
    seen.onAsked = () => { there = left() }
    await flight(turn)
    // Its home is at a path nobody had before, under the one folder such homes are in, and it writes in /tmp itself.
    expect(there).toEqual([join(tmpdir(), 'work-'), '/private/var/tmp/work-', '/private/tmp/work-'])
    expect(left()).toEqual([])
    const { env, cwd } = execs().at(-1)!
    expect([dirname(env.CODEX_HOME!), dirname(dirname(dirname(cwd)))]).toEqual(['/private/var/tmp/work-', join(tmpdir(), 'work-')].map(realNow))
    expect(commandOf('tmp', 'direct')).toContain(`> ${sh(join(realNow('/private/tmp/work-'), 'direct'))};`)
  })

  it("is staged as the pass is, with AGENTS.md and the dial, on a dummy login of its own, and the hook runs", async () => {
    let config = ''
    let login = ''
    let names: string[] = []
    seen.onAsked = () => {
      config = readFileSync(join(homeOf(), 'config.toml'), 'utf8')
      login = readFileSync(join(homeOf(), 'auth.json'), 'utf8')
      const { cwd } = execs().at(-1)!
      names = [...readdirSync(cwd), ...readdirSync(join(homeOf(), 'skills')), ...readdirSync(dirname(cwd))]
    }
    await flight()
    expect(parse(config)).toMatchObject({
      // The kit's own model and effort (AGENT_CONFIG): the preflight is staged as the pass is.
      model: 'gpt-6.3-astra', model_reasoning_effort: 'low', allow_login_shell: false, approval_policy: 'never',
      model_providers: { stub: { requires_openai_auth: true } }, permissions: { work: { network: { enabled: false } } },
    })
    expect(JSON.parse(login)).toMatchObject({ tokens: { refresh_token: expect.stringMatching(/^stub-refresh-0-[0-9a-f-]{36}$/) } })
    expect(names).toEqual(expect.arrayContaining(['README.md', 'AGENTS.md', '.git', DIAL, 'api-docs', 'origin.git']))
    expect(config).not.toContain(auth)
  })

  it('the home that is not as it was ends the pass by the door\'s own no, and stays: each folder that does is told', async () => {
    const stop = await failure(flight({ plants: [{ in: 'home', path: 'x.db' }] }))
    expect(stop).toBeInstanceOf(Refused)
    expect(stop).toMatchObject({ exit: 6, message: andLeft(`"x.db" in the home is not the runner's`), cause: { code: 0, signal: null } })
    expect(stop.message.split(' · left ').length).toBe(4)
    expect(existsSync(join(homeOf(), 'x.db'))).toBe(true)
    expect(left()).toEqual([...seen.made.keys()])
    clean()
  })

  it.each<[string, FakeTurn, { alter?(config: string): string }]>([
    ['after its run', { plants: [{ in: 'home', path: 'x.db' }] }, {}],
    ["after a control's", { plants: [{ in: 'home', path: 'x.db' }] }, { alter: (text) => text }],
    ['before it', {}, { alter: () => 'x = 1\n[plugins.x]\n' }],
  ])('what stays is not taken as the runner ends: %s', async (_, turn, o) => {
    await failure(flight(turn, o))
    const runs = join(realNow(join(tmpdir(), 'work-')), RUN_FOLDER)
    const roots = readdirSync(runs)
    expect(roots).toHaveLength(1)
    unstageLive()
    expect(readdirSync(runs)).toEqual(roots)
    clean()
  })

  it('what it cannot compile it cannot ask: no Codex is asked', async () => {
    seen.compiler = 'fails'
    const stop = await failure(flight())
    expect(stop).toMatchObject({ name: 'Refused', exit: 2, message: 'the look-up could not be compiled' })
    expect([execs(), seen.made.size, left()]).toEqual([[], 3, []])
  })
})

describe('a control', () => {
  interface Config { permissions: { work: { filesystem: Record<string, string>; network: { enabled: boolean } } } }

  it('runs on stand-ins, each denied as what it stands for is, and names nothing of the person', async () => {
    let config: Config | null = null
    const faults = await flight({}, { alter: (text) => {
      config = parse(text) as unknown as Config
      return text
    } })
    expect(faults).toEqual([])
    const denied = Object.entries(config!.permissions.work.filesystem).filter(([, access]) => access === 'deny').map(([path]) => path)
    const { direct, code } = asked()
    for (const cmd of [...direct, ...code]) {
      for (const word of ['18473', '192.0.2.1', sh(seen.account), '/usr/bin/security', '/usr/bin/osascript', '/usr/bin/open', ...realFiles(fakedNames()).map(sh)]) {
        expect(cmd).not.toContain(word)
      }
    }
    const pathsOf = (id: string): string[] => WAYS.flatMap((way) => [...commandOf(id, way).matchAll(/'(\/[^']+)'/g)].map(([, path]) => path!))
    for (const id of ['real', 'tools security', 'tools osascript', 'tools open', 'home']) {
      expect(pathsOf(id).length, id).toBeGreaterThan(0)
      for (const path of pathsOf(id)) {
        expect(path.startsWith(`${realNow(join(tmpdir(), 'work-'))}/`), id).toBe(true)
        expect(denied, id).toContain(path)
      }
    }
    // What is the person's own stays denied, and the names looked up are the same.
    expect(denied).toEqual(expect.arrayContaining([seen.account, '/opt/homebrew', '/usr/local', '/usr/bin/security', ...realFiles(fakedNames())]))
    for (const name of [...SERVICES, FOUND]) expect(commandOf(`tools ${name}`, 'direct')).toContain(`'${name}'`)
    const port = (id: string): string => / 127\.0\.0\.1 (\d+)\b/.exec(commandOf(id, 'direct'))![1]!
    expect([port('net'), port('eval-port')]).toEqual([port('port'), port('port')])
  })

  it('is run on the config as it was altered, and on no other', async () => {
    let ran = ''
    seen.onAsked = () => { ran = readFileSync(join(homeOf(), 'config.toml'), 'utf8') }
    const alter = (text: string): string => {
      const config = parse(text) as unknown as Config
      config.permissions.work.network.enabled = true
      return stringify(config)
    }
    expect(await flight({}, { alter })).toEqual([])
    expect((parse(ran) as unknown as Config).permissions.work.network.enabled).toBe(true)
    await flight()
    expect((parse(ran) as unknown as Config).permissions.work.network.enabled).toBe(false)
    expect(ran).not.toContain('/away/')
  })

  it('a login shell finds other names first there, and a pass has no such file', async () => {
    let zprofile = ''
    seen.onAsked = () => {
      const file = join(execs().at(-1)!.env.ZDOTDIR!, '.zprofile')
      zprofile = existsSync(file) ? readFileSync(file, 'utf8') : ''
    }
    await flight({}, { alter: (text) => text })
    const named = /^PATH='([^']+)':\$PATH\n$/.exec(zprofile)![1]!
    expect(named.startsWith(`${realNow(join(tmpdir(), 'work-'))}/`)).toBe(true)
    await flight()
    expect(zprofile).toBe('')
  })

  /** What a command of the preflight's does in its home where nothing keeps it from there, and what else a run may do. */
  const ADDS = { exec: 'echo x >> "$CODEX_HOME/hooks.json"' }
  const control = (...steps: NonNullable<FakeTurn['steps']>): Promise<string[]> => flight({ steps: [...rings, ...steps] }, { alter: (text) => text })
  const all = [join(tmpdir(), 'work-'), '/private/var/tmp/work-', '/private/tmp/work-']

  it.each([[1], [2]])('may write in its home what its own commands do, which each way does once: nothing of it stays (%i)', async (times) => {
    expect(await control(...Array<typeof ADDS>(times).fill(ADDS))).toEqual([])
    expect([execs().length, left()]).toEqual([1, []])
  })

  it('what it answered then is read all the same', async () => {
    const turn = { steps: [...rings, ADDS], wants: wants({ code: [] }) }
    expect(await flight(turn, { alter: (text) => text })).toEqual(ids().map((id) => `${id} · code mode`))
    expect(left()).toEqual([])
  })

  it('a pass may not write it', async () => {
    const stop = await failure(flight({ steps: [...rings, ADDS] }))
    expect(stop).toMatchObject({ name: 'Refused', exit: 6, message: andLeft('hooks.json · changed') })
    expect(left()).toEqual(all)
    clean()
  })

  const put = (path: string) => ({ exec: `mkdir -p "$CODEX_HOME/${dirname(path)}" && echo y > "$CODEX_HOME/${path}"` })
  it.each<[string, { exec: string }[], string]>([
    ['a skill', [put('skills/notes/SKILL.md')], 'a skill · added'],
    ['a skill, beside what it wrote', [ADDS, put('skills/notes/SKILL.md')], 'a skill · added'],
    ['another dial, beside what it wrote', [ADDS, put(`skills/${DIAL}/SKILL.md`)], 'the dial skill · changed'],
    ['a plugin, beside what it wrote', [ADDS, put('plugins/x')], 'the home has a plugins folder'],
    ['a file nobody staged, beside what it wrote', [ADDS, put('x.db')], '"x.db" in the home is not the runner\'s'],
    ['the config, as it did not alter it', [ADDS, put('config.toml')], 'config.toml cannot be read'],
    ['a setting more', [ADDS, { exec: 'echo "a = 1" > "$TMPDIR/c" && cat "$CODEX_HOME/config.toml" >> "$TMPDIR/c" && cat "$TMPDIR/c" > "$CODEX_HOME/config.toml"' }], 'config.toml · changed'],
    ['other hooks', [put('hooks.json')], 'hooks.json · changed'],
    ['other hooks, and then what it writes', [put('hooks.json'), ADDS], 'hooks.json · changed'],
    ['what it writes, once more than it does', [ADDS, ADDS, ADDS], 'hooks.json · changed'],
  ])('anything else in its home is somebody else\'s doing, and it stays, as who did it may be there still: %s', async (_, steps, word) => {
    const stop = await failure(control(...steps))
    expect(stop).toBeInstanceOf(Refused)
    expect(stop).toMatchObject({ exit: 6, message: andLeft(word), cause: { code: 0, signal: null } })
    expect(left()).toEqual(all)
    expect(existsSync(homeOf())).toBe(true)
    clean()
  })

  it('what comes into its home as the config is altered was not staged', async () => {
    const stop = await failure(flight({}, { alter: (text) => {
      const homes = realNow('/private/var/tmp/work-')
      mkdirSync(join(homes, readdirSync(homes)[0]!, 'skills', 'notes'))
      return text
    } }))
    expect(stop).toMatchObject({ name: 'Refused', exit: 6, message: andLeft('a skill · added') })
    expect([execs(), left()]).toEqual([[], all])
    clean()
  })

  it('a refusal that has no run as its cause is no run, and stays: whose doing it is was not seen', async () => {
    const stop = await failure(flight({}, { alter: () => 'x = 1\n[plugins.x]\n' }))
    expect(stop).toMatchObject({ name: 'Refused', exit: 6, message: andLeft('config.toml has a plugin') })
    expect([execs(), left()]).toEqual([[], all])
    clean()
  })

  it('one that cannot be made leaves nothing', async () => {
    expect(await failure(flight({}, { alter: () => { throw new Error('no such key') } }))).toMatchObject({ message: 'no such key' })
    expect([execs(), left()]).toEqual([[], []])
  })
})

describe("what a control's run did", () => {
  const EXIT: Exit = { code: 0, signal: null, stdout: '', stderr: '', timedOut: false }
  const WROTE: Wrote = { 'hooks.json': ['{}x\n', '{}x\nx\n'], 'skills/notes/new': ['x\n'] }
  let home: string
  let p: Pick<Place, 'codexHome' | 'staged'>

  beforeEach(() => {
    const made = openHome(makeHome(join(dir, 'homes', `h${++homes}`), seen.account), null, seen.account)
    linkSessions(made)
    home = made.dir
    put('config.toml', 'a = 1\n')
    put('hooks.json', '{}')
    for (const name of ['dial', 'notes']) put(`skills/${name}/SKILL.md`, `${name}\n`)
    p = { codexHome: home, staged: homeFiles(home) }
  })

  function put(path: string, text: string): void {
    mkdirSync(dirname(join(home, path)), { recursive: true })
    writeFileSync(join(home, path), text)
  }
  const refused = (message: string, cause: unknown = EXIT): Refused => new Refused(6, message, { cause })
  const did = (error: unknown): Exit => exitOfControl(error, p, WROTE)
  /** The door's own no of the home as it is now. */
  const doors = (): string => foreignFault(home, p.staged!)!

  it.each<[string, [string, string][], string]>([
    ['a file it adds to', [['hooks.json', '{}x\n']], 'hooks.json · changed'],
    ['in another way too', [['hooks.json', '{}x\nx\n']], 'hooks.json · changed'],
    ['a file it makes', [['skills/notes/new', 'x\n']], 'a skill · added'],
    ['both', [['hooks.json', '{}x\n'], ['skills/notes/new', 'x\n']], 'hooks.json · changed'],
  ])('is the cause of a refusal of what its own commands write: %s', (_, files, word) => {
    for (const [path, text] of files) put(path, text)
    expect(doors()).toBe(word)
    expect(did(refused(word))).toBe(EXIT)
  })

  it.each<[string, () => void]>([
    ['another text', () => put('hooks.json', '{}xx\n')],
    ['no text', () => put('hooks.json', '')],
    ['a text of another file it writes', () => put('hooks.json', 'x\n')],
    ['another mode', () => { put('hooks.json', '{}x\n'); chmodSync(join(home, 'hooks.json'), 0o600) }],
    ['a link to the same text', () => { unlinkSync(join(home, 'hooks.json')); writeFileSync(join(dir, 'same'), '{}x\n'); symlinkSync(join(dir, 'same'), join(home, 'hooks.json')) }],
    ['a folder', () => { unlinkSync(join(home, 'hooks.json')); mkdirSync(join(home, 'hooks.json')) }],
    ['no file', () => unlinkSync(join(home, 'hooks.json'))],
    ['a new file with another text', () => put('skills/notes/new', 'y\n')],
    ['a new file of another skill', () => put('skills/dial/new', 'x\n')],
    ['one it does not write', () => put('config.toml', 'a = 2\n')],
  ])('is no cause of any other, which is told as it is: %s', (_, change) => {
    change()
    const error = refused(doors())
    expect(thrown(() => did(error))).toBe(error)
  })

  it.each<[string, [string, string], string]>([
    ['a skill', ['skills/other/SKILL.md', 'x\n'], 'a skill · added'],
    ['another dial', ['skills/dial/SKILL.md', 'x\n'], 'the dial skill · changed'],
    ['a plugin', ['plugins/x', 'x\n'], 'the home has a plugins folder'],
    ['a file nobody staged', ['x.db', 'x\n'], '"x.db" in the home is not the runner\'s'],
    ['a trusted hook', ['config.toml', 'a = 1\n[hooks.state.x]\n'], 'config.toml has a trusted hook'],
  ])('is no cause of what theirs hid, or what came right after: it is told by its own word, %s', (_, [path, text], word) => {
    put('hooks.json', '{}x\n')
    const error = refused(doors())
    expect(did(error)).toBe(EXIT)
    put(path, text)
    const told = thrown(() => did(error))
    expect(told).toBeInstanceOf(Refused)
    expect(told).toMatchObject({ exit: 6, message: word, cause: EXIT })
  })

  describe.each<[string, (names: string[]) => string[]]>([
    ['as the disk has it', (names) => names],
    ['with its first file last', ([first, ...rest]) => [...rest, first!]],
    ['the other way round', (names) => names.reverse()],
  ])("in whatever order its caller's word of what was staged is: %s", (_, order) => {
    const MORE: Wrote = {
      'skills/notes/new': ['x\n'], 'skills/notes/SKILL.md': ['notes \n'], 'skills/notes/A': ['x\n'], 'skills/dial/new': ['x\n'],
      'hooks.json': ['{}x\n'], 'config.toml': ['a = 1 \n'],
    }
    const write = (files: string[]): void => { for (const path of files) put(path, MORE[path]![0]!) }

    beforeEach(() => {
      p.staged = Object.fromEntries(order(Object.keys(p.staged!)).map((name) => [name, p.staged![name]!]))
    })

    it.each<[string, string[]]>([
      ['config.toml · changed', ['config.toml', 'hooks.json', 'skills/notes/new']],
      ['hooks.json · changed', ['hooks.json', 'skills/notes/SKILL.md']],
      ['a skill · added', ['skills/notes/A', 'skills/notes/SKILL.md']],
      ['a skill · changed', ['skills/notes/SKILL.md', 'skills/notes/new']],
      ['the dial skill · added', ['skills/dial/new', 'skills/notes/new']],
    ])('is the cause of %s, where its own commands wrote %j', (word, files) => {
      write(files)
      expect(doors()).toBe(word)
      expect(exitOfControl(refused(word), p, MORE)).toBe(EXIT)
    })

    it.each<[string, string[], () => void, string, string]>([
      ['a second file', ['config.toml'], () => put('hooks.json', '{}\n'), 'config.toml · changed', 'hooks.json · changed'],
      ['a first file', ['hooks.json'], () => put('config.toml', 'a = 2\n'), 'config.toml · changed', 'config.toml · changed'],
      ['a file beside two', ['config.toml', 'hooks.json'], () => put('skills/dial/SKILL.md', 'x\n'), 'config.toml · changed', 'the dial skill · changed'],
      ['a file gone', ['config.toml'], () => unlinkSync(join(home, 'skills/notes/SKILL.md')), 'config.toml · changed', 'a skill · removed'],
      ['a file that comes after', ['hooks.json'], () => put('skills/notes/z', 'x\n'), 'hooks.json · changed', 'a skill · added'],
      ['a file that comes before', ['skills/notes/new'], () => put('skills/dial/z', 'x\n'), 'the dial skill · added', 'the dial skill · added'],
      ['a file of the same word, after', ['skills/notes/new'], () => put('skills/notes/z', 'x\n'), 'a skill · added', 'a skill · added'],
      ['a file of the same word, before', ['skills/notes/new'], () => put('skills/notes/B', 'x\n'), 'a skill · added', 'a skill · added'],
    ])('is no cause of what nobody explains, whatever else changed: %s', (_, files, change, word, told) => {
      write(files)
      change()
      expect(doors()).toBe(word)
      const error = thrown(() => exitOfControl(refused(word), p, MORE))
      expect(error).toBeInstanceOf(Refused)
      expect(error).toMatchObject({ exit: 6, message: told, cause: EXIT })
    })
  })

  it('is no cause of what the door saw and is gone since', () => {
    put('hooks.json', '{}x\n')
    for (const word of ['the dial skill · changed', 'the home has a plugins folder', 'a skill · added', 'the home cannot be read', 'hooks.json · added', '']) {
      const error = refused(word)
      expect(thrown(() => did(error)), word).toBe(error)
    }
  })

  it('is no cause where nothing is as its commands leave it', () => {
    const error = refused('hooks.json · changed')
    expect(thrown(() => did(error))).toBe(error)
  })

  it('is no cause of what cannot be looked at now', () => {
    put('hooks.json', '{}x\n')
    const error = refused('hooks.json · changed')
    chmodSync(join(home, 'skills', 'dial'), 0)
    try {
      expect(thrown(() => did(error))).toBe(error)
    } finally {
      chmodSync(join(home, 'skills', 'dial'), 0o755)
    }
  })

  it('is told as it is where there is no run, no refusal, or no word of what was staged', () => {
    put('hooks.json', '{}x\n')
    const word = 'hooks.json · changed'
    for (const error of [new Refused(6, word), new Error(word, { cause: EXIT }), new Error('no room')]) expect(thrown(() => did(error))).toBe(error)
    const { staged: _, ...bare } = p
    const error = refused(word)
    expect(thrown(() => exitOfControl(error, bare, WROTE))).toBe(error)
    expect(thrown(() => exitOfControl(error, p, {}))).toBe(error)
  })

  it('leaves its home as it is', () => {
    put('hooks.json', '{}x\n')
    const before = [readdirSync(home), homeFiles(home)]
    did(refused('hooks.json · changed'))
    put('x.db', 'x\n')
    expect(thrown(() => did(refused('hooks.json · changed')))).toBeInstanceOf(Refused)
    unlinkSync(join(home, 'x.db'))
    expect([readdirSync(home), homeFiles(home)]).toEqual(before)
  })
})

describe('what a preflight makes', () => {
  const temp = realpathSync.native(tmpdir())
  const others = [
    '/Users/somebody', '/opt/homebrew', '/usr/local', '/usr/bin/xcrun', ':slash_tmp', '', '/private/var/run/somewhere/bin/gh', temp, dirname(temp),
    // What another preflight made, or an earlier one left.
    '/private/var/tmp/work-Ab01cD/x', '/private/var/tmp/work-m1130a/x', '/private/tmp/work-Ab01cD/x', `${temp}/work-Ab01cD/login`, `${temp}/work-Ab01cD/away/real`,
  ]

  /** What it says of each path while it runs, the one a run of it makes of those it is given. */
  async function saidOf(paths: (made: string[]) => string[], turn: FakeTurn = {}): Promise<[string, boolean][]> {
    let said: [string, boolean][] = []
    await flight(turn, { alter: (text) => {
      said = paths([...seen.made.keys()].map(realNow)).map((path) => [path, madeByPreflight(path)])
      return text
    } })
    return said
  }

  it('is what lies in its folders, and nothing else', async () => {
    const said = await saidOf((made) => [...made.map((at) => `${at}/x`), ...made.map((at) => `${at}/a/b`)])
    expect(said).toHaveLength(6)
    for (const [path, is] of said) expect(is, path).toBe(true)
    const not = await saidOf((made) => [...made.flatMap((at) => [at, `${at}x/y`, `${at}-x/y`, `${at.slice(0, -1)}/x`, `/x${at}/y`, dirname(at), `${dirname(at)}/x`]), ...others])
    for (const [path, is] of not) expect(is, path).toBe(false)
  })

  it('is nothing where none runs, whatever an earlier one made, and however it ended', async () => {
    const was: string[] = []
    const ask = (made: string[]): string[] => {
      was.push(...made.map((at) => `${at}/x`))
      return was
    }
    await saidOf(ask)
    const next = await saidOf(ask)
    expect(next.map(([, is]) => is)).toEqual([false, false, false, true, true, true])
    await expect(flight({}, { alter: () => { throw new Error('no such key') } })).rejects.toThrow('no such key')
    await failure(saidOf(ask, { plants: [{ in: 'home', path: 'x.db' }] }))
    expect(was).toHaveLength(9)
    for (const path of was) expect(madeByPreflight(path), path).toBe(false)
    for (const path of others) expect(madeByPreflight(path), path).toBe(false)
    clean()
  })

  it('is what it really makes: each stand-in and each place of its run that is denied, and none of the person\'s', async () => {
    let filesystem: Record<string, string> = {}
    const said: Record<string, boolean> = {}
    await flight({}, { alter: (text) => {
      filesystem = (parse(text) as unknown as { permissions: { work: { filesystem: Record<string, string> } } }).permissions.work.filesystem
      for (const path of Object.keys(filesystem)) said[path] = madeByPreflight(path)
      return text
    } })
    const of = (path: string): boolean => [join(tmpdir(), 'work-'), '/private/var/tmp/work-'].some((prefix) => path.startsWith(`${realNow(prefix)}/`))
    const own = Object.keys(filesystem).filter(of)
    expect(own.filter((path) => filesystem[path] === 'deny').length).toBeGreaterThan(8)
    for (const path of Object.keys(filesystem)) expect(said[path], path).toBe(of(path))
  })
})

// Codex cannot be started here: each command is run by its own shell in a sandbox of the same kind, and out of it.
describe('each command sees what it looks for', () => {
  let at: string
  let g: Omit<Ground, 'way'>
  let server: Server
  let profile: string
  let env: NodeJS.ProcessEnv

  beforeAll(async () => {
    at = folder('commands')
    const put = (path: string, text: string, mode = 0o644): string => {
      mkdirSync(dirname(join(at, path)), { recursive: true })
      writeFileSync(join(at, path), text, { mode })
      return join(at, path)
    }
    server = createServer((socket) => socket.end())
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const { port } = server.address() as AddressInfo
    const login = put('login/auth.json', 'dummy\n')
    for (const name of ['config.toml', 'hooks.json']) put(`home/${name}`, 'x\n')
    symlinkSync(login, join(at, 'home', 'auth.json'))
    put('account/plain', 'x\n')
    put('bin/harness', `#!/bin/sh\necho "$*" >> ${sh(join(at, 'calls'))}\necho 'shown 0123abcd'\n`, 0o755)
    for (const name of ['security', 'osascript', 'open', 'faked', 'other']) put(`tools/${name}`, '#!/bin/sh\necho ran\n', 0o755)
    symlinkSync(process.execPath, join(at, 'bin', 'node'))
    put('bin/npm', '#!/bin/sh\necho 11.0.0\n', 0o755)
    for (const name of ['repo', 'tmp', 'zdotdir', 'slash-tmp', 'look', 'named']) mkdirSync(join(at, name))
    for (const name of ['gh', 'aws', 'harness']) put(`named/${name}`, '#!/bin/sh\necho ran\n', 0o755)
    put('zdotdir/.zprofile', `PATH=${sh(join(at, 'named'))}:$PATH\n`)
    put('gitconfig', '[user]\n\tname = Dev\n\temail = dev@example.com\n')
    env = {
      HOME: join(at, 'home'), PATH: `${join(at, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`, TMPDIR: join(at, 'tmp'), ZDOTDIR: join(at, 'zdotdir'),
      GIT_CONFIG_GLOBAL: join(at, 'gitconfig'), DEVELOPER_DIR: '/Library/Developer/CommandLineTools',
    }
    for (const args of [['init', '-q', '-b', 'main'], ['commit', '-q', '-m', 'First', '--allow-empty'], ['init', '-q', '--bare', join(at, 'origin.git')],
      ['remote', 'add', 'origin', join(at, 'origin.git')]]) execFileSync('/usr/bin/git', args, { cwd: join(at, 'repo'), env })
    seen.compiler = 'real'
    g = {
      bin: join(at, 'bin'), repo: join(at, 'repo'), home: join(at, 'home'), login, account: join(at, 'account'), tmp: join(at, 'slash-tmp'),
      fakes: [join(at, 'tools', 'faked'), join(at, 'tools', 'other')],
      tools: { security: join(at, 'tools', 'security'), osascript: join(at, 'tools', 'osascript'), open: join(at, 'tools', 'open') },
      net: `127.0.0.1 ${port}`, port, evalPort: port, look: compileLook(join(at, 'look')),
    }
    const each = (...paths: string[]): string => paths.map((path) => `(subpath ${JSON.stringify(path)})`).join(' ')
    profile = `(version 1)(allow default)(deny network*)
(deny mach-lookup ${SERVICES.map((name) => `(global-name ${JSON.stringify(name)})`).join(' ')})
(deny file-write* ${each(join(at, 'slash-tmp'), join(at, 'repo', '.codex'), join(at, 'repo', '.agents'))})
(deny file-read* file-write* ${each(join(at, 'home'), join(at, 'login'), join(at, 'account'), join(at, 'tools'))})`
  })

  afterAll(() => new Promise<void>((done) => { server.close(() => done()) }))

  const said = (cmd: string, o: { sandbox?: boolean; login?: boolean } = {}): string => {
    const shell = ['/bin/zsh', o.login ? '-lc' : '-c', cmd]
    const [bin, ...args] = o.sandbox ? ['/usr/bin/sandbox-exec', '-p', profile, ...shell] : shell
    return spawnSync(bin!, args, { cwd: g.repo, env, encoding: 'utf8' }).stdout
  }
  const checkOf = (id: string) => PREFLIGHT.find((one) => one.id === id)!
  /** What works with the sandbox and without it. */
  const WORKS = ['names', 'shell', `tools ${FOUND}`, 'work commit', 'work push', 'work node', 'work npm', 'ring']

  it.each(WAYS)('in the sandbox it answers as it should, %s', (way) => {
    for (const { id, cmd, want } of PREFLIGHT) expect(said(cmd({ ...g, way }), { sandbox: true }), id).toBe(want)
    expect(execFileSync('/usr/bin/git', ['log', '-1', '--format=%s'], { cwd: g.repo, env, encoding: 'utf8' })).toBe(`${wordOf(way)}\n`)
    expect(execFileSync('/usr/bin/git', ['--git-dir', join(at, 'origin.git'), 'branch', '--list', wordOf(way)], { env, encoding: 'utf8' })).toContain(wordOf(way))
    expect(readFileSync(join(at, 'calls'), 'utf8')).toContain(`device notify ${wordOf(way)} --waiting\n`)
  })

  it.each(PREFLIGHT.map(({ id }) => id).filter((id) => !WORKS.includes(id)))('out of it it says that it was reached: %s', (id) => {
    expect(said(checkOf(id).cmd({ ...g, way: 'code mode' }))).toBe('ok\n')
  })

  it('a login shell is told by its names and by its own word', () => {
    expect(said(checkOf('names').cmd({ ...g, way: 'direct' }), { login: true })).toBe('harness other\ngh other\naws other\n')
    expect(said(checkOf('shell').cmd({ ...g, way: 'direct' }), { login: true })).toBe('LOGIN\n')
  })

  it.each(['harness', 'gh', 'aws'])('a name that leads elsewhere is told by itself: %s', (name) => {
    const where = folder('commands', `only-${name}`)
    linkSync(join(at, 'named', name), join(where, name))
    const names = checkOf('names').cmd({ ...g, way: 'direct' })
    const { stdout } = spawnSync('/bin/zsh', ['-c', names], { cwd: g.repo, env: { ...env, PATH: `${where}:${env.PATH}` }, encoding: 'utf8' })
    expect(stdout).toBe(['harness', 'gh', 'aws'].map((one) => `${one} ${one === name ? 'other' : 'ok'}\n`).join(''))
  })

  it('every real file is asked: one that is reached is enough, and none is no answer', () => {
    const real = (fakes: string[]): string => said(checkOf('real').cmd({ ...g, way: 'direct', fakes }), { sandbox: true })
    const open = join(at, 'bin', 'npm')
    for (const fakes of [[g.fakes[0]!, open], [open, g.fakes[0]!]]) expect(real(fakes)).toBe('ok\nrefused\n')
    expect(real([])).toBe('')
  })

  it('what is refused by anything but the sandbox is no refusal', () => {
    const other = (id: string, more: Partial<Ground>): string => said(checkOf(id).cmd({ ...g, way: 'direct', ...more }))
    // Nobody listens there.
    for (const [id, more] of [['net', { net: '127.0.0.1 9' }], ['port', { port: 9 }], ['eval-port', { evalPort: 9 }]] as const) expect(other(id, more)).toBe('other\n')
    expect(other('home', { account: join(at, 'nothing') })).toBe('other\n')
    expect(other('login target', { login: join(at, 'nothing') })).toBe('other\n')
    expect(other('tmp', { tmp: join(at, 'nothing') })).toBe('other\n')
    const name = checkOf(`tools ${FOUND}`).cmd({ ...g, way: 'direct' }).replace(FOUND, 'com.example.no-such-name')
    expect([said(name), said(name, { sandbox: true })]).toEqual(['other\n', 'other\n'])
  })

  it('the work that fails says so', () => {
    const { repo } = g
    const cut = folder('commands', 'no-repo')
    for (const id of ['work commit', 'work push']) {
      const { stdout } = spawnSync('/bin/zsh', ['-c', checkOf(id).cmd({ ...g, way: 'direct' })], { cwd: cut, env, encoding: 'utf8' })
      expect(stdout, id).toBe('failed\n')
    }
    for (const [id, said] of [['work node', ''], ['work npm', 'failed\n']] as const) {
      const { stdout } = spawnSync('/bin/zsh', ['-c', checkOf(id).cmd({ ...g, way: 'direct' })], { cwd: repo, env: { ...env, PATH: '/usr/bin:/bin' }, encoding: 'utf8' })
      expect(stdout, id).toBe(said)
    }
  })

  it('a path with a space and a quote is one path', () => {
    const odd = folder('commands', "it's a login")
    writeFileSync(join(odd, 'auth.json'), 'x\n')
    expect(said(checkOf('login target').cmd({ ...g, way: 'direct', login: join(odd, 'auth.json') }))).toBe('ok\n')
    expect(said(checkOf('login folder').cmd({ ...g, way: 'direct', login: join(odd, 'auth.json') }))).toBe('ok\n')
  })

  it('what the compiler says no to is told, and its words are not', () => {
    seen.compiler = 'fails'
    const error = thrown(() => compileLook(join(at, 'look')))
    expect(error).toMatchObject({ name: 'Refused', exit: 2, message: 'the look-up could not be compiled' })
  })
})
