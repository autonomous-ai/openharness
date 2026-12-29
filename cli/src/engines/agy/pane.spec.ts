/**
 * agy's pane, read off real screens of 1.6.3 (`__fixtures__/`, cleaned): its composer draws `>`, as its dialogs' rows, its
 * lists and the person's sent messages do. A screen made from a capture rather than captured says so where it is made.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { messageWriter, type InputDeps } from '../../core/input.js'
import { legacyScreen } from '../../lib/legacyScreen.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { inlineSubmission } from '../../testing/inlineSubmission.js'
import { agyPaneIdle } from './contract.js'
import { agyBox, readAgyPane } from './pane.js'

const fixture = (name: string): string => {
  const [, what, size] = /^(.*)-(\d+x\d+)$/.exec(name)!
  return readFileSync(new URL(`./__fixtures__/${what}-1.6.3-${size}.txt`, import.meta.url), 'utf8')
}
const IDLE = { idle: true, plan: false, dialog: false, draft: false }
const DRAFT = { idle: false, plan: false, dialog: false, draft: true }
const DIALOG = { idle: false, plan: false, dialog: true, draft: false }
const UNTOLD = { idle: false, plan: false, dialog: false, draft: false }
/** What a pane reads as: its state, what holds a teammate's message, and what holds the person's own from the app. */
const read = (capture: string) => {
  const { pane, teamHold, messageHold } = legacyScreen('agy', capture)
  return { pane, teamHold, messageHold }
}
/** For a message that must be refused: an engine asked for the key after an Enter, which names one whatever its pane shows. */
const namesKey = () => ({ ...inlineSubmission, nextKey: vi.fn(async () => 'alt-m' as const),
  policy: () => ({ typesWhileBusy: true, verifyMs: 8_000, busyInput: { mode: 'native_input' as const }, keyAfterEnter: true as const }) })
/** A turn runs, the box empty: with nothing queued, with messages queued, with one just sent. */
const WORKING = [
  'working-tool-110x32', 'working-42x21', 'working-queued-110x32', 'working-two-queued-110x40', 'working-queued-42x21',
  'working-queued-long-42x21', 'working-queued-30x18', 'working-queued-two-110x34', 'working-queued-lines-110x34',
  'working-queued-lines-42x24', 'working-queued-wide-110x34', 'working-queued-80x24', 'working-sent-now-42x21', 'working-sent-now-110x40',
  'working-sending-80x24',
]
/** The same with words in the box, or a list open over it. */
const WORKING_UNDER = ['working-draft-60x24', 'working-draft-80x24', 'working-draft-long-110x40', 'working-sending-draft-80x24', 'working-list-80x24', 'working-list-closed-80x24']
const plain = (line: string) => line.replace(/\u001b\[[0-9;:]*m/g, '').trimEnd()
/** [capture] with [change] made to its rows. */
const redrawn = (capture: string, change: (rows: string[], at: (row: RegExp) => number) => void): string => {
  const rows = capture.split('\n')
  change(rows, (row) => {
    const found = rows.findLastIndex((line) => row.test(plain(line)))
    expect(found, String(row)).toBeGreaterThanOrEqual(0)
    return found
  })
  return rows.join('\n')
}

describe('an agy that is not idle', () => {
  it.each([
    'draft-42x18', 'draft-two-lines-110x32', 'draft-wrapped-60x24', 'draft-long-row-60x30', 'draft-slash-two-rows-110x40',
    // Its first row empty, the text on the second.
    'draft-blank-first-110x32',
    // A long paste, folded to one row.
    'draft-long-110x40', 'draft-long-80x16', 'draft-nine-rows-80x12',
    // Under a card.
    'draft-error-card-110x36', 'draft-side-card-110x40',
    // The context used in the box's bottom rule, Vim's normal mode, and the person's own status line: under agy's, or alone.
    'draft-gauge-110x30', 'draft-vim-normal-110x30', 'draft-stacked-statusline-110x30', 'draft-two-row-statusline-110x30',
    // Typed while a turn runs.
    'working-draft-60x24', 'working-draft-long-110x40',
  ])('%s holds a draft, its box found: the check before an Enter reads the same screen', (name) => {
    expect(read(fixture(name))).toEqual({ pane: DRAFT, teamHold: 'team_waiting_draft', messageHold: null })
  })

  it.each(['popup-slash-110x32', 'popup-at-110x32'])('%s: an open list is a draft, and Enter would pick from it', (name) => {
    expect(read(fixture(name))).toEqual({ pane: DRAFT, teamHold: 'team_waiting_draft', messageHold: 'popup_open' })
  })

  // Made from the capture, by the rows of the person's own that the status line captures show: a `/` command typed from the
  // app opens this list, and its Enter must go in.
  it.each([['under agy\'s row', 0], ['in place of it', 1]])('an open list over a status line of the person\'s own, %s', (_where, own) => {
    expect(read(redrawn(fixture('popup-slash-110x32'), (rows, at) => { rows.splice(at(/^esc to cancel/) + 1 - own, 1 + own, 'first own row', 'second own row') })))
      .toEqual({ pane: DRAFT, teamHold: 'team_waiting_draft', messageHold: 'popup_open' })
  })

  it('shell mode is a draft, and nothing is typed into it: Enter would run it as a command', () => {
    expect(read(fixture('shell-draft-110x52'))).toEqual({ pane: DRAFT, teamHold: 'team_waiting_draft', messageHold: 'prompt_hidden' })
  })

  it.each([
    'trust-110x32', 'trust-42x18', 'model-picker-110x32', 'resume-picker-110x32', 'config-60x29', 'shortcuts-open-110x32', 'sign-in-110x32',
  ])('%s waits on the person, and nothing is typed at it', (name) => {
    expect(read(fixture(name))).toEqual({ pane: DIALOG, teamHold: 'team_waiting_user', messageHold: 'prompt_hidden' })
  })

  it.each([
    ['question-110x32', 'question_open'],
    // Right after a paste it ignored, as Harness types.
    ['question-after-paste-110x40', 'question_open'],
    // Under an idle box the pane's history kept.
    ['question-multi-110x52', 'question_open'],
    ['permission-110x32', 'permission_open'],
    ['permission-after-paste-110x40', 'permission_open'],
  ])('%s is the person\'s to answer', (name, messageHold) => {
    expect(read(fixture(name))).toEqual({ pane: DIALOG, teamHold: 'team_waiting_user', messageHold })
  })

  it.each(WORKING)('%s takes a message at work, and is busy, not idle', (name) => {
    expect(read(fixture(name))).toEqual({ pane: UNTOLD, teamHold: null, messageHold: null })
    expect(legacyScreen('agy', fixture(name)).busy).toBe(true)
  })

  // The hint that tells an idle agy replaced: by the person's own status line, and for a second. Whether it works can't be told.
  it.each(['idle-custom-statusline-90x20', 'idle-two-row-statusline-110x30', 'idle-exit-hint-110x32'])('%s takes a message, read as neither idle nor busy', (name) => {
    expect(read(fixture(name))).toEqual({ pane: UNTOLD, teamHold: null, messageHold: null })
    expect(legacyScreen('agy', fixture(name)).busy).toBe(false)
  })

  it.each(['working-draft-60x24', 'working-draft-long-110x40'])('%s: the draft holds, and is not read as busy', (name) => {
    expect(legacyScreen('agy', fixture(name))).toMatchObject({ teamHold: 'team_waiting_draft', busy: false })
  })

  // Made from the capture: a draft typed under a queued row.
  it('a draft over a queue holds a teammate\'s message', () => {
    expect(read(redrawn(fixture('working-queued-110x32'), (rows, at) => { rows[at(/^>$/)] = '\u001b[94m>\u001b[39m half a thought' })))
      .toEqual({ pane: DRAFT, teamHold: 'team_waiting_draft', messageHold: null })
  })

  // Made from two captures: the queued row stays above what takes the box's place.
  it.each([
    ['question-110x32', 'question_open'], ['permission-110x32', 'permission_open'], ['trust-110x32', 'prompt_hidden'], ['sign-in-110x32', 'prompt_hidden'],
  ])('%s under a queue is the person\'s to answer', (name, messageHold) => {
    const queued = redrawn(fixture('working-queued-110x32'), (rows, at) => { rows.length = at(/^▸ /) + 1 })
    expect(read([queued, fixture(name)].join('\n'))).toEqual({ pane: DIALOG, teamHold: 'team_waiting_user', messageHold })
  })

  it('no screen at work reads as idle to the turns, which read agy\'s own row alone', () => {
    const names = readdirSync(new URL('./__fixtures__/', import.meta.url)).filter((name) => name.startsWith('working-'))
    expect(names).toHaveLength(WORKING.length + WORKING_UNDER.length)
    for (const name of names) expect(agyPaneIdle(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')), name).toBe(false)
  })
})

describe('what waits in agy\'s queue', () => {
  const NOTE = 'one small note about the work at hand and....'
  it.each([
    ['working-queued-110x32', [{ text: 'Note typed what is this?', key: 'alt+m' }]],
    ['working-queued-42x21', [{ text: 'wait for ...', key: 'alt+m' }]],
    ['working-queued-long-42x21', [{ text: 'then run ...', key: 'alt+m' }]],
    // Too narrow for the hint, and for agy's own row under the box.
    ['working-queued-30x18', [{ text: 'wait for the deploy', key: null }]],
    // Only the last row names the key.
    ['working-two-queued-110x40', [{ text: NOTE, key: null }, { text: NOTE, key: 'alt+m' }]],
    // Of a message with more, its first line and `...`, however long it is: 2 rows, 31 rows, one row of over 1,000 letters.
    ['working-queued-two-110x34', [{ text: '[m1abc from Teammate-ab12 · Claude Code]...', key: 'alt+m' }]],
    ['working-queued-lines-110x34', [{ text: 'line 1 of a long message with words to fill it...', key: 'alt+m' }]],
    ['working-queued-lines-42x24', [{ text: 'line 1 of...', key: 'alt+m' }]],
    ['working-queued-wide-110x34', [{ text: 'one long row word0 word1 word2 word3 word4 word5 word6 word7 word8 word9 word...', key: 'alt+m' }]],
    // Sent already: still drawn, or read.
    ['working-sent-now-42x21', []], ['working-sent-now-110x40', []],
    ['working-tool-110x32', []], ['working-42x21', []], ['idle-first-110x32', []],
    // Its placeholder is not text.
    ['idle-plan-110x32', []],
  ])('%s', (name, queue) => {
    expect(agyBox(fixture(name))).toEqual({ text: '', queue })
  })

  it('reads the box\'s own text, a draft\'s further rows and a folded paste as drawn', () => {
    expect(agyBox(fixture('working-draft-60x24'))).toEqual({ text: 'typed while it works', queue: [] })
    expect(agyBox(fixture('working-draft-long-110x40'))).toEqual({ text: '[Pasted text #1 +31 lines]', queue: [] })
  })

  it.each(['question-110x32', 'permission-110x32', 'trust-110x32', 'shell-draft-110x52', 'ended-killed-90x26'])('%s shows no box', (name) => {
    expect(agyBox(fixture(name))).toBeNull()
  })

  const queueOf = (name: string, change: Parameters<typeof redrawn>[1]) => agyBox(redrawn(fixture(name), change))!.queue
  const OURS = { text: 'Note typed what is this?', key: 'alt+m' }

  it('the key the person gave it, as its row names it', () => {
    expect(queueOf('working-queued-110x32', (rows, at) => { const row = at(/^▸ /); rows[row] = rows[row].replace('alt+m', 'ctrl+alt+shift+f12') }))
      .toEqual([{ ...OURS, key: 'ctrl+alt+shift+f12' }])
  })

  // Whose they are can't be told, and a queue taken for ours alone would send the person's own words early.
  it.each([
    ['an indented row under it', '  its second row', 'its second row'],
    ['a row at the edge under it', 'and 2 more', 'and 2 more'],
    ['a row with a hint but no mark', 'something (alt+m to send immediately)', 'something (alt+m to send immediately)'],
    ['a mark with nothing after it', '▸', ''],
    ['a mark of another shape', '▹ something', '▹ something'],
  ])('a row it can\'t read counts as one more, with no key: %s', (_what, row, text) => {
    expect(queueOf('working-queued-110x32', (rows, at) => { rows.splice(at(/^▸ /) + 1, 0, row) })).toEqual([OURS, { text, key: null }])
  })

  // The person's own came first, so theirs is the row over ours.
  it.each([
    ['a mark with nothing after it', '▸', ''],
    ['a mark of another shape', '▹ something', '▹ something'],
    ['no mark', '  something', 'something'],
  ])('nor is a row over it missed: %s', (_what, row, text) => {
    expect(queueOf('working-queued-110x32', (rows, at) => { rows.splice(at(/^▸ /), 0, row) })).toEqual([{ text, key: null }, OURS])
  })

  // agy's spinner or tip is right over every queue captured. Where neither is, the queue's first rows may be off the screen: a
  // pane too short for all agy draws shows the end of it (`idle-short`), under a blank row or what scrolled off before.
  it.each<[string, string[]]>([['nothing', []], ['a blank row', ['']], ['an answer\'s last row', ['', '  All done.']]])(
    'what waits can\'t be told with no spinner and no tip over it, but %s', (_what, over) => {
      const cut = (name: string) => agyBox(redrawn(fixture(name), (rows) => {
        rows.splice(0, rows.findLastIndex((row) => plain(row).startsWith('▸ ')), ...over)
      }))
      expect(cut('working-queued-110x32')).toEqual({ text: '', queue: null })
      expect(cut('working-two-queued-110x40')).toEqual({ text: '', queue: null })
      expect(cut('working-sent-now-42x21')).toEqual({ text: '', queue: null })
    })

  it('a message sent already is left out beside one that waits', () => {
    const sent = ['▸ the first of two', '  ⎿  Sending to agent...']
    expect(queueOf('working-queued-110x32', (rows, at) => { rows.splice(at(/^▸ /), 0, ...sent) })).toEqual([OURS])
    // Cut, or not right under its row, it is a row like any other.
    expect(queueOf('working-queued-110x32', (rows, at) => { rows.splice(at(/^▸ /), 0, sent[0], '  ⎿  Sending to') })).toHaveLength(3)
    expect(queueOf('working-queued-110x32', (rows, at) => { rows.splice(at(/^▸ /), 0, sent[0], '  its second row', sent[1]) })).toHaveLength(4)
  })

  it('an answer\'s own `▸`, over a blank row, is not in it', () => {
    expect(queueOf('working-queued-110x32', (rows, at) => { rows.splice(at(/^> Do all please/) + 1, 0, '▸ a point') })).toEqual([OURS])
    expect(queueOf('working-tool-110x32', (rows, at) => { rows.splice(at(/^> Do all please/) + 1, 0, '▸ a point') })).toEqual([])
  })

  it('a turn is read from agy\'s row under an empty box, and only there', () => {
    const working = (name: string) => readAgyPane(fixture(name)).working
    expect(WORKING.filter((name) => !working(name))).toEqual([])
    expect(['idle-first-110x32', 'idle-exit-hint-110x32', 'working-draft-60x24', 'question-110x32', 'permission-110x32', 'ended-ctrl-c-90x26'].filter(working)).toEqual([])
  })
})

/** Made, not captured: neither screen could be brought up. agy's own words for each, in place of the box of a real idle
 *  capture; the second capture's history keeps an older idle box, hint and all. */
describe('an agy whose prompt is not on screen', () => {
  const SURVEY = ['How\'s the CLI experience so far? Help us improve:', '  1 Good   2 Fine   3 Bad   0 Skip']
  const RETRY = ['Press enter to retry your last message, or esc to dismiss']
  const instead = (name: string, words: string[], footer: boolean) => redrawn(fixture(name), (rows, at) => {
    rows.splice(at(/^>$/) - 1, footer ? 3 : 4, ...words)
  })
  const screens = ['idle-after-turn-110x32', 'idle-after-skip-110x52'].flatMap((name) => [['its survey', SURVEY], ['a retry card', RETRY]]
    .flatMap(([what, words]) => [true, false].map((footer) => [
      `${what as string}, ${footer ? 'agy\'s footer under it' : 'nothing under it'} (${name})`, instead(name, words as string[], footer),
    ])))

  it.each(screens)('holds every message at %s', (_what, screen) => {
    expect(read(screen)).toEqual({ pane: UNTOLD, teamHold: 'team_waiting_idle', messageHold: 'prompt_hidden' })
  })

  it.each(screens)('types no digit into %s', async (_what, screen) => {
    const typed = vi.fn(async () => ({ state: 'succeeded' as const, dispatch: 'executed' as const })), pressed = vi.fn(), submission = namesKey()
    const write = messageWriter({
      submission,
      resolve: () => ({ agentId: 'a', sessionId: 's', engine: 'agy' }) as RegisteredSession,
      readScreen: async (session, capture) => legacyScreen(session.engine, capture),
      terminal: { validateTerminal: async () => true, captureTerminal: async () => screen, submitTerminalAction: typed, keyTerminalAction: pressed } as unknown as InputDeps['terminal'],
    })
    expect(await write('a', '1')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'prompt_hidden' })
    expect(await write('a', '1', (_session, reading) => reading!.teamHold)).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'team_waiting_idle' })
    for (const never of [typed, submission.nextKey, pressed]) expect(never).not.toHaveBeenCalled()
  })
})

describe('an idle agy', () => {
  it.each([
    'idle-first-110x32', 'idle-first-42x18', 'idle-first-30x24', 'idle-short-80x9', 'idle-after-turn-110x32', 'idle-after-cancel-110x32',
    'idle-after-skip-110x52', 'idle-after-quote-110x46', 'idle-error-card-110x36', 'idle-side-card-110x40', 'idle-esc-hint-110x40',
    'idle-plan-110x32', 'idle-background-110x32', 'background-focused-110x32',
    // The context used in the box's bottom rule, Vim's normal mode, a sub-agent in the tray, a status line under agy's own.
    'idle-gauge-110x30', 'idle-vim-normal-110x30', 'idle-subagent-110x30', 'idle-stacked-statusline-110x30',
  ])('%s takes a message', (name) => {
    expect(read(fixture(name))).toEqual({ pane: IDLE, teamHold: null, messageHold: null })
  })

  it.each(['idle-background-110x32', 'background-focused-110x32'])('%s: its background task is its activity, so it is busy', (name) => {
    expect(legacyScreen('agy', fixture(name))).toMatchObject({ busy: true, activity: { label: 'background task', indicator: expect.stringMatching(/● \[\d\d:\d\d:\d\d\] sleep 4\d running$/) } })
  })

  it('its sub-agent is its activity too, picked in the tray or not', () => {
    const agent = '● Agent(self: Reader) · Gemini 4 Neon  Long wait · 1s'
    // Made from the capture: the row as the background task's own capture draws a picked one.
    const picked = redrawn(fixture('idle-subagent-110x30'), (rows, at) => {
      const row = at(/^ {2}● Agent/)
      rows[row] = rows[row].replace('\u001b[39m  ', '\u001b[94m> ')
      expect(plain(rows[row])).toBe(`> ${agent}`)
    })
    expect(read(picked)).toEqual({ pane: IDLE, teamHold: null, messageHold: null })
    for (const screen of [fixture('idle-subagent-110x30'), picked]) {
      expect(legacyScreen('agy', screen)).toMatchObject({ busy: true, activity: { label: 'background task', indicator: agent } })
    }
  })

  it.each(['idle-after-turn-110x32', 'idle-stacked-statusline-110x30'])('with nothing in its tray it is not busy (%s)', (name) => {
    expect(legacyScreen('agy', fixture(name))).toMatchObject({ busy: false, activity: null })
  })

  // The capture's placeholder, in the colours other themes draw it in.
  it.each(['38;5;66', '38;5;109', '38;5;103', '38:5:66'])('reads its placeholder in a theme\'s colour (%s)', (colour) => {
    expect(read(redrawn(fixture('idle-plan-110x32'), (rows, at) => {
      rows[at(/^> Plan mode/)] = `\u001b[94m>\u001b[39m \u001b[${colour}mPlan mode: research & plan only (shift+tab to cycle)`
    }))).toEqual({ pane: IDLE, teamHold: null, messageHold: null })
  })

  // Made from the plan mode capture: no real screen has the hint over typed text.
  it.each([
    ['the placeholder\'s own words', 'Plan mode: research & plan only (shift+tab to cycle)'],
    ['text only partly coloured', '\u001b[94m/btw\u001b[39m what is this'],
    ['text on a coloured ground', '\u001b[48;5;66mhalf a thought\u001b[49m'],
  ])('reads %s in the default colour as a draft, even over the hint', (_what, text) => {
    expect(read(redrawn(fixture('idle-plan-110x32'), (rows, at) => { rows[at(/^> Plan mode/)] = `\u001b[94m>\u001b[39m ${text}` })))
      .toEqual({ pane: DRAFT, teamHold: 'team_waiting_draft', messageHold: null })
  })
})

/** What runs on once agy's turn is over (#6127), counted from the tray under its box: `waits` says that agy is busy with that alone. */
describe('the commands an agy left running', () => {
  const left = (capture: string) => {
    const { busy, background, waits } = legacyScreen('agy', capture)
    return { busy, background, waits }
  }
  const NONE = { background: undefined, waits: undefined }
  const ONE = 'background-waiting-130x40', HELPER = 'background-helper-waiting-130x40'
  const COMMAND = /^ {2}● \[/, AGENT = /^ {2}● Agent/
  const drawnRow = (name: string, row: RegExp) => fixture(name).split('\n').find((line) => row.test(plain(line)))!
  /** [ONE] with [rows] for its tray. */
  const tray = (...rows: string[]) => redrawn(fixture(ONE), (lines, at) => { lines.splice(at(COMMAND), 1, ...rows) })
  const command = drawnRow(ONE, COMMAND), waiting = drawnRow(HELPER, AGENT), atWork = drawnRow('background-helper-working-130x40', AGENT)

  it.each(['idle-background-110x32', 'background-focused-110x32', ONE, HELPER])('%s: one runs', (name) => {
    expect(left(fixture(name))).toEqual({ busy: true, background: 1, waits: true })
  })

  it.each(['idle-subagent-110x30', 'background-helper-working-130x40', 'background-tasks-open-130x40', 'idle-after-turn-110x32',
    // More run than its tray shows: what is folded may be a sub-agent at work.
    'background-folded-130x40', 'background-folded-42x24'])('%s: says none', (name) => {
    const reading = legacyScreen('agy', fixture(name))
    expect('background' in reading || 'waits' in reading).toBe(false)
  })

  // Rows made from the captures: a timer as agy 1.6.3 draws one, and a helper with two tasks.
  it('adds a command, a timer and a waiting helper', () => {
    expect(left(tray(command, command.replace('sleep 300', '10s timer'), waiting.replace('1 background task', '2 background tasks'))))
      .toEqual({ busy: true, background: 4, waits: true })
  })

  // Accepted: only the word shown for the agent depends on it.
  it('takes a helper at work for a waiting one when its model\'s own summary ends in exactly agy\'s words', () => {
    expect(left(tray(atWork.replace('W\u001b', 'Waiting for 7 background tasks\u001b')))).toEqual({ busy: true, background: 7, waits: true })
  })

  // What a helper does is in the model's words, and a narrow pane may cut or wrap a row: no capture shows how.
  it.each([
    ['a helper at work', atWork],
    ['a helper at work, its words like agy\'s', atWork.replace('W\u001b', 'Waiting for 1 background task to end\u001b')],
    ['a helper named like a wait', atWork.replace('helper', 'x) · y  Waiting for 1 background task · 2s')],
    ['a row of no known shape', '  ● deploy running'],
    ['a command that is no longer running', command.replace('running', 'cancelled')],
    ['a row cut at the pane\'s edge', '  ● [07:19:01] sleep 300 runn'],
    ['a helper\'s row cut at the pane\'s edge', '  ● Agent(self: helper) · Gemini 4 Neon  Waiting for 1 backg'],
    ['a row wrapped at the pane\'s edge', '  ● [07:19:01] sleep 300\n    running'],
  ])('says none beside %s', (_what, row) => {
    expect(left(tray(command, ...row.split('\n')))).toEqual({ busy: true, ...NONE })
  })

  it('reads a narrow pane\'s tray', () => {
    const narrow = (row: string) => redrawn(fixture('idle-first-42x18'), (rows, at) => { rows.splice(at(/^\? for shortcuts/), 0, row, '─'.repeat(42)) })
    expect(left(narrow('  ● [07:19:01] sleep 300 running'))).toEqual({ busy: true, background: 1, waits: true })
    expect(left(narrow('  ● [07:19:01] npm run a-long-script-na'))).toEqual({ busy: true, ...NONE })
  })

  // Made from the captures: agy 1.6.3 draws the same tray in a turn, over `esc to cancel`.
  describe('while its turn is at work', () => {
    const SPINNER = '\u001b[33m⣻\u001b[39m Running command...'
    const working = (footer: string, over: string[] = [], draft = '') => redrawn(fixture(ONE), (rows, at) => {
      rows[at(/^\? for shortcuts/)] = footer
      if (draft) rows[at(/^>$/)] = `\u001b[94m>\u001b[39m ${draft}`
      rows.splice(at(draft ? /^> half/ : /^>$/) - 1, 0, ...over)
    })
    it.each<[string, string]>([
      ['its own row', working('esc to cancel          Gemini 4 Neon · high · 1 task(s) · /tasks', [SPINNER])],
      ['its own row, its spinner off the screen', working('esc to cancel          Gemini 4 Neon · high · 1 task(s) · /tasks')],
      ['a draft in its box', working('esc to cancel          Gemini 4 Neon · high · 1 task(s) · /tasks', [SPINNER], 'half a thought')],
      ['a message queued', working('  Press up to edit queued messages', [SPINNER, '▸ wait for the deploy (alt+m to send immediately)'])],
      ['the person\'s own status line in place of its row', working('my own line', [SPINNER, '└ Tip: Press ? to see keyboard shortcuts.'])],
    ])('says none, by %s', (_what, screen) => {
      expect(left(screen)).toEqual({ busy: true, ...NONE })
    })

    it('says one with a draft in its box and no turn', () => {
      expect(left(working('                       Gemini 4 Neon · high · 1 task(s) · /tasks', [], 'half a thought'))).toEqual({ busy: true, background: 1, waits: true })
    })

    it('says one under an answer that quotes the spinner', () => {
      expect(left(working('? for shortcuts', ['  ⣻ Running command...']))).toEqual({ busy: true, background: 1, waits: true })
    })
  })

  // Made from the captures.
  it('counts no row that only looks like the tray', () => {
    const row = '  ● [07:19:01] sleep 300 running', wide = '─'.repeat(110)
    const idle = (change: (rows: string[], at: (row: RegExp) => number) => void) => left(redrawn(fixture('idle-after-turn-110x32'), change))
    const says = (...rows: string[]) => idle((lines, at) => { lines.splice(at(/All done\.$/) + 1, 0, ...rows) })
    expect(says(row)).toEqual({ busy: false, ...NONE })
    // agy's whole box with its tray, at the edge and indented as an answer is.
    for (const edge of ['', '  ']) {
      expect(says(...[wide, '>', wide, row, wide, '? for shortcuts'].map((line) => `${edge}${line}`))).toEqual({ busy: false, ...NONE })
    }
    // A draft's own row, and the person's own status line.
    expect(idle((lines, at) => {
      const box = at(/^>$/)
      lines.splice(box, 1, '\u001b[94m>\u001b[39m why does it say', row)
      lines[at(/^\? for shortcuts/)] = ''
    })).toEqual({ busy: false, ...NONE })
    expect(left(redrawn(fixture('idle-custom-statusline-90x20'), (lines, at) => { lines[at(/^my own line$/)] = row }))).toEqual({ busy: false, ...NONE })
  })

  it('a dialog over the tray says none', () => {
    expect(left(fixture('permission-110x32'))).toMatchObject(NONE)
  })
})

/** Each made from a capture: agy's box or key row quoted, sent or left over, which no capture shows alone. */
describe('what only looks like agy\'s box', () => {
  const WIDE = '─'.repeat(110)
  const quoted = (edge: string) => [WIDE, '>', WIDE, '? for shortcuts'].map((row) => `${edge}${row}`)

  it('a sent message, no box under it', () => {
    expect(read(redrawn(fixture('idle-after-turn-110x32'), (rows, at) => { rows.length = at(/All done\.$/) + 1 })))
      .toEqual({ pane: UNTOLD, teamHold: 'team_waiting_idle', messageHold: 'prompt_hidden' })
  })

  it('a sent message under a rule as wide as the pane, right over the box', () => {
    expect(read(redrawn(fixture('idle-after-turn-110x32'), (rows, at) => {
      const sent = at(/^> Please/)
      rows[sent - 1] = WIDE
      rows.splice(sent + 1, at(/All done\.$/) + 1 - sent)
    }))).toEqual({ pane: IDLE, teamHold: null, messageHold: null })
  })

  it.each([['indented, as an answer is', '  '], ['at the edge', '']])('an idle box quoted in an answer, %s, over the live one', (_how, edge) => {
    const over = (name: string, live: RegExp) => read(redrawn(fixture(name), (rows, at) => { rows.splice(at(live) - 1, 0, ...quoted(edge)) }))
    expect(over('draft-two-lines-110x32', /^> first line/)).toMatchObject({ pane: DRAFT, teamHold: 'team_waiting_draft' })
    expect(over('working-queued-110x32', /^>$/)).toMatchObject({ pane: UNTOLD, teamHold: null })
    expect(over('permission-110x32', /^Command$/)).toMatchObject({ pane: DIALOG, teamHold: 'team_waiting_user' })
    expect(over('model-picker-110x32', /^>$/)).toMatchObject({ pane: DIALOG, teamHold: 'team_waiting_user', messageHold: 'prompt_hidden' })
    expect(over('idle-after-turn-110x32', /^>$/)).toEqual({ pane: IDLE, teamHold: null, messageHold: null })
  })

  it('agy\'s row for a turn quoted in an answer over an idle box: neither held nor busy', () => {
    const screen = redrawn(fixture('idle-after-turn-110x32'), (rows, at) => {
      rows.length = at(/^\? for shortcuts/) + 1
      rows.splice(at(/All done\.$/) + 1, 0, '  Press esc to cancel it.')
    })
    expect(read(screen)).toEqual({ pane: IDLE, teamHold: null, messageHold: null })
    expect(legacyScreen('agy', screen).busy).toBe(false)
  })

  it('a dialog\'s key row quoted in an answer over an idle box', () => {
    expect(read(redrawn(fixture('idle-after-turn-110x32'), (rows, at) => { rows.splice(at(/All done\.$/) + 1, 0, '  ↑/↓ Navigate · enter Select') })))
      .toEqual({ pane: IDLE, teamHold: null, messageHold: null })
  })

  it('a picker under a draft that would open a list: its Enter picks', () => {
    expect(read(redrawn(fixture('model-picker-110x32'), (rows, at) => { rows[at(/^>$/)] = '\u001b[94m>\u001b[39m /btw' })))
      .toEqual({ pane: DIALOG, teamHold: 'team_waiting_user', messageHold: 'prompt_hidden' })
  })

  // An open list ends on the same keys as these, and `popup_open` lets the Enter through, which would answer.
  it.each([
    ['trust-110x32', 'prompt_hidden'], ['sign-in-110x32', 'prompt_hidden'], ['model-picker-110x32', 'prompt_hidden'],
    ['question-110x32', 'question_open'], ['permission-110x32', 'permission_open'],
  ])('%s under a box whose draft would open a list, left by an agy before it', (name, messageHold) => {
    const before = fixture('draft-slash-two-rows-110x40').trimEnd()
    expect(read([before, fixture(name)].join('\n'))).toEqual({ pane: DIALOG, teamHold: 'team_waiting_user', messageHold })
  })

  // Made from the captured status line of the person's own: what else could be drawn under a box, agy's hint and all.
  it.each([
    ['a gap', ['', 'user@computer project % ']],
    ['a rule', [WIDE, 'Command']],
    ['a rule with the context used', [`${'─'.repeat(100)} ctx 42% ──`, 'Command']],
    ['a row that starts with `>`', ['> 1. Yes, run command', '  2. No, cancel']],
    ['a second hint of agy\'s', ['? for shortcuts']],
    ['agy\'s row for a dialog', ['esc to cancel']],
    ['more rows than a status line has', ['three', 'four', 'five', 'six']],
  ])('a box over %s', (_what, more) => {
    for (const name of ['idle-stacked-statusline-110x30', 'idle-two-row-statusline-110x30']) {
      expect(read(redrawn(fixture(name), (rows, at) => { rows.splice(at(/own (?:line|row)$/) + 1, more.length, ...more) })))
        .toEqual({ pane: UNTOLD, teamHold: 'team_waiting_idle', messageHold: 'prompt_hidden' })
    }
  })

  it('a box over a key row of agy\'s: a dialog', () => {
    expect(read(redrawn(fixture('idle-stacked-statusline-110x30'), (rows, at) => { rows.splice(at(/^my own line$/) + 1, 1, '  ↑/↓ Navigate · enter Select') })))
      .toEqual({ pane: DIALOG, teamHold: 'team_waiting_user', messageHold: 'prompt_hidden' })
  })

  // The box stays, but never agy's own row under it. What tells the second from an agy with a status line of the person's own
  // is its process, which core/input.ts asks for before it reads the screen: every message is refused there.
  it.each([
    ['ended-quit-90x26', 'team_waiting_idle', 'prompt_hidden'], ['ended-ctrl-c-90x26', null, null], ['ended-killed-90x26', 'team_waiting_idle', 'prompt_hidden'],
  ])('%s: a box an agy left above a shell prompt is never idle', (name, teamHold, messageHold) => {
    expect(read(fixture(name))).toEqual({ pane: UNTOLD, teamHold, messageHold })
    expect(legacyScreen('agy', fixture(name)).busy).toBe(false)
  })

  it('types nothing at a box an agy left, its process gone', async () => {
    const typed = vi.fn(), pressed = vi.fn(), captured = vi.fn(async () => fixture('ended-ctrl-c-90x26')), submission = namesKey()
    const write = messageWriter({
      submission,
      resolve: () => ({ agentId: 'a', sessionId: 's', engine: 'agy' }) as RegisteredSession,
      readScreen: async (session, capture) => legacyScreen(session.engine, capture),
      terminal: { validateTerminal: async () => false, captureTerminal: captured, submitTerminalAction: typed, keyTerminalAction: pressed } as unknown as InputDeps['terminal'],
    })
    expect(await write('a', 'hello')).toMatchObject({ state: 'failed', dispatch: 'not_started' })
    for (const never of [captured, typed, submission.nextKey, pressed]) expect(never).not.toHaveBeenCalled()
  })

  it('a dialog left by an agy that ended, a shell prompt under it', () => {
    expect(read(redrawn(fixture('trust-110x32'), (rows, at) => { rows[at(/^\s+Gemini.*high$/) + 1] = 'user@computer project % ' })))
      .toEqual({ pane: UNTOLD, teamHold: 'team_waiting_idle', messageHold: 'prompt_hidden' })
  })
})

// #6216. `busy` stays false with a draft, for its other readers; agy's own row under the box, or its spinner over it, tells.
describe('agy\'s own turn, as a Stop reads it', () => {
  it.each([...WORKING, ...WORKING_UNDER])('%s: drawn', (name) => { expect(legacyScreen('agy', fixture(name)).turn).toEqual({ drawn: true }) })

  it.each(['idle-exit-hint-110x32', 'draft-42x18', 'stopped-draft-80x24', 'stopped-queued-80x24', 'popup-slash-110x32', 'popup-at-110x32'])(
    '%s: not drawn', (name) => { expect(legacyScreen('agy', fixture(name)).turn).toEqual({ drawn: false }) })

  // Its own hint under the box says so, which it takes away for words and for a turn.
  it.each(['idle-first-110x32', 'idle-background-110x32', 'background-waiting-130x40'])(
    '%s: over, its box empty', (name) => { expect(legacyScreen('agy', fixture(name)).turn).toEqual({ drawn: false, empty: true }) })

  it.each(['idle-subagent-110x30', 'background-helper-working-130x40', 'background-helper-waiting-130x40'])(
    '%s: a sub-agent at work with its own turn over', (name) => { expect(legacyScreen('agy', fixture(name)).turn).toEqual({ drawn: false, agents: true }) })

  // What its Esc puts back in the box, one being sent too until the agent has read it.
  it.each([...WORKING, ...WORKING_UNDER, 'stopped-queued-80x24', 'stopped-two-110x40', 'idle-first-110x32'])('%s: says a message waits only where its queue shows one', (name) => {
    expect(legacyScreen('agy', fixture(name)).waiting).toBe(/^working-(?:queued|two-queued|sending|sent-now-42)/.test(name) ? true : undefined)
  })

  // Made from the capture: the person's own status line in place of agy's row.
  it('is told by its spinner under a status line of the person\'s', () => {
    expect(legacyScreen('agy', redrawn(fixture('working-draft-80x24'), (rows, at) => { rows[at(/^esc to cancel/)] = 'my own row' })).turn).toEqual({ drawn: true })
  })

  it.each(['permission-110x32', 'question-110x32'])('%s: says nothing, its box not on the screen', (name) => {
    expect(legacyScreen('agy', fixture(name)).turn).toBeUndefined()
  })

  it('says nothing for another engine', () => { expect(legacyScreen('opencode', fixture('working-42x21')).turn).toBeUndefined() })
})
