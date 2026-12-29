import { mkdtemp, readFile, rm, stat, truncate, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeContext, RuntimeNames, RuntimeRecord } from '../../engines/facets/runtime.js'
import { runtimeFor } from '../../engines/runtime.js'
import { runtimeAnswer, RUNTIME_READ, type RuntimeAnswer, type RuntimeOperation } from '../../engines/worker/runtimeProtocol.js'
import { engineRuntimeRequests } from '../../engines/worker/runtimeRequests.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { encodeRuntimeProfile } from '../../engines/kit/runtime.js'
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

/** The version and level beside the shown model. */
const names = (sessions: RuntimeSessions, s: RegisteredSession): RuntimeNames => { const { selectedModel: _model, ...rest } = sessions.shownModel(s); return rest }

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
      transport: { read, connected: vi.fn(), disconnected: vi.fn() }, changed, saveProfile: vi.fn() })
    active.push(sessions)
    return sessions
  }
  const records = (raws: Record<string, unknown>[]): RuntimeRecord[] => raws.map(raw => adapter.decode(raw)).filter(r => r !== null)
  const sessions = start()
  return { s, changed, sessions, start, records,
    say: (...raws: Record<string, unknown>[]) => sessions.read(s, { kind: 'records', records: records(raws) }),
    pane: (text: string) => sessions.read(s, { kind: 'pane', text }),
    level: (effort: string, at: number, by: 'screen' | 'stop' = 'screen') => sessions.read(s, { kind: 'level', effort, at, by }),
    names: () => names(sessions, s),
    selected: () => { const p = parseRuntimeProfile(sessions.selectedModel(s)); return p && `${p.model}@${p.effort}` } }
}
/** Past the 120 ms the core gathers changes for: how many frames went out. */
async function frames(t: ReturnType<typeof setup>, run: () => Promise<unknown>): Promise<number> {
  await vi.advanceTimersByTimeAsync(200); t.changed.mockClear()
  await run(); await vi.advanceTimersByTimeAsync(200)
  return t.changed.mock.calls.length
}
const when = (at?: number) => at === undefined ? {} : { timestamp: new Date(at).toISOString() }
const reply = (model: string, effort?: string, content = 'Done.') => ({ type: 'assistant', version: '2.1.357', ...(effort ? { effort } : {}), message: { model, content } })
const command = (words: string, at?: number) => ({ type: 'user', message: { content: `<local-command-stdout>${words}</local-command-stdout>` }, ...when(at) })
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
    const staged = seeded.sessions.stage(seeded.s, true)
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
    const staged = started.sessions.stage(started.s, true)
    await staged.config(); staged.commit()
    expect(started.names()).toEqual({})
    await started.pane('Claude Code v2.1.357\nSonnet 5.6 · Claude Max\n❯ ')
    expect(started.names()).toEqual({ modelId: 'claude-sonnet-5-6' })
  })

  // #6412: the start's banner stays on the screen, and the read of every pane each 5 minutes took the header back to it.
  it('takes nothing of a banner, or of an answer in its words, once the session said what it runs', async () => {
    for (const words of ['Claude Code v2.1.357\nSonnet 5.6 with low effort · Claude Max\n❯ ', '● It ran Sonnet 5.6 with low effort\n❯ ']) {
      const t = setup('claude')
      await t.say(reply('claude-opus-5-6', 'high'))
      await t.pane(words)
      expect([t.selected(), t.names()], words).toEqual(['opus@high', { modelId: 'claude-opus-5-6' }])
    }
    const chosen = setup('claude')
    await chosen.pane('Opus 5.6 with medium effort\n❯ ')
    await chosen.say(command('Set effort level to max (saved as your default for new sessions): Maximum'))
    await chosen.pane('Opus 5.6 with medium effort\n❯ ')
    expect(chosen.selected()).toBe('opus@max')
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
      const again = t.start(), staged = again.stage(t.s, true)
      await staged.ingest(t.records([...raws])); await staged.config()
      expect(staged.commit()).toBe(true)
      expect(names(again, t.s)).toEqual(wanted)
    }
  })

  it('never carries an id that is not one plain bounded word', async () => {
    for (const bad of ['claude-opus-5-6\u0007', 'claude opus 5', 'm5\u202e', `m5${'x'.repeat(256)}`, 'm5\n']) {
      const t = setup('claude')
      await t.say(reply('claude-opus-5-5', 'high'), reply(bad, 'high'))
      expect(t.names(), JSON.stringify(bad)).toEqual({})
    }
  })

  // #6412: blank until its first answer, a restarted agent showed no model at all.
  it('says what was last shown until another conversation of the agent is read, and changes a model only against one that was', async () => {
    const t = setup('claude')
    await t.say(reply('claude-opus-5-6', 'high'))
    const shown = t.names()
    expect(shown).toMatchObject({ modelId: 'claude-opus-5-6' })
    expect(names(t.sessions, { ...t.s, sessionId: '' })).toEqual(shown)
    t.s.boundAt = 2
    expect(t.names()).toEqual(shown)
    expect(t.selected()).toBeNull()
    await t.say(reply('claude-opus-5-5', 'low'))
    expect(t.names()).toMatchObject({ modelId: 'claude-opus-5-5' })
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

// #6412: Claude Code 2.1.358 writes no record of a level chosen in a turn, and that turn's replies go on at the old one.
describe('a level chosen while a turn runs', () => {
  const OPUS = 'claude-opus-5-6', T = Date.parse('2026-12-29T04:00:00Z')
  const said = (effort: string, at: number) => ({ ...reply(OPUS, effort), ...when(at) })
  const prompt = (at: number) => ({ type: 'user', promptSource: 'typed', origin: { kind: 'human' }, message: { content: 'Go on.' }, ...when(at) })
  const attached = (type: string, at: number) => ({ type: 'attachment', attachment: { type }, ...when(at) })
  const running = async (over: Partial<RegisteredSession> = {}) => {
    const t = setup('claude', over)
    await t.say(prompt(T), said('medium', T + 1_000))
    return t
  }

  it.each(['screen', 'stop'] as const)('is told once and stays while the turn answers at its own level (by the %s)', async by => {
    const t = await running()
    expect(await frames(t, () => t.level('high', T + 2_000, by))).toBe(1)
    expect(t.selected()).toBe('opus@high')
    expect(await frames(t, async () => {
      await t.say(said('medium', T + 3_000)); await t.pane('Opus 5.6 with medium effort\n❯ ')
      await t.level('high', T + 4_000, 'stop')
      expect(t.s.shownModel).toMatchObject({ chosen: { at: T + 2_000, over: 'medium' } })
      await t.say(prompt(T + 5_000), said('high', T + 6_000))
    })).toBe(0)
    expect(t.selected()).toBe('opus@high')
    // One after it in the turn is a skill's the model called; the next turn's first is the session's.
    await t.say(said('max', T + 7_000))
    expect(t.selected()).toBe('opus@high')
    await t.say(prompt(T + 8_000), said('low', T + 9_000))
    expect(t.selected()).toBe('opus@low')
    expect(t.s.shownModel).toMatchObject({ chosen: { at: T + 9_000, over: 'low' } })
  })

  it('gives way to a turn begun after it that runs at another, as where the engine refused it, and to a command\'s record', async () => {
    const t = await running()
    await t.level('max', T + 2_000)
    await t.say(prompt(T + 3_000), said('medium', T + 4_000))
    expect(t.selected()).toBe('opus@medium')
    await t.level('max', T + 5_000)
    await t.say(command('Set effort level to low (saved as your default for new sessions): Quick', T + 6_000))
    expect(t.selected()).toBe('opus@low')
    expect(t.s.shownModel).not.toHaveProperty('chosen')
  })

  // A Stop can wait for a busy process list while the next turn is asked and answered (hookServer.ts, #6395).
  it.each([['an ultrathink\'s', 'max'], ['a skill\'s', 'low']])('is not what a Stop heard after the next turn\'s reply names of its own turn: %s', async (_whose, own) => {
    const t = await running()
    await t.say(prompt(T + 2_000), said(own, T + 3_000), prompt(T + 5_000), said('medium', T + 6_000))
    const before = t.selected()
    expect(await frames(t, () => t.level(own, T + 4_000, 'stop'))).toBe(0)
    expect(t.selected()).toBe(before)
    expect(t.s.shownModel).not.toHaveProperty('chosen')
    // Its own Stop still says a level chosen in it.
    await t.level('xhigh', T + 7_000, 'stop')
    expect(t.selected()).toBe('opus@xhigh')
  })

  it('is not what a Stop names of the turn itself: an ultrathink\'s or a skill\'s level', async () => {
    const t = await running()
    await t.say(prompt(T + 2_000), attached('ultrathink_effort', T + 2_100))
    // Its reply not read yet: the Stop's level can be the turn's own.
    await t.level('xhigh', T + 2_900, 'stop')
    await t.say(said('xhigh', T + 3_000))
    await t.level('xhigh', T + 4_000, 'stop')
    expect(t.s.shownModel).not.toHaveProperty('chosen')
    // Chosen in such a turn: its Stop names the turn's level, and the notice said the person's.
    await t.level('max', T + 5_000)
    await t.level('xhigh', T + 6_000, 'stop')
    expect(t.selected()).toBe('opus@max')
  })

  it('is what a Stop names after it, though no notice was seen, but for the turn\'s own level', async () => {
    const t = await running()
    await t.level('high', T + 2_000)
    await t.level('low', T + 4_000, 'stop')
    expect(t.selected()).toBe('opus@low')
    // The model called a skill of its own level; the Stop names either.
    for (const chosen of ['high', 'auto', 'ultracode']) {
      const skilled = await running()
      await skilled.level(chosen, T + 2_000)
      await skilled.say(said('low', T + 3_000))
      await skilled.level('low', T + 4_000, 'stop'); await skilled.level('medium', T + 5_000, 'stop')
      expect(skilled.selected()).toBe(`opus@${chosen}`)
    }
    // Called before the choice: the Stop names the turn's own level, or the newest reply's.
    for (const [own, skill] of [['medium', 'low'], ['low', 'max']] as const) for (const chosen of ['high', 'auto']) for (const back of [false, true]) {
      const before = await running()
      await before.say(prompt(T + 1_100), said(own, T + 1_200), said(skill, T + 1_500), ...(back ? [said(own, T + 1_600)] : []))
      await before.level(chosen, T + 2_000)
      expect(before.s.shownModel).toMatchObject({ chosen: { over: own } })
      for (const level of [own, skill]) await before.level(level, T + 3_000, 'stop')
      expect(before.selected(), `${own} ${skill} ${back}`).toBe(`opus@${chosen}`)
      // A second skill's, and the first is no change either; one none ran at is.
      await before.say(said(own === 'medium' ? 'max' : 'medium', T + 3_200)); await before.level(skill, T + 3_300, 'stop')
      expect(before.selected()).toBe(`opus@${chosen}`)
      await before.level('xhigh', T + 4_000, 'stop')
      expect(before.selected()).toBe('opus@xhigh')
    }
    // Two chosen in one turn, which goes on at its own.
    const twice = await running()
    await twice.level('high', T + 2_000); await twice.level('low', T + 3_000)
    await twice.say(said('medium', T + 4_000))
    expect(twice.selected()).toBe('opus@low')
  })

  it('is kept when it was chosen before its turn said a thing, whatever the turn runs at', async () => {
    for (const levels of [['high'], ['high', 'low'], ['ultracode', 'low']]) {
      const t = await running()
      await t.say(prompt(T + 10_000))
      for (const [i, level] of levels.entries()) await t.level(level, T + 11_000 + i)
      await t.say(said('medium', T + 12_000)); await t.level('medium', T + 13_000, 'stop')
      expect(t.selected(), levels.join()).toBe(`opus@${levels.at(-1)}`)
      expect(t.s.shownModel, levels.join()).toMatchObject({ chosen: { over: 'medium' } })
    }
  })

  it('is over with a switch to a model that has no such level', async () => {
    const t = await running()
    await t.level('max', T + 2_000)
    await t.say({ ...switched('`Haiku 5.5` for this session only'), ...when(T + 3_000) })
    expect(t.selected()).toBe('haiku@auto')
    expect(t.s.shownModel).not.toHaveProperty('chosen')
  })

  it('is not what a Stop named before the session said another, heard late', async () => {
    const t = await running()
    await t.say(command('Set effort level to low (this session only): Quick', T + 3_000))
    await t.level('high', T + 2_000, 'stop')
    expect(t.selected()).toBe('opus@low')
    await t.level('max', T + 5_000)
    await t.level('high', T + 4_000, 'stop')
    expect(t.selected()).toBe('opus@max')
  })

  it('stands through a turn that says nothing of it: one with no reply, a typed skill\'s, an ultrathink\'s', async () => {
    const skill = (at: number) => ({ ...prompt(at), message: { content: '<command-message>low</command-message>\n<command-name>/low</command-name>' } })
    for (const [name, turn] of [['no reply', [prompt(T + 10_000)]], ['a skill', [skill(T + 10_000), said('low', T + 11_000)]],
      ['an ultrathink', [prompt(T + 10_000), attached('ultrathink_effort', T + 10_100), said('xhigh', T + 11_000)]]] as const) {
      const t = await running()
      await t.level('high', T + 2_000)
      expect(await frames(t, () => t.say(...turn)), name).toBe(0)
      expect(t.selected(), name).toBe('opus@high')
      // The row keeps it, so Harness's restart then reads the same.
      const again = t.start(), staged = again.stage(t.s, true)
      await staged.ingest(t.records([prompt(T), said('medium', T + 1_000), ...turn])); expect(staged.commit(), name).toBe(true)
      expect(parseRuntimeProfile(again.selectedModel(t.s))!.effort, name).toBe('high')
      // The level of the turn it was chosen in, in a turn of later, is the session's again.
      await t.say(prompt(T + 20_000), said('medium', T + 21_000))
      expect(t.selected(), name).toBe('opus@medium')
    }
  })

  it('stands in a view made anew in its turn, over the reply and the box it reads first', async () => {
    const t = await running()
    await t.level('low', T + 2_000)
    t.sessions.forget('agent')
    await t.pane('x\n─────────────── ultracode ─\n❯ \n───────────────')
    await t.say(said('medium', T + 3_000))
    expect(t.selected()).toBe('opus@low')
    // Its row is written at the next turn, and not at each after.
    for (const at of [10, 20]) await t.say(prompt(T + at * 1_000), said('low', T + at * 1_000 + 1))
    expect(t.s.shownModel).toMatchObject({ chosen: { at: T + 10_000, over: 'low' } })
  })

  it('is still ultracode after a restart of Harness in its turn, whose Stop names the level under it', async () => {
    const t = await running()
    await t.level('ultracode', T + 2_000)
    const again = t.start(), staged = again.stage(t.s, true)
    await staged.ingest(t.records([prompt(T), said('medium', T + 1_000), said('medium', T + 3_000)])); expect(staged.commit()).toBe(true)
    await again.read(t.s, { kind: 'level', effort: 'medium', at: T + 4_000, by: 'stop' })
    expect(parseRuntimeProfile(again.selectedModel(t.s))!.effort).toBe('ultracode')
    await again.read(t.s, { kind: 'records', records: t.records([prompt(T + 5_000), said('medium', T + 6_000)]) })
    expect(parseRuntimeProfile(again.selectedModel(t.s))!.effort).toBe('ultracode')
    await again.read(t.s, { kind: 'records', records: t.records([prompt(T + 7_000), attached('ultra_effort_exit', T + 7_100), said('low', T + 8_000)]) })
    expect(parseRuntimeProfile(again.selectedModel(t.s))!.effort).toBe('low')
    expect(t.s.shownModel).not.toHaveProperty('chosen')
  })

  it('is not undone by what is older than it: a reply, a command\'s record, ultracode\'s marks', async () => {
    const t = await running()
    await t.level('high', T + 5_000)
    await t.say(said('low', T + 2_000), command('Set effort level to max (this session only): Maximum', T + 3_000),
      attached('ultra_effort_enter', T + 4_000))
    expect(t.selected()).toBe('opus@high')
    await t.level('ultracode', T + 6_000)
    await t.say(attached('ultra_effort_exit', T + 5_500), said('low', T + 5_600))
    expect(t.selected()).toBe('opus@ultracode')
    expect(t.sessions.getState('agent').ultra).toBe(true)
  })

  it('is not held when it was chosen later than now, by a clock set back since', async () => {
    const t = await running()
    t.s.shownModel = { ...t.s.shownModel!, selectedModel: t.s.shownModel!.selectedModel.replace('@medium', '@high'), chosen: { at: Date.now() + 60_000, over: 'medium' } }
    const again = t.start(), staged = again.stage(t.s, true)
    await staged.ingest(t.records([prompt(T), said('medium', T + 1_000)])); expect(staged.commit()).toBe(true)
    expect(parseRuntimeProfile(again.selectedModel(t.s))!.effort).toBe('medium')
    expect(t.s.shownModel).not.toHaveProperty('chosen')
  })

  it('says nothing while Harness changes the agent\'s own', async () => {
    const t = await running()
    const target = { sessionId: 'agent', engine: 'claude' as const, model: 'opus', effort: 'low' }
    t.sessions.beginControl(t.s, { ...target, id: encodeRuntimeProfile(target) })
    await t.level('high', T + 2_000)
    expect(t.sessions.getState('agent').effort).toBe('medium')
  })

  it('is kept on the row over a restart, where the file says only the turn\'s own level', async () => {
    const t = await running()
    await t.level('high', T + 2_000)
    await vi.advanceTimersByTimeAsync(200)
    expect(t.s.shownModel).toMatchObject({ chosen: { at: T + 2_000, over: 'medium' } })
    for (const [later, wanted] of [[[], 'opus@high'], [[said('medium', T + 3_000)], 'opus@high'],
      [[prompt(T + 3_000), said('low', T + 4_000)], 'opus@low']] as const) {
      const row = structuredClone(t.s.shownModel)
      const again = t.start(), staged = again.stage(t.s, true)
      await staged.ingest(t.records([prompt(T), said('medium', T + 1_000), ...later])); expect(staged.commit()).toBe(true)
      const p = parseRuntimeProfile(again.selectedModel(t.s))!
      expect(`${p.model}@${p.effort}`, JSON.stringify(later)).toBe(wanted)
      t.s.shownModel = row
    }
  })

  it('shows ultracode, whose replies name the level under it, until it is over', async () => {
    const t = await running()
    await t.say(command('Ultracode on (this session only): dynamic workflows on every task. Effort stays medium.', T + 2_000))
    expect(t.selected()).toBe('opus@ultracode')
    await t.say(prompt(T + 3_000), attached('ultra_effort_enter', T + 3_100), said('medium', T + 4_000))
    expect(t.selected()).toBe('opus@ultracode')
    await t.say(command('Ultracode off. Effort stays medium.', T + 5_000))
    expect(t.selected()).toBe('opus@medium')
    // In a turn: by the notice, then by the next turn's own mark, and over by its mark.
    await t.level('ultracode', T + 6_000)
    await t.level('medium', T + 6_500, 'stop')
    await t.say(said('medium', T + 7_000), prompt(T + 8_000), attached('ultra_effort_enter', T + 8_100), said('medium', T + 9_000))
    expect(t.selected()).toBe('opus@ultracode')
    await t.say(prompt(T + 10_000), attached('ultra_effort_exit', T + 10_100), said('medium', T + 11_000))
    expect(t.selected()).toBe('opus@medium')
  })

  it('leaves another level chosen in ultracode shown, though its box still says ultracode', async () => {
    const box = 'x\n─────────────── ultracode ─\n❯ \n───────────────', fresh = setup('claude')
    // A new session's, until its first answer.
    await fresh.pane('Claude Code v2.1.358\nOpus 5.6 with medium effort · Claude Max\n' + box)
    expect(fresh.selected()).toBe('opus@ultracode')
    const t = await running()
    await t.say(attached('ultra_effort_enter', T + 1_500))
    expect(t.selected()).toBe('opus@ultracode')
    await t.level('low', T + 2_000)
    await t.pane(box)
    expect(t.selected()).toBe('opus@low')
    // Nor after Harness's restart, and its turns to come run at it.
    const again = t.start(), staged = again.stage(t.s, true)
    await staged.ingest(t.records([prompt(T), said('medium', T + 1_000)])); expect(staged.commit()).toBe(true)
    await again.read(t.s, { kind: 'pane', text: box })
    expect(parseRuntimeProfile(again.selectedModel(t.s))!.effort).toBe('low')
    await t.say(prompt(T + 10_000), said('low', T + 11_000))
    expect(t.s.shownModel).toMatchObject({ chosen: { at: T + 10_000, over: 'low' } })
    // Ultracode chosen over another level in one turn, whose Stop names that one.
    await t.level('high', T + 12_000); await t.level('ultracode', T + 13_000); await t.level('high', T + 14_000, 'stop')
    expect(t.selected()).toBe('opus@ultracode')
    const quoted = await running()
    await quoted.pane('● one\n  ─── ultracode ───\n❯ ')
    expect(quoted.selected()).toBe('opus@medium')
  })

  // A prompt without its answer yet: the attach reads back to the newest reply, whose own prompt it does not read.
  it.each(['Harness starts again', 'its view is made anew'])('is not taken back by a skill\'s reply read without its prompt, as %s', async how => {
    const t = await running()
    await t.level('high', T + 2_000)
    await t.say(prompt(T + 3_000), said('high', T + 4_000), said('low', T + 5_000))
    let sessions = t.sessions
    const level = () => parseRuntimeProfile(sessions.selectedModel(t.s))!.effort
    if (how === 'Harness starts again') {
      sessions = t.start()
      const staged = sessions.stage(t.s, true)
      await staged.ingest(t.records([said('low', T + 5_000), prompt(T + 6_000)])); expect(staged.commit()).toBe(true)
    } else { t.sessions.forget('agent'); await t.say(said('low', T + 5_500)) }
    expect(level()).toBe('high')
    expect(t.s.shownModel).toMatchObject({ chosen: { over: 'high' } })
    await sessions.read(t.s, { kind: 'records', records: t.records([prompt(T + 7_000), said('low', T + 8_000)]) })
    expect(level()).toBe('low')
  })

  it('is over with a model that has no levels, and the next one runs at what its replies say', async () => {
    const t = await running()
    await t.say(prompt(T + 2_000), attached('ultra_effort_enter', T + 2_100), said('medium', T + 3_000))
    await t.say(command('Set model to Haiku 5.5', T + 4_000))
    expect(t.selected()).toBe('haiku@auto')
    expect(t.s.shownModel).toMatchObject({ ultra: false })
    await t.say(command('Set model to Sonnet 5.6', T + 5_000), prompt(T + 6_000), said('medium', T + 7_000))
    expect(parseRuntimeProfile(t.sessions.selectedModel(t.s))!.effort).toBe('medium')
  })

  // Harness reads a conversation from its last prompt on when it starts again: ultracode's one mark can be long before it.
  it('is still ultracode after a restart of Harness long after its mark, and no more once its box says so', async () => {
    const top = (words: string) => `x\n──────${words}\n❯ \n───────────────`, on = top(' ultracode ─'), off = top('─────────')
    const again = async (row?: RegisteredSession['shownModel'], ...then: Record<string, unknown>[]) => {
      const t = await running()
      await t.say(prompt(T + 2_000), attached('ultra_effort_enter', T + 2_100), said('medium', T + 3_000))
      expect(t.s.shownModel).toMatchObject({ ultra: true })
      if (then.length) await t.say(...then)
      if (row) t.s.shownModel = row
      const next = t.start(), staged = next.stage(t.s, true)
      const level = () => parseRuntimeProfile(next.selectedModel(t.s))!.effort
      const read = (operation: RuntimeOperation) => next.read(t.s, operation)
      await staged.ingest(t.records([prompt(T + 5_000), said('medium', T + 6_000)])); expect(staged.commit()).toBe(true)
      return { t, next, level, pane: (text: string) => read({ kind: 'pane', text }), say: (...raws: Record<string, unknown>[]) => read({ kind: 'records', records: t.records(raws) }) }
    }
    const kept = await again()
    expect(kept.level()).toBe('ultracode')
    // A session's name hides it, and a dialog has no box.
    for (const text of [on, top(' work ─'), 'x\n❯ ']) { await kept.pane(text); expect(kept.level()).toBe('ultracode') }
    await kept.say(prompt(T + 7_000), said('medium', T + 8_000))
    expect(kept.level()).toBe('ultracode')
    // Over while Harness was away.
    const over = await again()
    await over.pane(off)
    expect(over.level()).toBe('medium'); expect(over.t.s.shownModel).toMatchObject({ ultra: false })
    // Another level chosen over it: Claude Code goes on drawing its rule (2.1.358).
    const other = await again(undefined, command('Set effort level to medium (saved as your default for new sessions)', T + 4_000))
    await other.pane(on)
    expect(other.level()).toBe('medium')
    // The same, before a reply: the next one says it.
    const unsaid = setup('claude', { model: 'opus', shownModel: { ...kept.t.s.shownModel! } })
    await unsaid.say(prompt(T + 9_000)); await unsaid.pane(off); await unsaid.say(said('low', T + 9_500))
    expect(unsaid.selected()).toBe('opus@low')
    // One chosen in the turn, seen in its notice, is not over by a box read before it.
    const chosen = await running()
    await chosen.level('ultracode', T + 2_000); await chosen.pane(off)
    expect(chosen.selected()).toBe('opus@ultracode')
    // Its record or mark says more than a box drawn before it.
    const heard = await again()
    await heard.say(prompt(T + 9_000), attached('ultra_effort_enter', T + 9_100), said('medium', T + 9_500)); await heard.pane(off)
    expect(heard.level()).toBe('ultracode')
    // The row alone names no level where a mode is off: the conversation or the settings do.
    const named = setup('claude', { model: 'opus', shownModel: { ...other.t.s.shownModel! } })
    await named.say(prompt(T + 9_000))
    expect(named.sessions.getState('agent')).toMatchObject({ ultra: false, effort: null })
    // A row of an older Harness holds no mode: the box says it, and the replies after leave it.
    const { ultra: _ultra, ...older } = kept.t.s.shownModel!
    const first = await again({ ...older, selectedModel: older.selectedModel.replace('ultracode', 'medium') })
    await first.pane(on); expect(first.level()).toBe('ultracode')
    await first.say(prompt(T + 9_000), said('medium', T + 9_500)); expect(first.level()).toBe('ultracode')
  })

  it('takes no level of a subagent\'s reply', async () => {
    const t = await running()
    await t.say({ ...said('max', T + 2_000), isSidechain: true })
    expect(t.selected()).toBe('opus@medium')
  })
})
