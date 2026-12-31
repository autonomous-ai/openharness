/** An order that the talk's model called no tool for: another one-word question finds it, so nobody hears that it is done. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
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
  let devices: FakeDevices, decisions: Decisions, talk: Talk, says: string[], judged: MaybeOrder[], verdict: (one: MaybeOrder) => Promise<boolean | undefined>, tells: { agents: string[]; message: string } | undefined, asks: number
  beforeEach(async () => {
    const book = new Book(folder()), reader = new FakeReader()
    devices = new FakeDevices()
    for (const name of ['Lamp', 'Otter', 'Ribbon']) reader.add(name)
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    const delivery = openDelivery({ reader, decisions, devices })
    ;[judged, verdict, tells, asks] = [[], async () => true, undefined, 0]
    const session = {
      ask: async (_: string, { onText }: { onText?: (soFar: string, besideTool: boolean) => void } = {}) => {
        // Asked again it calls its tool, where it has one to call.
        if (++asks > 1 && tells) { await delivery.tell(talk.turn(), { ...tells, words: talk.turn()!.heard }); return { text: '<say></say>', tokens: 1 } }
        const text = `<say>${says.length > 1 ? says.shift()! : says[0]!}</say>`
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
    talk.line({ heard: { id: 'v1', text } })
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
  it.each([['says no', async () => false], ['fails', async () => undefined], ['is slow', () => new Promise<undefined>(() => {})]])('what the model would send all the same, where the word for it %s, is read back first and goes with their yes', async (_, none) => {
    verdict = none; asks = 1; says = ['']; tells = { agents: ['Otter'], message: 'The gate is too small.' }
    expect(await say('Otter says the gate is too small.')).toMatch(/Otter.*gate is too small.*\?/)
    expect(devices.sends).toEqual([])
    tells = undefined
    await say('Yes.')
    expect(devices.sends).toHaveLength(1)
  })
  it('and where it says yes it goes at once', async () => {
    asks = 1; tells = { agents: ['Otter'], message: 'Emojis are out.' }
    await say('Emojis are out for Otter.')
    expect(devices.sends).toHaveLength(1)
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
  // "Không ai được đổi tên tệp hôm nay" was kept as a rule for Chief alone, and none of them heard of it.
  it.each([['No one deploys today.', 'No one deploys today.'], ['Không ai được deploy hôm nay.', 'Không ai deploy hôm nay.']])('an order to all of them is no rule for Chief alone, and goes: "%s"', async (heard, message) => {
    says = ['Got it, noted.']; tells = { agents: ['everyone'], message }
    await say(heard)
    expect(devices.sends).toHaveLength(3)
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
  it('and where it says that again they hear that nothing went', async () => {
    verdict = async () => false
    says = ['Got it, Otter counts them again now.']
    const said = await say('Otter says the count is off.')
    expect(said).toMatch(/Otter/)
    expect(said).not.toMatch(/^(?:Okay|Noted|Got it)/)
    expect(devices.sends).toEqual([])
  })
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
