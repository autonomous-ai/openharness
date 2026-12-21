/**
 * A Claude Code account's usage, as its own Claude Code says it: `claude -p /usage`, under that account's
 * CLAUDE_CONFIG_DIR. It runs no turn and spends nothing (2.1.353: `num_turns: 0`, cost 0, about 4 s), so an account no agent
 * has run on yet has a reading too (#5807). lib/quotaReports.ts's report, which the status line writes after each reply,
 * stays the first reading: this one is asked only when that one is missing or old (services/usage.ts).
 *
 * The run reads no user or project settings, so no hook or plugin; no MCP server, no tool, and keeps no session.
 *
 * Claude Code may renew the login as it runs, so nothing of Harness's ends it (lib/engineProcess.ts): one slower than
 * 10 s is `late`, and what it comes to is kept for the next ask. Bounded: one at a time for a folder, 4 in all, and an
 * answer stands 5 minutes unless a fresh one is asked for (Refresh of that account).
 *
 * Its words are Claude Code's own and may change: a line it can't read is no reading, never a guess.
 */
import { tmpdir } from 'node:os'
import { engineBin } from './engineBin.js'
import { startEngine, type EngineProcess } from './engineProcess.js'
import type { ClaudeReport, ClaudeReportWindow } from './quotaReports.js'

export type ClaudeUsageRead =
  | { ok: true; report: ClaudeReport }
  /** `unreadable`: it answered in words this can't read, an error, or nothing; `late`: not yet, 10 s after its start;
   *  `busy`: 4 others are running. */
  | { ok: false; reason: 'missing' | 'unreadable' | 'late' | 'busy' }

export interface ClaudeUsageOptions {
  /** The account's folder; left out, the default account's, as [env] says. */
  configDir?: string
  /** The environment a session launches with. */
  env?: NodeJS.ProcessEnv
  /** Not the answer kept for the folder: Refresh. A read already running is still waited for. */
  fresh?: boolean
  start?: typeof startEngine
  claudePath?: string
}

const ARGS = ['-p', '/usage', '--output-format', 'json', '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config', '--tools', '']
const OVERDUE_MS = 10_000
const ANSWER_FRESH_MS = 5 * 60_000
const MAX_RUNNING = 4
/** Its answer is about 1 KB. */
const MAX_OUTPUT_BYTES = 256 * 1024
/** Still running then, it is named in the log. */
const STILL_RUNNING_MS = 3 * 60_000

interface Folder {
  answer?: { result: ClaudeUsageRead; at: number }
  running?: Promise<ClaudeUsageRead>
}
const folders = new Map<string, Folder>()
let running = 0

export function readClaudeUsage({ configDir, env = process.env, fresh = false, start = startEngine, claudePath = engineBin('claude') }: ClaudeUsageOptions): Promise<ClaudeUsageRead> {
  const key = configDir ?? ''
  const folder = folders.get(key) ?? {}
  folders.set(key, folder)
  const late = (read: Promise<ClaudeUsageRead>) => Promise.race([read, new Promise<ClaudeUsageRead>((resolve) => {
    setTimeout(() => resolve({ ok: false, reason: 'late' }), OVERDUE_MS).unref()
  })])
  if (folder.running) return late(folder.running)
  if (!fresh && folder.answer && Date.now() - folder.answer.at < ANSWER_FRESH_MS) return Promise.resolve(folder.answer.result)
  if (running >= MAX_RUNNING) return Promise.resolve({ ok: false, reason: 'busy' })
  let engine: EngineProcess
  try {
    engine = start({ file: claudePath, args: ARGS, env: configDir ? { ...env, CLAUDE_CONFIG_DIR: configDir } : env, cwd: tmpdir(), stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
  } catch (error) {
    return Promise.resolve({ ok: false, reason: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable' })
  }
  running++
  const began = Date.now()
  const still = setTimeout(() => console.log(`[usage] claude read still running after 3 minutes · pid ${engine.pid}`), STILL_RUNNING_MS).unref()
  void engine.ended.then(() => { clearTimeout(still); running-- })
  folder.running = answerOf(engine).then((result) => {
    console.log(`[usage] claude read: ${result.ok ? 'read' : result.reason} · ${Date.now() - began} ms`)
    folder.answer = { result, at: Date.now() }
    folder.running = undefined
    return result
  })
  return late(folder.running)
}

/** What it wrote, once its output has closed. */
function answerOf({ child }: EngineProcess): Promise<ClaudeUsageRead> {
  const { stdout } = child
  const unreadable: ClaudeUsageRead = { ok: false, reason: 'unreadable' }
  // Out of fds, nothing started.
  if (!stdout) return Promise.resolve(unreadable)
  const chunks: Buffer[] = []
  let size = 0
  stdout.on('data', (chunk: Buffer) => {
    size += chunk.length
    if (size <= MAX_OUTPUT_BYTES) chunks.push(chunk)
  })
  stdout.on('error', () => {})
  return new Promise((resolve) => child.once('close', () => {
    if (size > MAX_OUTPUT_BYTES) return resolve(unreadable)
    let said: { is_error?: unknown; result?: unknown }
    try { said = JSON.parse(Buffer.concat(chunks).toString('utf8')) ?? {} } catch { return resolve(unreadable) }
    const report = said.is_error !== true && typeof said.result === 'string' ? parseClaudeUsage(said.result, Date.now()) : null
    resolve(report ? { ok: true, report } : unreadable)
  }))
}

/** `Current session: 23% used · 2h 10m of 5h · resets Dec 21 at 3:40pm (Asia/Saigon)`. Any other window it names
 *  (`Current week (Fable)`) is none Harness knows. */
const LINE = /^Current (session|week \(all models\)):\s*(\d{1,3}(?:\.\d+)?)% used\b.*·\s*resets ([A-Z][a-z]{2}) (\d{1,2}) at (\d{1,2})(?::(\d{2}))?(am|pm) \(([^()]+)\)\s*$/
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAY_MS = 86_400_000

/** /usage's text as a report taken [now]. Null when it holds neither window, or a line of one that it can't read. No session
 *  line is no 5-hour window open: no 5-hour reading. */
export function parseClaudeUsage(text: string, now: number): ClaudeReport | null {
  const report: ClaudeReport = { at: now }
  for (const line of text.split('\n').map((each) => each.trim())) {
    if (!/^Current (session|week \(all models\)):/.test(line)) continue
    const window = windowOf(line, now)
    if (!window) return null
    report[line.startsWith('Current session') ? 'five_hour' : 'seven_day'] = window
  }
  return report.five_hour || report.seven_day ? report : null
}

function windowOf(line: string, now: number): ClaudeReportWindow | null {
  const match = LINE.exec(line)
  if (!match) return null
  const [, , percent, month, day, hour, minute, half, zone] = match
  const used = Number(percent), monthIndex = MONTHS.indexOf(month!)
  if (used > 100 || monthIndex < 0) return null
  const hours = Number(hour) % 12 + (half === 'pm' ? 12 : 0)
  const at = (year: number) => zoned(Date.UTC(year, monthIndex, Number(day), hours, Number(minute ?? 0)), zone!)
  // It names no year: a reset is ahead, so one read as long past is next year's, and one far ahead last year's.
  const year = new Date(now).getUTCFullYear()
  let resets = at(year)
  if (resets !== null && resets < now - 2 * DAY_MS) resets = at(year + 1)
  else if (resets !== null && resets > now + 40 * DAY_MS) resets = at(year - 1)
  return resets === null ? null : { used_percentage: used, resets_at: Math.round(resets / 1000) }
}

/** [wall], a time read as UTC, as the moment it is in [zone]. Null for a zone that is none. */
function zoned(wall: number, zone: string): number | null {
  let format: Intl.DateTimeFormat
  try {
    format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
  } catch { return null }
  const offset = (moment: number) => {
    const part = Object.fromEntries(format.formatToParts(moment).map(({ type, value }) => [type, Number(value)]))
    return Date.UTC(part.year!, part.month! - 1, part.day!, part.hour!, part.minute!) - Math.floor(moment / 60_000) * 60_000
  }
  // Twice: the offset at the guess may be the other side of a change of summer time.
  const guess = wall - offset(wall)
  return wall - offset(guess)
}

export function resetClaudeUsageForTests(): void {
  folders.clear()
  running = 0
}
