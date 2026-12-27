/** An agy permission against agy's own record of the command that waits (#6072): a yes from afar needs both to say the same. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { legacyScreen } from '../../lib/legacyScreen.js'

const fixture = (name: string): string => {
  const [, what, size] = /^(.*)-(\d+x\d+)$/.exec(name)!
  return readFileSync(new URL(`./__fixtures__/${what}-1.6.3-${size}.txt`, import.meta.url), 'utf8')
}
const card = (capture: string, waiting?: readonly string[] | null) => {
  const { question } = legacyScreen('agy', capture, waiting)
  if (question?.kind !== 'question') throw new Error('no question read')
  return { command: question.command, whole: question.whole, afar: !question.rows[0].onComputer }
}
const no = { whole: false, afar: false }, yes = { whole: true, afar: true }

describe('a yes from afar', () => {
  it('is there when the record has the command on the screen', () => {
    expect(card(fixture('permission-80x30'), ['echo hi'])).toEqual({ command: 'echo hi', ...yes })
    expect(card(fixture('permission-lines-80x30'), ['echo 1\necho 2\necho 3\necho 4'])).toEqual({ command: 'echo 1\necho 2\necho 3\necho 4', ...yes })
  })

  it.each([['no record', null], ['no record asked for', undefined], ['no command waiting', []], ['another command', ['echo ho']],
    ['more than the screen shows', ['echo hi && git push']], ['less than it shows', ['echo']]])('is not there with %s', (_, waiting) => {
    expect(card(fixture('permission-80x30'), waiting)).toEqual({ command: 'echo hi', ...no })
  })

  // agy asks about one of them, and in a low pane its rows can read as the other's.
  it('is not there while another command waits too', () => {
    expect(card(fixture('permission-80x30'), ['echo ho', 'echo hi'])).toEqual({ command: 'echo hi', ...no })
    expect(card(fixture('permission-80x30'), ['echo hi', 'echo  hi'])).toMatchObject(no)
    expect(card(fixture('permission-80x30'), ['echo hi', 'echo hi'])).toMatchObject(yes)
  })

  // The record gives no yes that the rows alone wouldn't.
  it.each(['permission-status-line-80x30', 'permission-after-questions-80x44', 'permission-dots-80x30', 'permission-lines-hidden-80x30'])('is not there on %s, whatever the record says', (name) => {
    const { command } = card(fixture(name))
    expect(card(fixture(name), [command!])).toMatchObject(no)
  })

  it.each(['\u001b[8m', '\u001b]0;', '\r', '\b', '\t', '\u00a0', '\u3164', '\u200b', '\u202e', '\ue000'])('is not there for a command holding %j', (letter) => {
    expect(card(fixture('permission-80x30'), [`echo${letter} hi`])).toMatchObject(no)
    expect(card(fixture('permission-80x30'), [`echo hi${letter}`])).toMatchObject(no)
  })
})

// The card is made again as its words are masked, off its bare rows.
it('a card not known whole stays so once it is masked, with only its No free', () => {
  for (const [name, waiting] of [['permission-80x30', null], ['permission-lines-hidden-80x30', null], ['permission-80x30', ['echo ho', 'echo hi']]] as const) {
    const { question } = legacyScreen('agy', fixture(name), waiting)
    expect(question).toMatchObject({ whole: false, question: expect.stringMatching(/^Not the whole command: /), mark: expect.stringMatching(/^[0-9a-f]{8}$/) })
    if (question?.kind === 'question') expect(question.rows.map((row) => row.onComputer ?? false)).toEqual([true, true, true, false])
  }
})

describe('the command on the card', () => {
  it('is the record\'s, with its own spaces', () => {
    expect(card(fixture('permission-80x30'), ['echo   hi'])).toEqual({ command: 'echo   hi', ...yes })
  })

  it('is the record\'s whole one where agy hides its end, and is still approved on the computer', () => {
    const shown = card(fixture('permission-lines-hidden-80x30')).command!.split('\n').slice(0, -1).join('\n')
    const command = `${shown}\necho more\ngit push origin main --force`
    expect(card(fixture('permission-lines-hidden-80x30'), [command])).toEqual({ command, ...no })
  })

  it('has the record\'s lines of one word each as they are', () => {
    const capture = fixture('permission-lines-hidden-80x30')
    const shown = card(capture).command!.split('\n').slice(0, -1).join('\n')
    const command = `${shown}\ncat > deps.txt <<EOF\n${['react', 'vue3', 'D3', 'express', 'zod4', 'next13', 'webpack5', 'jQuery3', 'mobx6'].join('\n')}\nEOF\nnpm install`
    expect(card(capture, [command])).toEqual({ command, ...no })
  })

  it('has a key of it masked', () => {
    const key = `sk-ant-api03-${'aB3dE5fG7h'.repeat(9)}AA`
    const capture = fixture('permission-lines-hidden-80x30')
    const shown = card(capture).command!.split('\n').slice(0, -1).join('\n')
    expect(card(capture, [`${shown}\nexport KEY=${key}`]).command).toBe(`${shown}\nexport KEY=[secret]`)
  })

  it('has a key of several rows masked as one, and is approved on the computer', () => {
    const row = 'aB3dE5fG7hJ9kLmN'.repeat(4)
    const key = `-----BEGIN PRIVATE KEY-----\n${row}\n${row}\n-----END PRIVATE KEY-----`
    const capture = fixture('permission-lines-hidden-80x30')
    const shown = card(capture).command!.split('\n').slice(0, -1).join('\n')
    const read = card(capture, [`${shown}\n${key}\nmake`])
    expect(read.command).toBe(`${shown}\n[secret]\nmake`)
    const short = fixture('permission-80x30').replaceAll('echo hi', 'echo ://a:bcdefgh@')
    expect(card(short, ['echo ://a:bcdefgh@'])).toEqual({ command: 'echo ://a:[secret]@', ...no })
  })

  it('stays the screen\'s when the record\'s is too long for a card', () => {
    const capture = fixture('permission-lines-hidden-80x30')
    const { command } = card(capture)
    const shown = command!.split('\n').slice(0, -1).join('\n')
    expect(card(capture, [`${shown}\n${'x'.repeat(20_000)}`]).command).toBe(command)
  })
})

it('two commands with the same letters are two requests', () => {
  const dialog = (command: string) => {
    const { question } = legacyScreen('agy', fixture('permission-80x30'), [command])
    return question?.kind === 'question' ? question.dialog : null
  }
  expect(dialog('echo hi')).toBe(dialog('echo hi'))
  expect(dialog('echo\nhi')).not.toBe(dialog('echo hi'))
})
