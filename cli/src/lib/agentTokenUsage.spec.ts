import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { appendFile, chmod, copyFile, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inChild } from '../testing/inChild.js'
import { notAFile } from '../testing/notAFile.js'
import { AgentTokenUsageCache } from './agentTokenUsage.js'
import { validUsage } from './agentUsageWire.js'
import type { RegisteredSession } from './registry.js'

// Pass-through, recording what replaced a file and what was opened by name through fs/promises; `sync`: each rename's
// target and each path opened through node:fs's synchronous calls, which a save that must not block its event loop never
// makes; `looked`: each path asked for with fs/promises' stat, which comes before every read of a saved file.
const disk = vi.hoisted(() => ({ renamed: [] as Array<[string, string]>, opened: [] as string[], sync: [] as string[], looked: [] as string[] }))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    renameSync: (...args: Parameters<typeof actual.renameSync>) => { disk.sync.push(`rename ${String(args[1])}`); return actual.renameSync(...args) },
    openSync: (...args: Parameters<typeof actual.openSync>) => { disk.sync.push(`open ${String(args[0])}`); return actual.openSync(...args) },
  }
})
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual,
    rename: (...args: Parameters<typeof actual.rename>) => {
      disk.renamed.push([String(args[0]), String(args[1])])
      return actual.rename(...args)
    },
    open: (...args: Parameters<typeof actual.open>) => { disk.opened.push(String(args[0])); return actual.open(...args) },
    stat: ((...args: Parameters<typeof actual.stat>) => { disk.looked.push(String(args[0])); return actual.stat(...args) }) as typeof actual.stat,
  }
})
/** The synchronous writes of [file]: onto it, or of its temporary file. */
const syncWrites = (file: string): string[] => disk.sync.filter(event => event === `rename ${file}` || event.startsWith(`open ${file}.`))

const at = '2026-09-22T16:00:00Z'
const claude = (id: string, input = 100, output = 20, extra: Record<string, unknown> = {}) => JSON.stringify({
  type: 'assistant', timestamp: at, sessionId: 'conversation', requestId: `req-${id}`,
  message: { id, usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: 80,
    cache_creation_input_tokens: 10, output_tokens_details: { thinking_tokens: 5 } } }, ...extra,
}) + '\n'
const codex = (input: number, output: number, last?: [number, number], timestamp = at) => JSON.stringify({
  type: 'event_msg', timestamp, payload: { type: 'token_count', info: {
    total_token_usage: { input_tokens: input, cached_input_tokens: Math.floor(input / 2), output_tokens: output, reasoning_output_tokens: Math.floor(output / 2) },
    ...(last ? { last_token_usage: { input_tokens: last[0], cached_input_tokens: Math.floor(last[0] / 2), output_tokens: last[1], reasoning_output_tokens: Math.floor(last[1] / 2) } } : {}),
  } },
}) + '\n'

describe('owning-machine token cache', () => {
  let dir: string
  let now: number
  let bytes: number
  let store: AgentTokenUsageCache
  let target: Pick<RegisteredSession, 'agentId' | 'sessionId' | 'engine' | 'transcriptPath' | 'registeredAt'>
  const read = async () => { store.changed(target); await store.settled(); return store.get(target) }
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'harness-token-test-'))
    now = Date.parse('2026-09-23T00:00:00Z')
    bytes = 0
    target = { agentId: 'harness', sessionId: 'conversation', engine: 'claude', transcriptPath: join(dir, 'transcript.jsonl'), registeredAt: 1 }
    store = new AgentTokenUsageCache(join(dir, 'cache'), { now: () => now, onRead: n => { bytes += n } })
  })
  afterEach(async () => { store.dispose(); await store.settled(); vi.useRealTimers(); await rm(dir, { recursive: true, force: true }) })

  it('reports unavailable instead of null when a worker is full or disposed', async () => {
    let release!: () => void
    const held = new Promise<void>(done => { release = done })
    const worker = new AgentTokenUsageCache(join(dir, 'bounded-worker'), { readSqlite: async () => { await held; return { ok: false, reason: 'unavailable' } as never } })
    const database = { ...target, engine: 'opencode' as const, transcriptPath: null }
    for (let i = 0; i < 512; i++) worker.get({ ...database, agentId: `agent-${i}`, sessionId: `session-${i}` })
    await expect(worker.read(database)).rejects.toThrow('unavailable')
    worker.dispose(); release(); await worker.settled()
    await expect(worker.read({ ...database, agentId: 'agent-0', sessionId: 'session-0' })).rejects.toThrow('disposed')
  })

  it('read() includes lines appended while a refresh is in flight', async () => {
    await writeFile(target.transcriptPath!, claude('one'))
    let racing: AgentTokenUsageCache
    let armed = false
    racing = new AgentTokenUsageCache(join(dir, 'race'), { now: () => now, onRead: () => {
      if (!armed) return
      armed = false                                  // mid-refresh: a new line lands and a change event arrives
      appendFileSync(target.transcriptPath!, claude('two'))
      now += 20_000
      racing.changed(target)
    } })
    armed = true
    try { expect((await racing.read(target))?.totalTokens).toBe(420) } finally { racing.dispose() }
  })

  it('read() includes a line appended mid-refresh even with no change event and a frozen clock', async () => {
    await writeFile(target.transcriptPath!, claude('one'))
    let armed = true
    let started!: () => void
    const midRefresh = new Promise<void>(done => { started = done })
    const racing: AgentTokenUsageCache = new AgentTokenUsageCache(join(dir, 'race2'), { now: () => now, onRead: () => {
      if (!armed) return
      armed = false
      appendFileSync(target.transcriptPath!, claude('two'))
      started()
    } })
    racing.get(target)                               // a refresh is under way; the line lands after it began
    await midRefresh
    try { expect((await racing.read(target))?.totalTokens).toBe(420) } finally { racing.dispose() }
  })

  it('coalesces activity bursts, captures their final usage, and does not poll idle harnesses', async () => {
    await writeFile(target.transcriptPath!, claude('one'))
    await read()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await appendFile(target.transcriptPath!, claude('two'))
    for (let i = 0; i < 100; i++) store.changed(target)
    expect(vi.getTimerCount()).toBe(1)
    now += 15_000
    await vi.advanceTimersByTimeAsync(15_000)
    await store.settled()
    expect(store.get(target)?.totalTokens).toBe(420)
    const reads = bytes
    await vi.advanceTimersByTimeAsync(60_000)
    await store.settled()
    expect(bytes).toBe(reads)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('snapshots queued identity so a rebind cannot write another conversation’s usage into its cache', async () => {
    await writeFile(target.transcriptPath!, claude('one'))
    const original = { ...target }
    store.get(target)
    target.sessionId = 'replacement-conversation'
    target.transcriptPath = '/missing/replacement.jsonl'
    await store.settled()
    expect(store.get(original)?.totalTokens).toBe(210)
    expect(store.get(target)).toBeNull()
  })

  it('keeps 200-harness repeated display lookups free of transcript reads', async () => {
    const targets = Array.from({ length: 200 }, (_, i) => ({ ...target, agentId: `harness-${i}`,
      transcriptPath: join(dir, `harness-${i}.jsonl`) }))
    await Promise.all(targets.map(s => writeFile(s.transcriptPath!, claude('one'))))
    for (const s of targets) store.get(s)
    await store.settled()
    const reads = bytes
    now += 3_600_000 // A warm display never schedules work, even after a long idle.
    const start = performance.now()
    for (let round = 0; round < 50; round++) {
      for (const s of targets) expect(store.get(s)?.totalTokens).toBe(210)
    }
    const elapsed = performance.now() - start
    await store.settled()
    expect(bytes).toBe(reads)
    console.log(`200 harnesses × 50 cached lookups: ${elapsed.toFixed(1)} ms including assertions; 0 transcript bytes read`)
  })

  it('returns immediately while cold, merges streaming repeats, and counts cache/reasoning once', async () => {
    await writeFile(target.transcriptPath!, claude('one', 100, 10) + claude('one') + claude('two'))
    const changed = vi.fn()
    store.onChanged = changed
    expect(store.get(target)).toBeNull()
    expect((await read())?.totalTokens).toBe(420)
    expect(changed).toHaveBeenCalledTimes(1)
    const reads = bytes
    for (let i = 0; i < 1000; i++) expect(store.get(target)?.totalTokens).toBe(420)
    await store.settled()
    expect(bytes).toBe(reads)
    now += 30_000
    await read()
    expect(bytes).toBe(reads)
  })

  it('reads only appended bytes plus a bounded checkpoint, and survives pause/resume and daemon restart', async () => {
    await writeFile(target.transcriptPath!, JSON.stringify({ type: 'user', text: 'x'.repeat(250_000) }) + '\n' + claude('one'))
    expect((await read())?.totalTokens).toBe(210)
    const oldBytes = bytes
    now += 30_000
    await appendFile(target.transcriptPath!, claude('one') + claude('two'))
    expect((await read())?.totalTokens).toBe(420)
    expect(bytes - oldBytes).toBeLessThan(2048)
    const cacheFile = join(dir, 'cache', (await readdir(join(dir, 'cache')))[0])
    const checkpoint = await readFile(cacheFile, 'utf8')
    expect(checkpoint).not.toContain('x'.repeat(100))
    expect(checkpoint).not.toContain('req-one')
    expect((await stat(cacheFile)).mode & 0o777).toBe(0o600)
    store.dispose()
    store = new AgentTokenUsageCache(join(dir, 'cache'), { now: () => now, onRead: n => { bytes += n } })
    const restartedBytes = bytes
    expect((await read())?.totalTokens).toBe(420)
    expect(bytes).toBe(restartedBytes)
    now += 30_000
    await appendFile(target.transcriptPath!, claude('three'))
    expect((await read())?.totalTokens).toBe(630)
  })

  it('counts a line written while the file is looked at, with nothing written after it', async () => {
    await writeFile(target.transcriptPath!, claude('one'))
    const handle = await open(target.transcriptPath!), files = Object.getPrototypeOf(handle) as typeof handle, look = files.stat
    await handle.close()
    let looks = 0
    const spy = vi.spyOn(files, 'stat').mockImplementation(async function (this: typeof handle, ...args: Parameters<typeof look>) {
      const seen = await look.apply(this, args)
      if (++looks === 1) appendFileSync(target.transcriptPath!, claude('two'))
      return seen
    } as typeof look)
    try { await read() } finally { spy.mockRestore() }
    expect(looks).toBeGreaterThan(1)
    expect((await read())?.totalTokens).toBe(420)
  })

  it('waits for a complete JSONL record without double counting its prefix', async () => {
    const line = claude('two')
    await writeFile(target.transcriptPath!, claude('one') + line.slice(0, 100))
    expect((await read())?.totalTokens).toBe(210)
    now += 30_000
    await appendFile(target.transcriptPath!, line.slice(100))
    expect((await read())?.totalTokens).toBe(420)
  })

  it('rebuilds after truncation, replacement, and same-size rewrites', async () => {
    await writeFile(target.transcriptPath!, claude('one') + claude('two'))
    expect((await read())?.totalTokens).toBe(420)
    now += 30_000
    await writeFile(target.transcriptPath!, claude('new'))
    expect((await read())?.totalTokens).toBe(210)
    now += 30_000
    await writeFile(join(dir, 'replacement'), claude('new', 200))
    await rename(join(dir, 'replacement'), target.transcriptPath!)
    expect((await read())?.totalTokens).toBe(310)
    now += 30_000
    await writeFile(target.transcriptPath!, claude('new', 300))
    await utimes(target.transcriptPath!, now / 1000, now / 1000)
    expect((await read())?.totalTokens).toBe(410)
  })

  it('never borrows another conversation, profile, or machine cache', async () => {
    await writeFile(target.transcriptPath!, claude('one'))
    expect((await read())?.totalTokens).toBe(210)
    expect(store.get({ ...target, sessionId: 'another' })).toBeNull()
    expect(store.get({ ...target, engine: 'codex', codexHome: '/different-profile' })).toBeNull()
    const remote = new AgentTokenUsageCache(join(dir, 'other-machine-cache'))
    expect(remote.get({ ...target, transcriptPath: '/missing/on/this/machine' })).toBeNull()
    await remote.settled()
    remote.dispose()
  })

  it('hides unavailable or unsupported usage rather than making up zero', async () => {
    expect(await read()).toBeNull()
    expect(store.get({ ...target, engine: 'hermes' })).toBeNull()
    now += 30_000
    await writeFile(target.transcriptPath!, '{"type":"user"}\n')
    expect(await read()).toBeNull()
    now += 30_000
    await appendFile(target.transcriptPath!, '{"type":"assistant","message":{"usage":{}}}\n')
    expect(await read()).toBeNull()
  })

  it.skipIf(process.platform === 'win32')('a transcript that is not a regular file gives no usage, and the next target is read', async () => {
    notAFile(join(dir, 'other.jsonl'))
    await writeFile(join(dir, 'next.jsonl'), claude('a'))
    const run = inChild(`const { AgentTokenUsageCache } = await src('lib/agentTokenUsage.ts'), cache = new AgentTokenUsageCache(args[0] + '/usage')
      const target = (id) => ({ agentId: id, sessionId: 'conversation', engine: 'claude', transcriptPath: args[0] + '/' + id + '.jsonl', registeredAt: 1 })
      say({ other: await within(() => cache.read(target('other'))), next: await within(() => cache.read(target('next'))) })`, [dir])
    expect(run).toMatchObject({ ended: true, said: { other: { code: 'Usage source is unavailable' }, next: { value: { totalTokens: 210 } } } })
  }, 30_000)

  it('keeps a previously measured total when the original transcript is unavailable', async () => {
    await writeFile(target.transcriptPath!, claude('one'))
    await read()
    await rm(target.transcriptPath!)
    now += 30_000
    expect((await read())?.totalTokens).toBe(210)
  })

  it('drops invalidated measurements after a readable transcript is replaced with unreported data', async () => {
    await writeFile(target.transcriptPath!, claude('one'))
    expect((await read())?.totalTokens).toBe(210)
    now += 30_000
    await writeFile(target.transcriptPath!, '{"type":"user","message":"New empty history"}\n')
    expect(await read()).toBeNull()
  })

  it('omits inherited fork history but includes the fork’s own usage', async () => {
    const fork = { ...target, forkedFrom: { agentId: 'parent', name: 'Parent' }, registeredAt: Date.parse(at) + 1000 }
    await writeFile(target.transcriptPath!, claude('old') + claude('new', 100, 20, { timestamp: '2026-09-22T17:00:00Z' }))
    store.get(fork)
    await store.settled()
    expect(store.get(fork)?.totalTokens).toBe(210)
  })

  it('recovers a malformed disk checkpoint without affecting the harness', async () => {
    await writeFile(target.transcriptPath!, claude('one'))
    await read()
    const file = join(dir, 'cache', (await readdir(join(dir, 'cache')))[0])
    await writeFile(file, '{broken')
    store.dispose()
    store = new AgentTokenUsageCache(join(dir, 'cache'), { now: () => now })
    expect((await read())?.totalTokens).toBe(210)
  })

  it('the save goes through a temporary file renamed onto the target, and never blocks the event loop', async () => {
    await writeFile(target.transcriptPath!, claude('one'))
    disk.renamed = []; disk.opened = []; disk.sync = []
    await read()
    const file = join(dir, 'cache', (await readdir(join(dir, 'cache')))[0])
    expect(disk.renamed.filter(([, to]) => to === file).map(([from]) => from)).toEqual([expect.stringMatching(/\.tmp$/)])
    expect(disk.renamed[0]![0].startsWith(`${file}.`)).toBe(true)
    expect(disk.opened).not.toContain(file)
    expect(syncWrites(file)).toEqual([])
  })

  it('counts Codex deltas, excludes rate-limit-only updates and repeated records', async () => {
    target.engine = 'codex'
    await writeFile(target.transcriptPath!, codex(100, 20) + codex(200, 50, [100, 30])
      + codex(200, 50, [100, 30]) + JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: null } }) + '\n')
    expect((await read())?.totalTokens).toBe(250)
    now += 30_000
    await appendFile(target.transcriptPath!, codex(300, 80, [100, 30], '2026-09-22T16:02:00Z'))
    expect((await read())?.totalTokens).toBe(380)
  })

  it('handles Codex counter resets and stale regressions without rebilling history', async () => {
    target.engine = 'codex'
    await writeFile(target.transcriptPath!, codex(1000, 100) + codex(990, 99, [10, 1])
      + codex(10, 1) + codex(110, 11, [100, 10]))
    expect((await read())?.totalTokens).toBe(1210)
  })

  it('reads one OpenCode aggregate by session id and includes reasoning once', async () => {
    const query = vi.fn().mockResolvedValue({ ok: true, via: 'builtin', rows: [{
      tokens_input: 100, tokens_output: 20, tokens_reasoning: 5, tokens_cache_read: 80, tokens_cache_write: 10,
    }] })
    store.dispose()
    store = new AgentTokenUsageCache(join(dir, 'cache'), { readSqlite: query, now: () => now })
    target.engine = 'opencode'
    target.transcriptPath = null
    expect((await read())?.totalTokens).toBe(215)
    expect(query).toHaveBeenCalledTimes(1)
    expect(query.mock.calls[0][2]).toEqual(['conversation'])
    expect(query.mock.calls[0][1]).toContain('WHERE id = ?')
    now += 3_600_000
    for (let i = 0; i < 1000; i++) store.get(target)
    await store.settled()
    expect(query).toHaveBeenCalledTimes(1)
  })

  it('sums an OpenClaw conversation\'s assistant usage from its store, per model', async () => {
    const { closeSqliteHandles } = await import('./sqliteBuiltin.js')
    const { fixtureStore } = await import('../testing/fixtureStore.js')
    const path = join(dir, 'openclaw-agent.sqlite')
    const fixtures = join(import.meta.dirname, '../engines/openclaw/__fixtures__')
    const db = fixtureStore(path, await readFile(join(fixtures, 'schema.sql'), 'utf8'), await readFile(join(fixtures, 'tool.sql'), 'utf8'))
    db.close()
    store.dispose()
    const opened = vi.fn(async () => path)
    store = new AgentTokenUsageCache(join(dir, 'cache'), { openclawDb: opened, now: () => now })
    target.engine = 'openclaw'
    target.sessionId = 'agent:main:tool'
    target.transcriptPath = null
    // Two assistant rows: 18615 + 19025 uncached input, 257 + 6 output, no cache.
    expect(await read()).toMatchObject({ totalTokens: 37_903, inputTokens: 37_640, outputTokens: 263 })
    expect(opened).toHaveBeenCalledWith('agent:main:tool', null)
    closeSqliteHandles()
  })

  it('counts an OpenClaw conversation from its cursor on: only the rows written since the last count are read', async () => {
    const { closeSqliteHandles } = await import('./sqliteBuiltin.js')
    const { fixtureStore } = await import('../testing/fixtureStore.js')
    const path = join(dir, 'openclaw-agent.sqlite')
    const fixtures = join(import.meta.dirname, '../engines/openclaw/__fixtures__')
    const db = fixtureStore(path, await readFile(join(fixtures, 'schema.sql'), 'utf8'), await readFile(join(fixtures, 'tool.sql'), 'utf8'))
    store.dispose()
    // A `--profile` TUI's store, named by the folder its TUI held when bound.
    const opened = vi.fn(async () => path)
    store = new AgentTokenUsageCache(join(dir, 'cache'), { openclawDb: opened, now: () => now })
    target = { ...target, engine: 'openclaw', sessionId: 'agent:main:tool', transcriptPath: null, openclawStateDir: '/h/.openclaw-work' } as typeof target
    expect(await read()).toMatchObject({ totalTokens: 37_903 })
    expect(opened).toHaveBeenCalledWith('agent:main:tool', '/h/.openclaw-work')
    // A row already counted that changed in place is not read again (nothing bumped the rewrite generation)...
    const window = String(db.prepare("SELECT current_session_id AS id FROM session_nodes WHERE session_key = 'agent:main:tool'").all()[0].id)
    db.exec(`UPDATE transcript_events SET event_json = json_set(event_json, '$.message.usage.input', 9999999)
      WHERE session_id = '${window}' AND message_role = 'assistant' AND event_json IS NOT NULL`)
    // ...and a new one is added to the totals.
    db.exec(`INSERT INTO transcript_events (session_id, seq, event_json, created_at, message_role) VALUES ('${window}', 100,
      '{"type":"message","id":"a-next","message":{"role":"assistant","model":"m","content":[],"stopReason":"stop","usage":{"input":10,"output":5,"cacheRead":0,"cacheWrite":0}}}', 1, 'assistant')`)
    now += 20_000
    expect(await read()).toMatchObject({ totalTokens: 37_918, inputTokens: 37_650, outputTokens: 268 })
    // A rewrite bumps the generation: counted from the start again, with the row it changed.
    db.exec(`UPDATE transcript_rewrite_watermarks SET generation = 'g-next' WHERE session_id = '${window}'`)
    now += 20_000
    expect((await read())?.totalTokens).toBeGreaterThan(9_999_999)
    db.close()
    closeSqliteHandles()
  })

  /**
   * OpenCode 2 keeps a session in `session_v2` and no longer writes `session`: for a session v2 began the v1
   * table has no row, and a fresh store has no such table at all. v1's row is the answer for what 1.x wrote.
   */
  it('reads an OpenCode 2 session from session_v2, and falls back to the v1 row and to its older schema', async () => {
    const usage = (input: number) => ({ tokens_input: input, tokens_output: 20, tokens_reasoning: 5, tokens_cache_read: 80, tokens_cache_write: 10 })
    const ok = (rows: unknown[]) => ({ ok: true as const, via: 'builtin' as const, rows })
    const fail = { ok: false as const, reason: 'transient' as const, error: new Error('no such table') }
    const totalWith = async (answers: Record<string, unknown>) => {
      const query = vi.fn(async (_db: string, sql: string) => {
        const key = sql.includes('FROM session_v2') ? 'v2' : sql.includes('0 AS tokens_cache_write') ? 'old' : 'v1'
        return answers[key] ?? fail
      })
      store.dispose()
      store = new AgentTokenUsageCache(join(dir, `cache-${Math.random()}`), { readSqlite: query as never, now: () => now })
      target.engine = 'opencode'
      target.transcriptPath = null
      return { total: (await read())?.totalTokens ?? null, sql: query.mock.calls.map(call => call[1].match(/FROM (\w+)|0 AS/)?.[0]) }
    }

    // v2's own row, one query; it is not asked of v1.
    expect(await totalWith({ v2: ok([usage(100)]), v1: ok([usage(1)]) })).toEqual({ total: 215, sql: ['FROM session_v2'] })
    // A session 1.x wrote: v2 has no row of it.
    expect(await totalWith({ v2: ok([]), v1: ok([usage(200)]) })).toEqual({ total: 315, sql: ['FROM session_v2', 'FROM session'] })
    // A store that has no `session_v2` is OpenCode 1's.
    expect(await totalWith({ v1: ok([usage(300)]) })).toEqual({ total: 415, sql: ['FROM session_v2', 'FROM session'] })
    // 1.x before it counted cache writes, which has no such column.
    expect(await totalWith({ old: ok([{ ...usage(400), tokens_cache_write: 0 }]) })).toEqual({ total: 505, sql: ['FROM session_v2', 'FROM session', '0 AS'] })
    // v1 only holds a session when it holds it once; neither store knows it.
    expect((await totalWith({ v2: ok([]), v1: ok([]) })).total).toBeNull()
    expect((await totalWith({})).total).toBeNull()
  })

  it('collects output in the same incremental pass, persists it, and does not credit inherited work', async () => {
    const receipt = (id: string, timestamp = at) => [
      { type: 'assistant', timestamp, sessionId: 'conversation', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'gh pr create --body-file /tmp/body' } }] } },
      { type: 'user', timestamp, sessionId: 'conversation', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'https://github.com/team/project/pull/42' }] } },
    ].map(v => JSON.stringify(v) + '\n').join('')
    await writeFile(target.transcriptPath!, receipt('old') + claude('usage'))
    expect((await read())?.output?.pullRequestsCreated).toBe(1)
    const before = bytes
    now += 3_600_000
    for (let i = 0; i < 1000; i++) store.get(target)
    await store.settled()
    expect(bytes).toBe(before)
    store.dispose()
    store = new AgentTokenUsageCache(join(dir, 'cache'), { now: () => now, onRead: n => { bytes += n } })
    expect((await read())?.output?.pullRequestsCreated).toBe(1)
    expect(bytes).toBe(before)
    const fork = { ...target, forkedFrom: { agentId: 'parent', name: 'Parent' }, registeredAt: Date.parse(at) + 1000 }
    store.get(fork)
    await store.settled()
    expect(store.get(fork)).toBeNull()
  })

  it('publishes recorded output even when token usage is unreported', async () => {
    await writeFile(target.transcriptPath!, [
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'edit', name: 'Write', input: {} }] } },
      { type: 'user', toolUseResult: { type: 'create', content: 'line\n' }, message: { content: [{ type: 'tool_result', tool_use_id: 'edit', content: 'Created' }] } },
    ].map(v => JSON.stringify(v) + '\n').join(''))
    expect(await read()).toMatchObject({ totalTokens: null, output: { linesAdded: 1, linesRemoved: 0, pullRequestsCreated: null } })
  })
})

it('exports normalized input, output and cached input without double-counting', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'harness-usage-breakdown-'))
  const path = join(dir, 'session.jsonl')
  const store = new AgentTokenUsageCache(join(dir, 'cache'))
  const target = { agentId: 'a', sessionId: 'conversation', engine: 'claude' as const, transcriptPath: path, registeredAt: 1 }
  try {
    await writeFile(path, claude('one') + claude('one') + claude('two'))
    store.get(target); await store.settled()
    expect(store.get(target)).toMatchObject({ totalTokens: 420, inputTokens: 380, outputTokens: 40, cachedTokens: 160 })
  } finally { store.dispose(); await store.settled(); await rm(dir, { recursive: true, force: true }) }
})

describe('token counts by model', () => {
  let dir: string
  let store: AgentTokenUsageCache
  let target: Pick<RegisteredSession, 'agentId' | 'sessionId' | 'engine' | 'transcriptPath' | 'registeredAt'>
  const read = async () => { store.changed(target); await store.settled(); return store.get(target) }
  const reply = (id: string, model: string | undefined, usage: Record<string, number>) => JSON.stringify({ type: 'assistant', timestamp: at,
    sessionId: 'conversation', requestId: `req-${id}`, message: { id, ...(model ? { model } : {}), usage } }) + '\n'
  const settings = (model: string) => JSON.stringify({ type: 'turn_context', timestamp: at, payload: { model, effort: 'high' } }) + '\n'
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'harness-token-models-'))
    target = { agentId: 'harness', sessionId: 'conversation', engine: 'claude', transcriptPath: join(dir, 'transcript.jsonl'), registeredAt: 1 }
    store = new AgentTokenUsageCache(join(dir, 'cache'))
  })
  afterEach(async () => { store.dispose(); await store.settled(); await rm(dir, { recursive: true, force: true }) })

  it('splits Claude usage by the model that answered, merging streaming repeats once', async () => {
    await writeFile(target.transcriptPath!,
      reply('one', 'claude-opus-5-5', { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 })
      + reply('one', 'claude-opus-5-5', { input_tokens: 10, output_tokens: 7, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 })
      + reply('two', 'claude-haiku-5-5', { input_tokens: 3, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })
      + reply('three', undefined, { input_tokens: 1, output_tokens: 1 }))
    expect((await read())?.models).toEqual({
      'claude-opus-5-5': { input: 10, output: 7, cacheRead: 100, cacheWrite: 20 },
      'claude-haiku-5-5': { input: 3, output: 2, cacheRead: 0, cacheWrite: 0 },
      unknown: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
    })
  })

  it('files Codex deltas under the model its turn settings name, with cache reads out of input', async () => {
    target.engine = 'codex'
    await writeFile(target.transcriptPath!, settings('gpt-5.5-codex') + codex(100, 20) + settings('gpt-5.4-mini') + codex(200, 50, [100, 30]))
    // codex(): cached input is half of input, and reasoning is already inside output.
    expect((await read())?.models).toEqual({
      'gpt-5.5-codex': { input: 50, output: 20, cacheRead: 50, cacheWrite: 0 },
      'gpt-5.4-mini': { input: 50, output: 30, cacheRead: 50, cacheWrite: 0 },
    })
  })

  it('files models past the limit together under one reserved bucket, so the reading stays valid however many a session names', async () => {
    const one = { input_tokens: 1, output_tokens: 1 }
    await writeFile(target.transcriptPath!, Array.from({ length: 20 }, (_, i) => reply(`m${i}`, `model-${i}`, one)).join('')
      + reply('late', 'model-3', one) + reply('odd', 'two words', one))
    const usage = await read()
    expect(Object.keys(usage!.models!)).toHaveLength(16)
    expect(usage!.models!['model-3']).toEqual({ input: 2, output: 2, cacheRead: 0, cacheWrite: 0 })
    // model-15 to model-19 and the unnamed one: six replies past the fifteen named models.
    expect(usage!.models!.other).toEqual({ input: 6, output: 6, cacheRead: 0, cacheWrite: 0 })
    expect(validUsage(usage)).toBe(true)
  })

  it('keeps a model name that is not a plain identifier out of the counts', async () => {
    await writeFile(target.transcriptPath!, reply('one', 'evil model\nname', { input_tokens: 4, output_tokens: 1 }))
    expect(Object.keys((await read())?.models ?? {})).toEqual(['unknown'])
  })

  it('replays a checkpoint from before model counts once', async () => {
    await writeFile(target.transcriptPath!, reply('one', 'claude-opus-5-5', { input_tokens: 10, output_tokens: 5 }))
    await read()
    const file = join(dir, 'cache', (await readdir(join(dir, 'cache')))[0])
    const saved = JSON.parse(await readFile(file, 'utf8'))
    const { models: _models, codexModel: _codexModel, ...before } = { ...saved, version: 5 }
    await writeFile(file, JSON.stringify(before))
    store.dispose()
    store = new AgentTokenUsageCache(join(dir, 'cache'))
    const usage = await read()
    expect(usage?.totalTokens).toBe(15)
    expect(usage?.models).toEqual({ 'claude-opus-5-5': { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 } })
  })
})

describe('a conversation that moves to another home', () => {
  type Row = Pick<RegisteredSession, 'agentId' | 'sessionId' | 'engine' | 'transcriptPath' | 'registeredAt' | 'codexHome' | 'forkedFrom'>
  const kept = { url: 'https://github.com/acme/app/pull/12', cwd: '/work', at }
  const fork = { forkedFrom: { agentId: 'parent', name: 'Parent' }, registeredAt: Date.parse(at) - 1000 }
  let dir: string
  let cacheDir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'harness-token-home-'))
    cacheDir = join(dir, 'cache')
    await mkdir(cacheDir)
    for (const home of ['a', 'b']) await mkdir(join(dir, home))
  })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })
  const row = (engine: 'claude' | 'codex', home: 'a' | 'b'): Row => ({ agentId: 'harness', sessionId: 'conversation', engine,
    transcriptPath: join(dir, home, 'transcript.jsonl'), registeredAt: 1, ...(engine === 'codex' ? { codexHome: join(dir, home) } : {}) })
  /** The file a release before this one kept a row's counts in: its home and its transcript's path were part of the name. */
  const earlierKey = (s: Row) => createHash('sha256').update(JSON.stringify([s.engine, s.codexHome ?? '', s.sessionId, s.transcriptPath,
    s.forkedFrom ? s.registeredAt : null])).digest('hex')
  /** One read by a cache that holds nothing in memory, and the checkpoints it looked for. */
  const readOnce = async (s: Row, from = cacheDir) => {
    disk.looked = []
    const cache = new AgentTokenUsageCache(from)
    try { return { usage: await cache.read(s), looked: disk.looked.filter(path => path.startsWith(from)).map(path => basename(path)) } }
    finally { cache.dispose() }
  }
  /** What that release left of [s]: the counts of its transcript, and a pull request whose receipt the transcript has since lost. */
  const leaveEarlier = async (s: Row, version = 6) => {
    const made = join(dir, 'made')
    await readOnce(s, made)
    const [name] = await readdir(made)
    const checkpoint = JSON.parse(await readFile(join(made, name), 'utf8'))
    await rm(join(made, name))
    const key = earlierKey(s)
    await writeFile(join(cacheDir, `${key}.json`), JSON.stringify({ ...checkpoint, version, key, work: { ...checkpoint.work, pullRequests: [kept] } }))
  }

  it.each([['claude', 6], ['claude', 5], ['codex', 6], ['codex', 5]] as const)(
    'keeps what an earlier release counted, found under its name once, and counts the copy once (%s, v%i)', async (engine, version) => {
      const onA = row(engine, 'a'), onB = row(engine, 'b')
      const [first, next] = engine === 'claude' ? [claude('one') + claude('two'), claude('three')]
        : [codex(100, 20) + codex(200, 50, [100, 30]), codex(300, 80, [100, 30], '2026-09-22T16:02:00Z')]
      const [before, after] = engine === 'claude' ? [420, 630] : [250, 380]
      await writeFile(onA.transcriptPath!, first)
      await leaveEarlier(onA, version)
      const found = await readOnce(onA)
      expect(found.usage).toMatchObject({ totalTokens: before, work: { pullRequests: [kept] } })
      const again = await readOnce(onA)
      expect(again.usage).toEqual(found.usage)

      await copyFile(onA.transcriptPath!, onB.transcriptPath!)
      const moved = await readOnce(onB)
      const { updatedAt: _found, ...counts } = found.usage!
      expect(moved.usage).toMatchObject(counts)
      expect(again.looked).toHaveLength(1)
      expect(again.looked).not.toContain(`${earlierKey(onA)}.json`)
      expect(moved.looked).toEqual(again.looked)
      await appendFile(onB.transcriptPath!, next)
      expect((await readOnce(onB)).usage).toMatchObject({ totalTokens: after, work: { pullRequests: [kept] } })
    })

  it('keeps a fork apart from the conversation it left', async () => {
    const onA = row('codex', 'a'), onB = row('codex', 'b')
    const inherited = codex(100, 20, undefined, '2026-09-22T15:00:00Z')
    for (const s of [onA, onB]) await writeFile(s.transcriptPath!, inherited + codex(200, 50, [100, 30]))
    await leaveEarlier({ ...onA, ...fork })
    for (const s of [onA, onB]) {
      const own = (await readOnce({ ...s, ...fork })).usage
      expect(own).toMatchObject({ totalTokens: 130, work: { pullRequests: [kept] } })
      const parent = (await readOnce(s)).usage
      expect(parent?.totalTokens).toBe(250)
      expect(parent?.work).toBeUndefined()
    }
  })

  it('counts the copied file when a row is first read after its move', async () => {
    const onA = row('codex', 'a'), onB = row('codex', 'b')
    await writeFile(onA.transcriptPath!, codex(100, 20) + codex(200, 50, [100, 30]))
    await leaveEarlier(onA)
    await copyFile(onA.transcriptPath!, onB.transcriptPath!)
    expect((await readOnce(onB)).usage?.totalTokens).toBe(250)
  })

  describe('while it is followed', () => {
    const first = claude('one') + claude('two') + claude('three'), next = claude('four')
    /** What the cache counted of the conversation once it is in the other home, where [there] is its transcript, and in how many bytes. */
    const afterMove = async (there: string, between: (a: Row, b: Row) => Promise<void> = async () => {}) => {
      const onA = row('claude', 'a'), onB = row('claude', 'b')
      let bytes = 0
      const cache = new AgentTokenUsageCache(cacheDir, { onRead: n => { bytes += n } })
      try {
        await writeFile(onA.transcriptPath!, first)
        expect((await cache.read(onA))?.totalTokens).toBe(630)
        await writeFile(onB.transcriptPath!, there)
        await between(onA, onB)
        bytes = 0
        return { total: (await cache.read(onB))?.totalTokens, bytes }
      } finally { cache.dispose() }
    }

    it('counts only what came after the copy', async () => {
      const { total, bytes } = await afterMove(first + next)
      expect(total).toBe(840)
      expect(bytes).toBeLessThan(first.length)
    })

    it('counts a copy that differs anywhere from the start, though it ends alike', async () => {
      const { total, bytes } = await afterMove(first.replace('"input_tokens":100', '"input_tokens":900') + next)
      expect(total).toBe(1_640)
      expect(bytes).toBeGreaterThan(first.length)
    })

    it('counts the copy from the start when the file it was counted from is gone', async () => {
      const { total, bytes } = await afterMove(first + next, (a) => rm(a.transcriptPath!))
      expect(total).toBe(840)
      expect(bytes).toBeGreaterThan(first.length)
    })

    it('counts the copy from the start when that file was written over before it was copied', async () => {
      const other = claude('1', 300) + claude('2', 300) + claude('3', 300) + claude('4', 300)
      // In place: it is the same file by its id, and both begin alike.
      const { total } = await afterMove(other, (a) => writeFile(a.transcriptPath!, other))
      expect(total).toBe(1_640)
    })
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('still shows what an earlier release counted when nothing can be saved', async () => {
    const onA = row('claude', 'a')
    await writeFile(onA.transcriptPath!, claude('one'))
    await leaveEarlier(onA)
    await chmod(cacheDir, 0o500)
    try { expect((await readOnce(onA)).usage).toMatchObject({ totalTokens: 210, work: { pullRequests: [kept] } }) }
    finally { await chmod(cacheDir, 0o700) }
  })

  it('looks once for an engine counted from its own store, whose file keeps its name', async () => {
    const s: Row = { agentId: 'harness', sessionId: 'conversation', engine: 'opencode', transcriptPath: null, registeredAt: 1 }
    disk.looked = []
    const cache = new AgentTokenUsageCache(cacheDir, { readSqlite: async () => ({ ok: true, via: 'builtin', rows: [{
      tokens_input: 100, tokens_output: 20, tokens_reasoning: 5, tokens_cache_read: 80, tokens_cache_write: 10 }] }) })
    try { expect((await cache.read(s))?.totalTokens).toBe(215) } finally { cache.dispose() }
    expect(disk.looked.map(path => basename(path))).toEqual([`${earlierKey(s)}.json`])
    expect(await readdir(cacheDir)).toEqual([`${earlierKey(s)}.json`])
  })
})
