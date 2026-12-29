/** Registration-driven JSONL tailer. It watches only transcript files already admitted by the
 * tmux-backed registry, so inactive Claude/Codex history is never discovered or exposed. */

import { EventEmitter } from 'events'
import chokidar, { type FSWatcher } from 'chokidar'
import type { BigIntStats } from 'fs'
import type { FileHandle } from 'fs/promises'
import { basename, dirname } from 'path'
import type { LiveStamp } from '../engines/worker/liveProtocol.js'
import { openTranscript, TranscriptRefused, transcriptRealpath, transcriptStat } from '../engines/kit/transcriptOpen.js'
import type { AgentEngine } from '../engines/types.js'
import { errorKind } from '../lib/log.js'
import { guardTranscripts, pathToWatch } from '../lib/pathToWatch.js'
import { isTranscriptFile, transcriptWaits } from '../lib/transcriptWaits.js'

export interface WatchedSession {
  sessionId: string
  engine: AgentEngine
  transcriptPath: string
}

export interface LineEvent {
  sessionId: string
  engine: AgentEngine
  projectDir: string
  text: string
  seq: number
  ts: number
  /** The byte after the line: where a tail started again for the session resumes (engines/others/streams.ts). Cursor's
   *  transcript is read whole each time; this is still its exact UTF-8 boundary. */
  next?: number
  stamp?: LiveStamp | null
}

/**
 * Lines that were ALREADY ON DISK when this tail started reading them — a `fromStart` attach of a file
 * with content, or a re-read after the file shrank under us. They are emitted as one batch, on
 * `'history'` rather than `'line'`, because the consumer has to know where the batch ENDS: everything in
 * it is the past except a turn still open at its last line, and only the whole batch can say which.
 * Measured on prod (2026-09-17): one agent's 42 turns landed in the same second, all of them re-reads of
 * prompts already answered — counted as 42 turns started that day.
 */
export interface HistoryEvent {
  sessionId: string
  engine: AgentEngine
  lines: LineEvent[]
}

/** A tailed session's delivery, held by an attach (see `Watcher.hold`). */
export interface TailHold {
  /** The byte the next undelivered line starts at. */
  readonly offset: number
  /** The hold let go on its own after its timeout: delivery resumed into whatever it was feeding, from
   *  where it had stopped, and a later `release` changes nothing. */
  readonly expired: boolean
  /** Resume delivery — from `offset` when given (where the caller's own read stopped), unless the tail
   *  was moved under the hold (`setTail`), whose position then stands. Idempotent. */
  release(offset?: number | null): void
}

/** A transcript rewritten in place with more history than one batch should hold — a long one whose
 *  owner rewrote it. The tail now starts at its new end; the session's state is rebuilt by attaching it
 *  again, from its end. */
export interface RewrittenEvent {
  sessionId: string
  engine: AgentEngine
  transcriptPath: string
}

/** A read found that the transcript is not a regular file: said at each one that does, its cursor left where it is. */
export interface RefusedEvent {
  sessionId: string
  engine: AgentEngine
  transcriptPath: string
}

/** How much the tail reads at once: a tail that fell behind reads its backlog a chunk at a time, never
 *  in one buffer as large as everything appended since. */
export const READ_CHUNK_BYTES = 8 * 1024 * 1024
/** The most history replayed as one batch. A file that shrank to more than this is attached again. */
export const HISTORY_MAX_BYTES = 32 * 1024 * 1024

/** The longest a session's live delivery may stay held. An attach still running by then lets it go
 *  (`TailHold.expired`) and must keep the normalizer delivery went back to. */
export const HOLD_TIMEOUT_MS = 30_000

/** The most one real-path look may take: a drive that does not answer (a mapped network drive, a stale NFS mount) names no
 *  file past it, and the two spellings are then another file each, as two texts were before #6088. */
export const SAME_TRANSCRIPT_MS = 2_000

/** Whether [a] and [b] name one transcript: the same text, with no look at the disk; else the same real path, both looked
 *  up now (a link, a junction, `/private`, a Windows short name, other letters). Codex names a resumed rollout by its real
 *  path, through an account's `sessions` link, while its restart follows the account's spelling (#6088). Asked only as a
 *  tail starts or an attach comes, never per line. One that cannot be resolved (missing, refused, past the bound) is no
 *  other file's: two different files are never taken for one. Such a look is said once, to [warn], by its error's kind or
 *  as a timeout: never a path. */
export async function sameTranscript(a: string, b: string, warn: (line: string) => void): Promise<boolean> {
  if (a === b) return true
  let failed: string | undefined
  const real = (path: string): Promise<string | null> => new Promise((resolve) => {
    const timer = setTimeout(() => { failed ??= 'timeout'; resolve(null) }, SAME_TRANSCRIPT_MS)
    timer.unref()
    void transcriptRealpath(path).then(resolve, (error: unknown) => { failed ??= errorKind(error); resolve(null) }).finally(() => clearTimeout(timer))
  })
  const [first, second] = await Promise.all([real(a), real(b)])
  if (failed !== undefined) warn(`named another way · could not look it up: ${failed}`)
  return first !== null && first === second
}

/** Where a tail's look says what it found: after what each puts first, the session's 8 letters, never a path. */
export interface LookLines { info(line: string): void; warn(line: string): void }

/** Whether [path] names, another way, the file a session's tail reads at [at]: one look (`sameTranscript`), and the tail
 *  still the session's once it has ([still]). Said once a spelling, as the tail is taken over, or as the look failed. Both
 *  tailers ask it: the local watcher and the engine worker's (core/engines/liveSessions.ts). */
export async function namedAnotherWay(at: string, path: string, still: () => boolean, say: LookLines): Promise<boolean> {
  if (!await sameTranscript(at, path, say.warn) || !still()) return false
  say.info('named another way · took over its tail')
  return true
}
/** Following by size (Windows, see `Watcher`'s constructor): a tick at most this often. */
export const FOLLOW_TICK_MS = 250
/** A transcript that changed this recently is looked at every tick: a turn is being written. */
export const FOLLOW_HOT_MS = 10_000
/** Any other is looked at this often. */
export const FOLLOW_QUIET_MS = 1_000
/** The most transcripts one tick looks at, those due longest first. With more due, the intervals stretch. */
export const FOLLOW_BATCH = 64

interface FileState extends WatchedSession {
  /** Given the ids of a bigint stat: a Number one rounds NTFS's file ids above 2^53. */
  stamp?: (device: bigint, inode: bigint, first: Buffer, last: Buffer) => LiveStamp
  /** The owner can hold delivery or refuse a whole-file snapshot before it is allocated. */
  deliveryAllowed?: (size?: number) => boolean
  offset: number
  /** Bytes below this were on disk before the current read cursor was placed — history, not live. */
  historicalUntil: number
  /** The end of the file not yet ending in a newline: raw bytes, decoded only once the line is whole,
   *  so a character split between two reads is not mangled and positions stay byte-exact. Kept as the
   *  pieces read, joined once when the line ends: a long line is not copied again at every read. */
  partial: Buffer[]
  partialBytes: number
  seq: number
  debounce: NodeJS.Timeout | null
  reading: boolean
  pending: boolean
  /** Attaches holding delivery (see `hold`); nothing is read while any does. */
  holds: Set<TailHold>
  /** Settled when the last hold is released: what a drain waits on. */
  unheld: Promise<void> | null
  settleUnheld: (() => void) | null
  /** How many times `setTail` moved the tail: a hold taken before a move cannot put it back. */
  moves: number
  cursorLines: string[]
  /** The path chokidar was given for it (lib/pathToWatch.ts), none when it could not be watched. */
  watchedAs: string | undefined
  /** A read of it was refused: what watched it may have ended with that (lib/pathToWatch.ts). A Cursor tail is gone by then
   *  (engines/others/streams.ts). */
  unwatched: boolean
  /** The spelling its session's last attach named it by, which may be another than the one it is read by (#6088): known
   *  with no look again, and what it tells names it so, as the session's row does. */
  named: string
  /** Following by size: the file as it was last looked at (or read whole, for Cursor), when it is next due a look, and
   *  when it last changed, on the monotonic clock: a wall clock moved back would hold every look up for as long. */
  seen: BigIntStats | undefined
  due: number
  changedAt: number
  /** Its look is out: it is not asked again until that one answers. */
  looking: boolean
  /** A change the follow saw, or a read that failed, is not read yet: the next look while hot reads it, changed or not. */
  unread: boolean
}

const DEBOUNCE_MS = 40

export class Watcher extends EventEmitter {
  private watcher: FSWatcher | null = null
  private files = new Map<string, FileState>()
  private bySession = new Map<string, string>()
  /** Each watched transcript by the path chokidar was given, which names its changes: on Windows its long name. */
  private watched = new Map<string, string>()

  private readonly readChunkBytes: number
  private readonly historyMaxBytes: number
  private readonly openFile: (filePath: string) => Promise<FileHandle>
  private readonly followBySize: boolean
  private readonly statFile: (filePath: string) => Promise<BigIntStats>
  private followTimer: NodeJS.Timeout | null = null
  /** When the armed tick comes, and when the last one came: two ticks are FOLLOW_TICK_MS apart at the closest. */
  private followAt = 0
  private tickedAt = -Infinity

  /** `openFile` is how a transcript is opened for reading: swapped in tests for one cut short as it is read. `statFile`
   *  is how one is looked at, swapped in tests as `openFile` is.
   *
   *  `followBySize`: Windows' watch hears no write to a file another process holds open (docs/windows-rules.md: fs.watch
   *  saw none of 5 writes, fs.watchFile all 5, VM, 2026-11-20), and Codex holds its rollout open from its creation, so
   *  every turn of a new conversation went unheard until the 5-minute reconcile (#6110). On Windows, then, every tailed
   *  transcript is also followed by its size: one timer for all, at most FOLLOW_BATCH looks a tick, none while nothing
   *  is followed. It is polling, which push replaces everywhere else, so it is on only there; tests turn it on. */
  constructor(options: { readChunkBytes?: number; historyMaxBytes?: number; openFile?: (filePath: string) => Promise<FileHandle>
    followBySize?: boolean; statFile?: (filePath: string) => Promise<BigIntStats> } = {}) {
    super()
    this.readChunkBytes = options.readChunkBytes ?? READ_CHUNK_BYTES
    this.historyMaxBytes = options.historyMaxBytes ?? HISTORY_MAX_BYTES
    this.openFile = options.openFile ?? openTranscript
    this.followBySize = options.followBySize ?? process.platform === 'win32'
    // Exact ids: a Number one rounds NTFS's file ids above 2^53, and a new file at the path is a change.
    this.statFile = options.statFile ?? ((filePath) => transcriptStat(filePath, process.platform, { bigint: true }))
  }

  start(): void {
    if (this.watcher) return
    this.watcher = guardTranscripts(chokidar.watch([], { ignoreInitial: false, alwaysStat: true }))
    const tailed = (watchedAs: string): string => this.watched.get(watchedAs) ?? watchedAs
    this.watcher
      .on('add', (filePath: string) => this.schedule(tailed(filePath)))
      .on('change', (filePath: string) => { this.noteChange(tailed(filePath)); this.schedule(tailed(filePath)) })
      .on('unlink', (filePath: string) => {
        const state = this.files.get(tailed(filePath))
        if (!state) return
        state.pending = true // keep registration; a rotate/recreate may follow
        this.waitFor(state)
      })
      .on('error', (err: unknown) => console.error('[watcher] error:', errorKind(err)))
    for (const state of this.files.values()) this.watch(state)
    this.follow()
  }

  /** Attach one trusted transcript. Runtime hydration is handled by cli.ts; the tail starts at EOF, or at
   *  `fromOffset` — where that hydration stopped reading — so a record written while it read is tailed
   *  rather than lost between the two. False when what is there is not a regular file, which is said as at a read: a
   *  tail started there would deliver as new all it holds once it is one, so none is. */
  async addSession(session: WatchedSession, opts: { fromStart?: boolean; fromOffset?: number; cursorLines?: readonly string[]; stamp?: FileState['stamp']; validate?: () => Promise<void>; current?: () => boolean; deliveryAllowed?: (size?: number) => boolean } = {}): Promise<void | false> {
    const oldPath = this.bySession.get(session.sessionId), old = oldPath === undefined ? undefined : this.files.get(oldPath)
    // The session's own file under another spelling keeps its tail, taken over below as for the same text (#6088). After an
    // attach's read (`fromOffset`) only as its hold proved it (`named`): the tail starts where that read stopped otherwise.
    const kept = oldPath !== undefined && old !== undefined && (oldPath === session.transcriptPath || old.named === session.transcriptPath
      || (opts.fromOffset === undefined && await this.tailNamed(session.sessionId, oldPath, old, session.transcriptPath)))
    if (oldPath && !kept) await this.removeSession(session.sessionId)

    let offset = 0
    let cursorLines: string[] = []
    let size = 0
    let refused = false
    let seen: BigIntStats | undefined
    try { seen = await this.statFile(session.transcriptPath); size = Number(seen.size) } catch (err) { refused = err instanceof TranscriptRefused }
    if (!opts.fromStart && !refused) {
      // A file that shrank since is a rewrite; its tail starts at the new end, as without an offset.
      offset = opts.fromOffset !== undefined && opts.fromOffset <= size ? opts.fromOffset : size
      if (session.engine === 'cursor') {
        try { cursorLines = opts.cursorLines ? [...opts.cursorLines] : completeLines((await this.readWhole(session.transcriptPath)).subarray(0, offset).toString('utf8')) } catch (err) { refused = err instanceof TranscriptRefused }
      }
    }
    if (opts.current?.() === false) return
    if (opts.validate) await opts.validate()
    if (opts.current?.() === false) return
    if (refused) {
      this.emit('refused', { sessionId: session.sessionId, engine: session.engine, transcriptPath: session.transcriptPath } satisfies RefusedEvent)
      return false
    }
    const tailedAs = kept && this.files.get(oldPath) === old ? oldPath : session.transcriptPath
    const existing = this.files.get(tailedAs)
    if (existing) {
      this.rewatch(existing)
      existing.engine = session.engine
      existing.sessionId = session.sessionId
      existing.named = session.transcriptPath
      this.bySession.set(session.sessionId, tailedAs)
      return
    }
    // Two rounds of "the CLI accepted it but the adapter never saw the line" were spent guessing whether
    // this registration had happened at all. Say it once per file, with the offset it starts from.
    console.log(`[watcher] tail ${session.engine} ${session.sessionId.slice(0, 8)} @${offset}`)
    // On Windows chokidar is given its long name: a folder watched by a short one would abort the core at its first
    // change (lib/pathToWatch.ts). One that cannot be watched is still read by the reconciliation's pollAll.
    const watchedAs = pathToWatch(session.transcriptPath)
    const state: FileState = {
      ...session,
      stamp: opts.stamp,
      deliveryAllowed: opts.deliveryAllowed,
      offset,
      // A `fromStart` tail of a file that already has content reads that content as history.
      historicalUntil: opts.fromStart ? size : 0,
      partial: [],
      partialBytes: 0,
      seq: 0,
      debounce: null,
      reading: false,
      pending: false,
      holds: new Set(),
      unheld: null,
      settleUnheld: null,
      moves: 0,
      cursorLines,
      watchedAs,
      unwatched: false,
      named: session.transcriptPath,
      seen,
      due: performance.now() + FOLLOW_QUIET_MS,
      changedAt: -Infinity,
      looking: false,
      unread: false,
    }
    this.files.set(session.transcriptPath, state)
    this.bySession.set(session.sessionId, session.transcriptPath)
    if (watchedAs !== undefined) {
      this.watched.set(watchedAs, session.transcriptPath)
      // One not there yet is waited for (lib/transcriptWaits.ts): chokidar, handed only regular files, would not tell
      // when it appears.
      if (seen) this.watch(state)
      else this.waitFor(state)
    }
    this.follow()
    if (opts.fromStart || offset < size) this.schedule(session.transcriptPath)
  }

  /**
   * Stop delivering a tailed session's lines from `transcriptPath`, and say where delivery stopped: the
   * byte its next line starts at. Waits out a read already in progress. Null when that file is not the
   * one being tailed for the session.
   *
   * A re-attach rebuilds the session's normalizer from the transcript while the old one is still the
   * one being fed. Holding the tail is what lets it read exactly up to where the old one stopped and
   * hand everything after that to the new one: a line written meanwhile is neither lost to the
   * normalizer being replaced nor read twice. Every hold must be released. One held past `timeoutMs`
   * lets go on its own and says so (`expired`), so a stream is never frozen for good; the attach that
   * held it must then keep the normalizer delivery resumed into, which has seen every line since.
   *
   * The tailed file named another way is held too (#6088): a hook that spells it otherwise than the restart did would
   * otherwise fold, as history, a turn the tail had not delivered yet. An [attach]'s hold (core/transcripts/attach.ts)
   * names the tail as its row does now (`named`); a hold that is not one, the Codex resume repair's by the path it
   * located, names nothing. An attach makes one hold, so it looks at the disk once at most: two looks could answer
   * otherwise, and a tail kept by the second at its own position would deliver again what the attach read after the
   * first found none.
   */
  async hold(sessionId: string, transcriptPath: string, timeoutMs = HOLD_TIMEOUT_MS, attach = false): Promise<TailHold | null> {
    const at = this.bySession.get(sessionId), state = at === undefined ? undefined : this.files.get(at)
    if (at === undefined || !state || (at !== transcriptPath && state.named !== transcriptPath
      && !await this.tailNamed(sessionId, at, state, transcriptPath))) return null
    if (attach) state.named = transcriptPath
    if (!state.holds.size) state.unheld = new Promise((resolve) => { state.settleUnheld = resolve })
    if (state.debounce) { clearTimeout(state.debounce); state.debounce = null }
    const moves = state.moves
    let offset = 0
    let released = false
    let expired = false
    const release = (to: number | null = null): void => {
      if (released) return
      released = true
      clearTimeout(timer)
      state.holds.delete(hold)
      if (to !== null && state.moves === moves) {
        state.offset = to
        state.partial = []
        state.partialBytes = 0
      }
      if (state.holds.size) return
      state.settleUnheld?.()
      state.unheld = null
      state.settleUnheld = null
      if (this.files.get(at) === state) this.schedule(at)
    }
    // Counted from the request: an attach that never lets go is hung however long its read took.
    const timer = setTimeout(() => {
      console.warn(`[watcher] ${sessionId.slice(0, 8)} held for ${timeoutMs} ms — letting its tail go`)
      expired = true
      release()
    }, timeoutMs)
    timer.unref()
    const hold: TailHold = {
      get offset() { return offset },
      get expired() { return expired },
      release,
    }
    state.holds.add(hold)
    while (state.reading) await new Promise((resolve) => setTimeout(resolve, 5))
    offset = state.offset - state.partialBytes
    return hold
  }

  /** Whether `transcriptPath` is the file being tailed for the session: by its own spelling, or the one its last attach
   *  proved. No look at the disk. */
  tails(sessionId: string, transcriptPath: string): boolean {
    const at = this.bySession.get(sessionId), state = at === undefined ? undefined : this.files.get(at)
    return !!state && (at === transcriptPath || state.named === transcriptPath)
  }

  /** Whether [path] names the file the session's tail [state] reads at [at] (`namedAnotherWay`). */
  private tailNamed(sessionId: string, at: string, state: FileState, path: string): Promise<boolean> {
    const who = `[watcher] ${state.engine} ${sessionId.slice(0, 8)}`
    return namedAnotherWay(at, path, () => this.bySession.get(sessionId) === at && this.files.get(at) === state,
      { info: (line) => console.log(`${who} ${line}`), warn: (line) => console.warn(`${who} ${line}`) })
  }

  /** Move a byte-tailed session's read cursor to a known length after the file was rewritten in place
   *  by a trusted producer (e.g. the Codex resume reasoning-id repair). The repair shrinks the rollout
   *  mid-history; left alone, the next read would see `size < offset`, treat it as a truncation, reset
   *  to 0 and re-emit the whole conversation into the live normalizer. Pinning the offset to the new
   *  length keeps the invariant that every line is emitted exactly once. No-op when the session is not
   *  registered (the post-reboot restore path repairs before it re-attaches, so there is nothing to
   *  move). Call synchronously in the same tick as the rewrite, before the producer appends again. */
  setTail(sessionId: string, offset: number): void {
    const filePath = this.bySession.get(sessionId)
    if (!filePath) return
    const state = this.files.get(filePath)
    if (!state) return
    if (state.debounce) { clearTimeout(state.debounce); state.debounce = null }
    state.offset = offset
    state.partial = []
    state.partialBytes = 0
    // An attach holding the tail read the file as it was; where it stopped is no position in this one.
    state.moves++
  }

  async removeSession(sessionId: string): Promise<void> {
    const filePath = this.bySession.get(sessionId)
    if (!filePath) return
    this.bySession.delete(sessionId)
    const state = this.files.get(filePath)
    if (state?.debounce) clearTimeout(state.debounce)
    // Nothing is left to drain: a drain waiting for a hold here is done.
    state?.settleUnheld?.()
    this.files.delete(filePath)
    if (!this.files.size) this.unfollow()
    transcriptWaits.cancel(filePath)
    if (state?.watchedAs === undefined) return
    this.watched.delete(state.watchedAs)
    await this.watcher?.unwatch(state.watchedAs)
  }

  async stop(): Promise<void> {
    this.unfollow()
    for (const [filePath, state] of this.files) {
      if (state.debounce) clearTimeout(state.debounce)
      state.settleUnheld?.()
      transcriptWaits.cancel(filePath)
    }
    this.files.clear()
    this.bySession.clear()
    this.watched.clear()
    if (this.watcher) await this.watcher.close()
    this.watcher = null
  }

  /** Re-read every registered file to EOF. Used by the low-frequency full reconciliation pass. */
  async pollAll(): Promise<void> {
    await Promise.all([...this.files.keys()].map(async (filePath) => {
      await this.readNew(filePath)
      // A chokidar read may already own this file. readNew() marks it pending in that case;
      // wait for the owner to finish its pending pass so reconciliation really reaches EOF.
      while (this.files.get(filePath)?.reading) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }))
  }

  /** Deliver everything on disk now. A hold stops delivery where it is until its attach lets go —
   *  whether it landed before this drain or during its read — so the drain waits for it and reads on,
   *  until nothing holds the tail and no read asked for is left undone. With no hold left, a drain of a tail whose
   *  delivery is off returns at once: whoever turns delivery back on reads from where it stopped. */
  async pollSession(sessionId: string): Promise<void> {
    const filePath = this.bySession.get(sessionId)
    if (!filePath) return
    for (let state = this.files.get(filePath); state; state = this.files.get(filePath)) {
      if (state.unheld) { await state.unheld; continue }
      if (state.deliveryAllowed?.() === false) return
      await this.readNew(filePath)
      while (state.reading) await new Promise((resolve) => setTimeout(resolve, 10))
      if (!state.holds.size && !state.pending) return
    }
  }

  /** pollSession, and whether all its transcript had as it was asked is delivered (LiveSessions.caughtUp). */
  async caughtUp(sessionId: string): Promise<boolean> {
    const filePath = this.bySession.get(sessionId)
    if (!filePath) return false
    const { size } = await transcriptStat(filePath)
    await this.pollSession(sessionId)
    const state = this.files.get(filePath)
    return !!state && this.bySession.get(sessionId) === filePath && state.deliveryAllowed?.() !== false && state.offset >= size && !state.partialBytes
  }

  /** Chokidar told us the file moved. Logged for commandcode/devin only, whose whole turn lifecycle rides
   *  on these reads — for claude the hooks say the same thing and this would just be noise. */
  private noteChange(filePath: string): void {
    const state = this.files.get(filePath)
    if (state && (state.engine === 'commandcode' || state.engine === 'devin')) {
      console.log(`[watcher] change ${state.engine} ${state.sessionId.slice(0, 8)} @${state.offset}`)
    }
  }

  private schedule(filePath: string): void {
    const state = this.files.get(filePath)
    if (!state) return
    if (state.debounce) clearTimeout(state.debounce)
    state.debounce = setTimeout(() => {
      state.debounce = null
      void this.readNew(filePath)
    }, DEBOUNCE_MS)
  }

  private async readNew(filePath: string): Promise<void> {
    const state = this.files.get(filePath)
    if (!state || state.deliveryAllowed?.() === false) return
    if (state.reading || state.holds.size) { state.pending = true; return }
    state.reading = true
    try {
      do {
        state.pending = false
        await this.readOnce(filePath, state)
        // A hold taken during this read stops it here; `release` reads what is left.
      } while (state.pending && !state.holds.size && this.files.get(filePath) === state)
    } finally {
      state.reading = false
    }
  }

  private async readOnce(filePath: string, state: FileState): Promise<void> {
    if (state.engine === 'cursor') {
      await this.readCursor(filePath, state)
      return
    }
    let size: number
    try { size = (await transcriptStat(filePath)).size } catch (err) { state.unread = true; this.refused(filePath, state, err); return }
    if (this.files.get(filePath) !== state || state.deliveryAllowed?.() === false) return
    if (state.unwatched) this.rewatch(state)
    if (size < state.offset) {
      state.partial = []
      state.partialBytes = 0
      if (size > this.historyMaxBytes) {
        // Too much to replay as one batch of history: the tail starts at the new end, and the session is
        // attached again, which reads what it needs from that end (lib/attachTranscript.ts).
        state.offset = size
        state.historicalUntil = 0
        this.emit('rewritten', { sessionId: state.sessionId, engine: state.engine, transcriptPath: state.named } satisfies RewrittenEvent)
        return
      }
      // The file shrank: rewritten in place (or recreated). Whatever it holds now is read from byte 0,
      // and none of it is new to the world — it is history until the write that grows it past this.
      state.offset = 0
      state.historicalUntil = size
    }
    if (size <= state.offset) return

    const history: LineEvent[] = []
    try {
      const fh = await this.openFile(filePath)
      try {
        const info = state.stamp ? await fh.stat({ bigint: true }) : null
        const first = Buffer.alloc(info ? Math.min(512, size) : 0)
        const prior = Buffer.alloc(info ? Math.min(512, state.offset) : 0)
        if (info) { await fh.read(first, 0, first.length, 0); await fh.read(prior, 0, prior.length, state.offset - prior.length) }
        const stamp = info ? { device: info.dev, inode: info.ino, first, last: prior } : undefined
        while (state.offset < size) {
          const start = state.offset
          const chunk = Buffer.alloc(Math.min(this.readChunkBytes, size - start))
          const { bytesRead } = await fh.read(chunk, 0, chunk.length, start)
          if (!bytesRead || this.files.get(filePath) !== state || state.deliveryAllowed?.() === false) break
          state.offset = start + bytesRead
          this.takeChunk(filePath, state, chunk.subarray(0, bytesRead), start, history, stamp)
          // A hold taken meanwhile stops the read here; `release` reads what is left.
          if (state.holds.size) break
        }
      } finally {
        await fh.close()
      }
    } catch (err) {
      state.unread = true
      if (!this.refused(filePath, state, err)) console.error(`[watcher] read failed · ${errorKind(err)}`)
    }
    if (history.length && this.files.get(filePath) === state && state.deliveryAllowed?.() !== false) this.flushHistory(state, history)
  }

  /**
   * Lines are cut on the newline BYTE and decoded only once whole. Each line's byte position tells the
   * historical prefix of a read from its live rest: a file appended to between the cursor being placed
   * and this read has both. A line carried over from the last chunk began `partialBytes` before `start`.
   */
  private takeChunk(filePath: string, state: FileState, chunk: Buffer, start: number, history: LineEvent[], stamp?: { device: bigint; inode: bigint; first: Buffer; last: Buffer }): void {
    let lineStart = 0
    for (let newline = chunk.indexOf(10); newline >= 0; newline = chunk.indexOf(10, lineStart)) {
      if (stamp) stamp.last = Buffer.concat([stamp.last, chunk.subarray(Math.max(lineStart, newline + 1 - 512), newline + 1)]).subarray(-512)
      const linePos = lineStart === 0 ? start - state.partialBytes : start + lineStart
      const piece = chunk.subarray(lineStart, newline)
      const bytes = state.partial.length ? Buffer.concat([...state.partial, piece]) : piece
      state.partial = []
      state.partialBytes = 0
      lineStart = newline + 1
      const text = bytes.toString('utf8').replace(/\r$/, '')
      if (!text.trim()) continue
      const evt: LineEvent = {
        sessionId: state.sessionId,
        engine: state.engine,
        projectDir: basename(dirname(filePath)),
        text,
        seq: state.seq++,
        ts: Date.now(),
        next: start + newline + 1,
        ...(stamp ? { stamp: state.stamp!(stamp.device, stamp.inode, stamp.first.subarray(0, Math.min(512, start + newline + 1)), stamp.last) } : {}),
      }
      if (linePos < state.historicalUntil) { history.push(evt); continue }
      if (history.length) this.flushHistory(state, history)
      this.emit('line', evt)
    }
    if (stamp && lineStart < chunk.length) stamp.last = Buffer.concat([stamp.last, chunk.subarray(Math.max(lineStart, chunk.length - 512))]).subarray(-512)
    if (lineStart < chunk.length) {
      // A copy of a chunk's tail, so the rest of the chunk is not kept for it; a chunk that is all one
      // line is kept as read.
      state.partial.push(lineStart ? Buffer.from(chunk.subarray(lineStart)) : chunk)
      state.partialBytes += chunk.length - lineStart
    }
  }

  /** Whether a read failed because the transcript is not a regular file, which its session's owner is told. */
  private refused(filePath: string, state: FileState, err: unknown): boolean {
    if (!(err instanceof TranscriptRefused)) return false
    state.unwatched = true
    if (this.files.get(filePath) === state && state.deliveryAllowed?.() !== false) {
      this.emit('refused', { sessionId: state.sessionId, engine: state.engine, transcriptPath: state.named } satisfies RefusedEvent)
    }
    return true
  }

  /** Heard again: what chokidar did not watch as it was not a regular file it watches once it is unwatched and added. */
  private rewatch(state: FileState): void {
    state.unwatched = false
    if (state.watchedAs === undefined) return
    void this.watcher?.unwatch(state.watchedAs)
    this.watch(state)
  }

  /** Hands chokidar a tailed transcript, then looks at it once more: one that is no regular file by then (deleted since
   *  its look, or before the start) the guard refused, telling nobody (lib/pathToWatch.ts), so it is waited for. A look
   *  that settles once its session left, or the watcher stopped, does nothing. */
  private watch(state: FileState): void {
    if (state.watchedAs === undefined || !this.watcher) return
    this.watcher.add(state.watchedAs)
    void isTranscriptFile(state.transcriptPath).then((file) => {
      if (!file && this.files.get(state.transcriptPath) === state) this.waitFor(state)
    })
  }

  /** Waits for a tailed transcript not there (yet, or since a delete) to be a file, then watches it as one and reads it.
   *  Past the waiter's bound it is not waited for: the reconciliation's pollAll still reads it. */
  private waitFor(state: FileState): void {
    if (state.watchedAs === undefined) return
    const filePath = state.transcriptPath
    transcriptWaits.wait(filePath, () => {
      if (this.files.get(filePath) !== state) return
      this.rewatch(state)
      this.schedule(filePath)
    })
  }

  /** Arms the follow's tick for the earliest look due, FOLLOW_TICK_MS after the last tick at the soonest: while every
   *  transcript is quiet it wakes once a quiet interval, not at each tick only to find none due (idle daemon work). None
   *  before the start, with nothing followed, or while every look is out: the first to answer arms it. */
  private follow(): void {
    if (!this.followBySize || !this.watcher) return
    let next = Infinity
    for (const state of this.files.values()) if (!state.looking && state.due < next) next = state.due
    if (next === Infinity) { this.unfollow(); return }
    const at = Math.max(next, this.tickedAt + FOLLOW_TICK_MS)
    if (this.followTimer && this.followAt <= at) return
    this.unfollow()
    this.followAt = at
    this.followTimer = setTimeout(() => this.followTick(), at - performance.now())
    this.followTimer.unref()
  }

  private unfollow(): void {
    if (this.followTimer) clearTimeout(this.followTimer)
    this.followTimer = null
  }

  /** Looks at the transcripts due before the next tick could come, and none whose last look is still out: a slow disk or a
   *  network folder holds up its own transcripts alone, each asked once until it answers. One due a moment later is not
   *  left to a wakeup of its own, nor is every one when Node, counting whole milliseconds, brings the tick a moment early
   *  (macOS bench, 2026-12-24: 146 wakeups a minute for 20 quiet files, and 69 for one). Past FOLLOW_BATCH, only those
   *  due by the time the tick was armed for, longest first: one looked at early would take a due one's place and be
   *  looked at more often (200 quiet files, each every 860 ms, not every second). */
  private followTick(): void {
    this.followTimer = null
    const now = this.tickedAt = performance.now()
    let due: FileState[] = []
    for (const state of this.files.values()) if (!state.looking && state.due < now + FOLLOW_TICK_MS) due.push(state)
    if (due.length > FOLLOW_BATCH) {
      const by = Math.max(now, this.followAt)
      due = due.filter((state) => state.due <= by).sort((a, b) => a.due - b.due).slice(0, FOLLOW_BATCH)
    }
    for (const state of due) void this.lookAt(state)
    this.follow()
  }

  /** One look: a size, time or file id other than the last look's is a change, read by the same `readNew` chokidar's
   *  events lead to, so holds, delivery off, shrinks and rewrites keep their one path. A size alone is enough: chokidar's
   *  own filter also asks for a later mtime (chokidar/handler.js), which a file held open may not get. A quiet file is
   *  never opened. One missing or refused is skipped in silence: the waiter, chokidar's unlink and the reconcile own
   *  those, and it is looked at again. */
  private async lookAt(state: FileState): Promise<void> {
    const filePath = state.transcriptPath
    // Its next look is due an interval after this one was asked, not after it answered: a moment later, it would be due
    // after the next tick, and past FOLLOW_BATCH that tick would leave it to the one after.
    const asked = performance.now()
    let look: BigIntStats | undefined
    state.looking = true
    try { look = await this.statFile(filePath) } catch { /* looked at again when due */ }
    state.looking = false
    // Gone while it looked: removed, moved, or the watcher stopped.
    if (this.files.get(filePath) !== state) return
    const now = performance.now()
    if (look && !sameLook(look, state.seen)) {
      state.seen = look
      state.changedAt = now
      state.unread = true
    }
    const hot = now - state.changedAt < FOLLOW_HOT_MS
    // A read that failed is tried again through its change's hot spell, then waits for the next change or the reconcile:
    // a quiet file is not opened, and a read that keeps failing is not said once a second.
    if (look && state.unread && hot) {
      state.unread = false
      // A read chokidar asked for comes within DEBOUNCE_MS and reads the same change; one that fails marks it unread.
      if (!state.debounce) void this.readNew(filePath)
    }
    state.due = asked + (hot ? FOLLOW_TICK_MS : FOLLOW_QUIET_MS)
    // The tick armed while it looked may come later than it is due now, or none is armed: every look was out.
    if (!this.followTimer || state.due < this.followAt) this.follow()
  }

  private flushHistory(state: FileState, lines: LineEvent[]): void {
    this.emit('history', { sessionId: state.sessionId, engine: state.engine, lines: lines.splice(0) } satisfies HistoryEvent)
  }

  private async readWhole(filePath: string): Promise<Buffer> {
    const handle = await this.openFile(filePath)
    try { return await handle.readFile() } finally { await handle.close() }
  }

  private async readCursor(filePath: string, state: FileState): Promise<void> {
    let content: string, bytes: Buffer, info: BigIntStats
    try {
      const handle = await this.openFile(filePath)
      try {
        info = await handle.stat({ bigint: true })
        const size = Number(info.size)
        if (state.deliveryAllowed?.(size) === false) return
        // Stay inside the admitted snapshot even if the writer appends while this read is pending.
        bytes = Buffer.alloc(size)
        let offset = 0
        while (offset < bytes.length) {
          const { bytesRead } = await handle.read(bytes, offset, Math.min(this.readChunkBytes, bytes.length - offset), offset)
          if (!bytesRead) break
          offset += bytesRead
        }
        bytes = bytes.subarray(0, offset); content = bytes.toString('utf8')
      } finally { await handle.close() }
    } catch (err) { state.unread = true; this.refused(filePath, state, err); return }
    const records: Array<{ text: string; next: number }> = []
    let offset = 0
    const lines = content.split('\n')
    lines.pop()
    for (const line of lines) {
      offset += Buffer.byteLength(line) + 1
      const text = line.replace(/\r$/, '')
      if (text.trim()) records.push({ text, next: offset })
    }
    const next = records.map(record => record.text)
    if (this.files.get(filePath) !== state || state.deliveryAllowed?.() === false) return
    let common = 0
    while (common < state.cursorLines.length && common < next.length && state.cursorLines[common] === next[common]) common++
    state.cursorLines = next
    // What it read whole is what the follow (Windows) compares its next look with, so a change read here is not read whole
    // again. A tail's second read costs only a stat.
    state.seen = info
    state.offset = offset
    state.partial = []
    state.partialBytes = 0
    state.historicalUntil = 0
    // `completeLines` has already dropped blank lines.
    for (const { text, next } of records.slice(common)) {
      this.emit('line', {
        sessionId: state.sessionId,
        engine: state.engine,
        projectDir: basename(dirname(filePath)),
        text,
        next,
        ...(state.stamp ? { stamp: state.stamp(info.dev, info.ino, bytes.subarray(0, Math.min(512, next)), bytes.subarray(Math.max(0, next - 512), next)) } : {}),
        seq: state.seq++,
        ts: Date.now(),
      } satisfies LineEvent)
    }
  }
}

function sameLook(look: BigIntStats, seen: BigIntStats | undefined): boolean {
  return seen !== undefined && look.size === seen.size && look.mtimeNs === seen.mtimeNs && look.ino === seen.ino && look.dev === seen.dev
}

function completeLines(content: string): string[] {
  const lines = content.split('\n')
  if (!content.endsWith('\n')) lines.pop()
  return lines.map((line) => line.replace(/\r$/, '')).filter((line) => line.trim())
}
