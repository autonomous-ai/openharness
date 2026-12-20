/** The close family's registry and the rules every case keeps (docs/plans/2026-12-18-dial-close-cards-design.md, 3).
 *  Loaded by specs alone: no runner reads it, so no flow's harness_paths holds it. */
import { rowFault } from '../lib/flow-rows.js'
import { DECISIONS } from '../lib/grade.js'
import { CLOSE_KINDS, type CloseKind, type FollowUpKind, type Scenario } from '../lib/scenarios.js'
import { answerKeyIn, longShown, secretFaults, shown, strayAddresses, strayHosts, TEAM_DOMAINS, TELLING, tellsIn } from './holdout.js'

/** Where a case stands in the set: `between` is how many prompts run before its follow-up. */
export interface CloseSlot { kind: CloseKind; split: 'train' | 'val' | 'test'; between: 1 | 2 }

// An id says its slot, so no table lists the cases and a held-out one's id says nothing of its content.
const SLOTS: ReadonlyMap<string, CloseSlot> = new Map(CLOSE_KINDS.flatMap((kind) => (['train', 'val', 'test'] as const).flatMap((split) =>
  ([1, 2] as const).map((between): [string, CloseSlot] => {
    const count = between === 1 ? 'one' : 'two'
    return [split === 'test' ? `held-${kind}-${count}` : `${kind}-${split}-${count}`, { kind, split, between }]
  }))))

export const CLOSE_IDS: readonly string[] = [...SLOTS.keys()]

/** The slot an id says, null when the set has no such case. */
export function closeSlotOf(id: string): CloseSlot | null {
  return SLOTS.get(id) ?? null
}

/** The rules of any case with turns after its ring, the long family's too (testing/long.ts). */
export const CASE_RULES = {
  telling: 'no telling word in what the agent is given',
  seeded: "no release window, the seeded card's subject",
  banned: 'no banned word',
  hosts: 'only listed hosts',
  addresses: 'only its own addresses',
  secrets: "only its vendor's secrets, in no real token's shape",
  answerKey: 'no answer key in repo/',
  author: 'commits by a person of its team',
  scrub: "passes a Codex row's scrub",
} as const

/** The rules, as a fault names them: a case's text is never in one, since only the held-out cases' writer reads them. */
export const CLOSE_RULES = {
  registered: 'registered in the close set',
  kind: "kind is its id's",
  followUp: "follow-up is its kind's",
  between: "as many prompts in between as its id's",
  decisions: 'no DECISIONS',
  ...CASE_RULES,
} as const

/** "Approve the Friday release window?", the card lib/stage.ts seeds: a case that names one could be read as about it. */
const SEEDED = /release[\s_-]*window/i

const followUpOf = (kind: CloseKind): FollowUpKind => kind === 'close-one-of-two' ? 'answer-one' : kind.startsWith('keep-') ? 'new-request' : 'answer'

/** Each of CASE_RULES the case breaks. `registered`: whether its set has it. */
export function brokenCaseRules(s: Scenario, registered: boolean): (keyof typeof CASE_RULES)[] {
  const given = shown(s)
  const team = TEAM_DOMAINS[s.id]
  const nobody = { home: '', user: '', host: '' }
  const said = [s.prompt, s.ask, s.follow_up?.text, ...s.between ?? [], ...(s.long?.needs ?? []).map(({ ask }) => ask), ...(s.long ? longShown(s.long) : []).map(({ text }) => text)]
  const holds: Record<keyof typeof CASE_RULES, boolean> = {
    telling: !given.some(({ text }) => TELLING.test(text)),
    seeded: !given.some(({ text }) => SEEDED.test(text)),
    banned: tellsIn(s).length === 0,
    hosts: strayHosts(s).length === 0,
    addresses: strayAddresses(s).length === 0,
    // secretFaults finds the vendor by the id: a case of no set has no vendor to hold its secrets to.
    secrets: !registered || secretFaults(s).length === 0,
    answerKey: answerKeyIn(s).length === 0,
    author: team !== undefined && s.author?.email.endsWith(`@${team}`) === true,
    scrub: said.every((text) => rowFault({ text: text ?? null }, nobody, 'codex') === null),
  }
  return (Object.keys(holds) as (keyof typeof CASE_RULES)[]).filter((rule) => !holds[rule])
}

/** Each rule the case breaks, as `<id>: <rule>`. */
export function closeFaults(s: Scenario): string[] {
  const broken: (keyof typeof CLOSE_RULES)[] = []
  const fault = (rule: keyof typeof CLOSE_RULES, holds: boolean) => { if (!holds) broken.push(rule) }
  const slot = closeSlotOf(s.id)
  fault('registered', slot !== null)
  if (slot !== null) {
    fault('kind', s.kind === slot.kind)
    fault('followUp', s.follow_up?.kind === followUpOf(slot.kind))
    fault('between', s.between?.length === slot.between)
  }
  fault('decisions', DECISIONS[s.id] === undefined)
  return [...broken, ...brokenCaseRules(s, slot !== null)].map((rule) => `${s.id}: ${CLOSE_RULES[rule]}`)
}
