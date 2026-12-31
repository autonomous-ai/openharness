/**
 * What the accounts service keeps, in two files of this computer, and the one writer of both:
 * - `accounts.json`: the account folders, whose each was when last read, the one in use, the removed; by key, the names,
 *   places, numbers and Pauses (shared.ts), also of accounts only other computers have; the limits set aside here, and
 *   when one was last picked; what each linked computer last said; and of each engine the highest number a folder
 *   Harness made has had. An account is its key there: no email, organization, plan or login.
 * - `accounts-state.json`: the cooldowns, of each agent the stops that were answered, its switch under way and when the
 *   person picked an account for it, the last of what happened to the agents (events.ts), and the accounts whose
 *   login no longer works here (#6030). This computer's alone: another has its own sign-ins, which may work.
 *
 * Read once at the start, then answered from memory. Each change is written in turn, and its promise ends once it is on
 * the disk: one whose write fails changes nothing.
 */
import { realpath as realpathAsGiven } from 'node:fs'
import { lstat, realpath, rm, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual, promisify } from 'node:util'
import { harnessRoot, harnessRoots, legacyHarnessHome } from '../config/harnessHome.js'
import { homeIsAbsolute } from '../engines/kit/homeAdoption.js'
import { ACCOUNT_MACHINES_MAX } from '../lib/accountDial.js'
import { accountHome } from '../lib/accountHome.js'
import { ADDING } from '../lib/addingAccount.js'
import { linkedPathsToChange as linkedClaude, profileId } from '../lib/claudeHomes.js'
import { MAX_LINKED, wellFormed } from '../lib/codexHomes.js'
import { isOwnRecord, linkedPathsToChange as linkedCodex } from '../lib/codexProfiles.js'
import { shellPathSoon, withEnginePath } from '../lib/enginePath.js'
import { NETWORK_ERRORS } from '../lib/folderCheck.js'
import { errorKind } from '../lib/log.js'
import { warmLoginShellEnvironment } from '../lib/loginShellEnv.js'
import { AtomicWriteUnconfirmed, atomicWriteJsonAsync, jsonObject, probeState, requireState } from '../lib/secureState.js'
import { answered, answeredAt, isNoAnswer, noAnswer } from './answered.js'
import type { LabelledLimit } from './events.js'
import { newest, untilOf } from './rules.js'
import { copySetupRecord, dropSetupRecord } from './setupRecords.js'
import {
  AHEAD_MAX_MS, byPlace, changeAt, dealt, fields, isName, KEY, merged, numbersOf, SHARED_MAX, sharedFrom,
} from './shared.js'
import type {
  Account, AccountEngine, Batch, Cooldown, Cut, Heard, LimitWindow, SharedAccount, Start, Stop, SwitchBy, SwitchRecord, SwitchWhy, UsageWindow,
} from './types.js'

const ENGINES: readonly AccountEngine[] = ['claude', 'codex']
const SWITCH_BY: readonly SwitchBy[] = ['tap', 'agent', 'auto']
const STEPS: readonly SwitchRecord['step'][] = ['waiting', 'copying', 'restarting', 'saying']
const LIMITS: readonly LabelledLimit['window'][] = ['5h', 'week', 'model', 'other']
const WINDOWS: readonly LimitWindow[] = ['five_hour', 'seven_day', 'model']
const ACCOUNTS_FILE = 'accounts.json'
const STATE_FILE = 'accounts-state.json'
const COOLDOWNS_MAX = 64
/** Agents with a pick, an answered stop or a switch: the newest of each. */
const AGENTS_MAX = 256
/** A switch that long under way is over, whatever became of it. */
const SWITCH_MS = 24 * 60 * 60_000
/** Of what happened to the agents: the last ones, none longer ago than this. */
const EVENTS_MAX = 64
const EVENTS_MS = 24 * 60 * 60_000
/** Of the accounts whose login no longer works here: the newest ones, none marked longer ago than this. */
const SIGN_INS_MAX = 32
const SIGN_INS_MS = 30 * 24 * 60 * 60_000
/** The accounts one stop's switches may have been on: the agent's own, the first it went to, and two more (switcher.ts). */
export const TRIED_MAX = 4
/** How often a person's Now ends the engine of one agent on its old account (#6398). */
export const CUTS_MAX = 3
/** How many switches that wait for nothing go side by side (#6398). */
export const TOGETHER_MAX = 4
/** Of one linked computer: accounts an engine, and readings of each. */
const HEARD_ACCOUNTS_MAX = 32
const HEARD_WINDOWS_MAX = 8
/** The highest folder number taken as one Harness gave (`lastNumber`). Harness counts up by one an account made, so it gives
 *  none past this; a folder named past it by hand, or a file written wrong, would have the count go on from there, to
 *  where numbers are no longer told apart (Number.MAX_SAFE_INTEGER), and folders.ts `newFolder` would look for a free
 *  number for ever, every make and Remove waiting behind it. */
const NUMBER_MAX = 1_000_000_000
/** For what this computer wrote itself: its clock may have been set back since, and no name goes for that. */
const ANY_TIME = Number.MAX_SAFE_INTEGER

/** Where System default's folders are, and what names another. This computer's unless given. */
export interface DefaultsDeps {
  home?: string
  env?(): Promise<NodeJS.ProcessEnv>
}

/** What a session launches with, and the PATH its engine was last found on: the shell's variables are read once, and that is
 *  read again at a sign-in (#6495). The shell may take 5 s to say its own, so no start waits for it. */
export const launchEnv = async (): Promise<NodeJS.ProcessEnv> => {
  const [shell] = await Promise.all([warmLoginShellEnvironment(), shellPathSoon()])
  return withEnginePath({ ...process.env, ...shell })
}

/** What happened to an agent. Its accounts by their ids, null where that isn't known: they are called by what they are called as it
 *  is told. `at` is the stop's own time, or when the switch ended. */
export type KeptEvent = { seq: number; agentId: string; at: number; account: string | null } & (
  | { kind: 'limit'; limit: LabelledLimit }
  | { kind: 'switched' | 'not_switched'; by: SwitchBy; from?: string; to?: string; why?: SwitchWhy }
)
type Unnumbered<T> = T extends unknown ? Omit<T, 'seq'> : never
export type NewEvent = Unnumbered<KeptEvent>

export interface StoreDeps extends DefaultsDeps {
  now(): number
}

export interface AccountStore {
  /** Looks at the folders: which are linked, which are there, which are one. At the start, for a list, before a choice and
   *  a switch. Until then they are as the last look found them, and so is one whose disk doesn't answer, or whose engine's
   *  list can't be read. */
  look(): Promise<void>
  /** Throws while the accounts can't be read. The answers below are of none then, which no other computer is to take for
   *  an account that is signed out here. */
  requireRead(): void
  /** System default first, then linked folders in order, without the removed. One that is gone still lists. */
  list(engine: AccountEngine): Account[]
  /** The one in use: the one picked, also once its folder has gone, or System default. */
  picked(engine: AccountEngine): { account: Account; there: boolean }
  /** Whether the last look found the folder of the account [id]. System default has none to lose. */
  isThere(id: string): boolean
  /** Also sets the limits that account is at aside, here alone, each until it ends. False: no such account, or its folder
   *  is gone. */
  use(engine: AccountEngine, id: string): Promise<boolean>
  /** The person read that System default's account is an added one too, and need not be told again while it is. */
  dismiss(engine: AccountEngine): Promise<void>
  isDismissed(engine: AccountEngine): boolean
  /** These two and `setKey` answer the records they changed, for the other computers: a folder nobody has signed in to has
   *  none. Null, and nothing is changed: an id of no account, or System default, which takes no name and no place. */
  order(engine: AccountEngine, ids: readonly string[]): Promise<SharedAccount[] | null>
  /** Null also for a name no computer would keep. */
  rename(id: string, name: string | null): Promise<SharedAccount[] | null>
  /** Pauses or resumes the account [key], by key: the Pause is the account's, not its folder's. Answers the record it
   *  changed, for the other computers. One with no record yet, as System default's may have, is given one as an added
   *  account is, last with the next number, so that the other computers know it by name (#5904). */
  pause(engine: AccountEngine, key: string, paused: boolean): Promise<SharedAccount[]>
  /** The keys of [engine]'s accounts that are paused. */
  paused(engine: AccountEngine): ReadonlySet<string>
  shared(): SharedAccount[]
  /** What an account shows, also one that is on no folder here. Null: it was never added on any computer. */
  known(engine: AccountEngine, key: string): { name: string | null; number: number } | null
  /** What another computer sent: the ones that changed anything here. */
  hear(entries: readonly SharedAccount[], now: number): Promise<SharedAccount[]>
  /** Whose the folder is. Null: nobody's. Its row then still shows the account it was. */
  setKey(id: string, key: string | null): Promise<SharedAccount[]>
  /** A folder that is linked already, at no removed one's path: that one never comes back. */
  add(engine: AccountEngine, home: string): Promise<Account>
  /** A mark here: the lists of linked folders are accounts/profileLists.ts's to write. It keeps which folder it is, from the
   *  first time it is made; [there] is false once that folder has gone, whatever is at its path. [byPerson]: it is the
   *  person's own Remove, which the mark says from then on. */
  remove(id: string, there?: boolean, byPerson?: boolean): Promise<void>
  /** Somebody is signed in to an account that was being added: it is one now. */
  added(id: string): Promise<void>
  /** Nothing is known any more of the folder [id], whatever its state, once it is gone or off its list. The account
   *  that was signed in there keeps its row: its name and number, by its login. */
  forget(id: string): Promise<void>
  /** Whether a record of the folder [id] is kept, in any state: removed, gone or off its list too. */
  has(id: string): boolean
  /** The folders marked removed whose record is kept, for what a removal left to finish. [linked]: whether the last look
   *  found its path on its engine's list. */
  removedFolders(): readonly (Pick<Folder, 'id' | 'engine' | 'made' | 'linked' | 'keySince' | 'removedFolder'> & { home: string })[]
  /** Every folder record but System default's, in any state. [real]: what its path really was, as last looked at. */
  folders(): readonly (Pick<Folder, 'id' | 'engine' | 'real' | 'made' | 'removed'> & { home: string })[]
  /** The texts the folder [id] is listed by, as the last look found them: its own, another with a separator at its end, a
   *  link to it. Of one that was gone, those that name its path. A Remove takes each off its list (folders.ts). */
  listedAs(id: string): readonly string[]
  /** Every path a folder record of [engine] holds, as it was linked and as it really is: removed or not, there or not. A new
   *  folder is never made at one (folders.ts), which would be given that record and its sign-in (`look`). */
  homes(engine: AccountEngine): ReadonlySet<string>
  /** The highest number a folder Harness made for [engine] has had, as its records said, kept once they go: a new folder is
   *  given a higher one (folders.ts). A number given again would give the new account the removed one's id, which is of
   *  its path, and on macOS Claude Code's login kept by that path. 0: none yet. */
  lastNumber(engine: AccountEngine): number
  /** What is chosen by: none ended, none set aside here. */
  cooldowns(now: number): Cooldown[]
  /** What is shown: none ended. */
  limits(now: number): Cooldown[]
  /** What another computer is told: the ended ones too, as one that missed an end would bring that limit back. */
  held(now: number): Cooldown[]
  /** The ones that changed anything. [events] are kept in the same write. */
  cool(entries: readonly Cooldown[], now: number, events?: readonly NewEvent[]): Promise<Cooldown[]>
  /** When the person last picked an account for that agent. 0: never. The one in use here is for agents that start. */
  pickedAt(agentId: string): number
  pickFor(agentId: string, at: number): Promise<void>
  /** Whether that stop was answered, by whoever or whatever. */
  handled(stopId: string): boolean
  handle(stop: Stop): Promise<void>
  switches(now: number): SwitchRecord[]
  /** In place of the one that agent has. */
  saveSwitch(record: SwitchRecord): Promise<void>
  /** [events] are kept in the same write. */
  endSwitch(agentId: string, events?: readonly NewEvent[]): Promise<void>
  /** What no other write takes along. */
  happened(events: readonly NewEvent[]): Promise<void>
  /** The ids of [engine]'s accounts whose login no longer works here, until a sign-in there (#6030). An account, not a login:
   *  two accounts may share one, each in its own folder with its own renewal (#5899). */
  needsSignIn(engine: AccountEngine): ReadonlySet<string>
  /** Marks the account [id] as its login no longer works here, and puts [next] in place of that agent's switch in the same
   *  write, so a restart has both or neither. [next] null: the agent's switch is over. */
  loginExpired(engine: AccountEngine, id: string, agentId: string, next: SwitchRecord | null): Promise<void>
  /** The account [id]'s login works here again. False: it was not marked. */
  signedIn(engine: AccountEngine, id: string): Promise<boolean>
  /** The last of what happened to the agents, in the order it was kept, each told once: a stop is read again after a restart, and in the
   *  copy that a switch makes. */
  events(now: number): KeptEvent[]
  /** The number of the last one that was kept, also once it has gone. */
  seq(): number
  /** Each engine's Move all, for a day at most (#5820). */
  moves(now: number): Batch[]
  /** In place of that engine's. Null: it has none. */
  keepMove(engine: AccountEngine, batch: Batch | null): Promise<void>
  /** [agentIds]: those that are there. What is kept of any other goes. */
  onlyAgents(agentIds: readonly string[]): Promise<void>
  /** What a linked computer said, in place of all it said before. Of an account it still names the newest readings stay
   *  until their reset: its service has them in memory alone, so none after a restart. */
  heard(entry: Heard): Promise<void>
  elsewhere(): Heard[]
  /** [machineIds]: the computers that are linked. What any other said goes. */
  unlinked(machineIds: readonly string[]): Promise<void>
}

/** What a row shows of an account, kept with its folder until somebody signs in there. */
type Row = Omit<SharedAccount, 'engine' | 'key'>

interface Folder {
  id: string
  engine: AccountEngine
  /** As it was linked, the text a launch is given. Null: System default. */
  home: string | null
  /** What `home` really is: one folder may be linked by two paths. */
  real: string
  made: boolean
  /** As its folder said when it was last there (lib/addingAccount.ts). */
  adding?: true
  key: string | null
  /** When whoever was signed in there no longer was, or another account since: not set for the first one. */
  keySince?: number
  /** Whose row it has: the last account signed in there. None yet: the row is `own`. */
  account?: string
  own?: Row
  linked: boolean
  there: boolean
  inUse?: true
  removed?: true
  /** Of a removed one: which folder it was ([folderIn]), as its path may be another's later. Null: its disk can't say. Empty:
   *  it was gone. None: an earlier release removed it. */
  removedFolder?: string | null
  /** Of a removed one: by the person's own Remove. None: by a start, or by an earlier release. */
  removedByPerson?: true
  /** System default's: whose it was as the person dismissed that it is an added account too. */
  dismissed?: string
}

type Limit = Pick<Cooldown, 'engine' | 'key' | 'window' | 'model' | 'until'>

/** `aside`: the limits the person picked an account in spite of. `lastNumbers`: store.lastNumber's. */
interface Accounts {
  folders: Folder[]; accounts: SharedAccount[]; aside: Limit[]; heard: Heard[]; lastNumbers: Record<AccountEngine, number>
}
interface PickedFor { agentId: string; at: number }
/** An answered stop, until it would count no more. */
interface Handled { id: string; agentId: string; until: number }
/** An account whose login no longer works here, by its id, and when that was found. */
interface SignIn { engine: AccountEngine; id: string; at: number }
interface State {
  cooldowns: Cooldown[]; picks: PickedFor[]; handled: Handled[]; switches: SwitchRecord[]; moves: Batch[]; events: KeptEvent[]; seq: number
  signIns: SignIn[]
}

export function createAccountStore(dataDir: string, deps: StoreDeps): AccountStore {
  const accounts = stateFile<Accounts>(join(dataDir, ACCOUNTS_FILE), (value) => accountsFrom(value, deps))
  const state = stateFile<State>(join(dataDir, STATE_FILE), (value) => stateFrom(value, deps.now()))
  let last: Promise<unknown> = Promise.resolve()

  /** One change at a time, each made on a copy of what the last one left: [make]'s answer is given once that is saved. */
  function change<T, A>(file: StateFile<T>, make: (draft: T) => A | Promise<A>): Promise<A> {
    const done = last.then(async () => {
      const draft = structuredClone(file.read())
      const answer = await make(draft)
      await file.save(draft)
      return answer
    })
    last = done.catch(() => {})
    return done
  }

  const shown = (folder: Folder): Account => {
    const { id, engine, home, made, key, adding } = folder
    const row = rowOf(accounts.kept(), folder)
    const number = home === null ? null : numbersOf(records(accounts.kept(), engine)).get(row!.key)!
    return { id, engine, home, name: row?.name?.value ?? null, made, key, number, ...(adding ? { adding } : {}) }
  }
  /** The linked paths that lead to System default's own folder, as last looked at. */
  const defaults: Record<AccountEngine, Set<string>> = { claude: new Set(), codex: new Set() }
  /** The linked paths of each folder, by its id, as last looked at (`listedAs`). */
  const listed: Record<AccountEngine, Map<string, string[]>> = { claude: new Map(), codex: new Map() }
  const held = (now: number) => state.kept().cooldowns.filter((each) => each.until > now)
  const limits = (now: number) => held(now).filter((each) => each.ended === undefined)

  /** Every linked folder of [engine] looked at, and [adding]: the folder that path is, when it is there. Each id that
   *  changes is kept in [moves], old to new. Rejects while their list can't be read, or System default's own folder or
   *  [adding] doesn't answer: what they are can't be told. */
  async function look(
    draft: Accounts, engine: AccountEngine, adding: string | undefined, moves: Map<string, string>,
  ): Promise<Folder | undefined> {
    const paths = linkedFolders(engine)
    if (adding !== undefined) paths.add(adding)
    const silent = new Set<string>()
    const home = deps.home ?? accountHome()
    const [harness, standards, linked] = await Promise.all([
      see(join(harnessRoot('data', home), `${engine}-profiles`)),
      // With no folder linked there is none to tell from System default's, and no shell is started.
      paths.size ? seeDefaults(engine, deps) : [],
      Promise.all([...paths].map((path) => see(path).catch((error) => {
        if (path === adding || !isNoAnswer(error)) throw error
        silent.add(path)
        return null
      }))),
    ])
    const left = new Set(draft.folders.filter((folder) => folder.engine === engine && folder.home !== null))
    const take = (is: (folder: Folder) => boolean): Folder | undefined => {
      const found = [...left].find(is)
      if (found) left.delete(found)
      return found
    }
    const isDefault = (each: Seen): boolean => standards.some((own) => own && isOne(own, each))
    // What an app of ours keeps for an agent of its own in Harness's folder is no account of the person's (#6416).
    const there = linked.filter((each) => each !== null)
    const others = there.filter((each) => !isDefault(each) && !(harness && isInside(harness.real, each.real)))
    const roots = others.length ? await harnessFolders(engine, home) : []
    const inHarness = new Set(others.filter((each) => roots.some(({ root, accounts }) => isInside(root.real, each.real)
      && !(accounts && isInside(accounts.real, each.real)))))
    const seen = there.filter((each) => !inHarness.has(each))
    for (const { home: path } of inHarness) {
      if (path === adding) throw Object.assign(new Error("in Harness's own folder"), { code: 'INVALID_PATH' })
      paths.delete(path)
      // Else new agents would wait for a folder said to be gone.
      for (const folder of left) if (resolve(folder.home!) === resolve(path)) delete folder.inUse
    }
    defaults[engine] = new Set(seen.filter(isDefault).map((each) => each.home))
    const marks = await Promise.all(seen.map((each) => hasMark(each.home)))
    const reals = [...new Set(seen.filter((each) => !isDefault(each)).map((each) => each.real))]
    // First by the folder itself, so that a path that now leads elsewhere takes no other folder's name with it.
    const known = reals.map((real) => take((folder) => folder.real === real))
    const listedNow = new Map<string, string[]>()
    reals.forEach((real, i) => {
      const ways = seen.filter((each) => each.real === real)
      const folder = known[i] ?? take(({ home: path }) => ways.some((way) => way.home === path)) ?? newFolder(engine, '')
      const isNew = !draft.folders.includes(folder)
      if (isNew) draft.folders.push(folder)
      const way = ways.find((each) => each.home === folder.home) ?? ways[0]
      rekey(folder, profileId(engine, way.path), moves)
      Object.assign(folder, {
        home: way.home, real, linked: true, there: true,
        made: harness !== null && isInside(harness.real, real),
      })
      const isAsked = adding !== undefined && ways.some((each) => each.home === adding)
      const said = marks.filter((_, at) => seen[at].real === real)
      // One that can't be told is as it was known, and one just made is being added: taken for an account by that, a login
      // another one has would be kept in it (#6013).
      const isMarked = said.includes(true) || !said.includes(false) && (folder.adding ?? (isNew && isAsked))
      // Only one that Harness made says so, and that nobody was ever signed in to.
      if (folder.made && isMarked && folder.key === null && folder.account === undefined) folder.adding = true
      else delete folder.adding
      // In the write that keeps its record, so that its number outlives it.
      raiseLastNumber(draft, folder)
      if (!folder.removed) stand(draft, folder, deps.now())
      listedNow.set(folder.id, ways.map((each) => each.home))
    })
    // A path that leads to another account's folder, or to System default's, is no account of its own.
    for (const { home: path } of seen) paths.delete(path)
    for (const folder of left) {
      Object.assign(folder, { linked: paths.has(folder.home!), there: folder.there && silent.has(folder.home!) })
      listedNow.set(folder.id, [...paths].filter((path) => resolve(path) === resolve(folder.home!)))
    }
    listed[engine] = listedNow
    rekey(standard(draft, engine), profileId(engine, 'default'), moves)
    const added = seen.find((each) => each.home === adding)
    return added && (draft.folders.find((folder) => folder.engine === engine && folder.there && folder.real === added.real)
      ?? standard(draft, engine))
  }

  /**
   * What names an account by an id [moves] takes from it follows it: its setup record, then the switches and events in the
   * state, then the old record goes. Run before accounts.json is saved with the new ids, which is what commits it: until
   * then every look finds the old ids again and does what is left, each step done already a no-op. So a process that stops
   * midway, or two that look at once, end as one that did it all, and a stop after that save leaves nothing behind.
   *
   * A step that fails is logged and left, and the ids move all the same: a failed look would fail again at every look,
   * and the accounts would have no list. What is left costs little: an account whose record stays behind takes its files
   * for its own (setup.ts), and a switch of the last day may not find its account. A record not copied is not dropped.
   */
  async function moved(moves: ReadonlyMap<string, string>): Promise<void> {
    if (!moves.size) return
    const left = new Set<string>()
    for (const [from, to] of moves) {
      await copySetupRecord(dataDir, from, to).catch((error: unknown) => {
        left.add(from)
        console.log(`[accounts] setup record not moved · ${errorKind(error)}`)
      })
    }
    try {
      const next = structuredClone(state.read())
      const naming: { account?: string | null; from?: string; to?: string }[] = [...next.switches, ...next.events]
      for (const each of naming) {
        for (const field of ['account', 'from', 'to'] as const) {
          const was = each[field]
          if (was) each[field] = moves.get(was) ?? was
        }
      }
      // Not through change(): this runs in one, and the store's one line of writes would wait for itself.
      await state.save(next)
    } catch (error) {
      console.log(`[accounts] switches and events not moved · ${errorKind(error)}`)
    }
    for (const from of moves.keys()) {
      if (left.has(from)) continue
      await dropSetupRecord(dataDir, from).catch((error: unknown) => console.log(`[accounts] setup record not dropped · ${errorKind(error)}`))
    }
    console.log(`[accounts] account ids moved · ${moves.size}`)
  }

  return {
    requireRead: () => { accounts.read() },
    look: () => change(accounts, async (draft) => {
      const moves = new Map<string, string>()
      for (const engine of ENGINES) await look(draft, engine, undefined, moves).catch((error) => { if (!isNoAnswer(error)) throw error })
      await moved(moves)
    }),
    list: (engine) => {
      const from = accounts.kept()
      const added = from.folders.filter((folder) => folder.engine === engine && isAdded(folder))
        .map((folder) => ({ folder, row: rowOf(from, folder)! })).sort((a, b) => byPlace(a.row, b.row))
      return [standard(from, engine), ...added.map(({ folder }) => folder)].map(shown)
    },
    picked: (engine) => {
      const from = accounts.kept()
      const folder = from.folders.find((each) => each.engine === engine && each.inUse && !defaults[engine].has(each.home!))
        ?? standard(from, engine)
      return { account: shown(folder), there: folder.home === null || folder.linked && folder.there }
    },
    isThere: (id) => accounts.kept().folders.every((folder) => folder.id !== id || folder.home === null || folder.there),
    use: (engine, id) => change(accounts, (draft) => {
      const ofEngine = draft.folders.filter((folder) => folder.engine === engine)
      const picked = ofEngine.find((folder) => folder.id === id && folder.linked && folder.there && !folder.removed)
      if (!picked) return false
      for (const folder of ofEngine) delete folder.inUse
      picked.inUse = true
      const now = deps.now()
      const at = limits(now).filter((each) => each.engine === engine && each.key === picked.key).map(limitOf)
      const others = draft.aside.filter((each) => each.until > now && !at.some((one) => isSameLimit(one, each)))
      draft.aside = lastEnding([...others, ...at])
      return true
    }),
    dismiss: (engine) => change(accounts, (draft) => {
      const { key } = standard(draft, engine)
      if (key !== null) standard(draft, engine).dismissed = key
    }),
    isDismissed: (engine) => {
      const { key, dismissed } = standard(accounts.kept(), engine)
      return key !== null && key === dismissed
    },
    order: (engine, ids) => change(accounts, (draft) => {
      const added = draft.folders.filter((folder) => folder.engine === engine && isAdded(folder))
      const moved = ids.map((id) => added.find((folder) => folder.id === id))
      if (moved.includes(undefined)) return null
      return put(draft, dealt(records(draft, engine), moved.map((folder) => rowOf(draft, folder!)!.key), deps.now()))
    }),
    rename: (id, name) => change(accounts, (draft) => {
      const folder = draft.folders.find((each) => each.id === id && isAdded(each))
      const typed = name === null ? null : name.trim()
      if (!folder || !isName(typed)) return null
      const row = rowOf(draft, folder)!
      // Also when it reads the same: another computer may have given another since, and this is the later word.
      return put(draft, [{ ...row, name: { value: typed, at: changeAt(deps.now(), row.name?.at) } }])
    }),
    pause: (engine, key, paused) => change(accounts, (draft) => {
      const now = deps.now()
      const known = draft.accounts.find((each) => each.engine === engine && each.key === key)
      if (known) {
        // Also when it reads the same: another computer may have said otherwise since, and this is the later word.
        return put(draft, [{ ...known, paused: { value: paused, at: changeAt(now, known.paused?.at) } }])
      }
      const made: SharedAccount = {
        engine, key, place: lastPlace(draft, engine, now), number: nextNumber(draft, engine, now),
        paused: { value: paused, at: now },
      }
      draft.accounts.push(made)
      forgetOldest(draft)
      return [made]
    }),
    paused: (engine) => new Set(accounts.kept().accounts
      .filter((each) => each.engine === engine && each.paused?.value).map((each) => each.key)),
    shared: () => accounts.kept().accounts,
    known: (engine, key) => {
      const from = accounts.kept()
      const account = from.accounts.find((each) => each.engine === engine && each.key === key)
      return account ? { name: account.name?.value ?? null, number: numbersOf(records(from, engine)).get(key)! } : null
    },
    hear: (entries, now) => change(accounts, (draft) => {
      const before = new Map(draft.accounts.map((each) => [idOf(each), each]))
      const after = new Map(before)
      for (const each of sharedFrom(entries, now)) after.set(idOf(each), merged(after.get(idOf(each)), each))
      draft.accounts = [...after.values()]
      forgetOldest(draft)
      return draft.accounts.filter((each) => !isDeepStrictEqual(each, before.get(idOf(each))))
    }),
    setKey: (id, key) => change(accounts, (draft) => {
      const folder = draft.folders.find((each) => each.id === id && !each.removed)
      if (!folder) return []
      if (key !== folder.key) becomes(folder, key, deps.now())
      if (key === null || folder.home === null || key === folder.account) return []
      const { engine, own } = folder
      const { place } = rowOf(draft, folder)!
      folder.account = key
      delete folder.own
      const known = draft.accounts.find((each) => each.engine === engine && each.key === key)
      if (known) {
        // The account's own name stays. Without one, what was typed for the folder is its name, as the later word.
        if (known.name?.value || !own?.name?.value) return []
        return put(draft, [{ ...known, name: { value: own.name.value, at: changeAt(own.name.at, known.name?.at) } }])
      }
      const made: SharedAccount = own ? { engine, key, ...own }
        : { engine, key, place: { value: place.value, at: 0 }, number: nextNumber(draft, engine, deps.now()) }
      draft.accounts.push(made)
      forgetOldest(draft)
      return [made]
    }),
    add: async (engine, home) => {
      const id = await change(accounts, async (draft) => {
        const moves = new Map<string, string>()
        const folder = await look(draft, engine, home, moves)
        if (!folder) throw new Error('the folder to add is not there')
        await moved(moves)
        return folder.id
      })
      return shown(accounts.kept().folders.find((folder) => folder.id === id)!)
    },
    remove: (id, there = true, byPerson = false) => change(accounts, async (draft) => {
      const folder = draft.folders.find((each) => each.id === id && each.home !== null)
      if (!folder) return
      if (!folder.removed) folder.removedFolder = there ? await folderIn(folder.home!) : ''
      // Nobody looks at who is signed in there any more, so nothing is said of it.
      if (folder.key !== null) becomes(folder, null, deps.now())
      folder.removed = true
      if (byPerson) folder.removedByPerson = true
      delete folder.inUse
    }),
    added: (id) => change(accounts, async (draft) => {
      const folder = draft.folders.find((each) => each.id === id)
      if (!folder?.adding) return
      await answered(folder.home!, () => rm(join(folder.home!, ADDING), { force: true }))
      delete folder.adding
    }),
    forget: (id) => change(accounts, (draft) => {
      // System default's stays: every list starts with it.
      draft.folders = draft.folders.filter((each) => each.id !== id || each.home === null)
    }),
    has: (id) => accounts.kept().folders.some((folder) => folder.id === id && folder.home !== null),
    removedFolders: () => accounts.kept().folders.flatMap(({ id, engine, home, made, linked, keySince, removed, removedFolder }) =>
      removed && home !== null ? [{ id, engine, home, made, linked, keySince, removedFolder }] : []),
    folders: () => accounts.kept().folders.flatMap(({ id, engine, home, real, made, removed }) =>
      home !== null ? [{ id, engine, home, real, made, removed }] : []),
    homes: (engine) => new Set(accounts.kept().folders.flatMap((folder) =>
      folder.engine === engine && folder.home !== null ? [folder.home, folder.real] : [])),
    lastNumber: (engine) => accounts.kept().lastNumbers[engine],
    listedAs: (id) => listed.claude.get(id) ?? listed.codex.get(id) ?? [],
    cooldowns: (now) => {
      const aside = accounts.kept().aside.filter((each) => each.until > now)
      return limits(now).filter((each) => !aside.some((one) => isSameLimit(one, each)))
    },
    limits,
    held,
    cool: (entries, now, events = []) => change(state, (draft) => {
      const before = draft.cooldowns
      const after = before.filter((each) => each.until > now)
      for (const each of cooldownsFrom(entries, now)) {
        const mine = after.findIndex((one) => isSameLimit(one, each))
        if (mine < 0) after.push(each)
        else after[mine] = laterOf(after[mine], each)
      }
      draft.cooldowns = lastEnding(after)
      addEvents(draft, events, now)
      return draft.cooldowns.filter((each) => !before.some((one) => isDeepStrictEqual(one, each)))
    }),
    pickedAt: (agentId) => state.kept().picks.find((each) => each.agentId === agentId)?.at ?? 0,
    pickFor: (agentId, at) => change(state, (draft) => {
      draft.picks = newestAgents([...draft.picks.filter((each) => each.agentId !== agentId), { agentId, at }])
    }),
    handled: (stopId) => state.kept().handled.some((each) => each.id === stopId),
    handle: (stop) => change(state, (draft) => {
      const { id, agentId } = stop, now = deps.now()
      draft.handled = [...draft.handled.filter((each) => each.id !== id && each.until > now), { id, agentId, until: untilOf(stop) }].slice(-AGENTS_MAX)
    }),
    switches: (now) => state.kept().switches.filter((each) => now - each.at < SWITCH_MS),
    moves: (now) => state.kept().moves.filter((each) => now - each.at < SWITCH_MS),
    keepMove: (engine, batch) => change(state, (draft) => {
      draft.moves = [...draft.moves.filter((each) => each.engine !== engine), ...batch ? [batch] : []]
    }),
    saveSwitch: (record) => change(state, (draft) => {
      const at = draft.switches.findIndex((each) => each.agentId === record.agentId)
      draft.switches = newestAgents(at < 0 ? [...draft.switches, record] : draft.switches.with(at, record))
    }),
    endSwitch: (agentId, events = []) => change(state, (draft) => {
      draft.switches = draft.switches.filter((each) => each.agentId !== agentId)
      addEvents(draft, events, deps.now())
    }),
    happened: (events) => change(state, (draft) => { addEvents(draft, events, deps.now()) }),
    needsSignIn: (engine) => new Set(signInsOf(state.kept().signIns, deps.now()).flatMap((each) => each.engine === engine ? [each.id] : [])),
    loginExpired: (engine, id, agentId, next) => change(state, (draft) => {
      draft.signIns = signInsOf([...draft.signIns.filter((each) => each.engine !== engine || each.id !== id), { engine, id, at: deps.now() }], deps.now())
      draft.switches = newestAgents([...draft.switches.filter((each) => each.agentId !== agentId), ...next ? [next] : []])
    }),
    signedIn: (engine, id) => change(state, (draft) => {
      const before = draft.signIns.length
      draft.signIns = draft.signIns.filter((each) => each.engine !== engine || each.id !== id)
      return draft.signIns.length < before
    }),
    events: (now) => recent(state.kept().events, now),
    seq: () => state.kept().seq,
    onlyAgents: (agentIds) => change(state, (draft) => {
      const there = new Set(agentIds), isThere = (each: { agentId: string }) => there.has(each.agentId)
      Object.assign(draft, {
        picks: draft.picks.filter(isThere), handled: draft.handled.filter(isThere), switches: draft.switches.filter(isThere), events: draft.events.filter(isThere),
      })
    }),
    heard: (entry) => change(accounts, (draft) => {
      const said = heardFrom(entry, deps.now() + AHEAD_MAX_MS)
      if (!said) return
      const before = draft.heard.find((each) => each.machineId === said.machineId)?.accounts ?? []
      for (const each of said.accounts) {
        const kept = before.find((one) => one.engine === each.engine && one.key === each.key)?.windows
          .filter(({ window, resetsAt, at }) => at <= said.at && (resetsAt ?? (window === 'model' ? 0 : Infinity)) > said.at)
        if (kept?.length) each.windows = newest([kept, each.windows]).slice(0, HEARD_WINDOWS_MAX)
      }
      draft.heard = [...draft.heard.filter((each) => each.machineId !== said.machineId), said]
        .sort((a, b) => a.at - b.at).slice(-ACCOUNT_MACHINES_MAX)
    }),
    elsewhere: () => accounts.kept().heard,
    unlinked: (machineIds) => change(accounts, (draft) => {
      draft.heard = draft.heard.filter((each) => machineIds.includes(each.machineId))
    }),
  }
}

/** Whose each folder is, by account id, for another service; `since`: what was read there before then is somebody else's.
 *  It changes nothing: the file is the store's to set aside. */
export function readAccountKeys(dataDir: string): Readonly<Record<string, { key: string; since?: number }>> {
  const read = probeState(join(dataDir, ACCOUNTS_FILE), jsonObject)
  const folders = read.state === 'ok' ? items(read.value.folders) : []
  return Object.fromEntries(folders.map(fields).flatMap(({ id, key, keySince: since }) =>
    typeof id === 'string' && isKey(key) ? [[id, { key, ...(isTime(since, ANY_TIME) ? { since } : {}) }]] : []))
}

/** Whether [id] is an added account's, whatever its folder is now. No folder is looked at. Throws, as the two below, while
 *  the files that say so can't be read. */
export const isAccount = (dataDir: string, id: string): boolean => addedFolder(dataDir, id) !== null

/** Whether [id] is an added account in a folder the person linked, not in one Harness made. No folder is looked at. */
export const isLinkedAccount = (dataDir: string, id: string): boolean => addedFolder(dataDir, id)?.made === false

function addedFolder(dataDir: string, id: string): Folder & { home: string } | null {
  const read = probeState(join(dataDir, ACCOUNTS_FILE), jsonObject)
  if (read.state === 'unreadable' && read.readFailed) throw noAnswer()
  const kept = read.state === 'ok' ? items(read.value.folders).flatMap((entry) => folderFrom(entry) ?? []) : []
  const folder = kept.find((each) => each.id === id)
  if (!folder || folder.home === null || folder.removed || !linkedFolders(folder.engine).has(folder.home)) return null
  return { ...folder, home: folder.home }
}

/** The Codex folders the person linked by hand that a start took off the list, each by its real path, for another service:
 *  none whose record says that they removed it. It changes nothing, and looks at no folder. */
export function readFormerCodexHomes(dataDir: string): string[] {
  const file = join(dataDir, ACCOUNTS_FILE)
  const read = isOwnRecord(file) ? probeState(file, jsonObject) : null
  const kept = read?.state === 'ok' ? items(read.value.folders).flatMap((entry) => folderFrom(entry) ?? []) : []
  return kept.filter(({ engine, home, real, made, removed, removedByPerson }) => engine === 'codex' && home !== null && !made
    && removed && !removedByPerson && wellFormed(real)).slice(0, MAX_LINKED).map(({ real }) => real)
}

/** The added account [id] stands for, for its sign-in and its usage: its folder by the very text it was linked by. The file keeps it, and
 *  its place is looked at afresh: a login saved there signs out whoever was signed in. Null: System default, also when the
 *  folder has become its own; one removed or linked no more; one whose folder is gone, or is another now; or no such id.
 *  Rejects while its folder doesn't answer, or System default's own, as it may be the same one, or a list it is on can't
 *  be read. */
export async function readAccountFolder(
  dataDir: string, id: string, deps: DefaultsDeps = {},
): Promise<{ engine: AccountEngine; home: string } | null> {
  const folder = addedFolder(dataDir, id)
  if (!folder) return null
  const { engine, home, real } = folder
  const [there, standards] = await Promise.all([see(home), seeDefaults(engine, deps)])
  return there?.real === real && !standards.some((own) => own && isOne(own, there)) ? { engine, home } : null
}

interface StateFile<T> {
  /** What is in it. While it could not be read, as an empty one. */
  kept(): T
  /** The same, to change. One that could not be read is read again, and throws while it can't be: nothing is written over
   *  it. */
  read(): T
  save(next: T): Promise<void>
}

function stateFile<T>(file: string, from: (value: Record<string, unknown>) => T): StateFile<T> {
  const empty = from({})
  let kept: T | undefined
  const read = (): T => kept ??= from(requireState(file, jsonObject, 'cache') ?? {})
  try { read() } catch { /* logged by its reader, and read again at the next change */ }
  return {
    kept: () => kept ?? empty,
    read,
    save: async (next) => {
      if (isDeepStrictEqual(next, kept)) return
      try {
        await atomicWriteJsonAsync(file, next, 'cache', { durable: true })
      } catch (error) {
        // It is in place, and only its folder didn't confirm the flush.
        if (!(error instanceof AtomicWriteUnconfirmed)) throw error
      }
      kept = next
    },
  }
}

/** [home]: as it was linked. [path]: its real path, in the letter case it was given, which `profileId` is of everywhere.
 *  [real]: the same in the folder's own case, one for all the links to it. [disk]: the folder on its disk, null where that
 *  has no number for it. */
export interface Seen { home: string; path: string; real: string; disk: string | null }

/** Whether both are one folder, which can have two real paths: a Mac's data volume, a Windows computer's own share, a bind
 *  mount. */
export const isOne = (a: Seen, b: Seen): boolean => a.real === b.real || a.disk !== null && a.disk === b.disk

/** Looks at one folder: null when it isn't there. Rejects for one that doesn't answer (answered.ts). */
export const see = async (home: string): Promise<Seen | null> =>
  // On Windows it also keeps a network path from being asked for.
  homeIsAbsolute(home) ? answered(home, () => seenAt(home)) : null

/** Harness's own folders, each with its account folders of [engine]. One that is a link may lead to a folder that holds more
 *  than Harness's, and one that does not answer can't be told: neither says anything of the person's folders. */
async function harnessFolders(engine: AccountEngine, home: string): Promise<{ root: Seen; accounts: Seen | null }[]> {
  const found = await Promise.all([...new Set([...harnessRoots(home), legacyHarnessHome(home)])].map(async (path) => {
    try {
      if (await answeredAt(path, () => lstat(path).then((it) => it.isSymbolicLink(), () => true))) return null
      const root = await see(path)
      return root && { root, accounts: await see(join(path, `${engine}-profiles`)) }
    } catch { return null }
  }))
  return found.filter((each) => each !== null)
}

const realPathAsGiven = promisify(realpathAsGiven)

async function seenAt(home: string): Promise<Seen | null> {
  try {
    const there = await stat(home, { bigint: true })
    if (!there.isDirectory()) return null
    const path = await realPathAsGiven(home)
    // Some Windows drives can't say a folder's own case.
    return { home, path, real: await realpath(home).catch(() => path), disk: there.ino ? `${there.dev}:${there.ino}` : null }
  } catch (error) {
    // Windows remembers for a while that a computer didn't answer, and says so at once.
    if (NETWORK_ERRORS.has((error as NodeJS.ErrnoException).code ?? '')) throw noAnswer()
    return null
  }
}

/** Which folder is at [home], one deleted and made again told apart: its inode, which a new folder may be given again, and
 *  its birth. No device: its number may change as the computer starts. Null: nothing there, or its disk can't say. */
export const folderIn = (home: string): Promise<string | null> => answered(home, () => stat(home, { bigint: true }))
  .then(({ ino, birthtimeNs }) => ino && birthtimeNs ? `${ino}:${birthtimeNs}` : null, () => null)

/** Whether the folder [home] has the mark of one that is being added. Null: it can't be told, as its disk doesn't answer, or
 *  the folder itself went since it was seen. */
const hasMark = (home: string): Promise<boolean | null> =>
  answered(home, () => stat(join(home, ADDING)).then(() => true, async (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    await stat(home)
    return false
  })).catch(() => null)

/** The folders linked for [engine]. Throws, as for a disk that doesn't answer, while their list can't be read: that says
 *  nothing of what is on it. The other readers take it for an empty one (lib/claudeHomes.ts, lib/codexHomes.ts). */
export function linkedFolders(engine: AccountEngine): Set<string> {
  try {
    return engine === 'claude' ? linkedClaude() : linkedCodex()
  } catch (error) {
    console.log(`[accounts] ${engine} linked list not read · ${errorKind(error)}`)
    throw noAnswer()
  }
}

/** System default's own, which are no account's. Claude Code's login with no folder named also has a file in the home
 *  itself, which no launch takes as a folder. */
export const defaultFolders = (engine: AccountEngine, home: string, env: NodeJS.ProcessEnv): string[] =>
  engine === 'claude' ? [env.CLAUDE_CONFIG_DIR || join(home, '.claude'), home] : [env.CODEX_HOME || join(home, '.codex')]

const seeDefaults = async (engine: AccountEngine, { home = accountHome(), env = launchEnv }: DefaultsDeps): Promise<(Seen | null)[]> =>
  Promise.all(defaultFolders(engine, home, await env()).map(see))

function isInside(folder: string, path: string): boolean {
  const rest = relative(folder, path)
  return rest !== '' && rest.split(sep)[0] !== '..' && !isAbsolute(rest)
}

/** System default's, which every file read has. */
const standard = (from: Accounts, engine: AccountEngine): Folder =>
  from.folders.find((folder) => folder.engine === engine && folder.home === null)!

const isAdded = (folder: Folder): boolean => folder.home !== null && folder.linked && !folder.removed

/** Gives [folder] the [id] it has now, and keeps the one it had in [moves]. One just made has none to move. */
function rekey(folder: Folder, id: string, moves: Map<string, string>): void {
  if (folder.id !== '' && folder.id !== id) moves.set(folder.id, id)
  folder.id = id
}

const newFolder = (engine: AccountEngine, home: string | null): Folder =>
  ({ id: '', engine, home, real: '', made: false, key: null, linked: true, there: true })

/** [folder]'s number, when Harness made it: its folder's name (folders.ts `newFolder`). */
function raiseLastNumber(from: Accounts, { engine, made, real }: Folder): void {
  const name = basename(real)
  if (made && /^\d+$/.test(name) && isNumber(Number(name))) from.lastNumbers[engine] = Math.max(from.lastNumbers[engine], Number(name))
}

const isNumber = (value: unknown): value is number => isCount(value) && value <= NUMBER_MAX

/** Somebody else is signed in to [folder] from [now] on, or nobody. */
function becomes(folder: Folder, key: string | null, now: number): void {
  if (folder.key !== null || folder.keySince !== undefined) folder.keySince = now
  folder.key = key
}

/** Gives [folder] a row when it has none: last in the order, with the next number. */
function stand(draft: Accounts, folder: Folder, now: number): void {
  if (rowOf(draft, folder)) return
  delete folder.account
  folder.own = { place: lastPlace(draft, folder.engine, now), number: nextNumber(draft, folder.engine, now) }
}

/** Last in the order, and nobody dragged it. Added in the same moment, or after one whose computer's clock is ahead, it
 *  is last all the same. */
const lastPlace = (draft: Accounts, engine: AccountEngine, now: number): SharedAccount['place'] =>
  ({ value: Math.max(now, ...records(draft, engine).map((each) => each.place.value + 1)), at: 0 })

const nextNumber = (draft: Accounts, engine: AccountEngine, now: number): SharedAccount['number'] =>
  ({ value: Math.max(0, ...numbersOf(records(draft, engine)).values()) + 1, at: now })

/** The record [folder] shows: its account's, or its own under the folder's id, which no other computer is told. System
 *  default shows its account's, if that was ever added somewhere. */
function rowOf(from: Accounts, folder: Folder): SharedAccount | undefined {
  const { id, engine, home, key, account, own } = folder
  if (own) return { engine, key: id, ...own }
  const whose = home === null ? key : account
  return from.accounts.find((each) => each.engine === engine && each.key === whose)
}

/** All that has a place and a number in [engine]'s order: the accounts, and the folders nobody has signed in to, the
 *  removed among them while their record is kept, so that no other folder is given their number meanwhile. */
function records(from: Accounts, engine: AccountEngine): SharedAccount[] {
  return [
    ...from.accounts.filter((each) => each.engine === engine),
    ...from.folders.filter((folder) => folder.engine === engine && folder.own).map((folder) => rowOf(from, folder)!),
  ]
}

/** Saves [changed] where each is kept: those of accounts are answered, for the other computers. */
function put(draft: Accounts, changed: readonly SharedAccount[]): SharedAccount[] {
  return changed.filter((record) => {
    const { engine, key, ...row } = record
    const folder = draft.folders.find((each) => each.own && each.id === key)
    if (folder) folder.own = row
    else draft.accounts = draft.accounts.map((each) => each.engine === engine && each.key === key ? record : each)
    return !folder
  })
}

const idOf = ({ engine, key }: SharedAccount): string => `${engine} ${key}`

/** Past SHARED_MAX of an engine, those on no folder here go, the longest unchanged first. */
function forgetOldest(draft: Accounts): void {
  const here = new Set(draft.folders.filter((folder) => !folder.removed).flatMap(({ key, account }) => [key, account]))
  const changedAt = ({ name, place, number, paused }: SharedAccount) =>
    Math.max(name?.at ?? 0, place.at, number.at, paused?.at ?? 0)
  for (const engine of ENGINES) {
    const all = draft.accounts.filter((each) => each.engine === engine)
    const oldest = all.filter((each) => !here.has(each.key)).sort((a, b) => changedAt(a) - changedAt(b))
    const gone = new Set(oldest.slice(0, Math.max(0, all.length - SHARED_MAX)))
    draft.accounts = draft.accounts.filter((each) => !gone.has(each))
  }
}

const limitOf = ({ engine, key, window, model, until }: Limit): Limit =>
  ({ engine, key, window, ...(model ? { model } : {}), until })

/** One limit is one window of one account, and for `model` of one model. */
const isSameLimit = (a: Omit<Limit, 'until'>, b: Omit<Limit, 'until'>): boolean =>
  a.engine === b.engine && a.key === b.key && a.window === b.window && a.model === b.model

const lastEnding = <T extends Limit>(limits: readonly T[]): T[] =>
  [...limits].sort((a, b) => b.until - a.until).slice(0, COOLDOWNS_MAX)

const newestAgents = <T extends { at: number }>(all: readonly T[]): T[] => {
  if (all.length <= AGENTS_MAX) return [...all]
  const oldest = new Set([...all].sort((a, b) => a.at - b.at).slice(0, all.length - AGENTS_MAX))
  return all.filter((each) => !oldest.has(each))
}

const recent = (events: readonly KeptEvent[], now: number): KeptEvent[] => events.filter(({ at }) => at > now - EVENTS_MS)

/** Adds what happened but for what is there already, is over a day old, or is from before the first of a full list: that one was
 *  there, and has gone. */
function addEvents(draft: State, events: readonly NewEvent[], now: number): void {
  for (const event of events) {
    const { agentId, kind, at } = event, kept = recent(draft.events, now)
    if (at <= now - EVENTS_MS || kept.some((each) => each.agentId === agentId && each.kind === kind && each.at === at)) continue
    if (kept.length === EVENTS_MAX && kept.every((each) => each.at > at)) continue
    draft.events = [...kept, { seq: ++draft.seq, ...event }].slice(-EVENTS_MAX)
  }
}

/** Two words of one limit: each part's latest, so that every computer makes the same of them, whichever it hears first. */
const laterOf = (a: Cooldown, b: Cooldown): Cooldown =>
  cooldown({ ...a, until: Math.max(a.until, b.until) }, Math.max(a.hitAt, b.hitAt), Math.max(a.ended ?? -1, b.ended ?? -1))

/** A limit that was met again after the reading that ended it has not ended. */
const cooldown = (limit: Limit, hitAt: number, ended: number | undefined): Cooldown =>
  ({ ...limitOf(limit), hitAt, ...(ended !== undefined && ended >= hitAt ? { ended } : {}) })

// What is read, from the files or from another computer: a record out of its bounds is dropped, and its neighbors stay.

const items = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const isEngine = (value: unknown): value is AccountEngine => ENGINES.includes(value as AccountEngine)
const isKey = (value: unknown): value is string => typeof value === 'string' && KEY.test(value)
const isId = (value: unknown): value is string => typeof value === 'string' && value !== ''
export const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const isTime = (value: unknown, latest: number): value is number => isCount(value) && value <= latest

function accountsFrom(value: Record<string, unknown>, deps: StoreDeps): Accounts {
  const folders = items(value.folders).flatMap((entry) => folderFrom(entry) ?? [])
  const from: Accounts = {
    folders: [
      ...ENGINES.map((engine) => folders.find((folder) => folder.engine === engine && folder.home === null)
        ?? { ...newFolder(engine, null), id: profileId(engine, 'default') }),
      ...folders.filter((folder) => folder.home !== null),
    ],
    accounts: sharedFrom(value.accounts, ANY_TIME),
    aside: items(value.aside).flatMap((entry) => limitFrom(entry, ANY_TIME) ?? []),
    heard: items(value.heard).flatMap((entry) => heardFrom(entry, ANY_TIME) ?? []),
    lastNumbers: lastNumbersFrom(value.lastNumbers),
  }
  for (const folder of from.folders) {
    if (folder.home !== null && !folder.removed) stand(from, folder, deps.now())
    // A file an older release wrote has none: the highest of its records is it.
    if (folder.home !== null) raiseLastNumber(from, folder)
  }
  return from
}

const stateFrom = (value: Record<string, unknown>, now: number): State => ({
  ...eventsFrom(value),
  cooldowns: cooldownsFrom(value.cooldowns, now),
  picks: items(value.picks).flatMap((entry) => {
    const { agentId, at } = fields(entry)
    return isId(agentId) && isTime(at, ANY_TIME) ? [{ agentId, at }] : []
  }),
  handled: items(value.handled).flatMap((entry) => {
    const { id, agentId, until } = fields(entry)
    return isId(id) && isId(agentId) && isTime(until, ANY_TIME) ? [{ id, agentId, until }] : []
  }),
  switches: items(value.switches).flatMap((entry) => switchFrom(entry) ?? []),
  signIns: signInsOf(items(value.signIns).flatMap((entry) => {
    const { engine, id, at } = fields(entry)
    return isEngine(engine) && isId(id) && isTime(at, now + AHEAD_MAX_MS) ? [{ engine, id, at }] : []
  }), now),
  moves: ENGINES.flatMap((engine) => items(value.moves).flatMap((entry) => moveFrom(entry) ?? []).filter((each) => each.engine === engine).slice(0, 1)),
})

/** A Move all, each of its lists to the queue's bound. A reason is a word: a later version may know another. */
function moveFrom(entry: unknown): Batch | null {
  const { engine, moveId, to, at, now, waiting, asked, moved, stayed } = fields(entry)
  if (!isEngine(engine) || !isId(moveId) || !isId(to) || !isTime(at, ANY_TIME) || asked !== null && !isId(asked) && !Array.isArray(asked)) return null
  if (typeof now !== 'boolean') return null
  const ids = (value: unknown): string[] => items(value).filter(isId).slice(0, AGENTS_MAX)
  return {
    engine, moveId, to, at, now, waiting: ids(waiting),
    // One alone, as it was written before #6398.
    asked: (isId(asked) ? [asked] : ids(asked)).slice(0, TOGETHER_MAX), moved: ids(moved),
    stayed: items(stayed).flatMap((each) => {
      const { agentId, why, from } = fields(each)
      return isId(agentId) && typeof why === 'string' && /^[a-z_]{1,32}$/.test(why)
        ? [{ agentId, why: why as SwitchWhy, ...(isId(from) ? { from } : {}) }] : []
    }).slice(0, AGENTS_MAX),
  }
}

/** The newest of each account, within their bounds, oldest first. */
const signInsOf = (marks: readonly SignIn[], now: number): SignIn[] => marks
  .filter((each, i) => now - each.at < SIGN_INS_MS && !marks.slice(i + 1).some((later) => later.engine === each.engine && later.id === each.id))
  .slice(-SIGN_INS_MAX)

const startFrom = (value: unknown): Start | null => {
  const { from, to } = fields(value)
  return typeof from === 'number' && typeof to === 'number' ? { from, to } : null
}
function cutFrom(value: unknown): Cut {
  const { engine, start, next, conversation, home } = fields(value)
  return { engine: String(engine), start: startFrom(start), ...(next === undefined ? {} : { next: startFrom(next) }),
    ...(isId(conversation) ? { conversation } : {}), ...(typeof home === 'string' && isAbsolute(home) ? { home } : {}) }
}

function switchFrom(entry: unknown): SwitchRecord | null {
  const { agentId, engine, stop, from, to, by, named, self, mayEnd, step, said, creationId, inputId, at, now, interrupted, tried, cuts } = fields(entry)
  if (!isId(agentId) || !isEngine(engine) || (stop !== null && !isId(stop)) || !isId(to)) return null
  // None: of an agent in a folder on no list (#6416).
  if (from !== '' && !isId(from)) return null
  if (!SWITCH_BY.includes(by as SwitchBy) || !STEPS.includes(step as SwitchRecord['step'])) return null
  if (!isId(creationId) || !isId(inputId) || !isTime(at, ANY_TIME)) return null
  return {
    agentId, engine, stop, from, to, by: by as SwitchBy, named: named === true, self: self === true, mayEnd: isCount(mayEnd) ? mayEnd : 0,
    step: step as SwitchRecord['step'], said: said === true, creationId, inputId, at,
    ...(now === true ? { now } : {}), ...(interrupted === true ? { interrupted } : {}),
    ...(Array.isArray(tried) ? { tried: tried.filter(isId).slice(0, TRIED_MAX) } : {}),
    ...(Array.isArray(cuts) ? { cuts: cuts.slice(0, CUTS_MAX).map(cutFrom) } : {}),
  }
}

/** A file from before there were any has none, and the next one is the first. */
function eventsFrom(value: Record<string, unknown>): Pick<State, 'events' | 'seq'> {
  const events = items(value.events).flatMap((entry) => eventFrom(entry) ?? []).sort((a, b) => a.seq - b.seq).slice(-EVENTS_MAX)
  return { events, seq: Math.max(isTime(value.seq, ANY_TIME) ? value.seq : 0, events.at(-1)?.seq ?? 0) }
}

function eventFrom(entry: unknown): KeptEvent | null {
  const { seq, agentId, at, account, kind, limit, by, from, to, why } = fields(entry)
  if (!isTime(seq, ANY_TIME) || !isId(agentId) || !isTime(at, ANY_TIME) || account !== null && !isId(account)) return null
  const its = { seq, agentId, at, account }
  if (kind === 'limit') {
    const { window, model, resetsAt } = fields(limit)
    if (!LIMITS.includes(window as LabelledLimit['window']) || resetsAt !== null && !isTime(resetsAt, ANY_TIME)) return null
    return { ...its, kind, limit: { window: window as LabelledLimit['window'], ...(typeof model === 'string' && isName(model) ? { model } : {}), resetsAt } }
  }
  // A later version may know another reason: it is a word all the same.
  if (kind !== 'switched' && kind !== 'not_switched' || !SWITCH_BY.includes(by as SwitchBy)) return null
  const reason = typeof why === 'string' && /^[a-z_]{1,32}$/.test(why) ? { why: why as SwitchWhy } : {}
  return { ...its, kind, by: by as SwitchBy, ...(isId(from) ? { from } : {}), ...(isId(to) ? { to } : {}), ...reason }
}

function folderFrom(entry: unknown): Folder | null {
  const { id, engine, home, real, made, adding, key, keySince, account, own, linked, there, inUse, removed, removedFolder, removedByPerson, dismissed } = fields(entry)
  if (!isEngine(engine) || typeof id !== 'string' || typeof real !== 'string') return null
  if (home !== null && typeof home !== 'string') return null
  const [row] = sharedFrom([{ ...fields(own), engine, key: id }], ANY_TIME)
  return {
    id, engine, home, real, made: made === true, ...(adding === true ? { adding } : {}), key: isKey(key) ? key : null,
    ...(isTime(keySince, ANY_TIME) ? { keySince } : {}),
    ...(isKey(account) ? { account } : row ? { own: rowIn(row) } : {}),
    linked: linked === true, there: there === true,
    ...(inUse === true ? { inUse } : {}), ...(removed === true ? { removed } : {}),
    ...(removed === true && removedFolder !== undefined ? { removedFolder: typeof removedFolder === 'string' ? removedFolder : null } : {}),
    ...(removed === true && removedByPerson === true ? { removedByPerson } : {}),
    ...(isKey(dismissed) ? { dismissed } : {}),
  }
}

const rowIn = ({ name, place, number }: SharedAccount): Row => ({ ...(name ? { name } : {}), place, number })

function lastNumbersFrom(value: unknown): Record<AccountEngine, number> {
  const kept = fields(value)
  return Object.fromEntries(ENGINES.map((engine) => [engine, isNumber(kept[engine]) ? kept[engine] : 0])) as Record<AccountEngine, number>
}

function limitFrom(entry: unknown, latest: number): Limit | null {
  const { engine, key, window, model, until } = fields(entry)
  if (!isEngine(engine) || !isKey(key) || !isTime(until, latest)) return null
  const which = windowFrom(window, model)
  return which && { engine, key, ...which, until }
}

function windowFrom(window: unknown, model: unknown): { window: LimitWindow; model?: string } | null {
  if (!WINDOWS.includes(window as LimitWindow)) return null
  if (window !== 'model') return { window: window as LimitWindow }
  return model !== null && isName(model) ? { window, model } : null
}

function cooldownsFrom(value: unknown, now: number): Cooldown[] {
  const latest = now + AHEAD_MAX_MS
  return items(value).flatMap((entry) => {
    const { hitAt, ended } = fields(entry), limit = limitFrom(entry, latest)
    if (!limit || limit.until <= now || !isTime(hitAt, latest) || (ended !== undefined && !isTime(ended, latest))) return []
    return [cooldown(limit, hitAt, ended)]
  })
}

function heardFrom(entry: unknown, latest: number): Heard | null {
  const { machineId, at, accounts } = fields(entry)
  if (typeof machineId !== 'string' || !machineId || !isTime(at, latest) || !Array.isArray(accounts)) return null
  const read = { claude: new Set<string>(), codex: new Set<string>() }
  return {
    machineId, at, accounts: accounts.flatMap((each) => {
      const { engine, key, windows } = fields(each)
      if (!isEngine(engine) || !isKey(key) || !Array.isArray(windows)) return []
      if (read[engine].has(key) || read[engine].size === HEARD_ACCOUNTS_MAX) return []
      read[engine].add(key)
      const readings = windows.flatMap((window) => readingFrom(window, latest) ?? [])
      return [{ engine, key, windows: readings.slice(0, HEARD_WINDOWS_MAX) }]
    }),
  }
}

function readingFrom(entry: unknown, latest: number): UsageWindow | null {
  const { window, model, usedPercent, resetsAt, at } = fields(entry)
  const which = windowFrom(window, model)
  if (!which || !Number.isFinite(usedPercent) || (usedPercent as number) < 0) return null
  if ((resetsAt !== null && !isTime(resetsAt, latest)) || !isTime(at, latest)) return null
  return { ...which, usedPercent: usedPercent as number, resetsAt, at }
}
