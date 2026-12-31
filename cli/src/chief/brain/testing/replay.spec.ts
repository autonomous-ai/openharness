import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Decision } from '../../types.js'
import { CASES, caseId, scene } from './cases.js'
import { clock, endsTurn, readKept } from './kept.js'
import { duration, steps, summed, told } from './replay.js'

let folder: string
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'chief-replay-')) })
afterEach(() => rmSync(folder, { recursive: true, force: true }))

const kept = scene(CASES.find((c) => c.name === 'a mail to all customers, answered elsewhere')!)
/** A case as Listen writes it: `events/<machine>/<agent>.jsonl` and `state.json`. */
function write(state = true) {
  for (const agent of kept.agents) {
    mkdirSync(join(folder, 'events', agent.machine), { recursive: true })
    writeFileSync(join(folder, 'events', agent.machine, `${agent.id}.jsonl`), kept.messages.get(agent.id)!.map((m) => `${JSON.stringify(m)}\n`).join('') + '{"n": 9, "te')
  }
  if (state) writeFileSync(join(folder, 'state.json'), JSON.stringify({ machines: kept.machines, agents: kept.agents }))
}

describe('kept events', () => {
  it('are read from Chief\'s folder or its events, past a line cut short', () => {
    write()
    for (const at of [folder, join(folder, 'events')]) {
      const read = readKept(at)
      expect(read.machines).toEqual(kept.machines)
      expect(read.agents.map((a) => a.name).sort()).toEqual(['announcement', 'launch desk'])
      expect(read.messages.get(caseId('announcement'))).toEqual(kept.messages.get(caseId('announcement')))
    }
  })

  it('are read without a state, by the agents\' ids', () => {
    write(false)
    expect(readKept(folder).agents.map((a) => a.id).sort()).toEqual([caseId('announcement'), caseId('launch desk')].sort())
  })

  it('are told by their own clock, a turn at a time', () => {
    const at = clock(kept, kept.messages.get(caseId('launch desk'))!.map((m) => Date.parse(m.at))[0]!)
    const heard: string[] = []
    at.reader.follow(({ agent, messages, ended }) => heard.push(`${agent.name} ${agent.state} ${messages.map((m) => m.n).join()} ${ended}`))
    const minute = (n: number) => at.to + n * 60_000
    at.go(minute(-30))
    expect(at.reader.agent(caseId('announcement'))).toMatchObject({ state: 'idle', last: 2, answered: 1, person: 1 })
    at.go(minute(-5))
    expect(at.reader.agent(caseId('launch desk'))).toMatchObject({ state: 'working', last: 2, answered: 2 })
    at.go(minute(0))
    at.go(minute(1))
    expect(heard).toEqual(['announcement idle 2 true', 'launch desk working 2 false', 'launch desk idle 3 true'])
  })

  it('end a turn where someone spoke next, or nothing came for a while', () => {
    const at = (minutes: number) => new Date(minutes * 60_000).toISOString()
    const said = [{ n: 1, at: at(0), from: 'agent', text: 'a' }, { n: 2, at: at(1), from: 'agent', text: 'b' }, { n: 3, at: at(2), from: 'agent', text: 'c' }, { n: 4, at: at(30), from: 'agent', text: 'd' }, { n: 5, at: at(31), from: 'person', text: 'e' }] as Parameters<typeof endsTurn>[0]
    expect(said.map((_, i) => endsTurn(said, i))).toEqual([false, false, true, true, false])
  })
})

describe('the replay', () => {
  it('reads how long, and steps to just past the last word', () => {
    expect(['30s', '5m', '6h', '2d'].map(duration)).toEqual([30_000, 300_000, 21_600_000, 172_800_000])
    expect(() => duration('6 hours')).toThrow('6h')
    expect([...steps(0, 10, 4)]).toEqual([4, 8, 12])
  })

  it('prints a decision beside its message, and what the person wrote next', () => {
    const d: Decision = {
      id: 'd1', t: kept.messages.get(caseId('announcement'))![1]!.at, kind: 'ship', agent: caseId('announcement'), machine: 'mac-1', message: 2, question: 'Send it now?', options: ['Yes', 'No'],
      facts: ['Who gets it? All 18,204 customers.'], spoken: 'The mail is ready. Send it now?', pick: 1, why: 'It cannot be called back.', by: 'm', how: 'typed', called: kept.messages.get(caseId('launch desk'))![1]!.at,
    }
    const text = told(d, kept)
    expect(text).toMatch(/d1 {2}ship {2}announcement \(Claude Code on the Mac\)\n {2}says {6}The mail is ready\. Send it now\?\n {2}question {2}Send it now\? \[Yes \| No\]\n {2}picks {5}No: It cannot be called back\./)
    expect(text).toMatch(/from {6}announcement #2[^]*\| A mail cannot be called back[^]*the person wrote nothing to it\n {2}ended {5}typed/)
    expect(told({ ...d, agent: caseId('launch desk'), message: 1 }, kept)).toMatch(/the person wrote, .*:\n {4}\| The announcement mail goes out tomorrow/)
  })

  it('adds up what the looks said', () => {
    const answer = (bring: boolean) => ({ bring }) as never
    const looks = [[true, true, true], [true, true, false], [false, false, false]].map((said) => ({ agent: 'a', answers: said.map(answer) }))
    expect(summed({ moments: [{ at: 0, ms: 0, page: '', looks, batch: '', reply: '', opened: [], failed: 'timeout' }], decisions: [{} as Decision] }, 120, 3, 40))
      .toBe('120 messages of 3 agents, looked at 3 times in 40 s: 1 that all three looks would bring, 1 two, 0 one, 1 none. 1 decisions, 1 still open. The session gave no answer at first 1 times.')
  })
})
