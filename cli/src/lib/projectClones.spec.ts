import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RepositoryAccessError } from './gitProjectFolder.js'
import { PRODUCT_USAGE_CLONE_METRICS } from './productUsageContract.js'
import { ProjectFolderError } from './projectFolder.js'
import { CANCEL_CLOSE_MS, createProjectClones, type CloneJob, type CloneProgressUpdate } from './projectClones.js'

const job = (name: string, owner = 'o'): CloneJob =>
  ({ destination: `/p/${name}`, repository: `${owner}/${name}`, url: `https://github.com/${owner}/${name}.git` })

interface FakeRun {
  job: CloneJob
  progress: (update: CloneProgressUpdate) => void
  finish: (via?: 'https' | 'ssh' | 'alias', alias?: string) => void
  fail: (error: Error) => void
  stop: ReturnType<typeof vi.fn>
  gitRunning: boolean
}

/** A registry over a fake runner: each run is held until the test finishes or fails it; stop() fails it, as a kill does, or
 *  with [stopFails] ends nothing: its git runs on until the test says otherwise. */
function setup(options: { ready?: Promise<void>; stopFinishes?: boolean; stopFails?: boolean } = {}) {
  const runs: FakeRun[] = []
  const counts: string[] = []
  const logs: string[] = []
  const run = vi.fn((cloneJob: CloneJob, progress: (update: CloneProgressUpdate) => void) => {
    let resolve!: (value: { cwd: string; via: 'https' | 'ssh' | 'alias'; alias?: string }) => void, reject!: (error: Error) => void
    const done = new Promise<{ cwd: string; via: 'https' | 'ssh' | 'alias'; alias?: string }>((ok, no) => { resolve = ok; reject = no })
    const fake: FakeRun = {
      job: cloneJob, progress,
      finish: (via = 'https', alias) => resolve({ cwd: cloneJob.destination, via, ...(alias ? { alias } : {}) }),
      fail: reject,
      // Git killed: the run ends with its kill, or, when the move had already begun, with the folder in place.
      stop: vi.fn(async () => { if (options.stopFails) return; if (options.stopFinishes) fake.finish(); else reject(new ProjectFolderError('CLONE_FAILED', 'killed')) }),
      gitRunning: options.stopFails === true,
    }
    runs.push(fake)
    return { done, stop: fake.stop as unknown as () => Promise<void>, gitRunning: () => fake.gitRunning }
  })
  const clones = createProjectClones({ run, count: metric => counts.push(metric), log: line => logs.push(line), ...(options.ready ? { ready: options.ready } : {}) })
  return { clones, run, runs, counts, logs }
}

const settle = () => vi.advanceTimersByTimeAsync(0)
const caught = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error as ProjectFolderError)

describe('the clones a machine runs', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('the fourth clone waits and the twentieth is refused', async () => {
    const { clones, run, runs, counts } = setup()
    const started = Array.from({ length: 19 }, (_, index) => caught(clones.prepare(job(`r${index}`))))
    await settle()
    expect(run).toHaveBeenCalledTimes(3)
    expect((await clones.watch('/p/r3', undefined, {})) ).toMatchObject({ clone: { phase: 'waiting', ahead: 0 } })
    expect((await clones.watch('/p/r18', undefined, {}))).toMatchObject({ clone: { phase: 'waiting', ahead: 15 } })
    const refused = await caught(clones.prepare(job('r19')))
    expect(refused).toMatchObject({ code: 'CLONE_BUSY', message: '19 repositories are cloning on this computer. Retry when one ends.' })
    expect(counts.filter(metric => metric === 'clone_waited')).toHaveLength(16)
    expect(counts).toContain('clone_failed_busy')
    // #5664 review N1: a start refused busy never started: started = ok + failed + cancelled, less the busy refusals.
    expect(counts.filter(metric => metric === 'clone_started')).toHaveLength(19)
    // One ends: the next in line starts, and the line moves up.
    runs[0]!.finish()
    await settle()
    expect(run).toHaveBeenCalledTimes(4)
    expect(runs[3]!.job.destination).toBe('/p/r3')
    await vi.advanceTimersByTimeAsync(1000)
    expect((await clones.watch('/p/r4', undefined, {}))).toMatchObject({ clone: { phase: 'waiting', ahead: 0 } })
    await clones.stop()
    await Promise.all(started)
  })

  it('two starts of one repository share one clone', async () => {
    const { clones, run, runs, counts } = setup()
    const first = clones.prepare(job('repo'))
    // The same repository as another start spells it: its folder is the same, and so is its owner/name.
    const second = clones.prepare({ ...job('repo', 'O'), url: 'git@github.com:O/repo.git' })
    await settle()
    expect(run).toHaveBeenCalledOnce()
    runs[0]!.finish('alias', 'gh-work')
    expect(await first).toEqual({ cwd: '/p/repo', alias: 'gh-work' })
    expect(await second).toEqual({ cwd: '/p/repo', alias: 'gh-work' })
    expect(counts.filter(metric => metric === 'clone_joined')).toHaveLength(1)
    expect(counts.filter(metric => metric === 'clone_started')).toHaveLength(1)
  })

  it('another repository into the same folder is refused', async () => {
    const { clones, run } = setup()
    void caught(clones.prepare(job('repo', 'acme')))
    await settle()
    expect(await caught(clones.prepare(job('repo', 'other')))).toMatchObject({ code: 'PROJECT_EXISTS' })
    expect(run).toHaveBeenCalledOnce()
    await clones.stop()
  })

  it('a watch answers at once, then on change, else after 20 s', async () => {
    const { clones, runs } = setup()
    // Nothing cloning there: null, revision 0.
    expect(await clones.watch('/p/repo', undefined, {})).toEqual({ revision: 0, clone: null })
    void caught(clones.prepare(job('repo')))
    await settle()
    const first = await clones.watch('/p/repo', undefined, {}) as { revision: number }
    expect(first).toMatchObject({ clone: { repository: 'o/repo', phase: 'connecting' } })
    // A revision the asker has not seen is answered at once.
    expect(await clones.watch('/p/repo', first.revision - 1, {})).toEqual(first)
    let answered: unknown = null
    void clones.watch('/p/repo', first.revision, {}).then(answer => { answered = answer })
    await vi.advanceTimersByTimeAsync(1500)
    expect(answered).toBeNull()
    runs[0]!.progress({ phase: 'receiving', numbers: { phase: 'receiving', percent: 48, bytes: 1_300_000_000, bytesPerSecond: 5_000_000 } })
    await settle()
    expect(answered).toMatchObject({ clone: { phase: 'receiving', percent: 48, bytes: 1_300_000_000, secondsLeft: 300 } })
    const second = answered as { revision: number }
    expect(second.revision).toBeGreaterThan(first.revision)
    answered = null
    void clones.watch('/p/repo', second.revision, {}).then(answer => { answered = answer })
    await vi.advanceTimersByTimeAsync(19_999)
    expect(answered).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(answered).toEqual(second)
    // Nothing there, asked with revision 0, is held as any other: a client looping on it would otherwise spin.
    answered = null
    void clones.watch('/p/none', 0, {}).then(answer => { answered = answer })
    await vi.advanceTimersByTimeAsync(19_999)
    expect(answered).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(answered).toEqual({ revision: 0, clone: null })
    await clones.stop()
  })

  it('no more than one answer a second per clone', async () => {
    const { clones, runs } = setup()
    void caught(clones.prepare(job('repo')))
    await settle()
    const { revision } = await clones.watch('/p/repo', undefined, {}) as { revision: number }
    for (let percent = 1; percent <= 50; percent++) {
      runs[0]!.progress({ phase: 'receiving', numbers: { phase: 'receiving', percent } })
      await vi.advanceTimersByTimeAsync(19)
    }
    expect(await clones.watch('/p/repo', undefined, {})).toMatchObject({ revision })
    await vi.advanceTimersByTimeAsync(100)
    const after = await clones.watch('/p/repo', undefined, {}) as { revision: number }
    expect(after).toMatchObject({ revision: revision + 1, clone: { percent: 50 } })
    // An end is said at once.
    runs[0]!.finish()
    await settle()
    expect(await clones.watch('/p/repo', undefined, {})).toMatchObject({ revision: revision + 2, clone: { phase: 'done' } })
  })

  it('an answer is under 512 bytes', async () => {
    const { clones, runs } = setup()
    const owner = 'a'.repeat(39), name = 'b'.repeat(100)
    const failing = caught(clones.prepare({ destination: `/p/${name}`, repository: `${owner}/${name}`, url: `https://github.com/${owner}/${name}.git` }))
    await settle()
    runs[0]!.fail(new ProjectFolderError('CLONE_UNREACHABLE', 'd'.repeat(500)))
    await failing
    const answer = await clones.watch(`/p/${name}`, undefined, {})
    expect(answer).toMatchObject({ clone: { phase: 'failed', failure: { code: 'CLONE_UNREACHABLE', detail: 'd'.repeat(200) } } })
    expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThan(512)
  })

  it('a 17th watch on one connection is refused, a 17th on another is held', async () => {
    const { clones } = setup()
    const held = Array.from({ length: 16 }, () => clones.watch('/p/repo', 0, { connection: 'c1' }))
    expect(await clones.watch('/p/repo', 0, { connection: 'c1' })).toEqual({ error: 'TOO_MANY_WATCHES' })
    let other: unknown = null
    void clones.watch('/p/repo', 0, { connection: 'c2' }).then(answer => { other = answer })
    await settle()
    expect(other).toBeNull()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await Promise.all(held)).toHaveLength(16)
    // Answered, they no longer count.
    let next: unknown = null
    void clones.watch('/p/repo', 0, { connection: 'c1' }).then(answer => { next = answer })
    await settle()
    expect(next).toBeNull()
    await clones.stop()
  })

  // #5664 review N2: a request with no connection is its own connection (core/api.ts); all of them shared one count.
  it('watches asked with no connection are each their own', async () => {
    const { clones } = setup()
    for (let index = 0; index < 16; index++) void clones.watch('/p/repo', 0, {})
    let next: unknown = null
    void clones.watch('/p/repo', 0, {}).then(answer => { next = answer })
    await settle()
    expect(next).toBeNull()
    await clones.stop()
  })

  it('a closed connection\'s watch is answered and dropped', async () => {
    const { clones } = setup()
    const closed = Array.from({ length: 16 }, () => new AbortController())
    const held = closed.map(controller => clones.watch('/p/repo', 0, { connection: 'c1' }, controller.signal))
    for (const controller of closed) controller.abort()
    expect(await Promise.all(held)).toEqual(Array.from({ length: 16 }, () => ({ revision: 0, clone: null })))
    // Dropped, they leave the connection room; and nothing is left pending.
    expect(vi.getTimerCount()).toBe(0)
    const again = new AbortController()
    again.abort()
    expect(await clones.watch('/p/repo', 0, { connection: 'c1' }, again.signal)).toEqual({ revision: 0, clone: null })
  })

  it('Cancel stops a running clone and fails every waiter CLONE_CANCELLED', async () => {
    const { clones, runs, counts } = setup()
    const first = caught(clones.prepare(job('repo')))
    const joined = caught(clones.prepare(job('repo')))
    await settle()
    expect(await clones.cancel('/p/repo')).toEqual({ cancelled: true })
    expect(runs[0]!.stop).toHaveBeenCalledOnce()
    for (const failure of [await first, await joined]) expect(failure).toMatchObject({ code: 'CLONE_CANCELLED' })
    expect(await clones.watch('/p/repo', undefined, {})).toMatchObject({ clone: { phase: 'cancelled' } })
    expect(await clones.cancel('/p/repo')).toEqual({ cancelled: false })
    expect(counts).toContain('clone_cancelled')
    expect(counts).not.toContain('clone_failed')
  })

  // The tile closed without a word while git went on downloading: a kill that failed was told as a clone cancelled.
  it('a Cancel that could not stop git fails the clone and says so', async () => {
    const { clones, runs, counts, logs } = setup({ stopFails: true })
    const created = caught(clones.prepare(job('repo')))
    await settle()
    const cancelled = clones.cancel('/p/repo')
    await vi.advanceTimersByTimeAsync(CANCEL_CLOSE_MS)
    expect(await cancelled).toEqual({ cancelled: false })
    const failure = { code: 'CLONE_FAILED', detail: 'Could not stop git on the selected machine. It may still be running.' }
    expect(await created).toMatchObject({ code: failure.code, message: failure.detail })
    const ended = await clones.watch('/p/repo', undefined, {})
    expect(ended).toMatchObject({ clone: { phase: 'failed', failure } })
    expect(counts).toEqual(['clone_started', 'clone_failed', 'clone_failed_other'])
    expect(logs).toEqual(['[project] clone failed: ProjectFolderError CLONE_FAILED'])
    // Git gone at last: the run's own end changes nothing that was said.
    runs[0]!.gitRunning = false
    runs[0]!.fail(new ProjectFolderError('CLONE_CANCELLED', 'The clone was cancelled.'))
    await settle()
    expect(await clones.watch('/p/repo', undefined, {})).toEqual(ended)
    expect(counts).toHaveLength(3)
  })

  it('a clone that gives up by itself under a Cancel, its git still running, says so too', async () => {
    const { clones, runs } = setup({ stopFails: true })
    const created = caught(clones.prepare(job('repo')))
    await settle()
    const cancelled = clones.cancel('/p/repo')
    runs[0]!.fail(new ProjectFolderError('CLONE_TIMEOUT', 'Cloning stopped making progress.'))
    expect(await cancelled).toEqual({ cancelled: false })
    expect(await created).toMatchObject({ code: 'CLONE_FAILED', message: expect.stringContaining('Could not stop git') })
  })

  it('a Cancel whose git closed is cancelled, however long its staging takes to go', async () => {
    const { clones, runs, counts } = setup({ stopFails: true })
    const created = caught(clones.prepare(job('repo')))
    await settle()
    runs[0]!.gitRunning = false
    const cancelled = clones.cancel('/p/repo')
    await vi.advanceTimersByTimeAsync(CANCEL_CLOSE_MS)
    expect(await cancelled).toEqual({ cancelled: true })
    expect(await created).toMatchObject({ code: 'CLONE_CANCELLED' })
    expect(counts).toEqual(['clone_started', 'clone_cancelled'])
  })

  it('Cancel of a waiting clone runs nothing', async () => {
    const { clones, run } = setup()
    for (let index = 0; index < 3; index++) void caught(clones.prepare(job(`r${index}`)))
    const waiting = caught(clones.prepare(job('later')))
    await settle()
    expect(await clones.cancel('/p/later')).toEqual({ cancelled: true })
    expect(await waiting).toMatchObject({ code: 'CLONE_CANCELLED' })
    expect(run).toHaveBeenCalledTimes(3)
    await clones.stop()
    expect(run).toHaveBeenCalledTimes(3)
  })

  // Review focus 2: never a half-moved folder.
  it('Cancel racing the move: the folder is in place and created, or not there and cancelled', async () => {
    const moved = setup({ stopFinishes: true })
    const created = moved.clones.prepare(job('repo'))
    await settle()
    expect(await moved.clones.cancel('/p/repo')).toEqual({ cancelled: false })
    expect(await created).toEqual({ cwd: '/p/repo' })
    // After done, there is nothing to cancel, and the folder stays.
    expect(await moved.clones.cancel('/p/repo')).toEqual({ cancelled: false })

    const stopped = setup()
    const failed = caught(stopped.clones.prepare(job('repo')))
    await settle()
    expect(await stopped.clones.cancel('/p/repo')).toEqual({ cancelled: true })
    expect(await failed).toMatchObject({ code: 'CLONE_CANCELLED' })
  })

  // #5664 review M1: the spec's "Harness restarted while cloning. Retry.", not a Cancel the Desktop closes the tile for.
  it('the service stopping fails a running and a waiting clone SERVICE_UNAVAILABLE, and any start after it', async () => {
    const { clones, counts } = setup()
    for (let index = 0; index < 3; index++) void caught(clones.prepare(job(`r${index}`)))
    const running = caught(clones.prepare(job('r0')))
    const waiting = caught(clones.prepare(job('later')))
    await settle()
    await clones.stop()
    for (const failure of [await running, await waiting]) {
      expect(failure).toMatchObject({ code: 'SERVICE_UNAVAILABLE', message: 'Harness restarted while cloning. Retry.' })
    }
    expect(await caught(clones.prepare(job('after')))).toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    expect(counts).not.toContain('clone_cancelled')
  })

  it('an ended clone is watched for 60 s, then null', async () => {
    const { clones, runs } = setup()
    const done = clones.prepare(job('repo'))
    await settle()
    runs[0]!.finish()
    await done
    const ended = await clones.watch('/p/repo', undefined, {}) as { revision: number }
    expect(ended).toMatchObject({ clone: { phase: 'done' } })
    let answered: unknown = null
    void clones.watch('/p/repo', ended.revision, {}).then(answer => { answered = answer })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(answered).toEqual(ended)
    answered = null
    void clones.watch('/p/repo', ended.revision, {}).then(answer => { answered = answer })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(answered).toEqual(ended)
    // At 60 s it is gone, and a held watch hears so.
    answered = null
    void clones.watch('/p/repo', ended.revision, {}).then(answer => { answered = answer })
    await vi.advanceTimersByTimeAsync(19_999)
    expect(answered).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(answered).toEqual({ revision: 0, clone: null })
  })

  it('nothing is admitted before startup cleanup', async () => {
    let cleaned!: () => void
    const { clones, run } = setup({ ready: new Promise(resolve => { cleaned = resolve }) })
    void caught(clones.prepare(job('repo')))
    await settle()
    expect(run).not.toHaveBeenCalled()
    cleaned()
    await settle()
    expect(run).toHaveBeenCalledOnce()
    await clones.stop()
  })

  it('an idle registry holds no timer', async () => {
    const { clones, runs } = setup()
    expect(vi.getTimerCount()).toBe(0)
    const done = clones.prepare(job('repo'))
    await settle()
    runs[0]!.progress({ phase: 'receiving', numbers: { phase: 'receiving', percent: 10 } })
    runs[0]!.progress({ phase: 'receiving', numbers: { phase: 'receiving', percent: 20 } })
    runs[0]!.finish()
    await done
    await vi.advanceTimersByTimeAsync(60_000)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('counts and logs name no repository', async () => {
    const { clones, runs, counts, logs } = setup()
    const secret = { destination: '/p/secret-repo', repository: 'acme/secret-repo', url: 'https://x-access-token:ghp_abc@github.com/acme/secret-repo.git' }
    const ok = clones.prepare(secret)
    await settle()
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    runs[0]!.finish('alias', 'gh-work')
    await ok
    const refused = caught(clones.prepare({ ...secret, destination: '/p/other' }))
    await settle()
    runs[1]!.fail(new RepositoryAccessError('CLONE_FAILED', 'Could not access this repository.'))
    await refused
    const stalled = caught(clones.prepare({ ...secret, destination: '/p/third' }))
    await settle()
    runs[2]!.fail(new ProjectFolderError('CLONE_TIMEOUT', 'Cloning stopped making progress.'))
    await stalled
    expect(counts).toEqual(['clone_started', 'clone_ok', 'clone_ok_1m_to_5m', 'clone_via_alias',
      'clone_started', 'clone_failed', 'clone_failed_access', 'clone_started', 'clone_failed', 'clone_failed_stalled'])
    for (const metric of counts) expect(PRODUCT_USAGE_CLONE_METRICS as readonly string[]).toContain(metric)
    expect(logs).toEqual(['[project] clone ok over ssh alias in 3m', '[project] clone failed: RepositoryAccessError CLONE_FAILED',
      '[project] clone failed: ProjectFolderError CLONE_TIMEOUT'])
    for (const line of logs) for (const secretWord of ['acme', 'secret-repo', 'ghp_abc', 'gh-work', 'github.com']) expect(line).not.toContain(secretWord)
  })
})
