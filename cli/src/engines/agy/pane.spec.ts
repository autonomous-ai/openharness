/**
 * agy's pane, read off real screens of 1.6.3 (`__fixtures__/`, cleaned): its composer draws `>`, as its dialogs' rows, its
 * lists and the person's sent messages do. A screen made from a capture rather than captured says so where it is made.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { messageWriter, type InputDeps } from '../../core/input.js'
import { legacyScreen } from '../../lib/legacyScreen.js'
import type { RegisteredSession } from '../../lib/registry.js'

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
    // Typed while a turn runs.
    'working-draft-60x24', 'working-draft-long-110x40',
  ])('%s holds a draft, its box found: the check before an Enter reads the same screen', (name) => {
    expect(read(fixture(name))).toEqual({ pane: DRAFT, teamHold: 'team_waiting_draft', messageHold: null })
  })

  it.each(['popup-slash-110x32', 'popup-at-110x32'])('%s: an open list is a draft, and Enter would pick from it', (name) => {
    expect(read(fixture(name))).toEqual({ pane: DRAFT, teamHold: 'team_waiting_draft', messageHold: 'popup_open' })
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

  it.each([
    'working-tool-110x32', 'working-42x21',
    // Its box empty, with no `esc to cancel` under it.
    'working-queued-110x32', 'working-two-queued-110x40',
    // The hint that tells an idle agy replaced: by the person's own status line, and for a second.
    'idle-custom-statusline-90x20', 'idle-exit-hint-110x32',
  ])('%s waits, and the person can still type', (name) => {
    expect(read(fixture(name))).toEqual({ pane: UNTOLD, teamHold: 'team_waiting_idle', messageHold: null })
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
    const typed = vi.fn(async () => ({ state: 'succeeded' as const, dispatch: 'executed' as const }))
    const write = messageWriter({
      resolve: () => ({ agentId: 'a', sessionId: 's', engine: 'agy' }) as RegisteredSession,
      readScreen: async (session, capture) => legacyScreen(session.engine, capture),
      terminal: { validateTerminal: async () => true, captureTerminal: async () => screen, submitTerminalAction: typed } as unknown as InputDeps['terminal'],
    })
    expect(await write('a', '1')).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'prompt_hidden' })
    expect(await write('a', '1', (_session, reading) => reading!.teamHold)).toEqual({ state: 'failed', dispatch: 'not_started', reason: 'team_waiting_idle' })
    expect(typed).not.toHaveBeenCalled()
  })
})

describe('an idle agy', () => {
  it.each([
    'idle-first-110x32', 'idle-first-42x18', 'idle-first-30x24', 'idle-short-80x9', 'idle-after-turn-110x32', 'idle-after-cancel-110x32',
    'idle-after-skip-110x52', 'idle-after-quote-110x46', 'idle-error-card-110x36', 'idle-side-card-110x40', 'idle-esc-hint-110x40',
    'idle-plan-110x32', 'idle-background-110x32', 'background-focused-110x32',
  ])('%s takes a message', (name) => {
    expect(read(fixture(name))).toEqual({ pane: IDLE, teamHold: null, messageHold: null })
  })

  it.each(['idle-background-110x32', 'background-focused-110x32'])('%s: its background task is its activity, so it is busy', (name) => {
    expect(legacyScreen('agy', fixture(name))).toMatchObject({ busy: true, activity: { label: 'background task', indicator: expect.stringMatching(/● \[\d\d:\d\d:\d\d\] sleep 4\d running$/) } })
  })

  it('with no task running it is not busy', () => {
    expect(legacyScreen('agy', fixture('idle-after-turn-110x32'))).toMatchObject({ busy: false, activity: null })
  })

  // Both made from a capture, by agy's own changelog: an opt-in setting writes the context used into the box's bottom rule,
  // and the tray holds subagents and swarms as well as tasks.
  it.each([' ctx 42% ', ' ctx 420k/1M '])('takes a message with the context used in its box\'s bottom rule (%s)', (used) => {
    const gauge = (name: string) => redrawn(fixture(name), (rows, at) => {
      const bottom = at(/^─+$/)
      rows[bottom] = rows[bottom].replace(new RegExp(`─{${used.length + 2}}(?=[^─]*$)`), `${used}──`)
      expect(plain(rows[bottom])).toBe(`${'─'.repeat(108 - used.length)}${used}──`)
    })
    expect(read(gauge('idle-after-turn-110x32'))).toEqual({ pane: IDLE, teamHold: null, messageHold: null })
    expect(read(gauge('draft-two-lines-110x32'))).toEqual({ pane: DRAFT, teamHold: 'team_waiting_draft', messageHold: null })
    expect(read(gauge('idle-background-110x32'))).toEqual({ pane: IDLE, teamHold: null, messageHold: null })
  })

  it.each(['  ● reviewer (Gemini 4 Neon) Generating', '  Swarm(tidy up) one post Done'])('takes a message over a tray that holds more than tasks (%s)', (row) => {
    for (const besideTask of [true, false]) {
      const screen = redrawn(fixture('idle-background-110x32'), (rows, at) => { rows.splice(at(/^ {2}● \[/), besideTask ? 0 : 1, row) })
      expect(read(screen)).toEqual({ pane: IDLE, teamHold: null, messageHold: null })
      expect(legacyScreen('agy', screen)).toMatchObject({ busy: true, activity: { indicator: expect.stringContaining(row.trim()) } })
    }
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
    expect(over('working-queued-110x32', /^>$/)).toMatchObject({ pane: UNTOLD, teamHold: 'team_waiting_idle' })
    expect(over('permission-110x32', /^Command$/)).toMatchObject({ pane: DIALOG, teamHold: 'team_waiting_user' })
    expect(over('model-picker-110x32', /^>$/)).toMatchObject({ pane: DIALOG, teamHold: 'team_waiting_user', messageHold: 'prompt_hidden' })
    expect(over('idle-after-turn-110x32', /^>$/)).toEqual({ pane: IDLE, teamHold: null, messageHold: null })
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

  it('a box or a dialog left on screen by an agy that ended, a shell prompt under it', () => {
    const ended = { pane: UNTOLD, teamHold: 'team_waiting_idle', messageHold: 'prompt_hidden' }
    const prompt = 'user@computer project % '
    expect(read(redrawn(fixture('idle-first-110x32'), (rows, at) => { rows[at(/^\? for shortcuts/) + 1] = prompt }))).toEqual(ended)
    expect(read(redrawn(fixture('draft-42x18'), (rows, at) => { rows[at(/^\s+Gemini.*high$/) + 1] = prompt }))).toEqual(ended)
    expect(read(redrawn(fixture('trust-110x32'), (rows, at) => { rows[at(/^\s+Gemini.*high$/) + 1] = prompt }))).toEqual(ended)
  })
})
