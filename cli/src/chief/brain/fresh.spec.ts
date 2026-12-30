import { describe, expect, it } from 'vitest'
import type { ChiefAgent } from '../types.js'
import { freshFor, NEWS_AGENTS } from './fresh.js'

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

  it('names a computer it does not hear from, and leaves out the agents that are gone', () => {
    const agents = [agent('Shop'), agent('Old', { state: 'gone', last: 11 })]
    const fresh = freshFor({ agents, machines: [...here, { id: 'm2', name: 'Mac Studio', reachable: false }], marks: { read: { shop: 10 } } })
    expect([fresh.news, fresh.away]).toEqual([[], ['Mac Studio']])
  })
})
