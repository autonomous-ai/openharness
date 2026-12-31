import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { guestUserFor } from '../guestAccounts.js'
import {
  GuestSetupError, WINDOWS_GUEST_TASK, createGuestSetupClient, type GuestSetupFs,
} from './guestSetupClient.js'
import { guestAnswerFile, guestRequestFile } from './guestRequests.js'
import { WINDOWS_GUEST_REQUESTS } from './guestTree.js'

const OWNER = 'C:\\Users\\owner'
const EMAIL = 'member@example.com'
const USER = guestUserFor(EMAIL)

class MemFs implements GuestSetupFs {
  files = new Map<string, string>()
  dirs = new Set<string>()
  renames: Array<[string, string]> = []
  mkdir(path: string) { this.dirs.add(path) }
  write(path: string, text: string) {
    if (this.files.has(path)) throw new Error(`already there: ${path}`)
    this.files.set(path, text)
  }
  rename(from: string, to: string) {
    const text = this.files.get(from)
    if (text === undefined) throw new Error(`no file: ${from}`)
    this.files.delete(from)
    this.files.set(to, text)
    this.renames.push([from, to])
  }
  read(path: string) {
    const text = this.files.get(path)
    if (text === undefined) throw new Error(`no file: ${path}`)
    return text
  }
  exists(path: string) { return this.files.has(path) }
  list(path: string) { return [...this.files.keys()].filter((file) => file.startsWith(`${path}\\`)).map((file) => file.slice(path.length + 1)) }
  unlink(path: string) { this.files.delete(path) }
}

const answer = (request: Record<string, unknown>, over: Record<string, unknown> = {}) => {
  const user = typeof request.user === 'string' ? request.user : guestUserFor(String(request.email))
  return JSON.stringify({ id: request.id, ok: true, user, home: `C:\\Users\\${user}`, workspace: `C:\\Users\\${user}\\work`, ...over })
}

const waiting = (fs: MemFs): string[] => fs.list(WINDOWS_GUEST_REQUESTS).filter((name) => name.endsWith('.json'))

/** A setup task stand-in: as the SYSTEM script, it answers the request it finds when it is the only one, and else ends. */
function setup(fs: MemFs, respond: (request: Record<string, unknown>) => string | null = (r) => answer(r)) {
  let runs = 0
  const carriedOut: unknown[] = []
  const startTask = async () => {
    runs++
    const names = waiting(fs)
    if (names.length !== 1) return
    const body = JSON.parse(fs.read(`${WINDOWS_GUEST_REQUESTS}\\${names[0]}`)) as Record<string, unknown>
    carriedOut.push(body.id)
    const response = respond(body)
    if (response !== null) fs.write(guestAnswerFile(String(body.id)), response)
  }
  return { startTask, runs: () => runs, carriedOut }
}

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'guest-setup-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

const client = (fs: MemFs, startTask: () => Promise<void>, over: Record<string, unknown> = {}) => {
  let clock = 0
  return createGuestSetupClient({
    ownerHome: OWNER, fs, startTask, lock: join(dir, 'lock'), timeoutMs: 1_000, pollMs: 100,
    sleep: async (ms) => { clock += ms }, now: () => clock, ...over,
  })
}

describe('the guest setup client', () => {
  it('writes one atomic request, starts the task, reads and deletes the answer, and caches one ensure per email', async () => {
    const fs = new MemFs()
    const task = setup(fs)
    const setupClient = client(fs, task.startTask)
    const [a, b] = await Promise.all([setupClient.ensureGuest(' Member@Example.COM '), setupClient.ensureGuest(EMAIL)])
    expect(a).toEqual({ user: USER, home: `C:\\Users\\${USER}`, workspace: `C:\\Users\\${USER}\\work` })
    expect(b).toEqual(a)
    expect(task.runs()).toBe(1)
    expect(fs.renames).toHaveLength(1)
    expect([...fs.files.keys()].some((path) => path.endsWith('.tmp'))).toBe(false)
    expect([...fs.files.keys()].some((path) => path.includes('\\requests\\') || path.includes('\\answers\\'))).toBe(false)
  })

  it('sends the owner\'s whole folder set, read and edit, in one request', async () => {
    const fs = new MemFs()
    let seen: unknown
    const task = setup(fs, (request) => { seen = request.folders; return answer(request) })
    await client(fs, task.startTask).setFolders(USER, [{ path: 'C:\\Users\\owner\\work', write: true }, { path: 'D:\\docs', write: false }])
    expect(seen).toEqual([{ path: 'C:\\Users\\owner\\work', write: true }, { path: 'D:\\docs', write: false }])
  })

  it('starts again after a failed ensure: a failure is not cached', async () => {
    const fs = new MemFs()
    let first = true
    const task = setup(fs, (request) => {
      if (!first) return answer(request)
      first = false
      return JSON.stringify({ id: request.id, ok: false, detail: 'Windows would not make the profile.' })
    })
    const setupClient = client(fs, task.startTask)
    await expect(setupClient.ensureGuest(EMAIL)).rejects.toMatchObject({ code: 'REQUEST_FAILED', message: 'Windows would not make the profile.' })
    await expect(setupClient.ensureGuest(EMAIL)).resolves.toMatchObject({ user: USER })
    expect(task.runs()).toBe(2)
  })

  it('refuses an answer for another request, removes the request, and says so', async () => {
    const fs = new MemFs()
    const task = setup(fs, (request) => JSON.stringify({ id: 'b'.repeat(32), ok: false, detail: 'x' }))
    await expect(client(fs, task.startTask).ensureGuest(EMAIL)).rejects.toMatchObject({ code: 'INVALID_ANSWER' })
    expect([...fs.files.keys()].some((path) => path.includes('\\requests\\'))).toBe(false)
  })

  it('removes the request when the task cannot start or does not answer in time', async () => {
    const fs = new MemFs()
    const noTask = async () => { throw new GuestSetupError('TASK_FAILED', 'no task') }
    await expect(client(fs, noTask).ensureGuest(EMAIL)).rejects.toMatchObject({ code: 'TASK_FAILED' })
    expect([...fs.files.keys()].some((path) => path.includes('\\requests\\'))).toBe(false)

    const silent = async () => {}
    await expect(client(fs, silent).ensureGuest(EMAIL)).rejects.toMatchObject({ code: 'TIMEOUT' })
    expect([...fs.files.keys()].some((path) => path.includes('\\requests\\'))).toBe(false)
  })

  it('removes a guest and reports the task\'s refusal', async () => {
    const fs = new MemFs()
    const task = setup(fs, (request) => {
      if (request.op === 'remove') return JSON.stringify({ id: request.id, ok: false, detail: 'Windows still holds the profile.' })
      return answer(request)
    })
    await expect(client(fs, task.startTask).removeGuest(USER)).rejects.toMatchObject({ code: 'REQUEST_FAILED', message: 'Windows still holds the profile.' })
  })

  /** What an earlier daemon left: [count] requests nobody waits for any more. */
  const leave = (fs: MemFs, count: number): string[] => Array.from({ length: count }, (_, i) => {
    const id = i.toString(16).padStart(32, '0')
    fs.write(guestRequestFile(id), JSON.stringify({ id, op: 'share', user: USER, folders: [{ path: 'C:\\Users\\owner\\old', write: true }] }))
    return id
  })

  it.each([1, 109])('is answered with %i requests left by an earlier daemon, and none of those is carried out', async (count) => {
    const fs = new MemFs()
    const left = leave(fs, count)
    fs.write(`${guestRequestFile('f'.repeat(32))}.tmp`, '{"id":')
    const task = setup(fs)
    await expect(client(fs, task.startTask).ensureGuest(EMAIL)).resolves.toMatchObject({ user: USER })
    expect(task.carriedOut).toHaveLength(1)
    expect(left).not.toContain(task.carriedOut[0])
    expect(fs.list(WINDOWS_GUEST_REQUESTS)).toEqual([])
  })

  it('asks nothing while an earlier request cannot be removed, and says so', async () => {
    const fs = new MemFs()
    const [left] = leave(fs, 1)
    const unlink = fs.unlink.bind(fs)
    fs.unlink = (path) => { if (path !== guestRequestFile(left)) unlink(path) }
    const task = setup(fs)
    await expect(client(fs, task.startTask).ensureGuest(EMAIL)).rejects.toMatchObject({ code: 'REQUEST_FAILED', message: expect.stringContaining('earlier') })
    expect(task.runs()).toBe(0)
    expect(fs.list(WINDOWS_GUEST_REQUESTS)).toEqual([`${left}.json`])
  })

  it('removes only requests, by their own names: another .json there is left, nothing is asked, and it says so', async () => {
    const fs = new MemFs()
    leave(fs, 2)
    const others = ['package.json', 'A'.repeat(32) + '.json', '1'.repeat(33) + '.json', 'notes.json.tmp', 'readme.txt']
    for (const name of others) fs.write(`${WINDOWS_GUEST_REQUESTS}\\${name}`, 'theirs')
    const task = setup(fs)
    await expect(client(fs, task.startTask).ensureGuest(EMAIL)).rejects.toMatchObject({ code: 'REQUEST_FAILED', message: expect.stringContaining('not a guest setup request') })
    expect(task.runs()).toBe(0)
    expect(fs.list(WINDOWS_GUEST_REQUESTS).filter((name) => others.includes(name))).toEqual(others)
  })

  it('removes an earlier request that is held for a moment', async () => {
    const fs = new MemFs()
    const [left] = leave(fs, 1)
    const unlink = fs.unlink.bind(fs)
    let held = 2
    fs.unlink = (path) => { if (path !== guestRequestFile(left) || held-- <= 0) unlink(path) }
    await expect(client(fs, setup(fs).startTask).ensureGuest(EMAIL)).resolves.toMatchObject({ user: USER })
  })

  it('two daemons at once: one waits for the other, and both are answered', async () => {
    const fs = new MemFs()
    let most = 0
    const task = setup(fs, (request) => { most = Math.max(most, waiting(fs).length); return answer(request) })
    const other = guestUserFor('other@example.com')
    const [a, b] = await Promise.all([
      client(fs, task.startTask).ensureGuest(EMAIL),
      client(fs, task.startTask).ensureGuest('other@example.com'),
    ])
    expect([a.user, b.user]).toEqual([USER, other])
    expect(most).toBe(1)
    expect(task.carriedOut).toHaveLength(2)
  })

  it('says another setup runs when its turn does not come in time, and leaves that one alone', async () => {
    const fs = new MemFs()
    const [theirs] = leave(fs, 1)
    writeFileSync(join(dir, 'lock'), JSON.stringify({ pid: process.pid, since: Date.now(), token: 'theirs' }))
    const task = setup(fs)
    await expect(client(fs, task.startTask, { timeoutMs: 50, pollMs: 5 }).removeGuest(USER)).rejects.toMatchObject({ code: 'TIMEOUT', message: expect.stringContaining('Another') })
    expect(task.runs()).toBe(0)
    expect(waiting(fs)).toEqual([`${theirs}.json`])
  })

  it.each([['long ago', -22 * 60_000], ['ahead of a clock set back', 22 * 60_000]])('a lock from %s is nobody\'s, whoever has its number now', async (_when, off) => {
    const fs = new MemFs()
    // A live process, and nothing says when it started: what a plain account sees of a service.
    writeFileSync(join(dir, 'lock'), JSON.stringify({ pid: process.pid, since: Date.now() + off, token: 'theirs' }))
    await expect(client(fs, setup(fs).startTask, { timeoutMs: 50, pollMs: 5 }).removeGuest(USER)).resolves.toBeUndefined()
  })

  it('is answered when the task still carries out what an ended daemon asked: Windows ignores a start meanwhile', async () => {
    const fs = new MemFs()
    const task = setup(fs)
    let ignored = 2
    const startTask = async () => { if (ignored-- <= 0) await task.startTask() }
    await expect(client(fs, startTask, { timeoutMs: 60_000 }).ensureGuest(EMAIL)).resolves.toMatchObject({ user: USER })
    expect(task.carriedOut).toHaveLength(1)
  })

  it('takes its request back however it ends', async () => {
    const fs = new MemFs()
    const task = setup(fs)
    fs.exists = () => { throw new Error('the folder is gone') }
    await expect(client(fs, task.startTask).ensureGuest(EMAIL)).rejects.toThrow('the folder is gone')
    expect(waiting(fs)).toEqual([])
  })

  it('names the task the setup makes, at the Harness task folder', () => {
    expect(WINDOWS_GUEST_TASK).toBe('\\Harness\\Harness Guests Setup')
    expect(guestRequestFile('a'.repeat(32))).toContain('C:\\ProgramData\\HarnessGuests\\requests\\')
    expect(guestAnswerFile('a'.repeat(32))).toContain('C:\\ProgramData\\HarnessGuests\\answers\\')
  })
})
