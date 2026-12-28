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
