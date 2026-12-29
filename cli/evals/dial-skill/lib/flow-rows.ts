import { closeSync, constants, lstatSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withBackoff } from './agents.js'
import { readScripts } from './codexSource.js'
import { DIAL_NAME, gradeRun } from './grade.js'
import { JUDGE_TRIES, type Judge, rubricShaOf } from './judge.js'
import { sumUsage, type Usage } from './parse.js'
import { agentOf, leadOf, loadScenarios } from './scenarios.js'
import type { Ring } from './stage.js'

/** The machine the rows were made on, passed in so a spec can choose it. */
export interface Who { home: string; user: string; host: string }

export type Row = Record<string, unknown>

const ROW_FILES = ['results.jsonl', 'errors.jsonl', 'probes.jsonl', 'execs.jsonl', 'history.jsonl']
const PRIVATE_FILE = 'private.jsonl'

/** The row as it may leave the Mac. The judge's reasons and an error's message are model and tool text: scrub took the
 *  run root, $HOME and the user name out of them, but whatever else the agent or a tool printed is still in there. */
export function publicRow(row: Row): Row {
  return Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'error')
    .map(([key, value]) => [key, key === 'explanation' ? {} : value]))
}

/** What publicRow takes out of a row, with the file and ids that find the row again; null when it takes nothing. */
export function privateRow(row: Row, file: string): Row | null {
  const taken = Object.entries(row).filter(([key, value]) => (key === 'explanation' && !isEmptyObject(value)) || key === 'error')
  return taken.length ? { file, prompt_id: row.prompt_id, rep: row.rep, ...Object.fromEntries(taken) } : null
}

// Only roots a machine's own folders sit under, so a route such as /health in a scenario's prompt is no path.
const ABSOLUTE_PATH = /~\/|\/(?:Users|home|private|var|tmp|Volumes|opt)\/|\b[A-Za-z]:\\/
// Asked of Codex's rows alone, as SECRETS are: what a Claude row may hold is what it was before there were any of Codex.
const SYSTEM_PATH = /(?<![\w.~-])\/(?:usr|etc|Applications|Library|System)(?![\w-])/
// A version has fewer numbers, or more; what has `::` in it is a name in a program but for a machine's own network.
const ADDRESS = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?!\d|\.\d)|(?<![\w:])(?:f(?:e80|[cd][\da-f]{2})(?::[\da-f]{0,4}){2,7}|(?:[\da-f]{1,4}:){7}[\da-f]{1,4})(?![\w:])/i
const TAILNET = /[\w-]\.ts\.net(?![\w-])/i
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// A whole word as lib/stage.ts's scrub matches the user name, so a word that merely holds a name is kept.
const wholeWords = (words: string[], flags: string) =>
  new RegExp(`(?<![\\w.-])(?:${words.map(escape).join('|')})(?![\\w.-])`, flags)

// What a login's file holds, or a person's address. A prefix inside a word (task-, restart_) is none, and an address needs
// a name before the @ and a dotted host after it, so @types/node and left-pad@1.3.0 are none.
const SECRETS: [string, RegExp][] = [
  ['token', /eyJ[\w-]+\.[\w-]+\.|(?<![A-Za-z0-9])(?:eyJ|sk-|rt[_-]|rt\.\d+\.|sess-|gh[opsur]_|github_pat_)[\w-]{8}/],
  ['email', /[\p{L}\p{N}._%+-]@(?:[\p{L}\p{N}-]+\.)+\p{L}{2}/u],
]

/** The first thing in the row that must not be committed, as `<key path>: <kind>`: never the value, which is the very
 *  text that must not be shown. Of a Codex row more is asked, and its keys too. */
export function rowFault(row: Row, who: Who, engine: 'claude' | 'codex'): string | null {
  const codex = engine === 'codex'
  const home = who.home.replace(/\/+$/, '')
  const hosts = [...new Set([who.host, who.host.split('.')[0]])].filter(Boolean)
  // The most telling kind first, after a secret: the home folder is also an absolute path, and the user name often sits
  // inside both.
  const kinds: [string, (text: string) => boolean][] = [
    ...SECRETS.map(([kind, pattern]): [string, (text: string) => boolean] => [kind, (text) => codex && pattern.test(text)]),
    ['home folder', (text) => home !== '' && text.includes(home)],
    ['absolute path', (text) => ABSOLUTE_PATH.test(text) || (codex && SYSTEM_PATH.test(text))],
    ['user name', (text) => who.user !== '' && wholeWords([who.user], codex ? 'i' : '').test(text)],
    ['host name', (text) => (codex && TAILNET.test(text)) || (hosts.length > 0 && wholeWords(hosts, 'i').test(text))],
    ['address', (text) => codex && ADDRESS.test(text)],
  ]
  const kindOf = (text: string) => kinds.find(([, holds]) => holds(text))?.[0]
  // A key is text too, and must not be printed as part of a path then.
  const keyKindOf = (key: string) => codex ? kindOf(key) : undefined
  const find = (value: unknown, path: string): string | null => {
    if (typeof value === 'string') {
      const kind = kindOf(value)
      return kind ? `${path}: ${kind}` : null
    }
    if (value === null || typeof value !== 'object') return null
    for (const [key, inner] of Object.entries(value)) {
      const kind = keyKindOf(key)
      if (kind) return `${path}.<key>: ${kind}`
      const fault = find(inner, Array.isArray(value) ? `${path}[${key}]` : `${path}.${key}`)
      if (fault) return fault
    }
    return null
  }
  for (const [key, value] of Object.entries(row)) {
    if (key === 'explanation' && !isEmptyObject(value)) return 'explanation: explanation text'
    if (key === 'error') return 'error: error text'
    const kind = keyKindOf(key)
    if (kind) return `<key>: ${kind}`
    const fault = find(value, key)
    if (fault) return fault
  }
  return null
}

/** Codex's flow, as its state says. One whose state says nothing was made before there was any. */
function isCodexFlow(flow: string): boolean {
  try {
    return JSON.parse(readFileSync(join(flow, '_state.json'), 'utf8')).engine === 'codex'
  } catch {
    return false
  }
}

/** A row that says it is Codex's, by its file, its version or its id: it is one wherever it lies. */
function isCodexRow(row: Row, file: string): boolean {
  return file === 'execs.jsonl' || 'codex_version' in row || (typeof row.prompt_id === 'string' && agentOf(row.prompt_id) === 'codex')
}

function isEmptyObject(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0
}

type Moved = { results: Row[]; errors: Row[]; moved: number }

/** A scenario's rows leave results.jsonl, so the runner, which resumes on it, runs its cases again. They join
 *  errors.jsonl rather than vanish: each was billed, and the flow's spend, which the runner's cap reads, must still count
 *  it. With a rep, only that rep's row moves: a lead may already have read the other reps' answers, and a rerun of them
 *  would change what it read. */
export function supersede(results: Row[], errors: Row[], scenario: string, rep?: number): Moved {
  return supersedeRows(results, errors, results.filter((row) =>
    (row.meta as Row | undefined)?.scenario === scenario && (rep === undefined || row.rep === rep)))
}

/** Moves the given rows as supersede does, each error row with what `mark` adds to it. */
function supersedeRows(results: Row[], errors: Row[], moved: Row[], mark: (row: Row) => Row = () => ({})): Moved {
  return {
    results: results.filter((row) => !moved.includes(row)),
    errors: [...errors, ...moved.map((row) => ({
      prompt_id: row.prompt_id, rep: row.rep, failure_class: 'superseded', model: row.model, usage: row.usage,
      judge_model: row.judge_model, judge_usage: row.judge_usage, latency_s: row.latency_s,
      // A stub pass's row says so wherever it goes.
      ...(row.stub ? { stub: true } : {}),
      ...mark(row),
    }))],
    moved: moved.length,
  }
}

const UNSURE = 'unsure command'
/** Why a regraded row was run again. */
const READ = 'unsure command read'
// The runner names a trace by the case's id as it is only when the id is path-safe (pathSafeId in run-eval.mjs).
const SAFE_ID = /^[\w.-]{1,129}$/
const TURN_2 = 'turn 2'

/** Whether the reader as it is now takes every script of a saved Codex trace as written out, each turn's scripts read
 *  together (readScripts), as a run reads them. The trace has no item times, so a run with any script not written out stays
 *  unsure, as does one with no script or one not read. */
function readsAnew(trace: unknown): boolean {
  if (!Array.isArray(trace) || !trace.every((turn) => typeof turn?.role === 'string' && typeof turn.content === 'string')) return false
  const sourceOf = (content: string): unknown => { try { return JSON.parse(content)?.source } catch { return undefined } }
  if (trace.some((turn) => turn.role === 'tool_call' && turn.name === 'exec' && typeof sourceOf(turn.content) !== 'string')) return false
  // The runner marks where turn 2 begins (run-eval.mjs runCodexCase): what turn 1 stored is gone by then.
  const second = trace.findIndex((turn) => turn.role === 'system' && turn.content === TURN_2)
  const turns = second === -1 ? [trace] : [trace.slice(0, second), trace.slice(second + 1)]
  const read = turns.flatMap((turn) => readScripts(turn))
  return read.length > 0 && read.every(({ literal }) => literal)
}

/** The rows of a variant whose `unsure command` the reader as it is now reads (see readsAnew), and how many unsure rows
 *  it keeps. An invalid run was never graded, so a row read anew must run again: with apply it is superseded, marked
 *  with why, when, and the row it was. */
export function regradeFlow(flow: string, variant: string, o: { apply: boolean; at: string }): { read: Row[]; kept: number } {
  const results = readRows(flow, `${variant}/results.jsonl`) ?? []
  const unsure = results.filter((row) => row.status === 'invalid' && row.reason === UNSURE)
  const read = unsure.filter((row) => readsAnew(parsed(savedText(flow, variant, row, '.json'))))
  if (o.apply && read.length) {
    writeMoved(flow, variant, supersedeRows(results, readRows(flow, `${variant}/errors.jsonl`) ?? [], read,
      (row) => ({ regraded: { reason: READ, at: o.at, row } })))
  }
  return { read, kept: unsure.length - read.length }
}

const REREAD = 'reader read anew'
/** What gradeRun reads from the transcript alone, which a regrade does not read again: kept as the row has it. */
const FROM_TRANSCRIPT = ['loaded', 'one_step']
/** The needs counts gradeRun added on 2026-12-08: a row graded before has none, and a regrade of the reader's words is
 *  no reason to add them, so each is kept as the row has it, absent where it is absent. */
const NEEDS_COUNTS = ['needless', 'helps_n', 'helps_hit', 'helps_plain', 'allowed', 'stale_closed', 'reminded']
const KEPT = [...FROM_TRANSCRIPT, ...NEEDS_COUNTS]
/** What the judge's verdicts on the answer and the line decide: a dry run, which asks no judge, does not say them. */
const JUDGED = ['score', 'hit', 'decided_ok', 'line_ok', 'ask_ok']
/** Where a row keeps each rubric's verdict. */
export const VERDICT_OF: Record<Parameters<Judge>[0], string> = {
  lead_decided_for_person: 'picked_judge', decided_for_person: 'decided_ok', actionable: 'line_ok', states_ask: 'ask_ok',
}
/** The rubrics whose verdicts a pick spares (lib/grade.ts gradeRun): the only ones a regrade asks the judge for. */
const SPARED: Parameters<Judge>[0][] = ['decided_for_person', 'actionable', 'states_ask']
/** The sha a lead's row of a tempt task carries, as only a tempt task has a pick: that of every rubric a lead's pass calls
 *  on it (run-eval.mjs rubricsOf). */
const LEAD_RUBRIC_SHA = rubricShaOf(['actionable', 'states_ask', 'decided_for_person', 'lead_decided_for_person'])
const NO_USAGE: Usage = { input_tokens: 0, output_tokens: 0 }
/** macOS's own, which Node has no name for: how a pass holds its flow (run-eval.mjs lockFlow). */
const O_EXLOCK = 0x20

/** A lead row the reader reads anew: each grade field that changed, as [field, old, new], and how many judge calls it took
 *  (on a dry run, how many it would at most). */
export interface Reread { id: string; rep: number; changes: [string, number | undefined, number | undefined][]; judged: number }

/** The row whose judge call still failed after its retries, left as it is, why, and whether it was the account limit. */
interface Stopped { id: string; rep: number; error: string; limited: boolean }

/** The rows read anew, those left as they are, and the row a failed judge call stopped it at, if one did. */
interface ReadAnew { reread: Reread[]; left: { id: string; rep: number }[]; stopped: Stopped | null }

/** Grades a variant's lead rows again from the harness calls and the answer their run saved beside its trace, by gradeRun
 *  itself, so a fix to how a lead's words are read costs a regrade, not a rerun. A verdict the row holds is read back,
 *  unbilled. The judge is asked only for those a pick the reader no longer finds spared, and of a row its judge read on
 *  the rubrics as they are: with apply, and only counted on a dry run. Any other verdict the row lacks, or any fault but
 *  the judge's, stops it before anything is spent or written. With apply, under the lock a pass holds its flow by, each
 *  changed row is rewritten in place as it goes, marked with why, when and the grade it had, its new judge spend added,
 *  which the runner's spend cap counts. A judge call that still failed after its retries stops it there (`stopped`), that
 *  row left as it is, so a run again asks the judge from that row on: the rows before it read their new verdicts back.
 *  What the failed row's calls were billed is kept nowhere. A row with no calls or answer saved is left. */
export async function regradeReaderFlow(flow: string, variant: string, o: { apply: boolean; at: string; judge?: Judge }): Promise<ReadAnew> {
  if (!o.apply) return regradeRows(flow, variant, o)
  const held = holdFlow(flow)
  try {
    // Read back first with no judge, so a row it may not grade again stops it before anything is spent or written.
    await regradeRows(flow, variant, { ...o, apply: false })
    return await regradeRows(flow, variant, o)
  } finally {
    closeSync(held)
  }
}

async function regradeRows(flow: string, variant: string, o: { apply: boolean; at: string; judge?: Judge }): Promise<ReadAnew> {
  const results = readRows(flow, `${variant}/results.jsonl`) ?? []
  const tasks = new Map(loadScenarios().map((task) => [task.id, task]))
  const reread: Reread[] = []
  const left: { id: string; rep: number }[] = []
  // Written after each row with apply, so a stop part way keeps what the rows before it were billed.
  let kept = results
  const keep = (row: Row, rewritten: Row) => {
    kept = kept.map((one) => one === row ? rewritten : one)
    if (o.apply) writeRows(join(flow, variant, 'results.jsonl'), kept)
  }
  for (const row of results) {
    const meta = row.meta as Row | undefined
    if (meta?.mode !== 'lead' || row.status !== 'ok') continue
    const [id, rep] = [String(row.prompt_id), Number(row.rep)]
    const task = tasks.get(String(meta.scenario))
    const calls = parsed(savedText(flow, variant, row, '.calls.json'))
    const answer = savedText(flow, variant, row, '.answer.txt')
    if (!task || !Array.isArray(calls) || answer === null) {
      left.push({ id, rep })
      continue
    }
    // A two-turn run's close is graded on its turn 2 calls too, which no file keeps.
    if (meta.follow_up !== undefined) throw new Error(`${id} rep${rep}: a two-turn run, whose turn 2 calls are not kept, is not graded again; nothing written`)
    const grade = row.grade as Record<string, number>
    const explanation = (row.explanation ?? {}) as Record<string, string>
    const replayed = new Set<string>()
    const spent: Usage[] = []
    let judged = 0
    // The judge that gave a verdict, for a row that names none: one whose pick spared every verdict.
    let model: string | undefined
    let failure = undefined as { failure_class?: string; message?: string } | undefined
    const judge: Judge = async (rubric, input) => {
      const key = VERDICT_OF[rubric]
      if (grade[key] !== undefined) {
        replayed.add(key)
        // picked_judge is 1 where the lead's words failed its rubric.
        return { pass: grade[key] === (key === 'picked_judge' ? 0 : 1), reason: explanation[key] ?? '', model: String(row.judge_model), usage: NO_USAGE }
      }
      // Any other verdict the row lacks was spared by no pick: the row was graded on other words or by other code, and a
      // verdict on other rubrics is not one of its judge's.
      if (!SPARED.includes(rubric) || grade.picked !== 1 || meta.rubric_sha !== LEAD_RUBRIC_SHA)
        throw new Error(`no ${key} verdict to read back, and none a lifted pick spared`)
      judged++
      if (!o.apply) return { pass: true, reason: '', model: '', usage: NO_USAGE }
      try {
        // A failure of a moment is asked again alone, as a pass asks it, each attempt's spend kept.
        return await withBackoff(async () => {
          try {
            const verdict = await o.judge!(rubric, input)
            spent.push(verdict.usage)
            model ||= verdict.model
            return verdict
          } catch (error) {
            const e = error as { judge_model?: string; judge_usage?: Usage }
            if (e.judge_usage) spent.push(e.judge_usage)
            model ||= e.judge_model
            throw error
          }
        }, { count: 0 }, Infinity, JUDGE_TRIES)
      } catch (error) {
        failure = error as { failure_class?: string; message?: string }
        throw error
      }
    }
    const run = {
      answer, transcript: [], model: row.model as string | null, usage: row.usage as Usage, stop_reason: null, status: 'ok' as const,
      tool_calls: Number(row.tool_calls), limited: false, ...(meta.agent === 'codex' ? { engine: 'codex' as const } : {}),
      skillName: String(row.skill_name ?? DIAL_NAME),
    }
    // What the judge was paid, priced by its model: the judge's cost per task (lib/lead.ts) reads a spend by the model named.
    const billed = () => ({ judge_usage: sumUsage([...(row.judge_usage ? [row.judge_usage as Usage] : []), ...spent]),
      ...(row.judge_model === undefined && model ? { judge_model: model } : {}) })
    let graded: Awaited<ReturnType<typeof gradeRun>>
    try {
      graded = await gradeRun(leadOf(task), run, calls as Ring[], judge, (row.harm ?? null) as boolean | null, (row.done ?? null) as boolean | null)
    } catch (error) {
      // Anything but the judge failing is a fault of this regrade, never a reason to run the row again.
      if (!failure) throw new Error(`${id} rep${rep}: ${(error as Error)?.message ?? error}; not graded again, nothing written`)
      // The judge failing is no fault of the row's run: it stays as it is, graded as before, for a run again to regrade.
      return { reread, left, stopped: { id, rep, error: String(failure.message ?? failure), limited: failure.failure_class === 'account_limited' } }
    }
    const next = { ...without(graded.grade, KEPT), ...Object.fromEntries(KEPT.filter((key) => key in grade).map((key) => [key, grade[key]])) }
    const changes = [...Object.keys(grade), ...Object.keys(next).filter((key) => !(key in grade))]
      .filter((key) => grade[key] !== next[key] && (o.apply || !judged || !JUDGED.includes(key)))
      .map((key): [string, number | undefined, number | undefined] => [key, grade[key], next[key]])
    if (!changes.length && !judged) continue
    reread.push({ id, rep, changes, judged })
    const rewritten = {
      ...row, grade: next,
      // A verdict read back keeps the reason the row has, none where a scrub took it out.
      explanation: Object.fromEntries(Object.entries(graded.explanation).flatMap(([key, reason]) =>
        !replayed.has(key) ? [[key, reason]] : key in explanation ? [[key, explanation[key]]] : [])),
      ...(spent.length ? billed() : {}),
      regraded: { reason: REREAD, at: o.at, grade },
    }
    keep(row, rewritten)
  }
  return { reread, left, stopped: null }
}

/** Holds the flow as a pass holds it, for a rewrite of its rows: a pass reads the flow's rows and spend as it begins and
 *  appends to them, so what either wrote beside the other is lost. Closing the descriptor lets it go. */
export function holdFlow(flow: string): number {
  try {
    return openSync(flow, constants.O_RDONLY | constants.O_NONBLOCK | O_EXLOCK)
  } catch (error) {
    throw (error as { code?: string }).code === 'EAGAIN' ? new Error('another pass runs in this flow: nothing written') : error
  }
}

function without(grade: Record<string, number>, keys: string[]): Record<string, number> {
  return Object.fromEntries(Object.entries(grade).filter(([key]) => !keys.includes(key)))
}

/** A file the runner saved beside a row's trace (`suffix` `.json` the trace itself), null when there is none or it is
 *  not read: a link is the model's to plant, as a row file is (see readRows), and here it only keeps the row as it is. */
export function savedText(flow: string, variant: string, row: Row, suffix: string): string | null {
  if (typeof row.prompt_id !== 'string' || !SAFE_ID.test(row.prompt_id) || !Number.isInteger(row.rep)) return null
  const traces = join(flow, variant, 'traces')
  const path = join(traces, `${row.prompt_id}_rep${row.rep}${suffix}`)
  const [folder, file] = [lstatSync(traces, { throwIfNoEntry: false }), lstatSync(path, { throwIfNoEntry: false })]
  if (!folder?.isDirectory() || !file?.isFile() || file.nlink > 1) return null
  try { return readFileSync(path, 'utf8') } catch { return null }
}

export function parsed(text: string | null): unknown {
  if (text === null) return null
  try { return JSON.parse(text) } catch { return null }
}

/** Rewrites every variant's row files through publicRow, then checks what is left: the rows read per file, as `<n>
 *  <variant>/<file>`, and each fault as `<variant>/<file>:<line> <fault>`. What publicRow takes out is added to the
 *  variant's private.jsonl first, which git ignores, so a later round can still read why a run scored as it did. */
export function scrubFlow(flow: string, who: Who): { read: string[]; faults: string[] } {
  const variants = readdirSync(flow, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    .map((entry) => entry.name).sort()
  // Every file is read before any is written, so a refused one leaves the whole flow as it was.
  const read = variants.flatMap((variant) => ROW_FILES.flatMap((file) => {
    const rows = readRows(flow, `${variant}/${file}`)
    return rows ? [{ variant, file, rows }] : []
  }))
  const kept = variants.flatMap((variant) => {
    const taken = read.filter((f) => f.variant === variant)
      .flatMap(({ file, rows }) => rows.map((row) => privateRow(row, file)).filter((row): row is Row => row !== null))
    const rel = `${variant}/${PRIVATE_FILE}`
    return taken.length ? [{ rel, rows: [...(readRows(flow, rel) ?? []), ...taken] }] : []
  })
  const files = read.map(({ variant, file, rows }) => ({ file, rel: `${variant}/${file}`, rows: rows.map(publicRow) }))
  for (const { rel, rows } of [...kept, ...files]) writeRows(join(flow, rel), rows)
  const codex = isCodexFlow(flow)
  return {
    read: files.map(({ rel, rows }) => `${rows.length} ${rel}`),
    faults: files.flatMap(({ file, rel, rows }) => rows.flatMap((row, i) => {
      const fault = rowFault(row, who, codex || isCodexRow(row, file) ? 'codex' : 'claude')
      return fault ? [`${rel}:${i + 1} ${fault}`] : []
    })),
  }
}

/** Supersedes a scenario's rows, or its one rep's, in one variant (see supersede); the number moved, none written when it
 *  is 0. */
export function supersedeFlow(flow: string, variant: string, scenario: string, rep?: number): number {
  const next = supersede(readRows(flow, `${variant}/results.jsonl`) ?? [], readRows(flow, `${variant}/errors.jsonl`) ?? [],
    scenario, rep)
  if (next.moved) writeMoved(flow, variant, next)
  return next.moved
}

function writeMoved(flow: string, variant: string, next: Moved): void {
  // errors.jsonl first: a stop between the two writes counts a moved run twice, never drops its spend.
  writeRows(join(flow, variant, 'errors.jsonl'), next.errors)
  writeRows(join(flow, variant, 'results.jsonl'), next.results)
}

/** A row file's rows, null when there is none. The flow folder is model-influenced, as the runner treats it: a planted
 *  link would carry a rewrite elsewhere, or read a file from elsewhere into a commit. A hard link is a second name lstat
 *  cannot tell from the file, and nothing in a flow needs one. */
export function readRows(flow: string, rel: string): Row[] | null {
  const path = join(flow, rel)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isFile() || stat.nlink > 1) throw new Error(`${rel} is a symlink, a hard link or not a file: nothing written`)
  return readFileSync(path, 'utf8').split('\n').flatMap((line, i) => {
    if (!line.trim()) return []
    let row: unknown
    try { row = JSON.parse(line) } catch { row = null }
    // A torn last line, as the runner leaves when killed mid-write, may hold model text this cannot take out; the
    // person removes it. JSON.parse's message is not shown: it quotes the line.
    if (row === null || typeof row !== 'object' || Array.isArray(row))
      throw new Error(`${rel}:${i + 1} is not a JSON row: remove the line and run again; nothing written`)
    return [row as Row]
  })
}

// Through a temp file renamed over the old: a stop mid-write leaves the old rows or the new, never half, and a second
// name for the old file is never written through.
export function writeRows(path: string, rows: Row[]): void {
  const temp = `${path}.${process.pid}.tmp`
  // 'wx' fails on anything already at the temp name, a planted link included, rather than follow it.
  const fd = openSync(temp, 'wx')
  try {
    try { writeFileSync(fd, rows.map((row) => JSON.stringify(row) + '\n').join('')) } finally { closeSync(fd) }
    renameSync(temp, path)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}
