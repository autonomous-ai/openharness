/** An agent's name may have a sign in it, "Dove's", "north-side": who gets what is read as with any other name. Each had got the other's order too, one the paying of both, and one nothing (2027-01-02). Made-up names and sentences. */
import { describe, expect, it } from 'vitest'
import type { ChiefAgent } from '../types.js'
import { allOfOne, callsAnother, eachAsked, eachIn, isAnothersToo, joined, leftAlone, looksTold, notFor, onlyOf, orderedOf, ownWordsFor, partOfEach, partsLeft, sameFor, splitFor, toThem, wasTold } from './eachOwn.js'
import { literal } from './literal.js'
import { FakeReader } from './testing/fakes.js'

const team = (...names: [string, string]): ChiefAgent[] => { const its = new FakeReader(); for (const name of names) its.add(name); return its.agents() }
/** What they say, with A and B for the two. */
const SAID = [
  'Tell A to print the map. Tell B to delete the letters.', 'Tell A to print the map, and tell B to delete the letters.', 'Tell A to print the map and B to delete the letters.', 'A, print the map, and B, pay the baker.', 'A, print the map. B, pay the baker.',
  'Ask A to print the map and tell B to wash the car.', 'Tell A and B to rest.', 'Tell A to draw the map, and tell B to do the same.', 'A should print the map, and B fold it.', 'Tell A to print the map, B not yet.', 'Tell A to print the map, not B.', 'Tell everybody except B to rest, A too.', 'Ask A how long it takes and B when it opens.',
  'Tell A that B is done.', 'A can print it, and B can fold it.', 'Hey A, print the map, and hey B, pay the baker.', 'Bảo A in bản đồ, và bảo B trả tiền bánh.', 'I told A to print the map. Tell B to fold it.', "Don't tell B today, tell A to print the map.", 'Tell A to print the map for B.', 'Print the map, A. Pay the baker, B.', 'Could A print it and B delete them?', 'Tell A to print the map and both to finish by six.',
]
const WENT = ['Print the map.', 'Print the map. Delete the letters.', 'Print the map, and A, pay the baker.', 'Tell B to wash the car.', 'B, pay the baker.', 'Print the map, and B, pay the baker.']
const readAll = (agents: ChiefAgent[], [a, b]: [string, string]): string[] => {
  const put = (text: string): string => text.replace(/(?<!\p{L})[AB](?!\p{L})/gu, (one) => (one === 'A' ? a : b)), [one, two] = agents.slice(0, 2).map(({ id }) => id) as [string, string]
  const nameOf = (id: string): string => (id === one ? a : b), anyOf = (some: string[]): RegExp => new RegExp(some.sort((x, y) => y.length - x.length).map(literal).join('|'), 'gu'), names = anyOf([a, b]), ids = anyOf([one, two])
  const back = (is: unknown): string => JSON.stringify(is, (_, value: unknown) => (value === undefined ? 'none' : typeof value === 'string' ? value.replace(ids, (id) => (id === one ? '@1' : '@2')).replace(names, (name) => (name === a ? 'A' : 'B')) : value)) ?? 'none'
  return SAID.flatMap((text) => {
    const heard = put(text), is = { in: eachIn(agents, heard), asked: eachAsked(agents, heard, nameOf), alone: leftAlone(agents, heard), not: notFor(agents, heard), all: allOfOne(agents, heard), same: sameFor(agents, heard), left: partsLeft(agents, heard, [one]) }
    const each = [one, two].map((id) => ({ part: partOfEach(agents, heard, [id]), own: ownWordsFor(agents, heard, [id]), only: onlyOf(agents, heard, id), ordered: orderedOf(agents, heard, id), looks: looksTold(agents, heard, id), was: wasTold(agents, heard, id), calls: callsAnother(agents, heard, [id]), them: toThem(agents, heard, [id]), split: splitFor(agents, heard, [id]), went: WENT.map((went) => [isAnothersToo(agents, { heard }, [id], put(went)), splitFor(agents, put(went), [id]), toThem(agents, put(went), [id])]) }))
    return [...Object.entries(is), ...each.flatMap((its, n) => Object.entries(its).map(([key, value]) => [`${key} @${n + 1}`, value] as const))].map(([key, value]) => `${text} > ${key}: ${back(value)}`)
  }).concat(back(joined(agents, [{ agents: [one], words: 'print the map' }, { agents: [two], words: 'pay the baker' }], nameOf)))
}
const differs = (names: [string, string], heard: [string, string], as: [string, string]): string[] => {
  const was = readAll(team(...as), as)
  return readAll(team(...names), heard).flatMap((one, n) => (one === was[n] ? [] : [`${one}\n  not ${was[n]}`]))
}

describe('whose words are whose, with a sign in the names', () => {
  it.each<[string, string]>([["Yarrow's", "Dove's"], ['Yarrow’s', 'Dove’s'], ['north-side', 'south-side'], ['Ferry (new)', 'Crane [old]'], ['Mira–Lane', 'Otter-Den'], ['Kite & Co', 'Oak & Son'], ['Garden', "Dove's"], ["Yarrow's", 'Harbor'], ['Kite_kit', 'Ink/den'], ['Crane++', 'Otter'], ['Crane', '“Otter”'], ['North Side', 'South Side']])('%s and %s are read as Garden and Harbor', (...names) => {
    expect(differs(names, names, ['Garden', 'Harbor'])).toEqual([])
  })
  // One name inside the other: the longest that fits is the one meant, and each has its own.
  it.each<[string, string]>([['Ribbon', 'PM-Ribbon'], ['PM-Ribbon', 'Ribbon'], ['Kite', 'Kite two'], ['Kite two', 'Kite'], ['Shop', 'Shop-2'], ['Shop-2', 'Shop'], ['north', 'north side'], ['north side', 'north'], ['Otter', 'Old Otter den'], ['Old Otter den', 'Otter']])('%s and %s are read as Garden and Harbor', (...names) => {
    // Where the other is but a word in what the one is told, all of it is that one's either way.
    expect(differs(names, names, ['Garden', 'Harbor']).filter((one) => !/^Tell A (?:that B is done|to print the map for B)\. > (?:all|only @2|ordered @2)/u.test(one))).toEqual([])
  })
  // "Kite in" sounds like Garden, and is no longer name that Kite is a part of: what only sounds like another takes nothing from the one they did say.
  it.each([['Kite', 'Garden', 'Tell Kite in the morning to print the map.'], ['Tests', 'Tester', 'Tell Tests we need the map.'], ['Review', 'Ribbon', 'Bảo Review in bản đồ.']])('%s is told it beside a %s: %s', (name, other, heard) => {
    const read = (agents: ChiefAgent[]): unknown[] => { const { id } = agents[0]!; return [onlyOf(agents, heard, id), orderedOf(agents, heard, id), looksTold(agents, heard, id)] }
    const alone = new FakeReader(); alone.add(name)
    expect(read(team(name, other))).toEqual(read(alone.agents()))
  })
  // Names with a number are near each other with a space too.
  it.each<[string, string]>([['Crane 1.2', 'Crane 3.4'], ['Stall·2', 'Stall·3'], ['Trại-gà', 'Mai–Lan']])('%s and %s are read as with a space there', (...names) => {
    expect(differs(names, names, names.map((name) => name.replace(/[^\p{L}\p{N}]/gu, ' ')) as [string, string])).toEqual([])
  })
  it.each<[[string, string], [string, string]]>([[['north side', 'south side'], ['north-side', 'south-side']], [['north-side', 'south-side'], ['north side', 'south side']], [["Yarrow's", "Dove's"], ['Yarrow’s', 'Dove’s']],
    // "&" is said "and".
    [['Paint & Co', 'Oak+Den'], ['Paint and Co', 'Oak plus Den']], [['Garden', 'Paint & Co'], ['Garden', 'Paint and Co']], [['Paint and Co', 'Harbor'], ['Paint & Co', 'Harbor']], [['Paint and Co', 'Harbor'], ['Paint and Co', 'Harbor']]])('%s heard as %s too', (written, heard) => {
    expect(differs(written, heard, ['Garden', 'Harbor'])).toEqual([])
  })
  // What is closed beside them, by any name, takes nothing from those that run. With a closed "Garden 2", "Garden, print the map, and Harbor, pay the baker." went to nobody (2027-01-02).
  const beside = (names: [string, string], closed: string[]): string[] => {
    const agents = team(...names), was = readAll(agents, names), all = [...agents, ...closed.map((name, n) => ({ ...agents[0]!, id: `closed-${n}`, name, state: 'gone' as const }))]
    return readAll(all, names).flatMap((one, n) => (one === was[n] ? [] : [`${one}\n  not ${was[n]}`]))
  }
  it.each(['Garden 2', 'Garden two', 'Harbor-two', 'old Garden', 'Garden gate', 'Gordon', 'Garden', 'the baker', 'Salt and Pepper', 'Water the garden'])('Garden and Harbor are read the same beside a closed %s', (closed) => expect(beside(['Garden', 'Harbor'], [closed])).toEqual([]))
  it.each<[string, string]>([['Garden', 'Harbor'], ["Yarrow's", "Dove's"], ['Ribbon', 'PM-Ribbon']])('%s and %s are read the same beside many closed ones of their names', (...names) => expect(beside(names, Array.from({ length: 100 }, (_, n) => names[n % 2]!))).toEqual([]), 60_000)
  // A recognizer that loops writes such rows. Each "-" more had doubled the time (2027-01-02).
  it.each(['north-side', 'put-the-old-map-back-now', "Dove's", 'Ferry (new)', 'Crane - kit', 'Stall·2', '“Otter”', 'Crane++'])('%s said 22 times in a row takes no time', (name) => {
    const agents = team(name, 'kelp-row'), ids = agents.map(({ id }) => id)
    for (const between of [', ', ' ', ' and ', ' - ', '-']) for (const heard of [`Tell ${Array(22).fill(name).join(between)}, kelp-row to print it and tell kelp-row to wash it.`, `Don't tell ${Array(22).fill(name).join(between)} to print it, kelp-row not yet`]) {
      const began = performance.now()
      eachIn(agents, heard); leftAlone(agents, heard); notFor(agents, heard); toThem(agents, heard, ids); allOfOne(agents, heard); sameFor(agents, heard)
      for (const id of ids) { partOfEach(agents, heard, [id]); ownWordsFor(agents, heard, [id]); callsAnother(agents, heard, [id]); onlyOf(agents, heard, id); orderedOf(agents, heard, id); wasTold(agents, heard, id) }
      expect.soft([heard.slice(0, 40), between, performance.now() - began < 1_500 ? 'quick' : Math.round(performance.now() - began)]).toEqual([heard.slice(0, 40), between, 'quick'])
    }
  }, 60_000)
})
