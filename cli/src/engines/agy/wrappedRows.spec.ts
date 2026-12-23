/** agy's permission and question whose rows wrap (#6060), read off real screens of 1.6.3 (`__fixtures__/`). */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { legacyScreen } from '../../lib/legacyScreen.js'
import { passingHold } from '../../lib/messageHolds.js'

const fixture = (name: string): string => {
  const [, what, size] = /^(.*)-(\d+x\d+)$/.exec(name)!
  return readFileSync(new URL(`./__fixtures__/${what}-1.6.3-${size}.txt`, import.meta.url), 'utf8')
}
const asked = (capture: string) => {
  const { question } = legacyScreen('agy', capture)
  if (question?.kind !== 'question') throw new Error('no question read')
  return { ...question, choices: question.rows.map((row) => `${row.number}. ${row.label}`) }
}
const ALLOW = (start: string) => ['1. Yes, run command', `2. Yes, and always allow in this conversation for commands that start with '${start}'`,
  `3. Yes, and always allow for commands that start with '${start}' (Persist to settings.json)`, '4. No, cancel']

// The command ends in `&& git push origin main --force`, or on such a line, in the part agy hides. What agy hides is not on
// screen, so nobody away from the computer can see it: no yes from there.
describe('a command agy does not show whole', () => {
  it.each(['permission-cut-60x30', 'permission-cut-80x30', 'permission-cut-100x30', 'permission-lines-hidden-80x30', 'permission-low-pane-80x16',
    // Whole, but its own dots (`./...`) can't be told from agy's.
    'permission-dots-80x30'])(
    '%s says so first, and is approved on the computer alone', (name) => {
      const command = fixture(name).slice(fixture(name).lastIndexOf('Requesting permission for:'))
      expect(command).not.toContain('git push')
      const { question, rows } = asked(fixture(name))
      expect(question).toMatch(/^Not the whole command\b/)
      expect(rows.map((row) => [row.number, row.onComputer ?? false])).toEqual([['1', true], ['2', true], ['3', true], ['4', false]])
      expect(rows[3].label).toBe('No, cancel')
    })

  it.each(['permission-lines-80x30', 'permission-long-60x30'])('%s is whole, and is answered from anywhere', (name) => {
    const { question, rows } = asked(fixture(name))
    expect(question).not.toMatch(/not the whole/i)
    expect(rows.filter((row) => row.onComputer)).toEqual([])
  })
})

describe('the command on its own, as the dial shows it', () => {
  it.each([
    ['permission-80x30', 'echo hi', true],
    ['permission-lines-80x30', 'echo 1\necho 2\necho 3\necho 4', true],
    ['permission-low-pane-80x16', 'echo 1\necho 2\necho 3\necho 4...', false],
  ])('%s', (name, command, whole) => {
    expect(asked(fixture(name))).toMatchObject({ command, whole })
  })

  it('a question has none', () => {
    expect(asked(fixture('question-long-80x30'))).not.toHaveProperty('command')
  })
})

describe('a permission whose rows wrap', () => {
  it.each(['permission-60x30', 'permission-80x30', 'permission-100x30'])('%s is the card of a wide pane', (name) => {
    const { question, choices, multi, typeRow } = asked(fixture(name))
    expect({ question, multi, typeRow })
      .toEqual({ question: expect.stringMatching(/echo hi$/), multi: false, typeRow: null })
    expect(choices).toEqual(ALLOW('echo'))
    expect(legacyScreen('agy', fixture(name)).messageHold).toBe('permission_open')
  })

  it.each(['permission-long-60x30', 'permission-long-80x30', 'permission-long-100x30'])('%s shows the whole command, so what it ends with is seen', (name) => {
    expect(asked(fixture(name)).question)
      .toContain('for f in alpha beta gamma delta epsilon zeta eta theta iota kappa; do echo reading the file called $f in the folder; done && git push origin main')
  })

  // agy breaks after a `/`, around a `-` and inside a run longer than the row, with no space there: which it was is not on screen.
  it('where a space may be missing or added, agy\'s own rows are kept', () => {
    expect(asked(fixture('permission-hyphens-80x30')).question).toContain('git checkout feature/a-rather-long-branch-name-for-the-new-settings-page && npm run build --workspace=packages/interface-components --if-present')
    expect(asked(fixture('permission-hyphens-60x30')).question).toContain('git checkout feature/a-rather-long-branch-name-for-the-new-settings\n-page\n&& npm run build\n--workspace=packages/interface-components --if-present')
    expect(asked(fixture('permission-run-80x30')).question).toContain(`curl -fsS https://example.com/${'abcdefghij/'.repeat(4)}\n${'abcdefghij/'.repeat(6)}\n${'abcdefghij/'.repeat(4)}file.txt\n-o /tmp/work/file.txt`)
  })

  it('a command of several lines keeps them', () => {
    expect(asked(fixture('permission-lines-80x30')).question).toMatch(/echo 1\necho 2\necho 3\necho 4$/)
  })

  it('a message is refused at once, not after a wait for the screen to pass', () => {
    const { messageHold } = legacyScreen('agy', fixture('permission-80x30'))
    expect(messageHold).toBe('permission_open')
    expect(passingHold(messageHold!)).toBe(false)
  })
})

describe('a question whose rows wrap', () => {
  it.each(['question-long-60x30', 'question-long-80x30', 'question-long-100x30'])('%s is the card of a wide pane', (name) => {
    const { question, choices, multi } = asked(fixture(name))
    expect({ question, multi }).toEqual({ question: 'Which colour should the new button on the settings page have, and should it follow the theme the person picked?', multi: false })
    expect(choices).toEqual(['1. Red, as the other buttons on that page have today, whichever theme is picked', '2. Green, but only while the light theme is on, and the grey one otherwise'])
  })
})

describe('a question of several answers whose rows wrap', () => {
  it('is the card of a wide pane', () => {
    const { question, choices } = asked(fixture('question-multi-long-80x30'))
    expect(question).toBe('Which parts of the settings page should change in this pull request, and which should wait?')
    expect(choices).toEqual(['1. [ ] The buttons, with their colours and the words on them, on every platform', '2. [ ] The list of accounts', '3. [ ] The notices at the top, which are read by people who never open the rest'])
  })
})

describe('a screen that is not read for sure', () => {
  const without = (name: string, row: RegExp) => {
    const rows = fixture(name).split('\n'), plain = rows.map((line) => line.replace(/\u001b\[[0-9;:]*m/g, ''))
    const at = plain.findLastIndex((line) => row.test(line))
    expect(at, String(row)).toBeGreaterThanOrEqual(0)
    return rows.toSpliced(at, 1).join('\n')
  }
  it.each([
    ['a choice missing between two', 'permission-80x30', /^ {2}3\. /],
    ['the first choice gone', 'permission-80x30', /^> 1\. /],
    ['no keys under the choices', 'permission-80x30', /^ {2}↑\/↓ Navigate/],
    ['a cut command with a choice missing', 'permission-cut-100x30', /^ {2}3\. /],
    ['a cut command with no keys', 'permission-cut-100x30', /^ {2}↑\/↓ Navigate/],
    ['a cut command without its heading', 'permission-cut-100x30', /^Requesting permission for:/],
    ['a question without its heading', 'question-long-80x30', /^Question 1\/1/],
  ])('%s: no card, and nothing typed', (_what, name, row) => {
    const { question, messageHold } = legacyScreen('agy', without(name, row))
    expect(question).toBeNull()
    expect(messageHold).not.toBeNull()
  })

  it('a cut command agy asks for in words not known here is not approved from afar', () => {
    const { question, rows } = asked(without('permission-cut-100x30', /^Run this command\?/))
    expect(question).toMatch(/^Not the whole command\b/)
    expect(rows.map((row) => row.onComputer ?? false)).toEqual([true, true, true, false])
  })
})

/** A real screen with one of its rows drawn as [rows]. */
const withRows = (at: RegExp, rows: string[], name = 'permission-80x30') => fixture(name).split('\n')
  .flatMap((line) => at.test(line.replace(/\u001b\[[0-9;:]*m/g, '')) ? rows : [line]).join('\n')
const COMMAND = /^ {3}echo hi$/
const onComputer = (capture: string) => asked(capture).rows.map((row) => row.onComputer ?? false)

describe('a command that holds the words it is read by', () => {
  it.each([
    ['agy asks in other words', withRows(/^Run this command\?$/, ['Is this fine?'])],
    ['what agy asks', withRows(COMMAND, ['   cat notes', '   Run this command?', '   git push'])],
    ['its heading', withRows(COMMAND, ['   git push', 'Requesting permission for:', '   echo hi'])],
  ])('%s: not known whole, so not approved from afar', (_what, capture) => {
    expect(asked(capture).question).toMatch(/^Not the whole command\b/)
    expect(onComputer(capture)).toEqual([true, true, true, false])
  })

  it('the heading read is the first, so nothing of the command is left out', () => {
    expect(asked(withRows(COMMAND, ['   git push', 'Requesting permission for:', '   echo hi'])).question).toContain('git push')
  })
})

it('a row that ends in a slash may be a word agy broke', () => {
  expect(asked(withRows(COMMAND, ['   rm -rf build/', 'old'])).question).toMatch(/rm -rf build\/\nold$/)
})

it.each([
  ['choices', withRows(/^ {2}2\. /, ['    something else', '  2. Yes'])],
  ['a question', withRows(/^Question 1\/1/, ['Question 1/1: Which one?', '   something else'], 'question-long-80x30')],
])('a row of another kind among %s: no card', (_what, capture) => {
  expect(legacyScreen('agy', capture).question).toBeNull()
})

describe('a key agy broke over two rows', () => {
  const KEY = `sk-ant-api03-${'aB3dE6gH9k'.repeat(9)}`


  it('is not shown in part in the command, which then is not whole', () => {
    const { question, rows, command } = asked(withRows(/^ {3}echo hi$/, ['   curl -H', KEY.slice(0, 74), KEY.slice(74), '&& git push']))
    expect(question).toBe('Not the whole command: Approve Requesting permission for: curl …')
    expect(rows.map((row) => row.onComputer ?? false)).toEqual([true, true, true, false])
    expect(command).toBe('curl …')
  })

  it('is not shown in part where agy cuts the command inside it', () => {
    const { question } = asked(withRows(COMMAND, [`   curl -H ${KEY.slice(0, 24)}...`]))
    expect(question).toBe('Not the whole command: Approve Requesting permission for: curl -H …')
  })

  it('is not shown in part in a choice', () => {
    const { rows } = asked(withRows(/^ {2}2\. /, ["  2. Yes, and always allow commands that start with 'curl", KEY.slice(0, 74), KEY.slice(74)]))
    expect(rows[1].label).toBe("Yes, and always allow commands that start with …")
  })

  /** agy's wrap as measured (1.6.3): at a space, and a word longer than a row in rows of its own, broken at their end. */
  const wrap = (words: string, width: number): string[] => {
    const rows = ['']
    for (const word of words.split(' ')) {
      if (word.length > width) {
        for (let at = 0; at < word.length; at += width) rows.push(word.slice(at, at + width))
        rows.push('')
      } else if (rows.at(-1) && rows.at(-1)!.length + 1 + word.length > width) rows.push(word)
      else rows[rows.length - 1] += `${rows.at(-1) && ' '}${word}`
    }
    return rows.filter((row) => row)
  }
  const BODY = 'aB3dE6gH9kLmN0pQrS7tUvWx'.repeat(6)
  const KEYS: Array<[string, string, string]> = [
    ['sk-ant-', '', `sk-ant-api03-${BODY.slice(0, 90)}`], ['sk-proj-', '', `sk-proj-${BODY}`], ['ghp_', '', `ghp_${BODY.slice(0, 36)}`],
    ['Bearer', 'Bearer ', BODY.slice(0, 60)], ['TOKEN=', 'export TOKEN=', BODY.slice(0, 48)]]

  // The shared cut for broken keys is not used for agy (lib/legacyScreen.ts), so this holds its reader to it.
  it.each(KEYS)('%s: no part of it is shown, at any width and place, in the command, a choice or a question', (_name, lead, key) => {
    const secret = key.replace(/^(?:sk-ant-api03-|sk-proj-|ghp_)/, '')
    const parts = Array.from({ length: secret.length - 7 }, (_, at) => secret.slice(at, at + 8))
    for (let width = 34; width <= 114; width += 8) for (let pad = 0; pad < 60; pad += 5) {
      const words = `curl ${'x'.repeat(pad)} ${lead}${key} https://example.com && git push`
      const [first, ...rest] = wrap(words, width)
      const command = withRows(COMMAND, [`   ${first}`, ...rest])
      for (const capture of [command, withRows(/^ {2}2\. /, [`  2. ${first}`, ...rest]), withRows(/^Question 1\/1/, [`Question 1/1: ${first}`, ...rest], 'question-long-100x30')]) {
        const shown = JSON.stringify(asked(capture)).replace(/\\n| /g, '')
        expect(parts.filter((part) => shown.includes(part)), `${width} wide, after ${pad}`).toEqual([])
      }
      const { question } = asked(command)
      expect(question.startsWith('Not the whole command: ') || question.endsWith(' git push') || question.endsWith('\ngit push'), question).toBe(true)
    }
  })
})
