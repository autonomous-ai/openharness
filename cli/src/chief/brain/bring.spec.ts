import { describe, expect, it } from 'vitest'
import type { Decision } from '../types.js'
import { answers, bring, join, onScreen, repeats, shorter, wordings, type Desk, type Seen } from './bring.js'
import { unspeakable } from './check.js'
import { openDecisions, type Decisions, type NewDecision } from './decisions.js'
import { FakeReader, folder } from './testing/fakes.js'
import { Book } from '../shared/book.js'
import { clock, type Kept } from './testing/kept.js'
import type { Answer } from './look.js'

const NOW = new Date(2026, 11, 29, 14, 0).getTime()
const yes: Answer = {
  asks: 'when it goes live', if_silent: 'it waits', need: 'choice', forbidden_by: '', bring: true, why: 'a release', question: 'Live tonight or after the sale?', options: ['Tonight', 'After the sale'], pick: 1,
  pick_why: 'the sale matters more', kind: 'ship', spoken: 'The checkout is ready. Live tonight, or after the sale?', facts: ['Is it tested? Yes, 212 tests pass.'],
}

function desk(said: Record<string, string>): Desk & { made: Decision[] } {
  const kept: Kept = {
    machines: [], messages: new Map(Object.entries(said).map(([id, text]) => [id, [{ n: 1, at: new Date(NOW).toISOString(), from: 'agent' as const, text }]])),
    agents: Object.keys(said).map((name) => ({ id: name, machine: 'm', machineName: 'Mac', name, engine: 'Codex', folder: '/w', state: 'idle', last: 1, answered: 0, person: 0, personAt: '', at: '' })),
  }
  const made: Decision[] = []
  const decisions = {
    all: () => [...made], get: (id: string) => made.find((d) => d.id === id),
    add: (d: NewDecision) => { made.push({ ...d, id: `d${made.length + 1}`, t: new Date(NOW).toISOString(), machine: 'm', by: 'x' }); return made.at(-1)! },
    close: (id: string, how: Decision['how']) => Object.assign(made.find((d) => d.id === id)!, { how }),
    stands: (id: string, still: string) => Object.assign(made.find((d) => d.id === id)!, { still }),
    join: (id: string, side: { agent: string; message: number }, spoken: string) => { const d = made.find((one) => one.id === id)!; return Object.assign(d, { also: [...(d.also ?? []), side], spoken }) },
  } as unknown as Decisions
  return { reader: clock(kept, NOW).reader, decisions, now: () => NOW, made }
}
const seen = (at: Desk, name: string, looks: Answer[]): Seen => ({ agent: at.reader.agent(name)!, name, message: 1, answers: looks })

describe('the words for a decision', () => {
  it('are those of the look that can be said aloud and that the others are most like', () => {
    const other = { ...yes, question: 'Delete the old one?', options: ['Yes', 'No'], spoken: 'Delete the old checkout?' }
    const long = { ...yes, spoken: `${'The checkout is ready and it works well for everyone who tried it. '.repeat(3)}Live tonight, or after the sale?` }
    const [first, ...rest] = wordings({ name: 'shop', answers: [other, long, { ...yes, bring: false }, yes] })
    expect(first!.spoken).toBe(yes.spoken)
    expect(rest.map((w) => w.spoken)).toContain('Delete the old checkout?')
    for (const w of [first!, ...rest]) expect(unspeakable(w.spoken)).toBeUndefined()
  })

  it('are never missing: a choice nobody could put well is still brought', () => {
    const bad = { ...yes, spoken: 'Merge feat/checkout_v2', question: 'Merge `feat/checkout_v2`?', options: ['Merge'], pick: 4, pick_why: '', facts: [] }
    expect(wordings({ name: 'shop', answers: [bad] })).toMatchObject([{ spoken: 'shop waits for a decision only you can make. Do you want to hear it?', options: ['Yes', 'No'], pick: 0, why: 'It looks like the better way to me.', because: 'It\'s your call, and the work depends on it.' }])
    expect(wordings({ name: 'fix/shop_v2', answers: [bad] })[0]!.spoken).toBe('One of your agents waits for a decision only you can make. Do you want to hear it?')
  })

  it('say whose they are, by the look\'s place among the three', () => {
    expect(wordings({ name: 'shop', answers: [yes], numbers: [3] })[0]!.by).toBe('It is said in the words of look 3.')
  })

  it('say which option a bare yes and a bare no take, where the question is one of yes and no', () => {
    const label = { ...yes, question: 'Keep the label?', options: ['Keep the label in', 'Drop the label'], spoken: 'The label is gone from the film. Did you mean for the label to go?', yes: 1, no: 0, facts: [] }
    const of = (a: Answer, screen?: string[]) => { const { yes: y, no: n } = wordings({ name: 'film', answers: [a], screen })[0]!; return [y, n] }
    expect(of(label)).toEqual([1, 0])
    // On a screen the options stand in another order.
    expect(of(label, ['Drop the label', 'Keep the label in'])).toEqual([1, 0])
    expect(of({ ...label, options: ['Drop it', 'Keep the label in', 'drop it'] })).toEqual([undefined, undefined])
    // What is said in its place is another question.
    expect(of({ ...label, spoken: 'Merge feat/label_cut now?' })).toEqual([undefined, undefined])
    // Counted from one, or the wrong way round: every yes would be a no.
    for (const [y, n] of [[1, 2], [2, 1], [0, 1]]) expect(of({ ...label, spoken: 'The label covers the lens. Drop the label?', yes: y, no: n }), `${y} ${n}`).toEqual([undefined, undefined])
    expect(of({ ...label, spoken: 'The label covers the lens. Drop the label?' })).toEqual([1, 0])
  })

  it('are cut to the question and what fits before it', () => {
    expect(shorter(`${'It took a long time to get there. '.repeat(5)}The sale starts Friday. Live **tonight**, or after it?`)).toMatch(/^It took a long.*The sale starts Friday\. Live tonight, or after it\?$/)
    expect(shorter(`${'It took a long time to get there. '.repeat(5)}The sale starts Friday. Live tonight, or after it?`).length).toBeLessThanOrEqual(180)
    expect(shorter('Nothing is asked here.')).toBe('')
  })

  it('have yes and no only where the question is one of yes and no', () => {
    expect(answers(['Yes, tonight', 'No, after the sale'], 'It is ready. Put it live tonight?')).toEqual(['Yes, tonight', 'No, after the sale'])
    expect(answers(['Yes, tonight', 'No - after the sale'], 'Yes or no matters. Tonight, or after the sale?')).toEqual(['Tonight', 'After the sale'])
    expect(answers(['Yes', 'No'], 'Keep it or not?')).toEqual(['Yes', 'No'])
    expect(answers(['Có, mở', 'Không'], 'Mở tối nay?')).toEqual(['Có, mở', 'Không'])
    expect(answers(['A', 'a', 'B', 'C', 'D', 'E'], 'A or B?')).toEqual(['A', 'B', 'C', 'D'])
  })
})

describe('a question open on a screen', () => {
  it('is answered with its own options, word for word, in the order they are said', () => {
    const screen = ['Use PostgreSQL (Recommended)', 'Use SQLite', 'Ask me later']
    const shown = (of: string[], looked: string[]) => { const { options, at } = onScreen(of, looked); return [options, looked.map((_, i) => at(i))] }
    expect(shown(screen, ['SQLite', 'Postgres, or PostgreSQL'])).toEqual([['Use SQLite', 'Use PostgreSQL (Recommended)', 'Ask me later'], [0, 1]])
    expect(shown(screen, ['Something else'])).toEqual([screen, [-1]])
    expect(shown(['Library', 'Saved', 'My Kitchen'], ['My kitchen', 'Saved', 'Library'])).toEqual([['My Kitchen', 'Saved', 'Library'], [0, 1, 2]])
    expect(shown(['1', '2', '3', '4', '5', '6'], ['5'])).toEqual([['5', '1', '2', '3'], [0]])
  })

  it('keeps its yes and no as they stand there', async () => {
    const at = desk({ shop: 'Allow the deploy?\n- Yes\n- No, and tell me why' })
    const agent = { ...at.reader.agent('shop')!, state: 'asking' as const, question: { id: 'q', text: 'Allow the deploy?', options: ['Yes', 'No, and tell me why'] } }
    const look = { ...yes, question: 'Allow the deploy or not?', options: ['Yes, allow it', 'No, stop'], spoken: 'The shop wants to go live. Allow it, or not?', facts: [], pick: 1 }
    expect(await bring({ agent, name: 'shop', message: 1, answers: [look] }, at)).toMatchObject({
      decision: { options: ['Yes', 'No, and tell me why'], pick: 1 }, code: [expect.any(String), 'Its options are those open on the screen, word for word: no other can be chosen there.'],
    })
  })

  it('is told to be on the screen where it is, and only there', async () => {
    const question = { id: 'q', text: 'Allow the deploy?', options: ['Yes', 'No'] }, look = { ...yes, question: 'Allow the deploy?', options: ['Yes', 'No'], spoken: 'The shop wants to go live. Allow it?', facts: [], pick: 1 }
    for (const [message, isShown] of [['Allow the deploy?\n- Yes\n- No', true], ['The shop is done. Allow the deploy?', false]] as const) {
      const at = desk({ shop: message })
      expect(await bring({ agent: { ...at.reader.agent('shop')!, state: 'asking', question }, name: 'shop', message: 1, answers: [look] }, at)).toMatchObject({ decision: { isShown } })
    }
  })

  // The older one was the only one they had, and no answer to it could reach the screen. Closed for it, it was lost where it is another question.
  it.each([
    ['Paint the garden lamp blue tonight?', 'Meanwhile the help page is written.', 'Paint the garden lamp blue tonight?', true],
    ['Paint the garden lamp blue tonight?', undefined, 'Paint the garden lamp blue tonight?', false],
    ['Print the poster before the card?', undefined, 'Print the card before the poster?', true],
    ['Use plan A for the shop?', undefined, 'Use plan B for the shop?', true],
    ['Sort the old orders?', 'Now the live shop.', 'Sort the old orders?', true],
  ])('"%s", then %j and "%s" on its screen: both wait where an answer to the first is none to that', async (first, between, then, isBoth) => {
    const reader = new FakeReader(), shop = reader.add('shop'), decisions = await openDecisions({ book: new Book(folder()), reader, model: 'm', log: () => {} }), at = { reader, decisions, now: () => Date.now() }
    const look = (question: string) => ({ ...yes, question, options: ['Yes', 'No'], spoken: question, facts: [], pick: 1 })
    const { decision } = await bring({ agent: shop, name: 'shop', message: reader.write(shop, 'agent', first).n, answers: [look(first)] }, at)
    if (between) reader.write(shop, 'agent', between)
    const { n } = reader.write(shop, 'agent', `${then}\n- Yes\n- No`, { state: 'asking', question: { id: 'q', text: then, options: ['Yes', 'No'] } })
    for (let look_ = 0; look_ < 3; look_++) await bring({ agent: reader.agent(shop.id)!, name: 'shop', message: n, answers: [look(then)] }, at)
    expect(decisions.all().map(({ message, how }) => [message, how])).toEqual([[decision!.message, undefined], ...(isBoth ? [[n, undefined]] : [])])
    decisions.stop()
  })

  it('gives its options to no other question of its agent', async () => {
    const at = desk({ shop: 'Allow the deploy?' })
    const agent = { ...at.reader.agent('shop')!, state: 'asking' as const, question: { id: 'q', text: 'Delete the old shop?', options: ['Yes, delete it', 'No'] } }
    const look = { ...yes, question: 'Allow the deploy?', options: ['Yes, allow it', 'No, stop'], spoken: 'The shop wants to go live. Allow it?', facts: [], pick: 1 }
    expect(await bring({ agent, name: 'shop', message: 1, answers: [look] }, at)).toMatchObject({ decision: { options: ['Yes, allow it', 'No, stop'] } })
  })
})

describe('the words that are chosen', () => {
  const vi = { ...yes, topic: 'Trang giá', question: 'Đưa trang giá lên tối nay?', options: ['Đưa lên tối nay', 'Chờ thứ Hai'], spoken: 'Trang giá mới xong rồi. Đưa lên tối nay nhé?' }
  const en = { ...yes, topic: 'Price page', question: 'Put it up?', options: ['Tonight', 'Wait for Monday'], spoken: 'The price page is ready. Put it up tonight?' }
  const first = (looks: Answer[], more: Partial<Seen> = {}) => wordings({ name: 'shop', answers: looks, ...more })[0]!.spoken

  it('are in the language they write to that agent in', () => {
    expect(first([en, { ...en }, vi], { tongue: 'vi' })).toBe(vi.spoken)
    expect(first([vi, { ...vi }, en], { tongue: 'en' })).toBe(en.spoken)
    expect(first([en, { ...en }, vi])).toBe(en.spoken)
  })

  it('say what it is about before they are short, and ask what a yes answers before they are what most said', () => {
    const bare = { ...en, topic: 'Sample lenses', spoken: 'Buy both?' }, long = { ...en, topic: 'Sample lenses', spoken: 'The two sample lenses are in the basket of the shop now and only you can pay for them. Buy both?' }
    expect(first([bare, { ...bare, spoken: 'Both?' }, long])).toBe(long.spoken)
    const two = { ...en, spoken: 'The price page is ready. Put it up tonight, or wait for Monday?' }
    expect(first([two, { ...two }, en])).toBe(en.spoken)
  })
})

describe('bringing it', () => {
  const ready = 'It is ready: 212 tests pass. Live tonight or after the sale?'

  it('goes on to the next words when a number in the first is in no message', async () => {
    const at = desk({ shop: ready })
    const wrong = { ...yes, spoken: '340 wait for it. Live tonight, or after the sale?' }
    const { decision, code } = await bring(seen(at, 'shop', [wrong, { ...wrong }, yes]), at)
    expect(decision).toMatchObject({ spoken: yes.spoken, facts: ['Is it tested? Yes, 212 tests pass.'] })
    expect(code[0]).toMatch(/^Not in these words: "340 wait for it\. .*" spoken says 340, which is in none of shop's messages\./)
    expect(code.at(-1)).toMatch(/^It is said in the words of look 3/)
  })

  it('is not opened when the answer came while it was checked', async () => {
    const said = (n: number, minute: number, from: 'agent' | 'person', text: string) => ({ n, at: new Date(NOW + minute * 60_000).toISOString(), from, text })
    const at = desk({ shop: ready })
    const live = clock({ machines: [], agents: at.reader.agents(), messages: new Map([['shop', [said(1, 0, 'agent', ready), said(2, 1, 'person', 'Tonight')]]]) }, NOW)
    const reader = { ...live.reader, read: async (...args: Parameters<typeof live.reader.read>) => { const read = await live.reader.read(...args); live.go(NOW + 60_000); return read } }
    expect(await bring(seen(at, 'shop', [yes]), { ...at, reader })).toEqual({ code: ['Not opened yet: someone wrote to shop in the meantime, and that may be its answer.'] })
    expect(at.made).toHaveLength(0)
  })

  it('stands beside one that only looks alike, and is one with it when Think says so', async () => {
    const at = desk({ shop: ready, site: 'The page is done. Live tonight or after the sale?', repo: 'Which name for the repository?' })
    const { decision: d } = await bring(seen(at, 'shop', [yes, yes]), at)
    expect(await bring(seen(at, 'site', [yes, yes]), at)).toMatchObject({ decision: { id: 'd2', agent: 'site' }, code: ['It looks like d1, but it is not known to be the same choice, so both stand.', expect.any(String), 'Left out, as no message says it: "Is it tested? Yes, 212 tests pass."'] })
    at.made.pop()
    // The same decision, so nothing is told to the person twice.
    expect(await join(seen(at, 'site', [yes, yes]), d!, at)).toMatchObject({
      decision: { id: 'd1', agent: 'shop', also: [{ agent: 'site', message: 1 }], spoken: `Two agents ask this. ${yes.spoken}` },
      code: ['The check says it is the same choice as d1, and the two questions are alike: the person is asked once, and site gets that answer too.'],
    })
    expect(at.made).toHaveLength(1)
  })

  it('is not put together with a choice that has nothing in common, whatever Think says', async () => {
    const at = desk({ shop: ready, repo: 'Which name for the repository, atlas or compass?' })
    const { decision: d } = await bring(seen(at, 'shop', [yes]), at)
    const name = { ...yes, question: 'Which name for the repository?', options: ['Atlas', 'Compass'], spoken: 'The new repository needs a name. Atlas, or Compass?' }
    expect(await join(seen(at, 'repo', [name]), d!, at)).toEqual({ code: ['The check says it is the same choice as d1, but the two have nothing in common, so it stands by itself.'] })
    expect(at.made).toHaveLength(1)
  })

  it('is put together with the other side of a conflict over the same thing', async () => {
    const at = desk({ clean: 'Removed `/v1/profile` again. Restore it or keep it removed?', phone: 'The old app calls `/v1/profile`; it was deleted twice.' })
    const { decision: d } = await bring(seen(at, 'clean', [{ ...yes, question: 'Restore it?', options: ['Restore it', 'Keep it removed'], spoken: 'An old address was removed. Restore it, or keep it removed?', facts: [] }]), at)
    const other = { ...yes, question: 'Stop the other agent?', options: ['Yes, stop it', 'No'], spoken: 'Old phones are logged out again. Stop the other agent?', facts: [] }
    expect(await join(seen(at, 'phone', [other]), d!, at)).toMatchObject({ decision: { agent: 'clean', also: [{ agent: 'phone' }] }, code: [expect.stringContaining('both write of /v1/profile')] })
  })
})

describe('a question that comes again', () => {
  it.each([
    ['The page is done. Should it go live today?', 'The page is done. Should it go live today?', true],
    ['The page is done. Should it go live today?', 'Should it go live today?', true],
    ['The page is done. Should it go live today?', 'I have no answer yet. Should it go live, today?', true],
    ['Merge the login fix to main?', 'Merge the billing fix to main?', false],
    ['Login and billing are ready. Merge the login fix to main?', 'Merge the billing fix to main?', false],
    ['Merge the login fix? Merge the billing fix?', 'Merge the billing fix?', false],
    ['Merge the login fix? Merge the billing fix?', 'Merge the login fix? Merge the billing fix?', true],
    ['Release build 41?', 'Release build 42?', false],
    ['Should it go live today in Europe and in the US, with the old prices?', 'Should it go live today?', false],
    ['Should it go live today?', 'Should it go live today, also in Europe?', false],
    ['Nothing is asked here.', 'Something else is said there.', false],
    ['Should it go live?', '', false],
    // The same last words of two things (chief-check, 2026-12-29).
    ['Night build 1 is ready. Should I start it?', 'Night build 2 is ready. Should I start it?', false],
    ['The page About is ready. Publish it?', 'The page Contact is ready. Publish it?', false],
    ['For the header: fixed, or scrolling. Which do you prefer?', 'For the footer: one column, or two. Which do you prefer?', false],
    ['The build is ready: 212 tests pass. Should I start it?', 'I still need your answer before I go on: should I start it?', true],
    ['The build is ready: 212 tests pass. Should I start it?', 'The build is ready. Should I start it?', true],
  ])('%s / %s: %s', (before, later, same) => expect(repeats(before, later)).toBe(same))
})
