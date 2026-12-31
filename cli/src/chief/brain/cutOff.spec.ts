/** The network is away: they hear that, and that nothing was sent, and are not asked to say it again into nothing. */
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openDoor, PASS } from './door.js'
import { openNotes } from './notes.js'
import { isCutOff, reason, sawLine } from './reason.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

describe('what they hear of it', () => {
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, docs: ChiefAgent
  let isCut: boolean, voices: number, odds: number | undefined, isTheirs: boolean, answer: () => Promise<string>
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  const say = async (text: string, ms = 100): Promise<string> => { const from = devices.clips.length; talk.line({ heard: { id: `v${++voices}`, text } }); await pass(ms); return devices.clips.slice(from).map((clip) => clip.text).join(' ') }
  const slowly = (ms: number) => new Promise((done) => { setTimeout(done, ms) })
  const fails = async (): Promise<string> => { throw new SessionFailed('model', true) }
  const start = async (): Promise<void> => {
    vi.useFakeTimers({ now: new Date(2026, 11, 29, 15, 0) })
    const book = new Book(folder())
    reader = new FakeReader(); devices = new FakeDevices(); voices = 0; isCut = true; odds = 4; answer = fails
    reader.add('Site'); docs = reader.add('Docs')
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    const session: Session = { close: async () => {}, ask: async () => { const out = await answer(); return { text: out, tokens: 1, run: { out, ms: 1 } } } }
    talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {}, whom: async () => odds, isCutOff: () => isCut, claims: async ({ sentences }) => (isCut ? [] : [...sentences]), isTheirs })
    decisions.follow(() => talk.changed())
    talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
    talk.line({ touch: 'talk' }); await pass(50)
  }
  const put = async (): Promise<Decision> => {
    const d = decisions.add({ kind: 'design', agent: docs.id, message: reader.write(docs, 'agent', 'Open the beta tonight?').n, question: 'Open the beta tonight?', options: ['Yes, open it', 'Keep it closed'], facts: [], spoken: 'Open the beta tonight?', pick: 0, yes: 0, no: 1, why: 'x' })
    talk.line({ touch: 'next', decision: d.id }); await pass(500)
    return d
  }
  beforeEach(async () => { isTheirs = false; await start() })
  afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })

  it.each([['tell them to go', "I'm offline just now. Nothing was sent."], ['bảo tụi nó làm tiếp đi', 'Chief đang mất mạng. Chưa gửi gì cả.']])('of an order: "%s"', async (words, said) => {
    const heard = await say(words)
    expect(heard.endsWith(said), heard).toBe(true)
    expect(heard).not.toMatch(/\?|again|Nói lại/)
    expect(devices.sends).toEqual([])
    // Once, and not a second time by itself.
    const { length } = devices.clips
    await pass(20_000)
    expect(devices.clips).toHaveLength(length)
  })
  it.each([['what is Chief for', "I'm offline just now."], ['Chief để làm gì vậy?', 'Chief đang mất mạng.']])('of a question nothing would have been sent: "%s"', async (words, said) => {
    const heard = await say(words)
    expect(heard.endsWith(said), heard).toBe(true)
  })
  it('what they were asked is still before them, and their yes goes once the line is there', async () => {
    const d = await put()
    expect(await say('yes for the US first')).toMatch(/I'm offline just now\. Nothing was sent\.$/)
    expect(decisions.get(d.id)!.how).toBeUndefined()
    isCut = false
    // Something else was said in between: it is put to them by its name first.
    expect(await say('Yes.')).toMatch(/beta/)
    await say('Yes.')
    expect(devices.sends).toMatchObject([{ agentId: docs.id }])
  })
  it.each(['good, let it run', 'tell Site to wait until Monday'])('right after a sending it is not said as if that had not gone: "%s"', async (words) => {
    await put(); await say('Yes.')
    expect(devices.sends).toHaveLength(1)
    const heard = await say(words)
    expect(heard).toMatch(/I'm offline just now\./)
    expect(heard).not.toMatch(/Nothing was sent|\?/)
  })
  it('a model of their own that answers, and does nothing, is there, though ours is not', async () => {
    await talk.close(); decisions.stop(); isTheirs = true; await start()
    expect(await say('what is Chief for')).toMatch(/your Talk model/)
    answer = async () => '<say>I sent it.</say>'
    expect(await say('tell them to go')).toMatch(/Could you say the whole message again\?$/)
  })
  it('to words that may be somebody else\'s nothing is said', async () => {
    await say('what is Chief for')
    odds = -6
    expect(await say("I'll call you back in ten minutes, mum")).toBe('')
  })
  it('a model that is there and fails, or is slow, is not told as that', async () => {
    isCut = false
    expect(await say('tell them to go')).toMatch(/Could you say the whole message again\?$/)
    answer = async () => { await slowly(24_000); throw new SessionFailed('timeout', true) }
    expect(await say('what is Chief for', 30_000)).toMatch(/I can't think right now/)
  })
})

describe('how it is known', () => {
  const closing: Array<() => Promise<unknown>> = []
  const serves = async (answers: RequestListener): Promise<string> => {
    const server = createServer(answers)
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    closing.push(() => { server.closeAllConnections(); return new Promise((done) => server.close(done)) })
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }
  /** A port that nobody listens at any more. */
  const nobody = async (): Promise<string> => { const url = await serves(() => {}); await closing.pop()!(); return url }
  const gone = (code: string): Error => new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code }) })
  const look = (baseUrl: string, more: object = {}): Promise<unknown> => reason({ system: 's', text: 't', access: { baseUrl, model: 'm', key: async () => 'made-up', ...more }, thinking: 0, maxTokens: 8, timeoutMs: 300 }).catch(() => undefined)
  beforeEach(() => sawLine())
  afterEach(async () => { sawLine(); for (const close of closing.splice(0)) await close() })

  it.each(['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNREFUSED', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'])('%s: nobody was reached', (code) => {
    sawLine(gone(code))
    expect(isCutOff()).toBe(true)
    sawLine()
    expect(isCutOff()).toBe(false)
  })
  it('one that breaks off was there', () => {
    sawLine(gone('UND_ERR_SOCKET')); sawLine(new Error('anything'))
    expect(isCutOff()).toBe(false)
  })
  it('it says nothing of half a minute later', () => {
    vi.useFakeTimers(); sawLine(gone('ENOTFOUND')); vi.advanceTimersByTime(30_000)
    expect(isCutOff()).toBe(false)
    vi.useRealTimers()
  })
  it('by a judge\'s call, until one is answered, be it with an error; not by a slow one, nor by a model of their own', async () => {
    const errs = await serves((_, response) => { response.writeHead(500).end() }), slow = await serves(() => {})
    const NOBODY = await nobody()
    await look(NOBODY, { isTheirs: true })
    expect(isCutOff()).toBe(false)
    await look(slow)
    expect(isCutOff()).toBe(false)
    await look(NOBODY)
    expect(isCutOff()).toBe(true)
    await look(errs)
    expect(isCutOff()).toBe(false)
  })
  it('by the talk\'s own, through its door, and not where that model is their own', async () => {
    const there = await serves((_, response) => { response.writeHead(200).end('{}') })
    const ask = async (baseUrl: string, heard?: () => void): Promise<void> => {
      const door = await openDoor({ baseUrl, isPlain: () => false, log: () => {}, ...(heard && { heard }) })
      closing.push(door.close)
      await fetch(`${door.url}/v1/messages`, { method: 'POST', headers: { [PASS]: door.pass }, body: '{}' })
    }
    const NOBODY = await nobody()
    await ask(NOBODY, () => {})
    expect(isCutOff()).toBe(false)
    await ask(NOBODY)
    expect(isCutOff()).toBe(true)
    await ask(there)
    expect(isCutOff()).toBe(false)
  })
})
