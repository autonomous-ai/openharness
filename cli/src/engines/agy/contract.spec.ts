import { describe, expect, it } from 'vitest'
import { AGY_WAIT_WATCH, agyPaneIdle, agyPaneRuns } from './contract.js'

// The bottom of real agy 1.6.3 panes (#6051): blank rows dropped, rules cut to 30 columns, times as recorded.
const RULE = '─'.repeat(30)
const pane = (...rows: string[]) => rows.join('\n') + '\n'
const BELOW = (...tray: string[]) => [RULE, '>', RULE, ...tray, ...(tray.length ? [RULE] : [])]
const FOOTER = '? for shortcuts                                    Gemini 4 Neon · high'

const WAITING = {
  'a timer': pane('○ Scheduling 1 timer (20s: say hello) (ctrl+o to expand)', '  Done with the tool.',
    ...BELOW('  ● [14:35:52] 20s timer running'), `${FOOTER} · 1 task(s) · /tasks`),
  'a background command': pane('● Running (sleep 30) (ctrl+o to expand)', '  Done with the tool.',
    ...BELOW('  ● [14:39:16] sleep 30 running'), `${FOOTER} · 1 task(s) · /tasks`),
  'a sub-agent': pane('● Spawned 1 subagent (ctrl+o to expand)', '  Done with the tool.',
    ...BELOW('  ● Agent(self: helper) · Gemini 4 Neon  Waiting for 1 background task · 11s'), `${FOOTER} · 1 subagent · /agents`),
  // At 30 columns the footer keeps only its first words: the tray row is what is left.
  'a narrow pane': pane('● Running (ctrl+o to expand)', '  Done with the tool.', ...BELOW('  ● [14:42:14] slee... running'), '? for shortcuts'),
  // The person's own status line in place of agy's footer: no count and no "? for shortcuts", the tray row still.
  'a status line of the person\'s': pane('  Done with the tool.', ...BELOW('  ● [14:39:16] sleep 30 running'), 'main · 3 files changed'),
  'a footer count alone': pane('  Done with the tool.', ...BELOW(), `${FOOTER} · 2 task(s) · /tasks`),
  'two sub-agents': pane('  Done with the tool.', ...BELOW(), `${FOOTER} · 2 subagents · /agents`),
  'a turn at work': pane('  step 3', ...BELOW(), 'esc to cancel                                      Gemini 4 Neon · high'),
}
const DONE = pane('> hello there', '  Hello from the stand-in.', ...BELOW(), FOOTER)

describe('agyPaneRuns: what the pane shows of a turn still running', () => {
  it.each(Object.entries(WAITING))('reads %s as running', (_, capture) => {
    expect(agyPaneRuns(capture)).toBe(true)
  })

  it('reads a finished turn at its prompt as not running, as agyPaneIdle reads it idle', () => {
    expect(agyPaneRuns(DONE)).toBe(false)
    expect(agyPaneIdle(DONE)).toBe(true)
  })

  it('reads only below the composer: a finished turn\'s own rows above it say nothing', () => {
    const history = pane('● Running (sleep 30) (ctrl+o to expand)', '  ● [14:39:16] sleep 30 running',
      '  ● Agent(self: helper) · 0s', ...BELOW(), FOOTER)
    expect(agyPaneRuns(history)).toBe(false)
  })

  it('reads a pane with no composer by its last rows, colours and all', () => {
    expect(agyPaneRuns('\u001b[2m  ● [14:39:16] sleep 30 running\u001b[0m\n' + RULE + '\n')).toBe(true)
    expect(agyPaneRuns('nothing familiar here')).toBe(false)
    expect(agyPaneRuns('')).toBe(false)
  })
})

describe('AGY_WAIT_WATCH', () => {
  it('watches with agy\'s own readers, every 15 s, then every 60 s after 10 min, and gives up on an unreadable pane after 10 min', () => {
    expect(AGY_WAIT_WATCH).toEqual({
      idle: agyPaneIdle, runs: agyPaneRuns, lines: 60,
      everyMs: 15_000, slowAfterMs: 600_000, slowEveryMs: 60_000, limitMs: 600_000,
    })
  })
})
