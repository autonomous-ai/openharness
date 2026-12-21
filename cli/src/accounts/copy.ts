/**
 * A session's files, copied into the folder of the account it goes on under (docs/plans/2026-12-18-account-switch-design.md,
 * "The switch"). Which files those are is each engine's own part's to say: claudeFiles.ts, codexFiles.ts.
 *
 * Nothing is written before everything that is there already was checked. The transcript comes once the files beside it are
 * there, and after it only what it begins in, if that is of the same conversation (`after`). A copy that ends in the middle,
 * or a process that does, leaves one of two, and the next copy carries on from there:
 * - The transcript that was there, or none, with some of the files beside it newer. The older transcript can be resumed with
 *   those: each result and each earlier version of a file has a name of its own, and the rest only went on. With no
 *   transcript nothing lists them.
 * - The new transcript, without all that it begins in. Codex 0.178.0 refuses to resume that. With those there first, it would
 *   go on in one of them under the same id, and no later copy could take its place.
 */
import type { Stats } from 'node:fs'
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { dirname } from 'node:path'
import { pooled } from '../lib/github.js'
import { errorKind } from '../lib/log.js'
import { answeredAt, leadsTo } from './answered.js'
import { COPIES_AT_ONCE, copyFile, drop, linesFrom, removePart, sameFor } from './files.js'

/** `from`, `to`: with no link on their way (`leadsTo`, answered.ts). `upTo`: one already there stays when its first [upTo]
 *  bytes are ours, as a fork's parent is read no further. `kept`: one already there stays when it has all of ours, or a line of
 *  talk that ours has not, as a subagent's, which another conversation there can have gone on with. `after`: it comes once the
 *  transcript is in place, in the order given. */
export interface SessionFile { from: string; to: string; upTo?: number; kept?: true; after?: true }

/** `done`: files that only the other account has, of what is done here: they are removed once the transcript is in place.
 *  `isTalk`: whether a line of a transcript is of the conversation, not what the engine keeps beside it. */
export interface SessionFiles { transcript: SessionFile; others: SessionFile[]; done?: string[]; isTalk(line: string): boolean }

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
 *  comes to it meanwhile is not seen, and the answer is ok, with the size as it was judged. A file beside it is replaced
 *  whatever it holds, and one that is only there stays, but for those that are `done`.
 *
 *  One copy runs at a time, which is for the caller's queue to see to: two at once that share a file, as two forks do their
 *  parent, write the same half file and fail each other. */
export async function copySession({ transcript, others, done = [], isTalk }: SessionFiles): Promise<SessionCopied> {
  const started = performance.now()
  const took = (): number => Math.round(performance.now() - started)
  try {
    const ours = await look(transcript, isTalk)
    const beside: (SessionFile & Looked)[] = []
    for (const file of others) beside.push({ ...file, ...await look(file, file.upTo === undefined && !file.kept ? undefined : isTalk) })
    const files = beside.filter(({ stays }) => !stays)
    const folders = new Set([...ours.stays ? [] : [transcript], ...files].map(({ to }) => dirname(to)))
    for (const folder of folders) await answeredAt(folder, () => mkdir(folder, { recursive: true, mode: 0o700 }))

    let [written, total] = [0, 0]
    const copy = async ({ from, to, size, was }: SessionFile & Looked): Promise<number> => {
      const { bytes } = await copyFile(from, to, { size, ready: async (bytes) => {
        if (bytes < size) throw failure('CUT_SHORT')
        // This can't see an engine there that has the file open: what it writes from here on goes into one without a name.
        if (was !== undefined && was !== await markOf(to)) throw failure(OTHER_COPY)
      } })
      written++
      total += bytes
      return bytes
    }
    let failed: unknown
    // Those under way are waited for: the next try writes the same half files.
    await pooled(files.filter(({ after }) => !after), COPIES_AT_ONCE, async (file) => {
      if (!failed) await copy(file).catch((error) => { failed ??= error })
    })
    if (failed) throw failed
    const bytes = ours.stays ? ours.size : await copy({ ...transcript, ...ours })
    for (const file of files) if (file.after) await copy(file)
    let stayed = 0
    // With one transcript for both accounts, nothing shows that the other was used outside Harness: what is only there can be
    // newer than ours. So it stays, and a task that is done here shows as open again there.
    // One that can't be removed is no reason to take the copy back.
    if (!ours.itself) for (const path of done) await drop(path).catch(() => { stayed++ })
    console.log(`[accounts] session copied · ${written} files · ${(total / 1024 / 1024).toFixed(1)} MB · ${took()} ms${stayed ? ` · ${stayed} not removed` : ''}`)
    return { ok: true, bytes, total, ms: took() }
  } catch (error) {
    console.log(`[accounts] session not copied (${errorKind(error)}) · ${took()} ms`)
    return { ok: false, why: WHY[codeOf(error)] ?? 'failed' }
  }
}

/** `size`: of the one to copy. `stays`: what is there is as good. `itself`: it is the same file. `was`: for a transcript, what
 *  was there as it was judged (`markOf`). */
interface Looked { size: number; stays: boolean; itself?: true; was?: string }

/** Whether [file] is to be copied. Rejects when it can't be, and when the one there has a line that [isTalk], given for a
 *  transcript, and ours has not. */
async function look({ from, to, upTo = Infinity, kept }: SessionFile, isTalk?: SessionFiles['isTalk']): Promise<Looked> {
  const source = await answeredAt(from, () => lstat(from))
  // A link's target can be anything, a login too.
  if (!source.isFile()) throw failure('NOT_A_FILE')
  const { size } = source, was = isTalk && await markOf(to)
  const there = await whatIs(to)
  if (!there) return { size, stays: false, was }
  // It can be a link itself.
  const at = await leadsTo(to)
  // The same file, where the person has both accounts' conversations in one folder: the engine still writes in it.
  if (await realOf(from) === await realOf(at)) return { size, stays: true, itself: true }
  const same = await sameFor(from, at)
  if (same >= upTo || same === size && (kept || same === there.size)) return { size, stays: true }
  // A line too long to read counts as talk.
  if (isTalk) for await (const line of linesFrom(at, same)) {
    if (line !== null && !isTalk(line)) continue
    if (kept) return { size, stays: true }
    throw failure(OTHER_COPY)
  }
  return { size, stays: false, was }
}

/** What is at [to], by a link there too: it is another once it was written to or replaced. Nothing there is ''. */
async function markOf(to: string): Promise<string> {
  const at = await leadsTo(to), there = await orNothing(answeredAt(at, () => lstat(at, { bigint: true })))
  return there ? `${there.ino} ${there.size} ${there.mtimeNs}` : ''
}

const realOf = (path: string): Promise<string> => answeredAt(path, () => realpath(path))

/** Removes what a process that died left half written. */
export async function dropParts({ transcript, others }: SessionFiles): Promise<void> {
  for (const { to } of [transcript, ...others]) await removePart(to)
}
