import { readdirSync, readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { describe, expect, it } from 'vitest'
import { activity, messagesWaiting } from './activity.js'
import { screen, inspectRuntimePane } from './screen.js'
import { stoppedGoal } from './stoppedGoal.js'

// What the app's Stop reads of Codex's screen (#6069), on the real screens of 0.175.0 and 0.180.0 taken through Harness and
// by hand with --no-daemon (__fixtures__/stop-*): whether its turn goes on, a message waits under its working line, the
// person's words are in its box, and what it asks.
const capture = (name: string, version: string, size = '80x24') =>
  readFileSync(new URL(`./__fixtures__/stop-${name}-${version}-${size}.txt`, import.meta.url), 'utf8')
const read = (name: string, version: string, size = '80x24') => {
  const r = screen.inspect(capture(name, version, size))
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
    // Its turn goes on under the list, read from the working line over it; the Stop closes the list first all the same.
    ['list-open-working', { ...going, draft: true, hold: 'popup_open' }],
    ['idle', over], ['interrupted-command-left', over], ['words-in-box-interrupted', { ...over, draft: true }],
    ['message-steered', going],
    // Two and three messages of 200 letters waiting take 8 and 11 rows under the working line: read however many rows
    // they take, or the Stop pressed Esc and Codex ran them at once (#6069). Its Ctrl-C puts them back in the box.
    ['message-waiting-long-2', { ...going, waiting: true }], ['message-waiting-long-3', { ...going, waiting: true }],
    ['message-waiting-long-2-stopped', { ...over, draft: true }], ['message-waiting-long-3-stopped', { ...over, draft: true }],
  ] as const)('%s', (name, reading) => {
    expect(read(name, version)).toEqual(reading)
  })

  // Its hint is gone with a list open, and its working line stays (#6216).
  if (version === '0.180.0') it('list-open-thinking', () => {
    expect(read('list-open-thinking', version)).toEqual({ ...going, draft: true, hold: 'popup_open' })
    expect(screen.inspect(capture('list-open-thinking', version)).turn).toBeUndefined()
  })

  // An answer that quotes the header is no message waiting: read so, a Stop would press Ctrl-C and quit an idle Codex.
  it('reads no message waiting from the header quoted above the box, with no working line under it', () => {
    const idle = readFileSync(new URL(`./__fixtures__/stop-idle-${version}-80x24.txt`, import.meta.url), 'utf8').split('\n')
    const at = idle.findIndex((line) => line.includes('Done.'))
    idle.splice(at, 0, '  • Messages to be submitted after next tool call (press esc to interrupt and send', '    ↳ later 1')
    expect(screen.inspect(idle.join('\n')).waiting).toBeUndefined()
  })

  // Codex draws its live working line's words dim and an answer's plain: an answer whose first row reads like the
  // working line, right over the box, is no turn going on (#6069).
  it('reads no turn going on from an answer that starts like the working line', () => {
    const idle = capture('idle', version).split('\n')
    const at = idle.findLastIndex((line) => line.includes('Done.'))
    idle[at] = idle[at].replace('Done.', 'Working (3s • esc to interrupt)')
    expect(read('idle', version)).toEqual(over)
    expect(screen.inspect(idle.join('\n')).busy).toBe(false)
  })
})

// Codex's label shimmers: on a truecolor terminal a letter of `Working` is drawn a bright grey as the light passes. One
// frame of 100, 50 ms apart, of a real 0.180.0 turn with COLORTERM=truecolor (__fixtures__/stop-working-shimmer-*): read by
// its label, 8 of them had no working line, under which a Stop reads the messages waiting: read as none, it would press
// Esc and Codex would send them at once (#6069).
describe('Codex 0.180.0 on a truecolor terminal', () => {
  it('reads its working line while its label shimmers', () => {
    expect(read('working-shimmer-truecolor', '0.180.0')).toEqual(going)
    expect(activity(capture('working-shimmer-truecolor', '0.180.0'))?.label).toBe('Working')
  })
})

// A capture with no styles at all has nothing to tell the live line by: every real screen reads as it does with them.
describe('Codex\'s real screens without their styles', () => {
  const names = readdirSync(new URL('./__fixtures__/', import.meta.url)).filter((name) => name.startsWith('stop-'))
  it.each(names)('%s', (name) => {
    const drawn = readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8'), plain = stripVTControlCharacters(drawn)
    expect([activity(plain), messagesWaiting(plain)]).toEqual([activity(drawn), messagesWaiting(drawn)])
  })
})

// A fresh Codex's first turn, at 80x24 and in a window 200 rows tall, taken through Harness (__fixtures__/stop-fresh-*).
// Codex draws from the pane's top, so the tall one has some 180 blank rows under its footer: counted from the pane's
// bottom row, the reads found no working line and no footer there, the turn read as over, and the app's Stop pressed
// nothing (#6069).
describe.each(['0.175.0', '0.180.0'])('a fresh Codex %s, its first turn', (version) => {
  const sizes = ['80x24', '80x200'].flatMap((size) => ['command', 'answer'].map((kind) => [kind, size] as const))
  it.each(sizes)('reads its %s going on at %s', (kind, size) => {
    expect(read(`fresh-working-${kind}`, version, size)).toEqual(going)
  })

  // No real screen has a stalled goal's words over a live turn, which Codex draws for a moment as it redraws: the 200-row
  // screen's footer is given them here, the one change to it.
  it('reads no stopped goal while its turn goes on in the tall window', () => {
    const drawn = capture('fresh-working-command', version, '80x200').split('\n')
    const footer = drawn.findLastIndex((line) => stripVTControlCharacters(line).includes('? for shortcuts'))
    expect(footer).toBeGreaterThan(0)
    drawn[footer] = `${drawn[footer]} Goal stalled (/goal resume)`
    const goal = drawn.join('\n')
    expect(stoppedGoal(goal, inspectRuntimePane(goal))).toBe(false)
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
    // In a tall window, under long messages waiting, and after the Ctrl-C that puts them back in the box.
    ['fresh-working-command', { background: 1, commandRunning: true }, '80x200'], ['fresh-working-answer', {}, '80x200'],
    ['message-waiting-long-3', { background: 1, commandRunning: true }], ['message-waiting-long-3-stopped', { background: 1 }],
  ] as const)('%s', (name, left, size: string = '80x24') => {
    const r = screen.inspect(capture(name, version, size))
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
