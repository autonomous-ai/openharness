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

/** What a card of the badge has, whatever the agent wrote of the map beside it. */
const both = 'The map waits for teal or amber. Which bird goes on the badge, heron or gull?'
it('a way of the other matter goes with no answer, however few of its ways the options have', () => {
  expect(oneMatter({ ...card, options: ['Teal, heron', 'Teal, gull'] }, both)).toMatchObject({ options: ['Heron', 'Gull'], yes: 0 })
  expect(oneMatter({ ...card, options: ['Teal, heron', 'Amber, gull'] }, both)).toMatchObject({ options: ['Heron', 'Gull'], yes: 0 })
  expect(oneMatter({ ...card, options: ['Teal / heron', 'Teal / gull', 'Amber / heron', 'Amber / gull'] }, both).options).toEqual(['Heron', 'Gull'])
  expect(oneMatter({ ...card, options: ['Teal for the map, and heron for the badge', 'Teal for the map, and gull for the badge', 'Amber for the map, and heron for the badge', 'Amber for the map, and gull for the badge'] }, both).options).toEqual(['Heron for the badge', 'Gull for the badge'])
  // "Neither" is of the one that is asked.
  expect(oneMatter({ ...card, options: ['Teal, heron', 'Teal, gull', 'Neither'], no: 2 }, both)).toMatchObject({ options: ['Heron', 'Gull', 'Neither'], yes: 0, no: 2 })
  expect(oneMatter({ ...card, options: ['Ship now, tell the press', 'Ship now, stay quiet', 'Wait'] }, 'Ship now or wait? And tell the press, or stay quiet?').options).toEqual(['Ship now, tell the press', 'Ship now, stay quiet', 'Wait'])
  // Where one question ends and the next begins two ways stand side by side, and are no bundle.
  expect(oneMatter(card, 'Is the map teal or amber? Heron or gull for the badge?').options).toEqual(['Heron', 'Gull'])
})
it('bundles stay in whatever words the agent offers them, and so does what is of one matter', () => {
  const flags = ['Red and white', 'Red and blue', 'Green and white', 'Green and blue'], shirts = ['Small, red', 'Small, blue', 'Large, red', 'Large, blue']
  for (const [options, wrote] of [
    [flags, 'Four flags fit: red/white, red/blue, green/white, green/blue. Which one?'], [flags, 'White on red, blue on red, white on green or blue on green: which flag?'],
    [shirts, 'There is a small one in red, a small one in blue, a large one in red, or a large one in blue. Which shirt?'],
    [['Đỏ và trắng', 'Đỏ và xanh', 'Vàng và trắng', 'Vàng và xanh'], 'Có bốn mẫu cờ: đỏ với trắng, đỏ với xanh, vàng với trắng, vàng với xanh. Chọn mẫu nào?'],
    [['Teal, heron', 'Teal, gull'], 'I paint the sign teal. With a heron, or a gull?'], [['Teal, heron', 'Teal, gull'], 'Teal with a heron, or teal with a gull?'],
    [['Print now, on the old paper', 'Print Friday, on the new paper'], 'Print now on the old paper, or Friday on the new paper?'], [['1,500 euros', '1,200 euros', '2,500 euros'], 'Is it 1500, 1200 or 2500 euros?'],
  ] as const) expect(oneMatter({ ...card, options: [...options] }, wrote).options, wrote).toEqual(options)
})
it('the matter is the one that its last question is of, also where that names one way, or an hour stands beside it', () => {
  expect(oneMatter({ ...card, question: '', spoken: 'Teal on the map?' }, 'The map: teal or amber, still open. The badge: a heron or a gull. Shall I go with the heron?')).toMatchObject({ options: ['Heron', 'Gull'], spoken: 'Harbour badge bird: Heron, or Gull?' })
  expect(oneMatter({ ...card, question: '', spoken: 'Four or five?', options: ['Teal, 4 pm', 'Teal, 5 pm', 'Amber, 4 pm', 'Amber, 5 pm'] }, 'The walk is at 4 pm or 5 pm. Should the map be teal or amber (due by 6 pm)?').options).toEqual(['Teal', 'Amber'])
})
it('no yes is to a question of both, or to a way that the question does not name', () => {
  const two = oneMatter({ ...card, question: 'Teal or amber for the map, and heron or gull for the badge?', spoken: 'Teal for the map, and the heron on the badge?' }, both)
  expect(two).toMatchObject({ options: ['Heron', 'Gull'], question: 'Which bird goes on the badge, heron or gull?', spoken: 'Which bird goes on the badge, heron or gull?' })
  expect(two).not.toHaveProperty('yes')
  // Of the badge first, and then the map: the same two colours for both.
  const same = { ...card, question: 'Map: blue or green? Badge: blue or green?', spoken: 'Green on the badge?', options: ['Green, blue', 'Green, green', 'Blue, blue', 'Blue, green'], yes: 0, pick: 0 }, its = oneMatter(same, 'Map: blue or green? Badge: blue or green?')
  expect(its).toMatchObject({ options: ['Blue', 'Green'], question: 'Badge: blue or green?', pick: -1 })
  expect(its).not.toHaveProperty('yes')
})
it('what the agent asks of the other matter in a question of its own is told when they ask for more', () => {
  expect(oneMatter(card, 'Should the map be teal, or amber?\nAnd on the badge: a heron, or a gull?')).toMatchObject({ options: ['Heron', 'Gull'], facts: [...card.facts, 'Map cover: teal or amber?'] })
})
