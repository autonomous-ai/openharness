/** A terminal window opens on its own agent's pane alone: whose a pane on one tmux server is, by what is recorded alone. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { paneServers } from './paneServers.js'
import type { TerminalRuntimeRef } from './terminalTypes.js'

const pane = (paneId: string): TerminalRuntimeRef => ({ backend: 'tmux', paneId })
const row = (agentId: string, ...panes: string[]) => ({ agentId, runtimes: panes.map(pane) })
const known = (agentId: string, paneId = '%1') => paneServers.of(agentId, pane(paneId))

describe('a pane on one tmux server is one agent\'s', () => {
  const moved = vi.fn<(agentId: string, runtime: TerminalRuntimeRef) => void>()
  beforeEach(() => { paneServers.keep([]); moved.mockReset(); paneServers.onMoved = moved })
  afterEach(() => { paneServers.onMoved = null; paneServers.keep([]) })

  it('is its maker\'s, whoever else names it or runs in it, on that server alone', () => {
    paneServers.made('maker', pane('%1'), '10:1')
    paneServers.seen('other', pane('%1'), '10:1', false)
    paneServers.seen('other', pane('%1'), '10:1', true)
    expect([known('maker'), known('other')]).toEqual(['10:1', undefined])
    // Another pane there, and that number on another server, are nobody's yet.
    paneServers.seen('other', pane('%11'), '10:1', false)
    paneServers.seen('third', pane('%1'), '20:2', false)
    expect([known('other', '%11'), known('third')]).toEqual(['10:1', '20:2'])
    expect(moved).not.toHaveBeenCalled()
  })

  it('goes from every other row to its maker, which hears of its pane after a pass can have seen it', () => {
    paneServers.seen('number', pane('%1'), '10:1', false)
    paneServers.made('maker', pane('%1'), '10:1')
    expect([known('number'), known('maker')]).toEqual([undefined, '10:1'])
    paneServers.made('later', pane('%1'), '10:1')
    expect([known('maker'), known('later')]).toEqual([undefined, '10:1'])
    expect(moved.mock.calls).toEqual([['number', pane('%1')], ['maker', pane('%1')]])
  })

  it('goes from a row that only had its number to the one whose own process runs there, and from no other', () => {
    paneServers.seen('number', pane('%1'), '10:1', false)
    paneServers.seen('another', pane('%1'), '10:1', false)
    expect([known('number'), known('another')]).toEqual(['10:1', undefined])
    paneServers.seen('running', pane('%1'), '10:1', true)
    expect([known('number'), known('running')]).toEqual([undefined, '10:1'])
    paneServers.seen('number', pane('%1'), '10:1', true)
    expect([known('number'), known('running')]).toEqual([undefined, '10:1'])
    // One whose own process is seen after its number was: as good as seen there first.
    paneServers.seen('first', pane('%2'), '10:1', false)
    paneServers.seen('first', pane('%2'), '10:1', true)
    paneServers.seen('second', pane('%2'), '10:1', true)
    expect([known('first', '%2'), known('second', '%2')]).toEqual(['10:1', undefined])
    expect(moved.mock.calls).toEqual([['number', pane('%1')]])
  })

  it('is known on another server once the agent\'s own process is seen there, and not by its number', () => {
    paneServers.made('agent', pane('%1'), '10:1')
    paneServers.keep([row('agent', '%1')])
    paneServers.seen('agent', pane('%1'), '20:2', false)
    expect(known('agent')).toBe('10:1')
    paneServers.seen('agent', pane('%1'), '20:2', true)
    expect(known('agent')).toBe('20:2')
    // Nor there while it is another's.
    paneServers.made('maker', pane('%1'), '30:3')
    paneServers.seen('agent', pane('%1'), '30:3', true)
    expect([known('agent'), known('maker')]).toEqual(['20:2', '30:3'])
  })

  it('is the next one\'s as soon as the first is gone, or has left it', () => {
    paneServers.made('first', pane('%1'), '10:1')
    paneServers.keep([row('next', '%1')])
    paneServers.seen('next', pane('%1'), '10:1', false)
    expect([known('first'), known('next')]).toEqual([undefined, '10:1'])
    paneServers.keep([row('next', '%2'), row('last', '%1')])
    paneServers.seen('last', pane('%1'), '10:1', false)
    expect([known('next'), known('last')]).toEqual([undefined, '10:1'])
  })

  it('stays its maker\'s while the maker\'s row has yet to take it, with a pane of its own known or not', () => {
    paneServers.made('maker', pane('%7'), '10:1')
    paneServers.made('maker', pane('%1'), '10:1')
    // Restore made the pane, and could not give it to the maker while another row says its number.
    for (let pass = 0; pass < 2; pass++) {
      paneServers.keep([row('maker', '%7'), row('other', '%1')])
      paneServers.seen('other', pane('%1'), '10:1', false)
    }
    expect(known('other')).toBeUndefined()
  })
})
