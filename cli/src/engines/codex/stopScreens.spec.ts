import { readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { describe, expect, it } from 'vitest'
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

  // An answer that quotes the header is no message waiting: read so, a Stop would press Ctrl-C and quit an idle Codex.
  it('reads no message waiting from the header quoted above the box, with no working line under it', () => {
    const idle = readFileSync(new URL(`./__fixtures__/stop-idle-${version}-80x24.txt`, import.meta.url), 'utf8').split('\n')
    const at = idle.findIndex((line) => line.includes('Done.'))
    idle.splice(at, 0, '  • Messages to be submitted after next tool call (press esc to interrupt and send', '    ↳ later 1')
    expect(screen.inspect(idle.join('\n')).waiting).toBeUndefined()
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

