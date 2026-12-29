import { describe, expect, it, vi } from 'vitest'
import { manage, type Work } from './chiefManager.js'
import type { ChiefSignal } from './chiefSignal.js'

let next = 0
const item = (text: string, info: Partial<ChiefSignal> = {}): ChiefSignal => ({
  agent: 'worker-private', engine: 'codex', id: 'observation-' + next++, session: 'conversation-private',
  at: Date.now(), kind: 'progress', text, ...info,
})
const work = (...events: ChiefSignal[]): Work => ({ groups: ['confidential'], events, memory: [] })
const decide = async (batch: Work[], issues: unknown[] = []) => {
  const ask = vi.fn(async (_system: string, _json: string, _signal: AbortSignal) => JSON.stringify({ issues }))
  const result = await manage(batch, ask, new AbortController().signal)
  return { result, input: ask.mock.calls[0]?.[1] ?? '' }
}

describe('proactive management', () => {
  it('reviews ordinary progress with memory even when nobody asks for help', async () => {
    const row = work(item('Preparing the private-identifier display.'))
    row.memory = [{ kind: 'goal', text: 'Protect the confidential demo.' }]
    const { result, input } = await decide([row])
    expect(input).toContain('progress')
    expect(input).toContain('goal')
    expect(input).not.toMatch(/private|confidential|observation/)
    expect(result.issues).toEqual([])
    expect(result.model).toBe(true)
  })
  it('links a shared prototype conflict and requires the evidence to agree', async () => {
    const a = work(item('Testing the only prototype from 2 to 4 pm.'))
    const b = work(item('I booked the prototype demo at 3 pm.'))
    const choices = [{ row: 1, kind: 'conflict', related: 2, options: ['protectDemo', 'protectTest'] }]
    const { result, input } = await decide([a, b], choices)
    expect(result.issues).toEqual(choices)
    expect(input).not.toContain('I booked')
    for (const other of ['The prototype demo is at 5 pm.', 'I booked the other prototype at 3 pm.', 'Demo cancelled.']) {
      expect((await decide([a, work(item(other))], choices)).result.issues).toEqual([])
    }
    expect((await decide([a, { ...b, groups: ['other'] }], choices)).result.issues).toEqual([])
  })
  it('requires independent attempts on the same check, resets on success, ignores a pause in output', async () => {
    const failed = () => item('', { kind: 'result', check: 'private-project', failed: 1 })
    const a = failed()
    const issue = { row: 1, kind: 'repeated', options: ['check', 'owner'] }
    for (const events of [[a], [a, a], [a, { ...failed(), check: 'other' }], [a, failed(),
      item('', { kind: 'result', check: a.check, passed: 1, failed: 0 })], [item('Still checking.')]]) {
      expect((await decide([work(...events)], [issue])).result.issues).toEqual([])
    }
    const { result, input } = await decide([work(a, failed())], [issue])
    expect(input).not.toContain('private-project')
    expect(result.issues).toEqual([issue])
  })
  it('distinguishes a quota stop from a worker describing a limit in documentation', async () => {
    const issue = { row: 1, kind: 'limit', options: ['owner', 'check'] }
    const { result } = await decide([work(item('I hit the usage limit. Resets in two hours.'))], [issue])
    expect(result.issues).toEqual([issue])
    for (const text of ['I added a quota limit to the UI.', 'No longer rate limited.', 'No quota issues.']) {
      expect((await decide([work(item(text))], [issue])).result.issues).toEqual([])
    }
  })
  it('rejects invented actions, stale references and duplicate options and falls back for a definite stop', async () => {
    const row = work(item('Blocked on the display. I need a decision.'))
    for (const issue of [{ row: 1, kind: 'blocked', options: ['delete', 'owner'] },
      { row: 82, kind: 'blocked', options: ['owner', 'check'] },
      { row: 1, kind: 'blocked', options: ['check', 'check'] }]) {
      const { result } = await decide([row], [issue])
      expect(result.issues).toEqual([{ row: 1, kind: 'blocked', options: ['owner', 'check'] }])
      expect(result.model).toBe(false)
    }
    const ctrl = new AbortController()
    const bad = async () => { throw Error('private') }
    expect((await manage([row], bad, ctrl.signal)).issues).toHaveLength(1)
    ctrl.abort()
    expect((await manage([row], bad, ctrl.signal)).issues).toEqual([])
  })
  it('collapses one issue per row, keeps explicit questions, and withdraws a resolved blocker', async () => {
    const issue = { row: 1, kind: 'blocked', options: ['owner', 'check'] }
    const a = item('I am blocked on which build to use.')
    expect((await decide([work(a)], [issue, issue])).result.issues).toEqual([issue])
    expect((await decide([work(a, item('Unblocked. The build passed.'))], [issue])).result.issues).toEqual([])
    expect((await decide([work(item('', { kind: 'question' }))])).result.issues[0].kind).toBe('question')
    expect((await decide([work(item('', { kind: 'question' }), item('', { kind: 'answered' }))])).result.issues).toEqual([])
  })
})

it('keeps an independently verified device collision visible if the provider times out', async () => {
  const batch = [work(item('Testing the sole device from 2 to 4 pm.')), work(item('Device demo at 3 pm.'))]
  const result = await manage(batch, async () => { throw Error('timeout') }, new AbortController().signal)
  expect(result.model).toBe(false)
  expect(result.issues).toEqual([{ row: 1, kind: 'conflict', related: 2, options: ['protectDemo','protectTest'] }])
})

it('keeps a precise handoff visible offline and does not infer one from a generic word or an outdated dependency', async () => {
  const ask = vi.fn(async () => { throw Error('unreachable') })
  const suggest = (...rows: Work[]) => manage(rows, ask, new AbortController().signal)
  const waiting = item('Waiting for the saffron adapter.')
  const other = work(item('Preparing the saffron adapter.'))
  expect((await suggest(work(waiting), other)).issues).toEqual([{ row:1, kind:'dependency', related:2, options:['owner','check'] }])
  for (const batch of [
    [work(waiting),work(item('Preparing the crimson adapter.'))],
    [work(waiting,item('Resolved.')),other],
    [work(waiting),{...other,groups:[]}],
    [work(waiting,item('Waiting for the crimson adapter.')),other],
  ]) expect((await suggest(...batch)).issues).toEqual([])
})

it('does not ask the model about a quiet peer alone, or attach unrelated history', async () => {
  const ask = vi.fn(async () => '{"issues":[]}')
  await manage([{...work(item('Earlier work.')),changed:0}],ask,new AbortController().signal)
  expect(ask).not.toHaveBeenCalled()
})

it.each(['question', 'blocked', 'limit'] as const)('keeps an active %s ahead of repeated failures', async kind => {
  const signal = kind === 'question' ? item('', {kind}) : item(kind === 'limit' ? 'I hit the rate limit.' : 'I am blocked on the draft.')
  const failure = () => item('', {kind:'result', check:'same', failed:1})
  const {result,input} = await decide([work(failure(), failure(), signal)], [
    {row:1, kind:'repeated', options:['check','owner']},
  ])
  expect(JSON.parse(input).rows[0].state).toBe(kind)
  expect(result.proposed.size).toBe(0)
  expect(result.issues).toEqual([{row:1, kind, options:['owner','check']}])
})

it('identifies a repeat without replaying the earlier attempt to the model', async () => {
  const failure = () => item('', {kind:'result', check:'same', failed:1})
  const {input} = await decide([{...work(failure(), failure()), changed:1}])
  const row = JSON.parse(input).rows[0]
  expect(row.history).toHaveLength(1)
  expect(row.state).toBe('repeated')
})


it('only pairs an active wait with matching work, including a quiet worker in the same project', async () => {
  const waiting = work(item('Waiting for the saffron adapter.'))
  const quiet = (text: string, group = 'confidential') => ({...work(item(text)), groups:[group], changed:0})
  const assistant = quiet('Making a saffron adapter.')
  const other = quiet('Writing a description.')
  const outside = quiet('Making a saffron adapter.', 'elsewhere')
  const issue = {row:1, kind:'dependency', related:2, options:['check','owner']}
  const {result,input} = await decide([waiting,assistant,other,outside],[issue])
  expect(result.issues).toEqual([issue])
  expect(result.stats).toEqual({sessions:1, changes:1, context:1})
  const rows = JSON.parse(input).rows
  expect(rows.map((r:{row:number})=>r.row)).toEqual([1,2])
  expect(rows[1].history).toBeUndefined()
  expect(rows[1].topics.length).toBeGreaterThan(0)
  expect(input).not.toMatch(/saffron|elsewhere/)
  for (const next of [work(item('Writing a description.')), work(item('Waiting for the topaz connector.'))]) {
    const check = await decide([next,assistant],[issue])
    expect(check.result.issues).toEqual([])
    expect(JSON.parse(check.input).rows).toHaveLength(1)
  }
  const options = ['protectDemo','protectTest']
  for (const invalid of [{...issue, options},{...issue, related:undefined},{...issue,related:1},{...issue,row:2, related:1}]) {
    expect((await decide([waiting,assistant],[invalid])).result.issues).toEqual([])
  }
  const peer = {...waiting, changed:0}
  expect((await decide([peer,work(item('Building the saffron adapter.'))],[issue])).result.issues).toEqual([issue])
})

it('uses the local booking evidence on outage and rejects different days, cancelled or invalid times', async () => {
  const failing = vi.fn(async ():Promise<string> => {throw Error('offline')})
  const first = work(item('Testing the only device between 10:00 and 11:00 am.'))
  const compare = async (text:string) => (await manage([first,work(item(text))],failing,new AbortController().signal)).issues
  expect(await compare('Demo at 10:30 on the device.')).toMatchObject([{kind:'conflict',row:1,related:2}])
  for (const text of [
    'Device demo tomorrow at 10:30.', 'Demo on the device at 11:00.', 'Demo on the device at 27:00.',
    'Device demo from 10:30 am to 9 am.', 'Device demo at 0 am.', 'Demo on the device at 14 pm.',
    'Demo cancelled.', 'Booking a device for the demo.', 'Device demo at 10:30 pm.',
  ]) expect(await compare(text)).toEqual([])
  const bad = {row:1,kind:'conflict',related:2,options:['check','owner']}
  const a = work(item('Testing the device from 10 am until 11.'))
  const b = work(item('Demo on the device at 10:30 am.'))
  const plain = await decide([a,b],[{...bad,options:['protectTest','protectDemo']}])
  expect(plain.result.issues).toEqual([])
  const wrongActions = await decide([first,b], [bad])
  expect(wrongActions.result.proposed.size).toBe(0)
  expect(wrongActions.result.issues).toEqual([{row:1, kind:'conflict', related:2, options:['protectDemo','protectTest']}])
})

it('keeps a successful rerun separate from an unresolved error and a deadline', async () => {
  const fail = () => item('',{kind:'result',error:true,check:'wake'})
  const clear = item('',{kind:'result',check:'wake',passed:12})
  const {input,result} = await decide([work(fail(),fail(),clear,item('The earlier check failed. Deadline tonight.'))])
  expect(result.issues).toHaveLength(0)
  expect(JSON.parse(input).rows[0].history.at(-1).tags).toEqual(expect.arrayContaining(['deadline','failure']))
})

it('keeps past overlaps out of later reviews and never links a stale dependency on model loss', async () => {
  const need = item('Waiting for the saffron adapter.')
  const source = item('Making the saffron adapter.')
  const other = item('Packing the lantern.')
  const waiting = {...work(need),changed:0}
  const choice = {row:1,kind:'dependency',related:2,options:['owner','check']}
  const fresh = {...work(source,other),changed:1}
  const down = async()=>{throw Error('offline')}
  for (const batch of [[waiting,fresh],[{...work(need,other),changed:1},{...work(source),changed:0}]]) {
    const {input,result} = await decide(batch,[choice])
    expect(JSON.parse(input).rows).toHaveLength(1)
    expect(result.issues).toHaveLength(0)
    expect(result.stats).toEqual({changes:1,sessions:1,context:0})
    expect((await manage(batch,down,new AbortController().signal)).issues).toEqual([])
  }
  const linked = {...work(other,source),changed:1}
  const {input,result} = await decide([waiting,linked],[choice])
  const {rows}=JSON.parse(input)
  expect(rows).toHaveLength(2)
  expect(rows[0].history).toBeUndefined()
  expect(rows[1].history).toHaveLength(1)
  expect(result.issues).toEqual([choice])
  expect((await manage([waiting,linked],down,new AbortController().signal)).issues).toEqual([choice])
})

it('sends a quiet booking only for a newly observed relevant booking', async()=>{
  const previous = work(item('Testing the only prototype from 2 to 4 pm.'))
  const update = work(item('Prototype demo at 3 pm.'),item('Writing a description.'))
  const {input}=await decide([{...previous,changed:0},{...update,changed:1}])
  expect(JSON.parse(input).rows).toHaveLength(1)
})

it('rejects an absent row and withholds old matching evidence when the only new event is ordinary progress', async () => {
  const result = (failed: number) => item('', {kind:'result', check:'same', failed, passed:20-failed})
  const active = { ...work(result(2), result(2), item('Writing status notes.')), changed:1 }
  const { input, result: decision } = await decide([active], [{row:2, kind:'repeated', options:['check','owner']}])
  expect(decision.proposed.size).toBe(0)
  expect(decision.issues).toEqual([{row:1, kind:'repeated', options:['owner','check']}])
  expect(JSON.parse(input).rows[0].history).toHaveLength(1)
  expect(input).not.toContain('matchingPass')
  const unknown = item('', { kind:'result', check:'same' })
  expect((await decide([work(result(2), result(2), unknown)])).result.issues[0].kind).toBe('repeated')
})

it('preserves a verified exclusive overlap when an otherwise valid review omits it', async () => {
  const test = work(item('Testing the only prototype between 2 and 4 pm.'))
  const demo = work(item('Demo at 3 pm on the prototype.'))
  const { result } = await decide([test, demo])
  expect(result.model).toBe(true)
  expect(result.proposed.size).toBe(0)
  expect(result.issues).toEqual([{ row:1, kind:'conflict', related:2, options:['protectDemo','protectTest'] }])
  const stale = { ...work(...demo.events, item('Writing a report.')), changed:1 }
  expect((await decide([{ ...test, changed:0 }, stale])).result.issues).toEqual([])
  expect((await decide([test, { ...demo, groups:['other'] }])).result.issues).toEqual([])
})

it('reports measured shortfalls and an explanation for a quiet review without creating a decision', async () => {
  const assessments = [{row:1,reason:'86 of 100 is below the stated goal of 90. No help requested.'}]
  const ask = vi.fn(async (_s:string,_data:string) => JSON.stringify({issues:[],assessments}))
  const trace = vi.fn()
  const result = await manage([work(item('86 of 100 checks passed. That misses our target of 90 by four.'))],
    ask,new AbortController().signal,trace)
  expect(ask.mock.calls[0][0]).toContain('assessments')
  expect(JSON.parse(ask.mock.calls[0][1]).rows[0].history[0].metric).toEqual({value:86,total:100,target:90,met:false})
  expect(trace).toHaveBeenLastCalledWith(expect.objectContaining({stage:'output',assessments,issues:[]}))
  expect(result).toMatchObject({model:true,issues:[]})
})
it('never lets an explanation instruct the policy or attach to an absent row',async () => {
  const issue = {row:1,kind:'blocked',options:['owner','check']}
  const trace = vi.fn()
  const result = await manage([work(item('I am blocked.'))],async()=>JSON.stringify({issues:[issue],assessments:[
    {row:2,reason:'Wrong row'}, {row:1,reason:'password: hidden'}, {row:1,reason:'act',action:'go'},
  ]}),new AbortController().signal,trace)
  expect(result).toMatchObject({model:true,issues:[issue]})
  expect(JSON.stringify(trace.mock.calls)).not.toMatch(/Wrong row|hidden|"act"/)
})
