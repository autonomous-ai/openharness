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
    expect([turn(shot('stopped-draft')), turn(shot('first'))]).toEqual([{ drawn: false }, { drawn: false }])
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

  // The dialog is drawn in the box's place, and what a key does to it is not known.
  it('is not told over a question or a permission, and nothing there reads as at work', () => {
    for (const capture of [shared('question'), ...(engine === 'opencode' ? [shared('permission')] : [])]) {
      expect(legacyScreen(engine, capture)).toMatchObject({ busy: false, messageHold: expect.stringMatching(/^(?:permission|question)_open$/) })
      expect(turn(capture)).toBeUndefined()
      // The footer's words in the conversation over it, as the agent can write them.
      expect(turn(`  ╹▀▀▀▀▀▀\n   esc interrupt   ctrl+p commands\n${capture}`)?.drawn).not.toBe(true)
    }
  })
})
