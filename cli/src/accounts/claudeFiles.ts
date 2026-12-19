/**
 * The files of one Claude Code conversation, each in the same place in both accounts' folders (copy.ts): its transcript, with
 * its subagents' and its large results beside it, its task list, and the earlier versions of the files it changed. An agent
 * that goes on without those can't message an earlier subagent, see its tasks or take code back.
 *
 * Nothing else of the folder can come with them, as its login is in there too: the id has to be one, the transcript has to
 * be in its place, and a link in the conversation's own folders is left out. Claude Code makes none there. Brought as a link,
 * both accounts would write in one file; brought as what it leads to, it could be anything. The folders those are in may be
 * links: people keep them on another disk.
 */
import type { Stats } from 'node:fs'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { answered, answeredAt, leadsTo } from './answered.js'
import { orNothing, type SessionFile, type SessionFiles } from './copy.js'
import { readSettings } from './files.js'

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const BESIDE = ['subagents', 'tool-results']
const TASK = /^\d+\.json$/
const HIGHEST_REMOVED = '.highwatermark'
/** Looked at in each of a conversation's three folders. */
const MOST = 10_000
/** What a copy that was cut short left (files.ts). To bring it would write where the copy of its whole file does. */
const HALF = '.harness-part'

/** The files of [sessionId], from the account folder [home] into [into], which is there. Rejects for what is not that
 *  conversation's transcript, and when a folder can't be read or doesn't answer, or the tasks are on a disk that isn't
 *  there: the copy has failed then, with nothing written. */
export async function claudeFiles(home: string, into: string, transcriptPath: string, sessionId: string): Promise<SessionFiles> {
  const transcript = `${sessionId}.jsonl`, project = dirname(resolve(transcriptPath))
  if (!SESSION_ID.test(sessionId) || basename(transcriptPath) !== transcript) throw notTheSession()
  // One that is gone is not made again.
  await realOf(into)
  if (await realOf(dirname(project)) !== await realOf(join(home, 'projects'))) throw notTheSession()
  /** A folder of both, by every link on its way. */
  const inBoth = async (folder: string): Promise<SessionFile> => ({ from: await leadsTo(join(home, folder)), to: await leadsTo(join(into, folder)) })
  const inEach = ({ from, to }: SessionFile, path: string): SessionFile => ({ from: join(from, path), to: join(to, path) })

  const others: SessionFile[] = []
  const left = new Map<string, number>()
  const leave = (why: string, count = 1): void => { left.set(why, (left.get(why) ?? 0) + count) }
  const chats = await inBoth(join('projects', basename(project)))
  const tasks = await inBoth('tasks')
  // A link that leads nowhere is a disk that isn't there now. Gone on without them, the agent would number its tasks from 1
  // again, and as it comes back those it removed there would pass for these (`doneTasks`).
  const named = join(await leadsTo(home), 'tasks')
  if (await whatIs(named)) await realOf(named)
  for (const [folder, only] of [[chats, BESIDE], [tasks], [await inBoth('file-history')]] as const) {
    const paths = [sessionId]
    // It grows as the folders in it are read.
    for (const [looked, path] of paths.entries()) {
      if (looked === MOST) {
        leave(`past ${MOST} files`, paths.length - looked)
        break
      }
      const file = inEach(folder, path), { from, to } = file
      const there = await whatIs(from)
      if (there?.isFile()) {
        if (!path.endsWith(HALF)) others.push(file)
      } else if (there?.isDirectory()) {
        // A link there leads out of the conversation's folder too.
        const place = await whatIs(to)
        if (place && !place.isDirectory()) leave('no folder there')
        else {
          // The engine's locks on its tasks are folders that come and go.
          const inside = path === sessionId && only ? only : await orNothing(answeredAt(from, () => readdir(from))) ?? []
          for (const name of inside) paths.push(join(path, name))
        }
      } else if (there) leave(there.isSymbolicLink() ? 'link' : 'no file')
    }
  }
  if (left.size) console.log(`[accounts] claude session · left out ${[...left].map(([why, count]) => `${why} ${count}`).join(', ')}`)
  return { transcript: inEach(chats, transcript), others, done: await doneTasks(inEach(tasks, sessionId)), isTalk }
}

/** The tasks that only the other account's folder has and that are known to be done. Claude Code removes the file of one that is
 *  deleted, and all of them soon after the last is done: with those there again, the agent could do them again. It keeps the
 *  folder then, and in it the highest number it removed (2.1.353).
 *
 *  Without that number nothing says that one was removed here: the folder can be gone, or be on a disk that isn't there, and an
 *  empty one can have been made anew. Each there stays then: a done one that comes back is shown again, where an open one that
 *  is removed is lost. */
async function doneTasks({ from, to }: SessionFile): Promise<string[]> {
  const [ours, theirs] = [await whatIs(from), await whatIs(to)]
  // What a link leads to is not looked at, here or there.
  if (!ours?.isDirectory() || !theirs?.isDirectory()) return []
  // Read before the names: a task made after it has a higher number, so one made between the two looks at a folder of both
  // accounts doesn't pass for a done one.
  const removed = Number(await orNothing(readSettings(join(from, HIGHEST_REMOVED))))
  const left = await orNothing(answeredAt(from, () => readdir(from)))
  if (!left) return []
  const open = new Set(left)
  return (await orNothing(answeredAt(to, () => readdir(to, { withFileTypes: true }))) ?? [])
    .filter((entry) => entry.isFile() && TASK.test(entry.name) && parseInt(entry.name, 10) <= removed && !open.has(entry.name)).map(({ name }) => join(to, name))
}

const whatIs = (path: string): Promise<Stats | undefined> => orNothing(answeredAt(path, () => lstat(path)))
const realOf = (path: string): Promise<string> => answered(path, () => realpath(path))
const notTheSession = (): Error => Object.assign(new Error('NOT_THE_SESSION'), { code: 'NOT_THE_SESSION' })

/** A prompt, an answer and a result each have a `uuid`. What Claude Code adds as it ends has none: the last prompt, the
 *  modes, the session's owner and the like (2.1.351). A line that can't be read can be half a turn. */
function isTalk(line: string): boolean {
  if (!line.trim()) return false
  try { return (JSON.parse(line) as { uuid?: unknown } | null)?.uuid !== undefined } catch { return true }
}
