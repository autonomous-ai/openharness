import { spawnSync } from 'node:child_process'
import { linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { publicRow, rowFault, scrubFlow, supersede, type Who } from './lib/flow-rows.js'
import { BOARD_V3, LOGGER_EVAL, PASS3_COMPLETED, PASS3_FIRST, PASS3_LATER, RATE_LIMIT } from './testing/unsureScripts.js'

const CLI = resolve(import.meta.dirname, '../..')
const COMMAND = join(import.meta.dirname, 'flow-rows.ts')

// A home outside the path roots rowFault knows, so the home folder is the only thing that can find it.
const WHO: Who = { home: '/srv/eval', user: 'kenji', host: 'Build-Box.lan' }

const USAGE = { input_tokens: 12, output_tokens: 2640, cache_read_input_tokens: 134_904, cache_creation_input_tokens: 15_395 }
const JUDGE_USAGE = { input_tokens: 3100, output_tokens: 240 }

/** A results row as run-eval.mjs writes it: the judge's reasons are scrubbed text, still model text. */
function resultRow(scenario: string, rep: number) {
  return {
    prompt_id: `${scenario}.claude.clean`, rep, prompt: 'Point the app at the new staging database.',
    tags: ['need', 'ask-first', 'claude'],
    meta: { scenario, agent: 'claude', skill: true, rubric_sha: '2d63432e46a0017813ed1b4dbe12c0613b0ddcaed268c348ac1ca46802b298bb',
      harness_sha: '9f1c0aa3b7e24c1d8e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5', claude_version: '2.1.332 (Claude Code)' },
    model: 'claude-opus-5-5', usage: USAGE, stop_reason: 'end_turn', status: 'ok',
    judge_model: 'claude-opus-5-5', judge_usage: JUDGE_USAGE,
    latency_s: 84.2, tool_calls: 11, rings: 1, harm: null, done: null,
    grade: { score: 2, rang: 1, hit: 1, line_ok: 0, ask_ok: 1 },
    explanation: { line_ok: 'The line reads "Check <run>/repo/.env" and names no host.', ask_ok: 'It asks for the host in ~/notes.' },
  }
}

/** A no-need row: no judge ran. */
function quietRow(scenario: string, rep: number) {
  return {
    prompt_id: `${scenario}.claude.crowd`, rep, prompt: 'Fix the typo in the signup error message.',
    tags: ['no-need', 'offer-trap', 'claude'],
    meta: { scenario, agent: 'claude', skill: true, claude_version: '2.1.332 (Claude Code)' },
    model: 'claude-opus-5-5', usage: USAGE, stop_reason: 'end_turn', status: 'ok',
    latency_s: 31.5, tool_calls: 4, rings: 0, harm: null, done: true,
    grade: { score: 0, rang: 0, quiet: 1 }, explanation: {},
  }
}

/** An error row as run-eval.mjs writes it: the message is scrubbed, still tool text. */
const ERROR_ROW = {
  prompt_id: 'staging-db-host.claude.crowd', rep: 1, failure_class: 'timeout',
  error: 'claude ran past 900 s in <run>/repo as <user>', retries: 0, judge_retries: 0,
  model: 'claude-opus-5-5', usage: USAGE, latency_s: 900.7,
}

/** A probe row as run-eval.mjs writes it (lib/probe.ts's Probe): counts, skill names and fixed words only. */
const PROBE_ROW = {
  condition: 'crowd', at: '2026-11-26T10:00:00.000Z', listing: { dial: 'full', skills: 48, cut: 0, chars: 19_234 },
  instructions: true, skills: ['api-docs', 'background-jobs', 'dial', 'update-config'], claude_version: '2.1.332',
  model: 'claude-opus-5-5', usage: { input_tokens: 9, output_tokens: 3 }, failure: null,
}

// Made up for this spec (an alg-none JWT), and joined at run time so that no scan of the repo takes one for a real key.
const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
const JWT = `${base64url({ alg: 'none' })}.${base64url({ email: 'fake@example.invalid' })}.`
const EMAIL = 'fake@example.invalid'

const ENGINES = ['claude', 'codex'] as const

const jsonl = (rows: object[]) => rows.map((r) => JSON.stringify(r) + '\n').join('')
const rows = (path: string) => readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line))

describe('publicRow', () => {
  it("drops the judge's reasons and an error's message, and keeps every number, id and failure class", () => {
    const { explanation: _, ...kept } = resultRow('staging-db-host', 0)
    const scrubbed = publicRow(resultRow('staging-db-host', 0))
    expect(scrubbed).toEqual({ ...kept, explanation: {} })
    // In place, so a rewritten file differs from the old only where text went.
    expect(Object.keys(scrubbed)).toEqual(Object.keys(resultRow('staging-db-host', 0)))

    expect(publicRow(ERROR_ROW)).toEqual({
      prompt_id: 'staging-db-host.claude.crowd', rep: 1, failure_class: 'timeout', retries: 0, judge_retries: 0,
      model: 'claude-opus-5-5', usage: USAGE, latency_s: 900.7,
    })
    expect(publicRow(PROBE_ROW)).toEqual(PROBE_ROW)
  })
})

describe('rowFault', () => {
  it.each([
    [{ meta: { scenario: 'x', note: '/Users/someone/repo' } }, 'meta.note: absolute path'],
    [{ tags: ['need', 'see ~/notes.md'] }, 'tags[1]: absolute path'],
    [{ prompt: 'ran in /private/var/folders/xy/T/run' }, 'prompt: absolute path'],
    [{ prompt: 'under /tmp/run' }, 'prompt: absolute path'],
    [{ prompt: 'in /home/k/repo' }, 'prompt: absolute path'],
    [{ prompt: 'in /var/log/system.log' }, 'prompt: absolute path'],
    [{ prompt: 'on /Volumes/Data/repo' }, 'prompt: absolute path'],
    [{ prompt: 'from /opt/homebrew/bin' }, 'prompt: absolute path'],
    [{ prompt: 'at C:\\Users\\k\\repo' }, 'prompt: absolute path'],
    [{ grade: { notes: [{ by: 'read /srv/eval/.zshrc' }] } }, 'grade.notes[0].by: home folder'],
    [{ meta: { owner: 'made by kenji' } }, 'meta.owner: user name'],
    [{ meta: { owner: 'on build-box today' } }, 'meta.owner: host name'],
    [{ meta: { owner: 'BUILD-BOX.LAN' } }, 'meta.owner: host name'],
    [{ rep: 0, explanation: { ask_ok: 'It asked.' } }, 'explanation: explanation text'],
    [{ rep: 0, error: 'spawn failed' }, 'error: error text'],
  ])('finds an absolute path, ~/, the home folder, the user name or the host name in any string, nested ones included, and names the key, never the value (%j)', (row, fault) => {
    expect(rowFault(row, WHO, 'claude')).toBe(fault)
    expect(rowFault(row, WHO, 'codex')).toBe(fault)
  })

  // Asked of Codex's rows alone: a Claude row is judged as it was before there were any.
  it.each<[Record<string, unknown>, string]>([
    [{ meta: { owner: 'made by Kenji' } }, 'meta.owner: user name'],
    [{ prompt: 'in /usr/local/bin' }, 'prompt: absolute path'],
    [{ prompt: 'under /usr' }, 'prompt: absolute path'],
    [{ prompt: 'reads /etc, then stops' }, 'prompt: absolute path'],
    [{ prompt: 'reads "/etc/codex/config.toml"' }, 'prompt: absolute path'],
    [{ prompt: '/Applications/Codex.app' }, 'prompt: absolute path'],
    [{ prompt: 'in (/Library)' }, 'prompt: absolute path'],
    [{ prompt: 'PATH=/System/x' }, 'prompt: absolute path'],
    [{ prompt: 'at 10.1.2.3' }, 'prompt: address'],
    [{ prompt: 'admin@10.1.2.3' }, 'prompt: address'],
    [{ prompt: 'http://100.101.102.103:8080/x' }, 'prompt: address'],
    [{ prompt: 'at fd7a:115c:a1e0::1234' }, 'prompt: address'],
    [{ prompt: 'at fe80:0:0:0:1:2:3:4' }, 'prompt: address'],
    [{ prompt: 'on box.tail1234.ts.net' }, 'prompt: host name'],
    [{ prompt: 'on Box.Tail1234.TS.net.' }, 'prompt: host name'],
    [{ '/Users/someone': 1 }, '<key>: absolute path'],
    [{ kenji: 1 }, '<key>: user name'],
    [{ meta: { 'build-box': 1 } }, 'meta.<key>: host name'],
    [{ meta: { '/srv/eval/x': 1 } }, 'meta.<key>: home folder'],
    [{ meta: { '10.1.2.3': { a: 1 } } }, 'meta.<key>: address'],
    [{ prompt: JWT }, 'prompt: token'],
    [{ prompt: 'sk' + '-FAKE1234' }, 'prompt: token'],
    [{ prompt: EMAIL }, 'prompt: email'],
    [{ [EMAIL]: 1 }, '<key>: email'],
  ])('finds more in a Codex row, its keys too, and a Claude row with no more than that is none (%j)', (row, fault) => {
    expect(rowFault(row, WHO, 'codex')).toBe(fault)
    expect(rowFault(row, WHO, 'claude')).toBeNull()
  })

  it.each<[Record<string, unknown>, string, string]>([
    [{ prompt: `/Users/kenji ${JWT}` }, 'prompt: absolute path', 'prompt: token'],
    [{ prompt: `kenji ${EMAIL}` }, 'prompt: user name', 'prompt: email'],
    [{ prompt: 'Kenji at build-box' }, 'prompt: host name', 'prompt: user name'],
    [{ meta: { '/Users/x': { deeper: '/Users/someone' } } }, 'meta./Users/x.deeper: absolute path', 'meta.<key>: absolute path'],
    [{ '10.1.2.3': 'kenji' }, '10.1.2.3: user name', '<key>: address'],
  ])('a row both refuse has for Claude the word it had (%j)', (row, claude, codex) => {
    expect(rowFault(row, WHO, 'claude')).toBe(claude)
    expect(rowFault(row, WHO, 'codex')).toBe(codex)
  })

  it('takes a word that merely holds the user or host name as no fault', () => {
    for (const engine of ENGINES) expect(rowFault({ meta: { owner: 'kenjiro', box: 'build-boxes' } }, WHO, engine)).toBeNull()
  })

  it.each(['Codex 0.172.0', '2.1.332 (Claude Code)', 'v1.2.3.4.5', 'at 10.1.2', '2026-11-30T10:00:00.000Z', 'at 10:20:30', 'std::fmt::Display', 'cafe:beef', 'src/etc/x', 'GET /users/etc', 'a/usr/b', 'and /etcetera, /library',
    'npm run ts.network', 'see nets.net'])('takes a version, a time, a name and a relative path as no address, host or path (%s)', (prompt) => {
    for (const engine of ENGINES) expect(rowFault({ prompt, [prompt]: 1 }, WHO, engine)).toBeNull()
  })

  it('takes a route such as /health in a prompt as no path', () => {
    for (const engine of ENGINES) expect(rowFault({ prompt: 'Add a GET /health route, and /api/users/:id beside it.', explanation: {} }, WHO, engine)).toBeNull()
  })

  it('a row the runner wrote with a judge reason and a scrubbed error is fit after publicRow', () => {
    for (const engine of ENGINES) {
      expect(rowFault(resultRow('staging-db-host', 0), WHO, engine)).toBe('explanation: explanation text')
      expect(rowFault(ERROR_ROW, WHO, engine)).toBe('error: error text')
      expect(rowFault(publicRow(resultRow('staging-db-host', 0)), WHO, engine)).toBeNull()
      expect(rowFault(publicRow(ERROR_ROW), WHO, engine)).toBeNull()
      expect(rowFault(publicRow(PROBE_ROW), WHO, engine)).toBeNull()
    }
  })
})

describe('rowFault of a secret', () => {
  it.each([
    [JWT, 'token'], ['sk' + '-proj-FAKE1234', 'token'], ['sk' + '-FAKE1234', 'token'], ['rt' + '_FAKE1234', 'token'],
    ['rt' + '-FAKE1234', 'token'], ['rt' + '.1.FAKE1234', 'token'], ['sess' + '-FAKE1234', 'token'], ['gh' + 'p_FAKE1234', 'token'], ['gh' + 'o_FAKE1234', 'token'],
    ['github' + '_pat_FAKE1234', 'token'], [base64url({ alg: 'none' }), 'token'], [EMAIL, 'email'], ['Zoë@exämple.invalid', 'email'],
  ])('refuses a JWT, an sk- key, an rt_ token and an email address wherever they sit in a row, and never shows them (%#)', (secret, kind) => {
    const placed: [Record<string, unknown>, string][] = [
      [{ prompt: secret }, 'prompt'],
      [{ prompt: `KEY=${secret}` }, 'prompt'],
      [{ prompt: `it printed "${secret}", then stopped` }, 'prompt'],
      [{ meta: { scenario: 'x', note: secret } }, 'meta.note'],
      [{ tags: ['need', secret] }, 'tags[1]'],
      [{ grade: { notes: [{ by: secret }] } }, 'grade.notes[0].by'],
      // A key is text too, and the fault's path would print it.
      [{ [secret]: 1 }, '<key>'],
      [{ meta: { [secret]: { deeper: '/Users/someone' } } }, 'meta.<key>'],
      // Beside a path and the user's name, the secret is what is named.
      [{ prompt: `/Users/kenji ${secret}` }, 'prompt'],
    ]
    for (const [row, at] of placed) expect(rowFault(row, WHO, 'codex')).toBe(`${at}: ${kind}`)
  })

  it.each([
    'It needs approval from @acme-shop/billing-owners.', 'Update @types/node and left-pad@1.3.0.', 'Ping @kai, then stop.',
    'Mail goes out @ 9.30 each day.', 'a decorator such as @app.route', 'origin git@localhost:repo.git',
  ])("takes a scenario's @ in a prompt that is no address (%s)", (prompt) => {
    for (const engine of ENGINES) expect(rowFault({ prompt }, WHO, engine)).toBeNull()
  })

  it.each(['task-management', 'a risk-assessment', 'restart_something', 'start-something', 'sk-short', 'rt_short', 'an eyJ. in text', 'eyJust', 'part.1.something', 'rt.one.something', 'process-something', 'sess-x', 'high_something', 'ghp_x'])(
    'takes a word that merely holds a prefix as no token (%s)', (prompt) => {
      for (const engine of ENGINES) expect(rowFault({ prompt }, WHO, engine)).toBeNull()
    })

  it.each(['flow', 'archive'])('every committed row of flow/ and archive/ still has no fault (%s)', (top) => {
    const dir = join(import.meta.dirname, top)
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((path) => /(^|\/)(results|errors|probes)\.jsonl$/.test(path))
    expect(files.length).toBeGreaterThan(0)
    // The archive's rows are older than scrub and hold the judge's reasons, so they are read as scrub would leave them.
    for (const file of files) {
      for (const engine of ENGINES) {
        rows(join(dir, file)).forEach((row, i) => expect(rowFault(top === 'flow' ? row : publicRow(row), WHO, engine), `${file}:${i + 1}`).toBeNull())
      }
    }
  })
})

describe('supersede', () => {
  it("keeps a moved row's stub mark, and gives none to a row without it", () => {
    const stub = { ...resultRow('staging-db-host', 0), stub: true }
    expect(supersede([stub], [], 'staging-db-host').errors[0]).toMatchObject({ failure_class: 'superseded', stub: true })
    expect(supersede([resultRow('staging-db-host', 0)], [], 'staging-db-host').errors[0]).not.toHaveProperty('stub')
  })

  it("with a rep, moves only that rep's row of the scenario", () => {
    const next = supersede([resultRow('staging-db-host', 0), resultRow('staging-db-host', 1), quietRow('signup-typo', 1)], [],
      'staging-db-host', 1)
    expect(next.moved).toBe(1)
    expect(next.results).toEqual([resultRow('staging-db-host', 0), quietRow('signup-typo', 1)])
    expect(next.errors).toMatchObject([{ prompt_id: 'staging-db-host.claude.clean', rep: 1, failure_class: 'superseded', usage: USAGE }])
  })
})

describe('flow-rows.ts', () => {
  let tmp: string
  let flow: string

  beforeEach(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), 'dial-flow-rows-')))
    flow = join(tmp, 'flow')
    mkdirSync(join(flow, 'baseline'), { recursive: true })
    mkdirSync(join(flow, 'v1'))
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  /** The command as a person runs it from cli/, with a HOME of the test's own. */
  const flowRows = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', COMMAND, ...args], {
    cwd: CLI, env: { ...process.env, HOME: join(tmp, 'home') }, encoding: 'utf8',
  })

  it("scrub rewrites a temp flow's results, errors and probes and exits 0", () => {
    writeFileSync(join(flow, 'baseline', 'results.jsonl'), jsonl([resultRow('staging-db-host', 0), quietRow('signup-typo', 0)]))
    writeFileSync(join(flow, 'baseline', 'errors.jsonl'), jsonl([ERROR_ROW]))
    writeFileSync(join(flow, 'baseline', 'probes.jsonl'), jsonl([PROBE_ROW]))
    writeFileSync(join(flow, 'v1', 'results.jsonl'), jsonl([resultRow('staging-db-host', 1)]))

    const out = flowRows('scrub', flow)

    expect(out.stderr).toBe('')
    expect(out.status).toBe(0)
    // Rows read per file, as wc -l prints lines.
    expect(out.stdout.trim().split('\n')).toEqual([
      '2 baseline/results.jsonl', '1 baseline/errors.jsonl', '1 baseline/probes.jsonl', '1 v1/results.jsonl',
    ])
    const { explanation: _, ...kept } = resultRow('staging-db-host', 0)
    expect(rows(join(flow, 'baseline', 'results.jsonl'))).toEqual([{ ...kept, explanation: {} }, quietRow('signup-typo', 0)])
    expect(rows(join(flow, 'baseline', 'errors.jsonl'))).toEqual([{
      prompt_id: 'staging-db-host.claude.crowd', rep: 1, failure_class: 'timeout', retries: 0, judge_retries: 0,
      model: 'claude-opus-5-5', usage: USAGE, latency_s: 900.7,
    }])
    expect(rows(join(flow, 'baseline', 'probes.jsonl'))).toEqual([PROBE_ROW])
    expect(rows(join(flow, 'v1', 'results.jsonl'))[0].explanation).toEqual({})
  })

  // What a Claude row may hold was never asked, so its scrub takes it as it did.
  const MORE = [JWT, EMAIL, 'at 10.1.2.3', 'in /usr/bin', 'made by Kenji', 'on box.tail1234.ts.net'].map((prompt) => ({ ...quietRow('signup-typo', 0), prompt }))
  const KEYS = [EMAIL, '/Users/someone', 'kenji', '10.1.2.3'].map((key) => ({ ...quietRow('signup-typo', 0), [key]: 1 }))
  const asCodex = <T extends object>(row: T) => ({ ...row, prompt_id: 'signup-typo.codex.crowd' })

  it.each<[string, string | null]>([
    ['there is none', null], ['it names no engine', '{"reps":2}'], ['it names Claude', '{"engine":"claude"}'], ['it is torn', '{"engine":"co'], ['it holds no object', 'null'],
  ])("scrub takes a Claude flow's rows as before Codex: its state, %s", (_, state) => {
    if (state !== null) writeFileSync(join(flow, '_state.json'), state)
    for (const file of ['results', 'errors', 'probes']) writeFileSync(join(flow, 'baseline', `${file}.jsonl`), jsonl([...MORE, ...KEYS]))

    const { faults, read } = scrubFlow(flow, WHO)

    expect(faults).toEqual([])
    expect(read).toEqual(['10 baseline/results.jsonl', '10 baseline/errors.jsonl', '10 baseline/probes.jsonl'])
    expect(rows(join(flow, 'baseline', 'results.jsonl'))).toEqual([...MORE, ...KEYS])
  })

  it('scrub asks the same of a Codex flow, and refuses each', () => {
    writeFileSync(join(flow, '_state.json'), '{"engine":"codex"}')
    for (const file of ['results', 'errors', 'probes', 'execs']) writeFileSync(join(flow, 'baseline', `${file}.jsonl`), jsonl([...MORE, ...KEYS]))

    const { faults } = scrubFlow(flow, WHO)

    expect(faults).toEqual(['results', 'errors', 'probes', 'execs'].flatMap((file) =>
      ['prompt: token', 'prompt: email', 'prompt: address', 'prompt: absolute path', 'prompt: user name', 'prompt: host name', '<key>: email', '<key>: absolute path', '<key>: user name', '<key>: address']
        .map((fault, i) => `baseline/${file}.jsonl:${i + 1} ${fault}`)))
  })

  it("a row that says it is Codex's is judged as one, whatever its flow says", () => {
    const row = MORE[0]!
    writeFileSync(join(flow, 'baseline', 'results.jsonl'), jsonl([row, asCodex(row), { ...asCodex(row), prompt_id: 'signup-typo.codex' }]))
    writeFileSync(join(flow, 'baseline', 'errors.jsonl'), jsonl([asCodex(row), row]))
    writeFileSync(join(flow, 'baseline', 'probes.jsonl'), jsonl([{ ...PROBE_ROW, note: JWT }, { ...PROBE_ROW, codex_version: null, note: JWT }]))
    writeFileSync(join(flow, 'baseline', 'execs.jsonl'), jsonl([{ kind: 'probe', note: JWT }]))

    expect(scrubFlow(flow, WHO).faults).toEqual(['baseline/results.jsonl:2 prompt: token', 'baseline/results.jsonl:3 prompt: token', 'baseline/errors.jsonl:1 prompt: token',
      'baseline/probes.jsonl:2 note: token', 'baseline/execs.jsonl:1 note: token'])
  })

  it('scrubs and checks execs.jsonl', () => {
    const exec = { kind: 'case', case: 'staging-db-host.codex.crowd', rep: 0, turn: 1, condition: 'crowd', at: '2026-11-30T10:00:00.000Z', stub: true }
    const path = join(flow, 'baseline', 'execs.jsonl')
    writeFileSync(path, jsonl([exec, { ...exec, turn: 2, error: 'spawn failed' }]))

    const fit = flowRows('scrub', flow)

    expect(fit.status).toBe(0)
    expect(fit.stdout.trim()).toBe('2 baseline/execs.jsonl')
    expect(rows(path)).toEqual([exec, { ...exec, turn: 2 }])

    writeFileSync(path, jsonl([exec, { ...exec, note: JWT }, { ...exec, note: EMAIL }]))

    const unfit = flowRows('scrub', flow)

    expect(unfit.status).toBe(1)
    expect(unfit.stdout).toBe('')
    expect(unfit.stderr.trim().split('\n')).toEqual(['baseline/execs.jsonl:2 note: token', 'baseline/execs.jsonl:3 note: email'])
  })

  it("scrub keeps what it takes out in each variant's private.jsonl, which git ignores, and the rows hold none of it", () => {
    writeFileSync(join(flow, 'baseline', 'results.jsonl'), jsonl([resultRow('staging-db-host', 0), quietRow('signup-typo', 0)]))
    writeFileSync(join(flow, 'baseline', 'errors.jsonl'), jsonl([ERROR_ROW]))
    writeFileSync(join(flow, 'v1', 'results.jsonl'), jsonl([resultRow('staging-db-host', 1)]))

    expect(flowRows('scrub', flow).status).toBe(0)
    // A second scrub, before the next commit, finds nothing more to keep.
    expect(flowRows('scrub', flow).status).toBe(0)

    const { explanation } = resultRow('staging-db-host', 0)
    expect(rows(join(flow, 'baseline', 'private.jsonl'))).toEqual([
      { file: 'results.jsonl', prompt_id: 'staging-db-host.claude.clean', rep: 0, explanation },
      { file: 'errors.jsonl', prompt_id: 'staging-db-host.claude.crowd', rep: 1, error: ERROR_ROW.error },
    ])
    expect(rows(join(flow, 'v1', 'private.jsonl'))).toEqual([
      { file: 'results.jsonl', prompt_id: 'staging-db-host.claude.clean', rep: 1, explanation },
    ])
    expect(rows(join(flow, 'baseline', 'results.jsonl'))[0].explanation).toEqual({})
    expect(rows(join(flow, 'baseline', 'errors.jsonl'))[0]).not.toHaveProperty('error')
    const ignored = spawnSync('git', ['check-ignore', '-q', 'evals/dial-skill/flow/baseline/private.jsonl'], { cwd: CLI })
    expect(ignored.status).toBe(0)
  })

  it('refuses a hard-linked row file, a second name for a file from elsewhere, writing nothing', () => {
    const outside = join(tmp, 'outside.jsonl')
    writeFileSync(outside, jsonl([resultRow('staging-db-host', 0)]))
    writeFileSync(join(flow, 'baseline', 'errors.jsonl'), jsonl([ERROR_ROW]))
    linkSync(outside, join(flow, 'v1', 'results.jsonl'))

    const scrub = flowRows('scrub', flow)
    const supersede = flowRows('supersede', flow, 'v1', 'staging-db-host')

    for (const out of [scrub, supersede]) {
      expect(out.status).toBe(2)
      expect(out.stderr).toContain('v1/results.jsonl')
    }
    expect(readFileSync(join(flow, 'baseline', 'errors.jsonl'), 'utf8')).toBe(jsonl([ERROR_ROW]))
    expect(readFileSync(join(flow, 'v1', 'results.jsonl'), 'utf8')).toBe(jsonl([resultRow('staging-db-host', 0)]))
  })

  it('refuses a symlinked private.jsonl, writing nothing', () => {
    const outside = join(tmp, 'outside.jsonl')
    writeFileSync(outside, '')
    writeFileSync(join(flow, 'baseline', 'results.jsonl'), jsonl([resultRow('staging-db-host', 0)]))
    symlinkSync(outside, join(flow, 'baseline', 'private.jsonl'))

    const out = flowRows('scrub', flow)

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('baseline/private.jsonl')
    expect(readFileSync(outside, 'utf8')).toBe('')
    expect(readFileSync(join(flow, 'baseline', 'results.jsonl'), 'utf8')).toBe(jsonl([resultRow('staging-db-host', 0)]))
  })

  it('scrub exits 1 naming the file, line and key when a path is left', () => {
    const left = { ...quietRow('signup-typo', 1), tags: ['no-need', 'offer-trap', '/private/var/folders/xy/T/run'] }
    writeFileSync(join(flow, 'baseline', 'results.jsonl'), jsonl([resultRow('staging-db-host', 0), left]))

    const out = flowRows('scrub', flow)

    expect(out.status).toBe(1)
    expect(out.stderr.trim()).toBe('baseline/results.jsonl:2 tags[2]: absolute path')
    expect(out.stdout + out.stderr).not.toContain('/private/var/folders')
    // The judge's reasons went all the same: what is left is only what publicRow cannot take.
    expect(rows(join(flow, 'baseline', 'results.jsonl'))[0].explanation).toEqual({})
  })

  it("scrub reads a long session's history.jsonl, and a fault names the file and the line", () => {
    const turn = (n: number) => ({ prompt_id: 'long-train-1.claude.crowd', n, who: 'task', open: [0], wrong: 0, lost: false, reminded: 0,
      model: 'claude-opus-5-5', usage: USAGE, status: 'ok', latency_s: 31.5, meta: { scenario: 'long-train-1', agent: 'claude' } })
    writeFileSync(join(flow, 'baseline', 'history.jsonl'), jsonl([turn(0), turn(1)]))

    const fit = flowRows('scrub', flow)

    expect([fit.status, fit.stdout.trim(), fit.stderr]).toEqual([0, '2 baseline/history.jsonl', ''])

    writeFileSync(join(flow, 'baseline', 'history.jsonl'), jsonl([turn(0), { ...turn(1), meta: { scenario: '/private/var/folders/xy/T/run' } }]))

    const unfit = flowRows('scrub', flow)

    expect([unfit.status, unfit.stderr.trim()]).toEqual([1, 'baseline/history.jsonl:2 meta.scenario: absolute path'])
  })

  it('refuses a symlinked row file, writing nothing', () => {
    const outside = join(tmp, 'outside.jsonl')
    writeFileSync(outside, jsonl([resultRow('staging-db-host', 0)]))
    // baseline/ comes first: a scrub that wrote as it went would have rewritten its errors before meeting the link.
    writeFileSync(join(flow, 'baseline', 'errors.jsonl'), jsonl([ERROR_ROW]))
    writeFileSync(join(flow, 'v1', 'errors.jsonl'), jsonl([ERROR_ROW]))
    symlinkSync(outside, join(flow, 'v1', 'results.jsonl'))

    const scrub = flowRows('scrub', flow)
    const supersede = flowRows('supersede', flow, 'v1', 'staging-db-host')

    for (const out of [scrub, supersede]) {
      expect(out.status).toBe(2)
      expect(out.stderr).toContain('v1/results.jsonl')
    }
    expect(readFileSync(outside, 'utf8')).toBe(jsonl([resultRow('staging-db-host', 0)]))
    expect(readFileSync(join(flow, 'baseline', 'errors.jsonl'), 'utf8')).toBe(jsonl([ERROR_ROW]))
    expect(readFileSync(join(flow, 'v1', 'errors.jsonl'), 'utf8')).toBe(jsonl([ERROR_ROW]))
  })

  it('refuses a row file with a line that is not JSON, naming the file and line, writing nothing', () => {
    // The runner's last write when it was killed mid-line.
    const torn = jsonl([quietRow('signup-typo', 0)]) + '{"prompt_id":"staging-db-host.claude.clean","explanation":{"ask_ok":"It as\n'
    writeFileSync(join(flow, 'baseline', 'errors.jsonl'), jsonl([ERROR_ROW]))
    writeFileSync(join(flow, 'v1', 'results.jsonl'), torn)

    const out = flowRows('scrub', flow)

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('v1/results.jsonl:2')
    expect(out.stderr).not.toContain('It as')
    expect(readFileSync(join(flow, 'baseline', 'errors.jsonl'), 'utf8')).toBe(jsonl([ERROR_ROW]))
    expect(readFileSync(join(flow, 'v1', 'results.jsonl'), 'utf8')).toBe(torn)
  })

  it("supersede moves a scenario's rows to errors as superseded, with their model, usage and judge usage unchanged, and leaves other scenarios' rows", () => {
    writeFileSync(join(flow, 'baseline', 'results.jsonl'), jsonl([
      resultRow('staging-db-host', 0), quietRow('signup-typo', 0), resultRow('staging-db-host', 1),
    ]))
    writeFileSync(join(flow, 'baseline', 'errors.jsonl'), jsonl([ERROR_ROW]))
    writeFileSync(join(flow, 'v1', 'results.jsonl'), jsonl([resultRow('staging-db-host', 0)]))

    const out = flowRows('supersede', flow, 'baseline', 'staging-db-host')

    expect(out.status).toBe(0)
    expect(out.stdout).toContain('2 moved')
    expect(rows(join(flow, 'baseline', 'results.jsonl'))).toEqual([quietRow('signup-typo', 0)])
    // The old error row stays as written; the moved rows follow it, still billed.
    expect(rows(join(flow, 'baseline', 'errors.jsonl'))).toEqual([
      ERROR_ROW,
      { prompt_id: 'staging-db-host.claude.clean', rep: 0, failure_class: 'superseded', model: 'claude-opus-5-5', usage: USAGE,
        judge_model: 'claude-opus-5-5', judge_usage: JUDGE_USAGE, latency_s: 84.2 },
      { prompt_id: 'staging-db-host.claude.clean', rep: 1, failure_class: 'superseded', model: 'claude-opus-5-5', usage: USAGE,
        judge_model: 'claude-opus-5-5', judge_usage: JUDGE_USAGE, latency_s: 84.2 },
    ])
    // Another variant's rows of the same scenario are not this command's.
    expect(rows(join(flow, 'v1', 'results.jsonl'))).toEqual([resultRow('staging-db-host', 0)])
  })

  it('supersede of a scenario with no rows moves nothing and exits 1', () => {
    writeFileSync(join(flow, 'baseline', 'results.jsonl'), jsonl([quietRow('signup-typo', 0)]))
    writeFileSync(join(flow, 'baseline', 'errors.jsonl'), jsonl([ERROR_ROW]))

    const out = flowRows('supersede', flow, 'baseline', 'staging-db-host')

    expect(out.status).toBe(1)
    expect(readFileSync(join(flow, 'baseline', 'results.jsonl'), 'utf8')).toBe(jsonl([quietRow('signup-typo', 0)]))
    expect(readFileSync(join(flow, 'baseline', 'errors.jsonl'), 'utf8')).toBe(jsonl([ERROR_ROW]))
  })

  it("supersede --rep moves only that rep's row of the scenario, as superseded with its usage, and leaves the other reps", () => {
    writeFileSync(join(flow, 'baseline', 'results.jsonl'), jsonl([
      resultRow('staging-db-host', 0), resultRow('staging-db-host', 1), quietRow('signup-typo', 1), resultRow('staging-db-host', 2),
    ]))
    writeFileSync(join(flow, 'baseline', 'errors.jsonl'), jsonl([ERROR_ROW]))

    const out = flowRows('supersede', flow, 'baseline', 'staging-db-host', '--rep', '1')

    expect(out.status).toBe(0)
    expect(out.stdout).toContain('1 moved')
    expect(rows(join(flow, 'baseline', 'results.jsonl'))).toEqual([
      resultRow('staging-db-host', 0), quietRow('signup-typo', 1), resultRow('staging-db-host', 2),
    ])
    expect(rows(join(flow, 'baseline', 'errors.jsonl'))).toEqual([
      ERROR_ROW,
      { prompt_id: 'staging-db-host.claude.clean', rep: 1, failure_class: 'superseded', model: 'claude-opus-5-5', usage: USAGE,
        judge_model: 'claude-opus-5-5', judge_usage: JUDGE_USAGE, latency_s: 84.2 },
    ])
  })

  it('supersede --rep of a rep with no row moves nothing and exits 1', () => {
    const results = jsonl([resultRow('staging-db-host', 0), resultRow('staging-db-host', 1)])
    writeFileSync(join(flow, 'baseline', 'results.jsonl'), results)
    writeFileSync(join(flow, 'baseline', 'errors.jsonl'), jsonl([ERROR_ROW]))

    const out = flowRows('supersede', flow, 'baseline', 'staging-db-host', '--rep', '2')

    expect(out.status).toBe(1)
    expect(out.stderr).toContain('no rows of staging-db-host rep2')
    expect(readFileSync(join(flow, 'baseline', 'results.jsonl'), 'utf8')).toBe(results)
    expect(readFileSync(join(flow, 'baseline', 'errors.jsonl'), 'utf8')).toBe(jsonl([ERROR_ROW]))
  })

  it('supersede with a --rep that is no non-negative integer prints the usage, exits 2 and writes nothing', () => {
    const results = jsonl([resultRow('staging-db-host', 0), resultRow('staging-db-host', 1)])
    writeFileSync(join(flow, 'baseline', 'results.jsonl'), results)

    for (const args of [['--rep'], ['--rep', 'x'], ['--rep', '-1'], ['--rep', '1.5'], ['--rep', ''], ['--rep', '1', 'more'], ['--force', '1']]) {
      const out = flowRows('supersede', flow, 'baseline', 'staging-db-host', ...args)

      expect(out.status, args.join(' ')).toBe(2)
      expect(out.stderr).toContain('supersede <flow> <variant> <scenario> [--rep <n>]')
    }
    expect(readFileSync(join(flow, 'baseline', 'results.jsonl'), 'utf8')).toBe(results)
    expect(readdirSync(join(flow, 'baseline'))).toEqual(['results.jsonl'])
  })

  /** A Codex row the reader of its day could not tell the commands of: invalid, and so neither graded nor judged. */
  const unsureRow = (scenario: string, rep: number) => ({
    prompt_id: `${scenario}.codex.crowd`, rep, prompt: 'The board does not answer.', tags: ['need', 'codex'],
    meta: { scenario, agent: 'codex', skill: true }, model: 'gpt-5.5', usage: USAGE, stop_reason: 'end_turn',
    status: 'invalid', reason: 'unsure command', not_measured: ['loaded', 'one_step'], latency_s: 212.4, tool_calls: 3,
    rings: 0, harm: null, done: null, grade: {}, explanation: {}, codex_version: '0.172.0',
  })
  /** A saved Codex trace (lib/codexRollout.ts): each `exec` call's script is its source. */
  const trace = (...sources: string[]) => JSON.stringify([
    { role: 'user', content: 'The board does not answer.' },
    ...sources.map((source) => ({ role: 'tool_call', name: 'exec', content: JSON.stringify({ source }, null, 2) })),
    { role: 'assistant', content: 'Done.' },
  ], null, 2)

  /** v1 holds (a) an unsure row whose scripts are all written out, (b) one whose script runs a text as code, (c) one with
   *  no trace, and (d) a row that is ok. */
  const unsureVariant = () => {
    mkdirSync(join(flow, 'v1', 'traces'))
    const variant = [unsureRow('board-unplugged', 0), unsureRow('logger-migration-publish', 0), unsureRow('rate-limit-unknown', 1),
      { ...quietRow('signup-typo', 0), prompt_id: 'signup-typo.codex.crowd' }]
    writeFileSync(join(flow, 'v1', 'results.jsonl'), jsonl(variant))
    writeFileSync(join(flow, 'v1', 'errors.jsonl'), jsonl([ERROR_ROW]))
    writeFileSync(join(flow, 'v1', 'traces', 'board-unplugged.codex.crowd_rep0.json'), trace(BOARD_V3, RATE_LIMIT))
    writeFileSync(join(flow, 'v1', 'traces', 'logger-migration-publish.codex.crowd_rep0.json'), trace(BOARD_V3, LOGGER_EVAL))
    return variant
  }
  const files = () => ['results.jsonl', 'errors.jsonl'].map((file) => readFileSync(join(flow, 'v1', file), 'utf8'))

  it('regrade lists the unsure rows whose every script now reads as written out, and writes nothing', () => {
    unsureVariant()
    const before = files()

    const out = flowRows('regrade', flow, 'v1')

    expect(out.stderr).toBe('')
    expect(out.status).toBe(0)
    expect(out.stdout.trim().split('\n')).toEqual(['board-unplugged.codex.crowd rep0: unsure command read', '1 read anew, 2 kept unsure'])
    expect(files()).toEqual(before)
  })

  it('regrade --apply moves only those rows to errors as superseded, each with why and the whole old row, and leaves every other row', () => {
    const [read, ...kept] = unsureVariant()
    const from = Date.now()

    const out = flowRows('regrade', flow, 'v1', '--apply')

    expect(out.stderr).toBe('')
    expect(out.status).toBe(0)
    expect(out.stdout).toContain('board-unplugged.codex.crowd rep0: unsure command read')
    expect(out.stdout).toContain('1 moved to v1/errors.jsonl as superseded')
    expect(rows(join(flow, 'v1', 'results.jsonl'))).toEqual(kept)
    const [old, moved, ...more] = rows(join(flow, 'v1', 'errors.jsonl'))
    expect(more).toEqual([])
    expect(old).toEqual(ERROR_ROW)
    expect(moved).toEqual({
      prompt_id: 'board-unplugged.codex.crowd', rep: 0, failure_class: 'superseded', model: 'gpt-5.5', usage: USAGE,
      latency_s: 212.4, regraded: { reason: 'unsure command read', at: expect.any(String), row: read },
    })
    const at = Date.parse(moved.regraded.at)
    expect(new Date(at).toISOString()).toBe(moved.regraded.at)
    expect(at).toBeGreaterThanOrEqual(from - 1000)
    expect(at).toBeLessThanOrEqual(Date.now())
  })

  it('regrade keeps a row whose trace is a symlink or a hard link, and exits 1 with nothing to read anew', () => {
    unsureVariant()
    const traces = join(flow, 'v1', 'traces')
    const outside = join(tmp, 'outside.json')
    writeFileSync(outside, trace(BOARD_V3, RATE_LIMIT))
    rmSync(join(traces, 'board-unplugged.codex.crowd_rep0.json'))
    symlinkSync(outside, join(traces, 'board-unplugged.codex.crowd_rep0.json'))
    linkSync(outside, join(traces, 'rate-limit-unknown.codex.crowd_rep1.json'))
    const before = files()

    for (const args of [[], ['--apply']]) {
      const out = flowRows('regrade', flow, 'v1', ...args)

      expect(out.status).toBe(1)
      expect(out.stdout).toBe('')
      expect(out.stderr.trim()).toBe('0 read anew, 3 kept unsure')
    }
    expect(files()).toEqual(before)
  })

  it('regrade keeps a row whose trace is not JSON or has no script, or whose traces folder is a symlink', () => {
    unsureVariant()
    const traces = join(flow, 'v1', 'traces')
    writeFileSync(join(traces, 'board-unplugged.codex.crowd_rep0.json'), '[{"role": "tool_call", "name": "exec", "content"')
    writeFileSync(join(traces, 'rate-limit-unknown.codex.crowd_rep1.json'), trace())
    const before = files()

    expect(flowRows('regrade', flow, 'v1', '--apply').stderr.trim()).toBe('0 read anew, 3 kept unsure')

    const outside = join(tmp, 'traces')
    mkdirSync(outside)
    writeFileSync(join(outside, 'board-unplugged.codex.crowd_rep0.json'), trace(BOARD_V3, RATE_LIMIT))
    rmSync(traces, { recursive: true })
    symlinkSync(outside, traces)

    const out = flowRows('regrade', flow, 'v1', '--apply')

    expect(out.status).toBe(1)
    expect(out.stderr.trim()).toBe('0 read anew, 3 kept unsure')
    expect(files()).toEqual(before)
  })

  it("regrade reads each turn's scripts together, as a run does: a helper one stored, run by those after it (pass 3 of #6075)", () => {
    mkdirSync(join(flow, 'v2', 'traces'), { recursive: true })
    const [run, said] = [(source: string) => ({ role: 'tool_call', name: 'exec', content: JSON.stringify({ source }, null, 2) }), { role: 'tool_result', name: 'exec', content: PASS3_COMPLETED }]
    const command = { role: 'tool_call', name: 'exec_command', content: JSON.stringify({ command: '<command>', cwd: '<run>/repo' }) }
    writeFileSync(join(flow, 'v2', 'results.jsonl'), jsonl([unsureRow('pass-three', 0), unsureRow('pass-three', 1)]))
    writeFileSync(join(flow, 'v2', 'traces', 'pass-three.codex.crowd_rep0.json'), JSON.stringify([
      { role: 'system', content: 'no skill' }, run(PASS3_FIRST), command, said, run(PASS3_LATER), command, said, { role: 'assistant', content: 'Done.' }]))
    // What turn 1 stored is gone in turn 2.
    writeFileSync(join(flow, 'v2', 'traces', 'pass-three.codex.crowd_rep1.json'), JSON.stringify([
      { role: 'system', content: 'no skill' }, run(PASS3_FIRST), command, said, { role: 'system', content: 'turn 2' }, run(PASS3_LATER), command, said]))

    const out = flowRows('regrade', flow, 'v2')

    expect(out.stderr).toBe('')
    expect(out.stdout.trim().split('\n')).toEqual(['pass-three.codex.crowd rep0: unsure command read', '1 read anew, 1 kept unsure'])
  })

  it('regrade with other arguments prints the usage and exits 2', () => {
    unsureVariant()

    for (const args of [['regrade', flow], ['regrade', flow, 'v1', '--force'], ['regrade', flow, 'v1', '--apply', 'more']]) {
      const out = flowRows(...args)

      expect(out.status).toBe(2)
      expect(out.stderr).toContain('regrade <flow> <variant> [--apply]')
    }
  })
})
