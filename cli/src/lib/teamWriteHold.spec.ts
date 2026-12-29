import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { screen as claudeScreen } from '../engines/claude/screen.js'
import { claudeBox } from '../engines/kit/pane.js'
import { teamWriteHold } from './teamWriteHold.js'
import { SHORT_PANE_ROWS, shortPane } from '../testing/shortPane.js'
import { CLAUDE_REWIND_CONFIRM, CLAUDE_REWIND_EMPTY, CLAUDE_REWIND_LIST, CODEX_BROWSING_SCROLLBACK } from './__fixtures__/rewindPickers.js'

it('holds multiline drafts with an empty first line', () => {
  expect(teamWriteHold('claude', '────────────\n❯\n  a human draft\n────────────\n  ? for shortcuts')).toBe('team_waiting_draft')
  expect(teamWriteHold('codex', '›\n  a human draft\n  100% context left')).toBe('team_waiting_draft')
})
it('accepts proven empty composers and refuses unrecognized surfaces', () => {
  expect(teamWriteHold('claude', '────────────\n❯\n────────────\n  ? for shortcuts')).toBeNull()
  expect(teamWriteHold('codex', '›\n\n  100% context left')).toBeNull()
  expect(teamWriteHold('claude', 'session unavailable')).toBe('team_waiting_idle')
  expect(teamWriteHold('grok', null)).toBe('team_waiting_unavailable')
})

/** Claude Code at work: its spinner over the prompt box, `esc to interrupt` in the footer under it. */
const RULE = '─'.repeat(60)
const claudeWorking = (composer = '❯ ') => ['❯ tidy up the release script', '', '⏺ Running the tests first.', '',
  '✻ Pondering… (12s · ↓ 1.2k tokens · esc to interrupt)', '', RULE, composer, RULE,
  '  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt', ''].join('\n')
/** Codex at work: its status row over the composer and its placeholder. */
const codexWorking = (composer = '\u001b[1m›\u001b[0m \u001b[2mAsk Codex to do anything\u001b[0m') => ['› tidy up the release script', '',
  '• Running the tests first.', '', '◦ Working (5s • esc to interrupt)', '', composer, '', '  gpt-6-astra low · 100% context left'].join('\n')

// #4836: an engine that takes typing while its turn runs (engines/submissionPolicies.ts `typesWhileBusy`) is typed
// into at once, as a person types into it; a message waited for the turn's end, or for the hook's next tool call.
it('lets a delivery into a working Claude Code or Codex with an empty composer', () => {
  expect(teamWriteHold('claude', claudeWorking())).toBeNull()
  expect(teamWriteHold('codex', codexWorking())).toBeNull()
  expect(teamWriteHold('codex', 'Working (esc to interrupt)\n›\n  100% context left')).toBeNull()
})

it('still holds a delivery to a working Claude Code or Codex for a dialog, a draft or no composer', () => {
  expect(teamWriteHold('claude', readFileSync(new URL('./__fixtures__/permission-claude.txt', import.meta.url), 'utf8'))).toBe('team_waiting_user')
  expect(teamWriteHold('codex', readFileSync(new URL('./__fixtures__/permission-codex.txt', import.meta.url), 'utf8'))).toBe('team_waiting_user')
  expect(teamWriteHold('claude', claudeWorking('❯ half a thought'))).toBe('team_waiting_draft')
  expect(teamWriteHold('claude', claudeWorking('❯ ').replace(`❯ \n${RULE}`, `❯ \n  a second line\n${RULE}`))).toBe('team_waiting_draft')
  expect(teamWriteHold('codex', codexWorking('› keep this draft'))).toBe('team_waiting_draft')
  expect(teamWriteHold('codex', '◦ Working (5s • esc to interrupt)\n\n  100% context left')).toBe('team_waiting_idle')
})

// A dialog taller than its pane loses its top in Claude Code's fullscreen renderer, which keeps no history (#4872); 8 rows
// cuts every dialog the captures hold (Desktop's floor is 12): the working panes above, as a pane that short shows them.
it('reads a working Claude Code or Codex in a pane 8 rows tall as at its full height', () => {
  const panes: Array<['claude' | 'codex', string, string | null]> = [
    ['claude', claudeWorking(), null],
    ['claude', claudeWorking('❯ half a thought'), 'team_waiting_draft'],
    ['claude', claudeWorking('❯ ').replace(`❯ \n${RULE}`, `❯ \n  a second line\n${RULE}`), 'team_waiting_draft'],
    ['codex', codexWorking(), null],
    ['codex', codexWorking('› keep this draft'), 'team_waiting_draft'],
  ]
  for (const [engine, pane, hold] of panes) {
    expect(shortPane(pane).split('\n')).toHaveLength(SHORT_PANE_ROWS)
    expect(teamWriteHold(engine, pane)).toBe(hold)
    expect(teamWriteHold(engine, shortPane(pane))).toBe(hold)
  }
})

it('keeps a delivery to a working engine that does not take typing mid-turn waiting for the turn to end', () => {
  // The same screen as Claude Code's above, read for an engine with no `typesWhileBusy`.
  expect(teamWriteHold('hermes', claudeWorking())).toBe('team_waiting_idle')
  expect(teamWriteHold('hermes', claudeWorking().replaceAll('esc to interrupt', 'ready'))).toBeNull()
})

it('recognizes the native Codex placeholder above its configurable model and task footer', () => {
  const footer = '  gpt-6-astra low · /tmp/fixture · Await team introduction'
  expect(teamWriteHold('codex', `\u001b[1m›\u001b[0m \u001b[2mAsk Codex to do anything\u001b[0m\n\n${footer}`)).toBeNull()
  expect(teamWriteHold('codex', `›\n  a human draft\n${footer}`)).toBe('team_waiting_draft')
  expect(teamWriteHold('codex', `› Keep this draft\n${footer}`)).toBe('team_waiting_draft')
})

it('holds a delivery while Codex browses its transcript, where its Enter would rewind the conversation', () => {
  const browsing = '\u001b[2m› Ask Codex to do anything\u001b[0m\n\n\u001b[36mBrowsing transcript\u001b[0m · ↑↓/jk scroll · ←→/hl prompts · ↵ rewind · esc back'
  expect(teamWriteHold('codex', browsing)).toBe('team_waiting_user')
})

it('holds a delivery while Claude Code\'s Rewind menu is open, as someone at the pane rather than by luck', () => {
  // Read before as an idle prompt (`❯ (current)` is italic) held only by its `Esc to cancel`, or as a
  // draft: a person's own message went in, and its Enter closed the menu or confirmed a rewind.
  for (const screen of [CLAUDE_REWIND_LIST, CLAUDE_REWIND_CONFIRM, CLAUDE_REWIND_EMPTY]) expect(teamWriteHold('claude', screen)).toBe('team_waiting_user')
  // And Codex's scrollback browser, a pager over the whole pane, the same way as its fullscreen one.
  expect(teamWriteHold('codex', CODEX_BROWSING_SCROLLBACK)).toBe('team_waiting_user')
})

it('does not read the IDE context chip in an empty Claude composer as a human draft', () => {
  // A real capture (tmux capture-pane -e, 2026-10-21) of an idle agent's pane with `.env` open in the IDE. It was held as
  // `team_waiting_draft`, and the delivery was retried every second for minutes.
  const idle = readFileSync(new URL('./__fixtures__/claude-ide-chip-idle.txt', import.meta.url), 'utf8')
  expect(teamWriteHold('claude', idle)).toBeNull()
  expect(teamWriteHold('claude', idle.replace('[⧉ In .env]', '[⧉ In .env] [⧉ Selected 3 lines from a.ts]'))).toBeNull()
  // Anything typed beside a chip is still somebody's draft.
  expect(teamWriteHold('claude', idle.replace('[⧉ In .env]', '[⧉ In .env] fix the'))).toBe('team_waiting_draft')
  expect(teamWriteHold('claude', idle.replace('[⧉ In .env]', 'fix the [⧉ In .env]'))).toBe('team_waiting_draft')
  // The same pane at 11:05, once its footer carried an OSC 8 link to the open PR: the user's next message sat
  // as Queued behind the same chip.
  const linked = readFileSync(new URL('./__fixtures__/claude-ide-chip-idle-pr-link.txt', import.meta.url), 'utf8')
  expect(teamWriteHold('claude', linked)).toBeNull()
})

// Claude Code 2.1.358's own screens (#6246): a long name takes two rows of a narrow pane, broken inside a word, and words that
// don't fit beside a label stand on the row under it.
describe('the label of what an IDE has open, in a narrow Claude composer', () => {
  const drawn = (name: string) => readFileSync(new URL(`../engines/claude/__fixtures__/ide-${name}.txt`, import.meta.url), 'utf8')
  it.each(['long-box-empty-2.1.358-80x24', 'long-box-empty-2.1.358-40x24', 'long-box-empty-2.1.358-28x24', 'brackets-box-empty-2.1.358-80x24',
    'brackets-box-empty-2.1.358-28x24', 'space-box-empty-2.1.358-80x24', 'space-box-empty-2.1.358-28x24', 'selected-box-empty-2.1.358-80x24',
    'selected-box-empty-2.1.358-28x24'])('is no draft: %s', (name) => {
    expect(teamWriteHold('claude', drawn(name))).toBeNull()
    expect(claudeScreen.inspect(drawn(name)).pane).toMatchObject({ idle: true, draft: false })
  })
  // As behind no label: a suggestion is drawn dim, and typed by nobody.
  it('is no draft with a dim suggestion behind it', () => {
    const suggested = drawn('selected-box-empty-2.1.358-80x24').replace('selected]\u001b[39m ', 'selected]\u001b[39m \u001b[2mrun the tests\u001b[22m')
    expect(suggested).toContain('run the tests')
    expect(teamWriteHold('claude', suggested)).toBeNull()
    expect(claudeBox(suggested.split('\n'))?.typed).toBe(false)
  })
  it.each(['long-words-2.1.358-80x24', 'long-words-2.1.358-40x24', 'long-words-2.1.358-28x24', 'long-two-lines-2.1.358-80x24', 'long-two-lines-2.1.358-40x24',
    'long-two-lines-2.1.358-28x24', 'brackets-words-2.1.358-28x24', 'space-words-2.1.358-28x24', 'words-wrap-2.1.358-28x24', 'word-below-2.1.358-28x24',
    'slash-2.1.358-80x24'])('hides no words behind it: %s', (name) => {
    expect(teamWriteHold('claude', drawn(name))).toBe('team_waiting_draft')
    expect(claudeScreen.inspect(drawn(name)).pane).toMatchObject({ idle: false, draft: true })
  })
})
