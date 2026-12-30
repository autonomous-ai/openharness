import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Decision, OwnAccess, Step, Trace } from '../types.js'
import { isDue, linesOf, openTrainer, type Trainer } from './trainer.js'

/** The calls of somebody who does not exist, one an hour. */
const HOUR = 60 * 60_000
const at = (hour: number): string => new Date(Date.parse('2026-12-01T00:00:00.000Z') + hour * HOUR).toISOString()
const call = (n: number, more: Partial<Decision> = {}): Decision => ({
  id: `p2-${n}`, t: at(n), called: at(n), kind: 'design', agent: 'secret-agent', machine: 'm1', message: 0, question: `Which colour for part ${n}?`, options: ['Blue', 'White'], facts: [], spoken: '', pick: -1, why: '', by: 'm',
  call: n % 2, words: 'blue', how: 'typed', imported: true, read: 0.97, ...more,
})
const many = (count: number, from = 0): Decision[] => Array.from({ length: count }, (_, n) => call(from + n))
const until = async (is: () => boolean): Promise<void> => { for (let i = 0; i < 400 && !is(); i++) await new Promise((done) => setTimeout(done, 5)); expect(is()).toBe(true) }

describe('when it learns', () => {
  /** Ten in the morning, here: the night that began at three is over. */
  const morning = (() => { const day = new Date('2027-01-20T12:00:00'); day.setHours(10); return day.getTime() })()
  const last = (hoursAgo: number, calls: number): Parameters<typeof isDue>[1] => ({ ready: true, learning: false, at: new Date(morning - hoursAgo * HOUR).toISOString(), calls, newest: at(calls - 1) })
  const never = { ready: false, learning: false }
  it.each<[string, Decision[], Parameters<typeof isDue>[1], boolean, boolean]>([
    ['the first time, while Chief looks back: with enough to be better', many(300), never, false, true],
    ['not before', many(299), never, false, false],
    ['and where there are no more, with what there is', many(100), never, true, true],
    ['but not with next to nothing', many(99), never, true, false],
    ['again with half as many more, by day too', many(450), last(2, 300), false, true],
    ['not with fewer', many(449), last(2, 300), false, false],
    ['a night later with a few more', many(330), last(9, 300), true, true],
    ['once a night', many(330), last(6, 300), true, false],
    ['not where next to nothing is new', many(319), last(9, 300), true, false],
    ['where it had learned from more, with what they decided since then', [...many(500, 500), ...many(20, 2_500)], last(9, 2_439), true, true],
    ['and not without that', many(500, 500), last(9, 2_439), true, false],
    ['never within an hour of the last time, whatever came of that', many(600), last(0.5, 0), false, false],
  ])('%s', (_, calls, state, isAll, is) => { expect(isDue(calls, state, isAll, morning)).toBe(is) })

  // As serve.py says it after a run that failed: when, and of an earlier one what it had learned from. One before today says no `failed`.
  it.each<[string, number, object]>([['the first', 400, { calls: 0, newest: null }], ['the first, and says so', 400, { calls: 0, newest: null, failed: true }], ['a later one', 600, { calls: 300, newest: at(299), failed: true }]])('a night that failed, %s, is tried again the next night and not each hour', (_, count, last) => {
    const calls = many(count)
    let state: Parameters<typeof isDue>[1] = never, nights = 0
    for (let hour = 0; hour < 24; hour++) {
      const now = morning + hour * (HOUR + 60_000)
      if (isDue(calls, state, true, now)) { nights++; state = { ready: false, learning: false, at: new Date(now + 10 * 60_000).toISOString(), ...last } }
    }
    expect(nights).toBe(2)
  })
})

describe('what it is sent', () => {
  it('is all that was written of these calls, and nothing that it does not learn from', () => {
    const asked = { ...call(1), call: undefined, words: undefined, how: undefined, called: undefined, about: 'secret', on: 'aaaaaaaa', n: 4, w: at(1) }
    const file = [asked, { ...call(1), sent: [{ agent: 'secret', ok: true }] }, call(2, { question: 'Delete the old one?' }), { ...call(3), call: undefined, how: undefined }].map((line) => JSON.stringify({ on: 'aaaaaaaa', n: 1, w: at(1), ...line })).join('\n')
    const lines = linesOf(`${file}\n{"half`, [call(1), call(2)]) as Array<Partial<Decision> & { final: boolean }>
    expect(lines.map(({ id, call: its, final }) => [id, its, final])).toEqual([['p2-1', undefined, false], ['p2-1', 1, false], ['p2-2', 0, true]])
    expect(JSON.stringify(lines)).not.toMatch(/secret/)
    expect(lines[1]).toMatchObject({ t: at(1), called: at(1), words: 'blue', read: 0.97, imported: true })
  })
  it('is the newest, where all of them are too much', () => {
    const calls = many(40).map((one) => ({ ...one, facts: ['x'.repeat(60_000), 'x'.repeat(200_000)] })), file = calls.map((one) => JSON.stringify({ on: 'aaaaaaaa', n: 1, w: one.t, ...one })).join('\n')
    const lines = linesOf(file, calls) as Decision[]
    expect(Buffer.byteLength(JSON.stringify(lines))).toBeLessThan(9_100_000)
    expect([lines.length < 40, lines.at(-1)!.id]).toEqual([true, 'p2-39'])
  })
})

describe('at work', () => {
  let folder: string, server: Server, own: OwnAccess | undefined, asked: Array<{ method: string; path: string; key?: string; body?: { zone: string; calls: Decision[] } }>, state: object, status: number
  let accepted: number
  let calls: Decision[], isOver: boolean, changed: () => void, logs: string[], steps: Array<Partial<Step>>, trainer: Trainer | undefined
  beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), 'chief-trainer-'))
    accepted = 0; asked = []; status = 200; state = { ready: false, learning: false }; calls = []; isOver = false; logs = []; steps = []; trainer = undefined; changed = () => {}
    server = createServer((request, response) => {
      let body = ''
      request.on('data', (part) => { body += part }).on('end', () => {
        asked.push({ method: request.method!, path: request.url!, key: request.headers.authorization, ...(body && { body: JSON.parse(body) }) })
        if (request.method === 'PUT' && status === 200) state = { ...state, learning: true }
        response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(state))
      })
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    own = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, key: 'theirs' }
  })
  afterEach(async () => { await trainer?.close(); server.closeAllConnections(); await new Promise((done) => server.close(done)); rmSync(folder, { recursive: true, force: true }) })
  const has = (more: Decision[]): void => { calls = more; writeFileSync(join(folder, 'decisions.jsonl'), calls.map((one, n) => `${JSON.stringify({ on: 'aaaaaaaa', n: n + 1, w: one.t, ...one })}\n`).join('')); changed() }
  const open = (againMs = 10): void => {
    trainer = openTrainer({ book: { folder }, accepted: () => { accepted++ }, decisions: { all: () => [], past: () => calls, follow: (told) => { changed = () => told([]); return () => { changed = () => {} } } }, past: { isOver: () => isOver }, own: () => own, log: (line) => logs.push(line), trace: ((step) => { steps.push(step); return 's' }) as Trace, now: () => Date.parse('2027-01-20T03:00:00.000Z'), againMs })
  }
  const sent = () => asked.filter(({ method }) => method === 'PUT')

  it('discards a pending upload even if the state request replies after it stops', async () => {
    let reply!: (state: Response) => void
    const state = new Promise<Response>((resolve) => { reply = resolve })
    const fetch = vi.fn(() => state)
    vi.stubGlobal('fetch', fetch)
    try {
      has(many(300))
      open()
      expect(fetch).toHaveBeenCalledOnce()
      const stopped = trainer!.close()
      reply(Response.json({ ready: false, learning: false }))
      await stopped
      expect(fetch).toHaveBeenCalledOnce()
      expect(accepted).toBe(0)
    } finally { vi.unstubAllGlobals() }
  })

  it('learns as soon as there is enough, says what came of it, and asks nobody anything', async () => {
    open(10_000)
    await until(() => asked.length === 1)
    expect(accepted).toBe(0)
    expect(asked[0]).toEqual({ method: 'GET', path: '/v1/state', key: 'Bearer theirs' })
    has(many(299))
    await new Promise((done) => setTimeout(done, 30))
    expect(asked).toHaveLength(1)
    has(many(300))
    await until(() => sent().length === 1)
    expect(sent()[0]).toMatchObject({ path: '/v1/calls', key: 'Bearer theirs', body: { zone: Intl.DateTimeFormat().resolvedOptions().timeZone } })
    expect(sent()[0]!.body!.calls).toHaveLength(300)
    // While it learns nothing is sent, whatever is new.
    has(many(700))
    await new Promise((done) => setTimeout(done, 30))
    expect(sent()).toHaveLength(1)
  })
  it('sees when it has learned', async () => {
    has(many(300))
    open()
    await until(() => sent().length === 1)
    state = { ready: true, learning: false, at: '2027-01-20T02:59:00.000Z', calls: 300, newest: at(299), right: 98, of: 120, recalled: 93, alone: null }
    await until(() => steps.length === 1)
    expect(accepted).toBe(1)
    expect(steps[0]).toEqual({ kind: 'think', title: 'Your own model learned from 300 of your calls: 98 right of 120 it had not seen, 93 without it' })
    expect(logs).toEqual(['[chief] their own model: it learns from 300 calls', '[chief] their own model: it learned from 300 calls, right 98 of 120, recalling 93, in use'])
    expect(sent()).toHaveLength(1)
  })
  it('says of a night that failed that nothing was learned, not that it learned from none', async () => {
    has(many(300))
    open()
    await until(() => sent().length === 1)
    state = { ready: false, learning: false, at: '2027-01-20T02:59:00.000Z', calls: 0, newest: null, failed: true }
    await until(() => steps.length === 1)
    expect(steps[0]).toEqual({ kind: 'think', title: 'Your own model could not learn from your calls this time. It tries again tonight' })
    expect(logs.at(-1)).toBe('[chief] their own model: a night failed, and is tried again the next one')
  })
  it('says once that it cannot be asked, tries again by itself, and sends no word of theirs into the log', async () => {
    has(many(300))
    status = 404
    open(5)
    await until(() => asked.length >= 3)
    expect(logs).toEqual(['[chief] their own model: it could not be asked (it answered 404)'])
    status = 200
    await until(() => sent().length === 1)
    expect(logs.join()).not.toMatch(/colour|blue/)
  })
  it('does nothing where there is no way to one', async () => {
    own = undefined
    has(many(400))
    open(5)
    has(many(800))
    await new Promise((done) => setTimeout(done, 40))
    expect([asked, logs]).toEqual([[], []])
  })
})
