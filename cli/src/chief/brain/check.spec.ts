import { describe, expect, it } from 'vitest'
import { sawOf } from '../shared/saw.js'
import type { ChiefAgent, ChiefMessage, Decision, Reader } from '../types.js'
import { alike, checkClose, checkOpen, factHolds, unspeakable, type OpenInput, yesAndNo } from './check.js'
import { namesTwoWays } from './sound.js'

const now = Date.parse('2026-12-29T14:30:00Z')
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString()

type Said = [ChiefMessage['from'], string, number?]
function agent(name: string, said: Said[], more: Partial<ChiefAgent> = {}): { agent: ChiefAgent; messages: ChiefMessage[] } {
  const messages = said.map(([from, text, minutes], i): ChiefMessage => ({ n: i + 1, at: ago(minutes ?? said.length - i), from, text }))
  const last = (...of: string[]) => messages.findLast((m) => of.includes(m.from))?.n ?? 0
  return {
    messages,
    agent: {
      id: `${name}-0000-id`, machine: 'm1', machineName: 'Mac', name, engine: 'Claude Code', folder: '/work/shop', state: 'idle',
      last: messages.length, answered: last('person', 'other'), person: last('person'), personAt: '', at: messages.at(-1)?.at ?? ago(0), ...more,
    },
  }
}
function world(agents: Array<ReturnType<typeof agent>>, decisions: Decision[] = []) {
  const read: Reader['read'] = async (id, { before = Infinity, after = 0, limit = 50 } = {}) =>
    (agents.find((a) => a.agent.id === id)?.messages ?? []).filter((m) => m.n < before && m.n > after).slice(-limit)
  const reader = { agents: () => agents.map((a) => a.agent), agent: (id: string) => agents.find((a) => a.agent.id === id)?.agent, read } as unknown as Reader
  return { reader, decisions, now }
}

const shop = () => agent('shop', [
  ['person', 'Build the new checkout. Tell me before it goes live.'],
  ['agent', 'I run the tests.'],
  ['agent', 'The checkout is ready: 212 tests pass. The weekend sale starts Friday. Put it live tonight or after the sale?'],
])
const input = (more: Partial<OpenInput> = {}): OpenInput => ({
  agent: 'shop', message: 3, kind: 'ship', question: 'Put the new checkout live tonight or after the sale?', options: ['Tonight', 'After the sale'],
  facts: ['212 tests pass', 'The weekend sale starts Friday'], spoken: 'The new checkout is ready and the sale starts Friday. Put it live tonight, or after the sale?',
  pick: 1, why: 'A fault during the sale costs more than a week of waiting.', ...more,
})
const decision = (more: Partial<Decision> = {}): Decision => ({
  id: 'd1', t: ago(1), kind: 'ship', agent: 'shop-0000-id', machine: 'm1', message: 3, question: input().question, options: input().options,
  facts: [], spoken: input().spoken, pick: 1, why: 'x', by: 'model', ...more,
})
const why = async (done: Promise<{ ok: boolean; why?: string }>) => { const d = await done; expect(d.ok).toBe(false); return d.why }

describe('opening a decision', () => {
  it('keeps one that holds, with the message it is about as any other computer finds it', async () => {
    const is = shop(), [message] = (await world([is]).reader.read('shop-0000-id', { limit: 1 }))
    expect(await checkOpen(input(), world([is]))).toEqual({ ok: true, replaces: [], decision: { ...input(), agent: 'shop-0000-id', saw: sawOf(message!), topic: 'Checkout', tone: 'cheerful', because: 'It\'s your call, and the work depends on it.' } })
  })

  it('needs a message that is there, is the agent\'s own, and has had no answer', async () => {
    expect(await why(checkOpen(input({ agent: 'store' }), world([shop()])))).toContain('No agent is called "store"')
    expect(await why(checkOpen(input({ message: 9 }), world([shop()])))).toContain('no message #9')
    expect(await why(checkOpen(input({ message: 1 }), world([shop()])))).toContain('was written to shop')
    const answered = agent('shop', [['agent', 'Live tonight?'], ['person', 'Yes'], ['agent', 'Done.']])
    expect(await why(checkOpen(input({ message: 1 }), world([answered])))).toContain('has had an answer since')
    expect(await why(checkOpen(input(), world([agent('shop', [['person', 'a'], ['agent', 'b'], ['agent', 'c']], { state: 'stopped' })])))).toContain('closed')
  })

  it('keeps what it is called, its own among those that wait, how it is said, and a time today that a message names', async () => {
    const of = async (more: Partial<OpenInput>, decisions: Decision[] = [], text = 'The checkout is ready: 212 tests pass. The weekend sale starts Friday. It has to go live before 23:00 or tomorrow.') => {
      const done = await checkOpen(input({ facts: [], ...more }), world([agent('shop', [['person', 'Build it'], ['agent', 'x'], ['agent', text]])], decisions))
      if (!done.ok) throw new Error(done.why)
      const { topic, tone, due } = done.decision
      return { topic, tone, due }
    }
    expect(await of({ topic: 'the checkout launch.', tone: 'curious', due: 'before 23:00' })).toEqual({ topic: 'Checkout launch', tone: 'curious', due: new Date(new Date(now).setHours(23, 0, 0, 0)).toISOString() })
    expect(await of({ topic: 'Checkout launch', topics: ['Weekend sale'] }, [decision({ id: 'd7', agent: 'other', message: 1, question: 'Which logo?', options: ['Blue', 'Red'], topic: 'Checkout launch' })])).toMatchObject({ topic: 'Weekend sale' })
    // One that is over has given its name back; one that nobody named has the name code gives it.
    expect(await of({ topic: 'Checkout launch' }, [decision({ id: 'd7', agent: 'other', message: 1, question: 'Which logo?', options: ['Blue', 'Red'], topic: 'Checkout launch', how: 'said' })])).toMatchObject({ topic: 'Checkout launch' })
    expect(await of({ topic: 'Logo colour' }, [decision({ id: 'd7', agent: 'other', message: 1, question: 'Which logo colour?', options: ['Blue', 'Red'] })])).toMatchObject({ topic: 'Logo colour, shop' })
    // A time that no message names is none, nor is another day's.
    for (const due of ['before 18:00', 'tomorrow', '', 'soon']) expect([due, (await of({ due })).due]).toEqual([due, undefined])
    // Its day is its day, though a look copied the clock alone: Friday's five o'clock had been today's.
    const far = new Date(now + 3 * 24 * 60 * 60_000).toLocaleDateString('en-US', { weekday: 'long' })
    for (const due of ['before 23:00', `${far} before 23:00`]) expect([due, (await of({ due }, [], `It has to go live ${far} before 23:00.`)).due]).toEqual([due, undefined])
  })
  it.each(['by 12:41 am on January 1', 'by 12:41 am', '12:41 am'])('a time past midnight that a look gave as "%s" is that night\'s', async (due) => {
    const shop = agent('shop', [['person', 'Build it'], ['agent', 'x'], ['agent', 'Oak or pine? I need your answer by 12:41 am on January 1.']]), wrote = new Date(2026, 11, 31, 23, 46)
    for (const one of shop.messages) one.at = wrote.toISOString()
    for (const its of [due, '']) {
      const done = await checkOpen(input({ facts: ['It is needed by 12:41 am on January 1'], due: its, spoken: 'Oak or pine?' }), { ...world([shop]), now: wrote.getTime() + 60_000 })
      expect(done.ok && done.decision.due).toBe(new Date(2027, 0, 1, 0, 41).toISOString())
    }
  })

  it.each([
    ['The subject line is “A walk before 23:00”.', 'before 23:00'],
    ['The two titles are “A Walk” and “Tonight”.', 'tonight'],
    ['Tiêu đề là “Nắng trước 23:00”.', 'trước 23:00'],
    ['The preview says "It ends at 23:00".', '23:00'],
    ['We last checked it at 23:00.', '23:00'],
    ['Đã kiểm tra lúc 23:00.', '23:00'],
  ])('a time mentioned without a deadline in "%s" is no deadline', async (text, due) => {
    const source = agent('shop', [['person', 'Build it'], ['agent', 'x'], ['agent', text]])
    const done = await checkOpen(input({ facts: [], due, spoken: 'Put it live?' }), world([source]))
    expect(done.ok).toBe(true)
    if (done.ok) expect(done.decision.due).toBeUndefined()
  })

  describe('the time its agent named, though no look gave it as one', () => {
    const at = (hour: number, minute: number): string => { const day = new Date(now); day.setHours(hour, minute, 0, 0); return day.toISOString() }
    const of = async (text: string, facts: string[], due = ''): Promise<string | undefined> => {
      const done = await checkOpen(input({ facts, due, spoken: 'Put it live?' }), world([agent('shop', [['person', 'Build it'], ['agent', 'x'], ['agent', text]])]))
      if (!done.ok) throw new Error(done.why)
      expect(done.decision.facts, text).toEqual(facts)
      return done.decision.due
    }
    it.each([
      ['Oak or pine for the shelf? The carpenter needs your answer by 11:48 p.m. today.', 'When is the answer needed? 11:48 p.m. today', 23, 48],
      ['Oak or pine for the shelf? I need your pick before 11:30 pm.', 'When is the pick needed? Before 11:30 pm', 23, 30],
      ['Oak or pine for the shelf? Deadline: 11:48 p.m. today.', 'Deadline: 11:48 p.m. today', 23, 48],
      ['Oak or pine for the shelf? Please choose by 23:15, or I take oak.', 'I take oak at 23:15', 23, 15],
      ['Gỗ sồi hay gỗ thông cho cái kệ? Cần chọn trước 11 giờ 30 tối nay.', 'Khi nào cần? Trước 11 giờ 30 tối nay', 23, 30],
      ['Gỗ sồi hay gỗ thông cho cái kệ? Hạn chót là 23:15 hôm nay.', 'Hạn chót: 23:15 hôm nay', 23, 15],
      ['Choice needed by 11:48 pm: oak or pine for the shelf?', 'Oak or pine for the shelf', 23, 48],
      ['Oak or pine for the shelf? I need your answer by **11:48 PM** today.', 'Oak or pine for the shelf', 23, 48],
      ['Oak or pine for the shelf? Can you get back to me by 11:48pm on that?', 'Oak or pine for the shelf', 23, 48],
      ["Oak or pine for the shelf? If I don't hear from you by 11:48 pm, I'll go with oak.", 'Oak or pine for the shelf', 23, 48],
      ["Oak or pine for the shelf? I'm waiting for your yes, and the shop closes at 11:48 pm.", 'Oak or pine for the shelf', 23, 48],
      ['Gỗ sồi hay gỗ thông cho cái kệ? Anh cho em biết trước 23h15 nhé.', 'Gỗ sồi hay gỗ thông cho cái kệ', 23, 15],
      ['Gỗ sồi hay gỗ thông cho cái kệ? Nếu đến 11 giờ 30 tối anh chưa trả lời thì em lấy gỗ sồi.', 'Gỗ sồi hay gỗ thông cho cái kệ', 23, 30],
      ['Oak or pine for the shelf? I need this by 11:48 p.m. today.', 'Oak or pine for the shelf', 23, 48],
      ['Oak or pine for the shelf? The carpenter needs it by 11:48 p.m.', 'The carpenter needs it by 11:48 p.m.', 23, 48],
      ['Oak or pine for the shelf? The order closes at 11:48 p.m. today.', 'When is it needed? 11:48 p.m. today', 23, 48],
      ['Oak or pine for the shelf? The order closes at 11:48 p.m. today.', 'Deadline: 11:48 p.m. today', 23, 48],
      ['Gỗ sồi hay gỗ thông cho cái kệ? Cần trước 23:15 hôm nay.', 'Khi nào cần? 23:15 hôm nay', 23, 15],
    ])('"%s"', async (text, fact, hour, minute) => { expect(await of(text, [fact])).toBe(at(hour, minute)) })
    // It said what it does by itself, and then only what its default is: the second message alone was looked at, and nobody knew of a deadline (2026-12-31).
    const later = async (first: string, second: string, facts: string[]): Promise<string | undefined> => {
      const done = await checkOpen(input({ facts, spoken: 'Oak or pine?', due: '' }), world([agent('shop', [['person', 'Build it'], ['agent', first], ['agent', second]])]))
      if (!done.ok) throw new Error(done.why)
      expect(done.decision.facts).toEqual(facts)
      return done.decision.due
    }
    it.each([
      ["Pine costs less. I'll take oak at 11:48 pm unless you say otherwise.", 'Oak or pine for the shelf? Oak is the default at 11:48 pm.', 'Oak is the default at 11:48 pm', 23, 48],
      ['I will take oak at 11:48 pm if I hear nothing.', 'Oak or pine for the shelf? At 11:48 pm it is oak.', 'At 11:48 pm it is oak', 23, 48],
      ['Em sẽ lấy gỗ sồi lúc 11 giờ 30 tối trừ khi anh nói khác.', 'Gỗ sồi hay gỗ thông cho cái kệ? 11 giờ 30 tối là gỗ sồi.', '11 giờ 30 tối là gỗ sồi', 23, 30],
    ])('what it does by itself at a time, said in the message before: "%s"', async (first, second, fact, hour, minute) => { expect(await later(first, second, [fact])).toBe(at(hour, minute)) })
    it.each([
      ["I'll take oak at 11:48 pm unless you say otherwise.", 'Bell or horn for the clock? The shop has both.', 'The shop has both'],
      ["I'll take oak at 11:48 pm unless you say otherwise.", 'Bell or horn for the clock? The fair opens at 11:10 pm.', 'The fair opens at 11:10 pm'],
      ['I will paint the shelf at 11:48 pm.', 'Oak or pine for the shelf? The shop shuts at 11:48 pm.', 'The shop shuts at 11:48 pm'],
    ])('and none where this one names another time or none, or it waits for no word: "%s" "%s"', async (first, second, fact) => { expect(await later(first, second, [fact])).toBeUndefined() })
    it('and none of what they have answered since', async () => {
      const done = await checkOpen(input({ facts: ['The shop shuts at 11:48 pm'], spoken: 'Oak or pine?', due: '', message: 4 }), world([agent('shop', [['person', 'Build it'], ['agent', "I'll paint the door red at 11:48 pm unless you say otherwise."], ['person', 'Paint it blue.'], ['agent', 'Oak or pine for the shelf? The shop shuts at 11:48 pm.']])]))
      expect(done.ok && [done.decision.facts.length, done.decision.due]).toEqual([1, undefined])
    })
    it('a time with no half of the day is the next one there is, and one that was over as it was written is none', async () => {
      const wrote = new Date(ago(1)), next = new Date(wrote.getTime() + 20 * 60_000), over = new Date(wrote.getTime() - 60 * 60_000)
      const clock = (day: Date): string => `${day.getHours() % 12 || 12}:${String(day.getMinutes()).padStart(2, '0')}`
      const due = await of(`Oak or pine? Please choose by ${clock(next)}, or I take oak.`, [])
      expect(Math.abs(Date.parse(due!) - next.getTime())).toBeLessThan(60_000)
      expect(await of(`Oak or pine? I need your answer by ${clock(over)} ${over.getHours() < 12 ? 'am' : 'pm'}.`, [])).toBeUndefined()
    })
    it('a long message is read at once', async () => {
      const from = performance.now()
      await of(`Oak or pine? ${'\n'.repeat(40_000)}${'“'.repeat(40_000)}`, [])
      expect(performance.now() - from).toBeLessThan(5_000)
    })
    it('and with the dots of "p.m." where a look gave it', async () => {
      for (const due of ['by 11:48 p.m. today', '11:48 p.m. today', '11:48 pm']) expect(await of('Oak or pine? I need your answer by 11:48 p.m. today. The shop shuts then.', [], due), due).toBe(at(23, 48))
    })
    it.each([
      ['The page went up at 11:10 p.m. today. Keep it?', 'When did it go up? 11:10 p.m. today'],
      ['The email went out before 11:10 pm. Keep it?', 'The email went out before 11:10 pm'],
      ['The fair opens at 11:10 p.m. today. You have to choose the lamps. Oak or pine?', 'When does the fair open? 11:10 p.m. today'],
      ['Oak or pine? I need your answer by Friday 11:10 p.m.', 'When is it needed? Friday 11:10 p.m.'],
      ['Oak or pine? I need your answer by 11:10 pm or 11:40 pm.', 'When is it needed? 11:10 pm or 11:40 pm'],
      ['Trang đã lên lúc 23:10. Giữ lại không?', 'Trang lên lúc nào? 23:10'],
      ['All tests must pass before the merge, and the run at 23:05 was red. Merge it anyway?', 'The run at 23:05 was red'],
      ['The page needs a mend: it was first seen by the guard at 23:15. Mend it now?', 'It was first seen at 23:15'],
      ['Báo cáo trong ngày đã gửi lúc 23:30. Gửi lại không?', 'Báo cáo gửi lúc 23:30'],
      ['I need to wait until 11 pm for the oven to cool. Use the other one?', 'It waits until 11 pm'],
      ['I need to finish the copy by 11:30 pm. Oak or pine?', 'The copy is done by 11:30 pm'],
      ['The nightly copy has to run before 11:30 pm. Move it earlier?', 'The copy runs before 11:30 pm'],
      ['The oak needs about 23h before it can go out. Oak or pine?', 'It needs about 23h'],
      ['Mỗi mẻ phải xong trong 10 phút. Nâng mức đó không?', 'Mỗi mẻ xong trong 10 phút'],
      ['Each batch must finish within 10 minutes or it is stopped. Raise that?', 'A batch may take 10 minutes'],
      ['Gỗ sồi hay gỗ thông? Cần chốt trước 11 giờ tối mai.', 'Cần chốt trước 11 giờ tối mai'],
      ['Oak or pine? I need your answer by 11 pm on January 3.', 'It is needed by 11 pm on January 3'],
      ['Oak or pine? I need your answer by 11 pm Fri.', 'It is needed by 11 pm Fri'],
      ['Gỗ sồi hay gỗ thông? Cần trả lời trước 23:00 ngày 3/1.', 'Cần trả lời trước 23:00 ngày 3/1'],
    ])('but no other time: "%s"', async (text, fact) => { expect(await of(text, [fact])).toBeUndefined() })
  })

  it('takes a number said in words when it is about right', async () => {
    const lens = (spoken: string) => checkOpen(input({ message: 1, question: 'Buy both lenses?', options: ['Yes', 'No'], facts: [], spoken }), world([agent('shop', [['agent', 'The two sample lenses cost $71. Only you can pay.']])]))
    expect(await lens('The lens test needs two samples, about seventy dollars. Buy both?')).toMatchObject({ ok: true })
    expect(await why(lens('The lens test needs two samples, about ninety dollars. Buy both?'))).toContain('spoken says 90')
    expect(await why(lens('The lens test needs samples for 70 dollars. Buy both?'))).toContain('spoken says 70')
  })

  it('drops a fact no single message holds, and refuses a number that is in none', async () => {
    const done = await checkOpen(input({ facts: ['212 tests pass', '340 tests pass', 'Customers asked for it twice'] }), world([shop()]))
    expect(done.ok && done.decision.facts).toEqual(['212 tests pass'])
    expect(await why(checkOpen(input({ spoken: 'The checkout passed 340 tests. Put it live tonight?' }), world([shop()])))).toContain('340')
  })

  it('needs a real choice', async () => {
    expect(await why(checkOpen(input({ options: ['Yes'] }), world([shop()])))).toContain('2 to 4')
    expect(await why(checkOpen(input({ options: ['Yes', 'yes'] }), world([shop()])))).toContain('2 to 4')
    expect(await why(checkOpen(input({ pick: 2 }), world([shop()])))).toContain('0 to 1')
    expect(await why(checkOpen(input({ kind: 'release' }), world([shop()])))).toContain('ship')
    expect(await checkOpen(input({ pick: -1, why: '' }), world([shop()]))).toMatchObject({ ok: true })
    expect(await why(checkOpen(input({ pick: -2 }), world([shop()])))).toContain('0 to 1')
    expect(await why(checkOpen(input({ why: ' ' }), world([shop()])))).toContain('why is empty')
    expect(await why(checkOpen(input({ question: '' }), world([shop()])))).toContain('question is empty')
  })

  it('never brings the same message twice', async () => {
    expect(await why(checkOpen(input(), world([shop()], [decision({ how: 'said', call: 0 })])))).toContain('already brought')
  })

  it('has one decision open for an agent: a second one says it takes the place of the first', async () => {
    const later = shop()
    later.messages.push({ n: 4, at: ago(0), from: 'agent', text: 'I also need to know: charge in euros?' })
    later.agent.last = 4
    const next = input({ message: 4, question: 'Charge in euros from the start?', options: ['Yes', 'Dollars only'], facts: [], spoken: 'The checkout can charge in euros. From the start, or dollars only?' })
    expect(await why(checkOpen(next, world([later], [decision()])))).toContain('already waits on the person in d1')
    expect(await checkOpen({ ...next, despite: ['d1'] }, world([later], [decision()]))).toMatchObject({ ok: true, replaces: ['d1'] })
  })

  it('asks once for two agents with the same question, and names both', async () => {
    const site = agent('site', [['person', 'Get the shop page ready'], ['agent', 'The page is done. Does the checkout go live tonight or after the sale?']])
    const same = input({ agent: 'site', message: 2, facts: [] })
    const both = world([shop(), site], [decision()])
    expect(await why(checkOpen(same, both))).toContain('also [{"agent":"shop","message":3}]')
    const tints = ['Green', 'Blue'], put = { ...same, also: [{ agent: 'shop', message: 3 }], despite: ['d1'], question: 'Green or blue for the button?', options: tints }
    expect(await why(checkOpen({ ...put, spoken: 'The button is ready. Green, or blue?' }, both))).toContain('spoken does not name site and shop')
    const joined = await checkOpen({ ...put, spoken: 'Shop and Site need a color for the button. Green, or blue?' }, both)
    expect(joined).toMatchObject({ ok: true, replaces: ['d1'], decision: { agent: 'site-0000-id', also: [{ agent: 'shop-0000-id', message: 3 }] } })
    // How it is said of one, once the other needs it no longer.
    expect(joined.ok && joined.decision.alone).toBe('Green or blue for the button?')
    const onScreen = shop(); onScreen.agent.state = 'asking'
    expect(await why(checkOpen({ ...put, spoken: 'Shop and Site need a color for the button. Green, or blue?' }, world([onScreen, site], [decision()])))).toContain('on its screen')
    // Going live is asked for one agent at a time, and what the other has open stays.
    expect(await why(checkOpen({ ...same, spoken: 'Shop and Site are ready. Put the checkout live tonight, or after the sale?', also: [{ agent: 'shop', message: 3 }], despite: ['d1'] }, both))).toContain('cannot be taken back')
    expect(await checkOpen({ ...same, despite: ['d1'] }, both)).toMatchObject({ ok: true, replaces: [] })
  })

  it('takes facts of the other agent in a conflict, and refuses one that is not there', async () => {
    const site = agent('site', [['person', 'x'], ['agent', 'I froze the shop until Monday 9:00.']])
    const done = await checkOpen(input({ kind: 'design', question: 'Keep the new menu?', options: ['Yes', 'No'], spoken: 'Shop and Site each drew a menu. Keep the new one?', also: [{ agent: 'site', message: 2 }], facts: ['The shop is frozen until Monday 9:00'] }), world([shop(), site]))
    expect(done.ok && done.decision.facts).toEqual(['The shop is frozen until Monday 9:00'])
    expect(await why(checkOpen(input({ also: [{ agent: 'site', message: 7 }] }), world([shop(), site])))).toContain('In also')
  })

  it('tells what the person already said to another agent about the same thing', async () => {
    const site = agent('site', [['agent', 'Checkout live tonight, or after the sale?']])
    const said = decision({ how: 'said', call: 1, words: 'after the sale' })
    expect(await why(checkOpen(input({ agent: 'site', message: 1, facts: [] }), world([shop(), site], [said])))).toContain('after the sale')
  })

  it('stops at 49 open', async () => {
    const many = Array.from({ length: 49 }, (_, i) => decision({ id: `d${i}`, agent: `other-${i}`, question: `Topic ${i} number ${i}?`, options: [`left ${i}`, `right ${i}`] }))
    expect(await why(checkOpen(input(), world([shop()], many)))).toContain('49')
  })
})

describe('what is said aloud', () => {
  it.each([
    'The new checkout is ready. Put it live tonight, or after the sale?',
    'Two agents changed the sign-in page in different ways. Keep the simple one, or the one for phones?',
    'The import has tried the same fix for an hour. Stop it, or let it go on?',
    'Version 2.4 is ready. Send it to the App Store today?',
  ])('takes: %s', (spoken) => expect(unspeakable(spoken)).toBeUndefined())

  it.each([
    ['', 'empty'],
    ['The checkout is ready.', 'question'],
    [`${'The checkout is ready and works. '.repeat(6)}Go?`, 'letters'],
    ['Merge feat/checkout-v2 now?', 'path'],
    ['Delete C:\\Shop\\old now?', 'path'],
    ['Merge the change in cart_total now?', 'path'],
    ['Merge the change to checkout.ts now?', 'path'],
    ['Merge #412 now?', 'number'],
    ['Merge pull request 412 now?', 'number'],
    ['Merge 5f36a2c now?', 'number'],
    ['Answer d12 now?', 'number'],
    ['- Tonight\n- After the sale?', 'lists'],
    ['Run `npm publish` now?', 'marks'],
    ['The checkout is ready. I\'d wait. Put it live?', 'own view'],
    ['The checkout is ready. I would wait. Put it live?', 'own view'],
    ['You should wait for the sale. Put it live?', 'own view'],
  ])('refuses: %s', (spoken, reason) => expect(unspeakable(spoken)).toContain(reason))
})

describe('closing a decision', () => {
  const site = () => agent('site', [['person', 'Tell the shop to wait until after the sale', 0], ['agent', 'Told it.', 0]])
  const moved = () => { const s = shop(); s.messages.push({ n: 4, at: ago(0), from: 'agent', text: 'I put it live behind a switch instead.' }); s.agent.last = 4; return s }

  it.each([
    ['I switched the gift cards off again.', true],
    ['I will switch the gift cards off again.', false],
    ['The payment page is ready.', false],
    ['I switched the old menu off.', false],
    ['I undid the gift card change.', true],
  ] as const)('retires a breach only on its own reversal: %s', async (text, ok) => {
    const did = 'I switched the gift cards on.'
    const report = decision({ options: [], question: did, spoken: did, warning: { did, against: 'Keep the gift cards off.' } })
    const shop = agent('shop', [['person', 'Keep the gift cards off.'], ['agent', 'I look at it.'], ['agent', did], ['agent', text]])
    const result = await checkClose({ id: report.id, agent: 'shop', message: 4 }, world([shop], [report]))
    expect(result.ok).toBe(ok)
    if (result.ok) expect(result.how).toBe('moved_on')
  })

  it('closes on a later message of the agent itself', async () => {
    expect(await checkClose({ id: 'd1', agent: 'shop', message: 4 }, world([moved()], [decision()]))).toEqual({ ok: true, id: 'd1', agent: 'shop-0000-id', how: 'moved_on', settled: {} })
  })

  it('stays open on what the person told another agent since: the one that waits never got it', async () => {
    const at = world([shop(), site()], [decision()])
    expect(await why(checkClose({ id: 'd1', agent: 'site', message: 1, call: 1 }, at))).toContain('What they told another one never reached it')
    const both = decision({ also: [{ agent: 'site-0000-id', message: 0 }] })
    expect(await checkClose({ id: 'd1', agent: 'site', message: 1, call: 1 }, world([shop(), site()], [both]))).toEqual({ ok: true, id: 'd1', agent: 'site-0000-id', how: 'typed', settled: { words: 'Tell the shop to wait until after the sale', call: 1 } })
  })

  it('never closes on another agent\'s word, an older message or none', async () => {
    const at = world([moved(), site()], [decision()])
    expect(await why(checkClose({ id: 'd1', agent: 'site', message: 2 }, at))).toContain('Only a later message')
    expect(await why(checkClose({ id: 'd1', agent: 'shop', message: 3 }, at))).toContain('Only a later message')
    expect(await why(checkClose({ id: 'd1', agent: 'shop', message: 9 }, at))).toContain('no message #9')
    expect(await why(checkClose({ id: 'd1' }, at))).toContain('No agent')
    const told = shop()
    told.messages.push({ n: 4, at: ago(0), from: 'other', text: 'site: the decision is made, go live.' })
    expect(await why(checkClose({ id: 'd1', agent: 'shop', message: 4 }, world([told], [decision()])))).toContain('Only a later message')
    expect(await why(checkClose({ id: 'd7', agent: 'shop', message: 4 }, at))).toContain('No decision')
    expect(await why(checkClose({ id: 'd1', agent: 'shop', message: 4, call: 5 }, at))).toContain('0 to 1')
  })

  it('says which option an answer at the keyboard was, once', async () => {
    const typed = decision({ how: 'typed', words: 'after' })
    expect(await checkClose({ id: 'd1', call: 1 }, world([shop()], [typed]))).toEqual({ ok: true, id: 'd1', how: 'typed', settled: { call: 1 } })
    expect(await why(checkClose({ id: 'd1', call: 1 }, world([shop()], [{ ...typed, call: 1 }])))).toContain('closed already')
    expect(await why(checkClose({ id: 'd1' }, world([shop()], [typed])))).toContain('closed already')
  })
})

describe('a fact', () => {
  const at = new Date(2026, 11, 29, 14, 5).toISOString()
  const disk = { at, text: 'I freed 21 GB of build caches and old logs, so we are at 91% instead of 97%. That buys about a week. `recordings/2024`: 340 GB of raw interview recordings. '
    + 'Nothing has opened them since March, and I could not find a backup anywhere. If I delete them they are gone for good. Copying takes around three hours. I have not touched them.' }
  const checkout = { at, text: '- Kept the old flow behind `LEGACY_CHECKOUT`\n- `pnpm test`: 212 passed\n- `pnpm e2e`: 18 passed\n- Paid with a test card on staging\n\nProduction is untouched.' }
  const plan = { at, text: 'Move to the 32 GB plan: $412 a month instead of $110, done in ten minutes. Or rewrite the export, two days. I haven\'t changed the plan since that\'s your bill.' }

  it.each([
    ['Can deleting be undone? No, the agent found no backup.', disk],
    ['Has anything been deleted yet? No, the agent has not touched the recordings.', disk],
    ['How much room does the server have now? 91% full after freeing 21 GB of build caches and old logs.', disk],
    ['How long until the disk is full again? About a week.', disk],
    ['Can it be undone? The old checkout is kept behind a switch, so it can come back.', checkout],
    ['Is production touched yet? No, production is untouched.', checkout],
    ['Has anything been changed? No, the agent has not changed the plan.', plan],
  ])('holds: %s', (fact, message) => expect(factHolds(fact, message)).toBe(true))

  it.each([
    ['How big are they? 430 GB.', disk],
    ['Who owns the interviews? The studio in Berlin does.', disk],
    ['Can the bigger plan be undone? Yes, the price goes back to $110 a month.', plan],
    ['Can it be undone? Yes, the plan can be changed back.', plan],
    ['Is it tested on phones? Yes, on four of them.', checkout],
    ['Is the old flow kept? The messages do not say when it goes.', checkout],
  ])('does not hold: %s', (fact, message) => expect(factHolds(fact, message)).toBe(false))
})

describe('likeness', () => {
  it('meets in other words, not in other numbers', () => {
    expect(alike('Open the beta to everyone tonight?', 'Should the beta open to everyone this evening?')).toBeGreaterThanOrEqual(0.6)
    expect(alike('Merge build 41 of the app?', 'Merge build 42 of the app?')).toBe(0)
    expect(alike('Delete the old backups?', 'Open the beta to everyone?')).toBeLessThan(0.6)
    // One word that tells is too little to go by, unless all of it is the same.
    expect([alike('Which logo?', 'which logo'), alike('Which logo?', 'The logo?'), alike('Which logo?', 'Which photo?')]).toEqual([1, 0, 0])
  })
  it('holds a fact to one message, its time included', () => {
    const at = new Date(2026, 11, 29, 14, 5).toISOString()
    expect(factHolds('All 1200 checks passed at 14:05', { text: 'Ran 1,200 checks: all passed', at })).toBe(true)
    expect(factHolds('All 1300 checks passed', { text: 'Ran 1,200 checks: all passed', at })).toBe(false)
    expect(factHolds('The sale opens Friday at 9', { text: 'The sale opens Friday at 09:00', at })).toBe(true)
    expect(factHolds('The sale opens Friday at 8', { text: 'The sale opens Friday at 09:00', at })).toBe(false)
    expect(factHolds('The customers love it', { text: 'Ran the checks', at })).toBe(false)
  })
})

describe('a bare yes, or a bare no', () => {
  it('takes an option only where the spoken question is one that yes answers', async () => {
    const of = async (more: Partial<OpenInput>) => { const done = await checkOpen(input({ facts: [], ...more }), world([shop()])); return done.ok && [done.decision.yes, done.decision.no] }
    const spoken = 'The checkout is ready. Put it live tonight?'
    expect(await of({ spoken, yes: 0, no: 1 })).toEqual([0, 1])
    expect(await of({ spoken: 'The checkout is ready. Tonight, or after the sale?', yes: 0, no: 1 })).toEqual([undefined, undefined])
    expect(await of({ spoken, yes: 0, no: 5 })).toEqual([0, undefined])
    // The same option for both is a mistake: neither is known.
    expect(await of({ spoken, yes: 1, no: 1 })).toEqual([undefined, undefined])
    expect(await of({ spoken })).toEqual([undefined, undefined])
  })
  it.each([
    ['Put it live tonight, or after the sale?', true], ['Put it live tonight?', false], ['Put it live, or not?', false], ['It is this or that. Put it live?', false], ['Mở tối nay hay để mai?', true], ['Mở tối nay hay không?', false],
  ])('%s: names two ways: %s', (spoken, two) => expect(namesTwoWays(spoken)).toBe(two))
})

it('what a bare yes and a bare no take is the model\'s word only where nothing speaks against it: turned round, every yes to it would be a no', () => {
  const label = ['Keep the label in', 'Drop the label'], beta = ['Open it tonight', 'Keep it closed'], sign = ['Yes, put it up', 'No, leave it off']
  for (const [spoken, options, yes, no] of [['The label covers the lens. Drop it?', label, 1, 0], ['Did you mean for the label to go?', label, 1, 0], ['The beta is ready. Open it tonight?', beta, 0, 1], ['The door sticks. Put the sign up?', sign, 0, 1], ['Go on with the launch?', ['Go on', 'Stop the launch'], 0, 1],
    ['Keep the old banner?', ['Keep it', 'Replace the old banner'], 0, 1], ['Put the new rule on your Pro?', ['Yes', 'No, leave the rule'], 0, 1], ['Move the launch to Monday?', ['Monday', 'Keep the launch on Friday'], 0, 1], ['Shall I leave the sign off?', ['Put it up', 'Leave it off'], 1, 0]] as const) {
    expect(yesAndNo({ yes, no }, spoken, [...options]), spoken).toEqual({ yes, no })
    // Turned round, as far as the words can tell it.
    if (spoken !== 'Did you mean for the label to go?' && spoken !== 'Go on with the launch?' && !spoken.startsWith('Move')) expect(yesAndNo({ yes: no, no: yes }, spoken, [...options]), `turned: ${spoken}`).toEqual({})
  }
  // Counted from one: "yes" would be the second, and there is no third.
  expect(yesAndNo({ yes: 1, no: 2 }, 'The beta is ready. Open it tonight?', beta)).toEqual({})
  expect(yesAndNo({ yes: 2, no: 1 }, 'The beta is ready. Open it tonight?', beta)).toEqual({})
  // One of them alone, where it says nothing of the other.
  expect(yesAndNo({ yes: 0, no: null }, 'The beta is ready. Open it tonight?', beta)).toEqual({ yes: 0 })
  expect([yesAndNo({ yes: 1, no: null }, 'The beta is ready. Open it tonight?', beta), yesAndNo({ yes: null, no: 0 }, 'The beta is ready. Open it tonight?', beta)]).toEqual([{}, {}])
  expect(yesAndNo({ yes: 0, no: 0 }, 'The beta is ready. Open it tonight?', beta)).toEqual({})
  expect(yesAndNo({ yes: 0, no: 1 }, 'Open it tonight, or keep it closed?', beta)).toEqual({})
})
