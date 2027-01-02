/** The second model server beside the first: when it is asked, whose answer counts, and when the first is left alone (away.ts). */
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openAway, type Away } from './away.js'
import { effectOf, guardOf } from './effect.js'
import { fitOf } from './fits.js'
import { chancesOf, isCutOff, LookFailed, sawLine, type LookAccess } from './reason.js'
import { readsAs } from './reads.js'
import { toWhom } from './toWhom.js'

type Does = (response: ServerResponse) => void
let servers: Server[], does: { first: Does; second: Does }, got: Array<{ at: 'first' | 'second'; model: string }>, stopped: string[], time: number, away: Away, gone: number, access: LookAccess
const says = (word: string, after = 0, sure = 1): Does => (response) => { setTimeout(() => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: [{ token: word, logprob: Math.log(sure) }, ...(sure < 1 ? [{ token: word === 'yes' ? 'no' : 'yes', logprob: Math.log(1 - sure) }] : [])] }] } }] })), after) }
const nothing: Does = () => {}
const fails = (status: number): Does => (response) => { response.writeHead(status).end() }

beforeEach(async () => {
  got = []; stopped = []; time = gone = 0; servers = []
  does = { first: says('yes'), second: says('no') }
  const open = async (at: 'first' | 'second'): Promise<string> => {
    const server = createServer((request, response) => {
      let body = ''
      request.on('data', (part) => { body += part }).on('end', () => { got.push({ at, model: (JSON.parse(body) as { model: string }).model }); does[at](response) })
      response.on('close', () => { if (!response.writableFinished) stopped.push(at) })
    })
    servers.push(server)
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }
  away = openAway({ now: () => time, gone: () => { gone++ } })
  access = { baseUrl: await open('first'), model: 'one', key: async () => 'k', instead: { baseUrl: await open('second'), model: 'two', away } }
})
afterEach(async () => { for (const server of servers) { server.closeAllConnections(); await new Promise((done) => server.close(done)) } })
/** Waited for so long, the second is asked at half of that. */
const TIME = 200
const ask = async (signal = new AbortController().signal, timeoutMs = TIME, isToSend?: true): Promise<string> => {
  const [yes] = await chancesOf({ system: 's', text: 't', access, words: ['yes', 'no'], timeoutMs, signal, ...(isToSend && { isToSend }) })
  return yes! > 0.5 ? 'first' : 'second'
}
const at = (): string[] => got.map((one) => one.at)

describe('a small question', () => {
  it('is asked of the first alone while that answers', async () => {
    expect([await ask(), got, gone]).toEqual(['first', [{ at: 'first', model: 'one' }], 0])
  })

  it('is asked of the second beside a first that says nothing; its answer counts, and the first is stopped', async () => {
    does.first = nothing
    expect([await ask(), got]).toEqual(['second', [{ at: 'first', model: 'one' }, { at: 'second', model: 'two' }]])
    await expect.poll(() => stopped).toEqual(['first'])
  })

  // Each has a line of its own from which on it is sure (talk.ts SURELY_ROOMS).
  it.each([['first', () => {}, 0], ['second', () => { does.first = fails(500) }, 1]] as const)('whom words are for tells which of the two said it: the %s', async (_, before, seconds) => {
    does.second = says('room'); does.first = says('room'); before()
    let bySecond = 0
    expect(await toWhom({ heard: 'the blue ones, over there', past: [] }, access, new AbortController().signal, () => { bySecond++ })).toBeLessThan(0)
    expect(bySecond > 0 ? 1 : 0).toBe(seconds)
  })

  describe('where the second refuses whatever it is asked (400)', () => {
    let rests: Away, told: string[]
    const none: Does = (response) => { response.writeHead(400).end('{"error":{"message":"The input is longer than this model\'s limit of 1 tokens."}}') }
    beforeEach(() => {
      told = []
      rests = openAway({ now: () => time, gone: (why) => { told.push(`second ${why}`) } })
      access.instead = { ...access.instead!, rests }
      does.second = none
    })

    it('the first has all the time there is, and the second is not asked for a minute', async () => {
      does.first = says('yes', 130)
      expect([await ask(), at()]).toEqual(['first', ['first', 'second']])
      expect([await ask(), at().length, told]).toEqual(['first', 3, ['second 400:server']])
      time += 61_000
      expect([await ask(), at().length]).toEqual(['first', 5])
    })

    it('the first too, where it was away, and by its word it is back', async () => {
      away.failed()
      does.first = says('yes', 700)
      expect([await ask(undefined, 1_500), at()]).toEqual(['first', ['first', 'second']])
      expect(away.is()).toBe(false)
      away.failed()
      expect([await ask(undefined, 1_500), at().length, away.is()]).toEqual(['first', 3, false])
    })

    it('where the first fails as well it is told why, once, and at once', async () => {
      away = access.instead!.away = openAway({ now: () => time, gone: (why) => { told.push(`first ${why}`) } })
      does.first = fails(503)
      await expect(ask()).rejects.toThrow(LookFailed)
      await expect(ask()).rejects.toThrow(LookFailed)
      expect([told, at()]).toEqual([['first 503', 'second 400:server'], ['first', 'second', 'first']])
    })
  })

  it('is answered by whichever comes first, and the second is stopped', async () => {
    does = { first: says('yes', 150), second: nothing }
    expect([await ask(undefined, 400), at()]).toEqual(['first', ['first']])
    does.first = says('yes', 260)
    expect([await ask(undefined, 400), at()]).toEqual(['first', ['first', 'first', 'second']])
    await expect.poll(() => stopped).toEqual(['second'])
  })

  /** The first says nothing twice in a row. */
  const leave = async (): Promise<void> => {
    does.first = nothing
    for (let n = 0; n < 2; n++) { expect(await ask()).toBe('second'); time++ }
    expect([away.is(), gone]).toEqual([true, 1])
    got.length = 0
  }

  describe('once the first said nothing twice in a row', () => {
    it('goes to both at once, and the second\'s answer is there as soon as it was alone', async () => {
      await leave()
      const since = performance.now()
      expect(await ask(undefined, 4_000)).toBe('second')
      expect(performance.now() - since).toBeLessThan(500)
      expect(at().sort()).toEqual(['first', 'second'])
    })

    // The second judges worse, and is believed only where it is sure: alone for a minute it had ordinary orders asked back (2026-12-31).
    it('is answered by the first where the second is not sure', async () => {
      await leave()
      does = { first: says('yes', 50), second: says('no', 0, 0.9) }
      expect([await ask(undefined, 4_000, true), away.is()]).toEqual(['first', false])
    })

    it('has the first back with its first answer, also one that comes behind the second\'s', async () => {
      await leave()
      does.first = says('yes', 100)
      expect(await ask(undefined, 4_000)).toBe('second')
      await expect.poll(() => away.is()).toBe(false)
      got.length = 0
      expect([await ask(undefined, 4_000), at()]).toEqual(['first', ['first']])
    })

    it.each([['answers', says('no')], ['is not sure', says('no', 0, 0.9)], ['refuses', fails(500)]])('is no sign of a line that is down where the first alone is not found and the second %s', async (_, second) => {
      await leave()
      does.second = second
      servers[0]!.closeAllConnections()
      await new Promise((done) => servers[0]!.close(done))
      // Its key takes as long as a name that is looked for: the second has answered by then.
      let n = 0
      access.key = async () => { if (n++ === 1) await new Promise((done) => setTimeout(done, 100)); return 'k' }
      await ask(undefined, 4_000, true).catch(() => {})
      await new Promise((done) => setTimeout(done, 150))
      expect(isCutOff()).toBe(false)
    })

    it('is a sign of it where neither is found', async () => {
      await leave()
      for (const server of servers) { server.closeAllConnections(); await new Promise((done) => server.close(done)) }
      // The first is the last to fail.
      let n = 0
      access.key = async () => { if (n++ === 1) await new Promise((done) => setTimeout(done, 100)); return 'k' }
      await expect(ask(undefined, 4_000)).rejects.toThrow(new LookFailed('unreachable'))
      expect(isCutOff()).toBe(true)
      sawLine()
    })

    it('fails as the second did where both refuse', async () => {
      await leave()
      does = { first: fails(500), second: fails(401) }
      await expect(ask(undefined, 4_000)).rejects.toThrow(new LookFailed('refused', undefined, '401'))
    })

    it('waits half a second for a first that still says nothing, and no longer', async () => {
      await leave()
      does.second = says('no', 0, 0.9)
      const since = performance.now()
      await expect(ask(undefined, 4_000, true)).rejects.toThrow(new LookFailed('unreadable'))
      expect(performance.now() - since).toBeLessThan(900)
      expect(away.is()).toBe(true)
      await expect.poll(() => stopped.filter((one) => one === 'first')).toHaveLength(3)
    })

    it('is over at once where whoever asked wants it no more', async () => {
      await leave()
      does.second = nothing
      const stop = new AbortController(), asks = ask(stop.signal, 4_000), since = performance.now()
      await expect.poll(() => got.length).toBe(2)
      stop.abort()
      await expect(asks).rejects.toThrow(new LookFailed('cancelled'))
      expect(performance.now() - since).toBeLessThan(500)
    })

    it('is asked of the first alone again after a minute', async () => {
      await leave()
      time += 60_000
      does.first = says('yes')
      expect([await ask(), at()]).toEqual(['first', ['first']])
    })
  })

  it('many of one moment count as one', async () => {
    does.first = nothing
    expect(await Promise.all([ask(), ask(), ask()])).toEqual(['second', 'second', 'second'])
    expect(away.is()).toBe(false)
  })

  // Ours judges worse: what sends something has to be sure there, and the first is waited for meanwhile.
  it('of what sends something the second is believed only where it is sure', async () => {
    does = { first: says('yes', 260), second: says('no', 0, 0.9) }
    expect(await ask(undefined, 400)).toBe('second')
    expect(await ask(undefined, 400, true)).toBe('first')
    does.second = says('no', 0, 0.96)
    expect(await ask(undefined, 400, true)).toBe('second')
    does = { first: nothing, second: says('no', 0, 0.9) }
    await expect(ask(undefined, TIME, true)).rejects.toThrow(LookFailed)
    // The first is as sure as ever.
    does.first = says('yes', 0, 0.6)
    time += 60_000
    expect(await ask(undefined, TIME, true)).toBe('first')
  })

  it.each<[string, () => void]>([['is refused', () => { does.first = fails(500) }], ['finds nobody', () => { access.baseUrl = 'http://127.0.0.1:1' }]])('goes to the second at once where it %s, and for a minute', async (_, breaks) => {
    breaks()
    expect([await ask(undefined, 5_000), away.is(), gone]).toEqual(['second', true, 1])
  })

  it.each<[string, string, () => Promise<unknown>, unknown]>([
    ['whether it is what they want', 'so', () => fitOf({ past: [], said: 'Tell Docs to stop.', to: 'Docs', message: 'Stop.' }, access, new AbortController().signal), 'so'],
    ['what their answer is', 'own', () => readsAs({ d: { question: 'Print it?', options: ['Yes', 'No'], spoken: 'Print it?' }, since: [], heard: 'the blue one' }, access, new AbortController().signal), expect.anything()],
    ['whether something protects less', 'plain', () => guardOf({ chosen: 'Turn the light on.' }, access, new AbortController().signal), false],
    ['whether it can be taken back', 'undo', () => effectOf({ chosen: 'Turn the light on.' }, access, new AbortController().signal), expect.any(Number)],
  ])('so it is with %s', async (_, word, asks, is) => {
    does.first = fails(500)
    // The rest of the odds has to be of that question's own words.
    const other = { so: 'against', own: 'else', plain: 'loosens', undo: 'never' }[word]!
    does.second = (response) => { response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: [{ token: word, logprob: Math.log(0.9) }, { token: other, logprob: Math.log(0.1) }] }] } }] })) }
    expect(await asks()).toBeUndefined()
    does.second = (response) => { response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: [{ token: word, logprob: Math.log(0.99) }, { token: other, logprob: Math.log(0.01) }] }] } }] })) }
    expect(await asks()).toEqual(is)
  })

  it('that the first answers with none of its words is not asked of the second: that is an answer', async () => {
    does.first = says('perhaps')
    await expect(ask(undefined, 5_000)).rejects.toThrow(new LookFailed('unreadable'))
    expect([at(), away.is()]).toEqual([['first'], false])
  })

  it.each<[string, () => Does]>([['a word', () => says('yes')], ['none of its words', () => says('perhaps')]])('between two silences %s of the first counts, and it is asked on', async (_, between) => {
    for (const it of [nothing, between(), nothing]) { does.first = it; await ask().catch(() => {}) }
    expect(away.is()).toBe(false)
  })

  it('a silence from before it failed does not count behind that', async () => {
    does.first = nothing
    const slow = ask()
    await expect.poll(() => got.length).toBe(1)
    does.first = fails(500)
    await ask()
    await slow
    time += 60_000
    does.first = nothing
    await ask()
    expect(away.is()).toBe(false)
  })

  it('a key that has to be fetched is no silence of the server', async () => {
    let n = 0
    // Longer than the second is waited for with; the next that asks for it has it.
    access.key = async () => { if (n++ % 2 === 0) await new Promise((done) => setTimeout(done, TIME * 1.2)); return 'k' }
    for (let i = 0; i < 3; i++) expect(await ask(undefined, TIME * 2)).toBe('first')
    expect([away.is(), at()]).toEqual([false, ['first', 'first', 'first']])
  })

  it('that has longer than two seconds has the second beside it after one', async () => {
    does.first = nothing
    const since = Date.now()
    expect(await ask(undefined, 5_000)).toBe('second')
    expect(Date.now() - since).toBeLessThan(2_000)
  })

  it('fails in its time where both say nothing, and fails as the first did where both refuse', async () => {
    does = { first: nothing, second: nothing }
    await expect(ask()).rejects.toThrow(new LookFailed('timeout'))
    does = { first: fails(500), second: fails(500) }
    await expect(ask()).rejects.toThrow(new LookFailed('model', undefined, '500'))
  })

  it('says nothing of the first where whoever asked wants it no more', async () => {
    does.first = nothing
    for (let n = 0; n < 3; n++) {
      const stop = new AbortController(), asks = ask(stop.signal, 5_000)
      await expect.poll(() => got.length).toBe(n + 1)
      stop.abort()
      await expect(asks).rejects.toThrow(new LookFailed('cancelled'))
      time++
    }
    expect([away.is(), at()]).toEqual([false, ['first', 'first', 'first']])
  })
})
