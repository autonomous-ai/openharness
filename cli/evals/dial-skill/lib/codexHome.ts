/**
 * The one CODEX_HOME the eval's Codex runs in, used by one pass, and one run of it, at a time. Its auth.json is a link to a
 * login that is somebody's own, so nothing here opens that file, and what is removed is the link, looked at right before.
 * Whatever is another pass's, has a Codex that may run, or is not as it was left, stops the pass and deletes nothing.
 */
import { createHash, randomUUID } from 'node:crypto'
import {
  accessSync, chmodSync, closeSync, constants, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync,
  symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { userInfo } from 'node:os'
import { basename, dirname, join, parse, relative } from 'node:path'
import { placeFault, Refused } from './codex.js'
import { fit } from './codexConfig.js'
import { foreignFault, IN_SESSIONS, inSessions, isSessions, NOT_THE_LINK, SESSIONS, takenFault, THREADS, type HomeFiles } from './codexForeign.js'
import { startedAt } from './codexOthers.js'

/** Says which folder is the eval's home, and holds whose it is and the running record. The agent may list its CODEX_HOME. */
export const HOME_MARK = '.home-mark'
const MARK_MAX = 4096
/** The mark of the pass that begins. It is made where there is none, so one at a time has it. */
const NEXT_MARK = `${HOME_MARK}.next`
/** In a mark it is no home's: no pass opens it. */
const RETIRED = 'retired'

const AUTH = 'auth.json'
const AUTH_LOCK = 'auth.json.lock'
/** Codex writes a login beside its file, and renames it. One that stays may hold tokens. */
const AUTH_TEMP = '.auth-'

/** The names a clear leaves. The disk ignores case, and takes a long s (ſ) for an s, as a pattern with iu does. */
const KEPT = /^(auth\.json(\.lock)?|auth\.lock|installation_id|\.home-mark)$|^\.auth-/iu

/** macOS names one folder twice (/Users is /System/Volumes/Data/Users), and realpath takes both. */
const SECOND_NAMES = '/System/Volumes/'
const IN_ACCOUNT = "the home is inside the account's home"

export interface EvalHome {
  /** Its real path. */
  readonly dir: string
  /** The login's real path, or null: a stub. Nothing else says whether a run holds a login. */
  readonly auth: string | null
}

/** The pass that has the home: its runner, by when that was started too, as a pid alone may be another's by now. `temps`: the
 *  .auth-* that were beside the login when it began. */
export interface Owner { pid: number; start: string; temps: string[] }

/** The Codex that runs in the home, and the folder of its run. Who one on a stub is, is told to nobody: its record has its runner. */
export interface Running { pid: number; start: string; root: string; stub?: true }

/** Makes the home, 0700 and marked, and gives its real path: `dir` with a random part, which is what openHome takes. A home is
 *  used by one runner alone, and somebody may know an old one by its path: so it is a new folder, at a path that never was
 *  one's before. */
export function makeHome(dir: string, account = userInfo().homedir): string {
  refuseNamed(dir, account)
  const given = join(outside(dirname(dir), account), basename(dir))
  if (inSessions(given)) throw new Refused(2, `the home ${IN_SESSIONS}`)
  const at = `${given}-${randomUUID()}`
  if (lstat(given) || lstat(at)) throw new Refused(2, 'the home was there before')
  mkdirSync(at, { mode: 0o700 })
  const real = outside(at, account)
  chmodSync(real, 0o700)
  writeFileSync(join(real, HOME_MARK), markText(real, { owner: null, running: null }), { flag: 'wx', mode: 0o600 })
  return real
}

/** Opens a home makeHome made, for a pass on the login `auth`, or on a stub. */
export function openHome(dir: string, auth: string | null, account = userInfo().homedir): EvalHome {
  const real = outside(dir, account)
  fit([real, realpathSync.native(account), ...auth === null ? [] : [auth]])
  refuse(2, homeFault(real) ?? takenFault(real))
  if (auth === null) {
    // A stub's run is cut past its time, and a signal can end a login.
    if (!linked({ dir: real, auth })) throw new Refused(2, notLinked({ auth }))
  } else {
    refuse(2, loginFault(auth, process.getuid!()) ?? writeFault(auth, process.getuid!()))
    // A clear would take it.
    if (inside(dirname(auth), real)) throw new Refused(2, 'the login is inside the home')
  }
  return { dir: real, auth }
}

/** Why `file` cannot be the login of a pass, or null. By its path, stat and access alone: it is never opened. */
export function authFault(file: string, uid: number, repo: string): string | null {
  try {
    fit([file])
  } catch (error) {
    return (error as Refused).message
  }
  return loginFault(file, uid) ?? writeFault(file, uid) ?? (inside(dirname(file), repo) ? 'the login is inside the repo' : null)
}

/** Why a Codex that refreshes the pass's login could not save it, or null: the server takes the old token no more by then. */
function saveFault({ auth }: EvalHome): string | null {
  return auth === null ? null : writeFault(auth, process.getuid!())
}

/** Why no Codex may be started in the home now, or null. What is foreign in it is asked of codexForeign.ts. */
export function startFault(h: EvalHome): string | null {
  return homeFault(h.dir) ?? saveFault(h)
}

/** Makes auth.json the link to the login, or leaves it when it is. Anything else there is refused (6), and stays. */
export function link(h: EvalHome): void {
  refuse(6, fault(h) ?? saveFault(h))
  if (h.auth !== null && authAt(h) === 'none') symlinkSync(h.auth, join(h.dir, AUTH))
}

/** Whether auth.json is as its pass has it: the link to the login, and in a stub's home none. */
export function linked(h: EvalHome): boolean {
  return authAt(h) === (h.auth === null ? 'none' : 'link')
}

/** What is said of one that is not. */
export function notLinked({ auth }: Pick<EvalHome, 'auth'>): string {
  return auth === null ? `a stub's home holds no ${AUTH}` : `${AUTH} is not the link to the login`
}

/** Makes the folder Codex writes its rollouts in and the link to it, or leaves them when they are there. By the link a
 *  rollout's real path is none the Harness daemon knows a home by (codexForeign.ts). */
export function linkSessions(h: EvalHome): void {
  refuse(6, fault(h))
  const threads = join(h.dir, THREADS)
  if (!lstat(threads)) mkdirSync(threads, { mode: 0o700 })
  else if (!lstatSync(threads).isDirectory()) throw new Refused(6, `${THREADS} is no folder of the home`)
  const sessions = join(h.dir, SESSIONS)
  if (!lstat(sessions)) symlinkSync(THREADS, sessions)
}

/** What each home was last staged with, and its dial skill's name (Staged.skillName), until it is cleared. */
const stagedWith = new WeakMap<EvalHome, { files: HomeFiles; dial?: string }>()

/** Says what the home was staged with, for the clear that comes next. `dial` names the dial skill's folder, so a change
 *  to it is told as the dial's whatever its name. */
export function tellStaged(h: EvalHome, files: HomeFiles, dial?: string): void {
  stagedWith.set(h, { files, dial })
}

/** The first thing in the home that its runner did not put there, by what it was last staged with, or null. */
export function foreignIn(h: EvalHome): string | null {
  const staged = stagedWith.get(h)
  return staged ? foreignFault(h.dir, staged.files, staged.dial) : takenFault(h.dir)
}

/** Removes all a run left, so the next one reads nothing of it. Follows no link. Refused, and the home retired, where something
 *  came that its runner did not put there: cleared, nothing would say that somebody knows the home. */
export function clear(h: EvalHome): void {
  refuse(6, fault(h))
  const foreign = foreignIn(h)
  if (foreign !== null) {
    retire(h)
    throw new Refused(6, foreign)
  }
  stagedWith.delete(h)
  const left = (): string[] => readdirSync(h.dir).filter((name) => !KEPT.test(name) && !isSessions(name))
  for (const name of left()) {
    const at = join(h.dir, name)
    const isFolder = lstat(at)?.isDirectory()
    // It goes by its path, so whose folder that is now is asked right before.
    refuse(6, homeFault(h.dir))
    try {
      // rmSync leaves a link to nothing, and says nothing.
      if (isFolder) rmSync(at, { recursive: true })
      else unlinkSync(at)
    } catch {
      // Whatever is still there is seen below.
    }
  }
  if (left().length > 0) throw new Refused(6, 'the home could not be cleared')
}

/** Takes the link to the login, and nothing else whatever lies there. 'replaced' too when the login or the home is not
 *  what it was. */
export function unlinkAuth(h: EvalHome): 'unlinked' | 'absent' | 'replaced' {
  if (homeFault(h.dir) !== null) return 'replaced'
  refuse(6, heldFault(h))
  if (loginsFault(h) !== null) return 'replaced'
  const at = authAt(h)
  if (at !== 'link') return at === 'none' ? 'absent' : 'replaced'
  // Nothing comes between that look and this.
  unlinkSync(join(h.dir, AUTH))
  return 'unlinked'
}

/** The names Codex leaves beside the login: its locks and its temp files. */
export function beside(h: EvalHome): string[] {
  if (h.auth === null) return []
  return readdirSync(dirname(h.auth)).filter((name) => name.startsWith(AUTH_TEMP) || name === AUTH_LOCK).sort()
}

/** The temp files that are new. */
export function newTemps(before: string[], after: string[]): string[] {
  return after.filter((name) => name.startsWith(AUTH_TEMP) && !before.includes(name))
}

/** The pass that has the home, by its mark, or null. Refused (6) for one nobody could ask for. */
export function ownerOf(h: EvalHome): Owner | null {
  const owner = markOf(h)?.owner ?? null
  if (owner === null) return null
  const { pid, start, temps } = owner
  if (!isPid(pid) || typeof start !== 'string' || start === '') throw new Refused(6, 'whose pass the home is of cannot be told')
  return { pid, start, temps: Array.isArray(temps) ? temps.filter((name) => typeof name === 'string') : [] }
}

/** Takes the home for this pass, from nobody or from the pass that was looked at and has ended. Of two that begin at once, one
 *  has it: the next mark is made where there is none, and then the home must be as it was looked at. */
export function takeHome(h: EvalHome, seen: Owner | null): void {
  refuse(6, homeFault(h.dir))
  const next = join(h.dir, NEXT_MARK)
  let fd: number
  try {
    fd = openSync(next, 'wx', 0o600)
  } catch {
    throw new Refused(6, `another pass begins in the home (${NEXT_MARK})`)
  }
  try {
    try {
      const owner = ownerOf(h)
      if (owner?.pid !== seen?.pid || owner?.start !== seen?.start) throw new Refused(6, 'another pass has the home')
      writeFileSync(fd, markText(h.dir, { owner: { ...self(), temps: newTemps([], beside(h)) }, running: running(h) }))
    } finally {
      closeSync(fd)
    }
    renameSync(next, join(h.dir, HOME_MARK))
  } catch (error) {
    rmSync(next, { force: true })
    throw error
  }
}

/** Gives the home back: it is nobody's. */
export function leaveHome(h: EvalHome): void {
  refuse(6, homeFault(h.dir) ?? heldFault(h))
  writeMark(h, { owner: null, running: running(h) })
}

/** Writes the running record in the mark. */
export function setRunning(h: EvalHome, r: Running | null): void {
  refuse(6, homeFault(h.dir) ?? ownerFault(h))
  writeMark(h, { owner: ownerOf(h), running: r })
}

/** Writes a mark no pass opens, in a home that is foreign: whoever was there may know it, and come again. Nothing in it is
 *  removed, and a folder that is not the home, or not any more, is left as it is: none opens that either. False where it could
 *  not be done. */
export function retire(h: EvalHome): boolean {
  try {
    const is = realpathSync.native(h.dir) === h.dir && lstatSync(h.dir).uid === process.getuid!() && markOf(h)?.made === made(h.dir)
    if (is && ownerFault(h) !== null) return false
    if (is) writeMark(h, { made: RETIRED, owner: null, running: null })
    return true
  } catch {
    return false
  }
}

/** Whether a pass has retired the home, whatever it found that by. */
export function isRetired(h: EvalHome): boolean {
  return readMark(h.dir)?.made === RETIRED
}

/** The running record, or null when the mark holds none or is torn. Refused (6) for a mark that is no plain file. */
export function running(h: EvalHome): Running | null {
  const { pid, start, root, stub } = markOf(h)?.running ?? {}
  return isPid(pid) && typeof start === 'string' && typeof root === 'string' ? { pid, start, root, ...stub === true && { stub } } : null
}

interface Mark { made: string; owner: Partial<Owner> | null; running: Partial<Running> | null }

/** 0 or less names a group, or every process, to whoever acts on it. */
function isPid(pid: unknown): pid is number {
  return Number.isInteger(pid) && (pid as number) > 0
}

let started: string | null = null

/** This process, as a pass has it in a mark. */
function self(): Omit<Owner, 'temps'> {
  started ??= startedAt(process.pid)
  if (started === null) throw new Refused(6, 'when this pass was started cannot be told')
  return { pid: process.pid, start: started }
}

/** Why what is in the home is not this process's to touch, or null. A pass that has ended has it until another takes it. */
function ownerFault(h: EvalHome): string | null {
  const owner = ownerOf(h)
  return owner === null || (owner.pid === process.pid && owner.start === self().start) ? null : `another pass has the home · pid ${owner.pid}`
}

/** The same, and why a Codex may be in it. Of one whose start was never read nobody here can tell. */
function heldFault(h: EvalHome): string | null {
  const owner = ownerFault(h)
  if (owner !== null) return owner
  const codex = running(h)
  return codex !== null && (codex.start === '' || startedAt(codex.pid) === codex.start) ? `Codex still runs · pid ${codex.pid}` : null
}

/** Why the pass of this process may start nothing in the home, or null: it is another's, or nobody's. */
export function passFault(h: EvalHome): string | null {
  try {
    return ownerFault(h) ?? (ownerOf(h) === null ? "the home is not this pass's" : null)
  } catch (error) {
    if (error instanceof Refused) return error.message
    throw error
  }
}

/** Writes the mark: whole, beside it, then renamed, so it is never half there. */
function writeMark(h: EvalHome, mark: Omit<Mark, 'made'> & { made?: string }): void {
  const text = markText(h.dir, mark)
  // No kept name: one that a runner left as it was killed is cleared with the rest, or foreign where its run was in the mark.
  const fresh = join(h.dir, randomUUID())
  writeFileSync(fresh, text, { flag: 'wx', mode: 0o600 })
  try {
    renameSync(fresh, join(h.dir, HOME_MARK))
  } catch (error) {
    unlinkSync(fresh)
    throw error
  }
}

function markOf(h: EvalHome): Partial<Mark> | null {
  if (!isPlain(join(h.dir, HOME_MARK))) throw new Refused(6, "the home's mark is no plain file")
  return readMark(h.dir)
}

/** What the mark says, or null when it is torn. */
function readMark(dir: string): Partial<Mark> | null {
  try {
    return JSON.parse(readFileSync(join(dir, HOME_MARK), 'utf8'))
  } catch {
    return null
  }
}

function markText(dir: string, mark: Omit<Mark, 'made'> & { made?: string }): string {
  const text = `${JSON.stringify({ made: made(dir), ...mark } satisfies Mark)}\n`
  if (Buffer.byteLength(text) > MARK_MAX) throw new Error('the mark is over 4 KiB')
  return text
}

/** Which folder a mark is of. A home moved, or made anew with the mark of another, has a path nobody made a home at. */
function made(dir: string): string {
  return createHash('sha256').update(`${dir}\n${lstatSync(dir).ino}`).digest('hex').slice(0, 32)
}

/** Refuses a path whose own text is in the account's home, so it meets no filesystem call. */
function refuseNamed(dir: string, account: string): void {
  if (relative(account.toLowerCase(), dir.toLowerCase()).split('/')[0] !== '..') throw new Refused(2, IN_ACCOUNT)
}

/** The folder's real path. Refused inside the account's home, which the agent is denied, and inside a git work tree. */
function outside(dir: string, account: string): string {
  refuseNamed(dir, account)
  // The door's own answer; it asks of a HOME too, and / is none of the account's.
  refuse(2, placeFault({ home: '/', codexHome: dir }, account))
  const real = realpathSync.native(dir)
  if (inside(real, account)) throw new Refused(2, IN_ACCOUNT)
  if (real.startsWith(SECOND_NAMES)) throw new Refused(2, 'the home is not given by its own name')
  return real
}

/** Whether `path` is the folder or lies in it. The folder is known by its inode, as it has more than one name. */
function inside(path: string, folder: string): boolean {
  const { ino, dev } = statSync(folder)
  for (let dir = path; ; dir = dirname(dir)) {
    const stat = statSync(dir)
    if (stat.ino === ino && stat.dev === dev) return true
    if (dir === '/') return false
  }
}

/** Why nothing may be linked, cleared or taken here now, or null. */
function fault(h: EvalHome): string | null {
  return homeFault(h.dir) ?? heldFault(h) ?? loginsFault(h)
}

/** Why the login, or the link to it, is not what it was, or null. A login's home may have no link yet. */
export function loginsFault(h: EvalHome): string | null {
  const login = h.auth === null ? null : loginFault(h.auth, process.getuid!())
  return login ?? (authAt(h) === 'none' || linked(h) ? null : notLinked(h))
}

/** What lies at auth.json. What cannot be looked at is neither none nor the link. */
function authAt({ dir, auth }: EvalHome): 'none' | 'link' | 'other' {
  try {
    return isLink(join(dir, AUTH), auth) ? 'link' : 'other'
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'none' : 'other'
  }
}

/** Why `dir` is not, or no longer, a home of the eval's. A kept name that is no plain file would have the next run read
 *  what it leads to, or what lies in it. */
function homeFault(dir: string): string | null {
  try {
    if (realpathSync.native(dir) !== dir) return 'the home is no folder of its own'
    const stat = lstatSync(dir)
    if (stat.uid !== process.getuid!() || (stat.mode & 0o7777) !== 0o700) return 'the home is not 0700 and of this user'
    const names = readdirSync(dir)
    if (names.some((name) => isSessions(name) && !isLink(join(dir, name), THREADS))) return NOT_THE_LINK
    const odd = names.find((name) => KEPT.test(name) && name !== AUTH && !isPlain(join(dir, name)))
    if (odd !== undefined) return `${JSON.stringify(odd)} in the home is no plain file`
    if (!names.includes(HOME_MARK)) return `the home has no ${HOME_MARK}`
    return readMark(dir)?.made === made(dir) ? null : `the ${HOME_MARK} in the home is not its own`
  } catch {
    return 'the home cannot be read'
  }
}

function loginFault(file: string, uid: number): string | null {
  try {
    const stat = lstatSync(file)
    if (!stat.isFile()) return 'the login is no plain file'
    if (stat.uid !== uid) return "the login is another user's"
    if (stat.nlink !== 1) return 'the login has a second name'
    return realpathSync.native(file) === file && !file.startsWith(SECOND_NAMES) ? null : 'the login is not given by its real path'
  } catch {
    return 'the login cannot be found'
  }
}

/** Codex writes a new file beside the login and renames it, under a lock it opens for reading and writing by the login's name
 *  (codex-rs/login/src/auth/storage_commit.rs and storage_file.rs at rust-v0.180.0). */
function writeFault(file: string, uid: number): string | null {
  const may = (path: string, how: number): boolean => {
    try {
      accessSync(path, how)
      return true
    } catch {
      return false
    }
  }
  const { dir, name } = parse(file)
  if (!may(file, constants.W_OK)) return 'the login cannot be written'
  if (!may(dir, constants.W_OK | constants.X_OK)) return "the login's folder cannot be written"
  const lock = join(dir, `${name}.json.lock`)
  const stat = lstat(lock)
  const own = !stat || (stat.isFile() && stat.nlink === 1 && stat.uid === uid && may(lock, constants.R_OK | constants.W_OK))
  return own ? null : "the login's lock is not its own"
}

const lstat = (path: string) => lstatSync(path, { throwIfNoEntry: false })

/** No link, folder or pipe, and no second name. Nor what cannot be looked at. */
function isPlain(path: string): boolean {
  try {
    const stat = lstatSync(path)
    return stat.isFile() && stat.nlink === 1
  } catch {
    return false
  }
}

/** Whether `path` is a link to exactly that target, by its text: a refresh makes the target another file. */
function isLink(path: string, target: string | null): boolean {
  return lstatSync(path).isSymbolicLink() && readlinkSync(path) === target
}

function refuse(exit: 2 | 6, found: string | null): void {
  if (found !== null) throw new Refused(exit, found)
}
