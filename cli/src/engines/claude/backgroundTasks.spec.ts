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

  it('shell-timer-skill-2.1.358-130x40: a turn a skill has begun', () => {
    expect(read('shell-timer-skill-2.1.358-130x40').busy).toBe(true)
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
  ])('made: %s after the row that ends the turn is not told as over', (_what, under) => {
    const end = at(/^✻ Churned for/)
    expect(made(end, rows[end]!, '', ...under).busy).toBe(true)
  })
  it('made: its hint that a turn is at work keeps it at work', () => {
    const footer = at(/2 background tasks/)
    expect(made(footer, stripVTControlCharacters(rows[footer]!).replace('tasks', 'tasks · esc to interrupt')).busy).toBe(true)
  })
  it('made: a row it doesn\'t know under the footer keeps it at work', () => {
    expect(made(at(/2 background tasks/), rows[at(/2 background tasks/)]!, '  ◌ something  new').busy).toBe(true)
  })
  it('made: a goal beside the tasks is work', () => {
    expect(made(at(/2 background tasks/), rows[at(/2 background tasks/)]!, '  ◎ /goal active (41m)').busy).toBe(true)
  })
})
