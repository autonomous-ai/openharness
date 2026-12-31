/**
 * The account folders: a new one made for the person, one of theirs linked, and an account taken out again.
 *
 * A folder Harness made is signed out first, by the engine's own logout: under that folder alone, never System default and
 * never one the person made. Then it is deleted by the one walk (folderRemoval.ts), which follows no link and keeps what
 * holds conversations, as one made for an account that nobody signed in to is ([takeUnused]). A folder of the person's is
 * never signed out nor deleted: it loses only the links Harness put in it (harnessLinks.ts). Either leaves its engine's
 * list. No folder, no email and nothing an engine said is in a log line.
 */
import { createHash } from 'node:crypto'
import { mkdir, readdir, realpath, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { harnessPath } from '../config/harnessHome.js'
import type { AgentView } from '../core/api.js'
import { accountHome } from '../lib/accountHome.js'
import { ADDING } from '../lib/addingAccount.js'
import { realFolder } from '../lib/codexProfiles.js'
import { CLAUDE_ENV, claudeStatus, codexSignedIn } from '../lib/engineAccount.js'
import { engineBin } from '../lib/engineBin.js'
import { engineRunner, notOver, type StartEngine } from '../lib/engineCommand.js'
import { launchCodexHome, launchHomeOf } from '../lib/engineHomes.js'
import { startEngine } from '../lib/engineProcess.js'
import { errorKind } from '../lib/log.js'
import { within } from '../lib/pathContainment.js'
import { answered } from './answered.js'
import { homeOf } from './choices.js'
import { isShared, shareHistory } from './claudeHistory.js'
import { isCodexShared, shareCodexHistory } from './codexHistory.js'
import type { CoreDoor } from './coreDoor.js'
import { holdsHistory, isRemoving, ownFolder, removeFolder, removeLeftovers, type Leftovers, type Removal } from './folderRemoval.js'
import { unlinkHarnessLinks } from './harnessLinks.js'
import { straightenLinks } from './historyLinks.js'
import type { ProfileLists } from './profileLists.js'
import type { Stays } from './stoppedToDefault.js'
import { prepareSetup } from './setup.js'
import { setupRecordFile } from './setupRecords.js'
import { folderIn, isOne, linkedFolders, see, type AccountStore, type Seen } from './store.js'
import type { Account, AccountEngine, Identity } from './types.js'

export interface FoldersDeps {
  store: AccountStore
  door: Pick<CoreDoor, 'endSignIn' | 'signInStands'>
  /** Where a folder made is linked, and one removed is unlinked: the lists' one writer. */
  lists: Pick<ProfileLists, 'link' | 'unlink'>
  identities: { read(account: Pick<Account, 'engine' | 'home'>, fresh?: boolean): Promise<Identity> }
  dataDir: string
  /** What a session launches with: System default is the folder it names. */
  env(): Promise<NodeJS.ProcessEnv>
  /** Whether the login shell said its part of that. */
  shellAnswers(): Promise<boolean>
  /** Every agent of this computer: a Codex account's conversations move only while none of them uses it (codexHistory.ts). */
  rows(): Promise<readonly AgentView[]>
  /** Injected, as the four below, so that a spec is in no real home, sees what starts and waits for no 25 s. */
  home?: string
  start?: StartEngine
  logoutMs?: number
  signOutMs?: number
  turnMs?: number
  /** Where Claude Code keeps a sign-in: a Mac's keychain, or a file in its folder. */
  platform?: NodeJS.Platform
  /** The walks that delete a folder Harness made and take Harness's links out of one of the person's: a spec's own fails or
   *  waits. */
  removeFolder?: typeof removeFolder
  unlinkHarnessLinks?: typeof unlinkHarnessLinks
  /** The start's look at whether a Claude Code account's history is System default's already: a spec's own waits. */
  isShared?: typeof isShared
  /** How each add and each remove ended, once each: a repeat that [once] merges, or of a [creationId] made before, is none.
   *  A start's own removals are none: nobody asked for them. */
  addEnded?: (engine: AccountEngine, end: AddEnd) => void
  removeEnded?: (engine: AccountEngine, end: RemoveEnd) => void
  /** Told of a Codex status run that Harness ended past its bound, to count (lib/engineAccount.ts). */
  statusEndedByHarness?: () => void
}

export type AddEnd = 'ok' | 'too_many' | 'failed'
export type RemoveEnd = 'ok' | 'in_use' | 'failed'
export type TwinEnd = 'gone' | 'stays' | 'later'

export interface Folders {
  /** A new folder of Harness's, linked, with the person's setup in it. Not signed in. Asked again with the [creationId] it
   *  was asked with before, it answers the same account, and finishes what was not. */
  make(engine: AccountEngine, creationId: string): Promise<{ account: Account } | { error: 'TOO_MANY' | 'FAILED' }>
  /** [rows]: every agent of this computer, the stopped ones too, as the core says now. [leave] is given those that use the
   *  account, to take them off it before it is signed out: a refusal it answers stops the removal, with nothing more done;
   *  else `stays`, the stopped ones it left where they are (stoppedToDefault.ts), which never hold it and are said with
   *  `ok`. Those still on it after that hold it: `agents`, their ids. Then its folder goes off the list: one Harness made is
   *  signed out and deleted, but for what holds conversations, theirs too; one of the person's loses Harness's links in it.
   *  While one of them is to move `later`, its record alone is marked removed, for a start to finish. `FOLDER_NOT_REMOVED`:
   *  that stopped part way, and the account is listed still. */
  remove<L extends { error: string }>(id: string, rows: () => Promise<readonly AgentView[]>, leave: Leave<Added, L>): Promise<Removed | L>
  /** Takes the account [id] and its folder away, when `Add account` made it, nobody is signed in there, no sign-in runs
   *  there and none of [rows] uses it. Else it stays as it is, and may be asked for again. */
  takeUnused(id: string, rows: readonly AgentView[]): Promise<void>
  /** Takes the account [id], being added, away with its folder: its sign-in was another added account's login (#5899). It
   *  is signed out there first, then goes as [takeUnused] takes one: the links in its folder go, never what they lead to.
   *  `stays`: as one that is not being added, one a Remove takes off now, one somebody signed in to since, another folder in
   *  its place, or one whose first sign-out failed. `later`: it could not go yet, as while a file in it is open. It may be asked
   *  for [again] then, with every agent's row as in [takeUnused]: `later` also when one of them uses it, a sign-in into it
   *  runs as it is asked for, or its sign-out fails. */
  takeTwin(id: string, again?: readonly AgentView[]): Promise<TwinEnd>
  /** Whether that account is being taken off now, from the moment [remove] was asked until its sign-out is over, also one
   *  that answered as failed before that. */
  isLeaving(id: string): boolean
  /** The person's own link of [path], put on its list by [write] (profileLists.ts). What they link they want: in one turn,
   *  so that no walk and no step of a Remove comes between, every mark of a removal of that folder is dropped, of either
   *  engine and by whatever path its record has it, and so is that of being added; then [write]. Nothing in it goes for
   *  those, now or at a later start: it is a new account. `NOT_FOUND` for a folder that goes itself: one a Remove takes off
   *  now, one a walk left under its private name, or one inside those or inside one marked removed. Rejects, with nothing
   *  written, when a mark can't be dropped, or the turn doesn't come in its time. */
  linkByHand<T>(path: string, write: () => Promise<T>): Promise<T | { error: 'INVALID_PATH' | 'NOT_FOUND' }>
  /** Once a start, once the core has said where its agents are: what an earlier release left, and a Remove left for a
   *  start (#5896). First each folder a walk left under its private name as the service went (folderRemoval.ts
   *  `removeLeftovers`): back at its path while a record or an agent of [rows] names it, for the steps below, else
   *  walked. Then a folder of the person's that was on the list as the service started is removed as [remove] does it,
   *  its agents given to [leave] first; then each folder marked removed whose path is still listed, or whose record is
   *  kept while its folder is gone, is finished as Remove finishes one, but for the sign-out, done as it was removed. One
   *  linked by hand meanwhile ([linkByHand]) is marked no more, and is left whole; so is what may be another folder at its
   *  path.
   *  [leave] moves the stopped agents on a folder to System default before anything of it goes, and never moves a
   *  running one: a folder an agent runs in, one with agents to move `later`, and one of the person's that any agent
   *  stays on are left as they are for the next start. Never rejects. */
  finishRemovals(rows: () => Promise<readonly AgentView[]>, leave: Leave<{ engine: AccountEngine; home: string; made: boolean }, never>): Promise<void>
  /** Once the core takes requests at a start, and again after each reconnection (services/accounts.ts, #6140): each
   *  account Harness made whose history is not linked yet gets the person's setup and history, as before a switch, so an
   *  agent moved before that has its history again (#5832, #5900); and one linked through another account's folder is linked
   *  straight, while it has no agent (#6416). Never rejects. */
  setUpAll(): Promise<void>
}

/** Of one engine, System default aside. */
const ACCOUNTS_MAX = 32
const LOGOUT_MS = 20_000
/** Of a whole sign-out: the sign-ins' end, the logout's turn, the logout and the look after it. The core waits 30 s for a
 *  service's answer (core/serviceLinks.ts). */
const SIGN_OUT_MS = 25_000
/** How long a person's link waits for its turn behind a walk or a sign-out, inside those same 30 s with its looks. */
const TURN_MS = 15_000
/** Of a logout's output, which nobody reads. */
const OUTPUT_MAX = 64 * 1024
const ENGINES: readonly AccountEngine[] = ['claude', 'codex']
const VARIABLE = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' } as const
const LOGOUT = { claude: ['auth', 'logout'], codex: ['logout'] }

type Added = Account & { home: string }
/** A folder an account was in: one on the lists, or one whose record is marked removed (store.ts `removedFolders`).
 *  [byPerson]: it goes by the person's own Remove, which its record then says. */
type Place = Pick<Account, 'id' | 'engine' | 'made'> & { home: string; byPerson?: boolean }
/** What takes the agents on an account's folder off it, before anything of the folder goes: a refusal [L] stops there. */
type Leave<P, L> = (account: P, on: AgentView[]) => Promise<L | { stays: Stays[] }>
/** Where a folder Harness made is now. [real]: its own folder, to delete; null while [there] is another folder in its place,
 *  a link or System default's. */
type Where = { there: boolean; real: string | null }
type Made = Awaited<ReturnType<Folders['make']>>
type Removed = { ok: true; stays: Stays[] } | { error: 'IN_USE'; agents: string[] } | { error: 'NOT_FOUND' | 'SIGN_OUT_FAILED' | 'FOLDER_NOT_REMOVED' }
type NotRemoved = { error: 'SIGN_OUT_FAILED' | 'FOLDER_NOT_REMOVED' }

export function createFolders({
  store, door, lists, identities, dataDir, env, shellAnswers, rows, home = accountHome(), start = startEngine, logoutMs = LOGOUT_MS,
  signOutMs = SIGN_OUT_MS, turnMs = TURN_MS, platform = process.platform, removeFolder: walk = removeFolder,
  unlinkHarnessLinks: unlinkLinks = unlinkHarnessLinks, isShared: historyShared = isShared, addEnded = () => {},
  removeEnded = () => {}, statusEndedByHarness,
}: FoldersDeps): Folders {
  const log = (line: string): void => console.log(line)
  const making = new Map<string, Promise<Made>>()
  /** The removals under way, by account: [atStart], the start's own. */
  const removing = new Map<string, { atStart: boolean; run: Promise<object> }>()
  /** The sign-outs under way, each its own, until its logout has ended: one given up on still runs, also after its Remove
   *  answered and beside the next Remove's. */
  const signingOut = new Set<{ id: string }>()
  const isLeaving = (id: string): boolean => removing.has(id) || [...signingOut].some((each) => each.id === id)
  /** The paths of the accounts those found, until each is over. A take-away under way may forget such a record
   *  meanwhile ([takeUnusedOne]): a folder made then at its path would have its id (store.ts `look`), and that Remove
   *  would sign it out and delete it. None is made at one. */
  const leaving = new Set<string>()
  /** The setups on their way, by account. */
  const settingUp = new Map<string, Promise<void>>()
  /** The texts on each list as this service starts, read before it answers any request: a folder by none of them was linked
   *  since, also during the first look, and is not an earlier run's to finish ([finishRemovals]). Nor is one linked by hand
   *  since: its texts leave these ([linkByHand]). */
  const listedBefore = { claude: textsOf('claude'), codex: textsOf('codex') }
  /** Whether [place] is listed by one of those texts. By any it is listed by: its record may name it by one linked since. */
  const wasListed = ({ id, engine, home: own }: Place): boolean => [own, ...store.listedAs(id)].some((text) => listedBefore[engine].has(text))
  let last: Promise<unknown> = Promise.resolve()

  /** One account added at a time, so that two at once are counted as two. */
  function inTurn<T>(add: () => Promise<T>): Promise<T> {
    const done = last.then(add)
    last = done.catch(() => {})
    return done
  }

  /** [step] in turn, when that comes within [turnMs]. Else this rejects, and [step] never runs. */
  const inTurnSoon = <T>(step: () => Promise<T>): Promise<T> => new Promise((resolve, reject) => {
    let late = false
    const timer = setTimeout(() => {
      late = true
      reject(Object.assign(new Error('its turn did not come'), { code: 'TIMEOUT' }))
    }, turnMs)
    void inTurn(async () => {
      if (late) return
      clearTimeout(timer)
      await step().then(resolve, reject)
    })
  })

  const profilesOf = (engine: AccountEngine): string => harnessPath(`${engine}-profiles`, home)
  const added = (engine: AccountEngine): Added[] => store.list(engine).filter((account): account is Added => account.home !== null)
  const find = (id: string): Added | undefined => ENGINES.flatMap(added).find((account) => account.id === id)
  /** [find], or the folder of a record marked removed, which a start finishes. */
  const placeOf = (id: string): Place | undefined => find(id) ?? store.removedFolders().find((place) => place.id === id)
  /** Ends the sign-ins into [id]'s folder. One no list has, as a removed one, has none: no sign-in starts there, as only an
   *  added account's folder is signed in to (services/engineProbe.ts), and its Remove ended those before it was marked. */
  const endSignIns = async (id: string): Promise<void> => { if (find(id)) await door.endSignIn(id) }
  async function isFull(engine: AccountEngine): Promise<boolean> {
    await store.look()
    return added(engine).length >= ACCOUNTS_MAX
  }

  async function makeOne(engine: AccountEngine, creationId: string): Promise<Made> {
    const folders = profilesOf(engine)
    const mark = markOf(creationId)
    let made: string | undefined
    try {
      const account = await inTurn(async () => {
        const before = await markedBy(folders, mark, new Set(store.folders().flatMap((each) => each.removed ? [each.home, each.real] : [])))
        if (!before && await isFull(engine)) return null
        const folder = before ?? (made = await newFolder(folders, new Set([...store.homes(engine), ...leaving]), store.lastNumber(engine)))
        if (made) for (const name of [mark, ADDING]) await writeFile(join(made, name), '', { flag: 'wx', mode: 0o600 })
        const linked = await lists.link(engine, folder)
        if ('error' in linked) throw Object.assign(new Error('not linked'), { code: linked.error })
        return store.add(engine, linked.path)
      })
      if (!account) {
        addEnded(engine, 'too_many')
        return { error: 'TOO_MANY' }
      }
      await setUp(account)
      if (made) addEnded(engine, 'ok')
      return { account }
    } catch (error) {
      log(`[accounts] ${engine} folder not made · ${errorKind(error)}`)
      if (made) await takeBack(made, mark)
      addEnded(engine, 'failed')
      return { error: 'FAILED' }
    }
  }

  async function setUpAll(): Promise<void> {
    try { await store.look() } catch (error) { return log(`[accounts] setups not brought · ${errorKind(error)}`) }
    // One whose history is linked already, as every account this release makes, has nothing to bring at a start. An account
    // is one Harness made, by a sign-in (#5844): a folder of the person's that an earlier release took as one gets nothing,
    // and leaves the lists once the core says where its agents are (finishRemovals).
    for (const engine of ENGINES) for (const account of added(engine)) {
      // Nor one a Remove takes off now, or took off since this list was read: its step would write into a folder that
      // is no account's, and move the history it keeps. Asked in the turn its step starts in: a later Remove waits.
      if (!account.made || removing.has(account.id) || !find(account.id)) continue
      // The look is part of the step: a Remove that comes during it waits for the whole step.
      await setting(account, async () => {
        const others = [...added(engine), ...madeRemoved(engine)].flatMap(({ id, home }) => id === account.id ? [] : [home, ...store.listedAs(id)])
        await straightenLinks({ engine, home: account.home, others, source: sourceOf(engine),
          // A stopped agent counts: right after its own start the core says that of one that runs, until it has found it again.
          inUse: async () => (await rowsOn(account, await rows())).length > 0 })
        try { if (await (engine === 'claude' ? historyShared : isCodexShared)(account.home)) return } catch (error) {
          log(`[accounts] ${engine} setup not brought · ${errorKind(error)}`)
          return
        }
        await prepare(account)
      })
    }
  }

  const sourceOf = (engine: AccountEngine) => async (): Promise<string> => defaultFolder(engine, await launchEnv())
  /** The folders Harness made whose removal waits for a start. */
  const madeRemoved = (engine: AccountEngine) => store.removedFolders().filter((each) => each.engine === engine && each.made)

  /** Before [place]'s folder goes, or Harness's links in one of the person's: the other accounts' links through it are led past
   *  it, or their history would lead nowhere from then on (#6416). Also while an agent runs there: it would lose every line, not
   *  one at worst. A setup of theirs is not waited for: it can move thousands of files, and leaves a link that is there as it
   *  is. A history kept in the folder itself, as an earlier release left it, first moves to System default's, as at a start: not
   *  with an agent that [stays] there, whose files stay too. A link that leads nowhere counts as one of those until that is
   *  done, as such a move may have been cut short. Throws where one leads there still: [place] stays then. */
  async function leadPast(place: Place, stays: readonly Stays[]): Promise<void> {
    const { engine, home } = place, source = sourceOf(engine)
    const others = [home, await realOf(home), ...store.listedAs(place.id)], goes = place.made ? 'deleted' : 'unlinked'
    const led = async (aside: boolean): Promise<boolean> => {
      let all = true
      for (const each of [...added(engine), ...madeRemoved(engine)]) {
        if (!each.made || each.id === place.id) continue
        if (!await straightenLinks({ engine, home: each.home, others, source, inUse: async () => false, goes, aside })) all = false
      }
      return all
    }
    const moves = place.made && !stays.length
    if (await led(moves)) return
    if (moves) {
      if (engine === 'claude') await shareHistory({ home, source: await source(), number: find(place.id)?.number ?? null })
      else await shareCodexHistory({ home, source: await source() }, { inUse: () => runsOn(place), homes: allHomes() })
      if (await led(!await (engine === 'claude' ? isShared : isCodexShared)(home))) return
    }
    throw Object.assign(new Error('another account leads there'), { code: 'HISTORY_LEADS_THERE' })
  }

  /** The person's setup, as far as it can come: without it the account is one all the same, and it is brought again before
   *  an agent moves there. */
  const setUp = (account: Account): Promise<void> => setting(account, () => prepare(account))

  /** [step] of [account]'s setup, which never rejects, in [settingUp] from its start: a Remove waits for it. */
  async function setting(account: Account, step: () => Promise<void>): Promise<void> {
    const run = step()
    settingUp.set(account.id, run)
    await run
    if (settingUp.get(account.id) === run) settingUp.delete(account.id)
  }

  async function prepare(account: Account): Promise<void> {
    try {
      const launch = await env()
      await prepareSetup(account, defaultFolder(account.engine, launch), {
        dataDir, env: launch, leaving: isLeaving, homes: allHomes(), inUse: async () => account.home !== null && runsOn(account as Added),
      })
    } catch (error) { log(`[accounts] ${account.engine} setup failed · ${errorKind(error)}`) }
  }

  const allHomes = (): string[] => ENGINES.flatMap(added).map(({ home }) => home)
  /** An agent that runs there may write a conversation as it moves; one stopped writes nothing. */
  const runsOn = async (place: Place): Promise<boolean> => (await rowsOn(place, (await rows()).filter(({ active }) => active))).length > 0

  /** What a session launches with, once the login shell has said its part: until then System default may be any folder. */
  async function launchEnv(): Promise<NodeJS.ProcessEnv> {
    if (!await shellAnswers()) throw Object.assign(new Error('shell not read'), { code: 'SHELL_NOT_READ' })
    return env()
  }

  /** Signs [id] out under its folder, while its path still leads to [real], the folder [whereMade] found. True: nobody is
   *  signed in there, and no sign-in runs that could change it. A [twin]'s sign-in, a login another added account has
   *  (#5899): Codex's own logout revokes that sign-in alone, and its twin stays in (Codex 0.175, 2026-12-22). Claude Code's,
   *  not yet seen so, goes from this computer alone where it can: a file in the folder, which goes with it. In a Mac's
   *  keychain only its own logout clears it. */
  async function signOut(id: string, engine: AccountEngine, real: string, twin: boolean): Promise<boolean> {
    const out = { id }
    signingOut.add(out)
    let logout: Promise<unknown> = Promise.resolve()
    try {
      // One that waits at its page goes on for 15 minutes, and its browser would sign the folder in again.
      await endSignIns(id)
      // This may read the shell again, and what it says then is part of that.
      const launch = await launchEnv()
      // Looked at again, as that took its time: what the path leads to now is what would be signed out.
      await store.look()
      const account = placeOf(id)
      const [there, standard] = await Promise.all([account ? see(account.home) : null, see(defaultFolder(engine, launch))])
      if (!account?.made || !there || there.real !== real || standard && isOne(standard, there)) {
        throw Object.assign(new Error('another folder'), { code: 'FOLDER_CHANGED' })
      }
      if (twin && engine === 'claude' && platform !== 'darwin') {
        await endSignIns(id)
        return true
      }
      const run = engineRunner({ engine, bin: engineBin(engine), env: under(account, launch), cwd: home, maxBytes: OUTPUT_MAX, dataDir, log }, {
        start: (asked) => {
          const begun = start(asked)
          logout = begun.ended
          return begun
        },
      })
      const answer = await run(LOGOUT[engine], logoutMs)
      // What the logout says is not taken. But with a key set, in the shell or in the folder's settings, an engine is never
      // said to be signed out: then it is the logout's own end.
      const { state } = await identities.read(account, true)
      if (state !== 'out' && !(state === 'apiKey' && answer.code === 0)) {
        log(`[accounts] ${engine} sign-out failed · still ${state} · ${notOver(engine, answer)?.reason ?? `exit ${answer.code}`}`)
        return false
      }
      // And one begun meanwhile, from another screen.
      await endSignIns(id)
      return true
    } catch (error) {
      log(`[accounts] ${engine} sign-out failed · ${errorKind(error)}`)
      return false
    } finally { void logout.then(() => signingOut.delete(out)) }
  }

  /** [signOut], answered in its time. One that takes longer goes on by itself, and its account is on the list still, signed
   *  out or not. */
  async function signedOut(id: string, engine: AccountEngine, real: string, twin: boolean): Promise<boolean> {
    const over = new AbortController()
    const late = delay(signOutMs, 'late' as const, { signal: over.signal }).catch(() => false)
    const answer = await Promise.race([signOut(id, engine, real, twin), late])
    over.abort()
    if (answer === 'late') log(`[accounts] ${engine} sign-out failed · not over in its time`)
    return answer === true
  }

  /** Counted once its account is found, and only a person's: a gone one's engine is not known, and an app that asks again
   *  reads NOT_FOUND as done. */
  async function removeOne<L extends { error: string }>(id: string, rows: () => Promise<readonly AgentView[]>, leave: Leave<Added, L>,
    atStart: boolean): Promise<Removed | L> {
    await store.look()
    const account = find(id)
    if (!account) return { error: 'NOT_FOUND' }
    leaving.add(account.home)
    let answer: Removed | L
    try { answer = await removeFound(account, rows, leave, atStart) } catch (error) {
      if (!atStart) removeEnded(account.engine, 'failed')
      throw error
    } finally { leaving.delete(account.home) }
    if (!atStart) removeEnded(account.engine, removeEnd(answer))
    return answer
  }

  async function removeFound<L extends { error: string }>(account: Added, rows: () => Promise<readonly AgentView[]>,
    leave: Leave<Added, L>, atStart: boolean): Promise<Removed | L> {
    const off = await agentsOff(account, rows, leave)
    if (!('stays' in off)) return off
    const { stays } = off
    if (account.made) return await removeMade(account, stays) ?? { ok: true, stays }
    if (atStart && staysAtStart(account, stays)) return { error: 'FOLDER_NOT_REMOVED' }
    const place = { ...account, byPerson: !atStart }
    try {
      await leadPast(account, stays)
      await lastly(place, stays, async () => {
        if (atStart && !wasListed(account)) return
        await leaveLists(place)
        log(`[accounts] ${account.engine} folder of the person's · off the list`)
      })
      return { ok: true, stays }
    } catch (error) { return notRemoved(account, errorKind(error)) }
  }

  /** [leave] is given the agents of [rows] on [place], to take them off it: a refusal it answers stops there. Those still on
   *  it then hold it, `IN_USE`. Else `stays`: the stopped ones it left where they are, which never hold it. */
  async function agentsOff<P extends Place, L extends { error: string }>(place: P, rows: () => Promise<readonly AgentView[]>,
    leave: Leave<P, L>): Promise<L | { error: 'IN_USE'; agents: string[] } | { stays: Stays[] }> {
    const left = await leave(place, await rowsOn(place, await rows()))
    if (!('stays' in left)) return left
    // One that runs holds it, also one resumed as it was being moved.
    const kept = new Set(left.stays.filter(({ why }) => why !== 'running').map(({ agentId }) => agentId))
    const agents = (await rowsOn(place, await rows())).filter((row) => row.active || !kept.has(row.agentId)).map(({ agentId }) => agentId)
    if (agents.length) return { error: 'IN_USE', agents }
    await settingUp.get(place.id)
    return { stays: left.stays.filter(({ agentId }) => kept.has(agentId)) }
  }

  /** Signs [account], a folder Harness made, out, then deletes it but for the files of [stays] (#5896). Another folder in its
   *  place, a link or System default's, is neither signed out nor walked: it only leaves the list. */
  async function removeMade(account: Added, stays: readonly Stays[]): Promise<NotRemoved | null> {
    let at: Where
    try {
      // Before the sign-out: a link put in its place is never signed out.
      at = await whereMade(account)
    } catch (error) {
      log(`[accounts] ${account.engine} sign-out failed · ${errorKind(error)}`)
      return { error: 'SIGN_OUT_FAILED' }
    }
    try { if (at.real) await leadPast(account, stays) } catch (error) { return notRemoved(account, errorKind(error)) }
    if (at.real && !await signedOut(account.id, account.engine, at.real, false)) return { error: 'SIGN_OUT_FAILED' }
    try {
      await lastly(account, stays, async () => {
        // Taken away in the turn before this one ([takeUnused]), as the Remove of one being added signed it out: nothing is left.
        const removal = store.has(account.id) ? await deleteMade(account, at, stays) : { unlinked: 0, kept: 0 }
        log(at.real || !at.there ? `[accounts] ${account.engine} folder removed · unlinked ${removal.unlinked} · kept ${removal.kept}`
          : `[accounts] ${account.engine} folder not deleted · another folder`)
      })
      return null
    } catch (error) { return notRemoved(account, errorKind(error)) }
  }

  async function whereMade(place: Place): Promise<Where> {
    if (!await isThere(place.home)) return { there: false, real: null }
    const systemDefault = defaultFolder(place.engine, await launchEnv())
    return { there: true, real: await ownFolder(place, { profiles: profilesOf(place.engine), systemDefault }) }
  }

  /** Deletes [place]'s own folder, [at], but for the files of [stays], then takes it off the list. Another folder in its place
   *  only leaves the list. */
  async function deleteMade(place: Place, at: Where, stays: readonly Stays[]): Promise<Removal> {
    const listed = store.listedAs(place.id)
    const removal = at.real ? await walk(place.engine, at.real, undefined, stays.flatMap(({ files }) => files)) : { unlinked: 0, kept: 0 }
    await offTheList(place, at.real ? removal.kept > 0 : at.there, listed)
    return removal
  }

  /** Takes [place], a folder of the person's, off the list: Harness's links in it go, and nothing else of it. It is not
   *  signed out. Throws when that stops part way; each caller says its own line. */
  async function leaveLists(place: Place): Promise<void> {
    const listed = store.listedAs(place.id)
    if (await isThere(place.home)) await unlinkLinks(place.home, defaultFolder(place.engine, await launchEnv()))
    await offTheList(place, true, listed)
  }

  /** The last step of a Remove, in turn with the makes, the walks and the links by hand. Looked at again there: such a link
   *  may have put the folder on a list by another text since. */
  const lastly = (place: Place, stays: readonly Stays[], finish: () => Promise<void>): Promise<void | null> => inTurn(async () => {
    await store.look()
    return unlessLater(place, stays, finish)
  })

  /** [finish]es the removal of [place]'s folder, unless one of [stays] is to move `later` (stoppedToDefault.ts): then its
   *  record alone is marked removed, its folder and its path as they are, for a start to finish once that one has moved. */
  async function unlessLater<T>(place: Place, stays: readonly Stays[], finish: () => Promise<T>): Promise<T | null> {
    const later = stays.filter(({ why }) => why === 'later').length
    if (!later) return finish()
    await store.remove(place.id, true, place.byPerson)
    await forgetSetup(place)
    log(`[accounts] ${place.engine} folder left for the next start · agents to move ${later}`)
    return null
  }

  /** At a start, which nobody asked for, a folder of the person's stays on the list, its record as it is, while any of
   *  [stays] is on it: off the list, the core would resume one whose conversation could not be carried on System default,
   *  where that conversation is not (#5896). The next start tries it again. True: it stays. */
  function staysAtStart(place: Place, stays: readonly Stays[]): boolean {
    if (place.made || !stays.length) return false
    log(`[accounts] ${place.engine} folder of the person's · still on the list · agents stay ${stays.length}`)
    return true
  }

  /** A removal that stopped part way, said by its [kind]: the folder is listed still, and its removal may be asked again. */
  function notRemoved(place: Place, kind: string): { error: 'FOLDER_NOT_REMOVED' } {
    log(place.made ? `[accounts] ${place.engine} folder not removed · ${kind}`
      : `[accounts] ${place.engine} folder of the person's · still on the list · ${kind}`)
    return { error: 'FOLDER_NOT_REMOVED' }
  }

  /** [place]'s record marked removed, then each text its folder is [listed] by off its list, then the record dropped once its
   *  folder is gone; while its folder, [there] still, keeps the path taken, the record stays marked. Marked first, a removal
   *  cut short at any step after is one the next start finishes ([finishRemovals]). [listed]: store.ts `listedAs`, read before
   *  anything of the folder went, as a link to a folder that is gone leads nowhere. One text left would list it still. */
  async function offTheList(place: Place, there: boolean, listed: readonly string[]): Promise<void> {
    await store.remove(place.id, there, place.byPerson)
    for (const path of new Set([place.home, ...listed])) await lists.unlink(place.engine, path)
    if (!there) await store.forget(place.id)
    await forgetSetup(place)
  }

  async function finishRemovals(rows: () => Promise<readonly AgentView[]>, leave: Leave<{ engine: AccountEngine; home: string; made: boolean }, never>): Promise<void> {
    // Before the look: a folder back at its path is the account's again, as it was before its walk.
    const asides = { claude: await finishAside('claude', rows), codex: await finishAside('codex', rows) }
    try { await store.look() } catch (error) { return log(`[accounts] old removals not finished · ${errorKind(error)}`) }
    // Taken first: a folder of the person's that leaves the lists below is finished already.
    const removed = store.removedFolders()
    for (const engine of ENGINES) {
      for (const account of added(engine).filter((each) => !each.made)) {
        if (!wasListed(account)) continue
        const answer = await removeAs(account.id, rows, leave, true).catch((error: unknown) => notRemoved(account, errorKind(error)))
        if ('error' in answer && answer.error === 'IN_USE') notRemoved(account, answer.error)
      }
      let finished = 0, kept = 0
      for (const place of removed.filter((each) => each.engine === engine)) {
        try {
          const removal = await finishOne(place, rows, leave)
          if (!removal) continue
          finished++
          kept += removal.kept
        } catch (error) { notRemoved(place, errorKind(error)) }
      }
      finished += asides[engine].folders
      kept += asides[engine].kept
      if (finished) log(`[accounts] ${engine} old removals finished · ${finished} · kept ${kept}`)
    }
  }

  /** The folders of [engine] a walk left under its private name, each back at its path while a record or an agent of [rows]
   *  names it, else walked (folderRemoval.ts `removeLeftovers`). With no answer from the core, none is walked. */
  async function finishAside(engine: AccountEngine, rows: () => Promise<readonly AgentView[]>): Promise<Leftovers> {
    let all: Promise<readonly AgentView[]> | undefined
    // By the path as Harness makes it and as it really is: a record holds both, and an agent's row either.
    const named = async (path: string): Promise<boolean> => {
      const forms = [...new Set([path, join(await realOf(profilesOf(engine)), basename(path))])]
      const homes = store.homes(engine)
      if (forms.some((form) => homes.has(form))) return true
      const on = await Promise.all(forms.map(async (form) => rowsOn({ engine, home: form }, await (all ??= rows()))))
      return on.some((each) => each.length > 0)
    }
    try {
      // In turn with the walks, one under way having its folder under the same kind of name, and with the makes.
      const left = await inTurn(() => removeLeftovers(engine, profilesOf(engine), async () => defaultFolder(engine, await launchEnv()), named))
      if (left.back) log(`[accounts] ${engine} old removals back at their path · ${left.back}`)
      if (left.taken) log(`[accounts] ${engine} old removals left · path taken ${left.taken}`)
      return left
    } catch (error) {
      log(`[accounts] ${engine} old removals not finished · ${errorKind(error)}`)
      return { folders: 0, unlinked: 0, kept: 0, back: 0, taken: 0 }
    }
  }

  /** Finishes the removal of [place], marked removed while its path stayed listed, by an earlier release or by a Remove with
   *  agents still to move. Null: nothing was left to do, that agent is still to move, or the person linked it again by hand.
   *  Throws when it stops part way. */
  async function finishOne(place: Place & { linked: boolean }, rows: () => Promise<readonly AgentView[]>,
    leave: Leave<Place, never>): Promise<Removal | null> {
    // Off the list, it was finished: one Harness made holds only what stays, or is another folder now, and one of the
    // person's is theirs alone. One Harness made whose folder is gone still has its record to drop.
    const gone = !await isThere(place.home)
    if (!place.linked && !(place.made && gone)) return null
    // Before its agents are asked for: those on another folder at its path are the person's, and stay there.
    if (!await whileMarked(place, false, async () => true)) return null
    const off = await agentsOff(place, rows, leave)
    if (!('stays' in off)) throw Object.assign(new Error('in use'), { code: off.error })
    if (staysAtStart(place, off.stays)) return null
    if (!place.made || (await whereMade(place)).real) await leadPast(place, off.stays)
    // Signed out as its Remove was asked, but an agent left on it for a start may have signed it in since: it is signed out
    // again, as Remove does, before anything of it goes. In a turn of its own: a link by hand that comes meanwhile has the
    // next one, and the folder is then left. Not while an agent is still to move.
    if (place.made && !off.stays.some(({ why }) => why === 'later')) await whileMarked(place, gone, async () => {
      const { real } = await whereMade(place)
      if (real && (await identities.read(place, true)).state !== 'out' && !await signOut(place.id, place.engine, real, false)) {
        throw Object.assign(new Error('still signed in'), { code: 'SIGN_OUT_FAILED' })
      }
    })
    return whileMarked(place, gone, () => unlessLater(place, off.stays, async () => {
      if (place.made) return deleteMade(place, await whereMade(place), off.stays)
      await leaveLists(place)
      return { unlinked: 0, kept: 0 }
    }))
  }

  /** [step] in turn, while [place] is marked removed still and its folder is the one that was, or none. Null: it isn't. The
   *  person linked it again by hand ([linkByHand]): the account it is now has the same id. Or another folder is at its path,
   *  as when it was [gone] before, or it can't be told from one: that may be the person's, so the mark alone goes, and it is
   *  an account again, to be removed as any. An earlier release's mark doesn't say which folder it was, but its `keySince` is
   *  no later than the removal, once anybody had signed in: a folder born after it is another. */
  const whileMarked = <T>(place: Place, gone: boolean, step: () => Promise<T>): Promise<T | null> => inTurn(async () => {
    const mark = store.removedFolders().find(({ id }) => id === place.id)
    if (!mark) return null
    if (await isThere(place.home)) {
      const was = gone ? '' : mark.removedFolder
      const isOther = was !== undefined ? !was || was !== await folderIn(place.home)
        : mark.keySince !== undefined && (await answered(place.home, () => stat(place.home))).birthtimeMs > mark.keySince
      if (isOther) {
        await dropMark(place)
        log(`[accounts] ${place.engine} old removal dropped · another folder may be at its path`)
        return null
      }
    }
    return step()
  })

  /** Nothing is left of the removal of [place], nor of what its account was. */
  async function dropMark(place: Pick<Account, 'id' | 'engine'>): Promise<void> {
    await store.forget(place.id)
    await forgetSetup(place)
  }

  async function linkByHand<T>(path: string, write: () => Promise<T>): Promise<T | { error: 'INVALID_PATH' | 'NOT_FOUND' }> {
    // Not read, what is marked removed isn't known.
    store.requireRead()
    // What is refused by now waits for no turn: a path that is none, a disk that doesn't answer, a folder that goes.
    const real = await realFolder(path)
    if (typeof real !== 'string') return real
    if (!await marksOn(path)) return { error: 'NOT_FOUND' }
    return inTurnSoon(async () => {
      for (;;) {
        const marked = await marksOn(path)
        if (!marked) return { error: 'NOT_FOUND' }
        if (!marked.length) break
        for (const each of marked) await dropMark(each)
      }
      // Else it would be one being added, which goes when nobody signs in to it ([takeUnused]).
      await answered(path, () => rm(join(path, ADDING), { force: true }))
      const at = await look(path)
      // Its record too: a look that can't read the mark goes by that (#6013).
      for (const each of ENGINES.flatMap((engine) => store.list(engine))) {
        if (each.adding && isSame(at, await look(each.home!))) await store.added(each.id)
      }
      for (const texts of Object.values(listedBefore)) {
        for (const text of [...texts]) if (isSame(at, await look(text))) texts.delete(text)
      }
      return write()
    })
  }

  /** The records marked removed of the folder [path] leads to, by the folder itself. Null: it goes, or it is not there. */
  async function marksOn(path: string): Promise<{ id: string; engine: AccountEngine }[] | null> {
    const at = await look(path)
    if (!at) return null
    // [at], then each folder it is in, by its real path.
    const above: string[] = []
    for (let up = at.real; dirname(up) !== up;) above.push(up = dirname(up))
    const [profiles, ...around] = await Promise.all([Promise.all(ENGINES.map((engine) => look(profilesOf(engine)))), at, ...above.map(look)])
    if (around.some((each, i) => each && isRemoving(basename(each.real)) && profiles.some((own) => isSame(own, around[i + 1])))) return null
    const all = await Promise.all(store.folders().map(async (each) => ({ ...each, seen: await look(each.home) })))
    const isIn = (folder: Seen | null, { real, seen }: typeof all[number]): boolean => folder?.real === real || isSame(folder, seen)
    if (all.some((each) => isLeaving(each.id) && around.some((folder) => isIn(folder, each)))) return null
    if (all.some((each) => each.removed && each.made && around.slice(1).some((folder) => isIn(folder, each)))) return null
    return all.filter((each) => each.removed && isIn(at, each))
  }

  /** The record of its setup is kept with the account, not with the folder. */
  const forgetSetup = ({ id, engine }: Pick<Account, 'id' | 'engine'>): Promise<void> => rm(setupRecordFile(dataDir, id), { force: true })
    .catch((error) => log(`[accounts] ${engine} setup record not deleted · ${errorKind(error)}`))

  async function takeUnusedOne(id: string, rows: readonly AgentView[]): Promise<void> {
    // A Remove of it under way takes it off itself: taken away meanwhile, that Remove would find no account to sign out.
    if (removing.has(id)) return
    await store.look()
    const account = find(id)
    if (!account?.adding) return
    await settingUp.get(id)
    try {
      const there = await isThere(account.home)
      const why = there ? await whyKept(account, rows) : null
      if (why) return log(`[accounts] ${account.engine} folder not taken away · ${why}`)
      const listed = store.listedAs(account.id)
      const removal = there ? await takeAway(account) : null
      if (there && !removal) return log(`[accounts] ${account.engine} folder not taken away · somebody signed in`)
      // Last, so that one cut short is found again.
      await offTheList(account, (removal?.kept ?? 0) > 0, listed)
      log(`[accounts] ${account.engine} folder taken away · nobody signed in`)
    } catch (error) { log(`[accounts] ${account.engine} folder not taken away · ${errorKind(error)}`) }
  }

  /** Signed out as a twin first, then taken away as [takeUnusedOne] takes one: by the one walk, and off the lists. */
  async function takeTwinOne(id: string, again?: readonly AgentView[]): Promise<TwinEnd> {
    // A Remove of it under way takes it off itself: taken away meanwhile, that Remove would find no account to sign out.
    if (removing.has(id)) return 'stays'
    await store.look()
    const account = find(id)
    if (!account?.adding) return 'stays'
    await settingUp.get(id)
    // Tried again, it was signed out once as far as it can be: a sign-out that fails now leaves it in no list.
    let end: TwinEnd = again ? 'later' : 'stays'
    try {
      if (again && (await rowsOn(account, again)).length) {
        log(`[accounts] ${account.engine} folder not taken away · an agent uses it`)
        return end
      }
      // A link or System default's in its place is neither signed out nor walked: it stays, as [takeUnusedOne] keeps it.
      const at = await whereMade(account)
      if (at.there && !at.real) {
        log(`[accounts] ${account.engine} folder not taken away · another folder`)
        return 'stays'
      }
      // One begun since it was refused, whose end says what it is. The first time it is the refused one, not over yet.
      if (again && await door.signInStands(id) === 'running') {
        log(`[accounts] ${account.engine} folder not taken away · a sign-in runs`)
        return 'later'
      }
      // Asked after that, as one that ends well takes the mark off before it is over.
      if (at.there && !await isThere(join(account.home, ADDING))) {
        log(`[accounts] ${account.engine} folder not taken away · somebody signed in`)
        return 'stays'
      }
      if (at.real && !await signedOut(id, account.engine, at.real, true)) {
        log(`[accounts] ${account.engine} folder not taken away · already added, not signed out`)
        return end
      }
      end = 'later'
      const listed = store.listedAs(account.id)
      const removal = at.there ? await takeAway(account) : null
      if (at.there && !removal) {
        log(`[accounts] ${account.engine} folder not taken away · somebody signed in`)
        return 'stays'
      }
      // Who was read here a moment ago is not who is in a folder put at this place after it (#6013). Not waited for: whoever
      // reads it from now on gets this answer or a later one.
      void identities.read(account, true).catch((error) => log(`[accounts] ${account.engine} place not read again · ${errorKind(error)}`))
      // Last, so that one cut short is found again.
      await offTheList(account, (removal?.kept ?? 0) > 0, listed)
      log(`[accounts] ${account.engine} folder taken away · already added`)
      return 'gone'
    } catch (error) {
      log(`[accounts] ${account.engine} folder not taken away · ${errorKind(error)}`)
      return end
    }
  }

  /** Deletes [account]'s folder by the one walk, looked at again: its sign-in was asked about meanwhile. The mark that it is
   *  being added goes last, and is put back when the folder can't go after it, so that one cut short is still one being
   *  added. Null: it has none, as somebody signed in meanwhile, and nothing goes. */
  async function takeAway(account: Added): Promise<Removal | null> {
    const systemDefault = defaultFolder(account.engine, await launchEnv())
    const real = await ownFolder(account, { profiles: profilesOf(account.engine), systemDefault })
    if (!real) throw Object.assign(new Error('another folder'), { code: 'FOLDER_CHANGED' })
    const was = await folderIn(real)
    if (!await isThere(join(real, ADDING))) return null
    try { return await walk(account.engine, real) } catch (error) {
      await markAgain(account.engine, real, was)
      throw error
    }
  }

  /** The mark of being added in the folder at [real], unless it is there still: without it a list has the folder as an account
   *  (#6033). Only while it is the folder that [was]: another one put there is the person's, and marked it would go later. */
  async function markAgain(engine: AccountEngine, real: string, was: string | null): Promise<void> {
    try {
      if (was === null || await folderIn(real) !== was) throw Object.assign(new Error('another folder'), { code: 'FOLDER_CHANGED' })
      await answered(real, () => writeFile(join(real, ADDING), '', { flag: 'wx', mode: 0o600 }))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') log(`[accounts] ${engine} folder not marked again · ${errorKind(error)}`)
    }
  }

  /** Why [account]'s folder stays. Null: it is the one that was made, and it is sure that nobody is in it. */
  async function whyKept(account: Added, rows: readonly AgentView[]): Promise<string | null> {
    // One whose home nobody knows runs on no account that was never signed in to: it is asked for only where a conversation is
    // in the folder (#6495).
    const isKnown = (row: AgentView): boolean => row.active !== true || homesOf(row, account.engine).some(Boolean)
    if ((await rowsOn(account, rows.filter(isKnown))).length) return 'an agent uses it'
    if (rows.some((row) => row.engine === account.engine && !isKnown(row)) && await holdsHistory(account.engine, account.home)) return 'an agent may use it'
    if (!await shellAnswers()) return 'shell not read'
    const launch = await env()
    if (!await ownFolder(account, { profiles: profilesOf(account.engine), systemDefault: defaultFolder(account.engine, launch) })) return 'another folder'
    const as = under(account, launch), signedIn = account.engine === 'codex' ? await codexSignedIn(as, { start, statusEndedByHarness }) : (await claudeStatus(as, { start }))?.loggedIn
    if (signedIn !== false) return signedIn ? 'somebody signed in' : 'not known who is signed in'
    if (await door.signInStands(account.id) === 'running') return 'a sign-in runs'
    // One begun since, if any. And one that ended well meanwhile has taken the mark off.
    await door.endSignIn(account.id)
    return await isThere(join(account.home, ADDING)) ? null : 'somebody signed in'
  }

  /** Asked twice at once, as an app does whose wait a logout outlasted: the run under way answers both, and the start's walk
   *  takes a person's run for its own. A person's Remove that comes while the start's run is under way waits for it, then
   *  runs its own: the start's leaves a folder a stopped agent stays on where it is, which the person did not ask. */
  function removeAs<L extends { error: string }>(id: string, rows: () => Promise<readonly AgentView[]>, leave: Leave<Added, L>,
    atStart: boolean): Promise<Removed | L> {
    const under = removing.get(id)
    if (under && (atStart || !under.atStart)) return under.run as Promise<Removed | L>
    const run: Promise<Removed | L> = (under?.run.catch(() => null) ?? Promise.resolve()).then(() => removeOne(id, rows, leave, atStart))
      .finally(() => { if (removing.get(id)?.run === run) removing.delete(id) })
    removing.set(id, { atStart, run })
    return run
  }

  return {
    make: (engine, creationId) => once(making, `${engine} ${creationId}`, () => makeOne(engine, creationId)),
    remove: (id, rows, leave) => removeAs(id, rows, leave, false),
    // In turn with those that are made: one may be given the same folder again.
    takeUnused: (id, rows) => inTurn(() => takeUnusedOne(id, rows)),
    takeTwin: (id, again) => inTurn(() => takeTwinOne(id, again)),
    isLeaving,
    linkByHand,
    finishRemovals,
    setUpAll,
  }
}

/** How a Remove that found its account ended, as counted: a refusal of its [leave] keeps agents on it, as `IN_USE` does, and a
 *  removal that stopped part way failed as a sign-out does. */
function removeEnd(answer: { ok: true } | { error: string }): RemoveEnd {
  if ('ok' in answer) return 'ok'
  return answer.error === 'SIGN_OUT_FAILED' || answer.error === 'FOLDER_NOT_REMOVED' ? 'failed' : 'in_use'
}

/** Asked again while it runs, as an app does whose wait a logout outlasted: the run under way answers both. */
function once<T>(running: Map<string, Promise<T>>, key: string, run: () => Promise<T>): Promise<T> {
  const under = running.get(key) ?? run().finally(() => running.delete(key))
  running.set(key, under)
  return under
}

/**
 * The file in a folder that says which request made it, by its name alone: a hash, as the id is the client's text. It is
 * there before the folder is linked, so a service that went at any step after finds the folder again when the same request
 * comes back. One that went before leaves an empty folder that is in no list.
 */
const markOf = (creationId: string): string => `.harness-${createHash('sha256').update(creationId).digest('hex').slice(0, 16)}`

async function markedBy(folders: string, mark: string, removed: ReadonlySet<string>): Promise<string | undefined> {
  const there = await readdir(folders, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  // Not one a walk left under its private name, the mark still in it: that one is a start's to finish (folderRemoval.ts).
  // Nor one marked [removed], by either text a record has: it never comes back, and is a start's to finish too.
  const real = there.length ? await realOf(folders) : folders
  for (const entry of there) {
    const { name } = entry
    if (!entry.isDirectory() || isRemoving(name) || removed.has(join(folders, name)) || removed.has(join(real, name))) continue
    if (await isThere(join(folders, name, mark))) return join(folders, name)
  }
  return undefined
}

/** Named by a number, as Desktop's `Add Claude account…` names them: the first free one past [last], the highest a folder
 *  Harness made had (store.ts `lastNumber`). A number is never given again: the account's id is of its path, so a late
 *  request naming a removed account's id would reach the new one, and on macOS Claude Code keeps a login by that path
 *  (#5896). Never one that is there, nor one a record still holds, [taken]: a person's folder may be linked at one. A
 *  record names it as it was linked, which for Codex is its real path (lib/codexProfiles.ts): Harness's data folder may be
 *  behind a link. */
async function newFolder(folders: string, taken: ReadonlySet<string>, last: number): Promise<string> {
  await mkdir(folders, { recursive: true, mode: 0o700 })
  const real = await answered(folders, () => realpath(folders))
  for (let number = last + 1; ; number++) {
    const folder = join(folders, String(number))
    if (taken.has(folder) || taken.has(join(real, String(number)))) continue
    try {
      await mkdir(folder, { mode: 0o700 })
      return folder
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  }
}

/** What is at [path] now. Null: no folder, or none that answers. */
const look = (path: string): Promise<Seen | null> => see(path).catch(() => null)
const isSame = (a: Seen | null, b: Seen | null | undefined): boolean => !!a && !!b && isOne(a, b)

/** The texts on [engine]'s list. None while it can't be read: what is on it then waits for the next start. */
function textsOf(engine: AccountEngine): Set<string> {
  try { return linkedFolders(engine) } catch { return new Set() }
}

async function takeBack(folder: string, mark: string): Promise<void> {
  try {
    for (const name of [mark, ADDING]) await rm(join(folder, name), { force: true })
    await rmdir(folder)
  } catch { /* something is in it already: it stays */ }
}

/** System default's folder for an engine launched with [launch]. */
const defaultFolder = (engine: AccountEngine, launch: NodeJS.ProcessEnv): string => engine === 'codex' ? launchCodexHome(null, launch)
  : launchHomeOf({ variable: VARIABLE.claude, otherwise: { folder: '.claude' } }, null, launch)

/** [launch] for an engine on [account], with nothing in it that signs Claude Code in some other way. Windows takes a name in
 *  any letter case. */
function under({ engine, home }: { engine: AccountEngine; home: string }, launch: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const others = new Set([...CLAUDE_ENV, VARIABLE[engine]])
  return { ...Object.fromEntries(Object.entries(launch).filter(([name]) => !others.has(name.toUpperCase()))), [VARIABLE[engine]]: home }
}

/** Those of [rows] that use the account [engine] keeps in [folder]: by its home, its launch's, or its conversation's place. */
export async function rowsOn({ engine, home: folder }: { engine: AccountEngine; home: string }, rows: readonly AgentView[]): Promise<AgentView[]> {
  const real = await realOf(folder)
  const using = await Promise.all(rows.map((row) => uses(row, engine, real)))
  return rows.filter((_, i) => using[i])
}

/** Where [row] says that its agent's home is, each way it can. */
const homesOf = (row: AgentView, engine: AccountEngine): Array<string | null | undefined> =>
  [engine === 'codex' ? row.codexHome : row.claudeHome, row.launch && 'home' in row.launch ? row.launch.home?.home : null, homeOf(row)]

/** Whether the agent of [row] runs in the folder that really is [real], or is on its way there. One started by hand may have
 *  no home in its row: then its conversation says it, by the home its path names, as the conversations of every account are
 *  System default's by a link (#5900). One that runs and says none at all, as one started by hand before its first hook, may
 *  be on any account. */
async function uses(row: AgentView, engine: AccountEngine, real: string): Promise<boolean> {
  if (row.engine !== engine) return false
  const homes = homesOf(row, engine)
  if (row.active === true && homes.every((path) => !path)) return true
  const found = await Promise.all(homes.map((path) => path ? realOf(path) : null))
  return found.some((path) => path !== null && within(real, path))
}

/** What [path] really is, in the folder's own letter case. One that isn't there, or doesn't answer, is what it says. */
const realOf = (path: string): Promise<string> =>
  answered(path, () => realpath(path)).catch(() => path)


async function isThere(path: string): Promise<boolean> {
  try {
    await answered(path, () => stat(path))
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}
