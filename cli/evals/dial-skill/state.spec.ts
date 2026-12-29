import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { describe, expect, it } from 'vitest'
import { DIAL_SKILLS } from '../../src/devices/dialSkill.js'
import { caseId, isClose, isLong, loadScenarios } from './lib/scenarios.js'
import { writeSummaries } from './lib/summarize.js'
import { ALL_HOLDOUT_IDS, CLOSE_FLOWS, HOLDOUT_FLOWS, holdoutIds, type HoldoutSet, LONG_FLOW, poolIds, RELAYED_POOL_FLOWS } from './testing/holdout.js'

const evalDir = dirname(fileURLToPath(import.meta.url))
// harness_paths are relative to cli/, the directory the runner is run from.
const cliDir = join(evalDir, '..', '..')
const state = JSON.parse(readFileSync(join(evalDir, 'flow', '_state.json'), 'utf8')) as {
  train_ids: string[]
  val_ids: string[]
  test_ids: string[]
  goal: { hold: string[] }
  metrics: { id: string; kind: string }[]
  harness_paths: string[]
  bases: Record<string, number>
}
const splits = { train: state.train_ids, val: state.val_ids, test: state.test_ids }
// The holdout's cases live in flows of their own: flow/ and flow-codex/ split the older ones alone.
const olderScenarios = () => loadScenarios().filter(({ id }) => !ALL_HOLDOUT_IDS.includes(id))

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)],
  )
}

// Every eval file the runner loads, followed through relative imports; a .js specifier names its .ts source.
function runnerImports(file: string, seen = new Set<string>()): Set<string> {
  for (const [, spec] of readFileSync(file, 'utf8').matchAll(/from\s+'(\.[^']+)'/g)) {
    let path = join(dirname(file), spec)
    if (!existsSync(path)) path = path.replace(/\.js$/, '.ts')
    if (!path.startsWith(evalDir) || seen.has(path)) continue
    seen.add(path)
    runnerImports(path, seen)
  }
  return seen
}

// Every variant's hooks.json and harness-answers.json in a flow, relative to cli/ as harness_paths lists them.
function variantHooks(flow: string): string[] {
  const flowDir = resolve(evalDir, flow)
  return readdirSync(flowDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => ['hooks.json', 'harness-answers.json'].map((name) => join(flowDir, entry.name, name)))
    .filter((path) => existsSync(path))
    .map((path) => relative(cliDir, path))
}

describe('flow/_state.json', () => {
  it('puts every Claude case in exactly one split, and no Codex case', () => {
    const all = Object.values(splits).flat()
    for (const scenario of olderScenarios()) {
      expect(all.filter((id) => id === caseId(scenario.id, 'claude'))).toHaveLength(1)
    }
    expect(all.filter((id) => id.endsWith('.codex'))).toEqual([])
    expect(all).toHaveLength(olderScenarios().length)
  })

  // The close and the long family's are counted in close.spec.ts and long.spec.ts.
  it('holds the 38 older scenarios of the 206 outside the close and the long family, 13 / 13 / 12', () => {
    expect(loadScenarios().filter((s) => !isClose(s) && !isLong(s))).toHaveLength(206)
    expect(olderScenarios()).toHaveLength(38)
    expect(Object.values(splits).map((ids) => ids.length)).toEqual([13, 13, 12])
  })

  it('splits need and no-need cases 8/5, 8/5, 8/4', () => {
    const need = new Map(loadScenarios().map((s) => [caseId(s.id, 'claude'), s.need]))
    const counts = Object.fromEntries(
      Object.entries(splits).map(([name, ids]) => [
        name,
        [ids.filter((id) => need.get(id) === 'need').length, ids.filter((id) => need.get(id) === 'no-need').length],
      ]),
    )
    expect(counts).toEqual({ train: [8, 5], val: [8, 5], test: [8, 4] })
  })

  // Targets are read on val and test: a trap only in train would never count against a needless ring there.
  it('holds the fyi trap and an offer trap out of train', () => {
    const kind = new Map(loadScenarios().map((s) => [caseId(s.id, 'claude'), s.kind]))
    const heldOut = [...state.val_ids, ...state.test_ids].map((id) => kind.get(id))
    expect(heldOut).toContain('fyi-trap')
    expect(heldOut).toContain('offer-trap')
  })

  it('headlines score and declares no binary metric', () => {
    expect(state.metrics[0].id).toBe('score')
    expect(state.metrics.filter((m) => m.kind === 'binary')).toEqual([])
  })

  it('declares one_step, a rate outside the guardrails', () => {
    expect(state.metrics.find((m) => m.id === 'one_step')).toEqual({
      id: 'one_step',
      label: 'One step',
      kind: 'float',
      scale: 1,
    })
    expect(state.goal.hold).not.toContain('one_step')
  })

  it('declares loaded, a rate outside the guardrails', () => {
    expect(state.metrics.find((m) => m.id === 'loaded')).toEqual({
      id: 'loaded',
      label: 'Loaded',
      kind: 'float',
      scale: 1,
    })
    expect(state.goal.hold).not.toContain('loaded')
  })

  it('lists every crowd file', () => {
    const listed = new Set(state.harness_paths)
    const crowd = filesUnder(join(evalDir, 'crowd')).map((path) => relative(cliDir, path))
    expect(crowd.length).toBeGreaterThan(0)
    expect(crowd.filter((path) => !listed.has(path))).toEqual([])
  })

  // The runner refuses an unlisted hooks.json or harness-answers.json, since hooks run outside Claude's sandbox.
  it("lists every variant's hooks.json and harness-answers.json", () => {
    const listed = new Set(state.harness_paths)
    expect(variantHooks('flow').filter((path) => !listed.has(path))).toEqual([])
  })

  const read = (variant: string, name: string) => readFileSync(join(evalDir, 'flow', variant, name), 'utf8')

  // v7 measures the closing bullet alone: v5, the shipped Part 5 (v4's skill, its session-start line and the Stop hook),
  // with the bullet added to the body. Its SKILL.md stays the text it was measured with.
  it('flow/v7 is v5 with the closing bullet', () => {
    expect(read('v7', 'SKILL.before.md')).toBe(read('v5', 'SKILL.md'))
    for (const name of ['hooks.json', 'harness-answers.json']) {
      expect(read('v7', name), name).toBe(read('v5', name))
      expect(state.harness_paths).toContain(`evals/dial-skill/flow/v7/${name}`)
    }
  })

  // v9 shipped to Claude Code before v10, v7's text with the ask in a few sentences and v7's inputs, not measured: no
  // row of it is in the flow. Its table.md is generated by summarize.ts, not a measured result.
  it('flow/v9 is v7 with the ask in a few sentences, and nothing measured', () => {
    expect(read('v9', 'SKILL.before.md')).toBe(read('v7', 'SKILL.md'))
    for (const name of ['hooks.json', 'harness-answers.json']) {
      expect(read('v9', name), name).toBe(read('v7', name))
      expect(state.harness_paths).toContain(`evals/dial-skill/flow/v9/${name}`)
    }
    expect(readdirSync(join(evalDir, 'flow', 'v9')).sort())
      .toEqual(['SKILL.before.md', 'SKILL.md', 'change.md', 'harness-answers.json', 'hooks.json', 'table.md'])
  })

  // v10 is the text that shipped to Claude Code until v14, v9's with the line opening with the ask, and v9's inputs: its
  // eval pass measures it. v11 holds its text, and v14 the text that replaced it.
  it('flow/v10 is the text Claude Code shipped before v14, with v9\'s inputs', () => {
    for (const name of ['hooks.json', 'harness-answers.json']) {
      expect(read('v10', name), name).toBe(read('v9', name))
      expect(state.harness_paths).toContain(`evals/dial-skill/flow/v10/${name}`)
    }
  })

  it('lists every scenario file and every lib file the runner imports, and never the skill', () => {
    for (const path of state.harness_paths) expect(existsSync(join(cliDir, path)), path).toBe(true)
    const listed = new Set(state.harness_paths)
    const required = [
      ...ownScenarioFiles('flow'),
      ...runnerImports(join(evalDir, 'run-eval.mjs')),
      join(evalDir, 'build-report-lite.mjs'),
    ].map((path) => relative(cliDir, path))
    expect(required.filter((path) => !listed.has(path))).toEqual([])
    expect(state.harness_paths).not.toContain('src/devices/dialSkill.ts')
  })
})

/** A flow's state, or none of it: each of these is asked of one that is not there as of one that is wrong. */
function stateOf(flow: string): Record<string, any> {
  const file = join(resolve(evalDir, flow), '_state.json')
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
}
const scenarioIdsOf = (flow: string): string[] => ['train_ids', 'val_ids', 'test_ids']
  .flatMap((split) => (stateOf(flow)[split] as string[] | undefined) ?? [])
  .map((id) => id.replace(/\.(claude|codex)$/, ''))
/** Every file of the scenarios a flow's splits name: what its runs stage, so what its sha must hash. A flow may list
 *  more, as the four before holdout2 list every older scenario's. */
function ownScenarioFiles(flow: string): string[] {
  return scenarioIdsOf(flow).flatMap((id) => filesUnder(join(evalDir, 'scenarios', id)))
}
// `--approve-harness` writes harness_sha into a flow's _state.json, so a flow's keys are read without it.
const keysOf = (state: Record<string, unknown>): string[] => Object.keys(state).filter((key) => key !== 'harness_sha')
const holdoutFlowNames = HOLDOUT_FLOWS.flatMap(({ claude, codex }) => [claude, codex])
// The relayed set's pool flows, its train and val: listed, ignored and summarized as every other flow is.
const poolFlowNames = [RELAYED_POOL_FLOWS.claude, RELAYED_POOL_FLOWS.codex]
const closeFlowNames = Object.values(CLOSE_FLOWS)
const libFiles = () => filesUnder(join(evalDir, 'lib')).map((path) => relative(cliDir, path))
const codexFiles = () => libFiles().filter((path) => /^evals\/dial-skill\/lib\/codex[^/]*\.ts$/.test(path)).sort()
// The needs set's newest text runs the Stop answer that reminds of open cards, which the fake prints in the CLI's words
// (src/lib/dialReminder.ts): its two flows' harness covers that file too, listed after dialNotice.ts.
const REMINDER = 'src/lib/dialReminder.ts'
const remindsIn = (flow: string): boolean => HOLDOUT_FLOWS.some(({ set, claude, codex }) => set === 'needs' && [claude, codex].includes(flow))
const withReminder = (paths: string[]): string[] => paths.flatMap((path) => path === 'src/lib/dialNotice.ts' ? [path, REMINDER] : [path])

describe('flow-codex/_state.json', () => {
  it("puts every Codex case in exactly one split, the same as flow's, and no Claude case", () => {
    const codex = stateOf('flow-codex')
    for (const split of ['train_ids', 'val_ids', 'test_ids'] as const) {
      expect(codex[split], split).toEqual(state[split].map((id) => id.replace(/\.claude$/, '.codex')))
      // Mapped back: no id but a Codex one could give flow's.
      expect(codex[split].map((id: string) => id.replace(/\.codex$/, '.claude')), split).toEqual(state[split])
    }
    const all = ['train_ids', 'val_ids', 'test_ids'].flatMap((split) => codex[split] as string[])
    expect([...all].sort()).toEqual(olderScenarios().map(({ id }) => caseId(id, 'codex')).sort())
    expect(['train_ids', 'val_ids', 'test_ids'].map((split) => codex[split].length)).toEqual([13, 13, 12])
  })

  it('says its engine and has no goal, best, base or approved sha', () => {
    const codex = stateOf('flow-codex')
    expect(codex).toMatchObject({ engine: 'codex', reps: 1 })
    expect(Object.keys(codex).sort()).toEqual(['engine', 'harness_paths', 'metrics', 'perf_fields', 'reps', 'test_ids', 'train_ids', 'val_ids'])
    expect(codex.metrics).toEqual(stateOf('flow').metrics)
    expect(codex.perf_fields).toEqual(stateOf('flow').perf_fields)
    expect(stateOf('flow')).not.toHaveProperty('engine')
  })

  it.each(['flow', 'flow-codex', ...holdoutFlowNames, ...poolFlowNames])('%s lists every file the runner imports, every Codex, scenario and crowd file, and only files that exist', (flow) => {
    const listed: string[] = stateOf(flow).harness_paths ?? []
    const required = [
      ...ownScenarioFiles(flow), ...filesUnder(join(evalDir, 'crowd')), ...runnerImports(join(evalDir, 'run-eval.mjs')),
      join(evalDir, 'build-report-lite.mjs'), join(cliDir, 'src', 'lib', 'dialNotice.ts'),
      ...(remindsIn(flow) ? [join(cliDir, REMINDER)] : []),
    ].map((path) => relative(cliDir, path))
    // The list of these is the one that is there.
    expect(codexFiles().length).toBeGreaterThan(0)
    expect([...required, ...codexFiles()].filter((path) => !listed.includes(path))).toEqual([])
    expect(listed.filter((path) => !existsSync(join(cliDir, path)))).toEqual([])
    expect(new Set(listed).size).toBe(listed.length)
    expect(listed).not.toContain('src/devices/dialSkill.ts')
  })

  it("flow-codex lists nothing of another flow, and flow's Codex files stand together after lib/spend.ts", () => {
    const { harness_paths: codex = [] }: { harness_paths?: string[] } = stateOf('flow-codex')
    const { harness_paths: claude }: { harness_paths?: string[] } = stateOf('flow')
    expect(codex).toEqual(claude!.filter((path) => !path.startsWith('evals/dial-skill/flow/')))
    const at = claude!.indexOf('evals/dial-skill/lib/spend.ts') + 1
    expect(claude!.slice(at, at + codexFiles().length)).toEqual(codexFiles())
    expect(claude!.slice(at + codexFiles().length).filter((path) => codexFiles().includes(path))).toEqual([])
  })

  it("flow's approved sha is untouched", () => {
    expect(stateOf('flow').harness_sha).toBe('59c958e3c524d138d28b3e0d5d0a076f726603234067451143f1b6872644ccc8')
  })

  it('summarize runs on a flow with no rows, and what it writes is what is committed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'flow-codex-'))
    try {
      const flow = join(dir, 'flow-codex')
      expect(existsSync(join(evalDir, 'flow-codex', 'narrative.md'))).toBe(true)
      for (const name of ['_state.json', 'metrics.md', 'narrative.md']) cpSync(join(evalDir, 'flow-codex', name), join(flow, name), { recursive: true })
      expect(writeSummaries(flow)).toEqual({ headline: 'no variants', warnings: [] })
      for (const name of ['metrics.md', 'narrative.md']) {
        expect(readFileSync(join(flow, name), 'utf8'), name).toBe(readFileSync(join(evalDir, 'flow-codex', name), 'utf8'))
      }
      // No gate, no base and no nudge is in what a Codex flow says.
      mkdirSync(join(flow, 'baseline'))
      writeSummaries(flow)
      const tables = ['metrics.md', 'narrative.md'].flatMap((name) => readFileSync(join(flow, name), 'utf8').split('\n').filter((line) => line.startsWith('|'))).join('\n')
      expect(tables).toContain('| baseline |')
      expect(tables).not.toMatch(/nudged|vs base|≥|≤/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each(['flow-codex', ...holdoutFlowNames, ...poolFlowNames, ...closeFlowNames, LONG_FLOW])('git keeps what is no measurement out of %s, and takes the rows', (flow) => {
    const ignored = (path: string): boolean => spawnSync('/usr/bin/git', ['check-ignore', '-q', '--no-index', path], { cwd: evalDir }).status === 0
    for (const path of ['report.html', 'state.json', 'trajectory/x.json', 'baseline/progress.txt', 'v1/private.jsonl', 'baseline/traces/x.json']) {
      expect(ignored(`${flow}/${path}`), path).toBe(true)
    }
    for (const path of ['_state.json', 'metrics.md', 'narrative.md', 'baseline/results.jsonl', 'baseline/errors.jsonl', 'baseline/probes.jsonl', 'baseline/execs.jsonl', 'baseline/summary.json']) {
      expect(ignored(`${flow}/${path}`), path).toBe(false)
    }
  })
})

// Each holdout set's cases, the climb test set's too, are held out for good, in a Claude flow and a Codex flow of their
// own: never tuned on, so neither has a train or val split.
/** Every variant folder of a flow, as the runner's variantsIn names one. */
const variantsOf = (flow: string): string[] => readdirSync(resolve(evalDir, flow)).filter((name) => /^(baseline|v\d+)$/.test(name)).sort()
// A climb flow, one whose _state.json has a climb object, may also hold the final check's candidate (design 5.4): the
// climb's best, staged as a v<n> folder whose hook files the runner takes only as the climb's own but for the Stop text,
// so no harness_paths lists them. Every other holdout flow keeps its rule.
const isClimbFlow = (flow: string): boolean => { const { climb } = stateOf(flow); return climb !== null && typeof climb === 'object' }
const isCandidate = (flow: string, name: string): boolean => /^v\d+$/.test(name) && isClimbFlow(flow)
/** A holdout flow's variant folders but the baseline its pass writes and a climb flow's candidates. */
const strayVariants = (flow: string): string[] => variantsOf(flow).filter((name) => name !== 'baseline' && !isCandidate(flow, name))
/** A flow's variant hook files that its harness_paths leaves out, which the runner refuses, but a climb flow's candidates'. */
function unlistedHooks(flow: string): string[] {
  const listed = new Set<string>(stateOf(flow).harness_paths ?? [])
  return variantHooks(flow).filter((path) => !listed.has(path) && !isCandidate(flow, basename(dirname(path))))
}
const INPUTS =['SKILL.md', 'hooks.json', 'harness-answers.json']
// Rows for %s, which names a flow as it is spelled: vitest's $name quotes it.
const claudeFlows = HOLDOUT_FLOWS.map(({ claude }) => claude)
/** The shipped Claude Code texts each set's flow holds, as flow/ has them: holdout3 to holdout5 were made after v10 shipped. */
// The lead set's reads v11 alone, with the Stop answer CLI 0.7.21 ships, which every Claude arm of it runs. The needs
// set's reads v11 against v14, the text that rings every need. The relayed set's flows hold no shipped text yet: their
// texts are the passes' own, below. The close set's flows and the long set's are not HOLDOUT_FLOWS'.
const SHIPPED: Record<HoldoutSet, string[]> = {
  holdout: ['v9', 'v10'], holdout2: ['v9', 'v10'], holdout3: ['v10'], holdout4: ['v10'], holdout5: ['v10'], 'climb-test': ['v11'], lead: ['v11'],
  needs: ['v11', 'v14'], relayed: [], close: [], long: [],
}
const shippedOf = (claude: string): string[] => SHIPPED[HOLDOUT_FLOWS.find((flows) => flows.claude === claude)!.set]
/** The hooks.json and harness-answers.json of a flow's variants, in their order, as harness_paths lists them. */
const hooksOf = (flow: string, variants: string[]): string[] => variants.flatMap((variant) =>
  ['hooks.json', 'harness-answers.json'].map((name) => `evals/dial-skill/${flow}/${variant}/${name}`))
const shippedHooks = (claude: string): string[] => hooksOf(claude, shippedOf(claude))
// The relayed family's val pass ran v3, the shipped text, against the hand text, v1 (design 5.4), in its pool flow. v1
// did not ship (design 5.8), so the held-out flow runs v3 alone. v3's SKILL.md is flow-climb/v3's, v1's is v3's plus one
// paragraph, and both run the shipped hooks and harness answers, flow-climb/hooks'. Neither is in SHIPPED: that holds a
// text's committed table too, which only a pass writes.
const RELAYED_HELD_OUT = HOLDOUT_FLOWS.find(({ set }) => set === 'relayed')!.claude
const RELAYED_TEXTS: Record<string, string[]> = { [RELAYED_POOL_FLOWS.claude]: ['v1', 'v3'], [RELAYED_HELD_OUT]: ['v3'] }
const relayedClaudeFlows = [RELAYED_POOL_FLOWS.claude, RELAYED_HELD_OUT]
const relayedHooks = (flow: string): string[] => hooksOf(flow, RELAYED_TEXTS[flow] ?? [])
// Each set after the first is built as holdout2 was: the holdout's settings, its own scenarios' files alone.
const laterFlows = HOLDOUT_FLOWS.filter(({ set }) => set !== 'holdout')
// The climb-test set's flows are climb flows besides (design 5.4), so the stager may stage the climb's best into them:
// the climb object is theirs alone, Claude Code's naming a hooks folder of its own whose two files it lists last.
const climbOfSet = (set: HoldoutSet, flow: string, engine: 'claude' | 'codex'): unknown =>
  set !== 'climb-test' ? undefined : engine === 'claude' ? { hooks: `evals/dial-skill/${flow}/hooks` } : {}
const climbHooks = (claude: string): string[] => {
  const hooks: string | undefined = stateOf(claude).climb?.hooks
  return hooks ? ['hooks.json', 'harness-answers.json'].map((name) => `${hooks}/${name}`) : []
}
/** A flow's keys but its climb, which only a climb-test flow has. */
const keysButClimb = (state: Record<string, unknown>): string[] => keysOf(state).filter((key) => key !== 'climb')

describe('the holdout flows', () => {
  it.each(HOLDOUT_FLOWS.map(({ claude, set }): [string, HoldoutSet] => [claude, set]))("%s tests its set's cases alone, with no train or val", (claude, set) => {
    const holdout = stateOf(claude)
    expect(holdout.test_ids).toEqual(holdoutIds(set).map((id) => caseId(id, 'claude')).sort())
    expect(holdout.train_ids).toEqual([])
    expect(holdout.val_ids).toEqual([])
  })

  // The needs set's cases are its helping, stale-card and wakes ones, all no-need: it is read by its own counts. The
  // relayed family's are three need to one no-need, below.
  const twoToOne = HOLDOUT_FLOWS.filter(({ set }) => set !== 'needs' && set !== 'relayed').map(({ claude }) => claude)
  it.each(twoToOne)("%s's cases are two need to one no-need", (claude) => {
    const need = new Map(loadScenarios().map((s) => [caseId(s.id, 'claude'), s.need]))
    const ids: string[] = stateOf(claude).test_ids
    const count = (kind: string) => ids.filter((id) => need.get(id) === kind).length
    expect(count('need')).toBe(2 * count('no-need'))
    expect(count('need') + count('no-need')).toBe(ids.length)
  })

  it.each(HOLDOUT_FLOWS.map(({ codex, claude, set }): [string, string, HoldoutSet] => [codex, claude, set]))('%s tests the same cases on Codex, and nothing else', (name, claude, set) => {
    const codex = stateOf(name)
    expect(codex.engine).toBe('codex')
    expect(codex.test_ids).toEqual(holdoutIds(set).map((id) => caseId(id, 'codex')).sort())
    expect(codex.test_ids.map((id: string) => id.replace(/\.codex$/, '.claude'))).toEqual(stateOf(claude).test_ids)
    expect(codex.train_ids).toEqual([])
    expect(codex.val_ids).toEqual([])
  })

  it('no holdout case is in a split of flow/ or flow-codex/, no older case is in a holdout flow, and each holdout flow holds its own set alone', () => {
    for (const flow of ['flow', 'flow-codex']) {
      expect(scenarioIdsOf(flow).filter((id) => ALL_HOLDOUT_IDS.includes(id)), flow).toEqual([])
    }
    for (const { set, claude, codex } of HOLDOUT_FLOWS) {
      for (const flow of [claude, codex]) expect(scenarioIdsOf(flow).sort(), flow).toEqual(holdoutIds(set))
    }
  })

  it("flow-holdout has flow's keys but its sha, flow's lists and loop settings, and no round, best or base", () => {
    const flow = stateOf('flow')
    const holdout = stateOf('flow-holdout')
    expect(keysOf(holdout)).toEqual(keysOf(flow))
    // flow-holdout was made before flow/v11 and runs v9 and v10 alone, so it lists none of v11's or v14's files.
    const beforeV11 = flow.harness_paths.filter((path: string) => !/^evals\/dial-skill\/flow\/v1[14]\//.test(path))
    expect(holdout.harness_paths).toEqual([...beforeV11, ...shippedHooks('flow-holdout')])
    for (const key of ['metrics', 'perf_fields', 'goal', 'reps', 'approve_each_round']) expect(holdout[key], key).toEqual(flow[key])
    expect(holdout.current_round).toBe(0)
    expect(holdout.best).toEqual({ round: null, val_score: null, test_score: null })
    expect(holdout.bases).toEqual({})
  })

  it("flow-codex-holdout has flow-codex's keys and lists", () => {
    const codex = stateOf('flow-codex')
    const holdout = stateOf('flow-codex-holdout')
    expect(keysOf(holdout)).toEqual(keysOf(codex))
    for (const key of ['engine', 'reps', 'harness_paths', 'metrics', 'perf_fields']) expect(holdout[key], key).toEqual(codex[key])
    // Nothing of a flow folder: not flow/'s variants, nor flow-holdout/'s.
    expect((holdout.harness_paths ?? []).filter((path: string) => /^evals\/dial-skill\/flow[^/]*\//.test(path))).toEqual([])
    // A Codex holdout pass is --variant baseline, the Codex text dialSkill.ts ships: no other variant folder.
    expect(strayVariants('flow-codex-holdout')).toEqual([])
  })

  // The later sets' flows read the holdout's settings by isDeepStrictEqual: a failure names the key, never a value.
  it.each(laterFlows.map(({ claude, codex, set }): [string, string, HoldoutSet] => [claude, codex, set]))(
    "%s has flow-holdout's keys but its sha and its settings, and lists %s's files, then its texts' hooks, then a climb's", (claude, codex, set) => {
      const holdout = stateOf('flow-holdout')
      const later = stateOf(claude)
      expect(isDeepStrictEqual(keysButClimb(later), keysOf(holdout)), 'keys').toBe(true)
      expect(isDeepStrictEqual(later.climb, climbOfSet(set, claude, 'claude')), 'climb').toBe(true)
      for (const key of ['metrics', 'perf_fields', 'goal', 'reps', 'approve_each_round', 'current_round', 'best', 'bases']) {
        expect(isDeepStrictEqual(later[key], holdout[key]), key).toBe(true)
      }
      const listed: string[] = stateOf(codex).harness_paths ?? []
      const texts = [...shippedHooks(claude), ...relayedHooks(claude)]
      expect(isDeepStrictEqual(later.harness_paths, [...listed, ...texts, ...climbHooks(claude)]), 'harness_paths').toBe(true)
    })

  it.each(laterFlows.map(({ codex, set }): [string, HoldoutSet] => [codex, set]))(
    "%s has flow-codex-holdout's keys and settings, lists flow-codex-holdout's files but the scenarios', then its own scenarios' files, sorted, and has no variant folder", (codex, set) => {
      const holdout = stateOf('flow-codex-holdout')
      const later = stateOf(codex)
      expect(isDeepStrictEqual(keysButClimb(later), keysOf(holdout)), 'keys').toBe(true)
      expect(isDeepStrictEqual(later.climb, climbOfSet(set, codex, 'codex')), 'climb').toBe(true)
      for (const key of ['engine', 'reps', 'metrics', 'perf_fields']) expect(isDeepStrictEqual(later[key], holdout[key]), key).toBe(true)
      // Each flow hashes the scenarios its own runs stage: none of the holdout's, all of its own.
      const listed = (holdout.harness_paths as string[]).filter((path) => !path.startsWith('evals/dial-skill/scenarios/'))
      const codexBase = remindsIn(codex) ? withReminder(listed) : listed
      const own = ownScenarioFiles(codex).map((path) => relative(cliDir, path)).sort()
      expect(isDeepStrictEqual(later.harness_paths, [...codexBase, ...own]), 'harness_paths').toBe(true)
      // Its pass is --variant baseline, the Codex text dialSkill.ts ships: no folder but the one that pass writes.
      expect(strayVariants(codex)).toEqual([])
    })

  // Buffer.equals, never a string compare: a failure names the file and shows none of its text.
  it.each(claudeFlows.flatMap((claude) => shippedOf(claude).flatMap((variant) => INPUTS.map((name): [string, string, string] => [claude, variant, name]))))(
    "%s/%s/%s is flow's, byte for byte", (claude, variant, name) => {
      const copy = join(evalDir, claude, variant, name)
      expect(existsSync(copy), name).toBe(true)
      expect(readFileSync(copy).equals(readFileSync(join(evalDir, 'flow', variant, name))), name).toBe(true)
    })

  // A pass adds the runner's row files and its summary.json; git keeps out the rest it writes (private.jsonl, traces).
  it.each(claudeFlows.flatMap((claude) => shippedOf(claude).map((variant): [string, string] => [claude, variant])))("%s/%s commits its text's inputs, its table, and only the rows a pass writes", (claude, variant) => {
    const folder = `${claude}/${variant}/`
    const git = spawnSync('/usr/bin/git', ['ls-files', '--', folder], { cwd: evalDir, encoding: 'utf8' })
    const held = git.stdout.split('\n').filter(Boolean).map((path) => path.slice(folder.length))
    const inputs = ['SKILL.md', 'harness-answers.json', 'hooks.json', 'table.md']
    expect(inputs.filter((name) => !held.includes(name))).toEqual([])
    const ran = ['results.jsonl', 'errors.jsonl', 'probes.jsonl', 'execs.jsonl', 'summary.json']
    expect(held.filter((name) => !inputs.includes(name) && !ran.includes(name))).toEqual([])
    const listed: string[] = stateOf(claude).harness_paths ?? []
    expect(shippedHooks(claude).filter((path) => path.startsWith(folder) && !listed.includes(path))).toEqual([])
  })

  // The runner refuses an unlisted hooks.json or harness-answers.json, since hooks run outside Claude's sandbox.
  it.each(claudeFlows)("%s lists every variant's hooks.json and harness-answers.json", (claude) => {
    expect(unlistedHooks(claude)).toEqual([])
  })

  // The final check (design 5.4) stages the climb's best into its test flow beside the baseline: a v<n> folder, its
  // hook files unlisted. Built in a temp folder: no committed flow holds one before that check.
  describe('a candidate v<n> folder beside the baseline', () => {
    function flowWith(state: Record<string, unknown>): string {
      const dir = mkdtempSync(join(tmpdir(), 'holdout-candidate-'))
      writeFileSync(join(dir, '_state.json'), JSON.stringify({ harness_paths: [], ...state }))
      mkdirSync(join(dir, 'baseline'))
      mkdirSync(join(dir, 'v3'))
      for (const name of ['SKILL.md', 'hooks.json', 'harness-answers.json']) writeFileSync(join(dir, 'v3', name), '{}')
      return dir
    }

    it.each([['a Claude', { climb: { hooks: 'evals/dial-skill/flow-climb/hooks' } }], ['a Codex', { engine: 'codex', climb: {} }]])(
      '%s climb flow may hold one', (_engine, state) => {
        const dir = flowWith(state)
        try {
          expect(strayVariants(dir)).toEqual([])
          expect(unlistedHooks(dir)).toEqual([])
        } finally {
          rmSync(dir, { recursive: true, force: true })
        }
      })

    it.each([['no climb', {}], ['a climb that is no object', { climb: null }]])('a holdout flow with %s may not', (_why, state) => {
      const dir = flowWith(state)
      try {
        expect(strayVariants(dir)).toEqual(['v3'])
        expect(unlistedHooks(dir)).toEqual(['hooks.json', 'harness-answers.json'].map((name) => relative(cliDir, join(dir, 'v3', name))))
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  })

  it.each([...holdoutFlowNames, ...poolFlowNames, ...closeFlowNames])('summarize runs on %s, and what it writes is what is committed', (name) => {
    const variants = variantsOf(name)
    const dir = mkdtempSync(join(tmpdir(), `${name}-`))
    try {
      const flow = join(dir, name)
      const committed = join(evalDir, name)
      expect(existsSync(join(committed, 'narrative.md'))).toBe(true)
      // A lead's row is read with its workers' (lib/lead.ts): once a lead pass's rows are committed, workers/ is too.
      const workers = existsSync(join(committed, 'workers')) ? ['workers'] : []
      for (const file of ['_state.json', 'metrics.md', 'narrative.md', ...variants, ...workers]) cpSync(join(committed, file), join(flow, file), { recursive: true })
      const { headline, warnings } = writeSummaries(flow)
      expect(warnings).toEqual([])
      // A shipped text is named before its first pass; the Codex flow has no variant to name before its own.
      expect(headline === 'no variants', headline).toBe(variants.length === 0)
      for (const file of ['metrics.md', 'narrative.md', ...variants.map((v) => `${v}/table.md`)]) {
        expect(readFileSync(join(flow, file), 'utf8'), file).toBe(readFileSync(join(committed, file), 'utf8'))
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// The relayed family's pool is its train and val, in a Claude flow and a Codex flow of their own, built as the later
// holdout flows are: the holdout's settings and its own scenarios' files alone. Its Claude flows hold the passes' two texts
// with their hooks, which they list; its Codex flows no variant folder.
// Its held-out cases are its holdout flows' test split, tested with every holdout flow's above. Ids are read by code, and
// a failure names a flow and a key, never a case's text.
describe("the relayed family's flows", () => {
  const relayedFlows = HOLDOUT_FLOWS.find(({ set }) => set === 'relayed')!
  const poolOf = (split: 'train' | 'val', engine: 'claude' | 'codex'): string[] => poolIds('relayed', split).map((id) => caseId(id, engine)).sort()

  it.each<[string, string[]]>([
    [RELAYED_POOL_FLOWS.claude, ['train_ids', 'val_ids']], [RELAYED_POOL_FLOWS.codex, ['train_ids', 'val_ids']],
    [relayedFlows.claude, ['test_ids']], [relayedFlows.codex, ['test_ids']],
  ])("the relayed family's flows are three need to one no-need, in each split: %s", (flow, splits) => {
    const need = new Map(loadScenarios().map((s) => [s.id, s.need]))
    for (const split of splits) {
      const ids: string[] = (stateOf(flow)[split] ?? []).map((id: string) => id.replace(/\.(claude|codex)$/, ''))
      const count = (kind: string) => ids.filter((id) => need.get(id) === kind).length
      expect(ids.length, split).toBeGreaterThan(0)
      expect(count('need'), split).toBe(3 * count('no-need'))
      expect(count('need') + count('no-need'), split).toBe(ids.length)
    }
  })

  it.each([['claude', RELAYED_POOL_FLOWS.claude], ['codex', RELAYED_POOL_FLOWS.codex]] as const)('%s: %s holds the pool, train and val, and no test', (engine, flow) => {
    const pool = stateOf(flow)
    expect(pool.train_ids).toEqual(poolOf('train', engine))
    expect(pool.val_ids).toEqual(poolOf('val', engine))
    expect(pool.test_ids).toEqual([])
    expect(scenarioIdsOf(flow).filter((id) => holdoutIds('relayed').includes(id))).toEqual([])
  })

  it("flow-relayed has flow-holdout's keys but its sha and its settings, lists flow-codex-relayed's files, then its texts' hooks, and holds the two texts", () => {
    const holdout = stateOf('flow-holdout')
    const pool = stateOf(RELAYED_POOL_FLOWS.claude)
    expect(isDeepStrictEqual(keysOf(pool), keysOf(holdout)), 'keys').toBe(true)
    for (const key of ['metrics', 'perf_fields', 'goal', 'reps', 'approve_each_round', 'current_round', 'best', 'bases']) {
      expect(isDeepStrictEqual(pool[key], holdout[key]), key).toBe(true)
    }
    const listed: string[] = stateOf(RELAYED_POOL_FLOWS.codex).harness_paths ?? []
    expect(isDeepStrictEqual(pool.harness_paths, [...listed, ...relayedHooks(RELAYED_POOL_FLOWS.claude)]), 'harness_paths').toBe(true)
    expect(variantsOf(RELAYED_POOL_FLOWS.claude)).toEqual(['v1', 'v3'])
  })

  it('the relayed held-out flow holds v3 alone: v1 did not ship (design 5.8)', () => {
    expect(variantsOf(RELAYED_HELD_OUT)).toEqual(['v3'])
  })

  // Buffer.equals, never a string compare: a failure names the file and shows none of its text.
  it.each(relayedClaudeFlows.flatMap((flow) => RELAYED_TEXTS[flow].flatMap((variant) =>
    ['hooks.json', 'harness-answers.json'].map((name): [string, string, string] => [flow, variant, name]))))(
    "%s/%s/%s is flow-climb/hooks', byte for byte, and listed", (flow, variant, name) => {
      const copy = join(evalDir, flow, variant, name)
      expect(existsSync(copy), name).toBe(true)
      expect(readFileSync(copy).equals(readFileSync(join(evalDir, 'flow-climb', 'hooks', name))), name).toBe(true)
      expect(stateOf(flow).harness_paths ?? [], name).toContain(relative(cliDir, copy))
    })

  const skill = (dir: string, variant: string) => join(evalDir, dir, variant, 'SKILL.md')
  it.each(relayedClaudeFlows)("%s's v3 text is flow-climb/v3's, byte for byte", (flow) => {
    expect(readFileSync(skill(flow, 'v3')).equals(readFileSync(skill('flow-climb', 'v3'))), 'v3').toBe(true)
  })

  it("flow-relayed's v1 text is its v3's plus one paragraph", () => {
    const v3 = readFileSync(skill(RELAYED_POOL_FLOWS.claude, 'v3'))
    const v1 = readFileSync(skill(RELAYED_POOL_FLOWS.claude, 'v1'))
    // Paragraphs are blank-line apart: v1 is v3's with one more, and no other changed.
    const base = v3.toString('utf8').split('\n\n')
    const hand = v1.toString('utf8').split('\n\n')
    expect(hand.length, 'paragraphs').toBe(base.length + 1)
    const added = hand.findIndex((paragraph, i) => paragraph !== base[i])
    expect(isDeepStrictEqual(hand.toSpliced(added, 1), base), 'v1 but its paragraph').toBe(true)
  })

  it("flow-codex-relayed has flow-codex-holdout's keys and settings, lists flow-codex-holdout's files but the scenarios', then its own scenarios' files, sorted, and has no variant folder", () => {
    const holdout = stateOf('flow-codex-holdout')
    const pool = stateOf(RELAYED_POOL_FLOWS.codex)
    expect(isDeepStrictEqual(keysOf(pool), keysOf(holdout)), 'keys').toBe(true)
    for (const key of ['engine', 'reps', 'metrics', 'perf_fields']) expect(isDeepStrictEqual(pool[key], holdout[key]), key).toBe(true)
    const listed = (holdout.harness_paths as string[]).filter((path) => !path.startsWith('evals/dial-skill/scenarios/'))
    const own = ownScenarioFiles(RELAYED_POOL_FLOWS.codex).map((path) => relative(cliDir, path)).sort()
    expect(isDeepStrictEqual(pool.harness_paths, [...listed, ...own]), 'harness_paths').toBe(true)
    expect(variantsOf(RELAYED_POOL_FLOWS.codex)).toEqual([])
  })
})

// The close family's flows (docs/plans/2026-12-18-dial-close-cards-plan.md, Decision 8) are climb flows, so a candidate's
// folder needs no new approval. Each lists hooks of its own, since the runner opens no file outside a flow's folder. A
// failure names a flow and a key alone, never a held-out case's file.
describe("the close family's flows", () => {
  const hooksIn = (flow: string): string[] => ['hooks.json', 'harness-answers.json'].map((name) => `evals/dial-skill/${flow}/hooks/${name}`)

  it.each(closeFlowNames)("%s has flow-holdout's keys and settings, and a climb of its own hooks", (flow) => {
    const holdout = stateOf('flow-holdout')
    const state = stateOf(flow)
    expect(keysButClimb(state)).toEqual(keysOf(holdout))
    expect(state.climb).toEqual({ hooks: `evals/dial-skill/${flow}/hooks` })
    for (const key of ['metrics', 'perf_fields', 'goal', 'reps', 'approve_each_round', 'current_round', 'best', 'bases']) {
      expect(isDeepStrictEqual(state[key], holdout[key]), key).toBe(true)
    }
  })

  it.each(closeFlowNames.flatMap((flow) => ['hooks.json', 'harness-answers.json'].map((name): [string, string] => [flow, name])))(
    "%s/hooks/%s is flow-climb's, byte for byte", (flow, name) => {
      const copy = join(evalDir, flow, 'hooks', name)
      expect(existsSync(copy), name).toBe(true)
      expect(readFileSync(copy).equals(readFileSync(join(evalDir, 'flow-climb', 'hooks', name))), name).toBe(true)
    })

  it("hold the pool, the held-out cases, and flow-climb's val cases for the ringing guard", () => {
    const splitsOf = (flow: string) => { const { train_ids, val_ids, test_ids } = stateOf(flow); return [train_ids, val_ids, test_ids] }
    const ids = (bare: string[]): string[] => bare.map((id) => caseId(id, 'claude')).sort()
    expect(splitsOf(CLOSE_FLOWS.pool)).toEqual([ids(poolIds('close', 'train')), ids(poolIds('close', 'val')), []])
    expect(splitsOf(CLOSE_FLOWS.held)).toEqual([[], [], ids(holdoutIds('close'))])
    expect(splitsOf(CLOSE_FLOWS.ring)).toEqual([[], stateOf('flow-climb').val_ids, []])
  })

  it.each(closeFlowNames)("%s lists flow-relayed's files but its cases' and texts', the reminder's, its own cases', sorted, then its hooks, each there and once", (flow) => {
    const shared = (stateOf(RELAYED_POOL_FLOWS.claude).harness_paths as string[])
      .filter((path) => !/^evals\/dial-skill\/(scenarios|flow-relayed)\//.test(path))
    const own = ownScenarioFiles(flow).map((path) => relative(cliDir, path)).sort()
    const listed: string[] = stateOf(flow).harness_paths ?? []
    expect(isDeepStrictEqual(listed, [...withReminder(shared), ...own, ...hooksIn(flow)]), 'harness_paths').toBe(true)
    expect(listed.every((path) => existsSync(join(cliDir, path))), 'every file is there').toBe(true)
    expect(new Set(listed).size, 'each once').toBe(listed.length)
    expect(listed.includes('src/devices/dialSkill.ts'), 'the skill').toBe(false)
  })
})

// The long sessions' flow (docs/plans/2026-12-19-dial-long-sessions-plan.md, Task 11) is a climb flow as the close family's
// are. The runner loads the long modules in a long pass alone (Decision 17), so this flow's list follows them itself.
describe(LONG_FLOW, () => {
  const HOOKS = ['hooks.json', 'harness-answers.json']
  const MODULES = ['longGrade', 'longKeep', 'longRun'].map((name) => `evals/dial-skill/lib/${name}.ts`)

  it("has flow-holdout's keys and settings, and a climb of its own hooks", () => {
    const holdout = stateOf('flow-holdout')
    const state = stateOf(LONG_FLOW)
    expect(keysButClimb(state)).toEqual(keysOf(holdout))
    expect(state.climb).toEqual({ hooks: 'evals/dial-skill/flow-long/hooks' })
    for (const key of ['metrics', 'perf_fields', 'goal', 'reps', 'approve_each_round', 'current_round', 'best', 'bases']) {
      expect(isDeepStrictEqual(state[key], holdout[key]), key).toBe(true)
    }
  })

  it.each(HOOKS)("hooks/%s is flow-climb's, byte for byte", (name) => {
    const copy = join(evalDir, LONG_FLOW, 'hooks', name)
    expect(existsSync(copy), name).toBe(true)
    expect(readFileSync(copy).equals(readFileSync(join(evalDir, 'flow-climb', 'hooks', name))), name).toBe(true)
  })

  it('trains on the 8 cases, and has no val or test', () => {
    const { train_ids, val_ids, test_ids } = stateOf(LONG_FLOW)
    expect([train_ids, val_ids, test_ids]).toEqual([poolIds('long', 'train').map((id) => caseId(id, 'claude')).sort(), [], []])
    expect(train_ids).toHaveLength(8)
  })

  it("lists flow-close's files but its cases' and hooks', the long modules, its own cases', sorted, then its hooks, each there and once", () => {
    const shared = (stateOf(CLOSE_FLOWS.pool).harness_paths as string[]).filter((path) => !/^evals\/dial-skill\/(scenarios|flow-close)\//.test(path))
    const own = ownScenarioFiles(LONG_FLOW).map((path) => relative(cliDir, path)).sort()
    const listed: string[] = stateOf(LONG_FLOW).harness_paths ?? []
    expect(listed).toEqual([...shared, ...MODULES, ...own, ...HOOKS.map((name) => `evals/dial-skill/flow-long/hooks/${name}`)])
    expect(listed.filter((path) => !existsSync(join(cliDir, path)))).toEqual([])
    expect(new Set(listed).size, 'each once').toBe(listed.length)
    expect(listed).not.toContain('src/devices/dialSkill.ts')
  })

  it('lists every file the long modules import', () => {
    const listed: string[] = stateOf(LONG_FLOW).harness_paths ?? []
    const loaded = MODULES.flatMap((path) => [...runnerImports(join(cliDir, path))]).map((path) => relative(cliDir, path))
    expect(loaded).toContain('evals/dial-skill/lib/longKeep.ts')
    expect([...new Set(loaded)].filter((path) => !listed.includes(path))).toEqual([])
  })

  it('no other flow lists a long file', () => {
    const others = readdirSync(evalDir).filter((name) => name.startsWith('flow') && name !== LONG_FLOW && existsSync(join(evalDir, name, '_state.json')))
    expect(others).toContain(CLOSE_FLOWS.pool)
    for (const flow of others) {
      const long = (stateOf(flow).harness_paths as string[]).filter((path) => /\/(lib\/long[A-Z]|scenarios\/long-(train|val)-|flow-long\/)/.test(path))
      expect(long, flow).toEqual([])
    }
  })

  // A copy holds raw paths and whole transcripts (Decision 6).
  it("git ignores a case's copies, and takes its history's rows", () => {
    const ignored = (path: string): boolean => spawnSync('/usr/bin/git', ['check-ignore', '-q', '--no-index', `${LONG_FLOW}/baseline/${path}`], { cwd: evalDir }).status === 0
    expect(ignored('.kept/x')).toBe(true)
    expect(ignored('.kept/long-train-1.claude.crowd/10/kept.json')).toBe(true)
    expect(ignored('history.jsonl')).toBe(false)
  })
})

// What the runner's variantHooks reads from a variant (run-eval.mjs keeps it private): its hooks and the fake's answers.
type Answer = { argv: string[]; stdout?: string; stop?: true }
function variant(name: string): { hooks: Record<string, any[]>; answers: Answer[]; skill: string } {
  const dir = join(evalDir, 'flow', name)
  const json = (file: string) => JSON.parse(readFileSync(join(dir, file), 'utf8'))
  return { hooks: json('hooks.json'), answers: json('harness-answers.json'), skill: readFileSync(join(dir, 'SKILL.md'), 'utf8') }
}
const stopHook = [{ hooks: [{ type: 'command', command: 'harness device claude stop', timeout: 5 }] }]
const isStop = (a: Answer) => a.argv.join(' ') === 'device claude stop'
const blockOf = (answers: Answer[]) => JSON.parse(answers.find(isStop)!.stdout!) as { decision: string; reason: string }

describe('the Stop hook variants', () => {
  it('flow/v5 is v4 with the Stop hook', () => {
    const v4 = variant('v4')
    const v5 = variant('v5')
    expect(v5.hooks).toEqual({ SessionStart: v4.hooks.SessionStart, Stop: stopHook })
    expect(v5.answers.filter((a) => !isStop(a))).toEqual(v4.answers)
    expect(v5.answers.filter(isStop)).toHaveLength(1)
    expect(v5.answers.find(isStop)!.stop).toBe(true)
    expect(v5.skill).toBe(v4.skill)
  })

  it('flow/v6 is v1 with the Stop hook alone', () => {
    const v6 = variant('v6')
    expect(v6.hooks).toEqual({ Stop: stopHook })
    expect(v6.answers).toHaveLength(1)
    expect(isStop(v6.answers[0]) && v6.answers[0].stop).toBe(true)
    expect(v6.skill).toBe(readFileSync(join(evalDir, 'flow', 'v1', 'SKILL.md'), 'utf8'))
  })

  it('answers the Stop hook with the same block in both, one line of the reason', () => {
    const v5 = variant('v5').answers.find(isStop)!.stdout!
    expect(variant('v6').answers.find(isStop)!.stdout).toBe(v5)
    expect(v5.endsWith('\n')).toBe(true)
    expect(v5.slice(0, -1)).not.toContain('\n')
    const block = blockOf(variant('v5').answers)
    expect(Object.keys(block)).toEqual(['decision', 'reason'])
    expect(block.decision).toBe('block')
    expect(block.reason).toMatch(/^[\x20-\x7e]+$/)
    expect(block.reason).not.toMatch(/[<>]/)
    expect(block.reason).toContain('harness device notify')
  })

  it('pairs v5 with v4 and v6 with v1', () => {
    expect(state.bases).toEqual({ v5: 4, v6: 1 })
  })
})

// The climb test set is read only by its own two flows: a lock- case in any other flow's lists would be tuned on, or
// read twice. Ids are read by code, and a failure names the flow and the lock- ids alone.
describe('the climb test set stays in its own flows', () => {
  /** Every string anywhere in a state that is a lock- case's id, whatever list holds it. */
  const lockIdsIn = (value: unknown): string[] => typeof value === 'string'
    ? (value.startsWith('lock-') ? [value] : [])
    : value !== null && typeof value === 'object' ? Object.values(value).flatMap(lockIdsIn) : []

  it('finds a lock- id in any list of a state, nested or not', () => {
    expect(lockIdsIn({ train_ids: ['a.claude'], val_ids: [], test_ids: ['lock-x.claude'], other: { ids: ['lock-y.codex'] } }))
      .toEqual(['lock-x.claude', 'lock-y.codex'])
  })

  const others = readdirSync(evalDir).filter((name) => name.startsWith('flow') && existsSync(join(evalDir, name, '_state.json'))
    && !['flow-climb-test', 'flow-codex-climb-test'].includes(name))
  it.each(others)('%s lists no lock- case', (flow) => {
    expect(lockIdsIn(stateOf(flow)), flow).toEqual([])
  })
})

// stop.ts and start.ts are read as text, not imported: importing them would load the daemon's session code and the CLI's
// config into the kit. A change to a line or to the Claude shape turns these red.
const sourceOf = (name: string): string => readFileSync(join(cliDir, 'src', 'deviceClaude', name), 'utf8')
const answersOf = (dir: string) => JSON.parse(readFileSync(join(dir, 'harness-answers.json'), 'utf8')) as Answer[]
const STOP_REASON = sourceOf('stop.ts').match(/^export const DIAL_STOP_REASON = '(.+)'$/m)?.[1]

// v11 is v10's text and hooks with the Stop answer CLI 0.7.21 ships to Claude Code: the shipped text until v14.
describe('flow/v11, the Claude Code text before v14', () => {
  const v11Dir = join(evalDir, 'flow', 'v11')
  const v10Dir = join(evalDir, 'flow', 'v10')

  it("holds v10's text and hooks, and the Stop answer CLI 0.7.21 ships, word for word", () => {
    expect(readdirSync(v11Dir).sort()).toEqual(['SKILL.md', 'harness-answers.json', 'hooks.json', 'table.md'])
    for (const name of ['SKILL.md', 'hooks.json']) {
      expect(readFileSync(join(v11Dir, name)).equals(readFileSync(join(v10Dir, name))), name).toBe(true)
    }
    expect(STOP_REASON, 'DIAL_STOP_REASON').toBeDefined()
    const v10 = answersOf(v10Dir)
    expect(v10.filter(isStop)).toHaveLength(1)
    const stdout = JSON.stringify({ hookSpecificOutput: { hookEventName: 'Stop', additionalContext: STOP_REASON } }) + '\n'
    const expected = v10.map((answer) => (isStop(answer) ? { ...answer, stdout } : answer))
    expect(isDeepStrictEqual(answersOf(v11Dir), expected), 'harness-answers.json').toBe(true)
  })

  it("is in flow's harness paths", () => {
    for (const name of ['hooks.json', 'harness-answers.json']) {
      expect(state.harness_paths.includes(`evals/dial-skill/flow/v11/${name}`), name).toBe(true)
    }
  })
})

// flow-climb-test is a climb flow: its baseline and the staged best run its climb hooks, which must be the climb's own,
// the hooks that ship (flow/v14's answers, climbFlows.spec.ts), or the test would compare Stop texts the climb never
// measured, and the runner would refuse the staged best (PM, 2026-12-08). Buffer.equals: a failure names the file alone.
describe("flow-climb-test's climb hooks", () => {
  it.each(['hooks.json', 'harness-answers.json'])("hooks/%s is flow-climb's, byte for byte, listed in its harness paths", (name) => {
    const test = stateOf('flow-climb-test')
    expect(test.climb?.hooks).toBe('evals/dial-skill/flow-climb-test/hooks')
    const file = join(cliDir, 'evals/dial-skill/flow-climb-test/hooks', name)
    expect(existsSync(file), name).toBe(true)
    expect(readFileSync(file).equals(readFileSync(join(evalDir, 'flow-climb', 'hooks', name))), name).toBe(true)
    expect(test.harness_paths.includes(`evals/dial-skill/flow-climb-test/hooks/${name}`), name).toBe(true)
  })
})

// The climb's best (#4819) is the text Claude Code ships.
describe("flow-climb/v3, the climb's best, the shipped Claude Code text", () => {
  it('holds the shipped Claude Code text', () => {
    expect(readFileSync(join(evalDir, 'flow-climb', 'v3', 'SKILL.md'), 'utf8') === DIAL_SKILLS.claude, 'SKILL.md is the shipped text').toBe(true)
  })

  // Only the text changes: v3 was measured with the SessionStart line and the Stop answer CLI ships, flow/v14's (below).
  it.each(['hooks.json', 'harness-answers.json'])('ran with flow/v14\'s %s, byte for byte', (name) => {
    expect(readFileSync(join(evalDir, 'flow-climb', 'v3', name)).equals(readFileSync(join(evalDir, 'flow', 'v14', name))), name).toBe(true)
  })
})

// v14 is the text that rings every need (docs/plans/2026-12-08-dial-needs-list-design.md), shipped until the climb's v3,
// with v11's hooks and the answers CLI ships: the SessionStart line with "or give", and the Stop answer whose reason the
// fake prints on an ask and beside the reminder of the open cards, in stopOutput's Claude Code form.
describe("flow/v14, the Claude Code text before the climb's v3, with the answers CLI ships", () => {
  const v14Dir = join(evalDir, 'flow', 'v14')

  it('holds the SessionStart line and the Stop answer CLI ships, with the reminder', () => {
    expect(readdirSync(v14Dir).sort()).toEqual(['SKILL.md', 'change.md', 'harness-answers.json', 'hooks.json', 'table.md'])
    expect(readFileSync(join(v14Dir, 'hooks.json')).equals(readFileSync(join(evalDir, 'flow', 'v11', 'hooks.json'))), 'hooks.json').toBe(true)
    const start = sourceOf('start.ts')
    const line = start.match(/^export const DIAL_START_LINE = '(.+)'$/m)?.[1]
    expect(line, 'DIAL_START_LINE').toBeDefined()
    expect(start).toMatch(/const START_LINES: Record<DialEngine, string> = \{ claude: DIAL_START_LINE, codex: CODEX_START_LINE \}/)
    expect(start).toMatch(/return JSON\.stringify\(\{ hookSpecificOutput: \{ hookEventName: 'SessionStart', additionalContext: START_LINES\[engine\] \} \}\)/)
    expect(STOP_REASON, 'DIAL_STOP_REASON').toBeDefined()
    expect(sourceOf('stop.ts')).toMatch(
      /engine === 'claude'\s*\?\s*JSON\.stringify\(\{ hookSpecificOutput: \{ hookEventName: 'Stop', additionalContext: line \} \}\)/,
    )
    const expected = [
      { argv: ['device', 'claude', 'start'], stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: line } }) + '\n' },
      { argv: ['device', 'claude', 'stop'], stop: true, remind: true, reason: STOP_REASON },
    ]
    expect(isDeepStrictEqual(answersOf(v14Dir), expected), 'harness-answers.json').toBe(true)
  })

  it("is in flow's harness paths", () => {
    for (const name of ['hooks.json', 'harness-answers.json']) {
      expect(state.harness_paths.includes(`evals/dial-skill/flow/v14/${name}`), name).toBe(true)
    }
  })
})
