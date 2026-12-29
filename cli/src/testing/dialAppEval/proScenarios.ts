/**
 * The Pro's own regressions (docs/plans/2026-12-07-pro-app-eval-design.md; the plan's Task 14): what the Harness Pro got
 * wrong and the round never could, so each runs on the Pro alone but PR5c, in tier A, through its firmware built for the
 * host. A function, as orcaScenarios is: it uses the catalog's builders.
 *
 * PR1 and PR1b are #4770's (2f76307636): the Home that says what to do when Harness is gone, and the still Home once it is
 * linked. PR1c: the devices restarting under a linked Pro, whose roster stayed the old one until its next keepalive hello,
 * up to 15 s. PR5, PR5b and PR5c are 18e2b7da5f's: a room follows the app the Mac brings to the front, and Home stays Home.
 * Over a recent touch the Pro should move to Orca's agent as the round does: PR5c, which runs on the round too, since a
 * case that says "as the round" is checked on the round. PR5b goes Home by tier A's `home` step: the daemon sends an
 * app's first ring with a focus, which opens its room from Home.
 *
 * PR2, Recent's swipe that stays in its app, is left to devices/harness-pro/firmware/test/test_pod_nav.c
 * `nav_test_recent_swipe_stays_in_app` (#4770): in the app-filtered view the daemon sends the Pro only the shown app's
 * ring and never follows an agent outside it, so the Pro never holds two apps' agents when a follow lands, and a Recent of
 * one app cannot tell the old firmware from the fixed one. A world with Harness's own agents and an open window is a later
 * item.
 */
import { FRONT_SETTLE_MS } from '../../cable/hosts/appFilter.js'
import { claudeGhost, claudeSessions, counted, listed, orcaSession, orcaStarted, S, scenario } from './catalog.js'
import type { Scenario, Step } from './types.js'

/** Copy as the firmware's own (ph_overview.c): the hint a Home shows once a host has gone with no welcome. */
const OPEN_HARNESS = 'Open Harness on your computer.'

export function proScenarios(): Scenario[] {
  const pro = { devices: ['pro'], tiers: ['a'] } as const satisfies Pick<Scenario, 'devices' | 'tiers'>
  const pr5Sessions = [...claudeSessions(['a', 'b']), orcaSession('o1'), claudeGhost]
  // Both apps' agents listed with the Claude app in front: the focus that comes with the Claude app's ring opens a's room.
  const pr5Opening: Step[] = [
    { kind: 'claude.write', sessions: ['a', 'b'] },
    ...orcaStarted(['o1']),
    ...listed('claude', ['a', 'b']),
  ]
  return [
    scenario({
      ...pro, id: 'PR1', app: 'claude', title: 'Harness stops: Home says to open it, and once it is back the Pro shows the agent again',
      dims: ['P2'], sessions: [...claudeSessions(['a']), claudeGhost], world: { front: 'other' },
      // The focus that comes with the Claude app's ring opens a's room, before the stop and after the start alike. The
      // stop leaves the Pro on the not-linked Home, which keeps its shimmer and bar with the hint under them (#4770's
      // design), so it has no steady check: PR1b's linked Home does.
      steps: [
        { kind: 'claude.write', sessions: ['a'] },
        ...listed('claude', ['a']),
        { label: 'stopped', kind: 'devices.stop' },
        { kind: 'wait', ms: 21 * S },
        { label: 'hint', kind: 'look' },
        { kind: 'wait', ms: 2 * S },
        { label: 'back', kind: 'devices.start' },
        ...counted('claude', { claude: 1 }),
      ],
      checks: [
        { id: 'hint', kind: 'text', dim: 'P2', shows: OPEN_HARNESS, at: 'hint' },
        { id: 'room', kind: 'screen', dim: 'P2', view: 'agent', tabId: 'claude', after: 'back' },
        { id: 'ring', kind: 'ring', dim: 'P2', page: 'claude', expect: ['a'], after: 'back' },
      ],
      probes: [{ id: 'ring', kind: 'ring', dim: 'P2', page: 'claude', expect: ['a', 'z'], after: 'back' }],
    }),
    scenario({
      ...pro, id: 'PR1b', app: 'claude', title: 'Linked with no agent: Home holds still',
      dims: ['P2'], sessions: [claudeGhost], world: { front: 'other' },
      steps: [{ kind: 'wait', ms: 2 * S }, { label: 'quiet', kind: 'look' }],
      checks: [
        { id: 'home', kind: 'screen', dim: 'P2', view: 'tabs', at: 'quiet' },
        { id: 'steady', kind: 'steady', dim: 'P2', ms: 2 * S, at: 'quiet' },
      ],
      probes: [{ id: 'ring', kind: 'ring', dim: 'P2', page: 'claude', expect: ['z'], at: 'quiet' }],
    }),
    scenario({
      ...pro, id: 'PR1c', app: 'claude', title: 'The devices restart with a new agent: the Pro shows it in seconds, not at its next keepalive',
      dims: ['P2'], sessions: [...claudeSessions(['a', 'b']), claudeGhost],
      // The first restart ends on the welcome to a hello just sent, by either firmware, so the Pro's keepalive hello is 15 s
      // off. 3 s on, past the 2 s a hello waits for the last one, the devices stop, b starts and they start again. Their
      // first ping carries no seq: the Pro takes it for a daemon that never had its session (pro_cable.c track_seq), and
      // its next hello gets their welcome and b. Before, it kept the old roster until that keepalive, about 12 s later.
      steps: [
        { kind: 'claude.write', sessions: ['a'] },
        ...listed('claude', ['a']),
        { kind: 'devices.restart' },
        { kind: 'wait', ms: 3 * S },
        { kind: 'devices.stop' },
        { kind: 'claude.write', sessions: ['b'] },
        { label: 'back', kind: 'devices.start' },
        ...listed('claude', ['a', 'b']),
      ],
      checks: [{ id: 'ring', kind: 'ring', dim: 'P2', page: 'claude', expect: ['a', 'b'], after: 'back', timed: true }],
      probes: [{ id: 'ring', kind: 'ring', dim: 'P2', page: 'claude', expect: ['a', 'b', 'z'], after: 'back' }],
    }),
    scenario({
      ...pro, id: 'PR5', app: 'orca', title: "Orca comes to the front while the Claude app's room is open: the room follows to Orca's agent",
      dims: ['P1', 'D2'], sessions: pr5Sessions, world: { front: 'claude' },
      // The person picks the Claude app on the Apps screen, back in a's room; then no touch for 4 s, so nothing holds the
      // room where it is.
      steps: [
        ...pr5Opening,
        { kind: 'pick', page: 'claude' },
        { kind: 'wait', ms: 4 * S },
        { label: 'orca', kind: 'front', app: 'orca' },
        { kind: 'wait', ms: FRONT_SETTLE_MS + 1 * S },
        { label: 'landed', kind: 'look' },
      ],
      checks: [
        { id: 'room', kind: 'screen', dim: 'P1', tab: 'app', tabId: 'orca', at: 'landed' },
        { id: 'focus', kind: 'focus', dim: 'D2', session: 'o1', after: 'orca' },
      ],
      probes: [{ id: 'focus', kind: 'focus', dim: 'D2', session: 'z', after: 'orca' }],
    }),
    scenario({
      ...pro, id: 'PR5b', app: 'orca', title: 'Orca comes to the front while the Pro is on Home: Home stays',
      dims: ['P1'], sessions: pr5Sessions, world: { front: 'claude' },
      // The person leaves a's room for Home, then no touch for 4 s, so Home's own rule decides, not a recent touch. A guard,
      // not bug 5's reproduction: before 18e2b7da5f (2f76307636) Home stayed Home too, and it passes there.
      steps: [
        ...pr5Opening,
        { kind: 'home' },
        { kind: 'wait', ms: 4 * S },
        { label: 'home', kind: 'look' },
        { label: 'orca', kind: 'front', app: 'orca' },
        { kind: 'wait', ms: FRONT_SETTLE_MS + 1 * S },
        { label: 'landed', kind: 'look' },
      ],
      checks: [
        { id: 'home', kind: 'screen', dim: 'P1', view: 'tabs', at: 'home' },
        { id: 'stays', kind: 'screen', dim: 'P1', view: 'tabs', at: 'landed' },
      ],
      probes: [{ id: 'focus', kind: 'focus', dim: 'P1', session: 'z', after: 'orca' }],
    }),
    scenario({
      tiers: ['a'], id: 'PR5c', app: 'orca',
      title: "Orca comes to the front just after a swipe in the Claude app's room: the dial moves to Orca's agent, as the round does",
      dims: ['D2', 'P1'], sessions: pr5Sessions, world: { front: 'claude' },
      // On both devices: the expectation is the round's, so the round's run checks it (the PM, 2026-12-07). The person
      // reads a's agent screen, then swipes to b. The front comes 500 ms after the swipe step, about 900 ms after the lift
      // on the Pro, whose swipe ends with the round's 400 ms rest (SWIPE_REST_MS), and the look 2 s later. As Orca's ring
      // comes the round's face slides to o1 (its firmware adds the new agent before it removes the old), so the Pro should
      // open Orca's room on o1, never the Apps screen, even within POD_FOLLOW_QUIET_MS (4 s) of the touch. The screen check
      // is the Pro's: a gap on the round.
      steps: [
        ...pr5Opening,
        { kind: 'pick', page: 'claude' },
        { kind: 'wait', ms: 2 * S },
        { label: 'touched', kind: 'swipe', session: 'b' },
        { kind: 'wait', ms: 500 },
        { label: 'orca', kind: 'front', app: 'orca' },
        { kind: 'wait', ms: 2 * S },
        { label: 'landed', kind: 'look' },
      ],
      checks: [
        { id: 'focus', kind: 'focus', dim: 'D2', session: 'o1', after: 'orca' },
        { id: 'room', kind: 'screen', dim: 'P1', tab: 'app', tabId: 'orca', agent: 'o1', at: 'landed' },
      ],
      probes: [{ id: 'focus', kind: 'focus', dim: 'D2', session: 'z', after: 'orca' }],
    }),
  ]
}
