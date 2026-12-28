/**
 * A message to agy through core's whole input path (core/input.ts), with agy's own policy and readings, over a pane that shows
 * its real screens (1.6.3, `__fixtures__/`): what is typed, each key, and what its sender is told. What agy makes of them was
 * measured on a real one; here a turn's end and start say it.
 */
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSubmissions } from '../../core/engines/submissions.js'
import { createInput, type InputDeps } from '../../core/input.js'
import { messageBehindText, messageHoldText, messageWaitsText, type MessageHold } from '../../lib/messageHolds.js'
import type { RegisteredSession } from '../../lib/registry.js'
import type { PutsFrom } from '../../lib/sessionInput.js'
import { terminalActionNotStarted, terminalEnterWithheld, type SubmitOptions, type TerminalActionResult } from '../../lib/terminalTypes.js'
import { readInlineScreen } from '../../testing/inlineScreen.js'
import { stopPolicy, submissionPolicy } from '../submissionPolicies.js'
import { agySubmission } from './submission.js'

const fixture = (name: string): string => {
  const [, what, size] = /^(.*)-(\d+x\d+)$/.exec(name)!
  return readFileSync(new URL(`./__fixtures__/${what}-1.6.3-${size}.txt`, import.meta.url), 'utf8')
}
/** Three messages, each with the screen where agy has queued it: alone in the first two, behind the person's in the last. */
const HEADED = '[m1abc from Teammate-ab12 · Claude Code]\nthe build is green', HEADED_ROW = 'working-queued-two-110x34'
const SHORT = 'Note typed what is this?', SHORT_ROW = 'working-queued-110x32'
const SECOND = 'one small note about the work at hand and.\nThen the rest of it.', SECOND_ROW = 'working-two-queued-110x40'
const WORKING = 'working-tool-110x32', SENT_NOW = 'working-sent-now-110x40'
const ok: TerminalActionResult = { state: 'succeeded', dispatch: 'executed' }

/** An agy in a turn, showing [screen], then what [next] names after each key that goes in. */
function agy(screen: string, ...next: string[]) {
  const t = {
    screen: fixture(screen) as string | null, next, running: true,
    /** What went into the pane, in order: each text and each key. */
    pane: [] as string[],
    /** What the person was told, and what became of their messages. */
    told: [] as string[], said: [] as string[],
    onPaste: undefined as (() => void) | undefined,
  }
  const pressed = (key: string): TerminalActionResult => {
    t.pane.push(key)
    const after = t.next.shift()
    if (after) t.screen = fixture(after)
    return ok
  }
  const session = { agentId: 'h1', sessionId: 's1', engine: 'agy', boundAt: 1, active: true, runtimes: [{ backend: 'tmux', paneId: '%1' }],
    processIdentity: { pid: 1, startMarker: 'one', executable: 'agy' } } as unknown as RegisteredSession
  const resolve = () => session
  const settled = vi.fn<InputDeps['deliveries']['settled']>()
  const { input } = createInput({
    readScreen: readInlineScreen,
    // As on macOS and Linux: on Windows agy's own code names no key (submission.spec.ts).
    submission: createSubmissions({ policy: submissionPolicy, stop: stopPolicy, seesTurns: () => false, handles: () => false, transport: { read: vi.fn(), echo: vi.fn() }, resolve,
      inline: () => agySubmission({ platform: 'darwin' }) }),
    resolve, byAgent: resolve, markWordsInBox: () => {},
    terminal: {
      captureTerminal: async () => t.screen,
      captureSized: async () => (t.screen === null ? null : { text: t.screen }),
      validateTerminal: async () => t.running,
      submitTerminalAction: async (_id: string, text: string, options?: SubmitOptions) => {
        t.pane.push(text)
        t.onPaste?.()
        const why = await options?.beforeEnter?.()
        return why ? terminalEnterWithheld(why) : pressed('Enter')
      },
      keyTerminalAction: async (_id: string, key: string, allowed?: () => boolean) =>
        allowed?.() === false ? terminalActionNotStarted('terminal control revoked') : pressed(key),
      pinTerminalControl: () => () => {},
    } as unknown as InputDeps['terminal'],
    deliveries: { settled, canWrite: () => true },
    device: () => undefined,
    clients: { send: (frame) => { if (frame.type === 'error') t.told.push((frame.payload as { message: string }).message) }, sendCommander: vi.fn() },
    agentIdFor: () => 'h1',
    openTurn: async () => [],
    emit: vi.fn(),
  })
  input.setTurnOpen('h1', true)
  return {
    t, input,
    team: (text: string, id = 'A') => input.submit('h1', text, `team:service:messages:${id}`),
    /** [from]: the app that sent it, when it marks its own puts (#6217). */
    app: (text: string, from?: PutsFrom) => input.submit('h1', text, undefined, (outcome) => { t.said.push(outcome) }, from),
    /** What a teammate's mailbox heard of its message. */
    heard: (id = 'A') => settled.mock.calls.map(([event]) => event).filter(({ deliveryId }) => deliveryId === `team:service:messages:${id}`)
      .map(({ state, reason }) => reason ? `${state} ${reason}` : state),
    /** agy records what it reads: the turn read so far ends, and [prompt]'s begins. */
    reads: (prompt: string) => { input.onTurnEnded('h1'); input.onTurnStarted('h1', prompt) },
  }
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** Longer than every look and Enter that could follow a message. */
const LONG = 120_000
const FOLLOW_UP = ['queued', 'delivered', 'unknown typed_mid_turn']

beforeEach(() => { vi.useFakeTimers(); for (const to of ['log', 'warn'] as const) vi.spyOn(console, to).mockImplementation(() => {}) })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('a message to a working agy', () => {
  it('a teammate\'s is typed at once and sent to be read at the next step, inside the same turn', async () => {
    const { t, team, heard, reads } = agy(WORKING, HEADED_ROW, SENT_NOW)
    team(HEADED)
    await pass(1)
    expect(t.pane).toEqual([HEADED, 'Enter', 'M-m'])
    reads(HEADED)
    await pass(LONG)
    expect(t.pane).toHaveLength(3)
    expect(heard()).toEqual(FOLLOW_UP)
    expect(t.told).toEqual([])
  })

  it('the app\'s is typed at once and sent to be read at the next step, inside the same turn', async () => {
    const { t, app, reads } = agy(WORKING, SHORT_ROW, SENT_NOW)
    app(SHORT)
    await pass(1)
    expect(t.pane).toEqual([SHORT, 'Enter', 'M-m'])
    await pass(LONG)
    expect(t.said).toEqual([])
    reads(SHORT)
    await pass(LONG)
    expect(t.pane).toHaveLength(3)
    expect(t).toMatchObject({ said: ['taken'], told: [] })
  })

  it('two teammates\' at once go one after the other, each sent before the next is typed', async () => {
    const { t, team, heard } = agy(WORKING, HEADED_ROW, SENT_NOW, SHORT_ROW, SENT_NOW)
    team(HEADED, 'A')
    team(SHORT, 'B')
    await pass(LONG)
    expect(t.pane).toEqual([HEADED, 'Enter', 'M-m', SHORT, 'Enter', 'M-m'])
    for (const id of ['A', 'B']) expect(heard(id), id).toEqual(FOLLOW_UP)
    expect(t.told).toEqual([])
  })

  it.each(['team', 'app'] as const)('%s: behind the person\'s own queued one it gets no key, and both are read as the turn ends', async (from) => {
    const a = agy(SHORT_ROW, SECOND_ROW, WORKING)
    a[from](SECOND)
    await pass(LONG)
    expect(a.t.pane).toEqual([SECOND, 'Enter'])
    a.reads(`${SHORT}\n${SECOND}`)
    await pass(LONG)
    expect(a.t.pane).toHaveLength(2)
    expect(from === 'team' ? a.heard() : a.t.said).toEqual(from === 'team' ? FOLLOW_UP : ['taken'])
    expect(a.t.told).toEqual([])
  })

  // Harness still calls the turn open, as after an Esc in agy's own terminal or while a background task runs: the screen says
  // agy reads at once, so no row comes.
  it.each(['idle-background-110x32', 'idle-after-cancel-110x32'])('is typed at once into %s with the turn still open, and gets no key', async (screen) => {
    const { t, team, app, heard, reads } = agy(screen, WORKING, WORKING)
    team(HEADED)
    await pass(1)
    expect(t.pane).toEqual([HEADED, 'Enter'])
    reads(HEADED)
    app(SHORT)
    await pass(LONG)
    expect(t.pane).toEqual([HEADED, 'Enter', SHORT, 'Enter'])
    expect(heard()).toEqual(FOLLOW_UP)
    expect(t.told).toEqual([])
  })

  it.each<[string, MessageHold]>([
    ['question-110x32', 'question_open'], ['permission-110x32', 'permission_open'], ['trust-110x32', 'prompt_hidden'],
  ])('is not typed while agy shows %s: a teammate\'s is asked for again, the app is told', async (screen, hold) => {
    const { t, team, app, heard } = agy(screen)
    team(HEADED)
    app(SHORT)
    await pass(LONG)
    expect(t.pane).toEqual([])
    expect(heard()).toEqual(['queued', 'rejected team_waiting_user'])
    expect(t).toMatchObject({ said: ['held'], told: [messageHoldText('agy', hold)] })
  })

  // The app's was once typed onto that draft, sent as one with it (#6217): from an app that marks its own puts, over a draft
  // none of them made, it waits for the box as a teammate's does, and goes once the person has sent theirs.
  it('waits for the person\'s draft, a teammate\'s and the app\'s alike; the app\'s goes once the box is empty', async () => {
    const { t, input, team, app, heard } = agy('working-draft-60x24', SHORT_ROW)
    // The turn at work began with an earlier ask: the box was known empty then.
    input.onTurnStarted('h1', 'an earlier ask')
    team(HEADED)
    await pass(LONG)
    expect(t.pane).toEqual([])
    expect(heard()).toEqual(['queued', 'rejected team_waiting_draft'])
    app('the app\'s', { client: 'identity-phone' })
    await pass(LONG)
    expect(t).toMatchObject({ pane: [], told: [] })
    t.screen = fixture(WORKING)
    await pass(10_000)
    expect(t).toMatchObject({ pane: ['the app\'s', 'Enter'], told: [] })
  })

  // Read as a pane with nothing open, it had the Enter pressed unseen: at a permission prompt that runs the command.
  it('its Enter waits while the pane cannot be read, and is not pressed on the permission that shows then', async () => {
    const { t, app } = agy(WORKING)
    t.onPaste = () => { t.screen = null }
    app('half a thought')
    await pass(10_000)
    expect(t).toMatchObject({ pane: ['half a thought'], told: [messageWaitsText('agy', 'screen_unreadable')] })
    t.screen = fixture('permission-110x32')
    await pass(10_000)
    expect(t.pane).toEqual(['half a thought'])
    t.screen = fixture('draft-42x18')
    await pass(1_000)
    expect(t.pane).toEqual(['half a thought', 'Enter'])
  })

  it('is not typed into a pane that cannot be read: the app is told why, a teammate\'s is asked for again', async () => {
    const { t, team, app, heard } = agy(WORKING)
    t.screen = null
    team(HEADED)
    app(SHORT)
    await pass(LONG)
    expect(t).toMatchObject({ pane: [], said: ['held'], told: [messageHoldText('agy', 'screen_unreadable')] })
    expect(heard()).toEqual(['queued', 'rejected team_waiting_unavailable'])
  })

  it('is not typed into the box an agy left as it ended', async () => {
    const { t, team, app, heard } = agy('ended-ctrl-c-90x26')
    t.running = false
    team(HEADED)
    app(SHORT)
    await pass(LONG)
    expect(t.pane).toEqual([])
    expect(heard()).toEqual(['queued', 'rejected runtime_gone_pre_paste'])
    expect(t).toMatchObject({ said: ['runtime_gone'], told: ['This agent process is no longer running.'] })
  })

  it.each(['question-after-paste-110x40', 'permission-after-paste-110x40'])('no key goes in once %s opens right after its Enter', async (screen) => {
    const { t, team, app, heard } = agy(WORKING, screen)
    team(HEADED)
    await pass(1_000)
    expect(t.pane).toEqual([HEADED, 'Enter'])
    app(SHORT)
    await pass(LONG)
    expect(t.pane).toEqual([HEADED, 'Enter'])
    expect(heard()).toEqual(FOLLOW_UP)
    expect(t.said).toEqual(['held'])
  })
})

describe('what became of a message to agy', () => {
  it('starts its own turn when none ran, and the next goes at once into that turn', async () => {
    const { t, input, team, app, heard } = agy('idle-after-turn-110x32', WORKING, SHORT_ROW, SENT_NOW)
    input.onTurnEnded('h1')
    team(HEADED)
    await pass(1)
    input.onTurnStarted('h1', HEADED)
    app(SHORT)
    await pass(LONG)
    expect(t.pane).toEqual([HEADED, 'Enter', SHORT, 'Enter', 'M-m'])
    expect(heard()).toEqual(['queued', 'delivered', 'started'])
    expect(t.told).toEqual([])
  })

  // The person's own status line hides whether agy is idle, so the pane is looked at for 0.3 s after the Enter. A real one begins
  // the turn 0.1 s after it, and a turn not seen left the message awaited for as long as it ran: no question in it could be answered.
  it.each(['app', 'team'] as const)('%s: a turn that begins while the pane is looked at for a key is its own, and nothing awaits it', async (from) => {
    const a = agy('idle-custom-statusline-90x20', WORKING)
    a.input.onTurnEnded('h1')
    a[from](SHORT)
    await pass(100)
    a.input.onTurnStarted('h1', SHORT)
    await pass(1_000)
    expect(from === 'team' ? a.heard() : a.t.said).toEqual(from === 'team' ? ['queued', 'delivered', 'started'] : ['started'])
    expect(a.input.acquireControl('h1', { forAnswer: true })).not.toBeNull()
    expect(a.t).toMatchObject({ pane: [SHORT, 'Enter'], told: [] })
  })

  it.each(['app', 'team'] as const)('%s: a Stop while the pane is looked at for a key ends the wait for its turn: its words are never sent behind it', async (from) => {
    // agy may put them back in its box.
    const a = agy(WORKING, WORKING, 'draft-42x18')
    a[from]('half a thought')
    await pass(50)
    a.input.cancel('h1')
    await pass(LONG)
    expect(a.t).toMatchObject({ pane: ['half a thought', 'Enter', 'Escape'], told: [] })
    expect(from === 'team' ? a.heard() : a.t.said).toEqual(from === 'team' ? ['queued', 'unknown cancelled_after_paste'] : ['cancelled'])
  })

  it('still in agy\'s box after its Enters, it was not taken: the person is told once, and the next message sends it first', async () => {
    const { t, input, app } = agy('idle-first-42x18', 'draft-42x18')
    input.onTurnEnded('h1')
    app('half a thought')
    await pass(LONG)
    expect(t).toMatchObject({ pane: ['half a thought', 'Enter', 'Enter', 'Enter'], said: ['not_submitted'],
      told: ['The agent did not accept the message. Please try again.'] })
    t.pane = []
    t.next = [WORKING, SHORT_ROW, SENT_NOW]
    app(SHORT)
    await pass(2_000)
    expect(t.pane).toEqual(['Enter', SHORT, 'Enter', 'M-m'])
    expect(t.told).toHaveLength(1)
  })

  it('one sent after a Stop is typed and read as any other, and so is the one behind it', async () => {
    const { t, input, team, app, heard } = agy(WORKING, 'idle-after-cancel-110x32', WORKING, SHORT_ROW, SENT_NOW)
    input.cancel('h1')
    await pass(1_000)
    team(HEADED)
    await pass(1)
    input.onTurnStarted('h1', HEADED)
    app(SHORT)
    await pass(1)
    expect(t.pane).toEqual(['Escape', HEADED, 'Enter', SHORT, 'Enter', 'M-m'])
    input.onTurnEnded('h1')
    await pass(LONG)
    expect(heard()).toEqual(['queued', 'delivered', 'started'])
    expect(t).toMatchObject({ said: ['taken'], told: [] })
    expect(t.pane).toHaveLength(6)
  })

  it('one being typed as the Stop comes is not sent, and the next waits until the box is empty again', async () => {
    const { t, input, app } = agy(WORKING, 'draft-42x18')
    t.onPaste = () => { t.onPaste = undefined; input.cancel('h1') }
    app('half a thought')
    await pass(1_000)
    expect(t).toMatchObject({ pane: ['half a thought', 'Escape'], said: ['cancelled'], told: [] })
    app(SHORT)
    await pass(10_000)
    expect(t.pane).toHaveLength(2)
    expect(t.told).toEqual([messageBehindText('agy')])
    t.next = [WORKING]
    t.screen = fixture('idle-after-cancel-110x32')
    await pass(2_000)
    expect(t.pane).toEqual(['half a thought', 'Escape', SHORT, 'Enter'])
    expect(t.told).toHaveLength(1)
  })
})
