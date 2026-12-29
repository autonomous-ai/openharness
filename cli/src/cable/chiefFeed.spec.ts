/**
 * Design — Watch my agents, delivery between owned computers.
 *
 * The devices service gates every read on the authenticated owner. A signed-in source
 * keeps only a recent window of masked signals in RAM. The first request pins the tail,
 * each later request acknowledges the preceding page, and a duplicate can retry it.
 * One outstanding read per watch and one client per ready owned machine bound fan-out.
 * Purge removes queued text. Changing owners or stopping drops every watch and row.
 * A missing watch or overwritten page marks a gap. No history query or disk migration.
 * Older hosts refuse the new op. Retries back off, logging only counts and categories.
 * All three desktops use the same encrypted settings request and machine selector.
 */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { unwrapPayload, wrapPayload } from '../lib/e2ee/core.js'
import { harnessDevicesRequest, type HarnessDevicesService } from '../lib/harnessDevices.js'
import { ChiefFeed, ChiefPeers } from './chiefFeed.js'
import type { ChiefSignal } from './chiefSignal.js'
import { openProject } from './chiefThreads.js'

vi.mock('./chiefThreads.js', () => ({ openProject: vi.fn() }))

const signal = (id: number, fields: Partial<ChiefSignal> = {}): ChiefSignal => ({
  agent: 'worker', session: 'thread', engine: 'codex', id: 'event-' + id, kind: 'progress',
  at: 1_800_000_000_000 + id, text: 'Testing the prototype.', ...fields,
})
const start = () => ({ op: 'observe', watch: randomUUID() })
const unavailable = { error: 'CHIEF_UNAVAILABLE' }
const bad = { error: 'BAD_DEVICE_SETTINGS' }
const page = (after: number, ...events: ChiefSignal[]) => ({ ok: true, after, events })
const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('ChiefFeed', () => {
  const log = vi.fn()
  let owner: string | undefined
  let feed: ChiefFeed
  beforeEach(() => {
    owner = 'account'
    feed = new ChiefFeed(() => owner, log)
  })
  afterEach(() => feed.close())

  it('starts at the tail, holds one request and replays only the unacknowledged page', async () => {
    const watch = start()
    expect(await feed.observe(watch)).toEqual(page(0))
    const held = feed.observe({ ...watch, after: 0 })
    expect(await feed.observe({ ...watch, after: 0 })).toEqual({ error: 'CHIEF_BUSY' })
    await advance(19_999)
    const a = signal(1, { kind: 'attempt', text: '', check: 'wake', failed: 2 })
    const b = signal(2, { kind: 'attempt', text: '', check: 'wake', failed: 2 })
    feed.publish([a, a, b, { ...a, session: 'second' }])
    const reply = page(3, a, b, { ...a, session: 'second' })
    expect(await held).toEqual(reply)
    expect(await feed.observe({ ...watch, after: 0 })).toEqual(reply)
    const later = start()
    expect(await feed.observe(later)).toEqual(page(3))
    expect(await feed.observe({ ...later, after: 0 })).toEqual(bad)
    expect(await feed.observe({ ...later, after: 4 })).toEqual(bad)
    const both = [watch, later].map(w => feed.observe({ ...w, after: 3 }))
    feed.publish([a, b])
    await advance(19_999)
    feed.publish([signal(3)])
    expect(await Promise.all(both)).toEqual([page(4, signal(3)), page(4, signal(3))])
    expect(await feed.observe({ ...watch, after: 0 })).toEqual(bad)
    expect(log.mock.calls.flat().join(' ')).not.toMatch(/thread|account|worker|wake|prototype/)
  })

  it('renews a quiet watch before the service deadline and refuses malformed or invented lookbacks', async () => {
    for (const input of [null, {}, { ...start(), after: -1 }, { ...start(), owner: true }]) {
      expect(await feed.observe(input)).toEqual(bad)
    }
    const watch = start()
    await feed.observe(watch)
    feed.publish([signal(1)])
    const other = { ...start(), after: 0 }
    expect(await feed.observe(other)).toEqual({ ...page(1), gap: true })
    const held = feed.observe({ ...other, after: 1 })
    await advance(20_000)
    expect(await held).toEqual(page(1))
  })

  it('retains the original starting point if registration was lost, then forgets an abandoned log', async () => {
    const watch = start()
    expect(await feed.observe(watch)).toEqual(page(0))
    feed.publish([signal(1)])
    expect(await feed.observe(watch)).toEqual(page(0))
    expect(await feed.observe({ ...watch, after: 0 })).toEqual(page(1, signal(1)))
    await advance(300_000)
    expect(vi.getTimerCount()).toBe(0)
    feed.publish([signal(2)])
    expect(await feed.observe({ ...watch, after: 1 })).toEqual({ ...page(0), gap: true })
  })

  it('keeps the latest 1024 observations, sends at most 32 per reply and reports dropped rows', async () => {
    const watch = start()
    await feed.observe(watch)
    const events = Array.from({ length: 1025 }, (_, i) => signal(i, { text: '界'.repeat(512) }))
    feed.publish(events.slice(0, 1024))
    feed.publish(events.slice(1024))
    const first = await feed.observe({ ...watch, after: 0 })
    expect(first).toEqual({ ...page(33, ...events.slice(1, 33)), gap: true })
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(256 * 1024)
    expect(await feed.observe({ ...watch, after: 33 })).toEqual(page(65, ...events.slice(33, 65)))
    expect(log).toHaveBeenCalled()
  })

  it('surfaces a truncated publish, rejects extra fields and snapshots only masked text', async () => {
    const watch = start()
    await feed.observe(watch)
    const token = 'sk-' + 'a'.repeat(30)
    const a = signal(1, { text: 'Trying again', check: 'wake' })
    feed.publish([{ ...a, machine: 'other' } as ChiefSignal, signal(2, { text: 'A'.repeat(8193) }),
      signal(3, { text: 'Trying ' + token, check: token }), a])
    a.text = 'private mutation'
    expect(await feed.observe({ ...watch, after: 0 })).toEqual(page(1,
      signal(1, { text: 'Trying again', check: 'wake', gap: true })))
    feed.publish(Array.from({ length: 1030 }, (_, i) => signal(100 + i)))
    const reply = await feed.observe({ ...watch, after: 1 })
    expect((reply.events as ChiefSignal[])[0]).toEqual(signal(106, { gap: true }))
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private|other|sk-|Trying/)
  })

  it('rejects a whole sensitive observation before transport and flags the gap', async () => {
    const watch = start()
    await feed.observe(watch)
    const text = 'test Lamp_' + 'x'.repeat(24)
    const url = 'https://example:p@unit.test'
    feed.publish([signal(1, { text }), signal(2, { text: url.padStart(512, 'a') }), signal(3)])
    const reply = await feed.observe({ ...watch, after: 0 })
    expect(reply).toEqual(page(1, signal(3, { gap: true })))
  })

  it('removes purged text from retries without losing an unrelated observation', async () => {
    const watch = start()
    await feed.observe(watch)
    const other = signal(2, { session: 'other' })
    const purge = signal(3, { kind: 'purge', text: '' })
    feed.publish([signal(1, { text: 'already forgotten' }), other])
    feed.publish([purge])
    expect(await feed.observe({ ...watch, after: 0 })).toEqual({ ...page(3, other, purge), gap: true })
  })

  it('refuses a signed-out source and rechecks the owner even after a held read wakes', async () => {
    const watch = start()
    owner = undefined
    feed.publish([signal(1)])
    expect(await feed.observe(watch)).toEqual(unavailable)
    owner = 'first'
    expect(await feed.observe(watch)).toEqual(page(0))
    const held = feed.observe({ ...watch, after: 0 })
    feed.publish([signal(2)])
    owner = 'second'
    expect(await held).toEqual(unavailable)
    const second = start()
    expect(await feed.observe(second)).toEqual(page(0))
    const waiting = feed.observe({ ...second, after: 0 })
    owner = undefined
    feed.publish([])
    expect(await waiting).toEqual(unavailable)
    owner = 'third'
    expect(await feed.observe({ ...watch, after: 1 })).toEqual({ ...page(0), gap: true })
    const last = feed.observe({ ...watch, after: 0 })
    feed.close()
    feed.publish([signal(3)])
    expect(await last).toEqual(unavailable)
    expect(await feed.observe(watch)).toEqual(unavailable)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('bounds simultaneous coordinators, retiring an idle watch before a live one', async () => {
    const watches = Array.from({ length: 16 }, start)
    for (const watch of watches) await feed.observe(watch)
    const held = watches.map(watch => feed.observe({ ...watch, after: 0 }))
    expect(await feed.observe(start())).toEqual({ error: 'CHIEF_BUSY' })
    await advance(20_000)
    await Promise.all(held)
    expect(await feed.observe(start())).toEqual(page(0))
    expect(await feed.observe({ ...watches[0], after: 0 })).toEqual({ ...page(0), gap: true })
  })
})

type Reply = Record<string, unknown>
const client = (machineId = 'there') => ({
  machineId,
  request: vi.fn<(type: string, body?: Reply, timeout?: number) => Promise<Reply>>(() => new Promise(() => {})),
  close: vi.fn(),
})
const open = vi.mocked(openProject)
function pending<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

describe('ChiefPeers', () => {
  const log = vi.fn()
  const receive = vi.fn<(machine: string, events: ChiefSignal[]) => void>()
  let peers: ChiefPeers
  beforeEach(() => { peers = new ChiefPeers(receive, log) })
  afterEach(() => peers.close())

  it('opens one client for each selected computer, never falling back to this one', async () => {
    const targets = Array.from({ length: 18 }, (_, i) => 'peer-' + i)
    const opened: ReturnType<typeof client>[] = []
    open.mockImplementation(async id => {
      const remote = client(id)
      opened.push(remote)
      return remote
    })
    const ids = ['', ' ', 'bad\nid', 'x'.repeat(200), 'peer-0', ...targets]
    peers.sync(ids)
    peers.sync(ids)
    await advance()
    expect(log).toHaveBeenCalledExactlyOnceWith('chief peer limit=16')
    expect(open.mock.calls.map(([id]) => id)).toEqual(targets.slice(0, 16))
    for (const remote of opened) expect(remote.request).toHaveBeenCalledTimes(1)
    peers.sync(['peer-1'])
    expect(opened[0].close).toHaveBeenCalledOnce()
    expect(opened[1].close).not.toHaveBeenCalled()
    peers.close()
    peers.sync(['new'])
    expect(open).toHaveBeenCalledTimes(16)
    expect(opened[1].close).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('uses only the selected machine and ignores replies after sign-out, even on immediate rejoin', async () => {
    const remote = client()
    const next = client('unexpected')
    const reply = pending<Reply>()
    remote.request.mockResolvedValueOnce(page(0)).mockReturnValueOnce(reply.promise)
    open.mockResolvedValueOnce(remote).mockResolvedValueOnce(next)
    peers.sync(['there'])
    await advance(10)
    expect(remote.request).toHaveBeenCalledTimes(2)
    peers.sync([])
    peers.sync(['there'])
    reply.resolve(page(1, signal(1)))
    await advance()
    expect(receive).not.toHaveBeenCalled()
    expect(remote.close).toHaveBeenCalledOnce()
    expect(next.request).not.toHaveBeenCalled()
    expect(next.close).toHaveBeenCalledOnce()
  })

  it('delivers 100 live workers per source in order with identical IDs on two computers', async () => {
    const reports = Array.from({ length: 100 }, (_, i) => signal(i, { agent: 'worker-' + i, session: 'session-' + i }))
    const updates = new Map<string, ChiefFeed>()
    const remotes = ['first', 'second'].map(id => {
      const feed = new ChiefFeed(() => 'account', log)
      updates.set(id, feed)
      const remote = client(id)
      remote.request.mockImplementation((_type, body) => feed.observe((body?.patch as Reply).chief))
      open.mockResolvedValueOnce(remote)
      return remote
    })
    try {
      peers.sync([...updates.keys()])
      await advance(10)
      for (const feed of updates.values()) feed.publish([...reports, ...reports])
      await advance(100)
      for (const remote of remotes) {
        const batches = receive.mock.calls.filter(([id]) => id === remote.machineId).map(([, events]) => events)
        expect(batches.map(batch => batch.length)).toEqual([32, 32, 32, 4])
        expect(batches.flat()).toEqual(reports)
        expect(remote.request).toHaveBeenCalledTimes(6) // registration, four pages, one held wait
      }
      expect(open).toHaveBeenCalledTimes(2)
    } finally {
      peers.close()
      for (const feed of updates.values()) feed.close()
    }
  })

  it('closes late opens after a deadline or shutdown and stops retrying a missing machine', async () => {
    const late = client()
    const stopped = client()
    const first = pending<typeof late>()
    const second = pending<typeof stopped>()
    open.mockRejectedValue(Error('private connection detail'))
      .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    peers.sync(['there', 'elsewhere'])
    await advance()
    peers.sync(['there'])
    second.resolve(stopped)
    await advance(30_000)
    first.resolve(late)
    await advance()
    expect(stopped.close).toHaveBeenCalledOnce()
    expect(late.close).toHaveBeenCalledOnce()
    expect(late.request).not.toHaveBeenCalled()
    await advance(60 * 60_000)
    expect(open.mock.calls.filter(([id]) => id === 'there')).toHaveLength(4)
    expect(vi.getTimerCount()).toBe(0)
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/there|elsewhere|private/)
  })

  it('ignores a disconnect after removal and a handoff that stops the coordinator', async () => {
    const remote = client()
    let disconnect!: (reason: Error) => void
    remote.request.mockReturnValueOnce(new Promise((_, reject) => { disconnect = reject }))
      .mockResolvedValueOnce(page(0)).mockResolvedValueOnce(page(1, signal(1)))
    open.mockResolvedValue(remote)
    peers.sync(['there'])
    await advance()
    peers.sync([])
    disconnect(Error('private'))
    receive.mockImplementationOnce(() => peers.close())
    peers.sync(['there'])
    await advance(10)
    expect(log).not.toHaveBeenCalled()
    expect(receive).toHaveBeenCalledExactlyOnceWith('there', [signal(1)])
    expect(remote.close).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['BAD_DEVICE_SETTINGS', 'OWNER_REQUIRED', 'UNSUPPORTED', 'CHIEF_UNAVAILABLE'])(
    'backs off %s despite repeated roster updates', async error => {
      const remote = client()
      remote.request.mockResolvedValue({ ...page(1, signal(1)), error })
      open.mockResolvedValue(remote)
      peers.sync(['there'])
      await advance(60_000)
      peers.sync(['there'])
      expect(open).toHaveBeenCalledOnce()
      expect(remote.close).toHaveBeenCalledOnce()
      expect(receive).not.toHaveBeenCalled()
      await advance(240_000)
      peers.sync(['there'])
      await advance()
      expect(open).toHaveBeenCalledTimes(2)
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/there|thread|prototype/)
    })

  it('waits past a bare completion and forwards the actual report with its body once', async () => {
    const remote = client()
    remote.request.mockResolvedValueOnce(bad)
    const lookup = client()
    lookup.request.mockResolvedValue({sessions:[{id:'original'}]})
    open.mockResolvedValueOnce(remote).mockResolvedValue(lookup)
    peers.sync(['there'])
    await advance()
    const e = {machineId:'there',agentId:'worker',kind:'done' as const,text:'done',recap:''}
    const engine = ()=>'claude'
    peers.card(e,engine)
    await advance()
    expect(receive).not.toHaveBeenCalled()
    expect(lookup.request).not.toHaveBeenCalled()
    const report = {...e,kind:'summary' as const,recap:'The lab build passed 8 of 9.',text:'Still blocked on the noisy case.'}
    peers.card(report,engine)
    peers.card(report,engine)
    await advance()
    expect(receive).toHaveBeenCalledOnce()
    expect(receive.mock.calls[0][1]).toMatchObject([
      {kind:'progress',gap:true,text:'The lab build passed 8 of 9. Still blocked on the noisy case.'},{kind:'end'},
    ])
    peers.card({...report, recap:'Run finished.', text:'password is private'},engine)
    await advance()
    expect(receive.mock.calls.at(-1)![1][0].text).toBe('Run finished.')
  })

  it('uses the whole matching end turn even when the blocker is after the first 512 characters', async () => {
    const remote = client()
    remote.request.mockResolvedValueOnce(bad)
    const lookup = client()
    const report = {kind:'summary' as const,recap:'Display update.',text:'Testing is running.'}
    const fullText = 'Testing is running on `build-42`.\n\n' + 'Good so far. '.repeat(95) + '\nI am blocked on approval.'
    const sessions = [{id:'original',agentId:'worker',engine:'claude'}]
    lookup.request.mockResolvedValueOnce({sessions}).mockResolvedValueOnce({events:[
      {...report,recap:'Other.',fullText:'Older answer.'},{...report,fullText},
    ]}).mockResolvedValueOnce({sessions})
    open.mockResolvedValueOnce(remote).mockResolvedValue(lookup)
    peers.sync(['there'])
    await advance()
    peers.card({...report,machineId:'there',agentId:'worker'},()=>'claude')
    await advance()
    expect(receive.mock.calls[0]?.[1][0]).toMatchObject({kind:'progress',text:fullText,source:'answer'})
    expect(JSON.stringify(log.mock.calls)).not.toContain('approval')
  })

  it('uses visible progress on an older linked machine once, and pins it to the live remote session', async () => {
    const remote = client()
    remote.request.mockResolvedValueOnce(bad)
    const lookup = client()
    lookup.request.mockResolvedValue({sessions:[{id:'old-source'}]})
    open.mockResolvedValueOnce(remote).mockResolvedValue(lookup)
    peers.sync(['there'])
    await advance()
    expect(peers.coverage()).toEqual({live:0,cards:1,unavailable:0})
    const event = {machineId:'there',agentId:'worker',kind:'processing' as const,text:'Busy',recap:'',update:'Blocked on color.'}
    const engine = vi.fn(()=>'codex')
    peers.card({...event,subagent:true},engine)
    peers.card({...event,undelivered:true},engine)
    peers.card({...event,update:undefined},engine)
    peers.card({...event,update:'Password is private.'},engine)
    peers.card(event,engine)
    peers.card(event,engine)
    await advance()
    expect(receive).toHaveBeenCalledOnce()
    expect(receive.mock.calls[0]).toMatchObject(['there',[{agent:'worker',session:'old-source',engine:'codex',kind:'progress',gap:true,text:event.update}]])
    expect(lookup.request).toHaveBeenCalledWith('sessions_list',{agentId:'worker'},expect.any(Number))
    peers.card(event,engine)
    await advance(30_000)
    expect(lookup.request).toHaveBeenCalledOnce()
    peers.card({...event,kind:'summary',recap:'Resolved.'},engine)
    await advance()
    expect(receive.mock.calls[1][1]).toMatchObject([{kind:'progress',text:'Resolved.'},{kind:'end'}])
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/there|color|Resolved|old-source/)
  })

  it('accepts a retry of the same summary after a failed lookup and remembers it only after delivery', async () => {
    const old = client()
    old.request.mockResolvedValueOnce(bad)
    const lookup = client()
    lookup.request.mockRejectedValueOnce(Error('private'))
      .mockResolvedValueOnce({error:'NOT_READY'})
      .mockResolvedValueOnce({sessions:[]})
      .mockResolvedValueOnce({sessions:[{id:'other',engine:'claude'}]})
      .mockResolvedValueOnce({sessions:[{id:'other',agentId:'other'}]})
      .mockResolvedValueOnce({sessions:[{id:'other',active:false}]})
      .mockResolvedValueOnce({sessions:[{id:'bad id'}]})
      .mockResolvedValue({sessions:[{id:'verified',engine:'codex',agentId:'worker'}]})
    open.mockResolvedValueOnce(old).mockResolvedValueOnce(client('wrong')).mockResolvedValue(lookup)
    peers.sync(['there'])
    await advance()
    const event = {machineId:'there',agentId:'worker',kind:'done' as const,text:'Blocked on a charger.',recap:''}
    peers.card(event,()=>undefined)
    peers.card({...event, agentId:'bad id'},()=> 'codex')
    expect(open).toHaveBeenCalledOnce()
    for (let i=0; i<9; i++) {
      expect(receive).not.toHaveBeenCalled()
      peers.card(event,()=> 'codex')
      peers.card(event,()=> 'codex')
      await advance()
    }
    peers.card(event,()=> 'codex')
    await advance()
    expect(lookup.request).toHaveBeenCalledTimes(8)
    expect(receive).toHaveBeenCalledOnce()
    expect(receive.mock.calls[0][1][0]).toMatchObject({session:'verified', text:event.text, gap:true})
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private|charger|other|verified|wrong/)
  })

  it('caps a burst of older summaries, retries missed ones and evicts the oldest delivery', async () => {
    const old = client()
    old.request.mockResolvedValueOnce(bad)
    const lookup = client()
    const held = pending<Reply>()
    lookup.request.mockReturnValueOnce(held.promise).mockResolvedValue({sessions:[{id:'session'}]})
    open.mockResolvedValueOnce(old).mockResolvedValue(lookup)
    peers.sync(['there'])
    await advance()
    const enqueue = (i:number) => peers.card({machineId:'there',agentId:'w'+i,kind:'summary',
      text:'',recap:'I am blocked.'},()=> 'codex')
    for (let i=0; i<65; i++) enqueue(i)
    await advance()
    expect(log).toHaveBeenCalledWith('chief summary backlog full')
    expect(lookup.request).toHaveBeenCalledOnce()
    held.resolve({sessions:[{id:'session'}]})
    await advance()
    expect(receive).toHaveBeenCalledTimes(64)
    for (let i=64; i<257; i++) {
      enqueue(i)
      await advance()
    }
    enqueue(0)
    enqueue(256)
    await advance()
    expect(receive).toHaveBeenCalledTimes(258)
    expect(receive.mock.calls.at(-1)?.[1][0].agent).toBe('w0')
  })

  it('drops a stale summary lookup if the selection vanishes while connecting', async()=>{
    const old=client()
    old.request.mockResolvedValueOnce(bad)
    const wait=pending<ReturnType<typeof client>>()
    const lookup=client()
    open.mockResolvedValueOnce(old).mockImplementationOnce(async()=>await wait.promise as unknown as Awaited<ReturnType<typeof openProject>>)
    peers.sync(['there'])
    await advance()
    peers.card({machineId:'there',agentId:'worker',kind:'done',text:'I am blocked.',recap:''},()=> 'codex')
    peers.sync([])
    wait.resolve(lookup)
    await advance()
    expect(lookup.close).toHaveBeenCalledOnce()
    expect(lookup.request).not.toHaveBeenCalled()
    expect(receive).not.toHaveBeenCalled()
  })

  it('never uses an older progress card after authentication refusal or when a source disappears during lookup',async()=>{
    const remote = client()
    remote.request.mockResolvedValueOnce({error:'OWNER_REQUIRED'})
    const before = client('older')
    before.request.mockResolvedValueOnce(bad)
    const lookup = client('older')
    const wait = pending<Reply>()
    lookup.request.mockReturnValue(wait.promise)
    open.mockResolvedValueOnce(remote).mockResolvedValueOnce(before).mockResolvedValue(lookup)
    peers.sync(['there','older'])
    await advance()
    expect(peers.coverage()).toEqual({live:0,cards:1,unavailable:1})
    const event = {machineId:'there',agentId:'worker',kind:'summary' as const,text:'',recap:'Waiting on color.'}
    peers.card(event,()=> 'codex')
    peers.card({...event,machineId:'unlinked'},()=> 'codex')
    await advance()
    expect(open).toHaveBeenCalledTimes(2)
    peers.card({...event,machineId:'older'},()=> 'codex')
    await advance()
    peers.sync([])
    wait.resolve({sessions:[{id:'stale'}]})
    await advance()
    expect(receive).not.toHaveBeenCalled()
  })

  it('backs off an unlinked or unowned selector before a request can start', async () => {
    for (const code of ['NO_PEER_LINK', 'NOT_YOUR_MACHINE', 'MACHINE_OFFLINE']) {
      open.mockRejectedValueOnce(Object.assign(Error('private account'), { code }))
    }
    peers.sync(['unlinked', 'guest', 'offline'])
    await advance(60_000)
    peers.sync(['unlinked', 'guest', 'offline'])
    expect(open).toHaveBeenCalledTimes(3)
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private|unlinked|guest|offline/)
  })

  it('bounds a peer that continually resets instead of holding a watch', async () => {
    const remote = client()
    remote.request.mockResolvedValueOnce(page(0)).mockResolvedValue({ ...page(0), gap: true })
    open.mockResolvedValue(remote)
    peers.sync(['there'])
    await advance(60_000)
    expect(remote.request.mock.calls.length).toBeLessThan(8)
    expect(vi.getTimerCount()).toBe(0)
    expect(receive).not.toHaveBeenCalled()
  })

  it('backs off a source that repeatedly advances its cursor with the same event', async () => {
    const remote = client()
    let n = 0
    remote.request.mockResolvedValueOnce(page(0)).mockImplementation(async () => page(++n, signal(1)))
    open.mockResolvedValue(remote)
    peers.sync(['there'])
    await advance(100)
    expect(receive).toHaveBeenCalledOnce()
    expect(remote.request.mock.calls.length).toBeLessThan(8)
    await advance(60_000)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('never spins on fast empty renewals or delivers malformed, oversized or unsequenced pages', async () => {
    for (const reply of [
      page(0), page(4, signal(1)), page(1, { ...signal(1), owner: 'fake' } as ChiefSignal),
      page(1, { ...signal(1), machine: 'fake' } as ChiefSignal), page(1, signal(1, { text: 'x'.repeat(8193) })),
      page(33, ...Array.from({ length: 33 }, (_, i) => signal(i))), { events: null }, { error: 'SERVICE_UNAVAILABLE' },
    ]) {
      const remote = client()
      remote.request.mockResolvedValueOnce(page(0)).mockResolvedValue(reply)
      open.mockResolvedValueOnce(remote)
      peers.sync(['there'])
      await advance(500)
      expect(remote.request).toHaveBeenCalledTimes(2)
      expect(remote.close).toHaveBeenCalledOnce()
      peers.sync([])
    }
    expect(receive).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('never imports history sent with the initial reply', async () => {
    const remote = client()
    remote.request.mockResolvedValueOnce(page(1, signal(1)))
    open.mockResolvedValueOnce(remote)
    peers.sync(['there'])
    await advance()
    expect(remote.close).toHaveBeenCalledOnce()
    expect(receive).not.toHaveBeenCalled()
  })

  it('acknowledges only after handoff, deduplicates per binding and preserves gaps across duplicate pages', async () => {
    const first = client(), second = client()
    const a = signal(1), b = signal(2)
    first.request.mockResolvedValueOnce(page(0)).mockResolvedValueOnce(page(1, a))
    second.request.mockResolvedValueOnce(page(2, a, a))
      .mockResolvedValueOnce({ ...page(5, a), gap: true })
      .mockResolvedValueOnce(page(6, b))
    receive.mockImplementationOnce(() => { throw Error('private storage failure') })
    open.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    peers.sync(['there'])
    await advance(1100)
    expect(first.close).toHaveBeenCalledOnce()
    expect(second.request.mock.calls[0]).toEqual(first.request.mock.calls[1])
    expect(receive.mock.calls).toEqual([['there', [a]], ['there', [a]], ['there', [{ ...b, gap: true }]]])
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/there|private|thread|prototype/)
  })
})

it('carries live changes through encrypted settings requests across a lost reply and source restart', async () => {
  const log = vi.fn(), receive = vi.fn()
  let feed = new ChiefFeed(() => 'account', log)
  const observeChief = vi.fn((input: unknown) => feed.observe(input))
  const host: HarnessDevicesService = {
    observeChief, status: vi.fn(), set: vi.fn(), pets: vi.fn(), petDial: vi.fn(), petsChanged: vi.fn(),
  }
  const key = new Uint8Array(32).fill(37)
  const wire: string[] = []
  function across(type: string, payload: Reply) {
    const packet = wrapPayload(key, 'p', wire.length + 1, type, undefined, payload)
    wire.push(JSON.stringify(packet))
    return unwrapPayload(key, packet.__e2e, type, undefined) as Reply
  }
  const remote = client(), peers = new ChiefPeers(receive, log)
  let owner = true, drop = false
  remote.request.mockImplementation(async (type, body) => {
    const requestId = randomUUID()
    const request = across(type, { ...body, requestId })
    // services/devices.ts checks the authenticated asker outside the settings handler.
    const reply = owner ? await harnessDevicesRequest(host, type, request) : { error: 'OWNER_REQUIRED' }
    const result = across(type + '_result', { ...reply, requestId })
    if (drop) { drop = false; throw Error('lost') }
    return result
  })
  open.mockResolvedValue(remote)
  try {
    await feed.observe(start())
    feed.publish([signal(0)])
    peers.sync(['there'])
    await advance(10)
    expect(observeChief).toHaveBeenCalledTimes(2)
    expect(remote.request).toHaveBeenLastCalledWith('harness_device_settings', {
      id: 'chief', patch: { chief: { op: 'observe', watch: expect.any(String), after: 1 } },
    }, 25_000)
    expect(receive).not.toHaveBeenCalled()
    await advance(20_000)
    expect(open).toHaveBeenCalledOnce()
    expect(remote.request).toHaveBeenCalledTimes(3)
    const a = signal(1), b = signal(2)
    drop = true
    feed.publish([a])
    await advance(10)
    expect(receive).not.toHaveBeenCalled()
    feed.publish([b])
    await advance(1000)
    expect(open).toHaveBeenCalledTimes(2)
    expect(receive.mock.calls).toEqual([['there', [a, b]]])
    const old = feed
    feed = new ChiefFeed(() => 'account', log)
    old.close()
    await advance(10)
    feed.publish([signal(0)])
    await advance(10)
    expect(receive).toHaveBeenCalledOnce()
    // A running source can restart without a roster change.
    await advance(1100)
    expect(open).toHaveBeenCalledTimes(3)
    feed.publish([a, signal(3)])
    await advance(10)
    expect(receive.mock.calls[1]).toEqual(['there', [{ ...signal(3), gap: true }]])
    peers.sync([])
    owner = false
    const count = observeChief.mock.calls.length
    peers.sync(['there'])
    await advance(10)
    expect(observeChief).toHaveBeenCalledTimes(count)
    expect(receive).toHaveBeenCalledTimes(2)
    expect(wire.join('')).not.toMatch(/thread|prototype|worker|observe/)
    expect(host.set).not.toHaveBeenCalled()
  } finally {
    peers.close()
    feed.close()
  }
})
