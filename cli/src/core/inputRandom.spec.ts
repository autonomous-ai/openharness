/**
 * What becomes of messages when Harness stops (#6058), over orders of events nobody thought of: a person's, an older app's, the dial's
 * and teammates' messages, a first task and the engine's own commands meet Stops, dialogs, slow panes, moves and closed agents, then the
 * daemon's stop, all through the real input code and a pane that only this file fakes. Each order comes from its seed.
 * To sweep: a larger SEEDS and vitest's own `-t` for one engine.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MoveGate } from '../lib/hostMove/gate.js'
import type { RegisteredSession, WordsInBox } from '../lib/registry.js'
import { ANSWER_WITHIN_MS } from '../lib/sessionInput.js'
import { terminalActionNotStarted, terminalActionPossiblyExecuted, terminalEnterWithheld, TERMINAL_LEASE_REFUSED, type SubmitOptions, type TerminalActionResult } from '../lib/terminalTypes.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import { createInput, type InputDeps } from './input.js'

const SEEDS = 150

type Engine = 'claude' | 'codex' | 'agy' | 'commandcode' | 'openclaw' | 'terminal'
const ok: TerminalActionResult = { state: 'succeeded', dispatch: 'executed' }
const ENDS = ['refused', 'in_prompt', 'unknown', 'cancelled', 'sent']

/** The same numbers for the same seed, 0 to 1. */
function numbers(seed: number): () => number {
  let at = seed * 0x9E3779B1 | 0
  return () => {
    at = at + 0x6D2B79F5 | 0
    let x = Math.imul(at ^ at >>> 15, 1 | at)
    x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x
    return ((x ^ x >>> 14) >>> 0) / 4_294_967_296
  }
}

/** The real clock's, for an order whose own never comes to its end. */
const realTimeout = setTimeout, stopTimeout = clearTimeout

/** One order of events, from its seed: what broke in it, each event written to [trace]. [old]: the person's app gives its messages
 *  no id. */
async function order(engine: Engine, seed: number, trace: string[], old = false): Promise<{ wrong: string[]; errors: number }> {
  const next = numbers(seed), chance = (of: number) => next() < of, upTo = (ms: number) => Math.floor(next() * ms)
  const wrong: string[] = [], began = Date.now()
  const note = (event: string): void => { trace.push(`${Date.now() - began} ${event}`) }
  const later = (ms: number): Promise<void> => ms ? new Promise((done) => { setTimeout(done, ms) }) : Promise.resolve()
  let slow = 0, checks = 0, stopping = false, answered = false, errors = 0
  /** The pane: what its box holds, and what the engine was given of it. */
  const pane = { box: '', dialog: false, readable: true, lease: true, working: false, queue: [] as string[], took: [] as string[], pasted: [] as string[], processes: [] as number[] }
  let row: RegisteredSession | undefined = { agentId: 'a1', engine, sessionId: 's1', processIdentity: { pid: 1, startMarker: 'one' }, runtimes: [], active: true } as unknown as RegisteredSession
  const process = (): number | undefined => row?.processIdentity?.pid
  const touched = (what: string): void => { note(what); if (answered) wrong.push(`after the answer: ${what}`) }
  const turn = (text: string): void => {
    pane.working = true
    const its = process(), startsIn = upTo(400), lasts = startsIn + 1 + upTo(20_000)
    setTimeout(() => { if (row && pane.working && process() === its) { note(`turn ${text}`); begun = pane.took.length; inputs.input.setTurnOpen('a1', true); inputs.input.onTurnStarted('a1', text); inputs.deviceInput.onTurnStarted('a1', text) } }, startsIn)
    setTimeout(() => {
      if (!pane.working || process() !== its) return
      pane.working = false
      note('turn over')
      if (row) { inputs.input.setTurnOpen('a1', false); inputs.input.onTurnEnded('a1'); inputs.deviceInput.onTurnEnded('a1') }
      const waiting = pane.queue.splice(0).join('\n')
      if (waiting) turn(waiting)
    }, lasts)
  }
  const press = (): void => {
    const { box } = pane
    pane.box = ''
    if (!box) return
    pane.took.push(box)
    if (engine === 'terminal') return
    if (pane.working) pane.queue.push(box)
    else turn(box)
  }
  const submitTerminalAction = async (_id: string, text: string, options?: SubmitOptions): Promise<TerminalActionResult> => {
    const its = process()
    await later(slow)
    if (!pane.lease) return terminalActionNotStarted(TERMINAL_LEASE_REFUSED)
    // Asked once more after the pane is checked, as terminals/control.ts and its coordinator do.
    if (options?.allowed?.() === false) return terminalActionNotStarted('terminal control revoked')
    await later(checks)
    // A Terminal's row may name no process: closed, it is known by the row alone (terminals/control.ts `terminalShell`).
    if (!row || process() !== its) return terminalActionNotStarted(TERMINAL_LEASE_REFUSED)
    if (options?.allowed?.() === false) return terminalActionNotStarted('terminal control revoked')
    options?.at?.('pasting')
    touched(`paste ${text}`)
    pane.pasted.push(text)
    pane.box += text
    if (its) pane.processes.push(its)
    options?.at?.('pasted')
    await later(slow)
    const why = await options?.beforeEnter?.()
    if (why) return terminalEnterWithheld(why)
    if (options?.allowed?.() === false) return terminalEnterWithheld('terminal control revoked')
    options?.at?.('entering')
    if (process() !== its) return terminalActionPossiblyExecuted('its pane is another\'s')
    touched(`enter ${pane.box}`)
    press()
    // Its answer comes late: a stop before it knows only that the Enter went in.
    await later(checks)
    return ok
  }
  const gate = new MoveGate()
  const outcomes = new Map<string, string[]>(), ends = new Map<string, string[]>()
  const holds = (words: string, text: string): boolean => new RegExp(`${text}(?!\\d)`).test(words)
  const add = (to: Map<string, string[]>, id: string, what: string): void => {
    to.set(id, [...to.get(id) ?? [], what])
    note(`${id} told ${what}`)
    if (!stopping) return
    // A stop knows how far each got.
    const text = people.get(id) ?? `words of ${id}`, pressed = pane.took.some((words) => holds(words, text))
    if (what === (people.has(id) ? 'unknown' : 'dispatch_ambiguous') && !pressed && holds(pane.box, text)) wrong.push(`${text}: ${what}, its Enter never pressed`)
    if (what === 'in_prompt' && pressed) wrong.push(`${text}: in_prompt, its Enter pressed`)
  }
  const heard = new Set<string>()
  const task = { text: null as string | null, typed: false }
  const inputs = createInput({
    resolve: (id: string) => id === 'a1' || id === 's1' ? row : undefined, byAgent: () => row, agentIdFor: (id: string) => id,
    readScreen: async (_session: RegisteredSession, capture: string | null) => {
      if (capture === null) return null
      const { box, dialog, working, queue } = JSON.parse(capture) as typeof pane
      return { busy: working, waiting: engine === 'codex' && queue.length > 0, messageHold: dialog ? 'permission_open' : null, teamHold: dialog ? 'team_waiting_dialog' : box ? 'team_waiting_draft' : null,
        pane: { draft: box !== '', idle: !working && !box }, question: null, dialog: null, queued: null }
    },
    submission: { policy: inlineSubmission.policy, echo: async () => null, nextKey: async () => null,
      read: async (_session: RegisteredSession, capture: string, text: string) => {
        const { box, dialog } = JSON.parse(capture) as typeof pane
        const own = box !== '' && box === text
        return { draft: own, composer: !dialog, nativeDraft: own ? 'pending' : 'clear', box: dialog ? 'unreadable' : !box ? 'empty' : own ? 'own' : 'other', ...(own && !dialog && { exact: true }) }
      } },
    terminal: {
      validateTerminal: async () => { await later(slow); return row !== undefined },
      captureTerminal: async () => { await later(slow); return pane.readable ? JSON.stringify(pane) : null },
      captureSized: async () => { await later(slow); return pane.readable ? { text: JSON.stringify(pane) } : null },
      submitTerminalAction,
      keyTerminalAction: async (_id: string, key: string, allowed?: () => boolean) => {
        const its = process()
        await later(slow)
        if (!pane.lease || process() !== its || allowed?.() === false) return terminalActionNotStarted('lease')
        touched(`key ${key}`)
        if (key === 'Enter') press()
        // What Codex held behind its turn goes back in its box.
        else if (!pane.dialog) { pane.working = false; pane.box = engine === 'codex' ? pane.queue.splice(0).join('\n') : '' }
        await later(checks)
        return ok
      },
      pinTerminalControl: () => () => {},
      terminalShell: async () => !row ? 'unknown' : (text: string, options?: SubmitOptions) => submitTerminalAction('a1', text, options),
    },
    deliveries: { settled: ({ deliveryId, state, reason }: { deliveryId: string; state: string; reason?: string }) => { if (state !== 'queued' || reason === 'enter_withheld') add(ends, deliveryId, reason === 'restarting' || reason === 'dispatch_ambiguous' ? reason : state) }, canWrite: () => true },
    device: () => ({ delivery: ({ deliveryId, state }: { deliveryId: string; state: string }) => { if (state !== 'queued') heard.add(deliveryId) }, inputDispatched: () => {}, inputStatus: () => {}, agentGone: () => {} }),
    clients: { send: (frame: { type: string; payload: { messageId: string; state: string; message: string } }) => {
      if (frame.type === 'message_outcome' && frame.payload.state !== 'waiting') add(outcomes, frame.payload.messageId, frame.payload.state)
      else if (frame.type === 'error') {
        note(`error ${frame.payload.message}`)
        // A Stop's own words end no message, and may come after the answer.
        if (!/^Stop did not reach|didn't stop|process is no longer running/.test(frame.payload.message)) errors++
      }
    }, sendCommander: () => {} },
    openTurn: async () => [], emit: () => {}, moveGate: gate,
    firstTask: { untype: async (_id: string, text: string) => { await later(slow); note('task back on its row'); if (task.text !== text || !task.typed) return false; task.typed = false; return true },
      retype: async () => { task.typed = true; return task.text }, taken: async () => { task.text = null; return true } },
    markWordsInBox: (_id: string, mark: WordsInBox | null) => { if (mark && !pane.processes.includes(mark.process.pid)) wrong.push(`marked process ${mark.process.pid}, nothing typed there`); if (row) { if (mark) row.wordsInBox = mark; else delete row.wordsInBox } },
  } as unknown as InputDeps)

  const people = new Map<string, string>(), team: string[] = [], dial: string[] = []
  let sent = 0, closed = false, stops = 0, begun = 0
  /** What was in the box as a Stop settled: put back by it, it is the person's own draft, as with no restart. */
  let drafts = ''
  const person = (): void => {
    const text = chance(0.15) ? `/clear${++sent}` : `person${++sent}`
    const id = `00000000-0000-4000-8000-${String(sent).padStart(12, '0')}`
    note(`send ${text}`)
    people.set(id, text)
    inputs.messageRequest({ agentId: 'a1', content: text, engine, ...old ? {} : { messageId: id } })
  }
  const steps: Array<[number, () => void]> = engine === 'terminal' ? [[6, person]] : [
    [6, person],
    [2, () => { const id = `team:msg:${++sent}`; note(`send ${id}`); team.push(id); inputs.input.submit('a1', `words of ${id}`, id) }],
    [2, () => { const id = `dial:${++sent}`; note(`send ${id}`); dial.push(id); inputs.input.submit('a1', `words of ${id}`, id) }],
    [1, () => { const id = `lamp:${++sent}`; note(`send ${id}`); inputs.deviceInput.submit('a1', `words of ${id}`, id) }],
    [2, () => { note('Stop'); stops++; void inputs.input.cancel('a1').finally(() => { if (!stopping) drafts = pane.box }) }],
    [1, () => { note('command'); void inputs.input.typeCommand('a1', `/session ${++sent}`) }],
    ...engine !== 'openclaw' ? [] : [[3, () => {
      if (task.text !== null || !row || !inputs.input.expectFirstTask('a1')) return
      note('first task')
      Object.assign(task, { text: `task${++sent}`, typed: true })
      inputs.input.submitFirstTask('a1', task.text!)
    }] as [number, () => void]],
  ]
  steps.push(
    // A first task its pane refused is never typed again: the binding pass ends that launch (core/agents/bind.ts), which is not here.
    ...engine === 'openclaw' ? [] : [[2, () => { pane.dialog = !pane.dialog; note(`dialog ${pane.dialog}`) }],
      [1, () => { pane.lease = !pane.lease; note(`lease ${pane.lease}`) }]] as Array<[number, () => void]>,
    [1, () => { pane.readable = !pane.readable; note(`readable ${pane.readable}`) }],
    [3, () => { slow = chance(0.5) ? 0 : upTo(1_500); note(`slow ${slow}`) }],
    // Longer than a stop waits: a check of the pane, or a key's answer, that hangs.
    [2, () => { checks = chance(0.5) ? 0 : upTo(6_000); note(`checks ${checks}`) }],
    [1, () => { if (gate.holding('a1')) { note('moved'); void gate.release('a1') } else { note('moves'); gate.hold('a1') } }],
    [1, () => { if (closed) return; closed = true; const then = next(), unsaid = then >= 0.9; note(then < 0.5 ? 'closed' : then < 0.75 ? 'handed over again' : `a new process${unsaid ? ', unsaid' : ''}`)
      // Found by the discovery alone, its row changes in place and nobody forgets its input.
      if (!unsaid) { begun = pane.took.length; inputs.input.forget('a1'); inputs.deviceInput.forget('a1') }
      // Its pane goes too, and what its box held.
      if (then < 0.5) { row = undefined; pane.box = '' } else if (then >= 0.75) {
        // As the registry has it: a new row, or this one changed in place.
        const processIdentity = { ...row!.processIdentity!, pid: 2 }
        if (chance(0.5) && !unsaid) row = { ...row!, processIdentity }
        else row!.processIdentity = processIdentity
        delete row!.wordsInBox
        Object.assign(pane, { box: '', dialog: false, working: false, queue: [] }) } }],
  )
  const total = steps.reduce((sum, [weight]) => sum + weight, 0)
  for (let step = 4 + upTo(10); step > 0; step--) {
    let at = next() * total
    steps.find(([weight]) => (at -= weight) < 0)![1]()
    if (chance(0.6)) await vi.advanceTimersByTimeAsync(chance(0.5) ? upTo(300) : upTo(6_000))
  }
  // Closed, or in a new process, while its message is still being typed: the last thing before the stop, often enough.
  if (chance(0.2)) {
    Object.assign(pane, { dialog: false, readable: true, lease: true })
    slow = upTo(500)
    checks = upTo(6_000)
    note(`slow ${slow}, checks ${checks}`)
    person()
    await vi.advanceTimersByTimeAsync(upTo(8_000))
    steps.at(-1)![1]()
  }
  // Some go on first, all in its way gone and the box cleared: nothing holds the pane for good.
  if (seed % 8 === 0 && row && engine !== 'terminal') {
    // Half of them with a message on its way, in a new process that nobody said and whose screen is not read for a while.
    if (!closed && seed % 16 === 0) {
      Object.assign(pane, { dialog: false, readable: true, lease: true })
      // Its Enter in and not answered yet.
      slow = 0
      checks = 2_000
      inputs.deviceInput.submit('a1', 'the last but one', 'lamp:before')
      await vi.advanceTimersByTimeAsync(3_000)
      note('a new process, unsaid, its screen not read')
      closed = true
      row.processIdentity = { ...row.processIdentity!, pid: 2 }
      delete row.wordsInBox
      Object.assign(pane, { box: '', readable: false, working: false, queue: [] })
      await vi.advanceTimersByTimeAsync(30_000)
    }
    // The old process's turn is over with it. Not said to the Device's route, which waits for no turn.
    if (!pane.working) { inputs.input.setTurnOpen('a1', false); inputs.input.onTurnEnded('a1') }
    Object.assign(pane, { dialog: false, readable: true, lease: true })
    if (gate.holding('a1')) void gate.release('a1')
    slow = checks = 0
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    pane.box = ''
    note('the last')
    inputs.deviceInput.submit('a1', 'the last', 'lamp:last')
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    if (!pane.pasted.includes('the last') && !heard.has('lamp:last')) wrong.push('the pane is held: the last is neither typed nor answered')
  }
  note('HARNESS STOPS')
  stopping = true
  // Known limit: a turn that begins, or its agent forgotten, lets go of what was typed before it, so those a Stop's key puts back after it are not marked.
  const letGo = pane.took.slice(0, begun)
  void inputs.answerWaiting().then(() => { answered = true
    note('answered')
    // The next daemon knows of the box by the row alone.
    const inBox = [...people].some(([id, text]) => ['in_prompt', 'unknown', 'cancelled', 'sent'].includes(outcomes.get(id)?.at(-1) ?? '') && holds(pane.box, text)
      && !pane.took.some((words) => holds(words, text) && (holds(drafts, text) || letGo.includes(words))))
    if (inBox && row && !row.wordsInBox && inlineSubmission.policy(engine)) wrong.push('words in the box, and its row says nothing of them')
  })
  if (chance(0.3)) { await vi.advanceTimersByTimeAsync(upTo(ANSWER_WITHIN_MS)); if (chance(0.5) && !closed) steps.at(-1)![1](); else person() }
  await vi.advanceTimersByTimeAsync(ANSWER_WITHIN_MS)
  if (!answered) wrong.push('the stop is not over in time')
  const said = structuredClone([[...outcomes], [...ends], errors])
  // What it still waited for comes, and more.
  Object.assign(pane, { dialog: false, readable: true, lease: true })
  if (gate.holding('a1')) void gate.release('a1')
  await vi.advanceTimersByTimeAsync(60_000)
  if (JSON.stringify([[...outcomes], [...ends], errors]) !== JSON.stringify(said)) wrong.push('told more after the answer')

  const times = (text: string): number => pane.pasted.filter((pasted) => pasted.trim() === text).length
  if (!old) for (const [id, text] of people) {
    const told = outcomes.get(id) ?? []
    if (told.length !== 1 || !ENDS.includes(told[0]!)) wrong.push(`${text}: told ${JSON.stringify(told)}`)
    if (told[0] === 'refused' && times(text)) wrong.push(`${text}: refused, and typed`)
    if ((told[0] === 'sent' || told[0] === 'in_prompt') && !times(text)) wrong.push(`${text}: ${told[0]}, never typed`)
    if (told[0] === 'unknown' && !times(text)) wrong.push(`${text}: unknown, never typed`)
    if (times(text) > 1) wrong.push(`${text}: typed ${times(text)} times`)
  }
  for (const id of [...team, ...dial]) {
    const told = (ends.get(id) ?? []).filter((state) => state !== 'delivered' && state !== 'queued'), typed = times(`words of ${id}`)
    if (typed > 1) wrong.push(`${id}: typed ${typed} times`)
    // A person's Stop can tell of the dial's words still waiting for their pane, on an engine whose box is not read, and they go on.
    if ((id.startsWith('team:') ? told : told.filter((state) => state === 'restarting' || state === 'dispatch_ambiguous')).length > 1) wrong.push(`${id}: told ${JSON.stringify(told)}`)
    if (told.includes('dispatch_ambiguous') && !typed) wrong.push(`${id}: in doubt, never typed`)
    if (told.includes('restarting') && typed) wrong.push(`${id}: refused, and typed`)
    if (id.startsWith('dial:') ? !told.length : typed && !ends.get(id)) wrong.push(`${id}: told nothing`)
  }
  if (task.text && !closed && !stops && task.typed !== times(task.text) > 0) wrong.push(`first task: typed ${times(task.text)} times, its row says ${task.typed ? 'typed' : 'waiting'}`)
  inputs.input.forget('a1')
  inputs.deviceInput.forget('a1')
  return { wrong, errors }
}

/** [order], ended with its seed and its events if it hangs: vitest's own timeout names neither. */
async function bounded(engine: Engine, seed: number, trace: string[], old = false): Promise<{ wrong: string[]; errors: number }> {
  let timer!: NodeJS.Timeout
  const hangs = new Promise<{ wrong: string[]; errors: number }>((done) => { timer = realTimeout(done, 5_000, { wrong: ['it hangs'], errors: 0 }) })
  try { return await Promise.race([order(engine, seed, trace, old), hangs]) } finally { stopTimeout(timer) }
}

describe('messages in any order, then Harness stops', () => {
  beforeEach(() => { vi.useFakeTimers(); for (const to of ['log', 'warn', 'error'] as const) vi.spyOn(console, to).mockImplementation(() => {}) })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it.each<Engine>(['claude', 'codex', 'agy', 'commandcode', 'openclaw', 'terminal'])('%s', async (engine) => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const trace: string[] = [], again: string[] = []
      const { wrong, errors } = await bounded(engine, seed, trace)
      vi.clearAllTimers()
      // The same order, from an app that gives no ids: it hears of each message in an error alone, as often.
      const older = await bounded(engine, seed, again, true)
      vi.clearAllTimers()
      if (older.errors !== errors) wrong.push(`an older app: told ${older.errors} times, not ${errors}`)
      if (wrong.length + older.wrong.length) throw new Error([`seed ${seed}`, ...wrong, ...older.wrong.map((what) => `an older app: ${what}`), '', ...wrong.length ? trace : again].join('\n'))
    }
  }, 30_000)
})
