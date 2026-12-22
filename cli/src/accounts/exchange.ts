/**
 * What the person's linked computers tell each other of their accounts, sealed between them, by one request:
 * `accounts_sync`. It puts what changed here, or nothing, and its answer is all the other computer holds: the limits, the
 * names, places and numbers, and who is signed in there with the last reading of each. An account is its key: no email,
 * organization, plan, id or folder is sent.
 *
 * What is heard is never sent on. A change that reached nobody isn't kept either: the others ask, as their service starts
 * and as it is used. Nothing here runs on a timer, and nothing here rejects: a failure is a log line, by its code.
 */
import type { Daemon } from '../agentClient/daemon.js'
import type { ListedMachine } from '../device/machineList.js'
import { linkedMachines, type AccountMachine } from '../lib/accountDial.js'
import { codeOrLength, errorKind } from '../lib/log.js'
import { fromReading, newest } from './rules.js'
import { fields } from './shared.js'
import type { AccountStore } from './store.js'
import type { Cooldown, Heard, SharedAccount, UsageWindow } from './types.js'

/** How long one computer has for its line and its answer. */
const SYNC_MS = 5_000
const AT_ONCE = 4
/** How soon it asks again when nobody answered: this computer may have been the one without a connection. */
const UNANSWERED_MS = 60_000

/** What changed: whole records, each as the store answered it. */
export interface News { cooldowns: Cooldown[]; shared: SharedAccount[] }
/** All a computer holds. [at]: its clock as it answered. [accounts]: those signed in there. Left out when it can't say. */
export interface Answer extends News { at: number; accounts?: Heard['accounts'] }

export interface ExchangeDeps {
  store: AccountStore
  /** The account's computers. This and `linked` throw when they can't be read: what a computer said is forgotten once it
   *  is not linked, so none at all has to mean just that. */
  machines(): Promise<readonly ListedMachine[]>
  /** Linked here, and not as another account's share (`linkedIn`). */
  linked(machineId: string): boolean
  open(machineId: string): Promise<Pick<Daemon, 'request' | 'close'>>
  /** The accounts signed in on this computer, with the last reading of each. Asked for every answer, so from memory. */
  signedIn(): Promise<Heard['accounts']>
  now(): number
}

export interface Exchange {
  /** Tells the others what was changed here. Of a limit only what is news: that it is new, ends later, or has ended. */
  send(news: Partial<News>): void
  /** Asks the others for all they hold, unless they were asked less than [olderThanMs] ago. When nobody answered then, a
   *  minute ago is long enough. True when what the others said changed anything here since the last `ask` or
   *  `take`: in any round, also one `send` began, or as a computer no longer linked was dropped; not only this call's. */
  ask(olderThanMs?: number): Promise<boolean>
  /** Another computer's `accounts_sync`. [changed]: as `ask` says it. */
  take(payload: unknown): Promise<{ answer: Answer; changed: boolean }>
  /** For once a reading was taken here: the limits become what the newest readings say, and the others hear of it. */
  read(): Promise<void>
}

export function createExchange(deps: ExchangeDeps): Exchange {
  const { store } = deps
  /** The limits as the others were last told them, or told us. A newer reading of one that is spent changes when it was
   *  hit, at each reading, and that is no news. */
  const told = new Map<string, Cooldown>()
  const waiting = { cooldowns: new Map<string, Cooldown>(), shared: new Map<string, SharedAccount>() }
  let running: Promise<void> | null = null
  let last = { at: 0, answered: true }
  /** Whether what the others said changed anything here since `ask` or `take` last answered: a choice is made again only
   *  then, as that reads every sign-in it needs, and an idle computer was asked or told the same every half minute (#5999).
   *  Kept until then, as nobody waits for a round that `send` began. */
  let heardNews = false
  const wasNews = (): boolean => {
    const was = heardNews
    heardNews = false
    return was
  }

  function tell(cooldowns: readonly Cooldown[]): void {
    for (const each of cooldowns) told.set(limitId(each), each)
    const held = new Set(store.held(deps.now()).map(limitId))
    for (const id of told.keys()) if (!held.has(id)) told.delete(id)
  }
  tell(store.held(deps.now()))

  function isNews(limit: Cooldown): boolean {
    const before = told.get(limitId(limit))
    return !before || limit.until > before.until || (limit.ended === undefined) !== (before.ended === undefined)
  }

  function send({ cooldowns = [], shared = [] }: Partial<News>): void {
    const news = cooldowns.filter(isNews)
    for (const each of news) waiting.cooldowns.set(limitId(each), each)
    for (const each of shared) waiting.shared.set(accountId(each), each)
    tell(news)
    if (waiting.cooldowns.size || waiting.shared.size) void run()
  }

  /** One round at a time. What changes during it goes together in the next, so there is never more than one to come. */
  function run(): Promise<void> {
    return running ??= round().finally(() => {
      running = null
      if (waiting.cooldowns.size || waiting.shared.size) void run()
    })
  }

  /** One request to each linked computer that is online, with what waits to be told. */
  async function round(): Promise<void> {
    const put = {
      ...(waiting.cooldowns.size ? { cooldowns: [...waiting.cooldowns.values()] } : {}),
      ...(waiting.shared.size ? { shared: [...waiting.shared.values()] } : {}),
    }
    waiting.cooldowns.clear(); waiting.shared.clear()
    last = { at: deps.now(), answered: false }
    const failures = new Map<string, number>()
    const failed = (code: string) => { failures.set(code, (failures.get(code) ?? 0) + 1) }
    try {
      const left = await online(failed)
      last.answered = left.length === 0
      await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        for (let next = left.shift(); next; next = left.shift()) {
          const code = await sync(next.machineId, put)
          if (code) failed(code)
          // An older one has answered: it knows no accounts.
          if (!code || code === 'UNSUPPORTED') last.answered = true
        }
      }))
    } catch (error) {
      log(`sync failed · machine list ${errorKind(error)}`)
    }
    for (const [code, count] of failures) log(`sync failed · ${code} · ${count}`)
  }

  async function online(failed: (code: string) => void): Promise<AccountMachine[]> {
    const rows = await deps.machines()
    const linked = new Set(rows.filter((row) => !row.local && deps.linked(row.machineId)).map((row) => row.machineId))
    const before = store.elsewhere().length
    await store.unlinked([...linked]).catch((error) => failed(errorKind(error)))
    // It only drops what a computer no longer linked said.
    if (store.elsewhere().length < before) heardNews = true
    return linkedMachines(rows.filter((row) => row.state !== 'offline'), (id) => linked.has(id))
  }

  /** Puts [put] on one computer and takes in its answer. Why it failed, or null. */
  async function sync(machineId: string, put: Partial<News>): Promise<string | null> {
    const asked = deps.now()
    try {
      const answer = await request(machineId, Object.keys(put).length ? { at: asked, ...put } : {})
      if (answer.error !== undefined) return codeOrLength(answer.error)
      await hear(answer, asked, machineId)
      return null
    } catch (error) {
      return errorKind(error)
    }
  }

  async function request(machineId: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const line = deps.open(machineId)
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('no answer in time'), { code: 'TIMEOUT' })), SYNC_MS)
    })
    try {
      return await Promise.race([line.then((daemon) => daemon.request('accounts_sync', payload, SYNC_MS)), late])
    } finally {
      clearTimeout(timer)
      // Also one that opens after its time.
      line.then((daemon) => daemon.close()).catch(() => {})
    }
  }

  /** Takes in what another computer said, [since] at the earliest. The store checks each record. [machineId]: whose answer
   *  it is. A computer that puts something doesn't say who is signed in there. */
  async function hear(said: Record<string, unknown>, since: number, machineId?: string): Promise<void> {
    const now = deps.now(), ahead = aheadOf(said.at, since, now)
    const cooldowns = some(said.cooldowns).map((each) => moved(each, ahead, 'hitAt', 'ended'))
    const accounts = Array.isArray(said.accounts) ? some(said.accounts).map((each) => {
      const windows = some(fields(each).windows).map((read) => moved(read, ahead, 'at'))
      // From the future by the very clock that took it, which was set back since: nothing tells how old it is.
      return { ...fields(each), windows: windows.filter((read) => !((read.at as number) > now)) }
    }) : undefined
    // Who is signed in there, with which readings: when it said that is no news.
    const there = (): string => JSON.stringify(store.elsewhere().find((each) => each.machineId === machineId)?.accounts)
    const before = there()
    const [shared, cooled] = await Promise.all([
      store.hear(some(said.shared) as SharedAccount[], now),
      store.cool(cooldowns as unknown as Cooldown[], now).then((changed) => { tell(changed); return changed }),
      machineId && accounts && store.heard({ machineId, at: now, accounts: accounts as unknown as Heard['accounts'] }),
    ])
    if (shared.length || cooled.length || there() !== before) heardNews = true
    if (await follow()) heardNews = true
  }

  /**
   * Makes the limits what the newest reading of each window says, of those taken here and the heard ones: a spent one is a
   * limit, and one with room ends the limit that is older than it. What this computer's own reading changed goes to the
   * others. What a heard one did doesn't: the computer that took it tells them. Answers whether any limit changed.
   */
  async function follow(): Promise<boolean> {
    let any = false
    for (;;) {
      const here = await deps.signedIn(), now = deps.now(), limits = store.limits(now)
      const byAccount = new Map<string, Heard['accounts']>()
      for (const each of [...here, ...store.elsewhere().flatMap(({ accounts }) => accounts)]) {
        byAccount.set(accountId(each), [...byAccount.get(accountId(each)) ?? [], each])
      }
      const own = new Set(here.flatMap((each) => each.windows))
      const said: Cooldown[] = [], ours = new Set<string>()
      for (const same of byAccount.values()) {
        const { engine, key } = same[0]
        for (const read of newest(same.map((each) => each.windows))) {
          const id = limitId({ engine, key, ...read }), { cool, room } = fromReading(engine, key, [read], now)
          // The store takes no end from before the limit was hit.
          const ends = room.length ? limits.filter((each) => limitId(each) === id) : []
          said.push(...cool, ...ends.map((limit) => ({ ...limit, ended: read.at })))
          if (own.has(read)) ours.add(id)
        }
      }
      const changed = await store.cool(said, now)
      // Looked at again after each change: another answer may have brought a newer reading while this was being saved.
      if (!changed.length) return any
      any = true
      send({ cooldowns: changed.filter((each) => ours.has(limitId(each))) })
      tell(changed)
    }
  }

  return {
    send,
    ask: async (olderThanMs = 0) => {
      const isRecent = (): boolean => {
        const age = deps.now() - last.at
        // Below nothing: the clock was set back since.
        return age >= 0 && age < (last.answered ? olderThanMs : Math.min(olderThanMs, UNANSWERED_MS))
      }
      // One under way was asked as it began: when that is too long ago, its answers are too, so it is asked again after it.
      if (running && !isRecent()) await running
      if (!running && isRecent()) return wasNews()
      await run()
      return wasNews()
    },
    take: async (payload) => {
      const said = fields(payload)
      if (said.cooldowns !== undefined || said.shared !== undefined) {
        await hear(said, deps.now() - SYNC_MS).catch((error) => log(`sync failed · put ${errorKind(error)}`))
      }
      let accounts: Heard['accounts'] | undefined
      try {
        accounts = (await deps.signedIn()).map(nothingElse)
      } catch (error) {
        log(`sync failed · signed in ${errorKind(error)}`)
      }
      const now = deps.now()
      return { answer: { at: now, cooldowns: store.held(now), shared: store.shared(), ...(accounts ? { accounts } : {}) }, changed: wasNews() }
    },
    // readAll makes the choices again itself.
    read: () => follow().then(() => {}, (error) => log(`readings failed · ${errorKind(error)}`)),
  }
}

const log = (line: string): void => console.log(`[accounts] ${line}`)

/** What is looked at of a list another computer sent: more than any says, and no more however long it is. */
const SAID_MAX = 256
const some = (value: unknown): unknown[] => Array.isArray(value) ? value.slice(0, SAID_MAX) : []

const accountId = ({ engine, key }: Pick<SharedAccount, 'engine' | 'key'>): string => `${engine} ${key}`

const limitId = ({ engine, key, window, model }: Pick<Cooldown, 'engine' | 'key' | 'window' | 'model'>): string =>
  JSON.stringify([engine, key, window, model])

/** An account with the fields that may be sent alone, whatever the service has beside them. */
const nothingElse = ({ engine, key, windows }: Heard['accounts'][number]): Heard['accounts'][number] => ({
  engine, key,
  windows: windows.map(({ window, model, usedPercent, resetsAt, at }) => ({ window, model, usedPercent, resetsAt, at })),
})

/**
 * How far another computer's clock is ahead of this one's: it read [at] at some moment from [since] to [now]. Zero when it
 * may have been right, so clocks that agree move no time.
 *
 * The newest reading has to win though two clocks are an hour apart. One from the future held back to now would be the
 * newest again each time it is heard, left out it would be missing for that hour, and a clock that is behind would show in
 * neither. So the times are moved by the difference. It is counted from the earliest moment, so that nothing gets newer
 * than it is: what is told back to a computer never passes what that computer told.
 */
function aheadOf(at: unknown, since: number, now: number): number {
  if (!Number.isSafeInteger(at)) return 0
  const said = at as number
  return said >= since && said <= now ? 0 : said - since
}

/** [record] with its [times] by this computer's clock. What is no record, or no time, stays for the store to drop. */
const moved = (record: unknown, ahead: number, ...times: string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(fields(record)).map(([name, value]) =>
    [name, times.includes(name) && typeof value === 'number' ? value - ahead : value]))
