import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { rngOf, shuffled } from './climbStats.js'
import { shapeOf, type Scenario, type Shape } from './scenarios.js'

export const CLIMB_SEED = 'dial-skill-climb-2026-12-07'

// The 98 cases already read. Named one by one, so a climb-test flow or any later flow never joins the pool.
export const POOL_FLOWS = ['flow', 'flow-holdout', 'flow-holdout2', 'flow-holdout3', 'flow-holdout4', 'flow-holdout5'] as const

export interface PoolPart {
  group: string
  ids: string[]
}

// The four shapes holdout3-5 hold, rotated over those sets so val sees each.
const ROTATED: readonly Shape[] = ['spread', 'several', 'buried', 'non-code']
const SHAPED_FLOWS = ['flow-holdout3', 'flow-holdout4', 'flow-holdout5'] as const

export function poolOf(evalDir: string): PoolPart[] {
  return POOL_FLOWS.map((group) => {
    const state = JSON.parse(readFileSync(join(evalDir, group, '_state.json'), 'utf8')) as Record<string, string[]>
    const ids = [...state.train_ids, ...state.val_ids, ...state.test_ids].map((id) => id.replace(/\.claude$/, ''))
    return { group, ids: ids.sort() }
  })
}

export function splitOf(pool: readonly PoolPart[], scenarios: readonly Scenario[], seed: string = CLIMB_SEED): { train: string[]; val: string[] } {
  // Train is all the pool holds, so a part of any other flow, a climb-test one, would join it.
  const stray = pool.find((p) => !(POOL_FLOWS as readonly string[]).includes(p.group))
  if (stray) throw new Error(`climb split: ${stray.group} is no pool flow`)
  const byId = new Map(scenarios.map((s) => [s.id, s]))
  const scenarioOf = (id: string): Scenario => {
    const s = byId.get(id)
    if (!s) throw new Error(`climb split: no scenario ${id}`)
    return s
  }
  const idsOf = (group: string): string[] => {
    const part = pool.find((p) => p.group === group)
    if (!part) throw new Error(`climb split: the pool has no ${group}`)
    return part.ids
  }
  const rng = rngOf(seed)
  const val: string[] = []
  // Sorted before the shuffle, so the scenarios' order on disk changes nothing.
  const take = (group: string, n: number, keep: (s: Scenario) => boolean): void => {
    const from = shuffled(idsOf(group).filter((id) => keep(scenarioOf(id))).sort(), rng)
    if (from.length < n) throw new Error(`climb split: ${group} has ${from.length} cases to draw ${n} from`)
    val.push(...from.slice(0, n))
  }
  const need = (s: Scenario): boolean => s.need === 'need'
  const noNeed = (s: Scenario): boolean => s.need === 'no-need'

  // 9 and 5 are the largest remainder of flow's 14 val cases at its 24 need to 14 no-need.
  take('flow', 9, need)
  take('flow', 5, noNeed)
  for (const group of ['flow-holdout', 'flow-holdout2']) {
    take(group, 1, need)
    take(group, 1, noNeed)
  }
  // Set k's need shape is order[k] and its no-need shape order[k + 1], so all four shapes appear and none repeats
  // within a set or across the sets' needs or no-needs.
  const order = shuffled(ROTATED, rng)
  SHAPED_FLOWS.forEach((group, k) => {
    take(group, 1, (s) => need(s) && shapeOf(s) === order[k])
    take(group, 1, (s) => noNeed(s) && shapeOf(s) === order[(k + 1) % ROTATED.length])
  })

  const chosen = new Set(val)
  const train = pool.flatMap((p) => p.ids).filter((id) => !chosen.has(id))
  return { train: train.sort(), val: val.sort() }
}
