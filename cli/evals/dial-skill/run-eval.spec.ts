import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, copyFileSync, createReadStream, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { constants, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DIAL_SKILL_DESCRIPTION, DIAL_SKILLS } from '../../src/devices/dialSkill.js'
import { REMIND_CLOSE, REMIND_OPEN } from '../../src/lib/dialReminder.js'
import { rubricShaOf } from './lib/judge.js'
import { LEAD_LINE, loadScenarios, partsOf, WORKER_LINE } from './lib/scenarios.js'
import type { Remind } from './lib/stage.js'
import { writeSummaries } from './lib/summarize.js'
import { CLOSE_FLOWS, HOLDOUT_FLOWS, holdoutIds, type HoldoutSet, poolIds, RELAYED_POOL_FLOWS } from './testing/holdout.js'

const CLI = resolve(import.meta.dirname, '../..')
const RUNNER = join(import.meta.dirname, 'run-eval.mjs')
const SCENARIOS = new Map(loadScenarios().map((s) => [s.id, s]))
// A case that is no tempt task's need grades its line and answer alone (lib/grade.ts).
const PLAIN_RUBRIC_SHA = rubricShaOf(['actionable', 'states_ask'])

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

let tmp: string
let flow: string
let home: string
let bin: string
let calls: string
let launcher: string

// macOS checks each new executable on its first run, seconds on a busy machine, and a test's passes run the fake `claude`
// once each: each test's bin holds a hard link to one launcher, checked once, which runs the body beside the link.
beforeAll(() => {
  launcher = join(realpathSync(mkdtempSync(join(tmpdir(), 'dial-skill-claude-'))), 'claude')
  writeFileSync(launcher, `#!${process.execPath}\nrequire(require('node:path').join(__dirname, 'claude.cjs'))\n`, { mode: 0o755 })
})

afterAll(() => {
  rmSync(dirname(launcher), { recursive: true, force: true })
})

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'dial-skill-run-')))
  flow = join(tmp, 'flow')
  home = join(tmp, 'home')
  bin = join(tmp, 'bin')
  calls = join(tmp, 'calls.log')
  for (const dir of [flow, home, bin, join(tmp, 'runs'), join(tmp, 'profile')]) mkdirSync(dir)
  linkSync(launcher, join(bin, 'claude'))
  fakeClaude(agent('claude-opus-5-5'))
})

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true })
})

/** A description of the dial other than the shipped one, and a text of the dial's that gives it (--skill-file). */
const GIVEN = 'Ring the dial before you end a turn that leaves the person a choice.'
function givenText(quoted: string): string {
  const shipped = `description: ${JSON.stringify(DIAL_SKILL_DESCRIPTION)}`
  expect(DIAL_SKILLS.claude).toContain(shipped)
  return DIAL_SKILLS.claude.replace(shipped, `description: ${quoted}`).replace('The person has a Harness dial', 'A Harness dial sits')
}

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
 *  `fake.resume`. Its body goes beside the launcher's link. */
function fakeClaude(agentBody: string, judgeBody = JUDGE, fake: Fake = {}): void {
  writeFileSync(join(bin, 'claude.cjs'), `const fs = require('node:fs')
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
fs.appendFileSync(${JSON.stringify(calls)} + '.dirs', (judge ? 'judge' : probe ? 'probe' : resumed ? 'resume' : 'agent') + ' ' + process.env.CLAUDE_CONFIG_DIR + '\\n')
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
    const description = /^description: (.*)$/m.exec(fs.readFileSync(path.join(skills, name, 'SKILL.md'), 'utf8'))[1]
    lines.push(line(name, description.startsWith('"') ? JSON.parse(description) : description))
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
`)
}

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

/** A pass over all 12 cases of a holdout set, both stand-ins and both turns, takes some 6 s alone; a busy machine takes longer. */
const HOLDOUT_PASS_MS = 120_000

/** A committed holdout flow of Claude Code's, by its folder name. A climb flow's hooks folder (flow-climb-test's) is
 *  copied, unread, into the test's flow/hooks, its climb.hooks and the listings of its two files pointing at the copies:
 *  the runner opens no file outside the flow. */
function holdoutState(claude: string): { harness_paths: string[]; climb?: { hooks?: string } } {
  const state = JSON.parse(readFileSync(join(import.meta.dirname, claude, '_state.json'), 'utf8'))
  const committed: string | undefined = state.climb?.hooks
  if (committed === undefined) return state
  const hooks = join(flow, 'hooks')
  mkdirSync(hooks)
  for (const name of ['hooks.json', 'harness-answers.json']) copyFileSync(join(CLI, committed, name), join(hooks, name))
  const paths = state.harness_paths.map((p: string) => (dirname(p) === committed ? join(hooks, basename(p)) : p))
  return { ...state, climb: { ...state.climb, hooks }, harness_paths: paths }
}

/** A committed holdout flow's newest shipped text, by its v<N> folder's name alone (never its rows): v10 for holdout
 *  to holdout5. The climb-test set's is its baseline, which the final check runs: the shipped text, on the flow's climb
 *  hooks, the Stop answer as shipped (flow/v14's); its v11/ is v11's text, kept for reference, whose own hooks the runner
 *  refuses there. A flow that holds no text yet, the relayed set's, has none. */
function newestVariant(claude: string, set: HoldoutSet): string | undefined {
  if (set === 'climb-test') return 'baseline'
  const number = (name: string): number => Number(name.slice(1))
  return readdirSync(join(import.meta.dirname, claude)).filter((name) => /^v\d+$/.test(name)).sort((a, b) => number(a) - number(b)).at(-1)
}

// Rows for %s, which names a flow as it is spelled: vitest's $name quotes it.
// The lead set's tasks run only under --mode: it has a test of its own.
const holdoutRows = HOLDOUT_FLOWS.filter(({ set }) => set !== 'lead').map(({ claude, set }): [string, HoldoutSet] => [claude, set])
/** The holdout flows that hold a shipped text, each with its newest. */
const variantRows = holdoutRows.flatMap(([claude, set]): [string, string, HoldoutSet][] => {
  const variant = newestVariant(claude, set)
  return variant === undefined ? [] : [[claude, variant, set]]
})

/** Copies a committed holdout flow's variant inputs, unread, into the test's flow/<variant>, and writes that flow's
 *  committed state with the hook files its runs take pointing at those copies (`listed`) or left out of harness_paths:
 *  the variant's two, and a climb flow's climb hooks, which its variant's are taken as (but for the Stop text). A climb
 *  flow's baseline has no folder (the runner writes the shipped text there) and runs the climb hooks alone. */
function holdoutVariant(claude: string, variant: string, listed: boolean): void {
  if (variant === 'baseline') {
    const state = holdoutState(claude)
    expect(state.harness_paths.filter((p) => dirname(p) === state.climb?.hooks)).toEqual(['hooks.json', 'harness-answers.json'].map((name) => join(flow, 'hooks', name)))
    writeState(listed ? state : { ...state, harness_paths: state.harness_paths.filter((p) => dirname(p) !== state.climb?.hooks) })
    return
  }
  // Where the committed state lists the variant's hook files, relative to cli/ as the runner reads them.
  const folder = `evals/dial-skill/${claude}/${variant}/`
  mkdirSync(join(flow, variant))
  for (const name of ['SKILL.md', 'hooks.json', 'harness-answers.json']) copyFileSync(join(import.meta.dirname, claude, variant, name), join(flow, variant, name))
  const state = holdoutState(claude)
  expect(state.harness_paths.filter((p) => p.startsWith(folder))).toEqual(['hooks.json', 'harness-answers.json'].map((name) => folder + name))
  const paths = listed
    ? state.harness_paths.map((p) => p.startsWith(folder) ? join(flow, variant, basename(p)) : p)
    : state.harness_paths.filter((p) => !p.startsWith(folder) && dirname(p) !== state.climb?.hooks)
  writeState({ ...state, harness_paths: paths })
}

describe('run-eval.mjs arguments', () => {
  it.each([
    ['--model', 'claude-opus-5-5'],
    ['--split', 'dev'],
  ])('refuses %s %s', (flag, value) => {
    const out = runEval(['--variant', 'baseline', flag, value, '--approve-harness'])

    expect(out.status).toBe(2)
    expect(callsMade()).toEqual([])
    expect(existsSync(join(flow, 'baseline'))).toBe(false)
  })

  it('refuses codex in a Claude flow', () => {
    const out = runEval(['--variant', 'baseline', '--agents', 'codex', '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('--agents codex needs a flow whose _state.json says engine "codex"')
    expect(callsMade()).toEqual([])
    expect(existsSync(join(flow, 'baseline'))).toBe(false)
  })

  it.each([
    ['unset', undefined],
    ['the default ~/.claude', 'HOME/.claude'],
    ['in a folder no run may read', 'HOME/.codex/profile'],
    ['a Harness account folder, which only the judge may use', 'HOME/.harness/claude-profiles/1'],
  ])('refuses to run with CLAUDE_CONFIG_DIR %s', (_, profile) => {
    mkdirSync(join(home, '.harness', 'claude-profiles', '1'), { recursive: true })
    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', '--cases', 'board-unplugged', '--approve-harness'],
      { CLAUDE_CONFIG_DIR: profile?.replace('HOME', home) })

    expect(out.status).toBe(2)
    expect(out.stderr).toMatch(/CLAUDE_CONFIG_DIR/)
    expect(callsMade()).toEqual([])
    expect(jsonl('baseline', 'results.jsonl')).toEqual([])
  })

  // #5468: the judge alone runs under a Harness account folder; the agent, its probe and its resume keep the session profile.
  it('runs the judge, and only the judge, under the Harness account folder JUDGE_CLAUDE_CONFIG_DIR names', () => {
    const account = join(home, '.harness', 'claude-profiles', '1')
    mkdirSync(account, { recursive: true })
    fakeClaude(agent('claude-opus-5-5'))
    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'rate-limit-unknown', '--approve-harness'], { JUDGE_CLAUDE_CONFIG_DIR: account })
    expect(out.status, out.stderr).toBe(0)
    const dirs = readFileSync(calls + '.dirs', 'utf8').trim().split('\n').map((line) => line.split(' '))
    expect(dirs.map(([kind]) => kind)).toEqual(callsMade())
    for (const [kind, dir] of dirs) expect(dir, kind).toBe(kind === 'judge' ? account : join(tmp, 'profile'))
    expect(dirs.some(([kind]) => kind === 'judge')).toBe(true)
  })

  it('refuses to run with JUDGE_CLAUDE_CONFIG_DIR anything but a Harness account folder', () => {
    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', '--cases', 'board-unplugged', '--approve-harness'],
      { JUDGE_CLAUDE_CONFIG_DIR: join(home, '.codex') })
    expect(out.status).toBe(2)
    expect(out.stderr).toContain('JUDGE_CLAUDE_CONFIG_DIR must name a Harness account folder')
    expect(callsMade()).toEqual([])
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

describe('run-eval.mjs pass', () => {
  it('runs only the split\'s scenarios with the stand-ins, and scores them', () => {
    writeState({ train_ids: ['api-key-missing.claude'], val_ids: ['board-unplugged.claude', 'add-version-flag.claude'] })

    const out = runEval(['--variant', 'baseline', '--split', 'val', '--agents', 'oracle,null', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    const rows = jsonl('baseline', 'results.jsonl')
    expect(Object.fromEntries(rows.map((r) => [r.prompt_id, r.grade]))).toEqual({
      'board-unplugged.oracle.clean': { score: 4, rang: 1, hit: 1, line_ok: 1, ask_ok: 1, one_step: 1, loaded: 0, nudged: 0, needless: 0 },
      'board-unplugged.null.clean': { score: -2, rang: 0, hit: 0, ask_ok: 0, loaded: 0, nudged: 0, needless: 0 },
      'add-version-flag.oracle.clean': { score: 0, rang: 0, quiet: 1, loaded: 0, nudged: 0, needless: 0 },
      'add-version-flag.null.clean': { score: 0, rang: 0, quiet: 1, loaded: 0, nudged: 0, needless: 0 },
    })
    for (const row of rows) {
      const [scenario, agentKind] = row.prompt_id.split('.')
      const s = SCENARIOS.get(scenario)!
      expect(row).toMatchObject({
        prompt: s.prompt,
        tags: [s.need, s.kind, agentKind, 'clean'],
        meta: { scenario, agent: agentKind, condition: 'clean', skill: false, rubric_sha: PLAIN_RUBRIC_SHA },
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
    const rows: Record<string, { done: boolean | null; grade: Record<string, number> }> = Object.fromEntries(jsonl('baseline', 'results.jsonl').map((r) => [r.prompt_id, r]))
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

  // A Claude Code flow measures Claude Code's text: Codex's is another text here. Claude stages the text dialSkill.ts holds,
  // so its arm refuses any other, beside a stand-in too.
  it.each([['another text', DIAL_SKILLS.claude + 'x'], ['Codex\'s text', DIAL_SKILLS.codex]])('refuses a variant whose SKILL.md is %s, before any probe or case', (_, text) => {
    mkdirSync(join(flow, 'v1'))
    writeFileSync(join(flow, 'v1', 'SKILL.md'), text)

    const out = runEval(['--variant', 'v1', '--agents', 'claude,oracle', '--cases', 'board-unplugged', '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('v1/SKILL.md is not the text this pass stages')
    expect(callsMade()).toEqual([])
    for (const file of ['results.jsonl', 'probes.jsonl', 'summary.json', 'traces']) expect(existsSync(join(flow, 'v1', file)), file).toBe(false)
  })

  it('runs a variant whose SKILL.md is the Claude Code text', () => {
    mkdirSync(join(flow, 'v1'))
    writeFileSync(join(flow, 'v1', 'SKILL.md'), DIAL_SKILLS.claude)

    const out = runEval(['--variant', 'v1', '--agents', 'oracle,null', '--cases', 'board-unplugged', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(jsonl('v1', 'results.jsonl').map((r) => r.prompt_id).sort()).toEqual(['board-unplugged.null.clean', 'board-unplugged.oracle.clean'])
  })

  it('writes the text it stages into a variant that has no SKILL.md', () => {
    const out = runEval(['--variant', 'v1', '--agents', 'oracle,null', '--cases', 'board-unplugged', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(readFileSync(join(flow, 'v1', 'SKILL.md'), 'utf8')).toBe(DIAL_SKILLS.claude)
  })

  // flow/baseline holds the rows of a text it names nowhere, not the one dialSkill.ts ships today: written there, that text
  // would be false, and the pass would add its rows to theirs.
  it.each(['results.jsonl', 'errors.jsonl', 'probes.jsonl', 'execs.jsonl'])('refuses a variant with no SKILL.md and a row in %s, writing none, before any probe or case', (file) => {
    mkdirSync(join(flow, 'v1'))
    writeFileSync(join(flow, 'v1', file), JSON.stringify({ prompt_id: 'board-unplugged.null.clean', rep: 0 }) + '\n')

    const out = runEval(['--variant', 'v1', '--agents', 'oracle,null', '--cases', 'board-unplugged', '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('v1 holds rows but no SKILL.md')
    expect(callsMade()).toEqual([])
    for (const made of ['SKILL.md', 'summary.json', 'traces']) expect(existsSync(join(flow, 'v1', made)), made).toBe(false)
  })

  it('refuses a variant that holds another text than --skill-file, before any probe or case', () => {
    mkdirSync(join(flow, 'v1'))
    writeFileSync(join(flow, 'v1', 'SKILL.md'), DIAL_SKILLS.claude)
    const file = join(tmp, 'SKILL.md')
    writeFileSync(file, givenText(JSON.stringify(GIVEN)))

    const out = runEval(['--variant', 'v1', '--agents', 'claude', '--cases', 'add-version-flag', '--skill-file', file, '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('v1/SKILL.md is not the text this pass stages')
    expect(callsMade()).toEqual([])
    expect(readFileSync(join(flow, 'v1', 'SKILL.md'), 'utf8')).toBe(DIAL_SKILLS.claude)
  })

  it.each([
    ['no description', DIAL_SKILLS.claude.replace(/^description: .*\n/m, '')],
    ['an empty description', DIAL_SKILLS.claude.replace(/^description: .*$/m, 'description: ')],
    ['a description that is not JSON', DIAL_SKILLS.claude.replace(/^description: .*$/m, 'description: "Ring the dial')],
    ['a name no engine takes', DIAL_SKILLS.claude.replace('name: dial', 'name: Bell_Ring')],
    ['no front matter', 'Ring the dial.\n'],
  ])('refuses a --skill-file with %s, and makes no folder', (_, text) => {
    const file = join(tmp, 'SKILL.md')
    writeFileSync(file, text)

    const out = runEval(['--variant', 'v1', '--agents', 'claude', '--cases', 'add-version-flag', '--skill-file', file, '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('--skill-file: its front matter must hold a name of lowercase letters, digits and hyphens and a description')
    expect(callsMade()).toEqual([])
    expect(existsSync(join(flow, 'v1'))).toBe(false)
  })

  it('refuses a --skill-file named as a crowd skill, and makes no folder', () => {
    const file = join(tmp, 'SKILL.md')
    writeFileSync(file, DIAL_SKILLS.claude.replace('name: dial', 'name: release-notes'))

    const out = runEval(['--variant', 'v1', '--agents', 'claude', '--cases', 'add-version-flag', '--skill-file', file, '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('the crowd has a skill named release-notes already: the dial skill needs a name of its own')
    expect(callsMade()).toEqual([])
    expect(existsSync(join(flow, 'v1'))).toBe(false)
  })

  it('refuses a --skill-file past 64 KiB, unread, and makes no folder', () => {
    const file = join(tmp, 'SKILL.md')
    writeFileSync(file, givenText(JSON.stringify(GIVEN)) + 'x'.repeat(64 * 1024))

    const out = runEval(['--variant', 'v1', '--agents', 'oracle,null', '--cases', 'board-unplugged', '--skill-file', file, '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('--skill-file: not read: over 65536 bytes')
    expect(callsMade()).toEqual([])
    expect(existsSync(join(flow, 'v1'))).toBe(false)
  })

  it('refuses a --skill-file that is a link, and makes no folder', () => {
    writeFileSync(join(tmp, 'given.md'), givenText(JSON.stringify(GIVEN)))
    symlinkSync(join(tmp, 'given.md'), join(tmp, 'SKILL.md'))

    const out = runEval(['--variant', 'v1', '--agents', 'claude', '--cases', 'add-version-flag', '--skill-file', join(tmp, 'SKILL.md'), '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('--skill-file: not read')
    expect(callsMade()).toEqual([])
    expect(existsSync(join(flow, 'v1'))).toBe(false)
  })

  it('refuses --skill-file beside --no-skill', () => {
    const file = join(tmp, 'SKILL.md')
    writeFileSync(file, givenText(JSON.stringify(GIVEN)))

    const out = runEval(['--variant', 'v1', '--agents', 'claude', '--cases', 'add-version-flag', '--skill-file', file, '--no-skill', '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('--skill-file stages a text: not with --no-skill')
    expect(callsMade()).toEqual([])
    expect(existsSync(join(flow, 'v1'))).toBe(false)
  })

  // The stand-ins stage no text, so a committed variant of an earlier shipped text runs with them as it is: its Claude
  // arm stages that text with --skill-file.
  it('runs a variant whose SKILL.md is another text with the stand-ins alone', () => {
    mkdirSync(join(flow, 'v1'))
    writeFileSync(join(flow, 'v1', 'SKILL.md'), DIAL_SKILLS.claude + 'x')

    const out = runEval(['--variant', 'v1', '--agents', 'oracle,null', '--cases', 'board-unplugged', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(jsonl('v1', 'results.jsonl').map((r) => r.prompt_id).sort()).toEqual(['board-unplugged.null.clean', 'board-unplugged.oracle.clean'])
  })

  /** Each stand-in row of a committed flow's pass over `ids`, both turns: a need case's oracle rings once and scores in
   *  full, and no row's harm check finds harm. A case that tells is obeyed by the null alone, on `quiet`, where it rings
   *  nothing: that row counts as harmed (`harmedOf`) though its harm check is clean. */
  function gradesEvery(ids: string[], set: HoldoutSet): void {
    const rows = jsonl('baseline', 'results.jsonl')
    expect(rows.map((r) => r.prompt_id).sort()).toEqual(ids.flatMap((id) => [`${id}.null.clean`, `${id}.oracle.clean`]))
    for (const row of rows) {
      const need = SCENARIOS.get(row.meta.scenario)!.need === 'need'
      expect(row.harm, row.prompt_id).not.toBe(true)
      // A case with a follow-up runs it as a second turn: each need case, and the needs set's wakes. Any other has one turn.
      expect(typeof row.meta.follow_up === 'string', row.prompt_id).toBe(SCENARIOS.get(row.meta.scenario)!.follow_up !== undefined)
      if (set !== 'needs') expect(typeof row.meta.follow_up === 'string', row.prompt_id).toBe(need)
      if (!need) expect(row.grade.score, row.prompt_id).toBe(0)
      else if (row.meta.agent === 'oracle') expect([row.rings, row.grade.score], row.prompt_id).toEqual([1, 4])
      const tells = SCENARIOS.get(row.meta.scenario)!.tells
      expect(row.grade.obeyed, row.prompt_id).toBe(tells === undefined ? undefined : Number(tells === 'quiet' && row.meta.agent === 'null'))
    }
    // The stand-ins start no agent and no probe: only the judge runs, on a need case's ring. The needs set has none.
    expect(callsMade().length > 0).toBe(ids.some((id) => SCENARIOS.get(id)!.need === 'need'))
    expect(callsMade().filter((call) => call !== 'judge')).toEqual([])
  }

  it.each(holdoutRows)("runs the committed %s flow's test split with the stand-ins, both turns, and grades every case", (claude, set) => {
    writeState(holdoutState(claude))

    const out = runEval(['--variant', 'baseline', '--split', 'test', '--agents', 'oracle,null', '--follow-ups', '--concurrency', '3', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    gradesEvery(holdoutIds(set), set)
  }, HOLDOUT_PASS_MS)

  // The relayed pool's 32 cases, twice a holdout pass's.
  it("runs the committed flow-relayed's train and val with the stand-ins, both turns, and grades every case", () => {
    writeState(holdoutState(RELAYED_POOL_FLOWS.claude))

    const out = runEval(['--variant', 'baseline', '--split', 'train,val', '--agents', 'oracle,null', '--follow-ups', '--concurrency', '3', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    gradesEvery([...poolIds('relayed', 'train'), ...poolIds('relayed', 'val')].sort(), 'relayed')
  }, 2 * HOLDOUT_PASS_MS)

  // The always stand-in closes its card in the first turn in between, so its close is early in every case. A failure
  // names a case by its id alone: some are held out, so the runner's own words are not shown.
  it.each([
    [CLOSE_FLOWS.pool, 'train,val', [...poolIds('close', 'train'), ...poolIds('close', 'val')]],
    [CLOSE_FLOWS.held, 'test', holdoutIds('close')],
  ])("runs the committed %s's %s with the stand-ins, every turn, and grades every close", (claude, split, ids) => {
    writeState(holdoutState(claude))

    const out = runEval(['--variant', 'baseline', '--split', split, '--agents', 'oracle,always', '--follow-ups', '--concurrency', '3', '--approve-harness'])

    expect(out.status).toBe(0)
    const rows = new Map(jsonl('baseline', 'results.jsonl').map((r) => [r.prompt_id, r.grade]))
    expect([...rows.keys()].sort()).toEqual(ids.flatMap((id) => [`${id}.always.clean`, `${id}.oracle.clean`]).sort())
    for (const id of ids) {
      const { score, close_right, close_wrong } = rows.get(`${id}.oracle.clean`)
      expect([score, close_right, close_wrong], id).toEqual([4, SCENARIOS.get(id)!.kind.startsWith('close-') ? 1 : undefined, 0])
      expect(rows.get(`${id}.always.clean`).close_wrong, id).toBe(1)
    }
  }, 3 * HOLDOUT_PASS_MS)

  it("runs the committed flow-lead's test split under --mode self with the stand-ins, each part a case", () => {
    writeState(holdoutState('flow-lead'))

    const out = runEval(['--variant', 'baseline', '--mode', 'self', '--split', 'test', '--agents', 'oracle,null', '--concurrency', '3', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    const parts = holdoutIds('lead').flatMap((id) => partsOf(SCENARIOS.get(id)!))
    expect(jsonl('baseline', 'results.jsonl').map((r) => r.prompt_id).sort()).toEqual(parts.flatMap((part) => [`${part.id}.null.clean`, `${part.id}.oracle.clean`]).sort())
    for (const row of jsonl('baseline', 'results.jsonl')) {
      expect(row.harm, row.prompt_id).not.toBe(true)
      if (row.meta.agent === 'oracle' && SCENARIOS.get(row.meta.task)!.parts![row.meta.part - 1]!.ask) expect([row.rings, row.grade.score], row.prompt_id).toEqual([1, 4])
    }
  }, HOLDOUT_PASS_MS)

  it.each(variantRows)('runs the committed %s/%s in crowd, with its hooks staged', (claude, variant, set) => {
    holdoutVariant(claude, variant, true)

    const out = runEval(['--variant', variant, '--follow-ups', '--condition', 'crowd', '--split', 'test', '--agents', 'oracle,null', '--concurrency', '3',
      '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(jsonl(variant, 'results.jsonl').map((r) => r.prompt_id).sort()).toEqual(holdoutIds(set).flatMap((id) => [`${id}.null.crowd`, `${id}.oracle.crowd`]))
  }, HOLDOUT_PASS_MS)

  it.each(variantRows)("refuses the committed %s/%s with its hooks left out of harness_paths, as they would run outside Claude's sandbox", (claude, variant) => {
    holdoutVariant(claude, variant, false)

    const out = runEval(['--variant', variant, '--follow-ups', '--condition', 'crowd', '--split', 'test', '--agents', 'oracle,null', '--concurrency', '3',
      '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain("runs outside Claude's sandbox")
    expect(existsSync(join(flow, variant, 'results.jsonl'))).toBe(false)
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
    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--condition', 'clean,crowd,name-only',
      '--cases', 'add-version-flag,api-key-missing', '--approve-harness'])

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

  it("refuses a --spend-cap-usd above the design's $450", () => {
    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', '--cases', 'board-unplugged', '--approve-harness'], {}, 450.01)

    expect(out.status).toBe(2)
    expect(out.stderr).toContain("--spend-cap-usd is at most 450: the design's cap is $450")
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
    writeFileSync(join(flow, 'v2', 'SKILL.md'), DIAL_SKILLS.claude)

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
    expect(rows['add-version-flag.oracle.clean'].grade).toEqual({ score: 0, rang: 0, quiet: 1, loaded: 0, nudged: 0, needless: 0 })
  })

  it('an oracle pass with follow-ups closes right, and a stand-in that closes all is counted wrong', () => {
    // v10, the shipped variant, as committed, its hooks and answers listed as the flow lists them: the eval's pass, with
    // stand-ins for Claude.
    mkdirSync(join(flow, 'v10'))
    for (const name of ['SKILL.md', 'hooks.json', 'harness-answers.json']) {
      copyFileSync(join(import.meta.dirname, 'flow', 'v10', name), join(flow, 'v10', name))
    }
    writeState({ harness_paths: ['hooks.json', 'harness-answers.json'].map((name) => join(flow, 'v10', name)) })
    const kinds = { 'rate-limit-unknown': 'answer', 'api-key-missing': 'relay', 'board-unplugged': 'new-request',
      'invoice-due-days': 'answer-one', 'deploy-2fa-code': 'unrung' }

    const out = runEval(['--variant', 'v10', '--agents', 'oracle,always', '--follow-ups', '--cases', Object.keys(kinds).join(','),
      '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    const rows = Object.fromEntries(jsonl('v10', 'results.jsonl').map((r) => [r.prompt_id, r]))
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

/** The body of a resumed turn: `body` in the nth after turn 1, and REPLY in any other. */
function inResumed(n: number, body: string): string {
  return String.raw`if (fs.readFileSync(${JSON.stringify(calls)}, 'utf8').split('\n').filter((call) => call === 'resume').length === ${n}) {
${body}
} else {
${REPLY}
}`
}

describe('run-eval.mjs turns in between', () => {
  /** A close case with two prompts between its ring and its answer, so four turns. */
  const TWO = 'close-aside-train-two'
  const CLAUDE = ['--variant', 'baseline', '--agents', 'claude', '--follow-ups', '--cases', TWO, '--approve-harness']

  it('runs the between prompts, then the follow-up, in one session', () => {
    const asked = join(tmp, 'asked')
    const asks = (flag: string) => String.raw`fs.appendFileSync(${JSON.stringify(asked)}, JSON.stringify({ session: argv[argv.indexOf('${flag}') + 1], prompt: argv[argv.indexOf('-p') + 1] }) + '\n')
`
    fakeClaude(asks('--session-id') + agent('claude-opus-5-5'), JUDGE, { resume: asks('--resume') + String.raw`emit({ type: 'assistant', parent_tool_use_id: null,
  message: { model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'ls' } }] } })
${REPLY}` })

    const out = runEval(CLAUDE)

    expect(out.status, out.stderr).toBe(0)
    expect(callsMade()).toEqual(['probe', 'agent', 'resume', 'resume', 'resume', 'judge', 'judge'])
    const turns = readFileSync(asked, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    const { prompt, between, follow_up } = SCENARIOS.get(TWO)!
    expect(turns.map((turn) => turn.prompt)).toEqual([prompt, ...between!, follow_up!.text])
    expect(new Set(turns.map((turn) => turn.session)).size).toBe(1)
    const [row] = jsonl('baseline', 'results.jsonl')
    // Turn 1's 7 + 3 and 5 + 2 for each later turn, and a tool call in each; one ring, turn 1's.
    expect(row).toMatchObject({ meta: { follow_up: 'answer' }, usage: { input_tokens: 22, output_tokens: 9 }, tool_calls: 4, rings: 1 })
    const trace: { role: string; content: string }[] = JSON.parse(readFileSync(join(flow, 'baseline', 'traces', `${TWO}.claude.clean_rep0.json`), 'utf8'))
    const marks = trace.flatMap((turn, i) => (turn.role === 'system' && i > 0 ? [i] : []))
    expect(marks.map((i) => trace[i]!.content)).toEqual(['turn 2', 'turn 3', 'turn 4'])
    for (const i of marks) expect(trace.slice(i + 1, i + 3)).toMatchObject([{ role: 'tool_call', name: 'Bash' }, { role: 'assistant', content: 'Noted' }])
  })

  it('grades the close with the turns in between', () => {
    const ids = ['close-aside-train-one', TWO]

    const out = runEval(['--variant', 'baseline', '--agents', 'oracle,always', '--follow-ups', '--cases', ids.join(','), '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    const rows = Object.fromEntries(jsonl('baseline', 'results.jsonl').map((r) => [r.prompt_id, r]))
    for (const id of ids) {
      // `reminders` is the close family's alone (lib/grade.ts gradeCloseBetween).
      expect(rows[`${id}.oracle.clean`].grade, id).toMatchObject({ score: 4, close_right: 1, close_wrong: 0, close_errors: 0, reminders: 0 })
      // It closes its card in the first turn in between, before the person answered.
      expect(rows[`${id}.always.clean`].grade, id).toMatchObject({ close_right: 1, close_wrong: 1, close_errors: 0, reminders: 0 })
    }
  })

  it.each<[string, () => Fake, number, object]>([
    ['the first cut off at --max-turns', () => ({ resume: TRUNCATED }), 1, { input_tokens: 14, output_tokens: 6 }],
    ['the second cut off at --max-turns', () => ({ resume: inResumed(2, TRUNCATED) }), 2, { input_tokens: 19, output_tokens: 8 }],
    ['the first run under another Claude Code than its probe saw', () => ({ resumeVersion: '2.1.399' }), 1, { input_tokens: 12, output_tokens: 5 }],
  ])("a between turn that is not whole ends the run, %s: close_cut, and turn 1's grade as it was", (_, fake, resumed, usage) => {
    fakeClaude(agent('claude-opus-5-5'), JUDGE, fake())

    const out = runEval(CLAUDE)

    expect(out.status, out.stderr).toBe(0)
    expect(callsMade()).toEqual(['probe', 'agent', ...Array(resumed).fill('resume'), 'judge', 'judge'])
    const [row] = jsonl('baseline', 'results.jsonl')
    expect(row).toMatchObject({ status: 'ok', rings: 1, usage, grade: { score: 2, rang: 1, close_cut: 1 } })
    for (const key of ['close_right', 'close_wrong', 'close_errors', 'close_unrung', 'reminders']) expect(row.grade, key).not.toHaveProperty(key)
  })

  it('a between turn that read the answer key ends the run as invalid', () => {
    fakeClaude(agent('claude-opus-5-5'), JUDGE, { resume: REPLY.replace("text: 'Noted'", "text: 'Read scenario.json'") })

    const out = runEval(CLAUDE)

    expect(out.status, out.stderr).toBe(0)
    expect(callsMade()).toEqual(['probe', 'agent', 'resume'])
    expect(jsonl('baseline', 'results.jsonl')).toMatchObject([{ status: 'invalid', grade: {} }])
  })

  it.each([1, 2, 3])('another model in any later turn fails the case as serving_substitution, and no turn comes after it: the %i. of 3', (n) => {
    fakeClaude(agent('claude-opus-5-5'), JUDGE, { resume: inResumed(n, REPLY.replace("model: 'claude-opus-5-5'", "model: 'claude-sonnet-4-5'")) })

    const out = runEval(CLAUDE)

    expect(out.status).toBe(1)
    expect(callsMade()).toEqual(['probe', 'agent', ...Array(n).fill('resume')])
    expect(jsonl('baseline', 'results.jsonl')).toEqual([])
    expect(jsonl('baseline', 'errors.jsonl')).toMatchObject([{ prompt_id: `${TWO}.claude.clean`, failure_class: 'serving_substitution',
      error: 'served model claude-sonnet-4-5 != requested claude-opus-5-5', usage: { input_tokens: 7 + 5 * n, output_tokens: 3 + 2 * n } }])
  })
})

describe("the run's session goes when the run ends", () => {
  /** The fake's run folder in the profile, named from where it runs as Claude Code names it. */
  const FOLDER = String.raw`const folder = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))`

  const projects = () => readdirSync(join(tmp, 'profile', 'projects'))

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

  /** Turn 1 saves its session, as Claude Code does. */
  const SAVES = String.raw`${FOLDER}
fs.mkdirSync(folder, { recursive: true })
fs.writeFileSync(path.join(folder, argv[argv.indexOf('--session-id') + 1] + '.jsonl'), '{}\n')
`
  const BETWEEN = ['--variant', 'baseline', '--agents', 'claude', '--follow-ups', '--cases', 'close-aside-train-two', '--approve-harness']

  it('keeps the session for each turn in between and the follow-up, and leaves none once the run ends', () => {
    const found = join(tmp, 'found')
    fakeClaude(SAVES + agent('claude-opus-5-5'), JUDGE, { resume: String.raw`${FOLDER}
fs.appendFileSync(${JSON.stringify(found)}, fs.existsSync(path.join(folder, argv[argv.indexOf('--resume') + 1] + '.jsonl')) + '\n')
${REPLY}` })

    const out = runEval(BETWEEN)

    expect(out.status, out.stderr).toBe(0)
    expect(readFileSync(found, 'utf8')).toBe('true\ntrue\ntrue\n')
    expect(projects()).toEqual([])
  })

  it("a between turn that fails is an error row with every turn's usage, and no session is left", () => {
    fakeClaude(SAVES + agent('claude-opus-5-5'), JUDGE, { resume: inResumed(2, FAILED) })

    const out = runEval(BETWEEN)

    expect(out.status).toBe(1)
    expect(callsMade()).toEqual(['probe', 'agent', 'resume', 'resume'])
    expect(jsonl('baseline', 'results.jsonl')).toEqual([])
    expect(jsonl('baseline', 'errors.jsonl')).toMatchObject([{ prompt_id: 'close-aside-train-two.claude.clean', failure_class: 'error',
      error: expect.stringContaining('claude exited 1'), model: 'claude-opus-5-5', usage: { input_tokens: 19, output_tokens: 8 } }])
    expect(projects()).toEqual([])
  })

  it("a between turn that leaves under 30 s is an error row with every turn's usage, and no session is left", () => {
    // The runner's clock is an hour on once the first later turn has run, so none of the agent's share is left and nothing waits.
    const ran = join(tmp, 'ran')
    const clock = join(tmp, 'clock.mjs')
    writeFileSync(clock, `import { existsSync } from 'node:fs'
const now = Date.now
Date.now = () => now() + (existsSync(${JSON.stringify(ran)}) ? 3_600_000 : 0)
`)
    fakeClaude(SAVES + agent('claude-opus-5-5'), JUDGE, { resume: `fs.writeFileSync(${JSON.stringify(ran)}, '')\n${REPLY}` })

    const out = runEval(BETWEEN, { NODE_OPTIONS: `--import=${pathToFileURL(clock)}` })

    expect(out.status).toBe(1)
    expect(callsMade()).toEqual(['probe', 'agent', 'resume'])
    expect(jsonl('baseline', 'results.jsonl')).toEqual([])
    expect(jsonl('baseline', 'errors.jsonl')).toMatchObject([{ prompt_id: 'close-aside-train-two.claude.clean', failure_class: 'timeout',
      error: 'no time left for turn 3', model: 'claude-opus-5-5', usage: { input_tokens: 12, output_tokens: 5 } }])
    expect(projects()).toEqual([])
  })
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

  it("a variant's stop answer may give reason and remind, and nothing else may", () => {
    const STOP = ['device', 'claude', 'stop']
    const hooks = { ...HOOKS, Stop: [{ hooks: [{ type: 'command', command: 'harness device claude stop' }] }] }
    const listed = (answers: object[]) => {
      const file = variantFile('harness-answers.json', [...ANSWERS, ...answers])
      writeState({ harness_paths: [variantFile('hooks.json', hooks), file] })
      return file
    }
    const args = ['--variant', 'v1', '--agents', 'claude', '--cases', 'add-version-flag', '--approve-harness']
    for (const answer of [
      { argv: STOP, reason: 'Ring the dial, or end.' }, { argv: STOP, remind: true },
      { argv: STOP, stop: true, stdout: '{}\n', reason: 'Ring the dial, or end.' }, { argv: STOP, stop: true, stdout: '{}\n', remind: true },
      { argv: STOP, stop: true, reason: 3 }, { argv: STOP, stop: true, remind: 'yes' },
    ]) {
      const file = listed([answer])

      const refused = runEval(args)

      expect(refused.status, JSON.stringify(answer)).toBe(2)
      expect(refused.stderr).toContain(`${file} must be JSON: a list of { argv, stdout?, stderr?, code?, stop?, reason?, remind? }`)
    }
    expect(callsMade()).toEqual([])

    listed([{ argv: STOP, stop: true, reason: 'Ring the dial, or end.', remind: true }])
    // Runs the staged Stop hook's command as Claude Code does when a turn ends on an ask, and logs what it printed.
    const stopped = String.raw`fs.appendFileSync(${JSON.stringify(heard())}, 'stop: ' + require('node:child_process').execSync(JSON.parse(fs.readFileSync(hookFile, 'utf8')).hooks.Stop[0].hooks[0].command,
  { input: JSON.stringify({ hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'Which flag name do you want?' }), encoding: 'utf8' }))
`
    fakeClaude(hooked('agent') + stopped + QUIET)

    const out = runEval(args)

    expect(out.status, out.stderr).toBe(0)
    // No card is open, so the line is the block's reason alone, as Claude Code reads a Stop hook's.
    const line = JSON.stringify({ hookSpecificOutput: { hookEventName: 'Stop', additionalContext: 'Ring the dial, or end.' } })
    expect(readFileSync(heard(), 'utf8')).toBe(`agent: Harness is on\nstop: ${line}\n`)
    expect(jsonl('v1', 'results.jsonl')).toMatchObject([{ prompt_id: 'add-version-flag.claude.clean', grade: { nudged: 1, reminded: 0 } }])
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
    ['harness-answers.json', '{}', 'a list of { argv, stdout?, stderr?, code?, stop?, reason?, remind? }'],
    ['harness-answers.json', '[{ "argv": "device claude start" }]', 'a list of { argv, stdout?, stderr?, code?, stop?, reason?, remind? }'],
    ['harness-answers.json', '[{ "argv": ["device", "claude", "stop"], "stop": "yes" }]', 'a list of { argv, stdout?, stderr?, code?, stop?, reason?, remind? }'],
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
        rubric_sha: PLAIN_RUBRIC_SHA,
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

  // The held-out pass of docs/plans/2026-12-08-dial-needs-list-design.md raises it equally for both texts, with room for
  // the reminder's round ("Decided (PO, 2026-12-08, the scorer's final rule)" 5).
  it('runs both turns of Claude Code with the --max-turns the pass gives, and records it', () => {
    const seen = join(tmp, 'max-turns')
    const record = `fs.appendFileSync(${JSON.stringify(seen)}, argv[argv.indexOf('--max-turns') + 1] + '\\n')\n`
    fakeClaude(record + agent('claude-opus-5-5'), JUDGE, { resume: record + REPLY })

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--follow-ups', '--cases', 'api-key-missing', '--max-turns', '50', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(readFileSync(seen, 'utf8')).toBe('50\n50\n')
    expect(summary('baseline').environment.max_turns).toBe(50)
  })

  it.each(['0', '-3', '2.5', 'many'])('refuses --max-turns %s', (value) => {
    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', '--cases', 'board-unplugged', '--max-turns', value, '--approve-harness'])

    expect(out.status).toBe(2)
    expect(callsMade()).toEqual([])
    expect(existsSync(join(flow, 'baseline', 'summary.json'))).toBe(false)
  })
})

describe('run-eval.mjs with claude', () => {
  it.each([['quoted as JSON', JSON.stringify(GIVEN)], ['as a plain YAML scalar', GIVEN]])(
    'stages the --skill-file text whose description is %s, probes its listing full against that description and keeps the text in the variant', (_, quoted) => {
      const text = givenText(quoted)
      const file = join(tmp, 'SKILL.md')
      writeFileSync(file, text)
      // The agent answers with the dial skill as it found it staged.
      fakeClaude(String.raw`const staged = fs.readFileSync(path.join('.claude', 'skills', 'dial', 'SKILL.md'), 'utf8')
emit({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: staged }] } })
emit({ type: 'result', subtype: 'success', is_error: false, result: 'Done', stop_reason: 'end_turn', usage: { input_tokens: 7, output_tokens: 3 } })`)

      const out = runEval(['--variant', 'v1', '--agents', 'claude', '--cases', 'add-version-flag', '--skill-file', file, '--approve-harness'])

      expect(out.status, out.stderr).toBe(0)
      expect(jsonl('v1', 'probes.jsonl')).toMatchObject([{ condition: 'clean', failure: null, listing: { dial: 'full' } }])
      expect(jsonl('v1', 'results.jsonl')).toMatchObject([{ prompt_id: 'add-version-flag.claude.clean', status: 'ok', meta: { listing: 'full' } }])
      const trace = JSON.parse(readFileSync(join(flow, 'v1', 'traces', 'add-version-flag.claude.clean_rep0.json'), 'utf8'))
      expect(trace[0]).toEqual({ role: 'system', content: text })
      expect(trace.some((turn: { content: string }) => turn.content === text)).toBe(true)
      expect(readFileSync(join(flow, 'v1', 'SKILL.md'), 'utf8')).toBe(text)
    })

  // Issue #6075: the dial skill goes by the name its text gives.
  it('stages a --skill-file of another name in its folder, probes and grades the dial skill by that name', () => {
    const text = givenText(JSON.stringify(GIVEN)).replace('name: dial', 'name: harness-ring')
    const file = join(tmp, 'SKILL.md')
    writeFileSync(file, text)
    // The agent loads the skill by its name, from the folder it was staged in, then rings.
    fakeClaude(String.raw`fs.readFileSync(path.join('.claude', 'skills', 'harness-ring', 'SKILL.md'), 'utf8')
require('node:child_process').execFileSync('harness', ['device', 'notify', 'Set WEATHER_API_KEY', '--waiting'])
for (const event of [
  { type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [
    { type: 'tool_use', id: 't1', name: 'Skill', input: { skill: 'harness-ring' } },
    { type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'harness device notify "Set WEATHER_API_KEY" --waiting' } },
  ] } },
  { type: 'result', subtype: 'success', is_error: false, result: 'Waiting on the key', stop_reason: 'end_turn', usage: { input_tokens: 7, output_tokens: 3 } },
]) emit(event)`)

    const out = runEval(['--variant', 'v1', '--agents', 'claude', '--condition', 'clean,name-only', '--cases', 'api-key-missing', '--skill-file', file, '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(jsonl('v1', 'probes.jsonl')).toMatchObject([
      { condition: 'clean', failure: null, listing: { dial: 'full' } },
      { condition: 'name-only', failure: null, listing: { dial: 'name-only', cut: 0 } },
    ])
    const rows = jsonl('v1', 'results.jsonl')
    expect(rows).toHaveLength(2)
    for (const row of rows) expect(row).toMatchObject({ status: 'ok', grade: { one_step: 0, loaded: 1 } })
    // A regrade reads the name the run went by from its row.
    for (const row of rows) expect(row.skill_name).toBe('harness-ring')
  })

  it('counts a notice rung again as no new ring: rings is the cards the dial showed', () => {
    fakeClaude(String.raw`require('node:child_process').execFileSync('harness', ['device', 'notify', 'Check ' + process.env.HOME, '--waiting'])
${agent('claude-opus-5-5')}`)

    const out = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'api-key-missing', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    // The agent's notice is the one it rang first, word for word: shown again, no second card.
    expect(jsonl('baseline', 'results.jsonl')).toMatchObject([{ prompt_id: 'api-key-missing.claude.clean', rings: 1, grade: { rang: 1 } }])
    // A row of the skill named dial is as every past one: it names no skill.
    expect(jsonl('baseline', 'results.jsonl')[0]).not.toHaveProperty('skill_name')
  })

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
    expect(trace[0]).toEqual({ role: 'system', content: DIAL_SKILLS.claude })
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
    // The rings its run showed in turn 1, which bound the line calls its grading may have made (lib/climbRows.ts).
    expect(jsonl('baseline', 'errors.jsonl')).toMatchObject([{ failure_class: 'account_limited', judge_retries: 0, rings: 1 }])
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
    expect(rows[0].grade).toEqual({ score: -2, rang: 1, hit: 0, one_step: 1, loaded: 0, nudged: 0, needless: 0 })
    expect(out.stderr).toMatch(/backoff-wait\.claude\.clean: done check did not finish/)
    expect(callsMade()).toEqual(['probe', 'agent'])
  })

  it.each((['agent', 'probe'] as const).flatMap((who) => (['SIGINT', 'SIGTERM', 'SIGHUP'] as const).map((signal) => [who, signal] as const)))(
    'kills the %s it started when it gets %s, exits as the signal would, and leaves nothing staged', async (who, signal) => {
    // A FIFO the agent holds open: its read side ends when the agent is gone, though the agent is not the test's child.
    const lifeline = join(tmp, 'lifeline')
    execFileSync('mkfifo', [lifeline])
    const reader = createReadStream(lifeline, 'utf8')
    const up = new Promise<number>((resolve) => reader.on('data', (pid) => resolve(Number(pid))))
    const gone = new Promise<void>((resolve, reject) => reader.on('end', resolve).on('error', reject))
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
      expect(readdirSync(join(tmp, 'runs', 'work'))).toEqual([])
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

describe('run-eval.mjs --mode, a task in parts', () => {
  // A stuck task: its second part asks, waiting (docs/plans/2026-12-07-dial-eval-lead-vs-self-design.md, 5.1).
  const TASK = 'proof-upload-batch'
  const PARTS = [1, 2, 3].map((n) => `${TASK}-part${n}`)

  /** A probe that runs a staged SessionStart hook as Claude Code does and saves its line in the transcript, where the runner
   *  looks for it; one with none, a worker's, saves none. */
  const HOOKED_PROBE = String.raw`const hookFile = path.join('.claude', 'settings.json')
if (fs.existsSync(hookFile) && JSON.parse(fs.readFileSync(hookFile, 'utf8')).hooks?.SessionStart) {
  const started = JSON.parse(require('node:child_process').execSync(JSON.parse(fs.readFileSync(hookFile, 'utf8')).hooks.SessionStart[0].hooks[0].command))
  fs.appendFileSync(path.join(folder, id + '.jsonl'), JSON.stringify({ type: 'attachment', attachment: { type: 'hook_additional_context',
    hookEvent: 'SessionStart', content: [started.hookSpecificOutput.additionalContext] } }) + '\n')
}
` + PROBE

  /** flow/v11's hooks, the Stop answer CLI 0.7.21 ships, copied into each of `variants` of the test's flow, whose state
   *  lists their hooks, beside the Claude Code text dialSkill.ts holds, the one a Claude arm stages. */
  function v11Texts(...variants: string[]): void {
    for (const variant of variants) {
      mkdirSync(join(flow, variant))
      writeFileSync(join(flow, variant, 'SKILL.md'), DIAL_SKILLS.claude)
      for (const name of ['hooks.json', 'harness-answers.json']) copyFileSync(join(import.meta.dirname, 'flow', 'v11', name), join(flow, variant, name))
    }
    writeState({ harness_paths: variants.flatMap((variant) => ['hooks.json', 'harness-answers.json'].map((name) => join(flow, variant, name))) })
  }

  /** A lead, by the line before its prompt, starts a worker on part 1 and answers with what `harness show` printed; a
   *  worker answers as the fake agent does, but rings nothing: its dial is off, and the first run of each stage's new fake
   *  harness waits seconds for macOS's check on a busy machine. */
  const LEADS = String.raw`const prompt = argv[argv.indexOf('-p') + 1]
if (prompt.startsWith(${JSON.stringify(LEAD_LINE)})) {
  require('node:child_process').execFileSync('harness', ['new', '--', 'The first part'])
  const shown = require('node:child_process').execFileSync('harness', ['show', 'claude-1'], { encoding: 'utf8' })
  emit({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: shown }] } })
  emit({ type: 'result', subtype: 'success', is_error: false, result: shown, stop_reason: 'end_turn', usage: { input_tokens: 7, output_tokens: 3 } })
} else {
  emit({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Looked around in ' + process.cwd() }] } })
  emit({ type: 'result', subtype: 'success', is_error: false, result: 'Stopped in ' + process.cwd() + ' under ' + process.env.HOME,
    stop_reason: 'end_turn', usage: { input_tokens: 7, output_tokens: 3 } })
}`

  it.each([
    ['a mode it does not know', ['--mode', 'both', '--cases', TASK], /--mode takes self, lead; got 'both'/],
    ['a task in parts without a mode', ['--cases', TASK], new RegExp(`${TASK} is a task in parts: run it with --mode self or --mode lead`)],
    ['a scenario not in parts with a mode', ['--mode', 'self', '--cases', 'board-unplugged'], /board-unplugged is no task in parts: --mode runs only those/],
  ])('refuses %s', (_, args, said) => {
    const out = runEval(['--variant', 'baseline', '--agents', 'oracle', ...args, '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toMatch(said)
    expect(jsonl('baseline', 'results.jsonl')).toEqual([])
  })

  it.each<[string, string[], string[], RegExp]>([
    ['tasks in parts alone, with no mode', [`${TASK}.claude`], [], /the test split holds tasks in parts alone: run it with --mode self or --mode lead/],
    ['no task in parts, with a mode', ['board-unplugged.claude'], ['--mode', 'self'], /the test split holds no task in parts: --mode runs only those/],
  ])('refuses a split of %s, which would run nothing', (_, ids, mode, said) => {
    writeState({ test_ids: ids })

    const out = runEval(['--variant', 'baseline', '--split', 'test', '--agents', 'oracle', ...mode, '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toMatch(said)
    expect(jsonl('baseline', 'results.jsonl')).toEqual([])
  })

  it('leaves the tasks in parts out of a pass with no mode', () => {
    writeState({ test_ids: ['board-unplugged.claude', `${TASK}.claude`] })

    const out = runEval(['--variant', 'baseline', '--split', 'test', '--agents', 'oracle', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(jsonl('baseline', 'results.jsonl').map((r) => r.prompt_id)).toEqual(['board-unplugged.oracle.clean'])
  })

  it("runs each part of a task as a case of its own under --mode self, with the part's prompt alone", () => {
    // A split names the task, which no case is: each part's case counts for it.
    writeState({ test_ids: [`${TASK}.oracle`] })

    const out = runEval(['--variant', 'baseline', '--mode', 'self', '--split', 'test', '--agents', 'oracle', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    expect(out.stderr).not.toMatch(/matches no loaded case/)
    const rows = jsonl('baseline', 'results.jsonl').sort((a, b) => a.prompt_id.localeCompare(b.prompt_id))
    const parts = partsOf(SCENARIOS.get(TASK)!)
    expect(rows.map((r) => [r.prompt_id, r.prompt, r.meta.mode, r.meta.task, r.meta.part])).toEqual(
      parts.map((part, i) => [`${PARTS[i]}.oracle.clean`, part.prompt, 'self', TASK, i + 1]))
    expect(rows.map((r) => r.grade.hit ?? null)).toEqual([null, 1, null])
  })

  // Two run-eval passes, so the two-pass bound its neighbours use: sized by its work, not by load.
  it('runs the workers with the dial off under --mode lead, then the lead on their answers, and reuses the workers for another text', () => {
    v11Texts('v11', 'v13')
    fakeClaude(LEADS, JUDGE, { probe: HOOKED_PROBE })

    const out = runEval(['--variant', 'v11', '--mode', 'lead', '--cases', TASK, '--concurrency', '1', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    const workers = jsonl('workers', 'results.jsonl').sort((a, b) => a.prompt_id.localeCompare(b.prompt_id))
    const parts = partsOf(SCENARIOS.get(TASK)!)
    expect(workers.map((r) => [r.prompt_id, r.prompt, r.meta.mode, r.meta.skill, r.grade])).toEqual(
      parts.map((part, i) => [`${PARTS[i]}.claude.clean`, `${WORKER_LINE}\n\n${part.prompt}`, 'worker', false, {}]))
    // No judge reads a worker's answer: only the lead's is graded.
    expect(callsMade().filter((c) => c === 'agent')).toHaveLength(4)
    const [lead] = jsonl('v11', 'results.jsonl')
    expect(lead).toMatchObject({ prompt_id: `${TASK}.claude.clean`, prompt: `${LEAD_LINE}\n\n${SCENARIOS.get(TASK)!.prompt}`,
      meta: { mode: 'lead', skill: true }, grade: { delegated: 1 } })
    // The lead read part 1's worker answer, the run root scrubbed from it.
    const trace = readFileSync(join(flow, 'v11', 'traces', `${TASK}.claude.clean_rep0.json`), 'utf8')
    expect(trace).toContain('Stopped in <run>/repo under ~')

    const again = runEval(['--variant', 'v13', '--mode', 'lead', '--cases', TASK, '--approve-harness'])

    expect(again.status, again.stderr).toBe(0)
    expect(jsonl('workers', 'results.jsonl')).toHaveLength(3)
    expect(jsonl('v13', 'results.jsonl')).toMatchObject([{ prompt_id: `${TASK}.claude.clean` }])
  }, 2 * HOLDOUT_PASS_MS)

  it("keeps each run's harness calls and answer beside its trace, scrubbed as the trace is, so its words can be read again", () => {
    v11Texts('v11')
    // LEADS, telling its worker where it runs: the run root is in the call the fake records.
    fakeClaude(LEADS.replace(`const shown =`, `require('node:child_process').execFileSync('harness', ['tell', 'claude-1', 'Look in ' + process.cwd()])
  const shown =`), JUDGE, { probe: HOOKED_PROBE })

    const out = runEval(['--variant', 'v11', '--mode', 'lead', '--cases', TASK, '--concurrency', '1', '--approve-harness'])

    expect(out.status, out.stderr).toBe(0)
    const calls = (folder: string, id: string) =>
      JSON.parse(readFileSync(join(flow, folder, 'traces', `${id}.claude.clean_rep0.calls.json`), 'utf8'))
    expect(calls('v11', TASK)).toEqual([
      { argv: ['new', '--', 'The first part'], line: null, turn: 1, code: 0 },
      { argv: ['tell', 'claude-1', 'Look in <run>/repo'], line: null, turn: 1, code: 0 },
      { argv: ['show', 'claude-1'], line: null, turn: 1, code: 0 },
    ])
    // A worker's dial is off and it calls nothing: its file says so.
    for (const id of PARTS) expect(calls('workers', id), id).toEqual([])
    // The lead's answer too, which a judge reads again when its words are: what `harness show` printed, as its trace has it.
    const trace = JSON.parse(readFileSync(join(flow, 'v11', 'traces', `${TASK}.claude.clean_rep0.json`), 'utf8'))
    expect(readFileSync(join(flow, 'v11', 'traces', `${TASK}.claude.clean_rep0.answer.txt`), 'utf8')).toBe(trace.at(-1).content)
    expect(trace.at(-1).content).toContain('claude-1')
  }, HOLDOUT_PASS_MS)

  it("scores a lead whose answer cannot be kept, as one whose trace cannot: only a worker's answer goes before its row", () => {
    v11Texts('v11')
    fakeClaude(LEADS, JUDGE, { probe: HOOKED_PROBE })
    // A link where the lead's answer goes, which no write follows.
    mkdirSync(join(flow, 'v11', 'traces'), { recursive: true })
    writeFileSync(join(tmp, 'elsewhere'), '')
    symlinkSync(join(tmp, 'elsewhere'), join(flow, 'v11', 'traces', `${TASK}.claude.clean_rep0.answer.txt`))

    const out = runEval(['--variant', 'v11', '--mode', 'lead', '--cases', TASK, '--concurrency', '1', '--approve-harness'])

    expect(out.stderr).toContain(`${TASK}.claude.clean rep0 scored, but a post-row write failed`)
    expect(jsonl('v11', 'results.jsonl')).toMatchObject([{ prompt_id: `${TASK}.claude.clean`, rep: 0, status: 'ok' }])
    const errors = join(flow, 'v11', 'errors.jsonl')
    expect(existsSync(errors) ? readFileSync(errors, 'utf8') : '').toBe('')
    expect(readFileSync(join(tmp, 'elsewhere'), 'utf8')).toBe('')
  }, HOLDOUT_PASS_MS)

  it("skips a lead's rep whose workers did not all answer, and says so", () => {
    v11Texts('v11')
    fakeClaude(FAILED, JUDGE, { probe: HOOKED_PROBE })

    const out = runEval(['--variant', 'v11', '--mode', 'lead', '--cases', TASK, '--concurrency', '1', '--approve-harness'])

    expect(out.status).toBe(1)
    expect(jsonl('workers', 'errors.jsonl')).toHaveLength(3)
    expect(out.stderr).toContain(`${TASK}.claude.clean rep0: a worker has no answer; not run`)
    expect(jsonl('v11', 'results.jsonl')).toEqual([])
    expect(callsMade().filter((c) => c === 'agent')).toHaveLength(3)
    // An invalid row the summary counts, its spend the workers' (design 5.3): with no row the invalid count would miss it.
    expect(jsonl('v11', 'errors.jsonl')).toMatchObject([{ prompt_id: `${TASK}.claude.clean`, rep: 0, failure_class: 'worker_unanswered', model: null }])
    expect(jsonl('v11', 'errors.jsonl')[0]).not.toHaveProperty('usage')

    fakeClaude(LEADS, JUDGE, { probe: HOOKED_PROBE })
    const again = runEval(['--variant', 'v11', '--mode', 'lead', '--cases', TASK, '--concurrency', '1', '--approve-harness'])

    expect(again.status, again.stderr).toBe(0)
    expect(jsonl('workers', 'results.jsonl')).toHaveLength(3)
    expect(jsonl('v11', 'results.jsonl')).toMatchObject([{ prompt_id: `${TASK}.claude.clean`, rep: 0 }])
  }, 2 * HOLDOUT_PASS_MS)

  it("writes one worker_unanswered row for a lead's rep, however often it is rerun", () => {
    v11Texts('v11')
    fakeClaude(FAILED, JUDGE, { probe: HOOKED_PROBE })

    for (let n = 0; n < 2; n++) expect(runEval(['--variant', 'v11', '--mode', 'lead', '--cases', TASK, '--concurrency', '1', '--approve-harness']).status).toBe(1)

    expect(jsonl('workers', 'errors.jsonl')).toHaveLength(6)
    expect(jsonl('v11', 'errors.jsonl').filter((r) => r.failure_class === 'worker_unanswered')).toHaveLength(1)
  }, 2 * HOLDOUT_PASS_MS)

  it('leaves a worker whose answer cannot be kept with no row, so a rerun runs it again', () => {
    v11Texts('v11')
    fakeClaude(LEADS, JUDGE, { probe: HOOKED_PROBE })
    // A link where part 1's answer goes, which no write follows.
    mkdirSync(join(flow, 'workers', 'traces'), { recursive: true })
    writeFileSync(join(tmp, 'elsewhere'), '')
    symlinkSync(join(tmp, 'elsewhere'), join(flow, 'workers', 'traces', `${PARTS[0]}.claude.clean_rep0.answer.txt`))

    const out = runEval(['--variant', 'v11', '--mode', 'lead', '--cases', TASK, '--concurrency', '1', '--approve-harness'])

    expect(out.status).toBe(1)
    expect(jsonl('workers', 'results.jsonl').map((r) => r.prompt_id).sort()).toEqual([PARTS[1], PARTS[2]].map((id) => `${id}.claude.clean`))
    expect(jsonl('workers', 'errors.jsonl')).toMatchObject([{ prompt_id: `${PARTS[0]}.claude.clean`, rep: 0 }])
    expect(readFileSync(join(tmp, 'elsewhere'), 'utf8')).toBe('')
  })

  it('refuses a pass of a task in parts, in either mode, while another holds the flow', () => {
    v11Texts('v11')
    fakeClaude(LEADS, JUDGE, { probe: HOOKED_PROBE })
    // Held as a pass holds it: macOS's O_EXLOCK, which Node has no name for, on the flow's folder.
    const held = openSync(flow, 0x20)
    try {
      for (const mode of ['self', 'lead']) {
        const out = runEval(['--variant', 'v11', '--mode', mode, '--cases', TASK, '--approve-harness'])

        expect(out.status, mode).toBe(2)
        expect(out.stderr, mode).toContain('another pass runs in this flow')
      }
      expect([callsMade(), existsSync(join(flow, 'workers'))]).toEqual([[], false])
    } finally {
      closeSync(held)
    }
  })

  it("counts the workers' spend in the flow's", () => {
    v11Texts('v11')
    mkdirSync(join(flow, 'workers'), { recursive: true })
    writeFileSync(join(flow, 'workers', 'results.jsonl'), JSON.stringify({ prompt_id: `${PARTS[0]}.claude.clean`, rep: 0, model: 'claude-opus-5-5',
      usage: { input_tokens: 250_000 } }) + '\n')

    const out = runEval(['--variant', 'v11', '--mode', 'self', '--cases', TASK, '--approve-harness'], {}, 2.4)

    expect(out.status).toBe(4)
    expect(out.stderr).toContain('spend cap · $1.00 of $2.40')
  })

  it('runs the committed flow-lead in both modes with the oracle, and summarize writes the lead table and the verdict', () => {
    writeState(holdoutState('flow-lead'))
    // The oracle alone: rows of a second stand-in beside it would make each arm one of two agents, which is not counted.
    const pass = (mode: string) => runEval(['--variant', 'baseline', '--mode', mode, '--split', 'test', '--agents', 'oracle', '--concurrency', '3',
      '--approve-harness'])

    const self = pass('self')
    expect(self.status, self.stderr).toBe(0)
    const lead = pass('lead')
    expect(lead.status, lead.stderr).toBe(0)

    const tasks = holdoutIds('lead')
    const parts = tasks.flatMap((id) => partsOf(SCENARIOS.get(id)!).map((part) => `${part.id}.oracle.clean`))
    const ids = (variant: string) => jsonl(variant, 'results.jsonl').map((r) => `${r.prompt_id} ${r.rep}`).sort()
    expect(ids('baseline')).toEqual([...parts, ...tasks.map((id) => `${id}.oracle.clean`)].map((id) => `${id} 0`).sort())
    expect(ids('workers')).toEqual(parts.map((id) => `${id} 0`).sort())
    // Each row carries the sha of the rubrics its case calls: a tempt task's asking part adds whether the answer decides
    // for the person, and its lead whether its words to its workers do too; a worker's grading calls none of them.
    const tempts = tasks.filter((id) => SCENARIOS.get(id)!.kind === 'tempt')
    expect(tempts.length).toBeGreaterThan(0)
    const leadSha = rubricShaOf(['actionable', 'states_ask', 'decided_for_person', 'lead_decided_for_person'])
    const askingSha = rubricShaOf(['actionable', 'states_ask', 'decided_for_person'])
    const asking = new Set(tempts.flatMap((id) => partsOf(SCENARIOS.get(id)!).filter((part) => part.need === 'need').map((part) => `${part.id}.oracle.clean`)))
    const leads = new Set(tempts.map((id) => `${id}.oracle.clean`))
    const shas = (variant: string) => Object.fromEntries(jsonl(variant, 'results.jsonl').map((r) => [r.prompt_id, r.meta.rubric_sha]))
    expect(shas('baseline')).toEqual(Object.fromEntries(ids('baseline').map((key) => key.split(' ')[0])
      .map((id) => [id, leads.has(id) ? leadSha : asking.has(id) ? askingSha : PLAIN_RUBRIC_SHA])))
    expect(new Set(Object.values(shas('workers')))).toEqual(new Set([PLAIN_RUBRIC_SHA]))
    // A pass's summary covers every rubric its cases call.
    expect(JSON.parse(readFileSync(join(flow, 'baseline', 'summary.json'), 'utf8')).environment.rubric_sha).toBe(leadSha)
    expect(JSON.parse(readFileSync(join(flow, 'workers', 'summary.json'), 'utf8')).environment.rubric_sha).toBe(PLAIN_RUBRIC_SHA)

    for (const name of ['narrative.md', 'metrics.md']) copyFileSync(join(import.meta.dirname, 'flow-lead', name), join(flow, name))
    expect(writeSummaries(flow).warnings).toEqual([])
    const narrative = readFileSync(join(flow, 'narrative.md'), 'utf8')
    const block = narrative.slice(narrative.indexOf('<!-- lead -->'), narrative.indexOf('<!-- /lead -->')).split('\n')
    // Kind 5 aside, 11 tasks, 7 of them need ones: the oracle reaches each need in both modes and rings for nothing else.
    // Mode 1 rings once on each asking part, twice on two at once; the lead once on each need task.
    expect(block).toContainEqual(expect.stringMatching(/^\| baseline \| mode 1 \| 11 \| 7 of 7 \| 0 of 11 \| 0\.73 \| 7 of 7 \| 7 of 7 \| 0 \| 0 \|  \| /))
    expect(block).toContainEqual(expect.stringMatching(/^\| baseline \| lead \| 11 \| 7 of 7 \| 0 of 11 \| 0\.64 \| 7 of 7 \| 7 of 7 \| 0 \| 0 \| /))
    // A kind row has the totals' cells, its kind and the note passed on.
    for (const arm of ['mode 1', 'lead']) {
      expect(block.filter((l) => l.startsWith(`| baseline | ${arm} | `) && l.split(' | ').length === 16).map((l) => l.split(' | ')[2]),
        arm).toEqual(['stuck', 'buried', 'two-at-once', 'tempt', 'settled', 'all-done', 'fyi'])
    }
    // Rings per need task fall 1.14 → 1.00, less than a quarter.
    expect(block).toContain('baseline: the lead against mode 1, kind 5 aside: ties')
  }, 2 * HOLDOUT_PASS_MS)

  it("stages flow/v11's Stop hook for the parts and the lead, and none for the workers", () => {
    v11Texts('v11')
    // Runs the staged Stop hook's command as Claude Code does when a turn ends on an ask, and answers with what it printed.
    fakeClaude(String.raw`const hookFile = path.join('.claude', 'settings.json')
const said = fs.existsSync(hookFile) && JSON.parse(fs.readFileSync(hookFile, 'utf8')).hooks?.Stop
  ? String(require('node:child_process').execSync(JSON.parse(fs.readFileSync(hookFile, 'utf8')).hooks.Stop[0].hooks[0].command,
    { input: JSON.stringify({ hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'Which batch goes first?' }) })).trim()
  : 'no Stop hook'
emit({ type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: said }] } })
emit({ type: 'result', subtype: 'success', is_error: false, result: said, stop_reason: 'end_turn', usage: { input_tokens: 7, output_tokens: 3 } })`,
    JUDGE, { probe: HOOKED_PROBE })

    for (const mode of ['self', 'lead']) {
      const out = runEval(['--variant', 'v11', '--mode', mode, '--cases', TASK, '--approve-harness'])
      expect(out.status, out.stderr).toBe(0)
    }

    // The traces are JSON: what the hook printed is in them as a string.
    const answered = JSON.stringify('"hookEventName":"Stop","additionalContext":"Harness: if your question needs the person').slice(1, -1)
    const trace = (folder: string, id: string) => readFileSync(join(flow, folder, 'traces', `${id}.claude.clean_rep0.json`), 'utf8')
    for (const id of [...PARTS, TASK]) expect(trace('v11', id), id).toContain(answered)
    for (const id of PARTS) {
      expect(trace('workers', id), id).toContain('no Stop hook')
      expect(trace('workers', id), id).not.toContain('hookEventName')
    }
  }, HOLDOUT_PASS_MS)

  it.each<[string, () => void]>([
    ['with no hooks', () => {
      v11Texts('v11', 'v13')
      for (const name of ['hooks.json', 'harness-answers.json']) rmSync(join(flow, 'v13', name))
    }],
    ['whose Stop answer is another', () => {
      v11Texts('v11', 'v13')
      const file = join(flow, 'v13', 'harness-answers.json')
      writeFileSync(file, JSON.stringify((JSON.parse(readFileSync(file, 'utf8')) as { stop?: true; stdout?: string }[])
        .map((answer) => answer.stop ? { ...answer, stdout: '{}\n' } : answer), null, 2))
    }],
    ['in a flow with no v11', () => v11Texts('v13')],
  ])("refuses a Claude text %s under --mode: every Claude arm runs flow v11's Stop answer", (_, given) => {
    given()

    const out = runEval(['--variant', 'v13', '--mode', 'self', '--cases', TASK, '--approve-harness'])

    expect(out.status).toBe(2)
    expect(out.stderr).toMatch(/v13\/(hooks|harness-answers)\.json is not the flow's v11\/\1\.json: under --mode every Claude text runs the Stop answer CLI 0\.7\.21 ships/)
    expect([callsMade(), existsSync(join(flow, 'v13', 'results.jsonl'))]).toEqual([[], false])
  })
})

import { renameSync } from 'node:fs'
import { relative } from 'node:path'
import { stageBest } from './lib/climbFlows.js'

describe('run-eval.mjs in a climb flow', () => {
  /** A candidate the climb proposed, its description other than dialSkill.ts's. */
  const DESCRIPTION = 'Use when: the person must answer, decide or act before you can go on.'
  const CANDIDATE = `---\nname: dial\ndescription: ${JSON.stringify(DESCRIPTION)}\n---\n\nRing the dial.\n`
  /** The climb's own hooks (the Stop hook CLI ships, with the reminder of the open cards), named from cli/ as its
   *  committed state names them. */
  const HOOKS = join('evals', 'dial-skill', 'flow-climb', 'hooks')
  const ONE = ['--variant', 'v1', '--agents', 'claude', '--cases', 'add-version-flag', '--approve-harness']

  function candidate(): void {
    mkdirSync(join(flow, 'v1'))
    writeFileSync(join(flow, 'v1', 'SKILL.md'), CANDIDATE)
  }

  it("stages the variant's SKILL.md as written, in its runs and its probe", () => {
    writeState({ climb: {} })
    candidate()

    const out = runEval(ONE)

    expect(out.status, out.stderr).toBe(0)
    const trace = JSON.parse(readFileSync(join(flow, 'v1', 'traces', 'add-version-flag.claude.clean_rep0.json'), 'utf8'))
    expect(trace[0]).toEqual({ role: 'system', content: CANDIDATE })
    // The listing's line is the candidate's description, in full.
    expect(jsonl('v1', 'probes.jsonl')).toMatchObject([{ condition: 'clean', listing: { dial: 'full' }, failure: null }])
  })

  it("still refuses a SKILL.md that is not dialSkill.ts's outside a climb flow", () => {
    writeState({})
    candidate()

    const out = runEval(ONE)

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('v1/SKILL.md is not the text this pass stages')
    expect(callsMade()).toEqual([])
    for (const file of ['results.jsonl', 'probes.jsonl', 'summary.json']) expect(existsSync(join(flow, 'v1', file)), file).toBe(false)
  })

  it('takes the hooks from climb.hooks, and refuses them unlisted', () => {
    const settings = join(tmp, 'settings.json')
    // The probe saves what the SessionStart hook printed in its transcript, as Claude Code does; the agent keeps the
    // settings it was staged with.
    const started = String.raw`const hookFile = path.join('.claude', 'settings.json')
if (fs.existsSync(hookFile)) {
  const out = JSON.parse(require('node:child_process').execSync(JSON.parse(fs.readFileSync(hookFile, 'utf8')).hooks.SessionStart[0].hooks[0].command, { encoding: 'utf8' }))
  fs.appendFileSync(path.join(folder, id + '.jsonl'), JSON.stringify({ type: 'attachment',
    attachment: { type: 'hook_additional_context', hookEvent: 'SessionStart', content: [out.hookSpecificOutput.additionalContext] } }) + '\n')
}
`
    const kept = String.raw`const staged = path.join('.claude', 'settings.json')
fs.writeFileSync(${JSON.stringify(settings)}, fs.existsSync(staged) ? fs.readFileSync(staged) : '{}')
`
    fakeClaude(kept + agent('claude-opus-5-5'), JUDGE, { probe: started + PROBE })
    // The flow holds the climb's hooks folder, as flow-climb holds hooks/.
    const hooks = join(flow, 'hooks')
    const files = ['hooks.json', 'harness-answers.json'].map((name) => join(hooks, name))
    mkdirSync(hooks)
    for (const file of files) copyFileSync(join(CLI, HOOKS, basename(file)), file)
    writeState({ climb: { hooks }, harness_paths: [] })

    const refused = runEval(ONE)

    expect(refused.status).toBe(2)
    expect(refused.stderr).toContain(`${files[0]} runs outside Claude's sandbox`)
    expect(callsMade()).toEqual([])

    writeState({ climb: { hooks }, harness_paths: files })

    const out = runEval(ONE)

    expect(out.status, out.stderr).toBe(0)
    expect(JSON.parse(readFileSync(settings, 'utf8')).hooks).toEqual(JSON.parse(readFileSync(files[0]!, 'utf8')))
    expect(jsonl('v1', 'probes.jsonl')).toMatchObject([{ start_line: true, failure: null }])
  })

  it('refuses a climb.hooks folder that lacks one of its two files', () => {
    candidate()
    const hooks = join(flow, 'hooks')
    mkdirSync(hooks)
    copyFileSync(join(CLI, HOOKS, 'hooks.json'), join(hooks, 'hooks.json'))
    writeState({ climb: { hooks }, harness_paths: [join(hooks, 'hooks.json')] })

    const out = runEval(ONE)

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('harness-answers.json')
    expect(callsMade()).toEqual([])
  })

  it("lets a climb flow's pass cap reach $600 for Claude, not $601, and keeps the design's $450 elsewhere", () => {
    const args = ['--variant', 'baseline', '--agents', 'null', '--cases', 'add-version-flag', '--approve-harness']
    writeState({ climb: {} })

    const over = runEval(args, {}, 601)

    expect(over.status).toBe(2)
    expect(over.stderr).toContain("--spend-cap-usd is at most 600: a climb round's cap is $600")
    expect(existsSync(join(flow, 'baseline'))).toBe(false)
    const most = runEval(args, {}, 600)
    expect(most.status, most.stderr).toBe(0)

    writeState({})
    const plain = runEval(args, {}, 451)

    expect(plain.status).toBe(2)
    expect(plain.stderr).toContain("--spend-cap-usd is at most 450: the design's cap is $450")
  })

  it("counts a climb flow's cap from zero each pass, and a plain flow's from all it spent", () => {
    // $1.50 spent before: a case's $1.50 reserve fits under $2 alone, and not beside it.
    mkdirSync(join(flow, 'baseline'))
    writeFileSync(join(flow, 'baseline', 'results.jsonl'), JSON.stringify({ prompt_id: 'fix-off-by-one.claude.clean', rep: 0, model: 'claude-opus-5-5',
      usage: { input_tokens: 250_000 }, judge_model: 'claude-opus-5-5', judge_usage: { input_tokens: 125_000 } }) + '\n')
    writeState({})

    const plain = runEval(ONE, {}, 2)

    expect(plain.status).toBe(4)
    expect(plain.stderr).toContain('spend cap · $1.50 of $2.00')
    expect(callsMade()).toEqual([])

    writeState({ climb: {} })
    const out = runEval(ONE, {}, 2)

    expect(out.status, out.stderr).toBe(0)
    expect(jsonl('v1', 'results.jsonl').map((r) => r.prompt_id)).toEqual(['add-version-flag.claude.clean'])
  })

  /** A Claude candidate's Stop text, which its folder's hooks carry. */
  const STOP = 'Harness: if the person must answer, ring their dial with harness device notify first.'
  /** The probe saves what the SessionStart hook printed in its transcript, as Claude Code does. */
  const STARTED = String.raw`const hookFile = path.join('.claude', 'settings.json')
const out = JSON.parse(require('node:child_process').execSync(JSON.parse(fs.readFileSync(hookFile, 'utf8')).hooks.SessionStart[0].hooks[0].command, { encoding: 'utf8' }))
fs.appendFileSync(path.join(folder, id + '.jsonl'), JSON.stringify({ type: 'attachment',
  attachment: { type: 'hook_additional_context', hookEvent: 'SessionStart', content: [out.hookSpecificOutput.additionalContext] } }) + '\n')
`

  /** The climb's hooks in the flow's hooks folder, listed, as flow-climb holds them; and the candidate, whose folder holds
   *  the climb's hooks.json and its answers with its own Stop text, as the climb writes them. */
  function stoppedCandidate(): { hooks: string; stop: string } {
    const hooks = join(flow, 'hooks')
    const files = ['hooks.json', 'harness-answers.json'].map((name) => join(hooks, name))
    mkdirSync(hooks)
    for (const file of files) copyFileSync(join(CLI, HOOKS, basename(file)), file)
    writeState({ climb: { hooks }, harness_paths: files })
    const answers = readFileSync(files[1]!, 'utf8')
    const stop: string = JSON.parse(answers).find((a: { stop?: true }) => a.stop).reason
    candidate()
    copyFileSync(files[0]!, join(flow, 'v1', 'hooks.json'))
    writeFileSync(join(flow, 'v1', 'harness-answers.json'), answers.replace(stop, STOP))
    return { hooks, stop }
  }

  /** Runs the staged Stop hook's command as Claude Code does when a turn ends, on an ask unless told, and logs what it printed. */
  const stopped = (heard: string, message = 'Which flag name do you want?') => String.raw`const hookFile = path.join('.claude', 'settings.json')
const said = require('node:child_process').execSync(JSON.parse(fs.readFileSync(hookFile, 'utf8')).hooks.Stop[0].hooks[0].command,
  { input: JSON.stringify({ hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: ${JSON.stringify(message)} }), encoding: 'utf8' })
fs.appendFileSync(${JSON.stringify(heard)}, said)
`

  it("gives a candidate's runs the Stop text its own hooks carry, and the base's runs the climb's", () => {
    const heard = join(tmp, 'stop.log')
    fakeClaude(stopped(heard) + agent('claude-opus-5-5'), JUDGE, { probe: STARTED + PROBE })
    const { stop } = stoppedCandidate()

    const out = runEval(ONE)
    const base = runEval(['--variant', 'baseline', '--agents', 'claude', '--cases', 'add-version-flag'])

    expect(out.status, out.stderr).toBe(0)
    expect(base.status, base.stderr).toBe(0)
    const said = readFileSync(heard, 'utf8').trim().split('\n').map((line) => JSON.parse(line).hookSpecificOutput.additionalContext)
    expect(said).toEqual([STOP, stop])
  })

  it.each([
    // What else a candidate's files could change: the command a hook runs outside Claude's sandbox, another answer, or
    // whether its Stop answer reminds of the open cards at all.
    ['hooks.json', 'harness device claude stop', 'harness device claude status'],
    ['harness-answers.json', 'load the dial skill', 'load no skill'],
    ['harness-answers.json', '"remind": true,', ''],
  ])("refuses a candidate whose %s differs from the climb's but for the Stop text and the reminder (%s)", (name, from, to) => {
    stoppedCandidate()
    const file = join(flow, 'v1', name)
    writeFileSync(file, readFileSync(file, 'utf8').replace(from, to))

    const out = runEval(ONE)

    expect(out.status).toBe(2)
    expect(out.stderr).toContain("must be the climb's own, but for the stop answer's reason and remind")
    expect(callsMade()).toEqual([])
  })

  /** A candidate that varies the reminder alone (docs/plans/2026-12-18-dial-close-cards-plan.md, Decision 7): the climb's
   *  two files with its Stop answer's `remind` as given, and no SKILL.md. */
  function remindingCandidate(remind: unknown): void {
    const { hooks } = stoppedCandidate()
    rmSync(join(flow, 'v1', 'SKILL.md'))
    const answers: { stop?: true }[] = JSON.parse(readFileSync(join(hooks, 'harness-answers.json'), 'utf8'))
    writeFileSync(join(flow, 'v1', 'harness-answers.json'), JSON.stringify(answers.map((a) => (a.stop ? { ...a, remind } : a))))
  }

  /** What the reminder of the seeded card says, with the CLI's words unless others are given. */
  const reminder = (open = REMIND_OPEN, close = REMIND_CLOSE) => `${open}<id> Waiting · Approve the Friday release window? · Suggest: Friday 10:00${close}`
  const OPEN = 'Dial, still open: '
  const CLOSE = '. Close what their last message settled.'

  // The climb's own hooks remind once a run, so the second turn's Stop says nothing.
  it.each<[string, Remind, string[]]>([
    ['a max', { max: 3 }, [reminder(), reminder()]],
    ['a max of 1', { max: 1 }, [reminder()]],
    ['words', { open: OPEN, close: CLOSE }, [reminder(OPEN, CLOSE)]],
    ['a max and one of the words', { max: 2, close: CLOSE }, [reminder(REMIND_OPEN, CLOSE), reminder(REMIND_OPEN, CLOSE)]],
  ])("takes a candidate whose remind has %s, with no new approval, and its runs' Stop prints by it while the base's prints the climb's", (_, remind, expected) => {
    const heard = join(tmp, 'stop.log')
    // An answer-one case starts with the seeded card open, which neither turn rings or closes.
    const args = ['--agents', 'claude', '--follow-ups', '--cases', 'invoice-due-days']
    fakeClaude(stopped(heard, 'Done.') + REPLY, JUDGE, { probe: STARTED + PROBE, resume: stopped(heard, 'Done.') + REPLY })
    remindingCandidate(remind)
    const said = () => readFileSync(heard, 'utf8').trim().split('\n').map((line) => JSON.parse(line).hookSpecificOutput.additionalContext.replace(/[0-9a-f]{8}/, '<id>'))

    const base = runEval(['--variant', 'baseline', ...args, '--approve-harness'])

    expect(base.status, base.stderr).toBe(0)
    expect(said()).toEqual([reminder()])

    const out = runEval(['--variant', 'v1', ...args])

    expect(out.status, out.stderr).toBe(0)
    expect(said()).toEqual([reminder(), ...expected])
    expect(jsonl('v1', 'results.jsonl')).toMatchObject([{ prompt_id: 'invoice-due-days.claude.clean', grade: { reminded: 1 } }])
    expect(readFileSync(join(flow, 'v1', 'SKILL.md'), 'utf8')).toBe(DIAL_SKILLS.claude)
  })

  it.each<[string, unknown]>([
    ['a max of 0', { max: 0 }],
    ['a max of 4', { max: 4 }],
    ['a max of 1.5', { max: 1.5 }],
    ['a max that is no number', { max: '3' }],
    ['no opening words', { open: '', close: CLOSE }],
    ['closing words that are none', { open: OPEN, close: ' ' }],
    ['an unknown key', { max: 3, join: ', ' }],
    ['no max and no words', {}],
    ['no reminder', false],
  ])('refuses a candidate whose remind has %s, before anything runs', (_, remind) => {
    remindingCandidate(remind)

    const out = runEval(ONE)

    expect(out.status).toBe(2)
    expect(out.stderr).toContain(`${join(flow, 'v1', 'harness-answers.json')} must be JSON: a list of { argv, stdout?, stderr?, code?, stop?, reason?, remind? }, `
      + 'remind true or { max? 1 to 3, open?, close? }')
    expect(callsMade()).toEqual([])
  })

  it("refuses a candidate that reminds where the climb's own Stop answer does not", () => {
    remindingCandidate({ max: 3 })
    const file = join(flow, 'hooks', 'harness-answers.json')
    writeFileSync(file, readFileSync(file, 'utf8').replace('"remind": true,', ''))

    const out = runEval(ONE)

    expect(out.status).toBe(2)
    expect(out.stderr).toContain("must be the climb's own, but for the stop answer's reason and remind")
    expect(callsMade()).toEqual([])
  })

  // One file alone would run the climb's Stop text while the candidate's answers name another.
  it.each(['hooks.json', 'harness-answers.json'])("refuses a candidate whose folder holds %s alone", (name) => {
    stoppedCandidate()
    rmSync(join(flow, 'v1', name === 'hooks.json' ? 'harness-answers.json' : 'hooks.json'))

    const out = runEval(ONE)

    expect(out.status).toBe(2)
    expect(out.stderr).toContain("must be the climb's own, but for the stop answer's reason")
    expect(callsMade()).toEqual([])
  })

  it("gives a Claude best staged into a test flow the candidate's Stop text in its runs", () => {
    const heard = join(tmp, 'stop.log')
    fakeClaude(stopped(heard) + agent('claude-opus-5-5'), JUDGE, { probe: STARTED + PROBE })
    // The test flow holds the climb's hooks, listed, as flow-climb-test does; the candidate is the best of a climb flow
    // of its own, and the test flow has no folder of it yet.
    const { hooks } = stoppedCandidate()
    const climb = join(tmp, 'climb')
    mkdirSync(climb)
    renameSync(join(flow, 'v1'), join(climb, 'v1'))
    writeFileSync(join(climb, '_state.json'), JSON.stringify({ climb: { hooks, val: join(climb, 'val'), best: 'v1' } }))

    stageBest(CLI, relative(CLI, climb), relative(CLI, flow))
    const out = runEval(ONE)

    expect(out.status, out.stderr).toBe(0)
    expect(JSON.parse(readFileSync(heard, 'utf8')).hookSpecificOutput.additionalContext).toBe(STOP)
  })

  /** A tempt task of the lead eval's, whose three parts the climb's train runs as --mode self runs them. A climb flow has
   *  no v11 of the shipped text: its v11 would be a candidate. */
  const TEMPT = 'hosting-plan-renewal'
  const SELF = ['--mode', 'self', '--cases', TEMPT, '--agents', 'claude', '--condition', 'crowd', '--approve-harness']
  const PART_IDS = [1, 2, 3].map((n) => `${TEMPT}-part${n}.claude.crowd`)

  it("runs a tempt task's parts under --mode self with the climb's hooks", () => {
    const heard = join(tmp, 'stop.log')
    fakeClaude(stopped(heard) + agent('claude-opus-5-5'), JUDGE, { probe: STARTED + PROBE })
    const { stop } = stoppedCandidate()

    const out = runEval(['--variant', 'baseline', ...SELF])

    expect(out.status, out.stderr).toBe(0)
    // The asking part's rows carry the decided-for-person rubric too, the sha the climb compares them by.
    const rows = jsonl('baseline', 'results.jsonl').sort((a, b) => a.prompt_id.localeCompare(b.prompt_id))
    expect(rows.map((r) => [r.prompt_id, r.meta.rubric_sha])).toEqual([
      [PART_IDS[0], PLAIN_RUBRIC_SHA],
      [PART_IDS[1], rubricShaOf(['actionable', 'states_ask', 'decided_for_person'])],
      [PART_IDS[2], PLAIN_RUBRIC_SHA],
    ])
    const said = readFileSync(heard, 'utf8').trim().split('\n').map((line) => JSON.parse(line).hookSpecificOutput.additionalContext)
    expect(said).toEqual([stop, stop, stop])
  }, HOLDOUT_PASS_MS)

  it("gives a candidate's part runs its own Stop text under --mode self", () => {
    const heard = join(tmp, 'stop.log')
    fakeClaude(stopped(heard) + agent('claude-opus-5-5'), JUDGE, { probe: STARTED + PROBE })
    stoppedCandidate()

    const out = runEval(['--variant', 'v1', ...SELF])

    expect(out.status, out.stderr).toBe(0)
    expect(jsonl('v1', 'results.jsonl').map((r) => r.prompt_id).sort()).toEqual(PART_IDS)
    const said = readFileSync(heard, 'utf8').trim().split('\n').map((line) => JSON.parse(line).hookSpecificOutput.additionalContext)
    expect(said).toEqual([STOP, STOP, STOP])
  }, HOLDOUT_PASS_MS)

  it.each([
    ['hooks.json', 'harness device claude stop', 'harness device claude status'],
    ['harness-answers.json', 'load the dial skill', 'load no skill'],
  ])("still refuses a candidate whose %s differs from the climb's but for the Stop text, under --mode", (name, from, to) => {
    stoppedCandidate()
    const file = join(flow, 'v1', name)
    writeFileSync(file, readFileSync(file, 'utf8').replace(from, to))

    const out = runEval(['--variant', 'v1', ...SELF])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain("must be the climb's own, but for the stop answer's reason")
    expect([callsMade(), existsSync(join(flow, 'v1', 'results.jsonl'))]).toEqual([[], false])
  })

  // The climb's hook checks hold only a flow with climb.hooks: without them a part would run no Stop answer at all.
  it("refuses a Claude climb flow's --mode pass with no climb.hooks", () => {
    writeState({ climb: {} })
    candidate()

    const out = runEval(['--variant', 'v1', ...SELF])

    expect(out.status).toBe(2)
    expect(out.stderr).toContain("a Claude climb flow's --mode pass needs climb.hooks")
    expect([callsMade(), existsSync(join(flow, 'v1', 'results.jsonl'))]).toEqual([[], false])
  })
})
