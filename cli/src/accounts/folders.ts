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
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { harnessPath } from '../config/harnessHome.js'
import type { AgentView } from '../core/api.js'
import { accountHome } from '../lib/accountHome.js'
import { ADDING } from '../lib/addingAccount.js'
import { CLAUDE_ENV, claudeStatus, codexSignedIn } from '../lib/engineAccount.js'
import { engineBin } from '../lib/engineBin.js'
import { engineRunner, notOver, type StartEngine } from '../lib/engineCommand.js'
import { launchCodexHome, launchHomeOf } from '../lib/engineHomes.js'
import { startEngine } from '../lib/engineProcess.js'
import { errorKind } from '../lib/log.js'
import { within } from '../lib/pathContainment.js'
import { answered } from './answered.js'
import { isShared } from './claudeHistory.js'
import type { CoreDoor } from './coreDoor.js'
import { ownFolder, removeFolder, type Removal } from './folderRemoval.js'
import { unlinkHarnessLinks } from './harnessLinks.js'
import type { ProfileLists } from './profileLists.js'
import type { Stays } from './stoppedToDefault.js'
import { prepareSetup } from './setup.js'
import { isOne, see, type AccountStore } from './store.js'
import type { Account, AccountEngine, Identity } from './types.js'

export interface FoldersDeps {
  store: AccountStore
  door: Pick<CoreDoor, 'endSignIn' | 'signInStands'>
  /** Where a folder made is linked, and one removed is unlinked: the lists' one writer. */
  lists: Pick<ProfileLists, 'link' | 'unlink'>
  identities: { read(account: Account, fresh?: boolean): Promise<Identity> }
  dataDir: string
  /** What a session launches with: System default is the folder it names. */
  env(): Promise<NodeJS.ProcessEnv>
  /** Whether the login shell said its part of that. */
  shellAnswers(): Promise<boolean>
  /** Injected, as the three below, so that a spec is in no real home, sees what starts and waits for no 25 s. */
  home?: string
  start?: StartEngine
  logoutMs?: number
  signOutMs?: number
  /** The walks that delete a folder Harness made and take Harness's links out of one of the person's: a spec's own fails or
   *  waits. */
  removeFolder?: typeof removeFolder
  unlinkHarnessLinks?: typeof unlinkHarnessLinks
}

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
  remove<L extends { error: string }>(id: string, rows: () => Promise<readonly AgentView[]>, leave: (account: Account, on: AgentView[]) => Promise<L | { stays: Stays[] }>):
    Promise<Removed | L>
  /** Takes the account [id] and its folder away, when `Add account` made it, nobody is signed in there, no sign-in runs
   *  there and none of [rows] uses it. Else it stays as it is, and may be asked for again. */
  takeUnused(id: string, rows: readonly AgentView[]): Promise<void>
  /** Whether that account is being taken off now, from the moment [remove] was asked. */
  isLeaving(id: string): boolean
  /** Once a start: a folder of the person's that is on the list leaves it, and each Claude Code account gets the person's
   *  setup and history, as before a switch, so an agent moved before that has its history again (#5832). Never rejects. */
  setUpAll(): Promise<void>
}

/** Of one engine, System default aside. */
const ACCOUNTS_MAX = 32
const LOGOUT_MS = 20_000
/** Of a whole sign-out: the sign-ins' end, the logout's turn, the logout and the look after it. The core waits 30 s for a
 *  service's answer (core/serviceLinks.ts). */
const SIGN_OUT_MS = 25_000
/** Of a logout's output, which nobody reads. */
const OUTPUT_MAX = 64 * 1024
const ENGINES: readonly AccountEngine[] = ['claude', 'codex']
const VARIABLE = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' } as const
const LOGOUT = { claude: ['auth', 'logout'], codex: ['logout'] }

type Added = Account & { home: string }
type Made = Awaited<ReturnType<Folders['make']>>
type Removed = { ok: true; stays: Stays[] } | { error: 'IN_USE'; agents: string[] } | { error: 'NOT_FOUND' | 'SIGN_OUT_FAILED' | 'FOLDER_NOT_REMOVED' }
type NotRemoved = { error: 'SIGN_OUT_FAILED' | 'FOLDER_NOT_REMOVED' }

export function createFolders({
  store, door, lists, identities, dataDir, env, shellAnswers, home = accountHome(), start = startEngine, logoutMs = LOGOUT_MS,
  signOutMs = SIGN_OUT_MS, removeFolder: walk = removeFolder, unlinkHarnessLinks: unlinkLinks = unlinkHarnessLinks,
}: FoldersDeps): Folders {
  const log = (line: string): void => console.log(line)
  const making = new Map<string, Promise<Made>>(), removing = new Map<string, Promise<object>>()
  /** The setups on their way, by account. */
  const settingUp = new Map<string, Promise<void>>()
  let last: Promise<unknown> = Promise.resolve()

  /** One account added at a time, so that two at once are counted as two. */
  function inTurn<T>(add: () => Promise<T>): Promise<T> {
    const done = last.then(add)
    last = done.catch(() => {})
    return done
  }

  const profilesOf = (engine: AccountEngine): string => harnessPath(`${engine}-profiles`, home)
  const added = (engine: AccountEngine): Added[] => store.list(engine).filter((account): account is Added => account.home !== null)
  const find = (id: string): Added | undefined => ENGINES.flatMap(added).find((account) => account.id === id)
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
        const before = await markedBy(folders, mark)
        if (!before && await isFull(engine)) return null
        const folder = before ?? (made = await newFolder(folders, store.homes(engine)))
        if (made) for (const name of [mark, ADDING]) await writeFile(join(made, name), '', { flag: 'wx', mode: 0o600 })
        const linked = await lists.link(engine, folder)
        if ('error' in linked) throw Object.assign(new Error('not linked'), { code: linked.error })
        return store.add(engine, linked.path)
      })
      if (!account) return { error: 'TOO_MANY' }
      await setUp(account)
      return { account }
    } catch (error) {
      log(`[accounts] ${engine} folder not made · ${errorKind(error)}`)
      if (made) await takeBack(made, mark)
      return { error: 'FAILED' }
    }
  }

  async function setUpAll(): Promise<void> {
    try { await store.look() } catch (error) { return log(`[accounts] setups not brought · ${errorKind(error)}`) }
    // An account is one Harness made, by a sign-in (#5844). A folder of the person's that an earlier release took as one
    // leaves the list, with nothing in it touched; the core still knows the folder, so an agent there resumes there.
    for (const engine of ENGINES) for (const account of added(engine)) {
      if (account.made) continue
      try {
        await store.remove(account.id)
        await forgetSetup(account)
        log(`[accounts] ${engine} folder of the person's · off the list`)
      } catch (error) { log(`[accounts] ${engine} folder of the person's · still on the list · ${errorKind(error)}`) }
    }
    // One whose history is linked already, as every account this release makes, has nothing to bring at a start.
    for (const account of added('claude')) {
      try { if (await isShared(account.home)) continue } catch (error) {
        log(`[accounts] claude setup not brought · ${errorKind(error)}`)
        continue
      }
      await setUp(account)
    }
  }

  /** The person's setup, as far as it can come: without it the account is one all the same, and it is brought again before
   *  an agent moves there. */
  async function setUp(account: Account): Promise<void> {
    const run = (async () => {
      try {
        const launch = await env()
        await prepareSetup(account, defaultFolder(account.engine, launch), { dataDir, env: launch })
      } catch (error) { log(`[accounts] ${account.engine} setup failed · ${errorKind(error)}`) }
    })()
    settingUp.set(account.id, run)
    await run
    settingUp.delete(account.id)
  }

  /** What a session launches with, once the login shell has said its part: until then System default may be any folder. */
  async function launchEnv(): Promise<NodeJS.ProcessEnv> {
    if (!await shellAnswers()) throw Object.assign(new Error('shell not read'), { code: 'SHELL_NOT_READ' })
    return env()
  }

  /** Signs [id] out under its folder. True: nobody is signed in there, and no sign-in runs that could change it. */
  async function signOut(id: string, engine: AccountEngine): Promise<boolean> {
    try {
      // One that waits at its page goes on for 15 minutes, and its browser would sign the folder in again.
      await door.endSignIn(id)
      // This may read the shell again, and what it says then is part of that.
      const launch = await launchEnv()
      // Looked at again, as that took its time: what the path leads to now is what would be signed out.
      await store.look()
      const account = find(id)
      const [there, standard] = await Promise.all([account ? see(account.home) : null, see(defaultFolder(engine, launch))])
      if (!account?.made || !there || standard && isOne(standard, there)) throw Object.assign(new Error('another folder'), { code: 'FOLDER_CHANGED' })
      const run = engineRunner({ engine, bin: engineBin(engine), env: under(account, launch), cwd: home, maxBytes: OUTPUT_MAX, dataDir, log }, { start })
      const answer = await run(LOGOUT[engine], logoutMs)
      // What the logout says is not taken. But with a key set, in the shell or in the folder's settings, an engine is never
      // said to be signed out: then it is the logout's own end.
      const { state } = await identities.read(account, true)
      if (state !== 'out' && !(state === 'apiKey' && answer.code === 0)) {
        log(`[accounts] ${engine} sign-out failed · still ${state} · ${notOver(engine, answer)?.reason ?? `exit ${answer.code}`}`)
        return false
      }
      // And one begun meanwhile, from another screen.
      await door.endSignIn(id)
      return true
    } catch (error) {
      log(`[accounts] ${engine} sign-out failed · ${errorKind(error)}`)
      return false
    }
  }

  /** [signOut], answered in its time. One that takes longer goes on by itself, and its account is on the list still, signed
   *  out or not. */
  async function signedOut(id: string, engine: AccountEngine): Promise<boolean> {
    const over = new AbortController()
    const late = delay(signOutMs, 'late' as const, { signal: over.signal }).catch(() => false)
    const answer = await Promise.race([signOut(id, engine), late])
    over.abort()
    if (answer === 'late') log(`[accounts] ${engine} sign-out failed · not over in its time`)
    return answer === true
  }

  async function removeOne<L extends { error: string }>(id: string, rows: () => Promise<readonly AgentView[]>,
    leave: (account: Account, on: AgentView[]) => Promise<L | { stays: Stays[] }>): Promise<Removed | L> {
    await store.look()
    const account = find(id)
    if (!account) return { error: 'NOT_FOUND' }
    const left = await leave(account, await rowsOn(account, await rows()))
    if (!('stays' in left)) return left
    // One that runs holds it, also one resumed as it was being moved.
    const kept = new Set(left.stays.filter(({ why }) => why !== 'running').map(({ agentId }) => agentId))
    const agents = (await rowsOn(account, await rows())).filter((row) => row.active || !kept.has(row.agentId)).map(({ agentId }) => agentId)
    if (agents.length) return { error: 'IN_USE', agents }
    await settingUp.get(id)
    const stays = left.stays.filter(({ agentId }) => kept.has(agentId))
    const failed = account.made ? await removeMade(account, stays) : await finished(account, stays, () => leaveLists(account))
    return failed ?? { ok: true, stays }
  }

  /** Signs [account], a folder Harness made, out, then deletes it but for the files of [stays] (#5896). Another folder in its
   *  place, a link or System default's, is neither signed out nor walked: it only leaves the list. */
  async function removeMade(account: Added, stays: readonly Stays[]): Promise<NotRemoved | null> {
    const { id, engine } = account
    let there = false, systemDefault: string | null = null, real: string | null = null
    try {
      there = await isThere(account.home)
      // Before the sign-out: a link put in its place is never signed out.
      if (there) {
        systemDefault = defaultFolder(engine, await launchEnv())
        real = await ownFolder(account, { profiles: profilesOf(engine), systemDefault })
      }
    } catch (error) {
      log(`[accounts] ${engine} sign-out failed · ${errorKind(error)}`)
      return { error: 'SIGN_OUT_FAILED' }
    }
    if (real && !await signedOut(id, engine)) return { error: 'SIGN_OUT_FAILED' }
    // In turn with those made: the next one made is given the first free folder, which is this one once it is gone.
    return finished(account, stays, () => inTurn(async () => {
      const removal = real ? await walk(engine, real, systemDefault, undefined, stays.flatMap(({ files }) => files)) : { unlinked: 0, kept: 0 }
      await offTheList(account, real ? removal.kept > 0 : there)
      log(real || !there ? `[accounts] ${engine} folder removed · unlinked ${removal.unlinked} · kept ${removal.kept}`
        : `[accounts] ${engine} folder not deleted · another folder`)
    }))
  }

  /** Takes [account], a folder of the person's, off the list: Harness's links in it go, and nothing else of it. It is not
   *  signed out. Throws when that stops part way. */
  async function leaveLists(account: Added): Promise<void> {
    if (await isThere(account.home)) await unlinkLinks(account.home, defaultFolder(account.engine, await launchEnv()))
    await offTheList(account, true)
    log(`[accounts] ${account.engine} folder of the person's · off the list`)
  }

  /** [finish]es the removal of [account]'s folder, unless one of [stays] is to move `later` (stoppedToDefault.ts): then its
   *  record alone is marked removed, its folder and its path as they are, for a start to finish once that one has moved. A
   *  failure stops there, with the account listed still. */
  async function finished(account: Added, stays: readonly Stays[], finish: () => Promise<void>): Promise<NotRemoved | null> {
    const later = stays.filter(({ why }) => why === 'later').length
    try {
      if (!later) await finish()
      else {
        await store.remove(account.id)
        await forgetSetup(account)
        log(`[accounts] ${account.engine} folder left for the next start · agents to move ${later}`)
      }
      return null
    } catch (error) {
      log(`[accounts] ${account.engine} folder not removed · ${errorKind(error)}`)
      return { error: 'FOLDER_NOT_REMOVED' }
    }
  }

  /** [account]'s path off its list, then its record: dropped once its folder is gone, so that the next account made there is
   *  a new one (store.ts `look`), and marked removed while its folder, [there] still, keeps the path taken. */
  async function offTheList(account: Added, there: boolean): Promise<void> {
    await lists.unlink(account.engine, account.home)
    await (there ? store.remove(account.id) : store.forget(account.id))
    await forgetSetup(account)
  }

  /** The record of its setup is kept with the account, not with the folder. */
  const forgetSetup = ({ id, engine }: Account): Promise<void> => rm(join(dataDir, 'accounts-setup', `${id}.json`), { force: true })
    .catch((error) => log(`[accounts] ${engine} setup record not deleted · ${errorKind(error)}`))

  async function takeUnusedOne(id: string, rows: readonly AgentView[]): Promise<void> {
    await store.look()
    const account = find(id)
    if (!account?.adding) return
    await settingUp.get(id)
    try {
      const there = await isThere(account.home)
      const why = there ? await whyKept(account, rows) : null
      if (why) return log(`[accounts] ${account.engine} folder not taken away · ${why}`)
      const removal = there ? await takeAway(account) : null
      // Last, so that one cut short is found again.
      await offTheList(account, (removal?.kept ?? 0) > 0)
      log(`[accounts] ${account.engine} folder taken away · nobody signed in`)
    } catch (error) { log(`[accounts] ${account.engine} folder not taken away · ${errorKind(error)}`) }
  }

  /** Deletes [account]'s folder by the one walk, looked at again: its sign-in was asked about meanwhile. The mark that it is
   *  being added goes last, so that one cut short is still one being added. */
  async function takeAway(account: Added): Promise<Removal> {
    const systemDefault = defaultFolder(account.engine, await launchEnv())
    const real = await ownFolder(account, { profiles: profilesOf(account.engine), systemDefault })
    if (!real) throw Object.assign(new Error('another folder'), { code: 'FOLDER_CHANGED' })
    return walk(account.engine, real, systemDefault)
  }

  /** Why [account]'s folder stays. Null: it is the one that was made, and it is sure that nobody is in it. */
  async function whyKept(account: Added, rows: readonly AgentView[]): Promise<string | null> {
    if ((await rowsOn(account, rows)).length) return 'an agent uses it'
    if (!await shellAnswers()) return 'shell not read'
    const launch = await env()
    if (!await ownFolder(account, { profiles: profilesOf(account.engine), systemDefault: defaultFolder(account.engine, launch) })) return 'another folder'
    const as = under(account, launch), signedIn = account.engine === 'codex' ? await codexSignedIn(as, { start }) : (await claudeStatus(as, { start }))?.loggedIn
    if (signedIn !== false) return signedIn ? 'somebody signed in' : 'not known who is signed in'
    if (await door.signInStands(account.id) === 'running') return 'a sign-in runs'
    // One begun since, if any. And one that ended well meanwhile has taken the mark off.
    await door.endSignIn(account.id)
    return await isThere(join(account.home, ADDING)) ? null : 'somebody signed in'
  }

  return {
    make: (engine, creationId) => once(making, `${engine} ${creationId}`, () => makeOne(engine, creationId)),
    remove: <L extends { error: string }>(id: string, rows: () => Promise<readonly AgentView[]>, leave: (account: Account, on: AgentView[]) => Promise<L | { stays: Stays[] }>) =>
      once(removing, id, () => removeOne(id, rows, leave)) as Promise<Removed | L>,
    // In turn with those that are made: one may be given the same folder again.
    takeUnused: (id, rows) => inTurn(() => takeUnusedOne(id, rows)),
    isLeaving: (id) => removing.has(id),
    setUpAll,
  }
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

async function markedBy(folders: string, mark: string): Promise<string | undefined> {
  const there = await readdir(folders, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const entry of there) if (entry.isDirectory() && await isThere(join(folders, entry.name, mark))) return join(folders, entry.name)
  return undefined
}

/** Named by the first number that is free, as Desktop's `Add Claude account…` names them. Never one that is there: it may be
 *  a removed account's. Nor one a record still holds, [taken], whose folder is gone: a removal cut short before it dropped
 *  that record would leave it, and its sign-in, to the account made there. */
async function newFolder(folders: string, taken: ReadonlySet<string>): Promise<string> {
  await mkdir(folders, { recursive: true, mode: 0o700 })
  for (let number = 1; ; number++) {
    const folder = join(folders, String(number))
    if (taken.has(folder)) continue
    try {
      await mkdir(folder, { mode: 0o700 })
      return folder
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  }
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
function under({ engine, home }: Added, launch: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const others = new Set([...CLAUDE_ENV, VARIABLE[engine]])
  return { ...Object.fromEntries(Object.entries(launch).filter(([name]) => !others.has(name.toUpperCase()))), [VARIABLE[engine]]: home }
}

/** Those of [rows] that use the account [engine] keeps in [folder]: by its home, its launch's, or its conversation's place. */
export async function rowsOn({ engine, home: folder }: { engine: AccountEngine; home: string }, rows: readonly AgentView[]): Promise<AgentView[]> {
  const real = await realOf(folder)
  const using = await Promise.all(rows.map((row) => uses(row, engine, real)))
  return rows.filter((_, i) => using[i])
}

/** Whether the agent of [row] runs in the folder that really is [real], or is on its way there. One started by hand may have
 *  no home in its row: then its conversation says it. */
async function uses(row: AgentView, engine: AccountEngine, real: string): Promise<boolean> {
  if (row.engine !== engine) return false
  const homes = [engine === 'codex' ? row.codexHome : row.claudeHome, row.launch && 'home' in row.launch ? row.launch.home?.home : null, row.transcriptPath]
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
