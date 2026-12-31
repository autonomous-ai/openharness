/** Whom their words speak to. Made-up words only. */
import { describe, expect, it } from 'vitest'
import { isAllForOthers, isForOthers } from './spokenTo.js'
import { FakeReader } from './testing/fakes.js'

const reader = new FakeReader(), [mill, oven, docs] = ['Mill', 'Oven', 'Docs'].map((name) => reader.add(name)), agents = reader.agents()
const forOthers = (heard: string): string[] => [mill!, oven!, docs!].filter(({ id }) => isForOthers(heard, agents, id)).map(({ name }) => name)
describe('who is not spoken to', () => {
  it.each([
    ['Tell Mill to cut the paper.', 'Oven Docs'], ['Yes, but tell Mill.', 'Oven Docs'], ['Yes, and tell Mill to cut the paper.', 'Oven Docs'], ['Mill, cut the paper.', 'Oven Docs'], ['Yes. Mill.', 'Oven Docs'], ['Cut the paper, Mill.', 'Oven Docs'],
    ['Ask Mill to give the recipe to Oven.', 'Oven Docs'], ['Tell Mill that Oven is done.', 'Oven Docs'], ['Tell Mill about the Oven order.', 'Oven Docs'], ['Tell Mill and Oven to stop.', 'Docs'], ['Tell Mill to stop, and tell Oven to go on.', 'Docs'], ['Tell Mill to stop, and remind Docs of the recipe.', 'Oven'],
    ['Send the recipe to Mill.', 'Oven Docs'], ['Could you ask Mill how high it is?', 'Oven Docs'], ['Mill and Docs, stop.', 'Oven'],
    ['Bảo Mill cắt giấy đi.', 'Oven Docs'], ['Ừ, nhờ Mill làm.', 'Oven Docs'], ['Ừ, Mill.', 'Oven Docs'], ['Nói với Mill là Oven xong rồi.', 'Oven Docs'], ['Bảo Mill với Docs dừng lại.', 'Oven'], ['Mill, cắt giấy đi.', 'Oven Docs'], ['Hỏi Mill xem cao bao nhiêu.', 'Oven Docs'],
    ['Yes.', ''], ['Do the same as Mill.', ''], ['Tell them that Mill is done.', ''], ['Tell her Mill is done.', ''], ["Mill's fence looks good.", ''], ['How is Mill doing?', ''], ['Tell Mill to stop. Oven should go on.', 'Docs'], ['It is like the one from Mill.', ''], ['Bảo nó là Mill xong rồi.', ''], ['Làm giống Mill đi.', ''],
  ])('"%s": not to %s', (heard, others) => { expect(forOthers(heard).join(' ')).toBe(others) })
  it.each([['Tell Mill to cut the paper.', true], ['Yes, and tell Mill to cut the paper.', false], ['The plum one, and tell Mill to stop.', false], ['Mill, stop. Tell Docs to stop.', true], ['Bảo Mill cắt giấy đi.', true], ['Ừ, mà bảo Mill dừng.', false]])('"%s": all of it, %s', (heard, is) => { expect(isAllForOthers(heard, agents, oven!.id)).toBe(is) })
})
