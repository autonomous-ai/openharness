import { chmodSync, existsSync, realpathSync, statSync, type BigIntStats } from 'fs'
import { appendFile, mkdir, mkdtemp, open, rename, rm, stat, symlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { openTranscript, TranscriptRefused, transcriptRealpath, transcriptStat } from '../engines/kit/transcriptOpen.js'
import type { AgentEngine } from '../engines/types.js'
import { stampOf } from '../engines/worker/liveFiles.js'
import type { PathToWatchDeps } from '../lib/pathToWatch.js'
import { transcriptWaits } from '../lib/transcriptWaits.js'
import { inChild } from '../testing/inChild.js'
import { inoHandle, LARGE_INO } from '../testing/largeFileId.js'
import { notAFile } from '../testing/notAFile.js'
import { FOLLOW_BATCH, FOLLOW_HOT_MS, FOLLOW_QUIET_MS, FOLLOW_TICK_MS, HOLD_TIMEOUT_MS, SAME_TRANSCRIPT_MS, sameTranscript, Watcher, type HistoryEvent, type LineEvent, type RewrittenEvent, type TailHold } from './watcher.js'

/** Each path chokidar is given to watch, its own walk up to a missing file's folder too. */
const added = vi.hoisted(() => [] as string[])
/** Each folder that reaches fs.watch: asked below the guard (lib/pathToWatch.ts), which wraps chokidar's ask later. */
const folders = vi.hoisted(() => [] as string[])
/** What chokidar hears of a file. `writes` off: no write to it, as Windows' watch of a file another process holds open
 *  (docs/windows-rules.md), though chokidar still says it added it. `adds` off: not even that it is there. */
const hears = vi.hoisted(() => ({ writes: true, adds: true }))
vi.mock('chokidar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('chokidar')>()
  const watch = ((...args: Parameters<typeof actual.watch>) => {
    const watcher = actual.watch(...args)
    const handler = watcher._nodeFsHandler, next = handler._watchWithNodeFs.bind(handler)
    handler._watchWithNodeFs = (path, listener) => {
      const info = statSync(path, { throwIfNoEntry: false })
      if (info?.isDirectory()) folders.push(path)
      if (!hears.writes && info?.isFile()) return undefined
      return next(path, listener)
    }
    const add = watcher.add.bind(watcher)
    watcher.add = (paths, ...rest) => {
      added.push(...[paths].flat())
      return hears.adds ? add(paths, ...rest) : watcher
    }
    return watcher
  }) as typeof actual.watch
  return { ...actual, watch, default: { ...actual.default, watch } }
})
/** Each real-path look of a transcript: counted, and held back, by the cases of a file named another way (#6088). */
vi.mock('../engines/kit/transcriptOpen.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../engines/kit/transcriptOpen.js')>()
  return { ...actual, transcriptRealpath: vi.fn(actual.transcriptRealpath) }
})
/** This computer, unless a case says Windows. */
const toWatch = vi.hoisted(() => ({ deps: undefined as PathToWatchDeps | undefined }))
vi.mock('../lib/pathToWatch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/pathToWatch.js')>()
  return { ...actual, pathToWatch: (path: string) => actual.pathToWatch(path, toWatch.deps) }
})

const cleanup: string[] = []
/** The real one, for a wait on fake timers that must not move their clock. */
const realTimeout = setTimeout

/** Waits for what a timer delivers — a released hold's read, an expired hold — however slow the machine. */
const until = async (what: string, test: () => boolean, ms = 10_000): Promise<void> => {
  const deadline = Date.now() + ms
  while (!test()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

afterEach(async () => {
  toWatch.deps = undefined
  hears.writes = hears.adds = true
  added.length = 0
  folders.length = 0
  await Promise.all(cleanup.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('Watcher.pollAll', () => {
  it('drains every registered transcript to EOF without waiting for chokidar', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machine-watcher-'))
    cleanup.push(dir)
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, '{"n":1}\n')
    const watcher = new Watcher()
    const lines: string[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath })
    await appendFile(transcriptPath, '{"n":2}\n{"n":3}\n')

    await watcher.pollAll()

    expect(lines).toEqual(['{"n":2}', '{"n":3}'])
    await watcher.stop()
  })

  it('replays only the changed Cursor suffix when a trailing turn sentinel is replaced', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machine-cursor-watcher-'))
    cleanup.push(dir)
    const transcriptPath = join(dir, 'session.jsonl')
    const user = '{"role":"user","message":{"content":[{"type":"text","text":"hi"}]}}'
    const assistant = '{"role":"assistant","message":{"content":[{"type":"text","text":"hello"}]}}'
    const ended = '{"type":"turn_ended","status":"completed"}'
    await writeFile(transcriptPath, `${user}\n${ended}\n`)
    const watcher = new Watcher()
    const lines: string[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    await watcher.addSession({ sessionId: 's1', engine: 'cursor', transcriptPath })

    await writeFile(transcriptPath, `${user}\n${assistant}\n`)
    await watcher.pollSession('s1')
    await appendFile(transcriptPath, `${ended}\n`)
    await watcher.pollSession('s1')

    expect(lines).toEqual([assistant, ended])
    await watcher.stop()
  })

  it('can emit an existing Cursor transcript from the start for first-turn discovery', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machine-cursor-first-turn-'))
    cleanup.push(dir)
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, '{"n":1}\n{"n":2}\n')
    const watcher = new Watcher()
    const lines: string[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))

    await watcher.addSession(
      { sessionId: 's1', engine: 'cursor', transcriptPath },
      { fromStart: true },
    )
    await watcher.pollSession('s1')

    expect(lines).toEqual(['{"n":1}', '{"n":2}'])
    await watcher.stop()
  })

  it('emits a file-backed transcript from the start when nothing was folded', async () => {
    // The generic byte-tail branch, which every JSONL engine uses. `fromStart` was only ever covered for
    // cursor, and the gap was live: pi's agent is discovered the moment the engine starts but its session
    // file only materialises once the first answer is written, so the re-attach that finally brought the
    // path tailed from the file's END and the whole first turn — prompt, tools and answer — was read as
    // history that never reached web or device.
    const dir = await mkdtemp(join(tmpdir(), 'machine-first-turn-'))
    cleanup.push(dir)
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, '{"a":1}\n{"a":2}\n{"a":3}\n')
    const watcher = new Watcher()
    const lines: string[] = []
    const history: string[][] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    watcher.on('history', (batch: HistoryEvent) => history.push(batch.lines.map((l) => l.text)))

    await watcher.addSession({ sessionId: 'p1', engine: 'pi', transcriptPath }, { fromStart: true })
    await watcher.pollSession('p1')

    // Everything that was on disk when the tail was placed arrives as ONE history batch, so the
    // consumer can tell a prompt already answered from the one turn that may still be running; what
    // is appended afterwards is live, line by line.
    expect(history).toEqual([['{"a":1}', '{"a":2}', '{"a":3}']])
    expect(lines).toEqual([])
    await appendFile(transcriptPath, '{"a":4}\n')
    await watcher.pollSession('p1')
    expect(lines).toEqual(['{"a":4}'])
    expect(history).toHaveLength(1)
    await watcher.stop()
  })

  it('reads a file that shrank under it as history, not as a conversation happening now', async () => {
    // The untrusted-producer version of the repair case below: a transcript rewritten in place by
    // something that never called setTail. The old behaviour re-emitted the whole file as live — on
    // prod that was one agent credited with 42 turns in a single second.
    const dir = await mkdtemp(join(tmpdir(), 'machine-shrink-'))
    cleanup.push(dir)
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, '{"t":1}\n{"t":2}\n{"t":3}\n')
    const watcher = new Watcher()
    const lines: string[] = []
    const history: string[][] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    watcher.on('history', (batch: HistoryEvent) => history.push(batch.lines.map((l) => l.text)))

    await watcher.addSession({ sessionId: 'x1', engine: 'pi', transcriptPath })
    await watcher.pollSession('x1')
    expect(lines).toEqual([])

    await writeFile(transcriptPath, '{"t":1}\n{"t":2}\n') // shorter than the tail's cursor
    await watcher.pollSession('x1')
    expect(history).toEqual([['{"t":1}', '{"t":2}']])
    expect(lines).toEqual([])

    await appendFile(transcriptPath, '{"t":4}\n')
    await watcher.pollSession('x1')
    expect(lines).toEqual(['{"t":4}'])
    expect(history).toHaveLength(1)
    await watcher.stop()
  })

  it('splits one chunk into its historical prefix and its live rest', async () => {
    // A `fromStart` tail placed on a file that grows before the first read: the bytes below the
    // cursor's placement are history, the bytes appended since are not, and they arrive in the
    // same read. The split is by byte position, so a multi-byte line cannot shift it.
    const dir = await mkdtemp(join(tmpdir(), 'machine-split-'))
    cleanup.push(dir)
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, '{"h":"xin chào"}\n{"h":2}\n')
    const watcher = new Watcher()
    const lines: string[] = []
    const history: string[][] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    watcher.on('history', (batch: HistoryEvent) => history.push(batch.lines.map((l) => l.text)))

    await watcher.addSession({ sessionId: 's1', engine: 'pi', transcriptPath }, { fromStart: true })
    await appendFile(transcriptPath, '{"live":3}\n')
    await watcher.pollSession('s1')

    expect(history).toEqual([['{"h":"xin chào"}', '{"h":2}']])
    expect(lines).toEqual(['{"live":3}'])
    await watcher.stop()
  })

  it('still starts at the end by default, so a resumed session does not replay', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machine-resume-'))
    cleanup.push(dir)
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, '{"old":1}\n{"old":2}\n')
    const watcher = new Watcher()
    const lines: string[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))

    await watcher.addSession({ sessionId: 'p2', engine: 'pi', transcriptPath })
    await watcher.pollSession('p2')
    expect(lines).toEqual([])

    await writeFile(transcriptPath, '{"old":1}\n{"old":2}\n{"new":3}\n')
    await watcher.pollSession('p2')
    expect(lines).toEqual(['{"new":3}'])
    await watcher.stop()
  })

  it('does not replay a rollout repaired (shrunk) in place once the tail is re-synced', async () => {
    // The Codex resume reasoning-id repair rewrites the rollout to a SHORTER file before the engine
    // relaunches. Without moving the tail, the next read sees size < offset, treats the shrink as a
    // truncation, resets to 0, and re-emits the whole conversation into the live normalizer. setTail
    // pins the offset to the repaired length so only the resumed turn is read.
    const dir = await mkdtemp(join(tmpdir(), 'machine-repair-'))
    cleanup.push(dir)
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, '{"meta":1}\n{"reasoning":"msg_bad_id"}\n{"answer":1}\n')
    const watcher = new Watcher()
    const lines: string[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))

    await watcher.addSession({ sessionId: 'c1', engine: 'codex', transcriptPath })
    await watcher.pollSession('c1')
    expect(lines).toEqual([])

    const repaired = '{"meta":1}\n{"reasoning":""}\n{"answer":1}\n' // shorter: the stale id was stripped
    await writeFile(transcriptPath, repaired)
    watcher.setTail('c1', Buffer.byteLength(repaired))
    await watcher.pollSession('c1')
    expect(lines).toEqual([]) // the repaired history is NOT re-emitted

    await appendFile(transcriptPath, '{"resumed":2}\n')
    await watcher.pollSession('c1')
    expect(lines).toEqual(['{"resumed":2}']) // only the resumed engine's new turn
    await watcher.stop()
  })

  it('setTail is a harmless no-op for a session that is not registered', async () => {
    // The post-reboot restore path repairs the rollout before it re-attaches the tail, so there is
    // nothing to move — this must not throw.
    const watcher = new Watcher()
    expect(() => watcher.setTail('never-registered', 123)).not.toThrow()
    await watcher.stop()
  })
})

describe('Watcher.addSession fromOffset', () => {
  const setup = async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machine-watcher-offset-'))
    cleanup.push(dir)
    const transcriptPath = join(dir, 'session.jsonl')
    const watcher = new Watcher()
    const lines: string[] = []
    const history: string[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    watcher.on('history', (event: HistoryEvent) => history.push(...event.lines.map((line) => line.text)))
    return { transcriptPath, watcher, lines, history }
  }

  it('tails from where the attach stopped reading, so a record written meanwhile is streamed live', async () => {
    const { transcriptPath, watcher, lines, history } = await setup()
    await writeFile(transcriptPath, '{"n":1}\n{"n":2}\n')
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath }, { fromOffset: 8 })
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"n":2}'])
    expect(history).toEqual([])
    await watcher.stop()
  })

  it('starts at the new end when the file shrank since the attach read it', async () => {
    const { transcriptPath, watcher, lines } = await setup()
    await writeFile(transcriptPath, '{"n":1}\n')
    await watcher.addSession({ sessionId: 's1', engine: 'claude', transcriptPath }, { fromOffset: 500 })
    await appendFile(transcriptPath, '{"n":2}\n')
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"n":2}'])
    await watcher.stop()
  })

  it('lets fromStart win, reading the existing content as history', async () => {
    const { transcriptPath, watcher, lines, history } = await setup()
    await writeFile(transcriptPath, '{"n":1}\n{"n":2}\n')
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath }, { fromStart: true, fromOffset: 8 })
    await watcher.pollSession('s1')
    expect(history).toEqual(['{"n":1}', '{"n":2}'])
    expect(lines).toEqual([])
    await watcher.stop()
  })
})

describe('Watcher.hold and release', () => {
  const tailed = async (content: string | Buffer) => {
    const dir = await mkdtemp(join(tmpdir(), 'machine-watcher-hold-'))
    cleanup.push(dir)
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, content)
    const watcher = new Watcher()
    const lines: string[] = []
    const history: string[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    watcher.on('history', (event: HistoryEvent) => history.push(...event.lines.map((line) => line.text)))
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath })
    return { transcriptPath, watcher, lines, history }
  }

  it('stops delivery where the next line starts, a carried partial line included, and resumes from a given byte', async () => {
    const { transcriptPath, watcher, lines } = await tailed('{"n":1}\n')
    await appendFile(transcriptPath, '{"n":2}\n{"n":')
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"n":2}'])
    const hold = (await watcher.hold('s1', transcriptPath))!
    expect(hold.offset).toBe(16)
    await appendFile(transcriptPath, '3}\n{"n":4}\n')
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(lines).toEqual(['{"n":2}'])
    hold.release(24)
    hold.release(0)
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"n":2}', '{"n":4}'])
    await watcher.stop()
  })

  it('counts a partial line in bytes, a character split between two reads included, and decodes it whole', async () => {
    const { transcriptPath, watcher, lines } = await tailed('{"n":1}\n')
    const accented = Buffer.from('{"a":"é漢"}\n')
    await appendFile(transcriptPath, accented.subarray(0, 9))
    await watcher.pollSession('s1')
    expect(lines).toEqual([])
    const hold = (await watcher.hold('s1', transcriptPath))!
    expect(hold.offset).toBe(8)
    hold.release()
    await appendFile(transcriptPath, accented.subarray(9))
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"a":"é漢"}'])
    await watcher.stop()
  })

  it('keeps its own position when released without one, and delivers what arrived while held', async () => {
    const { transcriptPath, watcher, lines } = await tailed('')
    const hold = (await watcher.hold('s1', transcriptPath))!
    await appendFile(transcriptPath, '{"n":1}\n')
    hold.release()
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"n":1}'])
    await watcher.stop()
  })

  it('stays held until every hold is released, and a drain waits for that', async () => {
    const { transcriptPath, watcher, lines } = await tailed('')
    const first = (await watcher.hold('s1', transcriptPath))!
    const second = (await watcher.hold('s1', transcriptPath))!
    await appendFile(transcriptPath, '{"n":1}\n')
    let drained = false
    const drain = watcher.pollSession('s1').then(() => { drained = true })
    first.release()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(drained).toBe(false)
    expect(lines).toEqual([])
    second.release()
    await drain
    expect(lines).toEqual(['{"n":1}'])
    await watcher.stop()
  })

  it('lets go of a hold an attach never releases, says so, and lets a late release change nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { transcriptPath, watcher, lines } = await tailed('')
      const hold = (await watcher.hold('s1', transcriptPath, 40))!
      expect(hold.expired).toBe(false)
      await appendFile(transcriptPath, '{"n":1}\n')
      await until('the hold to let go and its read to deliver', () => lines.length > 0)
      expect(warn).toHaveBeenCalledOnce()
      expect(hold.expired).toBe(true)
      expect(lines).toEqual(['{"n":1}'])
      // The attach finishing late: where its read stopped is behind what was delivered since.
      hold.release(0)
      await appendFile(transcriptPath, '{"n":2}\n')
      await watcher.pollSession('s1')
      expect(lines).toEqual(['{"n":1}', '{"n":2}'])
      await watcher.stop()
    } finally { warn.mockRestore() }
  })

  it('keeps the position a repair moved the tail to while it was held', async () => {
    const { transcriptPath, watcher, lines, history } = await tailed(`{"n":1,"r":"${'x'.repeat(200)}"}\n{"n":2}\n`)
    const hold = (await watcher.hold('s1', transcriptPath))!
    // The Codex resume repair shrinks the rollout in place and pins the tail to its new end.
    const repaired = '{"n":1}\n{"n":2}\n'
    await writeFile(transcriptPath, repaired)
    watcher.setTail('s1', Buffer.byteLength(repaired))
    await appendFile(transcriptPath, '{"n":3}\n')
    hold.release(hold.offset)
    await watcher.pollSession('s1')
    expect({ lines, history }).toEqual({ lines: ['{"n":3}'], history: [] })
    await watcher.stop()
  })

  it('drains through a hold that lands during its read, once the hold lets go', async () => {
    const { transcriptPath, watcher, lines } = await tailed('')
    await appendFile(transcriptPath, '{"n":1}\n')
    const reading = watcher.pollAll()
    let drained = false
    // A drain asked for while that read runs (the Stop hook's), then a reset attach takes the tail.
    const drain = watcher.pollSession('s1').then(() => { drained = true })
    const held = watcher.hold('s1', transcriptPath)
    await appendFile(transcriptPath, '{"n":2}\n')
    await reading
    const hold = (await held)!
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(drained).toBe(false)
    hold.release()
    await drain
    expect(lines).toEqual(['{"n":1}', '{"n":2}'])
    await watcher.stop()
  })

  it('ends a drain waiting on a hold when the session is removed, or the watcher stops', async () => {
    for (const end of ['remove', 'stop'] as const) {
      const { transcriptPath, watcher } = await tailed('')
      const hold = (await watcher.hold('s1', transcriptPath))!
      const drain = watcher.pollSession('s1')
      if (end === 'remove') await watcher.removeSession('s1')
      else await watcher.stop()
      await drain
      hold.release()
      await watcher.stop()
    }
  })

  it('says which file it tails for a session', async () => {
    const { transcriptPath, watcher } = await tailed('')
    expect(watcher.tails('s1', transcriptPath)).toBe(true)
    expect(watcher.tails('s1', `${transcriptPath}.other`)).toBe(false)
    expect(watcher.tails('nobody', transcriptPath)).toBe(false)
    await watcher.removeSession('s1')
    expect(watcher.tails('s1', transcriptPath)).toBe(false)
    await watcher.stop()
  })

  it('stops a read in progress that more data would keep going, at the hold', async () => {
    const { transcriptPath, watcher, lines } = await tailed('')
    await appendFile(transcriptPath, '{"n":1}\n')
    const reading = watcher.pollAll()
    const held = watcher.hold('s1', transcriptPath)
    // Asks for another read while the first is running: without the hold the read would loop on.
    const another = watcher.pollAll()
    await appendFile(transcriptPath, '{"n":2}\n')
    await reading
    const hold = (await held)!
    await another
    expect(lines).toEqual(['{"n":1}'])
    hold.release()
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"n":1}', '{"n":2}'])
    await watcher.stop()
  })

  it('reads again when more is asked for during a read', async () => {
    const { transcriptPath, watcher, lines } = await tailed('')
    await appendFile(transcriptPath, '{"n":1}\n')
    const reading = watcher.pollSession('s1')
    const another = watcher.pollAll()
    await appendFile(transcriptPath, '{"n":2}\n')
    await reading
    await another
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"n":1}', '{"n":2}'])
    await watcher.stop()
  })

  it('skips blank lines and line endings in a live read', async () => {
    const { transcriptPath, watcher, lines } = await tailed('')
    await appendFile(transcriptPath, '\n  \r\n{"n":1}\r\n\n{"n":2}\n')
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"n":1}', '{"n":2}'])
    await watcher.stop()
  })

  it('waits out a read in progress, and that read stops at the hold', async () => {
    const { transcriptPath, watcher, lines } = await tailed('')
    await appendFile(transcriptPath, '{"n":1}\n')
    const reading = watcher.pollAll()
    const held = watcher.hold('s1', transcriptPath)
    await appendFile(transcriptPath, '{"n":2}\n')
    await reading
    const hold = (await held)!
    // The read in progress stops at the hold: everything before the hold's offset has been delivered,
    // and nothing after it. Where that is depends on whether the read had already reached the second
    // line (on a slow disk it has; CI saw it once), and either way nothing is lost or sent twice.
    expect([8, 16]).toContain(hold.offset)
    expect(Buffer.byteLength(lines.map((line) => `${line}\n`).join(''))).toBe(hold.offset)
    hold.release()
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"n":1}', '{"n":2}'])
    await watcher.stop()
  })

  it('cancels a read that was only scheduled, and reads it after release', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machine-watcher-hold-'))
    cleanup.push(dir)
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, '{"n":1}\n{"n":2}\n')
    const watcher = new Watcher()
    const lines: string[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath }, { fromOffset: 8 })
    const hold = (await watcher.hold('s1', transcriptPath))!
    expect(hold.offset).toBe(8)
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(lines).toEqual([])
    hold.release()
    await until('the read the release schedules', () => lines.length > 0)
    expect(lines).toEqual(['{"n":2}'])
    await watcher.stop()
  })

  it('holds nothing for a session it does not tail, or for another file than the one it tails', async () => {
    const { transcriptPath, watcher } = await tailed('')
    expect(await watcher.hold('nobody', transcriptPath)).toBeNull()
    expect(await watcher.hold('s1', `${transcriptPath}.other`)).toBeNull()
    await watcher.stop()
  })

  it('releases quietly after the session was removed', async () => {
    const { transcriptPath, watcher } = await tailed('')
    const hold = (await watcher.hold('s1', transcriptPath))!
    await watcher.removeSession('s1')
    expect(() => hold.release(5)).not.toThrow()
    await watcher.stop()
  })
})

// After a Codex switch into an account Harness made, the restart follows the rollout through the account's `sessions` link
// and the SessionStart hook names its real path (Codex 0.177.4, measured 2026-12-24): one file, two spellings (#6088).
describe('Watcher, a file named another way (#6088)', () => {
  const win = process.platform === 'win32'
  /** One transcript by the spelling its tail starts with, and by another of the same file; or why there is none here. */
  type Spelled = { tailedAs: string; named: string }
  const ways: Array<[string, (dir: string) => Promise<Spelled | string>]> = [
    ['through a linked folder', async (dir) => {
      await mkdir(join(dir, 'real'))
      await symlink(join(dir, 'real'), join(dir, 'link'), win ? 'junction' : 'dir')
      return { tailedAs: join(dir, 'link', 'session.jsonl'), named: join(dir, 'real', 'session.jsonl') }
    }],
    // macOS: /tmp or /var against /private; the Windows runner: RUNNER~1 against its long name.
    ["by its temp folder's other name", async (dir) => {
      const real = realpathSync.native(dir)
      return real === dir ? 'the temp folder has one name here' : { tailedAs: join(dir, 'session.jsonl'), named: join(real, 'session.jsonl') }
    }],
    ['in other letters', async (dir) => {
      const tailedAs = join(dir, 'session.jsonl'), named = join(dir, 'SESSION.JSONL')
      await writeFile(tailedAs, '')
      return existsSync(named) ? { tailedAs, named } : 'this file system tells letters apart'
    }],
  ]
  const linked = ways[0][1]
  const looks = vi.mocked(transcriptRealpath)
  afterEach(() => { looks.mockReset() })

  /** A codex session `s1` tailed from the start of an empty transcript, by the first of its two spellings. */
  const spelled = async (way: (dir: string) => Promise<Spelled | string>, ctx: { skip: (note?: string) => never }) => {
    const dir = await mkdtemp(join(tmpdir(), 'machine-watcher-named-'))
    cleanup.push(dir)
    const both = await way(dir)
    if (typeof both === 'string') ctx.skip(both)
    const { tailedAs, named } = both as Spelled
    await writeFile(tailedAs, '')
    const watcher = new Watcher(), lines: string[] = [], history: string[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    watcher.on('history', (event: HistoryEvent) => history.push(...event.lines.map((line) => line.text)))
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: tailedAs })
    return { dir, tailedAs, named, watcher, lines, history }
  }
  const quiet = () => vi.spyOn(console, 'log').mockImplementation(() => {})
  const said = (log: ReturnType<typeof quiet>, start: string) => log.mock.calls.filter(([line]) => String(line).startsWith(start))

  it('takes the same text for one file with no look, even one not there, and two that cannot be resolved for none, said once', async () => {
    looks.mockClear()
    const [here, there] = [join(tmpdir(), 'nowhere', 'session.jsonl'), join(tmpdir(), 'nowhere', 'other.jsonl')]
    const say = vi.fn()
    expect(await sameTranscript(here, here, say)).toBe(true)
    expect(looks).not.toHaveBeenCalled()
    expect(await sameTranscript(here, there, say)).toBe(false)
    expect(looks.mock.calls.map(([path]) => path)).toEqual([here, there])
    // Its kind, never its path.
    expect(say.mock.calls).toEqual([['named another way · could not look it up: ENOENT']])
  })

  it.for(ways)('holds the tail of a file named %s where delivery stopped, and tails it so', async ([, way], ctx) => {
    const { tailedAs, named, watcher, lines, history } = await spelled(way, ctx)
    try {
      await appendFile(tailedAs, 'one\n')
      await watcher.pollSession('s1')
      expect(lines).toEqual(['one'])
      await appendFile(tailedAs, 'two\n')
      const hold = await watcher.hold('s1', named, HOLD_TIMEOUT_MS, true)
      expect(hold?.offset).toBe(4)
      expect(watcher.tails('s1', named)).toBe(true)
      hold!.release(hold!.offset)
      await watcher.pollSession('s1')
      expect({ lines, history }).toEqual({ lines: ['one', 'two'], history: [] })
    } finally { await watcher.stop() }
  })

  it.for(ways)('takes over its own tail when an attach adds the file named %s', async ([, way], ctx) => {
    const log = quiet()
    try {
      const { tailedAs, named, watcher, lines, history } = await spelled(way, ctx)
      try {
        await appendFile(tailedAs, 'one\n')
        await watcher.pollSession('s1')
        await appendFile(tailedAs, 'two\n')
        // A re-attach, with no read and no hold before it (core/transcripts/attach.ts): its own look keeps the tail, at its
        // own position, as for the same text.
        await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: named })
        await watcher.pollSession('s1')
        expect({ lines, history }).toEqual({ lines: ['one', 'two'], history: [] })
        expect(said(log, '[watcher] tail ')).toHaveLength(1)
        expect([watcher.tails('s1', named), watcher.tails('s1', tailedAs)]).toEqual([true, true])
      } finally { await watcher.stop() }
    } finally { log.mockRestore() }
  })

  // The attach read to the end after its hold found no tail, and folded what it read: a tail kept at its own position
  // would deliver that again. Only what its hold proved keeps it, with no second look that could answer otherwise.
  it("keeps no tail for an attach's read that its hold did not prove: a look that failed, then one that would not, delivers nothing twice", async (ctx) => {
    const log = quiet(), warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { tailedAs, named, watcher, lines, history } = await spelled(linked, ctx)
      try {
        await appendFile(tailedAs, 'one\n')
        await watcher.pollSession('s1')
        await appendFile(tailedAs, 'two\n')
        looks.mockClear()
        looks.mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
        expect(await watcher.hold('s1', named, HOLD_TIMEOUT_MS, true)).toBeNull()
        await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: named }, { fromOffset: 8 })
        await appendFile(tailedAs, 'three\n')
        await watcher.pollSession('s1')
        expect({ lines, history }).toEqual({ lines: ['one', 'three'], history: [] })
        // One look for the attach: each spelling's real path, once, and its failure said once.
        expect(looks).toHaveBeenCalledTimes(2)
        expect(warn.mock.calls).toEqual([['[watcher] codex s1 named another way · could not look it up: EBUSY']])
        expect([watcher.tails('s1', named), watcher.tails('s1', tailedAs)]).toEqual([true, false])
      } finally { await watcher.stop() }
    } finally { log.mockRestore(); warn.mockRestore() }
  })

  it('looks at the disk only when the spellings differ, once for a spelling an attach proved, and says so once', async (ctx) => {
    const log = quiet()
    try {
      const { tailedAs, named, watcher } = await spelled(linked, ctx)
      /** An attach's hold: each attach its own look. */
      const held = async (path: string) => {
        const hold = await watcher.hold('s1', path, HOLD_TIMEOUT_MS, true)
        expect(hold).not.toBeNull()
        hold!.release()
      }
      try {
        looks.mockClear()
        await held(tailedAs)
        await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: tailedAs })
        expect(watcher.tails('s1', tailedAs)).toBe(true)
        expect(looks).not.toHaveBeenCalled()
        await held(named)
        expect(looks.mock.calls.map(([path]) => path)).toEqual([tailedAs, named])
        await held(named)
        await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: named })
        expect(watcher.tails('s1', named)).toBe(true)
        expect(looks).toHaveBeenCalledTimes(2)
        expect(said(log, '[watcher] ').map(([line]) => line)).toEqual(['[watcher] tail codex s1 @0', '[watcher] codex s1 named another way · took over its tail'])
      } finally { await watcher.stop() }
    } finally { log.mockRestore() }
  })

  // The Codex resume repair holds the tail while it renames the rollout, by the path it located (core/engines/resumeRepairs.ts):
  // that spelling is no row's, and what the tail tells keeps naming the file as its session's last attach did.
  it("holds for a hold that is not an attach's the file named another way, and names nothing for it", async (ctx) => {
    const log = quiet()
    try {
      const { tailedAs, named, watcher } = await spelled(linked, ctx)
      try {
        const hold = await watcher.hold('s1', named, HOLD_TIMEOUT_MS)
        expect(hold?.offset).toBe(0)
        hold!.release()
        expect([watcher.tails('s1', named), watcher.tails('s1', tailedAs)]).toEqual([false, true])
      } finally { await watcher.stop() }
    } finally { log.mockRestore() }
  })

  it('tells of the file by the spelling its session was attached by last', async (ctx) => {
    const log = quiet()
    let refuse = false
    try {
      const dir = await mkdtemp(join(tmpdir(), 'machine-watcher-named-'))
      cleanup.push(dir)
      const { tailedAs, named } = await linked(dir) as Spelled
      await writeFile(tailedAs, '')
      const watcher = new Watcher({ historyMaxBytes: 4, openFile: async (path) => {
        if (refuse) throw new TranscriptRefused('not-a-file')
        return openTranscript(path)
      } })
      const told = vi.fn()
      watcher.on('rewritten', (event: RewrittenEvent) => told('rewritten', event.transcriptPath)).on('refused', (event: { transcriptPath: string }) => told('refused', event.transcriptPath))
      try {
        await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: tailedAs })
        await appendFile(tailedAs, '{"n":1}\n{"n":2}\n')
        await watcher.pollSession('s1')
        await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: named })
        // Rewritten shorter, with more than a batch holds; then not a file that is read.
        await writeFile(tailedAs, '{"n":3}\n')
        await watcher.pollSession('s1')
        refuse = true
        await appendFile(tailedAs, '{"n":4}\n')
        await watcher.pollSession('s1')
        expect(told.mock.calls).toEqual([['rewritten', named], ['refused', named]])
      } finally { await watcher.stop() }
    } finally { log.mockRestore() }
  })

  it('never takes another file for its own: a copy in another home', async () => {
    const log = quiet()
    try {
      const dir = await mkdtemp(join(tmpdir(), 'machine-watcher-named-'))
      cleanup.push(dir)
      const [mine, copy] = [join(dir, 'a', 'sessions', 'session.jsonl'), join(dir, 'b', 'sessions', 'session.jsonl')]
      for (const path of [mine, copy]) {
        await mkdir(join(path, '..'), { recursive: true })
        await writeFile(path, '{"n":1}\n')
      }
      const watcher = new Watcher()
      try {
        await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: mine })
        expect(await watcher.hold('s1', copy)).toBeNull()
        expect(watcher.tails('s1', copy)).toBe(false)
        await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: copy })
        expect([watcher.tails('s1', copy), watcher.tails('s1', mine)]).toEqual([true, false])
        expect(said(log, '[watcher] tail ')).toHaveLength(2)
      } finally { await watcher.stop() }
    } finally { log.mockRestore() }
  })

  it('holds nothing for a spelling that cannot be resolved, as today', async (ctx) => {
    const { dir, watcher } = await spelled(linked, ctx)
    try {
      expect(await watcher.hold('s1', join(dir, 'link', 'missing.jsonl'))).toBeNull()
      // A tail of a file not there yet, through the link: neither spelling resolves.
      await watcher.addSession({ sessionId: 's2', engine: 'codex', transcriptPath: join(dir, 'link', 'later.jsonl') })
      expect(await watcher.hold('s2', join(dir, 'real', 'later.jsonl'))).toBeNull()
      expect(watcher.tails('s2', join(dir, 'real', 'later.jsonl'))).toBe(false)
    } finally { await watcher.stop() }
  })

  it.runIf(process.platform === 'linux')('other letters name another file on Linux', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machine-watcher-named-'))
    cleanup.push(dir)
    await writeFile(join(dir, 'session.jsonl'), '')
    await writeFile(join(dir, 'SESSION.JSONL'), '')
    const watcher = new Watcher()
    try {
      await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: join(dir, 'session.jsonl') })
      expect(await watcher.hold('s1', join(dir, 'SESSION.JSONL'))).toBeNull()
    } finally { await watcher.stop() }
  })

  it('a look that does not answer within its bound is no match, and says so', async (ctx) => {
    const { named, watcher } = await spelled(linked, ctx)
    looks.mockImplementation(async (path) => path === named ? new Promise<string>(() => {}) : realpathSync.native(path))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let settled: TailHold | null | undefined
      void watcher.hold('s1', named).then((hold) => { settled = hold })
      await vi.advanceTimersByTimeAsync(SAME_TRANSCRIPT_MS - 1)
      expect(settled).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1)
      expect(settled).toBeNull()
      expect(watcher.tails('s1', named)).toBe(false)
      expect(warn.mock.calls).toEqual([['[watcher] codex s1 named another way · could not look it up: timeout']])
    } finally { vi.useRealTimers(); warn.mockRestore(); await watcher.stop() }
  })

  it.for(['removed', 'replaced'] as const)('a tail %s while it looked holds nothing and learns nothing', async (end, ctx) => {
    const { dir, tailedAs, named, watcher } = await spelled(linked, ctx)
    let answer: (() => void) | undefined
    looks.mockImplementation(async (path) => {
      if (path === named) await new Promise<void>((resolve) => { answer = resolve })
      return realpathSync.native(path)
    })
    const log = quiet()
    try {
      const held = watcher.hold('s1', named)
      await until('its look', () => answer !== undefined, 1_000)
      if (end === 'removed') await watcher.removeSession('s1')
      else {
        await writeFile(join(dir, 'other.jsonl'), '')
        await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: join(dir, 'other.jsonl') })
      }
      answer!()
      expect(await held).toBeNull()
      await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: tailedAs })
      expect(watcher.tails('s1', named)).toBe(false)
      expect(said(log, '[watcher] codex s1 named another way')).toHaveLength(0)
    } finally { log.mockRestore(); await watcher.stop() }
  })

  it('waits out a read in progress under another spelling, and that read stops at the hold', async (ctx) => {
    const { tailedAs, named, watcher, lines } = await spelled(linked, ctx)
    try {
      await appendFile(tailedAs, '{"n":1}\n')
      const reading = watcher.pollAll()
      const held = watcher.hold('s1', named)
      await appendFile(tailedAs, '{"n":2}\n')
      await reading
      const hold = await held
      expect(hold).not.toBeNull()
      // As under its own spelling: everything before the hold's offset delivered, nothing after it, nothing twice.
      expect([8, 16]).toContain(hold!.offset)
      expect(Buffer.byteLength(lines.map((line) => `${line}\n`).join(''))).toBe(hold!.offset)
      hold!.release()
      await watcher.pollSession('s1')
      expect(lines).toEqual(['{"n":1}', '{"n":2}'])
    } finally { await watcher.stop() }
  })
})

describe('Watcher, while its delivery is off', () => {
  // In the child: the tail of `file` for `engine`, delivered while `on` is true. Only what is said goes to its output, so
  // the tail's own log line is not read as what it said.
  const TAILED = `const { Watcher } = await src('watcher/watcher.ts'), fs = await import('node:fs'), [file, engine] = args
    console.log = () => {}
    let on = true
    const tailed = async (options = {}) => {
      const watcher = new Watcher(options), lines = []
      watcher.on('line', (event) => lines.push(event.text))
      await watcher.addSession({ sessionId: 's1', engine, transcriptPath: file }, { deliveryAllowed: () => on })
      return { watcher, lines, drain: () => watcher.pollSession('s1') }
    }
    const append = (text) => fs.appendFileSync(file, text)
  `
  // Each case runs in a process of its own, bounded: a drain that never returns must not stop this one.
  const inTail = async (body: string, engine = 'codex') => {
    const dir = await mkdtemp(join(tmpdir(), 'machine-watcher-off-'))
    cleanup.push(dir)
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, '{"n":0}\n')
    return inChild(TAILED + body, [transcriptPath, engine], 10_000)
  }

  it.each(['codex', 'cursor'])('%s: a drain asked during a hold returns once the hold lets go with delivery off, and so does the next, delivering nothing', async (engine) => {
    const run = await inTail(`const { watcher, lines, drain } = await tailed()
      const hold = await watcher.hold('s1', file)
      append('{"n":1}\\n')
      await watcher.pollAll()
      let settled = false
      const during = drain().then(() => { settled = true })
      await new Promise((done) => setImmediate(done))
      const settledWhileHeld = settled
      on = false
      hold.release()
      await during
      await drain()
      say({ settledWhileHeld, lines })`, engine)
    expect(run.ended, 'the drain did not return').toBe(true)
    expect(run.said).toEqual({ settledWhileHeld: false, lines: [] })
  })

  it('a drain asked during a hold while delivery is off waits for the hold, and reads on if delivery is back on by then', async () => {
    const run = await inTail(`const { watcher, lines, drain } = await tailed()
      const hold = await watcher.hold('s1', file)
      append('{"n":1}\\n')
      on = false
      let settled = false
      const during = drain().then(() => { settled = true })
      await new Promise((done) => setImmediate(done))
      const settledWhileHeld = settled
      on = true
      hold.release()
      await during
      say({ settledWhileHeld, lines })`)
    expect(run.ended, 'the drain did not return').toBe(true)
    expect(run.said).toEqual({ settledWhileHeld: false, lines: ['{"n":1}'] })
  })

  it.each(['codex', 'cursor'])('%s: a drain returns while delivery is off and its watch asked for a read', async (engine) => {
    const run = await inTail(`const { watcher, lines, drain } = await tailed()
      watcher.start()
      on = false
      watcher.watcher.emit('unlink', file)
      await drain()
      say({ lines })
      await watcher.stop()`, engine)
    expect(run.ended, 'the drain did not return').toBe(true)
    expect(run.said).toEqual({ lines: [] })
  })

  it('lines written while delivery is off are delivered once each, in order, a line cut across the switch whole, once it is on and the tail drained', async () => {
    const run = await inTail(`const { watcher, lines, drain } = await tailed()
      append('{"n":1}\\n{"n":2')
      await drain()
      const hold = await watcher.hold('s1', file)
      await watcher.pollAll()
      on = false
      hold.release()
      append('}\\n{"n":3}\\n')
      await drain()
      const whileOff = [...lines]
      append('{"n":4}\\n')
      on = true
      await drain()
      await drain()
      say({ whileOff, lines })`)
    expect(run.ended, 'the drain did not return').toBe(true)
    expect(run.said).toEqual({ whileOff: ['{"n":1}'], lines: ['{"n":1}', '{"n":2}', '{"n":3}', '{"n":4}'] })
  })

  it('lines written while delivery is off are delivered once each, in order, when a hold lets go with delivery back on', async () => {
    const run = await inTail(`const { watcher, lines, drain } = await tailed()
      const first = await watcher.hold('s1', file)
      append('{"n":1}\\n')
      await watcher.pollAll()
      on = false
      first.release()
      append('{"n":2}\\n')
      await drain()
      const whileOff = [...lines]
      const second = await watcher.hold('s1', file)
      append('{"n":3}\\n')
      on = true
      const after = drain()
      second.release()
      await after
      await drain()
      say({ whileOff, lines })`)
    expect(run.ended, 'the drain did not return').toBe(true)
    expect(run.said).toEqual({ whileOff: [], lines: ['{"n":1}', '{"n":2}', '{"n":3}'] })
  })

  it('a drain while delivery is off does not wait on a read in progress, and that read delivers nothing', async () => {
    const run = await inTail(`const { open } = await import('node:fs/promises'), asked = Promise.withResolvers(), opening = Promise.withResolvers()
      const { lines, drain } = await tailed({ openFile: async (path) => { asked.resolve(); await opening.promise; return open(path, 'r') } })
      append('{"n":1}\\n')
      const reading = drain()
      // The read has passed its first look at the gate.
      await asked.promise
      on = false
      const off = await within(() => drain())
      opening.resolve()
      await reading
      const whileOff = [...lines]
      on = true
      await drain()
      say({ off, whileOff, lines })`)
    expect(run.ended, 'the drain did not return').toBe(true)
    expect(run.said).toEqual({ off: {}, whileOff: [], lines: ['{"n":1}'] })
  })
})

describe('Watcher, at its edges', () => {
  const fresh = async (content = '') => {
    const dir = await mkdtemp(join(tmpdir(), 'machine-watcher-edges-'))
    cleanup.push(dir)
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, content)
    const watcher = new Watcher()
    const lines: string[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    return { dir, transcriptPath, watcher, lines }
  }
  // Private state, read only to see what the file system's events did.
  const internals = (watcher: Watcher) => watcher as unknown as {
    watcher: { emit(event: string, ...args: unknown[]): boolean } | null
    files: Map<string, { pending: boolean }>
    readNew(filePath: string): Promise<void>
  }

  it('follows what chokidar reports from start to stop, and logs the changes the turn engines ride on', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { dir, transcriptPath, watcher, lines } = await fresh()
      await watcher.addSession({ sessionId: 's1', engine: 'commandcode', transcriptPath })
      watcher.start()
      watcher.start()
      const second = join(dir, 'second.jsonl')
      await writeFile(second, '')
      await watcher.addSession({ sessionId: 's2', engine: 'codex', transcriptPath: second })
      await appendFile(transcriptPath, '{"n":1}\n')
      await until('the change to be read', () => lines.includes('{"n":1}'))
      expect(log.mock.calls.some(([line]) => String(line).startsWith('[watcher] change commandcode s1'))).toBe(true)
      await appendFile(second, '{"n":2}\n')
      await until('the second file to be read', () => lines.includes('{"n":2}'))
      expect(log.mock.calls.some(([line]) => String(line).startsWith('[watcher] change codex'))).toBe(false)
      await rm(transcriptPath)
      await until('the unlink to be noticed', () => internals(watcher).files.get(transcriptPath)?.pending === true)
      // Events for a file no longer tailed are dropped, however often they come.
      internals(watcher).watcher!.emit('change', join(dir, 'gone.jsonl'), undefined)
      internals(watcher).watcher!.emit('change', join(dir, 'gone.jsonl'), undefined)
      internals(watcher).watcher!.emit('unlink', join(dir, 'gone.jsonl'))
      internals(watcher).watcher!.emit('error', Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' }))
      expect(error).toHaveBeenCalledWith('[watcher] error:', 'EMFILE')
      await watcher.stop()
      await watcher.stop()
      // Started before anything is tailed: there is nothing to watch yet.
      const idle = new Watcher()
      idle.start()
      await idle.stop()
    } finally {
      log.mockRestore()
      error.mockRestore()
    }
  })

  it('moves a session to its new file, and starts a missing one from nothing', async () => {
    const { dir, transcriptPath, watcher, lines } = await fresh('{"n":1}\n')
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath })
    const moved = join(dir, 'moved.jsonl')
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: moved })
    expect(watcher.tails('s1', transcriptPath)).toBe(false)
    expect(watcher.tails('s1', moved)).toBe(true)
    await writeFile(moved, '{"n":2}\n')
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"n":2}'])
    await watcher.stop()
  })

  it('hands a file to the session added last, and lets a session that lost it go quietly', async () => {
    const { transcriptPath, watcher, lines } = await fresh()
    const seen: string[] = []
    watcher.on('line', (event: LineEvent) => seen.push(event.sessionId))
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath })
    await watcher.addSession({ sessionId: 's2', engine: 'codex', transcriptPath })
    await appendFile(transcriptPath, '{"n":1}\n')
    await watcher.pollSession('s2')
    expect(seen).toEqual(['s2'])
    await watcher.removeSession('s2')
    // s1 still names the file, which is no longer tailed.
    watcher.setTail('s1', 0)
    await watcher.pollSession('s1')
    expect(await watcher.hold('s1', transcriptPath)).toBeNull()
    expect(lines).toEqual(['{"n":1}'])
    await watcher.removeSession('nobody')
    await watcher.pollSession('nobody')
    await watcher.stop()
  })

  it('drops a read that was only scheduled when the tail is moved or the session removed', async () => {
    for (const end of ['setTail', 'remove'] as const) {
      const { transcriptPath, watcher, lines } = await fresh('{"n":1}\n{"n":2}\n')
      await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath }, { fromOffset: 0 })
      if (end === 'setTail') watcher.setTail('s1', 16)
      else await watcher.removeSession('s1')
      await new Promise((resolve) => setTimeout(resolve, 80))
      expect(lines).toEqual([])
      await watcher.stop()
    }
  })

  it('skips a read of a file it does not tail, one that is gone, and one it may not open', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { transcriptPath, watcher, lines } = await fresh('{"n":1}\n')
      await internals(watcher).readNew('/nowhere.jsonl')
      await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath })
      await appendFile(transcriptPath, '{"n":2}\n')
      chmodSync(transcriptPath, 0o000)
      await watcher.pollSession('s1')
      expect(error).toHaveBeenCalledOnce()
      expect(error).toHaveBeenCalledWith('[watcher] read failed · EACCES')
      chmodSync(transcriptPath, 0o600)
      await rm(transcriptPath)
      await watcher.pollSession('s1')
      expect(lines).toEqual([])
      await watcher.stop()
    } finally { error.mockRestore() }
  })

  it('reads Cursor transcripts whole: none to begin with, a last line not yet ended, and one that vanishes', async () => {
    const { transcriptPath, watcher, lines } = await fresh()
    await rm(transcriptPath)
    await watcher.addSession({ sessionId: 's1', engine: 'cursor', transcriptPath })
    await writeFile(transcriptPath, '{"c":1}\n\n{"c":2}\r\n{"c":3')
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"c":1}', '{"c":2}'])
    await appendFile(transcriptPath, '}\n')
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"c":1}', '{"c":2}', '{"c":3}'])
    await rm(transcriptPath)
    await watcher.pollSession('s1')
    expect(lines).toHaveLength(3)
    await watcher.stop()
  })
})

describe('Watcher, stamping what it reads', () => {
  it.each([['a tail', 'pi'], ["Cursor's whole read", 'cursor']] as const)('the stamp %s makes names the transcript by its exact id above 2^53', async (_, engine) => {
    const dir = await mkdtemp(join(tmpdir(), 'machine-watcher-stamp-'))
    cleanup.push(dir)
    const file = join(dir, 'session.jsonl')
    await writeFile(file, '{"n":1}\n')
    const watcher = new Watcher({ openFile: async (path) => inoHandle(await openTranscript(path), LARGE_INO) })
    const lines: LineEvent[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event))
    await watcher.addSession({ sessionId: 's', engine, transcriptPath: file }, { stamp: stampOf })
    await appendFile(file, '{"n":2}\n')
    await watcher.pollSession('s')
    expect(lines.at(-1)).toMatchObject({ text: '{"n":2}',
      stamp: { device: String(statSync(file, { bigint: true }).dev), inode: '10414574138342295' } })
    await watcher.stop()
  })
})

describe('Watcher, reading a backlog', () => {
  const backlog = async (options: ConstructorParameters<typeof Watcher>[0], content = '') => {
    const dir = await mkdtemp(join(tmpdir(), 'machine-watcher-backlog-'))
    cleanup.push(dir)
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, content)
    const watcher = new Watcher(options)
    const lines: string[] = []
    const history: string[] = []
    const rewritten: RewrittenEvent[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    watcher.on('history', (event: HistoryEvent) => history.push(...event.lines.map((line) => line.text)))
    watcher.on('rewritten', (event: RewrittenEvent) => rewritten.push(event))
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath })
    return { transcriptPath, watcher, lines, history, rewritten }
  }
  const records = [
    '{"n":1}', '{"n":2,"text":"漢字 📘 across a chunk"}', `{"n":3,"long":"${'x'.repeat(200)}"}`, '{"n":4}', '', '   ', '{"n":5}',
  ]

  it('reads what fell behind a chunk at a time: lines and characters split between chunks, a line longer than many', async () => {
    for (const chunk of [1, 3, 16, 64, 1 << 20]) {
      const { transcriptPath, watcher, lines } = await backlog({ readChunkBytes: chunk })
      await appendFile(transcriptPath, records.join('\r\n') + '\r\n{"n":6, still')
      await watcher.pollSession('s1')
      expect(lines, `chunks of ${chunk}`).toEqual(records.filter((record) => record.trim()))
      await appendFile(transcriptPath, ' being written}\n')
      await watcher.pollSession('s1')
      expect(lines.at(-1)).toBe('{"n":6, still being written}')
      await watcher.stop()
    }
  })

  it('stops a long read at a hold that lands in it, and hands over every line exactly once', async () => {
    const all = Array.from({ length: 400 }, (_, i) => `{"n":${i},"pad":"${'y'.repeat(i % 37)}"}`)
    const { transcriptPath, watcher, lines } = await backlog({ readChunkBytes: 32 })
    await appendFile(transcriptPath, all.join('\n') + '\n')
    const reading = watcher.pollAll()
    const hold = (await watcher.hold('s1', transcriptPath))!
    await reading
    const size = Buffer.byteLength(all.join('\n') + '\n')
    expect(hold.offset).toBeLessThan(size)
    // Delivery stopped exactly at a line: what came out is everything before that byte.
    expect(Buffer.byteLength(lines.map((line) => line + '\n').join(''))).toBe(hold.offset)
    hold.release(hold.offset)
    await watcher.pollSession('s1')
    expect(lines).toEqual(all)
    await watcher.stop()
  })

  it('attaches a file that shrank to more history than one batch should hold, instead of replaying it', async () => {
    const { transcriptPath, watcher, lines, history, rewritten } = await backlog({ historyMaxBytes: 40 }, records.join('\n') + '\n')
    await writeFile(transcriptPath, records.slice(0, 4).join('\n') + '\n')
    await watcher.pollSession('s1')
    expect(rewritten).toEqual([{ sessionId: 's1', engine: 'codex', transcriptPath }])
    expect({ lines, history }).toEqual({ lines: [], history: [] })
    // The tail goes on from the new end.
    await appendFile(transcriptPath, '{"n":7}\n')
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"n":7}'])
    // A shrink small enough is still read as history.
    await writeFile(transcriptPath, '{"n":8}\n')
    await watcher.pollSession('s1')
    expect(history).toEqual(['{"n":8}'])
    await watcher.stop()
  })

  it('stops where a file cut short under the read ends', async () => {
    const shorted = async (path: string) => {
      const handle = await open(path, 'r')
      let reads = 0
      return Object.assign(Object.create(handle), {
        read: (...args: Parameters<typeof handle.read>) => (++reads > 1 ? Promise.resolve({ bytesRead: 0, buffer: args[0] }) : handle.read(...args)),
        close: () => handle.close(),
      })
    }
    const { transcriptPath, watcher, lines } = await backlog({ readChunkBytes: 8, openFile: shorted })
    await appendFile(transcriptPath, '{"n":1}\n{"n":2}\n')
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"n":1}'])
    await watcher.stop()
  })

  const win = process.platform === 'win32'
  const inFile = async (content: string) => {
    const dir = await mkdtemp(join(tmpdir(), 'machine-watcher-refused-'))
    cleanup.push(dir)
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, content)
    return transcriptPath
  }

  it.skipIf(win)('a transcript that is not a regular file is said refused at each read, and read again once it is one', async () => {
    const transcriptPath = await inFile('{"n":1}\n')
    const run = inChild(`const { Watcher } = await src('watcher/watcher.ts'), { notAFile } = await src('testing/notAFile.ts'), fs = await import('node:fs')
      const [path] = args, watcher = new Watcher(), refused = [], told = []
      watcher.on('refused', (event) => refused.push(event)).on('line', (event) => told.push(event.text)).on('history', (event) => told.push(event.lines))
      const poll = () => within(() => watcher.pollSession('s1'))
      await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: path })
      notAFile(path)
      const reads = [await poll(), await within(() => watcher.pollAll())], first = { refused: [...refused], told: [...told] }
      fs.rmSync(path); fs.writeFileSync(path, '{"n":1}\\n{"n":2}\\n'); reads.push(await poll())
      fs.rmSync(path); reads.push(await poll())
      say({ reads, first, refused: refused.length, told })`, [transcriptPath])
    const refused = { sessionId: 's1', engine: 'codex', transcriptPath }
    // Its cursor stays where it was while it is refused, and a missing one is not refused.
    expect({ ended: run.ended, said: run.said }).toEqual({ ended: true, said: {
      reads: [{}, {}, {}, {}], first: { refused: [refused, refused], told: [] }, refused: 2, told: ['{"n":2}'],
    } })
  })

  it.skipIf(win)('a folder at the transcript\'s path is refused, and a link to a regular file is tailed', async () => {
    const { transcriptPath, watcher, lines } = await backlog({}, '{"n":1}\n')
    const refused = vi.fn()
    watcher.on('refused', refused)
    await rm(transcriptPath)
    await mkdir(transcriptPath)
    await watcher.pollSession('s1')
    expect(refused).toHaveBeenCalledOnce()
    await rm(transcriptPath, { recursive: true })
    await writeFile(`${transcriptPath}.real`, '{"n":1}\n{"n":2}\n')
    await symlink(`${transcriptPath}.real`, transcriptPath)
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"n":2}'])
    expect(refused).toHaveBeenCalledOnce()
    await watcher.stop()
  })

  it.each([['tailed', 1], ['held', 0], ['removed', 0]] as const)('a transcript refused by its open, of a session %s by then, is said refused %i times, with no failed read', async (by, times) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const transcriptPath = await inFile('{"n":1}\n')
      let refuse = true
      let held = false
      const watcher: Watcher = new Watcher({ openFile: async (path) => {
        if (!refuse) return open(path, 'r')
        held = by === 'held'
        if (by === 'removed') await watcher.removeSession('s1')
        throw new TranscriptRefused('not-a-file')
      } })
      const refused = vi.fn()
      const lines: string[] = []
      watcher.on('refused', refused)
      watcher.on('line', (event: LineEvent) => lines.push(event.text))
      await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath }, { deliveryAllowed: () => !held })
      await appendFile(transcriptPath, '{"n":2}\n')
      await watcher.pollSession('s1')
      expect(refused.mock.calls).toEqual(Array(times).fill([{ sessionId: 's1', engine: 'codex', transcriptPath }]))
      expect(error).not.toHaveBeenCalled()
      refuse = held = false
      await watcher.pollSession('s1')
      expect(lines).toEqual(by === 'removed' ? [] : ['{"n":2}'])
      await watcher.stop()
    } finally { error.mockRestore() }
  })

  it.skipIf(win)('a Cursor transcript that is not a regular file is refused at its add, and not tailed', async () => {
    const transcriptPath = await inFile('')
    notAFile(transcriptPath)
    const run = inChild(`const { Watcher } = await src('watcher/watcher.ts'), watcher = new Watcher(), refused = []
      watcher.on('refused', (event) => refused.push(event))
      const add = await within(() => watcher.addSession({ sessionId: 'c', engine: 'cursor', transcriptPath: args[0] }))
      say({ add, tailed: watcher.tails('c', args[0]), read: await within(() => watcher.pollSession('c')), refused })`, [transcriptPath])
    expect({ ended: run.ended, said: run.said }).toEqual({ ended: true, said: {
      add: { value: false }, tailed: false, read: {}, refused: [{ sessionId: 'c', engine: 'cursor', transcriptPath }],
    } })
  })

  // Its size is no place to read it from once it is a regular file: all it holds would be new.
  it.each(['codex', 'cursor'] as const)('%s: a transcript that is not a regular file gets no tail, and one added once it is has none of what it held then', async (engine) => {
    const transcriptPath = await inFile('')
    const watcher = new Watcher()
    const lines: string[] = []
    const refused = vi.fn()
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    watcher.on('refused', refused)
    await rm(transcriptPath)
    await mkdir(transcriptPath)
    expect(await watcher.addSession({ sessionId: 's1', engine, transcriptPath }, { current: () => false })).toBeUndefined()
    expect(refused).not.toHaveBeenCalled()
    expect(await watcher.addSession({ sessionId: 's1', engine, transcriptPath }, { deliveryAllowed: () => false })).toBe(false)
    expect(refused).toHaveBeenCalledExactlyOnceWith({ sessionId: 's1', engine, transcriptPath })
    expect(watcher.tails('s1', transcriptPath)).toBe(false)
    await rm(transcriptPath, { recursive: true })
    await writeFile(transcriptPath, '{"n":1}\n')
    expect(await watcher.addSession({ sessionId: 's1', engine, transcriptPath })).toBeUndefined()
    await appendFile(transcriptPath, '{"n":2}\n')
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"n":2}'])
    await watcher.stop()
  })

  it('a transcript refused as its session is added again keeps the tail it has, where it is', async () => {
    const { transcriptPath, watcher, lines } = await backlog({}, '{"n":1}\n')
    const refused = vi.fn()
    watcher.on('refused', refused)
    await rm(transcriptPath)
    await mkdir(transcriptPath)
    expect(await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath })).toBe(false)
    expect(refused).toHaveBeenCalledOnce()
    await rm(transcriptPath, { recursive: true })
    await writeFile(transcriptPath, '{"n":1}\n{"n":2}\n')
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"n":2}'])
    await watcher.stop()
  })

  it('a Cursor transcript refused between the two looks of its add gets no tail', async () => {
    const transcriptPath = await inFile('{"n":1}\n')
    const watcher = new Watcher({ openFile: async () => { throw new TranscriptRefused('not-a-file') } })
    const refused = vi.fn()
    watcher.on('refused', refused)
    expect(await watcher.addSession({ sessionId: 'c', engine: 'cursor', transcriptPath })).toBe(false)
    expect(refused).toHaveBeenCalledExactlyOnceWith({ sessionId: 'c', engine: 'cursor', transcriptPath })
    expect(watcher.tails('c', transcriptPath)).toBe(false)
    await watcher.stop()
  })

  // A folder stands for whatever is not a regular file. A watch tells of what is there as it starts, which is one more read.
  it.skipIf(win).each([['can', 1], ['cannot', 0]] as const)('a transcript that %s be watched is read once it is a regular file again, and its reads watch it anew %i time', async (can, anew) => {
    if (can === 'cannot') toWatch.deps = { platform: 'win32', realpath: () => { throw Object.assign(new Error('EISDIR'), { code: 'EISDIR' }) }, log: () => {} }
    const transcriptPath = join(await inFile(''), '..', 'S~1.jsonl'), session = { sessionId: 's1', engine: 'codex' as const, transcriptPath }
    await writeFile(transcriptPath, '{"n":1}\n')
    const watcher = new Watcher()
    const lines: string[] = []
    const watches = () => added.filter((path) => path === transcriptPath).length
    // Only reads' watches are counted: the wait the delete starts watches it too once it is a file, when its check comes
    // after these reads on a slow machine. Its own watch is pinned in 'Watcher, waiting for its transcript'.
    const wait = vi.spyOn(transcriptWaits, 'wait').mockReturnValue(true)
    onTestFinished(() => wait.mockRestore())
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    watcher.start()
    await watcher.addSession(session)
    await rm(transcriptPath)
    await mkdir(transcriptPath)
    await watcher.pollSession('s1')
    await rm(transcriptPath, { recursive: true })
    // Put back whole, by a rename: a read a loaded machine landed between writeFile's create and its write saw it empty,
    // below the tail, and read it from byte 0 as rewritten (#4961). The read still lands before it is back.
    await writeFile(`${transcriptPath}.n`, '{"n":1}\n{"n":2}\n')
    await watcher.pollSession('s1')
    await rename(`${transcriptPath}.n`, transcriptPath)
    for (let reads = 0; reads < 2; reads++) await watcher.pollSession('s1')
    expect(watches()).toBe(2 * anew)
    expect(await watcher.addSession(session)).toBeUndefined()
    expect(watches()).toBe(3 * anew)
    expect(lines).toEqual(['{"n":2}'])
    await watcher.stop()
  })

  // With chokidar as it is: a tailed transcript is heard, replaced until chokidar asks to watch it again, and put back.
  it.skipIf(win).each(['read while it was not one', 'added again, and not read meanwhile'])('a transcript is heard again once it is a regular file, %s', async kind => {
    const transcriptPath = await inFile('{"n":0}\n')
    const run = inChild(`const fs = await import('node:fs'), [file, kind] = args, { default: chokidar } = await import('chokidar')
      const { notAFile } = await src('testing/notAFile.ts'), { Watcher } = await src('watcher/watcher.ts')
      const wait = (ms) => new Promise((done) => setTimeout(done, ms)), watch = chokidar.watch, read = kind.startsWith('read')
      const until = async (done) => { for (let i = 0; i < 100 && !done(); i++) await wait(50) }
      let made, heard = 0, refused = 0, n = 0
      chokidar.watch = (...given) => made = watch(...given)
      const watcher = new Watcher(), session = { sessionId: 's1', engine: 'codex', transcriptPath: file }, line = () => '{"n":' + ++n + '}\\n'
      watcher.on('refused', () => { refused++ })
      watcher.start()
      await watcher.addSession(session)
      const handler = made._nodeFsHandler, next = handler._watchWithNodeFs.bind(handler), asked = []
      handler._watchWithNodeFs = (path, listener) => { const closer = next(path, listener); if (path === file) asked.push(closer !== undefined); return closer }
      made.on('change', () => { heard++ })
      const hears = async () => { const before = heard; for (let i = 0; i < 30 && heard === before; i++) { fs.appendFileSync(file, line()); await wait(100) } return heard > before }
      const first = await hears(), held = read ? null : await watcher.hold('s1', file)
      asked.length = 0
      const was = fs.readFileSync(file, 'utf8')
      for (let i = 0; i < 5 && !asked.length; i++) {
        notAFile(file)
        for (let j = 0; j < 20 && !asked.length; j++) await wait(50)
      }
      const watched = asked[0]
      if (read) await until(() => refused)
      fs.writeFileSync(file + '.n', was); fs.renameSync(file + '.n', file)
      if (read) await watcher.pollSession('s1')
      else { held.release(); await watcher.addSession(session) }
      say({ first, watched, refused: refused > 0, again: await hears() })
      await watcher.stop()`, [transcriptPath, kind], 25_000)
    expect(run).toMatchObject({ ended: true, said: { first: true, watched: false, refused: kind.startsWith('read'), again: true } })
  })

  // What is empty, just created or emptied, is not what is refused.
  it.each(['codex', 'cursor'] as const)('%s: an empty transcript is tailed, never refused, and its first line is heard', async (engine) => {
    const transcriptPath = await inFile('')
    const watcher = new Watcher()
    const lines: string[] = []
    const refused = vi.fn()
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    watcher.on('refused', refused)
    await watcher.addSession({ sessionId: 's1', engine, transcriptPath })
    await watcher.pollSession('s1')
    await watcher.pollAll()
    await appendFile(transcriptPath, '{"n":1}\n')
    await watcher.pollSession('s1')
    await writeFile(transcriptPath, '')
    await watcher.pollSession('s1')
    await appendFile(transcriptPath, '{"n":2}\n')
    await watcher.pollSession('s1')
    expect(lines).toEqual(['{"n":1}', '{"n":2}'])
    expect(refused).not.toHaveBeenCalled()
    await watcher.stop()
  })
})

describe('Watcher, on Windows', () => {
  // libuv aborts the core at the first change in a folder watched by an 8.3 short name (lib/pathToWatch.ts). Only files
  // reach fs.watch now, a transcript not there yet once the waiter finds it, and each still by its long name. A short
  // name is another name of the same folder, as a link is here.
  it('watches a transcript by its long name, and tails it as the path it was given', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machine-watcher-'))
    cleanup.push(dir)
    const long = join(dir, 'hxdialtest')
    const short = join(dir, 'HXDIAL~1')
    await mkdir(long)
    await symlink(long, short)
    toWatch.deps = { platform: 'win32', realpath: (path) => realpathSync.native(path), log: () => {} }
    const watcher = new Watcher()
    const lines: LineEvent[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event))
    watcher.start()
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: join(short, 'session.jsonl') })

    // Written until heard, not at once: a file not there yet is watched once the waiter (lib/transcriptWaits.ts) finds
    // it, at a check of its own. The tail starts at the file's first byte, so every line written is told once, whichever
    // read comes first.
    const written: string[] = []
    const write = async (): Promise<void> => {
      written.push(`{"n":${written.length + 1}}`)
      await appendFile(join(long, 'session.jsonl'), `${written.at(-1)}\n`)
    }
    await vi.waitFor(async () => {
      await write()
      expect(lines.length).toBeGreaterThan(0)
    }, { timeout: 10_000, interval: 200 })
    await write()
    await until('the changed file\'s line', () => lines.at(-1)?.text === written.at(-1))

    expect(added.filter((path) => path.includes('HXDIAL~1'))).toEqual([])
    expect(added).toContain(join(realpathSync.native(long), 'session.jsonl'))
    expect(lines.map((line) => [line.sessionId, line.text])).toEqual(written.map((text) => ['s1', text]))
    await watcher.stop()
  })
})

describe('Watcher, waiting for its transcript', () => {
  // A transcript not a file yet is waited for by lib/transcriptWaits.ts, never by a folder watch: closing one (FSEvents
  // on macOS) blocks the loop 0.5-6 s (#4890).
  const spies: { mockRestore(): void }[] = []
  afterEach(() => { spies.splice(0).forEach((spy) => spy.mockRestore()) })
  const fresh = async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machine-watcher-waits-'))
    cleanup.push(dir)
    const wait = vi.spyOn(transcriptWaits, 'wait')
    const cancel = vi.spyOn(transcriptWaits, 'cancel')
    spies.push(wait, cancel)
    const watcher = new Watcher()
    const lines: string[] = []
    const history: string[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    watcher.on('history', (event: HistoryEvent) => history.push(...event.lines.map((line) => line.text)))
    return { dir, watcher, lines, history, wait, cancel }
  }
  // Private state, only to tell the watcher what chokidar would.
  const internals = (watcher: Watcher) => watcher as unknown as { watcher: { emit(event: string, ...args: unknown[]): boolean } | null }

  it('a transcript not there at attach is waited for, and its lines are delivered once it is', async () => {
    const { dir, watcher, lines, wait } = await fresh()
    const transcriptPath = join(dir, 'later.jsonl')
    watcher.start()
    await watcher.addSession({ sessionId: 's1', engine: 'commandcode', transcriptPath })
    expect(wait.mock.calls.map(([path]) => path)).toEqual([transcriptPath])

    await writeFile(transcriptPath, '{"n":1}\n')
    await until('the first line', () => lines.length === 1)
    await appendFile(transcriptPath, '{"n":2}\n')
    await until('the second line', () => lines.length === 2)
    expect(lines).toEqual(['{"n":1}', '{"n":2}'])
    await watcher.stop()
  })

  it('a transcript deleted is waited for, and lines written to it again are delivered', async () => {
    const { dir, watcher, lines, history, wait } = await fresh()
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, '')
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath })
    watcher.start()
    await appendFile(transcriptPath, '{"n":1,"before":"the delete"}\n')
    await until('the line before the delete', () => lines.length === 1)
    expect(wait).not.toHaveBeenCalled()

    await rm(transcriptPath)
    await until('the delete to be waited on', () => wait.mock.calls.some(([path]) => path === transcriptPath))
    // Shorter than before: reads are offset-based, so the new file is told from the old by its shrinking.
    await writeFile(transcriptPath, '{"n":2}\n')
    await until('the rewritten line', () => [...lines, ...history].includes('{"n":2}'))
    await watcher.pollAll()
    expect([...lines, ...history].filter((text) => text === '{"n":2}')).toHaveLength(1)
    await watcher.stop()
  })

  // Claude Code's path is unchanged (PM 2026-12-08).
  // Attached before the start, which hands chokidar every followed path, this one too.
  it('a transcript not there at attach hands no folder to fs.watch, and its lines are delivered', async () => {
    const { dir, watcher, lines } = await fresh()
    const transcriptPath = join(dir, 'later.jsonl')
    await watcher.addSession({ sessionId: 's1', engine: 'commandcode', transcriptPath })
    watcher.start()
    await writeFile(transcriptPath, '{"n":1}\n')
    await until('the first line', () => lines.length === 1)
    await appendFile(transcriptPath, '{"n":2}\n')
    await until('the second line', () => lines.length === 2)
    expect(lines).toEqual(['{"n":1}', '{"n":2}'])
    expect(folders).toEqual([])
    await watcher.stop()
  })

  // Written again sooner than the first check (250 ms): that check ends the wait, the file is watched anew, and what it
  // holds is read once, as history or as lines, as the shrink rule decides.
  it('a transcript deleted and written again hands no folder to fs.watch, and its new lines are delivered', async () => {
    const { dir, watcher, lines, history, wait } = await fresh()
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, '')
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath })
    watcher.start()
    await appendFile(transcriptPath, '{"n":1,"before":"the delete"}\n')
    await until('the line before the delete', () => lines.length === 1)

    await rm(transcriptPath)
    await until('the delete to be waited on', () => wait.mock.calls.some(([path]) => path === transcriptPath))
    await writeFile(transcriptPath, '{"n":2}\n')
    await until('the rewritten line', () => [...lines, ...history].includes('{"n":2}'))
    await appendFile(transcriptPath, '{"n":3}\n')
    await until('the line after the rewrite', () => lines.includes('{"n":3}'))
    await watcher.pollAll()
    expect([...lines, ...history].filter((text) => text === '{"n":2}')).toHaveLength(1)
    expect(lines.filter((text) => text === '{"n":3}')).toHaveLength(1)
    expect(folders).toEqual([])
    await watcher.stop()
  })

  // The guard refuses what is no regular file once chokidar asks to watch it, and tells nobody: the watcher looks again.
  it('a transcript deleted after it was attached and before the start is waited for, and its lines are delivered', async () => {
    const { dir, watcher, lines, wait } = await fresh()
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, '')
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath })
    await rm(transcriptPath)
    watcher.start()
    await until('the deleted transcript to be waited on', () => wait.mock.calls.some(([path]) => path === transcriptPath))
    await writeFile(transcriptPath, '{"n":1}\n')
    await until('the line', () => lines.length === 1)
    expect(folders).toEqual([])
    await watcher.stop()
  })

  it('a transcript deleted while it is attached, after its look, is waited for, and its lines are delivered', async () => {
    const { dir, watcher, lines, wait } = await fresh()
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, '')
    watcher.start()
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath }, { validate: () => rm(transcriptPath) })
    await until('the deleted transcript to be waited on', () => wait.mock.calls.some(([path]) => path === transcriptPath))
    await writeFile(transcriptPath, '{"n":1}\n')
    await until('the line', () => lines.length === 1)
    expect(folders).toEqual([])
    await watcher.stop()
  })

  // A wait started for a session gone would poll until its transcript came back. The second session's look, started
  // stats later, settles after the first's.
  it('a look that settles once its session left starts no wait', async () => {
    const { dir, watcher, wait } = await fresh()
    const left = join(dir, 'left.jsonl')
    const kept = join(dir, 'kept.jsonl')
    await writeFile(left, '')
    await writeFile(kept, '')
    watcher.start()
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: left }, { validate: () => rm(left) })
    await watcher.removeSession('s1')
    await watcher.addSession({ sessionId: 's2', engine: 'codex', transcriptPath: kept }, { validate: () => rm(kept) })
    await until('the kept transcript to be waited on', () => wait.mock.calls.some(([path]) => path === kept))
    expect(wait.mock.calls.map(([path]) => path)).toEqual([kept])
    await watcher.stop()
  })

  it.each(['claude', 'codex'] as const)('%s: a transcript there at attach never waits', async (engine) => {
    const { dir, watcher, lines, wait } = await fresh()
    const transcriptPath = join(dir, 'session.jsonl')
    await writeFile(transcriptPath, '')
    await watcher.addSession({ sessionId: 's1', engine, transcriptPath })
    watcher.start()
    await appendFile(transcriptPath, '{"n":1}\n')
    await until('the line', () => lines.length === 1)
    expect(wait).not.toHaveBeenCalled()
    await watcher.stop()
  })

  it('removing the session or stopping the watcher ends its wait', async () => {
    const { dir, watcher, wait, cancel } = await fresh()
    const before = transcriptWaits.waiting
    const removed = join(dir, 'removed.jsonl')
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: removed })
    expect(wait.mock.calls.map(([path]) => path)).toEqual([removed])
    expect(transcriptWaits.waiting).toBe(before + 1)
    await watcher.removeSession('s1')
    expect(cancel.mock.calls.map(([path]) => path)).toEqual([removed])
    expect(transcriptWaits.waiting).toBe(before)

    const stopped = join(dir, 'stopped.jsonl')
    watcher.start()
    await watcher.addSession({ sessionId: 's2', engine: 'codex', transcriptPath: stopped })
    expect(transcriptWaits.waiting).toBe(before + 1)
    await watcher.stop()
    expect(cancel.mock.calls.map(([path]) => path)).toEqual([removed, stopped])
    expect(transcriptWaits.waiting).toBe(before)
  })

  it('an unlink of a path no longer followed starts no wait', async () => {
    const { dir, watcher, wait } = await fresh()
    const gone = join(dir, 'gone.jsonl')
    const kept = join(dir, 'kept.jsonl')
    await writeFile(gone, '')
    await writeFile(kept, '')
    await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: gone })
    await watcher.addSession({ sessionId: 's2', engine: 'codex', transcriptPath: kept })
    watcher.start()
    await watcher.removeSession('s1')
    // Late: told after its session left, and of a path never tailed.
    internals(watcher).watcher!.emit('unlink', gone)
    internals(watcher).watcher!.emit('unlink', join(dir, 'never.jsonl'))
    expect(wait).not.toHaveBeenCalled()
    // The one still tailed is waited for.
    internals(watcher).watcher!.emit('unlink', kept)
    expect(wait.mock.calls.map(([path]) => path)).toEqual([kept])
    await watcher.stop()
  })
})

describe('Watcher, following by size (Windows)', () => {
  // Windows' watch hears no write to a file another process holds open (docs/windows-rules.md), and Codex holds its
  // rollout open from its creation: every turn of a new conversation went unheard until the 5-minute reconcile (#6110).
  // Here the watch is made as deaf (`hears`), and each transcript is written through one handle held from its creation.
  const SID = 'f6110a01-5e55-4d0e-9a11-000000000001'
  const win = process.platform === 'win32'
  const ends: (() => Promise<unknown>)[] = []
  afterEach(async () => {
    for (const end of ends.splice(0).reverse()) await end()
    vi.useRealTimers()
  })
  type Options = ConstructorParameters<typeof Watcher>[0]
  // Private state, read only to know the add's own read is done, and to tell the watcher what chokidar would.
  const internals = (watcher: Watcher) => watcher as unknown as {
    watcher: { once(event: string, listener: () => void): unknown; emit(event: string, ...args: unknown[]): boolean } | null
    files: Map<string, { debounce: unknown; reading: boolean }>
  }
  const realStat = (path: string) => transcriptStat(path, process.platform, { bigint: true })
  const failure = (code: string) => Object.assign(new Error(code), { code })
  /** A promise and the call that settles it. */
  const gate = () => {
    let open = (): void => {}
    const shut = new Promise<void>((resolve) => { open = resolve })
    return { shut, open }
  }

  /** Tails a transcript, and waits out chokidar's add and the read it asks for: what is written after is heard by its
   *  size alone. */
  const tail = async (watcher: Watcher, sessionId: string, engine: AgentEngine, transcriptPath: string) => {
    const add = new Promise<void>((resolve) => internals(watcher).watcher!.once('add', resolve))
    await watcher.addSession({ sessionId, engine, transcriptPath })
    await add
    await until('the add\'s read', () => {
      const state = internals(watcher).files.get(transcriptPath)
      return !!state && !state.debounce && !state.reading
    })
  }

  /** A transcript its writer holds open, tailed by a watcher that follows by size and whose watch hears no write. */
  const followed = async (options: Options = {}, engine: AgentEngine = 'codex') => {
    hears.writes = false
    const dir = await mkdtemp(join(tmpdir(), 'machine-watcher-follow-'))
    cleanup.push(dir)
    const transcriptPath = join(dir, 'rollout.jsonl')
    const writer = await open(transcriptPath, 'a')
    ends.push(() => writer.close())
    await writer.appendFile('{"n":0}\n')
    const watcher = new Watcher({ followBySize: true, ...options })
    ends.push(() => watcher.stop())
    const lines: string[] = []
    const history: string[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    watcher.on('history', (event: HistoryEvent) => history.push(...event.lines.map((line) => line.text)))
    watcher.start()
    await tail(watcher, SID, engine, transcriptPath)
    return { dir, transcriptPath, writer, watcher, lines, history, write: (text: string) => writer.appendFile(text) }
  }

  /** The real look, counted, and held at a gate while one is closed: what is written meanwhile lands between two looks. */
  const gated = () => {
    let closed: ReturnType<typeof gate> | undefined
    let waiting = 0
    const looked: string[] = []
    const statFile = async (path: string) => {
      looked.push(path)
      if (closed) { waiting++; await closed.shut; waiting-- }
      return realStat(path)
    }
    const close = async (): Promise<() => void> => {
      const shut = gate()
      closed = shut
      await until('a look to wait at the gate', () => waiting > 0)
      return () => { closed = undefined; shut.open() }
    }
    return { statFile, looked, close }
  }

  /** `n` transcripts nobody writes, followed by size on fake timers. The watch is not even told they are there, and the
   *  follow's look answers from `looks`, with no disk: every tick runs as the clock is moved. */
  const quiet = async (n: number, options: Options = {}) => {
    hears.adds = false
    const dir = await mkdtemp(join(tmpdir(), 'machine-watcher-quiet-'))
    cleanup.push(dir)
    const paths = Array.from({ length: n }, (_, i) => join(dir, `rollout-${i}.jsonl`))
    const looks = new Map<string, BigIntStats>()
    for (const path of paths) {
      await writeFile(path, '{"n":0}\n')
      looks.set(path, await stat(path, { bigint: true }))
    }
    let held: (ReturnType<typeof gate> & { only?: string }) | undefined
    let growing = false
    let lookMs = 0
    /** Every look asked for, with the clock's time. */
    const asked: { path: string; at: number }[] = []
    const statFile = async (path: string) => {
      asked.push({ path, at: Date.now() })
      if (held && (held.only ?? path) === path) await held.shut
      if (lookMs) await new Promise((resolve) => setTimeout(resolve, lookMs))
      if (growing) looks.set(path, grown(looks.get(path)!))
      return looks.get(path)!
    }
    vi.useFakeTimers()
    const watcher = new Watcher({ followBySize: true, statFile, ...options })
    ends.push(() => watcher.stop())
    const add = async () => {
      for (const [i, transcriptPath] of paths.entries()) await watcher.addSession({ sessionId: `s${i}`, engine: 'codex', transcriptPath })
    }
    /** Holds the next looks, or those at [only], until the function it returns is called. */
    const holdLooks = (only?: string) => {
      const shut = gate()
      held = { ...shut, only }
      return () => { held = undefined; shut.open() }
    }
    /** From now, each transcript has grown at each look. */
    const grow = () => { growing = true }
    /** From now, each look answers a millisecond after it is asked, as one on disk does. */
    const slow = () => { lookMs = 1 }
    return { paths, looks, asked, watcher, add, holdLooks, grow, slow }
  }
  /** The same file grown by one byte, as a write would leave it. */
  const grown = (look: BigIntStats): BigIntStats => ({ ...look, size: look.size + 1n }) as BigIntStats

  it('ticks, batches and cools down by the bounds it names', () => {
    expect({ FOLLOW_TICK_MS, FOLLOW_HOT_MS, FOLLOW_QUIET_MS, FOLLOW_BATCH }).toEqual({
      FOLLOW_TICK_MS: 250, FOLLOW_HOT_MS: 10_000, FOLLOW_QUIET_MS: 1_000, FOLLOW_BATCH: 64,
    })
  })

  it('a turn no watch reports is read by its size, and so are the next two turns of the writer that holds it open', async () => {
    const { watcher, lines, write } = await followed()
    const pollAll = vi.spyOn(watcher, 'pollAll')
    const told: string[] = []
    for (const turn of [1, 2, 3]) {
      const records = [`{"turn":${turn},"type":"task_started"}`, `{"turn":${turn},"type":"agent_message"}`, `{"turn":${turn},"type":"task_complete"}`]
      for (const record of records) await write(`${record}\n`)
      told.push(...records)
      await until(`turn ${turn}`, () => lines.length === told.length)
    }
    expect(lines).toEqual(told)
    expect(pollAll).not.toHaveBeenCalled()
  })

  it.each([['win32', true], ['darwin', false], ['linux', false]] as const)('follows by size by default on %s: %s', async (platform, follows) => {
    const given = Object.getOwnPropertyDescriptor(process, 'platform')!
    let made: ReturnType<typeof quiet> | undefined
    Object.defineProperty(process, 'platform', { ...given, value: platform })
    try {
      // Only the default is asked of the platform, as the watcher is made.
      made = quiet(1, { followBySize: undefined })
      await made
    } finally { Object.defineProperty(process, 'platform', given) }
    const { asked, watcher, add } = await made
    watcher.start()
    await add()
    const looks = asked.length
    await vi.advanceTimersByTimeAsync(3 * FOLLOW_QUIET_MS)
    expect(asked.length - looks, 'looks by size').toBe(follows ? 3 : 0)
  })

  describe('its bounds', () => {
    it('looks at no more than its batch a tick, the longest due first', async () => {
      const { paths, asked, watcher, add, grow } = await quiet(100)
      watcher.start()
      await add()
      // Each grows at each look, so each is due at every tick.
      grow()
      const from = asked.length
      const perTick: number[] = []
      for (let tick = 0; tick < 8; tick++) {
        const before = asked.length
        await vi.advanceTimersByTimeAsync(FOLLOW_TICK_MS)
        perTick.push(asked.length - before)
      }
      // Quiet for its first second, then a full batch at every tick.
      expect(perTick).toEqual([0, 0, 0, 64, 64, 64, 64, 64])
      // The 36 the first batch left are the first of the next.
      const second = asked.slice(from + 64, from + 128).map(({ path }) => path)
      expect(new Set([...asked.slice(from, from + 64).map(({ path }) => path), ...second.slice(0, 36)])).toEqual(new Set(paths))
    })

    it('past its batch, a full batch a tick still, when each look answers a moment after its tick', async () => {
      // A look on disk answers a moment after the tick that asked it, so one being written was next due a moment after the
      // next tick, and past the batch that tick left it to the one after: 65 being written were each looked at every
      // 500 ms, not every 250.
      const { asked, watcher, add, grow, slow } = await quiet(FOLLOW_BATCH + 1)
      watcher.start()
      await add()
      grow()
      slow()
      await vi.advanceTimersByTimeAsync(2 * FOLLOW_QUIET_MS)
      const from = asked.length
      await vi.advanceTimersByTimeAsync(8 * FOLLOW_TICK_MS)
      expect(asked.length - from).toBe(8 * FOLLOW_BATCH)
    })

    it('one timer follows them all', async () => {
      const { watcher, add } = await quiet(100)
      watcher.start()
      await add()
      await vi.advanceTimersByTimeAsync(3 * FOLLOW_QUIET_MS)
      expect(vi.getTimerCount()).toBe(1)
    })

    it('wakes only when a look is due: once a quiet interval while every transcript is quiet', async () => {
      // Idle daemon work is a hot path: a tick that finds nothing due is a wakeup for nothing, on a battery all day.
      const { watcher, add } = await quiet(3)
      watcher.start()
      const from = Date.now()
      await add()
      const wakes: number[] = []
      while (Date.now() - from < 5 * FOLLOW_QUIET_MS) {
        await vi.advanceTimersToNextTimerAsync()
        wakes.push(Date.now() - from)
      }
      expect(wakes).toEqual([1, 2, 3, 4, 5].map((n) => n * FOLLOW_QUIET_MS))
    })

    it('quiet transcripts added a moment apart share one wakeup a quiet interval', async () => {
      // A tick looks at what would be due before the next could come: one followed 100 ms after another is not left to a
      // tick of its own (20 quiet files: 146 wakeups a minute, not 60, macOS bench, 2026-12-24).
      const { paths, asked, watcher } = await quiet(2)
      watcher.start()
      const from = Date.now()
      await watcher.addSession({ sessionId: 's0', engine: 'codex', transcriptPath: paths[0] })
      await vi.advanceTimersByTimeAsync(100)
      await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: paths[1] })
      const looked = asked.length
      const wakes: number[] = []
      while (Date.now() - from < 5 * FOLLOW_QUIET_MS) {
        await vi.advanceTimersToNextTimerAsync()
        wakes.push(Date.now() - from)
      }
      expect(wakes).toEqual([1, 2, 3, 4, 5].map((n) => n * FOLLOW_QUIET_MS))
      expect(asked.length - looked, 'each looked at once a wakeup').toBe(10)
    })

    it('past its batch, a tick looks at none before its time, which would take the place of one due', async () => {
      // 200 quiet files were each looked at about every 860 ms, not every second, as each tick filled its batch with those
      // due in the next 250 ms (macOS bench, 2026-12-24).
      // Its tick armed half a millisecond into one comes a moment early, as in the case below: those due then are still due.
      const { paths, asked, watcher } = await quiet(100)
      const from = performance.now()
      for (const [i, transcriptPath] of paths.entries()) {
        if (i === 50) await vi.advanceTimersByTimeAsync(100)
        await watcher.addSession({ sessionId: `s${i}`, engine: 'codex', transcriptPath })
      }
      const looked = asked.length
      vi.advanceTimersByTime(0.5)
      watcher.start()
      await vi.advanceTimersToNextTimerAsync()
      expect(performance.now() - from).toBe(FOLLOW_QUIET_MS - 0.5)
      expect(asked.slice(looked).map(({ path }) => paths.indexOf(path)).sort((a, b) => a - b), 'those due').toEqual([...Array(50).keys()])
    })

    it('a tick its timer brings a moment early looks at what is due then', async () => {
      // Node counts a timer in whole milliseconds from a start it truncates, so a tick may come up to one early (1 of 6 did,
      // macOS bench, 2026-12-24). The fake clock truncates a delay as well: armed half a millisecond into one, it comes so.
      const { asked, watcher, add } = await quiet(1)
      await add()
      const looked = asked.length
      vi.advanceTimersByTime(0.5)
      watcher.start()
      await vi.advanceTimersByTimeAsync(FOLLOW_QUIET_MS - 0.5)
      expect(asked.length - looked, 'looked at when due').toBe(1)
    })

    it('a wall clock moved back holds up no look', async () => {
      // A virtual machine resumed, or an NTP correction, moves it back (e2e/clockjump.e2e.ts): its turns are still heard.
      const { asked, watcher, add } = await quiet(1)
      watcher.start()
      await add()
      await vi.advanceTimersByTimeAsync(FOLLOW_QUIET_MS)
      const from = asked.length
      vi.setSystemTime(Date.now() - 60 * 60_000)
      await vi.advanceTimersByTimeAsync(3 * FOLLOW_QUIET_MS)
      expect(asked.length - from).toBe(3)
    })

    it('a look that has not answered holds up no other transcript, and is not asked again while it is out', async () => {
      // A slow disk or a network folder: its stat may take seconds, and the others' turns go on meanwhile.
      const { paths: [slow, other], asked, watcher, add, holdLooks } = await quiet(2)
      watcher.start()
      await add()
      const from = asked.length
      const looksAt = (path: string) => asked.slice(from).filter((look) => look.path === path).length
      const release = holdLooks(slow)
      await vi.advanceTimersByTimeAsync(5 * FOLLOW_QUIET_MS)
      expect([looksAt(slow), looksAt(other)], 'while one look is out').toEqual([1, 5])
      release()
      await vi.advanceTimersByTimeAsync(FOLLOW_QUIET_MS)
      expect([looksAt(slow), looksAt(other)], 'once it answered').toEqual([2, 6])
    })

    it('looks at nothing and keeps no timer before its start, with nothing followed, after the last goes, and after its stop', async () => {
      const { paths, asked, watcher, add } = await quiet(2)
      const looksAt = (path: string) => asked.filter((look) => look.path === path).length
      await add()
      await vi.advanceTimersByTimeAsync(3 * FOLLOW_QUIET_MS)
      expect({ looks: asked.length, timers: vi.getTimerCount() }, 'before its start').toEqual({ looks: 2, timers: 0 })
      for (const [i] of paths.entries()) await watcher.removeSession(`s${i}`)
      watcher.start()
      await vi.advanceTimersByTimeAsync(3 * FOLLOW_QUIET_MS)
      expect({ looks: asked.length, timers: vi.getTimerCount() }, 'nothing followed').toEqual({ looks: 2, timers: 0 })

      await add()
      await vi.advanceTimersByTimeAsync(FOLLOW_QUIET_MS)
      expect(paths.map(looksAt), 'each looked at once since its add').toEqual([3, 3])
      await watcher.removeSession('s0')
      await vi.advanceTimersByTimeAsync(FOLLOW_QUIET_MS)
      expect(paths.map(looksAt), 'the one left looked at').toEqual([3, 4])
      await watcher.removeSession('s1')
      let looked = asked.length
      await vi.advanceTimersByTimeAsync(3 * FOLLOW_QUIET_MS)
      expect({ looks: asked.length - looked, timers: vi.getTimerCount() }, 'after the last goes').toEqual({ looks: 0, timers: 0 })

      await add()
      await vi.advanceTimersByTimeAsync(FOLLOW_QUIET_MS)
      expect(asked.length - looked, 'followed again').toBe(4)
      await watcher.stop()
      looked = asked.length
      await vi.advanceTimersByTimeAsync(3 * FOLLOW_QUIET_MS)
      expect({ looks: asked.length - looked, timers: vi.getTimerCount() }, 'after its stop').toEqual({ looks: 0, timers: 0 })
    })

    it('looks at a transcript at every tick for its hot spell after a change, then once in its quiet interval', async () => {
      const { paths: [path], looks, asked, watcher, add } = await quiet(1)
      watcher.start()
      const from = Date.now()
      await add()
      await vi.advanceTimersByTimeAsync(1_500)
      looks.set(path, grown(looks.get(path)!))
      await vi.advanceTimersByTimeAsync(12_500)
      const at = asked.slice(1).map((look) => look.at - from)
      expect(at.slice(1).map((time, i) => time - at[i])).toEqual([1_000, ...Array(40).fill(250), 1_000, 1_000])
      expect(at[0]).toBe(1_000)
    })

    it('a quiet transcript is looked at, never opened, and a Cursor one is read whole once at each change, by whichever read comes first', async () => {
      const opened: string[] = []
      const openFile = async (path: string) => { opened.push(path); return openTranscript(path) }
      const { paths: [codex, cursor], looks, asked, watcher } = await quiet(2, { openFile })
      const lines: string[] = []
      watcher.on('line', (event: LineEvent) => lines.push(event.text))
      watcher.start()
      await watcher.addSession({ sessionId: 'x', engine: 'codex', transcriptPath: codex })
      // Its add reads a Cursor transcript whole, once.
      await watcher.addSession({ sessionId: 'c', engine: 'cursor', transcriptPath: cursor })
      expect(opened).toEqual([cursor])
      await vi.advanceTimersByTimeAsync(3 * FOLLOW_QUIET_MS)
      expect(asked.filter((look) => look.path === codex), 'looks at the quiet one').toHaveLength(4)
      expect(opened).toEqual([cursor])

      for (const change of [1, 2]) {
        await appendFile(cursor, `{"c":${change}}\n`)
        looks.set(cursor, await stat(cursor, { bigint: true }))
        await vi.advanceTimersByTimeAsync(FOLLOW_QUIET_MS)
        await vi.waitFor(() => expect(lines).toHaveLength(change))
        await vi.advanceTimersByTimeAsync(3 * FOLLOW_QUIET_MS)
        expect(opened, `after change ${change}`).toEqual([cursor, ...Array(change).fill(cursor)])
      }

      // Read by a drain before its look: the look finds what that read took, and reads nothing.
      await appendFile(cursor, '{"c":3}\n')
      looks.set(cursor, await stat(cursor, { bigint: true }))
      await watcher.pollSession('c')
      const drained = asked.length
      await vi.advanceTimersByTimeAsync(3 * FOLLOW_QUIET_MS)
      expect(asked.length - drained, 'looked at since').toBeGreaterThan(0)
      expect(opened, 'after a drain').toHaveLength(4)

      // Its watch heard it, and the read it asked for is due as the look comes: the look leaves the change to that read.
      await appendFile(cursor, '{"c":4}\n')
      looks.set(cursor, await stat(cursor, { bigint: true }))
      const last = asked.filter((look) => look.path === cursor).at(-1)!.at
      await vi.advanceTimersByTimeAsync(last + FOLLOW_TICK_MS - 10 - Date.now())
      internals(watcher).watcher!.emit('change', cursor)
      await vi.advanceTimersByTimeAsync(FOLLOW_TICK_MS)
      await vi.waitFor(() => expect(lines).toHaveLength(4))
      await vi.advanceTimersByTimeAsync(3 * FOLLOW_QUIET_MS)
      expect(asked.filter((look) => look.path === cursor).at(-1)!.at - last, 'looked at since').toBeGreaterThan(FOLLOW_TICK_MS)
      expect(opened, 'after its watch\'s read').toHaveLength(5)
      expect(lines).toEqual(['{"c":1}', '{"c":2}', '{"c":3}', '{"c":4}'])
      expect(opened.includes(codex)).toBe(false)
    })
  })

  it.skipIf(win)('a transcript gone, or no longer a regular file, is looked at in silence: nothing said refused, nothing read', async () => {
    const { statFile, looked } = gated()
    const { dir, transcriptPath: gone, watcher, lines, history } = await followed({ statFile })
    const fifo = join(dir, 'fifo.jsonl')
    await writeFile(fifo, '{"n":0}\n')
    await tail(watcher, 'p', 'codex', fifo)
    const refused = vi.fn()
    watcher.on('refused', refused)
    await rm(gone)
    notAFile(fifo)
    const from = looked.length
    const looksAt = (path: string) => looked.slice(from).filter((at) => at === path).length
    await until('two looks at each', () => looksAt(gone) >= 2 && looksAt(fifo) >= 2)
    expect({ refused: refused.mock.calls, lines, history }).toEqual({ refused: [], lines: [], history: [] })
  })

  it('a held tail is looked at but not read, and its release delivers every line once', async () => {
    const { statFile, looked } = gated()
    const { transcriptPath, watcher, lines, write } = await followed({ statFile })
    const hold = (await watcher.hold(SID, transcriptPath))!
    await write('{"n":1}\n{"n":2}\n')
    const from = looked.length
    await until('two looks while held', () => looked.length - from >= 2)
    expect(lines).toEqual([])
    hold.release()
    await until('the lines', () => lines.length === 2)
    await watcher.pollAll()
    expect(lines).toEqual(['{"n":1}', '{"n":2}'])
  })

  it.each(['removed', 'stopped'] as const)('a transcript %s while its look waits is not read, and no timer is left', async (end) => {
    const opened: string[] = []
    const openFile = async (path: string) => { opened.push(path); return openTranscript(path) }
    const { paths: [path], looks, asked, watcher, add, holdLooks } = await quiet(1, { openFile })
    const lines: string[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    watcher.start()
    await add()
    const release = holdLooks()
    await appendFile(path, '{"n":1}\n')
    looks.set(path, await stat(path, { bigint: true }))
    await vi.advanceTimersByTimeAsync(FOLLOW_QUIET_MS)
    expect(asked, 'the add\'s look, and one that waits').toHaveLength(2)
    if (end === 'removed') await watcher.removeSession('s0')
    else await watcher.stop()
    release()
    await vi.advanceTimersByTimeAsync(3 * FOLLOW_QUIET_MS)
    expect({ looks: asked.length, opened, lines, timers: vi.getTimerCount() }).toEqual({ looks: 2, opened: [], lines: [], timers: 0 })
  })

  it.each([['look', 'EBUSY', 'codex'], ['read', 'EPERM', 'codex'], ['look', 'ENOENT', 'codex'], ['read', 'ENOENT', 'codex'],
    ['read', 'EBUSY', 'cursor']] as const)('a %s that fails with %s for a moment is tried again at the next look, and the %s tail goes on', async (where, code, engine) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => error.mockRestore())
    let failing = 0
    let failed = 0
    const fails = (at: typeof where): void => {
      if (where !== at || failing === 0) return
      failing--
      failed++
      throw failure(code)
    }
    const { watcher, lines, write } = await followed({
      statFile: async (path) => { fails('look'); return realStat(path) },
      openFile: async (path) => { fails('read'); return openTranscript(path) },
    }, engine)
    failing = 2
    await write('{"n":1}\n')
    await until('the line', () => lines.length === 1)
    expect(failed).toBe(2)
    await write('{"n":2}\n')
    await until('the next line', () => lines.length === 2)
    await watcher.pollAll()
    expect(lines).toEqual(['{"n":1}', '{"n":2}'])
    // A failed look is silent; a failed read is said as it is today, at each read (a Cursor one is not).
    expect(error.mock.calls).toEqual(where === 'read' && engine === 'codex' ? Array(2).fill([`[watcher] read failed · ${code}`]) : [])
  })

  it('a read whose own look finds the transcript gone for a moment is read again at the next look, which saw no change', async () => {
    const { paths: [path], looks, watcher, add } = await quiet(1)
    const lines: string[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    watcher.start()
    await add()
    // The follow's look sees it grow; the read that follows finds it gone.
    await rm(path)
    looks.set(path, grown(looks.get(path)!))
    await vi.advanceTimersByTimeAsync(FOLLOW_QUIET_MS)
    await vi.waitFor(() => expect(internals(watcher).files.get(path)?.reading).toBe(false))
    await writeFile(path, '{"n":0}\n{"n":1}\n')
    await vi.advanceTimersByTimeAsync(FOLLOW_TICK_MS)
    await vi.waitFor(() => expect(lines).toEqual(['{"n":1}']))
  })

  it('a read that keeps failing is tried again through its hot spell only, then waits for the next change', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => error.mockRestore())
    let opens = 0
    let refuse = true
    const openFile = async (path: string) => {
      opens++
      if (refuse) throw failure('EACCES')
      return openTranscript(path)
    }
    const { paths: [path], looks, watcher, add } = await quiet(1, { openFile })
    const lines: string[] = []
    watcher.on('line', (event: LineEvent) => lines.push(event.text))
    // Tick by tick, each read's own look (on disk) done before the next tick. Waited for in real time: vi.waitFor moves
    // the fake clock as it waits, which on a loaded machine brought the next look while that read was still out, and the
    // look left the change to it (39 tries of 40, 2 runs of 6).
    const ticks = async (ms: number) => {
      for (let at = 0; at < ms; at += FOLLOW_TICK_MS) {
        await vi.advanceTimersByTimeAsync(FOLLOW_TICK_MS)
        for (let waited = 0; internals(watcher).files.get(path)?.reading; waited += 5) {
          if (waited > 10_000) throw new Error('timed out waiting for the read')
          await new Promise((resolve) => realTimeout(resolve, 5))
        }
      }
    }
    const change = async (line: string) => {
      await appendFile(path, `${line}\n`)
      looks.set(path, await stat(path, { bigint: true }))
    }
    watcher.start()
    await add()
    await change('{"n":1}')
    // Seen at the first look, then tried at every tick of its hot spell.
    await ticks(FOLLOW_QUIET_MS + FOLLOW_HOT_MS)
    expect(opens, 'tried while hot').toBe(FOLLOW_HOT_MS / FOLLOW_TICK_MS)
    // Quiet now: not opened again, nor said again.
    await ticks(5 * FOLLOW_QUIET_MS)
    expect(opens, 'opened while quiet').toBe(FOLLOW_HOT_MS / FOLLOW_TICK_MS)
    expect(error).toHaveBeenCalledTimes(opens)
    // The next change is read, the one before with it.
    refuse = false
    await change('{"n":2}')
    await vi.advanceTimersByTimeAsync(FOLLOW_QUIET_MS)
    await vi.waitFor(() => expect(lines).toEqual(['{"n":1}', '{"n":2}']))
  })

  it('a new file put at its path is read from there, and followed on', async () => {
    const { transcriptPath, writer, watcher, lines, history, write } = await followed()
    await write('{"n":1}\n')
    await until('the line', () => lines.length === 1)
    // Its writer gone, a new one makes a file shorter than what was read, holds it open, and puts it at the path.
    await writer.close()
    const next = await open(`${transcriptPath}.new`, 'a')
    ends.push(() => next.close())
    await next.appendFile('{"r":1}\n')
    await rename(`${transcriptPath}.new`, transcriptPath)
    await until('the new file', () => history.length === 1)
    await next.appendFile('{"r":2}\n')
    await until('the new file\'s next line', () => lines.length === 2)
    await watcher.pollAll()
    expect({ lines, history }).toEqual({ lines: ['{"n":1}', '{"r":2}'], history: ['{"r":1}'] })
  })

  it('a transcript cut and written shorter is read once from its first byte, as history, and followed on', async () => {
    const { statFile, close } = gated()
    const { writer, watcher, lines, history, write } = await followed({ statFile })
    await write('{"n":1}\n{"n":2}\n')
    await until('the lines', () => lines.length === 2)
    // Between two looks: cut, and written again shorter than what the tail had read.
    let looks = await close()
    await writer.truncate(0)
    await write('{"r":1}\n')
    looks()
    await until('the rewrite', () => history.length === 1)
    await write('{"r":2}\n')
    await until('the line after it', () => lines.length === 3)
    await watcher.pollAll()
    expect({ lines, history }).toEqual({ lines: ['{"n":1}', '{"n":2}', '{"r":2}'], history: ['{"r":1}'] })

    // Rewritten in place by a producer that moves the tail to its new length (setTail, the Codex resume repair):
    // nothing is read again, and the next line is read once.
    looks = await close()
    await writer.truncate(0)
    await write('{"r":1}\n')
    watcher.setTail(SID, Buffer.byteLength('{"r":1}\n'))
    looks()
    await write('{"r":3}\n')
    await until('the line after the repair', () => lines.length === 4)
    await watcher.pollAll()
    expect({ lines, history }).toEqual({ lines: ['{"n":1}', '{"n":2}', '{"r":2}', '{"r":3}'], history: ['{"r":1}'] })
  })
})

it('says whether all a transcript had is delivered (#6258)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'harness-caught-up-')); cleanup.push(dir)
  const file = join(dir, 'rollout.jsonl')
  await writeFile(file, '')
  const watcher = new Watcher(), lines: string[] = []
  let on = true
  watcher.on('line', (event: LineEvent) => { lines.push(event.text) })
  onTestFinished(() => watcher.stop())
  expect(await watcher.caughtUp('s1')).toBe(false)
  await watcher.addSession({ sessionId: 's1', engine: 'codex', transcriptPath: file }, { deliveryAllowed: () => on })
  await appendFile(file, '{"a":1}\n')
  expect(await watcher.caughtUp('s1')).toBe(true)
  expect(lines).toEqual(['{"a":1}'])
  // A line still being written is not read.
  await appendFile(file, '{"b":')
  expect(await watcher.caughtUp('s1')).toBe(false)
  await appendFile(file, '1}\n')
  expect(await watcher.caughtUp('s1')).toBe(true)
  on = false
  await appendFile(file, '{"a":2}\n')
  expect(await watcher.caughtUp('s1')).toBe(false)
  await rm(file)
  await expect(watcher.caughtUp('s1')).rejects.toThrow()
})
