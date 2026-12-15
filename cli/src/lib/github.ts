/** GitHub CLI reads for Tasks and an agent's work (`harness show --work`). No prompts; every subprocess is bounded. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { ghPath } from './gitOnPath.js'
import { MessageError } from '../messages/model.js'
export type CiState = 'passing' | 'failing' | 'pending' | 'none'
export type Run = (args: string[]) => Promise<{ stdout: string }>

/** GitHub's `mergeStateStatus` words; anything else (a new one, a missing field) is `UNKNOWN` rather than shown as is. */
export const MERGE_STATES = ['BEHIND', 'BLOCKED', 'CLEAN', 'DIRTY', 'DRAFT', 'HAS_HOOKS', 'UNSTABLE']

const exec = promisify(execFile)

/** `gh` with no prompt and no wait for one: a terminal login question would hang the run until its timeout. Started by
 *  the path ghPath finds, which rejects as spawn does (ENOENT) when there is none. */
export const ghRun: Run = async (args) => {
  // Refused under a test runner, whatever the caller: a real `gh` would read the developer's own GitHub login and search
  // public GitHub with it. Tests inject a `Run`; production never has VITEST set.
  if (process.env.VITEST) throw Object.assign(new Error('The real gh is not run in tests.'), { stderr: 'The real gh is not run in tests.' })
  return { stdout: (await exec(await ghPath(), args, { timeout: 8000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
  env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' } })).stdout }
}

/** What a failed run means to the person, as a `MessageError` with its line from the messages table. gh's stderr only
 *  tells the cases apart: its words are another program's, which never reach a line, so an unknown failure names only
 *  gh's exit code, which the person can see again by running the command (#5378). */
export function ghError(error: unknown): MessageError {
  const e = (error ?? {}) as { code?: unknown; killed?: unknown; signal?: unknown; stderr?: unknown }
  const stderr = typeof e.stderr === 'string' ? e.stderr : ''
  if (e.code === 'ENOENT') return new MessageError('GH_MISSING')
  if (/gh auth login|not logged in|authentication/i.test(stderr)) return new MessageError('GH_SIGNED_OUT')
  if (/rate limit|secondary rate|HTTP 403|HTTP 429/i.test(stderr)) return new MessageError('gh_rate_limited')
  // A search too large for the buffer kills the child too, but it is not a slow GitHub: asking again would fail the same way.
  if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return new MessageError('gh_too_much')
  if (e.killed === true || e.signal === 'SIGKILL') return new MessageError('gh_timeout')
  // execFile gives a number only for the exit code; a spawn error's code is a word and a signal's end is null.
  return typeof e.code === 'number' && Number.isInteger(e.code) ? new MessageError('gh_failed_exit', { count: e.code }) : new MessageError('GH_FAILED')
}

const failedCheck = (word: string): boolean => ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'STARTUP_FAILURE', 'ACTION_REQUIRED'].includes(word)
const checkWord = (check: Record<string, unknown>): string => String(check.conclusion || check.state || '').toUpperCase()
export interface CiCounts { passed: number; failed: number; pending: number; total: number }
/** Skipped and neutral runs are not checks a person must wait for. Commit statuses have state rather than conclusion. */
export function ciCounts(rollup: unknown): CiCounts {
  const counts = { passed: 0, failed: 0, pending: 0, total: 0 }
  for (const check of Array.isArray(rollup) ? rollup : []) {
    if (!check || typeof check !== 'object') continue
    const word = checkWord(check)
    if (['SKIPPED', 'NEUTRAL'].includes(word)) continue
    counts.total++
    if (word === 'SUCCESS') counts.passed++
    else if (failedCheck(word)) counts.failed++
    else counts.pending++
  }
  return counts
}
/** One pull request's CI from its checks: a check run has `status` and `conclusion`, a commit status has `state`. */
export function ciOf(rollup: unknown): CiState {
  const checks = Array.isArray(rollup) ? rollup.filter((c): c is Record<string, unknown> => !!c && typeof c === 'object') : []
  if (!checks.length) return 'none'
  const word = (v: unknown): string => String(v ?? '').toUpperCase()
  const failing = (c: Record<string, unknown>): boolean => failedCheck(checkWord(c))
  // A check that says nothing we know is not yet a pass.
  const settled = (c: Record<string, unknown>): boolean => !!c.conclusion || word(c.status) === 'COMPLETED' || ['SUCCESS', 'FAILURE', 'ERROR'].includes(word(c.state))
  const pending = (c: Record<string, unknown>): boolean => !settled(c)
  return checks.some(failing) ? 'failing' : checks.some(pending) ? 'pending' : 'passing'
}

/** Run `work` over `items`, at most `limit` at once. */
export async function pooled<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items]
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item)
  }))
}

