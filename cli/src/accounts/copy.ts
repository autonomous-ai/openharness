/**
 * A session's transcript, copied into the folder of the account it goes on under (docs/plans/2026-12-18-account-switch-design.md,
 * "The switch"). Where it is there is the switch's to say (switcher.ts `filesOf`). Every account's conversations are System
 * default's (#5844, #5900), so the copy finds the same file there and writes nothing.
 *
 * Nothing is written before what is there already was checked. A copy that ends in the middle, or a process that does, leaves
 * the transcript that was there, or none, and a half file beside it that the next copy makes again.
 */
import type { Stats } from 'node:fs'
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { dirname } from 'node:path'
import { errorKind } from '../lib/log.js'
import { answeredAt, leadsTo } from './answered.js'
import { copyFile, linesFrom, removePart, sameFor } from './files.js'

/** `from`, `to`: with no link on their way (`leadsTo`, answered.ts). */
export interface SessionFile { from: string; to: string }

/** `isTalk`: whether a line of a transcript is of the conversation, not what the engine keeps beside it. */
export interface SessionFiles { transcript: SessionFile; isTalk(line: string): boolean }

/** `bytes`: the transcript's size as copied, which the restart names. `total`: all that was written. */
type SessionCopied =
  | { ok: true; bytes: number; total: number; ms: number }
  | { ok: false; why: 'other_copy' | 'disk' | 'failed' | 'history_apart' | 'not_ready' }

const OTHER_COPY = 'OTHER_COPY'
const WHY: Record<string, 'other_copy' | 'disk'> = { [OTHER_COPY]: 'other_copy', ENOSPC: 'disk', EDQUOT: 'disk' }

const codeOf = (error: unknown): string => String((error as NodeJS.ErrnoException).code)
const failure = (code: string): Error => Object.assign(new Error(code), { code })

/** What [asked] finds, undefined where nothing is. */
export function orNothing<T>(asked: Promise<T>): Promise<T | undefined> {
  return asked.catch((error) => {
    if (codeOf(error) !== 'ENOENT') throw error
    return undefined
  })
}

export const whatIs = (path: string): Promise<Stats | undefined> => orNothing(answeredAt(path, () => lstat(path)))

/** Copies a session. A transcript already there is replaced only when the conversation in it is the beginning of this one,
 *  else nothing is written (`other_copy`). So says the copy too when it changed until that one is whole, which takes seconds
 *  for a large one: the next copy judges it anew. One that is the same already is not replaced, and not looked at again: what
 *  comes to it meanwhile is not seen, and the answer is ok, with the size as it was judged.
 *
 *  One copy runs at a time, which is for the caller's queue to see to. */
export async function copySession({ transcript, isTalk }: SessionFiles): Promise<SessionCopied> {
  const started = performance.now()
  const took = (): number => Math.round(performance.now() - started)
  try {
    const ours = await look(transcript, isTalk)
    if (ours.stays) {
      console.log(`[accounts] session copied · 0 files · 0.0 MB · ${took()} ms`)
      return { ok: true, bytes: ours.size, total: 0, ms: took() }
    }
    const folder = dirname(transcript.to)
    await answeredAt(folder, () => mkdir(folder, { recursive: true, mode: 0o700 }))
    const { bytes } = await copyFile(transcript.from, transcript.to, { size: ours.size, ready: async (bytes) => {
      if (bytes < ours.size) throw failure('CUT_SHORT')
      // This can't see an engine there that has the file open: what it writes from here on goes into one without a name.
      if (ours.was !== await markOf(transcript.to)) throw failure(OTHER_COPY)
    } })
    console.log(`[accounts] session copied · 1 files · ${(bytes / 1024 / 1024).toFixed(1)} MB · ${took()} ms`)
    return { ok: true, bytes, total: bytes, ms: took() }
  } catch (error) {
    console.log(`[accounts] session not copied (${errorKind(error)}) · ${took()} ms`)
    return { ok: false, why: WHY[codeOf(error)] ?? 'failed' }
  }
}

/** `size`: of the one to copy. `stays`: what is there is as good. `was`: what was there as it was judged (`markOf`). */
interface Looked { size: number; stays: boolean; was?: string }

/** Whether [file] is to be copied. Rejects when it can't be, and when the one there has a line that [isTalk] and ours has not. */
async function look({ from, to }: SessionFile, isTalk: SessionFiles['isTalk']): Promise<Looked> {
  const source = await answeredAt(from, () => lstat(from))
  // A link's target can be anything, a login too.
  if (!source.isFile()) throw failure('NOT_A_FILE')
  const { size } = source, was = await markOf(to)
  const there = await whatIs(to)
  if (!there) return { size, stays: false, was }
  // It can be a link itself.
  const at = await leadsTo(to)
  // The same file, as every account's conversations are System default's: the engine still writes in it.
  if (await realOf(from) === await realOf(at)) return { size, stays: true }
  const same = await sameFor(from, at)
  if (same === size && same === there.size) return { size, stays: true }
  // A line too long to read counts as talk.
  for await (const line of linesFrom(at, same)) if (line === null || isTalk(line)) throw failure(OTHER_COPY)
  return { size, stays: false, was }
}

/** What is at [to], by a link there too: it is another once it was written to or replaced. Nothing there is ''. */
async function markOf(to: string): Promise<string> {
  const at = await leadsTo(to), there = await orNothing(answeredAt(at, () => lstat(at, { bigint: true })))
  return there ? `${there.ino} ${there.size} ${there.mtimeNs}` : ''
}

const realOf = (path: string): Promise<string> => answeredAt(path, () => realpath(path))

/** Removes what a process that died left half written. */
export async function dropParts({ transcript }: SessionFiles): Promise<void> {
  await removePart(transcript.to)
}
