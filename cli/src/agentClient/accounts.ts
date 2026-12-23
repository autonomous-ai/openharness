/**
 * `harness accounts`: the person's Claude Code and Codex accounts on each of their machines, by their labels: what is left
 * of each, and which harnesses run on it. `--next`: the one an agent would be switched to now
 * (docs/plans/2026-12-18-account-switch-design.md, "Agents check quota and switch").
 *
 * The answer is each machine's service's (accounts/labels.ts), and another machine's is data: every field is read by itself,
 * and one that names an account by what can't be its label is no answer. So nothing else of an account is ever printed.
 */
import { AGENTS_MAX, type LabelledAccount, type LabelledWindow } from '../accounts/labels.js'
import { fields, switchesAgents } from '../accounts/shared.js'
import type { AccountEngine } from '../accounts/types.js'
import { replyAge } from '../cable/noticeReply.js'
import { QUOTA_LIMIT } from '../cable/quotaStop.js'
import { AuthSessionError, readAuthSession } from '../lib/authSession.js'
import { shownOneLine } from '../lib/cleanText.js'
import { resolveNewMachine, type NewMachine } from '../lib/newCommand.js'
import { engineName } from '../messages/model.js'
import { addressOf, EXIT, list, machineOf, named, opened, PS_MACHINES_MAX, run, target, UsageError, wantsJson, words, yoursOn, type Away, type ClientDeps, type Opened, type Setup, type Target } from './commands.js'
import { AgentClientError, type Daemon } from './daemon.js'
import { clip, matching, type Frame } from './model.js'
import { formatNext, type NextStep } from './next.js'
import { accountOption, ANSWER_MS, CANT_MOVE, CODEX_STAYS, labelIn, onMachine, optioned, people, positive, SAID_AS, startOn, until } from './switch.js'

/** What to do about a quota, and when. An agent reads it here once it needs it, so no prompt grows; the skill has the same
 *  words (plugins/harness/skills/harness/SKILL.md). */
const GUIDE = `Before heavy work:    harness accounts. Yours has no room: harness switch --account <label>, then end your turn.
An agent at a limit:  with Switch accounts automatically on, it moves to the account whose limit resets soonest, and
                      carries on. Else harness wait and harness watch say so, and harness accounts --next claude
                      --for <name> names that account: harness switch <name> --account <label>. Never back and forth.
Every account spent:  harness accounts --next claude says the first reset. Tell the person, or come back then: switch
                      the agent to that account, or, if it is on it already, harness tell <name> -- go on
Paused:               harness accounts says paused. The person keeps it for other work: never choose it.
Codex:                its agents stay on their account, for now. At a limit, harness accounts --next codex --for <name>,
                      then a new one there: harness new codex --account <label> --name <name> -- <task>
Several agents:       spread them, never all on one account. Short work goes first to the one with room that resets
                      soonest, as what is left there is lost; long work to the one with the most left, of the week too:
  harness accounts
    Work       5h 35% used, resets 3:45 pm · week 58% used, resets Mon 9:00 am
    Personal   5h 10% used, resets 6:10 pm · week 12% used, resets Thu 8:00 am
  harness new claude --account Work --name typos -- Fix the typos in README.md
  harness new claude --account Personal --name api-tests -- Write tests for every route in api/
  harness wait typos,api-tests
    api-tests: needs the person · at its 5-hour limit on Personal, resets 6:10 pm
  harness switch api-tests --account Work`

export const ACCOUNTS_USAGE = `Usage: harness accounts [--machine <name>] [--json]
       harness accounts --next <claude|codex> [--for <name>] [--machine <name>] [--json]

The Claude Code and Codex accounts on your machines, by the person's own labels: how much of the 5-hour and the weekly
limit is used, when each resets, and which harnesses run on each.
--next: the account to go to now, for the harness --for names, else for you, or for a new one. It moves nothing and
keeps no place. With none that has room it says the first reset, and exits 1.

${GUIDE}`

/** How long a machine has, its line and its list: its service may read for 5 s before it answers (services/accounts.ts
 *  `LABELS_WAIT_MS`). */
const MACHINE_MS = 10_000
/** A reading older than this says its age. */
const OLD_MS = 10 * 60_000
/** The last moment a Date holds. */
const TIME_MAX = 8.64e15

interface EngineAccounts { engine: AccountEngine; accounts: LabelledAccount[] }

/** A harness whose last turn ended on a limit that still stands, with no switch on its way. */
interface Standing {
  id: string
  engine: AccountEngine
  /** As every verb takes it. */
  address: string
  window: '5h' | 'week' | 'model'
  model: string | null
  resetsAt: number | null
  /** The account a switch would take. Null: none, or none that can be one. */
  next: string | null
  /** The account it stands on, by label. Null: not known. */
  account: string | null
}

type State = 'ok' | 'unreachable' | 'unsupported' | 'refused' | 'failed' | 'not_asked'

/** A machine as it is told. `engines`: it answered. `detail`: why not. */
interface Told { machine: string; current: boolean; state: State; detail?: string; engines?: EngineAccounts[] }

/** The same, with what the next step is made of. [word]: what `--machine` takes for it, null for this one. */
interface Asked { told: Told; machineId: string; word: string | null; standing: Standing[] }

export function accountsCommand(argv: readonly string[], deps: ClientDeps = {}): Promise<number> {
  return run(ACCOUNTS_USAGE, deps, wantsJson, argv, async (s) => {
    const { names, flags, machine } = words(argv, { '--next': 'value', '--for': 'value', '--json': 'flag' })
    const next = flags.get('--next'), forName = flags.get('--for') as string | undefined, json = flags.has('--json')
    if (names.length) throw new UsageError('harness accounts takes no names.')
    if (next !== undefined && !isEngine(next)) throw new UsageError('Name the engine: --next claude or --next codex.')
    if (forName !== undefined && !next) throw new UsageError('--for goes with --next.')
    // Asked for while this computer is: either can take seconds.
    const listing = machine === null && !next ? machinesOf(s) : null
    const away = await machineOf(s, s.where(), machine), o = await opened(s)
    try {
      return next ? await nextAccount(s, o, next, forName, away, json) : await allAccounts(s, o, away, listing, json)
    } finally { o.daemon.close() }
  })
}

// ── every machine ──────────────────────────────────────────────────────────────────────────────────

/** The account's own machines, or why there are none to ask. */
async function machinesOf(s: Setup): Promise<{ machines: NewMachine[]; otherMachines?: string }> {
  try { return { machines: await s.machines() } } catch (error) {
    const isOut = !readAuthSession() || error instanceof AuthSessionError && error.code !== 'UNAVAILABLE'
    return { machines: [], otherMachines: isOut ? 'sign in to Harness to see them.' : 'Harness could not list them. Try again.' }
  }
}

async function allAccounts(s: Setup, o: Opened, away: Away | null, listing: ReturnType<typeof machinesOf> | null, json: boolean): Promise<number> {
  const { caller } = o, here = away ? null : ask(s, o, { machineId: o.where.machineId, machine: o.machine, word: null }, async () => o.daemon)
  const { machines = [], otherMachines } = await listing ?? {}
  const others = machines.filter((each) => !each.current && each.machineId !== o.where.machineId)
  const there = (machineId: string, machine: string, word: string): Promise<Asked> =>
    ask(s, o, { machineId, machine, word }, () => s.open(o.where, machineId))
  const asked = await Promise.all([
    here ?? there(away!.machineId, away!.label, away!.word),
    ...others.slice(0, PS_MACHINES_MAX).map((each) => there(each.machineId, each.label, wordFor(each, machines))),
  ])
  const all = [...asked.map(({ told }) => told), ...others.slice(PS_MACHINES_MAX).map(({ label }): Told =>
    ({ machine: label, current: false, state: 'not_asked', detail: `At most ${PS_MACHINES_MAX} machines are asked at once.` }))]
  const next = caller ? nextStep(s, o, asked) : []
  s.out(json ? JSON.stringify({ you: caller?.name ?? null, machines: all, ...(otherMachines ? { otherMachines } : {}), next }, isoTimes, 1)
    : [...all.map((each) => textOf(each, caller?.name, s.now())), otherMachines && `Other machines: ${otherMachines}`, formatNext(next)].filter(Boolean).join('\n'))
  return all.some(({ state }) => state === 'ok') ? EXIT.ok : EXIT.failed
}

/** What `--machine` takes for [machine]: its name, or its id where that name is another's too, or reads as an option. */
function wordFor({ label, machineId }: NewMachine, machines: NewMachine[]): string {
  if (label.startsWith('-')) return machineId
  try { return resolveNewMachine(label, machines).machineId === machineId ? label : machineId } catch { return machineId }
}

/** One machine's accounts, over its [line], which is closed after. Who stands at a limit there is asked for an agent alone, and
 *  once the list is in: that is never kept back by it, nor lost. */
async function ask(s: Setup, o: Opened, { machineId, machine, word }: { machineId: string; machine: string; word: string | null }, line: () => Promise<Daemon>): Promise<Asked> {
  const isHere = word === null, agentId = isHere && o.caller && !o.caller.outside ? o.caller.agentId : undefined
  const got: { line?: Daemon; answer?: Record<string, unknown>; engines?: EngineAccounts[] | null; standing: Standing[] } = { standing: [] }
  let isOver = false, timer: NodeJS.Timeout | undefined, detail = `It did not answer in ${MACHINE_MS / 1000} s.`
  const read = async (): Promise<void> => {
    const daemon = got.line = await line()
    // Nobody waits for it any more, and an open line holds the process.
    if (isOver) return daemon.close()
    got.answer = await daemon.request('accounts_list', { labels: true, ...(agentId ? { agentId } : {}) }, MACHINE_MS)
    got.engines = enginesIn(got.answer, agentId)
    if (got.engines && o.caller) got.standing = (await standingOn(daemon, isHere ? o.frames : null, s.now())).filter(({ id }) => id !== agentId)
  }
  try {
    await Promise.race([read(), new Promise<void>((done) => { timer = setTimeout(done, MACHINE_MS) })])
  } catch (error) { detail = error instanceof Error ? error.message : String(error) } finally {
    isOver = true
    clearTimeout(timer)
    got.line?.close()
  }
  const { answer, engines, standing } = got, its = { machine, current: isHere }
  const told = (): Told => {
    if (engines) return { ...its, state: 'ok', engines }
    if (!answer) return { ...its, state: 'unreachable', detail }
    const { state, detail: why } = noAccounts(answer.error)
    return { ...its, state, detail: why }
  }
  return { told: told(), machineId, word, standing }
}

/** Why an answer has no accounts in it. A Harness from before labels knows no such request, or answers as the apps are, with
 *  emails: none of that is read. */
function noAccounts(error: unknown): { state: State; code: string; detail: string } {
  const code = String(error)
  if (SAID_AS.get(code) === 'NOT_YOURS') return { state: 'refused', code: 'NOT_YOURS', detail: 'its accounts are not yours to see.' }
  if (code === 'SERVICE_UNAVAILABLE' || code === 'SERVICE_FAILED' || code === 'INTERNAL') return { state: 'failed', code, detail: 'could not read its accounts. Try again.' }
  return { state: 'unsupported', code: 'UNSUPPORTED', detail: 'update Harness to see its accounts.' }
}

// ── an answer, field by field ──────────────────────────────────────────────────────────────────────

const isEngine = (value: unknown): value is AccountEngine => value === 'claude' || value === 'codex'
const time = (value: unknown): number | null => { const at = positive(value); return at !== null && at <= TIME_MAX ? at : null }
const modelIn = (value: unknown): string | null => typeof value === 'string' && QUOTA_LIMIT.test(value) ? value : null
/** Longer than the service's own line for an unknown sign-in (accounts/identity.ts). */
const UNKNOWN_LINE_MAX = 160
const STATES: ReadonlySet<unknown> = new Set<LabelledAccount['state']>(['ready', 'limited', 'signed_out', 'no_subscription', 'missing', 'unknown'])

function windowIn(value: unknown): LabelledWindow | null {
  const { usedPercent, resetsAt } = fields(value)
  return typeof usedPercent === 'number' && usedPercent >= 0 ? { usedPercent: Math.min(usedPercent, 100), resetsAt: time(resetsAt) } : null
}

/** Null: it has no label, so it is no account a tool is given. [agentId]: the one it was asked for, which alone can be on it. */
function accountIn(value: unknown, agentId?: string): LabelledAccount | null {
  const its = fields(value), label = labelIn(its.label), limited = fields(its.limited), ends = time(limited.until)
  if (label === null) return null
  // Another machine's words: on one line, shown as all such text is (`shownOneLine`), and no longer than a line its
  // service writes. Cleaned before it is judged, so one of unshown characters alone leaves the plain words.
  const unknownLine = its.state === 'unknown' && typeof its.unknownLine === 'string' ? shownOneLine(its.unknownLine) : ''
  const agents = arrayIn(its.agents).filter((name) => typeof name === 'string').slice(0, AGENTS_MAX).map(shownOneLine)
  return {
    label, state: STATES.has(its.state) ? its.state as LabelledAccount['state'] : 'unknown',
    fiveHour: windowIn(its.fiveHour), week: windowIn(its.week), readAt: time(its.readAt),
    limited: ends !== null && (limited.by === '5h' || limited.by === 'week') ? { by: limited.by, until: ends } : null,
    limitedModels: arrayIn(its.limitedModels).flatMap((each) => {
      const model = modelIn(fields(each).model), until = time(fields(each).until)
      return model !== null && until !== null ? { model, until } : []
    }),
    // A name with nothing left to show is counted with the ones not named, never kept as an empty one.
    agents: agents.filter(Boolean),
    moreAgents: (positive(its.moreAgents) ?? 0) + agents.filter((name) => !name).length, newAgents: its.newAgents === true, yours: agentId !== undefined && its.yours === true,
    ...(its.paused === true ? { paused: true as const } : {}),
    ...(unknownLine ? { unknownLine: clip(unknownLine, UNKNOWN_LINE_MAX) } : {}),
  }
}
const arrayIn = (value: unknown): unknown[] => Array.isArray(value) ? value : []

/** Null: it is no answer by labels. */
function enginesIn({ labels, engines }: Record<string, unknown>, agentId?: string): EngineAccounts[] | null {
  if (labels !== true || !Array.isArray(engines)) return null
  const all: EngineAccounts[] = []
  for (const { engine, accounts } of engines.map(fields)) {
    if (!isEngine(engine)) continue
    if (!Array.isArray(accounts)) return null
    const its = accounts.map((each) => accountIn(each, agentId))
    if (!its.every((each) => each !== null)) return null
    all.push({ engine, accounts: its })
  }
  return all
}

// ── the next step ──────────────────────────────────────────────────────────────────────────────────

/** Who stands at a limit on [daemon]'s machine and has nothing under way (accounts/events.ts). Its names come from the list of
 *  harnesses there, [frames] where that was read. Without an answer there is no next step, which is no failure. */
async function standingOn(daemon: Daemon, frames: Frame[] | null, now: number): Promise<Standing[]> {
  try {
    const answer = await daemon.request('accounts_list', { labels: true, agents: 'all' }, MACHINE_MS)
    const stands = answer.labels !== true ? [] : arrayIn(answer.agents).map(fields).filter(({ limit, switching }) => limit && !switching)
    if (!stands.length) return []
    const there = named(frames ?? await list(daemon, false))
    return stands.flatMap(({ id, limit, account }): Standing[] => {
      const { window, resetsAt, model, next } = fields(limit), frame = there.find((each) => each.id === id), ends = time(resetsAt)
      // One that has reset needs no other account, and no account helps with the rest (`other`).
      if (!frame || !isEngine(frame.engine) || (window !== '5h' && window !== 'week' && window !== 'model') || ends !== null && ends <= now) return []
      const isOne = matching(frame.name, there).length === 1
      return [{ id: frame.id, engine: frame.engine, window, model: modelIn(model), resetsAt: ends, next: labelIn(next), account: labelIn(account),
        address: addressOf({ machineId: '', agentId: frame.id, name: isOne ? frame.name : '', engine: '' }) }]
    })
  } catch { return [] }
}

/**
 * The step for one harness that stands at a limit, as the next is seen once this is taken. Of several: one that has an account
 * to go to, as only there is something to do; then one the caller started, whose work it waits for; then one on its own
 * machine; then the one that would stand there longest.
 */
function nextStep(s: Setup, o: Opened, asked: readonly Asked[]): NextStep[] {
  const [first] = asked.flatMap(({ told: { machine, current, engines }, machineId, word, standing }) => standing.map((its) => {
    const accounts = engines!.find(({ engine }) => engine === its.engine)?.accounts ?? []
    // Only an account of the list, and not one of two with a name, which `harness switch` refuses.
    const isOffered = accounts.filter(({ label }) => label.toLowerCase() === its.next?.toLowerCase()).length === 1
    return { its, accounts, machine, current, word, to: isOffered ? its.next : null, isYours: yoursOn(o, machineId, its.id) }
  })).sort((a, b) => Number(!!b.to) - Number(!!a.to) || Number(b.isYours) - Number(a.isYours) || Number(b.current) - Number(a.current)
    || (b.its.resetsAt ?? 0) - (a.its.resetsAt ?? 0))
  if (!first) return []
  const { its, accounts, machine, current, word, to } = first, there = word === null ? [] : [onMachine(word)]
  const limit = `stands at its ${its.window === '5h' ? '5-hour' : its.window === 'week' ? 'weekly' : its.model ?? 'model'} limit`, when = `it ${limit}`
  if (to && !switchesAgents(its.engine)) return [{ run: startOn(s.env, its.engine, to, there), when: `${its.address} ${limit}, and ${CODEX_STAYS}` }]
  if (to) return [{ run: optioned(s.env, 'switch', its.address, [accountOption(to), ...there]), when }]
  const reset = firstReset(accounts, its), but = accounts.some((each) => each.paused && isSignedIn(each)) ? " that isn't paused" : ''
  if (reset !== null) return [{ tell: `tell the person: every ${engineName(its.engine)} account${current ? '' : ` on ${machine}`}${but} is at its limit, first reset ${until(reset, s.now())}` }]
  return [{ run: optioned(s.env, 'accounts', '', [
    { flag: `--next ${its.engine}`, arg: `next: "${its.engine}"` }, { flag: `--for ${its.address}`, arg: `for: "${its.address.replace(/^"(.*)"$/, '$1')}"` }, ...there,
  ]), when }]
}

const isSignedIn = ({ state }: LabelledAccount): boolean => state === 'ready' || state === 'limited'

/** When the first of [accounts] has room again for a harness on [model]. Null: not all of those signed in and not paused are at
 *  a limit, or there are none: a paused one is never gone to, so its reset is nobody's, but for the harness's own [account],
 *  which goes on there once it resets. */
function firstReset(accounts: readonly LabelledAccount[], { model, account }: Pick<Standing, 'model' | 'account'>): number | null {
  const ends = accounts.filter((each) => isSignedIn(each) && (!each.paused || each.label === account)).map(({ limited, limitedModels }) =>
    Math.max(limited?.until ?? 0, ...limitedModels.filter((each) => each.model === model).map((each) => each.until)))
  return ends.length && ends.every(Boolean) ? Math.min(...ends) : null
}

// ── as text ────────────────────────────────────────────────────────────────────────────────────────

const SIGN_IN: Partial<Record<LabelledAccount['state'], string>> = {
  signed_out: 'signed out', no_subscription: 'no subscription', missing: 'folder not found', unknown: 'sign-in unknown',
}

/** What is left of an account, and what keeps agents off it. */
function leftOf({ state, fiveHour, week, readAt, limited, limitedModels, paused, unknownLine }: LabelledAccount, now: number): string {
  const used = (name: string, window: LabelledWindow | null): string =>
    window ? `${name} ${Math.round(window.usedPercent)}% used${window.resetsAt === null ? '' : `, resets ${until(window.resetsAt, now)}`}` : ''
  const windows = [used('5h', fiveHour), used('week', week)].filter(Boolean).join(' · ')
  const isRead = state === 'ready' || state === 'limited' || state === 'unknown'
  return [
    paused && 'paused',
    unknownLine ?? SIGN_IN[state],
    windows ? `${windows}${readAt !== null && now - readAt > OLD_MS ? ` (${replyAge(readAt, now)})` : ''}` : isRead && 'usage unknown',
    limited ? `Limited until ${until(limited.until, now)}` : state === 'limited' && 'Limited',
    ...limitedModels.map((each) => `${each.model} limited until ${until(each.until, now)}`),
  ].filter(Boolean).join(' · ')
}

/** Who runs on an account, as `harness ps` names them: the caller, [you], first and by that word. */
function whoOn({ agents, moreAgents, yours }: LabelledAccount, you: string | undefined): string {
  // The names are kept as shown (`accountIn`), so the caller's is looked for as shown.
  const mine = yours && you !== undefined ? agents.indexOf(shownOneLine(you)) : -1, more = yours && mine < 0 ? moreAgents - 1 : moreAgents
  const names = [...(yours ? ['you'] : []), ...agents.filter((_, i) => i !== mine).map((name) => clip(name, 32))].join(', ')
  return more > 0 ? `${names} and ${more} more` : names
}

function textOf({ machine, current, state, detail, engines }: Told, you: string | undefined, now: number): string {
  // Its machine's name and the labels on one line each (`shownOneLine`), the labels' column counted as shown.
  if (!engines) return shownOneLine(`${machine}: ${state === 'unreachable' ? 'unreachable. ' : state === 'not_asked' ? 'not asked. ' : ''}${detail}`)
  const width = Math.max(...engines.flatMap(({ accounts }) => accounts.map(({ label }) => shownOneLine(label).length)))
  return [`${shownOneLine(machine)}${current ? ' (this machine)' : ''}`, ...engines.filter(({ accounts }) => accounts.length).flatMap(({ engine, accounts }) =>
    [`  ${engineName(engine)}`, ...accounts.flatMap((each) => {
      const who = whoOn(each, you)
      return [`    ${shownOneLine(each.label).padEnd(width)}   ${leftOf(each, now)}${each.newAgents ? ' · new agents' : ''}`, ...(who ? [`      ${who}`] : [])]
    })])].join('\n')
}

/** JSON's times, for a program: each number under a name that holds one. */
const TIMES: ReadonlySet<string> = new Set(['resetsAt', 'until', 'readAt'])
const isoTimes = (key: string, value: unknown): unknown => TIMES.has(key) && typeof value === 'number' ? new Date(value).toISOString() : value

/** `2 h 5 min`, a minute at least. */
function span(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000)), hours = Math.floor(minutes / 60), days = Math.floor(hours / 24)
  const parts = days ? [[days, 'd'], [hours % 24, 'h']] : [[hours, 'h'], [minutes % 60, 'min']]
  return parts.filter(([n]) => n).map((part) => part.join(' ')).join(' ')
}

// ── --next ─────────────────────────────────────────────────────────────────────────────────────────

/** The account [forName], else the caller, would be switched to now, on the one machine it is on. */
async function nextAccount(s: Setup, o: Opened, engine: AccountEngine, forName: string | undefined, away: Away | null, json: boolean): Promise<number> {
  let t: Target | null = null, line: Daemon | null = null
  try {
    if (forName !== undefined) {
      t = await target(s, o, forName, away)
      const { location, engine: its = '' } = t.frame
      if (location === 'cloud') throw new AgentClientError('NO_ACCOUNTS', CANT_MOVE.NO_ACCOUNTS(t.frame.name!))
      if (its !== engine) throw new UsageError(`${t.frame.name} runs on ${engineName(its)}, not ${engineName(engine)}.`)
    }
    const self = !t && !away && o.caller && !o.caller.outside && o.caller.engine === engine ? o.caller : null
    const daemon = t?.daemon ?? (away ? line = await s.open(o.where, away.machineId) : o.daemon)
    const machine = t?.machine ?? away?.label ?? o.machine
    const asked = (agentId?: string) => daemon.request('accounts_list', { labels: true, next: engine, ...(agentId ? { agentId } : {}) }, ANSWER_MS)
    let answer = await asked(t?.frame.id ?? self?.agentId)
    // The caller runs on none, as with an API key: then none is left out.
    if (self && (answer.error === 'NO_ACCOUNTS' || answer.error === 'NOT_FOUND')) answer = await asked()
    const after = labelIn(answer.after), next = accountIn(answer.next), reset = fields(answer.firstReset), first = labelIn(reset.label), ends = time(reset.until)
    const isWhole = answer.labels === true && (after !== null || answer.after === null) && (next || answer.next === null)
      && (answer.firstReset === null || first !== null && ends !== null)
    if (!isWhole) throw refusalOf(answer.error, t?.frame.name ?? self?.name ?? null, machine)
    const firstReset = first !== null && ends !== null ? { account: first, resetsAt: ends, inSeconds: Math.max(0, Math.ceil((ends - s.now()) / 1000)) } : null
    // Only paused ones would have been taken.
    const paused = !next && answer.paused === true
    const said = (): string => {
      const name = engineName(engine)
      const reset = firstReset && `First reset: ${firstReset.account}, ${until(firstReset.resetsAt, s.now())}, in ${span(firstReset.resetsAt - s.now())}.`
      if (next) return `Next ${after === null ? `${name} account` : `after ${after}`}: ${next.label} · ${leftOf(next, s.now())}`
      if (paused) return [`No ${name} account to go to on ${machine}: the others are paused.`, reset].filter(Boolean).join(' ')
      if (reset) return `No ${name} account has room on ${machine}. ${reset}`
      return `No ${after === null ? '' : 'other '}${name} account is signed in on ${machine}. Ask the person to add one or sign in: ${people}.`
    }
    if (json) s.out(JSON.stringify({ machine, engine, after, next, firstReset, ...(next ? {} : { code: 'NONE_HAS_ROOM', ...(paused ? { paused: true } : {}) }) }, isoTimes, 1))
    else (next ? s.out : s.err)(shownOneLine(said()))
    return next ? EXIT.ok : EXIT.failed
  } finally {
    if (t?.remote) t.daemon.close()
    line?.close()
  }
}

/** Why nothing can be said of [name], null where nobody was asked for. */
function refusalOf(error: unknown, name: string | null, machine: string): AgentClientError {
  const code = error === 'NOT_FOUND' ? 'NOT_RUNNING' : error
  if (name !== null) {
    if (code === 'NO_ACCOUNTS' || code === 'NOT_YOURS' || code === 'NOT_RUNNING') return new AgentClientError(code, CANT_MOVE[code](name))
    if (code === 'BUSY') return new AgentClientError(code, `Could not tell which account ${name} is on. Try again.`)
  }
  const none = noAccounts(error)
  return new AgentClientError(none.code, `${machine}: ${none.detail}`)
}
