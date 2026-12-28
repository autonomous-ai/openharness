/**
 * Claude Code's `N background tasks`, which its footer says once a timer or a sub-agent is among what runs (#6397). Those words
 * alone say neither that it works nor that it has finished. On real screens of 2.1.358 (`__fixtures__/background-*`); a
 * screen made from one says so.
 */
import { readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { describe, expect, it } from 'vitest'
import { screen } from './screen.js'

const fixture = (name: string) => readFileSync(new URL(`./__fixtures__/background-${name}.txt`, import.meta.url), 'utf8')
const read = (name: string) => screen.inspect(fixture(name))

describe('Claude Code\'s `N background tasks` in its footer', () => {
  it.each([
    ['shell-timer-2.1.358-130x40', 1], ['shell-timer-2.1.358-40x40', 1],
    // At 60 columns its colours stand between a count and its word.
    ['shells-monitor-timer-2.1.358-130x40', 4], ['shells-monitor-timer-2.1.358-60x40', 4], ['shells-monitor-timer-2.1.358-40x40', 4],
    // A sub-agent that ended its own turn to wait for its command is at rest, as with `1 shell` there (#6127).
    ['shell-timer-subagent-waiting-2.1.358-130x40', 2], ['shell-timer-subagent-waiting-2.1.358-40x40', 2],
    // A command of its own typed since, which began no turn.
    ['shell-timer-command-2.1.358-130x40', 1],
    // Its next turn stopped with Esc, which leaves no row with what runs on: all the footer counts.
    ['shell-timer-stopped-2.1.358-130x40', 2], ['shell-timer-stopped-2.1.358-40x40', 2],
    // A new conversation, with nothing said in it yet.
    ['shell-timer-clear-2.1.358-130x40', 2],
  ])('%s: its turn is over, and %i commands run on', (name, background) => {
    expect(read(name)).toMatchObject({ busy: false, background })
  })

  it.each([
    'shell-subagent-2.1.357-130x40', 'shell-subagent-2.1.357-34x24',
    'shell-timer-subagent-2.1.358-130x40', 'shell-timer-subagent-2.1.358-40x40',
    // The sub-agent went on once its own command ended: the row its lead's last turn ended with still stands over the box.
    'shell-timer-subagent-woken-2.1.358-130x40', 'shell-timer-subagent-woken-2.1.358-40x40', 'shell-subagent-woken-2.1.358-130x40',
    // The same with a row of the list picked, which takes the count's place.
    'shell-timer-subagent-picked-2.1.358-130x40',
    // No row of the turn's end in sight.
    'shell-timer-subagent-woken-2.1.358-100x9',
    // `↓ 2 more` under the list: the one at work is among those not drawn.
    'shell-timer-subagents-more-2.1.358-100x24',
  ])('%s: a sub-agent is at work, or it can\'t be told', (name) => {
    const reading = read(name)
    expect(reading.busy).toBe(true)
    expect('background' in reading).toBe(false)
  })

  // `! sleep 90`, the person's own command, where no `esc to interrupt` is in sight, and a turn a skill has begun.
  it.each(['shell-timer-bash-2.1.358-40x40', 'shell-timer-bash-draft-2.1.358-130x40', 'shell-timer-skill-2.1.358-130x40'])('%s: at work', (name) => {
    expect(read(name).busy).toBe(true)
  })
  it.each(['waiting on 1 shell', 'waiting on 2 builds to finish', 'fix  waiting on 1 test', 'waiting on 1 shell · h · since 2:50 PM'])(
    'made: a sub-agent at work on "%s" is at work', (task) => {
      const woken = fixture('shell-timer-subagent-woken-2.1.358-130x40'), its = /(general-purpose(?:\u001b\[[\d;]*m| )+)h((?:\u001b\[[\d;]*m)* +)/
      expect(woken).toMatch(its)
      expect(screen.inspect(woken.replace(its, (_all, name: string, gap: string) => `${name}${task}${gap.slice(0, 1 - task.length)}`)).busy).toBe(true)
    })

  const rows = fixture('shell-timer-2.1.358-130x40').split('\n')
  const at = (row: RegExp) => rows.findLastIndex((line) => row.test(stripVTControlCharacters(line)))
  const made = (index: number, ...lines: string[]) => screen.inspect([...rows.slice(0, index), ...lines, ...rows.slice(index + 1)].join('\n'))
  it('made: with no row that ends the turn, it stays at work', () => {
    expect(made(at(/^✻ Churned for/)).busy).toBe(true)
  })
  it.each([
    ['a skill with nothing under it yet', ['❯ /deploy now', '']],
    ['a message that starts with a path', ['❯ /Users/me/x.ts is broken, fix it', '']],
    ['a skill that waits', ['❯ /deploy now', '\u001b[38;5;246m  ⎿  Queued · ctrl+x ctrl+s to send now\u001b[39m', '']],
    ['its view scrolled up', ['        Jump to bottom (ctrl+end) ↓']],
    ['its view scrolled up over a mod\'s band', ['        Jump to bottom (ctrl+end) ↓', '▔▔▔▔', ' band', '▁▁▁▁']],
    ['its view scrolled up over a band with a blank row', ['        Jump to bottom (ctrl+end) ↓', '  a band', '', '  its last row']],
    ['a spinner it doesn\'t know that reads as an end', ['◐ Pondering for 3s', '']],
    ['a spinner it doesn\'t know', ['❯ /deploy now', '◐ Pondering', '\u001b[38;5;246m  ⎿  Tip: Use /memory\u001b[39m', '']],
    ['a path with a file read under it', ['❯ /Users/me/x.ts is broken, see @y.ts', '\u001b[38;5;246m  ⎿  Read y.ts (12 lines)\u001b[39m', '']],
    ['a tool whose output reads as a stop', ['● Bash(run)', '\u001b[38;5;246m  ⎿  \u001b[39mInterrupted · by signal', '']],
    ['a message that waits and quotes a stop', ['❯ why this:', '\u001b[38;5;246m  ⎿  Interrupted · What should Claude do instead?', '\u001b[38;5;246m  ⎿  Queued · ctrl+x ctrl+s to send now\u001b[39m', '']],
  ])('made: %s after the row that ends the turn is not told as over', (_what, under) => {
    const end = at(/^✻ Churned for/)
    expect(made(end, rows[end]!, '', ...under).busy).toBe(true)
  })
  it.each(['esc to interrupt', 'esc to…'])('made: its hint `%s` that a turn is at work keeps it at work', (hint) => {
    const footer = at(/2 background tasks/)
    expect(made(footer, stripVTControlCharacters(rows[footer]!).replace('tasks', `tasks · ${hint}`)).busy).toBe(true)
  })
  it.each(['  ⏸ manual mode on · 2 backgro', '  ⏵⏵ bypass permissions on (shift+tab to cycle) · 2 background t…'])('made: its count cut at the pane\'s edge, %s', (footer) => {
    expect(made(at(/2 background tasks/), footer)).toMatchObject({ busy: false, background: 1 })
  })
  it('made: a stop said at the edge ends its turn too', () => {
    expect(made(at(/^✻ Churned for/), '∷ Interrupted by user')).toMatchObject({ busy: false, background: 2 })
  })
  it('made: of a turn that was stopped, no count is taken from what its last tool or message says', () => {
    const stopped = fixture('shell-timer-stopped-2.1.358-130x40').split('\n')
    const tool = stopped.findLastIndex((line) => /^● Bash/.test(stripVTControlCharacters(line)))
    stopped[tool] = '● Bash(echo "x · 7 shells still running")'
    expect(screen.inspect(stopped.join('\n'))).toMatchObject({ busy: false, background: 2 })
  })
  it.each(['  ↑/↓ to select · enter to view', '  enter to view · x to stop'])('made: a row of its list picked, none at work, and no count in sight: one at least (%s)', (footer) => {
    const stopped = fixture('shell-timer-stopped-2.1.358-130x40').split('\n'), at = stopped.findLastIndex((line) => /2 background tasks/.test(stripVTControlCharacters(line)))
    stopped.splice(at, 1, footer, '  ● main', '❯ ◯ general-purpose  waiting on 1 shell · h · since 2:50 PM')
    expect(screen.inspect(stopped.join('\n'))).toMatchObject({ busy: false, background: 1 })
  })
  it('on Windows, where the count is its own only one', () => {
    const was = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      expect(read('shell-timer-2.1.358-130x40')).toMatchObject({ busy: false, background: 1 })
      expect(read('shell-timer-subagent-woken-2.1.358-130x40').busy).toBe(true)
    } finally { Object.defineProperty(process, 'platform', was) }
  })
  it('made: a row it doesn\'t know under the footer keeps it at work', () => {
    expect(made(at(/2 background tasks/), rows[at(/2 background tasks/)]!, '  ◌ something  new').busy).toBe(true)
  })
  it('made: a sub-agent that waits on one of its own keeps it at work', () => {
    expect(made(at(/2 background tasks/), rows[at(/2 background tasks/)]!, '  ● main', '  ◯ general-purpose  waiting on 1 agent · h · since 2:50 PM').busy).toBe(true)
  })
  // Real screens whose footer had no count, with one put in it.
  it.each(['limit-wait-2.1.354-80x24', 'limit-wait-2.1.353-transcribed', 'stop-draft-question-ended-2.1.358-80x24'])('made: %s, a turn that ended another way', (name) => {
    const its = readFileSync(new URL(`./__fixtures__/${name}.txt`, import.meta.url), 'utf8').split('\n')
    const footer = its.findLastIndex((line) => /^ {2}(?:[⏵⏸]+ |\? for shortcuts)/.test(stripVTControlCharacters(line)))
    its[footer] = '  ⏸ manual mode on · 2 background tasks'
    expect(screen.inspect(its.join('\n'))).toMatchObject({ busy: false, background: 2 })
  })
  it('made: a list open over the box may cover a turn that has begun', () => {
    const its = readFileSync(new URL('./__fixtures__/stop-list-2.1.358-80x24.txt', import.meta.url), 'utf8').split('\n')
    const at = (row: RegExp) => its.findLastIndex((line) => row.test(stripVTControlCharacters(line)))
    its[at(/^ {2}(?:[⏵⏸]+ |\? for shortcuts)/)] = '  ⏸ manual mode on · 2 background tasks'
    const message = its.findIndex((line, index) => index > at(/^✻ .* for \d/) && /^❯ /.test(stripVTControlCharacters(line)))
    its[message] = '✻ Worked for 0s · done 3:17 PM'
    expect(screen.inspect(its.join('\n')).busy).toBe(true)
  })
  it('made: a goal beside the tasks is work', () => {
    expect(made(at(/2 background tasks/), rows[at(/2 background tasks/)]!, '  ◎ /goal active (41m)').busy).toBe(true)
  })
})
