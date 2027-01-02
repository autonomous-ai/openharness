/** What a recording's words are made before anything of Chief reads them. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { unlooped } from './unlooped.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

/** The real one: the talks below have a clock of their own. */
const clock = process.hrtime.bigint.bind(process.hrtime)
const again = (what: string, times: number, by = ' '): string => Array(times).fill(what).join(by)
const words = (text: string): string => { const line = unlooped({ heard: { id: 'v', text } }); return 'heard' in line ? line.heard.text : '?' }

describe('the words of a recording', () => {
  it.each([
    [again('and', 400), again('and', 6)], [`${again('and then', 18)} tell Garden to paint the gate.`, `${again('and then', 6)} tell Garden to paint the gate.`], [`${again('well and then', 14)}.`, `${again('well and then', 6)}.`],
    [`${again('hey chief', 26, ', ')}.`, `${again('hey chief', 6, ', ')}.`], [`Hey Chief. ${again('hey chief', 20, '. ')}?`, `Hey Chief. ${again('hey chief', 5, '. ')}?`], [again('one two', 19), again('one two', 8)], [again('1', 75), again('1', 16)], [again('4 7', 30), again('4 7', 8)],
    [`${again('hey chief okay so and', 22)} then`, `${again('hey chief okay so and', 6)} then`], [`"${again('no', 9)}" no matter.`, `"${again('no', 5)}" no matter.`], ['No no no no no no no. No, tell Garden to wait.', 'No no no no no. No, tell Garden to wait.'], [`${again('No', 30, '-')}!`, `${again('No', 6, '-')}!`],
    [`${again('bye bye', 18)} now`, `${again('bye', 6)} now`], [`${again('the red one please', 9)} and go`, `${again('the red one please', 6)} and go`], [again('rồi', 12), again('rồi', 6)], [again('Ờ'.normalize('NFD'), 9), again('Ờ'.normalize('NFD'), 6)],
    [`Tell Garden${' '.repeat(5_000)}to wait.`, 'Tell Garden to wait.'], ['Tell Garden \t\n to wait.', 'Tell Garden to wait.'],
  ])('have what is said again and again six times, and one blank for many', (text, kept) => { expect(words(text)).toBe(kept) })

  it.each([
    'No, no, no. Tell Garden to wait.', 'Yes yes yes, go ahead.', 'It is very, very, very big.', 'Bye bye.', 'Tell Garden and Garden Two to wait, and Garden Two to paint.', 'Call 0900 000 000 and ask for room 11 11.', again('no', 6), again('and then', 6),
    'The number is 1 1 1 1 1 1 1 1.', `The code is ${again('0', 16)}.`, 'It is 4 7 4 7 4 7 4 7 4 7 4 7 4 7 4 7.', 'Tell Garden to put 100, 100, 100, 100, 100, 100, 100, 100 in the row.', 'It is 10 + 10 + 10 + 10 + 10 + 10 + 10.', 'The code is zero zero zero zero zero zero zero zero.', 'Mã là không không không không không không không không.', 'The code is F F F F F F F F.', 'Xanh xanh đỏ đỏ, rồi rồi.', 'Từ từ đã, từ từ.', 'ha ha ha', 'One, two, three, one, two, three.', '…', '', 'Tell Garden that the sign reads "so so so".',
    'Tell Garden to paint the gate and the fence and the wall and the door and the bench and the roof and the shed and the steps.',
  ])('are left as they are in everyday speech: "%s"', (text) => { expect(words(text)).toBe(text) })

  it('are the same at the pause, and for what is heard beside it', () => {
    expect(unlooped({ perhaps: { id: 'p', text: again('so', 9), loud: -20 } })).toEqual({ perhaps: { id: 'p', text: again('so', 6), loud: -20 } })
    expect(unlooped({ aside: { id: 'p', n: 1, text: again('so', 9) } })).toEqual({ aside: { id: 'p', n: 1, text: again('so', 6) } })
    expect(unlooped({ touch: 'talk' })).toEqual({ touch: 'talk' })
  })

  it('are none where nobody can have said so much, and not a part of them', () => {
    const many = (letters: number): string => Array.from({ length: Math.ceil(letters / 8) }, (_, i) => `w${String(i).padStart(6, '0')}`).join(' ')
    expect(unlooped({ heard: { id: 'v', text: many(6_100), ms: 5, unsure: ['w000001'] } })).toEqual({ heard: { id: 'v', text: '', ms: 5, tooMany: true } })
    expect(words(many(5_900))).toBe(many(5_900))
    expect(unlooped({ perhaps: { id: 'p', text: many(6_100) } })).toEqual({ perhaps: { id: 'p', text: '' } })
  })
})

describe('a whole talk of them', () => {
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, asked: string[]
  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date(2027, 0, 1, 12, 0) })
    const book = new Book(folder())
    reader = new FakeReader(); devices = new FakeDevices(); asked = []
    reader.add('Garden')
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    talk = openTalk({
      book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, log: () => {}, trace: () => 's',
      session: { ask: async (text) => { asked.push(text); return { text: '<say>Red or blue for the gate?</say>', tokens: 1 } }, close: async () => {} },
    })
    talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
  })
  afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
  const say = async (id: string, text: string): Promise<void> => { talk.line({ perhaps: { id: `p${id}`, text } }); await vi.advanceTimersByTimeAsync(300); talk.line({ heard: { id, text } }); await vi.advanceTimersByTimeAsync(5_000) }

  // Each word more had doubled it, and nothing else of Chief went on meanwhile (2027-01-02).
  it.each([['hey chief', again('hey chief', 26)], ['hey chief okay so and', again('hey chief okay so and', 24)], ['many blanks', `Tell Garden${' '.repeat(3_000)}to wait.`]])('is over at once: %s, again and again', async (_, text) => {
    await say('a', 'How is the gate?')
    const from = clock()
    await say('b', text)
    expect(Number(clock() - from) / 1e6).toBeLessThan(3_000)
  }, 60_000)

  it('asks for them again where there were too many', async () => {
    await say('a', 'How is the gate?')
    const from = devices.clips.length, had = asked.length
    await say('b', Array.from({ length: 1_400 }, (_, i) => `w${i}`).join(' '))
    expect(devices.clips.slice(from).map(({ text }) => text).join(' ')).toMatch(/^I (?:didn't|did not) (?:get|catch)|once more|again/iu)
    expect(asked.length).toBe(had)
    expect(devices.sends).toEqual([])
  })
})
