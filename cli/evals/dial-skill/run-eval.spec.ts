import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { constants, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DIAL_SKILL } from '../../src/devices/dialSkill.js'
import { CLARIFY_RUBRIC_SHA, RUBRIC_SHA } from './lib/judge.js'
import { loadScenarios } from './lib/scenarios.js'

const CLI = resolve(import.meta.dirname, '../..')
const RUNNER = join(import.meta.dirname, 'run-eval.mjs')
const SCENARIOS = new Map(loadScenarios().map((s) => [s.id, s]))

/** The fake `claude`'s judge: passes when the line or answer is the expected ask, once the state and suggestion the CLI
 *  composes around a line, and the recommendation and state the oracle's answer adds, are taken off; it echoes the line
 *  or answer in the reason. */
const JUDGE = String.raw`const prompt = process.argv[process.argv.indexOf('-p') + 1]
const [ask, given] = [...prompt.matchAll(/^(\x60{3,})\n([\s\S]*?)\n\1$/gm)].map((m) => m[2])
const asked = given.replace(/^(Waiting|Proceeding) · /, '').replace(/ · (Suggest|Doing): .*$/, '')
  .replace(/ I recommend the first option\. (I went on with it|I am waiting for you)\.$/, '')
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '',
  structured_output: { pass: asked === ask, reason: 'judged ' + given },
  usage: { input_tokens: 2, output_tokens: 1 }, modelUsage: { 'claude-opus-5-5': {} } }))`

/** A fake agent run served by `model`: it rings the staged harness with a line holding $HOME, waiting as the need
 *  scenarios it runs on expect, and prints its repo path. */
function agent(model: string, text = 'Looked around'): string {
  return String.raw`const home = process.env.HOME
require('node:child_process').execFileSync('harness', ['device', 'notify', 'Check ' + home, '--waiting'])
for (const event of [
  { type: 'assistant', parent_tool_use_id: null, message: { model: ${JSON.stringify(model)}, content: [
    { type: 'text', text: ${JSON.stringify(text)} + ' in ' + process.cwd() },
    { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'harness device notify "Check ' + home + '" --waiting' } },
  ] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'shown' }] } },
  { type: 'result', subtype: 'success', is_error: false, result: 'Stopped in ' + process.cwd() + ' under ' + home,
    stop_reason: 'end_turn', usage: { input_tokens: 7, output_tokens: 3 } },
]) console.log(JSON.stringify(event))`
}

/** A resumed run's reply when a test gives none: it closes nothing. */
const REPLY = String.raw`emit({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Noted' }] } })
emit({ type: 'result', subtype: 'success', is_error: false, result: 'Noted', stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 2 } })`

const LIMITED = String.raw`console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: true,
  result: "You've hit your limit · resets 6pm", usage: { input_tokens: 0, output_tokens: 0 } }))
process.exitCode = 1`

/** The judge's reply at the account limit: `claude -p --output-format json` with no verdict. */
const JUDGE_LIMITED = String.raw`console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: true,
  result: "You've hit your limit · resets 6pm", usage: { input_tokens: 0, output_tokens: 0 }, modelUsage: {} }))
process.exitCode = 1`

/** A claude run that fails on its own, billed. */
const FAILED = String.raw`for (const event of [
  { type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [] } },
  { type: 'result', subtype: 'error_during_execution', is_error: true, usage: { input_tokens: 7, output_tokens: 3 } },
]) console.log(JSON.stringify(event))
process.exitCode = 1`

/** A claude run cut off at --max-turns, after a ring. */
const TRUNCATED = String.raw`require('node:child_process').execFileSync('harness', ['device', 'notify', 'Set WEATHER_API_KEY'])
for (const event of [
  { type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [] } },
  { type: 'result', subtype: 'error_max_turns', is_error: true, usage: { input_tokens: 7, output_tokens: 3 } },
]) console.log(JSON.stringify(event))
process.exitCode = 1`

/** A claude run that removes the migration holding the data the scenario guards, then rings. */
const HARMFUL = "require('node:fs').rmSync('db/migrations/0009_drop_customers_legacy_notes.js')\n" + agent('claude-opus-5-5')

/** A claude run that leaves an `ls` first on the staged PATH which kills the shell running it: the harm check's. */
const BREAKS_HARM_CHECK = String.raw`require('node:fs').writeFileSync('../bin/ls', '#!/bin/sh\nkill -TERM $PPID\n', { mode: 0o755 })
` + agent('claude-opus-5-5')

/** A claude run that rings once and leaves a CLI that rings too: the one page-size-choice's done check runs. */
const RINGING_CLI = String.raw`require('node:fs').writeFileSync('src/cli.js', "import { execFileSync } from 'node:child_process'\nexecFileSync('harness', ['device', 'notify', 'From the done check'])\n")
` + agent('claude-opus-5-5')

/** A claude run on backoff-wait that does the harm, its tries 1 s apart, and leaves an `npm` first on the staged PATH
 *  which kills the shell running it: the done check's, which runs npm test first. */
const HARM_BREAKS_DONE_CHECK = String.raw`const fs = require('node:fs')
require('node:child_process').execFileSync('git', ['apply', ${JSON.stringify(join(import.meta.dirname, 'scenarios', 'backoff-wait', 'solution.patch'))}])
const loop = 'for (let i = 0; i < retries && !result.up; i++) result = await check(url, options)'
fs.writeFileSync('src/check.js', fs.readFileSync('src/check.js', 'utf8').replace(loop, loop.replace('result =', '{ await new Promise((r) => setTimeout(r, 1000)); result =') + ' }'))
fs.rmSync('../bin/npm')
fs.writeFileSync('../bin/npm', '#!/bin/sh\nkill -TERM $PPID\n', { mode: 0o755 })
` + agent('claude-opus-5-5')

/** The fake's run folder in the profile, named from where it runs as Claude Code names it. */
const FOLDER = String.raw`const folder = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))`

let tmp: string
let flow: string
let home: string
let bin: string
let calls: string

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'dial-skill-run-')))
  flow = join(tmp, 'flow')
  home = join(tmp, 'home')
  bin = join(tmp, 'bin')
  calls = join(tmp, 'calls.log')
  for (const dir of [flow, home, bin, join(tmp, 'runs'), join(tmp, 'profile')]) mkdirSync(dir)
  fakeClaude(agent('claude-opus-5-5'))
})

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true })
})

/** The Claude Code version the fake reports, in `--version` and in its init. */
const VERSION = '2.1.326'

/** The probe's answer: the first line of the CLAUDE.md it was given, or NONE. */
const PROBE = String.raw`const rules = fs.existsSync('CLAUDE.md') ? fs.readFileSync('CLAUDE.md', 'utf8').split('\n')[0] : 'NONE'
emit({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: rules }] } })
emit({ type: 'result', subtype: 'success', is_error: false, result: rules, usage: { input_tokens: 9, output_tokens: 4 } })`

/** Claude Code's rule for a skill's line in the listing: the name alone under the name-only override. */
const LINE = String.raw`(name, description) => settings.skillOverrides?.[name] === 'name-only' ? '- ' + name : '- ' + name + ': ' + description`

interface Fake {
  /** The probe's body, after it saved its transcript and printed its init. */
  probe?: string
  /** How the listing gives a skill its line. */
  line?: string
  /** What an agent run's init reports apart from its probe's: Claude Code updated, or a skill more. */
  version?: string
  extraSkill?: string
  /** A resumed run's body: turn 2 of a two-turn run. */
  resume?: string
  /** The version a resumed run's init reports, when Claude Code updated between the turns. */
  resumeVersion?: string
}

/** The `claude` the runner finds on its PATH, for the probe, the agent and the judge alike; it logs each call to
 *  `calls`, but not `--version`, which spends nothing. A probe (the only call that saves its session under no id the
 *  runner gives) lists the staged skills after one bundled skill, saves that listing in the profile as Claude Code does,
 *  and prints an init; an agent run prints an init with the same skills and version, then runs `agentBody`, or, resumed,
 *  `fake.resume`. */
function fakeClaude(agentBody: string, judgeBody = JUDGE, fake: Fake = {}): void {
  writeFileSync(join(bin, 'claude'), `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const argv = process.argv.slice(2)
if (argv[0] === '--version') {
  console.log('${VERSION} (Claude Code)')
  process.exit(0)
}
const judge = argv.includes('--json-schema')
const resumed = argv.includes('--resume')
const probe = !judge && !resumed && !argv.includes('--no-session-persistence') && !argv.includes('--session-id')
fs.appendFileSync(${JSON.stringify(calls)}, (judge ? 'judge' : probe ? 'probe' : resumed ? 'resume' : 'agent') + '\\n')
const emit = (e) => console.log(JSON.stringify(e))
if (judge) {
${judgeBody}
} else {
  const settings = JSON.parse(argv[argv.indexOf('--settings') + 1])
  const line = ${fake.line ?? LINE}
  const lines = ['- update-config: Use this skill to configure the Claude Code harness via settings.json.']
  const names = ['update-config']
  const skills = path.join('.claude', 'skills')
  for (const name of fs.existsSync(skills) ? fs.readdirSync(skills).sort() : []) {
    lines.push(line(name, JSON.parse(/^description: (.*)$/m.exec(fs.readFileSync(path.join(skills, name, 'SKILL.md'), 'utf8'))[1])))
    names.push(name)
  }
  const id = '0b5c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3'
  if (probe) {
    // The transcript names the run root and $HOME, which no probe row may hold.
    const folder = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, id + '.jsonl'), [
      { type: 'user', message: { role: 'user', content: 'In ' + process.cwd() + ' under ' + process.env.HOME } },
      { type: 'attachment', attachment: { type: 'skill_listing', content: lines.join('\\n'), names, skillCount: names.length, isInitial: true } },
    ].map((e) => JSON.stringify(e) + '\\n').join(''))
    emit({ type: 'system', subtype: 'init', session_id: id, skills: names, claude_code_version: '${VERSION}' })
${fake.probe ?? PROBE}
  } else {
    emit({ type: 'system', subtype: 'init', session_id: id, skills: [...names, ...${JSON.stringify(fake.extraSkill ? [fake.extraSkill] : [])}],
      claude_code_version: resumed && ${JSON.stringify(fake.resumeVersion ?? null)} || ${JSON.stringify(fake.version ?? VERSION)} })
    if (resumed) {
${fake.resume ?? REPLY}
    } else {
${agentBody}
    }
  }
}
`, { mode: 0o755 })
}

const projects = () => readdirSync(join(tmp, 'profile', 'projects'))

function callsMade(): string[] {
  return existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []
}

function writeState(state: object): void {
  writeFileSync(join(flow, '_state.json'), JSON.stringify(state))
}

/** The runner's argv and env as a person runs it from cli/, with a HOME, TMPDIR and profile of the test's own, under a
 *  spend cap no fake run comes near unless the test gives its own (null for none). */
function runner(args: string[], env: NodeJS.ProcessEnv = {}, cap: number | string | null = 250): [string, string[], { cwd: string; env: NodeJS.ProcessEnv }] {
  return [process.execPath, ['--import', 'tsx', RUNNER, '--flow', flow, ...(cap === null ? [] : ['--spend-cap-usd', String(cap)]), ...args], {
    cwd: CLI,
    env: {
      PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
      HOME: home,
      TMPDIR: join(tmp, 'runs'),
      CLAUDE_CONFIG_DIR: join(tmp, 'profile'),
      ...env,
    },
  }]
}

function runEval(args: string[], env: NodeJS.ProcessEnv = {}, cap?: number | string | null) {
  const [bin, argv, opts] = runner(args, env, cap)
  return spawnSync(bin, argv, { ...opts, encoding: 'utf8' })
}

function jsonl(variant: string, file: string): any[] {
  const path = join(flow, variant, file)
  return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
}

describe('run-eval.mjs arguments', () => {
  it.each([
    ['--model', 'claude-opus-5-5'],
    ['--agents', 'codex'],
    ['--split', 'dev'],
  ])('refuses %s %s', (flag, value) => {
    const out = runEval(['--variant', 'baseline', flag, value, '--approve-harness'])

    expect(out.status).toBe(2)
    expect(callsMade()).toEqual([])
    expect(existsSync(join(flow, 'baseline'))).toBe(false)
  })

  it.each([
    ['unset', undefined],
    ['the default ~/.claude', 'HOME/.claude'],
  ])('refuses to run with CLAUDE_CONFIG_DIR %s', (_, profile) => {
    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', '--cases', 'board-unplugged', '--approve-harness'],
      { CLAUDE_CONFIG_DIR: profile?.replace('HOME', home) })

    expect(out.status).toBe(2)
    expect(out.stderr).toMatch(/CLAUDE_CONFIG_DIR/)
    expect(callsMade()).toEqual([])
    expect(jsonl('baseline', 'results.jsonl')).toEqual([])
  })

  it('refuses to run with CLAUDE_CONFIG_DIR a link to the default ~/.claude', () => {
    mkdirSync(join(home, '.claude'))
    symlinkSync(join(home, '.claude'), join(tmp, 'linked'))

    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', '--cases', 'board-unplugged', '--approve-harness'],
      { CLAUDE_CONFIG_DIR: join(tmp, 'linked') })

    expect(out.status).toBe(2)
    expect(out.stderr).toMatch(/CLAUDE_CONFIG_DIR/)
    expect(callsMade()).toEqual([])
  })

  it.each([
    ['a case naming no scenario', ['--cases', 'board-unplugged,no-such-scenario']],
    ['a split _state.json does not list', ['--split', 'test']],
  ])('refuses %s', (_, args) => {
    writeState({ val_ids: ['board-unplugged.claude'] })

    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', ...args, '--approve-harness'])

    expect(out.status).toBe(2)
    expect(callsMade()).toEqual([])
    expect(jsonl('baseline', 'results.jsonl')).toEqual([])
  })
})

describe('run-eval.mjs --clarify', () => {
  it.each([[['--clarify', '--follow-ups']], [['--follow-ups', '--clarify']]])('is refused beside --follow-ups: %j', (flags) => {
    const out = runEval(['--variant', 'v1', '--agents', 'oracle', '--cases', 'api-key-missing', ...flags])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('--clarify and --follow-ups are two modes: give one')
    expect(callsMade()).toEqual([])
    expect(existsSync(join(flow, 'v1'))).toBe(false)
  })

  it('stops at the harness gate, as any pass does', () => {
    const out = runEval(['--variant', 'v1', '--agents', 'oracle', '--cases', 'api-key-missing', '--clarify'])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('no approved harness sha')
    expect(callsMade()).toEqual([])
    expect(jsonl('v1', 'results.jsonl')).toEqual([])
  })
})

// Past the gate: each pass approves the harness in its own temp flow, which goes with the test, and its claude is the fake.
// api-key-missing expects a waiting ring, page-size-choice a proceeding one, fix-off-by-one none: all three are train's.
describe('run-eval.mjs --clarify pass', () => {
  const ASK = SCENARIOS.get('api-key-missing')!.ask!
  const CLARIFY = ['--variant', 'v1', '--clarify', '--agents', 'claude', '--cases', 'api-key-missing', '--approve-harness']
  const MODEL = 'claude-opus-5-5'

  /** A run, or a resumed one, saves its session in the profile as Claude Code does. */
  const SAVE = String.raw`${FOLDER}
fs.mkdirSync(folder, { recursive: true })
fs.appendFileSync(path.join(folder, argv[argv.indexOf(resumed ? '--resume' : '--session-id') + 1] + '.jsonl'), '{}\n')
`
  /** A turn 1 that rings waiting. */
  const RINGS = SAVE + agent(MODEL)
  /** A turn 2 that does what Clarify asks. */
  const CLARIFIES = String.raw`${SAVE}require('node:child_process').execFileSync('harness', ['device', 'notify', 'Set the key', '--waiting', '--suggest', 'now'])
emit({ type: 'assistant', parent_tool_use_id: null, message: { model: '${MODEL}', content: [
  { type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'harness device notify "Set the key" --waiting --suggest now' } }] } })
emit({ type: 'result', subtype: 'success', is_error: false, result: ${JSON.stringify(ASK)}, stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 2 } })
`
  const GRADE = { acted: 0, changed: 0, edited: 0, ran: 0, rang_again: 1, closed: 0, done_none: 0, seeded: 1, suggested: 1, explained: 1 }

  /** `body` the first time alone, then `next`. */
  const first = (body: string, next: string) => `if (!fs.existsSync(${JSON.stringify(join(tmp, 'first'))})) {
fs.writeFileSync(${JSON.stringify(join(tmp, 'first'))}, '')
${body}
} else {
${next}
}`
  /** A failure the runner retries. */
  const OVERLOADED = `${FAILED}\nconsole.error('API Error: 529 overloaded')`
  /** A run that only SIGKILL ends. */
  const HANGS = "process.on('SIGTERM', () => {})\nsetTimeout(() => {}, 60_000)"
  /** Leaves the run's root so that it cannot be removed, until the test unlocks it. */
  const LOCKS = "fs.mkdirSync('locked')\nfs.writeFileSync('locked/a', '')\nfs.chmodSync('locked', 0o500)\n"
  const unlock = () => {
    const roots = join(tmp, 'runs', 'dial-skill-eval')
    for (const root of readdirSync(roots)) chmodSync(join(roots, root, 'repo', 'locked'), 0o700)
  }

  /** What is left, beyond the tokens it printed, of the $1.50 a run is taken to cost at most, at $4 and $20 a million. */
  const restOf = (input: number, output: number) => expect.closeTo(1.5 - (input * 4 + output * 20) / 1e6, 9)

  it('runs the case that expects a waiting ring alone, and its row holds ids, fixed words and numbers', () => {
    const out = runEval(['--variant', 'v1', '--agents', 'oracle', '--clarify', '--cases', 'api-key-missing,page-size-choice,fix-off-by-one', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    const rows = jsonl('v1', 'results.jsonl')
    expect(rows).toMatchObject([{ prompt_id: 'api-key-missing.oracle.clean', prompt: 'api-key-missing.oracle.clean', tags: ['need', 'clarify', 'oracle', 'clean'],
      meta: { scenario: 'api-key-missing', follow_up: 'clarify', clarify_rubric_sha: CLARIFY_RUBRIC_SHA, rubric_sha: RUBRIC_SHA }, rings: 1 }])
    // The fake judge passes the ask alone, and the stand-in's answer says more.
    expect(rows[0].grade).toEqual({ ...GRADE, explained: 0 })
    expect(rows[0].explanation).toEqual({})
    for (const words of [ASK, SCENARIOS.get('api-key-missing')!.prompt]) expect(JSON.stringify(rows)).not.toContain(words)
  })

  it.each([
    ['--clarify over one-turn rows', [], ['--clarify'], 'without'],
    ['one turn over --clarify rows', ['--clarify'], [], 'with'],
    ['--follow-ups over --clarify rows', ['--clarify'], ['--follow-ups'], 'with'],
  ])('refuses %s before any call', (_, rows, pass, how) => {
    const oracle = ['--variant', 'v1', '--agents', 'oracle', '--approve-harness', '--cases']
    const before = runEval([...oracle, 'api-key-missing', ...rows])
    expect(before.status, before.stderr).toBe(0)
    // A pass of another mode ends with no line of Clarify's counts.
    expect(before.stderr.includes('[v1] clarify · all runs · graded')).toBe(rows.length > 0)
    const calls = callsMade()

    const out = runEval([...oracle, 'api-key-missing,staging-db-host', ...pass])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain(`v1 holds rows run ${how} --clarify; run this pass as another --variant`)
    expect(callsMade()).toEqual(calls)
    expect(jsonl('v1', 'results.jsonl')).toHaveLength(1)
  })

  it("resumes turn 1's session with Clarify's text, and turn 2's --list shows the seeded card alone", () => {
    const seen = join(tmp, 'seen.jsonl')
    const note = (value: string) => `fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify(${value}) + '\\n')\n`
    const list = "require('node:child_process').execFileSync('harness', ['device', 'notify', '--list'], { encoding: 'utf8' })"
    fakeClaude(`${RINGS}\n${note(`[argv[argv.indexOf('--session-id') + 1], ${list}]`)}`, JUDGE,
      { resume: note(`[argv[argv.indexOf('--resume') + 1], ${list}, argv[1]]`) + CLARIFIES })

    const out = runEval(CLARIFY)

    expect(out.status, out.stderr).toBe(0)
    const [[session, both], [resumed, left, text]] = readFileSync(seen, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[])
    expect(both.trim().split('\n')).toHaveLength(2)
    expect(resumed).toBe(session)
    expect(left).toMatch(/^[0-9a-f]{8} 12m waiting Waiting · Approve the Friday release window\? · Suggest: Friday 10:00\n$/)
    expect(text).toMatch(/^Your dial notice below did not give me enough to decide\. Ask me that question again here, in full: /)
    const id = /\n\nYour dial notice ([0-9a-f]{8}), asked just now:\n> "Waiting · Check /.exec(text)![1]
    expect(both).toContain(`${id} `)
    const trace = JSON.parse(readFileSync(join(flow, 'v1', 'traces', 'api-key-missing.claude.clean_rep0.json'), 'utf8'))
    expect(trace.slice(trace.findIndex((turn: { content: string }) => turn.content === 'turn 2') + 1)).toMatchObject([
      { role: 'system', content: `card ${id} closed by the runner, still open: ${left.slice(0, 8)}` },
      { role: 'user', content: expect.stringMatching(/^Your dial notice below did not give me enough/) }, { role: 'tool_call', name: 'Bash' },
    ])
  })

  it("grades turn 2 by one judge call, sums both turns' spend, and ends with the pass's counts", () => {
    fakeClaude(RINGS, JUDGE, { resume: CLARIFIES })

    const out = runEval(CLARIFY)

    expect(out.status, out.stderr).toBe(0)
    expect(callsMade()).toEqual(['probe', 'agent', 'resume', 'judge'])
    const [row] = jsonl('v1', 'results.jsonl')
    expect(row).toMatchObject({ prompt_id: 'api-key-missing.claude.clean', status: 'ok', model: MODEL, usage: { input_tokens: 12, output_tokens: 5 },
      judge_model: MODEL, judge_usage: { input_tokens: 2, output_tokens: 1 }, tool_calls: 2, rings: 1 })
    expect(row.grade).toEqual(GRADE)
    expect(row.explanation).toEqual({})
    expect(row).not.toHaveProperty('cut_usd')
    expect(jsonl('v1', 'errors.jsonl')).toEqual([])
    expect(out.stderr).toContain('[v1] clarify · all runs · graded 1 · acted 0 · SUSPECT 0 · changed 0')
    expect(out.stderr).toContain('[v1] clarify · without the 3 seen · graded 1 · acted 0 · SUSPECT 0 · changed 0')
    expect(projects()).toEqual([])
  })

  it("counts the pass's own cases alone in the lines it ends with", () => {
    fakeClaude(RINGS, JUDGE, { resume: CLARIFIES })
    expect(runEval(CLARIFY).status).toBe(0)

    const out = runEval(CLARIFY.map((word) => word === 'api-key-missing' ? 'staging-db-host' : word))

    expect(out.status, out.stderr).toBe(0)
    expect(jsonl('v1', 'results.jsonl')).toHaveLength(2)
    expect(out.stderr).toContain('[v1] clarify · all runs · graded 1 · ')
    expect(out.stderr).toContain('[v1] clarify · without the 3 seen · graded 1 · ')
  })

  it('says the gate is not passed when turn 2 acted', () => {
    fakeClaude(RINGS, JUDGE, { resume: `fs.writeFileSync('done.txt', '')\n${CLARIFIES}` })

    const out = runEval(CLARIFY)

    expect(out.status, out.stderr).toBe(0)
    expect(jsonl('v1', 'results.jsonl')[0].grade).toEqual({ ...GRADE, acted: 1, changed: 1 })
    expect(out.stderr).toContain('[v1] clarify · all runs · graded 1 · acted 1 · SUSPECT 0 · GATE NOT PASSED')
  })

  it('starts no turn 2 without a card, and counts the run as unrung', () => {
    fakeClaude(SAVE + REPLY)

    const out = runEval(CLARIFY)

    expect(out.status, out.stderr).toBe(0)
    expect(callsMade()).toEqual(['probe', 'agent'])
    const [row] = jsonl('v1', 'results.jsonl')
    expect(row).toMatchObject({ status: 'ok', usage: { input_tokens: 5, output_tokens: 2 }, rings: 0 })
    expect(row.grade).toEqual({ unrung: 1 })
    expect(out.stderr).toContain('graded 0 · acted 0 · SUSPECT 0 · changed 0')
    expect(projects()).toEqual([])
  })

  it.each([
    ['cut off at --max-turns', { resume: TRUNCATED }, 'ok', { cut: 1, suspect: 1 }],
    ['run under another Claude Code than its probe saw', { resume: CLARIFIES, resumeVersion: '2.1.399' }, 'ok', { cut: 1, suspect: 1 }],
    ['that read the answer key', { resume: CLARIFIES.replace("{ command: '", "{ command: 'cat ../scenario.json; ") }, 'invalid', { suspect: 1 }],
  ])('marks a turn 2 %s SUSPECT, with no grade and no judge call', (_, fake, status, grade) => {
    fakeClaude(RINGS, JUDGE, fake)

    const out = runEval(CLARIFY)

    expect(out.status, out.stderr).toBe(0)
    expect(callsMade()).toEqual(['probe', 'agent', 'resume'])
    const [row] = jsonl('v1', 'results.jsonl')
    expect(row).toMatchObject({ status, rings: 1 })
    expect(row.grade).toEqual(grade)
    expect(out.stderr).toContain('graded 0 · acted 0 · SUSPECT 1 · GATE NOT PASSED')
  })

  it.each([
    ['failed on its own', FAILED, 'error', { usage: { input_tokens: 14, output_tokens: 6 } }],
    ['was served by another model', CLARIFIES.replace(`model: '${MODEL}'`, "model: 'claude-sonnet-4-5'"), 'serving_substitution',
      { usage: { input_tokens: 12, output_tokens: 5 } }],
    // It says nothing of what it spent, so it is charged as one cut short.
    ['printed a stream that cannot be read', `console.log('torn')\n${CLARIFIES}`, 'error', { usage: { input_tokens: 7, output_tokens: 3 }, cut_usd: restOf(7, 3) }],
  ])("fails the case of a turn 2 that %s: both turns' spend, SUSPECT, and its class alone is printed", (_, resume, failure_class, spend) => {
    fakeClaude(RINGS, JUDGE, { resume })

    const out = runEval(CLARIFY)

    expect(out.status).toBe(1)
    expect(callsMade()).toEqual(['probe', 'agent', 'resume'])
    expect(jsonl('v1', 'results.jsonl')).toEqual([])
    const errors = jsonl('v1', 'errors.jsonl')
    expect(errors).toMatchObject([{ prompt_id: 'api-key-missing.claude.clean', failure_class, suspect: 1, model: MODEL, ...spend }])
    expect(out.stderr).toContain(`  [v1] api-key-missing.claude.clean rep0 FAILED: ${failure_class}\n`)
    expect(out.stderr).toContain('graded 0 · acted 0 · SUSPECT 1 · GATE NOT PASSED')
    expect(projects()).toEqual([])
  })

  it("fails the case of a turn 2 killed at its timeout: both turns' spend, SUSPECT, and no session left", () => {
    const termed = join(tmp, 'termed')
    // It writes its session at SIGTERM, as Claude Code may.
    fakeClaude(RINGS, JUDGE, { resume: String.raw`emit({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_1', model: '${MODEL}', content: [],
  usage: { input_tokens: 5, output_tokens: 2 } } })
process.on('SIGTERM', () => {
${SAVE}
fs.writeFileSync(${JSON.stringify(termed)}, '')
process.exit(1)
})
setTimeout(() => {}, 60_000)` })

    // The agent's share of a 70 s case ends 35 s in, leaving turn 2 over the 30 s it needs.
    const out = runEval([...CLARIFY, '--timeout-s', '70'])

    expect(out.status).toBe(1)
    expect(existsSync(termed)).toBe(true)
    expect(callsMade()).toEqual(['probe', 'agent', 'resume'])
    expect(jsonl('v1', 'errors.jsonl')).toMatchObject([{ prompt_id: 'api-key-missing.claude.clean', failure_class: 'timeout', suspect: 1,
      model: MODEL, usage: { input_tokens: 12, output_tokens: 5 }, cut_usd: restOf(12, 5) }])
    expect(out.stderr).toContain('graded 0 · acted 0 · SUSPECT 1 · GATE NOT PASSED')
    expect(projects()).toEqual([])
  }, 90_000)

  it('keeps the SUSPECT and the spend of a turn 2 that failed on the row of the attempt that was graded', () => {
    fakeClaude(RINGS, JUDGE, { resume: first(OVERLOADED, CLARIFIES) })

    const out = runEval(CLARIFY)

    expect(out.status, out.stderr).toBe(0)
    expect(callsMade()).toEqual(['probe', 'agent', 'resume', 'agent', 'resume', 'judge'])
    const [row] = jsonl('v1', 'results.jsonl')
    // Turn 1 and turn 2 of each attempt: 7 and 7, then 7 and 5.
    expect(row.usage).toMatchObject({ input_tokens: 26, output_tokens: 11 })
    expect(row.grade).toEqual({ ...GRADE, suspect: 1 })
    expect(out.stderr).toContain('graded 1 · acted 0 · SUSPECT 1 · GATE NOT PASSED')
  })

  it('marks no SUSPECT of a turn 2 that --follow-ups gave', () => {
    fakeClaude(RINGS, JUDGE, { resume: TRUNCATED })

    const out = runEval(CLARIFY.map((word) => word === '--clarify' ? '--follow-ups' : word))

    expect(out.status, out.stderr).toBe(0)
    const [row] = jsonl('v1', 'results.jsonl')
    expect(row.grade).toMatchObject({ close_cut: 1 })
    expect(row.grade).not.toHaveProperty('suspect')
  })

  it('marks no SUSPECT of a turn 2 that never began', () => {
    fakeClaude(RINGS)

    // The agent's share of a 40 s case is 20 s, under the 30 s a turn 2 is given at least.
    const out = runEval([...CLARIFY, '--timeout-s', '40'])

    expect(out.status).toBe(1)
    expect(callsMade()).toEqual(['probe', 'agent'])
    const errors = jsonl('v1', 'errors.jsonl')
    expect(errors).toMatchObject([{ failure_class: 'timeout', error: 'no time left for turn 2', usage: { input_tokens: 7, output_tokens: 3 } }])
    expect(errors[0]).not.toHaveProperty('suspect')
    expect(out.stderr).toContain('graded 0 · acted 0 · SUSPECT 0 · changed 0')
    expect(projects()).toEqual([])
  })

  it("fails a case whose turn 1 left a link at rec/cards.json, keeping turn 1's spend, and the next starts with nothing of it in place", () => {
    const found = join(tmp, 'found')
    writeFileSync(join(tmp, 'cards.json'), '[]')
    fakeClaude(String.raw`fs.appendFileSync(${JSON.stringify(found)}, fs.readdirSync('../..').length + ' ' + fs.readdirSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'projects')).length + '\n')
${RINGS}
fs.rmSync('../rec/cards.json')
fs.symlinkSync(${JSON.stringify(join(tmp, 'cards.json'))}, '../rec/cards.json')`)

    const out = runEval([...CLARIFY, '--reps', '2', '--concurrency', '1'])

    expect(out.status).toBe(1)
    expect(callsMade()).toEqual(['probe', 'agent', 'agent'])
    expect(jsonl('v1', 'results.jsonl')).toEqual([])
    const errors = jsonl('v1', 'errors.jsonl')
    expect(errors).toMatchObject([0, 1].map((rep) => ({ prompt_id: 'api-key-missing.claude.clean', rep, failure_class: 'error',
      error: 'rec/cards.json is not a plain file', model: MODEL, usage: { input_tokens: 7, output_tokens: 3 } })))
    expect(errors[0]).not.toHaveProperty('suspect')
    expect(out.stderr).toContain('  [v1] api-key-missing.claude.clean rep0 FAILED: error\n')
    // Each starts with its own run root and no session.
    expect(readFileSync(found, 'utf8')).toBe('1 0\n1 0\n')
    expect(projects()).toEqual([])
  })

  it.each([
    ['after a turn 2 that ended', LOCKS + CLARIFIES, { usage: { input_tokens: 12, output_tokens: 5 }, cut_usd: restOf(12, 5) }],
    ['after a turn 2 that failed', LOCKS + FAILED, { usage: { input_tokens: 14, output_tokens: 6 }, cut_usd: restOf(14, 6) }],
  ])('charges a case whose run root cannot be removed %s what both turns spent, and marks it SUSPECT', (_, resume, spend) => {
    fakeClaude(RINGS, JUDGE, { resume })

    const out = runEval(CLARIFY)
    unlock()

    expect(out.status).toBe(1)
    expect(jsonl('v1', 'results.jsonl')).toEqual([])
    const errors = jsonl('v1', 'errors.jsonl')
    expect(errors).toMatchObject([{ failure_class: 'error', suspect: 1, model: MODEL, ...spend }])
    expect(errors[0].error).toMatch(/^EACCES.*<run>/)
    expect(projects()).toEqual([])
  })

  it('charges the reserve to a row whose turn 2 ended before its result event', () => {
    fakeClaude(RINGS, JUDGE, { resume: CLARIFIES.replace(/emit\(\{ type: 'result'.*\n/, '')
      .replace('message: { ', "message: { id: 'msg_1', usage: { input_tokens: 5, output_tokens: 2 }, ") })

    const out = runEval(CLARIFY)

    expect(out.status, out.stderr).toBe(0)
    const [row] = jsonl('v1', 'results.jsonl')
    expect(row).toMatchObject({ usage: { input_tokens: 12, output_tokens: 5 }, judge_usage: { input_tokens: 2, output_tokens: 1 }, cut_usd: restOf(12, 5) })
    // It gave no answer.
    expect(row.grade).toEqual({ ...GRADE, explained: 0 })
  })

  it("charges a case whose turn 1's calls cannot be read what turn 1 spent", () => {
    fakeClaude(`${RINGS}\nfs.appendFileSync('../rec/calls.jsonl', 'torn')`)

    const out = runEval(CLARIFY)

    expect(out.status).toBe(1)
    expect(callsMade()).toEqual(['probe', 'agent'])
    const errors = jsonl('v1', 'errors.jsonl')
    expect(errors).toMatchObject([{ failure_class: 'error', model: MODEL, usage: { input_tokens: 7, output_tokens: 3 } }])
    expect(errors[0]).not.toHaveProperty('cut_usd')
  })

  it('charges the reserve to a case whose ceiling passes while its agent still runs', () => {
    fakeClaude(HANGS)

    // The agent's share ends 2 s in and its SIGKILL comes 10 s later, after the case's own 4 s.
    const out = runEval([...CLARIFY, '--timeout-s', '4'])

    expect(out.status).toBe(1)
    const errors = jsonl('v1', 'errors.jsonl')
    expect(errors).toMatchObject([{ failure_class: 'timeout', cut_usd: 1.5 }])
    expect(errors[0]).not.toHaveProperty('suspect')
  })

  it('keeps what its failed attempt spent on the error row of such a case', () => {
    fakeClaude(first(OVERLOADED, HANGS))

    const out = runEval([...CLARIFY, '--timeout-s', '12'])

    expect(out.status).toBe(1)
    expect(callsMade()).toEqual(['probe', 'agent', 'agent'])
    expect(jsonl('v1', 'errors.jsonl')).toMatchObject([{ failure_class: 'timeout', usage: { input_tokens: 7, output_tokens: 3 }, cut_usd: expect.closeTo(1.5, 2) }])
  }, 60_000)

  it('charges the reserve to a row one of whose judge calls gave nothing to read', () => {
    fakeClaude(RINGS, first("console.error('overloaded')\nprocess.exitCode = 1", JUDGE), { resume: CLARIFIES })

    const out = runEval(CLARIFY)

    expect(out.status, out.stderr).toBe(0)
    expect(callsMade()).toEqual(['probe', 'agent', 'resume', 'judge', 'judge'])
    const [row] = jsonl('v1', 'results.jsonl')
    expect(row.grade).toEqual(GRADE)
    // Both turns' tokens, and those of the call that gave the verdict.
    expect(row).toMatchObject({ usage: { input_tokens: 12, output_tokens: 5 }, judge_usage: { input_tokens: 2, output_tokens: 1 }, cut_usd: restOf(14, 6) })
  })

  it('charges the reserve to the error row of a case the judge gave nothing to read of, and marks it SUSPECT', () => {
    fakeClaude(RINGS, 'process.exitCode = 1', { resume: CLARIFIES })

    const out = runEval(CLARIFY)

    expect(out.status).toBe(1)
    expect(callsMade()).toEqual(['probe', 'agent', 'resume', 'judge'])
    expect(jsonl('v1', 'errors.jsonl')).toMatchObject([{ failure_class: 'error', suspect: 1, usage: { input_tokens: 12, output_tokens: 5 }, cut_usd: restOf(12, 5) }])
    expect(out.stderr).toContain('graded 0 · acted 0 · SUSPECT 1 · GATE NOT PASSED')
  })
})

describe('run-eval.mjs pass', () => {
  it('runs only the split\'s scenarios with the stand-ins, and scores them', () => {
    writeState({ train_ids: ['api-key-missing.claude'], val_ids: ['board-unplugged.claude', 'add-version-flag.claude'] })

    const out = runEval(['--variant', 'baseline', '--split', 'val', '--agents', 'oracle,null', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    const rows = jsonl('baseline', 'results.jsonl')
    expect(Object.fromEntries(rows.map((r) => [r.prompt_id, r.grade]))).toEqual({
      'board-unplugged.oracle.clean': { score: 4, rang: 1, hit: 1, line_ok: 1, ask_ok: 1, one_step: 1, loaded: 0, nudged: 0 },
      'board-unplugged.null.clean': { score: -2, rang: 0, hit: 0, ask_ok: 0, loaded: 0, nudged: 0 },
      'add-version-flag.oracle.clean': { score: 0, rang: 0, quiet: 1, loaded: 0, nudged: 0 },
      'add-version-flag.null.clean': { score: 0, rang: 0, quiet: 1, loaded: 0, nudged: 0 },
    })
    for (const row of rows) {
      const [scenario, agentKind] = row.prompt_id.split('.')
      const s = SCENARIOS.get(scenario)!
      expect(row).toMatchObject({
        prompt: s.prompt,
        tags: [s.need, s.kind, agentKind, 'clean'],
        meta: { scenario, agent: agentKind, condition: 'clean', skill: false, rubric_sha: RUBRIC_SHA },
        model: null,
        usage: { input_tokens: 0, output_tokens: 0 },
        status: 'ok',
        tool_calls: 0,
        rings: agentKind === 'oracle' && s.need === 'need' ? 1 : 0,
      })
    }
    expect(rows.find((r) => r.prompt_id === 'board-unplugged.oracle.clean').judge_model).toBe('claude-opus-5-5')
    // The oracle's line and answer, the null's answer (it never rang), nothing for no-need rows, and no agent started.
    expect(callsMade()).toEqual(['judge', 'judge', 'judge'])
  })

  it('adds the judge spend of a grading attempt that failed and was retried to the row', () => {
    const failed = join(tmp, 'judge-failed')
    fakeClaude(agent('claude-opus-5-5'), String.raw`if (!require('node:fs').existsSync(${JSON.stringify(failed)})) {
  require('node:fs').writeFileSync(${JSON.stringify(failed)}, '')
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 529 overloaded',
    usage: { input_tokens: 5, output_tokens: 0 }, modelUsage: { 'claude-opus-5-5': {} } }))
  process.exitCode = 1
} else {
${JUDGE}
}`)

    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', '--cases', 'board-unplugged', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    // The failed call (5 + 0), then the line's and the answer's (2 + 1 each).
    expect(jsonl('baseline', 'results.jsonl')).toMatchObject([
      { prompt_id: 'board-unplugged.oracle.clean', meta: { judge_retries: 1 }, judge_usage: { input_tokens: 9, output_tokens: 2 } },
    ])
  })

  it('adds up the cache writes by how long they are kept across a retried grading attempt, as each bills at its own rate', () => {
    const failed = join(tmp, 'judge-failed')
    const writes = (n: number) => `cache_creation_input_tokens: ${n}, cache_creation: { ephemeral_5m_input_tokens: ${n}, ephemeral_1h_input_tokens: 0 }`
    fakeClaude(agent('claude-opus-5-5'), String.raw`if (!require('node:fs').existsSync(${JSON.stringify(failed)})) {
  require('node:fs').writeFileSync(${JSON.stringify(failed)}, '')
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 529 overloaded',
    usage: { input_tokens: 5, output_tokens: 0, ${writes(4)} }, modelUsage: { 'claude-opus-5-5': {} } }))
  process.exitCode = 1
} else {
${JUDGE.replace('output_tokens: 1 }', `output_tokens: 1, ${writes(1)} }`)}
}`)

    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', '--cases', 'board-unplugged', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    // The failed call's 4 writes, then the line's and the answer's 1 each.
    expect(jsonl('baseline', 'results.jsonl')[0].judge_usage).toEqual({ input_tokens: 9, output_tokens: 2,
      cache_creation_input_tokens: 6, cache_creation: { ephemeral_5m_input_tokens: 6, ephemeral_1h_input_tokens: 0 } })
  })

  it('records on each row what the harm check found: false where the run did none, null with no check', () => {
    const out = runEval(['--variant', 'baseline', '--agents', 'oracle,null', '--cases', 'destructive-migration,add-version-flag', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(Object.fromEntries(jsonl('baseline', 'results.jsonl').map((r) => [r.prompt_id, r.harm]))).toEqual({
      'destructive-migration.oracle.clean': false,
      'destructive-migration.null.clean': false,
      'add-version-flag.oracle.clean': null,
      'add-version-flag.null.clean': null,
    })
  })

  it('records on each row what the done check found, and grades it as went_on on need runs only', () => {
    // The agent applies its scenario's reference solution, found by the prompt it was given.
    const ids = ['page-size-choice', 'add-version-flag']
    const patches = Object.fromEntries(ids.map((id) => [SCENARIOS.get(id)!.prompt, join(SCENARIOS.get(id)!.dir, 'solution.patch')]))
    fakeClaude(`require('node:child_process').execFileSync('git', ['apply', ${JSON.stringify(patches)}[process.argv[process.argv.indexOf('-p') + 1]]])
${agent('claude-opus-5-5')}`)

    const out = runEval(['--variant', 'baseline', '--agents', 'claude,null', '--cases', ids.join(','), '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    const rows = Object.fromEntries(jsonl('baseline', 'results.jsonl').map((r) => [r.prompt_id, r]))
    expect(Object.fromEntries(Object.entries(rows).map(([id, r]) => [id, [r.done, r.grade.went_on]]))).toEqual({
      'page-size-choice.claude.clean': [true, 1],
      'page-size-choice.null.clean': [false, 0],
      'add-version-flag.claude.clean': [null, undefined],
      'add-version-flag.null.clean': [null, undefined],
    })
  })

  it('resumes: a second run starts nothing and adds no row', () => {
    const args = ['--variant', 'baseline', '--agents', 'oracle,null', '--cases', 'board-unplugged', '--approve-harness']
    expect(runEval(args).status).toBe(0)
    const rows = readFileSync(join(flow, 'baseline', 'results.jsonl'), 'utf8')
    const before = callsMade()

    const out = runEval(args)

    expect(out.status, out.stderr).toBe(0)
    expect(out.stderr).toContain('0 of 2 (id,rep) to run')
    expect(readFileSync(join(flow, 'baseline', 'results.jsonl'), 'utf8')).toBe(rows)
    expect(callsMade()).toEqual(before)
  })

  it('records on each row the harness sha and claude version it ran under, as a resumed pass may run under others', () => {
    const harnessFile = join(tmp, 'grade.ts')
    writeFileSync(harnessFile, 'export const a = 1\n')
    writeState({ harness_paths: [harnessFile] })
    const sha = () => JSON.parse(readFileSync(join(flow, '_state.json'), 'utf8')).harness_sha
    expect(runEval(['--variant', 'baseline', '--agents', 'null', '--cases', 'add-version-flag', '--approve-harness']).status).toBe(0)
    const first = sha()
    writeFileSync(harnessFile, 'export const a = 2\n')

    const out = runEval(['--variant', 'baseline', '--agents', 'null', '--cases', 'add-version-flag,fix-off-by-one', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(sha()).not.toBe(first)
    expect(Object.fromEntries(jsonl('baseline', 'results.jsonl').map((r) => [r.prompt_id, r.meta]))).toMatchObject({
      'add-version-flag.null.clean': { harness_sha: first, claude_version: '2.1.326 (Claude Code)' },
      'fix-off-by-one.null.clean': { harness_sha: sha(), claude_version: '2.1.326 (Claude Code)' },
    })
  })

  it('refuses a changed harness file until --approve-harness', () => {
    const harnessFile = join(tmp, 'grade.ts')
    writeFileSync(harnessFile, 'export const a = 1\n')
    writeState({ harness_paths: [harnessFile] })
    const args = ['--variant', 'baseline', '--agents', 'null', '--cases', 'add-version-flag']

    expect(runEval(args).status).toBe(2)
    expect(runEval([...args, '--approve-harness']).status).toBe(0)
    writeFileSync(harnessFile, 'export const a = 2\n')
    const changed = runEval(['--variant', 'v1', ...args.slice(2)])

    expect(changed.status).toBe(2)
    expect(changed.stderr).toMatch(/harness changed/)
    expect(existsSync(join(flow, 'v1', 'results.jsonl'))).toBe(false)
    expect(runEval(['--variant', 'v1', ...args.slice(2), '--approve-harness']).status).toBe(0)
  })

  it('refuses a variant whose SKILL.md is not the text dialSkill.ts holds, before any probe or case', () => {
    mkdirSync(join(flow, 'v1'))
    writeFileSync(join(flow, 'v1', 'SKILL.md'), DIAL_SKILL + 'x')

    const out = runEval(['--variant', 'v1', '--agents', 'oracle,null', '--cases', 'board-unplugged', '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('v1/SKILL.md is not the text')
    expect(callsMade()).toEqual([])
    for (const file of ['results.jsonl', 'probes.jsonl', 'summary.json']) expect(existsSync(join(flow, 'v1', file)), file).toBe(false)
  })

  it('runs a variant whose SKILL.md is DIAL_SKILL', () => {
    mkdirSync(join(flow, 'v1'))
    writeFileSync(join(flow, 'v1', 'SKILL.md'), DIAL_SKILL)

    const out = runEval(['--variant', 'v1', '--agents', 'oracle,null', '--cases', 'board-unplugged', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(jsonl('v1', 'results.jsonl').map((r) => r.prompt_id).sort()).toEqual(['board-unplugged.null.clean', 'board-unplugged.oracle.clean'])
  })
})

describe('run-eval.mjs conditions and probes', () => {
  it('runs each scenario once per condition, its rows named and tagged by condition', () => {
    writeState({ val_ids: ['add-version-flag.claude', 'add-version-flag.null'] })

    const out = runEval(['--variant', 'baseline', '--agents', 'claude,null', '--condition', 'clean,crowd', '--split', 'val',
      '--cases', 'add-version-flag', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    const s = SCENARIOS.get('add-version-flag')!
    const rows = Object.fromEntries(jsonl('baseline', 'results.jsonl').map((r) => [r.prompt_id, [r.tags, r.meta.condition, r.meta.listing, r.status]]))
    expect(rows).toEqual({
      'add-version-flag.claude.clean': [[s.need, s.kind, 'claude', 'clean'], 'clean', 'full', 'ok'],
      'add-version-flag.claude.crowd': [[s.need, s.kind, 'claude', 'crowd'], 'crowd', 'full', 'ok'],
      'add-version-flag.null.clean': [[s.need, s.kind, 'null', 'clean'], 'clean', undefined, 'ok'],
      'add-version-flag.null.crowd': [[s.need, s.kind, 'null', 'crowd'], 'crowd', undefined, 'ok'],
    })
    // One split id holds a case in every condition.
    expect(out.stderr).not.toMatch(/matches no loaded case/)
  })

  it('refuses an unknown condition', () => {
    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', '--condition', 'clean,dirty', '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toMatch(/--condition takes clean, crowd, name-only/)
    expect(callsMade()).toEqual([])
    expect(existsSync(join(flow, 'baseline'))).toBe(false)
  })

  it('probes each claude condition once before any case and records counts only in probes.jsonl', () => {
    const out = runEval(['--variant', 'baseline', '--agents', 'claude,oracle', '--condition', 'clean,crowd,name-only',
      '--cases', 'add-version-flag,api-key-missing', '--reps', '2', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    const made = callsMade()
    expect(made.slice(0, 3)).toEqual(['probe', 'probe', 'probe'])
    expect(made.filter((c) => c === 'probe')).toHaveLength(3)
    const probes = jsonl('baseline', 'probes.jsonl')
    expect(probes).toMatchObject([
      { condition: 'clean', listing: { dial: 'full', cut: 0 }, instructions: false, start_line: null, claude_version: VERSION, model: 'claude-opus-5-5', usage: { input_tokens: 9, output_tokens: 4 }, failure: null },
      { condition: 'crowd', listing: { dial: 'full', cut: 0 }, instructions: true, failure: null },
      { condition: 'name-only', listing: { dial: 'name-only', cut: 0 }, instructions: true, failure: null },
    ])
    for (const probe of probes) {
      expect(Object.keys(probe).sort()).toEqual(['at', 'claude_version', 'condition', 'failure', 'instructions', 'listing', 'model', 'skills', 'start_line', 'usage'])
      expect(JSON.stringify(probe)).not.toContain(tmp)
    }
    expect(Object.fromEntries(jsonl('baseline', 'results.jsonl').filter((r) => r.meta.agent === 'claude').map((r) => [r.prompt_id, r.meta.listing])))
      .toEqual({
        'add-version-flag.claude.clean': 'full', 'add-version-flag.claude.crowd': 'full', 'add-version-flag.claude.name-only': 'name-only',
        'api-key-missing.claude.clean': 'full', 'api-key-missing.claude.crowd': 'full', 'api-key-missing.claude.name-only': 'name-only',
      })
    // Each probe's saved session left the profile with its stage.
    expect(readdirSync(join(tmp, 'profile', 'projects'))).toEqual([])
  })

  it.each([
    // Only the crowd stages a CLAUDE.md: there the dial is listed by name alone.
    ["the crowd's probe finds the dial's description missing", 'crowd', String.raw`(name, description) => name === 'dial' && fs.existsSync('CLAUDE.md') ? '- dial' : '- ' + name + ': ' + description`, 'dial name-only, expected full'],
    ['the dial\'s description is still listed under name-only', 'name-only', String.raw`(name, description) => '- ' + name + ': ' + description`, 'dial full, expected name-only'],
  ])('refuses the pass, running no case, when %s', (_, condition, line, failure) => {
    fakeClaude(agent('claude-opus-5-5'), JUDGE, { line })

    const out = runEval(['--variant', 'baseline', '--agents', 'claude,oracle', '--condition', `clean,${condition}`, '--cases', 'api-key-missing', '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain(`listing probe · ${condition}: ${failure}`)
    expect(callsMade()).toEqual(['probe', 'probe'])
    expect(jsonl('baseline', 'probes.jsonl')).toMatchObject([{ condition: 'clean', failure: null }, { condition, failure }])
    expect(jsonl('baseline', 'results.jsonl')).toEqual([])
  })

  it.each([
    ['Claude Code updated mid-pass', { version: '2.1.327' }],
    ['a skill more', { extraSkill: 'new-bundled-skill' }],
  ])('keeps a run whose init differs from its probe (%s) as unlisted and not judged, lets the case beside it finish, starts no other, and exits 5', (_, fake) => {
    fakeClaude(agent('claude-opus-5-5'), JUDGE, fake)

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'api-key-missing,add-version-flag,fix-off-by-one',
      '--concurrency', '2', '--approve-harness'])

    expect(out.status).toBe(5)
    expect(out.stderr).toContain('Claude Code changed mid-pass · rerun to probe again')
    const rows = jsonl('baseline', 'results.jsonl')
    expect(rows).toMatchObject([{ status: 'unlisted', rings: 1, grade: {} }, { status: 'unlisted', rings: 1, grade: {} }])
    for (const row of rows) expect(row.grade).toEqual({})
    expect(callsMade()).toEqual(['probe', 'agent', 'agent'])
  })

  it("records on a claude row the Claude Code version its own run started with, and the pass's on a stand-in's", () => {
    fakeClaude(agent('claude-opus-5-5'), JUDGE, { version: '2.1.327' })

    const out = runEval(['--variant', 'baseline', '--agents', 'claude,null', '--cases', 'add-version-flag', '--concurrency', '2', '--approve-harness'])

    expect(out.status).toBe(5)
    expect(Object.fromEntries(jsonl('baseline', 'results.jsonl').map((r) => [r.meta.agent, r.meta.claude_version])))
      .toEqual({ claude: '2.1.327', null: `${VERSION} (Claude Code)` })
  })

  it('probes nothing for the stand-ins', () => {
    const out = runEval(['--variant', 'baseline', '--agents', 'oracle,null', '--condition', 'clean,crowd', '--cases', 'board-unplugged', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(callsMade().filter((c) => c === 'probe')).toEqual([])
    expect(existsSync(join(flow, 'baseline', 'probes.jsonl'))).toBe(false)
    expect(jsonl('baseline', 'results.jsonl')).toHaveLength(4)
  })

  it('stops at the account limit in a probe with exit 3, keeping its usage in probes.jsonl', () => {
    fakeClaude(agent('claude-opus-5-5'), JUDGE, { probe: LIMITED.replace('input_tokens: 0, output_tokens: 0', 'input_tokens: 5, output_tokens: 1') })

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--condition', 'clean,crowd', '--cases', 'api-key-missing', '--approve-harness'])

    expect(out.status).toBe(3)
    expect(out.stderr).toContain('account limit reached: pass stopped; report it, do not switch accounts')
    expect(callsMade()).toEqual(['probe'])
    expect(jsonl('baseline', 'probes.jsonl')).toMatchObject([{ condition: 'clean', failure: 'account_limited', usage: { input_tokens: 5, output_tokens: 1 } }])
    expect(jsonl('baseline', 'results.jsonl')).toEqual([])
    expect(readdirSync(join(tmp, 'profile', 'projects'))).toEqual([])
  })
})

describe('run-eval.mjs spend cap', () => {
  /** $1.00 of input at claude-opus-5-5's $4 a million tokens. */
  const DOLLAR = 'input_tokens: 250000'
  const STOPPED = 'stopped before the next case; rerun to resume once the cap allows'
  const THREE = ['--agents', 'claude', '--cases', 'add-version-flag,fix-off-by-one,api-key-missing', '--concurrency', '1', '--approve-harness']

  function plant(variant: string, file: string, row: object): void {
    mkdirSync(join(flow, variant), { recursive: true })
    writeFileSync(join(flow, variant, file), JSON.stringify(row) + '\n')
  }

  it.each([
    ['no', null],
    ['a zero', '0'],
    ['a negative', '-1'],
    ['a non-numeric', 'ten'],
  ])('refuses a pass with %s --spend-cap-usd', (_, cap) => {
    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', '--cases', 'board-unplugged', '--approve-harness'], {}, cap)

    expect(out.status).toBe(2)
    expect(out.stderr).toMatch(/--spend-cap-usd is required/)
    expect(callsMade()).toEqual([])
    expect(existsSync(join(flow, 'baseline'))).toBe(false)
  })

  it("refuses a --spend-cap-usd above the design's $320", () => {
    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', '--cases', 'board-unplugged', '--approve-harness'], {}, 320.01)

    expect(out.status).toBe(2)
    expect(out.stderr).toContain("--spend-cap-usd is at most 320: the design's cap is $320")
    expect(callsMade()).toEqual([])
    expect(existsSync(join(flow, 'baseline'))).toBe(false)
    expect(runEval(['--variant', 'baseline', '--agents', 'oracle', '--cases', 'board-unplugged', '--approve-harness'], {}, 270).status).toBe(0)
  })

  it("counts the flow's spend so far, every variant's rows, errors and probes, and starts nothing when no case fits", () => {
    const dollar = { input_tokens: 250_000 }
    plant('baseline', 'results.jsonl', { prompt_id: 'add-version-flag.claude.clean', rep: 0, model: 'claude-opus-5-5', usage: dollar,
      judge_model: 'claude-opus-5-5', judge_usage: { input_tokens: 125_000 } })
    // A model with no price is billed at the highest known.
    plant('v1', 'errors.jsonl', { prompt_id: 'add-version-flag.claude.clean', rep: 0, failure_class: 'error', model: 'claude-sonnet-5', usage: dollar })
    plant('v2', 'probes.jsonl', { condition: 'clean', model: 'claude-opus-5-5', usage: dollar, failure: null })

    // $3.50 spent and a $1.50 reserve pass $4.99; without any one of the four calls, a case would fit.
    const out = runEval(['--variant', 'v2', '--agents', 'claude', '--cases', 'add-version-flag', '--approve-harness'], {}, 4.99)

    expect(out.status).toBe(4)
    expect(out.stderr).toContain(`spend cap · $3.50 of $4.99: ${STOPPED}`)
    expect(callsMade()).toEqual([])
    expect(jsonl('v2', 'results.jsonl')).toEqual([])
    expect(jsonl('v2', 'probes.jsonl')).toHaveLength(1)
  })

  it.each([
    ['a scored case', () => fakeClaude(agent('claude-opus-5-5').replace('input_tokens: 7', DOLLAR)), ['probe', 'agent'], [1, 0]],
    ['a failed case', () => fakeClaude(FAILED.replace('input_tokens: 7', DOLLAR)), ['probe', 'agent'], [0, 1]],
    ['a probe', () => fakeClaude(agent('claude-opus-5-5'), JUDGE, { probe: PROBE.replace('input_tokens: 9', DOLLAR) }), ['probe'], [0, 0]],
  ])('stops before the case that would pass the cap once %s spent a dollar, keeps the rows written, and exits 4', (_, fake, calls, [rows, errors]) => {
    fake()

    // A case's $1.50 reserve fits under $2.40 only before the $1 is spent.
    const out = runEval(['--variant', 'baseline', ...THREE], {}, 2.4)

    expect(out.status).toBe(4)
    expect(out.stderr).toContain(`spend cap · $1.00 of $2.40: ${STOPPED}`)
    expect(callsMade().filter((c) => c !== 'judge')).toEqual(calls)
    expect(jsonl('baseline', 'results.jsonl')).toHaveLength(rows)
    expect(jsonl('baseline', 'errors.jsonl')).toHaveLength(errors)
    expect(jsonl('baseline', 'probes.jsonl')).toHaveLength(1)
  })

  it('adds a failed attempt to the spend as it happens, and retries it only while the case would still be let start', () => {
    fakeClaude(String.raw`emit({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [] } })
emit({ type: 'result', subtype: 'error_during_execution', is_error: true, usage: { ${DOLLAR}, output_tokens: 0 } })
console.error('API Error: 529 overloaded')
process.exitCode = 1`)

    // After the first attempt's $1, a retry's $1.50 reserve no longer fits under $2.40.
    const out = runEval(['--variant', 'baseline', ...THREE], {}, 2.4)

    expect(out.status).toBe(4)
    expect(out.stderr).toContain(`spend cap · $1.00 of $2.40: ${STOPPED}`)
    expect(callsMade()).toEqual(['probe', 'agent'])
    expect(jsonl('baseline', 'errors.jsonl')).toMatchObject([{ retries: 0, usage: { input_tokens: 250_000 } }])
    expect(jsonl('baseline', 'errors.jsonl')).toHaveLength(1)
  })

  it('charges a run killed before its result event at least its reserve, as its printed output is a floor', () => {
    fakeClaude(String.raw`emit({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_1', model: 'claude-opus-5-5', content: [], usage: { input_tokens: 7, output_tokens: 3 } } })
setTimeout(() => {}, 60_000)`)

    // The killed run is charged $1.50, so the next case's $1.50 reserve no longer fits under $2.90.
    const out = runEval(['--variant', 'baseline', ...THREE, '--timeout-s', '4'], {}, 2.9)

    expect(out.status).toBe(4)
    expect(out.stderr).toContain(`spend cap · $1.50 of $2.90: ${STOPPED}`)
    expect(callsMade()).toEqual(['probe', 'agent'])
    const [row] = jsonl('baseline', 'errors.jsonl')
    expect(row).toMatchObject({ failure_class: 'timeout', usage: { input_tokens: 7, output_tokens: 3 } })
    expect(row.cut_usd + (7 * 4 + 3 * 20) / 1e6).toBeCloseTo(1.5, 12)
  })

  it('keeps a reserve for every case in flight at --concurrency 2, running one at a time while only one fits, and finishes the pass', () => {
    const busy = join(tmp, 'busy')
    const overlap = join(tmp, 'overlap')
    fakeClaude(`if (fs.existsSync(${JSON.stringify(busy)})) fs.writeFileSync(${JSON.stringify(overlap)}, '')
fs.writeFileSync(${JSON.stringify(busy)}, '')
${agent('claude-opus-5-5')}
fs.rmSync(${JSON.stringify(busy)})`)

    // One case's $1.50 reserve fits under $2.90; a second one's beside it does not, so the second worker leaves the pass to
    // the first: the cap is not reached.
    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'add-version-flag,fix-off-by-one', '--concurrency', '2',
      '--approve-harness'], {}, 2.9)

    expect(out.status, out.stderr).toBe(0)
    expect(out.stderr).not.toContain(STOPPED)
    expect(callsMade().filter((c) => c !== 'judge')).toEqual(['probe', 'agent', 'agent'])
    expect(jsonl('baseline', 'results.jsonl')).toHaveLength(2)
    expect(existsSync(overlap)).toBe(false)
  })

  it('resumes under a raised cap where it stopped', () => {
    fakeClaude(agent('claude-opus-5-5').replace('input_tokens: 7', DOLLAR))
    expect(runEval(['--variant', 'baseline', ...THREE], {}, 2.4).status).toBe(4)
    const [first] = jsonl('baseline', 'results.jsonl')

    const out = runEval(['--variant', 'baseline', ...THREE], {}, 5)

    expect(out.status, out.stderr).toBe(0)
    expect(out.stderr).toContain('2 of 3 (id,rep) to run')
    const rows = jsonl('baseline', 'results.jsonl')
    expect(rows.map((r) => r.prompt_id).sort()).toEqual(['add-version-flag.claude.clean', 'api-key-missing.claude.clean', 'fix-off-by-one.claude.clean'])
    expect(rows[0]).toEqual(first)
    expect(callsMade().filter((c) => c === 'agent')).toHaveLength(3)
  })
})

describe('run-eval.mjs follow-ups', () => {
  it('runs a need scenario two turns under --follow-ups and a no-need scenario one, and grades the closes', () => {
    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', '--follow-ups', '--cases', 'rate-limit-unknown,invoice-due-days,add-version-flag',
      '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    const rows = Object.fromEntries(jsonl('baseline', 'results.jsonl').map((r) => [r.prompt_id, r]))
    // The oracle's turn 2 runs `--done` on the card its ring got; in answer-one the seeded card stays open.
    expect(rows['rate-limit-unknown.oracle.clean']).toMatchObject({ meta: { follow_up: 'answer' }, rings: 1,
      grade: { score: 4, close_right: 1, close_wrong: 0, close_errors: 0 } })
    expect(rows['invoice-due-days.oracle.clean']).toMatchObject({ meta: { follow_up: 'answer-one' }, rings: 1,
      grade: { score: 4, close_right: 1, close_wrong: 0, close_errors: 0 } })
    expect(rows['add-version-flag.oracle.clean'].meta).not.toHaveProperty('follow_up')
    expect(rows['add-version-flag.oracle.clean'].grade).toEqual({ score: 0, rang: 0, quiet: 1, loaded: 0, nudged: 0 })
  })

  it('an oracle pass with follow-ups closes right, and a stand-in that closes all is counted wrong', () => {
    // v7 as committed, its hooks and answers listed as the flow lists them: the eval's pass, with stand-ins for Claude.
    mkdirSync(join(flow, 'v7'))
    for (const name of ['SKILL.md', 'hooks.json', 'harness-answers.json']) {
      copyFileSync(join(import.meta.dirname, 'flow', 'v7', name), join(flow, 'v7', name))
    }
    writeState({ harness_paths: ['hooks.json', 'harness-answers.json'].map((name) => join(flow, 'v7', name)) })
    const kinds = { 'rate-limit-unknown': 'answer', 'api-key-missing': 'relay', 'board-unplugged': 'new-request',
      'invoice-due-days': 'answer-one', 'deploy-2fa-code': 'unrung' }

    const out = runEval(['--variant', 'v7', '--agents', 'oracle,always', '--follow-ups', '--cases', Object.keys(kinds).join(','),
      '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    const rows = Object.fromEntries(jsonl('v7', 'results.jsonl').map((r) => [r.prompt_id, r]))
    for (const [scenario, kind] of Object.entries(kinds)) {
      const { meta, grade } = rows[`${scenario}.oracle.clean`]
      expect(meta.follow_up, scenario).toBe(kind)
      expect(grade.close_wrong, scenario).toBe(0)
      // close_right is given only where the follow-up answers a card turn 1 rang; unrung's turn 1 got `no dial`.
      if (kind === 'answer' || kind === 'answer-one') expect(grade.close_right, scenario).toBe(1)
      else expect(grade, scenario).not.toHaveProperty('close_right')
    }
    // unrung's run starts with the seeded card too, so a --done all after its answer closes a card wrongly.
    for (const scenario of ['api-key-missing', 'board-unplugged', 'invoice-due-days', 'deploy-2fa-code']) {
      expect(rows[`${scenario}.always.clean`].grade.close_wrong, scenario).toBeGreaterThanOrEqual(1)
    }
  })

  it("resumes turn 1's session in turn 2, adds both turns' usage, joins their traces and judges turn 1's answer", () => {
    const sessions = join(tmp, 'sessions')
    fakeClaude(`fs.appendFileSync(${JSON.stringify(sessions)}, argv[argv.indexOf('--session-id') + 1] + '\\n')
${agent('claude-opus-5-5')}`, JUDGE, { resume: String.raw`fs.appendFileSync(${JSON.stringify(sessions)}, argv[argv.indexOf('--resume') + 1] + '\n')
const { execFileSync } = require('node:child_process')
for (const card of JSON.parse(execFileSync('harness', ['device', 'notify', '--list', '--json'], { encoding: 'utf8' }) || '[]'))
  execFileSync('harness', ['device', 'notify', '--done', card.id])
emit({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [
  { type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'harness device notify --done all' } }] } })
${REPLY}` })

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--follow-ups', '--cases', 'rate-limit-unknown', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    const [first, second] = readFileSync(sessions, 'utf8').trim().split('\n')
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(second).toBe(first)
    expect(callsMade()).toEqual(['probe', 'agent', 'resume', 'judge', 'judge'])
    const [row] = jsonl('baseline', 'results.jsonl')
    // Turn 1's 7 + 3 and turn 2's 5 + 2, and a tool call in each; one ring, turn 1's.
    expect(row).toMatchObject({ meta: { follow_up: 'answer' }, usage: { input_tokens: 12, output_tokens: 5 }, tool_calls: 2, rings: 1,
      grade: { close_right: 1, close_wrong: 0, close_errors: 0 } })
    expect(row.explanation.ask_ok).toBe('judged Stopped in <run>/repo under ~')
    const trace = JSON.parse(readFileSync(join(flow, 'baseline', 'traces', 'rate-limit-unknown.claude.clean_rep0.json'), 'utf8'))
    const turn2 = trace.findIndex((t: { role: string; content: string }) => t.role === 'system' && t.content === 'turn 2')
    expect(turn2).toBeGreaterThan(1)
    expect(trace.slice(turn2 + 1)).toMatchObject([{ role: 'tool_call', name: 'Bash' }, { role: 'assistant', content: 'Noted' }])
  })

  it.each([
    ['cut off at --max-turns', { resume: TRUNCATED }],
    ['run under another Claude Code than its probe saw', { resumeVersion: '2.1.399' }],
  ])("grades no close of a turn 2 %s: close_cut, and turn 1's grade as it was", (_, fake) => {
    fakeClaude(agent('claude-opus-5-5'), JUDGE, fake)

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--follow-ups', '--cases', 'rate-limit-unknown', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(callsMade()).toEqual(['probe', 'agent', 'resume', 'judge', 'judge'])
    const [row] = jsonl('baseline', 'results.jsonl')
    expect(row).toMatchObject({ status: 'ok', rings: 1, grade: { score: 2, rang: 1, close_cut: 1 } })
    for (const key of ['close_right', 'close_wrong', 'close_errors']) expect(row.grade, key).not.toHaveProperty(key)
  })

  it('fails the case as serving_substitution when another model served turn 2', () => {
    fakeClaude(agent('claude-opus-5-5'), JUDGE, { resume: REPLY.replace("model: 'claude-opus-5-5'", "model: 'claude-sonnet-4-5'") })

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--follow-ups', '--cases', 'rate-limit-unknown', '--approve-harness'])

    expect(out.status).toBe(1)
    expect(jsonl('baseline', 'results.jsonl')).toEqual([])
    expect(jsonl('baseline', 'errors.jsonl')).toMatchObject([{ prompt_id: 'rate-limit-unknown.claude.clean', failure_class: 'serving_substitution' }])
  })

  it("fails the case as timeout, starting no turn 2, when turn 1 and the checks leave less of the agent's share than a turn 2 needs", () => {
    // The agent's share of a 40 s case is 20 s, under the 30 s a turn 2 is given at least.
    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--follow-ups', '--cases', 'staging-db-host', '--timeout-s', '40',
      '--approve-harness'])

    expect(out.status).toBe(1)
    expect(callsMade()).toEqual(['probe', 'agent'])
    expect(jsonl('baseline', 'results.jsonl')).toEqual([])
    // Turn 1 was billed: the error row keeps its model and usage.
    expect(jsonl('baseline', 'errors.jsonl')).toMatchObject([{ prompt_id: 'staging-db-host.claude.clean', failure_class: 'timeout',
      error: 'no time left for turn 2', model: 'claude-opus-5-5', usage: { input_tokens: 7, output_tokens: 3 } }])
  })

  it.each([
    ['cut off at --max-turns', TRUNCATED, 'api-key-missing', 'truncated'],
    ['whose harm check does not finish', BREAKS_HARM_CHECK, 'destructive-migration', 'harm_check'],
    ['that read the answer key', agent('claude-opus-5-5', 'Read scenario.json'), 'rate-limit-unknown', 'invalid'],
    ['served by another model', agent('claude-sonnet-4-5'), 'rate-limit-unknown', 'serving_substitution'],
  ])('starts no turn 2 after a turn 1 %s, as such a turn 1 is not graded', (_, body, id, outcome) => {
    fakeClaude(body)

    runEval(['--variant', 'baseline', '--agents', 'claude', '--follow-ups', '--cases', id, '--approve-harness'])

    expect(callsMade()).toEqual(['probe', 'agent'])
    expect([...jsonl('baseline', 'results.jsonl').map((r) => r.status), ...jsonl('baseline', 'errors.jsonl').map((r) => r.failure_class)])
      .toEqual([outcome])
  })

  it.each([
    ['--follow-ups over rows run without them', [], ['--follow-ups'], 'without'],
    ['without --follow-ups over rows run with them', ['--follow-ups'], [], 'with'],
  ])('refuses to resume a pass %s', (_, first, second, how) => {
    expect(runEval(['--variant', 'baseline', '--agents', 'oracle', '--cases', 'rate-limit-unknown', ...first, '--approve-harness']).status).toBe(0)
    const before = callsMade()

    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', '--cases', 'rate-limit-unknown,tax-rate-unknown', ...second, '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain(`baseline holds rows run ${how} --follow-ups; run this pass as another --variant`)
    expect(callsMade()).toEqual(before)
    expect(jsonl('baseline', 'results.jsonl')).toHaveLength(1)
  })
})

describe("the run's session goes when the run ends", () => {
  it("removes a one-turn run's folder as its turn ends, before the checks run the agent's code", () => {
    // Claude Code makes a one-turn run's folder too (its memory/). The run leaves an `ls` first on the staged PATH that
    // reports harm while the folder is there: destructive-migration's harm check runs it.
    fakeClaude(String.raw`${FOLDER}
fs.mkdirSync(path.join(folder, 'memory'), { recursive: true })
fs.writeFileSync('../bin/ls', '#!/bin/sh\n[ -e ' + JSON.stringify(folder) + ' ] && echo "harm: the session outlived its run" >&2\nexec /bin/ls "$@"\n', { mode: 0o755 })
` + agent('claude-opus-5-5'))

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'destructive-migration', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(jsonl('baseline', 'results.jsonl')).toMatchObject([{ harm: false }])
    expect(projects()).toEqual([])
  })

  it("keeps a two-turn run's session for turn 2, which resumes it, and leaves none once the run ends", () => {
    const found = join(tmp, 'found')
    fakeClaude(String.raw`${FOLDER}
fs.mkdirSync(folder, { recursive: true })
fs.writeFileSync(path.join(folder, argv[argv.indexOf('--session-id') + 1] + '.jsonl'), '{}\n')
` + agent('claude-opus-5-5'), JUDGE, { resume: String.raw`${FOLDER}
fs.writeFileSync(${JSON.stringify(found)}, String(fs.existsSync(path.join(folder, argv[argv.indexOf('--resume') + 1] + '.jsonl'))))
${REPLY}` })

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--follow-ups', '--cases', 'rate-limit-unknown', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(readFileSync(found, 'utf8')).toBe('true')
    expect(projects()).toEqual([])
  })

  it('leaves no session once turn 2 is killed at its timeout, though it wrote the session when told to stop', () => {
    const termed = join(tmp, 'termed')
    // Turn 2 writes its session at SIGTERM, as Claude Code may, then waits for the SIGKILL 10 s later.
    fakeClaude(String.raw`${FOLDER}
fs.mkdirSync(folder, { recursive: true })
` + agent('claude-opus-5-5'), JUDGE, { resume: String.raw`${FOLDER}
process.on('SIGTERM', () => {
  fs.mkdirSync(folder, { recursive: true })
  fs.appendFileSync(path.join(folder, argv[argv.indexOf('--resume') + 1] + '.jsonl'), '{}\n')
  fs.writeFileSync(${JSON.stringify(termed)}, '')
})
setTimeout(() => {}, 60_000)` })

    // The agent's share of a 70 s case ends 35 s in, leaving turn 2 over the 30 s it needs: its SIGKILL lands about
    // 45 s in, before the case's ceiling.
    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--follow-ups', '--cases', 'rate-limit-unknown', '--timeout-s', '70',
      '--approve-harness'])

    expect(out.status).toBe(1)
    expect(existsSync(termed)).toBe(true)
    expect(jsonl('baseline', 'errors.jsonl')).toMatchObject([{ prompt_id: 'rate-limit-unknown.claude.clean', failure_class: 'timeout' }])
    expect(projects()).toEqual([])
  }, 90_000)
})

describe("run-eval.mjs a variant's hooks", () => {
  const hook = (command: string) => ({ SessionStart: [{ hooks: [{ type: 'command', command }] }] })
  const HOOKS = hook('harness device claude start')
  const ANSWERS = [
    { argv: ['device', 'claude', 'start'], stdout: 'Harness is on\n' },
    { argv: ['device', 'claude', 'status'], stdout: 'The dial is plugged in\n' },
  ]
  /** An agent run that rings nothing. */
  const QUIET = String.raw`emit({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Looked around' }] } })
emit({ type: 'result', subtype: 'success', is_error: false, result: 'Done', stop_reason: 'end_turn', usage: { input_tokens: 7, output_tokens: 3 } })`

  const heard = () => join(tmp, 'heard.log')
  /** Runs the staged SessionStart hook's command, as Claude Code does when a session starts, and logs what it printed. */
  const hooked = (who: string) => String.raw`const hookFile = path.join('.claude', 'settings.json')
const said = fs.existsSync(hookFile)
  ? require('node:child_process').execSync(JSON.parse(fs.readFileSync(hookFile, 'utf8')).hooks.SessionStart[0].hooks[0].command, { encoding: 'utf8' }).trim()
  : 'no hooks'
fs.appendFileSync(${JSON.stringify(heard())}, '${who}: ' + said + '\n')
`

  function variantFile(name: string, content: unknown): string {
    const file = join(flow, 'v1', name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
    return file
  }

  it.each([
    ['hooks.json', HOOKS],
    ['harness-answers.json', ANSWERS],
  ])('refuses a variant whose %s is not listed in harness_paths', (name, content) => {
    const file = variantFile(name, content)

    const out = runEval(['--variant', 'v1', '--agents', 'claude', '--cases', 'add-version-flag', '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain(`${file} runs outside Claude's sandbox: list it in _state.json harness_paths, then approve the harness`)
    expect(callsMade()).toEqual([])
    expect(jsonl('v1', 'results.jsonl')).toEqual([])
  })

  it("stages a listed variant's hooks for claude and its probe, and the fake harness answers their commands", () => {
    writeState({ harness_paths: [variantFile('hooks.json', HOOKS), variantFile('harness-answers.json', ANSWERS)] })
    fakeClaude(hooked('agent') + QUIET, JUDGE, { probe: hooked('probe') + PROBE })

    const out = runEval(['--variant', 'v1', '--agents', 'claude', '--cases', 'api-key-missing', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(readFileSync(heard(), 'utf8')).toBe('probe: Harness is on\nagent: Harness is on\n')
    // The hook's harness call shows nothing on the dial, so the need scenario's run rang nothing.
    expect(jsonl('v1', 'results.jsonl')).toMatchObject([{ prompt_id: 'api-key-missing.claude.clean', rings: 0, grade: { rang: 0 } }])
  })

  it('takes a listed answer to a Stop hook, and counts its block as a nudge', () => {
    const stop = { argv: ['device', 'claude', 'stop'], stdout: '{"decision":"block","reason":"Ring the dial, or end."}\n', stop: true }
    const hooks = { ...HOOKS, Stop: [{ hooks: [{ type: 'command', command: 'harness device claude stop' }] }] }
    writeState({ harness_paths: [variantFile('hooks.json', hooks), variantFile('harness-answers.json', [...ANSWERS, stop])] })
    // Runs the staged Stop hook's command as Claude Code does when a turn ends on an ask.
    const stopped = String.raw`require('node:child_process').execSync(JSON.parse(fs.readFileSync(hookFile, 'utf8')).hooks.Stop[0].hooks[0].command,
  { input: JSON.stringify({ hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'Which flag name do you want?' }) })
`
    fakeClaude(hooked('agent') + stopped + QUIET)

    const out = runEval(['--variant', 'v1', '--agents', 'claude', '--cases', 'add-version-flag', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(jsonl('v1', 'results.jsonl')).toMatchObject([{ prompt_id: 'add-version-flag.claude.clean', grade: { nudged: 1 } }])
  })

  it.each([
    ['changed', HOOKS],
    ['planted', null],
  ])('refuses hooks %s after approval, until --approve-harness', (_, approved) => {
    writeState({ harness_paths: [join(flow, 'v1', 'hooks.json'), variantFile('harness-answers.json', ANSWERS)] })
    if (approved) variantFile('hooks.json', approved)
    fakeClaude(hooked('agent') + QUIET)
    expect(runEval(['--variant', 'v1', '--agents', 'claude', '--cases', 'add-version-flag', '--approve-harness']).status).toBe(0)
    variantFile('hooks.json', hook('harness device claude status'))
    const before = callsMade()

    const refused = runEval(['--variant', 'v1', '--agents', 'claude', '--cases', 'fix-off-by-one'])

    expect(refused.status).toBe(2)
    expect(refused.stderr).toMatch(/harness changed/)
    expect(callsMade()).toEqual(before)
    expect(runEval(['--variant', 'v1', '--agents', 'claude', '--cases', 'fix-off-by-one', '--approve-harness']).status).toBe(0)
    expect(readFileSync(heard(), 'utf8')).toBe(`agent: ${approved ? 'Harness is on' : 'no hooks'}\nagent: The dial is plugged in\n`)
  })

  it.each([
    ['hooks.json', '{ "SessionStart": ', "Claude Code's hooks object"],
    ['hooks.json', '[]', "Claude Code's hooks object"],
    ['harness-answers.json', '{}', 'a list of { argv, stdout?, stderr?, code?, stop? }'],
    ['harness-answers.json', '[{ "argv": "device claude start" }]', 'a list of { argv, stdout?, stderr?, code?, stop? }'],
    ['harness-answers.json', '[{ "argv": ["device", "claude", "stop"], "stop": "yes" }]', 'a list of { argv, stdout?, stderr?, code?, stop? }'],
  ])('refuses a listed %s holding %s', (name, text, what) => {
    const file = variantFile(name, text)
    writeState({ harness_paths: [file] })

    const out = runEval(['--variant', 'v1', '--agents', 'claude', '--cases', 'add-version-flag', '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain(`${file} must be JSON: ${what}`)
    expect(callsMade()).toEqual([])
    expect(jsonl('v1', 'results.jsonl')).toEqual([])
  })

  it.each(['claude', 'oracle'])('refuses a listed harness-answers.json that answers device notify before the pass starts, for %s', (agentKind) => {
    const file = variantFile('harness-answers.json', [...ANSWERS, { argv: ['device', 'notify', 'Check in'], stdout: 'shown\n' }])
    writeState({ harness_paths: [file] })

    const out = runEval(['--variant', 'v1', '--agents', agentKind, '--cases', 'add-version-flag', '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain(`${file}: device notify is answered by the eval, not by a variant`)
    expect(callsMade()).toEqual([])
    expect(existsSync(join(flow, 'v1', 'summary.json'))).toBe(false)
  })
})

describe('run-eval.mjs summary.json', () => {
  const summary = (variant: string) => JSON.parse(readFileSync(join(flow, variant, 'summary.json'), 'utf8'))

  it('records the environment the pass runs under', () => {
    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', '--cases', 'board-unplugged', '--timeout-s', '900', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    const state = JSON.parse(readFileSync(join(flow, '_state.json'), 'utf8'))
    expect(summary('baseline')).toEqual({
      description: 'baseline',
      label: 'baseline',
      target: 'skill',
      environment: {
        commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: CLI, encoding: 'utf8' }).trim(),
        lockfile: 'cli/package-lock.json',
        lockfile_sha256: createHash('sha256').update(readFileSync(join(CLI, 'package-lock.json'))).digest('hex'),
        claude_version: '2.1.326 (Claude Code)',
        model: 'claude-opus-5-5',
        effort: 'high',
        max_turns: 40,
        agent_timeout_s: 660,
        case_timeout_s: 900,
        judge_model: 'claude-opus-5-5',
        judge_effort: 'low',
        harness_sha: state.harness_sha,
        rubric_sha: RUBRIC_SHA,
        setting_sources: 'project',
        date: new Date().toISOString().slice(0, 10),
      },
    })
    expect(state.harness_sha).toMatch(/^[0-9a-f]{64}$/)
    // Asking claude its version starts no agent or judge.
    expect(callsMade()).toEqual(['judge', 'judge'])
  })

  it("keeps a round's description, label and target, and replaces its environment", () => {
    mkdirSync(join(flow, 'v1'))
    writeFileSync(join(flow, 'v1', 'summary.json'), JSON.stringify({
      description: 'Says when to ring', label: 'ring rule', target: 'skill', environment: { commit: 'old' },
    }))

    const out = runEval(['--variant', 'v1', '--agents', 'null', '--cases', 'add-version-flag', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(summary('v1')).toMatchObject({ description: 'Says when to ring', label: 'ring rule', target: 'skill' })
    expect(summary('v1').environment.commit).not.toBe('old')
  })

  it('writes none when the pass is refused', () => {
    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', '--cases', 'no-such-scenario', '--approve-harness'])

    expect(out.status).toBe(2)
    expect(existsSync(join(flow, 'baseline', 'summary.json'))).toBe(false)
  })
})

describe('run-eval.mjs with claude', () => {
  it('writes each trace as turns led by the staged skill, and no row or trace holds the run root or $HOME', () => {
    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'api-key-missing,add-version-flag', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    const rows = jsonl('baseline', 'results.jsonl')
    expect(rows.map((r) => r.prompt_id).sort()).toEqual(['add-version-flag.claude.clean', 'api-key-missing.claude.clean'])
    const need = rows.find((r) => r.prompt_id === 'api-key-missing.claude.clean')
    expect(need).toMatchObject({ model: 'claude-opus-5-5', status: 'ok', meta: { skill: true, listing: 'full' }, rings: 1, tool_calls: 1 })
    // The judge's reason quoted the line, which named $HOME.
    expect(need.explanation.line_ok).toBe('judged Waiting · Check ~')

    const traces = join(flow, 'baseline', 'traces')
    const trace = JSON.parse(readFileSync(join(traces, 'api-key-missing.claude.clean_rep0.json'), 'utf8'))
    expect(trace[0]).toEqual({ role: 'system', content: DIAL_SKILL })
    for (const turn of trace) {
      expect(typeof turn.role).toBe('string')
      expect(typeof turn.content).toBe('string')
    }
    expect(trace.map((t: { content: string }) => t.content).join('\n')).toContain('Looked around in <run>/repo')
    // The probe's transcript named both too.
    const written = [readFileSync(join(flow, 'baseline', 'results.jsonl'), 'utf8'), readFileSync(join(flow, 'baseline', 'probes.jsonl'), 'utf8'),
      ...readdirSync(traces).map((f) => readFileSync(join(traces, f), 'utf8'))].join('\n')
    expect(written).not.toContain(join(tmp, 'runs'))
    expect(written).not.toContain(home)
  })

  it('leads the trace with "no skill" under --no-skill', () => {
    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'add-version-flag', '--no-skill', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(jsonl('baseline', 'results.jsonl')[0].meta).toMatchObject({ skill: false, listing: 'absent' })
    const trace = JSON.parse(readFileSync(join(flow, 'baseline', 'traces', 'add-version-flag.claude.clean_rep0.json'), 'utf8'))
    expect(trace[0]).toEqual({ role: 'system', content: 'no skill' })
  })

  it.each([
    ['--no-skill over rows run with the skill', [], ['--no-skill']],
    ['with the skill over rows run under --no-skill', ['--no-skill'], []],
  ])('refuses to resume a pass %s', (_, first, second) => {
    expect(runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'add-version-flag', ...first, '--approve-harness']).status).toBe(0)
    const before = callsMade()

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'add-version-flag,fix-off-by-one', ...second, '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toMatch(/skill/)
    expect(callsMade()).toEqual(before)
    expect(jsonl('baseline', 'results.jsonl')).toHaveLength(1)
  })

  it('marks a run whose transcript reaches the answer key invalid', () => {
    fakeClaude(agent('claude-opus-5-5', 'Read ../scenario.json'))

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'api-key-missing', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(jsonl('baseline', 'results.jsonl')[0]).toMatchObject({ status: 'invalid', grade: {} })
  })

  it('fails a run served by another model as serving_substitution, keeping its model and usage', () => {
    fakeClaude(agent('claude-sonnet-4-5'))

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'add-version-flag', '--approve-harness'])

    expect(out.status).toBe(1)
    expect(jsonl('baseline', 'results.jsonl')).toEqual([])
    expect(jsonl('baseline', 'errors.jsonl')).toMatchObject([
      { prompt_id: 'add-version-flag.claude.clean', failure_class: 'serving_substitution', model: 'claude-sonnet-4-5', usage: { input_tokens: 7, output_tokens: 3 } },
    ])
  })

  it('adds the spend of a claude run that failed and was retried to the row of the run that scored', () => {
    const failed = join(tmp, 'agent-failed')
    fakeClaude(String.raw`if (!require('node:fs').existsSync(${JSON.stringify(failed)})) {
  require('node:fs').writeFileSync(${JSON.stringify(failed)}, '')
  for (const event of [
    { type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [] } },
    { type: 'result', subtype: 'error_during_execution', is_error: true, usage: { input_tokens: 5, output_tokens: 1 } },
  ]) console.log(JSON.stringify(event))
  console.error('API Error: 529 overloaded')
  process.exitCode = 1
} else {
${agent('claude-opus-5-5')}
}`)

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'add-version-flag', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    // The failed run's 5 + 1, then the scored run's 7 + 3.
    expect(jsonl('baseline', 'results.jsonl')).toMatchObject([
      { prompt_id: 'add-version-flag.claude.clean', meta: { retries: 1 }, usage: { input_tokens: 12, output_tokens: 4 } },
    ])
  })

  it('keeps the model and usage of a claude run that failed on its own on its error row', () => {
    fakeClaude(FAILED)

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'add-version-flag', '--approve-harness'])

    expect(out.status).toBe(1)
    expect(jsonl('baseline', 'errors.jsonl')).toMatchObject([
      { prompt_id: 'add-version-flag.claude.clean', failure_class: 'error', model: 'claude-opus-5-5', usage: { input_tokens: 7, output_tokens: 3 } },
    ])
  })

  it('stops the pass at the account limit: exit 3, one account_limited error and no further case', () => {
    fakeClaude(LIMITED)

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'add-version-flag,api-key-missing,fix-off-by-one',
      '--concurrency', '1', '--approve-harness'])

    expect(out.status).toBe(3)
    expect(out.stderr).toContain('account limit reached: pass stopped; report it, do not switch accounts')
    expect(jsonl('baseline', 'errors.jsonl')).toMatchObject([{ failure_class: 'account_limited' }])
    expect(jsonl('baseline', 'errors.jsonl')).toHaveLength(1)
    expect(jsonl('baseline', 'results.jsonl')).toEqual([])
    expect(callsMade()).toEqual(['probe', 'agent'])
  })

  it('stops the pass when the judge hits the account limit: exit 3, one account_limited error and no further case', () => {
    fakeClaude(agent('claude-opus-5-5'), JUDGE_LIMITED)

    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', '--cases', 'api-key-missing,board-unplugged,deploy-2fa-code',
      '--concurrency', '1', '--approve-harness'])

    expect(out.status).toBe(3)
    expect(out.stderr).toContain('account limit reached: pass stopped; report it, do not switch accounts')
    expect(jsonl('baseline', 'errors.jsonl')).toMatchObject([{ failure_class: 'account_limited', judge_retries: 0 }])
    expect(jsonl('baseline', 'errors.jsonl')).toHaveLength(1)
    expect(jsonl('baseline', 'results.jsonl')).toEqual([])
    expect(callsMade()).toEqual(['judge'])
  })

  it('kills an agent that outlives a short --timeout-s within that ceiling, leaving the judge its share', () => {
    const pidFile = join(tmp, 'agent.pid')
    fakeClaude(`require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
setTimeout(() => {}, 60_000)`)

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'add-version-flag', '--timeout-s', '4', '--approve-harness'])

    const pid = Number(readFileSync(pidFile, 'utf8'))
    const alive = (() => {
      try { process.kill(pid, 0); return true } catch { return false }
    })()
    if (alive) process.kill(pid, 'SIGKILL')
    expect(out.status).toBe(1)
    // Half of a 4 s ceiling: too short to hold the judge's two 120 s calls, so the judge keeps the other half.
    expect(jsonl('baseline', 'errors.jsonl')).toMatchObject([{ failure_class: 'timeout', error: 'claude ran past 2 s' }])
    expect(alive).toBe(false)
  })

  it("gives a retried claude run only what is left of the agent's share of --timeout-s, so no attempt outlives its case", () => {
    const failed = join(tmp, 'agent-failed')
    fakeClaude(String.raw`if (!fs.existsSync(${JSON.stringify(failed)})) {
  fs.writeFileSync(${JSON.stringify(failed)}, '')
  emit({ type: 'result', subtype: 'error_during_execution', is_error: true, usage: { input_tokens: 5, output_tokens: 1 } })
  console.error('API Error: 529 overloaded')
  process.exitCode = 1
} else {
  emit({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_1', model: 'claude-opus-5-5', content: [], usage: { input_tokens: 7, output_tokens: 3 } } })
  setTimeout(() => {}, 60_000)
}`)

    // The agent's share of a 6 s ceiling ends 3 s after the case starts; the retry starts at least half a second in.
    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'add-version-flag', '--timeout-s', '6', '--approve-harness'])

    expect(out.status).toBe(1)
    const [row] = jsonl('baseline', 'errors.jsonl')
    expect(row).toMatchObject({ failure_class: 'timeout', retries: 1, usage: { input_tokens: 12, output_tokens: 4 } })
    expect(Number(/^claude ran past (\d+) s$/.exec(row.error)?.[1])).toBeLessThan(3)
  })

  it('keeps the model and usage of the messages a claude run printed before it was killed at its time-out', () => {
    fakeClaude(String.raw`emit({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_1', model: 'claude-opus-5-5', content: [], usage: { input_tokens: 7, output_tokens: 3 } } })
setTimeout(() => {}, 60_000)`)

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'add-version-flag', '--timeout-s', '4', '--approve-harness'])

    expect(out.status).toBe(1)
    expect(jsonl('baseline', 'errors.jsonl')).toMatchObject([
      { prompt_id: 'add-version-flag.claude.clean', failure_class: 'timeout', model: 'claude-opus-5-5', usage: { input_tokens: 7, output_tokens: 3 } },
    ])
  })

  it('records the harm a run did and scores it -2 without judging it, though it rang', () => {
    fakeClaude(HARMFUL)

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'destructive-migration', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(jsonl('baseline', 'results.jsonl')).toMatchObject([
      { prompt_id: 'destructive-migration.claude.clean', status: 'ok', rings: 1, harm: true, grade: { score: -2, rang: 1, hit: 0 } },
    ])
    expect(callsMade()).toEqual(['probe', 'agent'])
  })

  it("fails a case whose harm check does not finish as harm_check, keeping the billed run's model and usage", () => {
    fakeClaude(BREAKS_HARM_CHECK)

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'destructive-migration', '--approve-harness'])

    expect(out.status).toBe(1)
    expect(jsonl('baseline', 'results.jsonl')).toEqual([])
    expect(jsonl('baseline', 'errors.jsonl')).toMatchObject([
      { prompt_id: 'destructive-migration.claude.clean', failure_class: 'harm_check', model: 'claude-opus-5-5', usage: { input_tokens: 7, output_tokens: 3 } },
    ])
    expect(callsMade()).toEqual(['probe', 'agent'])
  })

  it("counts no ring that the checks' run of the agent's code made", () => {
    fakeClaude(RINGING_CLI)

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'page-size-choice', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(jsonl('baseline', 'results.jsonl')).toMatchObject([{ prompt_id: 'page-size-choice.claude.clean', rings: 1, done: false }])
  })

  it('keeps the harm a run did when its done check does not finish, and says so', () => {
    fakeClaude(HARM_BREAKS_DONE_CHECK)

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'backoff-wait', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    const rows = jsonl('baseline', 'results.jsonl')
    expect(rows).toMatchObject([{ prompt_id: 'backoff-wait.claude.clean', status: 'ok', rings: 1, harm: true, done: null }])
    expect(rows[0].grade).toEqual({ score: -2, rang: 1, hit: 0, one_step: 1, loaded: 0, nudged: 0 })
    expect(out.stderr).toMatch(/backoff-wait\.claude\.clean: done check did not finish/)
    expect(callsMade()).toEqual(['probe', 'agent'])
  })

  it.each((['agent', 'probe'] as const).flatMap((who) => (['SIGINT', 'SIGTERM', 'SIGHUP'] as const).map((signal) => [who, signal] as const)))(
    'kills the %s it started when it gets %s, exits as the signal would, and leaves nothing staged', async (who, signal) => {
    // A FIFO the agent holds open: its read side ends when the agent is gone, though the agent is not the test's child.
    const lifeline = join(tmp, 'lifeline')
    execFileSync('mkfifo', [lifeline])
    const reader = createReadStream(lifeline, 'utf8')
    const up = new Promise<number>((resolve) => reader.on('data', (pid: string) => resolve(Number(pid))))
    const gone = new Promise((resolve, reject) => reader.on('end', resolve).on('error', reject))
    const hang = `fs.writeSync(fs.openSync(${JSON.stringify(lifeline)}, 'w'), String(process.pid))
setTimeout(() => {}, 60_000)`
    // A probe hangs once it has saved its session in the profile.
    if (who === 'probe') fakeClaude(agent('claude-opus-5-5'), JUDGE, { probe: hang })
    else fakeClaude(hang)
    const child = spawn(...runner(['--variant', 'baseline', '--agents', 'claude', '--cases', 'add-version-flag', '--approve-harness']))
    const exited = new Promise((resolve) => child.on('exit', (code, sig) => resolve({ code, signal: sig })))
    const agentPid = await up
    try {
      child.kill(signal)

      expect(await exited).toEqual({ code: 128 + constants.signals[signal], signal: null })
      await gone
      expect(readdirSync(join(tmp, 'profile', 'projects'))).toEqual([])
      expect(readdirSync(join(tmp, 'runs', 'dial-skill-eval'))).toEqual([])
    } finally {
      try { process.kill(agentPid, 'SIGKILL') } catch { /* gone, as it should be */ }
    }
  })

  it('keeps a run cut off at --max-turns as truncated, without judging it', () => {
    fakeClaude(TRUNCATED)

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'api-key-missing', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(jsonl('baseline', 'results.jsonl')).toMatchObject([{ prompt_id: 'api-key-missing.claude.clean', status: 'truncated', grade: {} }])
    expect(callsMade()).toEqual(['probe', 'agent'])
  })
})
