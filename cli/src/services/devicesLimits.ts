// The agents of this computer that are at their account's limit, as the dials are to show them (#5661): what the accounts
// service holds (services/accounts.ts `accounts_choices`), read once at the start and each time that service says it changed,
// and a press on such a row, which that service is asked to do. Nothing here decides: an account, a name or a count that
// changed since is the service's to refuse, and its next word is the row's.
import { choiceWords, type ChoiceParts } from '../accounts/lines.js'
import type { ChoiceAsk, ChoiceGo, ChoicePick } from '../cable/needs.js'
import type { AccountState } from '../accounts/types.js'
import { openDaemon, whereFor } from '../agentClient/daemon.js'
import { askDevices } from '../devices/listenerClient.js'
import { wakeDevices } from '../devices/notice.js'
import { readAccountDials } from '../lib/accountDial.js'
import { errorKind } from '../lib/log.js'

/** One agent as that service tells it: the names are its accounts', null where nobody can name one. */
interface Told { agentId: string; engine: ChoiceParts['engine']; state: AccountState; from: string | null; to: string | null }

export interface DeviceLimitsDeps {
  /** A request of this computer's own daemon. Rejects when there is no answer. */
  ask(type: 'accounts_choices' | 'accounts_switch', payload: Record<string, unknown>): Promise<Record<string, unknown>>
  /** That agent's row is to say this ([line]: as it reads now), or nothing. [stop]: the limit it was for. */
  shown(agentId: string, engine: ChoiceParts['engine'], ask: Omit<ChoiceAsk, 'host' | 'rings'>): void
  gone(agentId: string, stop: string): void
  /** This computer's name. */
  computer(): string
  now(): number
  clock(): Parameters<typeof choiceWords>[2]
  after(ms: number, run: () => void): void
  log(line: string): void
}

/** How long an answer may take: a press says by then whether it was taken. */
const ANSWER_MS = 15_000
/** Asks the daemon of [dataDir], on a line of its own: an agent is at its limit rarely. */
export const askAccounts = (dataDir: string): DeviceLimitsDeps['ask'] => async (type, payload) => {
  const daemon = await openDaemon({ ...whereFor(undefined), dataDir })
  try { return await daemon.request(type, payload, ANSWER_MS) } finally { daemon.close() }
}

/** The status of a message that was taken and answers nothing. */
const HEARD = 204
/** How long the dials' process may take to start, for a limit that a dial elsewhere is to show. */
const WAKE_MS = 5_000
/** Has the dials' process of [dataDir] read the limits again. It reads them as it starts, so one that isn't there is started
 *  only where another of the person's computers has a dial. Rejects when it is there and did not hear, its own rate too. */
export async function tellLimits(dataDir: string): Promise<void> {
  let why = ''
  const answer = await askDevices(dataDir, { type: 'limits' }, { why: (reason) => { why = reason } })
  if (why === 'no listener') {
    if (readAccountDials(dataDir).hosts.length > 0) await wakeDevices(dataDir, WAKE_MS)
  } else if (answer !== HEARD) throw Object.assign(new Error('the dials did not hear'), { code: 'NOT_HEARD' })
}

/** When the list is asked for again after no answer. Then that service says itself when it has something. */
const AGAIN_MS = [1_000, 5_000, 25_000]

export class DeviceLimits {
  /** The limit each row is for, by agent. */
  private readonly held = new Map<string, string>()
  private reading = false
  private changed = false

  constructor(private readonly deps: DeviceLimitsDeps) {}

  /** Reads the list and brings the rows to it: one read at a time, and one more for what changed meanwhile. With no answer
   *  the rows stay as they are: a press on one is checked again in any case. */
  async read(tries = 0): Promise<void> {
    this.changed = true
    if (this.reading) return
    this.reading = true
    try {
      while (this.changed) {
        this.changed = false
        this.take(await this.deps.ask('accounts_choices', {}))
      }
    } catch (error) {
      if (tries === 0) this.deps.log(`[device] limits · not read · ${errorKind(error)}`)
      if (tries < AGAIN_MS.length) this.deps.after(AGAIN_MS[tries]!, () => { void this.read(tries + 1) })
    } finally { this.reading = false }
  }

  /** Does what the button said, on the account it named or on none. False: it was not taken, and may be pressed again. */
  async press(pick: ChoicePick): Promise<boolean> {
    const { agentId, stop } = pick
    const what = pick.key === 'stop' ? { ...pick.go } : pick.menu ? { action: 'wait', menu: pick.menu } : { action: 'dismiss' }
    const said = await this.deps.ask('accounts_switch', { agentId, stop, ...what }).catch((error: unknown) => ({ error: errorKind(error) }))
    const taken = !('error' in said) || said.error === 'ALREADY'
    this.deps.log(`[device] limit · ${what.action} · ${taken ? 'sent' : `not sent · ${kindOf(said.error)}`}`)
    // What it is now, when the row was behind.
    if (!taken) void this.read()
    return taken
  }

  private take({ choices, refused }: Record<string, unknown>): void {
    if (!Array.isArray(choices)) throw Object.assign(new Error('no list'), { code: 'NO_LIST' })
    const told = [...choices, ...Array.isArray(refused) ? refused : []].filter(isTold)
    const now = new Map<string, string>()
    for (const { agentId, engine, state, from, to } of told) {
      const { stop, show, why, resetsAt, commands = 0, paused } = state
      const parts = { engine, show, why, resetsAt, commands, paused, from: from ?? undefined, to: to ?? undefined, computer: this.deps.computer() }
      const words = (menu?: { resets?: number }) => choiceWords(parts, this.deps.now(), this.deps.clock(), menu)
      const said = words()
      if (stop === undefined || !said) continue
      now.set(agentId, stop)
      const back = why === 'lab_refused', id = back ? state.from : state.to
      const go: ChoiceGo | undefined = id !== undefined && said.opts.some(({ key }) => key === 'stop')
        ? { action: back ? 'back' : 'switch', to: id, mayEnd: commands } : undefined
      this.held.set(agentId, stop)
      this.deps.shown(agentId, engine, { stop, go, words: (menu) => words(menu)! })
    }
    for (const [agentId, stop] of this.held) {
      if (now.has(agentId)) continue
      this.held.delete(agentId)
      this.deps.gone(agentId, stop)
    }
  }
}

const isTold = (value: unknown): value is Told => {
  const { agentId, engine, state } = (value ?? {}) as Partial<Told>
  return typeof agentId === 'string' && (engine === 'claude' || engine === 'codex') && typeof state === 'object' && state !== null
}
/** An answer's code as a log line may say it. */
const kindOf = (error: unknown): string => typeof error === 'string' && /^[A-Z_]{1,40}$/.test(error) ? error : 'other'
