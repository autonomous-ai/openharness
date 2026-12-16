import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { stripAnsi } from '../kit/pane.js'
import { composerState } from './composer.js'
import { screen } from './screen.js'

/** Real tmux captures: hooks review on 0.163 (DESKTOP-0TFH0OJ, 2026-11-04), the trust screens on 0.165 (2026-11-05, #3009)
 *  and 0.166 on Linux (2026-11-06, #3904). */
const fixture = (name: string) => readFileSync(new URL(`./__fixtures__/${name}.txt`, import.meta.url), 'utf8')

// A message typed into one of these screens answers the screen, not the agent: each holds every message until a person
// has answered it.
describe('Codex screens no message is typed into', () => {
  it.each(['0165', '0166'])('reads %s\'s restricted-folder screen as a trust prompt, as it reads the trust screen', (version) => {
    expect(screen.inspect(fixture(`codex-${version}-open-restricted`)).messageHold).toBe('trust_open')
    expect(screen.inspect(fixture('codex-0165-trust-fresh-home')).messageHold).toBe('trust_open')
  })

  it('reads the review of hooks it has not seen as a screen that waits for a person', () => {
    expect(screen.inspect(fixture('codex-0163-hooks-review')).messageHold).toBe('question_open')
  })
})

// Real captures, 100x30 (2026-12-16, #5572): Codex 0.174+ frames its composer with a rule row of `─` above and below; 0.172
// drew none. `idle-harness-flags` is launched as Harness launches it (`-c tui.fullscreen_transcript=false`), and
// `draft-paragraphs` is a message in paragraphs pasted into it as Harness types one.
describe('Codex composer framed by its rules', () => {
  const versions = ['0.175.0', '0.177.4', '0.178.0']
  const capture = (version: string, screenName: string) => fixture(`codex-${version}-${screenName}-100x30`)

  it.each(versions.flatMap((version) => ['idle', 'idle-harness-flags'].map((screenName) => [version, screenName])))(
    'reads %s %s as a composer ready for a message', (version, screenName) => {
      expect(composerState(capture(version, screenName))).toBe('ready')
      expect(screen.inspect(capture(version, screenName)).messageHold).toBeNull()
    })

  it.each(versions)('reads %s with a draft between its rules as a ready composer with a draft', (version) => {
    expect(composerState(capture(version, 'draft'))).toBe('ready')
    const reading = screen.inspect(capture(version, 'draft'))
    expect(reading.messageHold).toBeNull()
    expect(reading.teamHold).toBe('team_waiting_draft')
  })

  // A blank row between its paragraphs: the draft ends at the rule under it, not at its last blank row.
  it.each(versions)('reads %s with a draft in paragraphs between its rules as a ready composer with a draft', (version) => {
    expect(composerState(capture(version, 'draft-paragraphs'))).toBe('ready')
    const reading = screen.inspect(capture(version, 'draft-paragraphs'))
    expect(reading.messageHold).toBeNull()
    expect(reading.teamHold).toBe('team_waiting_draft')
  })

  it.each(versions)('reads %s\'s slash menu above the rule as a popup', (version) => {
    expect(composerState(capture(version, 'slash-popup'))).toBe('popup')
    expect(screen.inspect(capture(version, 'slash-popup')).messageHold).toBe('popup_open')
  })

  it.each(versions)('reads %s\'s approval prompt as a permission to answer', (version) => {
    expect(screen.inspect(capture(version, 'approval')).messageHold).toBe('permission_open')
  })

  it('reads 0.172.0, which draws no rules, as before', () => {
    expect(composerState(capture('0.172.0', 'idle'))).toBe('ready')
    expect(screen.inspect(capture('0.172.0', 'idle')).messageHold).toBeNull()
    expect(composerState(capture('0.172.0', 'draft'))).toBe('ready')
    const draft = screen.inspect(capture('0.172.0', 'draft'))
    expect(draft.messageHold).toBeNull()
    expect(draft.teamHold).toBe('team_waiting_draft')
    expect(composerState(capture('0.172.0', 'slash-popup'))).toBe('popup')
    expect(screen.inspect(capture('0.172.0', 'slash-popup')).messageHold).toBe('popup_open')
    expect(screen.inspect(capture('0.172.0', 'approval')).messageHold).toBe('permission_open')
  })

  // Only the rule counts as the separator a blank row is: anything else above the composer still reads 'absent'.
  it.each(versions)('reads the row above %s\'s composer as a separator only when blank or the rule', (version) => {
    const rows = capture(version, 'idle').split('\n')
    const above = rows.findIndex((row) => stripAnsi(row).startsWith('›')) - 1
    expect(stripAnsi(rows[above])).toMatch(/^─+$/)
    const withAbove = (row: string) => rows.with(above, row).join('\n')
    expect(composerState(withAbove(''))).toBe('ready')
    expect(composerState(withAbove('• The login bug is in auth.ts: the token is never refreshed.'))).toBe('absent')
  })
})
