import { constants, watch, type FSWatcher } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { observedAgentId } from './hosts/observed.js'
import { CodexAppThreads } from './hosts/codexAppThreads.js'

// Both CLIs also save messages typed by Harness to their input histories. Only identity and time
// survive a read. Bound the first read, then read just the bytes appended since the last change.
const TAIL = 1024 * 1024
const MAX_SESSIONS = 1000
type Prompt = { id: string; at: number; cwd?: string }
export type Times = Map<string, Prompt>

// The two forms are the introduction and the short envelope in messages/model.ts.
// A quoted message inside a person's own prompt must not suppress that prompt.
export function personalPrompt(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const text = value.trimStart()
  return !!text && !/^(?:\[Harness\]|\[m[0-9a-z]{7} from [^\r\n]{1,640} · [^\r\n]{1,128} · [^\r\n]{1,640}\]|<(?:hook_prompt|codex_delegation|teammate-message|task-notification|system-reminder)\b)/i.test(text)
}

export function watchPrompts(
  home: string,
  engine: 'codex' | 'claude',
  update: (times: Times) => void,
  log: (line: string) => void,
) {
  const path = join(home, '.' + engine, 'history.jsonl')
  const codex = engine === 'codex' ? new CodexAppThreads(join(home, '.codex')) : undefined
  const times: Times = new Map()
  let offset = 0,
    reading = false,
    again = false,
    closed = false
  let watcher: FSWatcher | undefined
  const unavailable = () => log('chief prompt history unavailable for ' + engine)
  const read = async () => {
    if (closed) return
    if (reading) {
      again = true
      return
    }
    reading = true
    try {
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const stat = await file.stat()
        if (!stat.isFile() || (process.getuid && stat.uid !== process.getuid())) return
        if (offset > stat.size) {
          times.clear()
          offset = 0
        }
        const start = Math.max(offset, stat.size - TAIL)
        const bytes = Buffer.alloc(stat.size - start)
        if (!bytes.length) return
        const n = (await file.read(bytes, 0, bytes.length, start)).bytesRead
        if (closed) return
        const end = bytes.subarray(0, n).lastIndexOf(10) + 1
        if (!end) return
        const rows = bytes.toString('utf8', 0, end).split('\n')
        if (start > offset) rows.shift()
        offset = start + end
        let needIndex = false
        for (const line of rows) {
          if (!line) continue
          let row
          try {
            row = JSON.parse(line)
          } catch {
            continue
          }
          if (!personalPrompt(engine === 'codex' ? row?.text : row?.display)) continue
          const id = engine === 'codex' ? row?.session_id : row?.sessionId
          const at = engine === 'codex' ? row?.ts * 1000 : row?.timestamp
          if (
            typeof id !== 'string' ||
            !id ||
            id.length > 128 ||
            !Number.isSafeInteger(at) ||
            at <= 0 ||
            at > Date.now()
          )
            continue
          const previous = times.get(id)
          if (previous && previous.at >= at) continue
          times.delete(id)
          const cwd = engine === 'claude' && typeof row.project === 'string' && row.project.length <= 4096
            ? row.project : previous?.cwd
          if (!cwd) needIndex = true
          times.set(id, { id: previous?.id ?? observedAgentId(engine, id), at, cwd })
          if (times.size > MAX_SESSIONS) times.delete(times.keys().next().value!)
        }
        if (codex && needIndex) {
          const index = codex.recent()
          if (index.ok) {
            for (const thread of index.kept) {
              const prompt = times.get(thread.id)
              if (prompt) prompt.cwd = thread.cwd
            }
          }
        }
        update(times)
      } finally {
        await file.close()
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') unavailable()
    } finally {
      reading = false
      if (again) {
        again = false
        void read()
      }
    }
  }
  try {
    watcher = watch(path, { persistent: false }, () => void read())
    watcher.on('error', unavailable)
    void read()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') unavailable()
  }
  return () => {
    closed = true
    watcher?.close()
    times.clear()
  }
}
