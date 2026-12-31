// Whose words they are (whose.ts), by what is written down of them (own.ts): what a schedule, a program, a guest or another
// agent wrote is never the person's, and what the person wrote is.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeSqliteHandles } from '../../../lib/sqliteBuiltin.js'
import { Kept, parseLine, type KeptLine } from '../kept.js'
import { Files } from './files.js'
import { openOwn, type Conversation, type Own, type OwnNews, type OwnParts, type Source } from './own.js'
import { openStores } from './stores.js'
import { NOW as APP_NOW, Openclaw, Opencode } from './testing/engineApps.js'

/** What another program holds, by the call and the file, as a scanner on Windows does. */
const held = vi.hoisted(() => ({ is: (_call: string, _path: string): boolean => false }))
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>(), names = ['openSync', 'readFileSync', 'appendFileSync'] as const
  const some = Object.fromEntries(names.map((name) => [name, (...args: unknown[]) => {
    if (held.is(name, String(args[0]))) throw Object.assign(new Error('held'), { code: 'EBUSY' })
    return (real[name] as (...args: unknown[]) => unknown)(...args)
  }]))
  return { ...real, ...some, default: { ...real, ...some } }
})

const NOW = Date.parse('2026-12-30T09:00:00.000Z'), MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const LONG = 'Look at the shed and the two doors of it, say which of them is still wet and why, and ask whoever painted it what is missing.'
let work: string, folder: string, data: string, now: number, logged: string[], printed: ReturnType<typeof vi.spyOn>[], open: Own[]
/** What waits for its time: run by hand. */
let waits: Array<{ ms: number; act: () => void; isOver: boolean }>

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'listen-whose-'))
  folder = join(work, 'chief')
  data = join(work, 'data')
  mkdirSync(folder)
  mkdirSync(join(data, 'agent-messages'), { recursive: true })
  now = NOW
  logged = []
  open = []
  waits = []
  held.is = () => false
  printed = (['log', 'warn', 'error'] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args) => { logged.push(args.join(' ')) }))
})
afterEach(async () => {
  held.is = () => false
  for (const own of open) await own.close()
  closeSqliteHandles()
  for (const one of printed) one.mockRestore()
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  // No path, no id, no name and no word of a conversation in any line, whatever went wrong.
  expect(logged.filter((line) => /shed|door|agent-[a-z]\b|talk-|computer-|listen-whose|invite-|[\\/]/.test(line.replace('[chief] ', '')))).toEqual([])
})

const parts: OwnParts = { after: (ms, act) => { const one = { ms, act, isOver: false }; waits.push(one); return () => { one.isOver = true } } }
/** Has the time come for all that waits for [ms]. */
const come = (ms: number): void => { for (const one of waits.filter((other) => other.ms === ms && !other.isOver)) { one.isOver = true; one.act() } }
const waitingFor = (ms: number): number => waits.filter((one) => one.ms === ms && !one.isOver).length

function agents(first: Conversation[]): Source & { set(all: Conversation[]): void } {
  let all = first, tell = (): void => {}
  return { list: async () => all, follow(changed) { tell = changed; return () => { tell = () => {} } }, set(next) { all = next; tell() } }
}
function start(source: Source): { own: Own; news: OwnNews[] } {
  const own = openOwn({ folder, data, machine: 'computer-1', source, stores: openStores, log: (line) => { logged.push(line) }, now: () => now, forgotten: () => undefined }, parts), news: OwnNews[] = []
  open.push(own)
  own.follow((one) => news.push(one))
  return { own, news }
}
const eventsOf = (agent = 'agent-a'): string => join(folder, 'events', 'computer-1', `${agent}.jsonl`)
const kept = (agent?: string): KeptLine[] => { try { return readFileSync(eventsOf(agent), 'utf8').split('\n').filter(Boolean).map((line) => parseLine(line)!) } catch { return [] } }
/** Who wrote each: the person, another agent, or a program. */
const whose = (agent?: string): string[] => kept(agent).map(({ from, program }) => (program ? `${from}, a program` : from))
const words = (all: ReadonlyArray<{ text: string }>): string[] => all.map(({ text }) => text)
const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 15_000, interval: 10 })
const iso = (at: number): string => new Date(at).toISOString()

let uuid = 0
const line = (type: string, message: unknown, at: number, more: Record<string, unknown> = {}): string => `${JSON.stringify({ type, uuid: `u${++uuid}`, timestamp: iso(at), ...more, ...(message ? { message } : {}) })}\n`
const typed = (text: string, at = NOW - HOUR, more?: Record<string, unknown>): string => line('user', { role: 'user', content: text }, at, more)
const says = (text: string, at = NOW - HOUR): string => line('assistant', { role: 'assistant', content: [{ type: 'text', text }] }, at)
const calls = (name: string, input: unknown, at = NOW - HOUR, id = 'c1'): string => line('assistant', { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, at)
const results = (content: string, at = NOW - HOUR, id = 'c1'): string => line('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] }, at)
const asks = (at: number, id = 'q1'): string => calls('AskUserQuestion', { questions: [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }] }, at, id)
const answers = (at: number, answer = 'Red', id = 'q1'): string => results(`User has answered your questions: "Which colour?"="${answer}". Go on.`, at, id)
const queued = (kind: string, at = NOW - HOUR): string => line('attachment', null, at, { attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'Paint the door too', origin: { kind } } })
/** What Harness's plugin puts in for the person. */
const OURS = { kind: 'plugin', name: 'harness-device', asUser: true }
const file = (name: string, ...lines: string[]): string => { const path = join(work, `${name}.jsonl`); writeFileSync(path, lines.join('')); return path }
const talk = (path: string, agent = 'agent-a', session = 'talk-1'): Conversation => ({ agent, engine: 'claude', session, path })
/** What the daemon has in a file of its own. */
const has = (name: string, value: unknown): void => writeFileSync(join(data, name), typeof value === 'string' ? value : JSON.stringify(value))

const reply = (text: string, at: number, agentId = 'agent-a', tabId = 'replied'): unknown => ({ message: { id: `m${++uuid}`, tabId, text, at, to: [{ machineId: 'computer-1', agentId, name: 'Shed' }] }, statuses: [] })
const keys = (at: number, agentId = 'agent-a'): unknown => ({ message: { id: `m${++uuid}`, tabId: 'tab-1', text: '', keys: ['Down', 'Enter'], at, to: [{ machineId: 'computer-1', agentId, name: 'Shed' }] }, statuses: [] })
const messages = (...history: unknown[]): void => has('agent-messages/state.json', { history, local: [] })
const invited = (more: Record<string, unknown> = {}): unknown => ({ id: 'invite-1', agentId: 'agent-a', permission: 'write', tab: null, ...more })
const controlled = (...spans: Array<[at: number, until: number | null]>): unknown => ({ version: 1, invitations: { 'invite-1': { spans: spans.map(([at, end]) => ({ at, until: end, end: end === null ? null : 'released' })), endedAt: null } } })

describe('1. what the engine marks itself', () => {
  it.each<[string, Record<string, unknown>]>([
    ['one it gives itself, as a loop does', { isMeta: true, promptSource: 'system' }],
    ['one of another origin', { promptSource: 'typed', origin: { kind: 'task-notification' } }],
    ['one of another plugin', { promptSource: 'system', origin: { ...OURS, name: 'other' } }],
    ['one of our plugin that is not theirs', { promptSource: 'system', origin: { ...OURS, asUser: false } }],
    ...['sdk-cli', 'sdk-ts', 'sdk-py', 'mcp'].map((entrypoint): [string, Record<string, unknown>] => [`a script's, by ${entrypoint}`, { promptSource: 'sdk', entrypoint }]),
  ])('is a program\'s: %s', async (_, marks) => {
    const { own } = start(agents([talk(file('shed', typed('Paint the shed', undefined, marks)))]))
    await own.settled()
    expect(whose()).toEqual(['other, a program'])
  })

  it.each<[string, string]>([
    ['one that was typed', typed('Paint the shed', undefined, { promptSource: 'typed', origin: { kind: 'human' }, entrypoint: 'cli' })],
    ['one typed in an app that runs it', typed('Paint the shed', undefined, { promptSource: 'sdk', entrypoint: 'claude-vscode' })],
    ['one with no mark', typed('Paint the shed')],
    ['one that says a mark in its words', typed('Why is "promptSource":"system" there, and {"origin":{"kind":"task-notification"}}?', undefined, { promptSource: 'typed' })],
    ['one that waited in the box', queued('human')],
    ['one that they gave through Harness', typed('Paint the shed', undefined, { promptSource: 'system', origin: OURS })],
  ])('is the person\'s: %s', async (_, one) => {
    const { own } = start(agents([talk(file('shed', one))]))
    await own.settled()
    expect(whose()).toEqual(['person'])
  })

  it('has one that waited, and is another\'s, not there at all', async () => {
    const { own } = start(agents([talk(file('shed', says('Looking.'), queued('task-notification')))]))
    await own.settled()
    expect(whose()).toEqual(['agent'])
  })

  describe('in Codex\'s file, at the start of a turn', () => {
    const event = (payload: object, at = NOW - HOUR): string => `${JSON.stringify({ timestamp: iso(at), type: 'event_msg', payload })}\n`
    /** A turn as Codex 0.180 writes it: `user` of one typed in its terminal, null of an editor's, `exec` of `codex exec`, a resumed one too. */
    const begins = (turn_trigger?: string | null): string => event({ type: 'task_started', turn_id: 't', ...(turn_trigger !== undefined && { turn_attribution: { turn_id: 't', turn_trigger } }) })
    const prompt = (text: string): string => event({ type: 'item_completed', turn_id: 't', item: { type: 'UserMessage', id: `u${++uuid}`, content: [{ type: 'text', text }] } })
    const answer = (text: string): string => event({ type: 'item_completed', turn_id: 't', item: { type: 'AgentMessage', id: `m${++uuid}`, content: [{ type: 'Text', text }] } })
    const ends = event({ type: 'task_complete', turn_id: 't' })
    const inCodex = (path: string): Conversation => ({ ...talk(path), engine: 'codex' })

    it('is a script\'s for its turn alone, though the person began the conversation', async () => {
      const { own } = start(agents([inCodex(file('shed',
        begins('user'), prompt('Paint the shed'), answer('It is red.'), ends,
        begins('exec'), prompt('Paint the door'), answer('It is blue.'), ends,
        begins(null), prompt('Paint the gate'), ends, begins('exec'), prompt('Paint the fence'),
        // That one was stopped, and wrote no end.
        begins('user'), prompt('Paint the wall'), ends, begins(), prompt('Paint the roof')))]))
      await own.settled()
      expect(whose()).toEqual(['person', 'agent', 'other, a program', 'agent', 'person', 'other, a program', 'person', 'person'])
    })

    it('is nobody\'s by a mark that is not known here', async () => {
      const { own } = start(agents([inCodex(file('shed', begins('made-up'), prompt('Paint the shed')))]))
      await own.settled()
      expect(whose()).toEqual(['other, a program'])
    })

    it('is a script\'s too where it is read on from within its turn', async () => {
      const path = file('shed', begins('exec'), answer('Looking.')), source = agents([inCodex(path)])
      const { own } = start(source)
      await own.settled()
      await own.close()
      appendFileSync(path, prompt('Paint the shed'))
      await start(source).own.settled()
      expect(whose()).toEqual(['agent', 'other, a program'])
    })
  })

  it('is a program\'s in OpenClaw\'s rows, whose person it names too', async () => {
    const app = new Openclaw(work), [session] = app.sessions
    now = APP_NOW
    app.open()
    try {
      app.message(session, { role: 'user', content: 'Paint the shed', provenance: { kind: 'external_user' } })
      app.message(session, { role: 'user', content: 'Look at the door', provenance: { kind: 'internal_system', sourceTool: 'cron' } })
      app.says(session, 'Looking.')
      start(agents([{ agent: 'agent-a', engine: app.engine, session, store: app.path }]))
      await until(() => expect(whose()).toEqual(['person', 'other, a program', 'agent']))
    } finally { app.close() }
  })
})

it('2. all that is typed into a harness a program owns is the program\'s, and into no other', async () => {
  has('program-harnesses.json', { v: 1, harnesses: { 'agent-a': { agentId: 'agent-a', tokenHash: 'a'.repeat(64), name: 'shed', engine: 'claude', createdAt: 1, startedAt: 1, inputs: [] } } })
  const { own } = start(agents(['agent-a', 'agent-b'].map((agent) => talk(file(agent, typed('Paint the shed'), asks(NOW - 59 * MINUTE), answers(NOW - 58 * MINUTE)), agent, `talk-${agent}`))))
  await own.settled()
  expect(whose()).toEqual(['other, a program', 'agent', 'other, a program'])
  expect(whose('agent-b')).toEqual(['person', 'agent', 'person'])
})
it('2. what was typed while a program\'s harness had the conversation is the program\'s, read by then for another', async () => {
  has('program-harnesses.json', { v: 1, harnesses: { 'agent-a': { agentId: 'agent-a' } } })
  const path = file('shed', says('Looking.', NOW - 2 * HOUR)), { own } = start(agents([talk(path)]))
  await own.settled()
  await own.close()
  appendFileSync(path, typed('Paint the shed'))
  await start(agents([talk(path, 'agent-b')])).own.settled()
  expect(whose('agent-b')).toEqual(['other, a program'])
})

describe('while a file of the daemon\'s can\'t be read', () => {
  const FILES: Array<[string, unknown, string]> = [
    ['program-harnesses.json', { v: 1, harnesses: {} }, 'the programs\' harnesses'],
    ['agent-messages/state.json', { history: [], local: [] }, 'the messages'], ['agent-messages/file-messages.json', { history: [], local: [] }, 'the messages with a file'],
    ['harness-shares.json', [invited()], 'the list of guests'], ['harness-share-control.json', { version: 1, invitations: {} }, 'the guests\' control'],
  ]
  /** What Listen said, without its follower's own lines. */
  const saidOf = (): string[] => logged.filter((one) => !one.startsWith('[watcher] '))
  const filesOf = (): string[] => (readdirSync(data, { recursive: true }) as string[]).sort()
  const broken = (name: string): { said: string; there: string[] } => {
    for (const [each, whole] of FILES) has(each, whole)
    has(name, '{"v":1,"half":{"agent-a":{"agentId":"agent-a"')
    return { said: readFileSync(join(data, name), 'utf8'), there: filesOf() }
  }

  it.each(FILES)('what is typed waits 1 s, and is not the person\'s then: %s, which stays as it is, and is told of once', async (name, whole, what) => {
    const { said, there } = broken(name), path = file('shed', says('Looking.'), typed('Paint the shed'), says('Painted.')), { own } = start(agents([talk(path)]))
    await own.settled()
    expect(whose()).toEqual(['agent'])
    now += 1_000
    come(1_000)
    expect(whose()).toEqual(['agent', 'other, a program', 'agent'])
    const isBroken = `[chief] listen: ${what} can't be read · prompts are not taken for the person's`
    expect(saidOf()).toEqual([isBroken])
    appendFileSync(path, typed('Look at the wall', NOW - HOUR + 1))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    now += 1_000
    come(1_000)
    expect(whose()).toHaveLength(4)
    expect(saidOf()).toEqual([isBroken])
    expect(filesOf()).toEqual(there)
    expect(readFileSync(join(data, name), 'utf8')).toBe(said)
    has(name, whole)
    for (const [i, text] of ['Look at the lamp', 'Look at the roof'].entries()) {
      appendFileSync(path, typed(text, NOW - HOUR + 2 + i))
      await until(() => expect(whose().slice(4)).toEqual(Array.from({ length: i + 1 }, () => 'person')))
    }
    expect(saidOf()).toEqual([isBroken, `[chief] listen: ${what} can be read again`])
  })

  it.each(FILES)('and is the person\'s where it can be by then: %s', async (name, whole) => {
    broken(name)
    const { own } = start(agents([talk(file('shed', typed('Paint the shed')))]))
    await own.settled()
    expect(whose()).toEqual([])
    has(name, whole)
    now += 1_000
    come(1_000)
    expect(whose()).toEqual(['person'])
    expect(saidOf()).toEqual([])
  })

  it('it is read anew as the wait ends, however short before that it couldn\'t be', async () => {
    messages()
    let tries = 0
    held.is = (call, name) => call === 'readFileSync' && name.endsWith('state.json') && ++tries > 0
    const path = file('shed', typed('Paint the shed', NOW - 1_000)), { own } = start(agents([talk(path)]))
    await own.settled()
    now = NOW + 900
    appendFileSync(path, typed('Paint the door', NOW + 850))
    await until(() => expect(tries).toBe(2))
    held.is = () => false
    now = NOW + 1_000
    come(1_000)
    expect(whose()).toEqual(['person', 'person'])
  })

  it('an answer is not the person\'s either, as nobody knows who pressed it', async () => {
    broken('agent-messages/state.json')
    const { own } = start(agents([talk(file('shed', asks(NOW - HOUR), answers(NOW - 59 * MINUTE)))]))
    await own.settled()
    now += 1_000
    come(1_000)
    expect(whose()).toEqual(['agent', 'other'])
  })

  it('it is read once for all that came, and all of it waits for 1 s in all', async () => {
    messages()
    let tries = 0
    held.is = (call, path) => call === 'readFileSync' && path.endsWith('state.json') && ++tries > 0
    const { own } = start(agents([talk(file('shed', ...Array.from({ length: 40 }, (_, i) => typed(`Paint door ${i}`, NOW - HOUR + i))))]))
    await own.settled()
    expect(tries).toBe(1)
    expect(kept()).toEqual([])
    now += 1_000
    come(1_000)
    expect(tries).toBe(2)
    expect(whose()).toEqual(Array.from({ length: 40 }, () => 'other, a program'))
    expect(waitingFor(1_000)).toBe(0)
  })
})

describe('3. what a schedule asks', () => {
  const SET = calls('CronCreate', { cron: '0 9 * * *', prompt: 'Look  at the\nshed' }, NOW - 50 * MINUTE)

  it('is the schedule\'s from when it was set, and other words are the person\'s', async () => {
    const path = file('shed', typed('Look at the shed', NOW - 55 * MINUTE), SET), { own } = start(agents([talk(path)]))
    await own.settled()
    appendFileSync(path, typed('Look at the shed', NOW - 40 * MINUTE) + typed('Look at the door', NOW - 30 * MINUTE))
    await until(() => expect(whose()).toEqual(['person', 'other, a program', 'person']))
  })

  it('is, also after a restart, with nothing of its words kept', async () => {
    const long = `${LONG} `.repeat(40), path = file('shed', SET, calls('CronCreate', { prompt: long }, NOW - 49 * MINUTE, 'c2'), says('Set.', NOW - 48 * MINUTE)), source = agents([talk(path)])
    const { own } = start(source)
    await own.settled()
    await own.close()
    expect(readFileSync(join(folder, 'own.json'), 'utf8')).not.toMatch(/shed|door/)
    appendFileSync(path, typed('Look at the shed', NOW - 40 * MINUTE) + typed(long, NOW - 30 * MINUTE) + typed('Look at the door', NOW - 20 * MINUTE))
    await start(source).own.settled()
    expect(whose()).toEqual(['agent', 'other, a program', 'other, a program', 'person'])
  })

  it('is on disk before any later word, and is read again where nothing was said since', async () => {
    const path = file('shed', says('Looking.', NOW - 55 * MINUTE)), source = agents([talk(path)]), { own, news } = start(source)
    await own.settled()
    appendFileSync(path, SET)
    await until(() => expect(news.some(({ hasCalled }) => hasCalled)).toBe(true))
    await own.close()
    appendFileSync(path, typed('Look at the shed', NOW - 40 * MINUTE))
    await start(source).own.settled()
    expect(whose()).toEqual(['agent', 'other, a program'])
  })

  it('is on disk before a later word is, also where the numbers were given ahead', async () => {
    const path = file('shed', says('Looking.', NOW - 55 * MINUTE)), source = agents([talk(path)]), { own } = start(source)
    await own.settled()
    appendFileSync(path, SET + results('ok', NOW - 50 * MINUTE + 1) + says('Set.', NOW - 49 * MINUTE))
    await until(() => expect(kept()).toHaveLength(2))
    await own.close()
    appendFileSync(path, typed('Look at the shed', NOW - 40 * MINUTE))
    await start(source).own.settled()
    expect(whose()).toEqual(['agent', 'agent', 'other, a program'])
  })

  it('is, where another agent has the conversation since, or its agent another conversation', async () => {
    const path = file('shed', SET, results('ok', NOW - 50 * MINUTE + 1), says('Set.', NOW - 49 * MINUTE)), source = agents([talk(path)]), { own } = start(source)
    await own.settled()
    const next = file('next', typed('Look at the shed', NOW - 40 * MINUTE))
    source.set([talk(path, 'agent-b'), talk(next, 'agent-a', 'talk-2')])
    await until(() => expect(whose()).toEqual(['agent', 'other, a program']))
    appendFileSync(path, typed('Look at the shed', NOW - 40 * MINUTE))
    await until(() => expect(whose('agent-b')).toEqual(['other, a program']))
  })

  it('is known of the last 50 an agent set, one that is set again among them', async () => {
    const all = [...Array.from({ length: 50 }, (_, i) => i), 0, 50].map((door, i) => calls('CronCreate', { prompt: `Look at door ${door}` }, NOW - 50 * MINUTE + i, `c${i}`)), path = file('shed', ...all), { own } = start(agents([talk(path)]))
    await own.settled()
    appendFileSync(path, typed('Look at door 0', NOW - 40 * MINUTE) + typed('Look at door 1', NOW - 39 * MINUTE))
    await until(() => expect(whose()).toEqual(['other, a program', 'person']))
  })

  it('is known of the last 50 an agent set', async () => {
    const all = Array.from({ length: 51 }, (_, i) => calls('CronCreate', { prompt: `Look at door ${i}` }, NOW - 50 * MINUTE + i, `c${i}`)), path = file('shed', ...all), { own } = start(agents([talk(path)]))
    await own.settled()
    appendFileSync(path, typed('Look at door 0', NOW - 40 * MINUTE) + typed('Look at door 1', NOW - 39 * MINUTE))
    await until(() => expect(whose()).toEqual(['person', 'other, a program']))
  })
})

describe('4. what `harness reply` typed', () => {
  it('is the program\'s that sent it', async () => {
    messages(reply('Paint  the shed', NOW - 61 * MINUTE))
    has('agent-messages/file-messages.json', { history: [reply('Paint the door', NOW - 61 * MINUTE)], local: [] })
    const { own } = start(agents([talk(file('shed', typed('Paint the shed'), typed('Paint the door'), typed('Paint the wall')))]))
    await own.settled()
    expect(whose()).toEqual(['other, a program', 'other, a program', 'person'])
  })

  it.each<[string, () => void]>([
    ['to another agent', () => messages(reply('Paint the shed', NOW - 61 * MINUTE, 'agent-b'))],
    ['in a tab, by an agent, whose words have its name over them', () => messages(reply('Paint the shed', NOW - 61 * MINUTE, 'agent-a', 'tab-1'))],
    ['sent only after', () => messages(reply('Paint the shed', NOW - 30 * MINUTE))],
    ['sent longer before than it could wait', () => messages(reply('Paint the shed', NOW - 8 * DAY))],
    ['in no file', () => {}],
  ])('is not one %s', async (_, put) => {
    put()
    const { own } = start(agents([talk(file('shed', typed('Paint the shed')))]))
    await own.settled()
    expect(whose()).toEqual(['person'])
  })

  it('is, where it was sent to the agent that had the conversation then', async () => {
    messages(reply('Paint the shed', NOW - 61 * MINUTE))
    const path = file('shed', says('Looking.', NOW - 2 * HOUR)), source = agents([talk(path)]), { own } = start(source)
    await own.settled()
    await own.close()
    appendFileSync(path, typed('Paint the shed'))
    await start(agents([talk(path, 'agent-b')])).own.settled()
    expect(whose('agent-b')).toEqual(['other, a program'])
  })

  it('is looked for in the file as it is then', async () => {
    messages(reply('Paint the wall', NOW - 61 * MINUTE))
    const path = file('shed', typed('Paint the shed')), { own } = start(agents([talk(path)]))
    await own.settled()
    messages(reply('Paint the shed', NOW - 41 * MINUTE))
    appendFileSync(path, typed('Paint the shed', NOW - 40 * MINUTE))
    await until(() => expect(whose()).toEqual(['person', 'other, a program']))
  })
})

describe('5. what comes again and again', () => {
  /** Three that begin alike, each written before the next comes. */
  const three = async (texts: string[], source?: Source): Promise<{ path: string; news: OwnNews[]; own: Own }> => {
    const path = file('shed', says('Looking.', NOW - 6 * HOUR)), { own, news } = start(source ?? agents([talk(path)]))
    await own.settled()
    for (const [i, text] of texts.entries()) {
      appendFileSync(path, typed(text, NOW - (5 - i * (1 + i / 2)) * HOUR))
      await until(() => expect(kept()).toHaveLength(i + 2))
    }
    return { path, news, own }
  }

  it('is a program\'s from the third on, which tells of the two before, and nothing is written twice', async () => {
    const { path, news } = await three([`${LONG} One.`, `${LONG} Two.`, `${LONG} Three.`])
    expect(whose()).toEqual(['agent', 'other, a program', 'other, a program', 'other, a program'])
    const [, one, two, last] = kept()
    // Whose they are is another now, and none of their words.
    expect(words([one, two])).toEqual([`${LONG} One.`, `${LONG} Two.`])
    expect(last.b).toEqual([one.n, two.n])
    expect(news.at(-1)).toMatchObject({ tookBack: last.b, messages: [{ n: last.n }] })
    expect(news.at(-1)!.messages[0]).not.toHaveProperty('b')
    appendFileSync(path, typed(`${LONG} Four.`, NOW - MINUTE))
    await until(() => expect(kept()).toHaveLength(5))
    // All of them are right already.
    expect(kept().at(-1)).toMatchObject({ from: 'other', program: true })
    expect(kept().at(-1)).not.toHaveProperty('b')
    expect(news.at(-1)).not.toHaveProperty('tookBack')
  })

  it('is where one that began so is a program\'s, which tells nothing of what the person wrote long before', async () => {
    const mine = `${LONG} ${'And mind the roof, the gutter and the lamp over it. '.repeat(30)}`, path = file('shed', typed(mine, NOW - 20 * DAY))
    now = NOW - 20 * DAY + MINUTE
    const { own, news } = start(agents([talk(path)]))
    await own.settled()
    now = NOW
    appendFileSync(path, calls('CronCreate', { prompt: `${LONG} Daily.` }, NOW - 4 * HOUR) + typed(`${LONG} Daily.`, NOW - 3 * HOUR))
    await until(() => expect(whose()).toEqual(['person', 'other, a program']))
    appendFileSync(path, typed(`${LONG} By hand.`, NOW - HOUR))
    await until(() => expect(whose()).toEqual(['person', 'other, a program', 'other, a program']))
    expect(kept()[0].text).toBe(mine.trim())
    expect(kept().some(({ b }) => b)).toBe(false)
    expect(news.some(({ tookBack }) => tookBack)).toBe(false)
  })

  it.each<[string, string, number[], number[]]>([
    ['the three of one day', LONG, [20 * 24, 5, 3, 1], [1, 2]],
    ['the ones by the clock', 'Hourly: look at the shed and say which door is wet', [10, 4, 3, 2, 1], [1, 2, 3]],
  ])('tells of those alone that make it a program\'s: %s', async (_, text, hours, told) => {
    const path = file('shed', ''), { own } = start(agents([talk(path)]))
    await own.settled()
    for (const [i, ago] of hours.entries()) {
      now = NOW - ago * HOUR + MINUTE
      appendFileSync(path, typed(text, NOW - ago * HOUR))
      await until(() => expect(kept()).toHaveLength(i + 1))
    }
    expect(whose()).toEqual(['person', ...hours.slice(1).map(() => 'other, a program')])
    expect(kept().at(-1)!.b).toEqual(told.map((i) => kept()[i].n))
  })

  it('is where another agent had the conversation, in whose file a line of its own tells of the ones there', async () => {
    const path = file('shed', typed(`${LONG} 1.`, NOW - 5 * HOUR), typed(`${LONG} 2.`, NOW - 3 * HOUR)), source = agents([talk(path)]), { own, news } = start(source)
    await own.settled()
    expect(whose()).toEqual(['person', 'person'])
    const both = kept().map(({ n }) => n)
    source.set([talk(path, 'agent-b')])
    await own.settled()
    appendFileSync(path, typed(`${LONG} 3.`, NOW - HOUR))
    await until(() => expect(whose('agent-b')).toEqual(['other, a program']))
    expect(kept('agent-b')[0]).not.toHaveProperty('b')
    expect(whose()).toEqual(['other, a program', 'other, a program', 'other, a program'])
    expect(kept().at(-1)).toMatchObject({ text: '[a program wrote what is told of here]', b: both })
    expect(news.filter(({ tookBack }) => tookBack)).toMatchObject([{ agent: 'agent-a', tookBack: both, messages: [{ n: kept().at(-1)!.n }] }])
    appendFileSync(path, typed(`${LONG} 4.`, NOW - MINUTE))
    await until(() => expect(whose('agent-b')).toEqual(['other, a program', 'other, a program']))
    expect(kept()).toHaveLength(3)
  })

  it('is told of in that file also while words of its own agent can\'t be written there, and none of them is lost', async () => {
    const path = file('shed', typed(`${LONG} 1.`, NOW - 5 * HOUR), typed(`${LONG} 2.`, NOW - 3 * HOUR)), next = file('next', says('one', NOW - 2 * HOUR)), source = agents([talk(path)]), { own } = start(source)
    await own.settled()
    source.set([talk(path, 'agent-b'), talk(next, 'agent-a', 'talk-2')])
    await until(() => expect(words(kept())).toContain('one'))
    held.is = (call, name) => call === 'appendFileSync' && name === eventsOf()
    appendFileSync(next, says('two', NOW - 2 * HOUR + 1) + says('three', NOW - 2 * HOUR + 2))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    appendFileSync(path, typed(`${LONG} 3.`, NOW - HOUR))
    await until(() => expect(whose('agent-b')).toEqual(['other, a program']))
    held.is = () => false
    come(1_000)
    expect(words(kept()).slice(2)).toEqual(['one', '[a program wrote what is told of here]', 'two', 'three'])
  })

  it('is told of there by lines of 20 at most', async () => {
    const begins = ['roof', 'lamp', 'wall', 'gate', 'path', 'pond', 'tree', 'barn', 'well', 'desk', 'oven'].map((thing) => `Look at the ${thing} and all that stands beside it, say which part of it is still wet and why, and ask whoever painted it.`)
    const asked = (hours: number): string => begins.map((text, i) => typed(text, NOW - hours * HOUR + i)).join('')
    const path = file('shed', asked(5), asked(3)), source = agents([talk(path)]), { own } = start(source)
    await own.settled()
    source.set([talk(path, 'agent-b')])
    await until(() => expect(own.standing('agent-a')).toBeUndefined())
    await own.settled()
    appendFileSync(path, asked(1))
    await until(() => expect(kept('agent-b')).toHaveLength(11))
    expect(new Set([...whose(), ...whose('agent-b')])).toEqual(new Set(['other, a program']))
    expect(kept().flatMap(({ b }) => (b ? [b.length] : []))).toEqual([20, 2])
  })

  it('makes nothing again of what another agent said that is forgotten while its lines can\'t be put right', async () => {
    const path = file('shed', typed(`${LONG} 1.`, NOW - 5 * HOUR), typed(`${LONG} 2.`, NOW - 3 * HOUR)), source = agents([talk(path)]), { own } = start(source)
    await own.settled()
    source.set([talk(path, 'agent-b')])
    await own.settled()
    noneWhole()
    appendFileSync(path, typed(`${LONG} 3.`, NOW - HOUR))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    own.forget('agent-a')
    held.is = () => false
    come(1_000)
    expect(whose('agent-b')).toEqual(['other, a program'])
    expect(existsSync(eventsOf())).toBe(false)
  })

  it('is known by how it begins, however long it is and little of it is kept', async () => {
    const long = `${LONG} `.repeat(40)
    await three([`${long}One.`, `${long}Two.`, `${long}Three.`])
    expect(long.length).toBeGreaterThan(5_000)
    expect(whose()).toEqual(['agent', 'other, a program', 'other, a program', 'other, a program'])
    expect(kept().map(({ text, cut }) => [text.length <= 202, cut === true]).slice(1)).toEqual([[false, false], [false, false], [true, true]])
  })

  it('is a program\'s where all three come at once', async () => {
    const { own } = start(agents([talk(file('shed', ...[5, 3, 1].map((hours) => typed(LONG, NOW - hours * HOUR))))]))
    await own.settled()
    expect(whose()).toEqual(['other, a program', 'other, a program', 'other, a program'])
  })

  it.each<[string, string[]]>([
    ['the same words typed twice', [LONG, LONG]],
    ['short words, as often as they are typed', ['Go on, please', 'Go on, please', 'Go on, please']],
    ['what Chief gave for them', Array.from({ length: 3 }, () => `${LONG}\n\nThis is for you, Docs. I said it aloud to Chief.`)],
  ])('is the person\'s: %s', async (_, texts) => {
    await three(texts)
    expect(whose()).toEqual(['agent', ...texts.map(() => 'person')])
  })

  /** Words can be added to a file, and no file can be written whole. */
  const noneWhole = (): void => { held.is = (call, path) => call === 'openSync' && path.startsWith(join(folder, 'events')) && path.endsWith('.tmp') }

  it('has none lost of what is written in two goes, where the next can\'t be begun at first', async () => {
    const path = file('shed', says('one', NOW - 5 * HOUR)), other = file('door', says('one', NOW - 5 * HOUR)), { own, news } = start(agents([talk(path), talk(other, 'agent-b', 'talk-2')]))
    await own.settled()
    const add = Kept.prototype.add, broken = vi.spyOn(Kept.prototype, 'add').mockImplementationOnce(function (this: Kept, machine, agent, lines, least) {
      add.call(this, machine, agent, lines.slice(0, 1), least)
      throw Object.assign(new Error('held'), { code: 'ENOSPC' })
    })
    appendFileSync(path, says('two', NOW - 4 * HOUR) + says('three', NOW - 3 * HOUR))
    await until(() => expect(words(kept())).toEqual(['one', 'two']))
    broken.mockRestore()
    // Its numbers must be on disk before the next word is, and can't be.
    held.is = (call, name) => call === 'openSync' && name.startsWith(join(folder, 'own.json')) && name.endsWith('.tmp')
    appendFileSync(other, calls('CronCreate', { prompt: 'Look at the shed' }, NOW - 2 * HOUR))
    await until(() => expect(waitingFor(1_000)).toBe(2))
    come(1_000)
    held.is = () => false
    come(2_000)
    expect(words(kept())).toEqual(['one', 'two', 'three'])
    expect(words(news.filter(({ agent }) => agent === 'agent-a').flatMap((one) => one.messages))).toEqual(['one', 'two', 'three'])
  })

  it('is written with the ones before put right, or not yet, and each is told once', async () => {
    const path = file('shed', typed(`${LONG} 1.`, NOW - 5 * HOUR), typed(`${LONG} 2.`, NOW - 3 * HOUR)), { own, news } = start(agents([talk(path)]))
    await own.settled()
    noneWhole()
    appendFileSync(path, typed(`${LONG} 3.`, NOW - HOUR) + says('Wet.', NOW - HOUR + 1))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    expect(whose()).toEqual(['person', 'person'])
    held.is = () => false
    come(1_000)
    expect(whose()).toEqual(['other, a program', 'other, a program', 'other, a program', 'agent'])
    expect(news.flatMap((one) => one.messages).map(({ n }) => n)).toEqual(kept().map(({ n }) => n))
    expect(news.flatMap(({ tookBack }) => tookBack ?? [])).toEqual(kept()[2].b)
  })

  it('is, with the ones before, after an end at any moment of that, whatever was said with it', async () => {
    const path = file('shed', typed(`${LONG} 1.`, NOW - 5 * HOUR), typed(`${LONG} 2.`, NOW - 3 * HOUR)), source = agents([talk(path)]), { own } = start(source)
    await own.settled()
    noneWhole()
    appendFileSync(path, typed(`${LONG} 3.`, NOW - HOUR) + says('Wet.', NOW - HOUR + 1))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    await own.close()
    held.is = () => false
    await start(source).own.settled()
    expect(whose()).toEqual(['other, a program', 'other, a program', 'other, a program', 'agent'])
  })
})

describe('6. what a guest may have typed', () => {
  const shed = (): string => file('shed', typed('Paint the shed', NOW - 60 * MINUTE), typed('Paint the door', NOW - 30 * MINUTE), asks(NOW - 29 * MINUTE), answers(NOW - 28 * MINUTE))
  const read = async (): Promise<string[]> => { const { own } = start(agents([talk(shed())])); await own.settled(); return whose() }

  it('is the guest\'s while they had control, and some seconds around it', async () => {
    has('harness-shares.json', [invited()])
    has('harness-share-control.json', controlled([NOW - 28 * MINUTE + 1_500, null], [NOW - 40 * MINUTE, NOW - 30 * MINUTE - 1_500]))
    expect(await read()).toEqual(['person', 'other, a program', 'agent', 'other, a program'])
  })

  it.each<[string, unknown]>([
    ['from when', { spans: [{ until: NOW - 50 * MINUTE, end: 'released' }] }], ['when at all', { spans: 7 }], ['anything', null],
  ])('is, where it isn\'t written %s they had it', async (_, entry) => {
    has('harness-shares.json', [invited()])
    has('harness-share-control.json', { version: 1, invitations: { 'invite-1': entry } })
    expect(await read()).toEqual([])
    now += 1_000
    come(1_000)
    expect(whose()).toEqual(['other, a program', 'other, a program', 'agent', 'other, a program'])
  })
  it('is, whatever became of the invitation since: a tab\'s, or one to look only', async () => {
    has('harness-shares.json', [invited({ tab: 'tab-1', permission: 'read' })])
    has('harness-share-control.json', controlled([NOW - 61 * MINUTE, NOW - 59 * MINUTE]))
    expect(await read()).toEqual(['other, a program', 'person', 'agent', 'person'])
  })
  it('is, of a line that tells no time', async () => {
    has('harness-shares.json', [invited()])
    has('harness-share-control.json', controlled([NOW - 9 * HOUR, NOW - 8 * HOUR]))
    const path = file('shed', step('Paint the shed', 'user')), { own } = start(agents([{ ...talk(path), engine: 'cursor' }]))
    await own.settled()
    expect(whose()).toEqual(['other, a program'])
  })

  it.each<[string, () => void]>([
    ['nobody was invited', () => {}],
    ['nobody ever had control', () => has('harness-shares.json', [invited()])],
    ['a guest had it at another time', () => { has('harness-shares.json', [invited()]); has('harness-share-control.json', controlled([NOW - 9 * HOUR, NOW - 8 * HOUR])) }],
    ['a guest had it of another agent', () => { has('harness-shares.json', [invited({ agentId: 'agent-b' })]); has('harness-share-control.json', controlled([NOW - 9 * HOUR, null])) }],
  ])('is the person\'s where %s', async (_, put) => {
    put()
    expect(await read()).toEqual(['person', 'person', 'agent', 'person'])
  })
})

describe('7. an answer another agent pressed', () => {
  /** A question that stands, asked 5 s ago. */
  const asked = async (): Promise<{ path: string; source: ReturnType<typeof agents>; own: Own; news: OwnNews[] }> => {
    const path = file('shed', asks(NOW - 5_000)), source = agents([talk(path)]), { own, news } = start(source)
    await own.settled()
    expect(whose()).toEqual(['agent'])
    return { path, source, own, news }
  }

  it('is that agent\'s, and no program\'s, at once where the keys are written down already', async () => {
    const { path } = await asked()
    messages(keys(NOW - 1_000))
    appendFileSync(path, answers(NOW - 500) + says('Red it is.', NOW - 400))
    await until(() => expect(whose()).toEqual(['agent', 'other', 'agent']))
    expect(kept()[1].text).toBe('Red')
    expect(waitingFor(1_000)).toBe(0)
  })

  it('is waited for 1 s, with all that is said after it, and what was said before is written at once', async () => {
    const { path, own } = await asked()
    appendFileSync(path, says('While you think.', NOW - 600) + answers(NOW - 500) + says('Red it is.', NOW - 400))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    expect(words(kept()).slice(1)).toEqual(['While you think.'])
    expect(own.standing('agent-a')?.asked).toBeDefined()
    messages(keys(NOW - 1_000))
    come(1_000)
    expect(whose()).toEqual(['agent', 'agent', 'other', 'agent'])
    expect(own.standing('agent-a')).toBeUndefined()
  })

  it('waits no longer once its keys are found, and what its agent stands at is told with it', async () => {
    const { path, own, news } = await asked()
    appendFileSync(path, answers(NOW - 500))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    messages(keys(NOW - 1_000))
    appendFileSync(path, says('Red it is.', NOW - 400))
    await until(() => expect(whose()).toEqual(['agent', 'other', 'agent']))
    expect(waitingFor(1_000)).toBe(0)
    expect(own.standing('agent-a')).toBeUndefined()
    expect(news.at(-1)).not.toHaveProperty('standing')
  })

  it('is put right 10 s after, by a line that says so', async () => {
    const { path, news } = await asked()
    appendFileSync(path, answers(NOW - 500) + says('Red it is.', NOW - 400))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    come(1_000)
    expect(whose()).toEqual(['agent', 'person', 'agent'])
    messages(keys(NOW - 1_000))
    come(10_000)
    expect(whose()).toEqual(['agent', 'other', 'agent', 'other, a program'])
    const [, answer, , last] = kept()
    expect(last).toMatchObject({ text: '[another agent pressed that answer]', b: [answer.n] })
    expect(answer.text).toBe('Red')
    expect(news.at(-1)).toMatchObject({ tookBack: [answer.n], messages: [{ n: last.n }] })
  })

  it('is the person\'s where no keys were pressed, or only long before the question, or into another agent', async () => {
    messages(keys(NOW - HOUR), keys(NOW - 1_000, 'agent-b'))
    const { path } = await asked()
    appendFileSync(path, answers(NOW - 500))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    come(1_000)
    come(10_000)
    expect(whose()).toEqual(['agent', 'person'])
  })

  it('is the person\'s where the keys were for the next question, seen at once or later', async () => {
    const { path } = await asked(), next = asks(NOW + 2_000, 'q2') + answers(NOW + 6_500, 'Blue', 'q2')
    appendFileSync(path, answers(NOW - 500))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    come(1_000)
    now = NOW + 8_000
    messages(keys(NOW + 6_000))
    appendFileSync(path, next)
    await until(() => expect(whose()).toEqual(['agent', 'person', 'agent', 'other']))
    come(10_000)
    expect(whose()).toEqual(['agent', 'person', 'agent', 'other'])
    const all = file('all', asks(NOW - 5_000), answers(NOW - 500), next)
    await start(agents([talk(all, 'agent-a', 'talk-2')])).own.settled()
    expect(whose()).toEqual(['agent', 'person', 'agent', 'other'])
  })

  it('is the person\'s where the keys were for the question before', async () => {
    const { path } = await asked()
    messages(keys(NOW - 1_000))
    now = NOW + 2 * MINUTE
    appendFileSync(path, answers(NOW - 500) + asks(NOW + MINUTE, 'q2') + answers(NOW + MINUTE + 5_000, 'Blue', 'q2'))
    await until(() => expect(whose()).toEqual(['agent', 'other', 'agent', 'person']))
  })

  it('is written once where its file is another while it waits, and is put right after', async () => {
    const { path, news } = await asked(), before = readFileSync(path, 'utf8'), answer = answers(NOW - 500)
    appendFileSync(path, answer)
    await until(() => expect(waitingFor(1_000)).toBe(1))
    news.length = 0
    writeFileSync(join(work, 'new'), before + answer + calls('Bash', { command: 'ls' }, NOW - 450) + says('Red it is.', NOW - 400))
    renameSync(join(work, 'new'), path)
    // It was read, whether its words are written or wait.
    await until(() => expect(news.some(({ hasCalled }) => hasCalled)).toBe(true))
    come(1_000)
    come(1_000)
    expect(whose()).toEqual(['agent', 'person', 'agent'])
    messages(keys(NOW - 1_000))
    come(10_000)
    expect(whose()).toEqual(['agent', 'other', 'agent', 'other, a program'])
  })

  it('is looked at once more after an end within those 10 s, and tells nobody when its question was asked', async () => {
    const { path, source, own, news } = await asked()
    appendFileSync(path, answers(NOW - 500) + says('Red it is.', NOW - 400))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    come(1_000)
    expect(kept()[1]).toMatchObject({ from: 'person', q: NOW - 5_000 })
    expect(news.flatMap((one) => one.messages).some((one) => 'q' in one)).toBe(false)
    await own.close()
    expect(waitingFor(10_000)).toBe(0)
    messages(keys(NOW - 1_000))
    now = NOW + MINUTE
    const next = start(source)
    await next.own.settled()
    come(10_000)
    expect(whose()).toEqual(['agent', 'other', 'agent', 'other, a program'])
    await next.own.close()
    await start(source).own.settled()
    // It is known by now.
    expect(waitingFor(10_000)).toBe(0)
  })

  it('is put right after such an end also where that can\'t be written at first, and what is said meanwhile comes once', async () => {
    const { path, source, own } = await asked()
    appendFileSync(path, answers(NOW - 500))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    come(1_000)
    await own.close()
    messages(keys(NOW - 1_000))
    now = NOW + MINUTE
    held.is = (call, name) => call === 'openSync' && name.startsWith(join(folder, 'events')) && name.endsWith('.tmp')
    const following = vi.spyOn(Files.prototype, 'follow'), next = start(source)
    await next.own.settled()
    appendFileSync(path, says('Red it is.', NOW + 1_000))
    expect(whose()).toEqual(['agent', 'person'])
    held.is = () => false
    come(1_000)
    await until(() => expect(whose()).toEqual(['agent', 'other', 'other, a program', 'agent']))
    appendFileSync(path, says('And dry.', NOW + 2_000))
    await until(() => expect(words(kept())).toContain('And dry.'))
    expect(kept()).toHaveLength(5)
    // Its file is followed once, by the one that reads it.
    expect(following).toHaveBeenCalledTimes(1)
    following.mockRestore()
  })

  it('is waited for by whoever is told how its agent stands', async () => {
    const { path, own } = await asked()
    appendFileSync(path, answers(NOW - 500))
    let isRead = false
    const read = own.stands('agent-a', 'work').then(() => { isRead = true })
    await until(() => expect(waitingFor(1_000)).toBe(1))
    expect(isRead).toBe(false)
    // Nor does what it asks on its screen by then come before the answer.
    expect(own.add('agent-a', [{ at: new Date(NOW).toISOString(), from: 'agent', text: 'And which wall?' }])).toBe(false)
    come(1_000)
    await read
    expect(whose()).toEqual(['agent', 'person'])
  })

  it('is looked at once, whatever its agent does meanwhile, and told of by one line', async () => {
    const { path, source } = await asked(), next = file('next', says('one', NOW - 300))
    appendFileSync(path, answers(NOW - 500))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    come(1_000)
    source.set([talk(next, 'agent-a', 'talk-2')])
    await until(() => expect(words(kept())).toContain('one'))
    expect(waitingFor(10_000)).toBe(1)
    messages(keys(NOW - 1_000))
    come(10_000)
    expect(whose()).toEqual(['agent', 'other', 'agent', 'other, a program'])
  })

  it('is told of by one line also where that is still to be written as another agent begins', async () => {
    const { path, source } = await asked()
    appendFileSync(path, answers(NOW - 500))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    come(1_000)
    messages(keys(NOW - 1_000))
    held.is = (call, name) => call === 'openSync' && name.startsWith(join(folder, 'events')) && name.endsWith('.tmp')
    come(10_000)
    expect(waitingFor(10_000)).toBe(0)
    source.set([talk(path, 'agent-b')])
    await until(() => expect(waitingFor(10_000)).toBe(1))
    held.is = () => false
    come(1_000)
    come(10_000)
    expect(whose()).toEqual(['agent', 'other', 'other, a program'])
  })

  it('is looked at later where its own file can\'t be read then', async () => {
    const { path } = await asked()
    appendFileSync(path, answers(NOW - 500))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    come(1_000)
    messages(keys(NOW - 1_000))
    held.is = (call, name) => call === 'openSync' && name === eventsOf()
    come(10_000)
    held.is = () => false
    expect(whose()).toEqual(['agent', 'person'])
    come(10_000)
    expect(whose()).toEqual(['agent', 'other', 'other, a program'])
  })

  it('is, where its keys went to the agent that has the conversation by then', async () => {
    const { path, source, own } = await asked()
    appendFileSync(path, answers(NOW - 500))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    come(1_000)
    source.set([talk(path, 'agent-b')])
    await own.settled()
    messages(keys(NOW - 1_000, 'agent-b'))
    come(10_000)
    expect(whose()).toEqual(['agent', 'other', 'other, a program'])
  })

  it('is looked at after an end though another agent has its conversation then', async () => {
    const { path, own } = await asked()
    appendFileSync(path, answers(NOW - 500))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    come(1_000)
    await own.close()
    messages(keys(NOW - 1_000))
    now = NOW + MINUTE
    await start(agents([talk(path, 'agent-b')])).own.settled()
    come(10_000)
    expect(whose()).toEqual(['agent', 'other', 'other, a program'])
  })

  it('is looked at only once its keys are written down, also after an end just before', async () => {
    const { path, source, own } = await asked()
    appendFileSync(path, answers(NOW - 500))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    come(1_000)
    await own.close()
    await start(source).own.settled()
    messages(keys(NOW - 1_000))
    come(10_000)
    expect(whose()).toEqual(['agent', 'other', 'other, a program'])
  })

  it('is looked at no more after the end, also where it was written only then', async () => {
    const { path, own } = await asked()
    appendFileSync(path, answers(NOW - 500))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    held.is = (call, name) => call === 'appendFileSync' && name === eventsOf()
    come(1_000)
    expect(whose()).toEqual(['agent'])
    held.is = () => false
    await own.close()
    expect(whose()).toEqual(['agent', 'person'])
    expect(waitingFor(10_000)).toBe(0)
  })

  it('is put right only after what could not be written yet, and none of that is lost', async () => {
    const { path } = await asked()
    appendFileSync(path, answers(NOW - 500))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    come(1_000)
    held.is = (call, name) => call === 'appendFileSync' && name === eventsOf()
    appendFileSync(path, says('Red it is.', NOW - 400))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    messages(keys(NOW - 1_000))
    come(10_000)
    expect(whose()).toEqual(['agent', 'person'])
    held.is = () => false
    come(1_000)
    expect(whose()).toEqual(['agent', 'person', 'agent'])
    come(10_000)
    expect(whose()).toEqual(['agent', 'other', 'agent', 'other, a program'])
  })

  it('is looked for later still where the keys can\'t be read then', async () => {
    const { path } = await asked()
    appendFileSync(path, answers(NOW - 500))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    come(1_000)
    has('agent-messages/state.json', '{"history":[')
    come(10_000)
    expect(whose()).toEqual(['agent', 'person'])
    messages(keys(NOW - 1_000))
    come(10_000)
    expect(whose()).toEqual(['agent', 'other', 'other, a program'])
  })

  it('is no longer waited for once its agent\'s words are forgotten', async () => {
    const { path, own } = await asked()
    appendFileSync(path, answers(NOW - 500))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    own.forget('agent-a')
    expect(waitingFor(1_000)).toBe(0)
    expect(kept()).toEqual([])
    expect(own.standing('agent-a')?.asked).toBeUndefined()
  })

  it('is known by when its question was asked, also with a restart between and other words after it', async () => {
    const { path, source, own } = await asked()
    await own.close()
    messages(keys(NOW - 4_000))
    now = NOW + MINUTE
    appendFileSync(path, says('While you think.', NOW + 30_000) + answers(NOW + 5_000))
    await start(source).own.settled()
    expect(whose()).toEqual(['agent', 'agent', 'other'])
  })

  it('holds nobody up: neither the other agents nor the end, after which it is read again', async () => {
    const { path, source, own } = await asked(), other = file('door', says('one'))
    source.set([talk(path), talk(other, 'agent-b', 'talk-2')])
    await own.settled()
    appendFileSync(path, answers(NOW - 500) + says('Red it is.', NOW - 400))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    appendFileSync(other, says('two'))
    await until(() => expect(words(kept('agent-b'))).toEqual(['one', 'two']))
    await own.close()
    expect(waitingFor(1_000)).toBe(0)
    messages(keys(NOW - 1_000))
    now = NOW + MINUTE
    await start(source).own.settled()
    expect(whose()).toEqual(['agent', 'other', 'agent'])
    expect(words(kept())).toHaveLength(3)
  })

  it('is written when its agent goes, and is not once that is forgotten', async () => {
    const { path, source, own } = await asked()
    appendFileSync(path, answers(NOW - 500))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    source.set([])
    await until(() => expect(whose()).toEqual(['agent', 'person']))
    messages(keys(NOW - 1_000))
    own.forget('agent-a')
    expect(waitingFor(10_000)).toBe(0)
    come(10_000)
    expect(kept()).toEqual([])
  })
})

/** A step of Cursor's, whose lines tell no time. */
function step(text: string, role: 'user' | 'assistant' = 'assistant'): string {
  return `${JSON.stringify({ role, message: { content: [{ type: 'text', text: role === 'user' ? `<timestamp>now</timestamp>\n<user_query>\n${text}\n</user_query>` : text }] } })}\n`
}

describe('8. a call that was stopped', () => {
  const STOPPED = 'The user doesn\'t want to take this action right now. STOP what you are doing and wait for the user to tell you how to proceed.'
  const stopped = (at: number): string => line('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: STOPPED, is_error: true }] }, at)
  const esc = (at: number, agentId = 'agent-a'): unknown => ({ message: { id: `m${++uuid}`, tabId: 'tab-1', text: '', keys: ['Esc'], at, to: [{ machineId: 'computer-1', agentId, name: 'Shed' }] }, statuses: [] })
  /** As accounts/store.ts has a switch that goes on. */
  const switching = (more: Record<string, unknown> = {}): void => has('accounts-state.json', { switches: [{ agentId: 'agent-a', engine: 'claude', stop: null, from: 'a1', to: 'a2', by: 'agent', named: true, self: false, mayEnd: 0, step: 'waiting', said: false, creationId: 'c', inputId: 'i', at: NOW - 60_000, now: true, interrupted: true, ...more }] })
  /** One at work on a command for ten minutes, which is then stopped. */
  const work = async (): Promise<void> => {
    const path = file('shed', typed('Paint the shed', NOW - 11 * MINUTE), says('On it.', NOW - 10 * MINUTE), calls('Bash', { command: 'paint' }, NOW - 10 * MINUTE)), { own } = start(agents([talk(path)]))
    await own.settled()
    appendFileSync(path, stopped(NOW - 500))
    await until(() => expect(kept().length + waitingFor(1_000)).toBeGreaterThan(2))
    come(1_000)
    come(10_000)
  }

  it('is another agent\'s doing where its Esc did it', async () => {
    messages(esc(NOW - 1_000))
    await work()
    expect(whose()).toEqual(['person', 'agent', 'other'])
  })
  it('is a program\'s where the switch of its account did', async () => {
    switching()
    await work()
    expect(whose()).toEqual(['person', 'agent', 'other, a program'])
  })
  it.each([
    ['nothing else did', () => {}],
    ['another agent stopped another', () => messages(esc(NOW - 1_000, 'agent-b'))],
    ['its switch only waits', () => switching({ interrupted: undefined })],
    ['another\'s was stopped for its switch', () => switching({ agentId: 'agent-b' })],
    ['what the switches have can\'t be read', () => has('accounts-state.json', '{"swit')],
  ])('is the person\'s where %s', async (_, set) => {
    set()
    await work()
    expect(whose()).toEqual(['person', 'agent', 'person'])
    expect(kept().at(-1)!.text).toBe('[stopped it]')
  })
})

describe('how much is kept of what is not the person\'s', () => {
  const HEADER = '[m1234567 from Docs · Claude Code · Desk]', LETTER = `${LONG}\n`.repeat(40).trim(), NOTICE = `Context handoff: you are taking over this project from Docs.\n${LETTER}`

  it('is of another agent\'s its sender and how it begins, and of a program\'s one line', async () => {
    const { own } = start(agents([talk(file('shed', typed(`${HEADER}\n${LETTER}`), typed(NOTICE), typed(`${HEADER}\nIt is dry.`), typed(LETTER)))]))
    await own.settled()
    const [letter, notice, short, theirs] = kept()
    expect(letter.text.startsWith(`${HEADER}\n${LONG}\n`)).toBe(true)
    expect(letter).toMatchObject({ from: 'other', cut: true })
    expect(letter.text.length).toBeLessThanOrEqual(HEADER.length + 1 + 502)
    // Whole words of it, and that there is more.
    expect(`${HEADER}\n${LETTER}`.startsWith(letter.text.slice(0, -2))).toBe(true)
    expect(letter.text).toMatch(/\w …$/)
    expect(notice).toMatchObject({ from: 'other', program: true, cut: true })
    expect(notice.text).toMatch(/^Context handoff: you are taking over this project from Docs\. Look at the shed[^\n]{80,140} …$/)
    expect(short.text).toBe(`${HEADER}\nIt is dry.`)
    expect(short.cut).toBeUndefined()
    expect(theirs).toMatchObject({ from: 'person', text: LETTER })
  })

  it('has the sender and the words of a message that came with the note on its tab', async () => {
    const note = `[Harness] Agent Messages are on in your account. Teammates in "Garden":\n${'  Docs  Claude Code · Desk\n'.repeat(40)}`
    const { own } = start(agents([talk(file('shed', typed(`${note}\n${HEADER}\nIt is dry.`)))]))
    await own.settled()
    expect(kept()[0]).toMatchObject({ from: 'other', text: `${HEADER}\nIt is dry.`, cut: true })
  })

  it('has none of it written twice where its file is another, or it is copied into another', async () => {
    const all = [typed(`${HEADER}\n${LETTER}`, NOW - 50 * MINUTE), typed(NOTICE, NOW - 40 * MINUTE), ...[30, 20, 10].map((minutes) => typed(LETTER, NOW - minutes * MINUTE))]
    const path = file('shed', ...all), source = agents([talk(path)]), first = start(source)
    await first.own.settled()
    expect(whose()).toEqual(['other', 'other, a program', 'other, a program', 'other, a program', 'other, a program'])
    writeFileSync(join(work, 'new'), [...all, says('Dry.', NOW - MINUTE)].join(''))
    renameSync(join(work, 'new'), path)
    await until(() => expect(words(kept()).at(-1)).toBe('Dry.'))
    expect(kept()).toHaveLength(6)
    await first.own.close()
    const copy = file('copy', ...all, says('Dry.', NOW - MINUTE), says('And on.', NOW - 1_000))
    await start(agents([talk(copy, 'agent-a', 'talk-2')])).own.settled()
    expect(words(kept()).slice(-2)).toEqual(['Dry.', 'And on.'])
    expect(kept()).toHaveLength(7)
  })

  it('has none of it written twice in Cursor\'s, whose file is another while a prompt waits', async () => {
    const path = file('shed', step('Paint the shed', 'user')), { own } = start(agents([{ ...talk(path), engine: 'cursor' }]))
    await own.settled()
    has('agent-messages/state.json', '{"history":[')
    appendFileSync(path, step('Look at the door', 'user'))
    await until(() => expect(waitingFor(1_000)).toBe(1))
    writeFileSync(join(work, 'new'), [step('Paint the shed', 'user'), step('Look at the door', 'user'), step('Dry.')].join(''))
    renameSync(join(work, 'new'), path)
    await until(() => { come(1_000); expect(words(kept())).toContain('Dry.') })
    expect(words(kept())).toEqual(['Paint the shed', 'Look at the door', 'Dry.'])
  })

  it('has none of it written twice in Cursor\'s, where an early line is another', async () => {
    const path = file('shed', step('Paint the shed', 'user')), cursor: Conversation = { ...talk(path), engine: 'cursor' }, { own } = start(agents([cursor]))
    await own.settled()
    const all = [`${HEADER}\n${LETTER}`, NOTICE].map((text) => step(text, 'user'))
    appendFileSync(path, all.join(''))
    await until(() => expect(whose()).toEqual(['person', 'other', 'other, a program']))
    writeFileSync(join(work, 'new'), [step('Paint the shed', 'user'), step('Looking.'), ...all, step('Dry.')].join(''))
    renameSync(join(work, 'new'), path)
    await until(() => expect(words(kept()).at(-1)).toBe('Dry.'))
    expect(whose().filter((one) => one !== 'agent')).toEqual(['person', 'other', 'other, a program'])
  })
})

describe('of a store', () => {
  let app: Opencode, session: string
  beforeEach(() => { now = APP_NOW; app = new Opencode(work); app.open(); [session] = app.sessions })
  afterEach(() => { app.close() })
  const source = (): Source => agents([{ agent: 'agent-a', engine: app.engine, session, store: app.path }])

  it('3. what a schedule asks is the schedule\'s, also after a restart', async () => {
    const first = start(source()), when = APP_NOW - 30 * MINUTE, input = { prompt: 'Look at the shed' }, message = app.message(session, 'assistant', when)
    app.part(message, session, when, { type: 'tool', tool: 'schedule_create', callID: 'c1', state: { status: 'completed', input, output: 'ok', time: { start: when, end: when } } })
    app.over(message, session, when)
    app.says(session, 'Set.', when + 1_000)
    await until(() => expect(whose()).toEqual(['agent']))
    await first.own.close()
    app.person(session, 'Look at the shed', when + MINUTE)
    app.person(session, 'Look at the door', when + 2 * MINUTE)
    app.says(session, 'Looking.', when + 3 * MINUTE)
    start(source())
    await until(() => expect(whose()).toEqual(['agent', 'other, a program', 'person', 'agent']))
  })

  it('4. what `harness reply` typed is the program\'s', async () => {
    messages(reply('Paint the shed', APP_NOW - 31 * MINUTE))
    start(source())
    app.person(session, 'Paint the shed', APP_NOW - 30 * MINUTE)
    app.person(session, 'Paint the door', APP_NOW - 29 * MINUTE)
    app.says(session, 'Looking.', APP_NOW - 28 * MINUTE)
    await until(() => expect(whose()).toEqual(['other, a program', 'person', 'agent']))
  })

  it('5. what comes a third time is a program\'s, with the two before', async () => {
    start(source())
    for (const [i, hours] of [5, 3, 1].entries()) {
      app.person(session, `${LONG} ${i}.`, APP_NOW - hours * HOUR)
      app.says(session, 'Looking.', APP_NOW - hours * HOUR + MINUTE)
      await until(() => expect(kept()).toHaveLength((i + 1) * 2))
      if (i === 1) expect(whose()).toEqual(['person', 'agent', 'person', 'agent'])
    }
    expect(whose()).toEqual(['other, a program', 'agent', 'other, a program', 'agent', 'other, a program', 'agent'])
  })

  it('7. an answer another agent pressed is that agent\'s', async () => {
    messages(keys(APP_NOW - 29 * MINUTE))
    start(source())
    app.asks(session, 'call_1', 'Which colour?', ['Red', 'Blue'], APP_NOW - 30 * MINUTE)
    await until(() => expect(whose()).toEqual(['agent']))
    app.answers(session, 'call_1', 'Which colour?', 'Red', APP_NOW - 28 * MINUTE)
    await until(() => expect(whose()).toEqual(['agent', 'other']))
  })
})
