/**
 * A folder of the person's that leaves Harness's lists loses only what Harness put in it: the links at its top to System
 * default's entry of the same name, as the history (claudeHistory.ts) and the setup (setup.ts) wrote them, and on Windows
 * the history's hard link to System default's `history.jsonl`. Every other link and every file is the person's and stays
 * as it was. Nothing is followed and nothing is walked: each entry is looked at by `lstat`, and a link by its text alone.
 */
import type { BigIntStats } from 'node:fs'
import { lstat, opendir, readlink, realpath, rmdir, unlink } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { answered, answeredAt, close } from './answered.js'
import { onceFree } from './files.js'
import type { Entries } from './folderRemoval.js'

/** Entries looked at, at the top of one folder, each counted as it is read: past it a call stops, having unlinked what came
 *  before, and the next goes on. A Claude Code folder has a few dozen; mutable for tests. */
export const HARNESS_LINKS_LIMITS = { entries: 10_000 }

/** What is asked of the disk, for a test to stand in. */
export interface HarnessLinksIo {
  lstat(path: string, options: { bigint: true }): Promise<BigIntStats>
  opendir(path: string): Promise<Entries>
  readlink(path: string): Promise<string>
  realpath(path: string): Promise<string>
  unlink(path: string): Promise<void>
  rmdir(path: string): Promise<void>
}

const PROMPTS = 'history.jsonl'
/** The record claudeHistory.ts keeps beside its hard link, on Windows. */
const PROMPTS_LINK = `${PROMPTS}.harness-link`
const windows = process.platform === 'win32'

/** Unlinks the Harness links at the top of [folder]'s real folder, following none. Throws code SYSTEM_DEFAULT when that
 *  real folder is [systemDefault]'s, MOVED, TOO_MANY_ENTRIES or the system's. [systemDefault] is the folder as named,
 *  as the history and the setup named it in the links they wrote. */
export async function unlinkHarnessLinks(folder: string, systemDefault: string,
  io: HarnessLinksIo = { lstat, opendir, readlink, realpath, unlink, rmdir }): Promise<{ unlinked: number }> {
  const real = await answered(folder, () => io.realpath(folder))
  const look = (path: string): Promise<BigIntStats> => answeredAt(path, () => io.lstat(path, { bigint: true }))
  const own = await look(real)
  const standard = await answered(systemDefault, () => io.realpath(systemDefault)).catch(missingAsNull)
  if (await isSystemDefault(real, own, standard, io)) throw failure('SYSTEM_DEFAULT')

  // System default's prompts file is looked at once, and only for a history.jsonl here that is a file. One with no number
  // on its disk is no file id: every file there would have it.
  let shared: Promise<string | null> | undefined
  const sharedPrompts = (): Promise<string | null> => shared ??= answered(systemDefault,
    () => io.lstat(join(systemDefault, PROMPTS), { bigint: true }))
    .then((there) => there.isFile() && there.ino ? identity(there) : null, missingAsNull)

  /** Whether [name] went from the real folder, once that is still the one looked at: one put in its place since, by a
   *  setup or anyone, is no folder of this call's, and what it leads to is never touched. False: it was gone already. */
  const remove = async (name: string, link: boolean): Promise<boolean> => {
    const now = await look(real).catch(missingAsNull)
    if (!now?.isDirectory() || identity(now) !== identity(own)) throw failure('MOVED')
    const path = join(real, name)
    try {
      await onceFree(process.platform, async () => {
        try { await answeredAt(path, () => io.unlink(path)) } catch (error) {
          // Windows refuses to unlink a link to a folder, and takes it out as a folder: the link alone, never what is in it.
          if (!windows || !link || codeOf(error) !== 'EPERM') throw error
          await answeredAt(path, () => io.rmdir(path))
        }
      })
      return true
    } catch (error) { return missingAsNull(error) ?? false }
  }

  let unlinked = 0, read = 0
  const entries = await answeredAt(real, () => io.opendir(real), (late) => { void close(real, late) })
  try {
    for (let next = await answeredAt(real, () => entries.read()); next; next = await answeredAt(real, () => entries.read())) {
      // Counted as each is read, not once the folder is read whole: a call stopped by the bound has unlinked what came before.
      if (++read > HARNESS_LINKS_LIMITS.entries) throw failure('TOO_MANY_ENTRIES')
      const { name } = next, path = join(real, name)
      const entry = await look(path).catch(missingAsNull)
      if (entry?.isSymbolicLink()) {
        const text = await answeredAt(path, () => io.readlink(path)).catch(missingAsNull)
        if (text !== null && isHarnessTarget(real, text, name, systemDefault, standard) && await remove(name, true)) unlinked++
      } else if (name === PROMPTS && entry?.isFile() && identity(entry) === await sharedPrompts()) {
        // The record first: a call cut short between the two finds the link again, and finishes. With the link gone first, a
        // record left alone would stay for good, as a record with no link beside it is nobody's to take.
        await remove(PROMPTS_LINK, false)
        if (await remove(PROMPTS, false)) unlinked++
      }
    }
  } finally { await close(real, entries) }
  return { unlinked }
}

/** Whether [real], which [own] describes, is System default's folder, [standard] by its real path: by that, or by its place
 *  on its disk, as a folder can have two real paths (a Mac's data volume, a bind mount). */
async function isSystemDefault(real: string, own: BigIntStats, standard: string | null, io: HarnessLinksIo): Promise<boolean> {
  if (standard === null) return false
  if (same(standard, real)) return true
  const there = await answeredAt(standard, () => io.lstat(standard, { bigint: true })).catch(missingAsNull)
  return there !== null && own.ino !== 0n && identity(there) === identity(own)
}

/** Whether a link's [text], in the folder whose real path is [real], says [name] in System default's folder. A whole text
 *  is compared with that folder as named, [systemDefault], as the history and the setup write it; a junction's can begin
 *  with `\\?\`. The system follows a relative text from where the link really is, so it is made whole against [real] and
 *  compared with System default's real path, [standard]. */
function isHarnessTarget(real: string, text: string, name: string, systemDefault: string, standard: string | null): boolean {
  const whole = windows ? text.replace(/^\\\\\?\\/, '') : text
  if (isAbsolute(whole)) return same(resolve(whole), resolve(systemDefault, name))
  return standard !== null && same(resolve(real, whole), resolve(standard, name))
}

/** Windows' paths are one whatever their letter case. */
const same = (a: string, b: string): boolean => windows ? a.toLowerCase() === b.toLowerCase() : a === b
const identity = (stats: BigIntStats): string => `${stats.dev}:${stats.ino}`
const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? ''
const failure = (code: string): Error => Object.assign(new Error(code), { code })
const missingAsNull = (error: unknown): null => {
  if (codeOf(error) === 'ENOENT') return null
  throw error
}
