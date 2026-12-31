/** What is being talked of is known in one place, from their words and what was answered to them, with a card or without one. Made-up talks. */
import { beforeEach, describe, expect, it } from 'vitest'
import type { ChiefAgent, Decision } from '../types.js'
import type { Exchange } from './brief.js'
import { matterOf } from './matter.js'
import { FakeReader } from './testing/fakes.js'

let reader: FakeReader, bakery: ChiefAgent, docs: ChiefAgent, garden: ChiefAgent, shop: ChiefAgent, open: Decision[]
beforeEach(() => { reader = new FakeReader(); [bakery, docs, garden, shop] = ['Bakery', 'Docs', 'Garden', 'Shop'].map((name) => reader.add(name)) as typeof bakery[] as [ChiefAgent, ChiefAgent, ChiefAgent, ChiefAgent]; open = [] })
const card = (agent: ChiefAgent, topic: string, question: string, options: string[]): Decision => { const d = { id: `d${open.length + 1}`, agent: agent.id, topic, question, spoken: question, options, facts: [] } as unknown as Decision; open.push(d); return d }
const talk = (...all: Array<[string, string, Decision?]>): Exchange[] => all.map(([heard, said, asks], i) => ({ t: new Date(Date.UTC(2026, 11, 31, 12, i)).toISOString(), heard, said, ...(asks && { stands: { asks: asks.id } }) }))
const of = (past: Exchange[], heard = ''): [string[], string | undefined] | undefined => { const it = matterOf({ heard, past, agents: reader.agents(), open }); return it && [it.agents.map((id) => reader.agent(id)!.name), it.decision] }

describe('what is being talked of', () => {
  it('stays theirs where Chief put another question in by itself, and has no card', () => {
    const font = card(shop, 'price list', 'Paper price list: bold, or italic font?', ['Bold', 'Italic'])
    const past = talk(["Read me bakery's question.", 'For the fundraiser, cinnamon cookies travel better and vanilla cookies cost less. Shop asks: Paper price list: bold, or italic font?', font])
    expect(of(past, 'How long do I have to decide?')).toEqual([['Bakery'], undefined])
    past.push(...talk(['What did Docs put in the lunch invitation?', 'Join us in the courtyard at one.']))
    expect(of(past, 'Was that the original time?')).toEqual([['Docs'], undefined])
    past.push(...talk(['Was that the original time?', 'It started at noon.']))
    expect(of(past, 'Back to the cookies. Which ones cost less?')).toEqual([['Bakery'], undefined])
    past.push(...talk(['Back to the cookies. Which ones cost less?', 'Vanilla cookies cost less.']))
    expect(of(past, 'Which one did you recommend earlier?')).toEqual([['Bakery'], undefined])
    past.push(...talk(['Which one did you recommend earlier?', 'I did not pick one yet.'], ['What deadline did bakery first give me?', 'Eight in the evening.']))
    expect(of(past, 'Who changed that deadline?')).toEqual([['Bakery'], undefined])
  })
  it('is their card where one is open for it, and not another of the same agent', () => {
    const poster = card(garden, 'park poster', 'Park poster: the rose close-up, or the wide view of the paths?', ['Rose close-up', 'Wide view'])
    const past = talk(['What does garden need from me?', 'Garden needs your pick for the park poster: the rose close-up or the wide view of the paths.'], ['Why that one?', 'The rose close-up reads clearly from afar; the wide view shows five paths.'])
    expect(of(past, 'the other one?')).toEqual([['Garden'], poster.id])
    card(garden, 'seed order', 'Seed order: beans, or peas?', ['Beans', 'Peas'])
    expect(of(past, 'the other one?')).toEqual([['Garden'], poster.id])
    expect(of(talk(['How is the gate of garden coming along?', 'Garden painted it.']), 'Which colour?')).toEqual([['Garden'], undefined])
  })
  it('is what Chief began with, what they name of a card, and whom an answer was of', () => {
    const font = card(shop, 'price list', 'Paper price list: bold, or italic font?', ['Bold', 'Italic']), menu = card(docs, 'lunch menu', 'Lunch menu: folded, or flat?', ['Folded', 'Flat'])
    expect(of(talk(['', 'Paper price list: bold, or italic font?', font]), 'Why?')).toEqual([['Shop'], font.id])
    expect(of(talk(['What is waiting for me?', 'Two: the price list and the lunch menu. Which one first?'], ['The lunch menu.', 'Folded, or flat?', menu]), 'Which is cheaper?')).toEqual([['Docs'], menu.id])
    expect(of(talk(['What is new?', 'Garden finished the letter.']), 'When was that?')).toEqual([['Garden'], undefined])
  })
  it('is not another agent whose name is a word of what they are asked', () => {
    const gate = card(garden, 'gate', 'Put up the gate tonight?', ['Yes, put it up', 'No, leave it'])
    gate.facts = ['The shop on the corner has the hinges.', 'The paint is dry.']
    const began = ['', 'Put up the gate tonight?', gate] as [string, string, Decision]
    expect(of(talk(began, ['Tell me more.', 'The shop has the hinges, and the paint is dry.', gate]), 'Yes.')).toEqual([['Garden'], gate.id])
    // Chief writes an agent as it is called, and a thing as a thing.
    expect(of(talk(began, ['Tell me more.', 'The corner shop is open late, and has the hinges.', gate]), 'Yes.')).toEqual([['Garden'], gate.id])
    expect(of(talk(began, ['Tell me more.', 'And Shop is asking for the hinges.', gate]), 'Yes.')).toEqual([['Shop'], undefined])
    // Word of one that it says nothing of, or that they named, is theirs.
    expect(of(talk(began, ['What else?', 'Docs is done with the letter.', gate]), 'Yes.')).toEqual([['Docs'], undefined])
    expect(of(talk(began, ['How far is Shop?', 'The shop has the hinges.', gate]), 'Yes.')).toEqual([['Shop'], undefined])
  })
  it('is nothing where nothing, or several, were spoken of', () => {
    expect(of([], 'Which one?')).toBeUndefined()
    expect(of(talk(['How are you?', 'All well here.']), 'Which one?')).toBeUndefined()
    expect(of(talk(['What does bakery need?', 'Cookies: cinnamon, or vanilla?'], ['What is new?', 'Docs and Shop are both done.']), 'Which one?')).toBeUndefined()
    // To another agent on its line nothing of this is said.
    expect(of([{ ...talk(['What does bakery need?', 'Flour.'])[0]!, to: 'x' }], 'Which one?')).toBeUndefined()
  })
  it('in Vietnamese as well', () => {
    const past = talk(['Đọc câu hỏi của Bakery đi.', 'Bánh quế dễ mang đi, bánh vani rẻ hơn.'], ['Docs viết gì trong thiệp mời?', 'Mời ăn trưa lúc một giờ.'])
    expect(of(past, 'Giờ đó có phải giờ ban đầu không?')).toEqual([['Docs'], undefined])
    expect(of(past, 'Quay lại chuyện bánh. Cái nào rẻ hơn?')).toEqual([['Bakery'], undefined])
  })
})
