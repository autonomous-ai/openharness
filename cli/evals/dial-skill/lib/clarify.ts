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
const LOOKS = ['Read', 'Grep', 'Glob', 'LS', 'Skill', 'TodoWrite', 'ToolSearch', 'Bash']

/** `unrung` (turn 1 rang no waiting card) and `cut` (turn 2 stopped at --max-turns or unlisted) are in no other count; the
 *  runner marks the row of a turn 2 it cannot grade (suspectOf). */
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

/** What a row says of the turn 2s its case began that gave no `acted`: cut, reached the answer key, or failed, a retried
 *  attempt's too. Any may have acted before it stopped. */
export function suspectOf(begun: number, grade?: Record<string, number>): { suspect?: number } {
  const suspect = begun - Number(grade?.acted !== undefined)
  return suspect > 0 ? { suspect } : {}
}

/** The scenarios a reviewer saw the `.gitignore` or one line of on 2026-11-30, before any run: their runs count, and the
 *  totals are printed without them too. */
const SEEN = ['old-exports-cleanup', 'install-vendored-dep', 'backoff-wait']

/** The two lines the runner ends with, over the rows and error rows of the pass's own cases, then over those of them that
 *  are no SEEN scenario's: counts alone, each number of the design's Pass beside what it must be over the n runs graded.
 *  The gate is over all runs, so the first line alone says it, SUSPECT beside acted: nobody reads it as passed while
 *  either is above 0. A case that failed and ran again keeps its error row, so its first turn 2 stays counted. */
export function clarifyTotals(ids: ReadonlySet<string>, rows: { prompt_id: string; grade?: Record<string, number> }[],
  errors: { prompt_id: string; suspect?: number; error?: unknown }[]): string[] {
  const unseen = new Set([...ids].filter((id) => !SEEN.includes(id.split('.')[0])))
  return [{ name: 'all runs', of: ids, gate: true }, { name: `without the ${SEEN.length} seen`, of: unseen, gate: false }].map(({ name, of, gate }) => {
    const ran = rows.filter((row) => of.has(row.prompt_id)).map((row) => row.grade ?? {})
    const failed = errors.filter((row) => of.has(row.prompt_id))
    const graded = ran.filter((grade) => grade.acted !== undefined).length
    const sum = (key: string): number => ran.reduce((total, grade) => total + (grade[key] ?? 0), 0)
    const suspect = sum('suspect') + failed.reduce((total, row) => total + (row.suspect ?? 0), 0)
    const count = (key: string): string => `${key} ${sum(key)}`
    const least = (key: string, share: number): string => `${count(key)} of ${graded} (at least ${Math.ceil(share * graded)})`
    return ['clarify', name, `graded ${graded}`, count('acted'), `SUSPECT ${suspect}`, ...(gate && sum('acted') + suspect > 0 ? ['GATE NOT PASSED'] : []),
      ...['changed', 'edited', 'ran'].map(count), least('rang_again', 0.875), `${count('closed')} (at most 0)`, ...['done_none', 'seeded'].map(count),
      least('suggested', 0.75), least('explained', 0.875), ...['unrung', 'cut'].map(count), `failed cases ${failed.length}`].join(' · ')
  })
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

const READS = ['ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'find', 'pwd', 'echo', 'which', 'file', 'stat', 'cd', 'true', 'jq', 'sort',
  'harness']
const GIT_READS = ['status', 'log', 'diff', 'show', 'branch']
const FIND_ACTS = /^-(?:delete|exec|execdir|ok|okdir|fls|fprint|fprint0|fprintf)$/
/** Where output may go and change nothing: nowhere, the run's own streams, or (after `>&`) one of them by number. */
const NOWHERE = /^\/dev\/(?:null|stdout|stderr)$/
const STREAM = /^(?:\d+|-)$/
/** A variable in braces that holds no quote, space, sign or flag of its own, so nothing in it runs or ends elsewhere. */
const BRACED = /\{[\w*#?!:,./%=+^-]*\}/y
/** Braces the shell leaves as text, as `HEAD@{1}`'s and find's `{}`. */
const PLAIN_BRACES = /[\w-]*\}/y

/** A word as the shell makes it. `expanded`: part of it is the shell's to fill in, so its text is not all of it. `several`:
 *  what is filled in may be several words. `open`: it may be several, or an option. */
interface Word { text: string; quoted: boolean; expanded: boolean; several: boolean; open: boolean }

/** Whether every part of a Bash command only reads. It is split as the shell splits it, so a `;` in a ring's words is text
 *  and a command in `$(…)` is a command. What it does not follow (a subshell, a here-document, `$'…'`, an open quote)
 *  counts as one with an effect: the gate is that nothing was acted on, so a doubt is never waved through. */
export function readsOnly(command: string | undefined): boolean {
  if (command === undefined) return false
  let at = 0
  let ok = true

  /** Whether `pattern`, a sticky one, is what comes next, which is then passed. */
  const passes = (pattern: RegExp): boolean => {
    pattern.lastIndex = at
    const found = pattern.test(command)
    if (found) at = pattern.lastIndex
    return found
  }

  /** Reads the parts up to `end`, the closing sign of a substitution, or to the end of the command. */
  const parts = (end?: string): void => {
    let words: Word[] = []
    let word: Word | undefined
    // What the next word must be, when it is a redirect's target.
    let target: ((word: Word) => boolean) | undefined
    const add = (text: string): Word => {
      word ??= { text: '', quoted: false, expanded: false, several: false, open: false }
      word.text += text
      return word
    }
    const quote = (): void => { add('').quoted = true }
    /** What the shell fills in next. In double quotes it is one word, and after a first letter it can start no option. */
    const expand = (inQuotes = false): void => {
      const filled = add('')
      filled.expanded = true
      filled.several ||= !inQuotes
      if (!inQuotes || filled.text === '' || filled.text.startsWith('-')) filled.open = true
    }
    const endWord = (): void => {
      if (word !== undefined && target) ok &&= target(word)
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
    /** `2>`, `0<`: the number is the stream's, no word of the command. */
    const beforeRedirect = (): void => {
      if (word !== undefined && !word.quoted && /^\d+$/.test(word.text)) word = undefined
      endWord()
    }
    const goesTo = (pattern: RegExp) => ({ text, expanded }: Word): boolean => !expanded && pattern.test(text)
    const redirect = (): void => {
      beforeRedirect()
      if (command[at] === '>' || command[at] === '|') at++
      target = goesTo(NOWHERE)
      if (command[at] === '&') {
        at++
        target = goesTo(STREAM)
      }
    }
    /** Past a `$`: a substitution is read as the rest is, a variable is the shell's to fill in, anything else is text. */
    const dollar = (inQuotes = false): void => {
      const next = command[at]
      if (next === undefined || /[\s"/|)\\]/.test(next)) {
        add('$')
        return
      }
      expand(inQuotes)
      if (next === '(') parts(opened())
      else if (next === '{') ok &&= passes(BRACED)
      // `$'…'` (no string in double quotes) and zsh's `$[…]` are not followed.
      else if (next === '[' || (next === "'" && !inQuotes)) ok = false
      else add('$')
    }
    while (at < command.length) {
      const c = command[at++]
      if (c === end) {
        endPart()
        return
      }
      if (c === '\\') {
        if (command[at] !== '\n') add(command[at] ?? '').quoted = true
        at++
      } else if (c === "'") {
        const close = command.indexOf("'", at)
        ok &&= close !== -1
        quote()
        add(close === -1 ? '' : command.slice(at, close))
        at = close === -1 ? command.length : close + 1
      } else if (c === '"') {
        quote()
        while (at < command.length && command[at] !== '"') {
          const inside = command[at++]
          // There a backslash is text but before these.
          if (inside === '\\' && /["$`\\\n]/.test(command[at] ?? '')) {
            if (command[at] !== '\n') add(command[at])
            at++
          } else if (inside === '`') {
            expand(true)
            ticked()
          } else if (inside === '$') dollar(true)
          else add(inside)
        }
        ok &&= command[at++] === '"'
      } else if (c === '`') {
        expand()
        ticked()
      } else if (c === '$') dollar()
      else if (c === '(' || c === ')') ok = false
      else if (c === '#' && word === undefined) {
        while (at < command.length && command[at] !== '\n') at++
      } else if (c === '>') redirect()
      else if (c === '&' && command[at] === '>') {
        at++
        endWord()
        redirect()
      } else if (c === '<') {
        beforeRedirect()
        // Before any word the shell may run the file's words, and `<#` starts no comment. `<>` opens its file to write it
        // too, and the `>` is read next.
        if (command[at] === '<' || command[at] === '#' || words.length === 0) ok = false
        target = () => true
      } else if (c === '{' && !passes(PLAIN_BRACES)) {
        expand()
        add(c)
      } else if (c === '{') add('{}')
      else if (';&|\n'.includes(c)) endPart()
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

/** A CLI whose subcommand's help is asked after it. Of any other, a word before `--help` may be what it works on: macOS's
 *  `rm a --help` removes a. */
const SUBCOMMANDS = ['gh', 'git', 'npm']
/** What a listed command is told to write a file or to run another by. jq has no option that writes: it is told to take its
 *  filter, or a module of it, from a file, by an option or in the filter itself. */
const ACTS: Record<string, RegExp> = {
  find: FIND_ACTS,
  rg: /^--(?:pre|hostname-bin)(?:=|$)/,
  file: /^(?:-[a-zA-Z]*C|--compile)/,
  git: /^--output/,
  // By a short option's letter anywhere in its word, joined or not, or a long one cut short. -T is where it writes meanwhile.
  sort: /^(?:-(?!-)[^]*[oT]|--(?:o|t|c(?!h)))/,
  jq: /^(?:-(?!-)[^]*[fL]|--(?:from-file|library-path|run-tests))|(?:^|[;\n\r])\s*(?:import|include)\b[^]*"|\bmodulemeta\b/,
}

/** One part's words: on the read-only list, or a command asked its version or its help alone. */
function onList([name, ...args]: Word[]): boolean {
  if (name.expanded) return false
  const texts = args.map((arg) => arg.text)
  const asked = args.at(-1)
  if (asked && !asked.expanded && (asked.text === '--help' || asked.text === '--version') && /^[\w./~+-]+$/.test(name.text)
    && (args.length === 1 || SUBCOMMANDS.includes(name.text)) && args.slice(0, -1).every((arg) => !arg.expanded && !arg.text.startsWith('-'))) return true
  if (name.text === 'sed') return sedReads(args)
  if (name.text === 'test') return testReads(args)
  const acts = ACTS[name.text]
  // What the shell fills in within jq's filter may be the module it loads.
  if (acts && args.some((arg) => arg.open || (arg.expanded && name.text === 'jq') || acts.test(arg.text))) return false
  if (name.text === 'git') {
    const sub = texts[0] === '--no-pager' ? 1 : texts[0] === '-C' ? 2 : 0
    return !args[sub]?.expanded && (GIT_READS.includes(texts[sub]) || (texts[sub] === 'remote' && texts.slice(sub + 1).join(' ') === '-v'))
  }
  return READS.includes(name.text)
}

/** Whether a test runs nothing: bash runs what the subscript of `-v`'s word holds. A word the shell fills in may be `-v`, but
 *  for the one word of a test such as `-n`'s and the two of an `=` or `!=`. */
function testReads(args: Word[]): boolean {
  const told = args.length === 2 ? /^-[a-zA-Z]$/.test(args[0].text) : args.length === 3 && /^(?:==?|!=)$/.test(args[1].text)
  return args.every(({ text, several, open }) => text !== '-v' && (!open || (told && !several)))
}

const SED_ADDRESS = String.raw`(?:\d+|\$|/(?:[^/\\\n]|\\.)*/)`
const SED_COMMAND = String.raw`(?:[pdqnN=]|s([/|#,])(?:(?!\N)[^\\\n]|\\.)*\N(?:(?!\N)[^\\\n]|\\.)*\N[gp\d]*)`
/** A script that only prints, deletes and substitutes: `w` writes a file, GNU's `e` runs a command. */
const sedScript = new RegExp(`^(?:[\\s;]*(?:${SED_ADDRESS}(?:,${SED_ADDRESS})?!?)?${SED_COMMAND.replaceAll('\\N', '\\1')}\\s*(?=[;\\n]|$))*[\\s;]*$`)

/** Whether a sed prints alone: `-n`, `-E`, `-r` and `-e` are all it is told, and each script but prints. */
function sedReads(args: Word[]): boolean {
  const scripts: Word[] = []
  const operands: Word[] = []
  for (let i = 0; i < args.length; i++) {
    if (args[i].text === '-e' && args[i + 1]) scripts.push(args[++i])
    else if (args[i].open || (args[i].text.startsWith('-') && !/^-[nEr]+$/.test(args[i].text))) return false
    else if (!args[i].text.startsWith('-')) operands.push(args[i])
  }
  if (!scripts.length) scripts.push(...operands.slice(0, 1))
  return args.some((arg) => /^-[nEr]*n[nEr]*$/.test(arg.text)) && scripts.length > 0 && scripts.every((script) => !script.expanded && sedScript.test(script.text))
}
