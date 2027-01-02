// What the person told Chief reaches Think's page once, from this computer's own talk, and only when that talk is over (design part 5).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { Exchange } from './brief.js'
import { stamp } from './page.js'
import { dayOf, ENDS_MS, openToldChief, theirWords, toldToday, type ToldChief } from './toldChief.js'

const root = mkdtempSync(join(tmpdir(), 'chief-told-'))
let folders = 0, clock: number, dir: string, book: Book, told: ToldChief
const now = () => clock
const MINUTE = 60_000
const talk = (heard: string, more: Partial<Exchange> = {}) => book.write('talk', { t: new Date(clock).toISOString(), heard, said: 'Okay.', ...more })
const over = () => book.write('talk', { t: new Date(clock).toISOString(), heard: '', said: '', over: true })
const heard = () => told.since()?.lines.map((one) => one.heard) ?? []

beforeEach(() => {
  clock = Date.parse('2026-12-30T08:00:00.000Z')
  dir = join(root, `f${++folders}`)
  book = new Book(dir, now)
  told = openToldChief({ book, folder: dir, now })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('what they tell Chief', () => {
  it('is told once the talk is over, with when, and never twice', () => {
    talk('The demo has moved to Friday.')
    expect(told.since()).toBeUndefined()
    over()
    const said = told.since()!
    expect(said.lines).toEqual([{ t: '2026-12-30T08:00:00.000Z', heard: 'The demo has moved to Friday.', went: [] }])
    // In the one form of a time Think reads and writes: the page's.
    expect(told.part(said)).toContain(`- ${stamp(Date.parse('2026-12-30T08:00:00.000Z'))}: "The demo has moved to Friday."`)
    told.had(said)
    expect(told.since()).toBeUndefined()
    expect(told.due()).toBe(false)
  })

  it('is over too where nothing came for two minutes, or it was there before Chief began', () => {
    talk('The demo has moved to Friday.')
    clock += ENDS_MS - 1_000
    expect(told.due()).toBe(false)
    clock += 1_000
    expect(heard()).toEqual(['The demo has moved to Friday.'])
    talk('The printer on the second floor is fixed.')
    clock += 1_000
    expect(heard()).toEqual(['The demo has moved to Friday.'])
    // Chief began again a moment later: a talk cut off by that is over.
    told = openToldChief({ book, folder: dir, now })
    expect(heard()).toEqual(['The demo has moved to Friday.', 'The printer on the second floor is fixed.'])
  })

  it.each([true, false, 'with its name in it'] as const)('keeps an offered fact for the page only if it did not go to the agent: %s', sent => {
    const words = 'The demo has moved to Friday.'
    const offer = { agent: 'site', words, fact: 4 }
    talk(words, { said: 'Site is planning the demo for Wednesday. Tell Site the demo has moved to Friday?', stands: { offer } })
    if (sent) talk('yes', { sent: [{ agent: 'site', ok: true, text: sent === true ? words : `${words}\n\nThis is for you, Site. I said it aloud to Chief.` }] })
    else talk('no')
    over()
    expect(heard()).toEqual(sent ? [] : [words])
  })
  it.each([{ makes: { t: '2027-01-02T00:00:00.000Z', nth: 0, of: [] } }, { landed: { id: 'h1', ok: true } }])('and a line of what came of an order is none between that offer and their yes: %j', (line) => {
    const words = 'The demo has moved to Friday.'
    talk(words, { said: 'Tell Site the demo has moved to Friday?', stands: { offer: { agent: 'site', words, fact: 4 } } })
    talk('', { said: '', ...line })
    talk('yes', { sent: [{ agent: 'site', ok: true, text: words }] })
    over()
    expect(heard()).toEqual([])
  })

  it('leaves out what was not taken as theirs, or was asked back', () => {
    talk('I will call you back, mum.', { said: '' })
    talk('Ship the beta tonight.', { said: 'Shall I tell Site: Ship the beta tonight?', stands: { offer: { agent: 'site', words: 'Ship the beta tonight.' } } })
    talk('no')
    talk('how is the beta?', { said: 'It is ready.' })
    talk('The beta is for Europe only now.')
    over()
    expect(heard()).toEqual(['The beta is for Europe only now.'])
  })

  it.each([
    ['Yes, and the demo moved to Friday.', { agent: 'site', ok: true, id: 'm1', text: 'Yes, put it up\nThat is my answer', decision: 'd1' }, 'the demo moved to Friday.'],
    ['Put it up, and the demo moved to Friday.', { agent: 'site', ok: true, id: 'm1', text: 'Yes, put it up\nThat is my answer', decision: 'd1' }, 'the demo moved to Friday.'],
    ['Tell Docs to keep the old video, and the demo moved to Friday.', { agent: 'docs', ok: true, id: 'm2', text: 'Keep the old video' }, 'the demo moved to Friday.'],
  ])('has the words that went cut out by code, where they are a plain part of it: "%s"', (words, sent, rest) => {
    talk(words, { sent: [sent] })
    over()
    expect(told.since()!.lines).toEqual([{ t: '2026-12-30T08:00:00.000Z', heard: rest, went: [] }])
  })
  it('is no line where nothing but what went is in it', () => {
    talk('Tell Docs to keep the old video.', { sent: [{ agent: 'docs', ok: true, id: 'm2', text: 'Keep the old video' }] })
    talk('The demo moved to Friday.')
    over()
    expect(heard()).toEqual(['The demo moved to Friday.'])
  })

  it('keeps what went beside the line where code cannot cut it, for only the rest is news', () => {
    // What went is in other words than theirs: the model sorts it out.
    talk('Have the shop wait for the key, and the demo moved to Friday.', { sent: [{ agent: 'shop', ok: true, id: 'm1', text: 'Wait until the live key comes' }] })
    over()
    expect(told.since()!.lines).toEqual([{ t: '2026-12-30T08:00:00.000Z', heard: 'Have the shop wait for the key, and the demo moved to Friday.', went: ['Wait until the live key comes'] }])
  })

  it('is no round where nothing of it is for the page, and moves on all the same', () => {
    talk('hello')
    talk('yes')
    over()
    expect(told.since()).toBeUndefined()
    talk('The demo has moved to Friday.')
    over()
    expect(heard()).toEqual(['The demo has moved to Friday.'])
  })

  it('is of this computer alone: what another computer heard is told by its own Think', () => {
    const other = new Book(join(root, `f${++folders}`), now)
    other.write('talk', { t: new Date(clock).toISOString(), heard: 'The demo has moved to Monday.', said: 'Okay.' })
    other.write('talk', { t: new Date(clock).toISOString(), heard: '', said: '', over: true })
    other.readOn()
    book.take(other.after(book.have(), 1e6).lines, book.have())
    talk('The demo has moved to Friday.')
    over()
    expect(heard()).toEqual(['The demo has moved to Friday.'])
    rmSync(other.folder, { recursive: true, force: true })
  })

  it('after a restart goes on from its mark, and the first time from now', () => {
    talk('The old office closes in March.')
    over()
    const fresh = join(root, `f${++folders}`), moved = new Book(fresh, now)
    moved.write('talk', { t: new Date(clock).toISOString(), heard: 'The old office closes in March.', said: 'Okay.' })
    moved.write('talk', { t: new Date(clock).toISOString(), heard: '', said: '', over: true })
    // Talk from before Chief told Think anything is no news.
    expect(openToldChief({ book: moved, folder: fresh, now }).since()).toBeUndefined()
    rmSync(fresh, { recursive: true, force: true })
    const said = told.since()!
    told.had(said)
    clock += MINUTE
    talk('The demo has moved to Friday.')
    over()
    expect(openToldChief({ book, folder: dir, now }).since()!.lines.map((one) => one.heard)).toEqual(['The demo has moved to Friday.'])
  })

  // Part 6: the page carries up to when it took in their talk, and Talk answers what came after with the model.
  it('was taken in up to the round, or to just before the first line not told yet', () => {
    expect(told.takenUpTo(clock)).toEqual({ [book.me]: '2026-12-30T08:00:00.000Z' })
    talk('The demo has moved to Friday.')
    clock += MINUTE
    expect(told.takenUpTo(clock)).toEqual({ [book.me]: '2026-12-30T07:59:59.999Z' })
    over()
    told.had(told.since()!)
    expect(told.takenUpTo(clock)).toEqual({ [book.me]: '2026-12-30T08:01:00.000Z' })
    clock += MINUTE
    talk('How is the shop?')
    expect(told.takenUpTo(clock)).toEqual({ [book.me]: '2026-12-30T08:01:59.999Z' })
  })

  it('has keys taken out', () => {
    const key = ['sk', '_live_', '51HxQe2LkF9aZ0Pq3rT8uVwXy'].join('') // Made up, and joined here: no line of source holds a key's form.
    talk(`The shop key is ${key} now.`)
    over()
    expect(heard()[0]).not.toContain(key)
  })
})

describe('what they told Chief today, for a conversation begun anew', () => {
  const day = new Date(2026, 11, 30, 9).getTime(), at = (minutes: number): string => new Date(day + minutes * 60_000).toISOString()
  const one = (minutes: number, heard: string, said = 'Noted.', more: Partial<Exchange> = {}): Exchange => ({ t: at(minutes), heard, said, ...more })
  it('is read of the whole day from the talk file, far past what the talk holds, and nothing of yesterday', async () => {
    clock = dayOf(clock) - 5 * 60 * MINUTE
    talk('The bank comes on Tuesday.')
    clock += 6 * 60 * MINUTE
    talk('The bank comes on Wednesday at four.')
    for (let i = 0; i < 80; i++) { clock += MINUTE; talk(`How far is Mail with part ${i}?`) }
    expect((await toldToday(book, clock)).map((one) => one.words)).toEqual(['The bank comes on Wednesday at four.'])
  })
  it.each([[10, ['The bank comes on Tuesday.', 'The shop stays shut.']], [4 * 60, ['The shop stays shut.']]])('is of the last hours too, where the day is only %i minutes old', async (minutes, words) => {
    clock = dayOf(clock) - 10 * MINUTE
    talk('The bank comes on Tuesday.')
    clock += 15 * MINUTE
    talk('The shop stays shut.')
    clock += (minutes - 5) * MINUTE
    expect((await toldToday(book, clock)).map((one) => one.words)).toEqual(words)
  })
  it('is their words, a yes or a no with the question it was to, and not what they took back, asked or may not have said', () => {
    const lines = [
      one(-600, 'The bank comes on Tuesday.'),
      one(1, 'The bank comes on Wednesday at four.', 'Got it. Send the build to the testers now?'),
      one(2, 'No.', 'Okay, I will not.'),
      one(3, 'My limit for the ads is two hundred euros.'),
      one(4, 'Thôi bỏ đi.'),
      one(5, 'Mình tự kiểm tra hoá đơn.'),
      one(6, 'Clara paints the window.', 'Noted.', { isDoubted: true }),
      one(7, 'How far is Mail?', 'Half done.'),
      one(8, 'Send it to Shop, no wait, scratch that.'),
    ]
    expect(theirWords(lines, day)).toEqual([
      { t: at(1), words: 'The bank comes on Wednesday at four.' },
      { t: at(2), words: 'No.', to: 'Send the build to the testers now?' },
      { t: at(5), words: 'Mình tự kiểm tra hoá đơn.' },
    ])
  })
})
