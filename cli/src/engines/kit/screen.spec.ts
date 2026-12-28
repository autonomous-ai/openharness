import { describe, expect, it } from 'vitest'
import { screen as claude } from '../claude/screen.js'
import { screen as codex } from '../codex/screen.js'
import { OTHER_ENGINES } from '../otherEngines.js'
import { legacyScreen } from '../../lib/legacyScreen.js'
import { terminalScreen } from './screen.js'

// #6045: the words for work that goes on with no turn running ("N background tasks", "goal active", "pursuing goal") are
// read where the agent draws its state now, never in what was said above it.

const RULE = '─'.repeat(100)
const PROMPT = [`\x1b[38;5;244m${RULE}`, '\x1b[39m❯ ', `\x1b[38;5;244m${RULE}`, '',
  '\x1b[39m  \x1b[38;5;211m⏵⏵ bypass permissions on\x1b[38;5;248m (shift+tab to cycle)\x1b[39m']
const WAIT = '\x1b[38;5;248m✻\x1b[39m \x1b[38;5;248mWaiting for \x1b[1m1\x1b[0m\x1b[38;5;248m background agent to finish\x1b[39m'
const DONE = '\x1b[38;5;248m✻\x1b[39m \x1b[38;5;248mSautéed for 15s · done 5:36 PM\x1b[39m'
const said = (text: string) => `\x1b[38;5;231m⏺\x1b[39m ${text}`
const busy = (...rows: string[]) => claude.inspect([...rows, ...PROMPT].join('\n')).busy

// The live screen's last rows (0.7.85, Claude Code), every name and sentence replaced: same rows, same colours. The wait
// line is 14 rows from the end.
const LIVE = [
  said('The list is fixed.'), '',
  '  Nothing else is left to do.', '',
  WAIT, '',
  '\x1b[38;5;114m⏺\x1b[39m Agent "Fix the list" finished\x1b[38;5;248m · 21h 54m 4s\x1b[39m', '',
  said('The agent sent a last note: its report stands. Nothing changes, and nothing of mine is'),
  '  running.', '',
  DONE,
  `${' '.repeat(63)}\x1b[38;5;114m✔ Update installed · /restart to apply\x1b[39m`,
]

describe('Claude Code', () => {
  it('a wait for a background agent that has ended is no work', () => {
    expect(busy(...LIVE)).toBe(false)
  })
  it('an answer that names background tasks is no work', () => {
    expect(busy(said('I ended the 2 background tasks.'), '', DONE)).toBe(false)
  })
  it('an answer that names its goal is no work', () => {
    expect(busy(said('The /goal active line is gone: the goal is met.'), '', DONE)).toBe(false)
  })

  // Controls.
  it('the live screen without its wait line is no work', () => {
    expect(busy(...LIVE.map((row) => row === WAIT ? '' : row))).toBe(false)
  })
  it('the wait is work while it is the last thing said', () => {
    expect(busy(said('I wait for it.'), '', WAIT, '')).toBe(true)
  })
  it('the wait is work under a line that says nothing, such as a tip', () => {
    expect(busy(said('I wait for it.'), '', WAIT, '  Tip: Use /btw for a quick question', '')).toBe(true)
  })
  it('a count under the prompt is work', () => {
    expect(claude.inspect('❯\n  2 background tasks').busy).toBe(true)
    expect(claude.inspect([said('Nothing runs.'), '', ...PROMPT, '  1 background agent'].join('\n')).busy).toBe(true)
  })
  it('a goal under the prompt is work', () => {
    expect(claude.inspect([said('On it.'), '', ...PROMPT, '  ◎ /goal active (41m)'].join('\n')).busy).toBe(true)
  })
  it('the wait is work under a line the person typed that ran no turn, such as /model', () => {
    // Harness types `/model` and `/effort` for a model change; the background agent runs on.
    expect(busy(said('I wait for it.'), '', WAIT, '', '❯ /model opus', '  ⎿  Set model to Opus', '')).toBe(true)
  })
  it('the wait is work under a notice drawn at the right', () => {
    expect(busy(said('I wait for it.'), '', WAIT, `${' '.repeat(60)}● 1 MCP server failed`, '')).toBe(true)
  })
  it('a list in an answer that names background tasks is no work', () => {
    expect(busy(said('Summary:'), '  * I ended the 2 background tasks.', '', DONE)).toBe(false)
  })
  it('on Windows, its boxed prompt is read too', () => {
    const was = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      const box = (...rows: string[]) => claude.inspect([...rows, RULE, '> ', RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)'].join('\n')).busy
      expect(box(said('I ended the 2 background tasks.'), '', DONE)).toBe(false)
      expect(box(said('I wait for it.'), '', WAIT, '')).toBe(true)
      // A row selected in the agent list under the boxed prompt, a count in the footer between them.
      const listed = [said('I wait for it.'), '', RULE, '> ', RULE, '  ⏸ manual mode on · 2 background tasks', '  ● main',
        '❯ ◯ general-purpose  Count to three                                         8s']
      expect(claude.inspect(listed.join('\n')).busy).toBe(true)
      // A line of the person's above the boxed prompt is drawn as a prompt too: the box is still the prompt.
      expect(box('❯ Say ok.', said('I ended the 2 background tasks.'), '', DONE)).toBe(false)
      expect(claude.inspect(['❯ Say ok.', said('Done.'), '', DONE, RULE, '> ', RULE,
        '  ⏵⏵ bypass permissions on (shift+tab to cycle) · 2 background tasks', '  ◯ general-purpose  Look at a thing   9s · ↓ 15 tokens'].join('\n')).busy).toBe(true)
    } finally {
      Object.defineProperty(process, 'platform', was)
    }
  })
  // A real Claude Code 2.1.357 in a throwaway container, on a made-up API (#6045's run): the lead started a sub-agent in
  // the background, the person said one more line while it ran, and the sub-agent ended a minute in.
  const RULE80 = '─'.repeat(80)
  it('the real run: work while the sub-agent runs, none once it ended', () => {
    const running = ['  ⎿  Backgrounded agent (↓ to manage · ctrl+o to expand)', '', '● I wait for it.', '',
      '✻ Waiting for 1 background agent to finish', '', '❯ Say ok.', '', '● It ended. Nothing runs now.', '',
      '✻ Waiting for 1 background agent to finish', '', RULE80, '❯', RULE80, '  ⏸ manual mode on · ↓ to manage',
      "  tmux focus-events off · add 'set -g focus-events on' to ~/.tmux.conf and re…", '', '  ● main',
      '  ◯ general-purpose  Count to three                                        13s']
    const ended = ['● I wait for it.', '', '✻ Waiting for 1 background agent to finish', '', '❯ Say ok.', '',
      '● It ended. Nothing runs now.', '', '✻ Waiting for 1 background agent to finish', '',
      '● Agent "Count to three" finished · 1m 0s', '', '● It ended. Nothing runs now.', '', '✻ Baked for 1m 0s · done 11:12 AM', '',
      RULE80, '❯', RULE80, '  ⏸ manual mode on · /tasks to see subagents']
    expect(claude.inspect(running.join('\n')).busy).toBe(true)
    expect(claude.inspect(ended.join('\n')).busy).toBe(false)
  })
  // Claude Code 2.1.357's agent list under the prompt, a row selected with Down (the real run): the selected row's `❯` is
  // at the edge, as the prompt's is.
  const selected = (above: string, footer: string) => [above, '', RULE80, '❯', RULE80, footer,
    "  tmux focus-events off · add 'set -g focus-events on' to ~/.tmux.conf and re…", '  ● main',
    '❯ ◯ general-purpose  Count to three                                         8s']
  it('the real run: a row selected in the agent list under the prompt, while the sub-agent runs, is work', () => {
    expect(claude.inspect(['● I wait for it.', '', ...selected('✻ Waiting for 1 background agent to finish',
      '  enter to view · x to stop')].join('\n')).busy).toBe(true)
  })
  it('a count under the prompt is work with a row selected in a list below it', () => {
    expect(claude.inspect([said('I wait for it.'), ...selected('', '  ⏸ manual mode on · 2 background tasks')].join('\n')).busy).toBe(true)
  })
  it('with no row of the agent\'s in the last rows and two rows like a prompt, it can\'t be told: the words make it busy', () => {
    // A long answer pushed its bullet out of the last 16 rows, with no turn's end line, and a row is selected in the list
    // under the prompt (Builder07's case).
    const answer = [said('A long answer:'), ...Array.from({ length: 12 }, (_, i) => `  line ${i + 1} of the answer`)]
    expect(claude.inspect([...answer, ...selected('', '  ⏸ manual mode on · 2 background tasks')].join('\n')).busy).toBe(true)
  })
  // PM's point 4: where no prompt can be found, the screen can't be told, so the words still make it busy.
  it('with no prompt on the screen, the words still make it busy', () => {
    expect(claude.inspect([said('I ended the 2 background tasks.'), '', DONE].join('\n')).busy).toBe(true)
    expect(claude.inspect([said('Done.'), '', '  ◎ /goal active (41m)'].join('\n')).busy).toBe(true)
  })
})

describe('Codex', () => {
  const composer = '\x1b[1m›\x1b[0m \x1b[2mAsk Codex to do anything\x1b[0m'
  const status = (goal = '') => `  gpt-5.6-sol default · /tmp/project                      \x1b[35m${goal}\x1b[0m`
  const read = (...rows: string[]) => codex.inspect(rows.join('\n')).busy

  it('an answer that names a goal is no work', () => {
    expect(read('• The goal active flag is off now.', '', composer, '', status())).toBe(false)
    expect(read('• I stopped pursuing goal one: it is met.', '', composer, '', status('Goal achieved (41m)'))).toBe(false)
  })
  it('an answer that names background tasks is no work', () => {
    expect(read('• I ended the 2 background tasks.', '', composer, '', status())).toBe(false)
  })

  // Controls.
  it('a goal pursued on the status line is work', () => {
    expect(read('• On it.', '', composer, '', status('Pursuing goal (41m)'))).toBe(true)
    expect(read('• On it.', '', composer, '', '  ◎ goal active (41m)')).toBe(true)
  })
  it('with no prompt on the screen, the words still make it busy', () => {
    expect(read('• I stopped pursuing goal one: it is met.', '')).toBe(true)
  })
})

describe('every other engine, and a terminal', () => {
  const readers = [...OTHER_ENGINES.map((engine) => [engine, (capture: string) => legacyScreen(engine, capture)] as const),
    ['terminal', terminalScreen] as const]

  // Each engine's own prompt marker (kit/pane.ts `promptMarker`).
  const mark = (engine: string) => engine === 'cursor' ? '→' : engine === 'opencode' ? '┃' : '❯'

  it.each(readers)('%s: words above its prompt are no work', (engine, read) => {
    for (const words of ['I ended the 2 background tasks.', 'The goal active flag is off.', 'I stopped pursuing goal one.']) {
      expect(read(`${words}\n\n${mark(engine)} \n`).busy, words).toBe(false)
    }
  })
  it.each(readers)('%s: with no prompt on the screen, the words still make it busy', (_, read) => {
    expect(read('I ended the 2 background tasks.\n').busy).toBe(true)
  })
})
