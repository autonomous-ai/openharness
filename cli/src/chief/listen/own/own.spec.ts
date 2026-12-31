import { appendFileSync, chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { open as openFile, stat, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Watcher } from '../../../watcher/watcher.js'
import type { Word } from '../history.js'
import { Kept, parseLine, type KeptLine } from '../kept.js'
import { Files } from './files.js'
import { openOwn, type Added, type Conversation, type Own, type OwnNews, type OwnParts, type Source } from './own.js'
import { CUTS, cutsIn } from './testing/cuts.js'
import type { OpenStores, StoreConversation, StoreNews } from './types.js'

const NOW = Date.parse('2026-12-30T09:00:00.000Z'), SECONDS = NOW / 1000, HOUR = 3_600_000
/** `forgotten`: until when everything is, as the book has it. */
let work: string, folder: string, now: number, forgotten: string | undefined, logged: string[], printed: ReturnType<typeof vi.spyOn>[], open: Own[]

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'listen-own-'))
  folder = join(work, 'chief')
  now = NOW
  forgotten = undefined
  logged = []
  open = []
  printed = (['log', 'warn', 'error'] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args) => { logged.push(args.join(' ')) }))
})
afterEach(async () => {
  for (const own of open) await own.close()
  for (const one of printed) one.mockRestore()
  rmSync(work, { recursive: true, force: true })
  // No path, no id, no name and no word of a conversation in any line, whatever went wrong.
  expect(logged.filter((line) => /shed|door|agent-|talk-|computer-|listen-own|[\\/]/.test(line))).toEqual([])
})

/** The agents there are, told of as they change. */
function agents(first: Conversation[]): Source & { set(all: Conversation[]): void } {
  let all = first, tell = (): void => {}
  return { list: async () => all, follow(changed) { tell = changed; return () => { tell = () => {} } }, set(next) { all = next; tell() } }
}
/** Stores that are told by hand. */
function stores(): { open: OpenStores; followed: StoreConversation[]; read: string[]; left: string[]; tell(news: Omit<StoreNews, 'key'>): void } {
  const followed: StoreConversation[] = [], read: string[] = [], left: string[] = []
  let told: (news: StoreNews) => void = () => {}
  return { followed, read, left, open: (deps) => { told = deps.told; return { follow: (one) => { followed.push(one) }, caughtUp: async (key) => { read.push(key) }, leave: (key) => { left.push(key) }, close: async () => {} } }, tell: (news) => told({ key: followed.at(-1)!.key, ...news }) }
}
function start(source: Source, { into = folder, parts, by = stores().open }: { into?: string; parts?: OwnParts; by?: OpenStores } = {}): { own: Own; news: OwnNews[] } {
  mkdirSync(into, { recursive: true })
  const own = openOwn({ folder: into, data: join(work, 'data'), machine: 'computer-1', source, stores: by, log: (line) => logged.push(line), now: () => now, forgotten: () => forgotten }, parts), news: OwnNews[] = []
  open.push(own)
  own.follow((one) => news.push(one))
  return { own, news }
}
const keptIn = (into: string, agent = 'agent-a'): KeptLine[] => readFileSync(join(into, 'events', 'computer-1', `${agent}.jsonl`), 'utf8').split('\n').filter(Boolean).map((line) => parseLine(line)!)
/** Those there are; none when there is no file. */
const wordsIn = (into: string, agent?: string): string[] => { try { return words(keptIn(into, agent)) } catch { return [] } }
const saved = (): { run: string; n: number; reached: object } => JSON.parse(readFileSync(join(folder, 'own.json'), 'utf8'))
const words = (all: ReadonlyArray<{ text: string }>): string[] => all.map(({ text }) => text)
const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 15_000, interval: 20 })
const isRising = (all: ReadonlyArray<{ n: number }>): boolean => all.every(({ n }, i) => !i || n > all[i - 1].n)

let uuid = 0
const claude = (role: 'user' | 'assistant', content: unknown, at = NOW - HOUR + ++uuid * 1000): string => `${JSON.stringify({ type: role, uuid: `u${uuid}`, timestamp: new Date(at).toISOString(), message: { role, content } })}\n`
const says = (...all: string[]): string => claude('assistant', all.map((text) => ({ type: 'text', text })))
const typed = (text: string, at?: number): string => claude('user', text, at)
const asks = (id: string): string => claude('assistant', [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [{ question: `Which colour, ${id}?`, options: [{ label: 'Red' }, { label: 'Blue' }] }] } }])
const calls = (id: string): string => claude('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } }])
const answers = (id: string, answer?: string): string => claude('user', [{ type: 'tool_result', tool_use_id: id, content: answer ? `User has answered your questions: "Which colour?"="${answer}". Go on.` : 'done' }])
const file = (name: string, ...lines: string[]): string => { const path = join(work, `${name}.jsonl`); writeFileSync(path, lines.join('')); return path }
const talk = (path: string, agent = 'agent-a', session = 'talk-1'): Conversation => ({ agent, engine: 'claude', session, path })

/** A step of Cursor's, whose lines tell no time. */
const step = (text: string, role: 'user' | 'assistant' = 'assistant'): string => `${JSON.stringify({ role, message: { content: [{ type: 'text', text: role === 'user' ? `<timestamp>now</timestamp>\n<user_query>\n${text}\n</user_query>` : text }] } })}\n`
const cursor = (path: string, agent?: string, session?: string): Conversation => ({ ...talk(path, agent, session), engine: 'cursor' })

describe('what an agent says', () => {
  it('is written with its time, its number and how far it was read, and told', async () => {
    const path = file('shed', typed('Paint the shed'), says('Looking.')), { own, news } = start(agents([talk(path)]))
    await own.settled()
    const at = statSync(path).size
    appendFileSync(path, says('One wall.', 'Two walls.'))
    await until(() => expect(words(keptIn(folder))).toEqual(['Paint the shed', 'Looking.', 'One wall.', 'Two walls.']))
    const kept = keptIn(folder)
    expect(kept.map(({ n }) => n)).toEqual([1, 2, 3, 4].map((i) => SECONDS + i))
    expect(kept.map(({ from }) => from)).toEqual(['person', 'agent', 'agent', 'agent'])
    expect(kept[3]).toMatchObject({ at: (JSON.parse(readFileSync(path, 'utf8').split('\n')[2]) as { timestamp: string }).timestamp, p: { s: expect.stringMatching(/^[0-9a-f]{16}$/), w: { at }, i: 2 } })
    expect(words(news.flatMap(({ messages }) => messages))).toEqual(words(kept))
    // What is told has no place.
    expect(Object.keys(news.at(-1)!.messages[0]).sort()).toEqual(['at', 'from', 'n', 'text'])
    // Nor has a search anything to find in it but words.
    expect(readFileSync(join(folder, 'events', 'computer-1', 'agent-a.jsonl'), 'utf8')).not.toMatch(/listen-own|talk-1|claude|-\d{3}-/)
  })

  it('is known by who had its conversation before, for whoever had it last, also after a restart', async () => {
    const path = file('shed', typed('Paint the shed')), other = file('door', typed('Paint the door')), source = agents([talk(path)])
    let { own } = start(source)
    await own.settled()
    source.set([talk(path, 'agent-b'), talk(other, 'agent-a', 'talk-2')])
    await own.settled()
    source.set([talk(path, 'agent-c')])
    await own.settled()
    for (const isAgain of [false, true]) {
      if (isAgain) { await own.close(); own = start(source).own; await own.settled() }
      expect(['agent-a', 'agent-b', 'agent-c', 'agent-d'].map((agent) => own.before(agent))).toEqual([[], [], ['agent-a', 'agent-b'], []])
      expect(['talk-1', 'talk-2', 'talk-3'].map((session) => own.hadLast({ engine: 'claude', session }))).toEqual(['agent-c', 'agent-a', undefined])
    }
  })

  it('has its question told, and that a command ran', async () => {
    const path = file('shed', typed('Paint the shed')), { own, news } = start(agents([talk(path)]))
    await own.settled()
    appendFileSync(path, asks('q1'))
    await until(() => expect(own.standing('agent-a')?.asked?.words).toBe('Which colour, q1?'))
    appendFileSync(path, answers('q1', 'Red'))
    await until(() => expect(own.standing('agent-a')).toBeUndefined())
    appendFileSync(path, calls('b1'))
    await until(() => expect(news.at(-1)).toEqual({ agent: 'agent-a', messages: [], hasCalled: true, standing: { id: 'b1' } }))
    expect(news.filter(({ hasCalled }) => hasCalled)).toHaveLength(1)
    expect(words(keptIn(folder))).toEqual(['Paint the shed', 'Which colour, q1?\n- Red\n- Blue', 'Red'])
  })

  it('is read at once for whoever is told how the agent stands, also as its conversation is only begun', async () => {
    const path = file('shed', typed('Paint the shed')), { own, news } = start(agents([talk(path)]))
    const said = (): string[] => words(news.flatMap(({ messages }) => messages))
    await own.stands('agent-a', 'work')
    expect(said()).toEqual(['Paint the shed'])
    appendFileSync(path, says('Looking.') + says('Done.'))
    await own.stands('agent-a', 'rest')
    expect(said()).toEqual(['Paint the shed', 'Looking.', 'Done.'])
    // Nobody's conversation is nothing to wait for.
    await own.stands('agent-b', 'untold')
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('is there before whoever tells how the agent stands goes on, though its file is shut for a moment', async () => {
    const path = file('shed', typed('Paint the shed')), { own, news } = start(agents([talk(path)]))
    await own.stands('agent-a', 'work')
    chmodSync(path, 0o200)
    appendFileSync(path, says('Done.'))
    const open = vi.spyOn(Files.prototype as unknown as { openToRead(path: string): Promise<unknown> }, 'openToRead')
    try {
      const standing = own.stands('agent-a', 'rest').then(() => words(news.flatMap(({ messages }) => messages)))
      await until(() => expect(open.mock.settledResults.some(({ type }) => type === 'rejected')).toBe(true))
      chmodSync(path, 0o600)
      expect(await standing).toEqual(['Paint the shed', 'Done.'])
    } finally { open.mockRestore() }
  })

  it('has a line search finds an update by: that it is one stands at its end', async () => {
    const path = file('shed', claude('assistant', [{ type: 'thinking', thinking: 'The wood is here.', signature: 's' }])), { own } = start(agents([talk(path)]))
    await own.settled()
    const [line] = readFileSync(join(folder, 'events', 'computer-1', 'agent-a.jsonl'), 'utf8').split('\n')
    expect(line).toMatch(/^\{"n":\d+,"at":"[^"]+","from":"agent",.*"update":true\}$/)
  })
})

it('has no key in it', async () => {
  const key = ['sk-', 'ant-api03-', 'Zq7Lm2Xv9Rt4Bn6Wk1Pc8Yd3Hf5Gj0Sa'].join(''), path = file('shed', typed(`Paint with ${key}`)), { own, news } = start(agents([talk(path)]))
  await own.settled()
  appendFileSync(path, says(`I used ${key}.`) + claude('assistant', [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: `paint --key ${key}` } }]))
  await until(() => expect(own.standing('agent-a')).toBeDefined())
  expect(keptIn(folder)).toHaveLength(2)
  expect(readFileSync(join(folder, 'events', 'computer-1', 'agent-a.jsonl'), 'utf8') + JSON.stringify(news)).not.toContain(key)
})

describe('numbers', () => {
  it('rise over all agents here, from above every computer\'s, also with the clock set back', async () => {
    mkdirSync(folder, { recursive: true })
    new Kept(folder).append('computer-2', 'agent-z', [{ at: new Date(NOW).toISOString(), from: 'agent', text: 'x' }], SECONDS + 5_000)
    const a = file('a', says('a 1')), b = file('b', says('b 1')), source = agents([talk(a), talk(b, 'agent-b', 'talk-2')])
    for (let i = 2; i < 5; i++) {
      const { own } = start(source)
      await own.settled()
      appendFileSync(a, says(`a ${i}`))
      await until(() => expect(words(keptIn(folder)).at(-1)).toBe(`a ${i}`))
      appendFileSync(b, says(`b ${i}`))
      await until(() => expect(words(keptIn(folder, 'agent-b')).at(-1)).toBe(`b ${i}`))
      await own.close()
      now -= 24 * HOUR
    }
    const all = [...keptIn(folder), ...keptIn(folder, 'agent-b')].map(({ n }) => n).sort((x, y) => x - y)
    expect(all).toHaveLength(8)
    expect(new Set(all).size).toBe(8)
    expect(all[0]).toBeGreaterThan(SECONDS + 5_000)
    expect(isRising(keptIn(folder)) && isRising(keptIn(folder, 'agent-b'))).toBe(true)
  })

  it('are none above the one on disk, however many are given at once', async () => {
    const { own } = start(agents([talk(file('shed', ...Array.from({ length: 2_500 }, (_, i) => typed(`one ${i}`, NOW - HOUR + i))))])), given: boolean[] = []
    own.follow(({ messages }) => { if (messages.length) given.push(messages.at(-1)!.n <= saved().n) })
    await own.settled()
    expect(wordsIn(folder)).toHaveLength(2_500)
    expect(new Set(given)).toEqual(new Set([true]))
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('go on above those that can be read where the words of one agent cannot, and the log says it once', async () => {
    mkdirSync(folder, { recursive: true })
    const words = new Kept(folder), line = { at: new Date(NOW).toISOString(), from: 'agent', text: 'x' } as const
    for (const agent of ['agent-x', 'agent-y']) { words.append('computer-1', agent, [line]); chmodSync(words.path('computer-1', agent), 0) }
    words.append('computer-2', 'agent-z', [line], SECONDS + 5_000)
    const { own } = start(agents([talk(file('shed', says('one')))]))
    await own.settled()
    expect(keptIn(folder)).toMatchObject([{ n: SECONDS + 5_002, text: 'one' }])
    expect(logged.filter((one) => one.includes('words could not be read'))).toEqual(['[chief] listen: an agent\'s words could not be read · EACCES'])
  })

  it('are none of those that were forgotten', async () => {
    const path = file('shed', says('one'), says('two')), source = agents([talk(path)]), first = start(source)
    await first.own.settled()
    first.own.forget('agent-a')
    await first.own.close()
    now -= 48 * HOUR
    const { own } = start(source)
    await own.settled()
    appendFileSync(path, typed('three', NOW + 1_000))
    await until(() => expect(words(keptIn(folder))).toEqual(['three']))
    expect(keptIn(folder)[0].n).toBeGreaterThan(SECONDS + 2)
  })
})

it('has what is over 30 days old taken out, of this computer alone, and again as days go by', async () => {
  const DAY = 24 * HOUR, line = (text: string, days: number): Omit<KeptLine, 'n'> => ({ at: new Date(NOW - days * DAY).toISOString(), from: 'agent', text }), waits: Array<{ ms: number; act: () => void }> = []
  mkdirSync(folder, { recursive: true })
  for (const machine of ['computer-1', 'computer-2']) new Kept(folder).append(machine, 'agent-z', [line('old', 40), line('soon', 29), line('new', 0)])
  const path = file('shed', says('one')), { own } = start(agents([talk(path)]), { parts: { after: (ms, act) => { waits.push({ ms, act }); return () => {} } } })
  await until(() => expect(wordsIn(folder, 'agent-z')).toEqual(['soon', 'new']))
  await own.settled()
  now += 2 * DAY
  appendFileSync(path, typed('two', now))
  await until(() => expect(wordsIn(folder)).toEqual(['one', 'two']))
  waits.find(({ ms }) => ms === 6 * HOUR)!.act()
  await own.close()
  expect(wordsIn(folder, 'agent-z')).toEqual(['new'])
  expect(new Kept(folder).read('computer-2', 'agent-z').map(({ text }) => text)).toEqual(['old', 'soon', 'new'])
})

describe('the letters that name the count', () => {
  it('are on disk before its first number is given, and stay while no number can come out lower', async () => {
    const path = file('shed', says('one')), source = agents([talk(path)]), first = start(source), given: Array<{ run: string; isBelow: boolean }> = []
    first.own.follow(({ messages }) => { const { run, n } = saved(); given.push({ run, isBelow: messages.every((message) => message.n <= n) }) })
    await first.own.settled()
    const { run } = saved()
    expect(run).toMatch(/^[a-z0-9]{8,}$/)
    expect(given).toEqual([{ run, isBelow: true }])
    const { n } = keptIn(folder)[0]
    await first.own.close()
    // The words are lost (a power cut, or too old), and the clock is set back: the numbers go on all the same.
    rmSync(join(folder, 'events'), { recursive: true })
    now -= 48 * HOUR
    const { own } = start(source)
    await own.settled()
    appendFileSync(path, says('two'))
    await until(() => expect(wordsIn(folder)).toContain('two'))
    expect(saved().run).toBe(run)
    expect(Math.min(...keptIn(folder).map((one) => one.n))).toBeGreaterThan(n)
  })

  it.each([['is gone', (): void => rmSync(join(folder, 'own.json'))], ['is broken', (): void => writeFileSync(join(folder, 'own.json'), '{"run":"a')], ['has no count', (): void => writeFileSync(join(folder, 'own.json'), '{"run":"abcdefgh"}')]])('are others when what was written of it %s', async (_, harm) => {
    const path = file('shed', says('one')), source = agents([talk(path)]), first = start(source)
    await first.own.settled()
    const { run } = saved()
    await first.own.close()
    harm()
    const { own } = start(source)
    await own.settled()
    appendFileSync(path, says('two'))
    await until(() => expect(wordsIn(folder)).toEqual(['one', 'two']))
    expect(saved().run).toMatch(/^[a-z0-9]{8,}$/)
    expect(saved().run).not.toBe(run)
    expect(saved().run).not.toBe('abcdefgh')
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('are never others only because they cannot be read now', async () => {
    const source = agents([talk(file('shed', says('one')))]), first = start(source), path = join(folder, 'own.json')
    await first.own.settled()
    await first.own.close()
    const before = saved()
    chmodSync(path, 0)
    expect(() => start(source)).toThrow()
    chmodSync(path, 0o600)
    expect(saved()).toEqual(before)
  })
})

it.each([['with their time', talk, (text: string, at: number, role?: 'user' | 'assistant'): string => (role === 'user' ? typed(text, at) : claude('assistant', [{ type: 'text', text }], at))], ['with none', cursor, (text: string, _: number, role?: 'user' | 'assistant'): string => step(text, role)]])('tells no day again that was kept before a place was, some seconds off, of lines %s', async (_, conversation, say) => {
  mkdirSync(folder, { recursive: true })
  const had = (text: string, from: 'person' | 'agent' = 'agent'): Omit<KeptLine, 'n'> => ({ at: new Date(NOW - 5_000).toISOString(), from, text })
  new Kept(folder).append('computer-1', 'agent-a', [had('Paint the shed', 'person'), had('Yes.'), had('Yes.'), had('Gone.')])
  const path = file('shed', say('Paint the shed', NOW - 9_000, 'user'), say('Yes.', NOW - 8_000), say('Yes.', NOW - 7_000), say('Yes.', NOW - 6_000), say('One wall.', NOW - 4_000)), { own } = start(agents([conversation(path)]))
  await own.settled()
  expect(wordsIn(folder)).toEqual(['Paint the shed', 'Yes.', 'Yes.', 'Gone.', 'Yes.', 'One wall.'])
  // Not found again as the day was read: said now, it is new.
  appendFileSync(path, say('Gone.', NOW))
  await until(() => expect(wordsIn(folder).slice(4)).toEqual(['Yes.', 'One wall.', 'Gone.']))
})

describe('what the person had forgotten', () => {
  /** As the book does it, while nothing runs. */
  const clear = (): void => { rmSync(join(folder, 'events'), { recursive: true }); rmSync(join(folder, 'own.json')); forgotten = new Date(now).toISOString() }

  it('is read with at a first start, and not written nor told', async () => {
    forgotten = new Date(NOW).toISOString()
    const path = file('shed', typed('Paint the shed', NOW - 2_000), asks('q1'), typed('at that moment', NOW)), source = agents([talk(path)]), { own, news } = start(source)
    await own.settled()
    expect(wordsIn(folder)).toEqual([])
    // The answer is the person's: the question it is for was read.
    appendFileSync(path, claude('user', [{ type: 'tool_result', tool_use_id: 'q1', content: 'User has answered your questions: "Which colour?"="Blue". Go on.' }], NOW + 1))
    await until(() => expect(keptIn(folder)).toMatchObject([{ from: 'person', text: 'Blue' }]))
    await own.close()
    const next = start(source)
    await next.own.settled()
    expect(words(keptIn(folder))).toEqual(['Blue'])
    expect(words([...news, ...next.news].flatMap(({ messages }) => messages))).toEqual(['Blue'])
  })

  it('is, of lines that tell no time, all of a file not written since', async () => {
    const path = file('shed', step('Paint the shed', 'user'), step('one'))
    utimesSync(path, NOW / 1000 - 60, NOW / 1000 - 60)
    forgotten = new Date(NOW - 60_000).toISOString()
    const { own } = start(agents([cursor(path)]))
    await own.settled()
    expect(wordsIn(folder)).toEqual([])
    appendFileSync(path, step('two'))
    await until(() => expect(wordsIn(folder)).toEqual(['two']))
  })

  it.each([['with their time', talk, (words: string, at: number): string => typed(words, at)], ['with none', cursor, (words: string): string => step(words)]])('does not come again at the start after, of lines %s', async (_, conversation, say) => {
    const path = file('shed', say('one', NOW - 9_000)), source = agents([conversation(path)]), first = start(source)
    await first.own.settled()
    await first.own.close()
    // One that was not read yet.
    appendFileSync(path, say('two', NOW - 8_000))
    clear()
    const next = start(source)
    await next.own.settled()
    expect(wordsIn(folder)).toEqual([])
    now += 5_000
    appendFileSync(path, say('new', now))
    await until(() => expect(wordsIn(folder)).toEqual(['new']))
    await next.own.close()
    const last = start(source)
    await last.own.settled()
    appendFileSync(path, say('newer', now))
    await until(() => expect(wordsIn(folder)).toEqual(['new', 'newer']))
  })

  it('is, of lines that tell no time, all there is at the first reading, and not what is said until the next start', async () => {
    forgotten = new Date(NOW - 60_000).toISOString()
    // Written on since: its file is of now.
    const path = file('shed', step('Paint the shed', 'user'), step('one')), source = agents([cursor(path)]), first = start(source)
    await first.own.settled()
    await first.own.close()
    expect(wordsIn(folder)).toEqual([])
    appendFileSync(path, step('two'))
    const { own } = start(source)
    await own.settled()
    expect(wordsIn(folder)).toEqual(['two'])
  })

  it.skipIf(!statSync(tmpdir()).birthtimeMs)('is nothing of a conversation of such lines that began since', async () => {
    now = Date.now()
    forgotten = new Date(now - 60_000).toISOString()
    // As Cursor has it: in a folder of its own.
    const its = join(work, 'talk-1'), path = join(its, 'talk-1.jsonl')
    mkdirSync(its)
    writeFileSync(path, step('Paint the shed', 'user') + step('one') + step('And the door', 'user'))
    const { own } = start(agents([cursor(path)]))
    await own.settled()
    expect(wordsIn(folder)).toEqual(['Paint the shed', 'one', 'And the door'])
  })

  it('is, of a line with no time among others, what the time before it says', async () => {
    const row = (one: object): string => `${JSON.stringify(one)}\n`, turn = (id: string, message: string, text: string, at: number): string[] => [row({ t: 'turn_start', id, message, at }), row({ t: 'text', id: `${id}-t`, i: 0, text })]
    forgotten = new Date(NOW - 5_000).toISOString()
    const path = file('shed', row({ t: 'text', id: 'before', i: 0, text: 'none' }), ...turn('t1', 'Paint the shed', 'one', NOW - 9_000)), { own } = start(agents([{ ...talk(path), engine: 'amp' }]))
    await own.settled()
    expect(wordsIn(folder)).toEqual([])
    appendFileSync(path, turn('t2', 'And the door', 'two', NOW - 1_000).join(''))
    await until(() => expect(keptIn(folder).map(({ at, text }) => [at, text])).toEqual(['And the door', 'two'].map((text) => [new Date(NOW - 1_000).toISOString(), text])))
  })

  it('at a computer whose clock is ahead is what was said until this one heard of it, also after a restart', async () => {
    forgotten = new Date(NOW + HOUR).toISOString()
    const path = file('shed', typed('one', NOW - 9_000)), source = agents([talk(path)]), first = start(source)
    await first.own.settled()
    appendFileSync(path, typed('two', NOW + 1_000))
    await until(() => expect(wordsIn(folder)).toEqual(['two']))
    await first.own.close()
    appendFileSync(path, typed('three', NOW + 5_000))
    now += 10_000
    const { own } = start(source)
    await own.settled()
    expect(wordsIn(folder)).toEqual(['two', 'three'])
  })

  it('of one agent does not come with what was waiting, or on disk, or when its file is another', async () => {
    const path = file('shed', typed('one', NOW - 9_000)), source = agents([talk(path)]), { own, news } = start(source)
    await own.settled()
    // Forgotten as it is told.
    const stop = own.follow(({ messages }) => { if (messages.length) { stop(); own.forget('agent-a') } })
    appendFileSync(path, typed('two', NOW - 8_000))
    await until(() => expect(words(news.flatMap(({ messages }) => messages))).toEqual(['one', 'two']))
    expect(wordsIn(folder)).toEqual([])
    appendFileSync(path, typed('three', NOW - 7_000))
    own.forget('agent-a')
    writeFileSync(`${path}.tmp`, [typed('another beginning', NOW - 9_500), readFileSync(path, 'utf8'), typed('new', NOW + 1_000)].join(''))
    renameSync(`${path}.tmp`, path)
    await until(() => expect(wordsIn(folder)).toEqual(['new']))
    await own.close()
    const next = start(source)
    await next.own.settled()
    expect(wordsIn(folder)).toEqual(['new'])
  })

  it('stays so for each of many agents, whoever is forgotten after', async () => {
    const all = ['agent-a', 'agent-b', 'agent-c'].map((agent, i) => talk(file(agent, typed(`${agent} 1`, NOW - 9_000)), agent, `talk-${i}`)), source = agents(all), first = start(source)
    await first.own.settled()
    first.own.forget('agent-a')
    await first.own.close()
    // Forgotten before it is known who there is.
    const { own } = start(source)
    own.forget('agent-b')
    await own.settled()
    expect(['agent-a', 'agent-b', 'agent-c'].map((agent) => wordsIn(folder, agent))).toEqual([[], [], ['agent-c 1']])
  })
})

describe('after a restart', () => {
  it('each message is there once, wherever the last write broke off', async () => {
    // A call open since before, a question, and a line with three messages, one of them the answer that needs its call.
    const path = file('shed', typed('Paint the shed'), calls('b1'), asks('q1'), says('While you think.'))
    const source = agents([talk(path)]), first = start(source)
    await first.own.settled()
    const before = statSync(join(folder, 'events', 'computer-1', 'agent-a.jsonl')).size
    appendFileSync(path, answers('q1', 'Red') + says('Đỏ.', '😀 two', 'three') + answers('b1'))
    await until(() => expect(keptIn(folder)).toHaveLength(7))
    await first.own.close()
    const whole = keptIn(folder), cuts = cutsIn(join(folder, 'events', 'computer-1', 'agent-a.jsonl'), before)
    expect(words(whole)).toEqual(['Paint the shed', 'Which colour, q1?\n- Red\n- Blue', 'While you think.', 'Red', 'Đỏ.', '😀 two', 'three'])
    appendFileSync(path, says('and on'))
    let tried = 0
    for (const { size, kinds } of cuts) {
      const into = join(work, `cut-${size}`)
      cpSync(folder, into, { recursive: true })
      truncateSync(join(into, 'events', 'computer-1', 'agent-a.jsonl'), size)
      const { own, news } = start(source, { into })
      await own.settled()
      await own.close()
      const kept = keptIn(into)
      expect(words(kept), `cut at ${size - before}: ${kinds.join(', ')}`).toEqual([...words(whole), 'and on'])
      expect(isRising(kept)).toBe(true)
      // And told are those that were not there.
      expect(words(news.flatMap(({ messages }) => messages))).toEqual(words(kept).slice(kept.length - news.flatMap(({ messages }) => messages).length))
      rmSync(into, { recursive: true, force: true })
      tried++
    }
    expect(tried).toBe(cuts.length)
    expect(new Set(cuts.flatMap(({ kinds }) => kinds))).toEqual(new Set(CUTS))
  }, 60_000)

  it('the answer to a question of before it is still the person\'s', async () => {
    const path = file('shed', typed('Paint the shed'), asks('q1'), says('While you think.', 'I sand it.')), source = agents([talk(path)]), first = start(source)
    await first.own.settled()
    await first.own.close()
    const { own, news } = start(source)
    await own.settled()
    expect(own.standing('agent-a')?.asked?.words).toBe('Which colour, q1?')
    expect(news.flatMap(({ messages }) => messages)).toEqual([])
    appendFileSync(path, answers('q1', 'Blue'))
    await until(() => expect(keptIn(folder).at(-1)).toMatchObject({ from: 'person', text: 'Blue' }))
    expect(keptIn(folder)).toHaveLength(5)
  })
})

describe('words that stand in no conversation', () => {
  const message = (id: string, text: string, at = NOW - 1_000, more: Partial<Added> = {}): Added => ({ at: new Date(at).toISOString(), from: 'other', text: `[${id} from door · Codex · Mac]\n${text}`, ...more })
  const onScreen = (text: string, about = text, since?: string): Added => ({ at: new Date(NOW).toISOString(), from: 'agent', text, about, ...(since ? { since } : {}) })

  it('are numbered, kept and told as any other, and move no place in it', async () => {
    const path = file('shed', says('one')), source = agents([talk(path)]), first = start(source)
    await first.own.settled()
    expect(first.own.add('agent-a', [message('m0000001', `Look at the door. ${'It is wet. '.repeat(100)}`), message('m0000002', 'It\n is dry.', NOW, { program: true })])).toBe(true)
    expect(first.own.add('agent-a', [onScreen('Which colour?')])).toBe(true)
    appendFileSync(path, says('two'))
    await until(() => expect(wordsIn(folder)).toHaveLength(5))
    const kept = keptIn(folder)
    expect(isRising(kept)).toBe(true)
    expect(kept[1]).toMatchObject({ from: 'other', cut: true, aside: true })
    expect(kept[1].text.length).toBeLessThan(600)
    expect(kept.map(({ p }) => p !== undefined)).toEqual([true, false, false, false, true])
    expect(first.news.flatMap(({ messages }) => messages).slice(1, 4)).toEqual([
      expect.objectContaining({ n: kept[1].n, from: 'other' }), { n: kept[2].n, at: new Date(NOW).toISOString(), from: 'other', text: '[m0000002 from door · Codex · Mac] It is dry.', program: true },
      { n: kept[3].n, at: new Date(NOW).toISOString(), from: 'agent', text: 'Which colour?', onScreen: true },
    ])
    first.own.add('agent-a', [onScreen('And which wall?')])
    await first.own.close()
    appendFileSync(path, says('three'))
    const { own } = start(source)
    await own.settled()
    expect(wordsIn(folder).slice(4)).toEqual(['two', 'And which wall?', 'three'])
  })

  it('are there once each, also after a restart', async () => {
    const path = file('shed', says('one'), typed(message('m0000003', 'typed in').text)), source = agents([talk(path)]), first = start(source)
    await first.own.settled()
    const all = [message('m0000001', 'a'), message('m0000002', 'b'), message('m0000001', 'a')]
    first.own.add('agent-a', all)
    first.own.add('agent-a', all)
    first.own.add('agent-a', [onScreen('Which colour?')])
    first.own.add('agent-a', [onScreen('Which colour?')])
    await first.own.close()
    const { own, news } = start(source)
    await own.settled()
    expect(own.add('agent-a', [...all, message('m0000003', 'typed in')])).toBe(true)
    own.add('agent-a', [onScreen('Which colour?')])
    expect(wordsIn(folder).map((text) => text.slice(0, 9))).toEqual(['one', '[m0000003', '[m0000001', '[m0000002', 'Which col'])
    expect(news).toEqual([])
  })

  it('are there again as they stand for another question or a later hold, and only then', async () => {
    const source = agents([talk(file('shed', says('one')))]), first = start(source), leave = 'It waits for leave.'
    await first.own.settled()
    // One that was there as it was met began nobody knows when.
    for (const one of [onScreen(leave, 'p1'), onScreen(leave, 'p2'), message('m0000001', 'a'), onScreen(leave, 'p1'), onScreen('Held.', 'held'), onScreen('Held.', 'held', '2026-12-30T08:00:00.000Z'), message('m0000002', 'b'), onScreen('Shut.', 'shut', '2026-12-30T08:00:00.000Z')]) first.own.add('agent-a', [one])
    const all = ['one', leave, leave, expect.any(String), 'Held.', 'Held.', expect.any(String), 'Shut.']
    expect(wordsIn(folder)).toEqual(all)
    await first.own.close()
    const { own } = start(source)
    await own.settled()
    for (const one of [onScreen(leave, 'p2'), onScreen('Shut.', 'shut'), onScreen('Held.', 'held'), onScreen('Held.', 'held', '2026-12-30T08:00:00.000Z')]) own.add('agent-a', [one])
    expect(wordsIn(folder)).toEqual(all)
    // What it stands for is told to nobody, and is no id.
    expect(JSON.stringify(first.news)).not.toMatch(/"p[12]"|"held"|about/)
    expect(readFileSync(join(folder, 'events', 'computer-1', 'agent-a.jsonl'), 'utf8')).not.toMatch(/"p[12]"|"held/)
  })

  it('are there also where the agent wrote of one itself', async () => {
    const { own } = start(agents([talk(file('shed', says('[m0000001 from door] is clear.')))]))
    await own.settled()
    own.add('agent-a', [message('m0000001', 'a')])
    expect(wordsIn(folder)).toHaveLength(2)
  })

  it('are none that were told before all was forgotten, and none once it is closed', async () => {
    const { own } = start(agents([talk(file('shed', says('one')))]))
    await own.settled()
    own.forget('agent-a')
    expect(own.add('agent-a', [message('m0000001', 'a')])).toBe(true)
    expect(wordsIn(folder)).toEqual([])
    now += 5_000
    own.add('agent-a', [message('m0000002', 'b', now)])
    expect(wordsIn(folder)).toHaveLength(1)
    await own.close()
    expect(own.add('agent-a', [message('m0000003', 'c', now)])).toBe(false)
    expect(wordsIn(folder)).toHaveLength(1)
  })

  it('are no words of a conversation that is read again, though they are the same or older', async () => {
    const path = file('shed', typed('one', NOW - 9_000), typed('two', NOW - 8_000)), { own } = start(agents([talk(path)]))
    await own.settled()
    own.add('agent-a', [message('m0000001', 'a', NOW - 20 * HOUR)])
    writeFileSync(`${path}.tmp`, readFileSync(path, 'utf8') + typed('three', NOW - 7_000))
    renameSync(`${path}.tmp`, path)
    await until(() => expect(wordsIn(folder).filter((text) => !text.startsWith('['))).toEqual(['one', 'two', 'three']))
    // Of another agent, whose question was on its screen before its file was found.
    own.add('agent-b', [onScreen('Which colour?')])
    const other = start(agents([talk(file('door', says('Which colour?')), 'agent-b')]), { into: join(work, 'other') })
    other.own.add('agent-b', [onScreen('Which colour?')])
    await other.own.settled()
    expect(wordsIn(join(work, 'other'), 'agent-b')).toEqual(['Which colour?', 'Which colour?'])
  })

  it('come after what was read before them, and wait while its conversation is still being read', async () => {
    const by = stores(), first = start(agents([{ agent: 'agent-a', engine: 'opencode', session: 'talk-1', store: '/w/store.db' }]), { by: by.open })
    await first.own.settled()
    by.tell({ rows: [{ said: [{ from: 'agent', text: 'one' }], at: new Date(NOW - HOUR).toISOString(), place: { c: 'r1' } }] })
    first.own.add('agent-a', [onScreen('Which colour?')])
    expect(wordsIn(folder)).toEqual(['one', 'Which colour?'])
    let go = (): void => {}, isAsked = false
    const isOpen = new Promise<void>((done) => { go = done })
    const { own } = start(agents([talk(file('door', says('b1')), 'agent-b')]), { parts: { watcher: (options) => { const watcher = new Watcher(options), add = watcher.addSession.bind(watcher); watcher.addSession = async (...all) => { isAsked = true; await isOpen; return add(...all) }; return watcher } } })
    await until(() => expect(isAsked).toBe(true))
    expect(own.add('agent-b', [onScreen('And which wall?')])).toBe(false)
    go()
    await own.settled()
    expect(own.add('agent-b', [onScreen('And which wall?')])).toBe(true)
    expect(wordsIn(folder, 'agent-b')).toEqual(['b1', 'And which wall?'])
  })

  it('say nothing of when a question was asked', async () => {
    const by = stores(), { own } = start(agents([{ agent: 'agent-a', engine: 'opencode', session: 'talk-1', store: '/w/store.db' }]), { by: by.open })
    mkdirSync(join(work, 'data', 'agent-messages'), { recursive: true })
    writeFileSync(join(work, 'data', 'agent-messages', 'state.json'), JSON.stringify({ history: [{ message: { id: 'm1', tabId: 't', text: '', keys: ['Enter'], at: NOW - 600_000, to: [{ agentId: 'agent-a' }] } }] }))
    await own.settled()
    by.tell({ rows: [{ said: [{ from: 'agent', text: 'one' }], at: new Date(NOW - HOUR).toISOString(), place: { c: 'r1' } }] })
    await until(() => expect(wordsIn(folder)).toEqual(['one']))
    own.add('agent-a', [message('m0000001', 'a', NOW - 50_000)])
    by.tell({ rows: [{ said: [{ from: 'person', text: 'Red', answers: true }], at: new Date(NOW - 40_000).toISOString(), place: { c: 'r2' } }] })
    await until(() => expect(keptIn(folder).at(-1)).toMatchObject({ text: 'Red', from: 'other' }))
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('wait for the ones before them that can\'t be written yet', async () => {
    const path = file('shed', says('one')), waits: Array<{ ms: number; act: () => void }> = []
    const { own, news } = start(agents([talk(path)]), { parts: { after: (ms, act) => { if (ms < 20_000) waits.push({ ms, act }); return () => {} } } }), kept = join(folder, 'events', 'computer-1', 'agent-a.jsonl')
    // Its conversation is not looked for yet.
    expect(own.add('agent-a', [message('m0000001', 'a')])).toBe(true)
    await own.settled()
    chmodSync(kept, 0o400)
    appendFileSync(path, says('two'))
    await until(() => expect(waits.map(({ ms }) => ms)).toEqual([1_000]))
    expect(own.add('agent-a', [message('m0000002', 'b')])).toBe(false)
    chmodSync(kept, 0o600)
    news.length = 0
    waits[0].act()
    expect(words(news.flatMap(({ messages }) => messages))).toEqual(['two'])
    // What fails as it is written is written later all the same.
    chmodSync(kept, 0o400)
    expect(own.add('agent-a', [message('m0000002', 'b')])).toBe(true)
    chmodSync(kept, 0o600)
    waits.at(-1)!.act()
    await own.settled()
    expect(wordsIn(folder).map((text) => text.slice(0, 9))).toEqual(['[m0000001', 'one', 'two', '[m0000002'])
  })
})

describe('a file that is read from its start again', () => {
  it('has nothing written twice, and only what was said since it was read', async () => {
    const lines = [typed('Paint the shed'), says('Yes.'), says('One wall.'), typed('yes', NOW - 9_000), typed('yes', NOW - 8_000)]
    const path = file('shed', ...lines), { own } = start(agents([talk(path)]))
    await own.settled()
    const more = [typed('at that same time', NOW - 8_000), typed('yes', NOW - 7_000)]
    writeFileSync(`${path}.tmp`, [lines[0], says('put in before'), ...lines.slice(1), ...more].join(''))
    renameSync(`${path}.tmp`, path)
    await until(() => expect(words(keptIn(folder))).toEqual(['Paint the shed', 'Yes.', 'One wall.', 'yes', 'yes', 'at that same time', 'yes']))
    // The same words later are new ones.
    appendFileSync(path, typed('yes', NOW - 6_000))
    await until(() => expect(keptIn(folder)).toHaveLength(8))
  })

  it('has nothing written that was left out before, after a restart as another file of another account', async () => {
    const lines = [typed('two days ago', NOW - 48 * HOUR), typed('pruned', NOW - 5_000), typed('one', NOW - 4_000), typed('two', NOW - 3_000)]
    const path = file('shed', ...lines), first = start(agents([talk(path)]))
    await first.own.settled()
    await first.own.close()
    expect(wordsIn(folder)).toEqual(['pruned', 'one', 'two'])
    const kept = join(folder, 'events', 'computer-1', 'agent-a.jsonl')
    writeFileSync(kept, readFileSync(kept, 'utf8').split('\n').slice(1).join('\n'))
    const copy = file('copy', ...lines, typed('three', NOW - 2_000)), { own } = start(agents([talk(copy)]))
    await own.settled()
    expect(wordsIn(folder)).toEqual(['one', 'two', 'three'])
  })

  it('is read in parts, with other work between them', async () => {
    const path = file('shed', says('one')), first = start(agents([talk(path)]))
    await first.own.settled()
    await first.own.close()
    appendFileSync(path, Array.from({ length: 6_000 }, (_, i) => typed(`more ${i} ${'x'.repeat(900)}`, NOW - HOUR + 1_000_000 + i)).join(''))
    const { own } = start(agents([talk(path)]))
    let turns = 0, isRead = false
    const count = (): void => { if (!isRead) { if (wordsIn(folder).length > 1) turns++; setTimeout(count, 0) } }
    count()
    await own.settled()
    isRead = true
    expect(wordsIn(folder)).toHaveLength(6_001)
    expect(turns).toBeGreaterThan(2)
  }, 30_000)
})

describe('Cursor\'s, whose lines tell no time', () => {
  it('is told from the last prompt on at a first start, as of when its file was written', async () => {
    const path = file('shed', step('Paint the shed', 'user'), step('Done.'), step('And the door', 'user'), step('Looking.'), step('Done.'))
    utimesSync(path, NOW / 1000 - 60, NOW / 1000 - 60)
    const { own } = start(agents([cursor(path)]))
    await own.settled()
    expect(keptIn(folder).map(({ at, text }) => [at, text])).toEqual(['And the door', 'Looking.', 'Done.'].map((text) => [new Date(NOW - 60_000).toISOString(), text]))
  })

  it('has nothing written twice when an early line, or the last, is another', async () => {
    const all = [step('Paint the shed', 'user'), step('Looking.'), step('yes', 'user'), step('Half')], path = file('shed', ...all), source = agents([cursor(path)])
    const first = start(source)
    await first.own.settled()
    const had = wordsIn(folder)
    expect(had).toEqual(['yes', 'Half'])
    const write = (...lines: string[]): void => { writeFileSync(`${path}.tmp`, lines.join('')); renameSync(`${path}.tmp`, path) }
    write(all[0], step('Looking, longer than before.'), all[2], step('Half a wall'), step('yes', 'user'))
    await until(() => expect(wordsIn(folder).at(-1)).toBe('yes'))
    expect(wordsIn(folder)).toEqual([...had, 'Looking, longer than before.', 'Half a wall', 'yes'])
    await first.own.close()
    // And after a restart, with its beginning another once more.
    write(step('Paint the old shed', 'user'), all[1], all[2], step('Half a wall'), step('yes', 'user'), step('Two walls'))
    const { own } = start(source)
    await own.settled()
    await until(() => expect(wordsIn(folder)).toEqual([...had, 'Looking, longer than before.', 'Half a wall', 'yes', 'Two walls']))
  })
})

describe('whose conversations', () => {
  it('two with the same conversation are one agent, the first', async () => {
    const path = file('shed', says('one')), { own } = start(agents([talk(path), talk(path, 'agent-b'), { agent: '../agent-c', engine: 'claude', session: 'talk-9', path }]))
    await own.settled()
    expect(words(keptIn(folder))).toEqual(['one'])
    expect(() => keptIn(folder, 'agent-b')).toThrow('ENOENT')
  })

  it('an agent that begins another goes on there, and back in the first where it was', async () => {
    const first = file('first', says('first 1')), second = file('second', says('second 1')), source = agents([talk(first)]), { own } = start(source)
    await own.settled()
    source.set([talk(second, 'agent-a', 'talk-2')])
    await until(() => expect(words(keptIn(folder))).toEqual(['first 1', 'second 1']))
    appendFileSync(first, says('first 2'))
    source.set([talk(first)])
    await until(() => expect(words(keptIn(folder))).toEqual(['first 1', 'second 1', 'first 2']))
    expect(isRising(keptIn(folder))).toBe(true)
  })

  it('one that goes from an agent to another goes on there, nothing told twice', async () => {
    const path = file('shed', says('one')), source = agents([talk(path)]), { own, news } = start(source)
    await own.settled()
    source.set([talk(path, 'agent-b')])
    await own.settled()
    appendFileSync(path, says('two'))
    await until(() => expect(wordsIn(folder, 'agent-b')).toEqual(['two']))
    source.set([talk(path)])
    await own.settled()
    appendFileSync(path, says('three'))
    await until(() => expect(wordsIn(folder)).toEqual(['one', 'three']))
    expect(words(news.flatMap(({ messages }) => messages))).toEqual(['one', 'two', 'three'])
  })

  it('a copy of one under another id has only told what is new in it', async () => {
    const lines = [typed('one', NOW - 9_000), typed('yes', NOW - 8_000)], source = agents([talk(file('shed', ...lines))]), { own } = start(source)
    await own.settled()
    source.set([talk(file('copy', ...lines, typed('yes', NOW - 7_000)), 'agent-a', 'talk-2')])
    await until(() => expect(wordsIn(folder)).toEqual(['one', 'yes', 'yes']))
  })

  it('has what it stands at told once it is read up to, and that it is over when it changes or goes', async () => {
    const path = file('shed', asks('q1'), answers('q1', 'Red'), asks('q2')), source = agents([talk(path)]), { own, news } = start(source)
    await own.settled()
    const asked = (): Array<string | undefined> => news.map(({ standing }) => standing?.asked?.words)
    expect(asked()).toEqual([undefined, 'Which colour, q2?'])
    source.set([talk(file('other', says('Something else.')), 'agent-a', 'talk-2')])
    await until(() => expect(wordsIn(folder).at(-1)).toBe('Something else.'))
    expect(news[2]).toEqual({ agent: 'agent-a', messages: [] })
    source.set([talk(path)])
    await until(() => expect(asked().at(-1)).toBe('Which colour, q2?'))
    source.set([])
    await until(() => expect(news.at(-1)).toEqual({ agent: 'agent-a', messages: [] }))
    expect(own.standing('agent-a')).toBeUndefined()
  })

  it('two agents that say they have one file: the last has it, and the first again when that one goes', async () => {
    const path = file('shed', says('one')), first = talk(path), source = agents([first]), { own } = start(source)
    await own.settled()
    source.set([first, talk(path, 'agent-b', 'talk-2')])
    await until(() => expect(wordsIn(folder, 'agent-b')).toEqual(['one']))
    source.set([first])
    await own.settled()
    appendFileSync(path, says('two'))
    await until(() => expect(wordsIn(folder)).toEqual(['one', 'two']))
  })

  it.each<[string, (path: string) => Conversation[]]>([
    ['the agent goes', () => []],
    ['it has another conversation', () => [talk(file('next', typed('Paint the door')), 'agent-a', 'talk-2')]],
  ])('is read to its end before it is left as %s', async (_, next) => {
    const path = file('shed', says('one')), source = agents([talk(path)]), { own } = start(source)
    await own.settled()
    // The words of one at work are gathered for 2 s.
    await own.stands('agent-a', 'work')
    appendFileSync(path, says('two'))
    await until(() => expect(wordsIn(folder)).toEqual(['one', 'two']))
    appendFileSync(path, says('three'))
    source.set(next(path))
    await own.settled()
    expect(wordsIn(folder).slice(0, 3)).toEqual(['one', 'two', 'three'])
  })

  it('is left at once, unread, where its agent was forgotten', async () => {
    const path = file('shed', says('one')), source = agents([talk(path)]), { own } = start(source)
    await own.settled()
    own.forget('agent-a')
    now += 60_000
    appendFileSync(path, typed('two', now))
    source.set([])
    await own.settled()
    expect(wordsIn(folder)).toEqual([])
  })

  it('that cannot be read as it is left holds up the others 20 s at most', async () => {
    const waits: Array<{ ms: number; act: () => void }> = [], b = file('b', says('b 1')), source = agents([talk(file('a', says('a 1')))])
    const { own } = start(source, { parts: { after: (ms, act) => { waits.push({ ms, act }); return () => {} } } })
    await own.settled()
    const read = vi.spyOn(Files.prototype, 'readNow').mockImplementation(() => new Promise(() => {}))
    try {
      const before = waits.length
      source.set([talk(b, 'agent-b', 'talk-2')])
      await until(() => expect(waits.length).toBeGreaterThan(before))
      expect(waits[before]!.ms).toBe(20_000)
      waits[before]!.act()
      await until(() => expect(wordsIn(folder, 'agent-b')).toEqual(['b 1']))
    } finally { read.mockRestore() }
  })

  it('is followed as its agent stands, also the next one it has', async () => {
    const source = agents([talk(file('shed', says('one')))]), { own } = start(source), stands = vi.spyOn(Files.prototype, 'standsAt')
    try {
      await own.settled()
      await own.stands('agent-a', 'work')
      source.set([talk(file('next', says('two')), 'agent-a', 'talk-2')])
      await own.settled()
      expect(stands.mock.calls.map(([, how]) => how)).toEqual(['untold', 'work', 'work'])
      expect(new Set(stands.mock.calls.map(([key]) => key)).size).toBe(2)
    } finally { stands.mockRestore() }
  })

  it('those there are words of are told, of this computer alone, whether their conversations are read or not', async () => {
    mkdirSync(folder, { recursive: true })
    const line = { at: new Date(NOW).toISOString(), from: 'agent' as const, text: 'x' }
    new Kept(folder).append('computer-2', 'agent-z', [line])
    new Kept(folder).append('computer-1', 'agent-y', [line])
    const { own } = start(agents([talk(file('shed', says('one'))), talk(file('door'), 'agent-b', 'talk-2')]))
    await own.settled()
    expect(own.kept().sort()).toEqual(['agent-a', 'agent-y'])
    own.forget('agent-y')
    expect(own.kept()).toEqual(['agent-a'])
  })

  it('an agent that goes leaves its words, and one that is forgotten takes them, none of which comes again', async () => {
    const a = file('a', says('a 1')), b = file('b', says('b 1')), source = agents([talk(a), talk(b, 'agent-b', 'talk-2')]), { own } = start(source)
    await own.settled()
    source.set([talk(b, 'agent-b', 'talk-2')])
    await own.settled()
    appendFileSync(a, says('a 2'))
    own.forget('agent-b')
    appendFileSync(b, typed('b 2', NOW + 1_000))
    await until(() => expect(words(keptIn(folder, 'agent-b'))).toEqual(['b 2']))
    now += 2_000
    own.forget('agent-b')
    await own.close()
    const next = start(source)
    await next.own.settled()
    expect(() => keptIn(folder, 'agent-b')).toThrow('ENOENT')
    appendFileSync(b, typed('b 3', NOW + 3_000))
    await until(() => expect(words(keptIn(folder, 'agent-b'))).toEqual(['b 3']))
    expect(words(keptIn(folder))).toEqual(['a 1'])
  })
})

it('goes on after a restart when more calls are open than are kept', async () => {
  const path = file('shed', typed('Paint the shed'), ...Array.from({ length: 70 }, (_, i) => asks(`q${i}`)), says('While you think.')), source = agents([talk(path)]), first = start(source)
  await first.own.settled()
  await first.own.close()
  expect(keptIn(folder)).toHaveLength(72)
  const { own } = start(source)
  await own.settled()
  appendFileSync(path, answers('q0', 'Red') + answers('q69', 'Blue') + claude('assistant', [{ type: 'tool_use', id: 'long', name: 'Bash', input: { command: 'x'.repeat(1_100_000) } }]) + says('Blue it is.'))
  await until(() => expect(words(keptIn(folder)).slice(72)).toEqual(['Blue', 'Blue it is.']))
  await own.close()
  const last = start(source)
  await last.own.settled()
  appendFileSync(path, says('Done.'))
  await until(() => expect(words(keptIn(folder)).slice(72)).toEqual(['Blue', 'Blue it is.', 'Done.']))
})

describe('a store', () => {
  it('that is read to its end as all is closed is left with nothing begun', async () => {
    const by = stores(), source = agents([{ agent: 'agent-a', engine: 'opencode', session: 'talk-1', store: '/w/store.db' }])
    let go = (): void => {}, isAsked = false
    const { own } = start(source, { by: (deps) => ({ ...by.open(deps), caughtUp: () => { isAsked = true; return new Promise((done) => { go = done }) } }) })
    await own.settled()
    source.set([{ agent: 'agent-b', engine: 'opencode', session: 'talk-2', store: '/w/store.db' }])
    await until(() => expect(isAsked).toBe(true))
    await own.close()
    go()
    await own.settled()
    expect(by.followed).toHaveLength(1)
  })

  it('is read to its end before a conversation of it is left', async () => {
    const by = stores(), order: string[] = [], source = agents([{ agent: 'agent-a', engine: 'opencode', session: 'talk-1', store: '/w/store.db' }])
    const { own } = start(source, { by: (deps) => { const all = by.open(deps); return { ...all, caughtUp: async (key) => { order.push('read'); by.tell({ rows: [{ said: [{ from: 'agent', text: 'the last' }], at: new Date(NOW).toISOString(), place: { c: 'r1' } }] }); await all.caughtUp(key) }, leave: (key) => { order.push('left'); all.leave(key) } } } })
    await own.settled()
    source.set([])
    await own.settled()
    expect(order).toEqual(['read', 'left'])
    expect(wordsIn(folder)).toEqual(['the last'])
  })

  const at = new Date(NOW).toISOString(), one: Conversation = { agent: 'agent-a', engine: 'opencode', session: 'talk-1', store: '/w/store.db' }
  const say = (text: string): Word => ({ from: 'agent', text })

  it('is read on from the last row that is whole, and one that broke off is finished', async () => {
    const by = stores(), source = agents([one]), first = start(source, { by: by.open })
    await first.own.settled()
    expect(by.followed).toEqual([{ key: expect.any(String), engine: 'opencode', store: '/w/store.db', session: 'talk-1' }])
    const rows = [{ said: [say('one')], at, place: { c: 'r1' } }, { said: [], at, place: { c: 'r2' } }, { said: [say('two'), say('three')], at, place: { c: 'r3' } }]
    by.tell({ rows, standing: { id: 'q', call: 'x' } })
    await until(() => expect(words(keptIn(folder))).toEqual(['one', 'two', 'three']))
    // What it calls is told to nobody.
    expect(first.own.standing('agent-a')).toEqual({ id: 'q' })
    await first.own.stands('agent-a', 'rest')
    expect(by.read).toEqual([by.followed[0]!.key])
    await first.own.close()
    expect(by.left).toHaveLength(1)

    const path = join(folder, 'events', 'computer-1', 'agent-a.jsonl'), whole = readFileSync(path, 'utf8').split('\n')
    for (const [left, place] of [[3, 'r3'], [2, 'r1'], [1, 'r1']] as const) {
      writeFileSync(path, whole.slice(0, left).map((line) => `${line}\n`).join(''))
      const { own } = start(source, { by: by.open })
      await own.settled()
      expect(by.followed.at(-1)!.place).toEqual({ c: place })
      by.tell({ rows: [...rows.slice(place === 'r3' ? 3 : 1), { said: [say('four')], at, place: { c: 'r4' }, hasCalled: true }] })
      await until(() => expect(words(keptIn(folder))).toEqual(['one', 'two', 'three', 'four']))
      await own.close()
    }
  })
})

describe('when words cannot be written', () => {
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('they are read again until they can, each told once, and the log says it once', async () => {
    const path = file('shed', says('one')), waits: Array<{ ms: number; act: () => void }> = []
    const { own, news } = start(agents([talk(path)]), { parts: { after: (ms, act) => { waits.push({ ms, act }); return () => {} } } }), kept = join(folder, 'events', 'computer-1', 'agent-a.jsonl')
    await own.settled()
    chmodSync(kept, 0o400)
    waits.length = 0
    appendFileSync(path, says('two'))
    const again = (): Array<{ ms: number; act: () => void }> => waits.filter(({ ms }) => ms < 20_000)
    for (let i = 1; i < 4; i++) {
      await until(() => expect(again().map(({ ms }) => ms)).toEqual([1_000, 2_000, 4_000].slice(0, i)))
      if (i === 3) chmodSync(kept, 0o600)
      again().at(-1)!.act()
    }
    await until(() => expect(words(keptIn(folder))).toEqual(['one', 'two']))
    expect(words(news.flatMap(({ messages }) => messages))).toEqual(['one', 'two'])
    expect(logged.filter((line) => line.startsWith('[chief]'))).toHaveLength(1)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('those of an agent that went are written all the same, and each agent\'s wait is its own', async () => {
    const all = ['agent-a', 'agent-b'].map((agent) => talk(file(agent, says('one')), agent, `talk-${agent}`)), source = agents(all), waits: Array<{ ms: number; act: () => void }> = []
    const { own, news } = start(source, { parts: { after: (ms, act) => { if (ms < 20_000) waits.push({ ms, act }); return () => {} } } })
    await own.settled()
    const kept = ['agent-a', 'agent-b'].map((agent) => join(folder, 'events', 'computer-1', `${agent}.jsonl`))
    for (const path of kept) chmodSync(path, 0o400)
    appendFileSync(all[0].path!, says('two'))
    await until(() => expect(waits.map(({ ms }) => ms)).toEqual([1_000]))
    waits[0].act()
    appendFileSync(all[1].path!, says('two'))
    await until(() => expect(waits.map(({ ms }) => ms)).toEqual([1_000, 2_000, 1_000]))
    source.set([])
    await own.settled()
    for (const path of kept) chmodSync(path, 0o600)
    waits[1].act()
    waits[2].act()
    expect([wordsIn(folder), wordsIn(folder, 'agent-b')]).toEqual([['one', 'two'], ['one', 'two']])
    expect(words(news.flatMap(({ messages }) => messages))).toEqual(['one', 'one', 'two', 'two'])
  })

  it('a conversation that could not be read is said to be that, and read again', async () => {
    const waits: Array<{ ms: number; act: () => void }> = []
    let isBroken = true
    const { own } = start(agents([talk(file('shed', says('one')))]), { parts: {
      after: (ms, act) => { if (ms < 20_000) waits.push({ ms, act }); return () => {} },
      watcher: (options) => { const watcher = new Watcher(options), add = watcher.addSession.bind(watcher); watcher.addSession = (...all) => (isBroken ? Promise.reject(new Error('EIO')) : add(...all)); return watcher },
    } })
    await own.settled()
    expect(logged.filter((line) => line.startsWith('[chief]'))).toEqual([expect.stringMatching(/^\[chief\] listen: a conversation of claude could not be read · /)])
    isBroken = false
    expect(waits.map(({ ms }) => ms)).toEqual([1_000])
    waits[0].act()
    await own.settled()
    expect(wordsIn(folder)).toEqual(['one'])
  })
})

it('asks again whose conversations there are when that failed, later each time', async () => {
  const waits: Array<{ ms: number; act: () => void }> = [], source = agents([talk(file('shed', says('one')))]), { list } = source
  let isBroken = true
  source.list = () => (isBroken ? Promise.reject(new Error('EIO')) : list())
  const { own } = start(source, { parts: { after: (ms, act) => { if (ms < 20_000) waits.push({ ms, act }); return () => {} } } })
  await until(() => expect(waits.map(({ ms }) => ms)).toEqual([1_000]))
  waits[0].act()
  await until(() => expect(waits.map(({ ms }) => ms)).toEqual([1_000, 2_000]))
  isBroken = false
  waits[1].act()
  await own.settled()
  expect(wordsIn(folder)).toEqual(['one'])
  expect(logged.filter((line) => line.startsWith('[chief]'))).toHaveLength(1)
})

it('reads and writes nothing for sixty conversations when nothing is new, and only what is added when ten grow', async () => {
  // Of every file opened here, by whom ever.
  const opened = new Set<FileHandle>()
  let bytes = 0, look = (): void => {}
  const handle = await openFile(file('any')), every = Object.getPrototypeOf(handle) as FileHandle, { read, stat: statOf } = every
  await handle.close()
  const spies = [
    vi.spyOn(every, 'stat').mockImplementation(function (this: FileHandle, ...all: unknown[]) { opened.add(this); return (statOf as (...all: unknown[]) => unknown).apply(this, all) } as never),
    vi.spyOn(every, 'read').mockImplementation(async function (this: FileHandle, ...all: unknown[]) { const result = await (read as (...all: unknown[]) => Promise<{ bytesRead: number }>).apply(this, all); bytes += result.bytesRead; return result } as never),
  ]
  const parts: OwnParts = { every: (_, act) => { look = act; return () => {} } }
  const paths = Array.from({ length: 60 }, (_, i) => file(`c${i}`, ...Array.from({ length: 40 }, (_, k) => says(`${i} ${k} ${'x'.repeat(300)}`))))
  const { own, news } = start(agents(paths.map((path, i) => talk(path, `agent-${i}`, `talk-${i}`))), { parts })
  await own.settled()
  expect(news.flatMap(({ messages }) => messages)).toHaveLength(2_400)
  const grow = async (text: string): Promise<{ opens: number; bytes: number }> => {
    const had = news.length
    opened.clear()
    bytes = 0
    for (const path of paths.slice(0, 10)) appendFileSync(path, says(text))
    await until(() => expect(news.length - had).toBe(10))
    return { opens: opened.size, bytes }
  }
  // What each was opened for as it was first read is over once the ten have been told on.
  await grow('first')
  const told = news.length
  opened.clear()
  bytes = 0
  now += HOUR
  // The look that comes every 10 s: over once each file was looked at after it here too, as the disk answers in turn.
  for (let i = 0; i < 3; i++) { look(); await Promise.all(paths.map((path) => stat(path))) }
  expect([opened.size, bytes, news.length - told]).toEqual([0, 0, 0])
  const grown = await grow('second')
  expect(grown.opens).toBe(10)
  // Of each, a file of 20 KB, is read the new line, and 512 bytes of its start and before the line: here, to know the file
  // before a word of it is told, and by the follower, for where the line ends. As much for a file of any size.
  expect(grown.bytes).toBeLessThanOrEqual(10 * (4 * 512 + Buffer.byteLength(says('second')) + 10))
  for (const spy of spies) spy.mockRestore()
}, 60_000)
