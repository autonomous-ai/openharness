/** An order that the talk's model called no tool for: another one-word question finds it, so nobody hears that it is done. Made-up words only. */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { namesAThing, wantsFrom } from './heard.js'
import { openNotes } from './notes.js'
import type { Fit } from './fits.js'
import type { Settled } from './settled.js'
import { isOrdered, type MaybeOrder } from './orders.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

describe('whether an order is in it', () => {
  const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }
  let sent: string[], yes: number, status: number
  beforeEach(() => {
    [sent, yes, status] = [[], 0.9, 200]
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
      sent.push(JSON.parse(body).messages[1].content)
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: [{ token: 'yes', logprob: Math.log(yes) }, { token: 'no', logprob: Math.log(1 - yes) }] }] } }] }), { status })
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const ask = (heard: string, agents = ['Lamp', 'Otter']) => isOrdered({ agents, heard }, model, new AbortController().signal)

  it('is asked with the agents and their words', async () => {
    expect(await ask('Otter, no more emojis.')).toBe(true)
    expect(sent).toEqual(['The agents: Lamp, Otter\nHeard now: "Otter, no more emojis."'])
  })
  it('a little under even is one still, and well under is none', async () => {
    yes = 0.3
    expect(await ask('Otter, no more emojis.')).toBe(true)
    yes = 0.1
    expect(await ask('Otter took the emojis out.')).toBe(false)
  })
  it('and where nobody could say it says so', async () => { status = 500; expect(await ask('Otter, no more emojis.')).toBeUndefined() })
  it('of very many agents, those that are in their words stand among the names', async () => {
    await ask('Otter, no more emojis.', [...Array.from({ length: 60 }, (_, i) => `Agent ${i}`), 'Otter'])
    expect(sent[0]).toMatch(/^The agents: Otter, /)
  })
})

describe('in the talk', () => {
  let devices: FakeDevices, decisions: Decisions, talk: Talk, says: string[], told: string[], judged: MaybeOrder[], verdict: (one: MaybeOrder) => Promise<boolean | undefined>, fits: () => Promise<Fit>, settles: () => Settled, tells: { agents: string[]; message: string; words?: string } | undefined, asks: number, offers: string | undefined
  let reader: FakeReader
  beforeEach(async () => {
    const book = new Book(folder())
    reader = new FakeReader()
    devices = new FakeDevices()
    for (const name of ['Lamp', 'Otter', 'Ribbon']) reader.add(name)
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    const delivery = openDelivery({ reader, decisions, devices, fits: () => fits(), settles: async () => settles() })
    ;[told, judged, verdict, fits, tells, asks, offers] = [[], [], async () => true, async () => 'so', undefined, 0, undefined]
    settles = () => 'send'
    const session = {
      ask: async (words: string, { onText }: { onText?: (soFar: string, besideTool: boolean) => void } = {}) => {
        told.push(words)
        // Asked again it calls its tool, where it has one to call.
        if (++asks > 1 && tells) { await delivery.tell(talk.turn(), { words: talk.turn()!.heard, ...tells }); return { text: '<say></say>', tokens: 1 } }
        const text = `<say>${says.length > 1 ? says.shift()! : says[0]!}</say>${offers && asks > 1 ? `<offer to="Otter" code="CODE">${offers}</offer>` : ''}`.replace('CODE', /([0-9a-f]{8})(?=[^0-9a-f]*$)/.exec(words)?.[1] ?? '')
        onText?.(`${text.slice(0, -6)} `, false)
        return { text, tokens: 1 }
      }, close: async () => {},
    }
    talk = openTalk({
      book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {},
      claims: async (asked) => asked.sentences.filter((one) => !/^(?:Got it|Gửi)/.test(one)), orders: async (asked) => { judged.push(asked); return await verdict(asked) },
    })
  })
  afterEach(async () => { await talk.close(); decisions.stop() })
  const say = async (text: string): Promise<string> => {
    const from = devices.clips.length
    talk.line({ heard: { id: randomUUID(), text } })
    await devices.until(() => devices.clips.length > from)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.slice(from).map((one) => one.text).join(' ')
  }

  it('of an order it did nothing with it is asked again, and what sounded done is not heard', async () => {
    says = ['Got it, no more emojis from Otter.']; tells = { agents: ['Otter'], message: 'Emojis are out.' }
    expect(await say('Emojis are out for Otter.')).toMatch(/Otter/)
    expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual(['Emojis are out.'])
    expect(devices.clips.map((one) => one.text).join(' ')).not.toContain('Got it')
  })
  it.each([
    ['I want a summary from Otter.', ['Otter'], 'Send a summary.'], ['Can I have a summary from Otter?', ['Otter'], 'Send a summary.'], ['Give me a draft from Ribbon.', ['Ribbon'], 'Send a draft.'],
    ['I need a short summary from everyone.', ['Lamp', 'Otter', 'Ribbon'], 'Send a short summary.'], ['Cho anh xin bản nháp từ Otter được không?', ['Otter'], 'Gửi bản nháp.'], ['Cần Otter cho cái tóm tắt.', ['Otter'], 'Gửi bản tóm tắt.'],
    ['Anh cần tóm tắt ngắn từ tất cả.', ['Lamp', 'Otter', 'Ribbon'], 'Gửi tóm tắt ngắn.'], ['Cho anh một câu tóm tắt từ mỗi đứa.', ['Lamp', 'Otter', 'Ribbon'], 'Gửi một câu tóm tắt.'], ['Muốn mỗi đứa cho một câu tóm tắt.', ['Lamp', 'Otter', 'Ribbon'], 'Gửi một câu tóm tắt.'],
  ])('what they want to have from an agent is one, and how it stands is no answer: "%s"', async (heard, agents, message) => {
    says = [/[ầả]/.test(heard) ? 'Otter đang làm phần chữ.' : 'Otter is at the letters.']; tells = { agents, message, words: heard }
    expect(await say(heard)).not.toContain(says[0])
    expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual(agents.map(() => message))
  })
  it.each(['What came from Otter today?', 'Give me the latest from Otter.', 'Any news from everyone?', 'Hôm nay có gì từ Otter không?', 'Can I get an update from Otter?', 'Give me an update from Otter.', 'Can I hear the last line from Otter again?', 'Read me the summary from Otter.'])('what is new from one is a question for Chief: "%s"', async (heard) => {
    says = [/[ôừ]/.test(heard) ? 'Otter chưa viết gì.' : 'Otter has written nothing yet.']
    await say(heard)
    expect([judged, devices.sends]).toEqual([[], []])
  })
  it.each([
    ['Thêm màu riêng cho mỗi agent.', 'Thêm màu riêng.'], ['Anh cần một câu tóm tắt về từng agent.', 'Gửi một câu tóm tắt.'], ['Cho mỗi đứa nhỏ một phần quà.', 'Chia quà.'], ['Gộp ghi chú từ tất cả.', 'Gộp ghi chú.'],
  ])('what it is about is not who gets it: "%s" goes to nobody at once', async (heard, message) => {
    says = ['Để coi.']; tells = { agents: ['Lamp', 'Otter', 'Ribbon'], message, words: heard }
    await say(heard)
    expect(devices.sends).toEqual([])
  })
  it.each(['Bảo từng đứa gửi một câu tóm tắt.', 'Mỗi đứa gửi anh một câu tóm tắt.', 'Cho anh mỗi đứa một câu tóm tắt.', 'Cho anh một câu tóm tắt từ mỗi đứa, ngắn thôi.'])('and "mỗi đứa" as who is to give it are all of them: "%s"', async (heard) => {
    says = ['Để coi.']; tells = { agents: ['Lamp', 'Otter', 'Ribbon'], message: 'Gửi một câu tóm tắt.', words: heard }
    await say(heard)
    expect(devices.sends).toHaveLength(3)
  })
  it.each([
    ['I want a summary from Otter.', true], ['A short report from Otter, please.', true], ['Can you send me a draft from Otter?', true], ['Can I also have a summary from Otter?', true], ['Could you ask for a list from Otter?', true], ['Cho anh xin bản nháp từ Otter được không?', true],
    ['What do we need from Otter?', false], ['Do we need a draft from Otter?', false], ['Did you get me the list from Otter?', false], ['Có cần bản nháp từ Otter không?', false], ['Lấy hình từ Otter chưa?', false],
    ['I want the logo removed from Otter.', false], ['We need to hide it from Otter.', false], ['Give me an update from Otter.', false], ['Tell Ribbon to get the logo from Otter.', false],
  ])('a thing is wanted from one: "%s" %s', (heard, is) => { expect(wantsFrom(heard, ['Otter', 'Ribbon'])).toBe(is) })
  it('what another one is to take from it is an order for that other one', async () => {
    says = ['Got it, the logo from Otter.', 'Otter is at the letters.']
    await say('Tell Ribbon to get the logo from Otter.')
    expect(told.join(' ')).not.toContain('They want to have something')
  })
  it.each([['no order', async () => false], ['nothing in time', async () => undefined]])('what they got from one is none, and where the word for it is %s, the model is not told to send it', async (_, none) => {
    verdict = none; says = ['Got it, a summary from Otter.', 'Otter is at the letters.']
    await say('I got a summary from Otter.')
    expect(told.join(' ')).not.toContain('They want to have something')
    expect([asks, devices.sends]).toEqual([2, []])
  })
  it('and where it does nothing again, they hear that it did not go', async () => {
    says = ['Got it, no more emojis from Otter.']
    expect(await say('Emojis are out for Otter.')).toBe('I didn\'t send "Emojis are out for Otter". Could you say the whole message again?')
    expect(devices.sends).toEqual([])
  })
  it('and so where the words alone show the order: nobody else is asked then', async () => {
    says = ['Got it, no more emojis from Otter.']
    expect(await say('Otter, no more emojis.')).toBe('I didn\'t send "Otter, no more emojis". Could you say the whole message again?')
    expect(judged).toEqual([])
  })
  it('an update that an agent is to make is no question how it stands', async () => {
    says = ['Nothing new so far.']; tells = { agents: ['Otter'], message: 'Update the packages, all but the database one.' }
    await say('Otter update the packages, all but the database one.')
    expect(devices.sends).toHaveLength(1)
  })
  it('an order with a word of a question in it, and no question mark, is no question', async () => {
    says = ['Gửi Otter thử cái bảng rồi.']
    expect(await say('Để Otter thử cái bảng coi sao.')).toMatch(/^Chưa gửi/)
    expect(judged).toHaveLength(1)
  })
  it('what is no order gets its answer', async () => {
    verdict = async () => false; says = ['Otter does love them.']
    expect(await say('Otter puts emojis in everything.')).toBe('Otter does love them.')
    expect([judged.length, asks]).toEqual([1, 1])
  })
  it.each([['fails', async () => undefined], ['is slow', () => new Promise<undefined>(() => {})]])('where the word for it %s, words that name an agent are taken for one, and others get their answer', async (_, none) => {
    verdict = none; says = ['Got it, no more emojis from Otter.']
    expect(await say('Emojis are out for Otter.')).toMatch(/^I didn't send/)
    says = ['It does sound cosy.']
    expect(await say('We sat by the fire all evening.')).toBe('It does sound cosy.')
  })
  // Read back wherever this word was no, 18 plain orders of 290 were asked about once more (2026-12-31).
  it.each([['says no', async () => false], ['fails', async () => undefined], ['is slow', () => new Promise<undefined>(() => {})]])('what the model does send goes at once, also where the word for it %s', async (_, none) => {
    verdict = none; asks = 1; tells = { agents: ['Otter'], message: 'Slower.' }
    expect(await say('Otter a bit slower.')).toMatch(/^Told Otter: /)
    expect(devices.sends).toHaveLength(1)
  })
  it('whether they want that is told by the one question of every message: what they only tell of an agent does not go to it', async () => {
    fits = async () => 'against'; asks = 1; tells = { agents: ['Otter'], message: 'The gate is too small.' }
    await say('Otter says the gate is too small.')
    expect(devices.sends).toEqual([])
  })
  it.each(['What is Otter doing?', 'Did Ribbon finish the title?', 'Yes.', 'Tell Otter to wait.'])('and nobody is asked of "%s"', async (heard) => {
    says = ['Otter draws the map.']
    await say(heard)
    expect(judged).toEqual([])
  })
  // "Ai" is "who" and "everybody", "tất cả" is "tell me all" as well: neither was asked about, and an order to all was only said back.
  it.each(['Ai cũng phải dùng khung mới.', 'Tất cả nghỉ tay đi.', 'Mấy đứa đều phải lưu trước trưa.', 'Who draws the gates keeps them small.'])('what only looks like a question is asked about as well: "%s"', async (heard) => {
    says = ['Got it, all of that.', 'Shall I tell all of them?']
    expect(await say(heard)).not.toContain('Got it')
    expect(judged.map((one) => one.heard)).toEqual([heard])
  })
  // With a question behind it, it was all taken for a question: nothing went, and they heard "Otter is on the gate first now" (2026-12-31).
  it.each([
    ['Otter paints the gate first, and has Ribbon said anything new?', 'Otter is painting the gate first now. Nothing new from Ribbon.'],
    ['Otter keeps the round corners. What is Ribbon up to?', 'Otter has round corners already. Ribbon draws the title.'],
    ['Otter keeps the round corners and what is Ribbon up to?', 'Otter has round corners already. Ribbon draws the title.'],
    ['Otter làm cái cổng trước nha, còn Ribbon có gì mới không?', 'Otter giờ làm cái cổng trước. Ribbon chưa có gì mới.'],
  ])('an order with a question behind it is one all the same, and is not told as if it stood: "%s"', async (heard, claim) => {
    const [order] = heard.split(/[,.] | and /) as [string]
    says = [claim]; tells = { agents: ['Otter'], message: order, words: order }
    expect(await say(heard)).not.toContain(claim.split('.')[0])
    expect(judged.map((one) => one.heard)).toEqual([heard])
    expect(devices.sends).toHaveLength(1)
  })
  it('nor is it dropped where the model only asks back about the question', async () => {
    says = ['Should I ask Ribbon what it is up to?']; tells = { agents: ['Otter'], message: 'Keep the round corners.', words: 'Otter keeps the round corners' }
    await say('Otter keeps the round corners. What is Ribbon up to?')
    expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual(['Keep the round corners.'])
  })
  // "Cho Bống dùng lại phông cũ. Phông đó tên gì nhỉ?": what it offered to ask was asked, and of the order they heard nothing (2026-12-31).
  it.each([
    ['Cho Otter dùng lại phông cũ. Phông đó tên gì nhỉ?', 'Dùng lại phông cũ.', 'Phông đó tên gì?'],
    ['Otter keeps the round corners. What is Ribbon up to?', 'Keep the round corners.', 'What are you up to?'],
  ])('nor where it offers to ask an agent the question: "%s"', async (heard, message, question) => {
    says = [`</say><offer code="CODE" to="Otter">${question}</offer><say>`]; tells = { agents: ['Otter'], message }
    await say(heard)
    expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual([message])
  })
  // Nobody could say in time that an order was in it: the question went alone, and of the order they heard nothing.
  it.each([['fails', async () => undefined], ['is slow', () => new Promise<undefined>(() => {})]])('nor where the word for it %s', async (_, none) => {
    verdict = none; says = [`</say><offer code="CODE" to="Otter">Phông đó tên gì?</offer><say>`]; tells = { agents: ['Otter'], message: 'Dùng lại phông cũ.' }
    await say('Cho Otter dùng lại phông cũ. Phông đó tên gì nhỉ?')
    expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual(['Dùng lại phông cũ.'])
  })
  // Code had its own answer to the question, and none of them heard that the order was lost: "Chưa nhắn gì cho Otter và Ribbon." (2026-12-31).
  it.each([
    ...[', còn Ribbon có gì mới không?', '. Còn Ribbon xong chưa?', '. Có gì mới không?', '. Ribbon nhận chưa?', ', được không?', ' được không?', ', còn ai đang chờ không?'].flatMap((asks) => ['Kêu', 'Bảo'].map((tell) => [`${tell} Otter dùng hình nhỏ${asks}`, 'Dùng hình nhỏ.'])),
    ['Otter giữ cái nền xanh nha, còn ai đang chờ không?', 'Giữ cái nền xanh.'], ['Tell Otter to use the small photos, and does anybody wait for me?', 'Use the small photos.'], ['Otter, use the small photos. Is anybody waiting for me?', 'Use the small photos.'],
  ])('nor where code knows the answer to the question: "%s"', async (heard, message) => {
    says = ['Nothing yet.']; tells = { agents: ['Otter'], message, words: heard.split(/[,.] | được/)[heard.startsWith('Otter,') ? 1 : 0] }
    await say(heard)
    expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual([message])
  })
  it.each([['Bảo Otter dùng hình nhỏ chưa?', /^Chưa nhắn gì cho Otter/], ['Chief ơi, đã kêu Otter dừng chưa?', /^Chưa nhắn gì cho Otter/], ['Còn ai đang chờ không?', /^Không ai/], ['Chief, is anybody waiting for me?', /^Nobody/]])('and what only asks has code\'s answer still: "%s"', async (heard, answer) => {
    says = ['Nothing yet.']
    expect(await say(heard)).toMatch(answer)
    expect([devices.sends, asks]).toEqual([[], 0])
  })
  // The judge took the whole of it for undecided, one time in five: the question went to its agent, and of the order nobody heard any more (2026-12-31).
  describe('an order that the judge takes for undecided', () => {
    const lines = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!), last = (): string => devices.clips.at(-1)!.text
    beforeEach(() => { settles = () => 'open' })
    const ROWS = [
      ['Let Otter use the old font again. What is that font called?', 'Use the old font again.', "Nobody has said what that font is called.", 'Should I tell Otter to use the old font again?', 'What is that font called?'],
      ['Cho Otter dùng lại phông cũ. Phông đó tên gì nhỉ?', 'Dùng lại phông cũ nhé. Phông đó tên gì?', 'Chưa ai nói tên phông cũ là gì.', 'Bảo Otter dùng lại phông cũ nhé?', 'Phông đó tên gì nhỉ?'],
    ] as const
    it.each(ROWS)('beside a question is asked for by its name, and the question goes: "%s"', async (heard, message, answer, asksFor, question) => {
      says = [answer]; tells = { agents: ['Otter'], message }
      expect(await say(heard)).toContain(asksFor)
      expect(last().endsWith('?')).toBe(true)
      expect(lines()).toEqual([question])
    })
    it.each(ROWS.flatMap(([heard, message, answer]) => (heard.startsWith('Let') ? ['Yes.', 'Yes, do that.', 'Yeah, tell Otter that.'] : ['Ừ.', 'Ừ, làm vậy đi.']).map((yes) => [yes, heard, message, answer] as const)))('and "%s" sends just that, whatever the judge says again: "%s"', async (yes, heard, message, answer) => {
      says = [answer]; tells = { agents: ['Otter'], message }
      await say(heard)
      const before = lines().length
      says = ['I see.']; tells = undefined
      await say(yes)
      expect(lines().slice(before)).toEqual([message.split(/ nhé\.|\./)[0]].map((one) => expect.stringContaining(one!)))
    })
    it.each(['No.', 'No, leave it.', 'Yes, at some point.', 'Yes, once I have seen it.', 'Hm, maybe.'])('and "%s" sends nothing', async (no) => {
      says = [ROWS[0][2]]; tells = { agents: ['Otter'], message: ROWS[0][1] }
      await say(ROWS[0][0])
      says = ['Fine.']; tells = undefined
      const before = lines().length
      await say(no)
      expect(lines().slice(before)).toEqual([])
    })
    it.each([['Otter, run only the payment tests.', 'Run only the payment tests.', 'Should I tell Otter to run only the payment tests?'], ['nhớ hỏi Otter số của tuần trước', 'Số của tuần trước là bao nhiêu?', 'Hỏi Otter ‘số của tuần trước là bao nhiêu’ nhé?']])('alone is asked for as well: "%s"', async (heard, message, asksFor) => {
      says = ['Got it, just that.']; tells = { agents: ['Otter'], message }
      expect(await say(heard)).toContain(asksFor)
      expect(lines()).toEqual([])
      says = ['I see.']; tells = undefined
      await say(message.startsWith('Run') ? 'Yes, go ahead.' : 'Ừ.')
      expect(lines()).toEqual([message])
    })
    // What code knows for no yes the model reads, and the judge says "open" again.
    it.each([['Ừ, bảo vậy đi.', 1], ['Bảo đi.', 1], ['Không, khỏi.', 0], ['Phông nào vậy?', 0]] as const)('and "%s", which the model takes for the yes, sends %i', async (words, n) => {
      says = [ROWS[1][2]]; tells = { agents: ['Otter'], message: ROWS[1][1] }
      await say(ROWS[1][0])
      const before = lines().length
      says = ['Gửi rồi.']; tells = { agents: ['Otter'], message: 'Dùng lại phông cũ.' }; asks = 0
      await say(words)
      expect(lines().slice(before).filter((one) => one.startsWith('Dùng lại'))).toHaveLength(n)
    })
    it('and thinking aloud, where no order is found, is talked on about', async () => {
      verdict = async () => false; says = ['Circles are quicker to draw. What speaks for them?']; tells = { agents: ['Otter'], message: 'Use circles.' }
      expect(await say("I'm leaning towards circles for Otter.")).not.toContain('Should I tell')
      expect(lines()).toEqual([])
    })
  })
  // Another agent's question stood, and that was read to them once more in answer to a whole order: nothing went, and nothing was said of it (2026-12-31).
  describe('a whole order to a named agent, while the question of another stands', () => {
    const lines = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]!}`), last = (): string => devices.clips.at(-1)!.text
    const ROWS = [
      { question: 'Should the sign on the door say open or welcome?', options: ['Open', 'Welcome'], heard: 'Tell Otter to draft a two-word sign for our Saturday market.', message: 'Draft a two-word sign for our Saturday market.', asksFor: 'Should I tell Otter to draft a two-word sign for our Saturday market?', yes: 'Yes.' },
      { question: 'Bảng ngoài cửa ghi mở cửa hay xin chào?', options: ['Mở cửa', 'Xin chào'], heard: 'Bảo Otter soạn tấm bảng hai chữ cho phiên chợ thứ Bảy.', message: 'Soạn tấm bảng hai chữ cho phiên chợ thứ Bảy.', asksFor: 'Bảo Otter soạn tấm bảng hai chữ cho phiên chợ thứ Bảy nhé?', yes: 'Ừ.' },
    ]
    const stands = async ({ question, options }: typeof ROWS[number]): Promise<void> => {
      const agent = reader.agents().find(({ name }) => name === 'Ribbon')!, d = decisions.add({ kind: 'design', agent: agent.id, message: reader.write(agent, 'agent', question).n, question, options, facts: [], spoken: question, pick: 0, why: '', topic: 'Door' } as Parameters<Decisions['add']>[0])
      const from = devices.clips.length
      talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from)
    }
    const goes = (words: string): string => words.replace(/\.$/, '').toLowerCase()
    it.each(ROWS)('the model only reads that question again: the order is asked for by name, and a yes sends it: "$heard"', async (row) => {
      await stands(row)
      says = [row.question]
      const said = await say(row.heard)
      expect(said).toContain(row.asksFor)
      expect(said).not.toContain(row.question)
      expect(asks).toBe(2)
      expect(lines()).toEqual([])
      await say(row.yes)
      expect(lines().map(goes)).toEqual([goes(`Otter: ${row.message}`)])
    })
    it.each(ROWS)('asked once more it calls its tool: it goes, and nothing is asked: "$heard"', async (row) => {
      await stands(row)
      says = [row.question]; tells = { agents: ['Otter'], message: row.message }
      expect(await say(row.heard)).not.toContain('?')
      expect(lines()).toEqual([`Otter: ${row.message}`])
    })
    it.each(ROWS)('what refuses it, whatever that is, leaves it asked for: "$heard"', async (row) => {
      await stands(row)
      says = [row.question]; tells = { agents: ['Otter'], message: `${row.message} 12.` }
      expect(await say(row.heard)).toContain(row.asksFor)
      expect(lines()).toEqual([])
    })
    it.each(ROWS)('what it asks about the order itself is heard: "$heard"', async (row) => {
      await stands(row)
      const own = row.yes === 'Yes.' ? 'Which two words should Otter put on it?' : 'Otter ghi hai chữ nào lên đó?'
      says = [own]
      expect(await say(row.heard)).toContain(own)
      expect(last()).not.toContain(row.asksFor)
      expect(lines()).toEqual([])
    })
    it.each(ROWS)('and an answer to the question that stands is one still: "$options"', async (row) => {
      await stands(row)
      says = ['I see.']
      await say(`${row.options[0]}.`)
      expect(lines()).toEqual([`Ribbon: ${row.options[0]}`])
    })
  })
  it('and a question alone goes to who may know it', async () => {
    verdict = async () => false; says = ['</say><offer code="CODE" to="Otter">What is the old font called?</offer><say>']
    expect(await say('The old font, Otter has it. What was it called?')).toBe("I'm asking Otter.")
    expect([devices.sends.map((one) => one.text.split('\n')[0]), asks]).toEqual([['What is the old font called?'], 1])
  })
  it('and where it does nothing with it twice, they hear that, and are asked for just that', async () => {
    says = ['Nothing new from Ribbon.']
    expect(await say('Otter keeps the round corners. What is Ribbon up to?')).toBe('Nothing went to Otter yet. Should I tell Otter to keep the round corners?')
    expect(devices.sends).toEqual([])
  })
  it('and where it is the order that it asks back about, that is what they hear', async () => {
    says = ['Which gate do you mean?']
    expect(await say('Otter paints the gate first, and what is Ribbon up to?')).toBe('Which gate do you mean?')
    expect([devices.sends, asks]).toEqual([[], 2])
  })
  it.each([['says no', async () => false], ['fails', async () => undefined], ['is slow', () => new Promise<undefined>(() => {})]])('two questions in one breath get their answer, where the word for it %s', async (_, none) => {
    verdict = none; says = ['Otter is done, and Ribbon draws the title.']
    expect(await say('Is Otter done, and what about Ribbon?')).toBe('Otter is done, and Ribbon draws the title.')
    expect([judged.length, asks]).toEqual([1, 1])
  })
  // "Không ai được đổi tên tệp hôm nay" was kept as a rule for Chief alone, and none of them heard of it.
  it.each([['No one deploys today.', 'No one deploys today.'], ['Không ai được deploy hôm nay.', 'Không ai deploy hôm nay.']])('an order to all of them is no rule for Chief alone, and goes: "%s"', async (heard, message) => {
    says = ['Got it, noted.']; tells = { agents: ['everyone'], message }
    await say(heard)
    expect(devices.sends).toHaveLength(3)
  })
  // "Who should I tell, and what should I say?" was the answer to it, and their "Yes." had it asked a second time (2026-12-31).
  it.each([
    ['Ask all of them for a short summary of today.', 'Shall I ask all of them for a short summary of today?', 'Give a short summary of today.', 'everyone', 3],
    ['Ask all of them for a short summary of today.', 'Should I ask all three for a short summary of today?', 'Give a short summary of today.', 'everyone', 3],
    ['Ask all of them for a short summary of today.', 'Should I ask Lamp, Otter and Ribbon for a short summary of today?', 'Give a short summary of today.', 'everyone', 3],
    ['Bảo tất cả tóm tắt ngắn hôm nay.', 'Tôi bảo tất cả tóm tắt ngắn hôm nay nhé?', 'Tóm tắt ngắn hôm nay.', 'everyone', 3],
    ['Tell Otter to sweep the yard.', 'Should I tell Otter to sweep the yard?', 'Sweep the yard.', 'Otter', 1],
  ])('an order is not asked back whether it is one: "%s"', async (heard, asksBack, message, to, count) => {
    says = [asksBack]; tells = { agents: [to], message }
    expect(await say(heard)).toMatch(/^(?:Sent|Told|Gửi|Đã nhắn)/)
    expect(devices.sends).toHaveLength(count)
  })
  // "Ask Garden and Bakery each for a one word title." reached both as "Ask for a one word title": they were to go and ask (2026-12-31).
  it.each([
    ['Ask Lamp and Otter each for a one word title for the winter picnic.', ['Lamp', 'Otter'], 'Ask for a one word title for the winter picnic.', 'Give me a one word title for the winter picnic.'],
    ['Ask Otter for the numbers of last week.', ['Otter'], 'Ask Otter for the numbers of last week.', 'Give me the numbers of last week.'],
    ['Ask all of them for a short summary of today.', ['everyone'], 'Ask all of them for a short summary of today.', 'Give me a short summary of today.'],
    ['And ask Otter whether the tests are through.', ['Otter'], 'Ask whether the tests are through.', 'Tell me whether the tests are through.'],
    ['Can you ask Otter what the new sign costs?', ['Otter'], 'Ask what the new sign costs.', 'Tell me what the new sign costs.'],
    ['Hỏi Lamp với Otter mỗi đứa một cái tên cho buổi dã ngoại.', ['Lamp', 'Otter'], 'Hỏi một cái tên cho buổi dã ngoại.', 'Cho biết một cái tên cho buổi dã ngoại.'],
    ['Xin Otter bản nháp của tờ giá.', ['Otter'], 'Xin bản nháp của tờ giá.', 'Cho tôi bản nháp của tờ giá.'],
    ['Hỏi Otter xin số liệu tuần trước.', ['Otter'], 'Hỏi Otter xin số liệu tuần trước.', 'Cho tôi số liệu tuần trước.'],
    ['Hỏi Otter xem kiểm thử xong chưa.', ['Otter'], 'Hỏi xem kiểm thử xong chưa.', 'Cho biết kiểm thử xong chưa.'],
    // Who is to go and ask is told just that.
    ['Tell Otter to ask for the invoice.', ['Otter'], 'Ask for the invoice.', 'Ask for the invoice.'], ['Tell Otter to ask Mia for the price.', ['Otter'], 'Ask Mia for the price.', 'Ask Mia for the price.'],
    ['Ask Otter to ask the printer for a price.', ['Otter'], 'Ask the printer for a price.', 'Ask the printer for a price.'], ['Nói Otter hỏi lại khách.', ['Otter'], 'Hỏi lại khách.', 'Hỏi lại khách.'], ['Nhờ Otter xin giá nhà in.', ['Otter'], 'Xin giá nhà in.', 'Xin giá nhà in.'],
  ])('who is asked for something is not told to ask: "%s"', async (heard, agents, message, goes) => {
    says = ['Got it, noted.']; tells = { agents, message }
    await say(heard)
    expect([...new Set(devices.sends.map((one) => one.text.split('\n')[0]!.replace(/ \(".*$/u, '')))]).toEqual([goes])
  })
  it('but what it would add to their order is asked first', async () => {
    says = ['Should I tell Otter to sweep the yard by Friday?']; tells = { agents: ['Otter'], message: 'Sweep the yard by Friday.' }
    await say('Tell Otter to sweep the yard.')
    expect([devices.sends, asks]).toEqual([[], 1])
  })
  it('but which of two is still asked', async () => {
    says = ['Should I tell Otter or Ribbon to sweep the yard?']
    expect(await say('Tell one of them to sweep the yard.')).toMatch(/Otter or Ribbon/)
    expect([devices.sends, asks]).toEqual([[], 1])
  })
  it('and what the judge takes for none stays the rule it was', async () => {
    verdict = async () => false; tells = { agents: ['everyone'], message: 'No one deploys today.' }
    expect(await say('No one deploys today.')).toMatch(/midnight/)
    expect(devices.sends).toEqual([])
  })
  it.each(['Ai vẽ cái cổng?', 'How are the gates?', 'Yes.'])('and what is one, or a plain yes, is not: "%s"', async (heard) => {
    says = ['Nobody has said.']
    await say(heard)
    expect(judged).toEqual([])
  })
  // "The planner says the total is wrong" was met with "The planner checks the total now.", and nobody had been sent anything.
  it('told something of an agent, it says nothing that sounds as if that one was at it now: it is asked again', async () => {
    verdict = async () => false
    says = ['Got it, Otter counts them again now.', 'Shall Otter count them again?']
    expect(await say('Otter says the count is off.')).toBe('Shall Otter count them again?')
    expect(devices.sends).toEqual([])
  })
  // "Noted." was heard then of what had been an order all the same, and nobody had it.
  it('and of a wish, where it says that again, they hear that nothing went', async () => {
    verdict = async () => false
    says = ['Got it, Otter counts them again now.']
    const said = await say('Otter should count them again.')
    expect(said).toMatch(/Otter/)
    expect(said).not.toMatch(/^(?:Okay|Noted|Got it)/)
    expect(devices.sends).toEqual([])
  })
  // "Mực nói tổng tiền bị sai." was offered to Mực itself, four times of four (2026-12-31).
  it.each([['Otter says the count is off.', 'Otter'], ['Otter nói tổng bị sai.', 'Otter'], ['Otter vừa báo là tổng bị sai.', 'Otter']])('what an agent said does not go to that one, where it is read as nothing they want told: "%s"', async (heard, to) => {
    verdict = async () => false; fits = async () => 'more'; asks = 1; says = ['']; tells = { agents: [to], message: heard.replace(/^Otter (?:says|nói|vừa báo là) /, '') }
    expect(await say(heard)).not.toMatch(/(?:tell|to|Nói|Bảo) Otter.*\?$/iu)
    expect(devices.sends).toEqual([])
  })
  it.each(['Otter nói nhỏ thôi nhé.', 'Otter báo lại tổng đi.', 'Otter nói Ribbon tổng bị sai.', 'Emojis are out for Otter.'])('and what is read as an order to it goes: "%s"', async (heard) => {
    verdict = async () => false; asks = 1; says = ['']; tells = { agents: ['Otter'], message: heard }
    await say(heard)
    expect(devices.sends).toHaveLength(1)
  })
  it.each([['Otter starts at eight, I mean nine.', 'So Otter starts at nine.'], ['Otter starts at eight, I mean nine.', 'Otter starts at nine.'], ['Otter uses two titles, no, three.', 'Then Otter uses three titles.'],
    ['Otter bắt đầu lúc tám giờ, ý anh là chín giờ.', 'Vậy Otter bắt đầu lúc chín giờ.'], ['Otter dùng hai tựa, à không, ba tựa.', 'Vậy là Otter dùng ba tựa.']])('"%s" is an order, and "%s" with nothing sent sounds as if it was done: they hear that it did not go', async (heard, gives) => {
    says = [gives]
    expect(await say(heard)).toMatch(/^(?:I didn't send|Chưa gửi)/)
    expect(devices.sends).toEqual([])
  })
  // "I didn't send that. Could you say the whole message again?" was the answer to it, and nobody had wanted anything sent (2026-12-31).
  it.each(['Otter says the count is off.', 'Otter nói tổng bị sai.'])('and nothing is said to be unsent where only a claim is left: "%s"', async (heard) => {
    verdict = async () => false
    says = ['Got it, that is on its way.']
    talk.line({ heard: { id: 'v1', text: heard } })
    await devices.until(() => asks > 1); while (talk.turn()) await new Promise((done) => setImmediate(done))
    expect([devices.clips.map((one) => one.text).filter(Boolean), devices.sends]).toEqual([[], []])
  })
  it('and what it offers then is all they hear', async () => {
    verdict = async () => false; offers = 'Where is the count off?'
    says = ['Got it, that is on its way.']
    expect(await say('Otter says the count is off.')).toMatch(/^Should I ask Otter, .where is the count off\??.\?$/iu)
    expect(devices.sends).toEqual([])
  })
  // "We bought a clover green sofa": that word is no agent there, and "I didn't send that" is no answer to it.
  it('of a thing that has the name of one, nothing is said where only a claim would be', async () => {
    verdict = async () => false
    says = ['Got it, it will look lovely.']
    talk.line({ heard: { id: 'v1', text: 'we bought a ribbon green sofa for the office' } })
    await devices.until(() => asks > 1); while (talk.turn()) await new Promise((done) => setImmediate(done))
    expect([devices.clips.map((one) => one.text).filter(Boolean), devices.sends]).toEqual([[], []])
  })
  it.each([['a clover green sofa', 'a clover', true], ['cái ghế màu mực', 'mực', true], ['the clover says no', 'the clover', false], ['tell Clover it is green', 'clover', false], ['mực nói sai rồi', 'mực', false]])('"%s": whether "%s" is a thing there', (words, name, is) => { expect(namesAThing(words, name)).toBe(is) })
  it('what claims nothing is said as it is, and nobody is asked twice', async () => {
    verdict = async () => false
    says = ['Then the count is off by one.']
    expect(await say('Otter says the count is off.')).toBe('Then the count is off by one.')
    expect(asks).toBe(1)
  })
  // "One of the agents should sweep" is on no list of orders: "Which one?" "Otter." had it read back once more, and "Otter can't" was no answer to anything.
  it.each([['Otter.', 'Otter'], ['Ribbon, please.', 'Ribbon']])('an order found so is still open as they answer "Which one?" with "%s": it goes at once', async (answer, to) => {
    says = ['Which one should sweep the yard?']
    talk.line({ touch: 'talk' })
    await say('One of the agents should sweep the yard.')
    verdict = async () => false; asks = 1; says = ['']; tells = { agents: [to], message: 'Sweep the yard.' }
    await say(answer)
    expect(devices.sends).toHaveLength(1)
    expect(devices.sends[0]!.text).toContain('One of the agents should sweep the yard.')
  })
})
