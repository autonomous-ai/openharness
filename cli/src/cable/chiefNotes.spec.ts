import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { chiefNotes } from './chiefNotes.js'

let folder: string, file: string
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'chief-notes-')); file = join(folder, 'chief-notes.json') })
afterEach(() => { rmSync(folder, { recursive: true, force: true }) })
const NOTE = { note: { id: 'n1', text: 'Count the…', to: 'site' }, endedAt: Date.now() }

it('are the person\'s alone, taken once, and gone from the disk then', () => {
  chiefNotes(file).keep([NOTE])
  expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(chiefNotes(file).take()).toEqual([NOTE])
  expect([existsSync(file), chiefNotes(file).take()]).toEqual([false, []])
})
it('are none any more after ten minutes, nor where the file says nothing that is one', () => {
  chiefNotes(file).keep([{ ...NOTE, endedAt: Date.now() - 11 * 60_000 }])
  expect(chiefNotes(file).take()).toEqual([])
  writeFileSync(file, '{"notes":[7,{"note":{}}]}')
  expect(chiefNotes(file).take()).toEqual([])
  writeFileSync(file, 'no')
  expect([chiefNotes(file).take(), existsSync(file)]).toEqual([[], false])
})
