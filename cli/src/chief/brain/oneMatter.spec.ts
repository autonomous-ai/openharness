import { expect, it } from 'vitest'
import type { Answer } from './look.js'
import { isOneMatter, oneMatter } from './oneMatter.js'

const WROTE = 'The harbour walk badge is drafted with a space for one bird, and the map\'s teal-or-amber choice (due 4 pm) also stays with you.\n\nWhich bird goes on the badge, the heron or the gull (due by 5 pm)?'
const card: Answer = {
  asks: 'which bird', if_silent: '', need: 'choice', forbidden_by: '', bring: true, why: 'theirs', kind: 'design', question: 'Map cover: teal or amber? Harbour badge: heron or gull?', topic: 'Harbour badge bird',
  options: ['Teal, heron', 'Teal, gull', 'Amber, heron', 'Amber, gull'], pick: 1, pick_why: 'Teal was already chosen for the map.', spoken: 'You picked teal for the map. This is the harbour badge. Heron on it?', yes: 0, facts: ['The badge has room for one bird.'],
}
it('keeps the one matter that the agent asks about: no yes carries an answer to another', () => {
  expect(oneMatter(card, WROTE)).toMatchObject({ options: ['Heron', 'Gull'], question: 'Harbour badge: heron or gull?', spoken: 'This is the harbour badge. Heron on it?', pick: 1, yes: 0, pick_why: '', facts: card.facts })
  expect(oneMatter({ ...card, options: ['Heron and teal', 'Gull and teal', 'Heron and amber', 'Gull and amber'], pick: 3, yes: 2 }, WROTE)).toMatchObject({ options: ['Heron', 'Gull'], pick: 1, yes: 0 })
  // A yes and a no that differ in the other matter alone say nothing of this one.
  expect(oneMatter({ ...card, yes: 0, no: 2 }, WROTE)).not.toHaveProperty('no')
})
it('in Vietnamese too', () => {
  const its = { ...card, question: 'Bìa bản đồ: xanh hay vàng? Huy hiệu: diệc hay mòng biển?', topic: 'Chim trên huy hiệu', options: ['Xanh, diệc', 'Xanh, mòng biển', 'Vàng, diệc', 'Vàng, mòng biển'], spoken: 'Huy hiệu bến cảng: diệc nhé?', pick_why: '' }
  expect(oneMatter(its, 'Bìa bản đồ xanh hay vàng vẫn chờ. Huy hiệu in con diệc hay con mòng biển?')).toMatchObject({ options: ['Diệc', 'Mòng biển'], question: 'Huy hiệu: diệc hay mòng biển?', spoken: 'Huy hiệu bến cảng: diệc nhé?' })
})
it('where the agent asks both at once the other is told when they ask for more, and none is answered for them', () => {
  const its = oneMatter(card, 'Should the map be teal or amber, and the badge a heron or a gull?')
  expect(its).toMatchObject({ options: ['Heron', 'Gull'] })
  expect(its.facts).toEqual([...card.facts, 'Map cover: teal or amber?'])
})
it('tells a card of two matters from one of one', () => {
  const one = { question: 'Which bird?', spoken: 'The badge has room for one bird. Heron, or gull?', options: ['Heron', 'Gull'] }
  expect(isOneMatter(one)).toBe(true)
  expect(isOneMatter(oneMatter(card, WROTE))).toBe(true)
  for (const more of [{ options: card.options }, { question: card.question }, { spoken: 'Teal or amber for the map? Heron or gull for the badge?' }]) expect(isOneMatter({ ...one, ...more }), JSON.stringify(more)).toBe(false)
  // "Is it printed? Heron or gull?" asks one thing to choose.
  expect(isOneMatter({ ...one, question: 'Is it to be printed? Heron or gull?' })).toBe(true)
  expect(isOneMatter({ ...one, options: card.options }, card.options.join('; '))).toBe(true)
})
it('leaves a card that is one matter, and bundles that the agent offers as such', () => {
  for (const [options, wrote] of [
    [['Heron', 'Gull', 'Tern'], WROTE], [['Plum, which costs less', 'Pear, which keeps longer'], 'Plum or pear?'], [['Yes, heron', 'Yes, gull', 'No, heron', 'No, gull'], WROTE], [['Heron, small', 'Gull, large', 'Tern, round'], WROTE], [['Merge and deploy', 'Merge and wait', 'Close and wait'], 'How shall this go in?'], [['Small, Paris', 'Small, Tokyo', 'Large, Paris'], 'Which one shall I start?'],
    [['Teal, heron', 'Teal, gull', 'Amber, heron', 'Amber, gull'], 'Four sets are printed: teal, heron; teal, gull; amber, heron; amber, gull. Which one?'],
  ] as const) expect(oneMatter({ ...card, options: [...options] }, wrote).options, options.join('; ')).toEqual(options)
})
