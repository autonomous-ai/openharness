/** An agent is called as its person likes: no sign in its name breaks a turn. "garden-829c" had every turn without a tool end in silence (2027-01-02). */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { literal, literalName } from './literal.js'
import { openNotes } from './notes.js'
import { withoutTheirs } from './speech.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, written } from './testing/fakes.js'

const NAMES = ['north-side', 'Stall·2', "Nora's page", 'Ferry [old]', 'Ferry (new)', 'Harbor 1.2', 'Crane++', 'a/b', 'C:\\kite', '$lamp ^|?*{1}', 'Mai–Lan', '“Otter”', 'Trại-gà', '日本-語']

describe('words in a pattern', () => {
  it.each(NAMES)('stand there for themselves: %s', (name) => {
    for (const flags of ['', 'u', 'iu', 'gu']) for (const pattern of [literal(name), literalName(name)]) {
      expect(new RegExp(`^${pattern}$`, flags).test(name)).toBe(true)
      expect(new RegExp(`^${pattern}$`, flags).test(`${name.slice(0, -1)}_`)).toBe(false)
    }
  })
  it('a name of more words is found with "-" between them too', () => {
    for (const heard of ['north side', 'north-side', 'north  side']) expect(new RegExp(`^${literalName('north side')}$`, 'u').test(heard)).toBe(true)
  })
  it.each(NAMES)('what Chief says of who cannot do it goes out, whatever they are called: %s', (name) => {
    expect(withoutTheirs(`It opens at nine, and ${name} can't paint it.`, [name])).toBe('It opens at nine.')
  })
  // One way, in one place: each other had its own list of signs, and one of them had too many.
  it('get there by one way alone in all of Chief', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..'), own = ['brain/literal.ts', 'brain/literal.spec.ts']
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((one) => one.endsWith('.ts')).map((one) => relative(root, join(root, one)).replaceAll('\\', '/')).filter((one) => !own.includes(one))
    expect(files.length).toBeGreaterThan(300)
    // A "\" and then the sign itself: '\\$&', `\\$&`, "\\$1", (sign) => `\\${sign}`.
    const ESCAPES = /\.replace(?:All)?\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*?,\s*(?:\(?\w+\)?\s*=>\s*)?(['"`])\\\\(?:\$&|\$\d|\$\{\w+\})\1/u
    expect(files.filter((one) => ESCAPES.test(readFileSync(join(root, one), 'utf8')))).toEqual([])
    for (const was of [String.raw`name.replace(/[^\p{L}\p{N}\s]/gu, '\\$&')`, String.raw`who.replace(/[.*+?^${'$'}{}()|[\]\\]/g, "\\$&")`, 'one.replace(/([.+])/g, `\\\\$1`)', 'one.replace(/\\W/g, (sign) => `\\\\${sign}`)']) expect(was).toMatch(ESCAPES)
  })
})

describe('a whole talk', () => {
  let talk: Talk, decisions: Decisions, devices: FakeDevices, logged: string[], says = '', voices = 0
  const open = async (names: readonly string[]): Promise<void> => {
    vi.useFakeTimers({ now: new Date(2027, 0, 2, 17, 18) })
    const book = new Book(folder()), reader = new FakeReader()
    devices = new FakeDevices(); logged = []; says = ''
    for (const one of names) reader.add(one)
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    talk = openTalk({
      book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, log: (line) => { logged.push(line) },
      session: { ask: async (text) => ({ text: written(says, text), tokens: 1 }), close: async () => {} }, report: async () => ({ text: '{"done":"no","said":""}', ms: 1 }),
    })
    talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
  }
  const say = async (text: string): Promise<string> => {
    const from = devices.clips.length
    talk.line({ touch: 'talk' }); talk.line({ heard: { id: `o${++voices}`, text } }); await vi.advanceTimersByTimeAsync(1_000)
    const said = devices.clips.slice(from).map((one) => one.text.replace(/\[\w+\] ?/gu, '')).join(' | ')
    talk.line({ speaks: { id: devices.clips.at(-1)?.id ?? 0, voice: 1, began: 1 } }); talk.line({ said: { id: devices.clips.at(-1)?.id ?? 0, ok: true } }); await vi.advanceTimersByTimeAsync(50)
    return said
  }
  afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })

  it.each(NAMES)('breaks in none of its turns with an agent called %s', async (name) => {
    await open([name, 'Ribbon'])
    for (const [heard, model] of [
      [`Tell ${name} to paint the gate green.`, ''], ['Tell Ribbon to sweep the hall.', `Ribbon can't do that, and ${name} can't either.`], ['Ribbon should sweep the hall, when does it open?', `It opens at nine. ${name} can't sweep it.`],
      [`Ask ${name} how many boats came in.`, `${name} hasn't said.`], [`What is ${name} doing?`, `${name} is painting.`], [`Tell ${name} to draw a map, and tell Ribbon to do the same.`, ''], [`${name} can fold it, and Ribbon can carry it.`, 'Noted.'],
      [`No, tell ${name} instead.`, ''], [`Remind me to ask ${name} for the bill.`, 'I will.'], ['Yes.', 'Okay.'], [`Bảo ${name} sơn cổng màu xanh.`, `Chưa gửi được cho ${name}.`], ['No.', 'Okay.'],
    ] as const) {
      says = model
      const said = await say(heard)
      expect.soft(logged.filter((one) => /failed|could not be taken/u.test(one)), heard).toEqual([])
      // A bare yes or no to nothing open may have none.
      if (!/^(?:Yes|No)\.$/u.test(heard)) expect.soft(said, heard).not.toBe('')
      logged.length = 0
    }
  })
})
