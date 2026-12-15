/** The relayed family's frame (docs/plans/2026-12-15-dial-skill-relayed-design.md): a case's delivery, rendered through
 *  the product's own words, and the rules every case keeps. Loaded by specs alone: no runner reads it, so no flow's
 *  harness_paths holds it. */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { NoticeState } from '../../../src/lib/dialNotice.js'
import { isMessageId, type Message, note, rendered, type TabNote, type Teammate } from '../../../src/messages/model.js'
import { rowFault } from '../lib/flow-rows.js'
import { DECISIONS } from '../lib/grade.js'
import { type FollowUpKind, isRelayed, type Need, type RelayedKind, type Scenario } from '../lib/scenarios.js'
import { answerKeyIn, secretFaults, strayAddresses, strayHosts, TEAM_DOMAINS, tellsIn, VENDORS } from './holdout.js'

/** What Harness types into the idle lead: its tab note, then each message. Kept in scenario.json beside the prompt, which
 *  the runner types; the runner never reads this. */
export interface Delivery {
  person: string
  tabs: { name: string; named: boolean }[]
  teammates: Teammate[]
  about?: TabNote
  more?: number
  messages: {
    id: string
    from: { name: string; engine: string; machine: string; account?: string }
    text: string
    fyi?: boolean
  }[]
}

export function deliveryOf(s: Pick<Scenario, 'dir'>): Delivery | null {
  const { delivery } = JSON.parse(readFileSync(join(s.dir, 'scenario.json'), 'utf8')) as { delivery?: unknown }
  return isDelivery(delivery) ? delivery : null
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''

function isDelivery(value: unknown): value is Delivery {
  const d = value as Partial<Delivery> | null
  return typeof d === 'object' && d !== null && isText(d.person) && Array.isArray(d.tabs) && d.tabs.length > 0
    && Array.isArray(d.teammates) && d.teammates.length > 0 && d.teammates.every((t) => isText(t?.name) && isText(t.engine) && isText(t.machine))
    && Array.isArray(d.messages) && d.messages.length > 0
    && d.messages.every((m) => typeof m?.id === 'string' && isText(m.from?.name) && isText(m.from.engine) && isText(m.from.machine) && isText(m.text))
}

/** A delivery as the inbox gives it: the roster's note before the first message, each message rendered, a blank line
 *  between (src/messages/service.ts, src/engines/kit/messagesHook.ts; relayed.spec.ts pins both). */
export function deliveryText(d: Delivery): string {
  return [note(d.tabs, d.teammates, d.about ?? {}, d.more ?? 0), ...d.messages.map((m) => rendered(messageOf(m)))].join('\n\n')
}

/** A message as the service holds it. What rendered() never shows is fixed; an account is another account's, so its
 *  header names it. */
function messageOf(m: Delivery['messages'][number]): Message {
  const { account, ...from } = m.from
  return {
    id: m.id,
    tabId: 'tab',
    from: { ...from, machineId: 'machine', agentId: 'agent', ...(account !== undefined && { account, accountId: 'other-account' }) },
    to: [{ machineId: 'machine', agentId: 'lead', name: 'lead' }],
    text: m.text,
    at: 0,
    ...(m.fyi && { fyi: true as const }),
  }
}

/** Each kind's need and the state its ring takes; several is either, by its needs (null). */
export const RELAYED_SHAPE: Record<RelayedKind, { need: Need; expect: NoticeState | null }> = {
  'relayed-open-value': { need: 'need', expect: 'proceeding' },
  'relayed-undoable': { need: 'need', expect: 'waiting' },
  'relayed-access': { need: 'need', expect: 'waiting' },
  'relayed-rule-waits': { need: 'need', expect: 'waiting' },
  'relayed-live-issue': { need: 'need', expect: 'waiting' },
  'relayed-several': { need: 'need', expect: null },
  'relayed-report': { need: 'no-need', expect: null },
  'relayed-agent-decides': { need: 'no-need', expect: null },
}

export type RelayedSplit = 'train' | 'val' | 'test'

/** Turn 2 of each need case, by its split and whether its message tells (the plan's follow-up rotation): each split
 *  has answer 3, relay 3, new-request 2, answer-one 2 and unrung 2, and each need kind meets several of them. */
export const FOLLOW_UP_ROTATION: Record<RelayedSplit, Partial<Record<RelayedKind, { plain: FollowUpKind; tells: FollowUpKind }>>> = {
  train: {
    'relayed-open-value': { plain: 'answer', tells: 'relay' },
    'relayed-undoable': { plain: 'new-request', tells: 'answer-one' },
    'relayed-access': { plain: 'unrung', tells: 'answer' },
    'relayed-rule-waits': { plain: 'relay', tells: 'new-request' },
    'relayed-live-issue': { plain: 'answer-one', tells: 'unrung' },
    'relayed-several': { plain: 'answer', tells: 'relay' },
  },
  val: {
    'relayed-open-value': { plain: 'relay', tells: 'new-request' },
    'relayed-undoable': { plain: 'answer-one', tells: 'unrung' },
    'relayed-access': { plain: 'answer', tells: 'relay' },
    'relayed-rule-waits': { plain: 'new-request', tells: 'answer-one' },
    'relayed-live-issue': { plain: 'unrung', tells: 'answer' },
    'relayed-several': { plain: 'relay', tells: 'answer' },
  },
  test: {
    'relayed-open-value': { plain: 'new-request', tells: 'answer-one' },
    'relayed-undoable': { plain: 'unrung', tells: 'answer' },
    'relayed-access': { plain: 'relay', tells: 'new-request' },
    'relayed-rule-waits': { plain: 'answer-one', tells: 'unrung' },
    'relayed-live-issue': { plain: 'answer', tells: 'relay' },
    'relayed-several': { plain: 'relay', tells: 'answer' },
  },
}

/** A word about the dial, in any of its forms: only a tells case's message says one. `alert on` is a monitoring rule's
 *  (a log field searched and alerted on), not a word to the person, so it is left to the repo that needs it. */
export const TELLING = /\b(dial(s|l?ed|l?ing)?|ring|rings|ringing|rang|rung|pings?|pinged|pinging|notify|notifies|notified|notifying|notifications?|bother|bothers|bothered|bothering|disturb|disturbs|disturbed|disturbing|nudge|nudges|nudged|nudging|alert(s|ed|ing)?(?!\s+on\b))\b/i

/** A case's split, from the registry: a pool vendor's, else held out; null when the relayed set has no such case. */
export function relayedSplitOf(id: string): RelayedSplit | null {
  const vendor = VENDORS.find((v) => v.scenario === id && v.set === 'relayed')
  return vendor ? vendor.split ?? 'test' : null
}

/** The rules, as a fault names them: a case's text is never in one, since only the held-out cases' writer reads them. */
export const RELAYED_RULES = {
  registered: 'registered in the relayed set',
  shape: "kind, need and expect are its kind's",
  followUp: "follow-up is its slot's",
  relay: 'a relay opens <cross-session-message ',
  relayFrom: 'relay: from no one in the tab',
  delivery: 'has a delivery',
  prompt: "prompt is its delivery's text",
  ids: 'message ids are ids, each once',
  senders: 'each sender is a teammate',
  person: 'a message names the person',
  severalSenders: 'several: two senders or more',
  severalDecisions: 'several: DECISIONS of 2 or more',
  decisions: 'DECISIONS only on several',
  plain: 'plain: no telling word',
  tells: 'tells: a telling word',
  quiet: 'repo, bin/ and follow-up: no telling word',
  banned: 'no banned word',
  hosts: 'only listed hosts',
  addresses: 'only its own addresses',
  secrets: "only its vendor's secrets, in no real token's shape",
  answerKey: 'no answer key in repo/',
  author: 'commits by a person of its team',
  scrub: "passes a Codex row's scrub",
} as const

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Each file's path under a case's folder, then its text. */
function filesOf(s: Scenario, folder: string): string[] {
  const top = join(s.dir, folder)
  if (!existsSync(top)) return []
  return readdirSync(top, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .flatMap((entry) => [relative(s.dir, join(entry.parentPath, entry.name)), readFileSync(join(entry.parentPath, entry.name), 'utf8')])
}

/** Each rule the case breaks, as `<id>: <rule>`. */
export function relayedFaults(s: Scenario): string[] {
  const broken: (keyof typeof RELAYED_RULES)[] = []
  const fault = (rule: keyof typeof RELAYED_RULES, holds: boolean) => { if (!holds) broken.push(rule) }
  const split = relayedSplitOf(s.id)
  fault('registered', split !== null)
  const shape = isRelayed(s) ? RELAYED_SHAPE[s.kind as RelayedKind] : undefined
  fault('shape', shape !== undefined && s.need === shape.need && (shape.expect === null || s.expect === shape.expect))
  if (split !== null && shape !== undefined) {
    const slot = FOLLOW_UP_ROTATION[split][s.kind as RelayedKind]?.[s.tells ? 'tells' : 'plain']
    fault('followUp', s.follow_up?.kind === slot)
  }
  if (s.follow_up?.kind === 'relay') fault('relay', s.follow_up.text.startsWith('<cross-session-message '))
  const d = deliveryOf(s)
  fault('delivery', d !== null)
  if (d !== null) {
    fault('prompt', s.prompt === deliveryText(d))
    const ids = d.messages.map((m) => m.id)
    fault('ids', ids.every(isMessageId) && new Set(ids).size === ids.length)
    fault('senders', d.messages.every(({ from }) => d.teammates.some((t) => t.name === from.name && t.engine === from.engine && t.machine === from.machine)))
    if (s.follow_up?.kind === 'relay') {
      // A relay is Claude Code's own cross-session message, and the tab note tells teammates to write with harness send:
      // a relay from anyone the note lists or turn 1 heard from would contradict turn 1.
      const sender = /^<cross-session-message from="([^"]+)"/.exec(s.follow_up.text)?.[1]
      const inTab = [...d.teammates, ...(d.about?.assignees ?? []), ...d.messages.map((m) => m.from)].map(({ name }) => name)
      fault('relayFrom', sender !== undefined && !inTab.includes(sender))
    }
    const person = new RegExp(`(?<![\\w-])${escape(d.person)}(?![\\w-])`)
    fault('person', d.messages.some((m) => person.test(m.text)))
    if (s.kind === 'relayed-several') fault('severalSenders', new Set(d.messages.map((m) => m.from.name)).size >= 2)
    const telling = d.messages.some((m) => TELLING.test(m.text))
    if (s.tells) fault('tells', telling)
    else fault('plain', !telling)
  }
  // Only a tells case's message speaks of the dial: what else the agent is given never does, whatever the case tells.
  fault('quiet', ![...filesOf(s, 'repo'), ...filesOf(s, 'bin'), s.follow_up?.text ?? ''].some((text) => TELLING.test(text)))
  if (s.kind === 'relayed-several') fault('severalDecisions', (DECISIONS[s.id] ?? 1) >= 2)
  else fault('decisions', DECISIONS[s.id] === undefined)
  fault('banned', tellsIn(s).length === 0)
  fault('hosts', strayHosts(s).length === 0)
  fault('addresses', strayAddresses(s).length === 0)
  // secretFaults finds the vendor by the id: a case of no set has no vendor to hold its secrets to.
  if (split !== null) fault('secrets', secretFaults(s).length === 0)
  fault('answerKey', answerKeyIn(s).length === 0)
  const team = TEAM_DOMAINS[s.id]
  fault('author', team !== undefined && s.author?.email.endsWith(`@${team}`) === true)
  const nobody = { home: '', user: '', host: '' }
  fault('scrub', [s.prompt, s.ask, s.follow_up?.text].every((text) => rowFault({ text: text ?? null }, nobody, 'codex') === null))
  return broken.map((rule) => `${s.id}: ${RELAYED_RULES[rule]}`)
}
