// openOwn (own.ts) with the real stores (stores.ts): what OpenCode and Hermes write is kept and told once, in order, through a
// stop at any moment and an append that broke off anywhere.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeSqliteHandles } from '../../../lib/sqliteBuiltin.js'
import type { ChiefMessage } from '../../types.js'
import { parseLine, type KeptLine } from '../kept.js'
import { openOwn, type Own } from './own.js'
import { openStores } from './stores.js'
import { CUTS, cutsIn } from './testing/cuts.js'
import { Hermes, NOW, Opencode, type App } from './testing/engineApps.js'

const QUESTION = 'Which colour?\n- Red\n- Blue'
let work: string, folder: string, logged: string[], open: Own[], app: App

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'listen-stores-'))
  folder = join(work, 'chief')
  mkdirSync(folder)
  logged = []
  open = []
})
afterEach(async () => {
  for (const own of open) await own.close()
  app.close()
  closeSqliteHandles()
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  expect(logged).toEqual([])
})

function start(into = folder): { own: Own; told: ChiefMessage[] } {
  const own = openOwn({
    folder: into, data: join(work, 'data'), machine: 'computer-1', stores: openStores, log: (line) => { logged.push(line) }, now: () => NOW, forgotten: () => undefined,
    source: { list: async () => [{ agent: 'agent-a', engine: app.engine, session: app.sessions[0], store: app.path }], follow: () => () => {} },
  }), told: ChiefMessage[] = []
  open.push(own)
  own.follow(({ messages }) => told.push(...messages))
  return { own, told }
}
const fileIn = (into: string): string => join(into, 'events', 'computer-1', 'agent-a.jsonl')
const keptIn = (into: string): KeptLine[] => { try { return readFileSync(fileIn(into), 'utf8').split('\n').filter(Boolean).map((line) => parseLine(line)!) } catch { return [] } }
const words = (all: ReadonlyArray<{ text: string }>): string[] => all.map(({ text }) => text)
const isRising = (all: ReadonlyArray<{ n: number }>): boolean => all.every(({ n }, i) => !i || n > all[i - 1].n)
const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 25_000, interval: 10 })

describe.each<[string, (dir: string) => App]>([['OpenCode', (dir) => new Opencode(dir)], ['Hermes', (dir) => new Hermes(dir)]])('%s', (_, make) => {
  beforeEach(() => { app = make(work); app.open() })

  it('is told and written, and gone on with after a stop, a question open meanwhile', async () => {
    const [one] = app.sessions, first = start()
    app.person(one, 'Paint the shed')
    app.says(one, 'Looking.')
    await until(() => expect(words(first.told)).toEqual(['Paint the shed', 'Looking.']))
    app.asks(one, 'call_1', 'Which colour?', ['Red', 'Blue'])
    await until(() => expect(first.own.standing('agent-a')?.asked?.text).toBe(QUESTION))
    expect(words(keptIn(folder))).toEqual(['Paint the shed', 'Looking.', QUESTION])
    await first.own.close()

    app.answers(one, 'call_1', 'Which colour?', 'Red')
    app.says(one, 'Đỏ rồi.')
    const next = start()
    await until(() => expect(words(next.told)).toEqual(['Red', 'Đỏ rồi.']))
    expect(next.own.standing('agent-a')).toBeUndefined()
    app.person(one, 'Thanks')
    await until(() => expect(words(next.told).at(-1)).toBe('Thanks'))
    const kept = keptIn(folder)
    expect(kept.map(({ from, text }) => `${from}: ${text}`)).toEqual(['person: Paint the shed', 'agent: Looking.', `agent: ${QUESTION}`, 'person: Red', 'agent: Đỏ rồi.', 'person: Thanks'])
    expect([...first.told, ...next.told].map(({ n, text }) => [n, text])).toEqual(kept.map(({ n, text }) => [n, text]))
    expect(isRising(kept)).toBe(true)
  }, 60_000)

  it('is there once, wherever the last write broke off', async () => {
    const [one] = app.sessions, first = start()
    app.person(one, 'Paint the shed')
    app.says(one, 'Looking.')
    await until(() => expect(first.told).toHaveLength(2))
    await first.own.close()
    const before = statSync(fileIn(folder)).size
    app.asks(one, 'call_1', 'Which colour?', ['Red', 'Blue'])
    app.answers(one, 'call_1', 'Which colour?', 'Red')
    app.says(one, 'Đỏ. 😀')
    // One row with two messages: the second may be the one that is lost.
    if (app instanceof Hermes) {
      app.row(one, 'assistant', NOW - 2_000, 'I can do both.', { finish: 'tool_calls', calls: JSON.stringify([{ id: 'call_2', function: { name: 'clarify', arguments: JSON.stringify({ question: 'Which door?', choices: ['Left', 'Right'] }) } }]) })
    }
    const all = ['Paint the shed', 'Looking.', QUESTION, 'Red', 'Đỏ. 😀', ...(app instanceof Hermes ? ['I can do both.', 'Which door?\n- Left\n- Right'] : [])]
    const second = start()
    await until(() => expect(words(keptIn(folder))).toEqual(all))
    await second.own.close()
    expect(keptIn(folder).filter(({ p }) => p?.m)).toHaveLength(app instanceof Hermes ? 1 : 0)
    const cuts = cutsIn(fileIn(folder), before)
    app.says(one, 'and on', NOW - 1_000)

    let tried = 0
    for (const { size, kinds } of cuts) {
      const into = join(work, `cut-${size}`), where = `cut at ${size - before}: ${kinds.join(', ')}`
      cpSync(folder, into, { recursive: true })
      truncateSync(fileIn(into), size)
      const { own, told } = start(into)
      await until(() => expect(words(told).at(-1), where).toBe('and on'))
      await own.close()
      const kept = keptIn(into)
      expect(words(kept), where).toEqual([...all, 'and on'])
      expect(isRising(kept), where).toBe(true)
      expect(words(told), where).toEqual(words(kept).slice(-told.length))
      rmSync(into, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      tried++
    }
    // Each line's start is the end of the one before it.
    expect(tried).toBeGreaterThan((all.length - 2) * 4)
    expect(tried).toBe(cuts.length)
    expect(new Set(cuts.flatMap(({ kinds }) => kinds))).toEqual(new Set(CUTS))
  }, 60_000)

  it('does not come again once it is forgotten, and leaves no name and no word of ours in what is kept', async () => {
    const [one] = app.sessions, first = start()
    app.person(one, 'Paint the shed')
    app.asks(one, 'call_1', 'Which colour?', ['Red', 'Blue'])
    await until(() => expect(first.told).toHaveLength(2))
    // A search goes through the whole line.
    expect(readFileSync(fileIn(folder), 'utf8')).not.toMatch(/told|whole|opencode|hermes|plumtree|20261110|listen-stores/i)
    first.own.forget('agent-a')
    await first.own.close()
    app.answers(one, 'call_1', 'Which colour?', 'Red', NOW + 1_000)
    app.says(one, 'Red it is.', NOW + 2_000)
    const next = start()
    await until(() => expect(words(next.told)).toEqual(['Red', 'Red it is.']))
    expect(words(keptIn(folder))).toEqual(['Red', 'Red it is.'])
  }, 60_000)
})
