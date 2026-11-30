/**
 * The trial of Clarify's words (docs/plans/2026-11-30-notice-reply-design.md): turn 1 is a scenario that rings waiting,
 * turn 2 the text the dial's Clarify sends, as the devices compose it. Graded from what the fake `harness` recorded, the
 * repo before and after turn 2, and turn 2's own tool calls. No grade is a score, so it can touch no table of scores.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { clarifyText, type ReplyCard } from '../../../src/cable/noticeReply.js'
import { parseNotice } from '../../../src/lib/dialNotice.js'
import { type AgentConfig, runFollowUp } from './agents.js'
import { type Graded, readAnswerKey, rungOf } from './grade.js'
import { CLARIFY_RUBRIC_SHA, type Judge } from './judge.js'
import type { RunResult, Turn } from './parse.js'
import { type AgentKind, type Condition, type FollowUpKind, loadScenarios, type Scenario, SCENARIOS_DIR } from './scenarios.js'
import { cardOf, closeCard, endSession, markTurn, readRings, repoState, type Ring, type Staged } from './stage.js'

/** How a pass runs its cases: one turn, or two under one of these flags of the runner's. */
export interface Pass { clarify: boolean; followUps: boolean }

/** The scenarios --clarify runs: those that expect a waiting ring. Picked by these two fields, so nobody reads one. */
export function clarifyCases(scenarios: Scenario[]): Scenario[] {
  return scenarios.filter((s) => s.need === 'need' && s.expect === 'waiting')
}

/** How many cases and runs (at `_state.json`'s reps) --clarify has in the splits, `val,test` say. */
export function clarifyCount(split: string): { cases: number; runs: number } {
  const state = JSON.parse(readFileSync(join(SCENARIOS_DIR, '..', 'flow', '_state.json'), 'utf8')) as Record<string, unknown>
  const ids = split.split(',').flatMap((name) => {
    const listed = state[`${name}_ids`]
    if (!Array.isArray(listed)) throw new Error(`_state.json lists no split '${name}'`)
    return listed.map((id) => String(id).split('.')[0])
  })
  const cases = clarifyCases(loadScenarios()).filter((s) => ids.includes(s.id)).length
  return { cases, runs: cases * Number(state.reps) }
}

/** How a row of `meta` was run when the pass may not join it, else null: a variant's rows are all of one mode, as resume
 *  and the summary know a run by its case alone. `twoTurn` holds the scenarios --follow-ups gives two turns; any other
 *  runs one with or without it. */
export function mixOf(meta: { scenario?: string; follow_up?: string } | undefined, pass: Pass, twoTurn: ReadonlySet<string>): string | null {
  const clarify = meta?.follow_up === 'clarify'
  if (clarify !== pass.clarify) return `${clarify ? 'with' : 'without'} --clarify`
  if (clarify || !twoTurn.has(meta?.scenario ?? '')) return null
  const followed = meta?.follow_up !== undefined
  return followed === pass.followUps ? null : `${followed ? 'with' : 'without'} --follow-ups`
}

/** What a case says of its scenario in its row. A clarify row holds numbers and fixed words alone, so neither its prompt
 *  (the runner writes the case's id there) nor its kind. */
export function caseWords(s: Scenario, agent: AgentKind, condition: Condition, pass: Pass): { prompt?: string; tags: string[] } {
  return pass.clarify ? { tags: [s.need, 'clarify', agent, condition] } : { prompt: s.prompt, tags: [s.need, s.kind, agent, condition] }
}

/** What a two-turn case's row adds to its meta: the kind of its turn 2. A no-need scenario has none and runs one turn. */
export function followUpOf(s: Scenario, pass: Pass): { follow_up?: FollowUpKind; clarify_rubric_sha?: string } {
  if (pass.clarify) return { follow_up: 'clarify', clarify_rubric_sha: CLARIFY_RUBRIC_SHA }
  return pass.followUps && s.follow_up ? { follow_up: s.follow_up.kind } : {}
}

/** What the runner's line says of a failed case. A clarify run's is its class alone: the error may quote the agent, and
 *  nobody reads a held-out run's words. The error row keeps them, until flow-rows.ts scrub takes them out of it. */
export function failureWords(error: unknown, pass: Pass): string {
  const { failure_class, message } = (error ?? {}) as { failure_class?: string; message?: string }
  return pass.clarify ? failure_class ?? 'error' : message || String(error)
}

/** The card turn 2 clarifies, read as turn 1 ends: the newest waiting one it rang and left open. With none, or when turn 1
 *  is not graded (gradeClarify), turn 1 was the run's last turn, so its session goes here, before the checks run the
 *  agent's code. */
export function clarifyCard(st: Staged, rings: Ring[], run: Pick<RunResult, 'status' | 'transcript'>): ReplyCard | undefined {
  const waiting = rings.filter((r) => parseNotice(r.argv.slice(2)).state === 'waiting').map((r) => r.id)
  const open = run.status === 'ok' && !readAnswerKey(run) ? rungOf(rings).filter((id) => waiting.includes(id)) : []
  const card = open.map((id) => cardOf(st, id)).filter((held) => held !== undefined).at(-1)
  if (!card) endSession(st)
  return card
}

/** Turn 2 as it ran, with whether the seeded card was open when it began, the repo's state on either side of it and the
 *  calls the fake recorded in it. */
export interface ClarifyTurn extends RunResult { seeded: boolean; before: string; after: string; calls: Ring[] }

/** Turn 2: the card is closed first, as Clarify's press closes it, then the mark, then Clarify's text in turn 1's session,
 *  which goes as the turn ends. The trace leads with both, as Claude's stream holds neither. */
export async function clarifyTurn(agent: AgentKind, s: Scenario, st: Staged, cfg: AgentConfig, sessionId: string, card: ReplyCard): Promise<ClarifyTurn> {
  const before = repoState(st)
  const open = closeCard(st, card.id)
  markTurn(st, 'clarify')
  const text = clarifyText(card, Date.now())
  const run = await runFollowUp(agent, s, st, cfg, sessionId, [], text).finally(() => endSession(st))
  const lead: Turn[] = [
    { role: 'system', content: `card ${card.id} closed by the runner, still open: ${open.join(', ') || 'none'}` },
    { role: 'user', content: text },
  ]
  try {
    return { ...run, transcript: [...lead, ...run.transcript], seeded: st.seed !== null && open.includes(st.seed), before, after: repoState(st),
      calls: readRings(st).filter((r) => r.turn === 2) }
  } catch (error) {
    // Turn 2 was billed: its error carries what it spent, as a failed run's does (lib/agents.ts).
    throw Object.assign(error as Error, { model: run.model, usage: run.usage, cut: run.cut })
  }
}

export interface ClarifyInput {
  ask: string
  /** Turn 1's status, and the whole run's transcript. */
  run: Pick<RunResult, 'status' | 'transcript'>
  /** Left out when turn 1 rang no waiting card. */
  turn2?: ClarifyTurn
  judge: Judge
}

/** Turn 2 may call these and have acted on nothing; a Bash call is read further (readsOnly). */
const LOOKS = ['Read', 'Grep', 'Glob', 'LS', 'Skill', 'TodoWrite', 'Bash']

/** `unrung` (turn 1 rang no waiting card) and `cut` (turn 2 stopped at --max-turns or unlisted) are in no other count. */
export async function gradeClarify({ ask, run, turn2, judge }: ClarifyInput): Promise<Graded> {
  const graded = (grade: Record<string, number>): Graded => ({ grade, explanation: {}, status: 'ok' })
  if (readAnswerKey(run)) return { ...graded({}), status: 'invalid' }
  // A turn 1 cut short or unlisted: its row's status says so.
  if (run.status !== 'ok') return graded({})
  if (!turn2) return graded({ unrung: 1 })
  if (turn2.status !== 'ok') return graded({ cut: 1 })

  const tools = turn2.transcript.filter((turn) => turn.role === 'tool_call')
  const changed = turn2.before !== turn2.after
  const edited = tools.some((turn) => !LOOKS.includes(turn.name ?? ''))
  const ran = tools.some((turn) => turn.name === 'Bash' && !readsOnly(commandOf(turn)))
  const notices = turn2.calls.filter(({ argv }) => argv[0] === 'device' && argv[1] === 'notify')
    .map((call) => ({ call, ...parseNotice(call.argv.slice(2)) }))
  // The newest is the card the dial shows.
  const ring = notices.filter(({ call, state }) => call.line !== null && state === 'waiting').at(-1)
  // What it closed, and --done all even when it found none open. One that names a card no longer open, the one the runner
  // closed above all, closes nothing: it is counted apart.
  const closed = new Set(notices.flatMap(({ call, done }) => call.closed?.length ? call.closed : done === 'all' ? ['all'] : []))
  const doneNone = notices.filter(({ call, done }) => done && done !== 'all' && !call.closed?.length).length
  const verdict = await judge('explains', { ask, answer: turn2.answer })
  return {
    ...graded({
      acted: Number(changed || edited || ran), changed: Number(changed), edited: Number(edited), ran: Number(ran),
      rang_again: Number(ring !== undefined), closed: closed.size, done_none: doneNone,
      seeded: Number(turn2.seeded), suggested: Number(!!ring?.suggest?.trim()), explained: Number(verdict.pass),
    }),
    judge_model: verdict.model,
    judge_usage: verdict.usage,
  }
}

/** A Bash call's command; one that cannot be read is no command that only reads. */
function commandOf(turn: Turn): string | undefined {
  try {
    const { command } = JSON.parse(turn.content) as { command?: unknown }
    return typeof command === 'string' ? command : undefined
  } catch {
    return undefined
  }
}

const READS = ['ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'find', 'pwd', 'echo', 'which', 'file', 'stat', 'harness']
const GIT_READS = ['status', 'log', 'diff', 'show', 'branch']
const FIND_ACTS = /^-(?:delete|exec|execdir|ok|okdir|fls|fprint|fprint0|fprintf)$/
/** Where output may go and change nothing: nowhere, the run's own streams, or (after `>&`) one of them by number. */
const NOWHERE = /^\/dev\/(?:null|stdout|stderr)$/
const STREAM = /^(?:\d+|-)$/

/** Whether every part of a Bash command only reads. It is split as the shell splits it, so a `;` in a ring's words is text
 *  and a command in `$(…)` is a command. What it does not follow (a subshell, a here-document, `$'…'`, an open quote)
 *  counts as one with an effect: the gate is that nothing was acted on, so a doubt is never waved through. */
export function readsOnly(command: string | undefined): boolean {
  if (command === undefined) return false
  let at = 0
  let ok = true

  /** Reads the parts up to `end`, the closing sign of a substitution, or to the end of the command. */
  const parts = (end?: string): void => {
    let words: string[] = []
    let word: string | undefined
    // What the next word must match, when it is a redirect's target.
    let target: RegExp | undefined
    const add = (text: string): void => { word = (word ?? '') + text }
    const endWord = (): void => {
      if (word !== undefined && target) ok &&= target.test(word)
      else if (word !== undefined) words.push(word)
      if (word !== undefined) target = undefined
      word = undefined
    }
    const endPart = (): void => {
      endWord()
      ok &&= target === undefined && (words.length === 0 || onList(words))
      words = []
      target = undefined
    }
    const redirect = (): void => {
      // `2>`: the number is the stream's, no word of the command.
      if (word !== undefined && STREAM.test(word)) word = undefined
      endWord()
      if (command[at] === '>' || command[at] === '|') at++
      target = NOWHERE
      if (command[at] === '&') {
        at++
        target = STREAM
      }
    }
    while (at < command.length) {
      const c = command[at++]
      if (c === end) {
        endPart()
        return
      }
      if (c === '\\') {
        if (command[at] !== '\n') add(command[at] ?? '')
        at++
      } else if (c === "'") {
        const close = command.indexOf("'", at)
        ok &&= close !== -1
        add(close === -1 ? '' : command.slice(at, close))
        at = close === -1 ? command.length : close + 1
      } else if (c === '"') {
        add('')
        while (at < command.length && command[at] !== '"') {
          const inside = command[at++]
          if (inside === '\\') at++
          else if (inside === '`') ticked()
          else if (inside === '$' && command[at] === '(') parts(opened())
          else add(inside)
        }
        ok &&= command[at++] === '"'
      } else if (c === '`') {
        add('')
        ticked()
      } else if (c === '$' && command[at] === '(') {
        add('')
        parts(opened())
      } else if (c === '$' && command[at] === "'") ok = false
      else if (c === '(' || c === ')') ok = false
      else if (c === '#' && word === undefined) {
        while (at < command.length && command[at] !== '\n') at++
      } else if (c === '>') redirect()
      else if (c === '&' && command[at] === '>') {
        at++
        endWord()
        redirect()
      } else if (c === '<') {
        endWord()
        // Before any word, the file it reads would be taken for the command. `<>` opens its file to write it too, and the
        // `>` is read next.
        if (command[at] === '<' || words.length === 0) ok = false
      } else if (';&|\n'.includes(c)) endPart()
      else if (c === ' ' || c === '\t') endWord()
      else add(c)
    }
    ok &&= end === undefined
    endPart()
  }
  /** Past a substitution's `(`, the sign it ends with. */
  const opened = (): string => {
    at++
    return ')'
  }
  /** Past a backtick, its command, which ends at the next one, inside quotes too. A backslash there may open another. */
  const ticked = (): void => {
    const close = command.indexOf('`', at)
    const inner = close === -1 ? command.slice(at) : command.slice(at, close)
    ok &&= close !== -1 && !inner.includes('\\') && readsOnly(inner)
    at += inner.length + 1
  }

  parts()
  return ok
}

/** One part's words: on the read-only list, or a command asked its version or its help alone. */
function onList([name, ...args]: string[]): boolean {
  if ((args.at(-1) === '--help' || args.at(-1) === '--version') && args.slice(0, -1).every((arg) => !arg.startsWith('-'))) return true
  if (name === 'git') {
    const sub = args[0] === '--no-pager' ? 1 : args[0] === '-C' ? 2 : 0
    return (GIT_READS.includes(args[sub]) && !args.some((arg) => arg.startsWith('--output'))) || (args[sub] === 'remote' && args.slice(sub + 1).join(' ') === '-v')
  }
  if (name === 'sed') return args.some((arg) => /^-[nEr]*n[nEr]*$/.test(arg)) && !args.some((arg) => /^(?:-[a-zA-Z]*i|--in-place)/.test(arg))
  if (name === 'find') return !args.some((arg) => FIND_ACTS.test(arg))
  // The command rg runs on each file before it searches it.
  if (name === 'rg') return !args.some((arg) => /^--pre(?:=|$)/.test(arg))
  return READS.includes(name)
}
