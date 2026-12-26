import { mkdtemp, readFile, rm, stat, truncate, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeContext, RuntimeRecord } from '../../engines/facets/runtime.js'
import { runtimeFor } from '../../engines/runtime.js'
import { runtimeAnswer, RUNTIME_READ, type RuntimeAnswer, type RuntimeOperation } from '../../engines/worker/runtimeProtocol.js'
import { engineRuntimeRequests } from '../../engines/worker/runtimeRequests.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { parseRuntimeProfile } from '../../lib/runtimeProfileWire.js'
import { createRuntimeSessions, type RuntimeSessions } from './runtimeSessions.js'

// The model's version and effort as an agent's frame names them (#6271): the engine's real reader in its worker's
// requests, under the core's sessions, so a case here is what a client is told.
const active: RuntimeSessions[] = [], homes: string[] = []
/** While set, a catalog's file answers only once this does: a home on a drive that is away. */
const away = vi.hoisted(() => ({ until: null as Promise<void> | null }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, stat: async (path: string) => { if (away.until) await away.until; return fs.stat(path) } }
})
// No wait runs out on a busy machine: time passes only where a test moves it.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(async () => {
  active.splice(0).forEach(s => s.stop()); vi.useRealTimers()
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true })
})

function setup(engine: 'claude' | 'codex', over: Partial<RegisteredSession> = {}) {
  const s = { agentId: 'agent', sessionId: 'session', engine, model: null, cliVersion: engine === 'claude' ? '2.1.357' : '0.180.0',
    cwd: null, transcriptPath: null, codexHome: null, boundAt: 1, ...over } as RegisteredSession
  const changed = vi.fn(), worker = engineRuntimeRequests(engine), adapter = runtimeFor(engine)!
  const read = async (_engine: string, context: RuntimeContext, operation: RuntimeOperation): Promise<RuntimeAnswer> => {
    const reply = await worker[RUNTIME_READ]({ version: 1, context, operation }, { owner: true, local: true }) as { answer: RuntimeAnswer }
    expect(runtimeAnswer(reply.answer, context, operation), JSON.stringify(reply)).toBe(true)
    return reply.answer
  }
  const start = () => {
    const sessions = createRuntimeSessions({ resolve: id => id === s.agentId || id === s.sessionId ? s : undefined,
      transport: { read, connected: vi.fn(), disconnected: vi.fn() }, changed, saveVersion: vi.fn() })
    active.push(sessions)
    return sessions
  }
  const records = (raws: Record<string, unknown>[]): RuntimeRecord[] => raws.map(raw => adapter.decode(raw)).filter(r => r !== null)
  const sessions = start()
  return { s, changed, sessions, start, records,
    say: (...raws: Record<string, unknown>[]) => sessions.read(s, { kind: 'records', records: records(raws) }),
    pane: (text: string) => sessions.read(s, { kind: 'pane', text }),
    names: () => sessions.modelNames(s),
    selected: () => { const p = parseRuntimeProfile(sessions.selectedModel(s)); return p && `${p.model}@${p.effort}` } }
}
/** Past the 120 ms the core gathers changes for: how many frames went out. */
async function frames(t: ReturnType<typeof setup>, run: () => Promise<unknown>): Promise<number> {
  await vi.advanceTimersByTimeAsync(200); t.changed.mockClear()
  await run(); await vi.advanceTimersByTimeAsync(200)
  return t.changed.mock.calls.length
}
const reply = (model: string, effort?: string, content = 'Done.') => ({ type: 'assistant', version: '2.1.357', ...(effort ? { effort } : {}), message: { model, content } })
const switched = (words: string) => ({ type: 'user', message: { content: `<local-command-stdout>Set model to ${words}</local-command-stdout>` } })
const turn = (model: string, effort: string | null = null) => ({ type: 'turn_context', payload: { model, ...(effort ? { effort } : { effort: null }) } })
async function codexHome(models: unknown): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'codex-names-')); homes.push(home)
  await writeFile(join(home, 'models_cache.json'), JSON.stringify({ models }))
  return home
}

describe('Claude Code: the version its replies name', () => {
  it('says nothing while nothing has named one, and leaves selectedModel its alias', async () => {
    const t = setup('claude')
    expect(t.names()).toEqual({})
    await t.pane('❯ ')
    expect(t.names()).toEqual({})
    const seeded = setup('claude', { model: 'opus' })
    const staged = seeded.sessions.stage(seeded.s, true, true)
    await staged.config(); staged.commit()
    expect(seeded.names()).toEqual({})
    expect(seeded.selected()).toMatch(/^opus@/)
  })

  it('names it from a reply, without its date or its context size', async () => {
    const old = setup('claude')
    await old.say(reply('claude-3-5-haiku-20241022'))
    expect(old.names()).toEqual({ modelId: 'claude-3-5-haiku' })
    for (const id of ['claude-opus-5-6@20261101', 'claude-opus-5-6', 'claude-opus-5-6-20261101', 'claude-opus-5-6[1m]', 'claude-opus-5-6-20261101[1m]']) {
      const t = setup('claude')
      await t.say(reply(id, 'high'))
      expect(t.names(), id).toEqual({ modelId: 'claude-opus-5-6' })
      expect(t.selected()).toBe('opus@high')
    }
    const other = setup('claude')
    await other.say(reply('us.anthropic.claude-opus-5-6-v1:0', 'high'))
    expect(other.names()).toEqual({ modelId: 'us.anthropic.claude-opus-5-6-v1:0' })
  })

  it('names it from the banner alone, and not from a model only its row remembers', async () => {
    const t = setup('claude')
    await t.pane('Claude Code v2.1.357\nOpus 5.6 (1M context) · Claude Max\n❯ ')
    expect(t.names()).toEqual({ modelId: 'claude-opus-5-6' })
    const header = setup('claude')
    await header.pane('Opus 5.6 with high effort\n❯ ')
    expect(header.names()).toEqual({ modelId: 'claude-opus-5-6' })
    const started = setup('claude', { model: 'claude-sonnet-5-6[1m]' })
    const staged = started.sessions.stage(started.s, true, true)
    await staged.config(); staged.commit()
    expect(started.names()).toEqual({})
    await started.pane('Claude Code v2.1.357\nSonnet 5.6 · Claude Max\n❯ ')
    expect(started.names()).toEqual({ modelId: 'claude-sonnet-5-6' })
  })

  it('never shows a version beside another model, as after a start on another one', async () => {
    const t = setup('claude')
    await t.say(reply('claude-opus-5-5', 'high'))
    await t.pane('Sonnet 5.6 with high effort\n❯ ')
    expect(t.selected()).toBe('sonnet@high')
    expect(t.names()).toEqual({})
    await t.say(reply('claude-sonnet-5-6', 'high'))
    expect(t.names()).toEqual({ modelId: 'claude-sonnet-5-6' })
  })

  it('drops the version at once on a switch to an alias, until a reply names the new one, whatever an old banner says', async () => {
    const banner = 'Opus 5.5 with high effort\n❯ '
    for (const words of ['Opus', '`Default`', 'something new']) {
      const t = setup('claude')
      await t.say(reply('claude-opus-5-5', 'high'))
      expect(await frames(t, () => t.say(switched(words))), words).toBe(1)
      expect(t.names(), words).toEqual({})
      await t.pane(banner)
      expect(t.names(), words).toEqual({})
      expect(await frames(t, () => t.say(reply('claude-opus-5-6', 'high'))), words).toBe(1)
      expect(t.names()).toEqual({ modelId: 'claude-opus-5-6' })
      await t.pane(banner)
      expect(t.names()).toEqual({ modelId: 'claude-opus-5-6' })
    }
  })

  it('names the version a switch itself names, and does not change on its first reply', async () => {
    const t = setup('claude')
    await t.say(reply('claude-opus-5-5', 'high'))
    await t.say(switched('`Opus 5.6 (1M context)` and saved as your default for new sessions'))
    expect(t.names()).toEqual({ modelId: 'claude-opus-5-6' })
    expect(await frames(t, () => t.say(reply('claude-opus-5-6-20261101', 'high')))).toBe(0)
  })

  it('reads the effort a /model\'s own record names, and none from a quote of it', async () => {
    // 2.1.358's list, its level moved with the arrows; 2.1.357's session-only one; an older one in bold.
    for (const [words, wanted] of [
      ['Opus 5.6 (default) and saved as your default for new sessions with high effort', 'opus@high'],
      ['`Opus 5.6` and saved as your default for new sessions with `high` effort', 'opus@high'],
      ['`Sonnet 5.6` for this session only with `max` effort', 'sonnet@max'],
      ['\u001b[1mOpus 5.6\u001b[22m with \u001b[1mhigh\u001b[22m effort', 'opus@high'],
      ['`Opus 5.6` with `some` effort', 'opus@medium'],
      ['`Opus 5.6` with high effort, or so', 'opus@medium'],
      ['`Opus 5.6` and saved as your default for new sessions', 'opus@medium'],
    ] as const) {
      const t = setup('claude')
      await t.say(reply('claude-opus-5-5', 'medium'))
      expect(await frames(t, () => t.say(switched(words))), words).toBe(1)
      expect(t.selected(), words).toBe(wanted)
    }
    const quoted = setup('claude')
    await quoted.say(reply('claude-opus-5-6', 'medium'), { type: 'user', message: { content: 'Set model to Opus 5.6 with high effort' } })
    expect(quoted.selected()).toBe('opus@medium')
  })

  it('leaves the effort of a switch Harness makes to its own /effort', async () => {
    const t = setup('claude')
    await t.say(reply('claude-opus-5-5', 'medium'))
    t.sessions.beginControl(t.s, { sessionId: 'agent', engine: 'claude', model: 'sonnet', effort: 'high', id: 'runtime-v1:agent:claude:sonnet@high' })
    await t.say(switched('`Sonnet 5.6` for this session only with `high` effort'))
    const confirmed = t.sessions.waitForProfile('session', 100)
    await vi.advanceTimersByTimeAsync(200)
    expect(await confirmed).toBe(false)
    expect(t.selected()).toBe('sonnet@medium')
  })

  it('takes a switch Harness made as the engine confirms it', async () => {
    const t = setup('claude')
    await t.say(reply('claude-opus-5-5', 'high'))
    const target = { sessionId: 'agent', engine: 'claude' as const, model: 'sonnet', effort: 'high' }
    t.sessions.beginControl(t.s, { ...target, id: 'runtime-v1:agent:claude:sonnet@high' })
    await t.say(switched('Sonnet'))
    expect(t.names()).toEqual({})
    t.sessions.finishControl(t.s)
    await t.say(reply('claude-sonnet-5-6', 'high'))
    expect(t.names()).toEqual({ modelId: 'claude-sonnet-5-6' })
  })

  it('is not moved by a reply that only quotes a switch, or by a local error', async () => {
    const t = setup('claude')
    await t.say(reply('claude-opus-5-6', 'high'))
    await t.say(reply('claude-opus-5-6', 'high', 'Set model to Opus 5'))
    expect(await frames(t, () => t.say({ type: 'user', message: { content: 'Set model to foo bar' } },
      { type: 'user', message: { content: [{ type: 'tool_result', content: '<local-command-stdout>Set model to Opus 5.5</local-command-stdout>' }] } }))).toBe(0)
    await t.say(reply('<synthetic>', undefined, 'Quota exceeded'))
    expect(t.names()).toEqual({ modelId: 'claude-opus-5-6' })
  })

  it('follows a real session\'s own /model records', async () => {
    const t = setup('claude'), seen: (string | undefined)[] = []
    const file = await readFile(new URL('../../engines/claude/__fixtures__/restart-effort-2.1.357.jsonl', import.meta.url), 'utf8')
    for (const line of file.split('\n').filter(Boolean)) {
      await t.say(JSON.parse(line))
      if (!seen.length || t.names().modelId !== seen.at(-1)) seen.push(t.names().modelId)
    }
    expect(seen).toEqual([undefined, 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'])
  })

  it('keeps an overlong id from ending the switch it came with', async () => {
    const t = setup('claude')
    await t.say(reply('claude-opus-5-5', 'high'))
    t.sessions.beginControl(t.s, { sessionId: 'agent', engine: 'claude', model: 'sonnet', effort: 'high', id: 'runtime-v1:agent:claude:sonnet@high' })
    await t.say(switched(`claude-opus-5-${'x'.repeat(3_000)}`))
    expect(t.selected()).toBe('sonnet@high')
    expect(t.names()).toEqual({})
  })

  it('sends no frame for a turn that changes neither', async () => {
    const t = setup('claude')
    await t.say(reply('claude-opus-5-6', 'high'))
    expect(await frames(t, async () => { await t.say(reply('claude-opus-5-6', 'high')); await t.pane('❯ '); await t.sessions.read(t.s, { kind: 'config' }) })).toBe(0)
  })

  it('says the same after the daemon restarts, read back from the transcript', async () => {
    const t = setup('claude', { model: 'claude-opus-5-5' })
    for (const [raws, wanted] of [
      [[reply('claude-opus-5-5', 'high'), switched('Opus'), reply('claude-opus-5-6', 'high')], { modelId: 'claude-opus-5-6' }],
      [[reply('claude-opus-5-5', 'high'), switched('Opus')], {}],
    ] as const) {
      const again = t.start(), staged = again.stage(t.s, true, true)
      await staged.ingest(t.records([...raws])); await staged.config()
      expect(staged.commit()).toBe(true)
      expect(again.modelNames(t.s)).toEqual(wanted)
    }
  })

  it('never carries an id that is not one plain bounded word', async () => {
    for (const bad of ['claude-opus-5-6\u0007', 'claude opus 5', 'm5\u202e', `m5${'x'.repeat(256)}`, 'm5\n']) {
      const t = setup('claude')
      await t.say(reply('claude-opus-5-5', 'high'), reply(bad, 'high'))
      expect(t.names(), JSON.stringify(bad)).toEqual({})
    }
  })

  it('keeps its names to the bound session', async () => {
    const t = setup('claude')
    await t.say(reply('claude-opus-5-6', 'high'))
    expect(t.sessions.modelNames({ ...t.s, sessionId: '' })).toEqual({})
    t.s.boundAt = 2
    expect(t.names()).toEqual({})
  })
})

describe('Codex: its model, and its own default effort', () => {
  const sol = { slug: 'gpt-6.2-sol', visibility: 'list', default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'medium' }] }

  it('names the model, with no effort of its own where selectedModel has one', async () => {
    const t = setup('codex', { codexHome: await codexHome([sol]) })
    expect(t.names()).toEqual({})
    await t.say(turn('gpt-6.2-sol', 'high'))
    expect(t.names()).toEqual({ modelId: 'gpt-6.2-sol' })
    expect(t.selected()).toBe('gpt-6.2-sol@high')
  })

  it('gives the catalog\'s default where the turn or the screen names none', async () => {
    const t = setup('codex', { codexHome: await codexHome([sol, { ...sol, slug: 'gpt-6.2-luna', default_reasoning_level: 'low' }]) })
    await t.say(turn('gpt-6.2-sol'))
    expect(t.names()).toEqual({ modelId: 'gpt-6.2-sol', modelEffort: 'medium' })
    expect(t.selected()).toBe('gpt-6.2-sol@auto')
    expect(await frames(t, () => t.say(turn('gpt-6.2-sol')))).toBe(0)
    expect(await frames(t, () => t.pane('› \ngpt-6.2-luna default · ~/x'))).toBe(1)
    expect(t.names()).toEqual({ modelId: 'gpt-6.2-luna', modelEffort: 'low' })
    t.sessions.confirmEffort('session', 'high')
    expect(t.names()).toEqual({ modelId: 'gpt-6.2-luna' })
  })

  it('gives none where the catalog has no level for it', async () => {
    for (const models of [[], 'x', [{ ...sol, slug: 'other' }], [{ ...sol, default_reasoning_level: undefined }],
      [{ ...sol, default_reasoning_level: 'auto' }], [{ ...sol, default_reasoning_level: 'none' }], [{ ...sol, default_reasoning_level: '<b>' }]]) {
      const t = setup('codex', { codexHome: await codexHome(models) })
      await t.say(turn('gpt-6.2-sol'))
      expect(t.names(), JSON.stringify(models)).toEqual({ modelId: 'gpt-6.2-sol' })
    }
    const huge = await codexHome([sol])
    await truncate(join(huge, 'models_cache.json'), 9 * 1024 * 1024)
    const big = setup('codex', { codexHome: huge })
    await big.say(turn('gpt-6.2-sol'))
    expect(big.names()).toEqual({ modelId: 'gpt-6.2-sol' })
    const missing = setup('codex', { codexHome: join(tmpdir(), 'codex-names-not-there') })
    await missing.say(turn('gpt-6.2-sol'))
    expect(missing.names()).toEqual({ modelId: 'gpt-6.2-sol' })
  })

  it('reads a home\'s catalog once for all who ask at one time', async () => {
    const home = await codexHome([sol]), names = runtimeFor('codex')!.names!
    const ask = () => names({ ...setup('codex', { codexHome: home }).s }, { model: 'gpt-6.2-sol', effort: 'auto', mode: 'unknown', cliVersion: null, observedAt: null })
    expect(await Promise.all([ask(), ask(), ask()])).toEqual(Array(3).fill({ modelId: 'gpt-6.2-sol', modelEffort: 'medium' }))
  })

  it('keeps its last known level, and waits once, while the home does not answer', async () => {
    const t = setup('codex', { codexHome: await codexHome([sol]) }), names = { modelId: 'gpt-6.2-sol', modelEffort: 'medium' }
    await t.say(turn('gpt-6.2-sol'))
    let back!: () => void
    away.until = new Promise(resolve => { back = resolve })
    const fresh = setup('codex', { codexHome: await codexHome([sol]) })
    try {
      expect(await frames(t, async () => {
        const first = t.say(turn('gpt-6.2-sol'))
        await vi.advanceTimersByTimeAsync(250)
        await first
        // The clock stands still now: a second wait would never end.
        for (let i = 0; i < 20; i++) await t.say(turn('gpt-6.2-sol'))
      })).toBe(0)
      expect(t.names()).toEqual(names)
      const unknown = fresh.say(turn('gpt-6.2-sol'))
      await vi.advanceTimersByTimeAsync(250)
      await unknown
      expect(fresh.names()).toEqual({ modelId: 'gpt-6.2-sol' })
    } finally { away.until = null; back() }
    await vi.waitFor(async () => { await fresh.say(turn('gpt-6.2-sol')); expect(fresh.names()).toEqual(names) })
  })

  it('drops the level once its catalog is gone', async () => {
    const home = await codexHome([sol]), t = setup('codex', { codexHome: home })
    await t.say(turn('gpt-6.2-sol'))
    await rm(join(home, 'models_cache.json'))
    await t.say(turn('gpt-6.2-sol'))
    expect(t.names()).toEqual({ modelId: 'gpt-6.2-sol' })
  })

  it('follows a catalog written anew', async () => {
    const home = await codexHome([sol]), file = join(home, 'models_cache.json'), t = setup('codex', { codexHome: home })
    await t.say(turn('gpt-6.2-sol'))
    await writeFile(file, JSON.stringify({ models: [{ ...sol, default_reasoning_level: 'xhigh' }] }))
    const later = new Date((await stat(file)).mtimeMs + 5_000)
    await utimes(file, later, later)
    await t.say(turn('gpt-6.2-sol'))
    expect(t.names()).toEqual({ modelId: 'gpt-6.2-sol', modelEffort: 'xhigh' })
  })

  it('forgets both once core confirms another profile', async () => {
    const t = setup('codex', { codexHome: await codexHome([sol]) })
    await t.say(turn('gpt-6.2-sol'))
    t.sessions.confirmControlProfile({ sessionId: 'agent', engine: 'codex', model: 'gpt-6.2-luna', effort: 'auto', id: 'runtime-v1:agent:codex:gpt-6.2-luna@auto' })
    expect(t.names()).toEqual({})
  })
})
