import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { screenFor } from './screens.js'
import { stripAnsi } from './kit/pane.js'
import { besideRecord } from './kit/questionPane.js'
import type { QuestionView } from './facets/screen.js'

const capture = (name: string) => stripAnsi(readFileSync(new URL(`./codex/__fixtures__/${name}.txt`, import.meta.url), 'utf8'))
const view = (pane: string): QuestionView => {
  const read = screenFor('codex').inspect(pane).question
  if (read?.kind !== 'question') throw new Error('no question read')
  return read
}
const free = (pane: string, commands: readonly string[] | null | undefined) => {
  const read = besideRecord('codex', view(pane), commands) as QuestionView
  return { whole: read.whole, free: read.rows.filter((row) => !row.onComputer).map((row) => row.number) }
}
const YES = { whole: true, free: ['1', '2', '3'] }, HELD = { whole: false, free: ['3'] }
const PANE = capture('approval-command-record-0.180.0-90x24')
const COMMAND = 'cd sub && ls -la  notes\ncat "a b"'
const drawn = (command: string) => PANE.replace(/ {2}\$ cd sub.*\n {2}cat .*\n/, () => command.split('\n').map((row, k) => `${k ? '  ' : '  $ '}${row}\n`).join(''))
  .replace(/ {2}2\. .*/, '  2. Yes, and always')

describe('a command\'s card beside the command its engine recorded', () => {
  it('keeps its yes where they are the same', () => {
    expect(free(PANE, [COMMAND])).toEqual(YES)
    expect(free(PANE, [`${COMMAND}\n`])).toEqual(YES)
    // Its rows end where the pane wraps them, at a space it doesn't draw or inside a word.
    expect(free(drawn('echo one two\nthree/fo\nur'), ['echo one two three/four'])).toEqual(YES)
  })

  it('leaves its yes to the computer where they are not, its words as they were', () => {
    for (const commands of [['cd sub && ls -la  notes'], ['cd sub && ls -la notes\ncat "a b"'], [`${COMMAND} --all`], ['cd sub && ls -la  notes\u1161\ncat "a b"'], [], null, undefined]) {
      expect(free(PANE, commands), JSON.stringify(commands)).toEqual(HELD)
    }
    expect(besideRecord('codex', view(PANE), [])).toMatchObject({ question: view(PANE).question, command: view(PANE).command })
  })

  it('compares blanks as a shell reads them', () => {
    for (const blank of ['\u00a0', '\ufeff', '\u2028', '\u3000', '\r', '\v', '\f']) {
      for (const command of [`./deploy.sh${blank}`, `${blank}./deploy.sh`]) {
        expect(free(drawn('./deploy.sh'), [command]), JSON.stringify(command)).toEqual(HELD)
        expect(free(drawn('./deploy.sh'), ['./deploy.sh', command]), JSON.stringify(command)).toEqual(HELD)
      }
      expect(free(drawn('cat a\nb'), [`cat a${blank}\nb`]), JSON.stringify(blank)).toEqual(HELD)
      expect(free(drawn(`cat a${blank}\nb`), [`cat a${blank}\nb`]), JSON.stringify(blank)).toEqual(HELD)
    }
    expect(free(drawn('./deploy.sh'), ['./deploy.sh \t\n'])).toEqual(YES)
    expect(free(drawn('./deploy.sh'), [' \t\n./deploy.sh'])).toEqual(YES)
  })

  it('compares every letter of the record', () => {
    const card = (command: string) => besideRecord('codex', view(drawn('./deploy.sh')), [command]) as QuestionView
    expect(card('./deploy.sh').rows.map((row) => !!row.onComputer)).toEqual([false, false, false])
    for (const letter of ['\u200b', '\u2060', '\u3164', '\ufe0f', '\u00ad']) {
      expect(card(`./deploy.sh${letter}`).rows.map((row) => !!row.onComputer), JSON.stringify(letter)).toEqual([true, true, false])
    }
  })

  it('compares a blank after a backslash too', () => {
    expect(free(drawn('echo a \\\n./b.sh'), ['echo a \\\n./b.sh'])).toEqual(YES)
    expect(free(drawn('echo a \\\n./b.sh'), ['echo a \\ \n./b.sh'])).toEqual(HELD)
    expect(free(drawn('echo a \\\n./b.sh'), ['echo a \\ ./b.sh'])).toEqual(HELD)
    expect(free(drawn('./deploy.sh\\'), ['./deploy.sh\\'])).toEqual(YES)
    expect(free(drawn('./deploy.sh\\'), ['./deploy.sh\\ '])).toEqual(HELD)
  })

  it('finds its own of two that are open, unless one can be had from the other', () => {
    expect(free(PANE, [COMMAND, 'touch b2'])).toEqual(YES)
    expect(free(PANE, [COMMAND, COMMAND])).toEqual(YES)
    expect(free(PANE, ['touch b1', 'touch b2'])).toEqual(HELD)
    expect(free(PANE, [COMMAND, 'cd sub && ls'])).toEqual(HELD)
    expect(free(PANE, [COMMAND, 'cd sub && ls\ncat "a b"'])).toEqual(HELD)
    // Every open command counts.
    expect(free(PANE, [COMMAND, 'touch \u270c'])).toEqual(HELD)
    expect(free(PANE, [COMMAND, 'touch \u200b'])).toEqual(HELD)
  })

  it('leaves every other question as it was read', () => {
    const own = view(capture('approval-patch-0.178.0-100x30'))
    expect(besideRecord('codex', own, null)).toBe(own)
    expect(besideRecord('claude', view(PANE), null)).toEqual(view(PANE))
    expect(besideRecord('codex', null, null)).toBeNull()
  })
})
