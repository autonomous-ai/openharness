/** Per-conversation token totals, computed on the owning machine. No Git or vendor requests.
 * Frames read a tiny in-memory snapshot; a bounded background queue maintains private checkpoints.
 * JSONL is scanned once, then only appended bytes are read. Nothing walks transcript directories. */
import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { mkdir, readFile, stat, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { env } from '../config/env.js'
import { loadEngine } from '../engines/inProcess.js'
import { nativeFileKey } from '../engines/kit/nativePaths.js'
import { openTranscript } from '../engines/kit/transcriptOpen.js'
import { openclawSessionDb } from './openclawStore.js'
import { atomicWriteFileAsync } from './secureState.js'
import { sqliteReadAll } from './sqliteRead.js'
import { emptyOutputLedger, ingestOutput, outputSnapshot, validOutputLedger, type AgentOutputStats, type OutputLedger } from './agentOutputStats.js'
import { emptySessionWork, ingestSessionWork, sessionWorkSnapshot, validSessionWork, type SessionWork, type SessionWorkLedger } from './sessionWork.js'

import { MAX_USAGE_MODELS, OTHER_MODELS, usageModelName, usageTargetKey, type AgentTokenUsage, type AgentUsageTarget as Target, type ModelTokens } from './agentUsageWire.js'
export type { AgentTokenUsage } from './agentUsageWire.js'
type Buckets = [number, number, number, number]
type CodexTotals = [number, number, number, number]
type Checkpoint = {
  version: 6; key: string; offset: number; size: number; mtime: number; inode: string;
  boundary: string; total: number; observed: boolean; updatedAt: string | null;
  claude: Record<string, Buckets>; codex: CodexTotals | null; seen: Record<string, true>;
  output: OutputLedger;
  work: SessionWorkLedger; sourceSession: string | null;
  usage: [number, number, number];
  /** Per model: uncached input, output, cache read, cache write. */
  models: Record<string, Buckets>
  /** The model Codex's latest turn settings named: its token counts carry none of their own. */
  codexModel: string | null
}
type Entry = {
  target: Target; value: AgentTokenUsage | null; checked: number; pending: Promise<void> | null;
  fingerprint?: string;
  readable?: boolean;
  dirty?: boolean;
  timer?: NodeJS.Timeout;
}
const REFRESH_MS = 15_000
const MAX_CACHE_BYTES = 8 * 1024 * 1024
const MAX_TRANSCRIPT_BYTES = 128 * 1024 * 1024
const MAX_LINE_BYTES = 8 * 1024 * 1024
const MAX_ENTRIES = 512
const COMPARE_BYTES = 1024 * 1024
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
const tokens = (value: unknown): number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)

/**
 * An OpenClaw key's tokens, per model: the `usage` its Gateway writes on each assistant row (uncached input, output,
 * cache read, cache write), summed over the conversation's active branch. The session row's own counts are the last
 * run's alone (recorded: `model-switch` holds three runs and its row counts one). The usage target carries no
 * process, so the store is OpenClaw's default state folder's.
 */
/**
 * An OpenClaw conversation's assistant usage since the count's cursor (`state.inode` holds the window and rewrite
 * generation, `state.offset` and `state.size` the seq after the last one counted), added to the count's totals; counted from the start again when the
 * window or generation changed. The session row's own counts are its last run's only (`model-switch` fixture).
 */
async function countOpenclaw(state: Checkpoint, target: Target, store: (key: string, stateDir: string | null) => Promise<string | null>): Promise<Checkpoint | null> {
  const [code, db] = await Promise.all([loadEngine('openclaw'), store(target.sessionId, target.openclawStateDir ?? null)])
  if (!code || !db) return null
  const [windowId, generation] = state.inode ? state.inode.split('\u0000') : []
  const after = windowId ? { windowId, seq: state.offset - 1, generation: generation || null } : null
  const read = await code.readOpenclawSince(db, target.sessionId, after)
  if (!read) return null
  const next = read.whole ? { ...empty(state.key), work: state.work, output: state.output } : state
  for (const { record } of read.events) {
    const message = object(record.message)
    const usage = object(message?.usage)
    if (record.type !== 'message' || message?.role !== 'assistant' || !usage) continue
    const delta: Buckets = [tokens(usage.input), tokens(usage.output), tokens(usage.cacheRead), tokens(usage.cacheWrite)]
    addModel(next, message.model, delta)
    next.total += sum(delta)
    next.usage[0] += delta[0] + delta[2] + delta[3]
    next.usage[1] += delta[1]
    next.usage[2] += delta[2]
  }
  next.offset = next.size = read.cursor.seq + 1
  next.inode = `${read.cursor.windowId}\u0000${read.cursor.generation ?? ''}`
  next.observed = true
  return next
}

/** The engines whose count is their store's, not a transcript file's. */
const STORE_COUNTED = ['opencode', 'openclaw']

/** No home and no path in it (the empty places are where they were): a conversation that moves to another home keeps its
 *  checkpoint. Its copied transcript, another file, is counted on from there once it is proven a copy ([isCopy]), else from the start. */
function keyFor(s: Target): string | null {
  if (!s.sessionId || !['claude', 'codex', ...STORE_COUNTED].includes(s.engine)) return null
  if (!STORE_COUNTED.includes(s.engine) && !s.transcriptPath) return null
  return keyIn(s, '', null)
}
/** Where a release before that kept it: under the row's home and its transcript's path. */
const earlierKeyFor = (s: Target): string => keyIn(s, s.codexHome ?? '', s.transcriptPath)
function keyIn(s: Target, home: string, path: string | null): string {
  return hash(JSON.stringify([s.engine, home, s.sessionId, path, s.forkedFrom ? s.registeredAt : null]))
}
function cacheKeyFor(s: Target): string | null {
  return keyFor(s) ? usageTargetKey(s) : null
}
function targetSnapshot(s: Target): Target {
  return { agentId: s.agentId, sessionId: s.sessionId, engine: s.engine, transcriptPath: s.transcriptPath,
    codexHome: s.codexHome, cwd: s.cwd, registeredAt: s.registeredAt, forkedFrom: s.forkedFrom ? { ...s.forkedFrom } : null,
    ...(s.openclawStateDir ? { openclawStateDir: s.openclawStateDir } : {}) }
}
function empty(key: string): Checkpoint {
  return { version: 6, key, offset: 0, size: 0, mtime: 0, inode: '', boundary: '', total: 0, usage: [0, 0, 0],
    observed: false, updatedAt: null, claude: {}, codex: null, seen: {}, output: emptyOutputLedger(),
    work: emptySessionWork(), sourceSession: null, models: {}, codexModel: null }
}
function rawCodex(value: unknown): CodexTotals | null {
  const row = object(value)
  return row && ['input_tokens', 'output_tokens', 'cached_input_tokens'].some(key => typeof row[key] === 'number')
    ? [tokens(row.input_tokens), tokens(row.cached_input_tokens ?? row.cache_read_input_tokens),
    tokens(row.output_tokens), tokens(row.reasoning_output_tokens)] : null
}

/** Adds a delta to its model's buckets. Past MAX_USAGE_MODELS - 1 models a session files every new one together under
 *  OTHER_MODELS, which keeps one place free for it: the reading stays at MAX_USAGE_MODELS whatever a transcript names, and
 *  stays valid (a 17th bucket had made the whole reading invalid, review of #2106). */
function addModel(state: Checkpoint, name: unknown, delta: Buckets): void {
  if (delta.every(n => n === 0)) return
  let model = usageModelName(name)
  if (!state.models[model] && Object.keys(state.models).filter(m => m !== OTHER_MODELS).length >= MAX_USAGE_MODELS - 1) model = OTHER_MODELS
  const into = state.models[model] ??= [0, 0, 0, 0]
  delta.forEach((n, i) => { into[i] += n })
}

/** Same counting rules as the desktop usage ledger: cached input is included once, reasoning is
 * already inside output, Claude streaming repeats merge, and Codex cumulative snapshots are deltas. */
function ingest(state: Checkpoint, line: string, target: Target): void {
  if (!line.includes(target.engine === 'claude' ? '"usage"' : '"token_count"')
    && !line.includes('"tool_use"') && !line.includes('"tool_result"') && !line.includes('"response_item"')
    && !line.includes('"session_meta"') && !line.includes('"turn_context"') && !line.includes('"thread_settings_applied"')) return
  const row = object(JSON.parse(line))
  if (!row) return
  // Forks carry old messages into a new conversation. Only work after the fork belongs to it.
  if (target.forkedFrom && (typeof row.timestamp !== 'string' || !Number.isFinite(Date.parse(row.timestamp))
    || Date.parse(row.timestamp) < target.registeredAt)) return
  if (target.engine === 'claude' && typeof row.sessionId === 'string' && row.sessionId !== target.sessionId) return
  if (target.engine === 'codex') {
    const id = row.type === 'session_meta' ? object(row.payload)?.id : null
    if (typeof id === 'string') state.sourceSession = id
    if (state.sourceSession !== null && state.sourceSession !== target.sessionId) return
    // The model of the turns that follow, as the engine's runtime profile reads it (engines/codex/runtimeProfile.ts).
    const settings = row.type === 'turn_context' ? object(row.payload)
      : row.type === 'event_msg' && object(row.payload)?.type === 'thread_settings_applied' ? object(object(row.payload)?.thread_settings) : null
    if (typeof settings?.model === 'string' && settings.model) state.codexModel = usageModelName(settings.model)
  }
  if (row.isSidechain !== true) ingestSessionWork(state.work, row, target.engine, target.cwd)
  ingestOutput(state.output, row, target.engine)
  if (target.engine === 'claude') {
    if (row.type !== 'assistant') return
    if (typeof row.sessionId === 'string' && row.sessionId !== target.sessionId) return
    const message = object(row.message)
    const usage = object(message?.usage)
    if (!usage || !['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']
      .some(key => typeof usage[key] === 'number')) return
    const next: Buckets = [tokens(usage.input_tokens), tokens(usage.output_tokens),
      tokens(usage.cache_read_input_tokens), tokens(usage.cache_creation_input_tokens)]
    const id = typeof message?.id === 'string' && message.id
      ? `${message.id}:${typeof row.requestId === 'string' ? row.requestId : ''}`
      : typeof row.uuid === 'string' ? row.uuid : line
    const key = hash(id)
    const old = state.claude[key] ?? [0, 0, 0, 0]
    const merged = next.map((value, i) => Math.max(value, old[i])) as Buckets
    state.claude[key] = merged
    state.total += sum(merged) - sum(old)
    state.usage[0] += merged[0] + merged[2] + merged[3] - old[0] - old[2] - old[3]
    state.usage[1] += merged[1] - old[1]
    state.usage[2] += merged[2] - old[2]
    addModel(state, message?.model, merged.map((n, i) => n - old[i]) as Buckets)
    state.observed = true
  } else {
    const payload = object(row.payload)
    const info = object(payload?.info)
    if (row.type !== 'event_msg' || payload?.type !== 'token_count' || !info) return
    const total = rawCodex(info.total_token_usage)
    const last = rawCodex(info.last_token_usage)
    if (!total && !last) return
    const id = hash(JSON.stringify([row.timestamp, total, last]))
    if (state.seen[id]) return
    state.seen[id] = true
    const previous = state.codex
    let delta: CodexTotals | null = null
    if (total && previous) {
      if (total.every((n, i) => n === previous[i])) return
      const regressed = total.some((n, i) => n < previous[i])
      if (regressed && last && (sum(total) * 100 >= sum(previous) * 98 || sum(total) + sum(last) * 2 >= sum(previous))) return
      delta = last ?? (regressed ? null : total.map((n, i) => Math.max(0, n - previous[i])) as CodexTotals)
    } else delta = last ?? total
    state.codex = total ?? (last && previous ? previous.map((n, i) => n + last[i]) as CodexTotals : null)
    if (delta) {
      // Codex input includes cache reads; output includes reasoning.
      state.total += Math.max(delta[0], delta[1]) + delta[2]
      state.usage[0] += Math.max(delta[0], delta[1])
      state.usage[1] += delta[2]
      state.usage[2] += delta[1]
      addModel(state, state.codexModel, [Math.max(0, delta[0] - delta[1]), delta[2], delta[1], 0])
      state.observed = true
    }
  }
  if (!Number.isSafeInteger(state.total)) throw new Error('Token total exceeds safe precision')
}

export class AgentTokenUsageCache {
  private entries = new Map<string, Entry>()
  private queue: Promise<void> = Promise.resolve()
  private disposed = false
  onChanged?: (target: Target) => void
  constructor(private readonly directory: string, private readonly options: {
    now?: () => number; refreshMs?: number; opencodeDb?: string;
    openclawDb?: (sessionId: string, stateDir: string | null) => Promise<string | null>;
    readSqlite?: typeof sqliteReadAll;
    onRead?: (bytes: number) => void;
  } = {}) {}

  /** Synchronous cache lookup. A cold or unsupported count is unknown, never invented as zero. */
  get(target: Target): AgentTokenUsage | null {
    if (this.disposed) return null
    const key = cacheKeyFor(target)
    if (!key) return null
    let entry = this.entries.get(key)
    if (!entry) {
      if (this.entries.size >= MAX_ENTRIES) {
        const oldest = [...this.entries].find(([, entry]) => !entry.pending && !entry.timer)
        if (!oldest) return null
        this.entries.delete(oldest[0])
      }
      entry = { target: targetSnapshot(target), value: null, checked: -Infinity, pending: null }
      this.entries.set(key, entry)
      this.schedule(keyFor(target)!, entry)
    }
    entry.target = targetSnapshot(target)
    // Once hydrated, frames only read memory. Existing transcript events drive refreshes;
    // opening the monitor or an idle roster poll must not rescan files or query SQLite.
    return entry.value
  }

  /** Called by existing transcript events; coalesces a burst into one refresh, including its end.
   * No recurring timer, directory watcher, or refresh loop is added for idle harnesses. */
  changed(target: Target): void {
    if (this.disposed) return
    this.get(target)
    const key = cacheKeyFor(target)
    const entry = key && this.entries.get(key)
    if (!entry || entry.timer) return
    if (this.now() - entry.checked >= (this.options.refreshMs ?? REFRESH_MS)) {
      this.schedule(keyFor(target)!, entry)
      return
    }
    const delay = Math.max(500, (this.options.refreshMs ?? REFRESH_MS) - (this.now() - entry.checked))
    entry.timer = setTimeout(() => {
      entry.timer = undefined
      this.schedule(keyFor(entry.target)!, entry)
    }, delay)
    entry.timer.unref()
  }

  /** A bounded service request. The caller coalesces events; this refreshes even a warm worker
   * after core reconnect, and returns the exact requested target's current aggregate. */
  async read(target: Target): Promise<AgentTokenUsage | null> {
    if (this.disposed) throw new Error('Usage reader is disposed')
    this.get(target)
    const key = cacheKeyFor(target)
    const entry = key && this.entries.get(key)
    if (!entry) throw new Error('Usage reader is unavailable')
    // A change that lands mid-refresh leaves a dirty re-run behind it; wait that out too (bounded).
    for (let pass = 0; pass < 3; pass++) {
      if (pass === 0 || entry.dirty) this.schedule(keyFor(target)!, entry)
      await this.settled()
      if (!entry.dirty && !entry.pending) break
    }
    if (!entry.readable) throw new Error('Usage source is unavailable')
    return entry.value
  }

  /** Useful for a clean shutdown and isolated integration tests. Never awaited by a list frame. */
  async settled(): Promise<void> { await this.queue }
  dispose(): void {
    this.disposed = true
    for (const entry of this.entries.values()) if (entry.timer) clearTimeout(entry.timer)
    this.onChanged = undefined
  }
  private now(): number { return this.options.now?.() ?? Date.now() }
  private schedule(key: string, entry: Entry): void {
    if (this.disposed) return
    if (entry.pending) { entry.dirty = true; return }
    const task = this.queue.then(async () => {
      if (this.disposed) return
      entry.dirty = false
      entry.checked = this.now()
      entry.readable = false
      try { entry.readable = await this.refresh(key, entry) } catch { /* An unreadable usage file must never affect a harness. */ }
    })
    entry.pending = task
    this.queue = task.finally(() => {
      entry.pending = null
      if (entry.dirty) this.changed(entry.target)
    })
  }
  private publish(entry: Entry, state: Checkpoint): void {
    const output = outputSnapshot(state.output)
    const work = sessionWorkSnapshot(state.work)
    if (!state.updatedAt) return
    const previous = entry.value
    if (!state.observed && !output && !work) {
      entry.value = null
      if (previous) this.onChanged?.(entry.target)
      return
    }
    const models = Object.entries(state.models)
    entry.value = { totalTokens: state.observed ? state.total : null, updatedAt: state.updatedAt,
      ...(state.observed ? { inputTokens: state.usage[0], outputTokens: state.usage[1], cachedTokens: state.usage[2] } : {}),
      ...(state.observed && models.length ? { models: Object.fromEntries(models.map(([model, [input, output, cacheRead, cacheWrite]]) =>
        [model, { input, output, cacheRead, cacheWrite } satisfies ModelTokens])) } : {}),
      ...(output ? { output } : {}), ...(work ? { work } : {}) }
    if (previous?.totalTokens !== entry.value.totalTokens
      || JSON.stringify(previous?.output) !== JSON.stringify(output ?? undefined)
      || JSON.stringify(previous?.work) !== JSON.stringify(work ?? undefined)) this.onChanged?.(entry.target)
  }
  private async load(key: string, earlierKey: string): Promise<Checkpoint> {
    let state = await this.stored(key)
    if (state === 'missing' && earlierKey !== key) {
      state = await this.stored(earlierKey)
      if (typeof state === 'object') {
        state.key = key
        // At once, not after the next count: once the row has moved, its earlier name is not known any more. A save that
        // fails hides no count: the earlier name is asked again at the next refresh.
        await this.save(key, state).catch(() => {})
      }
    }
    return typeof state === 'object' ? state : empty(key)
  }
  private async stored(key: string): Promise<Checkpoint | 'missing' | 'unusable'> {
    try {
      const file = join(this.directory, `${key}.json`)
      if ((await stat(file)).size > MAX_CACHE_BYTES) return 'unusable'
      const raw = JSON.parse(await readFile(file, 'utf8')) as Checkpoint
      const version: number = raw.version
      // v5 kept no per-model counts: replayed once like v3 and v4, so a session's counts by model cover all of it.
      if ((version === 3 || version === 4 || version === 5) && raw.key === key) {
        const work = { ...raw.work, currentOrder: 0, failedOrder: 0 }
        if (validSessionWork(work)) {
          // Receipts may already have been compacted out of the transcript. Replay the available
          // bytes with the new parser while retaining only validated minimal history from v3.
          const next = empty(key)
          next.work.locations = work.locations
          next.work.pullRequests = work.pullRequests
          next.work.truncated = work.truncated
          next.work.uncertain = work.locations.length > 0
          return next
        }
      }
      // Replay old transcripts once: v3 skipped ordinary batched code-mode receipts, including PRs.
      if (raw.version === 6 && raw.key === key && Number.isSafeInteger(raw.total) && raw.total >= 0
        && Array.isArray(raw.usage) && raw.usage.length === 3 && raw.usage.every(n => Number.isSafeInteger(n) && n >= 0)
        && typeof raw.observed === 'boolean'
        && (raw.updatedAt === null || typeof raw.updatedAt === 'string' && Number.isFinite(Date.parse(raw.updatedAt)))
        && Number.isSafeInteger(raw.size) && raw.size >= 0 && Number.isFinite(raw.mtime)
        && Number.isSafeInteger(raw.offset) && raw.offset >= 0 && raw.offset <= raw.size
        && typeof raw.inode === 'string' && typeof raw.boundary === 'string'
        && object(raw.claude) && Object.values(raw.claude).every(validBuckets)
        && object(raw.seen) && Object.values(raw.seen).every(value => value === true)
        && (raw.codex === null || validBuckets(raw.codex)) && validOutputLedger(raw.output)
        && validSessionWork(raw.work) && (raw.sourceSession === null || typeof raw.sourceSession === 'string')
        && object(raw.models) && Object.keys(raw.models).length <= MAX_USAGE_MODELS
        && Object.entries(raw.models).every(([model, buckets]) => usageModelName(model) === model && validBuckets(buckets))
        && (raw.codexModel === null || usageModelName(raw.codexModel) === raw.codexModel)) return raw
    } catch (error) {
      // First run, corrupt cache, or removed cache: rebuild from the trusted transcript.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
    }
    return 'unusable'
  }
  private async save(key: string, state: Checkpoint): Promise<void> {
    const bytes = JSON.stringify(state)
    if (Buffer.byteLength(bytes) > MAX_CACHE_BYTES) throw new Error('Usage checkpoint is too large')
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    await atomicWriteFileAsync(join(this.directory, `${key}.json`), bytes, 'cache')
  }
  /** Whether [file] begins with all that was counted, byte for byte: the conversation moved to another home, where its copy
   *  is another file. Told only by the file it was counted from, while that is there and known here. */
  private async isCopy(key: string, { sessionId, transcriptPath }: Target, { inode, offset }: Checkpoint, file: FileHandle): Promise<boolean> {
    if (!offset) return false
    for (const { target } of this.entries.values()) {
      if (target.sessionId !== sessionId || !target.transcriptPath || target.transcriptPath === transcriptPath || keyFor(target) !== key) continue
      const from = await openTranscript(target.transcriptPath).catch(() => null)
      try {
        if (from && nativeFileKey(await from.stat({ bigint: true })) === inode) return await beginAlike(from, file, offset)
      } finally { await from?.close() }
    }
    return false
  }
  private async refresh(key: string, entry: Entry): Promise<boolean> {
    let nextFingerprint: string | undefined
    // Warm, unchanged transcripts need one stat, no checkpoint or transcript reads.
    if (entry.fingerprint && entry.target.transcriptPath) {
      const info = await stat(entry.target.transcriptPath, { bigint: true }).catch(() => null)
      if (info && entry.fingerprint === fingerprintOf(info)) return true
    }
    let state = await this.load(key, earlierKeyFor(entry.target))
    this.publish(entry, state)
    if (entry.target.engine === 'opencode') {
      const read = this.options.readSqlite ?? sqliteReadAll
      const database = this.options.opencodeDb ?? join(env.OPENCODE_DATA_DIR, 'opencode.db')
      const limits = { busyTimeoutMs: 20, timeoutMs: 1000, maxBuffer: 4096 }
      // OpenCode 2 keeps the session in `session_v2` and no longer writes `session`, which holds only what v1
      // wrote (and nothing of a session v2 began). Its own row is the one to read, then v1's, then v1's before
      // it counted cache writes.
      let result = await read(database,
        'SELECT tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write FROM session_v2 WHERE id = ?',
        [entry.target.sessionId], limits)
      if (!result.ok || result.rows.length === 0) result = await read(database,
        'SELECT tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write FROM session WHERE id = ?',
        [entry.target.sessionId], limits)
      if (!result.ok) result = await read(database,
        'SELECT tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, 0 AS tokens_cache_write FROM session WHERE id = ?',
        [entry.target.sessionId], limits)
      if (!result.ok || result.rows.length !== 1) return false
      const row = result.rows[0]
      if (!['tokens_input', 'tokens_output', 'tokens_reasoning', 'tokens_cache_read', 'tokens_cache_write']
        .every(key => typeof row[key] === 'number' && Number.isSafeInteger(row[key]) && Number(row[key]) >= 0)) return false
      state.total = sum(Object.values(row).map(tokens))
      state.usage = [tokens(row.tokens_input) + tokens(row.tokens_cache_read) + tokens(row.tokens_cache_write),
        tokens(row.tokens_output) + tokens(row.tokens_reasoning), tokens(row.tokens_cache_read)]
      state.observed = true
    } else if (entry.target.engine === 'openclaw') {
      const counted = await countOpenclaw(state, entry.target,
        this.options.openclawDb ?? ((key, stateDir) => openclawSessionDb(key, { pid: 0, stateDir })))
      if (!counted) return false
      state = counted
    } else {
      const path = entry.target.transcriptPath!
      const file = await openTranscript(path)
      try {
        // The exact look comes first: a line written between the two then reads as a change at the next one.
        const exact = await file.stat({ bigint: true }), inode = nativeFileKey(exact), fingerprint = fingerprintOf(exact)
        const info = await file.stat()
        if (info.size > MAX_TRANSCRIPT_BYTES) return false
        if (state.inode === inode && state.size === info.size && state.mtime === info.mtimeMs) {
          entry.fingerprint = fingerprint
          return true
        }
        const boundary = async (offset: number) => {
          const length = Math.min(256, offset)
          const buffer = Buffer.alloc(length)
          const { bytesRead } = await file.read(buffer, 0, length, offset - length)
          this.options.onRead?.(bytesRead)
          return hash(buffer.subarray(0, bytesRead))
        }
        const copied = state.inode !== inode && await this.isCopy(key, entry.target, state, file)
        if (!copied && (state.inode !== inode || info.size < state.size || (info.size === state.size && info.mtimeMs !== state.mtime))
          || state.offset > 0 && await boundary(state.offset) !== state.boundary) {
          // A rewritten/compacted transcript can lose old tool receipts. Their recorded locations
          // and PR links still belong to this conversation; only current execution is invalidated.
          const history = state.work
          state = empty(key)
          state.work.locations = history.locations
          state.work.pullRequests = history.pullRequests
          state.work.uncertain = history.locations.length > 0
          state.work.truncated = history.truncated
        }
        let offset = state.offset
        let partial = Buffer.alloc(0)
        while (offset < info.size) {
          const buffer = Buffer.alloc(Math.min(64 * 1024, info.size - offset))
          const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
          if (!bytesRead) throw new Error('Transcript changed during usage read')
          this.options.onRead?.(bytesRead)
          offset += bytesRead
          const chunk = Buffer.concat([partial, buffer.subarray(0, bytesRead)])
          let start = 0
          for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
            const line = chunk.subarray(start, end).toString('utf8')
            if (line.length) ingest(state, line, entry.target)
            start = end + 1
          }
          partial = chunk.subarray(start)
          if (partial.length > MAX_LINE_BYTES) throw new Error('Transcript record too large')
          // File I/O yields between chunks; only one transcript backfill runs at once.
        }
        state.offset = offset - partial.length
        state.size = info.size
        state.inode = inode
        state.mtime = info.mtimeMs
        state.boundary = await boundary(state.offset)
        nextFingerprint = fingerprint
      } finally { await file.close() }
    }
    if (!Number.isSafeInteger(state.total)) return false
    state.updatedAt = new Date(this.now()).toISOString()
    await this.save(key, state)
    entry.fingerprint = nextFingerprint
    this.publish(entry, state)
    return true
  }
}

const fingerprintOf = (info: BigIntStats): string => `${nativeFileKey(info)}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`

/** Whether the first [bytes] of both are the same. */
async function beginAlike(one: FileHandle, other: FileHandle, bytes: number): Promise<boolean> {
  // The same two all along: a new pair for each part of a long conversation stays in memory until it is collected.
  const [here, there] = [Buffer.alloc(Math.min(COMPARE_BYTES, bytes)), Buffer.alloc(Math.min(COMPARE_BYTES, bytes))]
  for (let at = 0; at < bytes;) {
    const length = Math.min(here.length, bytes - at)
    const [ours, theirs] = await Promise.all([one.read(here, 0, length, at), other.read(there, 0, length, at)])
    if (!ours.bytesRead || !here.subarray(0, ours.bytesRead).equals(there.subarray(0, theirs.bytesRead))) return false
    at += ours.bytesRead
  }
  return true
}

function validBuckets(value: unknown): value is Buckets {
  return Array.isArray(value) && value.length === 4
    && value.every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)
}
