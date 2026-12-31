import { describe, expect, it } from 'vitest'
import type { ChiefAgent, Decision } from '../types.js'
import type { Exchange } from './brief.js'
import { freshFor, NEWS_AGENTS, unknownStates } from './fresh.js'
import { stamp } from './page.js'

const agent = (name: string, more: Partial<ChiefAgent> = {}): ChiefAgent => ({
  id: name.toLowerCase(), machine: 'm1', machineName: 'MacBook', name, engine: 'Codex', folder: `/work/${name}`, state: 'idle', last: 10, answered: 0, person: 0, personAt: '',
  at: '2026-12-30T09:00:00.000Z', ...more,
})
const here = [{ id: 'm1', name: 'MacBook', reachable: true }]

// Part 6: what the page has not taken in of each agent, by the marks that came with it.
describe('what is new since the page', () => {
  it('is nothing where every agent was read to its newest message', () => {
    const agents = [agent('Shop'), agent('Docs')]
    expect(freshFor({ agents, machines: here, marks: { read: { shop: 10, docs: 10 } } })).toEqual({ news: [], unread: [], away: [], known: true })
  })

  it('is each agent with a message past its mark, or with none at all, those that failed or ask first', () => {
    const agents = [agent('Mail', { last: 12 }), agent('Shop', { last: 11, state: 'failed' }), agent('Docs'), agent('Site', { state: 'asking', last: 3 }), agent('New')]
    const fresh = freshFor({ agents, machines: here, marks: { read: { mail: 10, shop: 10, docs: 10, site: 2 } } })
    expect(fresh.news.map((one) => one.name)).toEqual(['Shop', 'Site', 'Mail', 'New'])
  })

  it('takes every agent for behind on a page with no marks, as one from an older version', () => {
    const agents = [agent('Shop'), agent('Docs')]
    expect(freshFor({ agents, machines: here, marks: {} }).news.map((one) => one.name)).toEqual(['Shop', 'Docs'])
  })

  it('of one project is of its agents alone, and of one whose agents are not known is of every agent, and says so', () => {
    const agents = [agent('Shop', { last: 11 }), agent('Docs', { last: 11 })]
    const marks = { read: { shop: 10, docs: 10 }, of: { shop: ['shop'] } }
    expect(freshFor({ agents, machines: here, marks, project: 'Shop' })).toMatchObject({ news: [{ name: 'Shop' }], known: true })
    expect(freshFor({ agents, machines: here, marks, project: 'Coral' })).toMatchObject({ news: [{ name: 'Shop' }, { name: 'Docs' }], known: false })
  })

  it('tells of so many agents at most, and names the rest as not looked at', () => {
    const agents = Array.from({ length: NEWS_AGENTS + 2 }, (_, i) => agent(`A${i}`, { last: 11 }))
    const fresh = freshFor({ agents, machines: here, marks: { read: Object.fromEntries(agents.map((one) => [one.id, 10])) } })
    expect([fresh.news.length, fresh.unread.map((one) => one.name)]).toEqual([NEWS_AGENTS, ['A8', 'A9']])
  })

  // What they said to Chief reaches the page only once Think was given it: until then the page answers as if it was never said.
  it('is what they told Chief or decided after the page took in their talk, and not a question of theirs', () => {
    const agents = [agent('Shop')], marks = { read: { shop: 10 }, told: { m1: '2026-12-30T09:00:00.000Z', m2: '2026-12-30T10:00:00.000Z' } }
    const at = (t: string, heard: string, more: Partial<Exchange> = {}): Exchange => ({ t: `2026-12-30T${t}:00.000Z`, heard, said: 'Okay.', ...more })
    const said = (past: Exchange[]): boolean | undefined => freshFor({ agents, machines: here, marks, past, me: 'm1' }).said
    expect(said([at('08:59', 'The demo moved to Friday.')])).toBeUndefined()
    expect(said([at('09:01', 'How is the shop?'), at('09:02', 'hello')])).toBeUndefined()
    expect(said([at('09:01', 'The demo moved to Friday.')])).toBe(true)
    expect(said([at('09:01', 'yes', { sent: [{ agent: 'shop', ok: true, decision: 'd1' }] })])).toBe(true)
    expect(said([at('09:01', 'yes', { sent: [{ agent: 'shop', ok: false, decision: 'd1' }] })])).toBeUndefined()
    // Each computer's Think takes its own talk: another's goes by its own mark.
    expect(said([at('09:30', 'The demo moved to Friday.', { on: 'm2' })])).toBeUndefined()
    expect(said([at('09:30', 'The demo moved to Friday.', { on: 'm3' })])).toBe(true)
    // A page from before the mark took in nothing of the talk.
    expect(freshFor({ agents, machines: here, marks: { read: { shop: 10 } }, past: [at('08:00', 'The demo moved to Friday.')], me: 'm1' }).said).toBe(true)
  })

  it('names a computer it does not hear from, and leaves out the agents that are gone', () => {
    const agents = [agent('Shop'), agent('Old', { state: 'gone', last: 11 })]
    const fresh = freshFor({ agents, machines: [...here, { id: 'm2', name: 'Mac Studio', reachable: false }], marks: { read: { shop: 10 } } })
    expect([fresh.news, fresh.away]).toEqual([[], [{ id: 'm2', name: 'Mac Studio', reachable: false }]])
  })
})

// Part 6: "all is well" is never from the page alone where an agent stands otherwise than its lines tell.
describe('an agent that stands otherwise than the page tells', () => {
  const now = Date.parse('2026-12-30T09:00:00.000Z'), at = stamp(now - 3_600_000)
  const page = `## Shop\n- Stuck: card payments fail (${at})\n## Docs\n- The guide is written (${at})\n`, marks = { of: { shop: ['shop'], docs: ['docs'] } }
  const of = (agents: ChiefAgent[], asking = true, open: Decision[] = []): string[] => unknownStates({ agents, page, marks, open, now, asking }).map((one) => one.name)

  it('is one that failed where its project tells no failure, or that is of no project the page knows of', () => {
    expect(of([agent('Shop', { state: 'failed' }), agent('Docs', { state: 'failed' }), agent('Mail', { state: 'failed' }), agent('Site')])).toEqual(['Docs', 'Mail'])
  })

  it('is one that asks where nothing on the page waits and no question of it is open, for the whole picture alone', () => {
    const docs = agent('Docs', { state: 'asking' })
    expect(of([docs])).toEqual(['Docs'])
    expect(of([docs], false)).toEqual([])
    expect(of([docs], true, [{ agent: 'docs' } as Decision])).toEqual([])
    expect(of([agent('Shop', { state: 'asking' })])).toEqual([])
  })
})
