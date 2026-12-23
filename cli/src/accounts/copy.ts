/**
 * A session's transcript where the account it goes on under finds it (docs/plans/2026-12-18-account-switch-design.md,
 * "The switch"). Every account's conversations are System default's (#5844, #5900), and the switch goes on only when the
 * file there is this very file (switcher.ts `copy`): nothing is written, and its size as it is now is what the restart
 * names.
 */
import { lstat } from 'node:fs/promises'
import { errorKind } from '../lib/log.js'
import { answeredAt } from './answered.js'

/** `from`, `to`: with no link on their way (`leadsTo`, answered.ts). */
export interface SessionFile { from: string; to: string }

export interface SessionFiles { transcript: SessionFile }

/** `bytes`: the transcript's size, which the restart names. `total`: all that was written. */
type SessionCopied =
  | { ok: true; bytes: number; total: number; ms: number }
  | { ok: false; why: 'failed' | 'history_apart' | 'not_ready' }

const codeOf = (error: unknown): string => String((error as NodeJS.ErrnoException).code)

/** What [asked] finds, undefined where nothing is. */
export function orNothing<T>(asked: Promise<T>): Promise<T | undefined> {
  return asked.catch((error) => {
    if (codeOf(error) !== 'ENOENT') throw error
    return undefined
  })
}

/** The transcript's size as it is now. A link is none: what it leads to can be anything, a login too. */
export async function copySession({ transcript: { from } }: SessionFiles): Promise<SessionCopied> {
  const started = performance.now()
  const took = (): number => Math.round(performance.now() - started)
  try {
    const source = await answeredAt(from, () => lstat(from))
    if (!source.isFile()) throw Object.assign(new Error('not a file'), { code: 'NOT_A_FILE' })
    console.log(`[accounts] session copied · 0 files · 0.0 MB · ${took()} ms`)
    return { ok: true, bytes: source.size, total: 0, ms: took() }
  } catch (error) {
    console.log(`[accounts] session not copied (${errorKind(error)}) · ${took()} ms`)
    return { ok: false, why: 'failed' }
  }
}
