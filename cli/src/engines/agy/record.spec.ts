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

  // The screen alone could not tell these from a start that a command draws.
  it.each(['permission-status-line-80x30', 'permission-after-questions-80x44'])('comes back on %s', (name) => {
    const { command } = card(fixture(name))
    expect(card(fixture(name), [command!])).toEqual({ command, ...yes })
  })

  it.each(['\u001b[8m', '\u001b]0;', '\r', '\b', '\t', '\u00a0', '\u3164', '\u200b', '\u202e', '\ue000'])('is not there for a command holding %j', (letter) => {
    expect(card(fixture('permission-80x30'), [`echo${letter} hi`])).toMatchObject(no)
    expect(card(fixture('permission-80x30'), [`echo hi${letter}`])).toMatchObject(no)
  })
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

  it('has a key of it masked', () => {
    const key = `sk-ant-api03-${'aB3dE5fG7h'.repeat(9)}AA`
    const capture = fixture('permission-lines-hidden-80x30')
    const shown = card(capture).command!.split('\n').slice(0, -1).join('\n')
    expect(card(capture, [`${shown}\nexport KEY=${key}`]).command).toBe(`${shown}\nexport KEY=[secret]`)
  })

  it('stays the screen\'s when the record\'s is too long for a card', () => {
    const capture = fixture('permission-lines-hidden-80x30')
    const { command } = card(capture)
    const shown = command!.split('\n').slice(0, -1).join('\n')
    expect(card(capture, [`${shown}\n${'x'.repeat(20_000)}`]).command).toBe(command)
  })
})
