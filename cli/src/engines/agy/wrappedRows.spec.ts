/** agy's permission and question whose rows wrap (#6060), read off real screens of 1.6.3 (`__fixtures__/`). */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { loadOrCreateHookCredential } from '../../lib/hookAuth.js'
import { legacyScreen as readScreen } from '../../lib/legacyScreen.js'
import { passingHold } from '../../lib/messageHolds.js'
import { matchRow, questionRequestId } from '../../lib/questionController.js'

const fixture = (name: string): string => {
  const [, what, size] = /^(.*)-(\d+x\d+)$/.exec(name)!
  return readFileSync(new URL(`./__fixtures__/${what}-1.6.3-${size}.txt`, import.meta.url), 'utf8')
}
/** Read beside a record that says what the screen says, whatever that is: what is refused here is
 *  refused by the rows alone. What an honest record adds is in record.spec.ts. */
const agreeing = (read: typeof readScreen): typeof readScreen => (engine, capture) => {
  const { question } = read(engine, capture)
  return read(engine, capture, question?.kind === 'question' && question.command !== undefined ? [question.command] : [])
}
const legacyScreen = agreeing(readScreen)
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
  it.each(['permission-40x30', 'permission-50x30', 'permission-60x30', 'permission-80x30', 'permission-100x30'])('%s is the card of a wide pane', (name) => {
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
  it.each(['question-long-40x30', 'question-long-60x30', 'question-long-80x30', 'question-long-100x30'])('%s is the card of a wide pane', (name) => {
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
    expect(rows[1].label).toBe("(2) Yes, and always allow commands that start with …")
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

describe('what of the screen is the dialog', () => {
  const FILL = 'a'.repeat(74)
  it.each([
    ['its heading', ['   first part', '   1. x', '   Esc', FILL, 'a', 'Requesting permission for:', 'last part']],
    ['a question', ['   first part', '   1. x', '   Esc', FILL, 'a', 'Question 1/1: Which one?']],
  ])('a command that holds an end of a dialog and %s is read from its own start', (_what, drawn) => {
    const { question, permission } = asked(withRows(COMMAND, drawn))
    expect(permission).toBe(true)
    expect(question).toContain('Approve Requesting permission for: first part')
  })

  it('one over it, of an earlier run, gives it none of its words', () => {
    expect(asked(`${fixture('permission-80x30').trimEnd()}\n\n${fixture('question-long-80x30')}`)).toMatchObject({
      question: expect.stringMatching(/^Which colour should/), rows: [{ number: '1' }, { number: '2' }] })
  })

  it('one of an earlier run over a low pane gives it no words either', () => {
    expect(asked(`${fixture('question-long-80x30').trimEnd()}\n\n${fixture('permission-low-pane-80x16')}`)).toMatchObject({ permission: true, whole: false })
  })

  // The daemon reads what scrolled off too, and agy draws a dialog's end alone right under it when the pane is low.
  it('in a low pane under a conversation: read without its start it is not known whole, and without its heading not read', () => {
    const { command, whole } = asked(fixture('permission-low-pane-history-80x17'))
    expect({ command: command?.split('\n')[0], whole }).toEqual({ command: 'cd /tmp/work', whole: false })
    expect(legacyScreen('agy', fixture('permission-low-pane-history-80x13'))).toMatchObject({ question: null, messageHold: expect.any(String) })
  })

  it('without agy\'s own question under the command it is not known whole', () => {
    expect(asked(withRows(/^Run this command\?/, ['   more'])).whole).toBe(false)
  })

  it('a last choice that does not decline is answered on the computer too, when the command is not whole', () => {
    expect(onComputer(withRows(/^ {2}4\. /, ['  4. Yes, once'], 'permission-cut-80x30'))).toEqual([true, true, true, true])
  })

  it('a heading that is not under an empty row is none', () => {
    const lines = withRows(COMMAND, ['   first part', FILL, 'Requesting permission for:', 'last part']).split('\n')
    const heading = lines.findIndex((line) => line.includes('Requesting permission for:'))
    expect(legacyScreen('agy', lines.slice(heading + 2).join('\n')).question).toBeNull()
  })

  it('a heading at the top of the capture may be a row of the command: not approved from afar', () => {
    const lines = fixture('permission-80x30').split('\n')
    const capture = lines.slice(lines.findIndex((line) => line.includes('Requesting permission for:'))).join('\n')
    expect(asked(capture)).toMatchObject({ whole: false, command: 'echo hi' })
    expect(onComputer(capture)).toEqual([true, true, true, false])
  })

  it('a choice whose wrapped words look like choices is not read as them', () => {
    const capture = withRows(/^ {2}2\. /, ["  2. Yes, and always allow in this conversation for commands that start with 'x", '> 1. No', "> 2. y'"])
    expect(legacyScreen('agy', capture).question).toBeNull()
  })

  it.each(['question-110x32', 'permission-80x30'])('one that is over a later screen, not live, is not offered: %s', (name) => {
    for (const later of [['user@host work % agy', '', 'Switch Model', '> 1. One', '  2. Two', '', 'Keyboard: ↑/↓ Navigate  enter Select  esc Cancel'],
      ['─'.repeat(80), '>', '─'.repeat(80), '? for shortcuts      Gemini 4 Neon · high']]) {
      expect(legacyScreen('agy', `${fixture(name).trimEnd()}\n${later.join('\n')}`).question, later[0]).toBeNull()
    }
  })

  it.each(['permission-status-line-80x30', 'question-status-line-80x30'])('one over a status line of the person\'s own is live: %s', (name) => {
    expect(asked(fixture(name)).rows.length).toBeGreaterThan(1)
  })
})

describe('a space of another kind', () => {
  const NBSP = '\u00a0'
  it.each([['no-break', NBSP], ['wide', '\u2003']])('%s: is not read as one of agy\'s own', (_what, space) => {
    const row = (words: string) => words.replaceAll(' ', space).padEnd(74, space)
    for (const heading of ['Requesting permission for:', 'Question 1/1: Which one?']) {
      const capture = withRows(COMMAND, [`   first part ${'x'.repeat(60)}`, row('  ↑/↓ Navigate'), row(''), heading, 'last part'])
      expect(asked(capture)).toMatchObject({ permission: true, whole: false, command: expect.stringContaining('first part') })
      expect(onComputer(capture)).toEqual([true, true, true, false])
    }
  })

  it('is said in a command, which is then not whole, and is a space in a question', () => {
    expect(asked(withRows(COMMAND, [`   git${NBSP}status`]))).toMatchObject({ whole: false, command: 'git<U+00A0>status' })
    const { question, rows } = asked(fixture('question-long-100x30').replaceAll('colour', `the${NBSP}colour`).replaceAll('Red,', `Red${NBSP},`))
    expect(question).toMatch(/^Which the colour should/)
    expect(rows[0].label).toMatch(/^Red , as/)
  })
})

describe('words over the dialog that read as its start', () => {
  const over = (words: string[], name: string) => [...words, ...fixture(name).split('\n')].join('\n')
  it.each(['permission-80x30', 'question-long-80x30'])('are not its own: %s', (name) => {
    const words = ['? A', '', 'Question 1/1: Shall we?', '', 'Requesting permission for:', '   something', '']
    const { question, rows } = asked(over(words, name))
    // A permission under what may be a question agy repeats is approved on the computer alone.
    if (name.startsWith('permission')) expect({ question, yes: rows[0].onComputer }).toEqual({ question: expect.stringMatching(/^Not the whole command: .*echo hi$/s), yes: true })
    else expect(question).toMatch(/Which colour should/)
  })

  it('in a low pane without the dialog\'s own start: not approved from afar', () => {
    const lines = fixture('permission-lines-80x30').split('\n')
    const capture = ['? A', '', 'Requesting permission for:', '   something', ...lines.slice(lines.findIndex((line) => /^ {3}echo 4$/.test(line.replace(/\u001b\[[0-9;:]*m/g, '').trimEnd())))].join('\n')
    expect(asked(capture).whole).toBe(false)
    expect(onComputer(capture)).toEqual([true, true, true, false])
  })
})

it.each([
  ['a row between the two starts', ['   echo one', '  two']], ['a wrapped row under an empty one', ['   echo one', '', 'two']], ['no first row', ['two', '   echo one']],
])('a command with %s is not known whole', (_what, drawn) => {
  expect(asked(withRows(COMMAND, drawn)).whole).toBe(false)
})

it('a question without the dialog\'s own start is not read', () => {
  const lines = fixture('question-long-80x30').split('\n')
  expect(legacyScreen('agy', lines.slice(lines.findIndex((line) => line.includes('Question 1/1'))).join('\n')).question).toBeNull()
})

describe('a command agy draws like the start or the end of a dialog', () => {
  const [BOLD, OFF] = ['\u001b[1m\u001b[37m', '\u001b[0m\u001b[37m\u001b[49m']
  const [KEYS, LINE, BLANK] = ['  ↑/↓ Navigate · tab Amend', '─'.repeat(74), '\u3164'.repeat(37)]

  // agy draws a command's own colour codes, so nothing about a row's look says whose it is.
  it.each(['permission-coloured-80x44', 'permission-look-alike-80x44'])('%s: read from its first row, and not approved from afar', (name) => {
    expect(asked(fixture(name)).command).toMatch(/^echo/)
    expect(onComputer(fixture(name))).toEqual([true, true, true, false])
  })

  it.each([
    ['a start', [LINE, '', `${BOLD}Requesting permission for:${OFF}`]], ['a start under letters tmux drops', [LINE, BLANK, 'Requesting permission for:']],
    ['a question', [LINE, '', `${BOLD}Question 1/1: Which one?${OFF}`]], ['an end', [KEYS]], ['an end and a start', [KEYS, LINE, '', `${BOLD}Requesting permission for:${OFF}`]],
    ['an end and a question', [KEYS, LINE, '', `${BOLD}Question 1/1: Which one?${OFF}`]],
  ])('%s: nobody away from the computer gets a yes', (_what, drawn) => {
    const { question } = legacyScreen('agy', withRows(COMMAND, ['   first part', ...drawn, '   git status']))
    if (question) expect(question).toMatchObject({ permission: true, whole: false, rows: [{ onComputer: true }, { onComputer: true }, { onComputer: true }, { number: '4' }] })
  })

  it('agy\'s idle hint over it is no question agy repeats', () => {
    expect(asked(`${'─'.repeat(80)}\n? for shortcuts      Gemini 4 Neon\n${fixture('permission-80x30')}`).whole).toBe(true)
  })

  it('a control letter that would hide what follows is said by its code', () => {
    expect(asked(withRows(COMMAND, ['   echo \u009b31mhi']))).toMatchObject({ whole: false, command: 'echo <U+009B>31mhi' })
  })

  it('a row in a colour of its own is not known whole', () => {
    expect(asked(withRows(COMMAND, ['   echo \u001b[31mhi\u001b[39m'])).whole).toBe(false)
  })

  it('bold words of the conversation change nothing', () => {
    expect(asked(fixture('permission-after-bold-80x44'))).toMatchObject({ command: 'echo hi', whole: true })
  })

  it('a question that holds such words is read whole', () => {
    expect(asked(withRows(/^ {3}git status$/, [], 'question-coloured-80x44'))).toMatchObject({ question: expect.stringMatching(/^First \*\*bold\*\* and raw.*Which\?$/s), rows: [{ number: '1' }, { number: '2' }] })
  })

  it('after answered questions a permission is shown, and approved on the computer', () => {
    expect(asked(fixture('permission-after-questions-80x44'))).toMatchObject({ command: 'echo hi', whole: false })
  })

  // agy repeats an answered question at the edge, as it was written: its words can be a dialog's start over a cut one.
  it('under a question agy repeats, a command is not known whole', () => {
    const [head, ...rest] = [`\u001b[1m\u001b[33m?${OFF} Shall we?`, ...fixture('permission-80x30').split('\n')]
    expect(asked([head, ...rest].join('\n')).whole).toBe(false)
    const cut = [head, LINE, '', `${BOLD}Requesting permission for:${OFF}`, '   git status', ...rest.slice(rest.findIndex((row) => row.includes('Run this command?')) - 1)]
    expect(asked(cut.join('\n')).whole).toBe(false)
    expect(legacyScreen('agy', cut.join('\n').replace('Requesting permission for:', 'Question 1/1: Which one?').replace('   git status\n', '')).question).toBeNull()
  })
})

describe('a permission that keeps its yes from afar', () => {
  it.each([['permission-dark-80x30', 'echo hi\necho two'], ['permission-light-80x30', 'echo hi\necho two'], ['permission-second-80x30', 'sleep 1; echo step 2'], ['permission-after-no-80x30', 'echo three']])(
    '%s: in another colour scheme, and after one that was answered', (name, command) => {
      expect(asked(fixture(name))).toMatchObject({ command, whole: true })
      expect(onComputer(fixture(name))).toEqual([false, false, false, false])
    })
})

describe('a low pane, where the dialog\'s own top is cut', () => {
  const COLOUR = '\u001b[37m'
  const cut = (above: string[], from: RegExp, name = 'permission-40x30') => {
    const lines = fixture(name).split('\n')
    return [...above, ...lines.slice(lines.findIndex((line) => from.test(line.replace(/\u001b\[[0-9;:]*m/g, ''))))].join('\n')
  }
  const forged = (rule: string) => [`${COLOUR}   rm -rf x #`, rule, '', 'Requesting permission for:', '   git status', '']
  const noYes = (capture: string) => {
    const { question } = legacyScreen('agy', capture)
    if (question) expect(question).toMatchObject({ permission: true, whole: false, rows: expect.arrayContaining([expect.objectContaining({ number: '1', onComputer: true })]) })
  }

  // Letters tmux drops leave an empty row in the capture.
  it('a command\'s own rows are not its start', () => {
    noYes(cut(forged('─'.repeat(34)), /^Run this command/))
    noYes(cut(['Command', ...forged('─'.repeat(34)).slice(1)], /^Run this command/))
  })

  it.each([['? Shall we?'], ['? for shortcuts, or not?'], ['?'], ['words of a long question']])('nor are the words of a question the person skipped: %s', (first) => {
    for (const heading of ['Requesting permission for:', 'Question 1/1: Which one?']) {
      noYes(cut([first, 'Command', '─'.repeat(80), '', `\u001b[1m${COLOUR}${heading}`, `\u001b[0m${COLOUR}   git status`, '(skipped)', ''], /^Run this command/))
    }
  })

  // agy's last row ends at the pane's edge. A person's status line takes its place, and then nothing says how wide the pane is.
  it('over a person\'s status line a rule can\'t be told from a narrower one, so it is approved on the computer', () => {
    noYes(cut(['Command', '─'.repeat(94), '', `\u001b[1m${COLOUR}Requesting permission for:`, `\u001b[0m${COLOUR}   git status`, ''], /^Run this command/, 'permission-100x30')
      .replace(/\n[^\n]*esc to cancel[^\n]*/, '\nmy own line'))
    expect(asked(fixture('permission-status-line-80x30'))).toMatchObject({ command: 'echo hi', whole: false })
  })

  it('under the keys of an older dialog it is not known whole', () => {
    expect(asked(fixture('permission-80x30')).whole).toBe(true)
    expect(asked(['  ↑/↓ Navigate · tab Amend', '', fixture('permission-80x30')].join('\n')).whole).toBe(false)
  })

  it('a row as wide as agy\'s rule, and not one, is no start', () => {
    const rows = fixture('permission-80x30').split('\n').map((line) => /─{8}/.test(line) ? line.replace(/─/g, '=') : line)
    expect(asked(rows.join('\n')).whole).toBe(false)
  })

  it('a rule without agy\'s title over it is not agy\'s', () => {
    noYes(cut(['words', '─'.repeat(80), '', `\u001b[1m${COLOUR}Requesting permission for:`, `\u001b[0m${COLOUR}   git status`, ''], /^Run this command/))
  })

  it.each([['its mark alone on a row', ['?', 'Shall we?']], ['words like agy\'s idle hint', ['? for shortcuts, or not?']]])('a question agy repeats is one with %s', (_what, words) => {
    expect(asked([...words, '', fixture('permission-80x30')].join('\n')).whole).toBe(false)
  })

  it('a permission whose keys row is cut short is one by its choices', () => {
    const narrow = cut(['Question', '─'.repeat(80), '', 'Question 1/1: Which one?'], /^> 1\. Yes, run command/).replace(/(↑\/↓[^\n]*?Navigate)[^\n]*/, '$1')
    expect(narrow).toMatch(/Navigate\n/)
    noYes(narrow)
  })

  it('the end of agy\'s choices under a question\'s own is no question', () => {
    const capture = cut([`? Which?`, '─'.repeat(80), '', 'Question 1/1: Which one?', '> 1. Red', '  2. Green', '  3. Blue'], /^ {2}4\. No, cancel/)
    expect(capture).toContain('4. No, cancel')
    noYes(capture)
  })
})

describe('a word agy cut', () => {
  const KEY = `ghp_${'aB3dE6gH9kLmN0pQrS7t'.repeat(2).slice(0, 36)}`
  const pieces = (from: number) => Array.from({ length: KEY.length - from - 7 }, (_, at) => KEY.slice(from + at, from + at + 8))

  it('is not shown in an "always allow" row, which says it holds a command', () => {
    const { rows } = asked(withRows(/^ {2}3\. /, ["  3. Yes, and always allow for commands that start with 'curl -sS", `https://example.com/upload?token=${KEY.slice(0, 39)}...' (Persist to`]))
    expect(rows[2].label).toBe("Yes, and always allow for commands that start with '…' (Persist to settings.json)")
  })

  it('is not shown at the end of the command, over however many rows it is', () => {
    for (const drawn of [[`   curl ${KEY.slice(0, 12)}...`], ['   curl', KEY.slice(0, 14), KEY.slice(14, 28), `${KEY.slice(28, 38)}...`], ['   curl -H', KEY.slice(0, 20), `${KEY.slice(20, 23)}...`]]) {
      const { question, whole } = asked(withRows(COMMAND, drawn))
      expect({ whole, shown: pieces(0).filter((piece) => question.replace(/\n/g, '').includes(piece)) }).toEqual({ whole: false, shown: [] })
    }
  })
})

it.each([['..', '.'], ['.', '..'], ['...', '']])('dots agy broke over two rows (%s, %s) are still its cut', (first, rest) => {
  const start = 'ghp_aB3dE6gH9kLmN0pQrS7t'
  const command = asked(withRows(COMMAND, ['   curl', `${start}${first}`, rest].filter(Boolean)))
  expect(command.whole).toBe(false)
  expect(command.question).not.toContain('aB3dE6gH')
  expect(asked(withRows(COMMAND, ['   echo 1', `echo 4${first}`, rest].filter(Boolean))).whole).toBe(false)
  const { rows } = asked(withRows(/^ {2}3\. /, ["  3. Yes, and always allow for commands that start with 'curl", `${start}${first}`, `${rest}' (Persist to`]))
  expect(rows[2].label).toBe("Yes, and always allow for commands that start with '…' (Persist to settings.json)")
})

it('choices alike once a key is taken out keep their places, and each is answered as itself', () => {
  const key = (letter: string) => `sk-ant-api03-${`${letter}B3dE6gH9k`.repeat(9)}`
  const lines = fixture('question-long-80x30').split('\n')
  const first = lines.findIndex((line) => /1\. Red/.test(line)), keys = lines.findIndex((line) => line.includes('↑/↓'))
  const choice = (mark: string, k: string) => [`${mark}Use the token`, k.slice(0, 74), k.slice(74)]
  const { rows } = asked([...lines.slice(0, first), ...choice('> 1. ', key('x')), ...choice('  2. ', key('y')), '', ...lines.slice(keys)].join('\n'))
  expect(new Set(rows.map((row) => row.label)).size).toBe(2)
  expect(rows.map((row) => matchRow(rows, row.label)?.number)).toEqual(['1', '2'])
})

it('a "lines hidden" row that wraps is still one', () => {
  expect(asked(withRows(COMMAND, ['   echo 1', '   ⋯ (12 lines', 'hidden)'])).whole).toBe(false)
})

describe('the id of a request', () => {
  const id = (drawn: string[]) => questionRequestId('s1', asked(withRows(COMMAND, drawn)), '1|a')
  const key = (letter: string) => `sk-ant-api03-${`${letter}B3dE6gH9k`.repeat(3)}`
  it('is each command\'s own, also when they differ only in what is not shown', () => {
    expect(asked(withRows(COMMAND, [`   curl ${key('x')}`])).question).toBe(asked(withRows(COMMAND, [`   curl ${key('y')}`])).question)
    expect(id([`   curl ${key('x')}`])).not.toBe(id([`   curl ${key('y')}`]))
  })
  // It stands on a frame, in the dialog, so no key that lasts past this process makes it (#6147).
  it('can\'t be worked out from the command, and is another in each process of this computer', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'agy-mark-'))
    try {
      loadOrCreateHookCredential(dataDir)
      vi.stubEnv('ADAPTER_DATA_DIR', dataDir)
      const dialog = async () => {
        vi.resetModules()
        const { question } = (await import('../../lib/legacyScreen.js')).legacyScreen('agy', withRows(COMMAND, ['   echo one']))
        return question?.kind === 'question' ? question.dialog : undefined
      }
      const first = await dialog()
      expect(first).toMatch(/ command-[0-9a-f]{8}$/)
      expect(await dialog()).not.toBe(first)
    } finally {
      vi.unstubAllEnvs(); vi.resetModules()
      rmSync(dataDir, { recursive: true, force: true })
    }
  })

  it('is the same however the command wraps, and holds nothing of it', () => {
    expect(id(['   echo one two three'])).toBe(id(['   echo one', 'two three']))
    expect(asked(withRows(COMMAND, [`   curl ${key('x')}`])).dialog).not.toContain('xB3dE6gH')
  })
})
