/** What Chief says to an order that it sent nothing of: what is so is heard, and what sounds as if it went is not. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { unclaimed, type Claimed } from './claims.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

describe('whether a sentence claims that an order went', () => {
  const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }
  let sent: Array<{ messages: Array<{ content: string }>; max_tokens: number }>, status: number
  /** The word for a sentence, and how sure the model is of it. */
  let word: (sentence: string) => [string, number]
  beforeEach(() => {
    [sent, status, word] = [[], 200, () => ['open', 0.99]]
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
      const asked = JSON.parse(body), [is, sure] = word(/wants to say: "(.*)"/.exec(asked.messages[1].content)![1]!), other = { open: 'sent', sent: 'open' }[is] ?? 'the'
      sent.push(asked)
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: [{ token: is, logprob: Math.log(sure) }, { token: other, logprob: Math.log(1 - sure) }] }] } }] }), { status })
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const ask = (...sentences: string[]) => unclaimed({ ordered: 'paint the fence blue', sentences }, model, new AbortController().signal)

  it('gives the model their order and one sentence, and asks for one word', async () => {
    await ask('The fence is still red.')
    expect(sent).toHaveLength(1)
    expect(sent[0]!.max_tokens).toBe(1)
    expect(sent[0]!.messages[1]!.content).toBe('They ordered: "paint the fence blue"\nChief wants to say: "The fence is still red."')
  })
  it('keeps what claims nothing, each by itself, in its order', async () => {
    word = (one) => one.startsWith('Blue') ? ['sent', 0.9] : ['open', 0.9]
    expect(await ask('The fence is still red.', 'Blue it is.', 'Painter wrote that at noon.')).toEqual(['The fence is still red.', 'Painter wrote that at noon.'])
  })
  it('and nothing where nobody could say: an error, another word, no answer', async () => {
    status = 500
    expect(await ask('The fence is still red.')).toEqual([])
    status = 200
    word = () => ['well', 0.99]
    expect(await ask('The fence is still red.')).toEqual([])
    vi.stubGlobal('fetch', async () => { throw new TypeError('no way there') })
    expect(await ask('The fence is still red.')).toEqual([])
  })
})

describe('an order that nothing was sent of', () => {
  let devices: FakeDevices, decisions: Decisions, talk: Talk, says: string[], judged: Claimed[]
  beforeEach(async () => {
    const book = new Book(folder()), reader = new FakeReader()
    devices = new FakeDevices()
    for (const name of ['Harbor map', 'Docs']) reader.add(name)
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    const delivery = openDelivery({ reader, decisions, devices })
    judged = []
    // It calls no tool, however often it is asked.
    const session = { ask: async () => ({ text: `<say>${says.length > 1 ? says.shift()! : says[0]!}</say>`, tokens: 1 }), close: async () => {} }
    talk = openTalk({
      book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {},
      claims: async (asked) => { judged.push(asked); return asked.sentences.filter((one) => !one.startsWith('Blue')) },
    })
  })
  afterEach(async () => { await talk.close(); decisions.stop() })
  const say = async (text: string): Promise<string> => {
    const from = devices.clips.length
    talk.line({ heard: { id: 'v1', text } })
    await devices.until(() => devices.clips.length > from)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.slice(from).map(({ text }) => text).join(' ')
  }

  it('says that its agent has done it already, once the model was asked again and sends nothing', async () => {
    says = ['Harbor map already put the pier on the map at ten to eight.']
    expect(await say('tell Harbor map to add the pier')).toBe('Harbor map already put the pier on the map at ten to eight.')
    expect(judged).toEqual([{ ordered: 'tell Harbor map to add the pier', sentences: ['Harbor map already put the pier on the map at ten to eight.'] }])
    expect(devices.sends).toEqual([])
  })
  it('and nothing that sounds as if it went', async () => {
    says = ['Blue it is.']
    expect(await say('tell Docs to make the title blue')).toBe('I didn\'t send "tell Docs to make the title blue". Could you say the whole message again?')
    says = ['Blue it is. The title is red so far.']
    expect(await say('tell Docs to make the title blue')).toBe('The title is red so far.')
    expect(devices.sends).toEqual([])
  })
})
