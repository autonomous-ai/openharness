/**
 * The owner's side of the Windows guest setup task (docs/superpowers/specs/2026-11-05-windows-guests-design.md). One
 * request file with an unguessable id, the SYSTEM task started without elevation, one answer file, and the request
 * deleted. Requests are serialized, across processes too (a lock file): the task's `MultipleInstances=IgnoreNew` would
 * otherwise leave the second request unanswered while the first is still running, and the task takes a request only when
 * it is the only one. So whoever holds the lock knows that nobody waits for a request that lies there: a process that
 * ended while it waited left it, and it is removed, never carried out.
 *
 * Nothing here trusts an answer by itself: the same [parseGuestSetupRequest] the task uses checks the request, and
 * [parseGuestSetupAnswer] checks the id, the guest's SID-derived name and the exact profile Windows was asked for.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { canonicalGuestEmail, guestAnswerFile, guestRequestFile, newGuestRequestId, parseGuestSetupAnswer, parseGuestSetupRequest, type GuestSetupRequest } from './guestRequests.js'
import { WINDOWS_GUEST_ANSWERS, WINDOWS_GUEST_REQUESTS } from './guestTree.js'
import type { GuestSharedFolder } from './guestShare.js'
import { systemProgram } from './powershell.js'
import { FileLockBusy, withFileLock } from '../fileLock.js'
import { lockOwnerReused } from '../lockOwnerReused.js'
import { removeQuietly } from '../removePath.js'

export const WINDOWS_GUEST_TASK_PATH = '\\Harness\\'
export const WINDOWS_GUEST_TASK_NAME = 'Harness Guests Setup'
export const WINDOWS_GUEST_TASK = `${WINDOWS_GUEST_TASK_PATH}${WINDOWS_GUEST_TASK_NAME}`

/** In the requests' own folder, which a guest cannot write. */
const LOCK_FILE = `${WINDOWS_GUEST_REQUESTS}\\setup.lock`
/** A request by its own name (`guestRequestFile`), or one a process ended while writing: nothing else is removed. */
const REQUEST_NAME = /^[0-9a-f]{32}\.json(\.tmp)?$/
/** What the task counts as a request. */
const COUNTED_NAME = /\.json$/i
/** How often a request that cannot be removed is tried: another program (a scanner) holds a file for a moment. */
const CLEAR_TRIES = 10
/** Windows ignores a start while the task still carries out what an ended process asked: started again this often. */
const START_AGAIN_MS = 10_000
/** The longest a request waits for its answer. */
const LONGEST_WAIT_MS = 10 * 60_000
/** A lock's line is dated when its process began to wait for its turn; then it waits for its answer. One older than both
 *  is nobody's, whatever has its process number now: a plain account cannot read when a service started. */
const LOCK_OVER_MS = 2 * LONGEST_WAIT_MS + 60_000
/** Ahead of the clock counts the same: it was set back. */
const lockIsOver = ({ since }: { since: number }): boolean => Math.abs(Date.now() - since) > LOCK_OVER_MS

export interface WindowsGuestAccount { user: string; home: string; workspace: string }

export interface GuestSetupFs {
  mkdir(path: string): void
  write(path: string, text: string): void
  rename(from: string, to: string): void
  read(path: string): string
  exists(path: string): boolean
  /** The names of the files in a folder. */
  list(path: string): string[]
  unlink(path: string): void
}

export interface GuestSetupClientOptions {
  ownerHome: string
  fs?: GuestSetupFs
  /** Starts `\Harness\Harness Guests Setup` as the owner; no elevation (its task SD grants the owner). */
  startTask?: () => Promise<void>
  /** Held from before a request is written until it is taken back. */
  lock?: string
  timeoutMs?: number
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  fixedDrives?: ReadonlySet<string>
  isReparse?: (path: string) => boolean
}

export type GuestSetupErrorCode = 'REQUEST_FAILED' | 'TASK_FAILED' | 'TIMEOUT' | 'INVALID_ANSWER'

export class GuestSetupError extends Error {
  constructor(readonly code: GuestSetupErrorCode, message: string) {
    super(message)
    this.name = 'GuestSetupError'
  }
}

const realFs: GuestSetupFs = {
  mkdir: (path) => { mkdirSync(path, { recursive: true }) },
  write: (path, text) => { writeFileSync(path, text, { encoding: 'utf8', flag: 'wx' }) },
  rename: (from, to) => { renameSync(from, to) },
  read: (path) => readFileSync(path, 'utf8'),
  exists: (path) => existsSync(path),
  list: (path) => readdirSync(path, { withFileTypes: true }).filter((entry) => !entry.isDirectory()).map((entry) => entry.name),
  unlink: removeQuietly,
}

/** Starts the task through `schtasks.exe`; the caller's task security descriptor allows it unelevated. */
export function startGuestSetupTask(): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(systemProgram('schtasks.exe'), ['/run', '/tn', WINDOWS_GUEST_TASK], { stdio: 'ignore', windowsHide: true })
    child.on('error', (error) => reject(new GuestSetupError('TASK_FAILED', `Could not start the guest setup task: ${error.message}`)))
    child.on('close', (code) => code === 0
      ? resolve()
      : reject(new GuestSetupError('TASK_FAILED', `The guest setup task could not be started (schtasks exit ${code}).`)))
  })
}

export interface GuestSetupClient {
  ensureGuest(email: string): Promise<WindowsGuestAccount>
  /** The owner's whole folder set for this guest; an empty list removes every shared folder. */
  setFolders(user: string, folders: readonly GuestSharedFolder[]): Promise<void>
  removeGuest(user: string): Promise<void>
}

export function createGuestSetupClient(options: GuestSetupClientOptions): GuestSetupClient {
  const fs = options.fs ?? realFs
  const startTask = options.startTask ?? startGuestSetupTask
  const lock = options.lock ?? LOCK_FILE
  const timeoutMs = options.timeoutMs ?? 180_000
  const pollMs = options.pollMs ?? 500
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = options.now ?? Date.now
  const parseOptions = {
    ownerHome: options.ownerHome,
    ...(options.fixedDrives ? { fixedDrives: options.fixedDrives } : {}),
    ...(options.isReparse ? { isReparse: options.isReparse } : {}),
  }
  const emails = new Map<string, Promise<WindowsGuestAccount>>()
  // One request at a time in this process; the lock is for the others.
  let queue: Promise<unknown> = Promise.resolve()

  /** Removes the requests nobody waits for. With one left the task would refuse the next, so that one is not written. */
  const clearLeft = async (): Promise<void> => {
    if (fs.list(WINDOWS_GUEST_REQUESTS).some((name) => COUNTED_NAME.test(name) && !REQUEST_NAME.test(name))) {
      throw new GuestSetupError('REQUEST_FAILED', `A file in ${WINDOWS_GUEST_REQUESTS} is not a guest setup request. Move it away and try again.`)
    }
    const left = () => fs.list(WINDOWS_GUEST_REQUESTS).filter((name) => REQUEST_NAME.test(name))
    const found = left().length
    if (!found) return
    for (let tries = 1; ; tries++) {
      for (const name of left()) fs.unlink(`${WINDOWS_GUEST_REQUESTS}\\${name}`)
      const still = left().length
      if (!still) break
      if (tries === CLEAR_TRIES) throw new GuestSetupError('REQUEST_FAILED', `Could not remove ${still} earlier guest setup request${still === 1 ? '' : 's'} from ${WINDOWS_GUEST_REQUESTS}.`)
      await sleep(pollMs)
    }
    console.log(`[guest-setup] removed ${found} left request${found === 1 ? '' : 's'}`)
  }

  const exchange = async (request: GuestSetupRequest, timeout: number): Promise<ReturnType<typeof parseGuestSetupAnswer>> => {
    const requestFile = guestRequestFile(request.id)
    const answerFile = guestAnswerFile(request.id)
    const temporary = `${requestFile}.tmp`
    await clearLeft()
    try {
      try {
        fs.write(temporary, `${JSON.stringify(request)}\n`)
        fs.rename(temporary, requestFile)
      } catch (error) {
        fs.unlink(temporary)
        throw new GuestSetupError('REQUEST_FAILED', `Could not write the guest setup request: ${error instanceof Error ? error.message : String(error)}`)
      }
      try {
        await startTask()
      } catch (error) {
        throw error instanceof GuestSetupError ? error
          : new GuestSetupError('TASK_FAILED', error instanceof Error ? error.message : 'The guest setup task failed to start.')
      }
      const deadline = now() + timeout
      let startAgain = now() + START_AGAIN_MS
      while (now() < deadline) {
        if (fs.exists(answerFile)) {
          let source: string
          try {
            source = fs.read(answerFile)
          } catch (error) {
            throw new GuestSetupError('INVALID_ANSWER', `Could not read the guest setup answer: ${error instanceof Error ? error.message : String(error)}`)
          } finally {
            fs.unlink(answerFile)
          }
          try {
            return parseGuestSetupAnswer(source, request)
          } catch (error) {
            throw new GuestSetupError('INVALID_ANSWER', error instanceof Error ? error.message : 'The guest setup answer is not usable.')
          }
        }
        if (now() >= startAgain) {
          // It started once, so one that does not start now says nothing new: the time limit does.
          await startTask().catch(() => {})
          startAgain = now() + START_AGAIN_MS
        }
        await sleep(pollMs)
      }
      throw new GuestSetupError('TIMEOUT', 'The guest setup task did not answer in time. Check the task and try again.')
    } finally {
      fs.unlink(requestFile)
    }
  }

  const send = (request: GuestSetupRequest, timeout: number): Promise<ReturnType<typeof parseGuestSetupAnswer>> => {
    const run = async () => {
      fs.mkdir(WINDOWS_GUEST_REQUESTS)
      fs.mkdir(WINDOWS_GUEST_ANSWERS)
      try {
        return await withFileLock(lock, () => exchange(request, timeout), {
          waitMs: timeout, stepMs: pollMs, reused: async (owner) => lockIsOver(owner) || await lockOwnerReused(owner),
        })
      } catch (error) {
        if (error instanceof FileLockBusy) throw new GuestSetupError('TIMEOUT', 'Another guest setup is still running. Try again when it is done.')
        throw error
      }
    }
    const next = queue.then(run, run)
    queue = next.catch(() => {})
    return next
  }

  const expectOk = (answer: ReturnType<typeof parseGuestSetupAnswer>): void => {
    if (!answer.ok) throw new GuestSetupError('REQUEST_FAILED', answer.detail)
  }

  return {
    ensureGuest(email) {
      const address = canonicalGuestEmail(email)
      const known = emails.get(address)
      if (known) return known
      const pending = (async () => {
        const request = parseGuestSetupRequest(JSON.stringify({ id: newGuestRequestId(), op: 'ensure', email: address }), parseOptions)
        // A first profile may take the one-shot task minutes (lib/windows/guestScript.ts Run-As): wait as a share does.
        const answer = await send(request, Math.max(timeoutMs, LONGEST_WAIT_MS))
        expectOk(answer)
        if (!answer.ok) throw new GuestSetupError('REQUEST_FAILED', answer.detail)
        return { user: answer.user, home: answer.home, workspace: answer.workspace }
      })()
      emails.set(address, pending)
      pending.catch(() => { if (emails.get(address) === pending) emails.delete(address) })
      return pending
    },
    async setFolders(user, folders) {
      const request = parseGuestSetupRequest(JSON.stringify({
        id: newGuestRequestId(), op: 'share', user,
        folders: folders.map((folder) => ({ path: folder.path, write: folder.write })),
      }), parseOptions)
      expectOk(await send(request, Math.max(timeoutMs, LONGEST_WAIT_MS)))
    },
    async removeGuest(user) {
      const request = parseGuestSetupRequest(JSON.stringify({ id: newGuestRequestId(), op: 'remove', user }), parseOptions)
      expectOk(await send(request, timeoutMs))
    },
  }
}
