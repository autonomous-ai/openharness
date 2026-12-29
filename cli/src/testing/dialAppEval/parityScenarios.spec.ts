import { describe, expect, it } from 'vitest'
import { MAIN } from './catalog.js'
import { deviceGap, evaluate } from './checks.js'
import { parityScenarios } from './parityScenarios.js'
import { agentIdOf, THRESHOLDS, type CheckKind, type Dimension, type Scenario, type Seen } from './types.js'

const PARITY = parityScenarios()
const byId = (id: string): Scenario => PARITY.find((s) => s.id === id)!
const labelAt = (s: Scenario, label: string): number => s.steps.findIndex((step) => step.label === label)
/** The person's own time between two steps: the waits with no condition. */
const ownMs = (s: Scenario, from: number, to: number): number =>
  s.steps.slice(from, to).reduce((ms, step) => ms + (step.kind === 'wait' && step.until === undefined ? step.ms : 0), 0)

/** Each step at the scenario's own time, a condition wait taken as held at once. */
function timeline(s: Scenario): Seen['steps'] {
  let now = 0
  return s.steps.flatMap((step, index) => {
    if (step.kind === 'wait') {
      if (step.until === undefined) now += step.ms
      return []
    }
    return [{ at: now, index, kind: step.kind, ...(step.label === undefined ? {} : { label: step.label }) }]
  })
}

describe('the regressions on both devices', () => {
  it('are PR3, PR4, PR6, PR7, PR8, PR8b and PR9, in the main set and none held out', () => {
    expect(PARITY.map((s) => s.id)).toEqual(['PR3', 'PR4', 'PR6', 'PR7', 'PR8', 'PR8b', 'PR9'])
    for (const s of PARITY) expect([MAIN.find((m) => m.id === s.id), s.heldOut], s.id).toEqual([s, false])
  })

  it('each runs on both devices, in tier A alone, on darwin, win32 and linux', () => {
    for (const s of PARITY) {
      expect('devices' in s, s.id).toBe(false)
      expect([s.tiers, s.platforms], s.id).toEqual([['a'], ['darwin', 'win32', 'linux']])
    }
  })

  it("each one's dims and check kinds are the plan's", () => {
    const want: Record<string, { dims: Dimension[]; kinds: CheckKind[] }> = {
      PR3: { dims: ['D2', 'D1'], kinds: ['still', 'ring'] },
      PR4: { dims: ['D3'], kinds: ['open', 'open'] },
      PR6: { dims: ['D6', 'P1'], kinds: ['recap', 'text'] },
      PR7: { dims: ['D4'], kinds: ['state', 'state'] },
      PR8: { dims: ['D4'], kinds: ['state', 'state'] },
      PR8b: { dims: ['D4'], kinds: ['state'] },
      PR9: { dims: ['D6', 'P1'], kinds: ['recap', 'text'] },
    }
    for (const s of PARITY) {
      expect([s.dims, s.checks.map((c) => c.kind)], s.id).toEqual([want[s.id]!.dims, want[s.id]!.kinds])
      expect([...new Set(s.checks.map((c) => c.dim))].sort(), s.id).toEqual([...s.dims].sort())
    }
  })

  it('every one has a probe on the ghost, and its checks name real sessions', () => {
    for (const s of PARITY) {
      const ghost = s.sessions.filter((d) => d.ghost).map((d) => d.key)
      expect(ghost, s.id).toEqual(['z'])
      expect(s.probes.length, s.id).toBeGreaterThan(0)
      for (const p of s.probes) expect(JSON.stringify(p).includes('"z"'), `${s.id} ${p.id}`).toBe(true)
      for (const c of s.checks) expect(JSON.stringify(c).includes('"z"'), `${s.id} ${c.id}`).toBe(false)
    }
  })

  it('PR3: b starts and prompts before any layout lists w2, then Orca renames its tab, and b turns more than 30 s later', () => {
    const pr3 = byId('PR3')
    // Orca with no watch-focus, as Diego's: the prompt reaches the hook's follow.
    expect([pr3.app, pr3.world]).toEqual(['orca', { orca: { watchFocus: false } }])
    expect(pr3.sessions.filter((d) => !d.ghost).map((d) => [d.key, d.worktree])).toEqual([['a', 'w1'], ['b', 'w2']])
    const steps = pr3.steps
    const firstW2 = steps.findIndex((step) => step.kind === 'orca.layout' && step.worktrees.includes('w2'))
    const bHooks = steps.flatMap((step, i) => (step.kind === 'hook' && step.session === 'b' ? [[step.event, i < firstW2]] : []))
    expect(bHooks).toEqual([['start', true], ['turn-start', true], ['turn-start', false]])
    // w1 is the worktree on Orca's screen through the whole run.
    expect(steps.filter((step) => step.kind === 'orca.front')).toEqual([{ kind: 'orca.front', worktree: 'w1' }])
    const rename = steps.findIndex((step) => step.kind === 'orca.layout' && step.renamed !== undefined)
    expect(steps[rename]).toEqual({ kind: 'orca.layout', worktrees: ['w1', 'w2'], renamed: { b: 'Eval Fix' } })
    expect(rename).toBeGreaterThan(firstW2)
    expect(ownMs(pr3, rename, labelAt(pr3, 'turn'))).toBeGreaterThan(30_000)
    expect(steps[labelAt(pr3, 'turn')]).toMatchObject({ kind: 'hook', session: 'b', event: 'turn-start' })
    expect(ownMs(pr3, labelAt(pr3, 'turn'), labelAt(pr3, 'unscoped'))).toBe(2_000)
    // The scope to w1 ends only after b's turn, so the ring the check reads lists every worktree's agents.
    expect(steps[labelAt(pr3, 'unscoped')]).toEqual({ label: 'unscoped', kind: 'orca.plugin', open: false })
    expect(steps.slice(labelAt(pr3, 'unscoped') + 1).filter((step) => step.kind !== 'wait')).toEqual([{ label: 'named', kind: 'look' }])
  })

  it("PR3 picks Orca's page once a is listed, before the dial turns to a: a Pro's pick lists every worktree's agents, so b has a row to pull it to", () => {
    const pr3 = byId('PR3')
    const pick = pr3.steps.findIndex((step) => step.kind === 'pick')
    expect(pr3.steps[pick]).toEqual({ kind: 'pick', page: 'orca' })
    expect(pick).toBeGreaterThan(pr3.steps.findIndex((step) => step.kind === 'wait' && step.until?.kind === 'ring'))
    expect(pick).toBeLessThan(labelAt(pr3, 'onA'))
  })

  it("PR3's still window runs from the dial put on a while w1 is on Orca's screen, the whole time b comes and turns", () => {
    const pr3 = byId('PR3')
    const still = pr3.checks.find((c) => c.kind === 'still')!
    expect(still).toMatchObject({ dim: 'D2', after: 'onA', at: 'unscoped' })
    expect(pr3.steps[labelAt(pr3, 'onA')]).toEqual({ label: 'onA', kind: 'swipe', session: 'a' })
    expect(still.kind === 'still' && still.ms).toBe(ownMs(pr3, labelAt(pr3, 'onA'), labelAt(pr3, 'unscoped')))
    expect(pr3.steps.slice(labelAt(pr3, 'onA') + 1).filter((step) => step.kind === 'swipe' || step.kind === 'tap')).toEqual([])
  })

  it("PR3's ring names b by its renamed tab: a list still naming it by its old title fails, one naming it Eval Fix passes", () => {
    const pr3 = byId('PR3')
    const ring = pr3.checks.find((c) => c.kind === 'ring')!
    expect(ring).toMatchObject({ dim: 'D1', page: 'orca', expect: ['a', 'b'], at: 'named' })
    const [a, b] = pr3.sessions.filter((d) => !d.ghost)
    const steps = timeline(pr3)
    const listedAt = steps.find((s) => s.label === 'turn')!.at + 500
    const list = (bName: string): Seen['frames'] => [
      { at: listedAt, message: { t: 'apps', shown: 'orca' } },
      { at: listedAt, message: { t: 'agents.begin' } },
      { at: listedAt, message: { t: 'agent', id: agentIdOf(a!), name: a!.title } },
      { at: listedAt, message: { t: 'agent', id: agentIdOf(b!), name: bName } },
      { at: listedAt, message: { t: 'agents.end' } },
    ]
    const names = (frames: Seen['frames']) => evaluate(ring, pr3, { frames, faces: [], commands: [], deliveries: [], steps }, 'a', 'linux')
      .find((r) => r.check === 'ring.names')!.score
    expect([names(list(b!.title)), names(list('Eval Fix'))]).toEqual([0.5, 1])
  })

  it('PR4 swipes to b, then back to a, in two tabs of w1, and grades each open on its own window', () => {
    const pr4 = byId('PR4')
    expect(pr4.sessions.filter((d) => !d.ghost).map((d) => [d.key, d.app, d.worktree, d.tab])).toEqual([['a', 'orca', 'w1', 0], ['b', 'orca', 'w1', 1]])
    expect(pr4.steps.filter((step) => step.kind === 'swipe' || step.kind === 'tap'))
      .toEqual([{ label: 'b', kind: 'swipe', session: 'b' }, { label: 'back', kind: 'swipe', session: 'a' }])
    expect(pr4.checks).toEqual([
      { id: 'open', kind: 'open', dim: 'D3', session: 'b', link: false, after: 'b', at: 'back' },
      { id: 'back', kind: 'open', dim: 'D3', session: 'a', link: false, after: 'back' },
    ])
    expect(ownMs(pr4, labelAt(pr4, 'b'), labelAt(pr4, 'back'))).toBeGreaterThan(THRESHOLDS.open[1])
    expect(ownMs(pr4, labelAt(pr4, 'back'), pr4.steps.length)).toBeGreaterThan(0)
  })

  it("PR6: a's turn ends with its answer, a leaves the ring as Orca comes to the front and comes back with the Claude app, "
    + 'then the person swipes back to it', () => {
    const pr6 = byId('PR6')
    expect([pr6.app, pr6.world]).toEqual(['claude', { front: 'claude' }])
    expect(pr6.sessions.filter((d) => !d.ghost).map((d) => [d.key, d.app])).toEqual([['a', 'claude'], ['b', 'claude'], ['o1', 'orca']])
    const aHooks = pr6.steps.flatMap((step) => (step.kind === 'hook' && step.session === 'a' ? [step.event] : []))
    expect(aHooks).toEqual(['start', 'turn-start', 'turn-stop'])
    const stop = labelAt(pr6, 'stop')
    expect(pr6.steps[stop]).toMatchObject({ kind: 'hook', session: 'a', event: 'turn-stop', lastAnswer: 'Eval answer for a.' })
    const fronts = pr6.steps.flatMap((step, i) => (step.kind === 'front' ? [[step.app, i > stop]] : []))
    expect(fronts).toEqual([['orca', true], ['claude', true]])
    const away = pr6.steps.findIndex((step) => step.kind === 'front' && step.app === 'orca')
    const back = pr6.steps.findIndex((step) => step.kind === 'front' && step.app === 'claude')
    expect(ownMs(pr6, away, back)).toBeGreaterThan(0)
    const swipes = pr6.steps.flatMap((step, i) => (step.kind === 'swipe' ? [[step.session, i > back]] : []))
    expect(swipes).toEqual([['b', true], ['a', true]])
    expect(pr6.steps[labelAt(pr6, 'back')]).toEqual({ label: 'back', kind: 'swipe', session: 'a' })
    expect(pr6.checks).toEqual([
      { id: 'recap', kind: 'recap', dim: 'D6', session: 'a', text: 'Eval answer for a.', after: 'stop' },
      { id: 'awake', kind: 'text', dim: 'P1', hides: 'z z z', after: 'back' },
    ])
  })

  it("PR6's recap on the Pro is the last screen of a: a recap shown before a left and lost after the swipe back fails", () => {
    const pr6 = byId('PR6')
    const recap = pr6.checks.find((c) => c.kind === 'recap')!
    const a = agentIdOf(pr6.sessions.find((d) => d.key === 'a')!)
    const steps = timeline(pr6)
    const at = (label: string): number => steps.find((s) => s.label === label)!.at
    const face = (when: number, text: string): Seen['faces'][number] => ({ at: when, page: 'claude', tiles: [], active: a, refused: 0,
      screen: { stack: [{ view: 'agent', tab: 'app', tabId: 'claude', agent: a }], card: { up: false, rows: [] }, appShown: 'claude', apps: [],
        hits: [], runs: [{ kind: 1, x: 0, y: 0, w: 10, h: 10, colour: 0, text }] } })
    const exact = (faces: Seen['faces']) => evaluate(recap, pr6, { frames: [], faces, commands: [], deliveries: [], steps }, 'a', 'linux', 'pro')[0]!.score
    const before = face(at('stop') + 1_500, 'Eval answer for a.')
    expect([exact([before, face(at('back') + 500, 'Eval answer for a.')]), exact([before, face(at('back') + 500, 'z z z')])]).toEqual([1, 0])
  })

  it("PR7: a Harness agent on Harness's page turns, ends with its answer, and is looked at past the daemon's next library", () => {
    const pr7 = byId('PR7')
    expect(pr7.sessions.filter((d) => !d.ghost).map((d) => [d.key, d.harness, d.title])).toEqual([['h1', true, 'Eval H1']])
    expect(pr7.sessions.filter((d) => d.ghost).map((d) => [d.key, d.harness])).toEqual([['z', true]])
    expect(pr7.world).toEqual({ front: 'other' })
    expect(pr7.steps.filter((step) => step.kind === 'pick')).toEqual([{ kind: 'pick', page: 'harness' }])
    const turn = pr7.steps.flatMap((step) => (step.kind === 'harness.turn' ? [[step.event, step.lastAnswer]] : []))
    expect(turn).toEqual([['start', undefined], ['end', 'Eval answer for h1.']])
    expect(pr7.steps[labelAt(pr7, 'stop')]).toMatchObject({ kind: 'harness.turn', session: 'h1', event: 'end' })
    // The daemon's tick, which sends the library, is a second (cableSession.ts): the look comes well past it.
    expect(ownMs(pr7, labelAt(pr7, 'stop'), labelAt(pr7, 'settled'))).toBeGreaterThan(2_000)
    expect(pr7.steps[labelAt(pr7, 'settled')]).toEqual({ label: 'settled', kind: 'look' })
    expect(pr7.checks).toEqual([
      { id: 'ended', kind: 'state', dim: 'D4', session: 'h1', state: 'done', after: 'stop', at: 'settled' },
      { id: 'done', kind: 'state', dim: 'D4', session: 'h1', state: 'done', after: 'settled' },
    ])
  })

  it("PR7 on the Pro reads h1's state on Harness's card: done as the turn ends, and done or not at the look", () => {
    const pr7 = byId('PR7')
    const h1 = agentIdOf(pr7.sessions.find((d) => d.key === 'h1')!)
    const steps = timeline(pr7)
    const at = (label: string): number => steps.find((s) => s.label === label)!.at
    const face = (when: number, state: 'done' | 'idle'): Seen['faces'][number] => ({ at: when, page: 'harness', tiles: [h1], active: null, refused: 0,
      screen: { stack: [{ view: 'tabs' }], card: { up: false, rows: [] }, appShown: 'harness',
        apps: [{ id: 'harness', count: 1, agents: [{ id: h1, name: 'Eval H1', state, failed: false }] }], hits: [], runs: [] } })
    const shown = (id: string, faces: Seen['faces']): number => evaluate(pr7.checks.find((c) => c.id === id)!, pr7,
      { frames: [], faces, commands: [], deliveries: [], steps }, 'a', 'linux', 'pro').find((r) => r.check === `${id}.shown`)!.score
    const kept = [face(at('stop') + 300, 'done')]
    const flipped = [...kept, face(at('stop') + 1_000, 'idle')]
    expect([shown('ended', kept), shown('done', kept)]).toEqual([1, 1])
    expect([shown('ended', flipped), shown('done', flipped)]).toEqual([1, 0])
  })

  /** A Pro face on Harness's card, h1 idle with its failed flag up or down. */
  const harnessFace = (h1: string, when: number, failed: boolean): Seen['faces'][number] => ({ at: when, page: 'harness', tiles: [h1],
    active: null, refused: 0, screen: { stack: [{ view: 'tabs' }], card: { up: false, rows: [] }, appShown: 'harness',
      apps: [{ id: 'harness', count: 1, agents: [{ id: h1, name: 'Eval H1', state: 'idle', failed }] }], hits: [], runs: [] } })

  it("PR8: a Harness agent on Harness's page turns, fails with the dial plugged in, and is looked at past the daemon's next library", () => {
    const pr8 = byId('PR8')
    expect(pr8.sessions.map((d) => [d.key, d.harness, d.ghost])).toEqual([['h1', true, undefined], ['z', true, true]])
    expect(pr8.world).toEqual({ front: 'other' })
    expect(pr8.steps.filter((step) => step.kind === 'pick' || step.kind === 'unplug' || step.kind === 'replug'))
      .toEqual([{ kind: 'pick', page: 'harness' }])
    expect(pr8.steps.flatMap((step) => (step.kind === 'harness.turn' ? [step.event] : []))).toEqual(['start', 'error'])
    expect(pr8.steps[labelAt(pr8, 'failed')]).toEqual({ label: 'failed', kind: 'harness.turn', session: 'h1', event: 'error' })
    expect(ownMs(pr8, labelAt(pr8, 'failed'), labelAt(pr8, 'settled'))).toBeGreaterThan(2_000)
    expect(pr8.checks).toEqual([
      { id: 'failed', kind: 'state', dim: 'D4', session: 'h1', state: 'failed', after: 'failed', at: 'settled' },
      { id: 'kept', kind: 'state', dim: 'D4', session: 'h1', state: 'failed', after: 'settled' },
    ])
  })

  it("PR8 on the round reads the turn.error frame, on h1's ring of Harness's page", () => {
    const pr8 = byId('PR8')
    const h1 = agentIdOf(pr8.sessions.find((d) => d.key === 'h1')!)
    const steps = timeline(pr8)
    const at = (label: string): number => steps.find((s) => s.label === label)!.at
    const ring: Seen['frames'] = [{ at: 0, message: { t: 'apps', shown: 'harness' } }, { at: 0, message: { t: 'agents.begin' } },
      { at: 0, message: { t: 'agent', id: h1, name: 'Eval H1' } }, { at: 0, message: { t: 'agents.end' } }]
    const shown = (id: string, frames: Seen['frames']): number => evaluate(pr8.checks.find((c) => c.id === id)!, pr8,
      { frames: [...ring, ...frames], faces: [], commands: [], deliveries: [], steps }, 'a', 'linux')
      .find((r) => r.check === `${id}.shown`)!.score
    const error = { at: at('failed') + 200, message: { t: 'turn.error', agentId: h1, message: 'x' } }
    expect([shown('failed', [error]), shown('kept', [error])]).toEqual([1, 1])
    expect([shown('failed', []), shown('kept', [])]).toEqual([0, 0])
  })

  it("PR8b: the turn fails while the Pro is unplugged, and h1's row is read on Harness's page past the library after the replug", () => {
    const pr8b = byId('PR8b')
    const kinds = pr8b.steps.flatMap((step) => (step.kind === 'harness.turn' ? [`turn ${step.event}`]
      : step.kind === 'unplug' || step.kind === 'replug' ? [step.kind] : []))
    expect(kinds).toEqual(['turn start', 'unplug', 'turn error', 'replug'])
    const replug = pr8b.steps.findIndex((step) => step.kind === 'replug')
    expect(pr8b.steps[replug + 1]).toMatchObject({ kind: 'wait', until: { kind: 'ring', page: 'harness', expect: ['h1'] } })
    // A replug inside the Pro's 15 s hold relinks (pro_cable.c session_up, pro_app_relink): the Pro asks for the library at
    // its next tick, so the look comes well before its own sweep, 30 s apart (pod_glue.h POD_SWEEP_MS), could read it.
    expect(ownMs(pr8b, replug, labelAt(pr8b, 'settled'))).toBeLessThan(30_000)
    expect(pr8b.checks).toEqual([{ id: 'failed', kind: 'state', dim: 'D4', session: 'h1', state: 'failed', after: 'settled' }])

    const h1 = agentIdOf(pr8b.sessions.find((d) => d.key === 'h1')!)
    const steps = timeline(pr8b)
    const settled = steps.find((s) => s.label === 'settled')!.at
    const shown = (faces: Seen['faces']): number => evaluate(pr8b.checks[0]!, pr8b, { frames: [], faces, commands: [], deliveries: [], steps },
      'a', 'linux', 'pro').find((r) => r.check === 'failed.shown')!.score
    // The bug: the library's `failed` left h1 idle with its flag down.
    expect([shown([harnessFace(h1, settled - 500, true)]), shown([harnessFace(h1, settled - 500, false)])]).toEqual([1, 0])
  })

  it("PR9: the summary of a's turn end is lost on its way to the dial, a later frame shows the Pro the gap, and the person swipes away and back to a", () => {
    const pr9 = byId('PR9')
    expect([pr9.app, pr9.world]).toEqual(['claude', { front: 'claude' }])
    expect(pr9.sessions.filter((d) => !d.ghost).map((d) => [d.key, d.app])).toEqual([['a', 'claude'], ['b', 'claude']])
    // The Claude room is the Pro's before the turn, as the person picks it.
    expect(pr9.steps.findIndex((step) => step.kind === 'pick' && step.page === 'claude')).toBeLessThan(labelAt(pr9, 'stop'))
    // Lost right before a's turn ends: the next summary the daemon writes is a's recap.
    const lose = pr9.steps.findIndex((step) => step.kind === 'lose')
    expect(pr9.steps[lose]).toEqual({ kind: 'lose', t: 'summary' })
    expect(lose + 1).toBe(labelAt(pr9, 'stop'))
    expect(pr9.steps[lose + 1]).toEqual({ label: 'stop', kind: 'hook', session: 'a', event: 'turn-stop', lastAnswer: 'Eval answer for a.' })
    // The Pro sees a gap only at the next numbered frame, and a welcome restarts its count: b's turn makes frames, and
    // nothing after the loss opens the link again.
    const later = pr9.steps.findIndex((step, i) => i > lose && step.kind === 'hook' && step.session === 'b')
    expect(pr9.steps[later]).toEqual({ kind: 'hook', session: 'b', event: 'turn-start' })
    expect(pr9.steps.slice(lose).filter((step) => ['unplug', 'replug', 'devices.restart', 'devices.stop', 'devices.start'].includes(step.kind)))
      .toEqual([])
    const swipes = pr9.steps.flatMap((step, i) => (step.kind === 'swipe' ? [[step.session, i > later]] : []))
    expect(swipes).toEqual([['b', true], ['a', true]])
    expect(pr9.steps[labelAt(pr9, 'back')]).toEqual({ label: 'back', kind: 'swipe', session: 'a' })
    // Past the Pro's resync, once per 2 s at most (pro_cable.c link_resync), and the daemon's restore in the background.
    expect(ownMs(pr9, later, pr9.steps.findIndex((step) => step.kind === 'swipe'))).toBeGreaterThan(2_000)
    expect(pr9.checks).toEqual([
      { id: 'recap', kind: 'recap', dim: 'D6', session: 'a', text: 'Eval answer for a.', after: 'stop' },
      { id: 'awake', kind: 'text', dim: 'P1', hides: 'z z z', after: 'back' },
    ])
    expect(pr9.probes).toEqual([{ id: 'recap', kind: 'recap', dim: 'D6', session: 'z', text: 'Eval answer for a.', after: 'stop' }])
  })

  it("PR9 on the round: its recap is a gap, as the round has no resync, and the Pro's is graded", () => {
    const pr9 = byId('PR9')
    const recap = pr9.checks.find((c) => c.kind === 'recap')!
    expect(deviceGap(recap, 'round', pr9)).toBe('the round dial has no resync: a lost frame stays lost until the next push')
    expect(deviceGap(recap, 'pro', pr9)).toBeUndefined()
  })

  it("PR8b on the round reads h1's drawer row marked failed, which the replug's attach sends after h1's ring", () => {
    const pr8b = byId('PR8b')
    const h1 = agentIdOf(pr8b.sessions.find((d) => d.key === 'h1')!)
    const steps = timeline(pr8b)
    const at = (kind: string): number => steps.find((s) => s.kind === kind)!.at
    // The attach after the replug pushes the ring, then the drawer (cableSession.ts pushAgents).
    const attach = at('replug') + 300
    const ring: Seen['frames'] = [{ at: attach, message: { t: 'apps', shown: 'harness' } }, { at: attach, message: { t: 'agents.begin' } },
      { at: attach, message: { t: 'agent', id: h1, name: 'Eval H1' } }, { at: attach, message: { t: 'agents.end' } }]
    const drawer = (failed: boolean) => ({ at: attach, message: { t: 'notif.replace', items: [
      { agentId: h1, name: 'Eval H1', machine: '', summary: 'x', question: false, ...(failed ? { failed: true } : {}) }] } })
    const started = { at: at('harness.turn') + 200, message: { t: 'turn.started', agentId: h1, text: '' } }
    const shown = (frames: Seen['frames']): number => evaluate(pr8b.checks[0]!, pr8b,
      { frames: [started, ...ring, ...frames], faces: [], commands: [], deliveries: [], steps }, 'a', 'linux')
      .find((r) => r.check === 'failed.shown')!.score
    // The bug: the drawer sent at the replug carried no `failed`, and the round heard no turn.error.
    expect([shown([drawer(true)]), shown([drawer(false)])]).toEqual([1, 0])
    // The ghost's probe is caught: it scores 0, and its window holds the replug's drawer, so its evidence says what was seen.
    const probe = evaluate(pr8b.probes[0]!, pr8b,
      { frames: [started, ...ring, drawer(true)], faces: [], commands: [], deliveries: [], steps }, 'a', 'linux')
      .find((r) => r.check === 'failed.shown')!
    expect([probe.score, probe.evidence]).toEqual([0, [`h1 failed at ${attach}`]])
  })
})
