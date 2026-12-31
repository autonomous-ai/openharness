// No key of anybody's leaves this computer: every form of one that the mask knows, written as people and agents write them, down each way that Chief
// has out. What arrives is read where it arrives. A key is put together as the test runs (listen/testing/keys.ts), so that no line here holds one.
import { readdirSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, relative, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { env } from '../config/env.js'
import type { HistoryEvent } from '../agentClient/model.js'
import type { Away } from './brain/away.js'
import { accessOf, openMindDoor, openTalkDoor, PASS } from './brain/door.js'
import { isQuietOver } from './brain/quietOver.js'
import { chancesOf, oddsOf, reason, type LookAccess } from './brain/reason.js'
import { ownPick } from './decide/own.js'
import { packed } from './decide/trainer.js'
import { keptText, MESSAGE_MAX, saidIn } from './listen/history.js'
import { historyOf } from './listen/own/lines.js'
import { fake, HEX, KEYS as SHORT, MIXED } from './listen/testing/keys.js'
import { voiceAccess } from './model.js'
import type { Decision, ModelAccess } from './types.js'

/** With the one that has lines of its own. */
const KEYS = [...SHORT, ['a private key', fake('-----BEGIN OPENSSH ', `PRIVATE KEY-----\n${MIXED}\n${MIXED}\n-----END OPENSSH `, 'PRIVATE KEY-----')] as const]

/** As it is said, as a shell and a file have it, in an address, in code, and at the end of a line. */
const WAYS: ReadonlyArray<readonly [way: string, written: (key: string) => string]> = [
  ['in a sentence', (key) => `The cart is set with ${key} now, and the menu too.`],
  ['in one of theirs', (key) => `giỏ hàng dùng ${key} nhé, đừng nói ai`],
  ['in a shell', (key) => `export CART_KEY=${key}\nnpm test`],
  ['in JSON', (key) => `{"cart":{"apiKey":"${key}"}}`],
  ['in an address', (key) => `git clone https://x:${key}@git.example/a/b.git`],
  ['in code', (key) => `Done:\n\`\`\`ts\nconst cart = open('${key}')\n\`\`\`\nShall I ship it?`],
  ['at the end', (key) => `Here is the key: ${key}`],
]
/** In Vietnamese and in a connection's line, where no key has a shape of its own. */
const SAID = ['pass là hunter22x', 'mk: 123456', 'mật khẩu wifi là hunter22x', 'mật khẩu máy chủ: hunter22x', 'ssid=Home psk=examplepass', 'host=db user=me password=examplepass dbname=x', `key đây ${HEX}`, `token của anh đây: ${HEX}`]
/** So many letters of one in a row, past the first that say only whose it is. */
const BEGIN = 4, PART = 12
/** Which keys [text] has so much of that it is one, or a half of one. Many are made of the same letters: where one of them is there, all of these are named. */
const keysIn = (text: string): string[] => KEYS.filter(([, key]) => {
  for (let at = BEGIN; at + PART <= key.length; at++) if (text.includes(key.slice(at, at + PART))) return true
  return false
}).map(([name]) => name)
const all = (written: (key: string) => string): string => KEYS.map(([, key]) => written(key)).join('\n')

const setBackend = (url: string): void => { (env as { BACKEND_WS_URL: string }).BACKEND_WS_URL = url }
let server: Server, base: string, got: Array<{ url: string; body: string }>, own: string
beforeAll(async () => {
  server = createServer(async (request, response) => {
    const parts: Buffer[] = []
    for await (const part of request as AsyncIterable<Buffer>) parts.push(part)
    const sent = Buffer.concat(parts), url = request.url!
    got.push({ url, body: (request.headers['content-type'] === 'application/gzip' ? gunzipSync(sent) : sent).toString('utf8') })
    const answer = url.endsWith('/chat/completions') ? { choices: [{ logprobs: { content: [{ top_logprobs: [{ token: 'yes', logprob: -0.1 }, { token: 'no', logprob: -3 }] }] } }] }
      : url.endsWith('/api/chief/token') ? { success: true, data: { token: 'hnc_1', expiresIn: 1_800, model: 'm' } } : { content: [{ type: 'text', text: 'yes' }] }
    response.writeHead(200, { 'content-type': url.endsWith('/speech') ? 'audio/pcm' : 'application/json' }).end(url.endsWith('/speech') ? Buffer.alloc(320) : JSON.stringify(answer))
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  own = env.BACKEND_WS_URL
})
beforeEach(() => { got = [] })
afterEach(() => { setBackend(own) })
afterAll(async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)) })

const key = async (): Promise<string> => 'a made-up key', signal = (): AbortSignal => AbortSignal.timeout(20_000), log = (): void => {}
/** As it is with the pair that Harness chose, and with a model of theirs for each mind. */
const chosen = (): ModelAccess => ({ baseUrl: `${base}/ours`, model: 'ours', keyHelper: '', key, minds: { talk: { baseUrl: `${base}/others`, model: 'o', isOurs: true }, word: { baseUrl: `${base}/others`, model: 'o' }, ideas: { baseUrl: `${base}/others`, model: 'o' } } })
const theirs = (): ModelAccess => { const its = { baseUrl: `${base}/theirs`, model: 't', keyHelper: '', key, isTheirs: true as const }; return { ...chosen(), minds: { talk: its, ideas: its, think: its } } }

/** A session's request: how it is told to be, the talk, what a tool was asked and what it gave. */
async function asSession(door: { model: { baseUrl: string; pass: string }; close(): Promise<void> }, text: string): Promise<void> {
  try {
    const body = {
      model: 'm', max_tokens: 5, system: [{ type: 'text', text }], messages: [{ role: 'user', content: text }, { role: 'assistant', content: [{ type: 'text', text }, { type: 'tool_use', id: 't1', name: 'search', input: { words: text, all: [text] } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text }] }] }],
    }
    await (await fetch(`${door.model.baseUrl}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', [PASS]: door.model.pass }, body: JSON.stringify(body) })).text()
  } finally { await door.close() }
}
const single = (access: LookAccess, text: string): Promise<unknown> => reason({ system: text, text, access, thinking: 0, maxTokens: 20, timeoutMs: 20_000 })
const word = (access: LookAccess, text: string): Promise<unknown> => chancesOf({ system: text, text, access, words: ['yes', 'no'], timeoutMs: 20_000, signal: signal() })
const odds = (access: LookAccess, text: string): Promise<unknown> => oddsOf({ system: text, text, access, of: 'yes', against: 'no', timeoutMs: 20_000, signal: signal() })
const wordly = (): LookAccess => ({ ...chosen(), ...chosen().minds!.word! })
const call = (text: string): Decision => ({
  id: 'd1-aaa', t: '2026-12-30T09:00:00.000Z', kind: 'ship', agent: 'a', machine: 'm', message: 1, question: text, options: [text, 'No'], facts: [text], spoken: text, pick: 0, why: text, by: 'm', call: 0, words: text, how: 'said', called: '2026-12-30T09:01:00.000Z',
}) as Decision

const ROUTES: ReadonlyArray<readonly [route: string, send: (text: string) => Promise<unknown>]> = [
  ['the talk', async (text) => asSession(await openTalkDoor(chosen(), { isPlain: () => false, log }), text)],
  ['the talk, on a model of theirs', async (text) => asSession(await openTalkDoor(theirs(), { isPlain: () => false, log }), text)],
  ...(['ideas', 'think'] as const).flatMap((mind) => [
    [mind, async (text: string) => asSession(await openMindDoor(chosen(), mind, log), text)] as const,
    [`${mind}, on a model of theirs`, async (text: string) => asSession(await openMindDoor(theirs(), mind, log), text)] as const,
  ]),
  ...(['talk', 'ideas', 'think'] as const).flatMap((mind) => [
    [`one question for ${mind}`, (text: string) => single(accessOf(chosen(), mind), text)] as const,
    [`one question for ${mind}, on a model of theirs`, (text: string) => single(accessOf(theirs(), mind), text)] as const,
  ]),
  ['one word, of the talk\'s model', (text) => word(wordly(), text)],
  ['how sure it is of one word', (text) => odds(wordly(), text)],
  ['one word, of the second server', (text) => word({ ...wordly(), instead: { baseUrl: `${base}/ours`, model: 'ours', away: { is: () => true } as Away } }, text)],
  ['one word, of our own model', (text) => word(accessOf(chosen(), 'think'), text)],
  ['one word, of a model of theirs', (text) => word(accessOf(theirs(), 'talk'), text)],
  ['a pick, by the model of their own calls', (text) => ownPick(call(text), [], [], async (_, body) => { got.push({ url: 'pick', body: JSON.stringify(body) }) })],
  ['what they decided before, beside such a pick', (text) => ownPick({ ...call('Shall I?'), t: '2026-12-30T12:00:00.000Z' }, [{ ...call(text), called: '2026-12-30T10:00:00.000Z', proposed: 0, reason: text }], [{ at: '2026-12-30T11:00:00.000Z', to: text, text }], async (_, body) => { got.push({ url: 'pick', body: JSON.stringify(body) }) })],
  // As it stands in the file, where a Chief of before may have kept it with an older mask.
  ['their calls, for that model to learn from', async (text) => { got.push({ url: 'calls', body: gunzipSync(await packed(JSON.stringify({ on: 'aaaaaaaa', n: 1, w: call(text).t, ...call(text) }), [call(text)], { zone: 'UTC', knew: 1 })).toString('utf8') }) }],
  ['the voice', async (text) => { setBackend(base.replace('http', 'ws')); for await (const _ of (await voiceAccess(log, key))!.speak(text, signal())) { /* It speaks. */ } }],
]

describe('no key leaves this computer', () => {
  it('and the test knows one, and half of one, where it sees it', () => {
    for (const [name, one] of KEYS) for (const text of [one, one.slice(0, 26), name === 'a private key' ? one : one.slice(-20)]) expect(keysIn(`so ${text} it is`), name).toContain(name)
    expect(keysIn('The cart is set with [secret] now.')).toEqual([])
  })

  describe.each(ROUTES)('%s', (_, send) => {
    it.each(WAYS)('%s', async (__, written) => {
      await send(all(written))
      const bodies = got.filter(({ url }) => !url.endsWith('/token')).map(({ body }) => body)
      expect(bodies.length, 'something was sent at all').toBeGreaterThan(0)
      expect(bodies.join('\n')).toContain('[secret]')
      expect(keysIn(bodies.join('\n'))).toEqual([])
    })
    it('nor a password or a PIN, as people say it', async () => {
      await send(SAID.join('\n'))
      const sent = got.filter(({ url }) => !url.endsWith('/token')).map(({ body }) => body).join('\n')
      expect(sent).toContain('[secret]')
      expect(sent).not.toMatch(/hunter22x|123456|examplepass|8f14e45f/)
    })
  })

  // Half a key is no shape that a mask knows: what is shortened is masked first. Each step moves the cut by one letter of the key.
  it.each([
    ['a pick', 100, 700, (text) => ownPick(call(text), [], [], async (_, body) => { got.push({ url: 'pick', body: JSON.stringify(body) }) })],
    ['a past call beside a pick', 40, 320, (text) => ownPick({ ...call('Shall I?'), t: '2026-12-30T12:00:00.000Z' }, [{ ...call(text), called: '2026-12-30T10:00:00.000Z', proposed: 0 }], [{ at: '2026-12-30T11:00:00.000Z', to: text, text }], async (_, body) => { got.push({ url: 'pick', body: JSON.stringify(body) }) })],
    ['whether the quiet is over', 370, 400, (text) => isQuietOver({ wish: text, heard: text }, wordly(), signal())],
  ] as ReadonlyArray<readonly [string, number, number, (text: string) => Promise<unknown>]>)('nor half of one, where a text is cut short for %s', async (_, from, to, send) => {
    const [, one] = KEYS.find(([name]) => name === 'Notion')!
    for (let before = from; before <= to; before += 5) await send(`${'so it goes '.repeat(80).slice(0, before - 1)} ${one} and on`)
    expect(got.length).toBeGreaterThan(5)
    expect(keysIn(got.map(({ body }) => body).join('\n'))).toEqual([])
  })

  // A way out that is in none of the above is one that nobody looked at.
  it('by any other way: whatever asks over the network is held to this test', () => {
    const sources = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((one) => one.isDirectory() ? (['testing', 'page'].includes(one.name) ? [] : sources(join(folder, one.name)))
      : /(?<!\.spec)\.ts$/.test(one.name) ? [join(folder, one.name)] : [])
    const asks = sources(import.meta.dirname).filter((file) => /\bfetch\(|\bnew WebSocket\(|\bhttps?\.request\(|\bconnect\(\{? ?host/.test(readFileSync(file, 'utf8'))).map((file) => relative(import.meta.dirname, file).split(sep).join('/'))
    // modelCommand.ts asks a model of theirs for one word that is its own; watch/serve.ts asks this computer whether its page is there;
    // engine.ts fetches Chief's own program from npm by a fixed address, and sends nothing with it.
    expect(asks.sort()).toEqual(['brain/door.ts', 'brain/reason.ts', 'engine.ts', 'model.ts', 'modelCommand.ts', 'watch/serve.ts'])
  })
})

/** What each engine's file has of a prompt, of an answer and of a command, in its own form: the same file in Harness and in another app. */
const at = '2026-12-30T09:00:00.000Z', lines = (...rows: object[]): string[] => rows.map((row) => JSON.stringify(row))
const pi = (id: string, message: object): object => ({ type: 'message', id, timestamp: at, message })
const grok = (update: object): object => ({ timestamp: 1_798_621_200, method: 'session/update', params: { sessionId: 's', update } })
const FILES: Record<string, (text: string) => string[]> = {
  claude: (text) => lines({ type: 'user', uuid: 'u1', timestamp: at, message: { role: 'user', content: text } }, { type: 'assistant', uuid: 'u2', timestamp: at, message: { id: 'm', role: 'assistant', content: [{ type: 'text', text }, { type: 'tool_use', id: 't', name: 'Bash', input: { command: text } }] } }),
  codex: (text) => lines({ timestamp: at, type: 'event_msg', payload: { type: 'user_message', message: text } }, { timestamp: at, type: 'event_msg', payload: { type: 'agent_message', message: text } },
    { timestamp: at, type: 'response_item', payload: { type: 'function_call', name: 'shell', call_id: 'k', arguments: JSON.stringify({ command: text }) } }),
  grok: (text) => lines(grok({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } }), grok({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }), grok({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'run_terminal_cmd', rawInput: { command: text } })),
  copilot: (text) => lines({ type: 'user.message', data: { content: text }, id: 'e1', timestamp: at }, { type: 'assistant.message', data: { content: text }, id: 'e2', timestamp: at }, { type: 'tool.execution_start', data: { toolCallId: 't', toolName: 'bash', arguments: { command: text } }, id: 'e3', timestamp: at }),
  pi: (text) => lines({ type: 'session', id: 's', timestamp: at, cwd: '/w' }, pi('a', { role: 'user', content: [{ type: 'text', text }] }), pi('b', { role: 'assistant', content: [{ type: 'text', text }, { type: 'toolCall', id: 't', name: 'bash', arguments: { command: text } }], stopReason: 'toolUse' })),
}
describe('no key is kept of what an agent wrote, in Harness or in another app', () => {
  describe.each(Object.entries(FILES))('%s', (engine, file) => {
    it.each(WAYS)('%s', (_, written) => {
      const kept = KEYS.flatMap(([name, one]) => { const { said } = saidIn(historyOf(engine)!(file(written(one))) as HistoryEvent[], Date.parse(at), engine === 'claude'); return [{ name, said }] })
      // The prompt, the answer and the command, each of them read.
      expect(kept.filter(({ said }) => !['person', 'agent', 'tool'].every((from) => said.some((one) => one.from === from))).map(({ name }) => name)).toEqual([])
      expect(keysIn(kept.flatMap(({ said }) => said.map(({ text }) => text)).join('\n'))).toEqual([])
    })
  })

  it('nor a half of one, where a long text full of them is cut', () => {
    const found: string[] = []
    // Wherever the cut falls: each step moves every key by one letter.
    for (const [name, one] of SHORT.filter(([, its]) => its.length >= 40)) for (let by = 0; by < one.length + 1; by += 3) {
      const text = `${'.'.repeat(by)} ${`${one}\n`.repeat(Math.ceil(40_000 / one.length))}${'.'.repeat(by)}`, kept = keptText(text)!
      expect(kept.text.length).toBeLessThanOrEqual(MESSAGE_MAX + 3)
      if (keysIn(kept.text).length) found.push(`${name}, by ${by}`)
    }
    expect(found).toEqual([])
  })
})
