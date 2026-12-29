/**
 * The regressions of Diego's Pro bugs of 2026-12-07 that both devices share (docs/plans/2026-12-07-pro-app-eval-design.md,
 * "The six regression scenarios"; docs/plans/2026-12-07-pro-app-eval-plan.md, Task 15): PR3, PR4 and PR6, PR7 from
 * the Harness Max's review (a library row's `idle` over Done), and PR8 and PR8b, a failed turn (the Pro's model read
 * a library row's `failed` as idle), and PR9, a recap lost on the Pro's link (#4798). Tier A alone, as tier B is the
 * next item's, on the round and the Pro, and on every platform: none uses tmux, herdr or iTerm2. A function, as
 * orcaScenarios.ts: it uses the catalog's builders, so it is called once the catalog has them.
 */
import { claudeGhost, claudeSessions, listed, orcaGhost, orcaOpening, orcaSession, orcaStarted, S, scenario, titleOf } from './catalog.js'
import type { Scenario, SessionDef, SessionKey } from './types.js'

/** A Harness agent running Claude Code, its agent id a fixed made-up UUID from its key's bytes. */
const harnessAgent = (key: SessionKey): SessionDef => ({ key, app: 'claude', harness: true,
  id: `00000000-0000-4000-8d00-${Buffer.from(key).toString('hex').padStart(12, '0')}`, title: titleOf(key), cwd: `/work/eval-${key}`, ageMs: 0 })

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
    // Scored under the Claude app, the one its agent runs. Its recap and room are not graded: on the Pro a Harness agent's
    // room is reached from Home's Working or Notices card, which no step reaches yet.
    scenario({
      id: 'PR7', app: 'claude', tiers: ['a'],
      title: 'A Harness agent whose turn just ended keeps Done after the library is sent again',
      dims: ['D4'], sessions: [harnessAgent('h1'), { ...harnessAgent('z'), ghost: true }], world: { front: 'other' },
      steps: [
        // Harness's page, the only one with agents, is shown from the start; the person picks its card on Home all the
        // same, whose agents' states the Pro's checks read.
        ...listed('harness', ['h1']),
        { kind: 'pick', page: 'harness' },
        ...listed('harness', ['h1']),
        { kind: 'harness.turn', session: 'h1', event: 'start' },
        { kind: 'wait', ms: 2 * S },
        { label: 'stop', kind: 'harness.turn', session: 'h1', event: 'end', lastAnswer: 'Eval answer for h1.' },
        // Past the daemon's next tick, which sends the Pro's library again with h1's row `idle` (cableSession.ts
        // syncPlayerLibrary); the round is never sent the library.
        { kind: 'wait', ms: 3 * S },
        { label: 'settled', kind: 'look' },
        { kind: 'wait', ms: 1 * S },
      ],
      checks: [
        // Done as the turn ends, before the library comes again.
        { id: 'ended', kind: 'state', dim: 'D4', session: 'h1', state: 'done', after: 'stop', at: 'settled' },
        // The Pro's model takes the library's `idle` over Done (pod_model.c pod_model_library_row), as the Harness Max's
        // review found of its own. A person sees no difference in the room: the recap and its pet stay, as an idle agent
        // with a recap opens on it (pod_model_opens_on_recap). The fix is the daemon's: the library's row should take
        // HarnessSource's done (cableHost.ts playerLibrary), not the Pro's.
        { id: 'done', kind: 'state', dim: 'D4', session: 'h1', state: 'done', after: 'settled' },
      ],
      probes: [{ id: 'done', kind: 'state', dim: 'D4', session: 'z', state: 'done', after: 'stop' }],
    }),
    // Scored under the Claude app, as PR7. The dial is plugged in throughout, so it hears the turn fail.
    scenario({
      id: 'PR8', app: 'claude', tiers: ['a'],
      title: 'A Harness agent whose turn fails shows it failed, and keeps it after the library is sent again',
      dims: ['D4'], sessions: [harnessAgent('h1'), { ...harnessAgent('z'), ghost: true }], world: { front: 'other' },
      steps: [
        ...listed('harness', ['h1']),
        { kind: 'pick', page: 'harness' },
        ...listed('harness', ['h1']),
        { kind: 'harness.turn', session: 'h1', event: 'start' },
        { kind: 'wait', ms: 2 * S },
        { label: 'failed', kind: 'harness.turn', session: 'h1', event: 'error' },
        // Past the daemon's next tick, which sends the Pro's library again with h1's row `failed`, as PR7's.
        { kind: 'wait', ms: 3 * S },
        { label: 'settled', kind: 'look' },
        { kind: 'wait', ms: 1 * S },
      ],
      checks: [
        // The round holds the turn.error frame; the Pro its agent's failed flag, which the turn's error card set.
        { id: 'failed', kind: 'state', dim: 'D4', session: 'h1', state: 'failed', after: 'failed', at: 'settled' },
        { id: 'kept', kind: 'state', dim: 'D4', session: 'h1', state: 'failed', after: 'settled' },
      ],
      probes: [{ id: 'failed', kind: 'state', dim: 'D4', session: 'z', state: 'failed', after: 'failed' }],
    }),
    // On both devices. Neither hears the turn.error: the Pro is told by the library's row of h1, `failed`, and the round by
    // the drawer its attach sends after the replug, h1's row marked `failed` (cableSession.ts replaceNotifications).
    scenario({
      id: 'PR8b', app: 'claude', tiers: ['a'],
      title: 'A Harness agent whose turn fails while the dial is unplugged shows it failed once the dial is plugged in again',
      dims: ['D4'], sessions: [harnessAgent('h1'), { ...harnessAgent('z'), ghost: true }], world: { front: 'other' },
      steps: [
        ...listed('harness', ['h1']),
        { kind: 'pick', page: 'harness' },
        ...listed('harness', ['h1']),
        { kind: 'harness.turn', session: 'h1', event: 'start' },
        { kind: 'wait', ms: 2 * S },
        { kind: 'unplug' },
        { kind: 'wait', ms: 1 * S },
        // Neither dial hears the turn.error: only what it is sent after the replug tells it.
        { kind: 'harness.turn', session: 'h1', event: 'error' },
        { kind: 'wait', ms: 2 * S },
        { label: 'replugged', kind: 'replug' },
        ...listed('harness', ['h1']),
        // The round's attach sends its drawer right after the ring. A replug inside the Pro's 15 s hold keeps its ring but
        // relinks (pro_cable.c session_up, pro_app_relink): its next tick asks for the library again, with h1's row
        // `failed`, rather than at its own sweep up to 30 s later (pod_glue.h POD_SWEEP_MS).
        { kind: 'wait', ms: 5 * S },
        { label: 'settled', kind: 'look' },
        { kind: 'wait', ms: 1 * S },
      ],
      // The Pro's model read the library's `failed` as idle and left its flag down (pod_model.c state_of_status); the
      // round's drawer carried no `failed` at all.
      checks: [{ id: 'failed', kind: 'state', dim: 'D4', session: 'h1', state: 'failed', after: 'settled' }],
      // From the replug: the round's drawer lands before the look, and the probe's evidence is the changes in its window.
      probes: [{ id: 'failed', kind: 'state', dim: 'D4', session: 'z', state: 'failed', after: 'replugged' }],
    }),
    // The Pro's USB link loses bytes. A lost restore summary left the Pro showing "z z z" for that agent until it came
    // back to the ring or the cable was replugged (#4771); since #4798 the Pro names the seqs a gap skipped in its
    // `resync`, and the daemon restores the history of the agents whose summary went out in them. The round has no seq
    // and never resyncs: its recap here is a per-check gap (checks.ts `deviceGap`), as its `text` is (no Pro screen), so
    // on the round only its waits for the lists, and a step that throws, are graded.
    scenario({
      id: 'PR9', app: 'claude', tiers: ['a'],
      title: "A recap lost on the Pro's link comes back by its resync, and the agent's room shows it",
      dims: ['D6', 'P1'], sessions: [...claudeSessions(['a', 'b']), claudeGhost], world: { front: 'claude' },
      steps: [
        { kind: 'claude.write', sessions: ['a', 'b'] },
        // a and b run, so their turns' hooks have sessions to come to.
        { kind: 'hook', session: 'a', event: 'start' },
        { kind: 'hook', session: 'b', event: 'start' },
        ...listed('claude', ['a', 'b']),
        // The Pro is in the Claude room, on a's agent screen, when its recap is lost.
        { kind: 'pick', page: 'claude' },
        ...listed('claude', ['a', 'b']),
        { kind: 'hook', session: 'a', event: 'turn-start' },
        { kind: 'wait', ms: 2 * S },
        // The next summary the daemon writes is a's, as its turn ends.
        { kind: 'lose', t: 'summary' },
        { label: 'stop', kind: 'hook', session: 'a', event: 'turn-stop', lastAnswer: 'Eval answer for a.' },
        { kind: 'wait', ms: 2 * S },
        // The Pro sees the gap only at the next numbered frame (pro_cable.c track_seq): b's turn makes some.
        { kind: 'hook', session: 'b', event: 'turn-start' },
        // Past the Pro's resync, at most once per 2 s (link_resync), and the daemon's restore in the background.
        { kind: 'wait', ms: 3 * S },
        { kind: 'swipe', session: 'b' },
        { kind: 'wait', ms: 1 * S },
        { label: 'back', kind: 'swipe', session: 'a' },
        { kind: 'wait', ms: 2 * S },
      ],
      checks: [
        // The Pro is graded on the last screen of a it showed, the one after the swipe back.
        { id: 'recap', kind: 'recap', dim: 'D6', session: 'a', text: 'Eval answer for a.', after: 'stop' },
        // The Pro's sleeping agent: a recap never restored shows this instead (a per-check gap on the round).
        { id: 'awake', kind: 'text', dim: 'P1', hides: 'z z z', after: 'back' },
      ],
      probes: [{ id: 'recap', kind: 'recap', dim: 'D6', session: 'z', text: 'Eval answer for a.', after: 'stop' }],
    }),
  ]
}
