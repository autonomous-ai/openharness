import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import type { ChiefLine } from '../chief/types.js'
import { listenLocalSocket, type LocalSocketServer } from '../lib/localSocket.js'
import { createChiefClient, KEYS_MAX, OPTION_MAX, OPTIONS_MAX, SAY_WAIT_MS, SEND_WAIT_MS, TAKE_WAIT_MS, PAST_BYTES, PAST_WAIT_MS } from './chiefClient.js'
import type { askDevices, streamDevices, tellDevices } from './listenerClient.js'
import { devicesListenerPath } from './listenerPath.js'

const PRO = { pro: true, quiet: false }
const GONE = { pro: false, quiet: false }

afterEach(() => { vi.useRealTimers() })

/** The stream as the devices write it, by hand: each open is one entry, told lines and ended when the test says. */
function byHand() {
  const opens: Array<{ message: Record<string, unknown>; say(...lines: unknown[]): void; raw(data: string | Buffer): void; end(opened?: boolean): void; signal: AbortSignal }> = []
  const stream: typeof streamDevices = (_dir, message, chunk, { signal }) => new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve(true), { once: true })
    opens.push({
      message: message as Record<string, unknown>,
      signal,
      say: (...lines) => { for (const line of lines) chunk(Buffer.from(`${JSON.stringify(line)}\n`)) },
      raw: (data) => chunk(typeof data === 'string' ? Buffer.from(data) : data),
      end: (opened = true) => resolve(opened),
    })
  })
  const told: Array<Record<string, unknown>> = []
  let taken = true
  const tell: typeof tellDevices = async (_dir, message) => { told.push(message); return taken }
  const client = createChiefClient('/none', { stream, tell })
  const lines: ChiefLine[] = []
  return { opens, told, client, lines, refuse: () => { taken = false } }
}
/** Every promise already settled has run. */
const settled = () => vi.advanceTimersByTimeAsync(0)

const ROW = { id: 'd1', topic: 'Phone prices', agent: 'button edge' }

describe('the stream', () => {
  it('knows which Pro will hear the next opening, by its digest alone', () => {
    const { client, opens, lines } = byHand()
    client.openChief((line) => lines.push(line))
    const device = '0123456789abcdef'
    opens[0]!.say({ ...PRO, device }, { ...PRO, device: 'pro-1' }, GONE)
    expect(lines).toEqual([{ ...PRO, device }, PRO, GONE])
  })

  it('hands on each of the devices\' lines, and nothing that is not one', () => {
    const { client, opens, lines } = byHand()
    client.openChief((line) => lines.push(line))
    expect(opens[0]!.message).toEqual({ type: 'chief' })
    const good = [PRO, { localPro: true }, { speaking: true }, { speaking: false }, { perhaps: { id: 'v1', text: 'Yes' } }, { heard: { id: 'v1', text: 'Yes.' } }, { heard: { id: 'v1', text: 'Who?', ms: 0, mayChange: true } }, { sure: { id: 'v1' } }, { heard: { id: 'v2', text: '', ms: 640 } }, { perhaps: { id: 'v3', text: 'Keep the label', unsure: ['label'] } }, { heard: { id: 'v3', text: 'Keep the label', ms: 9, unsure: ['label'] } }, { speaks: { id: 7, voice: 700, began: 900 } }, { touch: 'talk' },
      { touch: 'next', decision: 'd1' }, { touch: 'stop' }, { touch: 'shut' }, { nothing: true }, { over: 'silence' }, { over: 'tap' }, { over: 'end' }, { over: 'lost' }, { over: 'elsewhere' }, { talks: true }, { talks: false }, { seen: true }, { voices: true }, { voices: false }, { opened: 'site-1' }, { locked: true }, { locked: false }, { said: { id: 7, ok: true } },
      { sent: { id: 'h1', agentId: 'a1', ok: true } }, { sent: { id: 'h2', agentId: 'a1', ok: false, reason: 'It was closed before it took them.' } },
      { thinks: true, from: '2026-12-29T03:00:00.000Z' }, { thinks: false }, { plugged: true }, { plugged: false }, { shared: true }, { words: 'computer-2' }, { words: 'computer-2', agents: ['docs'], tookBack: [7, 9] }, { taken: 'd1-aaa' }, { out: '2026-12-29T08:11:26.000Z' }, { back: '2026-12-29T08:11:26.000Z' }, { mode: 'auto' },
      // Of a line on LIVE.
      { touch: 'talk', to: 'a1' }, { touch: 'next', to: 'a1' }, { heard: { id: 'v7', text: 'Make it blue.', ms: 9, to: 'a1' } }, { screen: 'live' }, { screen: 'light' }, { screen: 'decisions' }, { note: { to: 'a1', text: 'Make it blue.' } }]
    opens[0]!.say(...good)
    opens[0]!.say({ localPro: false }, { localPro: 1 })
    opens[0]!.say({ pro: true }, { speaking: 1 }, { perhaps: { id: 1, text: 'no' } }, { perhaps: null }, { sent: { id: 'h1', ok: true } }, { heard: { id: 1, text: 'no' } }, { heard: null }, { sure: { id: 1 } }, { sure: true }, { speaks: { id: 7, voice: 700 } }, { touch: 'next' }, { touch: 'next', decision: 7 }, { touch: 'later' }, { nothing: false }, { over: 'dance' }, { over: true }, { talks: 1 }, { seen: false }, { voices: 'on' }, { locked: 'yes' },
      { touch: 'jump' }, { mode: 'next' }, { mode: 1 }, { said: { id: '7', ok: true } }, { said: { id: 7 } }, { thinks: 1 }, { plugged: 1 }, { shared: false }, { words: 7 }, { taken: 7 }, { screen: 'phone' }, { note: null }, { note: { to: 'a1' } }, { note: { text: 'Yes.' } }, { touch: 'next', to: 7 }, [PRO], null, 7, {})
    opens[0]!.raw('not json\n')
    expect(lines).toEqual(good)
    opens[0]!.say({ heard: { id: 'v4', text: 'Yes.', unsure: 'Yes' } }, { heard: { id: 'v5', text: 'Yes.', unsure: [7], loud: '-20' } })
    expect(lines.slice(good.length)).toEqual([{ heard: { id: 'v4', text: 'Yes.' } }, { heard: { id: 'v5', text: 'Yes.' } }])
    const loud = [{ perhaps: { id: 'v6', text: 'Yes', loud: -21.4 } }, { heard: { id: 'v6', text: 'Yes.', ms: 9, loud: -20.8 } }]
    opens[0]!.say(...loud)
    expect(lines.slice(-2)).toEqual(loud)
  })

  it('reads a line that comes in pieces, inside a letter too', () => {
    const { client, opens, lines } = byHand()
    client.openChief((line) => lines.push(line))
    const heard = { heard: { id: 'v', text: 'được' } }
    const bytes = Buffer.from(`${JSON.stringify(heard)}\n${JSON.stringify(PRO)}\n`)
    // A byte at a time: đ and ư are two bytes, ợ is three.
    for (const byte of bytes) opens[0]!.raw(Buffer.from([byte]))
    expect(lines).toEqual([heard, PRO])
  })

  it('lets go of a line past any the devices say', () => {
    const { client, opens, lines } = byHand()
    client.openChief((line) => lines.push(line))
    opens[0]!.raw(`{"heard":{"id":"v","text":"${'a'.repeat(300_000)}`)
    opens[0]!.raw('"}}\n')
    opens[0]!.say(PRO)
    expect(lines).toEqual([PRO])
  })

  it('a fault in what reads the lines is the process\'s to show, and the stream stays', async () => {
    vi.useFakeTimers()
    const { client, opens, lines } = byHand()
    const fault = new Error('a fault of the reader')
    const thrown = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation((run) => { expect(run).toThrow(fault) })
    client.openChief((line) => { lines.push(line); throw fault })
    opens[0]!.say(PRO, { touch: 'stop' })
    expect(lines).toHaveLength(2)
    expect(thrown).toHaveBeenCalledTimes(2)
    thrown.mockRestore()
  })

  it('opens again when it ends: no Pro meanwhile, and what was being said was not', async () => {
    vi.useFakeTimers()
    const { client, opens, lines } = byHand()
    client.openChief((line) => lines.push(line))
    opens[0]!.say(PRO)
    expect(await client.say({ id: 7, text: 'One.' })).toBe(true)
    expect(await client.say({ id: 8, text: 'Two.' })).toBe(true)
    opens[0]!.say({ said: { id: 7, ok: true } })
    lines.length = 0
    opens[0]!.end()
    await settled()
    expect(lines).toEqual([{ said: { id: 8, ok: false } }, GONE])
    await vi.advanceTimersByTimeAsync(999)
    expect(opens).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(opens[1]!.message).toEqual({ type: 'chief' })
    opens[1]!.end()
    await settled()
    // Told once.
    expect(lines.slice(2)).toEqual([GONE])
  })

  it('a clip that comes in pieces is told once, also when what adds to it is not taken', async () => {
    vi.useFakeTimers()
    const { client, opens, lines, refuse, told } = byHand()
    client.openChief((line) => lines.push(line))
    expect(await client.say({ id: 7, text: 'One.', more: true })).toBe(true)
    expect(await client.say({ id: 7, text: 'Two.', more: true })).toBe(true)
    expect(told).toEqual([{ type: 'chiefSay', id: 7, text: 'One.', more: true }, { type: 'chiefSay', id: 7, text: 'Two.', more: true }])
    refuse()
    expect(await client.say({ id: 7, text: '', ends: true })).toBe(false)
    lines.length = 0
    // The devices went before they told its end.
    opens[0]!.end()
    await settled()
    expect(lines).toEqual([{ said: { id: 7, ok: false } }, GONE])
  })

  it('a clip the devices did not take is never told', async () => {
    vi.useFakeTimers()
    const { client, opens, lines, refuse } = byHand()
    client.openChief((line) => lines.push(line))
    opens[0]!.say(PRO)
    refuse()
    expect(await client.say({ id: 7, text: 'One.' })).toBe(false)
    opens[0]!.end()
    await settled()
    expect(lines).toEqual([PRO, GONE])
  })

  it('waits longer each time there are no devices, 30 s at most, and 1 s again after one that opened', async () => {
    vi.useFakeTimers()
    const { client, opens, lines } = byHand()
    client.openChief((line) => lines.push(line))
    for (const [i, ms] of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000].entries()) {
      opens[i]!.end(false)
      await vi.advanceTimersByTimeAsync(ms - 1)
      expect(opens).toHaveLength(i + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(opens).toHaveLength(i + 2)
    }
    // None had opened, so there was no Pro to lose.
    expect(lines).toEqual([])
    opens[7]!.end()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(opens).toHaveLength(9)
  })

  it('says the decisions and Live\'s order again each time it opens, the newest', async () => {
    vi.useFakeTimers()
    const { client, opens, told } = byHand()
    client.openChief(() => {})
    opens[0]!.say(PRO, { touch: 'stop' })
    await settled()
    // Nothing waits until Chief has said so.
    expect(told).toEqual([])
    await client.list([ROW])
    await client.list(Array.from({ length: 60 }, () => ROW))
    await client.keys(['a2', 'a1'])
    told.length = 0
    opens[0]!.end()
    await vi.advanceTimersByTimeAsync(1_000)
    opens[1]!.say(PRO, { touch: 'stop' })
    await settled()
    expect(told).toEqual([{ type: 'chiefList', rows: Array.from({ length: 49 }, () => ROW) }, { type: 'chiefKeys', ids: ['a2', 'a1'] }])
    // The mode with them, as it stands now.
    await client.list([{ ...ROW, pick: 'Take them' }], 'advice')
    expect(told.at(-1)).toEqual({ type: 'chiefList', rows: [{ ...ROW, pick: 'Take them' }], mode: 'advice' })
    // How far it has thought, once it has.
    client.wrote('2026-12-29T03:00:00.000Z')
    await vi.waitFor(() => expect(told.at(-1)).toEqual({ type: 'chiefWrote', to: '2026-12-29T03:00:00.000Z' }))
    client.model(true)
    await vi.waitFor(() => expect(told.at(-1)).toEqual({ type: 'chiefModel', out: true }))
    client.model(true, 1_767_225_600_000)
    await vi.waitFor(() => expect(told.at(-1)).toEqual({ type: 'chiefModel', out: true, until: 1_767_225_600_000 }))
  })

  it('close ends it for good', async () => {
    vi.useFakeTimers()
    const { client, opens, lines } = byHand()
    const chief = client.openChief((line) => lines.push(line))
    opens[0]!.say(PRO)
    chief.close()
    expect(opens[0]!.signal.aborted).toBe(true)
    opens[0]!.say({ touch: 'stop' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(opens).toHaveLength(1)
    expect(lines).toEqual([PRO])

    const waiting = client.openChief((line) => lines.push(line))
    opens[1]!.end(false)
    await settled()
    waiting.close()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(opens).toHaveLength(2)
  })
})

describe('what Chief sends', () => {
  it('sends each message as the contract has it', async () => {
    const { client, told } = byHand()
    await client.list([ROW])
    await client.say({ id: 7, text: 'Open it?', answers: 'v1', about: 'd1', ends: true })
    await client.say({ id: 8, text: 'The beta is ready.', news: true })
    await client.say({ id: 9, text: 'It is blue now.', to: 'a1', voice: 'v1' })
    await client.makes('The beta is ready.')
    await client.makes()
    await client.end()
    await client.end(true, 'v1')
    await client.through('v1', 0.25)
    await client.ready('v1')
    await client.ready('v2', true)
    await client.ready('v2', undefined, true)
    await client.ready('v2', undefined, false)
    await client.room('v2')
    await client.over()
    await client.keys(Array.from({ length: KEYS_MAX + 5 }, (_, i) => `a${i}`))
    expect(told.pop()).toEqual({ type: 'chiefKeys', ids: Array.from({ length: KEYS_MAX }, (_, i) => `a${i}`) })
    expect(told).toEqual([
      { type: 'chiefList', rows: [ROW] },
      { type: 'chiefSay', id: 7, text: 'Open it?', answers: 'v1', about: 'd1', ends: true },
      { type: 'chiefSay', id: 8, text: 'The beta is ready.', news: true },
      { type: 'chiefSay', id: 9, text: 'It is blue now.', to: 'a1', voice: 'v1' },
      { type: 'chiefMakes', text: 'The beta is ready.' }, { type: 'chiefMakes' },
      { type: 'chiefEnd' },
      { type: 'chiefEnd', renews: true, answers: 'v1' },
      { type: 'chiefThrough', id: 'v1', chance: 0.25 }, { type: 'chiefThrough', id: 'v1', ready: true }, { type: 'chiefThrough', id: 'v2', ready: true, plain: true }, { type: 'chiefThrough', id: 'v2', ready: true, asks: true }, { type: 'chiefThrough', id: 'v2', ready: true, asks: false }, { type: 'chiefThrough', id: 'v2', room: true },
      { type: 'chiefEnd', over: true },
    ])
  })

  it('tells the devices immediately that the person has heard about agents in other apps', () => {
    const { client, told } = byHand()
    client.readsApps()
    expect(told).toEqual([{ type: 'chiefReadsApps' }])
  })

  it('says that words were written once for all of a burst, and again for the next', async () => {
    vi.useFakeTimers()
    const { client, told } = byHand()
    for (let i = 0; i < 5; i++) client.wroteWords()
    expect(told).toEqual([])
    await vi.advanceTimersByTimeAsync(250)
    expect(told).toEqual([{ type: 'chiefWords' }])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(told).toHaveLength(1)
    client.wroteWords()
    await vi.advanceTimersByTimeAsync(250)
    expect(told).toHaveLength(2)
  })

  it('waits for one that may begin a talk until it sounds, and for an answer no longer than for any message', async () => {
    const waits: Array<number | undefined> = []
    const client = createChiefClient('/data', { tell: async (_dir, _message, options) => { waits.push(options?.timeoutMs); return true } })
    await client.say({ id: 7, text: 'Two things need you.' })
    await client.say({ id: 8, text: 'Yes.', answers: 'v1' })
    expect(waits).toEqual([SAY_WAIT_MS, undefined])
  })

  it('an older list never lands last', async () => {
    const landed: unknown[] = []
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const tell: typeof tellDevices = async (_dir, { rows }) => {
      if (landed.length === 0) await held
      landed.push(rows)
      return true
    }
    const client = createChiefClient('/none', { tell })
    const all = [client.list([ROW]), client.list([ROW, ROW]), client.list([])]
    await Promise.resolve()
    release()
    await Promise.all(all)
    expect(landed.at(-1)).toEqual([])
  })

  const sent = (answer: Awaited<ReturnType<typeof askDevices>>, why?: string, more: { machine?: string; rests?: true; stops?: true } = {}) => {
    const asked: unknown[] = []
    const ask: typeof askDevices = async (_dir, message, options) => {
      asked.push(message, options?.timeoutMs)
      if (why) options?.why?.(why)
      return answer
    }
    return { asked, result: createChiefClient('/none', { ask }).send({ agentId: 'a1', text: 'Ship it.', ...more }) }
  }

  it('what came of words for an agent is what the devices say', async () => {
    const { asked, result } = sent({ ok: true, held: false })
    expect(await result).toEqual({ ok: true, held: false })
    expect(asked).toEqual([{ type: 'chiefSend', agentId: 'a1', text: 'Ship it.' }, SEND_WAIT_MS])
    expect(sent({ ok: true }, undefined, { machine: 'm2' }).asked[0]).toEqual({ type: 'chiefSend', agentId: 'a1', text: 'Ship it.', machine: 'm2' })
    expect(sent({ ok: true }, undefined, { stops: true }).asked[0]).toEqual({ type: 'chiefSend', agentId: 'a1', text: 'Ship it.', stops: true })
    expect(sent({ ok: true }, undefined, { rests: true }).asked[0]).toEqual({ type: 'chiefSend', agentId: 'a1', text: 'Ship it.', rests: true })
    expect(await sent({ ok: true, held: true }).result).toEqual({ ok: true, held: true })
    // Whether the agent's turn was stopped, and the app that nobody can stop it in.
    expect(await sent({ ok: true, held: false, stop: 'over' }).result).toEqual({ ok: true, held: false, stop: 'over' })
    expect(await sent({ ok: false, reason: 'It did not take them.', stop: 'over' }).result).toEqual({ ok: false, reason: 'It did not take them.', stop: 'over' })
    expect(await sent({ ok: true, held: true, inApp: 'Cursor' }).result).toEqual({ ok: true, held: true, inApp: 'Cursor' })
    expect(await sent({ ok: true, held: true, stop: 'maybe', inApp: 'x'.repeat(41) }).result).toEqual({ ok: true, held: true })
    expect(await sent({ ok: false, reason: 'It has a question open.' }).result).toEqual({ ok: false, reason: 'It has a question open.' })
  })

  it('how loud Chief speaks is what the devices say, and none with no Pro or no word of theirs', async () => {
    const asked: unknown[] = []
    const volume = (answer: Awaited<ReturnType<typeof askDevices>>, level?: number) =>
      createChiefClient('/none', { ask: async (_dir, message) => { asked.push(message); return answer } }).volume(level)
    expect(await volume({ level: 8 })).toBe(8)
    expect(await volume({ level: 10 }, 10)).toBe(10)
    expect(asked).toEqual([{ type: 'chiefVolume' }, { type: 'chiefVolume', level: 10 }])
    for (const answer of [{}, null, 404]) expect(await volume(answer)).toBeUndefined()
  })

  it('an answer waits a second at most to hear that it was given at another computer, and goes when no word comes', async () => {
    const asked: unknown[] = []
    const take = (answer: Awaited<ReturnType<typeof askDevices>>) =>
      createChiefClient('/none', { ask: async (_dir, message, options) => { asked.push(message, options?.timeoutMs); return answer } }).take('d1-aaa')
    expect(await take({ ok: false })).toBe(false)
    expect(asked).toEqual([{ type: 'chiefTake', id: 'd1-aaa' }, TAKE_WAIT_MS])
    for (const answer of [{ ok: true }, {}, null, 404, 429]) expect(await take(answer)).toBe(true)
    // Chief's own go only on a yes.
    const own = (answer: Awaited<ReturnType<typeof askDevices>>) => createChiefClient('/none', { ask: async (_dir, message) => { asked.push(message); return answer } }).take('d1-aaa', true)
    expect(await own({ ok: true })).toBe(true)
    expect(asked.at(-1)).toEqual({ type: 'chiefTake', id: 'd1-aaa', forThem: true })
    for (const answer of [{ ok: false }, {}, null, 404, 429]) expect(await own(answer)).toBe(false)
  })

  it('a page of what they answered before is what the devices give, and none is none', async () => {
    const asked: unknown[] = [], page = { answers: [{ agent: 's1', machine: 'm2', project: 'garden', at: '2026-11-20T09:01:00.000Z', said: 'Paint it red?', began: '', words: 'yes, red' }], more: true }
    const past = (answer: Awaited<ReturnType<typeof askDevices>>) =>
      createChiefClient('/none', { ask: async (_dir, message, options) => { asked.push(message, options?.timeoutMs, options?.maxBytes); return answer } }).past('m2', { limit: 200, before: '2026-12-29T03:00:00.000Z' })
    expect(await past(page)).toEqual(page)
    expect(asked).toEqual([{ type: 'chiefPast', machine: 'm2', limit: 200, before: '2026-12-29T03:00:00.000Z' }, PAST_WAIT_MS, PAST_BYTES])
    for (const answer of [{}, { answers: 7 }, null, 404, 409]) expect(await past(answer)).toBeNull()
  })

  it('an order that waits behind a question is told as that, and dropped by its id', async () => {
    expect(await sent({ ok: true, held: true, asks: true, id: 'w1' }).result).toEqual({ ok: true, held: true, asks: true, id: 'w1' })
    const asked: unknown[] = [], drop = (answer: Awaited<ReturnType<typeof askDevices>>) => createChiefClient('/none', { ask: async (_dir, message) => { asked.push(message); return answer } }).drop('w1')
    expect([await drop({ ok: true }), await drop({ ok: false }), await drop(null), await drop(404)]).toEqual([true, false, undefined, undefined])
    expect(asked[0]).toEqual({ type: 'chiefDrop', id: 'w1' })
  })

  it('never says sent without their word, and says why in plain words', async () => {
    const failed = 'Harness could not send it from this computer.'
    expect(await sent(429).result).toEqual({ ok: false, reason: 'Too many messages at once. Try again in a moment.' })
    expect(await sent(404).result).toEqual({ ok: false, reason: failed })
    expect(await sent(null, 'no listener').result).toEqual({ ok: false, reason: failed })
    expect(await sent({}).result).toEqual({ ok: false, reason: failed })
    expect(await sent({ ok: false }).result).toEqual({ ok: false, reason: failed })
    expect(await sent({ ok: 'true' }).result).toEqual({ ok: false, reason: failed })
    expect(await sent(null, 'timeout before headers (50000 ms)').result)
      .toEqual({ ok: false, unknown: true, reason: 'No answer came. It may have arrived: look before sending it again.' })
    expect(await sent({ ok: false, unknown: true, reason: 'Nobody knows.' }).result).toEqual({ ok: false, unknown: true, reason: 'Nobody knows.' })
  })
})

describe.skipIf(process.platform === 'win32')('over the devices\' socket', () => {
  const dirs: string[] = []
  const servers: LocalSocketServer[] = []
  afterEach(async () => {
    for (const server of servers.splice(0)) await server.close()
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('opens the stream, says the decisions, and sends', async () => {
    const dir = mkdtempSync('/tmp/hcc-')
    dirs.push(dir)
    const heard: string[] = []
    let stream: ServerResponse | undefined
    servers.push(await listenLocalSocket((req, res) => {
      let body = ''
      req.on('data', (chunk) => { body += chunk })
      req.on('end', () => {
        heard.push(body)
        const { type } = JSON.parse(body)
        if (type === 'chief') {
          stream = res
          res.writeHead(200).write('{"pro":true,"quiet":false}\n')
        } else if (type === 'chiefSend') res.writeHead(200).end('{"ok":true,"held":true}')
        else res.writeHead(type === 'chiefSay' ? 409 : 204).end()
      })
    }, devicesListenerPath(dir)!))
    const client = createChiefClient(dir)
    await client.list([])
    const lines: ChiefLine[] = []
    const chief = client.openChief((line) => lines.push(line))
    await vi.waitFor(() => expect(heard).toHaveLength(3))
    expect(await client.say({ id: 1, text: 'Hello.' })).toBe(false)
    expect(await client.send({ agentId: 'a', text: 'Go on.' })).toEqual({ ok: true, held: true })
    // A letter of three bytes, cut between two writes.
    const said = Buffer.from('{"heard":{"id":"v","text":"đi thử nào"}}\n')
    const cut = said.indexOf(Buffer.from('ử')) + 1
    stream!.write(said.subarray(0, cut))
    await new Promise((resolve) => setImmediate(resolve))
    stream!.write(said.subarray(cut))
    await vi.waitFor(() => expect(lines).toEqual([PRO, { heard: { id: 'v', text: 'đi thử nào' } }]))
    chief.close()
    expect(heard).toEqual(['{"type":"chiefList","rows":[]}', '{"type":"chief"}', '{"type":"chiefList","rows":[]}',
      '{"type":"chiefSay","id":1,"text":"Hello."}', '{"type":"chiefSend","agentId":"a","text":"Go on."}'])
  })
})
