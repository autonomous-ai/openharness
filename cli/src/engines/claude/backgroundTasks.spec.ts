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
    ['shells-monitor-timer-2.1.358-130x40', 4], ['shells-monitor-timer-2.1.358-40x40', 4],
    // A sub-agent that ended its own turn to wait for its command is at rest, as with `1 shell` there (#6127).
    ['shell-timer-subagent-waiting-2.1.358-130x40', 2], ['shell-timer-subagent-waiting-2.1.358-40x40', 2],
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

  const rows = fixture('shell-timer-2.1.358-130x40').split('\n')
  const at = (row: RegExp) => rows.findLastIndex((line) => row.test(stripVTControlCharacters(line)))
  const made = (index: number, ...lines: string[]) => screen.inspect([...rows.slice(0, index), ...lines, ...rows.slice(index + 1)].join('\n'))
  it('made: with no row that ends the turn, it stays at work', () => {
    expect(made(at(/^✻ Churned for/)).busy).toBe(true)
  })
  it('made: a row it doesn\'t know under the footer keeps it at work', () => {
    expect(made(at(/2 background tasks/), rows[at(/2 background tasks/)]!, '  ◌ something  new').busy).toBe(true)
  })
  it('made: a goal beside the tasks is work', () => {
    expect(made(at(/2 background tasks/), rows[at(/2 background tasks/)]!, '  ◎ /goal active (41m)').busy).toBe(true)
  })
})
