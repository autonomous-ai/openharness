/**
 * The regressions of Diego's Pro bugs of 2026-12-07 that both devices share (docs/plans/2026-12-07-pro-app-eval-design.md,
 * "The six regression scenarios"; docs/plans/2026-12-07-pro-app-eval-plan.md, Task 15): PR3, PR4 and PR6. Tier A alone,
 * as tier B is the next item's, on the round and the Pro, and on every platform: none uses tmux, herdr or iTerm2. A
 * function, as orcaScenarios.ts: it uses the catalog's builders, so it is called once the catalog has them.
 */
import { claudeGhost, claudeSessions, listed, orcaGhost, orcaOpening, orcaSession, orcaStarted, S, scenario } from './catalog.js'
import type { Scenario } from './types.js'

export function parityScenarios(): Scenario[] {
  return [
    scenario({
      id: 'PR3', app: 'orca', tiers: ['a'],
      title: "A prompt Orca submits for a new agent in another worktree leaves the dial on its agent, and the new agent's row takes its tab's name",
      dims: ['D2', 'D1'], sessions: [orcaSession('a'), orcaSession('b', { worktree: 'w2' }), orcaGhost],
      // Orca 1.4.282, Diego's on 2026-12-07, has no watch-focus: a prompt in an Orca pane is followed by the hook alone.
      world: { orca: { watchFocus: false } },
      steps: [
        ...orcaOpening(['w1']),
        { kind: 'orca.front', worktree: 'w1' },
        { kind: 'hook', session: 'a', event: 'start' },
        ...listed('orca', ['a']),
        // Orca's first ring, scoped to w1, came with a focus that opened its room on the Pro: b, in w2, would have no row
        // to pull it to. A Pro's pick of Orca lists every worktree's agents (cableSession.ts `app.pick`), so the person
        // picks it there, and `still` catches the pull on the Pro. The round's ring stays w1's, which never lists b: its
        // `still` is a guard, passing with the fix and without it.
        { kind: 'pick', page: 'orca' },
        ...listed('orca', ['a']),
        { label: 'onA', kind: 'swipe', session: 'a' },
        { kind: 'wait', ms: 1 * S },
        // `orca worktree create --prompt`: b's start and its first prompt come before any read of Orca's layout lists its
        // terminal, so it has no known pane.
        { kind: 'hook', session: 'b', event: 'start' },
        { kind: 'hook', session: 'b', event: 'turn-start' },
        { kind: 'orca.layout', worktrees: ['w1', 'w2'] },
        { kind: 'orca.layout', worktrees: ['w1', 'w2'], renamed: { b: 'Eval Fix' } },
        // Past the 30 s a turn's read of Orca's tabs waits since the last.
        { kind: 'wait', ms: 31 * S },
        { label: 'turn', kind: 'hook', session: 'b', event: 'turn-start' },
        { kind: 'wait', ms: 2 * S },
        // A ring scoped to w1 never lists b, and one scoped to w2 lists b alone while the Pro's Orca card counts both: the
        // plugin's stream ends (Orca reloads its plugins), so the ring is every worktree's, and both name their tabs.
        { label: 'unscoped', kind: 'orca.plugin', open: false },
        ...listed('orca', ['a', 'b']),
        { label: 'named', kind: 'look' },
      ],
      checks: [
        { id: 'still', kind: 'still', dim: 'D2', ms: 34 * S, after: 'onA', at: 'unscoped' },
        { id: 'ring', kind: 'ring', dim: 'D1', page: 'orca', expect: ['a', 'b'], at: 'named' },
      ],
      probes: [{ id: 'ring', kind: 'ring', dim: 'D1', page: 'orca', expect: ['a', 'b', 'z'], at: 'named' }],
    }),
    scenario({
      id: 'PR4', app: 'orca', tiers: ['a'],
      title: "A swipe between two agents in two Orca tabs of one worktree, and back: Orca switches to each one's terminal",
      dims: ['D3'], sessions: [orcaSession('a'), orcaSession('b', { tab: 1 }), orcaGhost],
      steps: [
        ...orcaOpening(['w1']),
        ...orcaStarted(['b', 'a']),
        ...listed('orca', ['a', 'b']),
        { label: 'b', kind: 'swipe', session: 'b' },
        { kind: 'wait', ms: 4 * S },
        { label: 'back', kind: 'swipe', session: 'a' },
        { kind: 'wait', ms: 2 * S },
      ],
      checks: [
        { id: 'open', kind: 'open', dim: 'D3', session: 'b', link: false, after: 'b', at: 'back' },
        { id: 'back', kind: 'open', dim: 'D3', session: 'a', link: false, after: 'back' },
      ],
      probes: [{ id: 'open', kind: 'open', dim: 'D3', session: 'z', link: false, after: 'b' }],
    }),
    scenario({
      id: 'PR6', app: 'claude', tiers: ['a'],
      title: "An agent that leaves the ring as Orca comes to the front and comes back with the Claude app keeps its recap",
      dims: ['D6', 'P1'], sessions: [...claudeSessions(['a', 'b']), orcaSession('o1'), claudeGhost], world: { front: 'claude' },
      steps: [
        { kind: 'claude.write', sessions: ['a', 'b'] },
        // a runs, so its turn's hooks have a session to come to.
        { kind: 'hook', session: 'a', event: 'start' },
        ...orcaStarted(['o1']),
        ...listed('claude', ['a', 'b']),
        { kind: 'hook', session: 'a', event: 'turn-start' },
        { kind: 'wait', ms: 2 * S },
        { label: 'stop', kind: 'hook', session: 'a', event: 'turn-stop', lastAnswer: 'Eval answer for a.' },
        { kind: 'wait', ms: 2 * S },
        { kind: 'front', app: 'orca' },
        { kind: 'wait', ms: 3 * S },
        { kind: 'front', app: 'claude' },
        { kind: 'wait', ms: 3 * S },
        { kind: 'swipe', session: 'b' },
        { kind: 'wait', ms: 1 * S },
        { label: 'back', kind: 'swipe', session: 'a' },
        { kind: 'wait', ms: 2 * S },
      ],
      checks: [
        // From the turn's end: the round is sent a recap once, at the end, and keeps it; the Pro is graded on the last
        // screen of a it showed, the one after the swipe back.
        { id: 'recap', kind: 'recap', dim: 'D6', session: 'a', text: 'Eval answer for a.', after: 'stop' },
        // The Pro's sleeping agent: a recap lost on its way back shows this instead (a per-check gap on the round).
        { id: 'awake', kind: 'text', dim: 'P1', hides: 'z z z', after: 'back' },
      ],
      probes: [{ id: 'recap', kind: 'recap', dim: 'D6', session: 'z', text: 'Eval answer for a.', after: 'stop' }],
    }),
  ]
}
