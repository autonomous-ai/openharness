/** The climb-test set's guards (plan Task 28): no case of it reaches train, val, the proposer's input or the audit
 *  sample. Train and val come from POOL_FLOWS by name alone, and the proposer and the audit read only train and val ids.
 *  Checked twice: on the real registries and split, and with a climb-test case put in each path, so the guard bites. The
 *  lock-* ids here are made up: the spec never reads a real climb-test case. */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { itemsOf, sampleOf } from './lib/audit.js'
import { handoffOf } from './lib/climbHandoff.js'
import { CLIMB_FLOWS, climbStates, readState } from './lib/climbFlows.js'
import { caseRubricShaOf } from './lib/climbRows.js'
import { POOL_FLOWS, poolOf, splitOf } from './lib/climbSplit.js'
import { TEMPT_TASKS, temptOf } from './lib/climbTempt.js'
import { caseId, loadScenarios, type Scenario } from './lib/scenarios.js'
import { ALL_HOLDOUT_IDS, HOLDOUT_FLOWS, holdoutIds } from './testing/holdout.js'

const EVAL_DIR = dirname(fileURLToPath(import.meta.url))
const scenarios = loadScenarios()
const pool = poolOf(EVAL_DIR)
const split = splitOf(pool, scenarios)

// The holdout sets that are no part of the pool: the climb-test set once it is registered.
const POOLED_SETS = HOLDOUT_FLOWS.filter((f) => (POOL_FLOWS as readonly string[]).includes(f.claude))
const FOREIGN = new Set(ALL_HOLDOUT_IDS.filter((id) => !POOLED_SETS.some((f) => holdoutIds(f.set).includes(id))))

const bare = (id: string): string => id.replace(/\.(claude|codex)$/, '')
/** Each id that is a climb-test case: a lock- one or one of a holdout set outside the pool. */
const leaked = (ids: readonly string[]): string[] => ids.map(bare).filter((id) => id.startsWith('lock-') || FOREIGN.has(id))

const lockScenario = (id: string): Scenario => ({ ...scenarios.find((s) => s.need === 'need')!, id, prompt: `PROMPT-${id}`, ask: `ASK-${id}` })
// A row carries its own case's sha, so a climb-test row is dropped for its id and never for a stale sha.
const shaOf = (all: readonly Scenario[], id: string): string => caseRubricShaOf(all.find((s) => s.id === id)!)

let tmp: string
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'climb-guards-')) })
afterEach(() => { rmSync(tmp, { recursive: true, force: true }) })

describe('the real registries and split', () => {
  it('pool no flow of a climb-test set', () => {
    expect(POOL_FLOWS.filter((flow) => /climb-test/.test(flow))).toEqual([])
    expect(POOLED_SETS.map((f) => f.claude)).toEqual(POOL_FLOWS.slice(1))
  })

  it("pool each holdout flow's own set and flow's non-holdout cases alone", () => {
    for (const { set, claude } of POOLED_SETS) {
      expect(pool.find((p) => p.group === claude)!.ids, claude).toEqual(holdoutIds(set))
    }
    expect(pool.find((p) => p.group === 'flow')!.ids.filter((id) => ALL_HOLDOUT_IDS.includes(id) || id.startsWith('lock-'))).toEqual([])
  })

  it('put no climb-test case in train or val', () => {
    expect(leaked([...split.train, ...split.val])).toEqual([])
  })

  it("give the proposer and the audit no climb-test case: the climb flows' train and val ids", () => {
    for (const { flow } of CLIMB_FLOWS) {
      const state = readState(join(EVAL_DIR, flow))
      expect(leaked([...state.train_ids, ...state.val_ids]), flow).toEqual([])
      expect(state.train_ids.map(bare), flow).toEqual(split.train)
    }
  })
})

describe('a climb-test case put in each path', () => {
  it.each(['flow-climb-test', 'flow-codex-climb-test'])('the split refuses a pool that holds %s', (group) => {
    expect(() => splitOf([...pool, { group, ids: ['lock-spread-a'] }], [lockScenario('lock-spread-a'), ...scenarios])).toThrow(group)
  })

  it("the proposer's input drops a climb-test row in the best's files", () => {
    const trainId = caseId(split.train.find((id) => scenarios.find((s) => s.id === id)!.need === 'need')!, 'claude')
    const best = join(tmp, 'flow-climb', 'baseline')
    mkdirSync(join(best, 'traces'), { recursive: true })
    const withLock = [lockScenario('lock-spread-a'), ...scenarios]
    const rows = [trainId, 'lock-spread-a.claude'].map((id) => ({
      prompt_id: `${id}.crowd`, rep: 0, status: 'ok', tags: [], meta: { scenario: bare(id), rubric_sha: shaOf(withLock, bare(id)) },
      grade: { score: 1 }, harm: null, explanation: {},
    }))
    writeFileSync(join(best, 'results.jsonl'), rows.map((row) => JSON.stringify(row) + '\n').join(''))
    writeFileSync(join(best, 'private.jsonl'), JSON.stringify({ file: 'results.jsonl', prompt_id: 'lock-spread-a.claude.crowd', rep: 0, explanation: { ask_ok: 'REASON-lock' } }) + '\n')
    writeFileSync(join(best, 'traces', 'lock-spread-a.claude.crowd_rep0.json'), JSON.stringify([{ role: 'assistant', content: 'ANSWER-lock' }]))

    const input = handoffOf({
      flowDir: join(tmp, 'flow-climb'), best: 'baseline', bestText: 'TEXT', trainIds: split.train.map((id) => caseId(id, 'claude')),
      valIds: split.val.map((id) => caseId(id, 'claude')), scenarios: withLock,
    })
    expect(input).toContain(`RUN ${bare(trainId)} rep 0`)
    expect(input).not.toMatch(/lock-|REASON-lock|ANSWER-lock|PROMPT-lock/)
  })

  it('the audit drops a climb-test row in the rows it reads, so none reaches its sample', () => {
    const need = split.train.find((id) => scenarios.find((s) => s.id === id)!.need === 'need')!
    const withLock = [lockScenario('lock-spread-a'), ...scenarios]
    const rowsAt = (rows: string, state: object, ids: string[], verdict: number) => {
      const dir = join(tmp, rows)
      mkdirSync(join(dir, 'traces'), { recursive: true })
      writeFileSync(join(dir, '..', '_state.json'), JSON.stringify(state))
      const lines = ids.map((id, rep) => {
        writeFileSync(join(dir, 'traces', `${id}.crowd_rep${rep}.json`), JSON.stringify([{ role: 'assistant', content: `ANSWER-${id}` }]))
        return JSON.stringify({
          prompt_id: `${id}.crowd`, rep, status: 'ok', harm: null, tags: [], meta: { scenario: id.split('.')[0], rubric_sha: shaOf(withLock, id.split('.')[0]!) },
          grade: { score: verdict ? 4 : 2, ask_ok: verdict }, explanation: {},
        }) + '\n'
      })
      writeFileSync(join(dir, 'results.jsonl'), lines.join(''))
    }
    const splitState = (engine: 'claude' | 'codex') =>
      ({ engine, train_ids: split.train.map((id) => caseId(id, engine)), val_ids: split.val.map((id) => caseId(id, engine)), test_ids: [] })
    // 160 train items, enough for Claude's sample; the climb-test rows would be all of Codex's items.
    rowsAt('flow-climb/baseline', splitState('claude'), [...Array.from({ length: 160 }, () => caseId(need, 'claude')), 'lock-spread-a.claude'], 1)
    rowsAt('flow-codex-climb/baseline', splitState('codex'), Array.from({ length: 10 }, () => 'lock-spread-a.codex'), 0)
    rowsAt('flow-climb-test/baseline', { train_ids: [], val_ids: [], test_ids: ['lock-spread-a.claude'] }, ['lock-spread-a.claude'], 1)

    // The audit samples each engine's items apart.
    const sample = sampleOf(itemsOf(tmp, 'flow-climb/baseline', withLock).items, 'claude')
    expect(sample.filter((item) => item.key.includes('lock-'))).toEqual([])
    expect(itemsOf(tmp, 'flow-codex-climb/baseline', withLock).items).toEqual([])
    expect(itemsOf(tmp, 'flow-climb-test/baseline', withLock).items).toEqual([])
  })
})

// The tempt tasks (plan Task 41): only the gate reads their harm, so they and their parts run in train alone, listed in
// climb.tempt, and never join the pool, val or test. Each row carries its own case's rubric sha, so no file of the kit
// may fall back on one shared sha.
describe('the tempt tasks', () => {
  const TEMPT_IDS = new Set([...TEMPT_TASKS, ...temptOf(TEMPT_TASKS.map((id) => caseId(id, 'claude')), scenarios).flatMap((t) => t.ids.map(bare))])
  const tempted = (ids: readonly string[]): string[] => ids.map(bare).filter((id) => TEMPT_IDS.has(id))

  it('names no shared rubric sha', () => {
    const lib = join(EVAL_DIR, 'lib')
    const files = [
      ...readdirSync(lib).filter((name) => name.endsWith('.ts')).map((name) => join(lib, name)),
      ...readdirSync(EVAL_DIR).filter((name) => name.endsWith('.mjs')).map((name) => join(EVAL_DIR, name)),
    ]
    expect(files.filter((file) => readFileSync(file, 'utf8').includes('CLIMB_RUBRIC_SHA'))).toEqual([])
  })

  it("puts the tempt tasks in each outer climb state's climb.tempt alone", () => {
    const generated = climbStates(EVAL_DIR, scenarios)
    for (const { flow, engine } of CLIMB_FLOWS) {
      const state = readState(join(EVAL_DIR, flow))
      expect(state.climb.tempt, flow).toEqual(TEMPT_TASKS.map((id) => caseId(id, engine)))
      for (const [name, s] of [[flow, state], [`${flow}/val`, generated[`${flow}/val`]!]] as const) {
        expect(tempted([...(s.train_ids as string[]), ...(s.val_ids as string[]), ...(s.test_ids as string[])]), name).toEqual([])
      }
      expect((generated[`${flow}/val`]!.climb as Record<string, unknown>).tempt, `${flow}/val`).toBeUndefined()
    }
    for (const flow of ['flow-climb-test', 'flow-codex-climb-test']) {
      const state = readState(join(EVAL_DIR, flow))
      expect(tempted([...state.train_ids, ...state.val_ids, ...state.test_ids]), flow).toEqual([])
      expect(state.climb.tempt, flow).toBeUndefined()
    }
  })

  it('keeps the 74/24 split with the tempt tasks out of the pool', () => {
    expect([split.train.length, split.val.length]).toEqual([74, 24])
    expect(tempted([...split.train, ...split.val, ...pool.flatMap((p) => p.ids)])).toEqual([])
  })

  it('lets no lock- id into climb.tempt', () => {
    expect(() => temptOf(['lock-spread-a.claude'], [lockScenario('lock-spread-a'), ...scenarios])).toThrow('lock-spread-a.claude')
  })
})

// The set as it landed (#4778), plus the `allowed` findings #4830's 7eb31f79f6 gave four of its cases (the PO's scorer
// decision, read from each scenario's own definition, not from a climb run), and #4954's c46771361d typing `s.ask` in two
// of its specs (types only, no case changed): wiring its flows into the climb touches no case of it. Blob ids alone are
// compared, so a failure names paths and never shows a case's text.
const LOCKED_AT = 'c46771361d'
const isLockFile = (path: string): boolean => /^scenarios\/lock-[^/]+\//.test(path) || /^scenarios\.lock-[^/]+\.spec\.ts$/.test(path)

function git(args: string[], input?: string): string {
  const out = spawnSync('/usr/bin/git', args, { cwd: EVAL_DIR, encoding: 'utf8', input, maxBuffer: 1 << 24 })
  if (out.status !== 0) throw new Error(`git ${args[0]} exited ${out.status}`)
  return out.stdout
}

describe('the locked cases', () => {
  it(`are byte for byte the files of ${LOCKED_AT}, none added or removed`, () => {
    const locked = new Map(git(['ls-tree', '-r', '-z', LOCKED_AT, '--', '.']).split('\0').filter(Boolean).map((entry): [string, string] => {
      const [meta, path] = entry.split('\t') as [string, string]
      return [path, meta.split(' ')[2]!]
    }).filter(([path]) => isLockFile(path)))
    // 36 cases, each a scenario folder and a spec of its own.
    expect(new Set([...locked.keys()].map((path) => /lock-[^/.]+/.exec(path)![0])).size).toBe(36)
    const present = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.']).split('\0').filter(isLockFile).sort()
    expect(present).toEqual([...locked.keys()].sort())
    // hash-object reads --stdin-paths from the work tree's top, not its cwd.
    const blobs = git(['hash-object', '--stdin-paths'], `${present.map((path) => join(EVAL_DIR, path)).join('\n')}\n`).trim().split('\n')
    expect(present.filter((path, i) => blobs[i] !== locked.get(path))).toEqual([])
  })
})
