import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Answer } from './look.js'
import { openLookBook, type KeptLook } from './lookBook.js'

const START = Date.UTC(2026, 11, 29, 12)
const no: Answer = { asks: '', if_silent: '', need: 'none', forbidden_by: '', bring: false, why: 'a report', question: '', options: [], pick: 0, pick_why: '', kind: 'other', spoken: '', facts: [] }
const look = (text: string, more: Partial<KeptLook> = {}): KeptLook => ({
  saw: { at: new Date(START).toISOString(), text }, upTo: new Date(START).toISOString(), state: 'idle', answers: [no, no, no], numbers: [1, 2, 3], by: 'p', at: new Date(Date.now()).toISOString(), ...more,
})

let folder: string
let logged: string[]
beforeEach(() => { vi.useFakeTimers({ now: START }); folder = mkdtempSync(join(tmpdir(), 'chief-looks-')); logged = [] })
afterEach(() => { vi.useRealTimers(); rmSync(folder, { recursive: true, force: true }) })
const open = () => openLookBook({ folder, log: (line) => logged.push(line) })
const file = () => join(folder, 'looks.json')

it('has after a start what was put before it, by the message and not by its number', () => {
  const book = open()
  book.put('site', look('a1'))
  book.put('site', look('b2', { note: 'Held back: it is settled already' }))
  book.put('site', look('a1', { numbers: [3, 1, 2] }))
  book.close()
  expect(statSync(file()).mode & 0o777).toBe(0o600)
  const again = open()
  expect(again.find('site', { at: new Date(START).toISOString(), text: 'a1' })).toMatchObject({ numbers: [3, 1, 2] })
  expect(again.find('site', { at: new Date(START).toISOString(), text: 'b2' })).toMatchObject({ note: 'Held back: it is settled already' })
  expect(again.find('site', { at: new Date(START + 1).toISOString(), text: 'a1' })).toBeUndefined()
  expect(again.find('docs', { at: new Date(START).toISOString(), text: 'a1' })).toBeUndefined()
})

it('writes many at once, four of an agent at most, and none older than a day', () => {
  const book = open()
  for (let i = 0; i < 6; i++) book.put('site', look(`m${i}`))
  book.put('gone', look('x'))
  book.forget('gone')
  expect(() => readFileSync(file())).toThrow()
  vi.advanceTimersByTime(2_000)
  expect(Object.keys(JSON.parse(readFileSync(file(), 'utf8')) as object)).toEqual(['site'])
  expect((JSON.parse(readFileSync(file(), 'utf8')) as Record<string, KeptLook[]>).site!.map((one) => one.saw.text)).toEqual(['m2', 'm3', 'm4', 'm5'])
  vi.advanceTimersByTime(25 * 60 * 60_000)
  expect(book.find('site', look('m5').saw)).toBeUndefined()
  book.put('docs', look('new'))
  book.close()
  expect(Object.keys(JSON.parse(readFileSync(file(), 'utf8')) as object)).toEqual(['docs'])
})

it('starts empty from a file it cannot read, and leaves out what is no look', () => {
  writeFileSync(file(), JSON.stringify({ site: [look('a1'), { saw: { at: 'x' } }, null, { ...look('b2'), answers: [{ bring: 'yes' }] }], docs: 'none' }))
  const book = open()
  expect(book.find('site', look('a1').saw)).toBeDefined()
  expect(book.find('site', look('b2').saw)).toBeUndefined()
  writeFileSync(file(), '{"site": [')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect(open().find('site', look('a1').saw)).toBeUndefined()
})
