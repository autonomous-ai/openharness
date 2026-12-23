import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { screen } from './screen.js'

// What the app's Stop reads of Codex's screen (#6069), on the real screens of 0.175.0 and 0.180.0 taken through Harness and
// by hand with --no-daemon (__fixtures__/stop-*): whether its turn goes on, a message waits under its working line, the
// person's words are in its box, and what it asks.
const read = (name: string, version: string) => {
  const r = screen.inspect(readFileSync(new URL(`./__fixtures__/stop-${name}-${version}-80x24.txt`, import.meta.url), 'utf8'))
  return { busy: r.busy, waiting: r.waiting ?? false, draft: r.pane.draft, hold: r.messageHold }
}
const going = { busy: true, waiting: false, draft: false, hold: null }
const over = { busy: false, waiting: false, draft: false, hold: null }

describe.each(['0.175.0', '0.180.0'])('Codex %s, as its Stop reads it', (version) => {
  it.each([
    ['working-command', going], ['working-answer', going], ['list-closed-working', { ...going, draft: true }],
    ['words-in-box-working', { ...going, draft: true }],
    ['message-waiting', { ...going, waiting: true }], ['message-waiting-words-in-box', { ...going, waiting: true, draft: true }],
    // A dialog's rows read as a draft; the Stop reads the draft only with a message waiting, which none of these has.
    ['approval', { ...over, draft: true, hold: 'permission_open' }], ['question', { ...over, draft: true, hold: 'question_open' }],
    ['list-open-working', { ...over, draft: true, hold: 'popup_open' }],
    ['idle', over], ['interrupted-command-left', over], ['words-in-box-interrupted', { ...over, draft: true }],
    ['message-steered', going],
  ] as const)('%s', (name, reading) => {
    expect(read(name, version)).toEqual(reading)
  })

  // An answer that quotes the header is no message waiting: read so, a Stop would press Ctrl-C and quit an idle Codex.
  it('reads no message waiting from the header quoted above the box, with no working line under it', () => {
    const idle = readFileSync(new URL(`./__fixtures__/stop-idle-${version}-80x24.txt`, import.meta.url), 'utf8').split('\n')
    const at = idle.findIndex((line) => line.includes('Done.'))
    idle.splice(at, 0, '  • Messages to be submitted after next tool call (press esc to interrupt and send', '    ↳ later 1')
    expect(screen.inspect(idle.join('\n')).waiting).toBeUndefined()
  })
})

// What a Stop leaves running (#6069): Codex counts the command its turn waits on among its background terminals, an
// earlier turn's left running as well, and its Stop leaves the count as it was.
describe.each(['0.175.0', '0.180.0'])('Codex %s, the commands its Stop leaves running', (version) => {
  it.each([
    ['working-command', { background: 1, commandRunning: true }],
    ['working-command-earlier-left', { background: 2, commandRunning: true }],
    ['interrupted-command-left', { background: 1 }],
    ['interrupted-earlier-left', { background: 2 }],
    ['words-in-box-working', { background: 1, commandRunning: true }],
    ['message-waiting', { background: 1, commandRunning: true }],
    ['working-answer', {}], ['idle', {}], ['approval', {}], ['question', {}],
  ] as const)('%s', (name, left) => {
    const r = screen.inspect(readFileSync(new URL(`./__fixtures__/stop-${name}-${version}-80x24.txt`, import.meta.url), 'utf8'))
    expect({ background: r.background, commandRunning: r.commandRunning }).toEqual({ background: undefined, commandRunning: undefined, ...left })
  })
})

// Codex's own words saying "Running" are no command of the turn's: read as one, a Stop would type /stop and end an earlier
// turn's command too.
describe.each(['0.175.0', '0.180.0'])('Codex %s, its words that say Running', (version) => {
  it('reads no command running from a message of Codex that says it runs something', () => {
    const working = readFileSync(new URL(`./__fixtures__/stop-working-command-${version}-80x24.txt`, import.meta.url), 'utf8')
    const said = working.split('\n').map((line) => /Running\x1b\[0m/.test(line) ? '\x1b[2m• \x1b[0mRunning the tests now.' : line).join('\n')
    expect(said).not.toBe(working)
    expect(screen.inspect(said).commandRunning).toBeUndefined()
    expect(screen.inspect(said).background).toBe(1)
  })
})

// A row's colours run on from the row above it: words-in-box-interrupted draws its dim cell `\x1b[2m\x1b[39m\x1b[49m    ▸ …`.
describe.each(['0.175.0', '0.180.0'])('Codex %s, its dim command cell with colours run on', (version) => {
  it('reads the command running', () => {
    const working = readFileSync(new URL(`./__fixtures__/stop-words-in-box-working-${version}-80x24.txt`, import.meta.url), 'utf8')
    const drawn = working.split('\n').map((line) => line.replace(/^\x1b\[2m(\s+▸ Running)/, '\x1b[2m\x1b[39m\x1b[49m$1')).join('\n')
    expect(drawn).not.toBe(working)
    expect(screen.inspect(drawn).commandRunning).toBe(true)
  })
})
