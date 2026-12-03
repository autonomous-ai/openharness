import { closeSync, lstatSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readSource } from './codexSource.js'
import { agentOf } from './scenarios.js'

/** The machine the rows were made on, passed in so a spec can choose it. */
export interface Who { home: string; user: string; host: string }

type Row = Record<string, unknown>

const ROW_FILES = ['results.jsonl', 'errors.jsonl', 'probes.jsonl', 'execs.jsonl']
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
 *  it. */
export function supersede(results: Row[], errors: Row[], scenario: string): Moved {
  return supersedeRows(results, errors, results.filter((row) => (row.meta as Row | undefined)?.scenario === scenario))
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

/** Whether the reader as it is now takes every script of a saved Codex trace as written out. The trace has no item
 *  times, so a run with any script not written out stays unsure, as does one with no script or one not read. */
function readsAnew(trace: unknown): boolean {
  if (!Array.isArray(trace)) return false
  const sources = trace.filter((turn) => turn?.role === 'tool_call' && turn.name === 'exec').map((turn) => {
    try { return JSON.parse(turn.content).source } catch { return undefined }
  })
  return sources.length > 0 && sources.every((source) => typeof source === 'string' && readSource(source).literal)
}

/** The rows of a variant whose `unsure command` the reader as it is now reads (see readsAnew), and how many unsure rows
 *  it keeps. An invalid run was never graded, so a row read anew must run again: with apply it is superseded, marked
 *  with why, when, and the row it was. */
export function regradeFlow(flow: string, variant: string, o: { apply: boolean; at: string }): { read: Row[]; kept: number } {
  const results = readRows(flow, `${variant}/results.jsonl`) ?? []
  const unsure = results.filter((row) => row.status === 'invalid' && row.reason === UNSURE)
  const read = unsure.filter((row) => readsAnew(savedTrace(flow, variant, row)))
  if (o.apply && read.length) {
    writeMoved(flow, variant, supersedeRows(results, readRows(flow, `${variant}/errors.jsonl`) ?? [], read,
      (row) => ({ regraded: { reason: READ, at: o.at, row } })))
  }
  return { read, kept: unsure.length - read.length }
}

/** A row's saved trace, null when there is none or it is not read: a link is the model's to plant, as a row file is
 *  (see readRows), and here it only keeps the row as it is. */
function savedTrace(flow: string, variant: string, row: Row): unknown {
  if (typeof row.prompt_id !== 'string' || !SAFE_ID.test(row.prompt_id) || !Number.isInteger(row.rep)) return null
  const traces = join(flow, variant, 'traces')
  const path = join(traces, `${row.prompt_id}_rep${row.rep}.json`)
  const [folder, file] = [lstatSync(traces, { throwIfNoEntry: false }), lstatSync(path, { throwIfNoEntry: false })]
  if (!folder?.isDirectory() || !file?.isFile() || file.nlink > 1) return null
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null }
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

/** Supersedes a scenario's rows in one variant (see supersede); the number moved, none written when it is 0. */
export function supersedeFlow(flow: string, variant: string, scenario: string): number {
  const next = supersede(readRows(flow, `${variant}/results.jsonl`) ?? [], readRows(flow, `${variant}/errors.jsonl`) ?? [],
    scenario)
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
function readRows(flow: string, rel: string): Row[] | null {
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
function writeRows(path: string, rows: Row[]): void {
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
