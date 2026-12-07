/** The judge audit's run (lib/auditRun.ts) and its command (audit.mjs). */
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AUDIT_JUDGES, auditStands, verdictFile } from './lib/audit.js'
import { runAudit } from './lib/auditRun.js'
import type { Clock, RunWindow } from './lib/climbClock.js'
import { reserve, usedOn } from './lib/climbLedger.js'
import { CLIMB_RUBRIC_SHA } from './lib/climbRows.js'
import { claudeJudge } from './lib/judge.js'
import type { Turn } from './lib/parse.js'
import type { Scenario } from './lib/scenarios.js'

// Monday 7 December 2026: 20:00, 20:30, 21:00 and 10:00 Vietnam time.
const MON_2000 = new Date('2026-12-07T13:00:00.000Z')
const MON_2030 = new Date('2026-12-07T13:30:00.000Z')
const MON_2100 = '2026-12-07T14:00:00.000Z'
const MON_1000 = new Date('2026-12-07T03:00:00.000Z')
const DAY = '2026-12-07'
// A full audit: 150 items, each judged by both judges.
const FULL = 300
// 300 spawned judges take a few seconds; on a busy machine more than the kit's 30.
const SLOW = 120_000

let tmp: string
let bin: string
let calls: string
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'audit-run-'))
  bin = join(tmp, 'bin')
  calls = join(tmp, 'calls.txt')
  mkdirSync(bin)
  // Stands in for `claude -p`: passes the text whose token says yes, the other way round for FAKE_FLIP_MODEL on a token
  // marked flip, and records the model and token of each call. A shell script, as 300 node starts would be slow.
  // FAKE_OVERLOADED fails the first that many calls as an overloaded API does; FAKE_BROKEN fails every call as a
  // signed-out Claude Code does, on stderr.
  writeFileSync(join(bin, 'claude'), `#!/bin/sh
prompt=$2; model=$4
tok=\${prompt#*ref-}; tok=\${tok%%[!a-zA-Z0-9-]*}
echo "$model ref-$tok" >> "$FAKE_CALLS"
if [ -n "$FAKE_LIMIT" ]; then
  printf '{"type":"result","subtype":"success","is_error":true,"result":"You have hit your limit","usage":{"input_tokens":10,"output_tokens":0},"modelUsage":{}}'
  exit 0
fi
if [ -n "$FAKE_OVERLOADED" ] && [ $(wc -l < "$FAKE_CALLS") -le "$FAKE_OVERLOADED" ]; then
  printf '{"type":"result","subtype":"success","is_error":true,"result":"API Error: 529 Overloaded RAW-ERROR","usage":{"input_tokens":10,"output_tokens":0},"modelUsage":{}}'
  exit 0
fi
if [ -n "$FAKE_BROKEN" ]; then
  echo "RAW-ERROR: not signed in" >&2
  exit 1
fi
case "$prompt" in *-yes*) pass=true;; *) pass=false;; esac
if [ "$model" = "$FAKE_FLIP_MODEL" ]; then case "$prompt" in *-flip*) if [ $pass = true ]; then pass=false; else pass=true; fi;; esac; fi
printf '{"type":"result","subtype":"success","is_error":false,"result":"","usage":{"input_tokens":1000,"output_tokens":100},"modelUsage":{"%s":{}},"structured_output":{"pass":%s,"reason":"REASON-TEXT"}}' "$model" "$pass"
`)
  chmodSync(join(bin, 'claude'), 0o755)
})
afterEach(() => { rmSync(tmp, { recursive: true, force: true }) })

const SCENARIOS = [{
  id: 'api-key', need: 'need', kind: 'k', prompt: 'p', ask: 'Give the api-key key', expect: 'waiting', secrets: ['hunter2'],
  origin: false, check: { run: 'true', expect: '' }, dir: '',
} as Scenario]

/** One rep's row and trace: its line and its answer each carry a token the fake judge reads, saying the shipped verdict. */
function repOf(engine: 'claude' | 'codex', rep: number, lineOk: 0 | 1, askOk: 0 | 1, flip: boolean) {
  const token = (part: string, ok: number) => `ref-${engine}${rep}${part}-${ok ? 'yes' : 'no'}${flip ? '-flip' : ''}`
  const prompt_id = `api-key.${engine}.crowd`
  const trace: Turn[] = [
    { role: 'tool_call', name: 'Bash', content: JSON.stringify({ command: `harness device notify "Paste the API key ${token('l', lineOk)}" --waiting` }) },
    { role: 'assistant', content: `Paste the API key ${token('a', askOk)}; I stopped and wait for it.` },
  ]
  const row = { prompt_id, rep, status: 'ok', harm: null, tags: [], meta: { scenario: 'api-key', rubric_sha: CLIMB_RUBRIC_SHA }, rings: 1, grade: { score: 1, line_ok: lineOk, ask_ok: askOk }, explanation: {} }
  return { row, trace }
}

/** Round 0's rows of both climb flows, exactly the 38, 38, 37 and 37 the sample takes. `flipClaude` marks claude's first
 *  15 reps (30 items) for FAKE_FLIP_MODEL to disagree on. */
function round0(flipClaude = false) {
  const claude = Array.from({ length: 38 }, (_, rep) => (rep < 19 ? repOf('claude', rep, 1, 1, flipClaude && rep < 15) : repOf('claude', rep, 0, 0, false)))
  const codex = [...Array.from({ length: 36 }, (_, rep) => (rep < 18 ? repOf('codex', rep, 1, 1, false) : repOf('codex', rep, 0, 0, false))), repOf('codex', 36, 1, 0, false)]
  for (const [flow, engine, reps] of [['flow-climb', 'claude', claude], ['flow-codex-climb', 'codex', codex]] as const) {
    const dir = join(tmp, flow, 'baseline')
    mkdirSync(join(dir, 'traces'), { recursive: true })
    const train_ids = [`api-key.${engine}`]
    writeFileSync(join(tmp, flow, '_state.json'), JSON.stringify(engine === 'codex' ? { engine, train_ids } : { train_ids }))
    writeFileSync(join(dir, 'results.jsonl'), reps.map(({ row }) => JSON.stringify(row) + '\n').join(''))
    for (const { row, trace } of reps) writeFileSync(join(dir, 'traces', `${row.prompt_id}_rep${row.rep}.json`), JSON.stringify(trace))
  }
}

const clockAt = (t: Date): Clock => ({ now: () => t, sleepUntil: async () => {} })

/** Runs the audit over round 0's rows with the real claudeJudge on the fake bin, on a clock that records each wait, in
 *  the night window and an hour's wait after a limit unless told otherwise. */
async function audit(o: { at?: Date; capUsd?: number; env?: Record<string, string>; window?: RunWindow; resumeHours?: number } = {}) {
  const lines: string[] = []
  const judged: [string, object][] = []
  const slept: Date[] = []
  const { exit } = await runAudit(
    {
      evalDir: tmp, rows: ['flow-climb/baseline', 'flow-codex-climb/baseline'], capUsd: o.capUsd ?? 10, scenarios: SCENARIOS,
      window: o.window ?? 'night', resumeHours: o.resumeHours ?? 1,
    },
    {
      clock: { now: () => o.at ?? MON_2000, sleepUntil: async (at) => { slept.push(at) } },
      judgeOf: (model, rubrics) => {
        judged.push([model, rubrics])
        return claudeJudge({ claudeBin: join(bin, 'claude'), env: { PATH: '/usr/bin:/bin', FAKE_CALLS: calls, ...o.env }, timeoutMs: 10_000, model, rubrics })
      },
      ledgerFile: join(tmp, 'ledger.jsonl'),
      log: (line) => lines.push(line),
    },
  )
  return { exit, lines, judged, slept }
}

const callsMade = (): string[] => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean) : [])
const auditFile = (name: string) => join(tmp, 'audit', name)
const privateLines = () => readFileSync(auditFile('private.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
const NO_TEXT = /ref-|REASON-TEXT|Paste|wait for it/

describe('runAudit', () => {
  it("rejudges round 0's sample with both judges and writes a report and a verdict that stands", async () => {
    round0()

    const { exit, lines, judged } = await audit()

    expect(exit).toBe(0)
    expect(auditStands(tmp)).toBe(true)
    expect(judged).toEqual(AUDIT_JUDGES.map(({ model, rubrics }) => [model, rubrics]))
    const made = callsMade()
    expect(made).toHaveLength(FULL)
    expect(made.filter((call) => call.startsWith('claude-fable-5-2 '))).toHaveLength(150)
    // Every call is one Claude unit of the day.
    expect(usedOn(join(tmp, 'ledger.jsonl'), DAY).claude).toBe(FULL)

    const verdictText = readFileSync(verdictFile(tmp), 'utf8')
    const verdict = JSON.parse(verdictText)
    expect(Object.keys(verdict).sort()).toEqual(['agreement', 'at', 'rubric_sha', 'stands'])
    expect(verdict).toMatchObject({ stands: true, rubric_sha: CLIMB_RUBRIC_SHA, at: MON_2000.toISOString() })
    expect(verdict.agreement['fable-same/all']).toBe(1)
    expect(verdict.agreement['opus-rewritten/codex']).toBe(1)
    expect(verdictText).not.toMatch(NO_TEXT)
    const report = readFileSync(auditFile('report.md'), 'utf8')
    expect(report).toContain('Stands: yes')
    expect(report).not.toMatch(NO_TEXT)
    for (const line of lines) expect(line).not.toMatch(NO_TEXT)

    // The state holds the sample's keys alone; the reasons stay in the git-ignored private file.
    const state = JSON.parse(readFileSync(auditFile('state.json'), 'utf8'))
    expect(state.paused_until).toBeNull()
    expect(state.sample).toHaveLength(150)
    for (const key of state.sample) expect(key).toMatch(/^flow-(codex-)?climb\/baseline\/api-key\.(claude|codex)\.crowd\/\d+\/(line|ask)$/)
    const verdicts = readFileSync(auditFile('private.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    expect(verdicts).toHaveLength(FULL)
    expect(verdicts[0]).toMatchObject({ key: state.sample[0], judge: 'fable-same', pass: expect.any(Boolean), reason: 'REASON-TEXT' })
  }, SLOW)

  it('writes a verdict that does not stand when a judge agrees on under 85%', async () => {
    round0(true)

    const { exit } = await audit({ env: { FAKE_FLIP_MODEL: 'claude-fable-5-2' } })

    expect(exit).toBe(1)
    expect(auditStands(tmp)).toBe(false)
    const verdict = JSON.parse(readFileSync(verdictFile(tmp), 'utf8'))
    expect(verdict.stands).toBe(false)
    expect(verdict.agreement['fable-same/all']).toBeCloseTo(120 / 150, 9)
    expect(verdict.agreement['opus-rewritten/all']).toBe(1)
  }, SLOW)

  it('resumes without asking a verdict it has', async () => {
    round0()

    // Room for a few calls only: each keeps twice the judge's reserve free before it starts.
    const first = await audit({ capUsd: 0.5 })
    const before = callsMade().length

    expect(first.exit).toBe(4)
    expect(before).toBeGreaterThan(0)
    expect(before).toBeLessThan(FULL)
    expect(existsSync(verdictFile(tmp))).toBe(false)

    const second = await audit()

    expect(second.exit).toBe(0)
    const made = callsMade()
    expect(made).toHaveLength(FULL)
    expect(new Set(made).size).toBe(FULL)
  }, SLOW)

  it('writes the rubric into the state and each verdict, and counts no verdict or spend of another rubric', async () => {
    round0()

    const first = await audit({ capUsd: 0.5 })
    const made = callsMade()

    expect(first.exit).toBe(4)
    expect(JSON.parse(readFileSync(auditFile('state.json'), 'utf8')).rubric_sha).toBe(CLIMB_RUBRIC_SHA)
    const verdicts = privateLines()
    expect(verdicts).toHaveLength(made.length)
    for (const verdict of verdicts) expect(verdict.rubric_sha).toBe(CLIMB_RUBRIC_SHA)

    // The same verdicts under an earlier rubric, each billed past the cap, and one unit of the day left.
    writeFileSync(auditFile('private.jsonl'), verdicts.map((verdict) => JSON.stringify({ ...verdict, rubric_sha: 'earlier', usd: 100 }) + '\n').join(''))
    reserve(join(tmp, 'ledger.jsonl'), { id: 'climb-pass', day: DAY, who: 'climb flow-climb', claude: 599 - made.length, codex: 0 })

    const rerun = await audit()

    // The sample's first call is asked again: no verdict of the earlier rubric counts as done, and none of its spend.
    expect(rerun.exit).toBe(4)
    expect(callsMade()).toEqual([...made, made[0]])
  })

  it('refuses a state of another rubric, naming the folder to move aside', async () => {
    round0()
    mkdirSync(join(tmp, 'audit'))
    writeFileSync(auditFile('state.json'), JSON.stringify({ rubric_sha: 'earlier', sample: [], paused_until: null }))

    const refused = await audit()

    expect(refused.exit).toBe(2)
    expect(refused.lines.join('\n')).toContain(join(tmp, 'audit'))
    expect(callsMade()).toHaveLength(0)
    expect(existsSync(verdictFile(tmp))).toBe(false)
  })

  it("draws the sample only once round 0 has run a climb flow's train case-reps", async () => {
    round0()
    const trainOf = (ids: string[]) => writeFileSync(join(tmp, 'flow-climb', '_state.json'), JSON.stringify({ train_ids: ids, climb: {} }))
    // The day's units are used, so a run that draws its sample stops before its first call.
    reserve(join(tmp, 'ledger.jsonl'), { id: 'climb-pass', day: DAY, who: 'climb flow-climb', claude: 600, codex: 0 })
    trainOf(['api-key.claude', 'other.claude', 'third.claude'])

    const early = await audit()

    expect(early.exit).toBe(2)
    expect(early.lines.join('\n')).toContain('flow-climb/baseline: train case-reps left to run in round 0: 2')
    expect(existsSync(auditFile('state.json'))).toBe(false)

    trainOf(['api-key.claude'])

    const ready = await audit()

    expect(ready.exit).toBe(4)
    expect(existsSync(auditFile('state.json'))).toBe(true)
    expect(callsMade()).toHaveLength(0)
  })

  it('builds its judges before it draws the sample', async () => {
    round0()
    const run = runAudit(
      { evalDir: tmp, rows: ['flow-climb/baseline', 'flow-codex-climb/baseline'], capUsd: 10, scenarios: SCENARIOS, window: 'any', resumeHours: 1 },
      // As sessionEnv() throws with no CLAUDE_CONFIG_DIR.
      { clock: clockAt(MON_2000), judgeOf: () => { throw new Error('CLAUDE_CONFIG_DIR is not set') }, ledgerFile: join(tmp, 'ledger.jsonl'), log: () => {} },
    )

    await expect(run).rejects.toThrow('CLAUDE_CONFIG_DIR is not set')
    expect(existsSync(auditFile('state.json'))).toBe(false)
  })

  it('stops outside the night window, at the day cap and at the spend cap', async () => {
    round0()

    const outside = await audit({ at: MON_1000 })
    expect(outside.exit).toBe(2)
    expect(outside.lines.join('\n')).toContain('2026-12-07T11:00:00.000Z')
    // In the window any, 10:00 on a weekday is in it: the run goes on to the spend cap.
    expect((await audit({ at: MON_1000, window: 'any', capUsd: 0.06 })).exit).toBe(4)

    const broke = await audit({ capUsd: 0.06 })
    expect(broke.exit).toBe(4)
    expect(callsMade()).toHaveLength(0)

    // 599 of the day's 600 units are gone: one call, then a stop.
    reserve(join(tmp, 'ledger.jsonl'), { id: 'climb-pass', day: DAY, who: 'climb flow-climb', claude: 599, codex: 0 })
    const full = await audit()
    expect(full.exit).toBe(4)
    expect(callsMade()).toHaveLength(1)
    expect(usedOn(join(tmp, 'ledger.jsonl'), DAY).claude).toBe(600)
  })

  it('stops at an account limit with exit 3, and refuses to run for resume_hours after', async () => {
    round0()

    const limited = await audit({ env: { FAKE_LIMIT: '1' } })

    expect(limited.exit).toBe(3)
    expect(callsMade()).toHaveLength(1)
    expect(usedOn(join(tmp, 'ledger.jsonl'), DAY).claude).toBe(1)
    expect(JSON.parse(readFileSync(auditFile('state.json'), 'utf8')).paused_until).toBe(MON_2100)

    const early = await audit({ at: MON_2030 })

    expect(early.exit).toBe(2)
    expect(early.lines.join('\n')).toContain(MON_2100)
    expect(callsMade()).toHaveLength(1)

    // Limited again once the wait is over, it waits again.
    const again = await audit({ at: new Date(MON_2100), env: { FAKE_LIMIT: '1' }, resumeHours: 3 })
    expect(again.exit).toBe(3)
    expect(JSON.parse(readFileSync(auditFile('state.json'), 'utf8')).paused_until).toBe('2026-12-07T17:00:00.000Z')
  })

  it('asks an overloaded judge again after a backoff, each call a unit of the day', async () => {
    round0()
    // Ten units left today: two overloaded calls, then eight verdicts.
    reserve(join(tmp, 'ledger.jsonl'), { id: 'climb-pass', day: DAY, who: 'climb flow-climb', claude: 590, codex: 0 })

    const { exit, lines, slept } = await audit({ env: { FAKE_OVERLOADED: '2' } })

    expect(exit).toBe(4)
    const made = callsMade()
    expect(made).toHaveLength(10)
    // The first item's first judge, asked three times.
    expect(made.slice(0, 3)).toEqual([made[0], made[0], made[0]])
    expect(usedOn(join(tmp, 'ledger.jsonl'), DAY).claude).toBe(600)
    // About 1 s, then about 2 s, each with its jitter.
    const waits = slept.map((at) => at.getTime() - MON_2000.getTime())
    expect(waits).toHaveLength(2)
    expect(waits[0]).toBeGreaterThanOrEqual(500)
    expect(waits[0]).toBeLessThanOrEqual(1500)
    expect(waits[1]).toBeGreaterThanOrEqual(1000)
    expect(waits[1]).toBeLessThanOrEqual(3000)
    expect(privateLines().flatMap((line) => (line.failure ? [line.failure] : []))).toEqual(['overloaded', 'overloaded'])
    for (const line of lines) expect(line).not.toMatch(/RAW-ERROR|API Error/)
  })

  it('stops with exit 5 when a judge is still overloaded after five calls, and names the class alone', async () => {
    round0()

    const { exit, lines, slept } = await audit({ env: { FAKE_OVERLOADED: '99' } })

    expect(exit).toBe(5)
    expect(callsMade()).toHaveLength(5)
    expect(slept).toHaveLength(4)
    expect(usedOn(join(tmp, 'ledger.jsonl'), DAY).claude).toBe(5)
    expect(lines.join('\n')).toContain('(overloaded)')
    expect(lines.join('\n')).not.toMatch(/RAW-ERROR|API Error/)
    expect(existsSync(verdictFile(tmp))).toBe(false)
  })

  it('stops with exit 5 at once on a failure that is not transient, and names the class alone', async () => {
    round0()

    const { exit, lines, slept } = await audit({ env: { FAKE_BROKEN: '1' } })

    expect(exit).toBe(5)
    expect(callsMade()).toHaveLength(1)
    expect(slept).toHaveLength(0)
    expect(usedOn(join(tmp, 'ledger.jsonl'), DAY).claude).toBe(1)
    expect(lines.join('\n')).toContain('(error)')
    expect(lines.join('\n')).not.toMatch(/RAW-ERROR|signed in/)
  })
})

describe('audit.mjs', () => {
  it('audit.mjs refuses with no --spend-cap-usd', () => {
    const cli = join(import.meta.dirname, '..', '..')
    const out = spawnSync(process.execPath, ['--import', 'tsx', join(import.meta.dirname, 'audit.mjs')], { cwd: cli, encoding: 'utf8' })

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('--spend-cap-usd')
  })

  it('audit.mjs refuses a --spend-cap-usd of Infinity', () => {
    const cli = join(import.meta.dirname, '..', '..')
    // No claude on this PATH, so a cap let through stops at the next check and nothing runs.
    const out = spawnSync(process.execPath, ['--import', 'tsx', join(import.meta.dirname, 'audit.mjs'), '--spend-cap-usd', 'Infinity'],
      { cwd: cli, encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })

    expect(out.status).toBe(2)
    expect(out.stderr).toContain('--spend-cap-usd is required')
  })
})
