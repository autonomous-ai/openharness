import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { legacyScreen } from '../../lib/legacyScreen.js'

/** What a Stop reads of OpenCode's and Kilo's own turn (#6216), on real screens; one made from them says so. */
describe.each([['opencode', '1.19.6'], ['kilo', '7.11.3']] as const)('%s\'s own turn, as a Stop reads it', (engine, version) => {
  const shot = (name: string, of = `${version}-80x24`) => readFileSync(new URL(`../${engine}/__fixtures__/${name}-${of}.txt`, import.meta.url), 'utf8')
  const shared = (name: string) => readFileSync(new URL(`../../lib/__fixtures__/${name}-${engine}.txt`, import.meta.url), 'utf8')
  const turn = (capture: string) => legacyScreen(engine, capture).turn

  it('is drawn while its footer names the key that ends it, words in the box or not', () => {
    expect([turn(shot('working')), turn(shot('working-draft'))]).toEqual([{ drawn: true }, { drawn: true }])
    expect(turn(shot('again-draft'))).toEqual({ drawn: true, again: true })
  })

  it('is over where its footer names none, in a new one too', () => {
    expect(turn(shot('stopped-draft'))).toEqual({ drawn: false })
    expect(turn(shot('stopped-draft').replace('half a made-up sentence', ' '.repeat(23)))).toEqual({ drawn: false, empty: true })
  })

  // Past 120 columns it draws one more column beside the box, its version on the footer's row or the dialog's last.
  it('is told beside its side column too', () => {
    const wide = `${version}-160x40`
    expect([turn(shot('working', wide)), turn(shot('stopped', wide))]).toEqual([{ drawn: true }, { drawn: false, empty: true }])
    expect([turn(shot('question', wide)), turn(shot('permission', wide))]).toEqual([{ drawn: true }, engine === 'opencode' ? { drawn: true } : undefined])
  })

  // In a narrow pane its footer wraps in columns, words run into each other: the bar before the key's name stays whole.
  it('is told in a narrow pane by the bar before its key', () => {
    const narrow = `${version}-45x24`
    expect(['working', 'again', 'stopped'].map((name) => turn(shot(name, narrow)))).toEqual([{ drawn: true }, { drawn: true, again: true }, { drawn: false, empty: true }])
    // Made from the capture: a bar cut short, or one with another word behind it.
    expect(turn(shot('working', narrow).replace('⬝', ''))).toBeUndefined()
    expect(turn(shot('working', narrow).replace('esc', 'tab'))).toBeUndefined()
  })

  // Made from the captures. A footer may take more rows, or lose its end, in a narrow pane.
  it('is at work by a footer of any height, and over by a whole one alone', () => {
    const under = (row: string, ...rows: string[]) => shot('stopped-draft').replace(/^.*commands.*$/m, [...rows, row].join('\n'))
    const idle = '                                                      15 (0%)  ctrl+p commands'
    expect(turn(under(idle, '   ⬝⬝■■ a made-up status   esc', '   over rows', '   and more', '   and more', '   interrupt'))).toEqual({ drawn: true })
    expect(turn(under(idle, '   a made-up status', '   over rows', '   and more'))).toBeUndefined()
    expect(turn(under(`${idle} and mor`))).toBeUndefined()
    expect(turn(under(idle, '   ⬝⬝■■ a made-up status   esc', '   interr'))).toBeUndefined()
    expect(turn(under(idle, '   a made-up status   es'))).toBeUndefined()
  })

  // Made from the capture: the conversation's own words, with no box under them, or a list in its place.
  it('is told by its box alone, the last thing on the screen', () => {
    const rows = shot('working').split('\n'), box = rows.findLastIndex((row) => row.includes('╹▀'))
    expect(turn(rows.with(box - 1, '  a made-up row').join('\n'))).toBeUndefined()
    expect(turn(`${shot('working').trimEnd()}\n\n  A made-up list\n  1. One`)).toBeUndefined()
    expect(turn(`${shot('stopped-draft').trimEnd()}\n\n  A made-up list\n  1. One`)).toBeUndefined()
    // A new one draws more under its box, and has no turn to tell of.
    expect(turn(shot('first'))).toBeUndefined()
  })

  // Made from the capture: the footer of a version or a setting not known, and no box at all.
  it('is not told by a footer it doesn\'t know', () => {
    expect(turn(shot('working').replace('esc', 'ctrl+x'))).toBeUndefined()
    expect(turn(shot('stopped-draft').replace('commands', 'menu'))).toBeUndefined()
    expect(turn('$ ls\nnotes.txt\n$')).toBeUndefined()
  })

  it('goes by the footer alone, not by the same words in the conversation', () => {
    expect(turn(shot('stopped-draft').replace('hello there', 'esc interrupt'))).toEqual({ drawn: false })
  })

  // The dialog is drawn in the box's place. Kilo's Esc at its permission only opens another; its older `question` is one too.
  it('is drawn by a dialog of its own that Esc closes with the turn, and not told by any other', () => {
    const closes = [shot('question'), ...(engine === 'opencode' ? [shot('permission'), shared('question'), shared('permission')] : [])]
    expect(closes.map(turn)).toEqual(closes.map(() => ({ drawn: true })))
    for (const capture of engine === 'kilo' ? [shot('permission'), shot('permission-esc'), shared('question')] : []) {
      expect(turn(capture)).toBeUndefined()
      // The footer's words in the conversation over it, as the agent can write them.
      expect(turn(`  ╹▀▀▀▀▀▀\n   esc interrupt   ctrl+p commands\n${capture}`)?.drawn).not.toBe(true)
    }
    // Made from the captures: its rows in the conversation, the box under them.
    for (const capture of closes) expect(turn(`${capture.trimEnd()}\n${shot('stopped-draft')}`)).toEqual({ drawn: false })
  })
})
