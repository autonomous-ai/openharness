// How the person wants things done: their words, whichever computer they said them at, and whatever they wrote in the file.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { NOTE_BYTES, openNotes, type Notes } from './notes.js'
import { PAGE_MOST } from './page.js'
import { folder } from './testing/fakes.js'

let at: string, notes: Notes, clock: number
const now = (): number => clock += 1_000
const open = (dir = at) => openNotes({ book: new Book(dir, now), log: () => {} })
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
    expect(readFileSync(join(at, 'page.md'), 'utf8')).toBe('Site: ready')
    new Book(at).takePage({ w: '2099-01-01T00:00:00.000Z', text: 'Site: live' })
    expect(notes.page()).toBe('Site: ready')
    notes.shared()
    expect(notes.page()).toBe('Site: live')
    expect(() => notes.writePage('x'.repeat(PAGE_MOST + 1))).toThrow('too long')
    expect(existsSync(join(at, 'rules.jsonl'))).toBe(false)
  })

  it('that says the same is no news for the other computers', () => {
    notes.writePage('Site: ready')
    const { w } = new Book(at).page()!
    notes.writePage('Site: ready')
    expect(new Book(at).page()!.w).toBe(w)
  })
})
