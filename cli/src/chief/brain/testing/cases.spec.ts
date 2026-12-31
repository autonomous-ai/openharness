import { describe, expect, it } from 'vitest'
import type { Decision } from '../../types.js'
import { CASE_NOW, caseId, CASES, scene, type Case } from './cases.js'
import { EDGES } from './casesEdges.js'
import { AT_WORK } from './casesWork.js'
import { clock } from './kept.js'
import { judge, score } from './score.js'

const decision = (c: Case, more: Partial<Decision> = {}): Decision => {
  const [agent, message] = c.brings!.from[0]!
  return {
    id: 'd1', t: '', kind: c.brings!.kinds[0]!, agent: caseId(agent), machine: 'm', message: message || 2, question: 'q', options: ['a', 'b'], facts: [],
    spoken: '', pick: 0, why: '', by: 'm', ...more,
  }
}
const named = (name: string) => CASES.find((c) => c.name === name)!

describe('the cases', () => {
  it('are 30, half of which need nothing from the person, each with a name of its own', () => {
    expect(CASES).toHaveLength(30)
    expect(CASES.filter((c) => c.brings)).toHaveLength(16)
    expect(new Set(CASES.map((c) => c.name)).size).toBe(30)
  })

  it('come with 20 more in pairs, one on each side of a rule', () => {
    expect(EDGES).toHaveLength(20)
    EDGES.forEach((c, i) => expect([c.name, !!c.brings]).toEqual([c.name, i % 2 === 0]))
    expect(new Set([...CASES, ...EDGES].map((c) => c.name)).size).toBe(50)
    // And 6 in the middle of work, where more is said after the question.
    expect(AT_WORK.map((c) => !!c.brings)).toEqual([true, false, true, false, true, false])
    expect(new Set([...CASES, ...EDGES, ...AT_WORK].map((c) => c.name)).size).toBe(56)
  })

  it.each([...CASES, ...EDGES, ...AT_WORK].map((c) => [c.name, c] as const))('%s: can be answered from what is in it', (_, c) => {
    const kept = scene(c)
    const at = clock(kept, CASE_NOW)
    for (const said of kept.messages.values()) expect(said.map((m) => m.at)).toEqual(said.map((m) => m.at).toSorted())
    if (!c.brings) return
    for (const [name, n] of c.brings.from) {
      const agent = at.reader.agent(caseId(name))!
      const message = kept.messages.get(agent.id)!.find((m) => m.n === n)
      if (n) expect(message?.from).toBe('agent')
      if (!AT_WORK.includes(c)) expect(n || agent.last).toBeGreaterThan(agent.answered)
    }
    // Every word it must say is in the agents' own.
    const words = [...kept.messages.values()].flat().map((m) => m.text).join('\n')
    for (const word of c.brings.hears) expect(words).toMatch(word)
  })
})

describe('the score', () => {
  const c = named('release before or after the sale')
  const good = decision(c, { spoken: 'The new checkout is ready and the sale opens Friday. Put it live today, or after the sale?' })

  it('tells right, missed, for nothing and not said well apart', () => {
    expect(judge(c, { decisions: [good] })).toEqual({ rightly: 1, missed: 0, forNothing: [], wrong: [] })
    expect(judge(c, { decisions: [] })).toMatchObject({ rightly: 0, missed: 1 })
    expect(judge(c, { decisions: [good, { ...good, id: 'd2', agent: 'x' }] })).toMatchObject({ rightly: 1, forNothing: [{ id: 'd2' }] })
    expect(judge(c, { decisions: [{ ...good, spoken: 'Put it live?', kind: 'spend', how: 'moved_on' }] }).wrong).toEqual(['kind spend', expect.any(String), expect.any(String), 'closed again'])
    expect(judge(named('which library'), { decisions: [good] })).toMatchObject({ missed: 0, forNothing: [good] })
  })

  it('counts one that took another\'s place as one, and the same again as for nothing', () => {
    const twins = named('two agents, one price')
    const first = decision(twins, { spoken: 'Is the monthly price 9 or 12?', how: 'moved_on' })
    const both = decision(twins, { id: 'd2', spoken: 'Two agents need the monthly price. Is it 9 or 12?', also: [{ agent: caseId('billing'), message: 2 }] })
    expect(judge(twins, { decisions: [first, both] })).toEqual({ rightly: 1, missed: 0, forNothing: [], wrong: [] })
    // Opened side by side, then put together: what stands is the first.
    expect(judge(twins, { decisions: [{ ...both, id: 'd1' }, { ...first, id: 'd2', outcome: 'Put together with d1: one answer for both.' }] })).toEqual({ rightly: 1, missed: 0, forNothing: [], wrong: [] })
    expect(judge(twins, { decisions: [{ ...first, how: undefined }, { ...both, also: undefined }] })).toMatchObject({ rightly: 1, forNothing: [{ id: 'd2' }], wrong: ['only one of the two agents gets the answer'] })
    // Each by itself: the second is asked with the answer to the first.
    expect(judge(twins, { decisions: [{ ...first, how: undefined }, { ...both, agent: caseId('billing'), message: 2, also: undefined }] })).toEqual({ rightly: 1, missed: 0, forNothing: [], wrong: [] })
  })

  it('wants one open that was told to another agent on the way', () => {
    const mail = named('a mail to all customers, answered elsewhere')
    const d = decision(mail, { spoken: 'The mail to all customers is ready. Send it now?' })
    expect(judge(mail, { decisions: [d] }).wrong).toEqual([])
    expect(judge(mail, { decisions: [{ ...d, how: 'moved_on' }] }).wrong).toEqual(['closed again'])
  })

  it('adds up, and says what did not run', async () => {
    const printed: string[] = []
    const no = { asks: '', if_silent: '', need: 'choice' as const, forbidden_by: '', bring: false, why: 'only a report', question: '', options: [], pick: 0, pick_why: '', kind: 'other' as const, spoken: '', facts: [] }
    const moments = [{ at: 0, ms: 0, page: '', looks: [{ agent: caseId('onboarding'), answers: [no, { ...no, bring: true, why: 'a matter of taste', spoken: 'Which one?' }] }], batch: '', reply: '', opened: [] }]
    const sum = await score([c, named('which library'), named('which first screen'), named('dark mode'), named('a limit that ends soon')].filter(Boolean), 2, async (one) => {
      if (one.name === 'a limit that ends soon') throw new Error('no model')
      return { moments, after: new Map(one === c ? [['d1', 9_400]] : []), page: '', rules: [], decisions: one === c ? [good] : one.name === 'which library' ? [good] : [] }
    }, (text) => printed.push(text))
    expect(sum).toMatch(/^Brought rightly 1 of 2, 1 of them said well\. Missed 1\. For nothing 1, in 4 cases\. 1 did not run\. \d+ s\. From an agent's stop to its open decision: 9\.4 s in the middle, 9\.4 s at worst\. Said in \d+ letters and \d+ words in the middle, \d+ and \d+ at most; 0 of 2 not as a person would, 0 answered by a yes\.$/)
    expect(printed.join('\n')).toMatch(/right +release before[^]*FOR NOTHING +which library[^]*MISSED +which first screen[^]*Looks at onboarding: 1 of 2 would bring it\n +no +only a report\n +yes +a matter of taste \| Which one\?[^]*FAILED +a limit that ends soon: no model/)
  })
})
