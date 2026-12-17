import { readdirSync, readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { describe, expect, it } from 'vitest'
import type { MessageHold, PersonDialog } from '../facets/screen.js'
import { screen } from './screen.js'

/**
 * Claude Code 2.1.351's own screens that wait on the person (#5622): real captures at 100x30, 80x24 and 60x20
 * (__fixtures__/README.md). Each names its kind and holds every message, and is no question: its rows are the person's,
 * never offered as a Reply. A narrow pane wraps a title and a short one cuts it, so each is read from any two of its own
 * lines; and only the kind's code leaves the reader, never a word of the screen.
 */
const sizes = (screenName: string, dialog: PersonDialog, hold: MessageHold, title: RegExp) =>
  ['100x30', '80x24', '60x20'].map(size => [`${screenName}-2.1.351-${size}.txt`, dialog, hold, title] as [string, PersonDialog, MessageHold, RegExp])

const SCREENS: Array<[file: string, dialog: PersonDialog, hold: MessageHold, title: RegExp]> = [
  ...sizes('bypass-warning', 'bypass', 'bypass_open', /^\s*WARNING: Claude Code running in Bypass Permissions mode/),
  ...sizes('apikey-approve', 'api_key', 'api_key_open', /^\s*Detected a custom API key in your environment/),
  ...sizes('fullscreen-offer', 'renderer', 'renderer_open', /^\s*Try the new fullscreen renderer\?/),
  // A third trust check, beside the folder and a `.mcp.json`'s servers: files a CLAUDE.md imports from outside the folder.
  ...sizes('claudemd-external-imports', 'trust', 'trust_open', /^\s*Allow external CLAUDE\.md file imports\?/),
]

const dir = new URL('./__fixtures__/', import.meta.url)
const own = (name: string) => readFileSync(new URL(name, dir), 'utf8')
const plain = (line: string) => stripVTControlCharacters(line).replace(/ /g, ' ')
const prefixes = [...new Set(SCREENS.map(([file]) => file.replace(/-2\.1\.\d+-.*$/, '-')))]

const expectWaiting = (capture: string, dialog: PersonDialog, hold: MessageHold) => {
  expect(screen.inspect(capture)).toMatchObject({
    dialog, messageHold: hold, teamHold: 'team_waiting_user', question: null, pane: { dialog: true, idle: false },
  })
}

describe('the screens Claude Code waits on the person at', () => {
  it('reads every capture of these screens here', () => {
    expect(SCREENS.map(([file]) => file).sort())
      .toEqual(readdirSync(dir).filter(name => prefixes.some(prefix => name.startsWith(prefix))).sort())
  })

  it.each(SCREENS)('reads %s as the %s dialog, held, and no question', (file, dialog, hold) => {
    expectWaiting(own(file), dialog, hold)
  })

  it.each(SCREENS)('reads %s with its title cut off as the same dialog', (file, dialog, hold, title) => {
    const lines = own(file).split('\n')
    const cut = lines.filter(line => !title.test(plain(line)))
    expect(cut.length).toBeLessThan(lines.length)
    expectWaiting(cut.join('\n'), dialog, hold)
  })

  it.each(SCREENS)('reads %s with its title wrapped as the same dialog', (file, dialog, hold, title) => {
    const lines = own(file).split('\n')
    const at = lines.findIndex(line => title.test(plain(line)))
    const words = plain(lines[at]).trim().split(/\s+/)
    lines.splice(at, 1, `  ${words.slice(0, 3).join(' ')}`, `  ${words.slice(3).join(' ')}`)
    expectWaiting(lines.join('\n'), dialog, hold)
  })

  // The kind's code and its hold are the only words a client turns into a line of its own (#5479); `renderer` is both
  // a code and a word of its title, so the codes are left out of what is searched.
  it.each(SCREENS)('sends none of %s\'s words', (file, _dialog, _hold, title) => {
    const capture = own(file)
    const { dialog: _code, messageHold: _held, ...reading } = screen.inspect(capture)
    const titleLine = capture.split('\n').map(plain).find(line => title.test(line))!
    const sent = JSON.stringify(reading)
    for (const word of titleLine.trim().split(/\s+/).map(word => word.replace(/[^A-Za-z0-9.-]/g, '')).filter(word => word.length > 2)) {
      expect(sent).not.toMatch(new RegExp(`\\b${word.replace(/\./g, '\\.')}\\b`, 'i'))
    }
  })

  it('sends no part of the API key screen\'s key line', () => {
    for (const file of SCREENS.map(([file]) => file).filter(file => file.startsWith('apikey-approve-'))) {
      const sent = JSON.stringify(screen.inspect(own(file)))
      expect(sent).not.toContain('ANTHROPIC_API_KEY')
      expect(sent).not.toMatch(/x{4,}/)
    }
  })
})
