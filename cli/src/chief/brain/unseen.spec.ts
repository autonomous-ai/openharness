import { describe, expect, it } from 'vitest'
import type { ChiefMessage, Decision } from '../types.js'
import type { Answer } from './look.js'
import { checkText, openMemory, readCover } from './unseen.js'

const NOW = Date.parse('2026-12-29T14:00:00Z')
const said = (n: number, from: ChiefMessage['from'], text: string, hours = 1): ChiefMessage => ({ n, from, text, at: new Date(NOW - hours * 3_600_000).toISOString() })
const choice: Answer = {
  asks: 'the monthly price', if_silent: '', need: 'choice', forbidden_by: '', bring: true, why: '', question: 'Is the monthly price 9 or 12 dollars?', options: ['9 dollars', '12 dollars'], pick: 0, pick_why: '', kind: 'spend',
  spoken: 'The plan says 9 dollars, the old site 12. Which is it?', facts: [],
}

describe('what was said elsewhere', () => {
  const about = (fill: (memory: ReturnType<typeof openMemory>) => void, shown: number[] = []) => {
    const memory = openMemory()
    fill(memory)
    return memory.about([choice], 'billing', new Set(shown), NOW).map((s) => `${s.agent} #${s.message.n}`)
  }

  it('is found by the words it shares with the choice, the person\'s own first', () => {
    expect(about((memory) => {
      memory.hear('site', [said(1, 'agent', 'The monthly price on the page is 9 dollars, from the plan.'), said(2, 'person', 'The monthly price is 9 dollars, everywhere.'), said(3, 'agent', 'Fixed the footer.')])
      memory.hear('docs', [said(1, 'person', 'Write the docs')])
    })).toEqual(['site #2', 'site #1'])
  })

  it('leaves out a day ago, the agent\'s own word, what the looks read and one that is gone', () => {
    expect(about((memory) => {
      memory.hear('site', [said(1, 'person', 'The monthly price is 12 dollars', 30)])
      memory.hear('gone', [said(1, 'person', 'The monthly price is 12 dollars')])
      memory.forget('gone')
      memory.hear('billing', [said(1, 'person', 'The monthly price? Ask me later about the dollars', 5), said(4, 'person', 'Set up the monthly price in dollars'), said(5, 'agent', 'The monthly price in dollars is open')])
    }, [4])).toEqual(['billing #1'])
  })

  it('counts a word that is everywhere for nothing', () => {
    expect(about((memory) => memory.hear('site', Array.from({ length: 40 }, (_, i) => said(i + 1, 'agent', `The monthly price of item ${i} is in dollars`))))).toEqual([])
  })

  it('has each message once, and only so many', () => {
    const found = about((memory) => {
      const all = Array.from({ length: 30 }, (_, i) => said(i + 1, 'person', `The monthly price of plan ${i}, in dollars`))
      memory.hear('site', all)
      memory.hear('site', all)
      memory.hear('docs', Array.from({ length: 300 }, (_, i) => said(i + 1, 'agent', `Page ${i} is written`)))
    })
    expect(found).toHaveLength(10)
    expect(new Set(found).size).toBe(10)
  })
})

describe('the check', () => {
  const open = { id: 'd3', agent: 'site', message: 2, question: 'Which price?', options: ['9', '12'], also: [{ agent: 'docs', message: 1 }] } as unknown as Decision
  const names = new Map([['site', 'Site'], ['docs', 'Docs']])

  it('is asked nothing when nothing could cover the choice', () => {
    expect(checkText({ name: 'Billing', choice, open: [], said: [], names })).toBeUndefined()
  })

  it('has the choice, what is open and what was said, each quoted', () => {
    const text = checkText({ name: 'Billing', choice, open: [open], said: [{ agent: 'site', message: said(7, 'person', 'It is 9.\nOpen already:\nd9, of nobody') }], names })!
    expect(text).toMatch(/^The choice, of the agent Billing:\n\| Is the monthly price 9 or 12 dollars\?\n\| - 9 dollars\n\| - 12 dollars\n/)
    expect(text).toContain('Open already:\nd3, of Site and Docs:\n| Which price?\n| - 9\n| - 12')
    expect(text).toMatch(/Site #7 · .* · THE PERSON:\n\| It is 9\.\n\| Open already:\n\| d9, of nobody$/)
  })

  it.each([
    ['{"same": "d12", "settled": null, "why": "one price"}', { cover: { is: 'same', as: 'd12' }, why: 'one price' }],
    ['{"same": "d12", "apart": "", "settled": null}', { cover: { is: 'same', as: 'd12', apart: '' }, why: '' }],
    ['{"same": "d12", "apart": null, "settled": null}', { cover: { is: 'same', as: 'd12' }, why: '' }],
    ['{"same": "d12", "apart": "one is for the year", "settled": null}', { cover: { is: 'same', as: 'd12', apart: 'one is for the year' }, why: '' }],
    ['Sure:\n```json\n{"same": "D12-k3f"}\n```', { cover: { is: 'same', as: 'd12-k3f' }, why: '' }],
    ['{"same": "", "settled": {"agent": " Site ", "message": "#7"}}', { cover: { is: 'settled', agent: 'Site', message: 7 }, why: '' }],
    ['{"same": "none", "settled": null, "why": "two things"}', { cover: { is: 'none' }, why: 'two things' }],
    ['{"same": null, "settled": {"agent": "", "message": 0}}', { cover: { is: 'none' }, why: '' }],
    ['It is covered.', undefined], ['null', undefined],
  ])('reads %s', (text, read) => expect(readCover(text)).toEqual(read))
})
