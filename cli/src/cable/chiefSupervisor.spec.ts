import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChiefSupervisor } from './chiefSupervisor.js'
import { ChiefPolicy } from './chiefPolicy.js'
import { NeedsDial, type NeedRow } from './needs.js'
import type { ChiefSignal } from './chiefSignal.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())
const first = { id: 'a1', machineId: 'm1', engine: 'codex', status: 'working' as const, name: 'Display', lastActivityAt: 10 }
const second = { ...first, id: 'a2', machineId: 'm2', name: 'Audio' }
function rig() {
  let active = true
  let agents = [first, second]
  let base: NeedRow[] = []
  const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'check-chief-')), 'one.json'))
  const ask = vi.fn(async () => '{"issues":[]}')
  const send = vi.fn(async () => ({ ok: true } as const))
  const log = vi.fn()
  const changed = vi.fn()
  const roster = vi.fn(async () => agents)
  const supervisor = new ChiefSupervisor({
    policy, ask, changed, log, send,
    current: () => active,
    roster,
    related: () => ['p1'],
    bound: (a, id) => id === 'source-' + a.id && agents.includes(a as typeof first),
    existing: () => base,
  })
  let i = 0
  const event = (extra: Partial<ChiefSignal> = {}, worker = first) => ({
    agent: worker.id, session: 'source-' + worker.id, engine: worker.engine,
    id: String(++i), kind: 'progress' as const, text: 'I am blocked on which display to ship.', at: Date.now(), ...extra,
  })
  const feed = (...e: ChiefSignal[]) => supervisor.receive(first.machineId, e)
  const enable = () => policy.edit({ op: 'mode', category: 'followups', mode: 'act', revision: policy.view().revision })
  return { log, roster, policy, enable, supervisor, ask, send, changed, event, feed,
    disable: () => { active = false }, remove: () => { agents = [second] }, waiting: (r: NeedRow[]) => { base = r } }
}

it('pushes one quiet decision through the Pro tray without Talk, withdraws it on resolution, refuses the old reply', async () => {
  const { supervisor, feed, event, changed, send, policy } = rig()
  const one = event()
  feed(one, one)
  await vi.advanceTimersByTimeAsync(5000)
  const rows = supervisor.rows()
  expect(rows).toHaveLength(1)
  const row = rows[0]
  expect(row).toMatchObject({ agentId: first.id, takes: true, kind: 'card', act: 'v' })
  expect(row.newAt).toBeUndefined()
  expect(row.text).toMatch(/display/i)
  const tray = new NeedsDial()
  const frame = tray.frame(rows, () => ({ name: 'Display', machine: 'Mac' }), 10, Date.now())
  expect(frame?.items).toHaveLength(1)
  expect(changed).toHaveBeenCalledTimes(1)
  expect(policy.view().history).toEqual([])
  const pin = supervisor.pin(row.id, row.agentId)!
  expect(pin).toBeDefined()
  expect(policy.feedback('Instead, Request a progress check')).toContain('recorded')
  expect(policy.examples()).toHaveLength(1)
  feed(one)
  await vi.advanceTimersByTimeAsync(5000)
  expect(supervisor.rows()).toEqual(rows)
  feed(event({ text: 'Unblocked. The display is working now.' }))
  await vi.advanceTimersByTimeAsync(5000)
  expect(supervisor.rows()).toEqual([])
  expect(changed).toHaveBeenCalledTimes(2)
  expect(await supervisor.answer(pin, 'Use the small display.')).toMatchObject({ ok: false })
  expect(send).not.toHaveBeenCalled()
  supervisor.close()
})

it('reviews ordinary progress across machines and withdraws the conflict when a booking changes', async () => {
  const { supervisor, feed, ask, event } = rig()
  ask.mockResolvedValue(JSON.stringify({ issues: [{ row: 1, kind: 'conflict', related: 2, options: ['protectDemo', 'protectTest'] }] }))
  feed(event({ text: 'Testing the only prototype from 2 to 4 pm.' }))
  supervisor.receive('m2', [event({ text: 'Prototype demo at 3 pm.' }, second)])
  await vi.advanceTimersByTimeAsync(29999)
  expect(ask).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(ask).toHaveBeenCalledOnce()
  expect(supervisor.rows()[0].text).toContain('demo')
  supervisor.receive('m2', [event({ text: 'Prototype demo at 6 pm.' }, second)])
  await vi.advanceTimersByTimeAsync(5000)
  expect(supervisor.rows()).toEqual([])
  supervisor.close()
})

it('a worker question takes priority over an inferred decision and its answer ends both', async () => {
  const { supervisor, waiting, feed, event } = rig()
  feed(event())
  await vi.advanceTimersByTimeAsync(5000)
  const original = supervisor.rows()[0]
  waiting([{...original, id: 'manual'}])
  expect(supervisor.rows()).toEqual([])
  feed(event({kind:'answered',text:''}))
  waiting([])
  await vi.advanceTimersByTimeAsync(5)
  expect(supervisor.rows()).toEqual([])
  supervisor.close()
})

it('sends a granted check once, never generated text, even on repeat evidence', async () => {
  const { supervisor, feed, enable, ask, send, event } = rig()
  enable()
  ask.mockResolvedValue(JSON.stringify({ issues: [{ row: 1, kind: 'repeated', options: ['check', 'owner'] }] }))
  const failed = () => event({ kind: 'result', text: '', failed: 2, passed: 18, check: 'same' })
  feed(failed(), failed())
  await vi.advanceTimersByTimeAsync(10)
  expect(send).toHaveBeenCalledExactlyOnceWith(first, 'Please report progress, blockers, and your next step.')
  expect(supervisor.rows()).toEqual([])
  feed(failed())
  await vi.advanceTimersByTimeAsync(10)
  expect(send).toHaveBeenCalledOnce()
  feed(event({kind:'result',text:'',check:'same',failed:0,passed:20}))
  await vi.advanceTimersByTimeAsync(10)
  expect(supervisor.rows()).toEqual([])
  supervisor.close()
})

it.each(['sign out','replacement','answer','purge','close','stale result'])('cancels work on %s while the model is busy', async change => {
  const { supervisor, disable, feed, remove, event, enable, send, ask } = rig()
  enable()
  let release!: (s: string) => void
  ask.mockReturnValueOnce(new Promise<string>(resolve => { release = resolve }))
  feed(event())
  await vi.advanceTimersByTimeAsync(5000)
  if (change === 'sign out') disable()
  if (change === 'replacement') remove()
  if (change === 'answer') feed(event({ kind: 'answered', text: '' }))
  if (change === 'purge') feed(event({ kind: 'purge', text: '' }))
  if (change === 'close') supervisor.close()
  if (change === 'stale result') feed(event({ text: 'Resolved.' }))
  release(JSON.stringify({issues:[{row:1,kind:'blocked',options:['check','owner']}]}))
  await vi.advanceTimersByTimeAsync(5001)
  expect(send).not.toHaveBeenCalled()
  expect(supervisor.rows()).toEqual([])
  supervisor.close()
})

it('pins a reply to one open choice, handles duplicate Send and ignores dismissal of a different card', async () => {
  const { supervisor, feed, event, send } = rig()
  feed(event())
  await vi.advanceTimersByTimeAsync(5000)
  const row = supervisor.rows()[0]
  expect(supervisor.ignore('other')).toBe(false)
  expect(supervisor.pin(row.id, second.id)).toBeUndefined()
  const pin = supervisor.pin(row.id, first.id)!
  const results = await Promise.all([supervisor.answer(pin, 'Use the first.'), supervisor.answer(pin, 'Use the first.')])
  expect(results.filter(o => o.ok)).toHaveLength(1)
  expect(send).toHaveBeenCalledOnce()
  expect(supervisor.rows()).toEqual([])
  supervisor.close()
})


it('stays idle with no change, coalesces ordinary updates and ignores resend with a new id after reconnection', async () => {
  const { supervisor, feed, ask, event } = rig()
  await vi.advanceTimersByTimeAsync(600000)
  expect(ask).not.toHaveBeenCalled()
  const one = event({text:'Checking the display.'})
  feed(one)
  await vi.advanceTimersByTimeAsync(20000)
  const two = event({text:'Running the display test.'})
  feed(two)
  await vi.advanceTimersByTimeAsync(9999)
  expect(ask).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(ask).toHaveBeenCalledOnce()
  feed(one, two, event({ text: two.text }), event({ kind:'end',text:'' }))
  await vi.advanceTimersByTimeAsync(600000)
  expect(ask).toHaveBeenCalledOnce()
  feed(event({text:'Changed the display.'}),event({kind:'end',text:''}))
  await vi.advanceTimersByTimeAsync(1)
  expect(ask).toHaveBeenCalledTimes(2)
  feed(event({kind:'attempt',text:''}), event({kind:'result',text:''}),event({kind:'end',text:''}))
  await vi.advanceTimersByTimeAsync(600000)
  expect(ask).toHaveBeenCalledTimes(2)
  supervisor.close()
})
it('records only a real second run, skips successful heartbeats and keeps a model outage from holding an active block', async () => {
  const { supervisor, feed, ask, event, send } = rig()
  ask.mockRejectedValue(Error('private'))
  const first = event({ kind:'result',text:'', check:'mic', failed:1 })
  feed(first,first)
  await vi.advanceTimersByTimeAsync(1)
  expect(supervisor.rows()).toEqual([])
  feed({...first,id:'retry'})
  await vi.advanceTimersByTimeAsync(1)
  const row = supervisor.rows()[0]
  expect(row?.text).toContain('twice')
  expect(send).not.toHaveBeenCalled()
  expect(supervisor.ignore(row.id)).toBe(true)
  expect(supervisor.rows()).toEqual([])
  supervisor.close()
})

it('sends only the new portion of the changing worker and keeps unrelated quiet sessions out of the next batch', async () => {
  const { supervisor, feed, ask, event } = rig()
  feed(event({ kind:'request', text:'Please build the display.' }), event({text:'Running display checks.'}))
  supervisor.receive('m2', [event({text:'Designing a new microphone.'}, second)])
  await vi.advanceTimersByTimeAsync(30001)
  expect(ask).toHaveBeenCalledOnce()
  feed(event({text:'Display checks passed.'}), event({kind:'end',text:''}))
  await vi.advanceTimersByTimeAsync(1)
  const calls = ask.mock.calls as unknown as [string, string][]
  const { rows } = JSON.parse(calls[1][1])
  expect(rows).toHaveLength(1)
  expect(rows[0].history.map((e: ChiefSignal) => e.kind)).toEqual(['progress'])
  expect(rows[0].memory.map((m: {kind:string}) => m.kind)).not.toContain('goal')
  supervisor.close()
})

it('does not resend the in-flight part of a turn, even when the newer change invalidates its conclusion', async () => {
  const { supervisor, feed, ask, event } = rig()
  let release!: (s:string)=>void
  ask.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
  feed(event())
  await vi.advanceTimersByTimeAsync(1)
  feed(event({text:'Unblocked. All checks passed.'}), event({kind:'end',text:''}))
  release('{"issues":[]}')
  await vi.advanceTimersByTimeAsync(3)
  const calls = ask.mock.calls as unknown as [string, string][]
  expect(calls).toHaveLength(2)
  expect(JSON.parse(calls[1][1]).rows[0].history).toHaveLength(1)
  expect(calls[1][1]).not.toContain('blocked')
  expect(supervisor.rows()).toEqual([])
  supervisor.close()
})

it('invalidates the outstanding answer as soon as the evidence changes, even to another block', async () => {
  const { supervisor, feed, event, send } = rig()
  feed(event())
  await vi.advanceTimersByTimeAsync(1)
  const first = supervisor.rows()[0]
  const pin = supervisor.pin(first.id, first.agentId)!
  feed(event({text:'I am blocked on choosing a microphone.'}))
  expect(await supervisor.answer(pin,'Choose a smaller display.')).toEqual({ok:false})
  await vi.advanceTimersByTimeAsync(2)
  const replacement = supervisor.rows()[0]
  expect(replacement.id).not.toEqual(first.id)
  expect(replacement.text).toContain('microphone')
  expect(send).not.toHaveBeenCalled()
  supervisor.close()
})

it('recovers from one roster timeout without losing a change or spinning on sign out', async () => {
  const { supervisor, feed, ask, event, disable, roster } = rig()
  roster.mockRejectedValueOnce(new Error('unavailable'))
  feed(event())
  await vi.advanceTimersByTimeAsync(3000)
  expect(ask).toHaveBeenCalledOnce()
  expect(supervisor.rows()).toHaveLength(1)
  feed(event({text:'Resolved.'}))
  disable()
  await vi.advanceTimersByTimeAsync(30)
  expect(vi.getTimerCount()).toBe(0)
  supervisor.close()
})

it('a superseding instruction cuts the wait short and clears stale evidence', async () => {
  const { supervisor, feed, ask, event } = rig()
  feed(event({kind:'request',text:'Prepare a display.'}))
  await vi.advanceTimersByTimeAsync(9000)
  expect(ask).not.toHaveBeenCalled()
  feed(event({kind:'request',text:'Actually switch to the radio instead.'}))
  await vi.advanceTimersByTimeAsync(1)
  expect(ask).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(60000)
  expect(ask).toHaveBeenCalledOnce()
  supervisor.close()
})

it('requires an explicit grounded model proposal for automatic delivery even with a learned preference and a grant', async () => {
  const { supervisor, feed, ask, event, send, policy, enable } = rig()
  enable()
  vi.spyOn(policy,'choose').mockResolvedValue(1)
  ask.mockResolvedValue('{"issues":[]}')
  const fail = () => event({kind:'result',check:'speaker',text:'',failed:1})
  feed(fail(),fail())
  await vi.advanceTimersByTimeAsync(100)
  expect(send).not.toHaveBeenCalled()
  expect(supervisor.rows()).toHaveLength(1)
  supervisor.close()
})

it('keeps a release failure separate from routine test failures without saving work text in the prediction',async()=>{
  const {supervisor,feed,policy,event} = rig()
  const choose = vi.spyOn(policy,'choose')
  const failed = () => event({kind:'result',text:'',check:'private-id',failed:2,passed:26})
  feed(event({text:'Testing the release of private-widget.'}),failed(),failed())
  await vi.advanceTimersByTimeAsync(2)
  feed(event({kind:'request',text:'Check private-widget.'}),failed(),failed())
  await vi.advanceTimersByTimeAsync(2)
  const prompts = choose.mock.calls.map(c=>c[0])
  expect(prompts[0]).toMatch(/release/i)
  expect(prompts[0]).toContain('2 failed')
  expect(prompts[1]).not.toEqual(prompts[0])
  expect(JSON.stringify(prompts)).not.toMatch(/private|widget|source-a1/)
  supervisor.close()
})

it('brings a failed rerun back to Decisions after a delivered check and never loops on its own follow-up',async()=>{
  const {supervisor,feed,ask,enable,send,event} = rig()
  enable()
  ask.mockResolvedValue(JSON.stringify({issues:[{kind:'repeated',row:1,options:['check','owner']}]}))
  const failed = () => event({kind:'result',check:'wake',text:'',failed:2,passed:20})
  const a = failed(), b = failed()
  feed(a,b)
  await vi.advanceTimersByTimeAsync(1)
  expect(send).toHaveBeenCalledOnce()
  feed(b,event({text:'Running the check again.'}))
  await vi.advanceTimersByTimeAsync(2)
  expect(supervisor.rows()).toEqual([])
  feed(failed())
  await vi.advanceTimersByTimeAsync(2)
  expect(send).toHaveBeenCalledOnce()
  const [card] = supervisor.rows()
  expect(card.text).toContain('still failing')
  expect(supervisor.ignore(card.id)).toBe(true)
  feed(failed())
  await vi.advanceTimersByTimeAsync(10)
  expect(supervisor.rows()).toEqual([])
  expect(send).toHaveBeenCalledOnce()
  supervisor.close()
})

it('blocks a fresh tap while a correction is being reviewed, including during a slow model turn',async()=>{
  const {supervisor,feed,event,ask} = rig()
  feed(event())
  await vi.advanceTimersByTimeAsync(2)
  const [row] = supervisor.rows()
  let finish!:(answer:string)=>void
  ask.mockReturnValueOnce(new Promise(resolve=>{finish=resolve}))
  feed(event({text:'Resolved. The team unblocked it.'}))
  await vi.advanceTimersByTimeAsync(20)
  expect(supervisor.pin(row.id,row.agentId)).toBeUndefined()
  finish('{"issues":[]}')
  await vi.advanceTimersByTimeAsync(1)
  expect(supervisor.rows()).toEqual([])
  supervisor.close()
})
