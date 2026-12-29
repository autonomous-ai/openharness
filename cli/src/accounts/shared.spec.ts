import { describe, expect, it } from 'vitest'
import { byPlace, changeAt, dealt, merged, NAME_MAX, numbersOf, SHARED_MAX, sharedFrom } from './shared.js'
import type { SharedAccount } from './types.js'

const DAY = 24 * 60 * 60_000
const HOUR = 60 * 60_000
const NOW = 1_790_000_000_000

// Keys whose own order is not the order the accounts are used in below, so a tie settled by the key is seen.
const W = 'd'.repeat(16), X = 'b'.repeat(16), Y = 'a'.repeat(16), Z = 'c'.repeat(16), V = 'e'.repeat(16)

type Said<T> = [value: T, at: number]
const account = (key: string, place: Said<number>, number: Said<number>, name?: Said<string | null>): SharedAccount => ({
  engine: 'claude', key,
  ...(name ? { name: { value: name[0], at: name[1] } } : {}),
  place: { value: place[0], at: place[1] },
  number: { value: number[0], at: number[1] },
})

/** One computer's records, by key. */
type Computer = Map<string, SharedAccount>
const hear = (computer: Computer, records: Iterable<SharedAccount>): Computer => {
  for (const record of records) computer.set(record.key, merged(computer.get(record.key), record))
  return computer
}
const computer = (...records: SharedAccount[]): Computer => hear(new Map(), records)
const order = (of: Computer) => [...of.values()].sort(byPlace).map((record) => record.key)
const numbers = (of: Computer) => Object.fromEntries(numbersOf([...of.values()]))
const names = (of: Computer) => Object.fromEntries([...of.values()].map((record) => [record.key, record.name?.value]))
/** The number the next account added there is given. */
const next = (of: Computer) => Math.max(0, ...numbersOf([...of.values()]).values()) + 1
/** All a person sees of the accounts, and the records under it, as one text. */
const seen = (of: Computer) => JSON.stringify({
  order: order(of),
  shown: order(of).map((key) => [key, names(of)[key] ?? null, numbers(of)[key]]),
  records: order(of).map((key) => {
    const { name, place, number } = of.get(key)!
    return [name?.value, name?.at, place.value, place.at, number.value, number.at]
  }),
})

function ordersOf<T>(items: readonly T[]): T[][] {
  if (items.length < 2) return [[...items]]
  return items.flatMap((item, i) => ordersOf(items.filter((_, j) => j !== i)).map((rest) => [item, ...rest]))
}

describe('five records heard in every order', () => {
  const cases: { title: string; records: SharedAccount[]; end: { order: string[]; names: object; numbers: object } }[] = [
    {
      title: 'of three accounts, with names, places and numbers that clash',
      records: [
        account(W, [10, 0], [1, 10], ['Work', 100]),
        account(W, [30, 500], [2, 20], ['Job', 100]),
        account(X, [20, 0], [2, 15]),
        account(X, [30, 500], [1, 18], ['Home', 90]),
        account(Y, [30, 0], [1, 12], [null, 5]),
      ],
      end: { order: [Y, X, W], names: { [W]: 'Job', [X]: 'Home', [Y]: null }, numbers: { [W]: 1, [X]: 2, [Y]: 3 } },
    },
    {
      title: 'of one account, changed five times at the same moments',
      records: [
        account(W, [10, 0], [2, 50], ['Work', 100]),
        account(W, [5, 0], [1, 60], ['Home', 200]),
        account(W, [7, 300], [3, 50], [null, 200]),
        account(W, [6, 300], [2, 50]),
        account(W, [8, 250], [4, 55], ['Alpha', 200]),
      ],
      end: { order: [W], names: { [W]: null }, numbers: { [W]: 2 } },
    },
    {
      title: 'of five accounts given one number and one place at once',
      records: [W, X, Y, Z, V].map((key) => account(key, [NOW, 0], [1, NOW])),
      end: {
        order: [Y, X, Z, W, V],
        names: { [W]: undefined, [X]: undefined, [Y]: undefined, [Z]: undefined, [V]: undefined },
        numbers: { [Y]: 1, [X]: 2, [Z]: 3, [W]: 4, [V]: 5 },
      },
    },
  ]

  it.each(cases)('$title: the same names, order and numbers', ({ records, end }) => {
    const orders = ordersOf(records)
    expect(orders).toHaveLength(120)
    const ends = new Set(orders.map((heard) => seen(computer(...heard))))
    expect(ends.size).toBe(1)
    const any = computer(...records)
    expect({ order: order(any), names: names(any), numbers: numbers(any) }).toEqual(end)
  })

  it.each(cases)('$title: the same on three computers that each knew some, and pass on what they made of it', ({ records }) => {
    const ends = new Set<string>()
    for (const heard of ordersOf(records)) {
      for (let i = 0; i <= heard.length; i++) {
        for (let j = i; j <= heard.length; j++) {
          const [a, b, c] = [computer(...heard.slice(0, i)), computer(...heard.slice(i, j)), computer(...heard.slice(j))]
          // b hears a, c hears what b has by then, and a and b hear c last.
          hear(b, a.values())
          hear(c, b.values())
          hear(a, c.values())
          hear(b, c.values())
          for (const one of [a, b, c]) ends.add(seen(one))
        }
      }
    }
    expect([...ends]).toEqual([seen(computer(...records))])
  })

  it('heard again, an old record changes nothing', () => {
    for (const { records } of cases) {
      const all = computer(...records)
      const before = seen(all)
      expect(seen(hear(all, records))).toBe(before)
    }
  })
})

describe('merged', () => {
  const at = (value: string | null, when: number) => account(W, [1, 0], [1, 1], [value, when])
  const both = (a: SharedAccount, b: SharedAccount) => [merged(a, b).name?.value, merged(b, a).name?.value]

  it('takes an account nobody here knew as it is', () => {
    expect(merged(undefined, at('Work', 5))).toEqual(at('Work', 5))
  })

  it('named on one, then on the other: the second', () => {
    const first = at('Work', changeAt(100, undefined))
    const second = at('Home', changeAt(200, first.name!.at))
    expect(both(first, second)).toEqual(['Home', 'Home'])
  })

  it('named on both while apart: the later', () => {
    expect(both(at('Work', 300), at('Home', 200))).toEqual(['Work', 'Work'])
  })

  it('named on both in the same millisecond: the same one on both', () => {
    expect(both(at('Work', 200), at('Home', 200))).toEqual(['Home', 'Home'])
    expect(both(at('Work', 200), at(null, 200))).toEqual([null, null])
  })

  it('a name taken off beats an older name and loses to a newer', () => {
    expect(both(at(null, 200), at('Work', 100))).toEqual([null, null])
    expect(both(at(null, 200), at('Work', 300))).toEqual(['Work', 'Work'])
  })

  it('a record that was never named takes no name off', () => {
    expect(both(at('Work', 1), account(W, [1, 0], [1, 1]))).toEqual(['Work', 'Work'])
    expect(merged(account(W, [1, 0], [1, 1]), account(W, [1, 0], [1, 1]))).not.toHaveProperty('name')
  })

  it('dragged here and renamed there while apart: both stay', () => {
    const before = [account(W, [1, 0], [1, 1]), account(X, [2, 0], [2, 2])]
    const here = computer(...before), there = computer(...before)
    const drag = dealt(before, [X, W], 500)
    const rename = { ...there.get(X)!, name: { value: 'Home', at: changeAt(400, undefined) } }
    hear(here, [...drag, rename])
    hear(there, [rename, ...drag])
    for (const one of [here, there]) {
      expect(order(one)).toEqual([X, W])
      expect(names(one)).toEqual({ [W]: undefined, [X]: 'Home' })
    }
    expect(seen(here)).toBe(seen(there))
  })

  it('a clock an hour ahead renames, then the other computer does: the second wins on both', () => {
    const ahead = at('Work', changeAt(NOW + HOUR, undefined))
    const second = { ...ahead, name: { value: 'Home', at: changeAt(NOW + 1_000, ahead.name!.at) } }
    expect(both(ahead, second)).toEqual(['Home', 'Home'])
  })
})

describe('a Pause', () => {
  const never = account(W, [1, 0], [1, 1])
  const paused = (value: boolean, at: number): SharedAccount => ({ ...never, paused: { value, at } })
  const both = (a: SharedAccount, b: SharedAccount) => [merged(a, b).paused, merged(b, a).paused]

  it('goes by its time, and true wins a tie', () => {
    expect(both(paused(false, 10), paused(true, 20))).toEqual([{ value: true, at: 20 }, { value: true, at: 20 }])
    expect(both(paused(true, 10), paused(false, 20))).toEqual([{ value: false, at: 20 }, { value: false, at: 20 }])
    expect(both(paused(false, 20), paused(true, 20))).toEqual([{ value: true, at: 20 }, { value: true, at: 20 }])
  })

  it('a record heard without paused keeps the one here, and one heard with it is taken', () => {
    expect(merged(paused(true, 10), never).paused).toEqual({ value: true, at: 10 })
    expect(merged(paused(false, 10), never).paused).toEqual({ value: false, at: 10 })
    expect(merged(never, paused(true, 10)).paused).toEqual({ value: true, at: 10 })
    expect(merged(never, never)).not.toHaveProperty('paused')
  })

  it('heard in every order, also from a computer that never knew it: the same on each, true at its latest moment', () => {
    const records = [paused(false, 20), paused(true, 5), never, paused(true, 20), paused(false, 10)]
    const ends = new Set(ordersOf(records).map((heard) => JSON.stringify(computer(...heard).get(W)!.paused)))
    expect([...ends]).toEqual([JSON.stringify({ value: true, at: 20 })])
  })

  it('a rename and a drag leave it as it is', () => {
    const renamed = { ...paused(true, 10), name: { value: 'Work', at: 30 } }
    expect(merged(paused(true, 10), { ...never, name: { value: 'Work', at: 30 } })).toEqual(renamed)
    expect(dealt([paused(true, 10), account(X, [2, 0], [2, 2])], [X, W], 500)).toContainEqual(
      { ...paused(true, 10), place: { value: 2, at: 500 } })
  })
})

describe('changeAt', () => {
  it('is now, or one past the change it takes the place of', () => {
    expect(changeAt(100, undefined)).toBe(100)
    expect(changeAt(100, 50)).toBe(100)
    expect(changeAt(100, 100)).toBe(101)
    expect(changeAt(100, 900)).toBe(901)
  })
})

describe('the order', () => {
  it('two added apart and undragged: the earlier first on both', () => {
    const w = account(W, [100, 0], [1, 100]), x = account(X, [200, 0], [1, 200])
    expect(order(computer(x, w))).toEqual([W, X])
    expect(order(computer(w, x))).toEqual([W, X])
  })

  it('an account added on two computers stands where it was first added', () => {
    const early = account(W, [100, 0], [1, 100]), late = account(W, [300, 0], [1, 300]), x = account(X, [200, 0], [2, 200])
    expect(order(computer(late, x, early))).toEqual([W, X])
    expect(order(computer(early, x, late))).toEqual([W, X])
  })

  it('a computer with only X and Y puts Y first: W, Y, X on the one that has W', () => {
    const [w, x, y] = [account(W, [1, 0], [1, 1]), account(X, [2, 0], [2, 2]), account(Y, [3, 0], [3, 3])]
    expect(order(hear(computer(w, x, y), dealt([x, y], [Y, X], 500)))).toEqual([W, Y, X])
  })

  it('a drag leaves an account it does not list in its place between them', () => {
    const all = [account(X, [1, 0], [1, 1]), account(W, [2, 0], [2, 2]), account(Y, [3, 0], [3, 3])]
    const changed = dealt(all, [Y, X], 500)
    expect(changed.map((record) => record.key).sort()).toEqual([Y, X])
    expect(order(hear(computer(...all), changed))).toEqual([Y, W, X])
  })

  it('answers only the records whose place changed, with their name and number as they were', () => {
    const all = [account(W, [1, 0], [1, 1], ['Work', 9]), account(X, [2, 0], [2, 2]), account(Y, [3, 0], [3, 3])]
    expect(dealt(all, [X, W, Y], 500)).toEqual([
      account(X, [1, 500], [2, 2]), account(W, [2, 500], [1, 1], ['Work', 9]),
    ])
    expect(dealt(all, [W, X, Y], 500)).toEqual([])
    expect(all[0]).toEqual(account(W, [1, 0], [1, 1], ['Work', 9]))
  })

  it('passes over a key it has no record of, and one listed twice', () => {
    const all = [account(W, [1, 0], [1, 1]), account(X, [2, 0], [2, 2])]
    expect(order(hear(computer(...all), dealt(all, [Z, X, W, X], 500)))).toEqual([X, W])
    expect(dealt(all, [Z], 500)).toEqual([])
  })

  it('every order of five is the one they end in, equal places among them', () => {
    const all = [[W, 1], [X, 2], [Y, 2], [Z, 2], [V, 3]].map(([key, place]) => account(key as string, [place as number, 0], [1, 1]))
    for (const keys of ordersOf(all.map((record) => record.key))) {
      expect(order(hear(computer(...all), dealt(all, keys, 500)))).toEqual(keys)
    }
  })

  it('equal places made distinct pass no account that stands a millisecond after them', () => {
    // Two drags made apart can leave one place to two accounts.
    const all = [account(X, [NOW, 5], [1, 1]), account(W, [NOW, 5], [2, 2]), account(Y, [NOW + 1, 0], [3, 3])]
    expect(order(computer(...all))).toEqual([X, W, Y])
    expect(order(hear(computer(...all), dealt(all, [W, X], 500)))).toEqual([W, X, Y])
  })

  it('a drag made after one heard from a clock an hour ahead wins on both', () => {
    const all = [account(W, [1, 0], [1, 1]), account(X, [2, 0], [2, 2])]
    const here = computer(...all), there = computer(...all)
    const first = dealt(all, [X, W], NOW + HOUR)
    hear(here, first); hear(there, first)
    const second = dealt([...here.values()], [W, X], NOW)
    hear(here, second); hear(there, second)
    expect([order(here), order(there)]).toEqual([[W, X], [W, X]])
    expect(seen(here)).toBe(seen(there))
  })
})

describe('numbersOf', () => {
  it('1 and 2 given here and 1 later elsewhere: the last shows 3 on both, and one more added is 4', () => {
    const here = [account(W, [1, 0], [1, 100]), account(X, [2, 0], [2, 200])], there = account(Y, [3, 0], [1, 300])
    for (const one of [computer(...here, there), computer(there, ...here)]) {
      expect(numbers(one)).toEqual({ [W]: 1, [X]: 2, [Y]: 3 })
      expect(next(one)).toBe(4)
      hear(one, [account(Z, [4, 0], [next(one), 400])])
      expect(numbers(one)).toEqual({ [W]: 1, [X]: 2, [Y]: 3, [Z]: 4 })
    }
  })

  it('one that finds its number taken never shows one that was given, even later', () => {
    const all = computer(account(W, [1, 0], [1, 100]), account(X, [2, 0], [1, 200]), account(Y, [3, 0], [2, 300]))
    expect(numbers(all)).toEqual({ [W]: 1, [X]: 3, [Y]: 2 })
  })

  it('a drag and a rename change none', () => {
    const all = [account(W, [1, 0], [1, 100]), account(X, [2, 0], [1, 200])]
    const after = hear(computer(...all), [...dealt(all, [X, W], 500), { ...all[0], name: { value: 'Work', at: 600 } }])
    expect(numbers(after)).toEqual({ [W]: 1, [X]: 2 })
  })

  it('counts each engine by itself', () => {
    const codex: SharedAccount = { ...account(X, [2, 0], [1, 200]), engine: 'codex' }
    expect(numbers(computer(account(W, [1, 0], [1, 100]), codex))).toEqual({ [W]: 1, [X]: 1 })
  })

  it('is empty with no accounts', () => {
    expect(numbersOf([]).size).toBe(0)
  })
})

describe('sharedFrom', () => {
  const before = account(W, [NOW, 0], [1, NOW], ['Work', NOW])
  const after: SharedAccount = { ...account(X, [NOW + 1, 0], [1, NOW]), engine: 'codex' }
  const record = account(Y, [NOW, 0], [2, NOW], ['Home', NOW])
  const key = (i: number) => i.toString(16).padStart(16, '0')

  it('reads what another computer sent, after JSON', () => {
    expect(sharedFrom(JSON.parse(JSON.stringify([before, record, after])), NOW)).toEqual([before, record, after])
  })

  const dropped: [string, unknown][] = [
    ['a name of 65 characters', { ...record, name: { value: 'x'.repeat(NAME_MAX + 1), at: NOW } }],
    ['a name with a control character', { ...record, name: { value: 'Ho\u0007me', at: NOW } }],
    ['a name that is not trimmed', { ...record, name: { value: ' Home', at: NOW } }],
    ['an empty name', { ...record, name: { value: '', at: NOW } }],
    ['a name that is not a text', { ...record, name: { value: 7, at: NOW } }],
    ['a name with no time', { ...record, name: { value: 'Home' } }],
    ['a name that says nothing', { ...record, name: null }],
    ['a name changed at no whole number', { ...record, name: { value: 'Home', at: 1.5 } }],
    ['a name changed 32 days ahead', { ...record, name: { value: 'Home', at: NOW + 32 * DAY } }],
    ['a place changed at no whole number', { ...record, place: { value: NOW, at: '5' } }],
    ['a place changed before time began', { ...record, place: { value: NOW, at: -1 } }],
    ['a place changed 32 days ahead', { ...record, place: { value: NOW, at: NOW + 32 * DAY } }],
    ['a place that is not a number', { ...record, place: { value: null, at: 0 } }],
    ['a place no account can stand past', { ...record, place: { value: 1e300, at: 0 } }],
    ['no place', { ...record, place: undefined }],
    ['a number given 32 days ahead', { ...record, number: { value: 2, at: NOW + 32 * DAY } }],
    ['a number given at no whole number', { ...record, number: { value: 2, at: NaN } }],
    ['the number 0', { ...record, number: { value: 0, at: NOW } }],
    ['the number 1.5', { ...record, number: { value: 1.5, at: NOW } }],
    ['no number', { ...record, number: undefined }],
    ['another engine', { ...record, engine: 'gemini' }],
    ['a key that is not one', { ...record, key: 'someone@example.invalid' }],
    ['a key with a line after it', { ...record, key: `${Y}\n` }],
    ['no key', { ...record, key: undefined }],
    ['no record', null],
    ['a list', [record]],
  ]
  it.each(dropped)('%s: that record is dropped, its neighbors stay', (_, bad) => {
    expect(sharedFrom([before, bad, after], NOW)).toEqual([before, after])
  })

  it('keeps a name of 64 characters, whatever each takes to store, and one that was taken off', () => {
    const long = { ...record, name: { value: '🙂'.repeat(NAME_MAX), at: NOW } }
    const off = { ...record, name: { value: null, at: NOW } }
    expect(sharedFrom([long, off], NOW)).toEqual([long, off])
  })

  it('keeps a Pause and a Resume, after JSON', () => {
    const paused = { ...record, paused: { value: true, at: NOW } }, resumed = { ...after, paused: { value: false, at: NOW + 31 * DAY } }
    expect(sharedFrom(JSON.parse(JSON.stringify([paused, resumed])), NOW)).toEqual([paused, resumed])
  })

  // As if none had been heard: the record's name, place and number still count, and the Pause here stays (merged).
  it.each([
    ['a Pause that is no yes or no', { value: 'yes', at: 1 }],
    ['a Pause given 32 days ahead', { value: true, at: NOW + 32 * DAY }],
    ['a Pause given before time began', { value: true, at: -1 }],
    ['a Pause with no time', { value: true }],
    ['a Pause that says nothing', null],
  ])('%s: that field is dropped, and the record stays', (_, paused) => {
    expect(sharedFrom([before, { ...record, paused }, after], NOW)).toEqual([before, record, after])
  })

  it('keeps a change from a clock 31 days ahead, and a place between two others', () => {
    const ahead = { ...record, place: { value: NOW + 0.5, at: NOW + 31 * DAY } }
    expect(sharedFrom([ahead], NOW)).toEqual([ahead])
  })

  it('keeps nothing that is not its own', () => {
    const more = { ...record, email: 'someone@example.invalid', place: { ...record.place, home: '/x' } }
    expect(sharedFrom([more], NOW)).toEqual([record])
  })

  it('65 records of an engine: 64 are read, and the other engine has its own 64', () => {
    const many = Array.from({ length: SHARED_MAX + 1 }, (_, i) => account(key(i), [i, 0], [i + 1, NOW]))
    const read = sharedFrom([{ ...record, engine: 'gemini' }, ...many, after], NOW)
    expect(read).toEqual([...many.slice(0, SHARED_MAX), after])
  })

  it('anything but a list is none', () => {
    for (const value of [undefined, null, {}, 'x', 5]) expect(sharedFrom(value, NOW)).toEqual([])
  })
})
