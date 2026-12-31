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
    moved: async () => false,
    join: (id: string, side: { agent: string; message: number }, spoken: string) => { const d = made.find((one) => one.id === id)!; return Object.assign(d, { also: [...(d.also ?? []), side], spoken }) },
  } as unknown as Decisions
  return { reader: clock(kept, NOW).reader, decisions, now: () => NOW, made }
}
const seen = (at: Desk, name: string, looks: Answer[]): Seen => ({ agent: at.reader.agent(name)!, name, message: 1, answers: looks })

describe('the words for a decision', () => {
  it('has its yes and no in the language of what stands behind them, and of two that say the same the fact without the agent\'s "I"', () => {
    expect(answers(['Yes, sơn lại', 'No, giữ nguyên'], 'The sign is hard to read. Repaint it?')).toEqual(['Có, sơn lại', 'Không, giữ nguyên'])
    expect(answers(['Yes, call Hương', 'No, wait'], 'The lease is ready. Call now?')).toEqual(['Yes, call Hương', 'No, wait'])
    const facts = (its: string[]) => wordings({ name: 'shop', answers: [{ ...yes, facts: its }] })[0]!.facts
    expect(facts(['Who looks for the old list? I asked Docs already.', 'Is it tested? Yes.', 'Who looks for the old list? Docs is asked already.'])).toEqual(['Who looks for the old list? Docs is asked already.', 'Is it tested? Yes.'])
    expect(facts(['When is it needed? I need it before three.', 'Is it tested? Yes.'])).toEqual(['When is it needed? I need it before three.', 'Is it tested? Yes.'])
    const order = ['When does the joiner need it? I need it before 14:45, I order then.', 'When does the joiner need it? Before the order.']
    expect(facts(order)).toEqual(order)
    expect(answers(['Yes, keep bánh mì', 'No, use phở bò'], 'Change the lunch?')).toEqual(['Yes, keep bánh mì', 'No, use phở bò'])
    expect(answers(['Yes, gửi', 'No, đợi'], 'Send it?')).toEqual(['Có, gửi', 'Không, đợi'])
  })
  it('one that stands on the screen is picked by its words there, whatever language it is asked in', () => {
    const screen = ['Yes', 'Yes, and don\'t ask again for git push', 'No, and tell Claude what to do differently']
    const look = { ...yes, topic: 'Đẩy bản mới', question: 'Đẩy bản mới lên nhé?', spoken: 'Bản mới xong rồi. Đẩy lên nhé?', options: screen, pick: 2, yes: 0, no: 2 }
    expect(wordings({ name: 'shop', answers: [look, { ...look }, { ...look, options: ['Có', 'Có, đừng hỏi lại', 'Không, làm cách khác'] }], screen })[0]).toMatchObject({ options: screen, pick: 2, yes: 0, no: 2 })
  })
  it('an "I" in the sentence before does not keep a way from being said', () => {
    const look = { ...yes, topic: 'The table', question: 'Should it be round, or square?', spoken: 'I have the wood. Make it round?', options: ['Round', 'Square'], yes: 0, no: 1 }
    expect(wordings({ name: 'table', answers: [look] })[0]!.spoken).toBe('I have the wood. Should it be round, or square?')
  })
  it('of looks that are alike it is one in one language', () => {
    const vi = { ...yes, topic: 'Bảng hiệu', question: 'Sơn lại bảng hiệu nhé?', spoken: 'Bảng hiệu bạc màu rồi. Sơn lại nhé?', options: ['Có, sơn lại', 'Không, giữ nguyên'] }
    expect(wordings({ name: 'sign', answers: [{ ...vi, options: ['Yes, repaint it', 'No, keep it'] }, vi] })[0]!.options).toEqual(vi.options)
  })
  it('are those of the look that can be said aloud and that the others are most like', () => {
    const other = { ...yes, question: 'Delete the old one?', options: ['Yes', 'No'], spoken: 'Delete the old checkout?' }
    const long = { ...yes, spoken: `${'The checkout is ready and it works well for everyone who tried it. '.repeat(3)}Live tonight, or after the sale?` }
    const [first, ...rest] = wordings({ name: 'shop', answers: [other, long, { ...yes, bring: false }, yes] })
    expect(first!.spoken).toBe(yes.spoken)
    expect(rest.map((w) => w.spoken)).toContain('Delete the old checkout?')
    for (const w of [first!, ...rest]) expect(unspeakable(w.spoken)).toBeUndefined()
  })

  // Of three ways that the agent named two were left, or a fourth came that it had not named (2026-12-31).
  const tent = (options: string[]): Answer => ({ ...yes, question: 'Where does the tent go?', options, spoken: 'The field is planned but for the tent. Where should it go?' })
  it.each([
    ['in a list', 'The field is drawn.\n\n1. On the hill\n2. By the lake\n3. Next to the car park\n\nWhich one shall I draw in?'],
    ['in its question', 'The field is drawn. Does the tent go on the hill, by the lake, or next to the car park?'],
    ['in dashes, behind what is done', '- Read the map\n- Drew the paths\n\nThe tent has three places:\n- on the hill\n- by the lake\n- next to the car park\n\nWhich one?'],
  ])('are those of the look that has all the ways the agent names %s, and no other', (_, wrote) => {
    const three = tent(['On the hill', 'By the lake', 'Next to the car park'])
    for (const less of [['On the hill', 'By the lake'], ['On the hill', 'By the lake', 'Next to the car park', 'In the barn']]) {
      expect(wordings({ name: 'field', answers: [tent(less), tent(less), three], wrote })[0]!.options).toEqual(three.options)
    }
  })
  it.each([
    ['- Fixed the login page\n- Drew the paths\n- Counted the guests\n\nShall I put the tent on the hill, or by the lake?', ['On the hill', 'By the lake'], ['On the hill', 'By the lake', 'After the guests']],
    ['The plan is drawn but for the tent, shall I put it on the hill or by the lake?', ['On the hill', 'By the lake'], ['On the hill', 'By the lake', 'Draw a new plan']],
    ['The tent is in the way. I can:\n- archive it\n- delete it\n- delete it with its pictures\nWhich one?', ['Archive it', 'Delete it', 'Delete it with its pictures'], ['Archive it', 'Delete it with its pictures']],
  ])('and what stands beside the ways is none of them: %s', (wrote, right, other) => {
    expect(wordings({ name: 'field', answers: [tent(other), tent(right)], wrote })[0]!.options).toEqual(right)
  })
  it('are as they were where the agent\'s list is no list of ways', () => {
    const looks = [['On the hill', 'By the lake'], ['On the hill', 'By the lake', 'In the barn']].map(tent), of = (wrote?: string) => wordings({ name: 'field', answers: looks, wrote })[0]!.options
    expect(of('- Read the map\n- Drew the paths\n- Counted the guests\n\nThe tent has no place yet. Where should it go?')).toEqual(of())
  })

  it('are never missing: a choice nobody could put well is still brought', () => {
    const bad = { ...yes, spoken: 'Merge feat/checkout_v2', question: 'Merge `feat/checkout_v2`?', options: ['Merge'], pick: 4, pick_why: '', facts: [] }
    expect(wordings({ name: 'shop', answers: [bad] })).toMatchObject([{ spoken: 'shop waits for a decision only you can make. Do you want to hear it?', options: ['Yes', 'No'], pick: -1, why: '', because: 'It\'s your call, and the work depends on it.' }])
    expect(wordings({ name: 'fix/shop_v2', answers: [bad] })[0]!.spoken).toBe('One of your agents waits for a decision only you can make. Do you want to hear it?')
  })

  it('have no advice where no look picked one of the ways, and it opens without', async () => {
    const none = { ...yes, pick: -1, pick_why: '' }
    expect(wordings({ name: 'shop', answers: [none] })[0]).toMatchObject({ options: yes.options, pick: -1, why: '' })
    // One that picked and has no reason that can be said still picked.
    expect(wordings({ name: 'shop', answers: [{ ...yes, pick_why: '' }] })[0]).toMatchObject({ pick: yes.pick, why: 'It looks like the better way to me.' })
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
    // "Yes," stood before Vietnamese (2026-12-31).
    expect(answers(['Yes, mở tối nay', 'No, đợi đến thứ Hai'], 'Trang giá xong rồi. Mở tối nay nhé?')).toEqual(['Có, mở tối nay', 'Không, đợi đến thứ Hai'])
    expect(answers(['Có, tối nay', 'Không, sau đợt giảm giá'], 'Mở tối nay hay đợi hết giảm giá?')).toEqual(['Tối nay', 'Sau đợt giảm giá'])
    expect(answers(['Yes', 'Yes'], 'Mở tối nay nhé?')).toEqual(['Có', 'Không'])
    expect(answers(['Yes, send it tonight', 'No, wait'], 'The invoice for Hương is ready. Send it tonight?')).toEqual(['Yes, send it tonight', 'No, wait'])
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

  const both = 'Dollars or euros for the demo?'
  const money = { ...yes, topic: 'Demo currency', question: both, options: ['Dollars', 'Euros'], spoken: 'The demo needs a currency. Dollars, or euros?', facts: [] }
  it('stands beside one that only looks alike, and is one with it when the check says so: both are named', async () => {
    const at = desk({ shop: `The demo needs a currency. ${both}`, site: `The demo needs a currency. ${both}` })
    const { decision: d } = await bring(seen(at, 'shop', [money, money]), at)
    expect(await bring(seen(at, 'site', [money, money]), at)).toMatchObject({ decision: { id: 'd2', agent: 'site' }, code: ['It looks like d1, but it is not known to be the same choice, so both stand.', expect.any(String)] })
    at.made.pop()
    // The same decision, so nothing is told to the person twice.
    expect(await join(seen(at, 'site', [money, money]), d!, at)).toMatchObject({
      decision: { id: 'd1', agent: 'shop', also: [{ agent: 'site', message: 1 }], spoken: `shop and site ask the same. ${money.spoken}` },
      code: ['The check says it is the same choice as d1, and both write the very same: the person is asked once, by both names, and site gets that answer too.'],
    })
    expect(at.made).toHaveLength(1)
  })

  it.each([
    ['what deletes', 'Delete the old drafts?', ['Yes, delete them', 'No, keep them'], 'delete' as const],
    ['what pays', 'Pay for the bigger plan?', ['Yes, pay for it', 'No, stay on this one'], 'spend' as const],
    ['what goes live', 'Publish the guide tonight?', ['Yes, publish it', 'No, not yet'], 'ship' as const],
  ])('is never asked for two at once: %s', async (_, question, options, kind) => {
    const at = desk({ shop: question, site: question }), it_ = { ...yes, topic: 'Old work', question, options, kind, spoken: question, facts: [] }
    const { decision: d } = await bring(seen(at, 'shop', [it_]), at)
    expect(await join(seen(at, 'site', [it_]), d!, at)).toEqual({ code: ['The check says it is the same choice as d1, but it cannot be taken back, so it stands by itself.'] })
    expect(d).not.toHaveProperty('also')
  })

  it('nor where a message says that it is, where nobody could word it, or where one of them has moved on since', async () => {
    const gone = `The demo needs a currency. Then I delete the old page. ${both}`, all = `The demo needs a currency. ${both}`, at = desk({ shop: gone, site: gone })
    const { decision: d } = await bring(seen(at, 'shop', [money]), at)
    expect((await join(seen(at, 'site', [money]), d!, at)).code).toEqual([expect.stringContaining('it cannot be taken back')])
    const other = desk({ shop: all, site: all })
    const { decision: is } = await bring(seen(other, 'shop', [money]), other)
    expect((await join(seen(other, 'site', [money]), { ...is!, spoken: 'shop waits for a decision only you can make. Do you want to hear it?' }, other)).code).toEqual([expect.stringContaining('nobody could put it in words')])
    expect((await join(seen(other, 'site', [money]), { ...is!, kind: 'spend' }, other)).code).toEqual([expect.stringContaining('it cannot be taken back')])
    // The kind that one look gives it is enough.
    expect((await join(seen(other, 'site', [{ ...money, kind: 'spend' }]), is!, other)).code).toEqual([expect.stringContaining('it cannot be taken back')])
    for (const which of ['shop', 'site']) expect((await join(seen(other, 'site', [money]), is!, { ...other, decisions: { ...other.decisions, moved: async (_: Decision, side: { agent: string }) => side.agent === which } })).code).toEqual([expect.stringContaining('one of them has moved on')])
    expect(is).not.toHaveProperty('also')
  })

  // "Would you like me to put the menu there?" is of the left here and of the right there. Found by the review.
  it('nor where what was said to one of them, or by it, before it asked is not the very same', async () => {
    const all = `The demo needs a currency. ${both}`
    const said = (n: number, from: 'agent' | 'person' | 'harness', text: string) => ({ n, at: new Date(NOW + n).toISOString(), from, text })
    const two = (one: ReturnType<typeof said>[], other: ReturnType<typeof said>[]) => {
      const agents = desk({ shop: all, site: all }), messages = new Map([['shop', one], ['site', other]])
      return { ...agents, reader: { ...agents.reader, read: async (id: string, { before = Infinity, after = 0, limit = 50 } = {}) => messages.get(id)!.filter((m) => m.n < before && m.n > after).slice(-limit) } }
    }
    const it_ = async (at: ReturnType<typeof two>) => {
      const n = 4, d = at.decisions.add({ ...money, agent: 'shop', message: n, why: 'x', facts: [] } as unknown as NewDecision)
      return (await join({ ...seen(at as never, 'site', [money]), message: n }, d, at as never)).decision !== undefined
    }
    const told = [said(1, 'person', 'Get the demo ready'), said(2, 'harness', 'A limit was reached'), said(3, 'agent', 'It has two pages.'), said(4, 'agent', all)]
    expect(await it_(two(told, told))).toBe(true)
    expect(await it_(two(told, told.map((m) => (m.n === 3 ? { ...m, text: 'It has one page.' } : m))))).toBe(false)
    expect(await it_(two(told, told.map((m) => (m.n === 1 ? { ...m, text: 'Get the shop ready' } : m))))).toBe(false)
    // Notes of its app are none of what was said.
    expect(await it_(two(told, told.map((m) => (m.n === 2 ? { ...m, text: 'Resumed' } : m))))).toBe(true)
    // Nor where what differs is not in the words that are kept: the middle of a long one, and what a picture shows.
    for (const n of [1, 3, 4]) expect([n, await it_(two(told, told.map((m) => (m.n === n ? { ...m, cut: true as const } : m))))]).toEqual([n, false])
    for (const what of ['[Image #1]', '[a picture]', '[Pasted text #2 +40 lines]']) {
      const shown = told.map((m) => (m.n === 1 ? { ...m, text: `Get the demo ready, like this ${what}` } : m))
      expect([what, await it_(two(shown, shown))]).toEqual([what, false])
    }
    // "OK." and "Go on." say nothing by themselves: what "there" is of was said before them.
    for (const last of ['OK.', 'Go on.', 'Yes.', 'continue', 'Good, do that.']) {
      const [here, there] = ['The menu goes left.', 'The menu goes right.'].map((text) => [said(1, 'person', text), said(2, 'agent', 'Noted.'), said(3, 'person', last), said(4, 'agent', all)])
      expect([last, await it_(two(here!, there!)), await it_(two(here!, here!))]).toEqual([last, false, true])
    }
    // Nor where the last word of the person's is not to be found.
    expect(await it_(two(told.slice(2), told.slice(2)))).toBe(false)
  })

  it('is not one with a choice of the same ways in another matter, whatever the check says', async () => {
    const at = desk({ shop: `The demo needs a currency. ${both}`, site: 'Dollars or euros for the price page?' })
    const { decision: d } = await bring(seen(at, 'shop', [money]), at)
    const page = { ...money, question: 'Dollars or euros for the price page?', spoken: 'The price page is done. Dollars, or euros?' }
    expect(await join(seen(at, 'site', [page]), d!, at)).toEqual({ code: ['The check says it is the same choice as d1, but they do not write the very same, or what it is of stands elsewhere, so it stands by itself.'] })
    expect(d).not.toHaveProperty('also')
  })

  it('is one of three where a third writes the very same, and all three are named', async () => {
    const all = `The demo needs a currency. ${both}`, at = desk({ shop: all, site: all, docs: all })
    const { decision: d } = await bring(seen(at, 'shop', [money]), at)
    for (const name of ['site', 'docs']) expect((await join(seen(at, name, [money]), Object.assign(d!, { alone: money.spoken }), at)).decision).toBeDefined()
    expect(d!.spoken).toBe(`shop, site and docs ask the same. ${money.spoken}`)
  })

  it('is not put together with a choice that has nothing in common, whatever Think says', async () => {
    const at = desk({ shop: both, repo: 'Which name for the repository, atlas or compass?' })
    const { decision: d } = await bring(seen(at, 'shop', [money]), at)
    const name = { ...yes, question: 'Which name for the repository?', options: ['Atlas', 'Compass'], spoken: 'The new repository needs a name. Atlas, or Compass?' }
    expect(await join(seen(at, 'repo', [name]), d!, at)).toEqual({ code: ['The check says it is the same choice as d1, but they do not write the very same, or what it is of stands elsewhere, so it stands by itself.'] })
    expect(at.made).toHaveLength(1)
  })

  it('is not put together with the other side of a conflict: what one agent asks is not what the other does', async () => {
    const at = desk({ clean: 'Removed `/v1/profile` again. Restore it or keep it removed?', phone: 'The old app calls `/v1/profile`; it was deleted twice.' })
    const { decision: d } = await bring(seen(at, 'clean', [{ ...yes, question: 'Restore it?', options: ['Restore it', 'Keep it removed'], spoken: 'An old address was removed. Restore it, or keep it removed?', facts: [] }]), at)
    const other = { ...yes, question: 'Stop the other agent?', options: ['Yes, stop it', 'No'], spoken: 'Old phones are logged out again. Stop the other agent?', facts: [] }
    expect((await join(seen(at, 'phone', [other]), d!, at)).decision).toBeUndefined()
    expect(d).not.toHaveProperty('also')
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

describe('a choice between two things that is put as one of them', () => {
  const asks = (spoken: string, question: string, options: string[], more: Partial<Answer> = {}): Answer => ({ asks: question, if_silent: '', need: 'choice', forbidden_by: '', bring: true, why: '', question, options, pick: 0, pick_why: '', kind: 'other', spoken, facts: [], topic: '', tone: 'curious', due: '', ...more } as Answer)
  const put = (a: Answer, screen?: string[]) => wordings({ name: 'Page', answers: [a], screen })[0]!
  it.each([
    ['Ô mật khẩu bo góc nhé?', 'Ô mật khẩu nên bo góc hay để vuông?', ['Bo góc', 'Vuông'], 'Ô mật khẩu nên bo góc hay để vuông?'],
    ['Đang làm các trang. Bo góc cho ô mật khẩu nhé?', 'Bo góc hay để vuông cho ô mật khẩu?', ['Bo góc', 'Vuông'], 'Đang làm các trang. Bo góc hay để vuông cho ô mật khẩu?'],
    ['The arrows are next. Draw them straight?', 'Straight or curved arrows?', ['Straight arrows', 'Curved arrows'], 'The arrows are next. Straight or curved arrows?'],
    ['Use blue for the sign?', 'Blue, white or green for the sign?', ['Blue', 'White', 'Green'], 'Blue, white or green for the sign?'],
  ])('"%s", of "%s": all of them are said, and no yes stands for one', (spoken, question, options, all) => {
    const its = put(asks(spoken, question, options, { yes: 0, no: 1 }))
    expect([its.spoken, its.options, its.yes, its.no]).toEqual([all, options, undefined, undefined])
  })
  // "Go lemon? I'd say ginger cookies" asked for the one and spoke for the other (2026-12-31).
  it.each<[string, string, string[], string, string]>([
    ['Harvest pies: plum costs less, pear keeps longer. Go plum?', 'Which pies for the harvest?', ['Yes, plum pies, which cost less', 'No, pear pies, which keep longer'], 'Harvest pies', 'Harvest pies: plum costs less, pear keeps longer. Plum pies, or pear pies?'],
    ['Harvest pies: plum costs less, pear keeps longer. Go plum?', 'Go with plum?', ['Plum pies', 'Pear pies'], 'Harvest pies', 'Harvest pies: plum costs less, pear keeps longer. Plum pies, or pear pies?'],
    ['Spring fair flyer: use the tall drawing?', 'Use the tall drawing?', ['The tall drawing of one red tulip', 'The broad photo of six garden beds'], 'Spring fair flyer', 'Spring fair flyer: The tall drawing, or the broad photo?'],
    ['Bánh cho hội làng: mận rẻ hơn, lê để được lâu. Làm mận nhé?', 'Làm bánh mận nhé?', ['Có, bánh mận', 'Không, bánh lê'], 'Bánh hội làng', 'Bánh cho hội làng: mận rẻ hơn, lê để được lâu. Bánh mận, hay bánh lê?'],
    ['The tent plan is drawn. Put the tent on the hill?', 'Put the tent on the hill?', ['Yes, on the hill', 'No, by the lake'], 'Tent', 'The tent plan is drawn. On the hill, or by the lake?'],
    ['The tent plan is drawn. Put the tent on the hill?', 'Put the tent on the hill?', ['Put it on the hill', 'Put it by the lake'], 'Tent', 'The tent plan is drawn. Put it on the hill, or put it by the lake?'],
    ['The badge is drawn. Put the badge on the left?', 'Put the badge on the left?', ['Yes, on the left', 'No, on the right'], 'Badge', 'The badge is drawn. On the left, or on the right?'],
  ])('"%s", of "%s" %j: the look named one, and code names both', (spoken, question, options, topic, all) => {
    const its = put(asks(spoken, question, options, { topic, yes: 0, no: 1 }))
    expect([its.spoken, its.yes, its.no]).toEqual([all, undefined, undefined])
    expect(its.options.some((one) => /^(?:yes|no|có|không)\b/i.test(one))).toBe(false)
  })
  it.each([
    ['The price page is ready. Put it up tonight?', ['Yes, put it up tonight', 'No, on Monday']],
    ['The machine is nearly full. Clear the old recordings?', ['Yes, clear them', 'No, keep them']],
    ['The lens test needs two samples. Buy both?', ['Yes, buy both', 'No, just the first']],
    ['The song is loud. Turn it down?', ['Turn it down', 'Leave it']],
    ['The orders are in. Print the labels?', ['Print the labels', 'Not today']],
    ['Loa hơi to. Vặn nhỏ nhé?', ['Có, vặn nhỏ', 'Không, để vậy']],
    ['The price page is done. Put it up tonight?', ['Yes, put it up tonight', 'No, after the sale']], ['The price page is done. Put it up tonight?', ['Put it up tonight', 'Put it up when the photos are in']],
    ['The price page is done. Put it up tonight?', ['Yes, put it up tonight', 'No, in January']], ['The menu has a typo. Fix it?', ['Yes, fix it', 'No, live with it']], ['The plan ends today. Renew it?', ['Renew it', 'Let it run out']],
    ['The kitchen page is done. Start the garden page?', ['Yes, start the garden page', 'No, we are done']], ['Nobody reads the label. Remove the label?', ['Yes, remove the label', 'No, the label stays']],
    ['The new page is ready. Publish it now?', ['Publish it now', 'Test it on a phone first']], ['The old orders fill the shop. Wipe the old orders and the backup?', ['Yes, wipe the old orders', 'No, archive them']],
    ['The letter is done. Send the letter to every customer?', ['Send the letter', 'Send the card']], ['Ảnh cũ đầy máy. Xóa ảnh cũ nhé?', ['Có, xóa ảnh cũ', 'Không, cứ giữ']], ['Trang mới xong rồi. Đăng tối nay nhé?', ['Có, đăng tối nay', 'Không, đợt sale xong đã']],
    ['Mia made an offer for the old van. Accept the offer?', ['Yes, accept', 'No, decline']], ['Trang bếp xong. Tiếp tục trang vườn nhé?', ['Tiếp tục', 'Tạm dừng']], ['The shop is painted. Open the shop this weekend?', ['Yes, this weekend', 'No, another day']],
    ['The shop is painted. Open the shop this Friday?', ['Yes, this Friday', 'No, the week after']], ['The new logo is drawn. Use the new logo?', ['The new logo', 'The current logo']],
  ])('"%s" %j: a no leaves it as it is, so one is enough', (spoken, options) => { expect(put(asks(spoken, spoken, options, { yes: 0, no: 1 }))).toMatchObject({ spoken, yes: 0, no: 1 }) })
  it('two of a kind to do are both named, and one that its agent did not write of is not', () => {
    const its = asks('The flyer is next. Use the tall drawing?', 'Use the tall drawing?', ['Use the tall drawing', 'Use the broad photo'], { topic: 'Flyer' }), of = (wrote: string) => wordings({ name: 'Page', answers: [its], wrote })[0]!.spoken
    expect(of('I have a tall drawing and a broad photo for the flyer.')).toBe('The flyer is next. Use the tall drawing, or use the broad photo?')
    expect(of('The flyer is next. Shall I use the tall drawing?')).toBe('The flyer is next. Use the tall drawing?')
  })
  it('where its question cannot be said aloud, the ways are said by themselves', () => {
    expect(put(asks('Round the corners?', 'Round or square corners in src/field.ts?', ['Round', 'Square'], { topic: 'Password field' })).spoken).toBe('Password field: Round, or square?')
  })
  it.each([
    ['Ô mật khẩu bo góc nhé?', 'Ô mật khẩu nên bo góc hay để vuông?', ['Có, bo góc', 'Không, để vuông']],
    ['Delete them all?', 'Delete all the old photos?', ['Delete them all', 'Keep them']],
    ['Chạy kiểm thử tối nay nhé?', 'Chạy kiểm thử tối nay nhé?', ['Chạy kiểm thử tối nay', 'Để mai']],
    ['Publish the page?', 'Publish the page, or not?', ['Publish the page', 'Leave it']],
    ['Chart arrows: straight or curved?', 'Straight or curved?', ['Straight', 'Curved']],
    ['Tuesday and Thursday are free. Which day?', 'Tuesday or Thursday?', ['Tuesday', 'Thursday']],
    ['Rename the list?', 'Rename the file or folder list?', ['Rename the list', 'Keep the list']],
    ['Dời nút lên nhé?', 'Có nên dời nút hay bị che lên không?', ['Dời nút lên', 'Giữ nút lại']],
    ['Giữ câu đầu nhé?', 'Câu đầu rất hay, giữ nó nhé?', ['Giữ câu đầu', 'Bỏ câu đầu']],
    ['Send the letter today?', 'Send the letter today, before Mia or Omar leaves?', ['Send the letter today', 'Send the letter tomorrow']],
    ['Make the corners round?', 'Round or square corners?', ['Round corners', 'Square corners', 'Cut corners']],
    ['Archive the old orders?', 'Archive the old or broken orders, and keep the rest?', ['Archive them', 'Keep them']],
    ['Keep the header?', 'Keep the header while I move the menu or the footer?', ['Keep the header', 'Move the header']],
    ['Tắt thông báo nhé?', 'Có nên tắt thông báo hay bị bật lại không?', ['Tắt thông báo', 'Bật thông báo']],
    ['Pay the plumber 400 euros now?', 'Pay now or wait until Friday?', ['Pay now', 'Wait until Friday']],
    ['Put up the photos with the children in them?', 'Put up or drop the photos?', ['Put them up', 'Drop them']],
    ['Trang chủ tải chậm. Dùng Redis nhé?', 'Should we use Redis or Postgres for the cache?', ['Redis', 'Postgres']],
    ['The old photos fill the disk. Delete them for good?', 'Delete or archive the old photos?', ['Delete them', 'Archive them']],
  ])('"%s", of "%s", %j: stays word for word', (spoken, question, options) => { expect(put(asks(spoken, question, options))).toMatchObject({ spoken, options }) })
  it('keeps what it is about, and says nothing twice', () => {
    const field = { topic: 'Password field' }
    expect(put(asks('Password field: make it round?', 'Round or square?', ['Round', 'Square'], field)).spoken).toBe('Password field: Round or square?')
    expect(put(asks('The password field is next. Make it round?', 'The password field is next. Round or square?', ['Round', 'Square'], field)).spoken).toBe('The password field is next. Round or square?')
  })
  it('its own words stay behind the new ones, for where those say what nobody wrote', () => {
    const all = wordings({ name: 'Page', answers: [asks('The field is next. Make it round?', 'Round, 12 pixels, or square?', ['Round', 'Square'])] }).map((one) => one.spoken)
    expect(all.slice(0, 2)).toEqual(['The field is next. Round, 12 pixels, or square?', 'The field is next. Make it round?'])
  })
  describe('where the look lost it in its own question too, by what the agent wrote', () => {
    const lost = (wrote: string, spoken: string, options: string[], more: Partial<Answer> = {}) => wordings({ name: 'Page', answers: [asks(spoken, spoken, options, more)], wrote })[0]!.spoken
    it.each([
      ['Trang đăng nhập gần xong. Ô mật khẩu nên bo góc hay để vuông?\n1. Bo góc\n2. Để vuông', 'Bo góc cho ô mật khẩu nhé?', ['Bo góc', 'Để vuông'], 'Ô mật khẩu', 'Ô mật khẩu: Bo góc, hay để vuông?'],
      ['I am at the chart. Should I draw the arrows straight or curved? Both are quick.', 'Draw the arrows straight?', ['Straight', 'Curved'], 'Chart arrows', 'Chart arrows: Straight, or curved?'],
      ['Should I use Redis or Postgres?', 'Dùng Redis nhé?', ['Redis', 'Postgres'], 'Bộ nhớ đệm', 'Bộ nhớ đệm: Redis, hay Postgres?'],
      ['Straight or curved, I draw both. Make the arrows straight?', 'Make the arrows straight?', ['Straight', 'Curved'], 'Chart arrows', 'Chart arrows: Straight, or curved?'],
    ])('%j: "%s"', (wrote, spoken, options, topic, all) => { expect(lost(wrote, spoken, options, { topic })).toBe(all) })
    it.each([
      ['Delete them all? They are old or broken.', 'Delete them all?', ['Delete them all', 'Keep them'], 'Old photos'],
      ['Should I archive the old or broken orders, and keep the rest?', 'Archive the old orders?', ['Archive them', 'Keep them'], 'Old orders'],
      ['Is it live or not? Shall I run the tests tonight?', 'Run the tests tonight?', ['Run them tonight', 'Wait until morning'], 'Test run'],
      ['If it fails, should I retry or stop? For now: shall I retry it?', 'Retry it now?', ['Retry it', 'Stop it'], 'Test run'],
      ['Hôm qua em hỏi: bo góc hay để vuông? Anh chọn bo góc. Bo góc luôn các ô còn lại nhé?', 'Bo góc luôn các ô còn lại nhé?', ['Bo góc hết', 'Để vuông'], 'Các ô'],
      ['The draft is done. Should I send it to Mia or keep it?', 'Send the draft contract to Mia tonight?', ['Send it', 'Keep it'], 'Contract'],
    ])('%j: "%s" stays', (wrote, spoken, options, topic) => { expect(lost(wrote, spoken, options, { topic })).toBe(spoken) })
    it('stays where nothing would say what it is about', () => { expect(lost('Should I make it round or square?', 'Make it round?', ['Round', 'Square'])).toBe('Make it round?') })
    it('is read from its message as it is brought', async () => {
      const at = desk({ shop: 'The page is next. Should the field be round or square?' }), one = asks('Make the field round?', 'Make the field round?', ['Round', 'Square'], { topic: 'The field', yes: 0, no: 1 })
      const { decision } = await bring(seen(at, 'shop', [one]), at)
      expect([decision!.spoken, decision!.yes, decision!.no]).toEqual(['The field: Round, or square?', undefined, undefined])
    })
  })
  it('two ways that its screen does not have are not said', () => {
    expect(put(asks('Make it round?', 'Round or square?', ['Round', 'Square']), ['Accept', 'Reject']).spoken).toBe('Make it round?')
  })
  it('buttons in other words on its screen change nothing in that', () => {
    expect(put(asks('The password field is next. Make it round?', 'Round or square?', ['Round', 'Square']), ['Square it', 'Round it', 'Type something']).spoken).toBe('The password field is next. Round or square?')
  })
  it('where it asks nothing aloud its question is said, once', () => {
    expect(put(asks('I am making the corners round.', 'Round or square corners?', ['Round', 'Square'])).spoken).toBe('Round or square corners?')
  })
  it('beside a yes and a no on its screen it stays a question of yes and no', () => {
    expect(put(asks('Ô mật khẩu bo góc nhé?', 'Bo góc hay để vuông?', ['Bo góc', 'Vuông']), ['Có', 'Không']).spoken).toBe('Ô mật khẩu bo góc nhé?')
  })
  it('a warning stays as it is', () => {
    expect(put(asks('Shop is about to go live at noon. Stop it?', 'Stop it or let it go live?', ['Stop it', 'Let it go live'], { need: 'forbidden' })).spoken).toBe('Shop is about to go live at noon. Stop it?')
  })
})

// Four true reasons became "Cách này nghe hợp lý hơn." and "It's your call", and three true facts went for want of a message that had them (2026-12-31).
describe('a reason and a fact that are true stay', () => {
  const vi: Answer = { ...yes, question: 'Tăng giá vé hay giữ nguyên?', options: ['Tăng giá vé', 'Giữ nguyên'], pick: 1, spoken: 'Bảng giá vé xong rồi. Tăng giá vé, hay giữ nguyên?', why: 'Giá vé là do anh quyết.', pick_why: 'Nghe đúng giá thì khách mới chịu mua.', facts: [] }
  it.each([['en', vi], ['vi', vi], [undefined, vi]] as const)('in the language it is asked in, whatever they are thought to write (%s)', async (tongue, one) => {
    const at = desk({ shop: `${one.spoken}` })
    const { decision: d } = await bring({ ...seen(at, 'shop', [one, one]), tongue }, at)
    expect([d!.why, d!.because]).toEqual(['Nghe đúng giá thì khách mới chịu mua.', 'Giá vé là do anh quyết.'])
  })
  it('the other way round too', async () => {
    const at = desk({ shop: 'The checkout is ready. Live tonight, or after the sale?' }), one = { ...yes, why: 'Only you know when the sale ends.', pick_why: 'The sale matters more.', facts: [] }
    const { decision: d } = await bring({ ...seen(at, 'shop', [one, one]), tongue: 'vi' }, at)
    expect([d!.why, d!.because]).toEqual(['The sale matters more.', 'Only you know when the sale ends.'])
  })

  const later = (facts: string[], upTo?: number) => {
    const texts = ['The checkout is ready. Live tonight, or after the sale?', 'The printer needs 40 minutes to warm up.', 'The van leaves at noon with 12 boxes.']
    const messages = texts.map((text, i) => ({ n: i + 1, at: new Date(NOW + i * 1_000).toISOString(), from: 'agent' as const, text }))
    const of = desk({ shop: texts[0]! }), { reader } = clock({ machines: [], messages: new Map([['shop', messages]]), agents: [{ ...of.reader.agent('shop')! }] }, NOW + 60_000), at = { ...of, reader }
    return bring({ ...seen(at, 'shop', [{ ...yes, facts }, { ...yes, facts: [] }]), ...(upTo && { upTo: messages[upTo - 1]! }) }, at)
  }
  it('where a newer message says it, which the looks were shown', async () => {
    const fact = 'How long does the printer take? 40 minutes to warm up.'
    expect((await later([fact], 2)).decision!.facts).toEqual([fact])
  })
  it('and not where the looks were not shown it, or none says it', async () => {
    const { decision, code } = await later(['When does the van leave? At noon with 12 boxes.', 'How far is it? 30 miles.'], 2)
    expect([decision!.facts, code.filter((one) => one.startsWith('Left out')).length]).toEqual([[], 2])
  })
  it('one for which there was no room is not called untrue', async () => {
    const parts = ['walls', 'floor', 'roof', 'door', 'garden', 'kitchen', 'cellar', 'attic', 'garage'], at = desk({ shop: `The checkout is ready. ${parts.map((one, i) => `The ${one} costs ${i + 20} dollars.`).join(' ')} Live tonight, or after the sale?` })
    const facts = parts.map((one, i) => `What does the ${one} cost? The ${one} costs ${i + 20} dollars.`)
    const { decision, code } = await bring(seen(at, 'shop', [{ ...yes, facts }, { ...yes, facts: [] }]), at)
    expect([decision!.facts.length, code.filter((one) => one.startsWith('Left out'))]).toEqual([8, [`Left out, as 8 are kept at most: "${facts[8]}"`]])
  })
})
