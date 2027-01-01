// How the person wants things done: their words, whichever computer they said them at, and whatever they wrote in the file.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { NOTE_BYTES, openNotes, type Notes } from './notes.js'
import { PAGE_MOST } from './page.js'
import { folder } from './testing/fakes.js'

let at: string, notes: Notes, clock: number
const now = (): number => clock += 1_000
const open = (dir = at) => openNotes({ book: new Book(dir, now), log: () => {}, now: () => clock })
const file = (dir = at) => readFileSync(join(dir, 'rules.md'), 'utf8')
const hand = (text: string, dir = at) => writeFileSync(join(dir, 'rules.md'), text)
/** What the devices process does with what is new on [from]. */
const give = (from: string, to: string): void => {
  const [one, other] = [new Book(from), new Book(to)]
  one.readOn(); other.readOn()
  const base = other.have()
  other.take(one.after(base, 1e6).lines, base)
}
beforeEach(async () => { clock = Date.parse('2026-12-29T03:00:00Z'); at = folder(); notes = await open() })

describe('the rules', () => {
  it('a deadline is one instant on both computers, even without another sync or a restart', async () => {
    const there = folder('bbbbbbbb'), other = await open(there)
    const until = clock + 30_000
    expect(notes.addRule('No deploys today', until)).toBe(true)
    notes.addRule('Always check the build')
    give(at, there)
    other.shared()
    const history = readFileSync(join(at, 'rules.jsonl'), 'utf8')
    expect(JSON.parse(history.split('\n')[0]).until).toBe(until)
    clock = until - 1
    expect(other.rules()).toEqual(['No deploys today', 'Always check the build'])
    clock = until
    expect(notes.rules()).toEqual(['Always check the build'])
    expect(other.rules()).toEqual(notes.rules())
    notes.shared()
    expect(file()).toBe('- Always check the build\n')
    expect((await open()).rules()).toEqual(notes.rules())
    expect(readFileSync(join(at, 'rules.jsonl'), 'utf8')).toBe(history)
  })

  it('dates a temporary line added by hand once, at the next local midnight', async () => {
    clock = new Date(2026, 11, 30, 23, 50).getTime()
    hand('- Hôm nay đừng deploy\n')
    notes.shared()
    expect(notes.rules()).toEqual(['Hôm nay đừng deploy'])
    const until = new Date(2026, 11, 31).getTime()
    expect(notes.expired()).toEqual([])
    clock = until
    expect(notes.rules()).toEqual([])
    expect((await open()).expired()).toEqual([{ rule: 'Hôm nay đừng deploy', until }])
  })

  it('a copy in another time zone reads the original midnight even on a short day', async () => {
    const there = folder('bbbbbbbb')
    try {
      vi.stubEnv('TZ', 'America/New_York')
      clock = new Date(2026, 2, 8, 0, 30).getTime()
      hand('- No deploys today\n')
      notes.shared()
      const until = Date.parse('2026-03-09T04:00:00Z')
      give(at, there)
      vi.stubEnv('TZ', 'Asia/Ho_Chi_Minh')
      const other = await open(there)
      clock = until - 1
      expect(other.rules()).toEqual(['No deploys today'])
      clock = until
      expect(other.rules()).toEqual([])
      expect(other.expired()).toEqual([{ rule: 'No deploys today', until }])
    } finally { vi.unstubAllEnvs() }
  })

  it('a stale copy of the editable file cannot renew an expired line', async () => {
    const until = clock + 10_000
    notes.addRule('Hôm nay đừng deploy', until)
    const saved = file()
    clock = until
    notes.shared()
    hand(saved + '- Always ask first\n')
    notes.shared()
    expect(notes.rules()).toEqual(['Always ask first'])
    expect(notes.addRule('Hôm nay đừng deploy', clock + 10_000)).toBe(true)
    expect(notes.rules()).toEqual(['Always ask first', 'Hôm nay đừng deploy'])
  })

  it('stand while their file cannot be read, or is gone as an editor saves it', async () => {
    notes.addRule('Never ship on a Friday.')
    rmSync(join(at, 'rules.md'))
    notes.shared()
    expect(notes.rules()).toEqual(['Never ship on a Friday.'])
    expect(file()).toBe('- Never ship on a Friday.\n')
    hand('')
    notes.shared()
    expect(notes.rules()).toEqual([])
  })

  it('are kept and hold where the file cannot be written, as on Windows while an editor has it open, and are written in it after', async () => {
    notes.addRule('One.')
    // Nothing can be put in the place of a folder, on any computer.
    rmSync(join(at, 'rules.md'))
    mkdirSync(join(at, 'rules.md'))
    expect(notes.addRule('Two.')).toBe(true)
    notes = await open()
    expect(notes.rules()).toEqual(['One.', 'Two.'])
    rmSync(join(at, 'rules.md'), { recursive: true })
    // An editor there saves what it had, its way: with a mark of its encoding, and lines that end in two letters.
    hand('\ufeff- One.\r\n- Mine.\r\n')
    notes.shared()
    expect(notes.rules()).toEqual(['One.', 'Two.', 'Mine.'])
    expect(file()).toBe('- One.\n- Two.\n- Mine.\n')
  })

  it('are kept in their words, once each, and are there after a restart; one is dropped by its number', async () => {
    expect([notes.addRule('  Never ship\n on a Friday. '), notes.addRule('NEVER SHIP ON A FRIDAY.'), notes.addRule('Ask before spending.'), notes.addRule(' ')]).toEqual([true, false, true, false])
    expect(file()).toBe('- Never ship on a Friday.\n- Ask before spending.\n')
    notes = await open()
    expect(notes.rules()).toEqual(['Never ship on a Friday.', 'Ask before spending.'])
    expect([notes.dropRule(1), notes.dropRule(5)]).toEqual(['Never ship on a Friday.', undefined])
    expect((await open()).rules()).toEqual(['Ask before spending.'])
    // Said again, it is a new one.
    notes.addRule('Never ship on a Friday.')
    expect(notes.rules()).toEqual(['Ask before spending.', 'Never ship on a Friday.'])
  })

  it('take up what the person wrote in the file, or took out of it, while Chief runs or not', async () => {
    notes.addRule('One.'); notes.addRule('Two.')
    hand('# Mine\n- One.\n* Three, by hand.\nFour\n')
    // Nothing of it is lost as Chief writes the file again.
    notes.addRule('Five.')
    expect(notes.rules()).toEqual(['One.', 'Three, by hand.', 'Four', 'Five.'])
    expect(file()).toBe('- One.\n- Three, by hand.\n- Four\n- Five.\n')
    hand('')
    notes = await open()
    expect([notes.rules(), file()]).toEqual([[], ''])
  })

  it('from before they were lines are the ones in the file', async () => {
    const old = folder()
    hand('- Never ship on a Friday.\n', old)
    expect((await open(old)).rules()).toEqual(['Never ship on a Friday.'])
    expect(readFileSync(join(old, 'rules.jsonl'), 'utf8')).toMatch(/"rule":"Never ship on a Friday\.","kept":true/)
  })

  it('of another computer hold here too, and the newest word on one stands, whichever computer said it', async () => {
    const there = folder('bbbbbbbb'), other = await open(there)
    notes.addRule('One.'); other.addRule('Two.')
    give(at, there); give(there, at)
    notes.shared(); other.shared()
    expect([notes.rules(), other.rules()]).toEqual([['One.', 'Two.'], ['One.', 'Two.']])
    expect(file(there)).toBe(file())
    // Dropped there, by hand.
    hand('- Two.\n', there)
    other.shared()
    give(there, at)
    notes.shared()
    expect([notes.rules(), file()]).toEqual([['Two.'], '- Two.\n'])
    // Kept again here, before that was heard of: later is later.
    other.dropRule(1)
    notes.dropRule(1); notes.addRule('Two.')
    give(at, there); give(there, at)
    notes.shared(); other.shared()
    expect([notes.rules(), other.rules()]).toEqual([['Two.'], ['Two.']])
  })

  it('hold no key, and are no more than 8 KB', () => {
    const key = `sk-ant-${'a1B2'.repeat(12)}`
    notes.addRule(`Use ${key} for tests.`)
    hand(`${file()}- And ${key} too.\n`)
    expect(notes.addRule(`${'long '.repeat(NOTE_BYTES / 5)}`)).toBe(false)
    notes.addRule('Short.')
    for (const name of ['rules.md', 'rules.jsonl', 'rules.was']) expect(readFileSync(join(at, name), 'utf8')).not.toContain(key)
    expect(notes.rules()).toHaveLength(3)
  })
})

describe('the page', () => {
  it('is written whole, and is another computer\'s once that one came', () => {
    expect(notes.page()).toBe('')
    notes.writePage('Site: ready')
    expect(new Book(at).page()!.text).toBe('Site: ready')
    new Book(at).takePage({ w: '2099-01-01T00:00:00.000Z', text: 'Site: live', at: {} })
    expect(notes.page()).toBe('Site: live')
    expect(() => notes.writePage('x'.repeat(PAGE_MOST + 1))).toThrow('too long')
    expect(existsSync(join(at, 'rules.jsonl'))).toBe(false)
  })

  // A made-up password of a trial agent stood there in two wordings, and Talk reads the page (2027-01-01).
  it('holds no password that is a word, also where one stood there before, and keeps the time of its line', () => {
    const lines = ['- Docs đưa mật khẩu Wi-Fi giả đúng lời dặn: CedarPebble52, không tra gì ngoài (1 Jan 13:02)', '- Docs giữ tờ rơi làm bản nháp; mật khẩu Wi-Fi giả đúng lời dặn: CedarPebble52 (1 Jan 13:04)', '- The guest password is marble otter (1 Jan 13:05)', '- The password page is done (1 Jan 13:06)']
    const hidden = ['- Docs đưa mật khẩu Wi-Fi giả đúng lời dặn: [secret], không tra gì ngoài (1 Jan 13:02)', '- Docs giữ tờ rơi làm bản nháp; mật khẩu Wi-Fi giả đúng lời dặn: [secret] (1 Jan 13:04)', '- The guest password is [secret] (1 Jan 13:05)', lines[3]].join('\n')
    writeFileSync(join(at, 'page.md'), `## Kites\n${lines.join('\n')}\n`)
    notes.shared()
    expect(notes.page()).toBe(`## Kites\n${hidden}\n`)
    notes.give([], true)
    expect(JSON.stringify(notes.unread())).not.toMatch(/Cedar|marble/)
    notes.writePage(notes.page(), { read: { docs: 3 } })
    expect(new Book(at).page()!.text).toBe(`## Kites\n${hidden}\n`)
    notes.writePage(`## Kites\n${lines.join('\n')}\n`)
    expect(new Book(at).page()!.text).not.toMatch(/Cedar|marble/)
  })

  it('and what left it is told with none either', async () => {
    new Book(at).write('journal', { at: new Date(2026, 11, 29, 9).toISOString(), project: 'Kites', text: 'The guest password is marble otter' })
    expect((await notes.lookBack({ words: 'guest', most: 5, now: new Date(2026, 11, 30).getTime() })).map(({ text }) => text)).toEqual(['The guest password is [secret]'])
  })

  it('that says the same is no news for the other computers', () => {
    notes.writePage('Site: ready')
    const { w } = new Book(at).page()!
    notes.writePage('Site: ready')
    expect(new Book(at).page()!.w).toBe(w)
  })

  it('goes with its marks, also where only those move, and is not written again where nothing does', async () => {
    const at = folder(), book = new Book(at), notes = await openNotes({ book, log: () => {} })
    expect(notes.marks()).toEqual({})
    let writes = 0
    book.wrote = () => { writes++ }
    notes.writePage('Site: ready', { read: { site: 7 }, of: { site: ['site'] } })
    notes.writePage(notes.page(), { read: { site: 8 } })
    notes.writePage(notes.page(), { read: { site: 8 } })
    expect(notes.marks()).toEqual({ read: { site: 8 }, of: { site: ['site'] } })
    expect(writes).toBe(2)
  })

  it('leaves what is on it no more in the journal, with no key in it, and is written also where that cannot be', async () => {
    const key = `tvly-${'c3D4'.repeat(8)}`, journal = () => readFileSync(join(at, 'journal.jsonl'), 'utf8').trim().split('\n').map((line) => { const { on: _, n: __, w: ___, ...rest } = JSON.parse(line) as Record<string, unknown>; return rest })
    // As it stood on the page before the mask knew that key.
    writeFileSync(join(at, 'page.md'), `## Shop\n- The key ${key} is in (29 Dec 09:00)\n- Billing waits (29 Dec 09:00)\n`)
    notes.shared()
    notes.writePage('## Shop\n- Billing waits (29 Dec 09:00)\n')
    expect(journal()).toEqual([{ at: new Date(2026, 11, 29, 9).toISOString(), project: 'Shop', text: 'The key [secret] is in' }])
    rmSync(join(at, 'journal.jsonl')); mkdirSync(join(at, 'journal.jsonl'))
    const said: string[] = [], other = await openNotes({ book: new Book(at, now), log: (line) => said.push(line) }).catch(() => undefined)
    other?.writePage('## Shop\n- Live (29 Dec 10:00)\n')
    if (other) { expect(new Book(at).page()!.text).toContain('Live'); expect(said.join()).toMatch(/journal/); expect(said.join()).not.toMatch(/Billing/) }
  })
})
