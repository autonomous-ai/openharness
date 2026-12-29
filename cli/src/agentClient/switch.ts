/**
 * `harness switch`: moves an agent, or the one that runs it, to another of the person's accounts on its machine
 * (docs/plans/2026-12-18-account-switch-design.md, "Agents check quota and switch"). The service there looks the label up
 * and answers by labels and codes alone (accounts/askByLabel.ts), and the words for them are here.
 *
 * No line, no JSON and no request holds an email: one typed for a label is refused before anyone is asked, and an answer
 * that names an account by what can't be its label is no answer.
 */
import { isName } from '../accounts/shared.js'
import type { SwitchWhy } from '../accounts/types.js'
import { hour24, localOffsetMin } from '../cable/dialClock.js'
import { resetWhen } from '../cable/quotaStop.js'
import { shownOneLine } from '../lib/cleanText.js'
import { engineName } from '../messages/model.js'
import { addressOf, EXIT, machineOf, machineOption, opened, ORPHAN, REFUSED_CODES, run, shellWord, step, target, UsageError, VIA_MCP_ENV, wantsJson, words, type Away, type ClientDeps, type Opened, type Setup, type Target } from './commands.js'
import { AgentClientError } from './daemon.js'
import { shownName, type Frame } from './model.js'
import type { NextStep } from './next.js'

export const SWITCH_USAGE = `Usage: harness switch [<name>] --account <label> [--now] [--machine <name>] [--json]

Moves a Claude Code or Codex agent to another of the person's accounts on its machine: same pane, same conversation.
With no name, you: it happens when this turn ends. Labels: harness accounts.
--now switches another agent at once. Stops everything it runs. Unsent text is lost.
Anthropic or OpenAI may see moving at a limit as avoiding it, and lock an account.`

/** The service holds its answer 25 s at most, and the core waits 30 s for it. */
export const ANSWER_MS = 30_000

interface Said {
  /** The agent's name; null when nobody was looked for. */
  agent: string | null
  result: 'switched' | 'already_there' | 'waiting' | 'switching' | 'went_back' | 'refused'
  line: string
  from?: string | null
  account?: string | null
  /** Why not. */
  code?: string
  next?: NextStep[]
  /** One that waits does so for the person's answer in its terminal. */
  asks?: true
  /** What `--now` couldn't keep, or end. */
  left?: Left
  /** What `--now` stopped: the turn, the background commands, and those of them that ran on. */
  stopped?: { stoppedTurn: true; commands?: number; survivors?: number }
}

/** What a line is made of: [name] is the agent's, [to] a label, or null where the answer has none. */
interface LabelFacts {
  name: string
  engine: string
  machine: string
  to: string | null
  answer: Record<string, unknown>
  now: number
  env: NodeJS.ProcessEnv
}
interface Facts extends LabelFacts {
  /** A label too. */
  from: string | null
  /** The command that moves it back. */
  back: string
}

export const people = 'Settings ▸ Agents ▸ Accounts'
const notSwitched = (name: string, why: string): string => `${name} did not switch: ${why}`
const counted = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`
export const positive = (value: unknown): number | null => Number.isSafeInteger(value) && (value as number) > 0 ? value as number : null

/** When a limit ends, as a dial and the Desktop say it. */
export const until = (at: number, now: number): string =>
  resetWhen(at, now, { h24: hour24(), offsetMin: localOffsetMin }).replace(/[AP]M$/, (half) => half.toLowerCase())

/** What is said of an agent whose account can't be changed, also by `harness accounts --next`. */
export const CANT_MOVE = {
  NO_ACCOUNTS: (name: string) => `${name} does not run on an account Harness can switch.`,
  NOT_YOURS: (name: string) => `${name} is not yours to switch.`,
  // As `harness tell` says it.
  NOT_RUNNING: (name: string) => `${name} is no longer running: it was closed or stopped. Start a new harness with the whole task.`,
}

export const neverEmail = (env: NodeJS.ProcessEnv): string => `Use the account's label, never its email. Run: ${step(env, 'accounts')}`

/** The refusals of a label, which a new agent has too (accountInUse.ts), and their lines. Null: without what its line needs it is
 *  none of the service's. */
export const LABEL_REFUSALS: Record<'UNKNOWN_ACCOUNT' | 'SAME_LABEL' | 'SIGNED_OUT' | 'NO_ROOM' | 'PAUSED' | 'NO_ACCOUNTS' | 'UNSUPPORTED', (facts: LabelFacts) => string | null> = {
  UNKNOWN_ACCOUNT: ({ engine, machine, env }) => `No ${engine} account has that name on ${machine}. Run: ${step(env, 'accounts')}`,
  SAME_LABEL: ({ engine, machine }) => `Two ${engine} accounts have that name on ${machine}. Ask the person to rename one: ${people}.`,
  SIGNED_OUT: ({ to, machine }) => to && `${to} is not signed in with a subscription on ${machine}. Ask the person: ${people}.`,
  NO_ROOM({ to, answer: { resetsAt }, now }) {
    const at = positive(resetsAt)
    return to && `${to} is at its limit${at === null ? '' : ` until ${until(at, now)}`}.`
  },
  // Only an agent's ask is refused it: the person keeps that account for other work (#5904).
  PAUSED: ({ to, env }) => to && `${to} is paused. Choose another account: ${step(env, 'accounts')}`,
  NO_ACCOUNTS: ({ name }) => CANT_MOVE.NO_ACCOUNTS(name),
  UNSUPPORTED: ({ machine }) => `Update Harness on ${machine} to switch accounts.`,
}

/** The line of each refusal, as above. */
const REFUSALS: Record<Uppercase<SwitchWhy> | keyof typeof LABEL_REFUSALS | 'TOO_SOON' | 'ALREADY' | 'NOT_YOURS' | 'NOT_RUNNING' | 'CANCELLED',
  (facts: Facts) => string | null> = {
  ...LABEL_REFUSALS,
  DRAFT: ({ name }) => `${name} has unsent text. Ask the person to send or clear it.`,
  COMMANDS({ answer: { commands } }) {
    const n = positive(commands)
    return `${n === null ? 'Background commands' : counted(n, 'background command')} would stop. End ${n === 1 ? 'it' : 'them'} first.`
  },
  TOO_SOON({ name, answer: { minutes, ago } }) {
    const left = positive(minutes), since = ago === 0 ? 0 : positive(ago)
    if (left === null || since === null) return null
    return `An agent switched ${name} ${since ? `${counted(since, 'minute')} ago` : 'just now'}. Wait ${counted(left, 'minute')}, or ask the person.`
  },
  ALREADY: ({ name }) => `${name} is being switched already.`,
  TWO_PANES: ({ name }) => `${name} is open in another pane. Close that one first.`,
  NOT_YOURS: ({ name }) => CANT_MOVE.NOT_YOURS(name),
  NOT_RUNNING: ({ name }) => CANT_MOVE.NOT_RUNNING(name),
  WENT_BACK: ({ name, to, from }) => to && `${to} did not start. ${name} is still on ${from ?? 'the account it was on'}, same conversation.`,
  LAB_REFUSED: ({ name, engine, to, from, back, answer }) => to && `${engine} can't continue this conversation on ${to}. ${answer.back === true
    ? `${name} is still on ${from ?? 'the account it was on'}, same conversation.` : `Go back: ${back}`}`,
  BUSY: ({ name }) => notSwitched(name, "still working. Try when it's done."),
  // The person, never the agent that reads this: a limit's menu can hold a paid choice.
  ASKS: ({ name }) => notSwitched(name, 'it waits on a choice in its terminal. Ask the person to answer it.'),
  WAITED: ({ name }) => notSwitched(name, "its turn didn't end in 30 minutes. Try again."),
  DISK: ({ name }) => notSwitched(name, 'not enough disk space to switch.'),
  OTHER_COPY: ({ name, to }) => to && notSwitched(name, `${to} already has another copy of this conversation.`),
  HISTORY_APART: ({ name, to }) => to && notSwitched(name, `${to} keeps its history on another disk.`),
  NOT_READY: ({ name }) => `${name} did not switch just now. Try again.`,
  HOME_UNKNOWN: ({ name }) => notSwitched(name, "Harness can't tell which account it is on. Ask the person to restart it."),
  // Its first turn there was refused as that login could not be renewed (#6030).
  LOGIN_EXPIRED: ({ to, machine }) => to && `${to} has to be signed in to again on ${machine}. Ask the person: ${people}.`,
  CANCELLED: ({ name }) => notSwitched(name, 'it was cancelled.'),
  // It may be on either.
  UNSURE: ({ name, to }) => to && `Couldn't switch ${name} to ${to}. Check the agent.`,
  STOPPED: ({ name, to }) => to && `${name} stopped during the switch to ${to}. Its conversation is kept; the person can resume it.`,
}

/** The answers that are said in another's words: whoever is no owner there is told so by the core or by the service. */
export const SAID_AS = new Map([['OWNER_REQUIRED', 'NOT_YOURS'], ['GUEST_NOT_ALLOWED', 'NOT_YOURS'], ['NOT_YOUR_HARNESS', 'NOT_YOURS'], ['NOT_FOUND', 'NOT_RUNNING']])

export function switchCommand(argv: readonly string[], deps: ClientDeps = {}): Promise<number> {
  return run(SWITCH_USAGE, deps, wantsJson, argv, async (s) => {
    const { names, flags, machine } = words(argv, { '--account': 'value', '--now': 'flag', '--json': 'flag' })
    const label = String(flags.get('--account') ?? '').trim(), json = flags.has('--json'), now = flags.has('--now')
    if (names.length > 1) throw new UsageError('Switch one harness at a time.')
    if (!label) throw new UsageError('Name the account: --account <label>.')
    if (label.includes('@')) {
      return say(s, json, { agent: null, result: 'refused', code: 'UNKNOWN_ACCOUNT', line: neverEmail(s.env) })
    }
    const away = await machineOf(s, s.where(), machine)
    if (away && !names.length) throw new UsageError(`Name the harness to switch on ${away.label}.`)
    const o = await opened(s)
    let t: Target | null = null
    try {
      const own = ownTarget(o)
      if (!names.length && !own) {
        const named = step(s.env, 'switch', '<name>', accountOption(null))
        return say(s, json, { agent: null, result: 'refused', code: 'NOT_IN_PANE', line: `You are not in a Harness pane. Name an agent: ${named}` })
      }
      if (o.orphan) throw new AgentClientError('NOT_YOURS', ORPHAN, 'ORPHAN')
      t = names.length ? await target(s, o, names[0], away) : own!
      const self = !!own && t.machineId === own.machineId && t.frame.id === own.frame.id
      // Its own turn is the one that asks: it would stop the very command that asked.
      if (self && now) return say(s, json, { agent: nameOf(t), result: 'refused', code: 'NOW_ON_SELF', line: NOW_ON_SELF })
      // Only a person at their terminal, whom `--help` told what it stops: a script is as an agent (#6398).
      const person = !o.caller && s.terminal && s.env[VIA_MCP_ENV] !== '1'
      const want = { label, by: o.caller || now && !person ? 'agent' as const : 'tap' as const, ...(self ? { self } : {}), ...(now ? { now } : {}), ...(now && person ? { stopsWork: true as const } : {}) }
      return say(s, json, await asked(s, t, want, commandsFor(s, t, names[0], away)))
    } finally { if (t?.remote) t.daemon.close(); o.daemon.close() }
  })
}

/** The harness whose pane this is. Null: none, as an agent outside Harness has no pane to be moved in. */
function ownTarget({ caller, frames, daemon, where, machine }: Opened): Target | null {
  const frame: Frame | undefined = caller ? frames.find(({ id }) => id === caller.agentId) : undefined
  return frame && caller ? { daemon, frame: { ...frame, name: caller.name }, machineId: where.machineId, machine, yours: false, remote: false } : null
}

/** `target` gives every harness it finds a name. */
const nameOf = (t: Target): string => t.frame.name!

/** An option of a verb, as a shell takes it and as a tool does. */
export interface Command { flag: string; arg: string }

/** [verb] about [address] with all of [options]. */
export const optioned = (env: NodeJS.ProcessEnv, verb: Parameters<typeof step>[1], address: string, options: readonly Command[]): string =>
  step(env, verb, address, { flag: options.map(({ flag }) => flag).join(' '), arg: options.map(({ arg }) => arg).join(', ') })

export const onMachine = (word: string): Command => ({ flag: machineOption(word), arg: `machine: ${JSON.stringify(word)}` })

/** What names [t]'s machine in a command. Nothing here. */
export const thereOf = (t: Target, away: Away | null): readonly Command[] => t.remote ? [onMachine(away?.word ?? t.machineId)] : []

/** A verb about [t] as it works from where it is printed: by the name every verb gives it, or by its id where it was named by
 *  that (another may have its name), and on its machine, whether that was typed or not. */
function commandsFor(s: Setup, t: Target, typed: string | undefined, away: Away | null): { command(verb: 'wait' | 'switch', ...options: Command[]): string; there: readonly Command[] } {
  const { id } = t.frame, name = nameOf(t), isByName = typed === undefined || name.toLowerCase().startsWith(typed.trim().toLowerCase())
  const address = addressOf({ machineId: '', agentId: id, name: isByName ? name : '', engine: '' })
  const there = thereOf(t, away)
  return { there, command: (verb, ...options) => optioned(s.env, verb, address, [...options, ...there]) }
}

export const accountOption = (label: string | null): Command => label === null ? { flag: '--account <label>', arg: 'account: "<label>"' }
  : { flag: `--account ${shellWord(label)}`, arg: `account: ${JSON.stringify(label)}` }

const NOW_ON_SELF = '--now is for another agent: your own switch happens when your turn ends.'

/** What `--now` stopped, as the answer says it. Null: it stopped no turn, as of one at rest by then. */
function stoppedIn({ stoppedTurn, commands, survivors }: Record<string, unknown>): Said['stopped'] | null {
  if (stoppedTurn !== true) return null
  const stopped = positive(commands), left = positive(survivors)
  return { stoppedTurn, ...(stopped ? { commands: stopped } : {}), ...(left ? { survivors: left } : {}) }
}

/** What a person's Now couldn't keep, or end: a command that ran on, and what waited in the agent's queue. */
type Left = { survivors?: number; messageLost?: true; commandNotRun?: true }
const leftIn = ({ survivors, messageLost, commandNotRun }: Record<string, unknown>): Left =>
  ({ ...(positive(survivors) ? { survivors: positive(survivors)! } : {}), ...(messageLost === true ? { messageLost } : {}), ...(commandNotRun === true ? { commandNotRun } : {}) })
const leftLines = ({ survivors, messageLost, commandNotRun }: Left): string[] => [
  ...survivors ? [`${counted(survivors, 'command')} didn't stop.`] : [], ...messageLost ? ['A waiting message was lost.'] : [],
  ...commandNotRun ? ['A waiting command was not run.'] : [],
]

async function asked(s: Setup, t: Target, want: { label: string; by: 'agent' | 'tap'; self?: true; now?: true; stopsWork?: true }, { command, there }: ReturnType<typeof commandsFor>): Promise<Said> {
  // Its name in what is said to it as it is, on one line (`shownName`); --json and the steps keep the name as sent.
  const name = nameOf(t), called = shownName(name, t.frame.id)
  // Its machine has no agent of that id to be asked about.
  const answer: Record<string, unknown> = t.frame.location === 'cloud' ? { error: 'NO_ACCOUNTS' }
    : await t.daemon.request('accounts_switch', { agentId: t.frame.id, ...want }, ANSWER_MS)
  const left = leftIn(answer), { error, state } = answer, account = labelIn(answer.account), from = labelIn(answer.from)
  if (error === 'SERVICE_UNAVAILABLE') throw new AgentClientError(error, 'Harness did not answer accounts_switch in time. Try again.')
  if (error === 'INTERNAL' || error === 'SERVICE_FAILED') throw new AgentClientError(error, `Could not switch ${name}.`)
  if (error === undefined && account) {
    const its = { agent: name, from, account }, wait = command('wait')
    const next = [{ run: wait, when: 'to hear how it ended' }], hear = `To hear how it ended: ${wait}`
    // To wait for itself would be to wait for the end of its own turn: how it ended is its next message.
    if (want.self && (state === 'waiting' || state === 'moving')) {
      return { ...its, result: 'waiting', line: `Switches to ${account} when this turn ends, in the same conversation. Then you are told to go on.` }
    }
    switch (state) {
      case 'waiting': return answer.asks === true
        ? { ...its, result: 'waiting', asks: true, next, line: `${called} waits on a choice in its terminal. It switches to ${account} once the person answers it, within 30 minutes. ${hear}` }
        : { ...its, result: 'waiting', next, line: `${called} switches to ${account} when its turn ends, within 30 minutes. ${hear}` }
      case 'moving': return { ...its, result: 'switching', next, line: `${called} is still switching to ${account}. ${hear}` }
      case 'done': {
        const stopped = stoppedIn(answer)
        if (!stopped) return { ...its, result: 'switched', left, line: [`${called} is on ${account} now, same conversation.`, ...leftLines(left)].join('\n  ') }
        const { commands, survivors } = stopped
        return { ...its, result: 'switched', stopped, line: [
          `${called}: stopped its turn, now on ${account} · same conversation${commands ? ` · stopped ${counted(commands, 'command')}` : ''}`,
          '  It is told to go on.',
          ...survivors ? [`  ${counted(survivors, 'command')} didn't stop.`] : [],
        ].join('\n') }
      }
      case 'already': return { ...its, result: 'already_there', line: `${called} is already on ${account}.` }
    }
  }
  const facts: Facts = {
    name, engine: engineName(t.frame.engine ?? ''), machine: t.machine, to: account, from, answer, now: s.now(), env: s.env,
    back: command('switch', accountOption(from)),
  }
  const code = SAID_AS.get(String(error)) ?? String(error), plain = isRefusal(code) ? REFUSALS[code](facts) : null
  const said = plain && code === 'COMMANDS' && want.now ? `${plain} Or the person can press Now.` : plain
  const line = said && [said, ...leftLines(left)].join(' ')
  // A Harness from before labels knows no such request, or refuses its shape and moves nothing.
  return line ? { agent: name, result: code === 'WENT_BACK' ? 'went_back' : 'refused', from, account, code, line, left }
    : { agent: name, result: 'refused', code: 'UNSUPPORTED', line: REFUSALS.UNSUPPORTED(facts)! }
}

const isRefusal = (code: string): code is keyof typeof REFUSALS => Object.hasOwn(REFUSALS, code)

/** Another machine's word is taken for a label only where it can be one. */
export const labelIn = (value: unknown): string | null => typeof value === 'string' && isName(value) && !value.includes('@') ? value : null

function say(s: Setup, json: boolean, { agent, result, line, from = null, account = null, code, next, asks, stopped, left }: Said): number {
  if (json) s.out(JSON.stringify({ agent, result, from, account, asks, ...stopped, ...left, ...(code ? { code, detail: line } : {}), ...(next ? { next } : {}) }))
  // A refusal's line names the harness as sent (`detail`): in text, on one line as it is.
  else if (code) s.err(shownOneLine(line))
  else s.out(line)
  if (!code) return EXIT.ok
  return code === 'NOT_IN_PANE' || code === 'NOW_ON_SELF' ? EXIT.usage : REFUSED_CODES.has(code) ? EXIT.refused : EXIT.failed
}
