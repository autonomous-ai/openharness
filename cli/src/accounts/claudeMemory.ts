/**
 * Claude Code's auto-memory, one for the person whichever account an agent runs on (#5832). It is kept per project in
 * `projects/<project>/memory` of the folder Claude Code runs in, so an agent moved to an added account found an empty one
 * there. Each added account's memory folder is a link to System default's (a junction on Windows, which anybody may make):
 * two agents on two accounts then write one folder, as two on one account always did.
 *
 * A memory the account already holds joins System default's before the link takes its place, and System default's only
 * gains: a file it lacks comes, one of the same name with other words comes beside it, and its index gets the lines it
 * lacks at its end. Nothing there is written over, renamed or removed. The account's folder is then kept aside, whole.
 * Nothing but `projects/*\/memory` is read: no login, no conversation. The log says how many, never a name or a line.
 */
import { constants, type Dirent } from 'node:fs'
import { appendFile, copyFile, lstat, mkdir, open, readdir, realpath, rename, rmdir } from 'node:fs/promises'
import { join, parse } from 'node:path'
import { errorKind } from '../lib/log.js'
import { answered } from './answered.js'
import { hashOf, linesFrom, makeLink } from './files.js'

/** Past these, a project or a file stays as it is: memory is a few small notes, and a start reads no more than this. */
export const MEMORY_LIMITS = { projects: 2_000, files: 1_000, bytes: 1024 * 1024 }
const INDEX = 'MEMORY.md'
const ASIDE = 'memory.harness-before-link'
/** Names tried beside a file of the same name: `<name>.<account>.md`, then `.2` and on. */
const BESIDE_MAX = 9

export interface MemoryJoin { linked: number; joined: number; left: number }

/** Links [home]'s memory folders to [source]'s, System default's. [number]: the account's `Account <n>`, which names a file
 *  that comes beside one of the same name. Never rejects: a project it could not do is left as it was, and counted. */
export async function joinMemory({ home, source, number }: { home: string; source: string; number: number | null }): Promise<MemoryJoin> {
  const result: MemoryJoin = { linked: 0, joined: 0, left: 0 }
  const why = new Map<string, number>()
  const leave = (reason: string): void => { result.left++; why.set(reason, (why.get(reason) ?? 0) + 1) }
  let projects: string[] = []
  try {
    // A folder that does not answer, as a network volume's, is asked no more this time (answered.ts).
    const [theirs, mine] = [await projectsWithMemory(source, false), await projectsWithMemory(home, true)]
    projects = [...new Set([...theirs, ...mine])].slice(0, MEMORY_LIMITS.projects)
  } catch (error) { leave(errorKind(error)) }
  for (const project of projects) {
    try {
      const done = await joinProject(join(home, 'projects', project), join(source, 'projects', project, 'memory'), number)
      if (typeof done === 'string') leave(done)
      else if (done) { result.linked++; if (done.joined) result.joined++ }
    } catch (error) { leave(errorKind(error)) }
  }
  if (result.linked || result.left) {
    const reasons = [...why].map(([reason, count]) => ` · ${reason}${count > 1 ? ` ×${count}` : ''}`).join('')
    console.log(`[accounts] claude memory · linked ${result.linked} · joined ${result.joined}${result.left ? ` · left ${result.left}${reasons}` : ''}`)
  }
  return result
}

/** The projects of [folder] whose memory is a folder; with [real], only one that is no link. */
async function projectsWithMemory(folder: string, real: boolean): Promise<string[]> {
  const projects = await answered(folder, () => entries(join(folder, 'projects')))
  const found: string[] = []
  for (const project of projects.slice(0, MEMORY_LIMITS.projects)) {
    if (!project.isDirectory()) continue
    const memory = await lstat(join(folder, 'projects', project.name, 'memory')).catch(() => null)
    if (memory?.isDirectory() || (!real && memory?.isSymbolicLink())) found.push(project.name)
  }
  return found
}

/** The link at [project]'s memory, to [target]. True when made, with what joined first; false when it was there already;
 *  why not, as a reason for the log. */
async function joinProject(project: string, target: string, number: number | null): Promise<{ joined: boolean } | false | string> {
  const memory = join(project, 'memory')
  const there = await lstat(memory).catch(() => null)
  if (there?.isSymbolicLink()) {
    const [leads, wanted] = await Promise.all([realpath(memory).catch(() => null), realpath(target).catch(() => null)])
    return leads !== null && leads === wanted ? false : 'its own link'
  }
  if (there && !there.isDirectory()) return 'not a folder'
  let joined = false
  if (there) {
    const files = await entries(memory)
    if (files.length > MEMORY_LIMITS.files) return 'too many files'
    if (files.some((file) => !file.isFile())) return 'holds a folder'
    for (const file of files) {
      if ((await lstat(join(memory, file.name))).size > MEMORY_LIMITS.bytes) return 'a file too large'
    }
    if (files.length) {
      await mkdir(target, { recursive: true, mode: 0o700 })
      // The index first: the lines it brings come before those of the files that come in beside.
      for (const file of files.sort((a, b) => Number(b.name === INDEX) - Number(a.name === INDEX) || (a.name < b.name ? -1 : 1))) {
        joined = await joinFile(join(memory, file.name), target, file.name, number) || joined
      }
      // Kept, whole: what an agent wrote there meanwhile is in it.
      await rename(memory, await asideOf(project))
    } else await rmdir(memory)
  }
  await mkdir(project, { recursive: true, mode: 0o700 })
  await makeLink(target, memory, true)
  return { joined }
}

/** [from] into [folder] as [name], or beside it; the index by its lines. True when something was added. */
async function joinFile(from: string, folder: string, name: string, number: number | null): Promise<boolean> {
  if (name === INDEX) {
    if (await linesOrNone(join(folder, INDEX)) === null) return copyNew(from, join(folder, INDEX))
    return indexed(folder, await linesOrNone(from) ?? [])
  }
  const hash = await hashOf(from)
  for (const each of besides(name, number)) {
    const found = await hashOf(join(folder, each)).catch(missingAsNull)
    const copied = found === null && await copyNew(from, join(folder, each))
    if (!copied && found !== hash) continue
    // One beside another of its name is in no index: a line of its own there, or it is kept and forgotten.
    const listed = each !== name && await indexed(folder, [`- [${each}](${each}) — from ${number === null ? 'an added account' : `Account ${number}`}`])
    return copied || listed
  }
  throw Object.assign(new Error('no name beside it'), { code: 'EEXIST' })
}

/** [lines] that [folder]'s index lacks, added at its end; the index made with them when there is none. True when any. */
async function indexed(folder: string, lines: string[]): Promise<boolean> {
  const own = await linesOrNone(join(folder, INDEX)) ?? []
  const lacked = lines.filter((line) => !own.includes(line))
  if (!lacked.length) return false
  // A break first, for an index whose last line has none: the next line must not join it.
  const ended = !own.length || await endsWithBreak(join(folder, INDEX))
  await appendFile(join(folder, INDEX), `${ended ? '' : '\n'}${lacked.join('\n')}\n`)
  return true
}

/** A copy that never takes the place of a file there. */
async function copyNew(from: string, to: string): Promise<boolean> {
  await copyFile(from, to, constants.COPYFILE_EXCL)
  return true
}

function besides(name: string, number: number | null): string[] {
  const { name: stem, ext } = parse(name), mark = number ?? 'account'
  return [name, ...Array.from({ length: BESIDE_MAX }, (_, index) => `${stem}.${mark}${index ? `.${index + 1}` : ''}${ext}`)]
}

/** The lines of [path] that say something, or null when it is not there. A line over 1 MiB is no line of an index. */
async function linesOrNone(path: string): Promise<string[] | null> {
  const lines: string[] = []
  try {
    for await (const line of linesFrom(path, 0)) if (line !== null && line.trim()) lines.push(line.trimEnd())
  } catch (error) { return missingAsNull(error) }
  return lines
}

/** Whether [path]'s last byte is a line break: one byte read, at its end. */
async function endsWithBreak(path: string): Promise<boolean> {
  const handle = await open(path, 'r')
  try {
    const { size } = await handle.stat()
    const last = Buffer.alloc(1)
    return size > 0 && (await handle.read(last, 0, 1, size - 1)).bytesRead === 1 && last[0] === 0x0a
  } finally { await handle.close() }
}

const missingAsNull = (error: unknown): null => {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
  throw error
}

async function asideOf(project: string): Promise<string> {
  for (let index = 0; ; index++) {
    const name = join(project, index ? `${ASIDE}.${index + 1}` : ASIDE)
    if (!await lstat(name).catch(() => null)) return name
  }
}

async function entries(folder: string): Promise<Dirent[]> {
  return readdir(folder, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []
    throw error
  })
}
