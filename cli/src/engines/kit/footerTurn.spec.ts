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
    expect([turn(shot('question', wide)), turn(shot('permission', wide))]).toEqual([{ drawn: true }, engine === 'opencode' ? { drawn: true } : { drawn: true, asks: true }])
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

  // The dialog is drawn in the box's place.
  it('is drawn by a dialog of its own that Esc closes with the turn, and not told by any other', () => {
    const closes = [shot('question'), ...(engine === 'opencode' ? [shot('permission'), shared('question'), shared('permission')] : [])]
    expect(closes.map(turn)).toEqual(closes.map(() => ({ drawn: true })))
    // Kilo's Esc at its permission only opens another, and there goes back: both are told apart, whatever words are typed there. Its older `question` is a permission.
    const asks = engine === 'kilo' ? [shot('permission'), shared('question'), shot('permission-esc'), shot('permission-esc').replace(/^( *┃) {40}(?=.* enter )/m, '$1  use another file name, please            ')] : []
    expect(asks.map(turn)).toEqual(asks.map(() => ({ drawn: true, asks: true })))
    // Made from the capture: words of the column beside it on the row over its title, and the question's own typed in it.
    if (engine === 'kilo') {
      const esc = shot('permission-esc').split('\n'), title = esc.findIndex((row) => row.includes('Reject permission'))
      expect(esc[title - 1].replace(/\u001b\[[0-9;]*m/g, '').trim()).toBe('┃')
      const beside = esc.with(title - 1, `  ┃${' '.repeat(100)}LSPs are disabled`).join('\n')
      expect([beside, shot('permission-esc').replace(/^( *┃) {40}(?=.* enter )/m, `$1  ${'x '.repeat(13)}esc dismiss `)].map(turn)).toEqual([{ drawn: true, asks: true }, { drawn: true, asks: true }])
    }
    // Made from the captures: its rows in the conversation, the box under them.
    for (const capture of [...closes, ...asks]) expect(turn(`${capture.trimEnd()}\n${shot('stopped-draft')}`)).toEqual({ drawn: false })
    // Nor with another title, or another last row.
    for (const [was, now] of [['Reject permission', 'Another matter'], ['cancel', 'repeat']] as const) {
      if (engine === 'kilo') expect(turn(shot('permission-esc').replace(was, now))).toBeUndefined()
    }
  })
})
