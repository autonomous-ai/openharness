import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chiefTraceHandler } from './chiefTrace.js'
import { REFUSED, type ListenerStream } from '../services/devicesListener.js'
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
  const lookup = vi.fn(async (): Promise<string | undefined> => undefined)
  const ask = vi.fn(async (_system:string, _input:string) => '{"issues":[]}')
  const send = vi.fn(async (_worker: {id:string}, _words:string):Promise<{ok:true;queued?:true}> => ({ok:true}))
  const verify = vi.fn(async (_agent: {id:string})=>true)
  const log = vi.fn()
  const changed = vi.fn()
  const roster = vi.fn(async () => agents)
  const supervisor = new ChiefSupervisor({
    policy, ask, changed, log, send, verify, request:lookup,
    source: () => ({machine:'Office', feed:'Live events'}),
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
  const enable = () => policy.edit({ op: 'mode', category: 'testHelp', mode: 'act', revision: policy.view().revision })
  return { log, agents, lookup, verify, roster, policy, enable, supervisor, ask, send, changed, event, feed,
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
  const { supervisor, feed, ask, event, log } = rig()
  feed(event({ kind:'request', text:'Please build the display.' }), event({text:'Running display checks.'}))
  supervisor.receive('m2', [event({text:'Designing a new microphone.'}, second)])
  await vi.advanceTimersByTimeAsync(30001)
  expect(ask).toHaveBeenCalledOnce()
  feed(event({text:'Display checks passed.'}), event({kind:'end',text:''}))
  await vi.advanceTimersByTimeAsync(1)
  expect(log).toHaveBeenCalledTimes(2)
  expect(log.mock.calls[0][0]).toMatch(/^chief review sessions=2 .* changes=3 context=0$/)
  expect(log.mock.calls[1][0]).toMatch(/^chief review sessions=1 .* changes=1 context=0$/)
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/microphone|display|source-a1/)
  const calls = ask.mock.calls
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
  const calls = ask.mock.calls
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

it('keeps a request that requires owner approval in Decisions even with automatic progress checks', async () => {
  const {supervisor, feed, enable, ask, send, event} = rig()
  enable()
  ask.mockResolvedValue(JSON.stringify({issues:[{row:1,kind:'repeated',options:['check','owner']}]}))
  const failed = () => event({kind:'result',check:'wake',text:'',failed:1,passed:14})
  feed(event({kind:'request',text:'Get approval before the public release.'}),failed(),failed())
  await vi.advanceTimersByTimeAsync(1)
  expect(send).not.toHaveBeenCalled()
  expect(supervisor.rows()).toHaveLength(1)
  expect(supervisor.rows()[0].text).toMatch(/approval/i)
  supervisor.close()
})


it('allows four lookups together, drops stale results and releases work on the shared deadline',async()=>{
  const {supervisor, event, ask, roster, agents, lookup, feed} = rig()
  const group = Array.from({length:6}, (_,i) => ({...first,id:'worker'+i}))
  agents.push(...group)
  let finish!: (text: string) => void
  lookup.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
    .mockRejectedValueOnce(Error('offline')).mockImplementation(()=>new Promise(()=>{}))
  feed(...group.map(worker=>event({gap:true},worker)))
  await vi.advanceTimersByTimeAsync(1)
  expect(roster).toHaveBeenCalledOnce()
  expect(lookup).toHaveBeenCalledTimes(4)
  feed(event({kind:'purge',text:''},group[0]))
  finish('Get approval before releasing.')
  await vi.advanceTimersByTimeAsync(750)
  expect(ask).toHaveBeenCalledOnce()
  expect(JSON.parse(ask.mock.calls[0][1]).rows).toHaveLength(5)
  expect(ask.mock.calls[0][1]).not.toMatch(/approval/)
  expect(supervisor.rows()).toHaveLength(5)
  supervisor.close()
})

it('uses a recovered request to distinguish a release from a routine check without reopening a grant',async()=>{
  const {supervisor,feed,event,lookup,enable,ask,send,policy} = rig()
  const choose = vi.spyOn(policy,'choose')
  enable()
  lookup.mockResolvedValue('Get approval before the public release.')
  ask.mockResolvedValue(JSON.stringify({issues:[{kind:'repeated',row:1,options:['check','owner']}]}))
  const failed = () => event({kind:'result',text:'',check:'same',failed:3,passed:8})
  feed({...failed(),gap:true},failed())
  await vi.advanceTimersByTimeAsync(1)
  expect(choose.mock.calls[0][0]).toMatch(/release.*approval/i)
  expect(send).not.toHaveBeenCalled()
  expect(lookup).toHaveBeenCalledTimes(1)
  feed(event({kind:'request',text:'A different task.'}),failed(),failed())
  await vi.advanceTimersByTimeAsync(1)
  expect(lookup).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledOnce()
  supervisor.close()
})


it('keeps the engine in the session binding even when two apps use the same conversation id', async () => {
  const {supervisor, agents, event, feed, ask} = rig()
  const prior = event()
  feed(prior)
  await vi.advanceTimersByTimeAsync(1)
  const old = supervisor.rows()[0]
  const replacement = agents[0] = {...first,engine:'claude'}
  feed(event({text:'I am blocked on the next design.'},replacement))
  await vi.advanceTimersByTimeAsync(1)
  expect(supervisor.rows()[0]).toMatchObject({engine:'claude'})
  expect(supervisor.pin(old.id,first.id)).toBeUndefined()
  feed(event({kind:'purge'}),prior)
  expect(supervisor.rows()).toHaveLength(1)
  feed(event({text:'Resolved.'},replacement))
  await vi.advanceTimersByTimeAsync(1)
  expect(supervisor.rows()).toEqual([])
  expect(ask).toHaveBeenCalledTimes(3)
  supervisor.close()
})

it('does not drop the first ordinary change when a worker fills a whole batch before the deadline', async () => {
  const {supervisor,feed,event,ask} = rig()
  feed(...Array.from({length:32},(_,i)=>event({text:'Writing part '+i})))
  await vi.advanceTimersByTimeAsync(1)
  expect(ask).toHaveBeenCalledOnce()
  expect(JSON.parse(ask.mock.calls[0][1]).rows[0].history).toHaveLength(32)
  feed(event({text:'Writing the final part.'}),event({kind:'end',text:''}))
  await vi.advanceTimersByTimeAsync(1)
  expect(JSON.parse(ask.mock.calls[1][1]).rows[0].history).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(ask).toHaveBeenCalledTimes(2)
  supervisor.close()
})

it('retires both sides of a shared case on disconnect and ignores echoes and late purges', async () => {
  const {supervisor,feed,event,ask} = rig()
  const shared = event({text:'Testing the only prototype from 2 to 4 pm.'})
  const peer = event({text:'Prototype demo at 3 pm.'},second)
  ask.mockResolvedValue(JSON.stringify({issues:[{row:1,kind:'conflict',related:2,options:['protectDemo','protectTest']}]}))
  supervisor.receive('',[shared])
  feed({...shared,agent:'@chief'})
  supervisor.receive('m2',[peer])
  feed(shared,event({kind:'end',text:''}))
  await vi.advanceTimersByTimeAsync(1)
  expect(supervisor.rows()).toHaveLength(1)
  supervisor.retain(new Set(['m1']))
  expect(supervisor.rows()).toHaveLength(0)
  for(let i=0;i<1002;i++) feed(event({kind:'purge',session:'retired'+i}))
  feed(shared)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(ask).toHaveBeenCalledOnce()
  supervisor.close()
})

it('bounds 1,000 active workers, never displaces a pending decision and admits new work after draining',async()=>{
  const {supervisor,feed,event,ask,log,agents} = rig()
  const group = Array.from({length:1001},(_,i)=>({...first,id:'worker'+i}))
  agents.splice(0,agents.length,...group.slice(0,1000))
  for(const worker of group)feed(event({text:'Running the build.'},worker))
  expect(log).toHaveBeenCalledWith('chief review backlog full')
  await vi.advanceTimersByTimeAsync(30_500)
  expect(ask).toHaveBeenCalledTimes(63)
  const payloads = ask.mock.calls.map(([,input])=>JSON.parse(input).rows)
  expect(Math.max(...payloads.map(rows=>rows.length))).toBe(16)
  expect(payloads.flat()).toHaveLength(1000)
  agents[0]=group[1000]
  feed(event({},group[1000]))
  await vi.advanceTimersByTimeAsync(1)
  expect(supervisor.rows()[0].agentId).toBe('worker1000')
  supervisor.close()
})

it('does not authorize an automatic follow-up after an unreviewed overflow', async () => {
  const { supervisor, feed, enable, ask, send, event, lookup } = rig()
  enable()
  ask.mockResolvedValue(JSON.stringify({issues:[{row:1,kind:'repeated',options:['check','owner']}]}))
  for (let n=0;n<5;n++) feed(...Array.from({length:32},(_,i)=>event({text:'Checking part '+n+' step '+i})))
  const failed = ()=>event({kind:'result',check:'build',error:true,text:''})
  feed(failed(),failed())
  await vi.advanceTimersByTimeAsync(5)
  expect(ask).toHaveBeenCalledOnce()
  expect(lookup).toHaveBeenCalledOnce()
  expect(supervisor.rows()).toHaveLength(1)
  expect(send).not.toHaveBeenCalled()
  supervisor.close()
})


it('does not treat an explicit follow-up command grant as permission to initiate a new message',async()=>{
  const {supervisor,feed,event,ask,send,policy} = rig()
  policy.edit({op:'mode',category:'followups',mode:'act',revision:policy.view().revision})
  ask.mockResolvedValue(JSON.stringify({issues:[{kind:'repeated',row:1,options:['check','owner']}]}))
  const failure = ()=>event({kind:'result',check:'battery',text:'',failed:1})
  feed(failure(),failure())
  await vi.advanceTimersByTimeAsync(1)
  expect(send).not.toHaveBeenCalled()
  expect(supervisor.rows()).toHaveLength(1)
  supervisor.close()
})


describe('help with a matching test result',()=>{
  const build='a'.repeat(32)
  const setup='b'.repeat(24)
  const failed='c'.repeat(24)
  const other='d'.repeat(24)
  const command='tests:'+'f'.repeat(32)
  const fingerprint=(suite=build,settings=setup,broken=failed)=>[command,suite,settings,broken].join(':')
  function run() {
    const r=rig()
    r.enable()
    r.ask.mockResolvedValue(JSON.stringify({issues:[{row:1,kind:'repeated',options:['check','owner']}]}))
    const failure=(check=fingerprint())=>r.event({kind:'result',check,failed:2,passed:18,text:''})
    const pass=(check=fingerprint(build,other,other),extra:Partial<ChiefSignal>={})=>r.event({
      kind:'result',check,failed:0,passed:20,text:'',...extra},second)
    const otherFeed=(...events:ChiefSignal[])=>r.supervisor.receive('m2',events)
    return {...r, failure,pass,otherFeed}
  }
  it('checks two independent attempts against a quiet peer, sends one fixed suggestion and verifies the rerun', async()=>{
    const {supervisor, feed, failure, pass, otherFeed, send, ask, event, verify}=run()
    const a=failure()
    feed(a)
    otherFeed(pass())
    await vi.advanceTimersByTimeAsync(1)
    expect(send).not.toHaveBeenCalled()
    feed(a,failure())
    await vi.advanceTimersByTimeAsync(2)
    expect(send).toHaveBeenCalledExactlyOnceWith(first,expect.stringMatching(/20 of 20.*same build and hardware.*compare settings.*rerun/i))
    expect(verify.mock.calls.map(([x])=>x.id).sort()).toEqual(['a1','a2'])
    const input = ask.mock.calls[1][1]
    expect(input).toContain('matchingPass')
    expect(input).not.toContain(build)
    expect(JSON.parse(input).rows[0].history).toHaveLength(1)
    expect(supervisor.rows()).toEqual([])
    otherFeed(pass())
    await vi.advanceTimersByTimeAsync(2)
    expect(send).toHaveBeenCalledOnce()
    feed(event({kind:'result',check:fingerprint(build,other,other),text:'',failed:0,passed:20}))
    await vi.advanceTimersByTimeAsync(1)
    expect(supervisor.rows()).toEqual([])
    expect(send).toHaveBeenCalledOnce()
    supervisor.close()
  })
  it.each(['build','settings','old','partial','failed','total','offline','revoked','replacement','refused','stale'] as const)(
    'does not use an unverified comparison or a revoked grant (%s)',async variant=>{
      const {supervisor,feed,event,ask,agents,pass,otherFeed,failure,send,policy,verify} = run()
      const key = fingerprint(variant==='build'?'e'.repeat(32):build,variant==='settings'?setup:other,other)
      otherFeed(pass(key,{gap:variant==='partial',failed:variant==='failed'?1:0,
        passed:variant==='total'?21:20,at:Date.now()-(variant==='old'?3600000:0)}))
      if(variant==='offline') agents.splice(1)
      if(variant==='replacement'||variant==='refused'||variant==='stale'||variant==='revoked'){
        verify.mockImplementation(async agent=>{
          if(agent.id===second.id){
            if(variant==='refused')return false
            if(variant==='revoked')policy.edit({op:'mode',category:'testHelp',mode:'ask',revision:policy.view().revision})
            if(variant==='replacement')agents.splice(1)
            if(variant==='stale')otherFeed(event({kind:'purge',text:''},second))
          }
          return true
        })
      }
      feed(failure(),failure())
      await vi.advanceTimersByTimeAsync(3)
      for(const [,words] of send.mock.calls) expect(words).not.toMatch(/compare settings|20 of 20/i)
      if(['replacement','refused','stale','revoked'].includes(variant))expect(send).not.toHaveBeenCalled()
      else expect(ask.mock.calls[0][1]).not.toContain('matchingPass')
      supervisor.close()
    })
  it.each([false, true])('uses a matching pass beyond the latest 16 workers when the next batch is full (%s)', async full => {
    const { supervisor, agents, feed, failure, ask, event, pass, otherFeed, send } = run()
    const writers = Array.from({ length: 20 }, (_, i) => ({ ...first, id: 'writer' + i }))
    agents.push(...writers)
    otherFeed(pass())
    feed(failure())
    await vi.advanceTimersByTimeAsync(2)
    const drafts = () => writers.map(w => event({ text: 'Updating manuals.' }, w))
    if (!full) {
      feed(...drafts())
      await vi.advanceTimersByTimeAsync(30010)
    }
    feed(failure())
    if (full) feed(...drafts())
    await vi.advanceTimersByTimeAsync(30010)
    const batches = ask.mock.calls.map(([, input]) => JSON.parse(input).rows)
    expect(batches.every(rows => rows.length <= 16)).toBe(true)
    expect(batches.flat().filter(r => r.history)).toHaveLength(23)
    expect(batches.flat().filter(r => r.matchingPass === 20)).toHaveLength(1)
    expect(send).toHaveBeenCalledExactlyOnceWith(first, expect.stringMatching(/compare settings/i))
    supervisor.close()
  })

  it('leaves a failed rerun with the owner even if a fresh peer comparison becomes available', async () => {
    const { supervisor, feed, failure, pass, otherFeed, send } = run()
    feed(failure(), failure())
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledOnce()
    feed(failure())
    await vi.advanceTimersByTimeAsync(1)
    const [owner] = supervisor.rows()
    expect(owner.text).toContain('still failing')
    otherFeed(pass())
    feed(failure())
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledOnce()
    expect(supervisor.rows()).toEqual([owner])
    supervisor.close()
  })

  it('does not confuse two different failed tests in the same suite',async()=>{
    const {supervisor,feed,failure,pass,otherFeed,send} = run()
    otherFeed(pass())
    feed(failure(),failure(fingerprint(build,setup,other)))
    await vi.advanceTimersByTimeAsync(2)
    expect(supervisor.rows()).toEqual([])
    expect(send).not.toHaveBeenCalled()
    supervisor.close()
  })
})

it.each([false,true])('keeps one owner-visible record of automatic help, including a queued send (%s)',async queued=>{
  const {supervisor,feed,event,ask,enable,policy,send}=rig()
  enable()
  send.mockResolvedValue(queued ? {ok:true,queued:true} : {ok:true})
  ask.mockResolvedValue(JSON.stringify({issues:[{row:1,kind:'repeated',options:['check','owner']}]}))
  const result=(failed:number,check='wake')=>event({kind:'result',text:'',passed:20-failed,failed,check})
  feed(result(2),result(2))
  await vi.advanceTimersByTimeAsync(2)
  expect(send).toHaveBeenCalledOnce()
  const [record]=policy.view().history
  expect(record.text).toContain(queued?'Queued':'Delivered')
  expect(policy.feedback('Good call')).toMatch(/no recent/i)
  feed(event({kind:'request',text:send.mock.calls[0][1]}))
  await vi.advanceTimersByTimeAsync(30_001)
  expect(ask).toHaveBeenCalledOnce()
  feed(result(0,'another'))
  await vi.advanceTimersByTimeAsync(2)
  expect(policy.view().history[0].text).not.toMatch(/passed 20/i)
  expect(send).toHaveBeenCalledOnce()
  feed(result(0))
  await vi.advanceTimersByTimeAsync(2)
  expect(policy.view().history).toHaveLength(1)
  expect(policy.view().history[0]).toMatchObject({id:record.id,text:expect.stringMatching(/passed 20 of 20/i)})
  expect(policy.examples()).toEqual([])
  expect(supervisor.rows()).toEqual([])
  expect(send).toHaveBeenCalledOnce()
  supervisor.close()
})

it('checks the follow-up result even on model loss and returns a failed rerun to the owner',async()=>{
  const {supervisor, feed, event, ask, enable, policy, send}=rig()
  enable()
  ask.mockResolvedValueOnce(JSON.stringify({issues:[{row:1,kind:'repeated',options:['check','owner']}]}))
  const fail=()=>event({kind:'result',text:'',failed:1,passed:19,check:'wake'})
  feed(fail(),fail())
  await vi.advanceTimersByTimeAsync(2)
  expect(send).toHaveBeenCalledOnce()
  ask.mockRejectedValue(Error('offline'))
  feed(event({kind:'request',text:send.mock.calls[0][1]}),fail())
  await vi.advanceTimersByTimeAsync(2)
  expect(supervisor.rows()[0].text).toContain('still failing')
  expect(policy.view().history[0].text).toMatch(/still failing/i)
  expect(send).toHaveBeenCalledOnce()
  supervisor.close()
})


it('keeps an open conflict through unrelated work without replaying the quiet booking',async()=>{
  const {supervisor,feed,event,ask}=rig()
  const issue={row:1,kind:'conflict',related:2,options:['protectDemo','protectTest']}
  ask.mockResolvedValueOnce(JSON.stringify({issues:[issue]}))
  feed(event({text:'Testing the only prototype from 2 to 4 pm.'}))
  supervisor.receive('m2',[event({text:'Prototype demo at 3 pm.'},second)])
  await vi.advanceTimersByTimeAsync(30001)
  const original=supervisor.rows()[0]
  feed(event({text:'Writing a description.'}))
  await vi.advanceTimersByTimeAsync(1)
  expect(JSON.parse(ask.mock.calls[1][1]).rows).toHaveLength(1)
  expect(supervisor.rows()).toEqual([original])
  supervisor.receive('m2',[event({text:'The demo was cancelled.'},second)])
  await vi.advanceTimersByTimeAsync(2)
  expect(supervisor.rows()).toEqual([])
  supervisor.close()
})


it('removes a confirmed resolution during an outage but keeps an uncertain card',async()=>{
  const {supervisor,event,feed,ask}=rig()
  ask.mockRejectedValue(Error('offline'))
  feed(event({text:'I am blocked on a decision.'}))
  await vi.advanceTimersByTimeAsync(1)
  const [row]=supervisor.rows()
  feed(event({text:'Gathering details for the decision.'}))
  await vi.advanceTimersByTimeAsync(1)
  expect(supervisor.rows()).toEqual([row])
  feed(event({text:'Unblocked. The issue was resolved.'}))
  await vi.advanceTimersByTimeAsync(1)
  expect(supervisor.rows()).toEqual([])
  supervisor.close()
})

it('never auto-sends to a worker the owner cannot address through Decisions',async()=>{
  const {supervisor,feed,event,agents,ask,enable,send} = rig()
  agents[0] = {...first,engine:'external'}
  enable()
  ask.mockResolvedValue(JSON.stringify({issues:[{row:1,kind:'repeated',options:['check','owner']}]}))
  const fail=()=>event({kind:'result',text:'',check:'sample',failed:1},agents[0])
  feed(fail(),fail())
  await vi.advanceTimersByTimeAsync(1)
  expect(send).not.toHaveBeenCalled()
  const [row]=supervisor.rows()
  expect(row.act).toBe('')
  expect(supervisor.pin(row.id,row.agentId)).toBeUndefined()
  supervisor.close()
})


it.each(['different failure', 'unrelated pass', 'old attempt', 'future attempt'])(
  'keeps a repeated failure in Decisions without sending on stale or mismatched evidence (%s)', async change => {
    const { supervisor, feed, event, ask, enable, send } = rig()
    enable()
    ask.mockResolvedValue(JSON.stringify({ issues: [{ row:1, kind:'repeated', options:['check','owner'] }] }))
    const fail = () => event({ kind:'result', text:'', check:'wake', failed:2, passed:18 })
    const initial = fail()
    if (change === 'old attempt') initial.at -= 31 * 60_000
    if (change === 'future attempt') initial.at += 60_000
    feed(initial, fail())
    if (change === 'different failure' || change === 'unrelated pass') {
      feed(event({ kind:'result', text:'', check:'light', failed: change === 'different failure' ? 7 : 0, passed:3 }))
    }
    await vi.advanceTimersByTimeAsync(2)
    expect(send).not.toHaveBeenCalled()
    const [card] = supervisor.rows()
    expect(card.text).toContain('twice')
    expect(card.text).not.toContain('7 failed')
    supervisor.close()
  })

it('bounds the retry if the roster never replies and does not wake the model with no evidence', async () => {
  const { supervisor, feed, event, roster, ask, log } = rig()
  roster.mockImplementation(() => new Promise(() => {}))
  feed(event())
  await vi.advanceTimersByTimeAsync(120_000)
  expect(roster).toHaveBeenCalledTimes(2)
  expect(log).toHaveBeenCalledWith('chief review missing source')
  expect(ask).not.toHaveBeenCalled()
  supervisor.close()
})

it('keeps an unconfirmed send out of the receipt history and its error out of logs', async () => {
  const { supervisor, feed, event, ask, enable, send, policy, log } = rig()
  enable()
  ask.mockResolvedValue(JSON.stringify({ issues: [{row:1, kind:'repeated', options:['check','owner']}] }))
  send.mockRejectedValue(Error('private error details'))
  const fail = () => event({kind:'result', text:'', check:'wake', failed:1})
  feed(fail(), fail())
  await vi.advanceTimersByTimeAsync(1)
  expect(send).toHaveBeenCalledOnce()
  expect(supervisor.rows()).toHaveLength(1)
  expect(policy.view().history).toEqual([])
  expect(JSON.stringify(log.mock.calls)).not.toContain('private error details')
  supervisor.close()
})

it.each(['I am out of credits.', 'Quota exhausted.', 'Too many requests.', 'Usage limit reached.'])(
  'reviews a real quota stop immediately and only once (%s)', async text => {
    const { supervisor, event, feed, ask } = rig()
    feed(event({ text }))
    await vi.advanceTimersByTimeAsync(2)
    expect(ask).toHaveBeenCalledOnce()
    expect(JSON.parse(ask.mock.calls[0][1]).rows[0].state).toBe('limit')
    expect(supervisor.rows()[0].text).toContain(text)
    feed(event({ text }), event({ kind:'end', text:'' }))
    await vi.advanceTimersByTimeAsync(30001)
    expect(ask).toHaveBeenCalledOnce()
    supervisor.close()
  })

it('batches ordinary writing about a limit and progress after dismissal', async () => {
  const { supervisor, event, feed, ask } = rig()
  feed(event({ text:'I added a quota limit to the UI.' }))
  await vi.advanceTimersByTimeAsync(5001)
  expect(ask).not.toHaveBeenCalled()
  feed(event({ text:'I hit my usage limit.' }))
  await vi.advanceTimersByTimeAsync(1)
  expect(ask).toHaveBeenCalledOnce()
  supervisor.ignore(supervisor.rows()[0].id)
  feed(event({ text:'Writing the documentation.' }))
  await vi.advanceTimersByTimeAsync(5001)
  feed(event({ text:'Formatting the charts.' }))
  await vi.advanceTimersByTimeAsync(5001)
  expect(ask).toHaveBeenCalledOnce()
  feed(event({ kind:'end', text:'' }))
  await vi.advanceTimersByTimeAsync(1)
  expect(ask).toHaveBeenCalledTimes(2)
  expect(JSON.parse(ask.mock.calls[1][1]).rows[0].history).toHaveLength(2)
  supervisor.close()
})

it('keeps both sides of a resource conflict in view across busy project updates', async () => {
  const { supervisor, event, feed, agents, ask } = rig()
  ask.mockRejectedValue(Error('offline'))
  const writers = Array.from({ length: 20 }, (_, i) => ({ ...first, id: 'writer' + i }))
  agents.push(...writers)
  const noise = async (text: string) => {
    feed(...writers.map(w => event({ text }, w)))
    await vi.advanceTimersByTimeAsync(30010)
  }
  feed(event({ text:'Testing the only prototype from 2 to 4 pm.' }))
  await vi.advanceTimersByTimeAsync(30001)
  await noise('Updating manuals.')
  supervisor.receive('m2', [event({ text:'Prototype demo at 3 pm.' }, second)])
  await vi.advanceTimersByTimeAsync(30001)
  expect(supervisor.rows()).toHaveLength(1)
  const [original] = supervisor.rows()
  await noise('Updating diagrams.')
  ask.mockResolvedValue('{"issues":[]}')
  feed(event({ text:'Writing the release notes.' }))
  await vi.advanceTimersByTimeAsync(1)
  expect(supervisor.rows()).toEqual([original])
  expect(JSON.parse(ask.mock.calls.at(-1)![1]).rows).toHaveLength(1)
  await noise('Checking references.')
  supervisor.receive('m2', [event({ text:'The demo was cancelled.' }, second)])
  await vi.advanceTimersByTimeAsync(2)
  expect(supervisor.rows()).toEqual([])
  supervisor.close()
})

it('carries a quiet dependency forward across other workers and closes it on recovery', async () => {
  const { supervisor, event, feed, agents, ask } = rig()
  const writers = Array.from({ length: 20 }, (_, i) => ({ ...first, id: 'writer' + i }))
  agents.push(...writers)
  supervisor.receive('m2', [event({ text:'Making a saffron adapter.' }, second)])
  await vi.advanceTimersByTimeAsync(30001)
  feed(...writers.map(w => event({ text:'Updating the manual.' }, w)))
  await vi.advanceTimersByTimeAsync(30010)
  const issue = { row:1, kind:'dependency', related:2, options:['check','owner'] }
  ask.mockResolvedValueOnce(JSON.stringify({ issues: [issue] }))
  feed(event({ text:'Waiting for the saffron adapter.' }))
  await vi.advanceTimersByTimeAsync(30001)
  expect(supervisor.rows()).toHaveLength(1)
  const [original] = supervisor.rows()
  feed(event({ kind:'attempt', check:'notes', text:'' }))
  await vi.advanceTimersByTimeAsync(1)
  expect(supervisor.rows()).toEqual([original])
  feed(event({ text:'Resolved. The adapter arrived.' }))
  await vi.advanceTimersByTimeAsync(1)
  expect(supervisor.rows()).toEqual([])
  supervisor.close()
})

it('retires a vanished worker before the scheduled review and drops a roster returned after sign-out', async () => {
  const { supervisor, event, feed, roster, ask, disable } = rig()
  feed(event({ text:'Drafting a plan.' }), event({ kind:'purge', text:'' }))
  await vi.advanceTimersByTimeAsync(30001)
  expect(roster).not.toHaveBeenCalled()
  roster.mockImplementationOnce(async () => { disable(); return [second] })
  supervisor.receive('m2', [event({}, second)])
  await vi.advanceTimersByTimeAsync(1)
  expect(roster).toHaveBeenCalledOnce()
  expect(ask).not.toHaveBeenCalled()
  expect(supervisor.rows()).toEqual([])
  supervisor.close()
})

it('keeps a manual test follow-up distinct from automatic help through a second failure', async () => {
  const { supervisor, event, feed, send, policy } = rig()
  const failure = () => event({ kind:'result', text:'', check:'display', failed:2 })
  feed(event({ kind:'request', text:'Test the display before noon.' }), failure(), failure())
  await vi.advanceTimersByTimeAsync(1)
  const [row] = supervisor.rows()
  expect(row.text).toContain('Scheduled work.')
  const pin = supervisor.pin(row.id, first.id)!
  send.mockResolvedValueOnce({ ok:true, queued:true })
  expect(await supervisor.answer(pin, 'Please check the display again.')).toEqual({ ok:true, queued:true })
  feed(event({ text:'Running the display tests.' }), event({ kind:'end', text:'' }))
  await vi.advanceTimersByTimeAsync(1)
  expect(supervisor.rows()).toEqual([])
  feed(failure())
  await vi.advanceTimersByTimeAsync(1)
  expect(supervisor.rows()[0].text).toContain('still failing')
  expect(policy.activities('Who did you help overnight?', [first])).toMatch(/^No automatic/)
  expect(send).toHaveBeenCalledOnce()
  supervisor.close()
})

it('rejects an ambiguous recipient and a failed final check before sending', async () => {
  const { supervisor, event, feed, agents, send, verify, ask } = rig()
  agents.push({ ...first, machineId: 'm3' })
  feed(event())
  await vi.advanceTimersByTimeAsync(1)
  expect(ask).not.toHaveBeenCalled()
  agents.pop()
  await vi.advanceTimersByTimeAsync(1500)
  const [row] = supervisor.rows()
  const pin = supervisor.pin(row.id, row.agentId)!
  verify.mockResolvedValue(false)
  expect(await supervisor.answer(pin, 'Try the spare.')).toEqual({ok:false})
  expect(send).not.toHaveBeenCalled()
  expect(supervisor.rows()).toEqual([row])
  supervisor.close()
})

it('withdraws both waiting decisions when their shared booking is cancelled', async () => {
  const { supervisor, agents, event, feed, ask } = rig()
  const other = { ...first, id:'a0' }
  agents.push(other)
  ask.mockRejectedValue(Error('offline'))
  feed(event({ text:'Testing the only prototype from 2 to 4 pm.' }),
    event({ text:'Using the prototype for testing from 2 to 4 pm.' }, other))
  supervisor.receive('m2', [event({ text:'Demo of the only prototype at 3 pm.' }, second)])
  await vi.advanceTimersByTimeAsync(30001)
  const originals = supervisor.rows()
  expect(originals).toHaveLength(2)
  supervisor.receive('m2', [event({ text:'Demo of the only prototype at 3:15 pm.' }, second)])
  await vi.advanceTimersByTimeAsync(2)
  expect(supervisor.rows()).toEqual(originals)
  supervisor.receive('m2', [event({ text:'Demo cancelled.' }, second)])
  await vi.advanceTimersByTimeAsync(2)
  expect(supervisor.rows()).toEqual([])
  supervisor.close()
})

it('lets an existing question win before the first recommendation without losing subsequent evidence', async () => {
  const { supervisor, waiting, feed, event, ask, enable, send } = rig()
  enable()
  const failure = () => event({ kind:'result', text:'', check:'speaker', failed:1 })
  const prompt: NeedRow = { id:'prompt', engine:'codex', agentId:first.id, text:'Which unit?', kind:'card',
    act:'v', where:'Desk', takes:true, at:Date.now() }
  waiting([prompt])
  ask.mockResolvedValue(JSON.stringify({ issues: [{row:1, kind:'repeated', options:['check','owner']}] }))
  feed(failure(), failure())
  await vi.advanceTimersByTimeAsync(2)
  expect(supervisor.rows()).toEqual([])
  waiting([{ ...prompt, agentId: second.id }])
  feed(failure())
  await vi.advanceTimersByTimeAsync(2)
  expect(supervisor.rows()).toHaveLength(1)
  expect(send).not.toHaveBeenCalled()
  supervisor.close()
})

it('reserves at most 15 quiet rows for a fresh request, even with many candidates', async () => {
  const { supervisor, event, feed, ask, agents } = rig()
  const workers = Array.from({ length: 24 }, (_, i) => ({ ...first, id:'worker'+i }))
  agents.push(...workers)
  feed(...workers.map(w => event({ text:'Building a saffron adapter.' }, w)))
  await vi.advanceTimersByTimeAsync(30010)
  feed(event({ text:'Waiting for the saffron adapter.' }))
  await vi.advanceTimersByTimeAsync(30001)
  const { rows } = JSON.parse(ask.mock.calls.at(-1)![1])
  expect(rows).toHaveLength(16)
  expect(rows.filter((r: {history?: unknown[]}) => r.history)).toHaveLength(1)
  supervisor.close()
})

it('streams one real review to the local monitor without leaking the source text or changing the decision', async () => {
  const { supervisor, feed, event, ask, send, log } = rig()
  const lines: Record<string, any>[] = []
  const ended = new AbortController()
  let ready = () => {}
  const finish = vi.fn()
  supervisor.trace.open({ write: line => { lines.push(JSON.parse(JSON.stringify(line))); return true },
    onWritable: run => { ready = run }, ended: ended.signal, finish })
  ready()
  const change = event({ text: 'I am blocked on privateOrchid.' })
  const issue = { row:1, kind:'blocked', options:['owner','check'] }
  ask.mockResolvedValueOnce(JSON.stringify({issues:[issue]}))
  feed(change, change)
  await vi.advanceTimersByTimeAsync(5000)
  expect(lines.map(l => l.stage)).toEqual(['connected','event','batch','input','output','assessment','policy','action','done'])
  const input = lines[3]
  expect(input.task).toBe(ask.mock.calls[0][0])
  expect(input.data).toBe(ask.mock.calls[0][1])
  expect(lines[4].issues).toEqual([issue])
  expect(lines[5].issues[0]).toMatchObject({kind:'blocked',source:'model'})
  expect(lines[6]).toMatchObject({pick:0,mode:'ask',source:'default'})
  expect(lines[7]).toMatchObject({action:'Sent to Decisions'})
  expect(lines[8]).toMatchObject({changes:1, model:true})
  expect(lines.slice(2).every(l => l.batch === 1)).toBe(true)
  expect(lines[2].workers[0].changes[0].excerpt).toContain('privateOrchid')
  expect(input.data).not.toContain('privateOrchid')
  expect(JSON.stringify(lines)).not.toContain('source-a1')
  expect(JSON.stringify(log.mock.calls)).not.toContain('Display')
  expect(send).not.toHaveBeenCalled()
  expect(supervisor.rows()).toHaveLength(1)
  feed(event({text:'Resolved.'}))
  await vi.advanceTimersByTimeAsync(31000)
  expect(lines.some(l => l.stage === 'outcome' && l.batch === 1)).toBe(true)
  const n = lines.length
  ended.abort()
  feed(event())
  await vi.advanceTimersByTimeAsync(1000)
  expect(lines.length).toBe(n)
  supervisor.close()
})


it('closes the private trace with the coordinator, reports backpressure and never forwards an invalid model reply', async () => {
  const {supervisor,feed,event,ask} = rig()
  let drain = () => {}
  const queue: Array<Record<string,unknown>> = []
  let blocked = true
  const stream: ListenerStream = {
    ended:new AbortController().signal, finish:vi.fn(),
    onWritable: run => { drain = run },
    write: line => {
      if (blocked) return false
      queue.push(line as Record<string,unknown>)
      return true
    },
  }
  const handler = chiefTraceHandler(() => supervisor.trace)
  const request = {type:'chiefTrace',standby:true}
  expect(chiefTraceHandler(() => undefined).open(request,stream)).toBe(REFUSED)
  expect(handler.open({type:'chiefTrace'},stream)).toBe(REFUSED)
  expect(handler.open({...request,session:'other'},stream)).toBe(REFUSED)
  handler.open(request,stream)
  supervisor.trace.tray(7,7)
  for(let i=0;i<45;i++)supervisor.trace.tray(i,0)
  blocked = false
  for(let i=0;i<50;i++)drain()
  expect(queue.at(-1)).toMatchObject({stage:'gap',missed:15})
  ask.mockResolvedValueOnce('private provider error')
  feed(event({text:'I am blocked on a password reset.'}))
  await vi.advanceTimersByTimeAsync(5000)
  expect(JSON.stringify(queue)).not.toMatch(/password|private provider/)
  expect(queue.find(e=>e.stage==='output')).toMatchObject({failure:'invalid'})
  expect(queue.at(-1)).toMatchObject({stage:'done',model:false})
  expect(supervisor.rows()).toHaveLength(1)
  supervisor.close()
  expect(stream.finish).toHaveBeenCalledWith({stage:'closed'})
})

it('shows the complete visible request, source, local memory and per-row assessment in the same review', async () => {
  const { supervisor, feed, event, ask, log } = rig()
  const lines: Record<string, any>[] = []
  supervisor.trace.open({ write: line => { lines.push(line as Record<string, any>); return true },
    onWritable: () => {}, ended: new AbortController().signal, finish:vi.fn() })
  const text = 'Check the new fixture.\n' + 'Cross-check the display. '.repeat(42) + 'Keep the amber option.'
  const assessments = [{ row:1, reason:'A request arrived with no evidence of a block.' }]
  ask.mockResolvedValueOnce(JSON.stringify({issues:[],assessments}))
  feed(event({kind:'request',text}))
  await vi.advanceTimersByTimeAsync(31000)
  expect(lines[0].run).toBeTruthy()
  expect(lines.find(e => e.stage === 'batch')?.workers[0]).toMatchObject({
    machine:'Office',feed:'Live events',changes:[{kind:'request',excerpt:text}],memory:expect.any(Array),
  })
  expect(lines.find(e => e.stage === 'output')).toMatchObject({issues:[],assessments})
  expect(JSON.stringify(log.mock.calls)).not.toContain('amber')
  supervisor.close()
})
