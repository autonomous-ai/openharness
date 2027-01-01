import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isCutOff, isLimited, sawLine, untilFree } from './reason.js'
import { accessOf, openDoor, openMindDoor, openTalkDoor, PASS, type Door } from './door.js'

let model: Server, door: Door, isPlain: boolean, answers: (request: IncomingMessage, response: ServerResponse) => void
let got: Array<{ url: string; headers: IncomingMessage['headers']; body: string }>, logged: string[]

beforeEach(async () => {
  got = []; logged = []; isPlain = false
  answers = (_, response) => { response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}') }
  model = createServer(async (request, response) => {
    let body = ''
    for await (const part of request) body += part
    got.push({ url: request.url!, headers: request.headers, body })
    answers(request, response)
  })
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done))
  door = await openDoor({ baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/way`, isPlain: () => isPlain, log: (line) => logged.push(line) })
})
afterEach(async () => { await door.close(); model.closeAllConnections(); await new Promise((done) => model.close(done)) })

const asked = { model: 'm', stream: true, tools: [{ name: 'tell' }], messages: [{ role: 'user', content: 'ngày mai thì sao?' }] }
const ask = (path = '/v1/messages?beta=true', more: RequestInit = {}) => fetch(`${door.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'a made-up key', 'anthropic-version': '1', [PASS]: door.pass }, body: JSON.stringify(asked), ...more })

describe('between Talk and the model', () => {
  it('passes a request on as it came', async () => {
    expect(await (await ask()).json()).toEqual({ ok: true })
    expect(got[0]).toMatchObject({ url: '/way/v1/messages?beta=true', body: JSON.stringify(asked), headers: { 'x-api-key': 'a made-up key', 'anthropic-version': '1', host: `127.0.0.1:${(model.address() as AddressInfo).port}` } })
  })

  it('takes its own key alone, and gives it on to nobody', async () => {
    await (await ask()).text()
    expect(got[0].headers).not.toHaveProperty(PASS)
    got = []
    const heard: string[] = [], at = `http://127.0.0.1:${(model.address() as AddressInfo).port}`, asks: string[] = []
    const ours = createServer((request, response) => { asks.push(request.url!); response.writeHead(200).end('ours') })
    await new Promise<void>((done) => ours.listen(0, '127.0.0.1', done))
    const one = await openDoor({ baseUrl: at, instead: { baseUrl: `http://127.0.0.1:${(ours.address() as AddressInfo).port}`, model: 'our own' }, isPlain: () => false, heard: (how) => heard.push(how), log: (line) => logged.push(line) })
    answers = (_, response) => { response.writeHead(401).end('no') }
    for (const headers of [{}, { [PASS]: '' }, { [PASS]: 'another' }, { [PASS]: door.pass }, { 'x-api-key': one.pass }, { authorization: `Bearer ${one.pass}` }] as Array<Record<string, string>>) {
      for (const path of ['/v1/messages', '/v1/models']) expect((await fetch(`${one.url}${path}`, { method: 'POST', headers, body: JSON.stringify(asked) })).status, JSON.stringify(Object.keys(headers))).toBe(401)
    }
    expect([got, asks, heard, logged]).toEqual([[], [], [], []])
    // And its own is taken as before, after all of those.
    answers = (_, response) => { response.writeHead(200).end('theirs') }
    expect(await (await fetch(`${one.url}/v1/messages`, { method: 'POST', headers: { [PASS]: one.pass }, body: JSON.stringify(asked) })).text()).toBe('theirs')
    await expect.poll(() => [asks, heard]).toEqual([['/v1/messages'], ['took']])
    await one.close(); ours.closeAllConnections(); await new Promise((done) => ours.close(done))
  })

  it('tells who watches where the day is used up, and not where it is only busy', async () => {
    let told: number | undefined
    const one = await openDoor({ baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}`, isPlain: () => false, usedUp: (until) => { told = until && Math.round((until - Date.now()) / 60_000) }, log: () => {} })
    const asks = async (after: string) => { answers = (_, response) => { response.writeHead(429, { 'retry-after': after }).end('{}') }; const its = await fetch(`${one.url}/v1/messages`, { method: 'POST', headers: { [PASS]: one.pass }, body: JSON.stringify(asked) }); await its.text(); return [its.status, told] }
    expect(await asks('30')).toEqual([429, undefined])
    expect(await asks('47927')).toEqual([429, 799])
    await one.close()
  })

  // Claude Code tried it again for 20 s, and they heard the truth after 25 (2027-01-01).
  it.each<[string, Record<string, string>, string, string | null, unknown[], string]>([
    ['longer than they wait', { 'retry-after': '20' }, 'limit per minute', 'false', [], 'the limit of a minute, 20 s to wait'],
    ['for a moment', { 'retry-after': '2' }, 'limit per minute', null, [], 'the limit of a minute, 2 s to wait'],
    ['for its credit', {}, 'insufficient_quota', 'false', ['refused'], 'the credit, no wait named'],
    ['for the day, by its words alone', {}, 'tokens per day', 'false', ['a day'], 'the limit of a day, no wait named'],
  ])('a refusal %s is given on so that it is left or tried again, and its kind alone is logged', async (_, headers, words, retry, out, said) => {
    const told: unknown[] = [], SECRET = 'org-of-somebody'
    answers = (_request, response) => { response.writeHead(429, headers).end(`{"error":"${words} ${SECRET}"}`) }
    const at = `http://127.0.0.1:${(model.address() as AddressInfo).port}`, talk = await openTalkDoor({ baseUrl: `${at}/ours`, model: 'our own', key: async () => 'k', keyHelper: 'x', minds: { talk: { baseUrl: `${at}/first`, model: 'another', isOurs: true } } }, { isPlain: () => false, usedUp: (until) => { told.push(until === undefined ? 'refused' : 'a day') }, log: (line) => { logged.push(line) } })
    const its = await fetch(`${talk.model.baseUrl}/v1/messages`, { method: 'POST', headers: { [PASS]: talk.model.pass }, body: JSON.stringify(asked) })
    expect([its.status, its.headers.get('x-should-retry'), told, await its.text()]).toEqual([429, retry, out, `{"error":"${words} ${SECRET}"}`])
    expect([isLimited(), logged.join('\n')]).toEqual([true, expect.stringContaining(`door: the model of the talk does not answer (429: ${said}): ours does`)])
    expect(logged.join('\n')).toContain(`door: ours refuses (429: ${said})`)
    expect(logged.join('\n')).not.toMatch(/org-of|127\.0\.0\.1/)
    answers = (_request, response) => { response.writeHead(200).end('{}') }
    await (await fetch(`${talk.model.baseUrl}/v1/messages`, { method: 'POST', headers: { [PASS]: talk.model.pass }, body: JSON.stringify(asked) })).text()
    expect(isLimited()).toBe(false)
    await talk.close()
  })

  // fetch takes x-api-key along a redirect to another host (it drops only authorization): the key would be that host's.
  it('follows no redirect, so its key reaches no other host', async () => {
    const other = createServer((request, response) => { got.push({ url: `other:${request.url}`, headers: request.headers, body: '' }); response.writeHead(200).end('{}') })
    await new Promise<void>((done) => other.listen(0, '127.0.0.1', done))
    answers = (_, response) => { response.writeHead(307, { location: `http://127.0.0.1:${(other.address() as AddressInfo).port}/v1/messages` }).end() }
    expect((await ask()).status).toBeGreaterThanOrEqual(500)
    expect(got.map(({ url }) => url)).toEqual(['/way/v1/messages?beta=true'])
    other.closeAllConnections(); await new Promise((done) => other.close(done))
  })

  it('gives no tool to choose where the answer is to come from what was given', async () => {
    isPlain = true
    await (await ask()).text()
    expect(JSON.parse(got[0].body)).toEqual({ ...asked, tool_choice: { type: 'none' } })
    // Counting is no asking.
    await (await ask('/v1/messages/count_tokens')).text()
    expect(got[1].body).toBe(JSON.stringify(asked))
  })

  it('lets no key through, and leaves what names a thing as it is', async () => {
    const key = `shop_${'a1b2c3d4'.repeat(4)}`, id = `toolu_${'a1b2c3d4'.repeat(4)}`, said = (text: string) => ({
      ...asked, system: [{ type: 'text', text: `The notes say: ${text}` }],
      messages: [{ role: 'user', content: `use ${text}, "please"` }, { role: 'assistant', content: [{ type: 'tool_use', id, name: 'tell', input: { words: `it is ${text}` } }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] }],
    })
    for (const path of ['/v1/messages', '/v1/messages', '/v1/messages/count_tokens']) await (await ask(path, { body: JSON.stringify(said(key)) })).text()
    expect(got.map(({ body }) => JSON.parse(body) as unknown)).toEqual([said('[secret]'), said('[secret]'), said('[secret]')])
  })

  it('gives on each piece of an answer as it comes', async () => {
    let more = (): void => {}
    answers = (_, response) => { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('data: one\n\n'); more = () => response.end('data: two\n\n') }
    const response = await ask(), reader = response.body!.getReader()
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: one\n\n')
    more()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: two\n\n')
    expect((await reader.read()).done).toBe(true)
  })

  it('an answer is over with its last event, though the model holds the line open, which the next request goes by', async () => {
    const ports: Array<number | undefined> = [], cut: boolean[] = []
    answers = (request, response) => {
      ports.push(request.socket.remotePort)
      response.once('close', () => cut.push(!response.writableFinished))
      response.writeHead(200, { 'content-type': 'text/event-stream' }).write('event: content_block_delta\ndata: {"delta":{"text":"event: message_stop"}}\n\n')
      response.write('event: message_st')
      setTimeout(() => response.write('op\ndata: {"type":"message_stop"}\n\n'), 20)
      setTimeout(() => response.end(), 400)
    }
    for (const nth of [1, 2]) {
      const began = performance.now(), text = await (await ask()).text()
      expect(text).toMatch(/message_stop"\}\n\n$/)
      expect(performance.now() - began).toBeLessThan(300)
      await expect.poll(() => cut).toEqual(Array(nth).fill(false))
    }
    expect(new Set(ports).size).toBe(1)
  })

  it('tells of a key that the model refuses', async () => {
    answers = (_, response) => { response.writeHead(401).end('{"error":"no"}') }
    const response = await ask()
    expect([response.status, await response.text()]).toEqual([401, '{"error":"no"}'])
  })

  it('stops the model where Claude Code stops the turn', async () => {
    const over = new AbortController(), gone = new Promise<void>((done) => { answers = (request, response) => { response.writeHead(200); response.write('a word'); response.once('close', () => { if (!response.writableEnded) done() }) } })
    const response = await ask(undefined, { signal: over.signal })
    await response.body!.getReader().read()
    over.abort()
    await gone
    expect(logged).toEqual([])
  })

  it('says so where nobody is there, and answers nobody else', async () => {
    const elsewhere = await openDoor({ baseUrl: 'http://127.0.0.1:1', isPlain: () => false, log: (line) => logged.push(line) })
    expect((await fetch(`${elsewhere.url}/v1/messages`, { method: 'POST', headers: { [PASS]: elsewhere.pass }, body: '{}' })).status).toBe(502)
    expect(logged).toHaveLength(1)
    await elsewhere.close()
    const { request } = await import('node:http')
    const status = await new Promise((done) => request(`${door.url}/v1/messages`, { method: 'POST', headers: { host: 'a-page.example' } }, (response) => { response.resume(); done(response.statusCode) }).end('{}'))
    expect([status, got]).toEqual([403, []])
  })

  describe('with ours to answer where that one does not', () => {
    let ours: Server, asks: string[], time: number, two: Door, writes: number
    const say = async (): Promise<unknown> => (await fetch(`${two.url}/v1/messages`, { method: 'POST', headers: { [PASS]: two.pass }, body: JSON.stringify(asked) })).text()
    beforeEach(async () => {
      asks = []; time = writes = 0
      ours = createServer(async (request, response) => {
        let body = ''
        for await (const part of request) body += part
        asks.push(body)
        response.writeHead(200).end('ours')
      })
      await new Promise<void>((done) => ours.listen(0, '127.0.0.1', done))
      const at = (server: Server): string => `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      two = await openDoor({ baseUrl: at(model), instead: { baseUrl: at(ours), model: 'our own' }, isPlain: () => isPlain, log: (line) => logged.push(line), now: () => time, lateMs: 200, writes: () => { writes++ } })
      answers = (_, response) => { response.writeHead(200).end('theirs') }
    })
    afterEach(async () => { await two.close(); ours.closeAllConnections(); await new Promise((done) => ours.close(done)) })

    it('gives on what the first says while that answers, also where the request itself is wrong', async () => {
      expect(await say()).toBe('theirs')
      answers = (_, response) => { response.writeHead(400).end('too long') }
      expect(await say()).toBe('too long')
      expect(logged).toEqual([])
    })

    it.each<[string, () => void, string]>([
      ['refuses', () => { answers = (_, response) => { response.writeHead(402).end('no money') } }, '402'],
      ['is broken', () => { answers = (_, response) => { response.writeHead(524).end() } }, '524'],
      ['hangs up', () => { answers = (_, response) => { response.destroy() } }, 'TypeError'],
      ['says nothing in time', () => { answers = () => {} }, 'no word in time'],
    ])('lets ours answer the very same where it %s, and asks it again after a minute', async (_, breaks, why) => {
      isPlain = true
      breaks()
      expect(await say()).toBe('ours')
      expect(JSON.parse(asks[0]!)).toEqual({ ...asked, model: 'our own', tool_choice: { type: 'none' } })
      expect(logged).toEqual([expect.stringContaining(`does not answer (${why}`)])
      // Nobody waits for it again in the next turns.
      answers = (_, response) => { response.writeHead(200).end('theirs') }
      time += 59_000
      expect(await say()).toBe('ours')
      expect(got).toHaveLength(1)
      time += 1_000
      expect(await say()).toBe('theirs')
    })

    const event = (name: string, of: object = {}): string => `event: ${name}\ndata: ${JSON.stringify({ type: name, ...of })}\n\n`
    const BEGINS = event('message_start'), TEXT = event('content_block_start', { content_block: { type: 'text' } }), ENDS = event('message_delta', { delta: { stop_reason: 'end_turn' } }) + event('message_stop')
    const says = (text: string): string => event('content_block_delta', { delta: { type: 'text_delta', text } })
    it.each<[string, (response: ServerResponse) => void]>([
      ['is taken at once and held open, with a comment now and then', (response) => { response.write(': keep-alive\n\n') }],
      ['has begun, and no word comes', (response) => { response.write(BEGINS) }],
      ['fails before its first word', (response) => { response.write(BEGINS); response.end(event('error', { error: { type: 'overloaded_error' } })) }],
      ['ends before its first word', (response) => { response.end(BEGINS) }],
      ['breaks off in its first sentence', (response) => { response.write(BEGINS + TEXT + says('<say>The lamp is')); setTimeout(() => response.destroy(), 20) }],
      ['ends in its first sentence', (response) => { response.end(BEGINS + TEXT + says('<say>The lamp is')) }],
      ['fails in its first sentence', (response) => { response.end(BEGINS + TEXT + says('<say>The lamp is') + event('error', { error: { type: 'overloaded_error' } })) }],
      ['breaks off behind a question, which is said only with all the rest', (response) => { response.write(BEGINS + TEXT + says('<say>Shall I ask Site? The lamp is')); setTimeout(() => response.destroy(), 20) }],
      ['falls silent in its first sentence', (response) => { response.write(BEGINS + TEXT + says('<say>The lamp is')) }],
      ['says one word more, and falls silent', (response) => { response.write(BEGINS + TEXT + says('<say>The lamp')); setTimeout(() => response.write(says(' is')), 100) }],
    ])('and where a request %s', async (_, does) => {
      answers = (_request, response) => { response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' }); does(response) }
      // Of theirs not a word is given on: ours is all that is heard.
      expect(await say()).toBe('ours')
      expect(asks).toHaveLength(1)
      expect(logged).toHaveLength(1)
    })

    it.each([
      ['its first sentence', TEXT + says('<say>The lamp is on. It')],
      ['a mark that is closed', TEXT + says('<say>Yes</say>')],
      ['a tool that it calls', event('content_block_start', { content_block: { type: 'tool_use', name: 'send' } })],
      ['more than it should think aloud', TEXT + says(`I look at this first, ${'and at that, '.repeat(16)}`)],
    ])('gives on what there is with %s, and what breaks off after that is no more taken from ours', async (_, some) => {
      let breaks = (): void => {}
      answers = (_request, response) => { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write(BEGINS + some); breaks = () => response.destroy() }
      const response = await fetch(`${two.url}/v1/messages`, { method: 'POST', headers: { [PASS]: two.pass }, body: JSON.stringify(asked) }), reader = response.body!.getReader()
      expect(new TextDecoder().decode((await reader.read()).value)).toBe(BEGINS + some)
      breaks()
      await expect(reader.read()).rejects.toThrow()
      expect(logged).toEqual([])
    })

    it('waits for the first sentence as long as it goes on, word by word, however its pieces are cut', async () => {
      const all = BEGINS + TEXT + ['<say>Đèn', ' đang', ' sáng', ' rồi', ' anh', ' nhé.</say>'].map(says).join('') + ENDS, bytes = Buffer.from(all), size = Math.ceil(bytes.length / 9)
      answers = (_, response) => {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        for (let n = 0; n < 9; n++) setTimeout(() => { response.write(bytes.subarray(n * size, (n + 1) * size)); if (n === 8) response.end() }, n * 60)
      }
      expect(await say()).toBe(all)
      expect(logged).toEqual([])
    })

    describe('where that one is slow', () => {
      const STREAM = { 'content-type': 'text/event-stream' }, whole = (text: string): string => BEGINS + TEXT + says(`<say>${text}</say>`) + ENDS
      let soon: Door, stops: number, late: Array<(text: string) => void>
      const ask = async (): Promise<string> => (await fetch(`${soon.url}/v1/messages`, { method: 'POST', headers: { [PASS]: soon.pass }, body: JSON.stringify(asked) })).text()
      beforeEach(async () => {
        stops = 0; late = []
        const at = (server: Server): string => `http://127.0.0.1:${(server.address() as AddressInfo).port}`
        soon = await openDoor({ baseUrl: at(model), instead: { baseUrl: at(ours), model: 'our own' }, isPlain: () => false, log: (line) => logged.push(line), now: () => time, lateMs: 400, besideMs: 100 })
        answers = (_, response) => { response.writeHead(200, STREAM); response.write(BEGINS); response.once('close', () => { stops++ }); late.push((text) => response.end(TEXT + says(`<say>${text}</say>`) + ENDS)) }
      })
      afterEach(() => soon.close())

      it('ours is given on whole once it counts, and that one is stopped once its own time is over', async () => {
        expect(await ask()).toBe('ours')
        expect([asks.length, got.length]).toEqual([1, 1])
        await expect.poll(() => stops).toBe(1)
        expect(logged).toEqual([expect.stringContaining('was slow to its first word')])
        // It was slow and not away: the next turn is its own again.
        answers = (_, response) => { response.writeHead(200, STREAM).end(whole('The lamp is on.')) }
        expect(await ask()).toBe(whole('The lamp is on.'))
        expect(logged).toHaveLength(1)
      })

      it('and the looks, which are on ours, wait for as long as ours answers them, and no longer', async () => {
        const ends: Array<() => void> = []
        const end = async (nth: number): Promise<void> => { await expect.poll(() => ends.length).toBe(nth); expect(untilFree()).toBeDefined(); ends[nth - 1]!() }
        ours.removeAllListeners('request')
        ours.on('request', (request, response) => { request.resume(); response.writeHead(200, STREAM); response.write(BEGINS + TEXT + says('<say>One.</say>')); ends.push(() => response.end(ENDS)) })
        const slow = ask()
        await expect.poll(() => !!untilFree()).toBe(true)
        await end(1)
        await slow
        await expect.poll(() => !!untilFree()).toBe(false)
        // The talk's own is there in time: nothing waits, though ours reads along.
        let held = 0
        answers = (_, response) => { response.writeHead(200, STREAM); response.write(BEGINS + TEXT + says('<say>The lamp is on.</say>')); held += untilFree() ? 1 : 0; response.end(ENDS) }
        await ask()
        expect([held, untilFree()]).toEqual([0, undefined])
        // It is away: ours answers from the first moment.
        answers = (_, response) => { response.writeHead(500).end() }
        const failed = ask()
        await expect.poll(() => !!untilFree()).toBe(true)
        await end(3)
        await failed
        const next = ask()
        await expect.poll(() => !!untilFree()).toBe(true)
        await end(4)
        await next
        await expect.poll(() => !!untilFree()).toBe(false)
      })

      // Asked only after that second, it had to read the whole talk first: 2 to 3.8 s more, in 8 of 60 answers (2026-12-31).
      it('ours has heard each turn by then: it is asked at once, and its answer is there as soon as it counts', async () => {
        ours.removeAllListeners('request')
        ours.on('request', (request, response) => { request.resume(); asks.push('asked'); setTimeout(() => response.writeHead(200).end('ours'), 90) })
        const at = performance.now()
        expect(await ask()).toBe('ours')
        expect(performance.now() - at).toBeLessThan(170)
        expect(performance.now() - at).toBeGreaterThanOrEqual(99)
      })

      it('and is not given on before, however soon it is there, nor stopped before it has read all of it', async () => {
        let isRead = false, isStopped = false
        ours.removeAllListeners('request')
        ours.on('request', (request, response) => { request.resume(); asks.push('asked'); response.writeHead(200, STREAM); response.write(BEGINS); response.once('close', () => { isStopped = true }); setTimeout(() => { isRead = true; response.write(TEXT + says('<say>Ours. It')) }, 80) })
        answers = (_, response) => { response.writeHead(200, STREAM).end(whole('The lamp is on.')) }
        expect(await ask()).toBe(whole('The lamp is on.'))
        expect([isRead, isStopped]).toEqual([false, false])
        await expect.poll(() => isStopped).toBe(true)
        expect(isRead).toBe(true)
        expect(logged.join()).not.toContain('slow to its first word')
      })

      it.each([['where nobody waits for it', true], ['but not where it answers', false]])('ours is given its time, and is stopped after that %s', async (_, isElse) => {
        const at = (server: Server): string => `http://127.0.0.1:${(server.address() as AddressInfo).port}`
        const brief = await openDoor({ baseUrl: at(model), instead: { baseUrl: at(ours), model: 'our own' }, isPlain: () => false, log: () => {}, besideMs: 50, lateMs: 80 })
        let isStopped = false
        ours.removeAllListeners('request')
        ours.on('request', (request, response) => { request.resume(); response.once('close', () => { isStopped = !response.writableEnded }); if (isElse) return; response.writeHead(200, STREAM); response.write(BEGINS + TEXT + says('<say>One. Two')); setTimeout(() => response.end(says(' three.</say>') + ENDS), 250) })
        if (isElse) answers = (_, response) => { response.writeHead(200, STREAM).end(whole('The lamp is on.')) }
        const text = await (await fetch(`${brief.url}/v1/messages`, { method: 'POST', headers: { [PASS]: brief.pass }, body: JSON.stringify(asked) })).text()
        expect(text).toBe(isElse ? whole('The lamp is on.') : BEGINS + TEXT + says('<say>One. Two') + says(' three.</say>') + ENDS)
        if (isElse) await expect.poll(() => isStopped).toBe(true)
        else expect(isStopped).toBe(false)
        await brief.close()
      })

      it('that one is left alone for a minute once it had not a word twice in a row', async () => {
        for (let n = 1; n < 3; n++) {
          expect(await ask()).toBe('ours')
          await expect.poll(() => stops).toBe(n)
        }
        await expect.poll(() => logged.filter((line) => line.includes('for a minute')).length).toBe(1)
        expect(await ask()).toBe('ours')
        expect([asks.length, got.length]).toEqual([3, 2])
        time += 60_000
        answers = (_, response) => { response.writeHead(200, STREAM).end(whole('The lamp is on.')) }
        expect(await ask()).toBe(whole('The lamp is on.'))
      })

      // Ours comes a moment after it counts, as it has read all of it: who was only a little later is not away for that (2026-12-31).
      it('but not where its first word came behind ours, each time', async () => {
        answers = (_, response) => { response.writeHead(200, STREAM); response.write(BEGINS); response.once('close', () => { stops++ }); setTimeout(() => response.write(TEXT + says('<say>The')), 200) }
        for (let n = 1; n < 5; n++) {
          expect(await ask()).toBe('ours')
          await expect.poll(() => stops).toBe(n)
        }
        expect(got).toHaveLength(4)
        expect(logged.join()).not.toContain('for a minute')
      })

      it('and ours that breaks off behind its first sentence, where that one was sooner, is nobody else\'s matter', async () => {
        const failed: unknown[] = [], tell = (error: unknown): void => { failed.push(error) }
        process.on('unhandledRejection', tell)
        ours.removeAllListeners('request')
        ours.on('request', (request, response) => { request.resume(); response.writeHead(200, STREAM); response.write(BEGINS + TEXT + says('<say>Ours. It')); setTimeout(() => response.destroy(), 20) })
        answers = (_, response) => { response.writeHead(200, STREAM); setTimeout(() => response.end(whole('The lamp is on.')), 60) }
        expect(await ask()).toBe(whole('The lamp is on.'))
        await new Promise((done) => setTimeout(done, 50))
        process.off('unhandledRejection', tell)
        expect(failed).toEqual([])
      })

      it('but not where it answered in between', async () => {
        const slow = answers
        for (let n = 0; n < 2; n++) {
          answers = slow
          expect(await ask()).toBe('ours')
          answers = (_, response) => { response.writeHead(200, STREAM).end(whole('The lamp is on.')) }
          expect(await ask()).toBe(whole('The lamp is on.'))
        }
      })

      it('nor where it has begun to write when ours is sooner', async () => {
        ours.removeAllListeners('request')
        ours.on('request', (request, response) => { request.resume(); asks.push('asked'); setTimeout(() => response.writeHead(200).end('ours'), 250) })
        answers = (_, response) => { response.writeHead(200, STREAM); response.write(BEGINS); setTimeout(() => response.write(TEXT + says('<say>The')), 160) }
        for (let n = 0; n < 3; n++) expect(await ask()).toBe('ours')
        expect(got).toHaveLength(3)
      })

      it('that one still answers where it comes first', async () => {
        const [handler] = ours.listeners('request') as Array<(...all: unknown[]) => void>
        ours.removeAllListeners('request')
        ours.on('request', (request, response) => { response.once('close', () => { stops++ }); request.resume(); asks.push('asked') })
        const said = ask()
        await expect.poll(() => asks.length).toBe(1)
        late[0]!('The lamp is on.')
        expect(await said).toBe(whole('The lamp is on.'))
        ours.removeAllListeners('request').on('request', handler!)
        expect(logged).toEqual([])
      })

      it('each call has one line of numbers, also the one whose answer nobody hears', async () => {
        const calls: string[] = [], at = (server: Server): string => `http://127.0.0.1:${(server.address() as AddressInfo).port}`
        const told = await openDoor({ baseUrl: at(model), instead: { baseUrl: at(ours), model: 'our own' }, isPlain: () => false, log: () => {}, calls: (line) => calls.push(line), lateMs: 400, besideMs: 100 })
        const say = async (): Promise<string> => (await fetch(`${told.url}/v1/messages`, { method: 'POST', headers: { [PASS]: told.pass }, body: JSON.stringify(asked) })).text()
        const used = (kept: number, anew: number): string => event('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { cache_read_input_tokens: kept, input_tokens: anew, cache_creation_input_tokens: 2, output_tokens: 9 } }) + event('message_stop')
        ours.removeAllListeners('request')
        // It is stopped once its first sentence is there, and so before it tells of its tokens.
        ours.on('request', (request, response) => { request.resume(); response.writeHead(200, STREAM); response.write(event('message_start', { message: { usage: { input_tokens: 0, output_tokens: 0 } } }) + TEXT + says('<say>Ours. It')) })
        const all = BEGINS + TEXT + says('<say>The lamp is on.</say>') + used(20_000, 498)
        answers = (_, response) => { response.writeHead(200, STREAM); for (let n = 0; n < all.length; n += 40) response.write(all.slice(n, n + 40)); response.end() }
        expect(await say()).toBe(all)
        await expect.poll(() => calls.length).toBe(2)
        const shape = (): string[] => calls.map((line) => line.replace(/(first|ms)=\d+/g, '$1=N')).sort()
        expect(shape()).toEqual(['door: call server=first first=N kept=20000 anew=500 written=9 ms=N done', 'door: call server=second first=N kept=- anew=- written=- ms=N stopped'])
        // Slow, it is stopped with no word; and one that refuses has its line too.
        calls.length = 0
        answers = () => {}
        ours.removeAllListeners('request')
        ours.on('request', (request, response) => { request.resume(); response.writeHead(200, STREAM).end(BEGINS + TEXT + says('<say>Ours.</say>') + used(0, 26_998)) })
        expect(await say()).toContain('Ours.')
        await expect.poll(() => calls.length).toBe(2)
        expect(shape()).toEqual(['door: call server=first first=- kept=- anew=- written=- ms=N stopped why=late', 'door: call server=second first=N kept=0 anew=27000 written=9 ms=N done'])
        calls.length = 0
        answers = (_, response) => { response.writeHead(503).end('The lamp is off.') }
        await say()
        await expect.poll(() => calls.length).toBe(2)
        expect(shape()[0]).toBe('door: call server=first first=- kept=- anew=- written=- ms=N failed why=503')
        expect(calls.join()).not.toMatch(/lamp|Ours/)
        await told.close()
      })

      const START = event('message_start', { message: { usage: { input_tokens: 27_000, cache_read_input_tokens: 0, output_tokens: 1 } } }), SAID = TEXT + says('<say>Yes.</say>')
      const last = (usage: object): string => event('message_delta', { delta: { stop_reason: 'end_turn' }, usage })
      it.each<[string, number, string, string]>([
        ['ends whole', 200, START + SAID + last({ cache_read_input_tokens: 26_000, input_tokens: 1_000, output_tokens: 4 }) + event('message_stop'), 'first=N kept=26000 anew=1000 written=4 ms=N done'],
        ['tells its tokens at the start, and nothing in their place at the end', 200, START + SAID + last({ cache_read_input_tokens: null, output_tokens: 4 }) + event('message_stop'), 'first=N kept=0 anew=27000 written=4 ms=N done'],
        ['says nothing of what it kept', 200, BEGINS + SAID + last({ input_tokens: 27_000, output_tokens: 4 }) + event('message_stop'), 'first=N kept=- anew=27000 written=4 ms=N done'],
        ['breaks off behind its first sentence', 200, START + SAID, 'first=N kept=- anew=- written=- ms=N failed why=broke-off'],
        ['fails behind its first sentence', 200, START + SAID + event('error', { error: { type: 'overloaded_error' } }), 'first=N kept=- anew=- written=- ms=N failed why=error-in-it'],
        ['fails before its first word', 200, START + event('error', { error: { type: 'overloaded_error' } }), 'first=- kept=- anew=- written=- ms=N failed why=error-in-it'],
        ['has nothing in it', 200, '', 'first=- kept=- anew=- written=- ms=N failed why=broke-off'],
        ['is refused', 529, event('error', { error: { type: 'overloaded_error' } }), 'first=- kept=- anew=- written=- ms=N failed why=529'],
      ])('the line of a call that %s', async (_, status, text, line) => {
        const calls: string[] = [], told = await openDoor({ baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}`, isPlain: () => false, log: () => {}, calls: (its) => calls.push(its) })
        answers = (_request, response) => { response.writeHead(status, STREAM).end(text) }
        await fetch(`${told.url}/v1/messages`, { method: 'POST', headers: { [PASS]: told.pass }, body: JSON.stringify(asked) }).then((its) => its.text()).catch(() => {})
        await expect.poll(() => calls.length).toBe(1)
        expect(calls[0]!.replace(/(first|ms)=\d+/g, '$1=N')).toBe(`door: call server=first ${line}`)
        await told.close()
      })

      it('a call has its line too where they go on speaking and nobody reads its answer any more', async () => {
        const calls: string[] = [], at = (server: Server): string => `http://127.0.0.1:${(server.address() as AddressInfo).port}`, over = new AbortController()
        const told = await openDoor({ baseUrl: at(model), instead: { baseUrl: at(ours), model: 'our own' }, isPlain: () => false, log: () => {}, calls: (its) => calls.push(its), lateMs: 2_000, besideMs: 1_000 })
        let isThere = false
        ours.removeAllListeners('request')
        ours.on('request', (request, response) => { request.resume(); response.writeHead(200, STREAM); response.write(BEGINS + TEXT + says('<say>Ours. It'), () => { isThere = true }) })
        const said = fetch(`${told.url}/v1/messages`, { method: 'POST', headers: { [PASS]: told.pass }, body: JSON.stringify(asked), signal: over.signal }).catch(() => 'stopped')
        await expect.poll(() => isThere && late.length).toBe(1)
        await new Promise((done) => setTimeout(done, 50))
        over.abort()
        expect(await said).toBe('stopped')
        await expect.poll(() => calls.map((its) => its.replace(/(first|ms)=\d+/g, '$1=N')).sort()).toEqual(['door: call server=first first=- kept=- anew=- written=- ms=N stopped', 'door: call server=second first=N kept=- anew=- written=- ms=N stopped'])
        await told.close()
      })

      it('nobody else counts once its first word is there', async () => {
        answers = (_, response) => { response.writeHead(200, STREAM); response.write(BEGINS + TEXT + says('<say>The lamp')); setTimeout(() => response.end(says(' is on.</say>') + ENDS), 250) }
        expect(await ask()).toBe(BEGINS + TEXT + says('<say>The lamp') + says(' is on.</say>') + ENDS)
        expect(logged).toEqual([])
      })

      it.each([['refuses', 503], ['breaks off', 0]])('and where ours %s, that one is still waited for', async (_, status) => {
        ours.removeAllListeners('request')
        ours.on('request', (request, response) => { request.resume(); asks.push('asked'); if (status) response.writeHead(status).end(); else response.destroy() })
        const said = ask()
        await expect.poll(() => asks.length).toBe(1)
        await new Promise((done) => setTimeout(done, 50))
        late[0]!('The lamp is on.')
        expect(await said).toBe(whole('The lamp is on.'))
      })

      it('and where that one fails behind it, ours goes on, and is asked once', async () => {
        const went: Array<() => void> = []
        ours.removeAllListeners('request')
        ours.on('request', (request, response) => { request.resume(); asks.push('asked'); went.push(() => response.writeHead(200).end('ours')) })
        let breaks = (): void => {}
        answers = (_, response) => { response.writeHead(200, STREAM); response.write(BEGINS); breaks = () => response.destroy() }
        const said = ask()
        await expect.poll(() => asks.length).toBe(1)
        breaks()
        await expect.poll(() => logged.length).toBe(1)
        went[0]!()
        expect([await said, asks.length]).toEqual(['ours', 1])
      })
    })

    // One call of many hangs at a server whose others are there after a second: 16 to 20 s of silence, three times in 180 sentences (2027-01-01).
    describe('where nobody has a word', () => {
      const STREAM = { 'content-type': 'text/event-stream' }, whole = (text: string): string => BEGINS + TEXT + says(`<say>${text}</say>`) + ENDS
      const TELLS = 'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"t","name":"tell","input":{}}}\n\n'
      type Does = (response: ServerResponse) => void
      const hangs: Does = (response) => { response.writeHead(200, STREAM); response.write(BEGINS) }
      const gives = (all: string, after = 0): Does => (response) => { response.writeHead(200, STREAM); response.write(BEGINS); setTimeout(() => response.end(all.slice(BEGINS.length)), after) }
      const tells = (text: string, after = 0): Does => gives(whole(text), after)
      const refuses = (after = 0, status = 500): Does => (response) => { setTimeout(() => response.writeHead(status, { 'retry-after': '9' }).end('full'), after) }
      const breaks = (after = 0): Does => (response) => { setTimeout(() => response.destroy(), after) }
      /** Its words come one by one, and its sentence is whole only after twice [hungMs]. */
      const slowly: Does = (response) => { response.writeHead(200, STREAM); response.write(BEGINS + TEXT); ['<say>The', ' lamp', ' is', ' on.</say>'].forEach((word, n) => setTimeout(() => response.write(says(word)), 200 * (n + 1))); setTimeout(() => response.end(ENDS), 850) }
      let three: Door | undefined, does: { first: Does[]; second: Does[] }, ended: string[]
      const post = (signal?: AbortSignal) => fetch(`${three!.url}/v1/messages`, { method: 'POST', headers: { [PASS]: three!.pass }, body: JSON.stringify(asked), signal })
      const ask = async (): Promise<string> => (await post()).text()
      const calls = (): number[] => [got.length, asks.length]
      const open = async (hungMs = 100, lateMs = 60_000): Promise<void> => {
        const at = (server: Server): string => `http://127.0.0.1:${(server.address() as AddressInfo).port}`
        await three?.close()
        three = await openDoor({ baseUrl: at(model), instead: { baseUrl: at(ours), model: 'our own' }, isPlain: () => false, log: (line) => logged.push(line), now: () => time, writes: () => { writes++ }, lateMs, besideMs: 20, hungMs })
      }
      /** The first has refused, and is left alone. */
      const isAway = async (hungMs?: number, lateMs?: number): Promise<void> => {
        await open(hungMs, lateMs)
        does = { first: [refuses(), refuses()], second: [tells('Before.')] }
        await ask()
        got = []; asks = []; ended = []; logged = []; writes = 0
      }
      beforeEach(() => {
        three = undefined; ended = []
        // One that a test leaves behind ends in the next one, and is none of its.
        const next = (who: 'first' | 'second', response: ServerResponse): void => { const its = ended; response.once('close', () => { if (!response.writableFinished) its.push(who) }); (does[who].shift() ?? hangs)(response) }
        answers = (_, response) => next('first', response)
        ours.removeAllListeners('request')
        ours.on('request', (request: IncomingMessage, response: ServerResponse) => { request.resume(); asks.push('asked'); next('second', response) })
      })
      afterEach(() => three?.close())

      describe('while the first is left alone', () => {
        it('it is asked beside ours all the same, its answer is given on, and ours is ended', async () => {
          await isAway()
          does = { first: [tells('The lamp is on.')], second: [hangs] }
          expect([await ask(), calls(), writes]).toEqual([whole('The lamp is on.'), [1, 1], 1])
          await expect.poll(() => ended).toEqual(['second'])
          expect(logged).toEqual([expect.stringContaining('no word yet')])
        })

        it('ours is given on where it is there sooner after all, and the first is ended', async () => {
          await isAway()
          does = { first: [hangs], second: [tells('Ours.', 180)] }
          expect([await ask(), calls()]).toEqual([whole('Ours.'), [1, 1]])
          await expect.poll(() => ended).toEqual(['first'])
        })

        it('nobody is asked beside ours once it writes, however long its sentence takes', async () => {
          await isAway(400)
          does.second = [slowly]
          expect(await ask()).toContain(' on.</say>')
          expect(calls()).toEqual([0, 1])
        })

        it('of two that call a tool one call alone is given on', async () => {
          await isAway()
          does = { first: [gives(BEGINS + TELLS + ENDS, 40)], second: [gives(BEGINS + TELLS + ENDS, 160)] }
          expect((await ask()).split('"tool_use"')).toHaveLength(2)
        })

        it('the first is asked at once where ours breaks off before its first sentence', async () => {
          await isAway(60_000)
          does = { first: [tells('The lamp is on.')], second: [gives(BEGINS)] }
          expect([await ask(), calls()]).toEqual([whole('The lamp is on.'), [1, 1]])
        })

        it('a refusal of ours ends no call that may still answer', async () => {
          await isAway()
          does = { first: [tells('The lamp is on.', 200)], second: [refuses(180), refuses()] }
          expect(await ask()).toBe(whole('The lamp is on.'))
        })

        // Its day may be used up: Claude Code and the door both read that from the refusal itself.
        it('what ours refuses is told as it is where the first refuses too', async () => {
          await isAway(60_000)
          does = { first: [refuses()], second: [refuses(0, 429), refuses(0, 429)] }
          const answer = await post()
          expect([answer.status, answer.headers.get('retry-after'), await answer.text()]).toEqual([429, '9', 'full'])
        })

        it('an answer with nothing in it is an answer where nobody has more', async () => {
          await isAway(60_000)
          does = { first: [gives(BEGINS + ENDS)], second: [gives(BEGINS + ENDS), gives(BEGINS + ENDS)] }
          const answer = await post()
          expect([answer.status, await answer.text()]).toEqual([200, BEGINS + ENDS])
        })

        it('ours is asked anew where the first hangs as well, and both others are ended', async () => {
          await isAway()
          does = { first: [hangs], second: [hangs, tells('Ours.')] }
          expect([await ask(), calls()]).toEqual([whole('Ours.'), [1, 2]])
          await expect.poll(() => [...ended].sort()).toEqual(['first', 'second'])
        })

        it('and at once where the first refuses again', async () => {
          await isAway(300)
          does = { first: [refuses()], second: [hangs, tells('Ours.')] }
          const at = performance.now()
          expect([await ask(), calls()]).toEqual([whole('Ours.'), [1, 2]])
          expect(performance.now() - at).toBeLessThan(590)
        })
      })

      describe.each([['while the first is left alone', true], ['while it is not', false]])('%s', (_, isLeft) => {
        const opens = (hungMs?: number, lateMs?: number): Promise<void> => (isLeft ? isAway(hungMs, lateMs) : open(hungMs, lateMs))
        /** The first refuses this turn too, asked at its beginning or not. */
        const refused = (...more: Does[]): Does[] => [...(isLeft ? [] : [refuses()]), ...more]

        // What the last one says counts only once nobody else may still answer.
        it.each([['refuses', refuses(0, 429)], ['breaks off', gives(BEGINS)], ['says that it is too busy', gives(BEGINS + event('error', { error: { type: 'overloaded_error' } }))], ['has nothing to say', gives(BEGINS + ENDS)]])('ours is still waited for where its second call %s', async (_, last) => {
          await opens()
          does = { first: refused(refuses()), second: [tells('Ours.', 350), last] }
          expect([await ask(), asks.length]).toEqual([whole('Ours.'), 2])
        })

        it('ours has twice the time of the first for its first word', async () => {
          await opens(50, 200)
          does = { first: [], second: [tells('Ours.', 300)] }
          expect(await ask()).toBe(whole('Ours.'))
        })

        it('and whoever writes has all of it, word by word', async () => {
          await opens(250, 300)
          does = { first: isLeft ? [slowly] : [hangs, slowly], second: [] }
          expect(await ask()).toContain(' on.</say>')
          await opens(250, 300)
          does = { first: [], second: [slowly] }
          expect(await ask()).toContain(' on.</say>')
        })

        it('that there is no line is known by it', async () => {
          await opens()
          sawLine()
          for (const server of [model, ours]) { server.closeAllConnections(); await new Promise((done) => server.close(done)) }
          expect((await post()).status).toBe(502)
          expect(isCutOff()).toBe(true)
          sawLine()
        })

        it('nothing is told of a call that is not asked, as they stopped the turn', async () => {
          await opens(60_000)
          does = { first: [], second: [] }
          const stop = new AbortController(), waits = post(stop.signal)
          await expect.poll(calls).toEqual(isLeft ? [0, 1] : [1, 1])
          stop.abort()
          await expect(waits).rejects.toThrow()
          await expect.poll(() => ended).toHaveLength(isLeft ? 1 : 2)
          expect(logged).toEqual([])
        })
      })

      it('the looks wait for ours that is asked anew, also where the first had begun and then hangs', async () => {
        await open(60)
        let held: boolean | undefined
        does = { first: [(response) => { response.writeHead(200, STREAM); response.write(BEGINS + TEXT + says('<say>The')) }], second: [hangs, (response) => { held = !!untilFree(); tells('Ours.')(response) }] }
        expect([await ask(), held]).toEqual([whole('Ours.'), true])
      })

      it('an answer of ours that was ended by its time is given to nobody', async () => {
        await open(60_000, 100)
        const words: Does = (response) => { response.writeHead(200, STREAM); response.write(BEGINS + TEXT + says('<say>The')); for (let n = 1; n < 7; n++) setTimeout(() => response.write(says(' lamp')), 50 * n); setTimeout(() => response.destroy(), 350) }
        does = { first: [words, tells('The lamp is on.')], second: [(response) => { response.writeHead(200, STREAM); response.write(BEGINS + TEXT + says('<say>One. Two')) }] }
        expect(await ask()).toBe(whole('The lamp is on.'))
      })

      it('the first is asked once more where both hang, and is not left alone for a silence behind which it answered', async () => {
        await open(60, 150)
        for (let n = 1; n < 4; n++) {
          does = { first: [hangs, tells('The lamp is on.')], second: [hangs] }
          expect([await ask(), calls()]).toEqual([whole('The lamp is on.'), [2 * n, n]])
          await expect.poll(() => [...ended].sort()).toEqual([...Array<string>(n).fill('first'), ...Array<string>(n).fill('second')])
        }
        expect(logged.join()).not.toContain('for a minute')
      })

      it.each([['the first', { first: [slowly], second: [hangs] }], ['ours', { first: [hangs], second: [slowly] }]])('but not once %s writes', async (_, both) => {
        await open(400)
        does = { first: [...both.first], second: [...both.second] }
        expect(await ask()).toContain(' on.</say>')
        expect(calls()).toEqual([1, 1])
      })

      it('and is ended where another one is there sooner', async () => {
        await open()
        does = { first: [hangs, hangs], second: [tells('Ours.', 180)] }
        expect(await ask()).toBe(whole('Ours.'))
        // Only the first of its two has its own time still.
        await expect.poll(() => ended).toEqual(['first'])
      })

      it('ours is not asked again once the first has answered behind its own refusal', async () => {
        await open()
        does = { first: [refuses(), tells('The lamp is on.')], second: [hangs] }
        expect(await ask()).toBe(whole('The lamp is on.'))
        await expect.poll(() => ended).toEqual(['second'])
        await new Promise((done) => setTimeout(done, 20))
        expect(calls()).toEqual([2, 1])
      })

      // On 2027-01-01 ours refused whatever it was asked, in these words, by which Claude Code takes the conversation for too long and begins a new one.
      describe('and ours refuses whatever it is asked', () => {
        const OF_NONE = '{"error":{"code":"context_length_exceeded","message":"The input is longer than this model\'s limit of 1 tokens.","type":"invalid_request_error"}}'
        const nothing = (words = OF_NONE): Does => (response) => { response.writeHead(400, { 'content-type': 'application/json' }).end(words) }
        let lines: string[]
        const opens = async (hungMs = 40, lateMs = 120): Promise<void> => {
          const at = (server: Server): string => `http://127.0.0.1:${(server.address() as AddressInfo).port}`
          lines = []
          three = await openDoor({ baseUrl: at(model), instead: { baseUrl: at(ours), model: 'our own' }, isPlain: () => false, log: (line) => logged.push(line), calls: (line) => lines.push(line), now: () => time, lateMs, besideMs: 20, hungMs, patientMs: 5_000 })
          does = { first: [], second: [nothing(), nothing(), nothing(), nothing()] }
        }

        it('it is said once that nobody answers, in time, and the conversation stays', async () => {
          await opens()
          const at = performance.now(), answer = await post()
          expect([answer.status, answer.headers.get('x-should-retry')]).toEqual([502, 'false'])
          expect(performance.now() - at).toBeLessThan(600)
          expect(await answer.text()).not.toMatch(/context|longer|tokens/)
          expect([isLimited(), calls()]).toEqual([true, [2, 1]])
        })

        it('a first that only fails is tried again by Claude Code, a moment later', async () => {
          await opens(300)
          does.first = [refuses(80), refuses(80)]
          const answer = await post()
          expect([answer.status, answer.headers.get('x-should-retry'), isLimited()]).toEqual([500, null, true])
          // That is the same question still: it is no longer waited for than the first time.
          does.first = [refuses(80), refuses(80)]
          expect((await post()).headers.get('x-should-retry')).toBe('false')
          does.first = [tells('The lamp is on.')]
          expect([await ask(), isLimited()]).toEqual([whole('The lamp is on.'), false])
        })

        it('the next question is the first one\'s, also where that was away, and ours is not asked for a minute', async () => {
          await opens()
          await ask()
          does.first = [tells('The lamp is on.')]
          expect([await ask(), calls()]).toEqual([whole('The lamp is on.'), [3, 1]])
          expect(logged.filter((line) => line.includes('ours refuses'))).toEqual([expect.stringMatching(/\(400/)])
          time += 61_000
          does = { first: [hangs], second: [tells('Ours.')] }
          expect([await ask(), calls()]).toEqual([whole('Ours.'), [4, 2]])
        })

        it('the first is told of as it is where its day is used up', async () => {
          await opens()
          does.first = [refuses(0, 402), refuses(0, 402)]
          expect((await post()).status).toBe(402)
        })

        it.each([['nobody answered in time', (): Does[] => [], 502], ['was wrong in itself', (): Does[] => [nothing('{"error":{"message":"The lamp is no lamp."}}')], 400]])('a question behind one that %s is tried again as any other', async (_, before, status) => {
          await opens(150)
          does.first = before()
          expect((await post()).status).toBe(status)
          does.first = [refuses(), refuses()]
          expect((await post()).headers.get('x-should-retry')).toBeNull()
        })

        it('where no second one is, the first has the time that it had, and is asked once more', async () => {
          await three?.close()
          three = await openDoor({ baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}`, isPlain: () => false, log: () => {}, hungMs: 40, patientMs: 5_000 })
          does = { first: [tells('The lamp is on.'), refuses(100)], second: [] }
          await ask()
          const answer = await post()
          expect([answer.status, answer.headers.get('x-should-retry'), isLimited()]).toEqual([500, null, false])
        })

        it('that there is no line is known by it all the same', async () => {
          await opens()
          await ask()
          sawLine()
          for (const server of [model, ours]) { server.closeAllConnections(); await new Promise((done) => server.close(done)) }
          await ask()
          expect(isCutOff()).toBe(true)
          sawLine()
        })

        it('what is refused beside a turn says nothing of the turns', async () => {
          await opens()
          does.first = [tells('The lamp is on.'), refuses(0, 404), refuses(0, 404)]
          await ask()
          await (await fetch(`${three!.url}/v1/messages/count_tokens`, { method: 'POST', headers: { [PASS]: three!.pass }, body: JSON.stringify(asked) })).text()
          expect(isLimited()).toBe(false)
        })

        it('a question that is too long for it is no such refusal', async () => {
          await opens()
          does = { first: [hangs, hangs], second: [nothing(OF_NONE.replace('of 1 ', 'of 65536 ')), hangs] }
          await ask()
          expect([calls(), logged.join()]).toEqual([[2, 2], expect.not.stringContaining('ours refuses')])
        })

        it('and where the first does that, ours answers', async () => {
          // Not one that is slow on a busy computer.
          await opens(5_000, 5_000)
          does = { first: [nothing()], second: [tells('Ours.')] }
          expect(await ask()).toBe(whole('Ours.'))
          expect(logged).toEqual([expect.stringContaining('(400')])
        })

        it('each line says which of them failed and how, and no word of theirs', async () => {
          await opens()
          does.first = [refuses(0, 503), hangs]
          await ask()
          await expect.poll(() => lines.length).toBe(3)
          const how = lines.map((line) => `${/server=(\w+)/.exec(line)![1]} ${/ms=\d+ (.*)/.exec(line)![1]}`).sort()
          expect(how).toEqual(['first failed why=503', 'first stopped why=late', 'second failed why=400:server'])
          expect(logged.join('\n')).not.toContain('ours does')
        })
      })

      it.each([['while the first is left alone', true], ['while it is not', false]])('no call is waited for without an end: where all of them hang that is told, %s', async (_, isLeft) => {
        if (isLeft) await isAway(40, 120)
        else await open(40, 120)
        does = { first: [], second: [] }
        const at = performance.now(), answer = await post()
        expect([answer.status, calls()]).toEqual([502, isLeft ? [1, 2] : [2, 2]])
        expect(performance.now() - at).toBeLessThan(1_500)
        await expect.poll(() => ended).toHaveLength(isLeft ? 3 : 4)
      })

      it.each([['while the first is left alone', true], ['while it is not', false]])('nobody is asked any more once they stopped the turn, and all are ended, %s', async (_, isLeft) => {
        if (isLeft) await isAway()
        else await open()
        does = { first: [], second: [] }
        const stop = new AbortController(), waits = post(stop.signal).then((answer) => answer.text())
        await expect.poll(calls).toEqual(isLeft ? [1, 2] : [2, 2])
        stop.abort()
        await expect(waits).rejects.toThrow()
        await expect.poll(() => ended).toHaveLength(isLeft ? 3 : 4)
        expect(calls()).toEqual(isLeft ? [1, 2] : [2, 2])
      })
    })

    it('tells at once that it writes, though the sentence is not whole yet', async () => {
      let ends = (): void => {}
      const all = BEGINS + TEXT + says('<say>The lamp') + says(' is on.</say>') + ENDS
      answers = (_, response) => { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write(BEGINS + TEXT + says('<say>The lamp')); ends = () => response.end(says(' is on.</say>') + ENDS) }
      const got = say()
      await expect.poll(() => writes).toBe(1)
      ends()
      expect(await got).toBe(all)
    })

    it('takes a piece whole that has a line break of another kind in it', async () => {
      const all = BEGINS + TEXT + event('content_block_delta', { delta: { type: 'text_delta', text: '<say>The lamp\u2028is on.</say>' } }) + ENDS
      answers = (_, response) => { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.end(all) }
      expect(await say()).toBe(all)
      expect(logged).toEqual([])
    })

    it('gives on an answer that ends with no mark and no full stop', async () => {
      const all = BEGINS + TEXT + says('fine') + ENDS
      answers = (_, response) => { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.end(all) }
      expect(await say()).toBe(all)
      expect(logged).toEqual([])
    })

    it('gives on all of an answer that has begun, piece by piece, however long it takes from there', async () => {
      let more = (): void => {}
      const WORD = TEXT + says('<say>One. Two')
      answers = (_, response) => { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write(BEGINS); response.write(WORD); more = () => response.end(event('message_stop')) }
      const response = await fetch(`${two.url}/v1/messages`, { method: 'POST', headers: { [PASS]: two.pass }, body: JSON.stringify(asked) }), reader = response.body!.getReader(), decoder = new TextDecoder()
      let text = ''
      while (!text.includes(WORD)) text += decoder.decode((await reader.read()).value)
      time += 60_000
      more()
      for (let part = await reader.read(); !part.done; part = await reader.read()) text += decoder.decode(part.value)
      expect(text).toBe(BEGINS + WORD + event('message_stop'))
      expect(logged).toEqual([])
    })

    it('stops both where Claude Code itself stopped the turn, and says of neither that it did not answer', async () => {
      let stopped_ = 0
      ours.removeAllListeners('request')
      const over = new AbortController(), came = Promise.all([new Promise<void>((done) => { answers = (_, response) => { response.once('close', () => { stopped_++ }); done() } }), new Promise<void>((done) => { ours.on('request', (request, response) => { request.resume(); response.once('close', () => { stopped_++ }); done() }) })])
      const stopped = fetch(`${two.url}/v1/messages`, { method: 'POST', headers: { [PASS]: two.pass }, body: JSON.stringify(asked), signal: over.signal }).catch(() => 'stopped')
      await came
      over.abort()
      expect(await stopped).toBe('stopped')
      await expect.poll(() => stopped_).toBe(2)
      expect(logged).toEqual([])
    })
  })

  // Falling back is for our own pair alone: words of somebody who chose their own model never go where they did not choose (part 14, 9).
  it('is the door to the model for the talk where there is one, to ours where there is none, and falls back to ours only from ours', async () => {
    const at = (way: string): string => `http://127.0.0.1:${(model.address() as AddressInfo).port}${way}`, ours = { baseUrl: at('/ours'), model: 'our own', key: async () => 'k', keyHelper: 'x' }
    answers = (request, response) => { response.writeHead(request.url!.startsWith('/theirs') || request.url!.startsWith('/relay') ? 503 : 200).end('here') }
    const doors = [await openTalkDoor(ours, { isPlain: () => false, log: () => {} }),
      await openTalkDoor({ ...ours, minds: { talk: { baseUrl: at('/relay'), model: 'our other', isOurs: true } } }, { isPlain: () => false, log: () => {} }),
      await openTalkDoor({ ...ours, minds: { talk: { baseUrl: at('/theirs'), model: 'their own' } } }, { isPlain: () => false, log: () => {} })]
    expect(doors.map((one) => one.model.model)).toEqual(['our own', 'our other', 'their own'])
    const statuses: number[] = []
    for (const { model: { baseUrl, pass, model: name } } of doors) statuses.push((await fetch(`${baseUrl}/v1/messages`, { method: 'POST', headers: { [PASS]: pass }, body: JSON.stringify({ ...asked, model: name }) })).status)
    expect(statuses).toEqual([200, 200, 503])
    expect(got.map(({ url, body }) => [url, JSON.parse(body).model].join(' ')).sort()).toEqual(['/ours/v1/messages our own', '/ours/v1/messages our own', '/relay/v1/messages our other', '/theirs/v1/messages their own'])
    await Promise.all(doors.map((one) => one.close()))
  })

  // Chief's own calls (part 9): a mind of theirs takes all of its own, ours none of them; a mind of ours or of our relay, ours.
  it('gives Chief\'s own calls of a mind to the person\'s model where they chose one, with its key, and else to ours', async () => {
    const ours = { baseUrl: 'https://ours.example', model: 'our own', key: async () => 'ours', keyHelper: 'x' }
    const model = { ...ours, minds: { talk: { baseUrl: 'https://theirs.example', model: 'their talk', keyHelper: 'y', key: async () => 'theirs', isTheirs: true as const }, ideas: { baseUrl: 'https://relay.example', model: 'our other', isOurs: true as const } } }
    const talk = accessOf(model, 'talk')
    expect([talk.baseUrl, talk.model, talk.isTheirs, await talk.key()]).toEqual(['https://theirs.example', 'their talk', true, 'theirs'])
    expect([accessOf(model, 'ideas'), accessOf(model, 'think')]).toEqual([model, model])
  })

  // Harness Device shows it beside the mind; ours is watched by reach.ts, and a call of theirs tells nothing of ours (part 9).
  it('tells how the person\'s own model does, a call at a time, and nothing of ours', async () => {
    const at = (way: string): string => `http://127.0.0.1:${(model.address() as AddressInfo).port}${way}`, ours = { baseUrl: at('/ours'), model: 'our own', key: async () => 'k', keyHelper: 'x' }
    let status = 200
    answers = (request, response) => { if (request.url!.startsWith('/gone')) return void request.socket.destroy(); response.writeHead(status).end('{}') }
    const heard: string[] = [], heardOf = (how: string): void => { heard.push(how) }
    const theirs = (way: string) => ({ ...ours, minds: { think: { baseUrl: at(way), model: 'their think', keyHelper: 'y', key: async () => 'theirs', isTheirs: true as const } } })
    const think = await openMindDoor(theirs('/theirs'), 'think', () => {}, { heard: heardOf })
    for (status of [200, 401, 403, 500, 429, 404, 200]) await (await fetch(`${think.model.baseUrl}/v1/messages`, { method: 'POST', headers: { [PASS]: think.model.pass }, body: JSON.stringify(asked) })).text()
    expect(heard).toEqual(['took', 'key', 'key', 'down', 'down', 'down', 'took'])
    answers = (_, response) => { response.writeHead(429).end('insufficient_quota') }
    expect((await fetch(`${think.model.baseUrl}/v1/messages`, { method: 'POST', headers: { [PASS]: think.model.pass }, body: JSON.stringify(asked) })).headers.get('x-should-retry')).toBeNull()
    answers = (request, response) => { if (request.url!.startsWith('/gone')) return void request.socket.destroy(); response.writeHead(status).end('{}') }
    const gone = await openMindDoor(theirs('/gone'), 'think', () => {}, { heard: heardOf })
    expect((await fetch(`${gone.model.baseUrl}/v1/messages`, { method: 'POST', headers: { [PASS]: gone.model.pass }, body: JSON.stringify(asked) })).status).toBe(502)
    expect(heard.at(-1)).toBe('down')
    heard.length = 0
    const ourThink = await openMindDoor({ ...ours, minds: { think: { baseUrl: at('/relay'), model: 'our other', isOurs: true } } }, 'think', () => {}, { heard: heardOf })
    await (await fetch(`${ourThink.model.baseUrl}/v1/messages`, { method: 'POST', headers: { [PASS]: ourThink.model.pass }, body: JSON.stringify(asked) })).text()
    expect(heard).toEqual([])
    await Promise.all([think.close(), gone.close(), ourThink.close()])
  })

  // Ideas is told what the person wrote over two days: the same mask as Talk's on the way out, and nobody answers in its place.
  it('is a door for Ideas too, to the model for the ideas, that lets no key through and falls back to nobody', async () => {
    const at = (way: string): string => `http://127.0.0.1:${(model.address() as AddressInfo).port}${way}`, ours = { baseUrl: at('/ours'), model: 'our own', key: async () => 'k', keyHelper: 'x' }
    answers = (request, response) => { response.writeHead(request.url!.startsWith('/relay') ? 503 : 200).end('here') }
    const ideas = await openMindDoor({ ...ours, minds: { ideas: { baseUrl: at('/relay'), model: 'our other', isOurs: true } } }, 'ideas', () => {})
    expect(ideas.model.model).toBe('our other')
    const key = `shop_${'a1b2c3d4'.repeat(4)}`
    expect((await fetch(`${ideas.model.baseUrl}/v1/messages`, { method: 'POST', headers: { [PASS]: ideas.model.pass }, body: JSON.stringify({ ...asked, model: 'our other', messages: [{ role: 'user', content: `the key is ${key}` }] }) })).status).toBe(503)
    expect(got.map(({ url, body }) => [url, JSON.parse(body).messages[0].content])).toEqual([['/relay/v1/messages', 'the key is [secret]']])
    await ideas.close()
  })
})
