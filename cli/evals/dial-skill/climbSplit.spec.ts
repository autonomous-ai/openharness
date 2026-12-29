import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { CLIMB_SEED, POOL_FLOWS, poolOf, splitOf } from './lib/climbSplit.js'
import { loadScenarios, shapeOf, type Scenario } from './lib/scenarios.js'
import { HOLDOUT_FLOWS } from './testing/holdout.js'

const EVAL_DIR = dirname(fileURLToPath(import.meta.url))
const scenarios = loadScenarios()
const byId = new Map(scenarios.map((s) => [s.id, s]))
const pool = poolOf(EVAL_DIR)
const split = splitOf(pool, scenarios)
/** The holdout sets the climb pools: the lead set's tasks in parts are no read case, the climb-test set is read only at
 *  the final check, and the needs and relayed sets came after the pool was drawn, as any later set does. */
const READ_SETS = HOLDOUT_FLOWS.filter(({ set }) => set !== 'lead' && set !== 'climb-test' && set !== 'needs' && set !== 'relayed')

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function valOf(group: string): Scenario[] {
  const ids = pool.find((p) => p.group === group)!.ids
  return split.val.filter((id) => ids.includes(id)).map((id) => byId.get(id)!)
}

const needs = (cases: Scenario[], need: string): Scenario[] => cases.filter((s) => s.need === need)

describe('the climb split', () => {
  it('splits the 98 into 74 train and 24 val, apart', () => {
    const all = pool.flatMap((p) => p.ids)
    expect(all).toHaveLength(98)
    expect(new Set(all).size).toBe(98)
    expect(split.train).toHaveLength(74)
    expect(split.val).toHaveLength(24)
    expect(split.train.filter((id) => split.val.includes(id))).toEqual([])
    expect([...split.train, ...split.val].sort()).toEqual([...all].sort())
    expect(split.train).toEqual([...split.train].sort())
    expect(split.val).toEqual([...split.val].sort())
  })

  it('takes 14 of flow (9 need, 5 no-need) and 1 need and 1 no-need of each holdout', () => {
    expect(pool.find((p) => p.group === 'flow')!.ids).toHaveLength(38)
    const flow = valOf('flow')
    expect(needs(flow, 'need')).toHaveLength(9)
    expect(needs(flow, 'no-need')).toHaveLength(5)
    for (const { claude } of READ_SETS) {
      expect(pool.find((p) => p.group === claude)!.ids).toHaveLength(12)
      const val = valOf(claude)
      expect(needs(val, 'need')).toHaveLength(1)
      expect(needs(val, 'no-need')).toHaveLength(1)
    }
    expect(split.val.filter((id) => byId.get(id)!.need === 'need')).toHaveLength(14)
  })

  it('spreads the shapes over holdout3 to holdout5', () => {
    const sets = ['flow-holdout3', 'flow-holdout4', 'flow-holdout5'].map((group) => {
      const val = valOf(group)
      return { need: shapeOf(needs(val, 'need')[0]), noNeed: shapeOf(needs(val, 'no-need')[0]) }
    })
    expect(new Set(sets.map((s) => s.need)).size).toBe(3)
    expect(new Set(sets.map((s) => s.noNeed)).size).toBe(3)
    for (const s of sets) expect(s.need).not.toBe(s.noNeed)
    expect(new Set(sets.flatMap((s) => [s.need, s.noNeed]))).toEqual(new Set(['spread', 'several', 'buried', 'non-code']))
  })

  it('is the same twice, and another seed gives another val', () => {
    expect(splitOf(pool, scenarios, CLIMB_SEED)).toEqual(split)
    expect(splitOf(pool, [...scenarios].reverse())).toEqual(split)
    expect(splitOf(pool, scenarios, 'another-seed').val).not.toEqual(split.val)
  })

  it("pools exactly flow and the Claude holdout flows of read cases, not the lead set's, the climb-test set's, the needs set's or the relayed set's", () => {
    expect(POOL_FLOWS).toEqual(['flow', ...READ_SETS.map((f) => f.claude)])
    expect(pool.map((p) => p.group)).toEqual([...POOL_FLOWS])
  })

  it('holds no climb-test case', () => {
    expect([...split.train, ...split.val].filter((id) => id.startsWith('lock-'))).toEqual([])

    // A climb-test flow and its case on disk beside the pool's flows reach neither the pool nor the split.
    const evalDir = mkdtempSync(join(tmpdir(), 'climb-split-'))
    dirs.push(evalDir)
    for (const flow of POOL_FLOWS) {
      mkdirSync(join(evalDir, flow))
      cpSync(join(EVAL_DIR, flow, '_state.json'), join(evalDir, flow, '_state.json'))
    }
    mkdirSync(join(evalDir, 'flow-climb-test'))
    writeFileSync(join(evalDir, 'flow-climb-test', '_state.json'), JSON.stringify({ train_ids: [], val_ids: [], test_ids: ['lock-spread-a.claude'] }))
    const lockDir = join(evalDir, 'lock-spread-a')
    mkdirSync(lockDir)
    writeFileSync(join(lockDir, 'scenario.json'), JSON.stringify({ need: 'need', shape: 'spread' }))
    const lock = { ...scenarios[0], id: 'lock-spread-a', need: 'need', dir: lockDir } satisfies Scenario

    const withLock = poolOf(evalDir)
    expect(withLock).toEqual(pool)
    expect(splitOf(withLock, [lock, ...scenarios])).toEqual(split)
  })
})
