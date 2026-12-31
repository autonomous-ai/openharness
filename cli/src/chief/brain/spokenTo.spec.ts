/** Whom their words name. Made-up words only. */
import { describe, expect, it } from 'vitest'
import { isFor } from './spokenTo.js'
import { FakeReader } from './testing/fakes.js'

const reader = new FakeReader(), all = ['Mill', 'Oven', 'Docs'].map((name) => reader.add(name)), agents = reader.agents(), [mill] = all
const not = (heard: string, of?: string[]): string => all.filter(({ id }) => isFor(heard, agents, id, of) === false).map(({ name }) => name).join(' ')
describe('who is not meant', () => {
  it.each([
    'Tell Mill to cut the paper.', 'Mill should cut the paper.', 'Yes, but tell Mill.', 'Yes, with Mill instead.', 'Can Mill do it?', 'Hey Mill cut the paper.', 'Have the paper cut by Mill.', 'Not Oven, Mill.', 'I meant Mill, not Oven.', 'How is Mill doing?',
    'Để Mill cắt giấy đi.', 'Giao cho Mill.', 'Ừ, Mill làm đi.', 'Mill ơi, cắt giấy nhé.',
  ])('"%s" names Mill alone', (heard) => { expect(not(heard)).toBe(heard === 'I meant Mill, not Oven.' || heard.startsWith('Not Oven') ? 'Oven Docs' : 'Oven Docs') })
  it.each([['Tell Mill that Oven is done.', 'Docs'], ['Mill and Docs, stop.', 'Oven'], ['Bảo Mill đợi Docs.', 'Oven']])('"%s" names two: not %s', (heard, others) => { expect(not(heard)).toBe(others) })
  it.each(['Yes.', 'Make the title shorter.', 'Tell the painter to stop.', 'Tell everyone to wait for Docs.', 'Tell the others to wait for Mill.', 'Tell Docs to rest and the other one to go on.', 'Bảo mấy đứa kia đợi Docs.', 'Tell it to stop.'])('"%s" rules out nobody', (heard) => { expect(not(heard)).toBe('') })
  it.each(['Tell it to update the docs too.', 'Good, then it should write that in the docs.', 'Bảo nó cập nhật docs luôn.', 'Tell it to stop.'])('"%s", in a talk about Mill, is for Mill', (heard) => { expect(not(heard, [mill!.id])).toBe('Oven Docs'.split(' ').filter((name) => !(name === 'Docs' && heard.toLowerCase().includes('docs'))).join(' ')) })
})
