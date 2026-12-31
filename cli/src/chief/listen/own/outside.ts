/**
 * The agents that run outside Harness, in a terminal or an app of the person's, beside Harness's own: by the file that the devices'
 * process writes of them (shared/outsideFile.ts). Their conversations are read as any other (own.ts), and how they stand goes the
 * same way (shared/statesFile.ts). An agent that Harness has comes first: of one conversation in both places it is the one, and once
 * Harness has it no more it is the one outside again.
 */
import { errorKind } from '../../../lib/log.js'
import { engineName } from '../../../messages/model.js'
import { openOutsideFile, type OutsideRow } from '../../shared/outsideFile.js'
import { LEAVE, rowIn, WAITS, type AgentRow } from '../../shared/words.js'
import type { Log } from '../../types.js'
import type { HarnessAgents } from './harness.js'
import type { Conversation, Outsider, Own, Source, Stands } from './own.js'
import { STATES_PACE, waitFor, type States, type StatesNews } from './states.js'

/** Those whose hooks tell of each turn on every system. Another may be at work and nobody says so: it is read at each growth. */
const TELLS: ReadonlySet<string> = new Set(['claude', 'codex'])

export interface Outside {
  /** Whose conversations are read: Harness's own, and then those outside. */
  source: Source
  /** How they stand: [harness], Harness's own (states.ts), and those outside with them. Closing it closes both. */
  states(harness: States, own: Pick<Own, 'follow' | 'standing' | 'stands' | 'add'>): States
  close(): void
}

/** By its state its engine was seen to have, as far as anybody tells. */
const howOf = ({ engine, state }: OutsideRow): Stands => (state === 'working' ? 'work' : state === 'stopped' || TELLS.has(engine) ? 'rest' : 'untold')
const isRead = ({ path, store }: OutsideRow): boolean => path !== undefined || store !== undefined
const talkKey = (engine: string, session: string): string => `${engine}\n${session}`
const outsiderOf = (row: OutsideRow): Outsider => {
  const { id, engine, conversation, from, until, awaySince, state, since, given } = row
  return { agent: id, engine, session: conversation, from, until, awaySince, ...(given && { given }), ...(state !== 'stopped' ? { runs: true } : from !== undefined && { over: since }), ...(!isRead(row) && { isShut: true }) }
}
const conversationOf = ({ id, engine, conversation, path, store }: OutsideRow): Conversation => ({ agent: id, engine, session: conversation, ...(path !== undefined && { path }), ...(store !== undefined && { store }) })

/** An agent outside, as it is followed. */
interface Followed {
  row: OutsideRow
  told?: AgentRow
  /** The last that its conversation asked, with the words. */
  question?: AgentRow['question']
  /** Since when it asks the leave that is with its words. */
  asked?: string
  /** Its words could not take that: it is given again with its next. */
  isRefused: boolean
  isDue: boolean
  isSettling: boolean
  words?: { done(): void }
}

/** [folder]: Chief's own. [harness]: whose conversations Harness has. */
export function openOutside({ folder, harness, log }: { folder: string; harness: HarnessAgents; log: Log }): Outside {
  const followers = new Set<() => void>(), said = new Set<string>()
  const sayOnce = (line: string): void => { if (!said.has(line)) { said.add(line); log(line) } }
  const changed = (): void => { for (const tell of [...followers]) tell() }
  const follow = (tell: () => void): (() => void) => { followers.add(tell); return () => { followers.delete(tell) } }
  const file = openOutsideFile({ folder, changed }), unfollow = harness.follow(() => {
    // Who has it now may be there already, and is told of a moment later.
    file.look()
    changed()
  })
  /** Those whose conversation Harness doesn't have: the devices' process may not have seen yet that it does. */
  const rows = (): OutsideRow[] => {
    const all = file.rows() ?? [], held = new Set(all.length ? harness.held().map(({ engine, session }) => talkKey(engine, session)) : [])
    return all.filter(({ engine, conversation }) => !held.has(talkKey(engine, conversation)))
  }

  const source: Source = {
    list: async () => [...await harness.list(), ...rows().map(conversationOf)],
    follow,
    outsiders: () => (file.rows() ?? []).map(outsiderOf),
    held: () => harness.held(),
  }

  function states(harnessStates: States, own: Parameters<Outside['states']>[1]): States {
    const all = new Map<string, Followed>(), told = new Set<(news: StatesNews) => void>(), waiting: Array<() => void> = []
    /** The rows of those outside as they were last told, and which of Harness's are not told of for them. */
    let isClosed = false, last = new Map<string, AgentRow>(), hidden = new Set<string>()
    const tell = (news: StatesNews): void => {
      for (const one of [...told]) try { one(news) } catch (error) { log(`[chief] listen: a state was not taken · ${errorKind(error)}`) }
    }

    /** What it asks is answered in its own app, and never through Chief. Its words are its conversation's; for leave to run a command
     *  they would be the command. */
    const questionOf = (one: Followed): AgentRow['question'] => {
      const { id, state, since, question } = one.row, its = question?.id ?? since
      if (state !== 'asking') return undefined
      const { asked } = own.standing(id) ?? {}
      if (asked) one.question = { id: its, text: asked.words, options: asked.options, isLeave: true }
      if (question?.kind === 'leave') return { id: its, text: LEAVE, options: [], isLeave: true }
      // Its conversation has the answer a moment before the file says that it goes on.
      return one.question?.id === its ? one.question : { id: its, text: WAITS, options: [], isLeave: true }
    }
    /** `at` as the file has it: by a clock that is set back it would be another at each look. */
    const rowOf = (one: Followed): AgentRow | null => {
      const { id, name, engine, folder, app, state, since, conversation } = one.row
      return rowIn({ id, name: name || id.slice(0, 8), engine: engineName(engine), folder, app, state, question: questionOf(one), at: since, conversation }, Infinity)
    }

    const outside = (): AgentRow[] => [...all.values()].flatMap((one) => one.told ?? [])
    /** One that stopped in Harness goes on outside: there it is told of. */
    const isHidden = (row: AgentRow): boolean => row.state === 'stopped' && outside().some(({ engine, conversation }) => engine === row.engine && conversation === row.conversation)
    /** Tells each row outside that is another than was told, and of each that is there no more; of Harness's what that changes. */
    const show = (): void => {
      const before = last, wasHidden = hidden, its = harnessStates.rows()
      last = new Map(outside().map((row) => [row.id, row]))
      hidden = new Set(its.filter(isHidden).map(({ id }) => id))
      for (const row of [...before.values(), ...its]) if (before.has(row.id) ? !last.has(row.id) : hidden.has(row.id) && !wasHidden.has(row.id)) tell({ row: { ...row, state: 'gone', question: undefined } })
      for (const row of its) if (wasHidden.has(row.id) && !hidden.has(row.id)) tell({ row })
      for (const [id, row] of last) if (before.get(id) !== row) tell({ row })
    }
    const showOne = (one: Followed): void => {
      const row = rowOf(one)
      if (!row || JSON.stringify(row) === JSON.stringify(one.told)) return
      one.told = row
      show()
    }
    const meet = (): void => { if (![...all.values()].some(({ isSettling }) => isSettling)) for (const done of waiting.splice(0)) done() }

    /** Its state is told once the words before it are (states.ts). */
    const due = (one: Followed): void => { one.isDue = true; if (!one.isSettling) void settle(one) }
    const settle = async (one: Followed): Promise<void> => {
      one.isSettling = true
      const words = one.words = waitFor(STATES_PACE.words), { id } = one.row
      while (one.isDue) {
        one.isDue = false
        try { await Promise.race([own.stands(id, howOf(one.row)).then(() => { if (!one.isDue) addLeave(one) }), words.until]) } catch (error) { sayOnce(`[chief] listen: a state was told before its words · ${errorKind(error)}`) }
      }
      words.done()
      one.isSettling = false
      if (all.get(id) === one) showOne(one)
      meet()
    }
    /** That it asks leave stands in no conversation. */
    const addLeave = (one: Followed): void => {
      const { id, state, since, question } = one.row
      one.isRefused = false
      if (isClosed || all.get(id) !== one || state !== 'asking' || question?.kind !== 'leave' || since === one.asked || !isRead(one.row)) return
      // Known by since when it stands: its id is another after each start of the devices' process.
      if (own.add(id, [{ at: since, from: 'agent', text: LEAVE, about: since }])) one.asked = since
      else one.isRefused = true
    }

    const look = (): void => {
      const wanted = new Map(rows().map((row) => [row.id, row]))
      for (const [id, one] of all) if (!wanted.has(id)) { one.words?.done(); all.delete(id) }
      for (const [id, row] of wanted) {
        const one = all.get(id)
        if (one && JSON.stringify(one.row) === JSON.stringify(row)) continue
        if (one) one.row = row
        else all.set(id, { row, isRefused: false, isDue: false, isSettling: false })
        due(all.get(id)!)
      }
      show()
      meet()
    }
    const stops = [
      follow(look),
      own.follow(({ agent, messages }) => {
        const one = all.get(agent)
        // One that settles is shown with what this said.
        if (!one || one.isSettling) return
        if (one.isRefused && messages.length) due(one)
        else showOne(one)
      }),
      harnessStates.follow((news) => {
        if ('row' in news && isHidden(news.row)) { show(); return }
        if (!('accounts' in news)) hidden.delete('row' in news ? news.row.id : news.purged)
        tell(news)
      }),
    ]
    look()

    return {
      accounts: () => harnessStates.accounts(),
      rows: () => [...harnessStates.rows().filter((row) => !isHidden(row)), ...outside()],
      met: async () => { await Promise.all([harnessStates.met(), new Promise<void>((done) => { waiting.push(done); meet() })]) },
      follow(one) { told.add(one); return () => { told.delete(one) } },
      runs: async (agent) => (all.has(agent) ? null : harnessStates.runs(agent)),
      close() {
        isClosed = true
        for (const stop of stops) stop()
        for (const one of all.values()) one.words?.done()
        all.clear()
        told.clear()
        harnessStates.close()
      },
    }
  }

  return { source, states, close() { unfollow(); file.close(); followers.clear() } }
}
