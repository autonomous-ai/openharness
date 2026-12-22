/**
 * The account folders: a new one made for the person, one of theirs linked, and an account taken out again.
 *
 * A folder Harness made is signed out first, by the engine's own logout: under that folder alone, never System default and
 * never one the person made. No folder is deleted, nor a file in one, but one made here: while nothing is in it, when its
 * link failed; and whole, when it was made for an account that nobody signed in to ([takeUnused]). No folder, no email
 * and nothing an engine said is in a log line.
 */
import { createHash } from 'node:crypto'
import { lstat, mkdir, readdir, realpath, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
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
import { prepareSetup } from './setup.js'
import { isOne, see, type AccountStore } from './store.js'
import type { Account, AccountEngine, Identity } from './types.js'

export interface FoldersDeps {
  store: AccountStore
  door: Pick<CoreDoor, 'link' | 'endSignIn' | 'signInStands'>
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
  /** Where Claude Code keeps a sign-in: a Mac's keychain, or a file in its folder. */
  platform?: NodeJS.Platform
  /** How each add and each remove ended, once each: a repeat that [once] merges, or of a [creationId] made before, is none. */
  addEnded?: (engine: AccountEngine, end: AddEnd) => void
  removeEnded?: (engine: AccountEngine, end: RemoveEnd) => void
}

export type AddEnd = 'ok' | 'too_many' | 'failed'
export type RemoveEnd = 'ok' | 'in_use' | 'failed'

export interface Folders {
  /** A new folder of Harness's, linked, with the person's setup in it. Not signed in. Asked again with the [creationId] it
   *  was asked with before, it answers the same account, and finishes what was not. */
  make(engine: AccountEngine, creationId: string): Promise<{ account: Account } | { error: 'TOO_MANY' | 'FAILED' }>
  /** [rows]: every agent of this computer, the stopped ones too. `agents`: the ids of those that use it. Rejects when the
   *  store can't be written. */
  remove(id: string, rows: readonly AgentView[]):
    Promise<{ ok: true } | { error: 'IN_USE'; agents: string[] } | { error: 'NOT_FOUND' | 'SIGN_OUT_FAILED' }>
  /** Takes the account [id] and its folder away, when `Add account` made it, nobody is signed in there, no sign-in runs
   *  there and none of [rows] uses it. Else it stays as it is, and may be asked for again. */
  takeUnused(id: string, rows: readonly AgentView[]): Promise<void>
  /** Takes the account [id], being added, away with its folder: its sign-in was another added account's login (#5899). It
   *  is signed out there first, and the links in its folder go, never what they lead to. False: it stays, as one that is
   *  not being added, or whose sign-out failed. */
  takeTwin(id: string): Promise<boolean>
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
/** Where Codex's logout revokes its login, for a twin's: a port nothing listens on, so the revoke fails here and Codex still
 *  clears the sign-in it keeps (login/src/auth/revoke.rs). Two sign-ins of one login may be one at the lab. */
const NO_REVOKE = { CODEX_REVOKE_TOKEN_URL_OVERRIDE: 'http://127.0.0.1:1/oauth/revoke' }

type Added = Account & { home: string }
type Made = Awaited<ReturnType<Folders['make']>>
type Removed = Awaited<ReturnType<Folders['remove']>>

export function createFolders({
  store, door, identities, dataDir, env, shellAnswers, home = accountHome(), start = startEngine, logoutMs = LOGOUT_MS,
  signOutMs = SIGN_OUT_MS, platform = process.platform, addEnded = () => {}, removeEnded = () => {},
}: FoldersDeps): Folders {
  const log = (line: string): void => console.log(line)
  const making = new Map<string, Promise<Made>>(), removing = new Map<string, Promise<Removed>>()
  /** The setups on their way, by account. */
  const settingUp = new Map<string, Promise<void>>()
  let last: Promise<unknown> = Promise.resolve()

  /** One account added at a time, so that two at once are counted as two. */
  function inTurn<T>(add: () => Promise<T>): Promise<T> {
    const done = last.then(add)
    last = done.catch(() => {})
    return done
  }

  const added = (engine: AccountEngine): Added[] => store.list(engine).filter((account): account is Added => account.home !== null)
  const find = (id: string): Added | undefined => ENGINES.flatMap(added).find((account) => account.id === id)
  async function isFull(engine: AccountEngine): Promise<boolean> {
    await store.look()
    return added(engine).length >= ACCOUNTS_MAX
  }

  async function makeOne(engine: AccountEngine, creationId: string): Promise<Made> {
    const folders = harnessPath(`${engine}-profiles`, home)
    const mark = markOf(creationId)
    let made: string | undefined
    try {
      const account = await inTurn(async () => {
        const before = await markedBy(folders, mark)
        if (!before && await isFull(engine)) return null
        const folder = before ?? (made = await newFolder(folders))
        if (made) for (const name of [mark, ADDING]) await writeFile(join(made, name), '', { flag: 'wx', mode: 0o600 })
        const linked = await door.link(engine, folder)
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

  /** Signs [id] out under its folder. True: nobody is signed in there, and no sign-in runs that could change it. A [twin]'s
   *  sign-in, a login another added account has, goes from this computer alone where that can be done (#5899): a lab's
   *  logout revokes the login at the lab. Claude Code's in a Mac's keychain is cleared by its own logout alone; elsewhere
   *  its sign-in is a file in the folder, which goes with it. */
  async function signOut(id: string, engine: AccountEngine, twin: boolean): Promise<boolean> {
    try {
      // One that waits at its page goes on for 15 minutes, and its browser would sign the folder in again.
      await door.endSignIn(id)
      // Before [env]: this may read the shell again, and what it says then is part of that.
      if (!await shellAnswers()) throw Object.assign(new Error('shell not read'), { code: 'SHELL_NOT_READ' })
      const launch = await env()
      // Looked at again, as that took its time: what the path leads to now is what would be signed out.
      await store.look()
      const account = find(id)
      const [there, standard] = await Promise.all([account ? see(account.home) : null, see(defaultFolder(engine, launch))])
      if (!account?.made || !there || standard && isOne(standard, there)) throw Object.assign(new Error('another folder'), { code: 'FOLDER_CHANGED' })
      if (twin && engine === 'claude' && platform !== 'darwin') {
        await door.endSignIn(id)
        return true
      }
      const its = { ...under(account, launch), ...twin && engine === 'codex' ? NO_REVOKE : {} }
      const run = engineRunner({ engine, bin: engineBin(engine), env: its, cwd: home, maxBytes: OUTPUT_MAX, dataDir, log }, { start })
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
  async function signedOut(id: string, engine: AccountEngine, twin = false): Promise<boolean> {
    const over = new AbortController()
    const late = delay(signOutMs, 'late' as const, { signal: over.signal }).catch(() => false)
    const answer = await Promise.race([signOut(id, engine, twin), late])
    over.abort()
    if (answer === 'late') log(`[accounts] ${engine} sign-out failed · not over in its time`)
    return answer === true
  }

  /** Counted only once its account is found: a gone one's engine is not known, and an app that asks again reads NOT_FOUND
   *  as done. */
  async function removeOne(id: string, rows: readonly AgentView[]): Promise<Removed> {
    await store.look()
    const account = find(id)
    if (!account) return { error: 'NOT_FOUND' }
    let answer: Removed
    try { answer = await removeFound(account, rows) } catch (error) {
      removeEnded(account.engine, 'failed')
      throw error
    }
    removeEnded(account.engine, 'ok' in answer ? 'ok' : answer.error === 'IN_USE' ? 'in_use' : 'failed')
    return answer
  }

  async function removeFound(account: Added, rows: readonly AgentView[]): Promise<Removed> {
    const { id } = account
    const agents = await agentsOn(account, rows)
    if (agents.length) return { error: 'IN_USE', agents }
    await settingUp.get(id)
    if (account.made && await isThere(account.home) && !await signedOut(id, account.engine)) return { error: 'SIGN_OUT_FAILED' }
    await store.remove(id)
    await forgetSetup(account)
    return { ok: true }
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
      const why = await isThere(account.home) ? await whyKept(account, rows) : null
      if (why) return log(`[accounts] ${account.engine} folder not taken away · ${why}`)
      await takeAway(account.home)
      // Last, so that one cut short is found again.
      await store.forget(id)
      await forgetSetup(account)
      log(`[accounts] ${account.engine} folder taken away · nobody signed in`)
    } catch (error) { log(`[accounts] ${account.engine} folder not taken away · ${errorKind(error)}`) }
  }

  async function takeTwinOne(id: string): Promise<boolean> {
    await store.look()
    const account = find(id)
    if (!account?.adding) return false
    await settingUp.get(id)
    try {
      if (await isThere(account.home) && !await signedOut(id, account.engine, true)) {
        log(`[accounts] ${account.engine} folder not taken away · already added, not signed out`)
        return false
      }
      await takeAway(account.home)
      await store.forget(id)
      await forgetSetup(account)
      log(`[accounts] ${account.engine} folder taken away · already added`)
      return true
    } catch (error) {
      log(`[accounts] ${account.engine} folder not taken away · ${errorKind(error)}`)
      return false
    }
  }

  /** Why [account]'s folder stays. Null: it is the one that was made, and it is sure that nobody is in it. */
  async function whyKept(account: Added, rows: readonly AgentView[]): Promise<string | null> {
    if ((await agentsOn(account, rows)).length) return 'an agent uses it'
    if (!await shellAnswers()) return 'shell not read'
    const launch = await env()
    const [there, places, standard] = await Promise.all([
      see(account.home), see(harnessPath(`${account.engine}-profiles`, home)), see(defaultFolder(account.engine, launch)),
    ])
    const own = there && places && dirname(there.real) === places.real && !(standard && isOne(standard, there))
      && (await answered(account.home, () => lstat(account.home))).isDirectory()
    if (!own) return 'another folder'
    const as = under(account, launch), signedIn = account.engine === 'codex' ? await codexSignedIn(as, { start }) : (await claudeStatus(as, { start }))?.loggedIn
    if (signedIn !== false) return signedIn ? 'somebody signed in' : 'not known who is signed in'
    if (await door.signInStands(account.id) === 'running') return 'a sign-in runs'
    // One begun since, if any. And one that ended well meanwhile has taken the mark off.
    await door.endSignIn(account.id)
    return await isThere(join(account.home, ADDING)) ? null : 'somebody signed in'
  }

  /** The ids of those of [rows] that use [account]. */
  async function agentsOn({ engine, home: folder }: Added, rows: readonly AgentView[]): Promise<string[]> {
    const real = await realOf(folder)
    const using = await Promise.all(rows.map((row) => uses(row, engine, real)))
    return rows.filter((_, i) => using[i]).map(({ agentId }) => agentId)
  }

  return {
    make: (engine, creationId) => once(making, `${engine} ${creationId}`, () => makeOne(engine, creationId)),
    remove: (id, rows) => once(removing, id, () => removeOne(id, rows)),
    // In turn with those that are made: one may be given the same folder again.
    takeUnused: (id, rows) => inTurn(() => takeUnusedOne(id, rows)),
    takeTwin: (id) => inTurn(() => takeTwinOne(id)),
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
 *  a removed account's. */
async function newFolder(folders: string): Promise<string> {
  await mkdir(folders, { recursive: true, mode: 0o700 })
  for (let number = 1; ; number++) {
    const folder = join(folders, String(number))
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

/** Deletes [folder], the mark in it last: cut short, it is still one that is being added. A link in it goes, and what it
 *  leads to stays. On Windows a file that was just closed can be held a moment more. */
async function takeAway(folder: string): Promise<void> {
  const how = { recursive: true, force: true, maxRetries: 5 }
  const inside = await readdir(folder).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error })
  for (const name of inside) if (name !== ADDING) await rm(join(folder, name), how)
  await rm(folder, how)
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
