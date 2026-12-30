import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createInput } from '../core/input.js'
import { hookContracts } from '../engines/hooks.js'
import { submissionPolicy } from '../engines/submissionPolicies.js'
import { PROCESS_ENGINES } from '../engines/types.js'
import type { RegisteredSession } from '../lib/registry.js'
import { TERMINAL_LEASE_REFUSED, terminalActionNotStarted, terminalEnterWithheld, type SubmitOptions, type TerminalActionResult } from '../lib/terminalTypes.js'
import { readInlineScreen } from '../testing/inlineScreen.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import { PaneInbox } from './inbox.js'
import { ATTEMPT_MS, deliveryKey, FINISHED_KEEP_MS, HOLD_LOG_MS, HOOKLESS_MS, Mailbox, MAX_BACKOFF_MS, PARK_MS, PARKED_MAX_MS, PUMP_MS, TURN_FRESH_MS, type MailboxAgent, type MailboxDeps } from './mailbox.js'
import { deliveryLine, LIMITS, NOTICE_TEXT, paneNotice, typedHash, type DeliveryStatus, type Message, type Why } from './model.js'
import { REPLIED_TAB } from './replyLocal.js'
import { MessageStore, type LocalDelivery } from './store.js'
import { LEFT_UNREADABLE } from '../lib/sessionInput.js'

/** The mailbox's words for news, for a working agent no tool call took it from, and for a message typed but not sent. */
const FYI_REASON = deliveryLine('NEWS_WAITS')
const HOOKLESS_REASON = deliveryLine('NO_TOOL_CALL')
const WITHHELD = deliveryLine('ENTER_WITHHELD')

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'mailbox-')) })
afterEach(() => { vi.useRealTimers(); rmSync(root, { recursive: true, force: true }) })

const message = (id = 'm0000001'): Message => ({
  id, tabId: 'app', text: 'review 3f2a9c1', at: 1,
  from: { machineId: 'm1', agentId: 'lead', name: 'lead', engine: 'codex', machine: 'studio' },
  to: [{ machineId: 'm1', agentId: 'api', name: 'api' }],
})

function setup(over: Partial<MailboxDeps> = {}) {
  let clock = 1_000
  const store = new MessageStore(join(root, 'state'))
  const inbox = new PaneInbox(join(root, 'agent-messages'))
  let agent: MailboxAgent | null = { pane: '%3', session: 's1', available: true, engine: 'claude' }
  const delivered: Array<[string, string, string]> = []
  const statuses: DeliveryStatus[] = []
  let refused: Why | null = null
  let held: Why | null = null
  let ready = true
  const writable = vi.fn()
  const deps: MailboxDeps = {
    store, inbox, now: () => clock,
    agent: () => agent,
    deliver: (agentId, text, id) => { delivered.push([agentId, text, id]) },
    refused: () => refused,
    held: () => held,
    ready: () => ready,
    text: (_d, m) => `[${m.id}] ${m.text}`,
    changed: (status) => { statuses.push(status) },
    writable,
    ...over,
  }
  const mailbox = new Mailbox(deps)
  const accept = (m = message()) => { store.record(m); return mailbox.accept(m, 'api') }
  const event = (deliveryId: string, state: 'queued' | 'delivered' | 'started' | 'rejected' | 'unknown', reason?: string) =>
    mailbox.observe({ deliveryId, sessionId: 'api', state, ...(reason ? { reason } : {}) })
  return {
    store, inbox, mailbox, delivered, statuses, accept, event, writable,
    tick: (ms: number) => { clock += ms },
    now: () => clock,
    setAgent: (next: MailboxAgent | null) => { agent = next },
    /** The tabs refuse it for good, or hold it, for [why]: words alone, or words and their code. */
    refuse: (why: string | Why | null) => { refused = typeof why === 'string' ? { reason: why } : why },
    hold: (why: string | Why | null) => { held = typeof why === 'string' ? { reason: why } : why },
    setReady: (next: boolean) => { ready = next },
    claim: (pane: string, key: string) => {
      // As the hook does: the rename into claimed/, which it makes.
      mkdirSync(join(root, 'agent-messages', 'claimed'), { recursive: true })
      renameSync(join(root, 'agent-messages', 'inbox', pane.slice(1), `${key}.json`), join(root, 'agent-messages', 'claimed', `${pane.slice(1)}-${key}.json`))
    },
  }
}

describe('Agent Messages\' mailbox', () => {
  // The core sends a teammate's words by itself after a Stop, never the person's (lib/sessionInput.ts `teamUnread`).
  it('types a program\'s reply for the person under an id that says whose words they are', () => {
    const t = setup()
    const delivery = t.accept({ ...message(), tabId: REPLIED_TAB })
    expect(t.delivered.map(([, , id]) => id)).toEqual([`team:reply:${delivery.key}:1`])
    expect(t.mailbox.canWrite(`team:reply:${delivery.key}:1`)).toBe(true)
  })

  it('types a message at once into an idle agent, taken back from the hook while it is typed', () => {
    const t = setup()
    const delivery = t.accept()
    expect(delivery.key).toBe(deliveryKey('m0000001', 'api'))
    const id = `team:msg:${delivery.key}:1`
    expect(t.delivered).toEqual([['api', '[m0000001] review 3f2a9c1', id]])
    expect(delivery).toMatchObject({ pane: '%3', session: 's1' })
    expect(t.inbox.waiting('%3', delivery.key)).toBe(false)
    expect(t.mailbox.canWrite(id)).toBe(true)
    expect(t.mailbox.canWrite('team:msg:other')).toBe(false)
    t.event(id, 'queued')
    expect(delivery.attempt!.queuedAt).toBe(t.now())
    t.event(id, 'started')
    expect(delivery).toMatchObject({ state: 'delivered', via: 'prompt' })
    expect(t.statuses.at(-1)).toMatchObject({ messageId: 'm0000001', agentId: 'api', state: 'delivered', via: 'prompt' })
    expect(t.mailbox.canWrite(id)).toBe(false)
    expect(t.inbox.reclaimed()).toEqual([])
    // Accepted again (a retried handover): the same delivery.
    expect(t.mailbox.accept(message(), 'api')).toBe(delivery)
    // A stranger's delivery, or one of a finished delivery, changes nothing.
    t.event('team:other', 'started')
    t.event(id, 'rejected', 'team_waiting_idle')
    expect(delivery.state).toBe('delivered')
  })

  // #6168: what was typed is the computer's word that a row in the agent's chat is the message: its hash is kept on the
  // message's entry for that agent, here only, never on a status, which goes back to its sender.
  it('keeps the hash of what it typed on the entry, for that agent, and none for what the hook took', () => {
    const t = setup()
    const typed = t.accept()
    t.event(typed.attempt!.id, 'started')
    expect(t.store.entry('m0000001')!.typed).toEqual({ api: typedHash('[m0000001] review 3f2a9c1') })
    expect(t.statuses.at(-1)).not.toHaveProperty('typed')
    const hooked = t.accept({ ...message(), id: 'm0000002' })
    t.event(hooked.attempt!.id, 'rejected', 'team_waiting_idle')
    t.claim('%3', hooked.key)
    t.mailbox.pump()
    expect(hooked).toMatchObject({ state: 'delivered', via: 'hook' })
    expect(t.store.entry('m0000002')!.typed).toBeUndefined()
  })

  it('gives a message back to the hook while the agent works, and the hook delivers it at its next tool call', () => {
    const t = setup()
    const delivery = t.accept()
    t.event(delivery.attempt!.id, 'rejected', 'team_waiting_idle')
    expect(t.inbox.waiting('%3', delivery.key)).toBe(true)
    expect(t.statuses.at(-1)).toMatchObject({ state: 'queued', reason: 'working: arrives at its next tool call' })
    t.mailbox.pump()
    expect(t.delivered).toHaveLength(1)
    t.claim('%3', delivery.key)
    t.mailbox.pump()
    expect(delivery).toMatchObject({ state: 'delivered', via: 'hook' })
    expect(t.delivered).toHaveLength(1)
  })

  it('stops promising the next tool call once a working agent has taken nothing for a long while', () => {
    // A Codex lead running since before Agent Messages never ran the hook: every message to it read "arrives at its
    // next tool call" for an hour while it read them with `harness send` (2026-10-12).
    const t = setup()
    const delivery = t.accept()
    t.event(delivery.attempt!.id, 'rejected', 'team_waiting_idle')
    expect(t.statuses.at(-1)).toMatchObject({ reason: 'working: arrives at its next tool call' })
    t.tick(HOOKLESS_MS - 1)
    t.mailbox.pump()
    expect(t.statuses.at(-1)).toMatchObject({ reason: 'working: arrives at its next tool call' })
    t.tick(1)
    t.mailbox.pump()
    expect(t.statuses.at(-1)).toMatchObject({ state: 'queued', reason: HOOKLESS_REASON })
    // And a later refusal while it works says the same, never the promise again.
    t.event(delivery.attempt!.id, 'rejected', 'team_waiting_idle')
    expect(delivery.reason).toBe(HOOKLESS_REASON)
  })

  it('delivers what the agent read itself, withdrawing the hook\'s copy, but never under a typed attempt in flight', () => {
    const t = setup()
    const parked = t.accept()
    t.event(parked.attempt!.id, 'rejected', 'team_waiting_idle')
    const typing = t.accept(message('m0000002'))
    expect(typing.attempt).toBeDefined()
    expect(t.mailbox.read('api', ['m0000001', 'm0000002', 'm0000009'])).toEqual(['m0000001'])
    expect(parked).toMatchObject({ state: 'delivered', via: 'read' })
    expect(t.inbox.waiting('%3', parked.key)).toBe(false)
    expect(t.statuses.at(-1)).toMatchObject({ messageId: 'm0000001', state: 'delivered', via: 'read' })
    expect(typing.state).toBe('queued')
    // Read once: a second look marks nothing, and another agent's messages are never its.
    expect(t.mailbox.read('api', ['m0000001'])).toEqual([])
    expect(t.mailbox.read('web', ['m0000002'])).toEqual([])
    t.mailbox.pump()
    expect(t.delivered.filter(([, , id]) => id.includes(parked.key))).toHaveLength(1)
  })

  it('leaves the person a line in the pane for each message the hook gives the model', () => {
    // A tab's agents traded messages at their tool calls while their panes showed nothing (owner, 2026-10-12).
    const t = setup()
    const delivery = t.accept({ ...message(), fyi: true })
    const item = JSON.parse(readFileSync(join(root, 'agent-messages', 'inbox', '3', `${delivery.key}.json`), 'utf8'))
    expect(item.notice).toBe('← lead · FYI: review 3f2a9c1')
    expect(item.text).toContain('review 3f2a9c1')
    // Its first line that says something, on one line, cut short.
    expect(paneNotice({ ...message(), text: '\n  \nQuiet window   starts now\nuntil 06:16Z' })).toBe('← lead: Quiet window starts now')
    const long = paneNotice({ ...message(), text: 'x'.repeat(500) })
    expect(long).toBe(`← lead: ${'x'.repeat(NOTICE_TEXT - 1)}…`)
    expect(paneNotice({ ...message(), text: 'short' })).toBe('← lead: short')
    // The text may be another account's: no control or format character reaches the person's pane (review of B2).
    expect(paneNotice({ ...message(), text: '\u0007\u001b[2J\u001b]0;pwn\u0007a\tb\u202ec' })).toBe('← lead: [2J]0;pwna bc')
    expect(paneNotice({ ...message(), text: '' })).toBe('← lead: ')
  })

  it('never types news into an idle agent: it waits for its next tool call, or for the agent to read it', () => {
    // Six quiet-window notices in 45 minutes each woke an idle teammate for a turn that said only "noted" (2026-10-12).
    const t = setup()
    const news = t.accept({ ...message(), fyi: true })
    t.tick(PUMP_MS * 10)
    t.mailbox.pump()
    expect(t.delivered).toEqual([])
    expect(news).toMatchObject({ state: 'queued', reason: FYI_REASON })
    expect(t.inbox.waiting('%3', news.key)).toBe(true)
    t.claim('%3', news.key)
    t.mailbox.pump()
    expect(news).toMatchObject({ state: 'delivered', via: 'hook' })
    const read = t.accept({ ...message('m0000002'), fyi: true })
    expect(t.mailbox.read('api', ['m0000002'])).toEqual(['m0000002'])
    expect(read).toMatchObject({ state: 'delivered', via: 'read' })
    expect(t.delivered).toEqual([])
  })

  it('waits longer between typed attempts at an agent that keeps refusing, up to a limit, and says why', () => {
    const t = setup()
    const delivery = t.accept()
    const waits: number[] = []
    const reasons = ['team_waiting_draft', 'team_waiting_user', 'queue_full', 'permission_open', 'team_waiting_draft', 'team_waiting_draft', 'team_waiting_draft']
    for (const reason of reasons) {
      t.event(delivery.attempt!.id, 'rejected', reason)
      waits.push(delivery.nextTryAt - t.now())
      t.tick(delivery.nextTryAt - t.now())
      t.mailbox.pump()
    }
    expect(waits).toEqual([4_000, 8_000, 16_000, 30_000, 30_000, 30_000, 30_000])
    expect(t.statuses.map((s) => s.reason)).toEqual(expect.arrayContaining(['someone is typing in its pane', 'a dialog is open in its pane', 'queue_full', 'permission_open']))
    expect(MAX_BACKOFF_MS).toBe(30_000)
  })

  it('leaves one typed and waiting for its Enter to the core, however long, never giving it to the hook as well (#5716)', () => {
    const t = setup()
    const held = t.accept()
    t.event(held.attempt!.id, 'queued')
    t.event(held.attempt!.id, 'queued', 'enter_withheld')
    expect(t.statuses.at(-1)).toMatchObject({ state: 'queued', reason: WITHHELD })
    for (const ms of [PARK_MS, ATTEMPT_MS, PARKED_MAX_MS]) { t.tick(ms); t.mailbox.pump() }
    expect(t.inbox.waiting('%3', held.key)).toBe(false)
    expect(held).toMatchObject({ state: 'queued', attempt: { typed: true } })
    t.event(held.attempt!.id, 'delivered')
    expect(held.state).toBe('delivered')
    // A core that stopped meanwhile left it in the box: failed, as the hook giving it too would have it read twice.
    const left = t.accept(message('m0000002'))
    t.event(left.attempt!.id, 'queued', 'enter_withheld')
    t.mailbox.takeBackAttempts()
    expect(left).toMatchObject({ state: 'failed', reason: WITHHELD })
    expect(t.inbox.waiting('%3', left.key)).toBe(false)
  })

  // Its Enter went in and its engine has yet to say it took it (lib/sessionInput.ts `onWord`): parked in those seconds, or
  // taken back as its core or this service stopped, the hook gave it too, and the agent read it twice (#6398).
  it('never gives one whose Enter went in to the hook as well, however late its engine says it took it', () => {
    const t = setup()
    const slow = t.accept()
    t.event(slow.attempt!.id, 'queued')
    t.tick(PARK_MS - 1)
    t.event(slow.attempt!.id, 'queued', 'entered')
    t.tick(3_000)
    t.mailbox.pump()
    expect(t.inbox.waiting('%3', slow.key)).toBe(false)
    t.event(slow.attempt!.id, 'delivered')
    expect(slow.state).toBe('delivered')
    // Parked as it was being typed: the hook's copy goes.
    const parked = t.accept(message('m0000002'))
    t.event(parked.attempt!.id, 'queued')
    t.tick(PARK_MS)
    t.mailbox.pump()
    expect(t.inbox.waiting('%3', parked.key)).toBe(true)
    t.event(parked.attempt!.id, 'queued', 'entered')
    expect(t.inbox.waiting('%3', parked.key)).toBe(false)
    // Its tab's messages turned off, which takes a parked one back: this one is with its engine.
    t.refuse({ reason: deliveryLine('OFF_ENDED'), code: 'OFF_ENDED' })
    t.mailbox.refuseAll()
    t.mailbox.pump()
    expect(parked).toMatchObject({ state: 'queued', attempt: { entered: true } })
    t.mailbox.takeBackAttempts()
    expect(parked).toMatchObject({ state: 'delivered', reason: 'unconfirmed: inspect its pane' })
    expect(t.inbox.waiting('%3', parked.key)).toBe(false)
  })

  it('ends a delivery a refusal may have typed, never giving it to the hook as well', () => {
    const t = setup()
    const withheld = t.accept()
    t.event(withheld.attempt!.id, 'rejected', 'enter_withheld')
    // Left in its input box unsent: failed, never delivered, and the person is told how to send it.
    expect(withheld).toMatchObject({ state: 'failed', reason: WITHHELD })
    expect(t.statuses.at(-1)).toMatchObject({ state: 'failed', reason: WITHHELD })
    expect(t.inbox.waiting('%3', withheld.key)).toBe(false)
    for (const [id, state, reason] of [['m0000002', 'rejected', 'paste_failed'], ['m0000003', 'rejected', undefined], ['m0000004', 'unknown', undefined]] as const) {
      const delivery = t.accept(message(id))
      t.event(delivery.attempt!.id, state, reason)
      expect(delivery).toMatchObject({ state: 'delivered', reason: 'unconfirmed: inspect its pane' })
      expect(t.inbox.waiting('%3', delivery.key)).toBe(false)
    }
  })

  // The gate's own refusals (lib/hostMove/gate.ts `HoldRefusal`), said before a byte is written: the agent was changing
  // host, or restarting, and takes no input now.
  it.each(['held', 'stopped'])('waits for the agent when the gate refused its typed attempt (%s), and is delivered once', (reason) => {
    const t = setup()
    const delivery = t.accept()
    const first = delivery.attempt!.id
    t.event(first, 'rejected', reason)
    expect(delivery).toMatchObject({ state: 'queued', tries: 1 })
    expect(t.inbox.waiting('%3', delivery.key)).toBe(true)
    // While it runs no engine nothing is typed. It comes back in another pane, with the same conversation.
    t.setAgent({ pane: '%3', session: 's1', available: false, engine: 'claude' })
    t.tick(MAX_BACKOFF_MS)
    t.mailbox.pump()
    expect(t.delivered).toHaveLength(1)
    t.setAgent({ pane: '%4', session: 's1', available: true, engine: 'claude' })
    t.mailbox.pump()
    expect(t.delivered).toHaveLength(2)
    const second = delivery.attempt!.id
    expect(second).not.toBe(first)
    t.event(second, 'delivered')
    expect(delivery).toMatchObject({ state: 'delivered', via: 'prompt', reason: undefined })
    t.tick(MAX_BACKOFF_MS)
    t.mailbox.pump()
    expect(t.delivered).toHaveLength(2)
    expect(t.inbox.waiting('%4', delivery.key)).toBe(false)
  })

  it('a message the gate refused once still ends when its next attempt may have been typed', () => {
    const t = setup()
    const delivery = t.accept()
    t.event(delivery.attempt!.id, 'rejected', 'stopped')
    t.tick(MAX_BACKOFF_MS)
    t.mailbox.pump()
    t.event(delivery.attempt!.id, 'rejected', 'paste_failed')
    expect(delivery).toMatchObject({ state: 'delivered', reason: deliveryLine('PANE_UNCONFIRMED') })
    t.tick(MAX_BACKOFF_MS)
    t.mailbox.pump()
    expect(t.delivered).toHaveLength(2)
    expect(t.inbox.waiting('%3', delivery.key)).toBe(false)
  })

  it('puts each reason\'s code beside its words, which another computer words it by; a core\'s bare token has none (#5463)', () => {
    const t = setup()
    /** The last status it wrote: its state, words and code. */
    const last = () => { const { state, reason, code } = t.statuses.at(-1)!; return { state, reason, code } }
    const said = (state: DeliveryStatus['state'], code: Parameters<typeof deliveryLine>[0]) => ({ state, reason: deliveryLine(code), code })
    const waiting = t.accept()
    // Working last: its words turn into NO_TOOL_CALL's once it has taken nothing for HOOKLESS_MS.
    const refusals = { team_waiting_draft: 'PANE_DRAFT', team_waiting_user: 'PANE_DIALOG', team_waiting_unavailable: 'PANE_UNAVAILABLE',
      team_waiting_control: 'PANE_WRITE_WAITING', [TERMINAL_LEASE_REFUSED]: 'PANE_LEASE',
      // Claude Code's own wait for a limit's reset (#5661): no turn runs, so not working; the message waits for its next run.
      team_waiting_limit: 'PANE_NOT_READY', team_waiting_idle: 'AGENT_WORKING' } as const
    for (const [refusal, code] of Object.entries(refusals)) {
      t.tick(waiting.nextTryAt - t.now())
      t.mailbox.pump()
      t.event(waiting.attempt!.id, 'rejected', refusal)
      expect(last(), refusal).toEqual(said('queued', code))
    }
    t.event(t.accept(message('m0000002')).attempt!.id, 'rejected', 'queue_full')
    expect(last()).toEqual({ state: 'queued', reason: 'queue_full', code: undefined })
    t.event(t.accept(message('m0000007')).attempt!.id, 'rejected', LEFT_UNREADABLE)
    expect(last()).toEqual({ state: 'queued', reason: LEFT_UNREADABLE, code: undefined })
    t.tick(HOOKLESS_MS)
    t.mailbox.pump()
    expect(t.statuses.filter((s) => s.messageId === 'm0000001').at(-1)).toMatchObject(said('queued', 'NO_TOOL_CALL'))
    t.accept({ ...message('m0000003'), fyi: true })
    expect(last()).toEqual(said('queued', 'NEWS_WAITS'))
    t.event(t.accept(message('m0000004')).attempt!.id, 'rejected', 'enter_withheld')
    expect(last()).toEqual(said('failed', 'ENTER_WITHHELD'))
    t.event(t.accept(message('m0000005')).attempt!.id, 'unknown')
    expect(last()).toEqual(said('delivered', 'PANE_UNCONFIRMED'))
    t.setAgent(null)
    t.accept(message('m0000006'))
    expect(last()).toEqual(said('queued', 'STOPPED'))
    // The tabs' hold and refusal: their words and code as the service gave them.
    t.hold({ reason: deliveryLine('OFF_HELD'), code: 'OFF_HELD' })
    t.mailbox.refuseAll()
    expect(last()).toEqual(said('queued', 'OFF_HELD'))
    t.hold(null)
    t.refuse({ reason: deliveryLine('OFF_ENDED'), code: 'OFF_ENDED' })
    t.mailbox.refuseAll()
    expect(last()).toEqual(said('failed', 'OFF_ENDED'))
  })

  // #5112: the store saves once for the changes made together, a microtask on; what the core or the hook is given must be
  // saved before it, or a stop between them restarts with an attempt id the core may still hold.
  it('saves an attempt before it hands it to the core, and a parked or lost one before it says the inbox is writable', () => {
    const key = deliveryKey('m0000001', 'api')
    const onDisk = () => new MessageStore(join(root, 'state')).state.local.find((d) => d.key === key)?.attempt
    const seen: unknown[] = []
    const t = setup({ deliver: (_agentId, _text, id) => { seen.push(['deliver', id, onDisk()?.id]) }, writable: () => { seen.push(['writable', onDisk()]) } })
    const delivery = t.accept()
    const first = delivery.attempt!.id
    t.event(first, 'queued')
    t.tick(PARK_MS)
    t.mailbox.pump()
    t.tick(PARKED_MAX_MS + 1)
    t.mailbox.pump()
    expect(seen).toEqual([['deliver', first, first], ['writable', expect.objectContaining({ id: first, parked: true })], ['writable', undefined]])
  })

  it('takes back an attempt the core never acknowledged, and gives it to the hook', () => {
    const t = setup()
    const delivery = t.accept()
    t.tick(ATTEMPT_MS)
    t.mailbox.pump()
    expect(delivery.attempt).toBeDefined()
    t.tick(1)
    t.mailbox.pump()
    expect(delivery.attempt).toBeUndefined()
    expect(delivery.state).toBe('queued')
    expect(t.inbox.waiting('%3', delivery.key)).toBe(true)
    expect(t.writable).toHaveBeenCalled()
  })

  it('parks an attempt the core holds behind a running turn, gives it to the hook, and types it once the turn ends', () => {
    const t = setup()
    const delivery = t.accept()
    const first = delivery.attempt!.id
    t.event(first, 'queued')
    t.tick(PARK_MS - 1)
    t.mailbox.pump()
    expect(t.mailbox.canWrite(first)).toBe(true)
    t.tick(1)
    t.mailbox.pump()
    expect(delivery.attempt).toMatchObject({ parked: true, parkedAt: t.now() })
    expect(t.mailbox.canWrite(first)).toBe(false)
    expect(t.writable).toHaveBeenCalledOnce()
    expect(t.inbox.waiting('%3', delivery.key)).toBe(true)
    expect(t.statuses.at(-1)).toMatchObject({ reason: 'working: arrives at its next tool call' })
    t.tick(PARKED_MAX_MS - 1)
    t.mailbox.pump()
    expect(delivery.attempt?.parked).toBe(true)
    // The turn ended with no tool call: the core asks, is refused, and the next attempt types it at once.
    t.event(first, 'rejected', 'team_waiting_control')
    expect(delivery.attempt).toBeUndefined()
    expect(t.inbox.waiting('%3', delivery.key)).toBe(true)
    t.mailbox.pump()
    expect(t.delivered.map(([, , id]) => id)).toEqual([first, `team:msg:${delivery.key}:2`])
  })

  it('forgets an attempt parked too long, and the core is refused if it still asks', () => {
    const t = setup()
    const delivery = t.accept()
    const first = delivery.attempt!.id
    t.event(first, 'queued')
    t.tick(PARK_MS)
    t.mailbox.pump()
    t.tick(PARKED_MAX_MS + 1)
    t.mailbox.pump()
    expect(delivery.attempt).toBeUndefined()
    expect(t.mailbox.canWrite(first)).toBe(false)
    expect(t.inbox.waiting('%3', delivery.key)).toBe(true)
  })

  it('takes a parked attempt the hook took as delivered through it, and one the core wrote anyway as typed, withdrawing the other copy', () => {
    const t = setup()
    const hooked = t.accept()
    t.event(hooked.attempt!.id, 'queued')
    t.tick(PARK_MS)
    t.mailbox.pump()
    t.claim('%3', hooked.key)
    t.mailbox.pump()
    expect(hooked).toMatchObject({ state: 'delivered', via: 'hook' })
    const written = t.accept(message('m0000002'))
    t.event(written.attempt!.id, 'queued')
    t.tick(PARK_MS)
    t.mailbox.pump()
    expect(t.inbox.waiting('%3', written.key)).toBe(true)
    t.event(written.attempt!.id, 'delivered')
    expect(written).toMatchObject({ state: 'delivered', via: 'prompt' })
    expect(t.inbox.waiting('%3', written.key)).toBe(false)
  })

  it('holds a delivery its tab does not carry for now: out of the hook\'s reach, given to no one, put back after', () => {
    // A tab turned off by a slip of the mouse failed the message waiting in it (2026-10-12).
    const t = setup()
    const waiting = t.accept({ ...message(), fyi: true })
    expect(t.inbox.waiting('%3', waiting.key)).toBe(true)
    t.hold('off for now')
    t.mailbox.refuseAll()
    expect(waiting).toMatchObject({ state: 'queued', reason: 'off for now' })
    expect(t.inbox.waiting('%3', waiting.key)).toBe(false)
    t.mailbox.pump()
    expect(t.inbox.waiting('%3', waiting.key)).toBe(false)
    t.hold(null)
    t.mailbox.pump()
    expect(t.inbox.waiting('%3', waiting.key)).toBe(true)
    expect(waiting.reason).toBe(FYI_REASON)
    // A parked attempt is back with the hook: held, it leaves the hook's reach too, and is typed again after.
    const typed = t.accept(message('m0000002'))
    t.event(typed.attempt!.id, 'queued')
    t.tick(PARK_MS)
    t.mailbox.pump()
    expect(typed.attempt?.parked).toBe(true)
    expect(t.inbox.waiting('%3', typed.key)).toBe(true)
    t.hold('off for now')
    t.mailbox.pump()
    expect(typed).toMatchObject({ state: 'queued', reason: 'off for now', attempt: undefined })
    expect(t.inbox.waiting('%3', typed.key)).toBe(false)
    t.hold(null)
    t.mailbox.pump()
    expect(t.delivered.filter(([, , id]) => id.includes(typed.key))).toHaveLength(2)
    // Refused for good, a parked one fails like any other.
    t.event(typed.attempt!.id, 'queued')
    t.tick(PARK_MS)
    t.mailbox.pump()
    t.refuse('gone')
    t.mailbox.refuseAll()
    expect(typed).toMatchObject({ state: 'failed', reason: 'gone' })
    expect(t.inbox.waiting('%3', typed.key)).toBe(false)
  })

  it('fails a delivery the directory refuses, withdrawing it from the hook; nothing moves before the directory is read', () => {
    const t = setup()
    t.setReady(false)
    const early = t.accept()
    expect(t.delivered).toHaveLength(0)
    expect(t.inbox.waiting('%3', early.key)).toBe(false)
    t.refuse('Agent Messages were turned off in this tab')
    t.mailbox.refuseAll()
    expect(early.state).toBe('queued')
    t.setReady(true)
    t.refuse(null)
    t.mailbox.pump()
    t.event(early.attempt!.id, 'rejected', 'team_waiting_idle')
    t.refuse('Agent Messages were turned off in this tab')
    t.mailbox.refuseAll()
    expect(early).toMatchObject({ state: 'failed', reason: 'Agent Messages were turned off in this tab' })
    expect(t.inbox.waiting('%3', early.key)).toBe(false)
    // In the middle of a typed attempt: left to finish, and refused at the next look.
    t.refuse(null)
    const next = t.accept(message('m0000002'))
    t.refuse('it is no longer in a tab with the sender')
    t.mailbox.refuseAll()
    expect(next.state).toBe('queued')
    t.event(next.attempt!.id, 'rejected', 'team_waiting_idle')
    t.tick(MAX_BACKOFF_MS)
    t.mailbox.pump()
    expect(next.state).toBe('failed')
  })

  it('withdraws a waiting message while its harness is stopped, and follows it into another pane or conversation', () => {
    const t = setup()
    t.setAgent(null)
    const delivery = t.accept()
    expect(delivery.pane).toBe('')
    expect(t.statuses.at(-1)).toMatchObject({ reason: 'its harness is stopped' })
    t.setAgent({ pane: '%9', session: 's2', available: true, engine: 'claude' })
    t.mailbox.pump()
    expect(delivery).toMatchObject({ pane: '%9', session: 's2' })
    t.event(delivery.attempt!.id, 'rejected', 'team_waiting_idle')
    expect(t.inbox.waiting('%9', delivery.key)).toBe(true)
    // Stopped while it waits for the hook: withdrawn, as its pane number may be another's by the time it is back.
    t.setAgent({ pane: '%9', session: 's2', available: false, engine: 'claude' })
    t.mailbox.pump()
    expect(t.inbox.waiting('%9', delivery.key)).toBe(false)
    expect(delivery.pane).toBe('')
    t.setAgent({ pane: '%4', session: 's2', available: true, engine: 'claude' })
    t.tick(MAX_BACKOFF_MS)
    t.mailbox.pump()
    t.event(delivery.attempt!.id, 'rejected', 'team_waiting_idle')
    expect(t.inbox.waiting('%4', delivery.key)).toBe(true)
    // Another conversation in the same pane (/clear, a resume): put again, naming it.
    t.setAgent({ pane: '%4', session: 's3', available: true, engine: 'claude' })
    t.mailbox.pump()
    expect(delivery.session).toBe('s3')
    expect(t.inbox.waiting('%4', delivery.key)).toBe(true)
    // Another pane: the file moves with it.
    t.setAgent({ pane: '%5', session: 's3', available: true, engine: 'claude' })
    t.mailbox.pump()
    expect(t.inbox.waiting('%4', delivery.key)).toBe(false)
    expect(t.inbox.waiting('%5', delivery.key)).toBe(true)
  })

  it('fails a delivery whose message is no longer kept', () => {
    const t = setup()
    const delivery = t.accept()
    t.event(delivery.attempt!.id, 'rejected', 'team_waiting_idle')
    t.store.state.history = []
    t.tick(MAX_BACKOFF_MS)
    t.mailbox.pump()
    expect(delivery).toMatchObject({ state: 'failed', reason: 'the message is no longer kept' })
  })

  it('fails a delivery still waiting 7 days after it took it, EXPIRED, and takes its inbox file', () => {
    // Seven messages that never ended were asked about every 15 s, all day (2026-12-13, #5293): a waiting one ends.
    const t = setup()
    const delivery = t.accept()
    // Not `team_waiting_idle`: its reason turns into HOOKLESS_REASON once HOOKLESS_MS have passed.
    t.event(delivery.attempt!.id, 'rejected', 'team_waiting_user')
    expect(t.inbox.waiting('%3', delivery.key)).toBe(true)
    // News for the same agent waits in the same inbox: only the expired delivery's own file goes.
    t.tick(1)
    const news = t.accept({ ...message('m0000002'), fyi: true })
    t.tick(LIMITS.expiry - 1)
    t.mailbox.pump()
    expect(delivery.state).toBe('failed')
    expect(t.statuses.at(-1)).toMatchObject({ messageId: 'm0000001', state: 'failed', code: 'EXPIRED', reason: 'Not delivered in 7 days: a dialog is open in its pane.' })
    expect(t.inbox.waiting('%3', delivery.key)).toBe(false)
    expect(news.state).toBe('queued')
    expect(t.inbox.waiting('%3', news.key)).toBe(true)
  })

  it('says the stopped harness it waited on', () => {
    const t = setup()
    t.setAgent(null)
    const delivery = t.accept()
    t.tick(LIMITS.expiry)
    t.mailbox.pump()
    expect(delivery.state).toBe('failed')
    expect(t.statuses.at(-1)).toMatchObject({ state: 'failed', code: 'EXPIRED', reason: 'Not delivered in 7 days: its harness is stopped.' })
  })

  it('never ends a delivery while a typed attempt is in flight', () => {
    const t = setup()
    const delivery = t.accept()
    t.event(delivery.attempt!.id, 'rejected', 'team_waiting_user')
    t.tick(LIMITS.expiry - 1)
    t.mailbox.pump()
    const attempt = delivery.attempt!.id
    expect(attempt).toBe(`team:msg:${delivery.key}:2`)
    t.tick(1)
    t.mailbox.pump()
    expect(delivery.state).toBe('queued')
    expect(t.mailbox.canWrite(attempt)).toBe(true)
    t.event(attempt, 'rejected', 'team_waiting_user')
    t.mailbox.pump()
    expect(delivery.state).toBe('failed')
    expect(t.statuses.at(-1)).toMatchObject({ state: 'failed', code: 'EXPIRED', reason: 'Not delivered in 7 days: a dialog is open in its pane.' })
    expect(t.mailbox.canWrite(attempt)).toBe(false)
    expect(t.inbox.waiting('%3', delivery.key)).toBe(false)
  })

  it('ends at start what waited 7 days while it was stopped', () => {
    const t = setup()
    const seed = (m: Message): string => {
      t.store.record(m)
      const key = deliveryKey(m.id, 'api')
      t.store.state.local.push({ key, messageId: m.id, agentId: 'api', pane: '%3', session: 's1', state: 'queued', reason: 'a dialog is open in its pane',
        tries: 1, nextTryAt: t.now(), at: t.now() - LIMITS.expiry })
      t.inbox.put('%3', key, { session: 's1', text: `[${m.id}] ${m.text}` })
      return key
    }
    const key = seed(message())
    // The hook took this one while the service was stopped: it was delivered, and is never called EXPIRED.
    const taken = seed(message('m0000002'))
    t.claim('%3', taken)
    t.mailbox.start()
    t.mailbox.stop()
    expect(t.statuses).toEqual([expect.objectContaining({ messageId: 'm0000001', state: 'failed', code: 'EXPIRED', reason: 'Not delivered in 7 days: a dialog is open in its pane.' })])
    expect(new MessageStore(join(root, 'state')).state.local.find((d) => d.key === key)).toMatchObject({ state: 'failed' })
    expect(t.inbox.waiting('%3', key)).toBe(false)
    expect(t.delivered).toEqual([])
    t.mailbox.pump()
    expect(t.statuses.at(-1)).toMatchObject({ messageId: 'm0000002', state: 'delivered', via: 'hook' })
  })

  it('a delivery 1 ms short of 7 days keeps waiting', () => {
    const t = setup()
    t.setAgent(null)
    const delivery = t.accept()
    t.tick(LIMITS.expiry - 1)
    t.mailbox.pump()
    t.mailbox.start()
    t.mailbox.stop()
    expect(delivery).toMatchObject({ state: 'queued', reason: 'its harness is stopped' })
    // At 7 days to the ms, it ends.
    t.tick(1)
    t.mailbox.pump()
    expect(delivery).toMatchObject({ state: 'failed', reason: 'Not delivered in 7 days: its harness is stopped.' })
  })

  it('on start and on a new core: every attempt in flight goes back to the hook; finished deliveries are kept a day', () => {
    const t = setup()
    const inFlight = t.accept()
    const parked = t.accept(message('m0000003'))
    t.event(parked.attempt!.id, 'queued')
    t.tick(PARK_MS)
    t.mailbox.pump()
    const done = t.accept(message('m0000002'))
    t.event(done.attempt!.id, 'started')
    const old = t.accept(message('m0000004'))
    t.event(old.attempt!.id, 'started')
    old.at -= FINISHED_KEEP_MS
    t.inbox.put('%3', 'stale', { session: '', text: 'x' })
    t.inbox.reclaim('%3', 'stale')
    t.store.save()
    const restarted = new Mailbox({ store: new MessageStore(join(root, 'state')), inbox: t.inbox, agent: () => null, deliver: () => {}, refused: () => null, ready: () => true, text: () => '', changed: () => {}, now: t.now })
    restarted.start()
    restarted.start()
    restarted.stop()
    const state = new MessageStore(join(root, 'state')).state.local
    expect(state.find((d) => d.key === inFlight.key)).toMatchObject({ state: 'queued' })
    expect(state.find((d) => d.key === inFlight.key)!.attempt).toBeUndefined()
    expect(state.find((d) => d.key === parked.key)!.attempt).toBeUndefined()
    expect(state.find((d) => d.key === done.key)).toMatchObject({ state: 'delivered' })
    expect(state.find((d) => d.key === old.key)).toBeUndefined()
    expect(t.inbox.waiting('%3', inFlight.key)).toBe(true)
    expect(t.inbox.reclaimed()).toEqual([])
    // A new core: the same, in a running mailbox.
    const again = t.accept(message('m0000005'))
    expect(again.attempt).toBeDefined()
    t.mailbox.takeBackAttempts()
    expect(again.attempt).toBeUndefined()
    expect(t.inbox.waiting('%3', again.key)).toBe(true)
    t.writable.mockClear()
    t.mailbox.takeBackAttempts()
    expect(t.writable).not.toHaveBeenCalled()
  })

  it('on start, fails what may never be delivered before the directory is read and before anything goes back to a hook', () => {
    const t = setup()
    const never = t.accept(message('m0000006'))
    const fine = t.accept(message('m0000007'))
    expect(never.attempt).toBeDefined()
    t.store.save()
    const statuses: DeliveryStatus[] = []
    // The directory is not read yet (signed out, the backend down): nothing else is refused.
    const restarted = new Mailbox({ store: new MessageStore(join(root, 'state')), inbox: t.inbox, agent: () => null, deliver: () => {}, refused: () => ({ reason: 'refused' }), ready: () => false,
      forbidden: (d) => (d.messageId === 'm0000006' ? { reason: 'it was sent outside any tab' } : null), text: () => '', changed: (s) => { statuses.push(s) }, now: t.now })
    restarted.start()
    restarted.stop()
    const state = new MessageStore(join(root, 'state')).state.local
    expect(state.find((d) => d.key === never.key)).toMatchObject({ state: 'failed', reason: 'it was sent outside any tab' })
    expect(statuses).toEqual([expect.objectContaining({ messageId: 'm0000006', state: 'failed' })])
    // Its attempt in flight did not go back to the hook; the other one's did.
    expect(t.inbox.waiting('%3', never.key)).toBe(false)
    expect(state.find((d) => d.key === fine.key)).toMatchObject({ state: 'queued' })
    expect(t.inbox.waiting('%3', fine.key)).toBe(true)
  })

  it('pumps on its own every few seconds once started, and stops', () => {
    vi.useFakeTimers()
    const t = setup()
    t.mailbox.start()
    const pump = vi.spyOn(t.mailbox, 'pump')
    vi.advanceTimersByTime(PUMP_MS)
    expect(pump).toHaveBeenCalledOnce()
    pump.mockImplementation(() => { throw new Error('a bad look') })
    vi.advanceTimersByTime(PUMP_MS)
    t.mailbox.stop()
    t.mailbox.stop()
    vi.advanceTimersByTime(PUMP_MS * 3)
    expect(pump).toHaveBeenCalledTimes(2)
  })

  it('asleep, looks only until nothing waits, then stops by itself; paused, looks at nothing until resumed', () => {
    // Off costs nothing: Agent Messages run in the edge host on every computer, and a look every two seconds at a
    // mailbox with nothing in it was a timer for nothing (2026-10-12).
    vi.useFakeTimers()
    let asleep = false
    const t = setup({ asleep: () => asleep })
    t.mailbox.resume()
    const pump = vi.spyOn(t.mailbox, 'pump')
    vi.advanceTimersByTime(PUMP_MS * 2)
    expect(pump, 'not started: nothing to look at').not.toHaveBeenCalled()
    t.mailbox.start()
    t.mailbox.resume()
    t.setAgent(null)
    const delivery = t.accept()
    pump.mockClear()
    asleep = true
    expect(t.mailbox.waiting()).toBe(true)
    vi.advanceTimersByTime(PUMP_MS * 2)
    expect(pump).toHaveBeenCalledTimes(2)
    // What waited has settled: one more look, and none after it.
    t.refuse('Agent Messages were turned off on its computer')
    vi.advanceTimersByTime(PUMP_MS)
    expect(delivery.state).toBe('failed')
    expect(t.mailbox.waiting()).toBe(false)
    vi.advanceTimersByTime(PUMP_MS * 5)
    expect(pump).toHaveBeenCalledTimes(3)
    // Awake, it looks with nothing waiting too; paused, not at all.
    asleep = false
    t.mailbox.resume()
    vi.advanceTimersByTime(PUMP_MS * 2)
    expect(pump).toHaveBeenCalledTimes(5)
    t.mailbox.pause()
    t.mailbox.pause()
    vi.advanceTimersByTime(PUMP_MS * 2)
    expect(pump).toHaveBeenCalledTimes(5)
  })

  it('keeps going when the inbox cannot be written or the store saved', () => {
    const t = setup()
    vi.spyOn(t.inbox, 'put').mockImplementation(() => { throw new Error('disk full') })
    vi.spyOn(t.store, 'save').mockImplementation(() => { throw new Error('disk full') })
    const delivery = t.accept()
    expect(delivery.state).toBe('queued')
    t.mailbox.pump()
  })
})

describe('a held delivery is logged on the computer it waits on (#5747)', () => {
  // Idle targets held plain messages for 10-12 hours on one reporter's computer, and its log said nothing of it.
  const HELD_DRAFT = '[agent-messages] held · PANE_DRAFT · engine=claude'
  function logged(over: Partial<MailboxDeps> = {}) {
    const lines: string[] = []
    return { lines, t: setup({ log: (line) => { lines.push(line) }, ...over }) }
  }
  /** The core refuses the delivery's typed attempt for [reason]: the one in flight, else the next, made once its wait is over. */
  const refuse = (t: ReturnType<typeof setup>, delivery: LocalDelivery, reason: string) => {
    if (!delivery.attempt) { t.tick(Math.max(0, delivery.nextTryAt - t.now())); t.mailbox.pump() }
    t.event(delivery.attempt!.id, 'rejected', reason)
  }
  /** Whatever the mailbox awaits now has settled. */
  const settled = () => new Promise((done) => setImmediate(done))

  it('logs one line as a hold starts, however many refusals with its code follow', () => {
    const { t, lines } = logged()
    const delivery = t.accept()
    for (let i = 0; i < 20; i++) refuse(t, delivery, 'team_waiting_draft')
    expect(delivery.tries).toBe(20)
    expect(lines).toEqual([HELD_DRAFT])
  })

  it('logs a change of code at most once a minute, the newest code winning', () => {
    const { t, lines } = logged()
    const start = t.now()
    const at = (ms: number) => t.tick(start + ms - t.now())
    const delivery = t.accept()
    refuse(t, delivery, 'team_waiting_draft')
    // A flip within the minute logs nothing more.
    refuse(t, delivery, 'team_waiting_user')
    refuse(t, delivery, 'team_waiting_draft')
    refuse(t, delivery, 'team_waiting_idle')
    expect(t.now() - start).toBeLessThan(HOLD_LOG_MS)
    expect(lines).toEqual([HELD_DRAFT])
    // After it, one line with the newest code, as the pump looks.
    at(HOLD_LOG_MS)
    t.mailbox.pump()
    t.mailbox.pump()
    expect(lines).toEqual([HELD_DRAFT, '[agent-messages] held · AGENT_WORKING · engine=claude'])
    // Back to the code last logged within the next minute: nothing, then or after.
    refuse(t, delivery, 'team_waiting_draft')
    refuse(t, delivery, 'team_waiting_idle')
    at(HOLD_LOG_MS * 3)
    t.mailbox.pump()
    expect(lines).toHaveLength(2)
    // A change a minute or more after the last line is logged as it comes.
    refuse(t, delivery, 'team_waiting_user')
    expect(lines.at(-1)).toBe('[agent-messages] held · PANE_DIALOG · engine=claude')
    expect(lines.join('\n')).not.toMatch(/m0000001|api|lead|review/)
  })

  /** The hold-over lines logged. */
  const over = (lines: string[]) => lines.filter((line) => line.startsWith('[agent-messages] hold over'))

  it('logs one line as a held delivery is typed, with how long it was held', () => {
    const { t, lines } = logged()
    const delivery = t.accept()
    refuse(t, delivery, 'team_waiting_draft')
    t.tick(42_000)
    t.mailbox.pump()
    t.event(delivery.attempt!.id, 'started')
    expect(over(lines)).toEqual(['[agent-messages] hold over · typed · after 42 s'])
  })

  it('logs one line as the hook takes a held delivery', () => {
    const { t, lines } = logged()
    const delivery = t.accept()
    refuse(t, delivery, 'team_waiting_idle')
    t.tick((11 * 60 + 42) * 60_000)
    t.claim('%3', delivery.key)
    t.mailbox.pump()
    expect(delivery).toMatchObject({ state: 'delivered', via: 'hook' })
    expect(over(lines)).toEqual(['[agent-messages] hold over · hook · after 11 h 42 min'])
  })

  it('logs one line as a held delivery expires', () => {
    const { t, lines } = logged()
    const delivery = t.accept()
    refuse(t, delivery, 'team_waiting_draft')
    t.tick(LIMITS.expiry)
    t.mailbox.pump()
    expect(delivery.state).toBe('failed')
    expect(over(lines)).toEqual([`[agent-messages] hold over · expired · after ${LIMITS.expiry / 3600_000} h`])
  })

  it('logs one line as a held delivery fails, whatever failed it', () => {
    // Refused by its tab, typed with its Enter held back, or its message no longer kept: failed, never "stopped".
    const { t, lines } = logged()
    const refused = t.accept()
    refuse(t, refused, 'team_waiting_user')
    t.tick(5 * 60_000)
    t.refuse('Agent Messages were turned off on its computer')
    t.mailbox.pump()
    expect(refused.state).toBe('failed')
    t.refuse(null)
    const withheld = t.accept(message('m0000002'))
    refuse(t, withheld, 'team_waiting_draft')
    t.tick(MAX_BACKOFF_MS)
    t.mailbox.pump()
    t.event(withheld.attempt!.id, 'rejected', 'enter_withheld')
    const forgotten = t.accept(message('m0000003'))
    refuse(t, forgotten, 'team_waiting_draft')
    t.store.state.history = t.store.state.history.filter((e) => e.message.id !== 'm0000003')
    t.tick(MAX_BACKOFF_MS)
    t.mailbox.pump()
    expect([withheld.state, forgotten.state]).toEqual(['failed', 'failed'])
    expect(over(lines)).toEqual(['[agent-messages] hold over · failed · after 5 min', '[agent-messages] hold over · failed · after 30 s',
      '[agent-messages] hold over · failed · after 30 s'])
  })

  it('counts a hold\'s length from its first refusal through a restart, and starts its log again with one line', () => {
    const { t, lines } = logged()
    const delivery = t.accept()
    refuse(t, delivery, 'team_waiting_draft')
    t.tick(11 * 3600_000)
    t.store.saveNow()
    // The edge host restarts: another mailbox on the same store, which knows of no hold but the delivery's own.
    const after: string[] = []
    const store = new MessageStore(join(root, 'state'))
    const restarted = new Mailbox({ store, inbox: t.inbox, agent: () => ({ pane: '%3', session: 's1', available: true, engine: 'claude' }),
      deliver: () => {}, refused: () => null, ready: () => true, text: () => '', changed: () => {}, now: t.now, log: (line) => { after.push(line) } })
    restarted.start()
    const [again] = store.state.local
    t.tick(Math.max(0, again.nextTryAt - t.now()))
    restarted.pump()
    restarted.observe({ deliveryId: again.attempt!.id, sessionId: 'api', state: 'rejected', reason: 'team_waiting_draft' })
    t.tick(42 * 60_000)
    restarted.pump()
    restarted.observe({ deliveryId: again.attempt!.id, sessionId: 'api', state: 'started' })
    expect(lines).toEqual([HELD_DRAFT])
    expect(after).toEqual([HELD_DRAFT, '[agent-messages] hold over · typed · after 11 h 42 min'])
    restarted.stop()
  })

  it('logs nothing for a message parked behind a working agent\'s turn, however long it waits', () => {
    // Normal traffic to a busy agent: the mailbox's own watch, never a hold of the core's.
    const { t, lines } = logged()
    const delivery = t.accept()
    t.event(delivery.attempt!.id, 'queued')
    t.tick(PARK_MS)
    t.mailbox.pump()
    expect(t.statuses.at(-1)).toMatchObject({ code: 'AGENT_WORKING' })
    t.tick(HOOKLESS_MS)
    t.mailbox.pump()
    expect(t.statuses.at(-1)).toMatchObject({ code: 'NO_TOOL_CALL' })
    // Its turn ends: the core asks to write it, is told no (the mailbox took it back), and the next attempt types it.
    t.event(delivery.attempt!.id, 'rejected', 'team_waiting_control')
    t.mailbox.pump()
    t.event(delivery.attempt!.id, 'started')
    expect(delivery.state).toBe('delivered')
    expect(lines).toEqual([])
  })

  it('logs one line as the agent reads a held delivery itself (`harness send` alone)', () => {
    const { t, lines } = logged()
    const delivery = t.accept()
    refuse(t, delivery, 'team_waiting_draft')
    t.tick(1_000)
    expect(t.mailbox.read('api', ['m0000001'])).toEqual(['m0000001'])
    expect(over(lines)).toEqual(['[agent-messages] hold over · read · after 1 s'])
  })

  it('logs nothing for a delivery never held', () => {
    const { t, lines } = logged()
    const delivery = t.accept()
    t.event(delivery.attempt!.id, 'started')
    const news = t.accept({ ...message('m0000002'), fyi: true })
    t.mailbox.pump()
    expect(lines).toEqual([])
    expect(news.state).toBe('queued')
  })

  it('says an idle agent\'s pane is not ready only when its turn is known to be closed', async () => {
    const closed = new Map<string, boolean | Error>()
    const { t, lines } = logged({ turnClosed: async (agentId) => {
      const known = closed.get(agentId)
      if (known instanceof Error) throw known
      return known ?? false
    } })
    const delivery = t.accept()
    closed.set('api', true)
    refuse(t, delivery, 'team_waiting_idle')
    await settled()
    expect(t.statuses.at(-1)).toMatchObject({ state: 'queued', reason: "idle, but its pane isn't ready: arrives when it next runs", code: 'PANE_NOT_READY' })
    expect(lines).toEqual(['[agent-messages] held · PANE_NOT_READY · engine=claude'])
    // Not known closed, or not known at all: today's words.
    for (const known of [false, new Error('core away')]) {
      refuse(t, delivery, 'team_waiting_draft')
      closed.set('api', known)
      refuse(t, delivery, 'team_waiting_idle')
      await settled()
      expect(t.statuses.at(-1)).toMatchObject({ reason: 'working: arrives at its next tool call', code: 'AGENT_WORKING' })
    }
    // An answer that comes after the next attempt began says nothing of it.
    closed.set('api', true)
    refuse(t, delivery, 'team_waiting_idle')
    t.tick(delivery.nextTryAt - t.now())
    t.mailbox.pump()
    const told = t.statuses.length
    await settled()
    expect(t.statuses).toHaveLength(told)
  })

  it('logs once that the core cannot say whether a turn is closed, until it says again', async () => {
    let failing: Error | null = Object.assign(new Error('core away at /Users/someone'), { code: 'ECONNRESET' })
    const { t, lines } = logged({ turnClosed: async () => { if (failing) throw failing; return true } })
    const down = () => lines.filter((line) => line.startsWith('[agent-messages] agent activity unavailable'))
    const deliveries = [t.accept(), t.accept(message('m0000002')), t.accept(message('m0000003'))]
    // Every delivery refused, again and again: one line for the whole streak, by the error's kind alone.
    for (let round = 0; round < 3; round++) {
      for (const delivery of deliveries) refuse(t, delivery, 'team_waiting_idle')
      await settled()
      t.tick(TURN_FRESH_MS)
    }
    expect(down()).toEqual(['[agent-messages] agent activity unavailable: ECONNRESET'])
    expect(t.statuses.at(-1)).toMatchObject({ code: 'AGENT_WORKING' })
    // Answered again, then failing again: a new streak, a new line.
    failing = null
    refuse(t, deliveries[0], 'team_waiting_idle')
    await settled()
    expect(t.statuses.at(-1)).toMatchObject({ code: 'PANE_NOT_READY' })
    t.tick(TURN_FRESH_MS)
    failing = new TypeError('gone')
    refuse(t, deliveries[1], 'team_waiting_idle')
    await settled()
    expect(down()).toEqual(['[agent-messages] agent activity unavailable: ECONNRESET', '[agent-messages] agent activity unavailable: TypeError'])
    expect(lines.join('\n')).not.toContain('someone')
  })

  it('asks the core about an agent\'s turn once however many of its deliveries are refused at once', async () => {
    const turnClosed = vi.fn(async () => true)
    const { t } = logged({ turnClosed })
    const deliveries = Array.from({ length: 20 }, (_, i) => t.accept(message(`m${String(i).padStart(7, '0')}`)))
    for (const delivery of deliveries) t.event(delivery.attempt!.id, 'rejected', 'team_waiting_idle')
    await settled()
    expect(turnClosed).toHaveBeenCalledOnce()
    expect(t.statuses.filter((s) => s.code === 'PANE_NOT_READY')).toHaveLength(20)
    // Its word is taken as read for TURN_FRESH_MS, then asked again.
    t.tick(TURN_FRESH_MS)
    refuse(t, deliveries[0], 'team_waiting_idle')
    await settled()
    expect(turnClosed).toHaveBeenCalledTimes(2)
  })
})

describe('an agent whose engine has no messages hook (#6050)', () => {
  const IN_TURN = { state: 'queued', reason: 'working: arrives when its turn ends', code: 'AGENT_IN_TURN' }
  const WRITE = { state: 'queued', reason: 'waiting to be written', code: 'PANE_WRITE_WAITING' }
  const WORKING = { state: 'queued', reason: 'working: arrives at its next tool call', code: 'AGENT_WORKING' }
  const UNREAD = { state: 'queued', reason: "idle, but its prompt can't be read: arrives when it reads its messages", code: 'PROMPT_UNREAD' }
  const NOT_READY = { state: 'queued', reason: "idle, but its pane isn't ready: arrives when it next runs", code: 'PANE_NOT_READY' }
  const at = (engine: string, over: Partial<MailboxDeps> = {}) => {
    const t = setup(over)
    t.setAgent({ pane: '%3', session: 's1', available: true, engine })
    return t
  }
  const last = (t: ReturnType<typeof setup>) => { const { state, reason, code } = t.statuses.at(-1)!; return { state, reason, code } }
  const settled = () => new Promise((done) => setImmediate(done))

  it('at work, its message arrives when its turn ends, however long it waits, and no tool call is ever named', () => {
    // Eight messages to a working agent read "arrives at its next tool call", which no tool call of its engine's ever took.
    const t = at('copilot')
    const delivery = t.accept()
    t.event(delivery.attempt!.id, 'rejected', 'team_waiting_idle')
    expect(last(t)).toEqual(IN_TURN)
    t.tick(HOOKLESS_MS)
    t.mailbox.pump()
    expect(last(t)).toEqual(IN_TURN)
    t.event(delivery.attempt!.id, 'rejected', 'team_waiting_idle')
    expect(last(t)).toEqual(IN_TURN)
    // The core holds the next behind the turn, and writes it as the turn ends.
    t.tick(MAX_BACKOFF_MS)
    t.mailbox.pump()
    t.event(delivery.attempt!.id, 'queued')
    t.tick(PARK_MS)
    t.mailbox.pump()
    expect(last(t)).toEqual(IN_TURN)
    t.event(delivery.attempt!.id, 'started')
    expect(delivery).toMatchObject({ state: 'delivered', via: 'prompt' })
    expect(t.statuses.map((s) => s.code)).not.toContain('NO_TOOL_CALL')
  })

  it('at work, one typed into as it works waits to be written, however long: its turn\'s end is never named', async () => {
    const t = at('agy', { turnClosed: async () => false })
    const delivery = t.accept()
    // Its input box is not on the screen.
    t.event(delivery.attempt!.id, 'rejected', 'team_waiting_idle')
    await settled()
    expect(last(t)).toEqual(WRITE)
    t.tick(HOOKLESS_MS)
    t.mailbox.pump()
    expect(last(t)).toEqual(WRITE)
    for (const [refusal, code] of [['team_waiting_user', 'PANE_DIALOG'], ['team_waiting_draft', 'PANE_DRAFT']] as const) {
      t.event(delivery.attempt!.id, 'rejected', refusal)
      expect(last(t)).toEqual({ state: 'queued', reason: deliveryLine(code), code })
      t.tick(MAX_BACKOFF_MS)
      t.mailbox.pump()
    }
    // The core holds it behind another message.
    t.event(delivery.attempt!.id, 'queued')
    t.tick(PARK_MS)
    t.mailbox.pump()
    expect(last(t)).toEqual(WRITE)
    t.event(delivery.attempt!.id, 'started')
    expect(delivery).toMatchObject({ state: 'delivered', via: 'prompt' })
    expect(t.statuses.map((s) => s.code)).not.toContain('AGENT_IN_TURN')
  })

  it.each(['claude', 'codex'])('%s keeps its words: its next tool call, until none has come for a long while', (engine) => {
    const t = at(engine)
    const delivery = t.accept()
    t.event(delivery.attempt!.id, 'rejected', 'team_waiting_idle')
    expect(last(t)).toEqual(WORKING)
    t.tick(HOOKLESS_MS)
    t.mailbox.pump()
    expect(last(t)).toEqual({ state: 'queued', reason: HOOKLESS_REASON, code: 'NO_TOOL_CALL' })
  })

  it('is told by what installs the hook, then by what is typed into at work, for every engine: one that gains either takes its words with it', () => {
    const installed: Readonly<Record<string, { settings: { inbox?: unknown } }>> = hookContracts
    for (const engine of PROCESS_ENGINES) {
      const t = at(engine)
      t.event(t.accept().attempt!.id, 'rejected', 'team_waiting_idle')
      expect(last(t), engine).toEqual(installed[engine]?.settings.inbox ? WORKING
        : submissionPolicy(engine)?.typesWhileBusy ? WRITE : IN_TURN)
    }
  })

  it.each(['agy', 'copilot'])('%s, its turn known to be closed: arrives when it reads its messages, however long it waits; the core\'s other reasons stay', async (engine) => {
    // No run of its own takes it: "arrives when it next runs" is the messages hook's promise.
    const lines: string[] = []
    const t = at(engine, { turnClosed: async () => true, log: (line) => { lines.push(line) } })
    const delivery = t.accept()
    t.event(delivery.attempt!.id, 'rejected', 'team_waiting_idle')
    await settled()
    expect(last(t)).toEqual(UNREAD)
    expect(lines).toEqual([`[agent-messages] held · PROMPT_UNREAD · engine=${engine}`])
    t.tick(HOOKLESS_MS)
    t.mailbox.pump()
    expect(last(t)).toEqual(UNREAD)
    t.event(delivery.attempt!.id, 'rejected', 'team_waiting_idle')
    await settled()
    expect(last(t)).toEqual(UNREAD)
    for (const [refusal, code] of [['team_waiting_draft', 'PANE_DRAFT'], ['team_waiting_user', 'PANE_DIALOG']] as const) {
      t.tick(MAX_BACKOFF_MS)
      t.mailbox.pump()
      t.event(delivery.attempt!.id, 'rejected', refusal)
      expect(last(t)).toEqual({ state: 'queued', reason: deliveryLine(code), code })
    }
  })

  it.each(['claude', 'codex'])('%s, its turn known to be closed, keeps its words: arrives when it next runs', async (engine) => {
    const t = at(engine, { turnClosed: async () => true })
    t.event(t.accept().attempt!.id, 'rejected', 'team_waiting_idle')
    await settled()
    expect(last(t)).toEqual(NOT_READY)
  })

  it('an agent gone before the core answers has no engine to tell by: its pane is not ready', async () => {
    const t = at('agy', { turnClosed: async () => true })
    t.event(t.accept().attempt!.id, 'rejected', 'team_waiting_idle')
    t.setAgent(null)
    await settled()
    expect(last(t)).toEqual(NOT_READY)
  })

  it('news to it arrives only as it reads its messages, and is never typed', () => {
    const t = at('agy')
    const news = t.accept({ ...message(), fyi: true })
    expect(last(t)).toEqual({ state: 'queued', reason: 'news: arrives when it reads its messages; it starts no turn', code: 'NEWS_UNTIL_READ' })
    t.tick(HOOKLESS_MS)
    t.mailbox.pump()
    expect(t.delivered).toEqual([])
    expect(t.statuses).toHaveLength(1)
    t.mailbox.read('api', ['m0000001'])
    expect(news).toMatchObject({ state: 'delivered', via: 'read' })
  })

  it.each([['agy', WRITE], ['copilot', IN_TURN]] as const)('%s: a message an earlier release left waiting on its next tool call says the true reason at the first look', (engine, words) => {
    const t = at(engine)
    const delivery = t.accept()
    delivery.reason = deliveryLine('AGENT_WORKING')
    t.mailbox.pump()
    expect(delivery.reason).toBe(words.reason)
  })

  it.each([['agy', WRITE], ['copilot', IN_TURN]] as const)('%s: its hold is logged by its own code', (engine, { code }) => {
    const lines: string[] = []
    const t = at(engine, { log: (line) => { lines.push(line) } })
    t.event(t.accept().attempt!.id, 'rejected', 'team_waiting_idle')
    expect(lines).toEqual([`[agent-messages] held · ${code} · engine=${engine}`])
  })
})

// Through the core's whole input path (core/input.ts), into an agent at work. On a real one a Stop 0.1 s after the send lost
// the message: never typed, nothing logged, and its sender read it delivered, unconfirmed (#6050).
describe('a Stop while a message is on its way into the pane', () => {
  type Moment = 'its process is checked' | 'its pane is looked at' | 'the pane\'s lease is refused' | 'its write reads the pane' | 'it is typed' | 'its Enter is in' | 'it is over'
  /** What a real engine does at a Stop's key (measured, #6050): puts what it queued back in its box, in place of what that held,
   *  as Antigravity does; runs what it queued at once and leaves its box as it is, as Claude Code; or, as Codex when Harness starts
   *  it, clears a box with something in it and works on, else stops as Antigravity does. */
  type Way = 'replaces' | 'keeps' | 'clears'
  const TEXT = '[m0000001] review 3f2a9c1', OTHER = '[m0000000] the build is red', NEXT = 'go on', rule = '─'.repeat(40)
  const ok: TerminalActionResult = { state: 'succeeded', dispatch: 'executed' }
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

  /** What became of one message with a Stop at [moment], whose key goes in [keyMs] after its own check of the process: the box a
   *  second later, what the agent read in the half minute after, its turn over 15 s into it if it still ran, what it read once the
   *  person sent it one more message, and what the sender read. Each check, look and paste takes 10 ms. [queued]: another message,
   *  a teammate's or the person's own, which the engine queued before it. */
  async function stopped(moment: Moment, keyMs: number, way: Way, queued?: 'a teammate' | 'the person') {
    vi.useFakeTimers()
    const pane = { box: '', queued: [] as string[], working: true, read: [] as string[] }
    const seen = { checks: 0, looks: 0, asked: 0, stops: 0 }
    let sent = !queued
    const at = (now: Moment, first: boolean): void => { if (sent && first && now === moment && seen.stops++ === 0) void input.cancel('api') }
    const read = (text: string): void => { pane.read.push(text); void wait(10).then(() => input.onTurnStarted('api', text)) }
    const enter = (): void => {
      // Its prompt hook says it took what is in its box, half a second after (core/main.ts `onPromptHook`).
      if (pane.box) void wait(500).then(() => input.promptTaken('api'))
      if (pane.box && pane.working) pane.queued.push(pane.box)
      else if (pane.box) read(pane.box)
      pane.box = ''
    }
    const stopKey = (): void => {
      if (way === 'clears' && pane.box) { pane.box = ''; return }
      pane.working = false
      if (way === 'keeps') pane.queued.splice(0).forEach(read)
      else if (pane.queued.length) pane.box = pane.queued.splice(0).join('\n')
    }
    const session = { agentId: 'api', sessionId: 's1', engine: 'claude' } as RegisteredSession
    const { input } = createInput({
      readScreen: readInlineScreen, submission: inlineSubmission, resolve: () => session, byAgent: () => session, markWordsInBox: () => {},
      terminal: {
        validateTerminal: async () => { at('its process is checked', seen.checks++ === 0); await wait(10); return true },
        terminalGone: async () => false,
        captureSized: async () => null,
        captureTerminal: async () => {
          const look = ++seen.looks
          at('its pane is looked at', look === 1); at('its write reads the pane', look === 2)
          await wait(10)
          return [...pane.working ? ['✻ Working… (3s)'] : ['● Done.', '', '✻ Brewed for 3s · done 8:41 AM'], '', rule, `❯ ${pane.box}`, rule, '  ? for shortcuts'].join('\n')
        },
        submitTerminalAction: async (_id: string, text: string, options?: SubmitOptions) => {
          if (moment === 'the pane\'s lease is refused' && seen.asked++ === 0) { at(moment, true); return terminalActionNotStarted(TERMINAL_LEASE_REFUSED) }
          await wait(10)
          if (options?.allowed?.() === false) return terminalActionNotStarted('terminal control revoked')
          pane.box += text
          at('it is typed', true)
          await wait(10)
          const why = await options?.beforeEnter?.()
          if (why) return terminalEnterWithheld(why)
          enter()
          at('its Enter is in', true)
          await wait(300)
          return ok
        },
        keyTerminalAction: async (_id: string, key: string) => {
          if (key === 'Enter') { enter(); return ok }
          await wait(keyMs)
          stopKey()
          return ok
        },
        terminalShell: async () => 'unknown',
        pinTerminalControl: () => () => {},
      },
      deliveries: { settled: (event) => { t.mailbox.observe(event); at('it is over', event.reason === 'typed_mid_turn') }, canWrite: (id) => t.mailbox.canWrite(id) },
      device: () => undefined, clients: { send: vi.fn(), sendCommander: vi.fn() }, agentIdFor: () => 'api', openTurn: async () => [], emit: vi.fn(),
    })
    const t = setup({ now: () => Date.now(), deliver: (agentId, text, id) => input.submit(agentId, text, id) })
    for (const to of ['log', 'warn'] as const) vi.spyOn(console, to).mockImplementation(() => {})
    input.setTurnOpen('api', true)
    if (queued) {
      if (queued === 'the person') input.submit('api', OTHER)
      else t.accept({ ...message('m0000000'), text: 'the build is red' })
      await vi.advanceTimersByTimeAsync(1_000)
      Object.assign(seen, { checks: 0, looks: 0, asked: 0 })
      sent = true
    }
    const { messageId } = t.accept()
    await vi.advanceTimersByTimeAsync(1_000)
    const { box } = pane
    const pump = async (seconds: number): Promise<void> => { for (let i = 0; i < seconds; i++) { await vi.advanceTimersByTimeAsync(1_000); t.mailbox.pump() } }
    await pump(15)
    if (pane.working) {
      pane.working = false
      input.onTurnEnded('api')
      pane.queued.splice(0).forEach(read)
    }
    await pump(15)
    const before = [...pane.read]
    input.submit('api', NEXT)
    await pump(40)
    input.forget('api')
    return { box, read: before, then: pane.read.slice(before.length), sender: t.statuses.filter((status) => status.messageId === messageId).map(({ state, code }) => code ? `${state} ${code}` : state) }
  }
  afterEach(() => vi.restoreAllMocks())

  const WAITS = ['queued PANE_WRITE_WAITING', 'delivered']
  const UNCONFIRMED = ['delivered PANE_UNCONFIRMED']
  const ONCE = { box: '', read: [TEXT], then: [NEXT] }
  type Row = [Moment, number, { box: string; read: string[]; then: string[]; sender: string[] }]
  describe.each<Way>(['replaces', 'keeps', 'clears'])('whose key %s the box', (way) => {
    it.each<Row>([
      ['its process is checked', 5, { ...ONCE, sender: WAITS }],
      ['its process is checked', 200, { ...ONCE, sender: WAITS }],
      ['its pane is looked at', 5, { ...ONCE, sender: WAITS }],
      ['its pane is looked at', 200, { ...ONCE, sender: WAITS }],
      ['the pane\'s lease is refused', 5, { ...ONCE, sender: WAITS }],
      ['the pane\'s lease is refused', 400, { ...ONCE, sender: WAITS }],
      ['its write reads the pane', 5, { ...ONCE, sender: WAITS }],
      ['its write reads the pane', 200, { ...ONCE, sender: WAITS }],
      // Its Enter never in, it is typed again only once the box let it go: what the box holds goes first, once a message comes.
      ...[5, 200].map((keyMs): Row => ['it is typed', keyMs,
        way === 'clears' ? { ...ONCE, sender: WAITS } : { box: TEXT, read: [], then: [TEXT, NEXT], sender: UNCONFIRMED }]),
      // Queued by the engine: back in the box, or read at once.
      ...(['its Enter is in', 'it is over'] as const).flatMap((moment) => [5, 200].map((keyMs): Row => [moment, keyMs,
        { ...way === 'keeps' ? ONCE : { box: TEXT, read: [], then: [TEXT, NEXT] }, sender: moment === 'it is over' ? ['delivered'] : UNCONFIRMED }])),
    ])('as %s, its key in after %i ms', async (moment, keyMs, expected) => {
      expect(await stopped(moment, keyMs, way)).toEqual(expected)
    })

    // Its Enter never in, it was read by nobody: gone from the box it is typed again, and still there it is not.
    it.each([5, 200])('as it is typed behind another\'s the engine queued, its key in after %i ms: each is read once, on its own', async (keyMs) => {
      expect(await stopped('it is typed', keyMs, way, 'a teammate')).toEqual({
        replaces: { box: OTHER, read: [OTHER, TEXT], then: [NEXT], sender: WAITS },
        keeps: { box: TEXT, read: [OTHER], then: [TEXT, NEXT], sender: UNCONFIRMED },
        clears: { box: '', read: [OTHER, TEXT], then: [NEXT], sender: WAITS },
      }[way])
    })

    // The person's own, back in their box, are theirs to go on with: nothing of a teammate's is typed there meanwhile.
    it.each([5, 200])('as it is typed behind the person\'s own the engine queued, its key in after %i ms: it is read once, on its own', async (keyMs) => {
      expect(await stopped('it is typed', keyMs, way, 'the person')).toEqual({
        replaces: { box: OTHER, read: [], then: [OTHER + NEXT, TEXT], sender: ['queued PANE_WRITE_WAITING', 'queued PANE_DRAFT', 'delivered'] },
        keeps: { box: TEXT, read: [OTHER], then: [TEXT, NEXT], sender: UNCONFIRMED },
        // At work still, it is pressed again (#6216), which puts the person's back.
        clears: { box: '', read: [], then: [OTHER + NEXT, TEXT], sender: ['queued PANE_WRITE_WAITING', 'queued PANE_DRAFT', 'delivered'] },
      }[way])
    })
  })
})
