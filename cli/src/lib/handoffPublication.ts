/** Recoverable publication of a bounded preparation. Receipts never authorize guessed completion. */
import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, fsync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, renameSync, statSync,
  unlinkSync, writeFileSync, type BigIntStats, type Stats } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { setImmediate as yieldLoop } from 'node:timers/promises'
import { promisify } from 'node:util'
import { NativeFiles } from '../engines/kit/nativeFiles.js'
import { nativeFileKey, verifyNativePathFacts, type NativePathFact } from '../engines/kit/nativePaths.js'
import { hostPlatform } from '../engines/kit/windowsFiles.js'
import { HandoffError, handoffBaseName, handoffExcludeText, handoffHash, handoffIntentHash,
  type HandoffOutcome, type PreparedHandoff } from './handoffAuthority.js'
import { readHandoffFile } from './handoffFiles.js'
import { directorySyncSupported, requireWindowsStateDirectory } from './secureState.js'
import { handoffRoute, handoffShape, validateHandoff } from './handoffValidation.js'

const MAX_RECEIPT_BYTES = 20 * 1024 * 1024
const publications = new Map<string, symbol>()
const held = (): never => { throw new HandoffError('HANDOFF_UNAVAILABLE') }
type Stage = { path: string; key: string }
type Receipt = { version: 1; fingerprint: string; prepared: PreparedHandoff;
  outputs: Array<Stage | null>; exclude: Stage | null; destination: NativePathFact[] | null;
  ignore: { key: string; route: NativePathFact[] } | null; committed: boolean }
const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT'
function exists(path: string): boolean {
  try { lstatSync(path); return true } catch (error) { if (missing(error)) return false; throw error }
}
/**
 * The file and directory states one publication has flushed. On macOS every fsync is F_FULLFSYNC, a full drive flush
 * (25-35 ms on an Intel Mac, several times that loaded), and a Change agent preparation made 73 of them: 2.5 s of a
 * 3.3 s preparation at load 8, under its 5 s deadline. Most flushed again a state already flushed. A flush makes durable
 * a file's bytes, or the names a directory holds, as they are when it runs, so crash safety needs one per state: a file
 * is flushed again only once its bytes changed, a directory once this publication changed its names (`changed`). A
 * publication starts with none, so whatever an interrupted one left is confirmed by its first flush, as before.
 */
class Flushes {
  private readonly done = new Set<string>()
  /** Flush [fd], unless its state is flushed already. On libuv's threadpool, so the core's loop runs while the drive
   *  flushes; libuv's fsync is F_FULLFSYNC on macOS, as fsyncSync's is. */
  async flush(fd: number, info: BigIntStats): Promise<void> {
    const state = flushedState(info)
    if (this.done.has(state)) return
    await promisify(fsync)(fd)
    this.done.add(state)
  }
  /** A name in [directory] this publication relies on is new since its flush: one it created, linked or renamed, or one it
   *  found made by another process (a folder, a peer's .gitignore or exclusion line). */
  changed(directory: string): void {
    // Followed, as the flush opened it resolved. One no longer there to name forgets every flush, as nothing else says
    // which one it was.
    try { this.done.delete(flushedState(statSync(directory, { bigint: true }))) } catch { this.done.clear() }
  }
}
/** Files here are written once and never in place, so a file's bytes are its identity, size and modification time. */
const flushedState = (info: BigIntStats): string =>
  info.isDirectory() ? `d:${nativeFileKey(info)}` : `f:${nativeFileKey(info)}:${info.size}:${info.mtimeNs}`

async function sync(flushes: Flushes, path: string, directory = false): Promise<void> {
  const files = new NativeFiles(), location = files.locate(path)!
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW | (directory ? constants.O_DIRECTORY : 0))
  try {
    const info = fstatSync(fd, { bigint: true })
    if (nativeFileKey(info) !== nativeFileKey(location.info)
      || (directory ? !info.isDirectory() : !info.isFile())) return held()
    // A successful disk flush may outlive one inspection budget. Retain the original
    // identity and bound its fresh verification; the request's deadline is never renewed.
    const route = files.paths.snapshot()
    // Windows flushes only a handle open for writing, and this one is read-only: its fsync is EPERM there, a file's as a
    // directory's (secureState.ts `syncStateDirectory`; NTFS journals the names), which held every second handoff in a
    // project (#4919). Nor is a file reopened for writing: that changes its ctime on some machines, which the receipt's
    // and the exclusion's versions compare (windowsFiles.ts `unchangedFlushFlags`). `createFile` flushed each file a
    // publication writes through the handle that wrote it, before its link or rename. A file it finds and did not write
    // (a person's `.gitignore` or exclusion line) is not flushed there: its writer's flush is what makes it durable.
    if (directorySyncSupported()) await flushes.flush(fd, info)
    verifyNativePathFacts(route)
  } finally { closeSync(fd) }
}
async function createFile(flushes: Flushes, path: string, text: string): Promise<Stage> {
  const route = new NativeFiles(); route.locate(dirname(path))
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try {
    flushes.changed(dirname(path))
    const opened = fstatSync(fd, { bigint: true })
    const facts = route.paths.snapshot()
    if (!opened.isFile() || opened.nlink !== 1n || nativeFileKey(lstatSync(path, { bigint: true })) !== nativeFileKey(opened)) return held()
    writeFileSync(fd, text); await flushes.flush(fd, fstatSync(fd, { bigint: true })); verifyNativePathFacts(facts)
    if (nativeFileKey(lstatSync(path, { bigint: true })) !== nativeFileKey(opened)) return held()
    return { path, key: nativeFileKey(opened) }
  }
  finally { closeSync(fd) }
}
/**
 * Whether a publication may rely on the folder [path], [info] its lstat, so a folder that is itself a link is refused.
 * On POSIX it is owned by this account and writable by no one else. Windows gives Node no owner or mode bits (#4919):
 * Harness's own folders (`state`: the data folder and the receipts') are trusted there by where they are, a project's
 * (`.harness` and its handoff folder) by their type alone, as a repository may be anywhere (`D:\src\repo`); `sync`
 * then refuses a link or junction on its route.
 */
export function handoffDirectoryTrusted(path: string, info: Stats, kind: 'state' | 'project',
  platform: NodeJS.Platform = hostPlatform()): boolean {
  if (!info.isDirectory()) return false
  if (platform !== 'win32') return (info.mode & 0o022) === 0 && (typeof process.getuid !== 'function' || info.uid === process.getuid())
  if (kind === 'project') return true
  try { requireWindowsStateDirectory(path); return true } catch { return false }
}
/** A stage's name: the publication's id (a SHA-256, in hex), then a random UUID. */
const STAGE_NAME = /^\.([0-9a-f]{64})\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.stage$/
/** The most stage names of earlier handoffs one publication removes: a folder an earlier release filled empties over a
 *  few handoffs, and a publication's work stays bounded (#4959). */
const EARLIER_STAGES_REMOVED = 64
/** Removes [path] when lstat shows a regular file with another name (nlink >= 2), so no bytes go with it, wherever its
 *  route leads; returns whether it tried. Never throws: a name gone already (ENOENT) is done, and one Windows refuses
 *  while another process holds it (EBUSY, EPERM, EACCES), as any other failure, is left for the next sweep. */
function removeExtraName(path: string): boolean {
  let info: Stats
  try { info = lstatSync(path) } catch { return false }
  if (!info.isFile() || info.nlink < 2) return false
  try { unlinkSync(path) } catch { /* left for the next sweep */ }
  return true
}
/**
 * Once a handoff is durable, removes from the project's handoff folder [folder] the stages of this publication's [id]
 * and at most EARLIER_STAGES_REMOVED of earlier handoffs'. Each stage was linked to a public file and is never read
 * after; every handoff left its own, so the folder grew without bound, and Windows' icacls walks all of it on each
 * handoff (#4959). A stage with one name stays: it may be an uncommitted receipt's, which a retry links. No flush: a
 * lost unlink leaves a name with another, which the next sweep removes.
 */
function removeStages(folder: string, id: string): void {
  let names: string[]
  try { names = readdirSync(folder) } catch { return }
  let earlier = 0
  for (const name of names) {
    const stage = STAGE_NAME.exec(name)
    if (!stage) continue
    const own = stage[1] === id
    if (!own && earlier >= EARLIER_STAGES_REMOVED) continue
    if (removeExtraName(join(folder, name)) && !own) earlier++
  }
}
async function directory(flushes: Flushes, path: string, kind: 'state' | 'project'): Promise<void> {
  try { mkdirSync(path, { mode: 0o700 }) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  // Made here or by another process since this publication flushed the parent: its name is confirmed either way.
  flushes.changed(dirname(path))
  if (!handoffDirectoryTrusted(path, lstatSync(path), kind)) held()
  // Repeat on recovery: an earlier mkdir may have succeeded while its parent fsync failed.
  await sync(flushes, path, true); await sync(flushes, dirname(path), true)
}

/** A durable reservation stores the complete redacted preparation before any project write.
 * Stages are recorded only after their exact bytes are durable. An incomplete unrecorded stage is
 * left untouched, and retry creates a fresh one. No existing public file is adopted without proof. */
export async function publishHandoff(directoryPath: string, candidate: PreparedHandoff,
  verify: (prepared: PreparedHandoff, reserved: boolean) => void,
  checkRequest: () => void,
  /** Windows: makes the project's handoff folder owner-only before anything is written in it (lib/windows/privateFolder.ts). */
  privateFolder?: (path: string) => Promise<void>,
): Promise<HandoffOutcome> {
  const token = Symbol(), locks: string[] = [], flushes = new Flushes()
  try {
    verify(candidate, false)
    const id = handoffHash(JSON.stringify([candidate.request.agentId, candidate.request.changeId]))
    const keys = [`project:${candidate.project.fileKey}`, `receipt:${directoryPath}/${id}`]
    if (candidate.git.exclude) {
      const parent = new NativeFiles().locate(dirname(candidate.git.exclude))!
      keys.push(`exclude:${nativeFileKey(parent.info)}:${basename(candidate.git.exclude)}`)
    }
    if (keys.some(key => publications.has(key))) throw new HandoffError('BUSY')
    for (const key of keys) { publications.set(key, token); locks.push(key) }
    const fingerprint = handoffIntentHash(candidate)
    await directory(flushes, dirname(directoryPath), 'state'); await directory(flushes, directoryPath, 'state')
    const receiptFolders = new NativeFiles(); directoryPath = receiptFolders.locate(directoryPath)!.path
    const receiptRoute = receiptFolders.paths.snapshot()
    const receiptPath = join(directoryPath, `${id}.json`)
    let previous = readHandoffFile(receiptPath, MAX_RECEIPT_BYTES, 'state')
    let receipt: Receipt
    if (previous.text !== null) {
      receipt = JSON.parse(previous.text) as Receipt
      if (!handoffShape(receipt, ['version', 'fingerprint', 'prepared', 'outputs', 'exclude', 'destination', 'ignore', 'committed'])) return held()
      validateHandoff(receipt.prepared)
      if (receipt.version !== 1 || typeof receipt.committed !== 'boolean'
        || !Array.isArray(receipt.outputs) || receipt.outputs.length !== 2
        || receipt.fingerprint !== handoffIntentHash(receipt.prepared)
        || !(receipt.destination === null || handoffRoute(receipt.destination))
        || !(receipt.ignore === null || handoffShape(receipt.ignore, ['key', 'route'])
          && typeof receipt.ignore.key === 'string' && receipt.ignore.key.length <= 128 && handoffRoute(receipt.ignore.route))) return held()
      if (receipt.fingerprint !== fingerprint) throw new HandoffError('CHANGE_CONFLICT')
    } else receipt = { version: 1, fingerprint, prepared: candidate, outputs: [null, null],
      exclude: null, destination: null, ignore: null, committed: false }
    const prepared = receipt.prepared
    // A durable private reservation owns the immutable, verified snapshot, even if publication
    // was interrupted before commit. Current native identity remains mandatory on every retry.
    verify(prepared, previous.text !== null)
    const cwd = prepared.project.path, folder = join(cwd, '.harness', 'handoff')
    const base = handoffBaseName(prepared.request.agentId, prepared.request.changeId)
    const outputs = prepared.documents ? [
      { path: join(folder, `${base}.transcript.md`), text: prepared.documents.transcript },
      { path: join(folder, `${base}.md`), text: prepared.documents.markdown },
    ] : []
    const checkStage = (stage: Stage | null, parent: string): void => {
      if (stage !== null && (!handoffShape(stage, ['path', 'key']) || typeof stage.key !== 'string' || stage.key.length > 128
        || typeof stage.path !== 'string' || dirname(stage.path) !== parent
        || !stage.path.startsWith(join(parent, `.${id}.`)) || !stage.path.endsWith('.stage'))) return held()
    }
    receipt.outputs.forEach(stage => checkStage(stage, folder))
    checkStage(receipt.exclude, prepared.exclude ? dirname(prepared.exclude.path) : '')
    if (!prepared.documents && (receipt.outputs.some(Boolean) || receipt.exclude || receipt.destination || receipt.ignore)) return held()
    const receiptFence = (): void => {
      verifyNativePathFacts(receiptRoute)
      const current = readHandoffFile(receiptPath, MAX_RECEIPT_BYTES, 'state')
      if (current.key !== previous.key || current.version !== previous.version || current.text !== previous.text) return held()
    }
    const save = async (): Promise<void> => {
      receiptFence()
      const text = JSON.stringify(receipt)
      if (Buffer.byteLength(text) > MAX_RECEIPT_BYTES) return held()
      const temporary = await createFile(flushes, `${receiptPath}.${randomUUID()}.tmp`, text)
      receiptFence()
      checkRequest()
      if (previous.text === null) {
        // A link refuses a receipt another publication made, where a rename would replace it; then the temporary name goes,
        // before the receipt is read back, as removing a name changes the ctime its version holds (#4959).
        linkSync(temporary.path, receiptPath); removeExtraName(temporary.path)
      } else renameSync(temporary.path, receiptPath)
      flushes.changed(directoryPath); await sync(flushes, directoryPath, true)
      previous = readHandoffFile(receiptPath, MAX_RECEIPT_BYTES, 'state')
      if (previous.key !== temporary.key || previous.text !== text) return held()
    }
    const exclusionBaseline = (): void => {
      if (!prepared.exclude) return
      const exclusion = prepared.exclude, current = readHandoffFile(exclusion.path, 129 * 1024)
      verifyNativePathFacts(exclusion.route.filter(fact => fact.path !== exclusion.path))
      const completed = receipt.exclude && current.key === receipt.exclude.key && current.text === exclusion.after
      if (!completed && (current.text !== exclusion.before || current.version !== exclusion.version)) return held()
    }
    // Before any output is staged, a fresh preparation can preserve the current exclusion as its
    // new effect baseline. A peer may have completed the shared line after our stage was reserved
    // or renamed. Retire only the old receipt pointer; never delete or adopt an old private stage.
    if (previous.text !== null && !receipt.committed && receipt.outputs.every(stage => stage === null)) {
      let baseline = candidate.exclude
      if (prepared.documents && prepared.git.exclude && !baseline) {
        // The current conversation may be empty; its candidate has no writes. The reserved
        // nonempty snapshot still needs the freshly checked exclusion before it can finish.
        const current = readHandoffFile(prepared.git.exclude, 128 * 1024)
        baseline = { path: current.path, before: current.text, after: handoffExcludeText(current.text),
          version: current.version, route: current.route }
      }
      if (JSON.stringify(prepared.exclude) !== JSON.stringify(baseline)) {
        prepared.exclude = baseline
        receipt.exclude = null
        verify(candidate, false); verify(prepared, true); exclusionBaseline(); await save()
      }
    }
    if (previous.text === null) {
      if (outputs.some(output => exists(output.path))) return held()
      exclusionBaseline()
      verify(prepared, false)
      if (!prepared.documents) receipt.committed = true
      await save()
    }
    const fence = (): void => {
      verify(prepared, true); receiptFence()
      if (receipt.destination) verifyNativePathFacts(receipt.destination)
    }
    const checkpoint = async (): Promise<void> => { await yieldLoop(); fence() }
    await checkpoint()
    if (!prepared.documents) {
      if (!receipt.committed) return held()
      fence(); await sync(flushes, receiptPath); await sync(flushes, directoryPath, true); await sync(flushes, dirname(directoryPath), true); fence()
      checkRequest()
      return prepared.result
    }
    const ignore = join(folder, '.gitignore')
    const confirmIgnore = async (): Promise<void> => {
      if (!receipt.ignore) return held()
      verifyNativePathFacts(receipt.ignore.route)
      const currentIgnore = readHandoffFile(ignore, 64 * 1024, 'private')
      if (currentIgnore.key !== receipt.ignore.key || currentIgnore.text !== '*\n') return held()
      await sync(flushes, ignore)
    }
    const guards = async (): Promise<void> => {
      await confirmIgnore()
      if (prepared.exclude) {
        const exclusion = prepared.exclude, current = readHandoffFile(exclusion.path, 129 * 1024)
        verifyNativePathFacts(exclusion.route.filter(fact => fact.path !== exclusion.path))
        if (current.text !== exclusion.after) return held()
        if (receipt.exclude) {
          if (current.key !== receipt.exclude.key) return held()
        } else {
          verifyNativePathFacts(exclusion.route)
          if (exclusion.before !== exclusion.after || current.version !== exclusion.version) return held()
        }
        await sync(flushes, exclusion.path); await sync(flushes, dirname(exclusion.path), true)
      }
    }
    const confirmed = async (): Promise<void> => {
      for (const [index, output] of outputs.entries()) {
        const current = readHandoffFile(output.path, 8 * 1024 * 1024, 'private')
        if (!receipt.outputs[index] || current.key !== receipt.outputs[index]!.key || current.text !== output.text) return held()
        await sync(flushes, output.path); await sync(flushes, folder, true)
      }
    }
    const durable = async (): Promise<void> => {
      fence(); await confirmed(); await guards()
      await checkpoint()
      await sync(flushes, join(cwd, '.harness'), true); await sync(flushes, cwd, true)
      // A rename-visible committed receipt may still have an unconfirmed directory fsync.
      await sync(flushes, receiptPath); await sync(flushes, directoryPath, true); await sync(flushes, dirname(directoryPath), true)
      // The fence after the last flush: the source and the request can change while one is pending.
      await guards(); await confirmed(); fence()
      checkRequest()
    }
    if (receipt.committed) { await durable(); removeStages(folder, id); return prepared.result }
    fence()
    exclusionBaseline()
    await directory(flushes, join(cwd, '.harness'), 'project'); await directory(flushes, folder, 'project')
    // Every publication, so a folder an earlier release left open is closed with what is in it, then fenced again.
    if (privateFolder) { await privateFolder(folder); fence() }
    if (!receipt.destination) {
      const folders = new NativeFiles(); folders.locate(folder)
      receipt.destination = folders.paths.snapshot(); await save()
    }
    await checkpoint()
    if (!receipt.ignore) {
      if (!exists(ignore)) {
        const staged = await createFile(flushes, join(folder, `.${id}.${randomUUID()}.stage`), '*\n')
        fence(); checkRequest(); linkSync(staged.path, ignore); flushes.changed(folder)
      }
      const observed = readHandoffFile(ignore, 64 * 1024, 'private')
      if (!observed.key || observed.text !== '*\n') return held()
      receipt.ignore = { key: observed.key, route: observed.route }; await save()
    }
    verifyNativePathFacts(receipt.ignore.route)
    const observedIgnore = readHandoffFile(ignore, 64 * 1024, 'private')
    if (observedIgnore.key !== receipt.ignore.key || observedIgnore.text !== '*\n') return held()
    // Linked here, or by a peer since the folder was flushed: its name is confirmed either way.
    flushes.changed(folder); await sync(flushes, ignore); await sync(flushes, folder, true)
    await checkpoint()
    if (prepared.exclude) {
      const exclusion = prepared.exclude, parent = dirname(exclusion.path)
      const excludeFence = (): void => { fence(); verifyNativePathFacts(exclusion.route.filter(fact => fact.path !== exclusion.path)) }
      excludeFence()
      const current = readHandoffFile(exclusion.path, 129 * 1024)
      if (receipt.exclude && current.key === receipt.exclude.key && current.text === exclusion.after) {
        // This transaction, or a peer, completed the rename before a later write/fsync/reply failed.
        flushes.changed(parent); await sync(flushes, exclusion.path); await sync(flushes, parent, true)
      } else {
        verifyNativePathFacts(exclusion.route)
        if (current.text !== exclusion.before || current.version !== exclusion.version) return held()
        if (exclusion.before !== exclusion.after) {
          if (!receipt.exclude) {
            receipt.exclude = await createFile(flushes, join(parent, `.${id}.${randomUUID()}.stage`), exclusion.after)
            await sync(flushes, parent, true); await save()
          }
          // The ignore's flush first: the stage, the route and the exclusion the rename relies on are read after it, with
          // no await before the rename.
          await confirmIgnore()
          const staged = readHandoffFile(receipt.exclude.path, 129 * 1024, 'private')
          if (staged.key !== receipt.exclude.key || staged.text !== exclusion.after) return held()
          excludeFence(); verifyNativePathFacts(exclusion.route)
          const latest = readHandoffFile(exclusion.path, 129 * 1024)
          if (latest.version !== current.version || latest.text !== current.text) return held()
          checkRequest(); renameSync(receipt.exclude.path, exclusion.path); flushes.changed(parent); await sync(flushes, parent, true)
        }
      }
    }
    for (const [index, output] of outputs.entries()) {
      await checkpoint()
      await guards()
      if (exists(output.path)) {
        const current = readHandoffFile(output.path, 8 * 1024 * 1024, 'private')
        if (!receipt.outputs[index] || current.key !== receipt.outputs[index]!.key || current.text !== output.text) return held()
      } else {
        if (!receipt.outputs[index]) {
          receipt.outputs[index] = await createFile(flushes, join(folder, `.${id}.${randomUUID()}.stage`), output.text)
          await sync(flushes, folder, true); await save()
        }
        // The guards' flushes first, so no await comes between the stage's check, the fence and the link.
        await guards()
        const stage = receipt.outputs[index]!, current = readHandoffFile(stage.path, 8 * 1024 * 1024, 'private')
        if (current.key !== stage.key || current.text !== output.text) return held()
        fence(); checkRequest(); linkSync(stage.path, output.path); flushes.changed(folder); await sync(flushes, folder, true)
      }
    }
    await checkpoint()
    await confirmed(); await guards(); fence(); receipt.committed = true; await save(); await durable()
    removeStages(folder, id)
    return prepared.result
  } catch (error) {
    if (error instanceof HandoffError) throw error
    if ((error as { code?: string })?.code === 'IDENTITY_UNAVAILABLE') throw new HandoffError('IDENTITY_UNAVAILABLE')
    return held()
  } finally {
    for (const key of locks) if (publications.get(key) === token) publications.delete(key)
  }
}
