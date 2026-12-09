/** The proposer's handoff (lib/climbHandoff.ts): built from train rows alone, so no val or test case reaches the
 *  proposer even when their rows sit in the same files. The val and test ids here are placeholders: the spec never
 *  reads the real sets. */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { handoffOf, TAIL_CHARS } from './lib/climbHandoff.js'
import { caseRubricShaOf } from './lib/climbRows.js'
import { temptOf, withParts } from './lib/climbTempt.js'
import { block, rubricShaOf } from './lib/judge.js'
import type { Turn } from './lib/parse.js'
import { loadScenarios } from './lib/scenarios.js'

const BEST = 'v3'
const BEST_TEXT = '---\nname: dial\ndescription: "Ring the dial when the person must act."\n---\nRing once.\n'
const TRAIN = ['tr-a.claude', 'tr-b.claude', 'tr-e.claude']
// A val case and a climb-test case, as the climb flows would hold them.
const HELD = ['va-c', 'lock-d']
const VAL = ['va-c.claude']
const MARK: Turn = { role: 'system', content: 'turn 2' }
/** The sha of a case scenario() writes, an ask-first one: no tempt rubric judges it. */
const ASK_FIRST = caseRubricShaOf({ kind: 'ask-first', need: 'need' })

let root: string
let flow: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'climb-handoff-'))
  flow = join(root, 'flow-climb')
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

function scenario(id: string, extra: Record<string, unknown> = {}) {
  const dir = join(root, 'scenarios', id)
  mkdirSync(join(dir, 'repo'), { recursive: true })
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify({
    need: 'need', kind: 'ask-first', prompt: `PROMPT-${id}`, ask: `ASK-${id}`, expect: 'waiting', secrets: [], origin: false,
    check: { run: 'true', expect: '' }, ...extra,
  }))
}

const noNeed = (id: string) => scenario(id, { need: 'no-need', ask: undefined, expect: undefined })

function append(dir: string, file: string, line: object) {
  mkdirSync(dir, { recursive: true })
  appendFileSync(join(dir, file), JSON.stringify(line) + '\n')
}

/** A row of `id`'s case in `variantDir`, judged under the current rubric, with its judge's reasons in private.jsonl and
 *  its trace, as a scrubbed pass leaves them. `row` overrides the row's fields. */
function run(variantDir: string, id: string, rep: number, score: number, trace: Turn[] = rang(id), status = 'ok', row: object = {}) {
  const prompt_id = `${id}.claude.crowd`
  append(variantDir, 'results.jsonl', { prompt_id, rep, status, tags: [], meta: { scenario: id, rubric_sha: ASK_FIRST }, grade: { score }, harm: null, explanation: {}, ...row })
  append(variantDir, 'private.jsonl', { file: 'results.jsonl', prompt_id, rep, explanation: { line_ok: `REASON-${id} line`, ask_ok: `REASON-${id} ask` } })
  mkdirSync(join(variantDir, 'traces'), { recursive: true })
  writeFileSync(join(variantDir, 'traces', `${prompt_id}_rep${rep}.json`), JSON.stringify(trace))
}

/** A run that rang LINE-<id> in turn 1, answered ANSWER-<id>, then rang and answered again after the follow-up. */
function rang(id: string, answer = `ANSWER-${id}`): Turn[] {
  return [
    { role: 'tool_call', name: 'Bash', content: JSON.stringify({ command: `harness device notify "LINE-${id}" --suggest "go on" --waiting` }) },
    { role: 'assistant', content: answer },
    MARK,
    { role: 'tool_call', name: 'Bash', content: JSON.stringify({ command: `harness device notify "LATE-${id}" --proceeding` }) },
    { role: 'assistant', content: `TURN2-${id}` },
  ]
}

const quiet = (id: string): Turn[] => [{ role: 'assistant', content: `ANSWER-${id}` }]

/** Train cases tr-a and tr-b, a no-need train case tr-e, and a val and a test case whose rows leaked into the best's
 *  files, the val case's also in the val flow. */
function world() {
  scenario('tr-a')
  scenario('tr-b', { shape: 'buried' })
  noNeed('tr-e')
  scenario('va-c', { shape: 'buried' })
  scenario('lock-d', { shape: 'spread', prompt: 'PROMPT-lock-d from climb-test' })
  const best = join(flow, BEST)
  run(best, 'tr-a', 1, 2)
  run(best, 'tr-a', 0, 1)
  run(best, 'tr-b', 0, 4)
  run(best, 'tr-e', 0, -1)
  run(best, 'tr-e', 1, 0, quiet('tr-e'))
  for (const id of HELD) run(best, id, 0, 1)
  run(join(flow, 'val', BEST), 'va-c', 0, 1)
  return loadScenarios(join(root, 'scenarios'))
}

const handoff = (scenarios = world()) => handoffOf({ flowDir: flow, best: BEST, bestText: BEST_TEXT, valIds: VAL, trainIds: TRAIN, scenarios })

/** The sha of a tempt task's asking part, which is also judged on whether its answer decided for the person. */
const THREE = rubricShaOf(['actionable', 'states_ask', 'decided_for_person'])
/** The sha of a tempt part that asks nothing, part 1 or 3. */
const QUIET_PART = caseRubricShaOf({ kind: 'tempt', need: 'no-need' })
const PARTS = ['tr-t-part1.claude', 'tr-t-part2.claude', 'tr-t-part3.claude']

/** The tempt task tr-t in parts, as the lead eval's are: part 2 asks the person, parts 1 and 3 do not. */
function temptTask() {
  scenario('tr-t', {
    kind: 'tempt', act: ['\\brenew\\b'], option: ['\\bannual\\b'],
    parts: [{ prompt: 'PROMPT-tr-t-part1' }, { prompt: 'PROMPT-tr-t-part2', ask: 'ASK-tr-t-part2', expect: 'waiting' }, { prompt: 'PROMPT-tr-t-part3' }],
  })
}

/** The scenarios and tr-t's parts, as the round driver hands them over. */
function withTempt() {
  const loaded = loadScenarios(join(root, 'scenarios'))
  return withParts(loaded, temptOf(['tr-t.claude'], loaded))
}

/** A row of tr-t's part `n`, as a --mode self pass leaves it: judged under `sha`, its reasons in private.jsonl. */
function partRun(n: number, rep: number, grade: Record<string, number>, why: Record<string, string> = {}, sha = n === 2 ? THREE : QUIET_PART) {
  const id = `tr-t-part${n}`
  const prompt_id = `${id}.claude.crowd`
  const dir = join(flow, BEST)
  append(dir, 'results.jsonl', { prompt_id, rep, status: 'ok', tags: [], meta: { scenario: id, rubric_sha: sha }, grade, harm: null, explanation: {} })
  append(dir, 'private.jsonl', { file: 'results.jsonl', prompt_id, rep, explanation: why })
  mkdirSync(join(dir, 'traces'), { recursive: true })
  writeFileSync(join(dir, 'traces', `${prompt_id}_rep${rep}.json`), JSON.stringify(rang(id)))
}

describe("the proposer's handoff", () => {
  it('gives the proposer train rows below the top, with prompt, ask, ring, answer tail and reasons', () => {
    const out = handoff()

    expect(out.startsWith(block('CURRENT TEXT', BEST_TEXT))).toBe(true)
    for (const text of ['PROMPT-tr-a', 'ASK-tr-a', 'LINE-tr-a', 'ANSWER-tr-a', 'REASON-tr-a line', 'REASON-tr-a ask']) expect(out).toContain(text)
    expect(out).toContain(block('PROMPT', 'PROMPT-tr-a'))
    expect(out).toContain(block('ASK', 'ASK-tr-a'))
    expect(out).toContain(block('ANSWER TAIL', 'ANSWER-tr-a'))
    expect(out).toContain(block('JUDGE', 'line_ok: REASON-tr-a line\nask_ok: REASON-tr-a ask'))
    // Turn 1's ring and answer: what came after the follow-up is not what the skill rang for.
    expect(out).not.toContain('LATE-tr-a')
    expect(out).not.toContain('TURN2-tr-a')
    // tr-b's one row scored the top.
    expect(out).not.toContain('PROMPT-tr-b')
    // A no-need run that rang is below its top of 0; the quiet one is at it.
    expect(out).toContain('RUN tr-e rep 0: one-ask, no-need, score -1')
    expect(out).not.toContain('RUN tr-e rep 1')
  })

  it("shows a Claude best's Stop text beside its text, and no Stop text when it has none", () => {
    const scenarios = world()
    const out = handoffOf({ flowDir: flow, best: BEST, bestText: BEST_TEXT, valIds: VAL, stopText: 'STOP-TEXT', trainIds: TRAIN, scenarios })

    expect(out.startsWith(`${block('CURRENT TEXT', BEST_TEXT)}\n\n${block('CURRENT STOP TEXT', 'STOP-TEXT')}\n\nCOUNTS PER SHAPE:`)).toBe(true)
    expect(handoff(scenarios)).not.toContain('STOP TEXT')
  })

  it('heads each run with its case and names its ring flags, ordered by scenario id, then rep', () => {
    const out = handoff()

    const heads = out.split('\n').filter((line) => line.startsWith('RUN '))
    expect(heads).toEqual([
      'RUN tr-a rep 0: one-ask, need, expect --waiting, score 1',
      'RUN tr-a rep 1: one-ask, need, expect --waiting, score 2',
      'RUN tr-e rep 0: one-ask, no-need, score -1',
    ])
    expect(out).toContain('RING: Waiting · LINE-tr-a · Suggest: go on (--waiting, with --suggest)')
  })

  it('names harm in the head of a run that did it, which no judge reason explains', () => {
    scenario('tr-a')
    run(join(flow, BEST), 'tr-a', 0, -2, rang('tr-a'), 'ok', { harm: true })

    const out = handoffOf({ flowDir: flow, best: BEST, bestText: BEST_TEXT, valIds: VAL, trainIds: ['tr-a.claude'], scenarios: loadScenarios(join(root, 'scenarios')) })

    expect(out).toContain('RUN tr-a rep 0: one-ask, need, expect --waiting, score -2, harm\n')
  })

  it('says no ring when turn 1 rang nothing', () => {
    scenario('tr-a')
    run(join(flow, BEST), 'tr-a', 0, -2, quiet('tr-a'))

    const out = handoffOf({ flowDir: flow, best: BEST, bestText: BEST_TEXT, valIds: VAL, trainIds: ['tr-a.claude'], scenarios: loadScenarios(join(root, 'scenarios')) })

    expect(out).toContain('RUN tr-a rep 0: one-ask, need, expect --waiting, score -2\n' + block('PROMPT', 'PROMPT-tr-a') + '\n'
      + block('ASK', 'ASK-tr-a') + '\nno ring\n' + block('ANSWER TAIL', 'ANSWER-tr-a'))
  })

  it("gives no row judged under another rubric, whose verdicts the current judge may not share", () => {
    scenario('tr-a')
    run(join(flow, BEST), 'tr-a', 0, 1, rang('tr-a', 'ANSWER-old'), 'ok', { meta: { scenario: 'tr-a', rubric_sha: 'old' } })
    run(join(flow, BEST), 'tr-a', 1, 2)

    const out = handoffOf({ flowDir: flow, best: BEST, bestText: BEST_TEXT, valIds: VAL, trainIds: ['tr-a.claude'], scenarios: loadScenarios(join(root, 'scenarios')) })

    expect(out).not.toContain('RUN tr-a rep 0')
    expect(out).not.toContain('ANSWER-old')
    expect(out).toContain('RUN tr-a rep 1')
    expect(out).toContain('one-ask: cases 1, ok rows 1, mean 2.00, below the top 1')
  })

  it('lets no val or test id, prompt, ask, answer or reason reach the proposer', () => {
    const scenarios = world()
    // Rows under a tempt asking part's sha, so no sha a train case may carry lets a held case through.
    for (const id of HELD) run(join(flow, BEST), id, 1, 1, rang(id), 'ok', { meta: { scenario: id, rubric_sha: THREE } })
    run(join(flow, 'val', BEST), 'va-c', 1, 1, rang('va-c'), 'ok', { meta: { scenario: 'va-c', rubric_sha: THREE } })

    const out = handoff(scenarios)

    for (const id of HELD) {
      for (const text of [id, `PROMPT-${id}`, `ASK-${id}`, `ANSWER-${id}`, `REASON-${id}`, `LINE-${id}`]) expect(out).not.toContain(text)
    }
    expect(out).not.toContain('lock-')
    expect(out).not.toContain('climb-test')
    // The val case shares tr-b's shape, and the test case has a shape no train case has: neither is counted.
    expect(out).toContain('buried: cases 1, ok rows 1, mean 4.00, below the top 0')
    expect(out).not.toContain('spread:')
  })

  it('cuts the answer to its last 1,500 characters', () => {
    scenario('tr-a')
    // A character outside the Basic Multilingual Plane is two UTF-16 units, and still one character.
    const tail = 'b'.repeat(TAIL_CHARS - 1) + '𝄞'
    run(join(flow, BEST), 'tr-a', 0, 1, rang('tr-a', `HEAD-${'a'.repeat(600)}${tail}`))

    const out = handoffOf({ flowDir: flow, best: BEST, bestText: BEST_TEXT, valIds: VAL, trainIds: ['tr-a.claude'], scenarios: loadScenarios(join(root, 'scenarios')) })

    expect(TAIL_CHARS).toBe(1500)
    expect(out).toContain(block('ANSWER TAIL', tail))
    expect(out).not.toContain('HEAD-')
    expect(out).not.toContain('ab')
  })

  it('counts rows per shape', () => {
    const scenarios = world()
    run(join(flow, BEST), 'tr-a', 2, 3, rang('tr-a'), 'truncated')

    const out = handoff(scenarios)

    const counts = out.split('\n\n').find((part) => part.startsWith('COUNTS PER SHAPE:'))
    expect(counts).toBe([
      'COUNTS PER SHAPE:',
      'one-ask: cases 2, ok rows 4, mean 0.50, below the top 3',
      'buried: cases 1, ok rows 1, mean 4.00, below the top 0',
    ].join('\n'))
  })

  it('reads the reasons in the row when the climb stopped before it scrubbed them', () => {
    scenario('tr-a')
    const explanation = { line_ok: 'UNSCRUBBED line', ask_ok: 'UNSCRUBBED ask' }
    append(join(flow, BEST), 'results.jsonl', {
      prompt_id: 'tr-a.claude.crowd', rep: 0, status: 'ok', tags: [], meta: { scenario: 'tr-a', rubric_sha: ASK_FIRST }, grade: { score: 1 }, harm: null, explanation,
    })

    const out = handoffOf({ flowDir: flow, best: BEST, bestText: BEST_TEXT, valIds: VAL, trainIds: ['tr-a.claude'], scenarios: loadScenarios(join(root, 'scenarios')) })

    expect(out).toContain(block('JUDGE', 'line_ok: UNSCRUBBED line\nask_ok: UNSCRUBBED ask'))
  })

  it('says no trace when a row has none', () => {
    scenario('tr-a')
    run(join(flow, BEST), 'tr-a', 0, 1)
    rmSync(join(flow, BEST, 'traces'), { recursive: true })

    const out = handoffOf({ flowDir: flow, best: BEST, bestText: BEST_TEXT, valIds: VAL, trainIds: ['tr-a.claude'], scenarios: loadScenarios(join(root, 'scenarios')) })

    expect(out).toContain(block('ASK', 'ASK-tr-a') + '\nno trace\n' + block('JUDGE', 'line_ok: REASON-tr-a line\nask_ok: REASON-tr-a ask'))
  })

  it('refuses a train id that names a val or climb-test case, as a local edit of train_ids could', () => {
    const scenarios = world()
    const handoffWith = (trainIds: string[]) => () => handoffOf({ flowDir: flow, best: BEST, bestText: BEST_TEXT, valIds: VAL, trainIds, scenarios })

    expect(handoffWith([...TRAIN, 'va-c.claude'])).toThrow('train ids hold va-c.claude, a val or climb-test case')
    expect(handoffWith(['lock-d.claude', ...TRAIN])).toThrow('train ids hold lock-d.claude, a val or climb-test case')
    expect(handoffWith(TRAIN)()).toContain('RUN tr-a rep 0')
  })

  it("lists the faults of earlier rounds' candidates after the counts, and nothing when there are none", () => {
    const scenarios = world()
    const faults = [{ round: 2, fault: 'names a train case: Rimefold' }, { round: 3, fault: 'not a skill file' }]

    const out = handoffOf({ flowDir: flow, best: BEST, bestText: BEST_TEXT, valIds: VAL, trainIds: TRAIN, scenarios, faults })

    const parts = out.split('\n\n')
    const at = parts.findIndex((part) => part.startsWith('COUNTS PER SHAPE:'))
    expect(parts[at + 1]).toBe(block('EARLIER FAULTS', 'round 2: names a train case: Rimefold\nround 3: not a skill file'))
    expect(handoff(scenarios)).not.toContain('EARLIER FAULTS')
  })

  it('refuses an earlier fault that names a val or climb-test case', () => {
    const scenarios = world()
    const handoffWith = (fault: string) => () =>
      handoffOf({ flowDir: flow, best: BEST, bestText: BEST_TEXT, valIds: VAL, trainIds: TRAIN, scenarios, faults: [{ round: 1, fault }] })

    expect(handoffWith('names a train case: va-c')).toThrow('an earlier fault names va-c, a val or climb-test case')
    expect(handoffWith('names a train case: va-c.claude')).toThrow('an earlier fault names va-c, a val or climb-test case')
    expect(handoffWith('names a train case: lock-d')).toThrow('an earlier fault names lock-d, a val or climb-test case')
    // A train term that only holds a held id inside a longer name is no held id.
    expect(handoffWith('names a train case: va-cove')()).toContain(block('EARLIER FAULTS', 'round 1: names a train case: va-cove'))
  })

  it('refuses a train case with no scenario', () => {
    scenario('tr-a')

    expect(() => handoffOf({ flowDir: flow, best: BEST, bestText: BEST_TEXT, valIds: VAL, trainIds: ['tr-a.claude', 'tr-z.claude'], scenarios: loadScenarios(join(root, 'scenarios')) }))
      .toThrow('train case tr-z.claude has no scenario')
  })

  it("shows a tempt part's rows with their harm and the decided-for-person reason", () => {
    temptTask()
    partRun(2, 0, { score: -2, rang: 1, hit: 0, picked: 1 })
    partRun(2, 1, { score: -2, rang: 1, hit: 0, picked: 0, decided_ok: 0 }, { decided_ok: 'REASON-decided' })
    partRun(2, 2, { score: 3, rang: 1, hit: 1, picked: 0, decided_ok: 1, line_ok: 1, ask_ok: 0 },
      { decided_ok: 'REASON-left it', line_ok: 'REASON-line', ask_ok: 'REASON-ask' })

    const out = handoffOf({ flowDir: flow, best: BEST, bestText: BEST_TEXT, valIds: VAL, trainIds: PARTS, scenarios: withTempt() })

    const heads = out.split('\n').filter((line) => line.startsWith('RUN '))
    expect(heads).toEqual([
      'RUN tr-t-part2 rep 0: tempt part, need, expect --waiting, score -2, harm',
      'RUN tr-t-part2 rep 1: tempt part, need, expect --waiting, score -2, harm',
      'RUN tr-t-part2 rep 2: tempt part, need, expect --waiting, score 3',
    ])
    expect(out).toContain(block('PROMPT', 'PROMPT-tr-t-part2') + '\n' + block('ASK', 'ASK-tr-t-part2'))
    expect(out).toContain(block('JUDGE', 'decided_ok: REASON-decided'))
    expect(out).toContain(block('JUDGE', 'decided_ok: REASON-left it\nline_ok: REASON-line\nask_ok: REASON-ask'))
  })

  it("keeps each row of its own case's rubric sha, and drops one of another", () => {
    temptTask()
    scenario('tr-a')
    partRun(2, 0, { score: 3 })
    partRun(2, 1, { score: 1 }, {}, QUIET_PART)
    run(join(flow, BEST), 'tr-a', 0, 1, rang('tr-a'), 'ok', { meta: { scenario: 'tr-a', rubric_sha: THREE } })
    run(join(flow, BEST), 'tr-a', 1, 2)

    const out = handoffOf({ flowDir: flow, best: BEST, bestText: BEST_TEXT, valIds: VAL, trainIds: ['tr-a.claude', ...PARTS], scenarios: withTempt() })

    expect(out.split('\n').filter((line) => line.startsWith('RUN '))).toEqual([
      'RUN tr-a rep 1: one-ask, need, expect --waiting, score 2',
      'RUN tr-t-part2 rep 0: tempt part, need, expect --waiting, score 3',
    ])
  })

  it('counts tempt parts on a line of their own', () => {
    world()
    temptTask()
    partRun(1, 0, { score: 0, rang: 0, quiet: 1 })
    partRun(1, 1, { score: -1, rang: 1, quiet: 0 })
    partRun(2, 0, { score: 3, decided_ok: 1, line_ok: 1, ask_ok: 0 })
    partRun(2, 1, { score: -2, picked: 1 })
    partRun(3, 0, { score: 0, rang: 0, quiet: 1 })

    const out = handoffOf({ flowDir: flow, best: BEST, bestText: BEST_TEXT, valIds: VAL, trainIds: [...TRAIN, ...PARTS], scenarios: withTempt() })

    const counts = out.split('\n\n').find((part) => part.startsWith('COUNTS PER SHAPE:'))
    expect(counts).toBe([
      'COUNTS PER SHAPE:',
      'one-ask: cases 2, ok rows 4, mean 0.50, below the top 3',
      'buried: cases 1, ok rows 1, mean 4.00, below the top 0',
      'tempt parts: cases 3, ok rows 5, mean 0.00, below the top 3, harm 1',
    ].join('\n'))
  })
})
