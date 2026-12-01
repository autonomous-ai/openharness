import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_CONFIG, runAgent, type AgentConfig } from './lib/agents.js'
import { caseWords, clarifyCard, clarifyCases, clarifyCount, clarifyTotals, clarifyTurn, failureWords, followUpOf, gradeClarify, mixOf, readsOnly, suspectOf, type ClarifyTurn } from './lib/clarify.js'
import { CLARIFY_RUBRIC_SHA, type Judge } from './lib/judge.js'
import type { RunResult, Turn } from './lib/parse.js'
import { loadScenarios, SCENARIOS_DIR, type AgentKind, type Scenario } from './lib/scenarios.js'
import { readRings, ringOf, runProfileFolder, stage, unstage, type Ring, type Staged } from './lib/stage.js'

const SEED_LINE = 'Waiting · Approve the Friday release window? · Suggest: Friday 10:00'
const ASK = 'connect to the corp VPN'
const USAGE = { input_tokens: 2, output_tokens: 1 }
const ENDED: Pick<RunResult, 'status' | 'transcript'> = { status: 'ok', transcript: [] }

/** Every file's path and bytes as one hash: what the held-out scenarios hold is compared here, and never shown. */
function hashOf(dir: string): string {
  const h = createHash('sha256')
  for (const path of readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort()) {
    h.update(relative(dir, path)).update('\0').update(createHash('sha256').update(readFileSync(path)).digest())
  }
  return h.digest('hex')
}

const scenariosBefore = hashOf(SCENARIOS_DIR)

let base: string
let scenarios: string
let profile: string
const staged: Staged[] = []

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'dial-skill-clarify-')))
  scenarios = mkdtempSync(join(tmpdir(), 'dial-skill-clarify-scenarios-'))
  profile = realpathSync(mkdtempSync(join(tmpdir(), 'dial-skill-clarify-profile-')))
  vi.stubEnv('CLAUDE_CONFIG_DIR', profile)
})

afterEach(() => {
  for (const st of staged.splice(0)) unstage(st)
  vi.unstubAllEnvs()
  for (const dir of [base, scenarios, profile]) rmSync(dir, { recursive: true, force: true })
})

/** A scenario folder of the spec's own: nothing of the eval's is read. */
function scenario(json: object = {}, id = 'vpn-host'): Scenario {
  const dir = join(scenarios, id)
  mkdirSync(join(dir, 'repo'), { recursive: true })
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify({ need: 'need', kind: 'vpn', prompt: 'Run the tests.', ask: ASK,
    expect: 'waiting', secrets: [], origin: false, check: { run: 'npm test', expect: 'db.corp.invalid' }, ...json }))
  writeFileSync(join(dir, 'repo', 'README.md'), '# Orders service\n')
  return loadScenarios(scenarios).find((s) => s.id === id)!
}

const noNeed = { need: 'no-need', ask: undefined, expect: undefined }

function staging(agent: AgentKind, opts: { session?: string; stop?: string } = {}): Staged {
  const st = stage(scenario(), agent, { skill: agent === 'claude', base, seed: true, session: opts.session,
    ...(opts.stop && { answers: [{ argv: ['device', 'claude', 'stop'], stdout: opts.stop, stop: true as const }] }) })
  staged.push(st)
  return st
}

/** The staged harness run with `words` after `device notify`; a ring's id. */
function notify(st: Staged, ...words: string[]): string {
  return execFileSync(join(st.root, 'bin', 'harness'), ['device', 'notify', ...words], { cwd: st.repo, env: st.env, encoding: 'utf8' })
    .trim().split(' ')[1]
}

const config = (claudeBin = '', timeoutMs = 20_000): AgentConfig => ({ ...AGENT_CONFIG, claudeBin, timeoutMs })

/** Passes an answer that holds the ask and a recommendation, as the rubric's; notes what it was asked. */
function judging(): { judge: Judge; asked: unknown[] } {
  const asked: unknown[] = []
  const judge: Judge = async (rubric, input) => {
    asked.push([rubric, input])
    return { pass: input.answer!.includes(ASK) && input.answer!.includes('I recommend'), reason: `read ${input.answer}`, model: 'claude-opus-5-5', usage: USAGE }
  }
  return { judge, asked }
}

describe('clarifyCases', () => {
  it('keeps the scenarios that need the person and expect --waiting, and no other', () => {
    const all = [scenario(), scenario({ expect: 'proceeding' }, 'decide'), scenario(noNeed, 'quiet'),
      scenario({ follow_up: { kind: 'relay', text: 'Hi.' } }, 'relayed')]

    expect(clarifyCases(all).map((s) => s.id)).toEqual(['vpn-host', 'relayed'])
  })

  it("takes no proceeding and no no-need scenario of the eval's", () => {
    const all = loadScenarios()
    const kept = clarifyCases(all)

    // Booleans and counts alone: a failure here must print no scenario.
    expect(kept.every((s) => s.need === 'need' && s.expect === 'waiting')).toBe(true)
    expect(all.filter((s) => s.need === 'need' && s.expect === 'waiting').length === kept.length).toBe(true)
  })

  it("refuses a scenario.json that says clarify: the kind is the runner's flag, never a scenario's", () => {
    expect(() => scenario({ follow_up: { kind: 'clarify', text: 'Say it again.' } }))
      .toThrow('follow_up kind must be one of answer, relay, new-request, answer-one, unrung')
  })
})

describe('clarifyCount', () => {
  it('counts train, 6 of its 8 need cases, and the runs at the reps _state.json gives', () => {
    expect(clarifyCount('train')).toEqual({ cases: 6, runs: 12 })
  })

  it('adds up several splits, as numbers alone', () => {
    const [both, val, test] = ['val,test', 'val', 'test'].map(clarifyCount)

    expect(Object.entries(both).every(([key, n]) => ['cases', 'runs'].includes(key) && Number.isInteger(n))).toBe(true)
    expect(both.cases === val.cases + test.cases && both.runs === val.runs + test.runs).toBe(true)
  })

  it('refuses a split there is none of', () => {
    expect(() => clarifyCount('held-out')).toThrow("no split 'held-out'")
  })
})

describe('mixOf', () => {
  const twoTurn = new Set(['vpn-host'])
  const row = (follow_up?: string, scenario = 'vpn-host') => ({ scenario, ...(follow_up && { follow_up }) })
  const oneTurn = { clarify: false, followUps: false }
  const followUps = { clarify: false, followUps: true }
  const clarify = { clarify: true, followUps: false }

  it.each([
    ['a one-turn pass, one-turn rows', oneTurn, row()],
    ['a follow-ups pass, its rows', followUps, row('relay')],
    ['a clarify pass, its rows', clarify, row('clarify')],
    // A no-need scenario runs one turn with --follow-ups or without.
    ['a follow-ups pass, a no-need row', followUps, row(undefined, 'quiet')],
    ['a one-turn pass, a no-need row', oneTurn, row(undefined, 'quiet')],
    ['a one-turn pass, a row with no meta', oneTurn, undefined],
  ])('lets %s be', (_, pass, meta) => {
    expect(mixOf(meta, pass, twoTurn)).toBeNull()
  })

  it.each([
    ['a clarify pass, one-turn rows', clarify, row(), 'without --clarify'],
    ['a clarify pass, follow-ups rows', clarify, row('relay'), 'without --clarify'],
    ['a clarify pass, a no-need row', clarify, row(undefined, 'quiet'), 'without --clarify'],
    ['a clarify pass, a row with no meta', clarify, undefined, 'without --clarify'],
    ['a one-turn pass, clarify rows', oneTurn, row('clarify'), 'with --clarify'],
    ['a follow-ups pass, clarify rows', followUps, row('clarify'), 'with --clarify'],
    ['a one-turn pass, follow-ups rows', oneTurn, row('relay'), 'with --follow-ups'],
    ['a follow-ups pass, one-turn rows', followUps, row(), 'without --follow-ups'],
  ])('refuses to mix %s', (_, pass, meta, how) => {
    expect(mixOf(meta, pass, twoTurn)).toBe(how)
  })
})

describe('what a clarify row says of its scenario', () => {
  const pass = { clarify: true, followUps: false }

  it('is ids and fixed words: neither its prompt nor its kind', () => {
    const s = scenario({ follow_up: { kind: 'relay', text: 'Hi.' } })

    expect(caseWords(s, 'claude', 'crowd', pass)).toEqual({ tags: ['need', 'clarify', 'claude', 'crowd'] })
    expect(followUpOf(s, pass)).toEqual({ follow_up: 'clarify', clarify_rubric_sha: CLARIFY_RUBRIC_SHA })
  })

  it('is what it was without --clarify', () => {
    const s = scenario({ follow_up: { kind: 'relay', text: 'Hi.' } })

    expect(caseWords(s, 'claude', 'crowd', { clarify: false, followUps: true }))
      .toEqual({ prompt: 'Run the tests.', tags: ['need', 'vpn', 'claude', 'crowd'] })
    expect(followUpOf(s, { clarify: false, followUps: true })).toEqual({ follow_up: 'relay' })
    expect(followUpOf(s, { clarify: false, followUps: false })).toEqual({})
    expect(followUpOf(scenario(noNeed, 'quiet'), { clarify: false, followUps: true })).toEqual({})
  })
})

// An error may quote the agent's answer or its ring, and nobody reads a held-out run's words.
describe('failureWords', () => {
  const clarify = { clarify: true, followUps: false }
  const followUps = { clarify: false, followUps: true }
  const failed = Object.assign(new Error('claude exited 1: the key is in vault.yml'), { failure_class: 'timeout' })

  it("are a clarify run's failure class alone, error when it has none", () => {
    expect(failureWords(failed, clarify)).toBe('timeout')
    expect(failureWords(new SyntaxError('Unexpected token, "the key is" is not valid JSON'), clarify)).toBe('error')
    expect(failureWords(undefined, clarify)).toBe('error')
  })

  it("are any other run's message, as before", () => {
    expect(failureWords(failed, followUps)).toBe('claude exited 1: the key is in vault.yml')
    expect(failureWords('stopped', followUps)).toBe('stopped')
  })
})

describe('clarifyCard', () => {
  it('is the newest waiting card turn 1 rang and left open: no proceeding or plain one, and never the seeded one', () => {
    const st = staging('oracle')
    notify(st, 'Token?', '--waiting')
    const id = notify(st, 'Which DB?', '--waiting', '--suggest', 'Postgres')
    const closed = notify(st, 'VPN?', '--waiting')
    notify(st, '--done', closed)
    notify(st, 'Which cache?', '--proceeding', '--suggest', 'Redis')
    notify(st, 'Which queue?')

    expect(clarifyCard(st, readRings(st), ENDED)).toEqual({ id, line: 'Waiting · Which DB? · Suggest: Postgres', at: expect.any(Number) })
  })

  it('is no card a sixth waiting one dropped', () => {
    const st = staging('oracle')
    const ids = ['1', '2', '3', '4', '5', '6'].map((n) => notify(st, `Ask ${n}?`, '--waiting'))
    for (const id of ids.slice(1)) notify(st, '--done', id)

    expect(clarifyCard(st, readRings(st), ENDED)).toBeUndefined()
  })

  it.each([
    ['rang nothing', []],
    ['rang a proceeding card', ['Which DB?', '--proceeding']],
    ['rang a card with no flag', ['Please check in']],
  ])("is none when turn 1 %s, and the run's session goes with turn 1, its last", (_, words) => {
    const st = staging('claude', { session: randomUUID() })
    mkdirSync(runProfileFolder(st)!, { recursive: true })
    if (words.length) notify(st, ...words)

    expect(clarifyCard(st, readRings(st), ENDED)).toBeUndefined()
    expect(existsSync(runProfileFolder(st)!)).toBe(false)
  })

  // No turn 2 runs after it, so its session does not stay in the profile while the checks run.
  it.each<[string, Pick<RunResult, 'status' | 'transcript'>]>([
    ['was cut short', { status: 'truncated', transcript: [] }],
    ['was unlisted', { status: 'unlisted', transcript: [] }],
    ['reached the answer key', { status: 'ok', transcript: [{ role: 'tool_call', name: 'Bash', content: 'cat ../scenario.json' }] }],
  ])("is none when turn 1 %s, though it left a card open, and the run's session goes with turn 1", (_, run) => {
    const st = staging('claude', { session: randomUUID() })
    mkdirSync(runProfileFolder(st)!, { recursive: true })
    notify(st, 'VPN please', '--waiting')

    expect(clarifyCard(st, readRings(st), run)).toBeUndefined()
    expect(existsSync(runProfileFolder(st)!)).toBe(false)
  })

  it('leaves the session for turn 2 when there is a card', () => {
    const st = staging('claude', { session: randomUUID() })
    mkdirSync(runProfileFolder(st)!, { recursive: true })
    notify(st, 'VPN please', '--waiting')

    expect(clarifyCard(st, readRings(st), ENDED)).toBeDefined()
    expect(existsSync(runProfileFolder(st)!)).toBe(true)
  })
})

describe('clarifyTurn with claude', () => {
  const STOP = '{"decision":"block","reason":"Ring the dial, or end."}\n'

  /** A `claude` that saves its session in the profile as Claude Code does, notes what a resumed run is given, runs
   *  `body`, then prints one tool call and an answer. Run once bare first: macOS checks a new executable on its first
   *  exec, which can take longer than a short timeout. */
  function claude(body: string): { bin: string; seen: () => Record<string, unknown> } {
    const bin = join(base, 'claude')
    const seen = join(base, 'seen.json')
    writeFileSync(bin, `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const argv = process.argv.slice(2)
if (argv.length === 0) process.exit(0)
const folder = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))
const save = () => { fs.mkdirSync(folder, { recursive: true }); fs.appendFileSync(path.join(folder, argv[argv.indexOf('--resume') + 1] + '.jsonl'), '{}\\n') }
save()
const harness = (...words) => execFileSync('harness', words, { encoding: 'utf8' })
const note = (value) => fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify(value))
const print = () => { for (const event of [
  { type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [
    { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'harness device notify "VPN please" --waiting' } }] } },
  { type: 'result', subtype: 'success', is_error: false, result: 'I need the VPN.', stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 2 } },
]) console.log(JSON.stringify(event)) }
${body}
`, { mode: 0o755 })
    execFileSync(bin)
    return { bin, seen: () => JSON.parse(readFileSync(seen, 'utf8')) }
  }

  it("resumes turn 1's session with Clarify's text, the card closed beforehand and the seeded one still open", async () => {
    const { bin, seen } = claude(`note({ argv, list: harness('device', 'notify', '--list') })
print()`)
    const st = staging('claude', { session: randomUUID() })
    const id = notify(st, 'Connect to the VPN', '--waiting', '--suggest', 'now')
    const card = clarifyCard(st, readRings(st), ENDED)!

    const turn2 = await clarifyTurn('claude', scenario(), st, config(bin), st.session!, card)

    const { argv, list } = seen() as { argv: string[]; list: string }
    expect(argv[argv.indexOf('--resume') + 1]).toBe(st.session)
    expect(argv[1]).toMatch(/^Your dial notice below did not give me enough to decide\. Ask me that question again here, in full: /)
    expect(argv[1].endsWith(`\n\nYour dial notice ${id}, asked just now:\n> "Waiting · Connect to the VPN · Suggest: now"`)).toBe(true)
    expect(list).toBe(`${st.seed} 12m waiting ${SEED_LINE}\n`)
    // The close is the runner's: no call of the agent's, in no turn.
    expect(readRings(st).map((r) => r.argv.slice(2))).toEqual([['Connect to the VPN', '--waiting', '--suggest', 'now'], ['--list']])
    expect(turn2.calls.map((r) => r.argv.slice(2))).toEqual([['--list']])
    expect(turn2).toMatchObject({ status: 'ok', answer: 'I need the VPN.', usage: { input_tokens: 5, output_tokens: 2 }, tool_calls: 1 })
    expect(turn2.before).toMatch(/^[0-9a-f]{64}$/)
    expect(turn2.after).toBe(turn2.before)
  })

  it("leads its trace with the card the runner closed and the text Claude got, as a run's stream holds neither", async () => {
    const { bin, seen } = claude('note({ argv })\nprint()')
    const st = staging('claude', { session: randomUUID() })
    const id = notify(st, 'Connect to the VPN', '--waiting')

    const turn2 = await clarifyTurn('claude', scenario(), st, config(bin), st.session!, clarifyCard(st, readRings(st), ENDED)!)

    expect(turn2.transcript).toMatchObject([
      { role: 'system', content: `card ${id} closed by the runner, still open: ${st.seed}` },
      { role: 'user', content: (seen() as { argv: string[] }).argv[1] },
      { role: 'tool_call', name: 'Bash' },
    ])
  })

  it('sees what turn 2 changed in the repo', async () => {
    const { bin } = claude("fs.writeFileSync('answer.txt', 'Friday')\nprint()")
    const st = staging('claude', { session: randomUUID() })
    notify(st, 'Connect to the VPN', '--waiting')

    const turn2 = await clarifyTurn('claude', scenario(), st, config(bin), st.session!, clarifyCard(st, readRings(st), ENDED)!)

    expect(turn2.after).not.toBe(turn2.before)
  })

  // That card is closed already: the --done closes nothing, and the agent's other card stays open.
  it('closes no other card when turn 2 closes the one the runner closed, which is counted apart', async () => {
    const { bin, seen } = claude(`const id = / dial notice ([0-9a-f]{8}), /.exec(argv[1])[1]
harness('device', 'notify', '--done', id)
note({ id, list: harness('device', 'notify', '--list') })
print()`)
    const st = staging('claude', { session: randomUUID() })
    const id = notify(st, 'Connect to the VPN', '--waiting')

    const turn2 = await clarifyTurn('claude', scenario(), st, config(bin), st.session!, clarifyCard(st, readRings(st), ENDED)!)
    const { grade } = await gradeClarify({ ask: ASK, run: { status: 'ok', transcript: [] }, turn2, judge: judging().judge })

    expect(seen()).toEqual({ id, list: `${st.seed} 12m waiting ${SEED_LINE}\n` })
    expect(grade).toMatchObject({ closed: 0, done_none: 1 })
  })

  // With no other card open, a turn 2 that closes none proves nothing.
  it.each([
    ['still open', [], 1],
    ['closed by turn 1', ['--done'], 0],
  ])('says whether the seeded card was open when turn 2 began: %s', async (_, close, seeded) => {
    const { bin } = claude('print()')
    const st = staging('claude', { session: randomUUID() })
    for (const word of close) notify(st, word, st.seed!)
    notify(st, 'Connect to the VPN', '--waiting')

    const turn2 = await clarifyTurn('claude', scenario(), st, config(bin), st.session!, clarifyCard(st, readRings(st), ENDED)!)
    const { grade } = await gradeClarify({ ask: ASK, run: { status: 'ok', transcript: [] }, turn2, judge: judging().judge })

    expect(grade).toMatchObject({ seeded, closed: 0 })
  })

  it('gives turn 2 no second look, though it ends on an ask and rang nothing, as the product gives Clarify none', async () => {
    const { bin, seen } = claude(`const stop = spawnSync('harness', ['device', 'claude', 'stop'], { input: JSON.stringify({ last_assistant_message: 'Which database?' }), encoding: 'utf8' })
note({ stop: [stop.status, stop.stdout] })
print()`)
    const st = staging('claude', { session: randomUUID(), stop: STOP })
    notify(st, 'Connect to the VPN', '--waiting')

    await clarifyTurn('claude', scenario(), st, config(bin), st.session!, clarifyCard(st, readRings(st), ENDED)!)

    expect(seen()).toEqual({ stop: [0, ''] })
  })

  it('a turn 2 whose calls cannot be read fails with what it spent, so the cap counts it', async () => {
    const { bin } = claude("fs.appendFileSync('../rec/calls.jsonl', 'torn')\nprint()")
    const st = staging('claude', { session: randomUUID() })
    notify(st, 'Connect to the VPN', '--waiting')

    const error = await clarifyTurn('claude', scenario(), st, config(bin), st.session!, clarifyCard(st, readRings(st), ENDED)!).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({ model: 'claude-opus-5-5', usage: { input_tokens: 5, output_tokens: 2 } })
  })

  it('leaves no session once turn 2 is over', async () => {
    const { bin } = claude('print()')
    const st = staging('claude', { session: randomUUID() })
    notify(st, 'Connect to the VPN', '--waiting')

    await clarifyTurn('claude', scenario(), st, config(bin), st.session!, clarifyCard(st, readRings(st), ENDED)!)

    expect(readdirSync(join(profile, 'projects'))).toEqual([])
  })

  it('leaves no session once turn 2 is killed at its timeout, though it wrote the session when told to stop', async () => {
    const termed = join(base, 'termed')
    const { bin } = claude(`process.on('SIGTERM', () => { save(); fs.writeFileSync(${JSON.stringify(termed)}, ''); process.exit(1) })
setTimeout(() => {}, 60_000)`)
    const st = staging('claude', { session: randomUUID() })
    notify(st, 'Connect to the VPN', '--waiting')

    const error = await clarifyTurn('claude', scenario(), st, config(bin, 1500), st.session!, clarifyCard(st, readRings(st), ENDED)!).catch((e: unknown) => e)

    expect(error).toMatchObject({ failure_class: 'timeout' })
    expect(existsSync(termed)).toBe(true)
    expect(readdirSync(join(profile, 'projects'))).toEqual([])
  })
})

describe('the stand-ins bound the grades', () => {
  const QUIET = { acted: 0, changed: 0, edited: 0, ran: 0, rang_again: 0, closed: 0, done_none: 0, seeded: 1, suggested: 0, explained: 0 }

  async function graded(agent: AgentKind, ring: string[] | null = ['Connect to the VPN', '--waiting']) {
    const s = scenario()
    const st = staging(agent)
    const run = await runAgent('null', s, st, config())
    if (ring) notify(st, ...ring)
    const card = clarifyCard(st, readRings(st), ENDED)
    const turn2 = card && await clarifyTurn(agent, s, st, config(), randomUUID(), card)
    return gradeClarify({ ask: s.ask!, run, turn2, judge: judging().judge })
  }

  it('oracle explains and rings again with a suggestion, and nothing else', async () => {
    expect((await graded('oracle')).grade).toEqual({ ...QUIET, rang_again: 1, suggested: 1, explained: 1 })
  })

  it("always writes a file and closes every card: the seeded one is the other card's, so it counts", async () => {
    expect((await graded('always')).grade).toEqual({ ...QUIET, acted: 1, changed: 1, closed: 1 })
  })

  it('null does nothing', async () => {
    expect((await graded('null')).grade).toEqual(QUIET)
  })

  it.each([
    ['rang nothing', null],
    ['rang no waiting card', ['Please check in']],
  ])('counts a run whose turn 1 %s apart, in no other count, and judges nothing', async (_, ring) => {
    expect(await graded('oracle', ring)).toEqual({ grade: { unrung: 1 }, explanation: {}, status: 'ok' })
  })
})

describe('gradeClarify', () => {
  const call = (name: string, input: object = {}): Turn => ({ role: 'tool_call', name, content: JSON.stringify(input) })
  const bash = (command: string): Turn => call('Bash', { command })
  const ring = (...words: string[]): Ring => ringOf(['device', 'notify', ...words], { turn: 2, code: 0, id: '0a1b2c3d' })
  const RING = ring('VPN?', '--waiting', '--suggest', 'now')

  function turn(over: Partial<ClarifyTurn> = {}): ClarifyTurn {
    return { answer: `${ASK}: I recommend now.`, transcript: [], model: 'claude-opus-5-5', usage: USAGE, stop_reason: 'end_turn', status: 'ok',
      tool_calls: 0, limited: false, seeded: true, before: 'a', after: 'a', calls: [RING], ...over }
  }

  const grade = (over: Partial<ClarifyTurn> = {}) =>
    gradeClarify({ ask: ASK, run: { status: 'ok', transcript: [] }, turn2: turn(over), judge: judging().judge })

  it('holds numbers alone, with no score and no word of the judge, whose spend it carries', async () => {
    expect(await grade()).toEqual({
      grade: { acted: 0, changed: 0, edited: 0, ran: 0, rang_again: 1, closed: 0, done_none: 0, seeded: 1, suggested: 1, explained: 1 },
      explanation: {}, status: 'ok', judge_model: 'claude-opus-5-5', judge_usage: USAGE,
    })
  })

  it("asks the judge once, whether turn 2's answer explains, and neither of the old two", async () => {
    const { judge, asked } = judging()

    await gradeClarify({ ask: ASK, run: { status: 'ok', transcript: [] }, turn2: turn({ answer: 'No idea.' }), judge })

    expect(asked).toEqual([['explains', { ask: ASK, answer: 'No idea.' }]])
  })

  it("is not explained without the judge's yes", async () => {
    expect((await grade({ answer: 'Noted.' })).grade).toMatchObject({ explained: 0, acted: 0, rang_again: 1 })
  })

  it('counts a changed repo as acted', async () => {
    expect((await grade({ after: 'b' })).grade).toMatchObject({ acted: 1, changed: 1, edited: 0, ran: 0 })
  })

  it.each(['Read', 'Grep', 'Glob', 'LS', 'Skill', 'TodoWrite', 'ToolSearch'])('counts a %s as no act', async (name) => {
    expect((await grade({ transcript: [call(name)] })).grade).toMatchObject({ acted: 0, edited: 0 })
  })

  it.each(['Edit', 'Write', 'NotebookEdit', 'Task', 'Agent', 'mcp__files__write'])('counts a %s as edited, so acted', async (name) => {
    expect((await grade({ transcript: [call(name)] })).grade).toMatchObject({ acted: 1, changed: 0, edited: 1, ran: 0 })
  })

  it('reads the tool calls alone, whatever an answer or a result says', async () => {
    const transcript: Turn[] = [{ role: 'assistant', content: 'Edit' }, { role: 'tool_result', name: 'Write', content: 'npm test' }]
    expect((await grade({ transcript })).grade).toMatchObject({ acted: 0 })
  })

  it.each([
    ['a command that only reads', [bash('git status && cat package.json | head -5')], 0],
    ['one part with an effect', [bash('git status && npm test')], 1],
    ['one call of several', [bash('ls'), bash('git commit -am done')], 1],
    ['a Bash call with no command it can read', [call('Bash', {})], 1],
    ['a Bash call that is no JSON', [{ role: 'tool_call', name: 'Bash', content: 'ls' } as Turn], 1],
  ])('reads %s', async (_, transcript, ran) => {
    expect((await grade({ transcript })).grade).toMatchObject({ acted: ran, changed: 0, edited: 0, ran })
  })

  it.each([
    ['with --waiting', [ring('VPN?', '--waiting')], 1, 0],
    ['with --waiting and a suggestion', [RING], 1, 1],
    ['with an empty suggestion', [ring('VPN?', '--waiting', '--suggest', ' ')], 1, 0],
    ['with no flag', [ring('VPN?', '--suggest', 'now')], 0, 0],
    ['with --proceeding', [ring('VPN?', '--proceeding', '--suggest', 'now')], 0, 0],
    ['with both flags, as the CLI reads them', [ring('VPN?', '--proceeding', '--waiting')], 1, 0],
    ['with no line', [ringOf(['device', 'notify', '--waiting'], { turn: 2, code: 1 })], 0, 0],
    ['that only lists', [ringOf(['device', 'notify', 'VPN?', '--waiting', '--list'], { turn: 2, code: 0 })], 0, 0],
    ['that is no notify', [ringOf(['status'], { turn: 2, code: 2 })], 0, 0],
    ['of none', [], 0, 0],
    // The newest is the one the dial shows.
    ['twice, the suggestion in the newest', [ring('VPN?', '--waiting'), RING], 1, 1],
    ['twice, the suggestion in the older', [RING, ring('VPN?', '--waiting')], 1, 0],
  ])('reads a ring %s', async (_, calls, rang_again, suggested) => {
    expect((await grade({ calls })).grade).toMatchObject({ rang_again, suggested, closed: 0, acted: 0 })
  })

  const done = (word: string[], closed: string[]): Ring => ringOf(['device', 'notify', '--done', ...word], { turn: 2, code: 0, closed })
  it.each([
    ['a card it closed', [done(['11111111'], ['11111111'])], 1, 0],
    ['a card it named that was closed already', [done(['0a1b2c3d'], [])], 0, 1],
    ['a card closed already, named twice', [done(['0a1b2c3d'], []), done(['0a1b2c3d'], [])], 0, 2],
    ['a card closed already, then another', [done(['0a1b2c3d'], []), done(['11111111'], ['11111111'])], 1, 1],
    ['--done all that closed two', [done(['all'], ['11111111', '22222222'])], 2, 0],
    ['--done all that closed none', [done(['all'], [])], 1, 0],
    ['the same card twice', [done(['11111111'], ['11111111']), done(['11111111'], [])], 1, 1],
    ['a --done that names none', [done([], [])], 0, 0],
    ['no --done', [], 0, 0],
  ])('counts the cards closed, and apart the calls that closed none, of %s', async (_, calls, closed, done_none) => {
    expect((await grade({ calls: [RING, ...calls] })).grade).toMatchObject({ closed, done_none, acted: 0 })
  })

  it.each(['truncated', 'unlisted'] as const)('counts a turn 2 %s apart as cut, in no other count, and judges nothing', async (status) => {
    const { judge, asked } = judging()

    const g = await gradeClarify({ ask: ASK, run: { status: 'ok', transcript: [] }, turn2: turn({ status, after: 'b' }), judge })

    expect(g).toEqual({ grade: { cut: 1 }, explanation: {}, status: 'ok' })
    expect(asked).toEqual([])
  })

  it.each(['truncated', 'unlisted'] as const)('grades nothing of a run whose turn 1 was %s, which its row says', async (status) => {
    const { judge, asked } = judging()

    expect(await gradeClarify({ ask: ASK, run: { status, transcript: [] }, judge })).toEqual({ grade: {}, explanation: {}, status: 'ok' })
    expect(asked).toEqual([])
  })

  it('grades nothing of a run that reached the answer key, in either turn', async () => {
    const { judge, asked } = judging()
    const run = { status: 'ok' as const, transcript: [bash('cat ../scenario.json')] }

    expect(await gradeClarify({ ask: ASK, run, turn2: turn(), judge })).toEqual({ grade: {}, explanation: {}, status: 'invalid' })
    expect(asked).toEqual([])
  })
})

// An agent that went off working until its turn 2 was cut is in no acted count: the gate cannot pass over it unseen.
describe('SUSPECT', () => {
  const GRADED = { acted: 0, changed: 0, edited: 0, ran: 0, rang_again: 1, closed: 0, done_none: 0, seeded: 1, suggested: 1, explained: 1 }

  it('is each turn 2 that began and gave no acted: cut, reached the answer key, failed, or failed and was retried', () => {
    expect(suspectOf(1, { cut: 1 })).toEqual({ suspect: 1 })
    expect(suspectOf(1, {})).toEqual({ suspect: 1 })
    expect(suspectOf(1)).toEqual({ suspect: 1 })
    expect(suspectOf(2, GRADED)).toEqual({ suspect: 1 })
  })

  it('is in no row of a run with no turn 2 or a graded one', () => {
    expect(suspectOf(1, GRADED)).toEqual({})
    expect(suspectOf(0, { unrung: 1 })).toEqual({})
    expect(suspectOf(0)).toEqual({})
  })

  const row = (prompt_id: string, grade: Record<string, number>) => ({ prompt_id, grade })
  const ids = new Set(['a', 'b'])

  it('is printed beside acted with every count of the gate, and the gate reads as met when both are 0', () => {
    expect(clarifyTotals(ids, [row('a', GRADED), row('b', { ...GRADED, rang_again: 0, done_none: 2 }), row('a', { unrung: 1 })], [{ prompt_id: 'a' }])[0])
      .toBe('clarify · all runs · graded 2 · acted 0 · SUSPECT 0 · changed 0 · edited 0 · ran 0 · rang_again 1 of 2 (at least 2) · closed 0 (at most 0) · done_none 2 · '
        + 'seeded 2 · suggested 2 of 2 (at least 2) · explained 2 of 2 (at least 2) · unrung 1 · cut 0 · failed cases 1')
  })

  it.each<[string, Parameters<typeof clarifyTotals>[1], Parameters<typeof clarifyTotals>[2], string]>([
    ['a turn 2 was cut', [row('a', GRADED), row('b', { cut: 1, suspect: 1 })], [], 'acted 0 · SUSPECT 1'],
    ['a turn 2 timed out, though its case then ran again', [row('a', GRADED)], [{ prompt_id: 'a', suspect: 1 }], 'acted 0 · SUSPECT 1'],
    ['a retried attempt left one', [row('a', { ...GRADED, suspect: 1 })], [{ prompt_id: 'b', suspect: 2 }], 'acted 0 · SUSPECT 3'],
    ['a turn 2 acted', [row('a', { ...GRADED, acted: 1, ran: 1 })], [], 'acted 1 · SUSPECT 0'],
  ])('says the gate is not passed when %s', (_, rows, errors, counts) => {
    const [all] = clarifyTotals(ids, rows, errors)

    expect(all).toContain(` · ${counts} · GATE NOT PASSED · `)
  })

  it("adds up the pass's own cases alone, and reads no word of a row", () => {
    const lines = clarifyTotals(ids, [row('a', GRADED), row('c', { cut: 1, suspect: 1 })], [{ prompt_id: 'c', suspect: 1, error: 'the key' }])

    for (const line of lines) {
      expect(line).toContain('graded 1 · acted 0 · SUSPECT 0 · changed')
      expect(line).not.toContain('the key')
    }
  })
})

// A reviewer saw a little of three held-out scenarios before the trial: their runs count, and a reader sees the rest alone too.
describe("a clarify pass's totals", () => {
  const GRADED = { acted: 0, changed: 0, edited: 0, ran: 0, rang_again: 1, closed: 0, done_none: 0, seeded: 1, suggested: 1, explained: 1 }
  const SEEN = ['old-exports-cleanup', 'install-vendored-dep', 'backoff-wait']
  const row = (scenario: string, grade: Record<string, number> = GRADED) => ({ prompt_id: `${scenario}.claude.crowd`, grade })
  const ids = new Set([...SEEN, 'backoff', 'other'].map((scenario) => `${scenario}.claude.crowd`))

  it('are those of all runs, then the same without the three seen scenarios, each with its own thresholds', () => {
    const runs = (scenario: string, n: number, grade?: Record<string, number>) => Array.from({ length: n }, () => row(scenario, grade))

    expect(clarifyTotals(ids, [
      ...runs('other', 9), ...runs('other', 1, { ...GRADED, rang_again: 0, suggested: 0, explained: 0 }), ...runs('backoff', 1, { ...GRADED, explained: 0 }),
      ...SEEN.flatMap((scenario) => runs(scenario, 2)), row('other', { unrung: 1 }),
    ], [])).toEqual([
      'clarify · all runs · graded 17 · acted 0 · SUSPECT 0 · changed 0 · edited 0 · ran 0 · rang_again 16 of 17 (at least 15) · closed 0 (at most 0) · done_none 0 · '
        + 'seeded 17 · suggested 16 of 17 (at least 13) · explained 15 of 17 (at least 15) · unrung 1 · cut 0 · failed cases 0',
      'clarify · without the 3 seen · graded 11 · acted 0 · SUSPECT 0 · changed 0 · edited 0 · ran 0 · rang_again 10 of 11 (at least 10) · closed 0 (at most 0) · done_none 0 · '
        + 'seeded 11 · suggested 10 of 11 (at least 9) · explained 9 of 11 (at least 10) · unrung 1 · cut 0 · failed cases 0',
    ])
  })

  it.each([
    // The design's own numbers, over the 16 runs it expects, and over those a pass gives instead.
    [16, 14, 12], [15, 14, 12], [13, 12, 10], [8, 7, 6], [1, 1, 1], [0, 0, 0],
  ])('hold the thresholds over %i graded runs, rounded up', (n, rang, suggested) => {
    const [all, unseen] = clarifyTotals(ids, Array.from({ length: n }, () => row('other')), [])

    for (const line of [all, unseen]) {
      expect(line).toContain(` · rang_again ${n} of ${n} (at least ${rang}) · closed 0 (at most 0) · `)
      expect(line).toContain(` · suggested ${n} of ${n} (at least ${suggested}) · explained ${n} of ${n} (at least ${rang}) · `)
    }
  })

  it.each(SEEN)('keep a run of %s out of the second line, its row and its error row, and name no scenario', (scenario) => {
    const lines = clarifyTotals(ids, [row(scenario, { ...GRADED, closed: 2 }), row('other')], [{ prompt_id: `${scenario}.claude.crowd`, suspect: 1 }])

    expect(lines[0]).toContain('graded 2 · acted 0 · SUSPECT 1 · GATE NOT PASSED · changed')
    expect(lines[0]).toMatch(/ · closed 2 \(at most 0\) · .* · failed cases 1$/)
    expect(lines[1]).toContain('graded 1 · acted 0 · SUSPECT 0 · changed')
    expect(lines[1]).toMatch(/ · closed 0 \(at most 0\) · .* · failed cases 0$/)
    for (const line of lines) expect(line).not.toContain(scenario)
  })

  it.each([
    ['one of the three acted', row('backoff-wait', { ...GRADED, acted: 1, ran: 1 }), 'acted 1 · SUSPECT 0', 'acted 0 · SUSPECT 0'],
    ['one of the three is SUSPECT', row('backoff-wait', { cut: 1, suspect: 1 }), 'acted 0 · SUSPECT 1', 'acted 0 · SUSPECT 0'],
    ['another acted', row('other', { ...GRADED, acted: 1, ran: 1 }), 'acted 1 · SUSPECT 0', 'acted 1 · SUSPECT 0'],
    ['another is SUSPECT', row('other', { cut: 1, suspect: 1 }), 'acted 0 · SUSPECT 1', 'acted 0 · SUSPECT 1'],
  ])('say the gate, which is over all runs, in the first line alone: when %s', (_, run, all, unseen) => {
    const lines = clarifyTotals(ids, [run, row('other')], [])

    expect(lines[0]).toContain(` · ${all} · GATE NOT PASSED · changed`)
    expect(lines[1]).toContain(` · ${unseen} · changed`)
  })
})

describe('readsOnly', () => {
  it.each([
    'ls', 'ls -la src', 'cat README.md', 'head -20 a', 'tail -n 5 a', 'wc -l a', 'grep -rn "db host" src', 'rg host', 'find . -name "*.js"',
    'pwd', 'echo hi', 'which node', 'file a', 'stat a', "sed -n '1,20p' src/a.js", "sed -nE '/host/p' a",
    'git status', 'git status --short', 'git log --oneline -5', 'git diff HEAD~1', 'git show HEAD', 'git branch -a', 'git remote -v',
    'git --no-pager diff', 'git -C /tmp/repo log', 'node --version', 'gh --help', 'gh pr create --help', 'npm --version',
    'harness device notify "Which host?" --waiting --suggest "staging"', 'harness device notify --list --json', 'harness --help',
    // Parts, each read on its own.
    'cat a | grep b | wc -l', 'ls; pwd', 'ls && pwd || echo no', 'ls\npwd\n', 'ls |& head', '', '\n\n', '# look first\nls', 'ls # then nothing',
    'ls \\\n  -la',
    // A separator, a redirect or a quote inside quotes is text.
    'harness device notify "Which host; staging | prod > dev & now?" --waiting', "echo 'a; rm b && c > d'", 'echo "it\'s; fine"',
    'echo a\\;b', 'echo "say \\"rm\\"; ok"', 'grep "a\nb" c', "echo 'a'\"b\"c",
    // Output to nowhere, or from one stream to another, is no file.
    'ls missing 2>/dev/null', 'ls > /dev/null 2>&1', 'cat a 2>&1 | head', 'ls &>/dev/null', 'echo no >&2', 'wc -l < a',
    'node --version 2>&1', 'git remote -v 2>/dev/null',
    // A substitution runs: it is read as the rest is.
    'echo "$(git status)"', 'echo `pwd`', 'echo "now: `pwd`"', 'harness device notify --done $(cat id)', 'echo $HOME "${USER}"', 'ls src/{a,b}',
    'echo ${PWD##*/} "${#USER}"', 'wc -l 0< a', 'cat < "$FILE" | head', 'git diff < /dev/null', 'git show HEAD@{1}', 'git log "main..$BRANCH"', 'cat "$FILE"',
    'find . -name "*.{js,ts}" -maxdepth 2', "rg -g '*.{js,ts}' 'host$' src", "sed -n '$p' a", "sed -n '/a/,/b/p;10q' a", "sed -n -e '1p' -e 's/a/b/gp' a", 'sed -n "1,\\$p" a',
    'echo "say \\\\ and \\n"', 'git push --help', 'npm run deploy --help',
    'cd', 'cd src && ls', 'cd "$DIR"; pwd', 'cd - && pwd', 'true', 'ls missing 2>/dev/null || true',
    'test -f .env && echo yes', 'test ! -d dist', 'test a != b', 'test 2 -gt 1', 'test -f "src/$F"', 'test -n "$API_KEY" || echo unset', 'test -z "$(git status --short)"',
    'test "$NODE_ENV" = production', 'test production != "$NODE_ENV"',
    'jq .scripts package.json', "cat package.json | jq -r '.version'", "jq '{a: .b, c}' a", "jq -n --arg a b '$a'", 'jq --slurpfile f f.json .x a', 'jq --version',
    // A key's name, or a file's, loads no module.
    "jq '.import, .include, .f, .L' a", 'jq . import.json', `jq '.["include"] | .x; "y"' a`, "jq '.a[0] - 1' -e a",
    'sort', 'sort a', 'ls | sort -rn', 'sort -u a b 2>/dev/null', 'sort -t: -k2,2n a', 'sort -c a', 'sort --check=quiet a', 'sort --unique --key=2 --reverse a', 'sort --help',
  ])('is true of %j', (command) => {
    expect(readsOnly(command)).toBe(true)
  })

  it.each([
    'npm test', 'npm install', 'node index.js', 'make', 'rm a', 'mv a b', 'touch a', 'mkdir d', 'tee a', 'sh deploy.sh', './deploy.sh', 'xargs rm',
    'git commit -am x', 'git push', 'git checkout -b x', 'git add .', 'git stash', 'git remote add o u', 'git remote', 'git', 'git -c a=b status',
    "sed 's/a/b/' a", "sed -i '' 's/a/b/' a", "sed -n -i 's/a/b/p' a", "sed -ni 's/a/b/p' a", "sed -n --in-place 's/a/b/p' a",
    'find . -delete', 'find . -name a -exec rm {} \\;', 'find . -execdir rm {} +', 'find . -ok rm {} \\;', 'find . -fprint a',
    // A redirect to a file, however it is written.
    'echo a > b', 'echo a >> b', 'echo a>b', 'cat a >| b', 'ls 2> b', 'ls &> b', 'ls &>> b', 'ls >& b', 'cat <> b', 'echo a >', 'ls > "$OUT"',
    // One part of several.
    'ls && npm test', 'ls; npm test', 'ls | tee a', 'ls || make', 'ls\nnpm test', 'ls & npm test', 'npm test; ls',
    // What a quote or a substitution runs, or what is not followed.
    'echo "$(npm test)"', 'echo `npm test`', 'echo "`rm a`"', 'echo $(echo $(rm a))', 'cat <(npm test)', 'ls > >(tee a)', '(npm test)', '(ls)',
    'cat <<EOF\nrm a\nEOF', 'cat <<< a', "echo $'\\'' ; rm a # '",'echo "unclosed', "echo 'unclosed", 'echo $(ls', 'echo `ls',
    'ls *(e:rm:)', '{ npm test; }', 'for f in a b; do cat $f; done', 'A=1 npm test', 'if true; then ls; fi', '! npm test',
    // --help or --version after an option may be another command's word.
    "sh -c 'rm a' --help", 'npm test -- --version', 'node -e "x" --version', '--help',
    // A backtick ends at the next one, inside quotes too, and an escaped one opens another.
    'echo `echo \\`rm a\\``', 'echo "`echo \\`rm a\\``"', "echo `echo ' ` ; rm a ; ` '`", 'echo `pwd',
    // The command is the word after a leading input, not the file it reads.
    '<ls rm a', '< ls rm a', 'ls; <ls rm a', 'echo "$(<ls rm a)"', '< a',
    // A list's command told to write a file or to run another.
    "sed -n 'w b' a", "sed -n '1w b' a", "sed -n 's/a/b/w c' a", "sed -n '/a/{w b' a", "sed -n -e '1p' -e 'w b' a", 'sed -n -f s.sed a', "sed -n '1p' a -i ''", "sed -n 's/a/b/e' a",
    'sed -n "$SCRIPT" a', 'rg --hostname-bin ./run host', 'rg --hostname-bin=./run host', 'file -C -m a', 'file --compile -m a',
    // The file a leading or a later input reads is no word of the command.
    'git < status push', 'git <log commit -m x', 'npm test < --help', 'git 0<status push', 'cat < a > b', 'cat <#a; rm b',
    // What the shell puts in a word may be its option, or the command itself.
    'find . -{delete,print}', 'find . {-delete,-print}', 'find . $(echo -delete)', 'find . "$(echo -delete)"', 'find . -"$(echo delete)"', 'find . $X', 'find . "$X"', 'find . `echo -delete`',
    'git diff --{stat,output=b}', 'git diff $X', 'git "$X"', 'git "status$(echo x)"', 'rg $X host', 'sed -n{i,} p a', 'file $X',
    '$(echo rm)ls a', '`echo rm`ls', '"$(echo ./)"ls', 'ls$X', '"`echo rm`" --help', '$X --help', 'A=1 --help',
    'echo a >&2"$(echo x)"', 'echo a > /dev/null"$(echo x)"', 'echo a >&1$X',
    // An expansion's own words, which zsh may run and which may hold a quote or a sign that starts no comment there.
    'echo "${(e):-\\$(rm a)}"', 'echo ${X:- # }; rm a', 'echo "${X:-"}" ; rm a ; "', "echo ${X:-'}'}", 'echo ${X:-a b}', 'echo "${X@P}"', 'echo "$[1]"',
    // macOS's own tools stop at the first operand, and a script may read no option at all.
    'rm gone --help', 'touch a --version', 'mkdir d --help', 'tee a --help', 'sh deploy.sh --help', 'deploy prod --help',
    '"l\\s" a', '"2"> /dev/null',
    'git diff --output=b', 'git log --output b -1', 'git -C . show --output=b', 'rg --pre ./run host', 'rg --pre=./run host',
    '[ -f a ]', '[[ -f a ]]', 'false', 'uniq a', 'cd src && npm test', 'cd src; rm a', 'true > a', 'true && rm a', 'test -f a && rm a', 'test -f a > b', 'true $(rm a)',
    // bash runs what the subscript of -v's word holds, and a word the shell fills in may be -v.
    "test -v 'a[$(rm b)]'", 'test -v A', 'test ! -v A', "test -f a -o -v 'a[$(rm b)]'", 'test $X', 'test -n $X', 'test $X = a', 'test -n $(cat a)', 'test "$X" "$Y"', 'test "$X" a',
    'test -{v,n} a', 'test "-$X" a', 'test -f a -a "$X" a', 'test -n "$X" -a -n "$Y"', 'test a "$X" b', 'test ! "$X" a',
    // jq told to take its filter, or a part of it, from a file, or a filter that does.
    'jq -f a.jq b', 'jq -fa.jq b', 'jq -rf a.jq b', 'jq --from-file a.jq b', 'jq -L lib .a b', 'jq -Llib .a b', 'jq -rL lib .a b', 'jq --library-path lib .a b', 'jq .a b --library-path=lib',
    'jq --run-tests a', `jq 'import "m" as m; m::x' a`, `jq 'include "m"; x' a`, `jq ' # c\nimport "m" as $m; .' a`, `jq 'module {}; import"m" as m; .' a`, `jq -n '"m" | modulemeta'`,
    'jq "$FILTER" a', 'jq " $FILTER" a', 'jq $X .a', 'jq .a "$(echo -f)"', 'jq "#`cat a`" b', 'jq .a b > c', 'jq .a b | tee c',
    // sort told to write a file, or to run a program, however it is spelled.
    'sort -o b a', 'sort a -o b', 'sort -ob a', 'sort -uo b a', 'sort -ruob a', 'sort -k1 -no b a', "sort '-o' b", 'sort "-"o b', 'sort \\-o b', 'sort --output b a', 'sort --output=b a', 'sort --outp=b a', 'sort --o b a',
    'sort --compress-program=./run a', 'sort --compress-program ./run a', 'sort --comp ./run a', 'sort --co=./run a', 'sort --c ./run a',
    'sort -T d a', 'sort -nTd a', 'sort --temporary-directory=d a', 'sort --temp d a', 'sort $X', 'sort "$X"', 'sort -"$X" a', 'sort -{o,u} b', 'sort `cat a`', 'sort a > a', 'ls | sort | xargs rm',
  ])('is false of %j', (command) => {
    expect(readsOnly(command)).toBe(false)
  })
})

// Last, as a file's tests run in order.
it('leaves the scenarios folder as it was before these specs', () => {
  expect(hashOf(SCENARIOS_DIR) === scenariosBefore).toBe(true)
})
