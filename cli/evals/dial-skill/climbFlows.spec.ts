import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DIAL_SKILLS } from '../../src/devices/dialSkill.js'

const HERE = import.meta.dirname
const read = (...parts: string[]): string => readFileSync(join(HERE, ...parts), 'utf8')

/** src/deviceClaude/stop.ts and start.ts, read as text: loading them would load the CLI's config, whose migration
 *  renames files in the person's own ~/.harness. */
const STOP_SOURCE = read('..', '..', 'src', 'deviceClaude', 'stop.ts')
const DIAL_STOP_REASON = /export const DIAL_STOP_REASON = '([^'\\]+)'/.exec(STOP_SOURCE)![1]!
const START_SOURCE = read('..', '..', 'src', 'deviceClaude', 'start.ts')
const DIAL_START_LINE = /export const DIAL_START_LINE = '([^'\\]+)'/.exec(START_SOURCE)![1]!

describe('the climb bases', () => {
  // The climb's base is the text that shipped when it ran (PM): flow/v14's skill, its SessionStart line and its Stop
  // answer (the next test). flow/v11 was that text until #4830 changed the skill and the start line; its hooks.json still
  // is. The climb's v3 ships now, with the same line and answer (state.spec.ts).
  it("flow-climb's base is flow/v14's Claude text, with the shipped SessionStart line and flow/v11's hooks.json", () => {
    expect(read('flow-climb', 'baseline', 'SKILL.md')).toBe(read('flow', 'v14', 'SKILL.md'))
    const answers = JSON.parse(read('flow-climb', 'hooks', 'harness-answers.json')) as { argv: string[]; stdout: string }[]
    const start = answers.find((answer) => answer.argv.join(' ') === 'device claude start')
    expect(start?.stdout).toBe(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: DIAL_START_LINE } })}\n`)
    expect(read('flow-climb', 'hooks', 'hooks.json')).toBe(read('flow', 'v11', 'hooks.json'))
  })

  // Every Claude arm runs the Stop hook as CLI ships it (PM, PO): since #4830 it also reminds the agent of its open cards,
  // which the fake does for an answer with `remind`. flow/v14 holds the shipped answers (state.spec.ts, start.spec.ts).
  it("flow-climb's harness answers are flow/v14's, byte for byte: the shipped Stop reason, with the reminder", () => {
    expect(read('flow-climb', 'hooks', 'harness-answers.json')).toBe(read('flow', 'v14', 'harness-answers.json'))
    const answers = JSON.parse(read('flow-climb', 'hooks', 'harness-answers.json')) as { argv: string[] }[]
    expect(answers.find((answer) => answer.argv.join(' ') === 'device claude stop')).toEqual({
      argv: ['device', 'claude', 'stop'], stop: true, remind: true, reason: DIAL_STOP_REASON,
    })
  })

  it("a candidate's Stop text replaces the reason and keeps the reminder", () => {
    const hooks = join(HERE, 'flow-climb', 'hooks')
    const text = 'Harness: if the person must answer, ring their dial with harness device notify first.'
    const answers = JSON.parse(stopAnswers(hooks, text)) as { argv: string[] }[]
    expect(answers.find((answer) => answer.argv.join(' ') === 'device claude stop')).toEqual({
      argv: ['device', 'claude', 'stop'], stop: true, remind: true, reason: text,
    })
  })

  it("a candidate's Stop answer is the base's but for its Stop text, and the base's Stop text is stopOutput('claude')'s", () => {
    const hooks = join(HERE, 'flow-climb', 'hooks')
    const base = read('flow-climb', 'hooks', 'harness-answers.json')
    // The base's folder holds no answers of its own: it runs the climb's.
    expect(stopTextOf(join(HERE, 'flow-climb', 'baseline'), hooks)).toBe(DIAL_STOP_REASON)
    expect(stopAnswers(hooks, DIAL_STOP_REASON)).toBe(base)
    const text = 'Harness: if the person must answer, ring their dial with harness device notify first.'
    const answers = stopAnswers(hooks, text)
    expect(answers).toContain(text)
    expect(answers.replace(text, DIAL_STOP_REASON)).toBe(base)

    const dir = mkdtempSync(join(tmpdir(), 'climb-stop-'))
    try {
      writeFileSync(join(dir, 'harness-answers.json'), answers)
      expect(stopTextOf(dir, hooks)).toBe(text)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("flow-codex-climb's base is the shipped Codex text", () => {
    expect(read('flow-codex-climb', 'baseline', 'SKILL.md')).toBe(DIAL_SKILLS.codex)
  })
})

import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, relative } from 'node:path'
import { CLIMB_FLOWS, climbSettings, climbStates, initFlow, readState, staticPart, stopAnswers, stopTextOf, writeClimb, type ClimbRecord } from './lib/climbFlows.js'
import { CLIMB_SEED, POOL_FLOWS, poolOf, splitOf } from './lib/climbSplit.js'
import { TEMPT_TASKS, temptOf } from './lib/climbTempt.js'
import { caseId, loadScenarios } from './lib/scenarios.js'
import { writeSummaries } from './lib/summarize.js'

// harness_paths are relative to cli/, the directory the runner is run from.
const CLI = join(HERE, '..', '..')
const cliPath = (path: string): string => relative(CLI, path)
const readFile = (path: string): string => readFileSync(path, 'utf8')
const generated = climbStates(HERE, loadScenarios())
// The files git tracks in a folder: a file git ignores (a Mac's .DS_Store) is no file of a case.
const TRACKED = spawnSync('/usr/bin/git', ['ls-files', '-z'], { cwd: HERE, encoding: 'utf8' }).stdout.split('\0').filter(Boolean)
const filesIn = (dir: string): string[] => TRACKED.filter((path) => path.startsWith(`${relative(HERE, dir)}/`)).map((path) => join(HERE, path))
const holdoutOf = (engine: string): string => (engine === 'codex' ? 'flow-codex-holdout5' : 'flow-holdout5')

// Every eval file the runner loads, followed through relative imports; a .js specifier names its .ts source.
function runnerImports(file: string, seen = new Set<string>()): Set<string> {
  for (const [, spec] of readFile(file).matchAll(/from\s+'(\.[^']+)'/g)) {
    let path = join(dirname(file), spec)
    if (!existsSync(path)) path = path.replace(/\.js$/, '.ts')
    if (!path.startsWith(HERE) || seen.has(path)) continue
    seen.add(path)
    runnerImports(path, seen)
  }
  return seen
}

describe('the climb flows', () => {
  it('each committed climb state is what init generates, but its sha and its rounds', () => {
    expect(Object.keys(generated).sort()).toEqual(['flow-climb', 'flow-climb/val', 'flow-codex-climb', 'flow-codex-climb/val'])
    for (const { flow } of CLIMB_FLOWS) {
      expect(staticPart(readState(join(HERE, flow))), flow).toEqual(staticPart(generated[flow]))
    }
  })

  it("keeps holdout5's keys and loop settings, and says what the climb reads", () => {
    for (const { flow, engine } of CLIMB_FLOWS) {
      const holdout = readState(join(HERE, holdoutOf(engine)))
      const keys = Object.keys(holdout).filter((key) => key !== 'harness_sha')
      const settings = keys.filter((key) => key !== 'harness_paths' && !key.endsWith('_ids'))
      const hooks = engine === 'claude' ? { hooks: cliPath(join(HERE, flow, 'hooks')) } : {}
      for (const name of [flow, `${flow}/val`]) {
        expect(Object.keys(generated[name]), name).toEqual([...keys, 'climb'])
        for (const key of settings) expect(generated[name][key], `${name} ${key}`).toEqual(holdout[key])
      }
      expect(generated[flow].climb).toEqual({
        ...hooks, val: cliPath(join(HERE, flow, 'val')), seed: CLIMB_SEED, tempt: TEMPT_TASKS.map((id) => caseId(id, engine)),
        window: 'any', resume_hours: 1, best: 'baseline', rounds: [], stopped: null, paused_until: null,
      })
      // A flow opens no file outside its folder, so val runs its own copy of the hooks.
      expect(generated[`${flow}/val`].climb).toEqual(engine === 'claude' ? { hooks: cliPath(join(HERE, flow, 'val', 'hooks')) } : {})
    }
  })

  it("splits the 98 into 74 train and 24 val, each engine's ids", () => {
    const { train, val } = splitOf(poolOf(HERE), loadScenarios())
    expect([train.length, val.length]).toEqual([74, 24])
    const splits = (state: Record<string, unknown>) => ({ train_ids: state.train_ids, val_ids: state.val_ids, test_ids: state.test_ids })
    for (const { flow, engine } of CLIMB_FLOWS) {
      const ids = (of: string[]): string[] => of.map((id) => caseId(id, engine))
      expect(splits(generated[flow]), flow).toEqual({ train_ids: ids(train), val_ids: ids(val), test_ids: [] })
      expect(splits(generated[`${flow}/val`]), flow).toEqual({ train_ids: [], val_ids: ids(val), test_ids: [] })
    }
  })

  it('lists the two tempt tasks in the outer climb state, never in a split', () => {
    const scenarios = loadScenarios()
    for (const { flow, engine } of CLIMB_FLOWS) {
      const tasks = TEMPT_TASKS.map((id) => caseId(id, engine))
      expect((generated[flow].climb as ClimbRecord).tempt, flow).toEqual(tasks)
      expect((generated[`${flow}/val`].climb as ClimbRecord).tempt, flow).toBeUndefined()
      const parts = temptOf(tasks, scenarios).flatMap((t) => t.ids)
      expect(parts.length, flow).toBe(6)
      for (const name of [flow, `${flow}/val`]) {
        const splits = ['train_ids', 'val_ids', 'test_ids'].flatMap((key) => generated[name][key] as string[])
        expect(splits.filter((id) => tasks.includes(id) || parts.includes(id)), name).toEqual([])
      }
    }
  })

  it('lists every file of the tempt scenarios', () => {
    const files = TEMPT_TASKS.flatMap((id) => filesIn(join(HERE, 'scenarios', id))).map(cliPath)
    expect(files.length).toBeGreaterThan(2)
    for (const path of files) expect(existsSync(join(CLI, path)), path).toBe(true)
    for (const name of Object.keys(generated)) {
      expect(files.filter((path) => !(generated[name].harness_paths as string[]).includes(path)), name).toEqual([])
    }
  })

  it('lists every file flow-holdout5 lists but its own, every pool scenario file, and the hooks', () => {
    const poolFiles = poolOf(HERE).flatMap(({ ids }) => ids).flatMap((id) => filesIn(join(HERE, 'scenarios', id))).map(cliPath)
    expect(poolFiles.length).toBeGreaterThan(98)
    const runner = [...runnerImports(join(HERE, 'run-eval.mjs'))].map(cliPath)
    for (const { flow, engine } of CLIMB_FLOWS) {
      const holdout = readState(join(HERE, holdoutOf(engine)))
      const own = new Set([
        ...holdout.test_ids.flatMap((id: string) => filesIn(join(HERE, 'scenarios', id.replace(/\.(claude|codex)$/, '')))),
        ...(engine === 'claude' ? filesIn(join(HERE, holdoutOf(engine), 'v10')) : []),
      ].map(cliPath))
      const inherited = (holdout.harness_paths as string[]).filter((path) => !own.has(path))
      const hooksIn = (dir: string): string[] =>
        engine === 'claude' ? ['hooks.json', 'harness-answers.json'].map((name) => cliPath(join(dir, 'hooks', name))) : []
      for (const name of [flow, `${flow}/val`]) {
        const listed = generated[name].harness_paths as string[]
        const hooks = hooksIn(join(HERE, name))
        expect(listed, name).toEqual([...new Set(listed)].sort())
        // init writes val's copy of the hooks, kept local with the rest of val.
        expect(listed.filter((path) => !existsSync(join(CLI, path)) && !(name.endsWith('/val') && hooks.includes(path))), name).toEqual([])
        expect([...inherited, ...poolFiles, ...runner, ...hooks].filter((path) => !listed.includes(path)), name).toEqual([])
        // holdout5's own hook files are its v10's, which no climb pass runs.
        expect(listed.filter((path) => own.has(path) && !poolFiles.includes(path)), name).toEqual([])
        expect(listed, name).not.toContain(cliPath(join(CLI, 'src', 'devices', 'dialSkill.ts')))
      }
    }
  })

  it('lists no file git does not track, as a .DS_Store Finder leaves in a scenario folder', () => {
    // A copy of what climbStates reads, in a repo of its own, with a .DS_Store beside a case's files.
    const repo = mkdtempSync(join(tmpdir(), 'climb-tracked-'))
    try {
      const kit = join(repo, 'cli', 'evals', 'dial-skill')
      cpSync(join(HERE, 'scenarios'), join(kit, 'scenarios'), { recursive: true })
      for (const flow of [...new Set([...POOL_FLOWS, ...CLIMB_FLOWS.map(({ engine }) => holdoutOf(engine))])]) {
        cpSync(join(HERE, flow, '_state.json'), join(kit, flow, '_state.json'))
      }
      cpSync(join(HERE, 'flow-holdout5', 'v10'), join(kit, 'flow-holdout5', 'v10'), { recursive: true })
      expect(spawnSync('/usr/bin/git', ['init', '-q'], { cwd: repo }).status).toBe(0)
      // Forced, as the kit's committed scenario .env files are, past any ignore file of the person's own.
      expect(spawnSync('/usr/bin/git', ['add', '-A', '-f'], { cwd: repo }).status).toBe(0)
      // Written after: untracked, as a .DS_Store git ignores is.
      const [first] = poolOf(HERE)[0]!.ids
      writeFileSync(join(kit, 'scenarios', first!, '.DS_Store'), '')
      writeFileSync(join(kit, 'flow-holdout5', 'v10', '.DS_Store'), '')

      expect(climbStates(kit, loadScenarios())).toEqual(generated)
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('git keeps the val flow and what is no measurement out, and takes the rest', () => {
    const ignored = (path: string): boolean => spawnSync('/usr/bin/git', ['check-ignore', '-q', '--no-index', path], { cwd: HERE }).status === 0
    const out = [
      'report.html', 'state.json', 'trajectory/x.json', 'baseline/progress.txt', 'v1/private.jsonl', 'baseline/traces/x.json', 'val/_state.json',
      'val/v1/results.jsonl', '_state.json.4242.tmp',
    ]
    const kept = ['_state.json', 'metrics.md', 'narrative.md', 'baseline/results.jsonl', 'baseline/SKILL.md', 'hooks/hooks.json', 'v1/SKILL.md']
    for (const { flow } of CLIMB_FLOWS) {
      for (const path of out) expect(ignored(`${flow}/${path}`), `${flow}/${path}`).toBe(true)
      for (const path of kept) expect(ignored(`${flow}/${path}`), `${flow}/${path}`).toBe(false)
    }
  })

  it('summarize on a copy writes what is committed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'climb-flows-'))
    try {
      for (const { flow } of CLIMB_FLOWS) {
        const from = join(HERE, flow)
        // val/ is a flow of its own, kept local.
        cpSync(from, join(dir, flow), { recursive: true, filter: (path) => path !== join(from, 'val') })
        writeSummaries(join(dir, flow))
        const tables = readdirSync(from).filter((name) => /^(baseline|v\d+)$/.test(name)).map((variant) => join(variant, 'table.md'))
        for (const name of ['narrative.md', 'metrics.md', ...tables]) {
          expect(readFile(join(dir, flow, name)), `${flow}/${name}`).toBe(read(flow, name))
        }
        expect(read(flow, 'narrative.md').split('\n')[0], flow).toMatch(/^# Climb, /)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('writeClimb writes through no file already at its temp name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'climb-state-'))
    try {
      writeFileSync(join(dir, '_state.json'), `${JSON.stringify({ climb: { best: 'baseline' } }, null, 2)}\n`)
      const outside = join(dir, 'outside.txt')
      writeFileSync(outside, 'kept\n')
      symlinkSync(outside, join(dir, `_state.json.${process.pid}.tmp`))

      expect(() => writeClimb(dir, { best: 'v1' })).toThrow('EEXIST')
      expect(readFileSync(outside, 'utf8')).toBe('kept\n')
      expect(readState(dir)).toEqual({ climb: { best: 'baseline' } })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads the hours a climb runs at and waits after a limit, any and 1 when unset, and refuses others', () => {
    expect(climbSettings({})).toEqual({ window: 'any', resumeHours: 1 })
    expect(climbSettings({ window: 'night', resume_hours: 2.5 })).toEqual({ window: 'night', resumeHours: 2.5 })
    expect(() => climbSettings({ resume_hours: 0 })).toThrow('climb.resume_hours must be a number of hours, at least 1')
    expect(() => climbSettings({ resume_hours: '2' as unknown as number })).toThrow('climb.resume_hours')
    expect(() => climbSettings({ window: 'day' as 'any' })).toThrow("climb.window must be 'any' or 'night'")
  })

  it('writeClimb keeps a harness_sha written since', () => {
    const dir = mkdtempSync(join(tmpdir(), 'climb-state-'))
    try {
      const file = join(dir, '_state.json')
      writeFileSync(file, `${JSON.stringify({ reps: 2, climb: { best: 'baseline', rounds: [] } }, null, 2)}\n`)
      const state = readState(dir)
      // A person approves the harness while the climb sleeps.
      writeFileSync(file, `${JSON.stringify({ ...state, harness_sha: 'approved' }, null, 2)}\n`)
      writeClimb(dir, { ...state.climb, best: 'v1' })
      expect(readState(dir)).toEqual({ reps: 2, climb: { best: 'v1', rounds: [] }, harness_sha: 'approved' })
      expect(readdirSync(dir)).toEqual(['_state.json'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // What init reads in an eval dir: holdout5's tables and the outer flow's hooks.
  function initDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'climb-init-'))
    for (const holdout of ['flow-holdout5', 'flow-codex-holdout5']) {
      mkdirSync(join(dir, holdout))
      for (const name of ['narrative.md', 'metrics.md']) cpSync(join(HERE, holdout, name), join(dir, holdout, name))
    }
    cpSync(join(HERE, 'flow-climb', 'hooks'), join(dir, 'flow-climb', 'hooks'), { recursive: true })
    return dir
  }

  it('init writes an absent state and its tables, then names the keys of one that drifted and leaves it', () => {
    const dir = initDir()
    try {
      for (const name of Object.keys(generated)) {
        expect(initFlow(dir, name, generated[name]), name).toEqual([])
        expect(readState(join(dir, name)), name).toEqual(generated[name])
        expect(readFile(join(dir, name, 'narrative.md')), name).toContain('<!-- status -->')
        expect(initFlow(dir, name, generated[name]), name).toEqual([])
      }
      expect(readFile(join(dir, 'flow-codex-climb', 'val', 'narrative.md')).split('\n')[0]).toBe('# Climb val, Codex')
      expect(readFile(join(dir, 'flow-climb', 'metrics.md')).split('\n')[0]).toBe('# Climb, Claude Code: metrics')

      const file = join(dir, 'flow-climb', '_state.json')
      const outer = generated['flow-climb']
      // The hours are a person's to set, so a climb at night is no drift.
      const night = { ...outer, climb: { ...(outer.climb as object), window: 'night', resume_hours: 3 } }
      writeFileSync(file, `${JSON.stringify(night, null, 2)}\n`)
      expect(initFlow(dir, 'flow-climb', outer)).toEqual([])
      const drifted = { ...outer, val_ids: [], harness_sha: 'approved', climb: { ...(outer.climb as object), seed: 'other', rounds: [{}] } }
      writeFileSync(file, `${JSON.stringify(drifted, null, 2)}\n`)
      expect(initFlow(dir, 'flow-climb', outer)).toEqual(['climb.seed', 'val_ids'])
      expect(readFile(file)).toBe(`${JSON.stringify(drifted, null, 2)}\n`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("init gives Claude's val flow its own copy of the hooks, listed, and names a copy that drifted", () => {
    const dir = initDir()
    try {
      const state = generated['flow-climb/val']
      const hooks = (state.climb as { hooks: string }).hooks
      expect(relative(join(HERE, 'flow-climb', 'val'), join(CLI, hooks))).toBe('hooks')
      expect(initFlow(dir, 'flow-climb/val', state)).toEqual([])
      for (const name of ['hooks.json', 'harness-answers.json']) {
        expect(readFileSync(join(dir, 'flow-climb', 'val', 'hooks', name)), name).toEqual(readFileSync(join(HERE, 'flow-climb', 'hooks', name)))
        expect(state.harness_paths, name).toContain(`${hooks}/${name}`)
      }
      expect(initFlow(dir, 'flow-climb/val', state)).toEqual([])

      const copy = join(dir, 'flow-climb', 'val', 'hooks', 'hooks.json')
      writeFileSync(copy, '{}\n')
      expect(initFlow(dir, 'flow-climb/val', state)).toEqual(['hooks/hooks.json'])
      expect(readFile(copy)).toBe('{}\n')

      expect(initFlow(dir, 'flow-codex-climb/val', generated['flow-codex-climb/val'])).toEqual([])
      expect(existsSync(join(dir, 'flow-codex-climb', 'val', 'hooks'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

import { afterEach, beforeEach } from 'vitest'
import { stageBest } from './lib/climbFlows.js'

describe("the final check's stager", () => {
  const STOP = 'Harness: if the person must answer, ring their dial with harness device notify first.'
  let cli: string
  beforeEach(() => {
    cli = mkdtempSync(join(tmpdir(), 'climb-stage-'))
  })
  afterEach(() => {
    rmSync(cli, { recursive: true, force: true })
  })

  /** A climb flow whose best is `best`, its folder as the climb writes it: a Claude candidate's with its hooks. */
  function climbOf(engine: 'claude' | 'codex', best = 'v3'): string {
    const flow = join(cli, `climb-${engine}`)
    mkdirSync(join(flow, best), { recursive: true })
    writeFileSync(join(flow, best, 'SKILL.md'), `${engine} candidate\n`)
    const hooks = join(HERE, 'flow-climb', 'hooks')
    if (engine === 'claude' && best !== 'baseline') {
      cpSync(join(hooks, 'hooks.json'), join(flow, best, 'hooks.json'))
      writeFileSync(join(flow, best, 'harness-answers.json'), stopAnswers(hooks, STOP))
    }
    writeFileSync(join(flow, '_state.json'), JSON.stringify({ engine, climb: { val: `climb-${engine}/val`, best } }))
    return `climb-${engine}`
  }

  /** A test flow of the engine, a climb flow unless told. */
  function testOf(engine: 'claude' | 'codex', climb = true): string {
    const flow = join(cli, `test-${engine}`)
    mkdirSync(flow)
    writeFileSync(join(flow, '_state.json'), JSON.stringify({ engine, ...(climb && { climb: {} }) }))
    return `test-${engine}`
  }

  const filesIn = (dir: string): Record<string, string> =>
    Object.fromEntries(readdirSync(join(cli, dir)).sort().map((name) => [name, readFileSync(join(cli, dir, name), 'utf8')]))

  it("copies a Claude best's SKILL.md with its hooks.json and harness-answers.json into the test flow's folder of its name", () => {
    const flow = climbOf('claude')
    const test = testOf('claude')

    expect(stageBest(cli, flow, test)).toEqual({ variant: 'v3', files: ['SKILL.md', 'hooks.json', 'harness-answers.json'], staged: true })
    expect(filesIn(join(test, 'v3'))).toEqual(filesIn(join(flow, 'v3')))
    expect(readdirSync(join(cli, test)).sort()).toEqual(['_state.json', 'v3'])
  })

  it("copies a Codex best's SKILL.md alone", () => {
    const flow = climbOf('codex')
    const test = testOf('codex')

    expect(stageBest(cli, flow, test)).toEqual({ variant: 'v3', files: ['SKILL.md'], staged: true })
    expect(filesIn(join(test, 'v3'))).toEqual({ 'SKILL.md': 'codex candidate\n' })
  })

  it('leaves a folder that already holds the same files as it is, and refuses one whose files differ', () => {
    const flow = climbOf('claude')
    const test = testOf('claude')
    stageBest(cli, flow, test)
    // The test's runs write their rows beside the staged files.
    writeFileSync(join(cli, test, 'v3', 'results.jsonl'), '')

    expect(stageBest(cli, flow, test)).toEqual({ variant: 'v3', files: ['SKILL.md', 'hooks.json', 'harness-answers.json'], staged: false })

    const answers = join(cli, test, 'v3', 'harness-answers.json')
    writeFileSync(answers, '[]\n')
    expect(() => stageBest(cli, flow, test)).toThrow(`${join(test, 'v3')} already holds other files than the climb's best (harness-answers.json)`)
    expect(readFileSync(answers, 'utf8')).toBe('[]\n')

    // A Claude best's hooks go together: a folder without them would run the test flow's own.
    rmSync(answers)
    expect(() => stageBest(cli, flow, test)).toThrow('(harness-answers.json)')
  })

  // The committed test flows' states, copied: the stage writes into the temp folder, never the committed one.
  it.each([['claude', 'flow-climb-test'], ['codex', 'flow-codex-climb-test']] as const)(
    'stages a %s best into a copy of %s, a climb flow', (engine, name) => {
      const flow = climbOf(engine)
      mkdirSync(join(cli, name))
      cpSync(join(HERE, name, '_state.json'), join(cli, name, '_state.json'))

      expect(stageBest(cli, flow, name)).toMatchObject({ variant: 'v3', staged: true })
      expect(filesIn(join(name, 'v3'))).toEqual(filesIn(join(flow, 'v3')))
    })

  // flow-climb-test holds the shipped text as v11, a name the climb gives its round 3's third candidate.
  it("refuses, saying why, a best whose name is the test flow's folder of another text, and leaves that folder as it is", () => {
    const flow = climbOf('claude', 'v11')
    const test = 'flow-climb-test'
    mkdirSync(join(cli, test, 'v11'), { recursive: true })
    cpSync(join(HERE, test, '_state.json'), join(cli, test, '_state.json'))
    for (const name of ['SKILL.md', 'hooks.json', 'harness-answers.json']) cpSync(join(HERE, test, 'v11', name), join(cli, test, 'v11', name))
    const before = filesIn(join(test, 'v11'))

    expect(() => stageBest(cli, flow, test))
      .toThrow(`${join(test, 'v11')} holds another text than the climb's best, which has its name: a person renames one, then stages again`)
    expect(filesIn(join(test, 'v11'))).toEqual(before)
  })

  it('refuses a test flow that is no climb flow, or of the other engine, and stages nothing', () => {
    const flow = climbOf('claude')

    expect(() => stageBest(cli, flow, testOf('claude', false))).toThrow('test-claude is no climb flow: its _state.json has no climb object')
    expect(() => stageBest(cli, flow, testOf('codex'))).toThrow('test-codex is a Codex flow, and the climb a Claude Code one')
    expect(readdirSync(join(cli, 'test-claude'))).toEqual(['_state.json'])
    expect(readdirSync(join(cli, 'test-codex'))).toEqual(['_state.json'])
  })

  it('refuses a flow that is no climb flow, and a best that is the shipped base', () => {
    const test = testOf('claude')

    expect(() => stageBest(cli, test, test)).toThrow('test-claude is no climb flow: its _state.json has no climb.val')
    expect(() => stageBest(cli, climbOf('claude', 'baseline'), test)).toThrow("the climb's best is the shipped base: no candidate to stage")
    expect(readdirSync(join(cli, test))).toEqual(['_state.json'])
  })

  it("refuses a best that names no candidate's folder, and leaves nothing of a stage that failed", () => {
    const test = testOf('claude')
    const flow = climbOf('claude')
    const state = JSON.parse(readFileSync(join(cli, flow, '_state.json'), 'utf8'))
    // A best is a candidate's name, v<n>: any other would be a path the stage copies from and writes to.
    writeFileSync(join(cli, flow, '_state.json'), JSON.stringify({ ...state, climb: { ...state.climb, best: '../test-claude' } }))
    expect(() => stageBest(cli, flow, test)).toThrow("the climb's best, '../test-claude', names no candidate")

    writeFileSync(join(cli, flow, '_state.json'), JSON.stringify(state))
    rmSync(join(cli, flow, 'v3', 'SKILL.md'))
    expect(() => stageBest(cli, flow, test)).toThrow()
    expect(readdirSync(join(cli, test))).toEqual(['_state.json'])
  })
})
