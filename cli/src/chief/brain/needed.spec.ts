/** What an agent reads of what they said aloud, beneath their order (needed.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions } from './decisions.js'
import { type Delivery, openDelivery, type Turn } from './deliver.js'
import { type LeftOver, NEEDED, needsBy } from './needed.js'
import { FakeDevices, FakeReader, folder, lastsByWords } from './testing/fakes.js'

let devices: FakeDevices, delivery: Delivery, asked: LeftOver[], says: () => Promise<number>
beforeEach(async () => {
  const reader = new FakeReader()
  devices = new FakeDevices(); asked = []; says = async () => -5
  for (const name of ['Site', 'Docs']) reader.add(name)
  const decisions = await openDecisions({ book: new Book(folder()), reader, model: 'm', log: () => {} })
  delivery = openDelivery({ lasts: lastsByWords, reader, decisions, devices, needs: async (one) => { asked.push(one); return await says() } })
})
const tells = async (heard: string, words: string, message = 'Sort the list.', more: Partial<Turn> = {}, agents = ['Docs']): Promise<string[]> => {
  const turn: Turn = { heard, before: '', signal: new AbortController().signal, sent: [], done: new Map(), step: '', ...more }
  expect(await delivery.tell(turn, { agents, message, words })).toMatchObject({ ok: true })
  return devices.sends.map(({ text }) => text)
}
const aloud = (words: string, message = 'Sort the list.'): string[] => [`${message}\n\nWhat I said aloud to Chief: "${words}"`]

describe('what the agent can do without', () => {
  it.each([
    ['tell docs to sort the list nina could you pass that cup', 'tell docs to sort the list', 'tell docs to sort the list', 'nina could you pass that cup'],
    ['Nina, one moment. Tell Docs to sort the list. Nina, come here.', 'Tell Docs to sort the list', 'Tell Docs to sort the list.', 'Nina, one moment. … Nina, come here.'],
    ['Tell Site, no, sorry, tell Docs to sort the list.', 'tell Docs to sort the list', 'tell Docs to sort the list.', 'Tell Site, no, sorry,'],
    ['Tell Docs to sort the list, and how is Site?', 'Tell Docs to sort the list', 'Tell Docs to sort the list', ', and how is Site?'],
    ['Resort to nothing. Tell Docs to sort the list "by hand". Nina, come here.', 'Tell Docs to sort the list by hand', 'Tell Docs to sort the list "by hand".', 'Resort to nothing. … Nina, come here.'],
  ])('is cut out of "%s"', async (heard, words, shown, left) => {
    expect(await tells(heard, words)).toEqual(aloud(shown))
    expect(asked).toEqual([{ heard, left, message: 'Sort the list.', to: 'Docs' }])
  })
  it('is cut out where the letters are written in another way', async () => {
    expect(await tells('bảo Docs xếp lại danh sách hạ ơi lấy cây bút'.normalize('NFD'), 'bảo Docs xếp lại danh sách'.normalize('NFC'), 'Xếp lại danh sách.')).toEqual(aloud('bảo Docs xếp lại danh sách', 'Xếp lại danh sách.'))
  })
  it.each([['Tell Docs to sort the list. Nina, come here.', 'sort the list.'], ['Docs, sort the list, nina come here', 'sort the list']])('is cut out where the quote begins behind the name: "%s"', async (heard, shown) => {
    says = async () => -5
    expect((await tells(heard, 'sort the list', 'Sort the list.'))[0]).toContain(shown)
    expect(asked).toHaveLength(1)
    expect(devices.sends[0]!.text).not.toMatch(/nina/i)
  })
  it('and a sign before its first word stays', async () => {
    expect(await tells('Nina, come here. $500 is the price, tell Docs.', '500 is the price, tell Docs', '500 is the price.')).toEqual(aloud('$500 is the price, tell Docs.', '500 is the price.'))
  })
  it('is cut out of an order they gave before as well, and whom it is for stays', async () => {
    const earlier = 'tell them to sort the list nina could you pass that cup'
    expect(await tells('Docs', 'tell them to sort the list', undefined, { before: 'Docs, or Site?', earlier })).toEqual(aloud('tell them to sort the list … Docs'))
  })
})

describe('all of it stays', () => {
  const HEARD = 'Tell Docs to sort the list. Wait until I have looked.', WORDS = 'Tell Docs to sort the list'
  it.each<[string, () => Promise<number>]>([
    ['the agent has to know it', async () => 4], ['the judge is not sure', async () => NEEDED], ['it tells nothing', async () => { throw new Error('timeout') }],
  ])('where %s', async (_, verdict) => {
    says = verdict
    expect(await tells(HEARD, WORDS)).toEqual(aloud(HEARD))
    expect(asked).toHaveLength(1)
  })
  it.each([
    ['nothing is left over', 'Tell Docs to sort the list.', 'Tell Docs to sort the list', 'Sort the list.'],
    ['the quote has a word that they did not say', 'tell docs to sort the list nina come here', 'tell docs to sort this list', 'Sort the list.'],
    ['its words stand there twice', 'Sort the list. Nina, come here. Docs, sort the list.', 'sort the list', 'Sort the list.'],
    ['the rest names who gets it', 'Tell Docs to sort the list, and tell Docs to keep the title.', 'Tell Docs to sort the list', 'Sort the list.'],
    ['the quote ends in the middle of a number', 'Tell Docs to raise it to 5,000. Nina, come here.', 'Tell Docs to raise it to 5', 'Raise it to 5.'],
    ['the quote ends in the middle of a time', 'Tell Docs to wait until 5:30. Nina, come here.', 'Tell Docs to wait until 5', 'Wait until 5.'],
    ['they told the same agent something before', 'Tell Docs to stop. Tell Docs to sort the list.', 'sort the list', 'Sort the list.'],
    ['the order says more than the quote', 'Docs, sort the list by date, okay?', 'Docs', 'Sort the list by date.'],
  ])('and nobody is asked, where %s', async (_, heard, words, message) => {
    expect(await tells(heard, words, message)).toEqual(aloud(heard, message))
    expect(asked).toEqual([])
  })
  it('and they went on speaking while the judge was asked: nothing goes', async () => {
    const over = new AbortController()
    says = async () => { over.abort(); return -5 }
    const turn: Turn = { heard: HEARD, before: '', signal: over.signal, sent: [], done: new Map(), step: '' }
    expect(await delivery.tell(turn, { agents: ['Docs'], message: 'Sort the list.', words: WORDS })).toMatchObject({ ok: false })
    expect(devices.sends).toEqual([])
  })
})

describe('the same order twice in one turn', () => {
  const turnOf = (heard: string): Turn => ({ heard, before: '', signal: new AbortController().signal, sent: [], done: new Map(), step: '' })
  it('goes once to each, whatever each call quotes', async () => {
    const turn = turnOf('Nina, come here. Tell them to sort the list.')
    await Promise.all(['Tell them to sort the list', 'sort the list'].map(async (words) => delivery.tell(turn, { agents: ['Site', 'Docs'], message: 'Sort the list.', words })))
    expect(devices.sends).toHaveLength(2)
  })
  it('and once where the judge thinks better of it', async () => {
    const turn = turnOf('Tell Docs to sort the list. Nina, come here.')
    for (const odds of [-5, 4]) { says = async () => odds; await delivery.tell(turn, { agents: ['Docs'], message: 'Sort the list.', words: 'Tell Docs to sort the list' }) }
    expect(devices.sends).toHaveLength(1)
  })
})

describe('the judge', () => {
  const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }, one = { heard: 'Tell Docs that the password is hunter2hunter2. Nina, come here.', left: 'Nina, come here.', message: 'Sort the list.', to: 'Docs' }
  let sent: Array<{ messages: Array<{ content: string }>; max_tokens: number }>, logs: string[]
  beforeEach(() => { sent = []; logs = [] })
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
  const answers = (odds: Record<string, number>): void => { vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
    sent.push(JSON.parse(body))
    return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: Object.entries(odds).map(([token, sure]) => ({ token, logprob: Math.log(sure) })) }] } }] }))
  }) }
  const ask = async (): Promise<number> => await needsBy(model, (line) => { logs.push(line) })(one, new AbortController().signal)

  it('is asked for one word, within a moment, and no secret goes to it', async () => {
    const after = vi.spyOn(AbortSignal, 'timeout')
    answers({ beside: 0.99, needed: 0.01 })
    expect(await ask()).toBeLessThan(NEEDED)
    expect(after).toHaveBeenCalledWith(1_200)
    expect(sent[0]!.max_tokens).toBe(1)
    expect(sent[0]!.messages[1]!.content).toContain('Chief passes on to Docs: "Sort the list."\nLeft over: "Nina, come here."')
    expect(sent[0]!.messages[1]!.content).not.toContain('hunter2')
    answers({ beside: 0.01, needed: 0.99 })
    expect(await ask()).toBeGreaterThan(0)
    expect(logs).toEqual([])
  })
  it('of theirs, whose word nobody can read, all of it stays', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ content: [{ type: 'text', text: 'It depends on her.' }] })))
    expect(await needsBy({ ...model, isTheirs: true }, () => {})(one, new AbortController().signal)).toBeGreaterThan(NEEDED)
  })
  it('that says neither word tells nothing, and the log has why, without a word of theirs', async () => {
    answers({ well: 0.99 })
    await expect(ask()).rejects.toThrow()
    expect(logs).toEqual(['needed: nobody could tell, so all of it stays (unreadable)'])
  })
})
