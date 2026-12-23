/**
 * The person's own setup in an account's folder: what they have in System default comes to each folder Harness made, so an
 * agent there works as it does in the other. What the account changed or deleted itself stays as it left it: Harness
 * writes a file or a key only where what is there is what it last wrote, by the hashes it keeps in
 * `accounts-setup/<id>.json`, which hold no content. What each engine has to bring, and what never comes (a key, a
 * sign-in, Harness's own hooks), is its own part's to say: claudeSetup.ts.
 */
import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
import { lstat, mkdir, readdir, readlink, realpath, rename, rm, stat, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { launchPersonalHome } from '../lib/engineHomes.js'
import { pooled } from '../lib/github.js'
import { errorKind } from '../lib/log.js'
import { staysInside, within } from '../lib/pathContainment.js'
import { atomicWriteFileAsync, atomicWriteJsonAsync, jsonObject, requireState } from '../lib/secureState.js'
import { answered, answeredAt } from './answered.js'
import { shareHistory } from './claudeHistory.js'
import { claudeSetup } from './claudeSetup.js'
import { codexSetup } from './codexSetup.js'
import { asideOf, COPIES_AT_ONCE, copyFile, hashOf, makeLink, readSettings, removePart } from './files.js'
import { setupRecordFile } from './setupRecords.js'
import type { Account, AccountEngine } from './types.js'

/** What an engine has to bring. Every path is `/`-separated, from the engine's folder. */
export interface EngineSetup {
  /** Copied file by file, in this order: what is past the limits is the last of it. */
  copied: readonly string[]
  /** What of the rest of System default's folder comes, by the name of what is in it: a folder as a link to that folder,
   *  so it is the person's own and stays in step with nothing copied; a file as a copy. */
  shared?: { folder(name: string): boolean; file(name: string): boolean }
  /** What a file at [path] says in the account when that is not a copy of System default's, for a person whose home is
   *  [personal]. */
  says?(path: string, folders: SetupFolders, personal: string): string | null
  /** Files an earlier release merged in a folder that is linked now: Harness's own, when the link takes that folder's place. */
  merges?: readonly string[]
  /** What below them stays behind. */
  stays(path: string): boolean
  /** Merged by key once the files are there, in this order. */
  merged: readonly MergedFile[]
}

export interface MergedFile {
  name: string
  /** Where the person has it: not always in System default's folder. */
  from(source: string, env: NodeJS.ProcessEnv): string
  /** What of the person's [text] may come, as text, by a key of this part's own making; and how much held a key or a
   *  token, so it doesn't. */
  theirs(text: string, folders: SetupFolders): { keys: Map<string, string>; withKey: number }
  /** The account's own file, null when it has none. */
  open(text: string | null): OpenFile
}

export interface OpenFile {
  at(key: string): string | undefined
  put(key: string, value: string): void
  text(): string
}

/** System default's folder as it is named and as it really is, and the account's. */
export interface SetupFolders { source: string; real: string; home: string }

export interface SetupDeps {
  dataDir: string
  /** Whether a Remove is taking that account off now (folders.ts `isLeaving`): its folder is not opened, as it goes. */
  leaving(id: string): boolean
  /** What a session launches with: it says where System default keeps its files. */
  env: NodeJS.ProcessEnv
  /** Injected, so a spec makes no 10,000 files. */
  most?: { files: number; bytes: number }
}

/** `changed`: files and keys written. `left`: what System default has that could not come. */
export interface SetupResult { changed: number; left: number }

const PARTS: Partial<Record<AccountEngine, EngineSetup>> = { claude: claudeSetup, codex: codexSetup }

const MB = 1024 * 1024
const MOST = { files: 10_000, bytes: 200 * MB }
const TRIES = 3
/** The hash of what the account had before Harness wrote there. Nothing has it, so nothing is written over that. */
const OWN = ''
/** Why a setting, a hook or a rule stays behind, in the log's words. */
const WITH_KEY = 'with a key'
const FULL = new Set(['ENOSPC', 'EDQUOT'])
const NOTHING_THERE = new Set(['ENOENT', 'ENOTDIR', 'ELOOP'])

/** `size` and `time`: the source's as it was last looked at, so it is not opened again until they change. `begun`: to be
 *  written by a call that has not ended, so what is there may be Harness's with no hash of it kept yet. */
interface Looked { size: number; time: number; begun?: true }
interface FileRecord extends Looked { hash?: string }
interface KeysRecord extends Looked { withKey: number; hashes: Map<string, string> }
interface SetupRecord { files: Map<string, FileRecord>; merged: Map<string, KeysRecord> }

/** `link`: it is one, to `target`. */
interface Found { path: string; from: string; size: number; time: number; link?: { target: string; folder: boolean } }
/** `cut`: the call before this one ended before it said what it wrote. */
interface ToCopy extends Found { cut: boolean }
interface ToMerge { file: MergedFile; from: string; look: Looked; cut: boolean }

const running = new Map<string, Promise<SetupResult>>()

/**
 * Brings [account]'s folder up to what the person has in [source], System default's folder. Nothing is opened for a
 * folder the person made, nor for one a Remove takes off. One run an account: a second call is answered by the one under way. Rejects when the disk is
 * full, with the system's code, and when its record can't be read; any other file's failure is counted in `left`.
 */
export function prepareSetup(account: Account, source: string, deps: SetupDeps): Promise<SetupResult> {
  const part = PARTS[account.engine]
  if (!account.made || account.home === null || !part || deps.leaving(account.id)) return Promise.resolve({ changed: 0, left: 0 })
  const under = running.get(account.id)
  if (under) return under
  const home = account.home
  const run = bringSetup(account.id, account.engine, home, part, source, deps)
    // Its history too, System default's: an agent that moves finds its conversations and what it learned (#5832, #5844).
    .then(async (done) => {
      if (account.engine === 'claude') await shareHistory({ home, source, number: account.number })
      return done
    })
    .finally(() => running.delete(account.id))
  running.set(account.id, run)
  return run
}

async function bringSetup(id: string, engine: AccountEngine, home: string, part: EngineSetup, source: string,
  { dataDir, env, most = MOST }: SetupDeps): Promise<SetupResult> {
  const started = performance.now()
  const [real, realHome] = [await answered(source, () => realFolder(source)), await answered(home, () => realFolder(home))]
  if (real === null || realHome === null) return { changed: 0, left: 0 }
  const paths: SetupFolders = { source, real, home }
  const recordFile = setupRecordFile(dataDir, id)
  const record: SetupRecord = requireState(recordFile, parseRecord, 'cache') ?? { files: new Map(), merged: new Map() }
  const left = new Map<string, number>()
  let changed = 0
  let full: unknown

  const leave = (why: string, count = 1): void => { if (count) left.set(why, (left.get(why) ?? 0) + count) }
  /** One file's failure leaves that file out. A full disk ends the call: every next one fails too, and the person can act
   *  on it. */
  const failed = (error: unknown): void => {
    if (FULL.has(codeOf(error))) full ??= error
    else leave(errorKind(error))
  }

  const { found, unseen } = await filesOf({ part, source, real, home, logins: [real, realHome], most, leave, failed })
  const personal = launchPersonalHome(env)
  /** What System default's [file] is to say in the account, when that is no copy of it. */
  const said = ({ path, link }: Found): string | null => link ? null : part.says?.(path, paths, personal) ?? null
  /** The hash of what [file] is to be in the account. */
  const wanted = async (file: Found): Promise<string> => {
    const text = said(file)
    return file.link ? hashOfLink(file.link.target) : text === null ? hashOf(file.from) : sha256(text)
  }
  const files: ToCopy[] = found.flatMap((file) => {
    const was = record.files.get(file.path)
    return sameLook(was, file) ? [] : [{ ...file, cut: was?.begun === true }]
  })
  const merges: ToMerge[] = []
  for (const file of part.merged) {
    const from = file.from(source, env)
    try {
      const there = await thereOrNot(answered(from, () => stat(from)))
      if (!there) continue
      const [was, look] = [record.merged.get(file.name), { size: there.size, time: there.mtimeMs }]
      if (was && sameLook(was, look)) leave(WITH_KEY, was.withKey)
      else merges.push({ file, from, look, cut: was?.begun === true })
    } catch (error) { failed(error) }
  }
  const here = new Set(found.map(({ path }) => path))
  /** Whether System default has [path] no more. What didn't answer may still be there. */
  const isGone = (path: string): boolean => !here.has(path) && !unseen.some((each) => path === each || path.startsWith(`${each}/`))
  const cutShort = [...record.files].filter(([path, was]) => was.begun && !here.has(path))

  if (files.length || merges.length || cutShort.length) {
    // A folder Harness filled that isn't there any more was the account's to delete, so what is new in it stays behind too.
    const filled = new Set([...record.files].flatMap(([path, { hash }]) => hash === undefined ? [] : [posix.dirname(path)]))
    const folders = new Map([['.', Promise.resolve(true)]])

    /** Whether Harness may write in [folder], made if it isn't there. A link or a file there is the account's own. Looked
     *  at once for all its files: each waits for the one look, so none is written before its folder is there. */
    function isOpen(folder: string): Promise<boolean> {
      const look = folders.get(folder) ?? lookAt(folder)
      folders.set(folder, look)
      return look
    }
    async function lookAt(folder: string): Promise<boolean> {
      if (!await isOpen(posix.dirname(folder))) return false
      const there = await thereOrNot(lstat(join(home, folder)))
      // A link Harness made where System default has a folder now makes way for it.
      const kept = record.files.get(folder)?.hash
      if (there?.isSymbolicLink() && kept !== undefined && kept === await hashThere(join(home, folder))) {
        await unlink(join(home, folder))
        record.files.delete(folder)
      } else if (there) return there.isDirectory()
      if (filled.has(folder) && !part.copied.includes(folder) && !part.shared) return false
      // Not with what holds it: that is there by the look above, and the account's own folder is never made here. A Remove
      // may have taken it away meanwhile (folderRemoval.ts), and made again it would be the folder of no account.
      await mkdir(join(home, folder), { mode: 0o700 })
      return true
    }

    /** What Harness wrote or looked at below [folder], by path. */
    const below = (folder: string): Map<string, string> => new Map([...record.files]
      .flatMap(([path, { hash }]) => hash !== undefined && path.startsWith(`${folder}/`) ? [[path, hash]] : []))

    /** Whether the folder copied as [folder], which is [at] now, is as Harness wrote it: nothing beside it, no empty folder
     *  either, and nothing gone. */
    async function isAsWritten(folder: string, at = join(home, folder)): Promise<boolean> {
      const wrote = below(folder)
      if (!wrote.size) return false
      const entries = await readdir(at, { recursive: true, withFileTypes: true })
      const filled = new Set(entries.map(({ parentPath }) => parentPath))
      for (const entry of entries) {
        const there = join(entry.parentPath, entry.name), path = `${folder}/${relative(at, there).split(sep).join('/')}`
        if (part.merges?.includes(path) && entry.isFile()) continue
        if (entry.isDirectory() ? !filled.has(there) : await hashThere(there) !== wrote.get(path)) return false
        wrote.delete(path)
      }
      return wrote.size === 0
    }

    /** Puts the link at [path] in the place of the folder that was copied there. The copy is whole beside it until the link
     *  is there, and back at the next call when this one is cut short: a half of it would look like the account's doing. */
    async function replaceFolder(path: string, { target, folder }: NonNullable<Found['link']>): Promise<void> {
      const own = Object.assign(new Error('OWN_FOLDER'), { code: 'OWN_FOLDER' })
      if (!await isAsWritten(path)) throw own
      const to = join(home, path), aside = asideOf(to)
      await rename(to, aside)
      try {
        // Again, as an agent may have written there meanwhile. It finds nothing by that name any more.
        if (!await isAsWritten(path, aside)) throw own
        await makeLink(target, to, folder)
      } catch (error) {
        await rename(aside, to)
        throw error
      }
      await forgetCopied(path)
    }
    /** What a call cut short left aside, a copied folder or a link, is back when nothing is in its place. Once the link is
     *  there, or an agent made a folder anew, it goes, unless something in it is the account's. */
    async function bringBack(path: string): Promise<void> {
      const to = join(home, path), aside = asideOf(to)
      const kept = await thereOrNot(lstat(aside))
      if (!kept) return
      const there = await thereOrNot(lstat(to))
      if (!there) await rename(aside, to)
      else if (there.isSymbolicLink() || !kept.isDirectory() || await isAsWritten(path, aside)) await forgetCopied(path)
    }
    async function forgetCopied(path: string): Promise<void> {
      for (const copied of below(path).keys()) record.files.delete(copied)
      await rm(asideOf(join(home, path)), { recursive: true, force: true })
    }

    async function bringFile(file: ToCopy): Promise<void> {
      const { path, from, size, time, link, cut } = file
      const was = record.files.get(path)?.hash
      const to = join(home, path)
      let hash = was ?? OWN
      if (await isOpen(posix.dirname(path))) {
        if (cut) {
          await removePart(to)
          await bringBack(path)
        }
        const there = await hashThere(to)
        if (link && there === null) {
          await replaceFolder(path, link)
          hash = hashOfLink(link.target)
          changed++
        } else if (there === was && !(link && there === undefined && below(path).size)) {
          if (link) {
            await makeLink(link.target, to, link.folder)
            hash = hashOfLink(link.target)
          } else {
            const text = said(file)
            if (text === null) {
              // not a state file: the person's own, whole or not at all
              hash = (await copyFile(from, to, { size })).sha256
            } else {
              await atomicWriteFileAsync(to, text, 'cache')
              hash = sha256(text)
            }
          }
          changed++
        } else if (cut && there === await wanted(file)) hash = there
      }
      record.files.set(path, { hash, size, time })
    }

    async function bringKeys({ file, from, look, cut }: ToMerge): Promise<void> {
      const was = record.merged.get(file.name)!.hashes
      const to = join(home, file.name)
      const { keys, withKey } = file.theirs(await readSettings(from), paths)
      const done = (hashes: Map<string, string>): void => {
        record.merged.set(file.name, { ...look, withKey, hashes })
        leave(WITH_KEY, withKey)
      }
      for (let tried = 1; ; tried++) {
        const before = await thereOrNot(lstat(to))
        if (before && !before.isFile() || !await isOpen(posix.dirname(file.name))) return done(was)
        const text = before ? await readSettings(to) : null
        const open = file.open(text)
        const hashes = new Map(was)
        let put = 0
        for (const [key, value] of keys) {
          // By its hash too: a key can be the name the person gave a server.
          const name = sha256(key)
          const [last, next, at] = [was.get(name), sha256(value), open.at(key)]
          const there = at === undefined ? undefined : sha256(at)
          if (there !== last) {
            hashes.set(name, cut && there === next ? next : last ?? OWN)
          } else if (there !== next) {
            open.put(key, value)
            hashes.set(name, next)
            put++
          }
        }
        if (!put) return done(hashes)
        // An engine running in the folder writes these too. What it wrote since the read is read again, not lost.
        if (text === (await thereOrNot(lstat(to)) ? await readSettings(to) : null)) {
          await atomicWriteFileAsync(to, open.text(), 'cache', { mode: before ? before.mode & 0o777 : 0o600, durable: true })
          changed += put
          return done(hashes)
        }
        if (tried === TRIES) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
      }
    }

    // Said before the first is written: cut short from here on, the next call knows which may be Harness's.
    for (const { path, size, time } of files) record.files.set(path, { ...record.files.get(path), size, time, begun: true })
    for (const { file, look } of merges) {
      record.merged.set(file.name, { ...look, begun: true, withKey: 0, hashes: record.merged.get(file.name)?.hashes ?? new Map() })
    }
    // Every plugin's update is a new folder. What is in System default no more is forgotten once it outweighs what is.
    if (record.files.size > 2 * most.files) for (const path of record.files.keys()) if (isGone(path)) record.files.delete(path)
    await saveRecord(recordFile, record)
    for (const [path, { hash, size, time }] of cutShort) {
      await bringBack(path).catch(failed)
      if (!isGone(path)) continue
      await removePart(join(home, path)).catch(failed)
      if (hash === undefined) record.files.delete(path)
      else record.files.set(path, { hash, size, time })
    }
    await pooled(files, COPIES_AT_ONCE, async (file) => { if (!full) await bringFile(file).catch(failed) })
    for (const merge of merges) if (!full) await bringKeys(merge).catch(failed)
    await saveRecord(recordFile, record)
  }
  if (full) throw full

  const count = [...left.values()].reduce((sum, some) => sum + some, 0)
  if (changed || count) {
    const why = count ? ` · left out ${count} (${[...left].map(([kind, some]) => `${kind} ${some}`).join(', ')})` : ''
    console.log(`[accounts] ${engine} setup · changed ${changed}${why} · ${Math.round(performance.now() - started)} ms`)
  }
  return { changed, left: count }
}

/**
 * Every file and link of [part]'s in System default, until it is past [most]. A link comes as a link, so it stays up to date
 * and no file behind it is copied: what it leads to can be another tool's folder, its login too. [logins]: the folders that
 * hold one, System default's and the account's. `unseen`: what could not be looked at, with all that is in it.
 */
async function filesOf({ part, source, real, home, logins, most, leave, failed }: {
  part: EngineSetup; source: string; real: string; home: string; logins: readonly string[]; most: { files: number; bytes: number }
  leave(why: string): void; failed(error: unknown): void
}): Promise<{ found: Found[]; unseen: string[] }> {
  const merged = new Set(part.merged.map(({ name }) => name))
  const stays = (path: string): boolean => merged.has(path) || part.stays(path)
  const comes = (path: string): boolean => part.copied.includes(path.split('/')[0]) && !stays(path)
  const found: Found[] = [], unseen: string[] = []
  let [folders, bytes] = [0, 0]

  /** Whether a link to [target] leads to a login: to what System default's folder doesn't bring, or to a folder that one of
   *  [logins] is in. */
  function leadsToLogin(target: string): boolean {
    if (logins.some((folder) => within(target, folder))) return true
    const inside = relative(real, target)
    return staysInside(inside) && !comes(inside.split(sep).join('/'))
  }

  /** What the link at [path] is to say in the account's folder. One written from where it stands, to what comes too, leads
   *  to the account's own copy; any other leads where it leads now. A [folder]'s is a junction on Windows, which says a
   *  whole path whatever it is given: it is given that, to be known again. */
  async function targetOf(path: string, folder: boolean): Promise<string> {
    const from = join(real, path), text = await answeredAt(from, () => readlink(from))
    const whole = folder && process.platform === 'win32'
    if (isAbsolute(text)) return whole ? resolve(text) : text
    const inside = posix.join(posix.dirname(path), text.split(sep).join('/'))
    const own = staysInside(inside) && comes(inside)
    return own && !whole ? text : resolve(dirname(join(own ? home : real, path)), text)
  }

  /** False once it is past the files it may look at. */
  async function visit(path: string): Promise<boolean> {
    if (stays(path)) return true
    const from = join(real, path)
    try {
      const look = await answeredAt(from, () => lstat(from))
      if (look.isSymbolicLink()) {
        const [there, target] = await answered(from, async () => [await stat(from), await realpath(from)] as const)
        if (!there.isFile() && !there.isDirectory() || leadsToLogin(target)) return true
        if (found.length === most.files) return past()
        const folder = there.isDirectory()
        found.push({ path, from, size: look.size, time: look.mtimeMs, link: { target: await targetOf(path, folder), folder } })
      } else if (look.isFile()) {
        if (found.length === most.files) return past()
        if (bytes + look.size > most.bytes) leave(`past ${most.bytes / MB} MB`)
        else {
          bytes += look.size
          found.push({ path, from, size: look.size, time: look.mtimeMs })
        }
      } else if (look.isDirectory()) {
        if (++folders > most.files) return past()
        for (const name of (await answeredAt(from, () => readdir(from))).sort()) if (!await visit(`${path}/${name}`)) return false
      }
    } catch (error) {
      if (!NOTHING_THERE.has(codeOf(error))) {
        failed(error)
        unseen.push(path)
      }
    }
    return true
  }
  function past(): false {
    leave(`past ${most.files} files`)
    return false
  }

  for (const path of part.copied) if (!await visit(path)) return { found, unseen }
  if (!part.shared) return { found, unseen }
  for (const name of (await answeredAt(real, () => readdir(real))).sort()) {
    if (stays(name) || part.copied.includes(name)) continue
    const from = join(real, name)
    try {
      const there = await answered(from, () => stat(from))
      if (there.isDirectory() && part.shared.folder(name)) {
        // Linked by its name in System default, so the link follows where that leads; but never to a login.
        const target = await answered(from, () => realpath(from))
        if (target !== from && leadsToLogin(target)) continue
        if (found.length === most.files) {
          past()
          break
        }
        found.push({ path: name, from, size: 0, time: 0, link: { target: resolve(source, name), folder: true } })
      } else if (there.isFile() && part.shared.file(name)) {
        if (!await visit(name)) break
      }
    } catch (error) {
      if (!NOTHING_THERE.has(codeOf(error))) {
        failed(error)
        unseen.push(name)
      }
    }
  }
  return { found, unseen }
}

function parseRecord(text: string): SetupRecord {
  const { files, merged } = jsonObject(text) as unknown as { files: Record<string, FileRecord>; merged: Record<string, Omit<KeysRecord, 'hashes'> & { hashes: Record<string, string> }> }
  return {
    files: new Map(Object.entries(files)),
    merged: new Map(Object.entries(merged).map(([name, { hashes, ...look }]) => [name, { ...look, hashes: new Map(Object.entries(hashes)) }])),
  }
}

async function saveRecord(file: string, { files, merged }: SetupRecord): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  await atomicWriteJsonAsync(file, {
    files: Object.fromEntries(files),
    merged: Object.fromEntries([...merged].map(([name, { hashes, ...look }]) => [name, { ...look, hashes: Object.fromEntries(hashes) }])),
  }, 'cache', { durable: true })
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

const hashOfLink = (target: string): string => sha256(`link:${target}`)

/** Undefined: nothing is there. Null: a folder, the account's own whatever it holds. */
async function hashThere(path: string): Promise<string | undefined | null> {
  const there = await thereOrNot(lstat(path))
  if (!there) return undefined
  if (there.isSymbolicLink()) return hashOfLink(await readlink(path))
  return there.isFile() ? hashOf(path) : null
}

async function realFolder(path: string): Promise<string | null> {
  return (await thereOrNot(stat(path)))?.isDirectory() ? realpath(path) : null
}

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? ''

function thereOrNot(asked: Promise<Stats>): Promise<Stats | undefined> {
  return asked.catch((error) => {
    if (NOTHING_THERE.has(codeOf(error))) return undefined
    throw error
  })
}

const sameLook = (was: Looked | undefined, now: { size: number; time: number }): boolean =>
  was !== undefined && !was.begun && was.size === now.size && was.time === now.time
