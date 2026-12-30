import { execFileSync } from 'node:child_process'
import { closeSync, constants, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canLinkFiles } from '../testing/canLinkFiles.js'
import { answers, silentDisk, VOLUME } from '../testing/silentDisk.js'
import { answered, answeredAt, LOOK_MS } from './answered.js'

vi.mock('node:fs/promises', async (real) => (await import('../testing/silentDisk.js')).withSilentDisk(await real()))

const posix = process.platform !== 'win32'
const late = { status: 'rejected', reason: expect.objectContaining({ code: 'ETIMEDOUT' }) }
let dir = ''
beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'accounts-answered-'))) })
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  await answers()
  rmSync(dir, { recursive: true, force: true })
})
const folder = (name: string): string => { mkdirSync(join(dir, name)); return join(dir, name) }

/** Lets every open of [pipes] end, and the next ones their threads take, until [over]. */
async function letGo(pipes: readonly string[], over: () => boolean): Promise<void> {
  const write = (): void => {
    for (const pipe of pipes) try { closeSync(openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK)) } catch { /* nobody opens it now */ }
  }
  while (!over()) { write(); await delay(10) }
  for (let i = 0; i < 20; i++) { write(); await delay(10) }
}

// The open of a named pipe nobody writes to holds its file thread, as a question to a dead volume does.
it.skipIf(!posix)('leaves two of the process\'s four file threads to the others, however many questions have no answer', async () => {
  const pipes = Array.from({ length: 8 }, (_, i) => join(dir, `pipe-${i}`))
  execFileSync('mkfifo', pipes)
  let over = false
  const asked = Promise.allSettled(pipes.map((pipe) => answered(pipe, async () => (await open(pipe)).close()))).finally(() => { over = true })
  try {
    await delay(100)
    expect(await Promise.race([stat('/').then(() => 'answers'), delay(1_500, 'no thread is left')])).toBe('answers')
    expect(await asked).toEqual(pipes.map(() => late))
    expect(await Promise.race([stat('/').then(() => 'answers'), delay(1_500, 'no thread is left')])).toBe('answers')
  } finally {
    await letGo(pipes, () => over)
  }
  // Both answered, so there is room again.
  expect(await answered(dir, () => readdir(dir))).toHaveLength(8)
}, 20_000)

// As right after a start on a busy computer, where every service reads its files at once: a folder that was there read as gone.
it.skipIf(!posix)('waits on while the process\'s file threads are all taken by others, as that says nothing of the disk', async () => {
  const pipes = Array.from({ length: 4 }, (_, i) => join(dir, `pipe-${i}`))
  execFileSync('mkfifo', pipes)
  let over = false
  const others = Promise.all(pipes.map(async (pipe) => (await open(pipe)).close())).finally(() => { over = true })
  const asked = Promise.allSettled([answered(dir, () => readdir(dir))])
  try { await delay(LOOK_MS + 1_000) } finally { await letGo(pipes, () => over) }
  await others
  expect(await asked).toEqual([{ status: 'fulfilled', value: expect.arrayContaining(['pipe-0']) }])
}, 20_000)

// A spec counts the timers that are left after it: the way to a folder is asked link by link, each with a timer of its own.
it('is over for a spec once who asks one thing after another has all of it', async () => {
  const deep = join(folder('a'), 'b', 'c', 'd')
  mkdirSync(deep, { recursive: true })
  let over = false
  const asked = answered(deep, () => stat(deep)).finally(() => { over = true })
  await answers()
  expect(over).toBe(true)
  await asked
})

describe('one volume that does not answer', () => {
  it('is asked once, however many folders on it are asked for, and holds nothing else', async () => {
    silentDisk.path = VOLUME
    const healthy = folder('healthy')
    const asked = Promise.allSettled(['a', 'b', 'c', 'd'].map((name) => join(VOLUME, name)).map((path) => answered(path, () => stat(path))))
    expect((await answered(healthy, () => stat(healthy))).isDirectory()).toBe(true)
    expect(await asked).toEqual([late, late, late, late])
    expect(silentDisk.most).toBe(1)
    expect((await answered(healthy, () => stat(healthy))).isDirectory()).toBe(true)
  }, 10_000)

  it.skipIf(!canLinkFiles)('is the same one by every link that leads there, also in the middle of a path', async () => {
    silentDisk.path = VOLUME
    for (const name of ['a', 'b']) symlinkSync(join(VOLUME, name), join(dir, name), 'dir')
    symlinkSync('a', join(dir, 'to-a'), 'dir')
    const paths = [join(dir, 'a'), join(dir, 'b', 'settings.json'), join(dir, 'to-a')], healthy = folder('healthy')
    const asked = Promise.allSettled(paths.map((path) => answered(path, () => stat(path))))
    expect((await answered(healthy, () => stat(healthy))).isDirectory()).toBe(true)
    expect(await asked).toEqual([late, late, late])
    expect(silentDisk.most).toBe(1)
  }, 10_000)

  it('is asked again once it has answered', async () => {
    silentDisk.path = folder('a')
    await expect(answered(silentDisk.path, () => readdir(join(dir, 'a')))).rejects.toMatchObject({ code: 'ETIMEDOUT' })
    writeFileSync(join(dir, 'a', 'file'), '')
    answers()
    await vi.waitFor(async () => expect(await answered(join(dir, 'a'), () => readdir(join(dir, 'a')))).toEqual(['file']))
  }, 10_000)
})

it('with several that do not answer, a healthy folder is missed until one has', async () => {
  for (const name of ['a', 'b', 'c']) folder(name)
  Object.assign(silentDisk, { path: dir, asks: ['stat'] })
  const asked = Promise.allSettled(['a', 'b', 'c'].map((name) => answered(join(dir, name), () => stat(join(dir, name)))))
  expect(await asked).toEqual([late, late, late])
  expect(silentDisk.most).toBe(2)
  answers()
  await vi.waitFor(async () => expect((await answered(join(dir, 'c'), () => stat(join(dir, 'c')))).isDirectory()).toBe(true))
}, 10_000)

/** The event loop held for [ms], as by long work: no timer fires and no answer is read. */
function hold(ms: number): void {
  const until = performance.now() + ms
  while (performance.now() < until) { /* held */ }
}

/** Asks [place] with [ask], and says once it is under way. */
async function underWay<T>(place: string, ask: () => Promise<T>): Promise<{ asked: Promise<T> }> {
  let began = (): void => {}
  const begun = new Promise<void>((go) => { began = go })
  const asked = answeredAt(place, () => { began(); return ask() })
  asked.catch(() => {}) // Its end is read later.
  await begun
  return { asked }
}

it('a question of many disk calls is answered though the loop was held past its time, and so is the next', async () => {
  const place = folder('healthy')
  const { asked } = await underWay(place, async () => {
    for (let call = 0; call < 10; call++) await stat(place)
    return 'answered'
  })
  hold(LOOK_MS + 500)
  expect(await asked.catch((error: NodeJS.ErrnoException) => error.code)).toBe('answered')
  expect(await answeredAt(place, () => readdir(place))).toEqual([])
}, 20_000)

it('a disk that does not answer is given up on after a hold too', async () => {
  silentDisk.path = VOLUME
  const { asked } = await underWay(VOLUME, () => stat(VOLUME))
  hold(LOOK_MS + 500)
  await expect(asked).rejects.toMatchObject({ code: 'ETIMEDOUT' })
}, 20_000)

// The clock and the timers move by hand, so a loaded machine's own delays count for nothing.
describe('the time a disk is waited for', () => {
  let now = 0
  let logged: string[] = []
  beforeEach(() => {
    now = 0
    logged = []
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    vi.spyOn(console, 'log').mockImplementation((...line) => { logged.push(line.map(String).join(' ')) })
  })
  /** [ms] of a free loop, and then the turn in which a question is judged. */
  async function pass(ms: number): Promise<void> {
    for (let left = ms; left > 0; left -= 100) {
      now += 100
      vi.advanceTimersByTime(100)
    }
    await new Promise<void>((go) => { setImmediate(go) })
  }
  function endOf(asked: Promise<unknown>): { is: string } {
    const end = { is: 'waiting' }
    asked.then(() => { end.is = 'answered' }, (error: NodeJS.ErrnoException) => { end.is = String(error.code) })
    return end
  }

  it('is LOOK_MS of a free loop, no less and no more', async () => {
    silentDisk.path = VOLUME
    const { asked } = await underWay(VOLUME, () => stat(VOLUME))
    const end = endOf(asked)
    await pass(LOOK_MS - 100)
    await stat('/') // As long as a look at the computer's own disk takes, were there one already.
    await pass(0)
    expect(end.is).toBe('waiting')
    await pass(100)
    // What is left is one look at the computer's own disk, on no timer.
    await expect(asked).rejects.toMatchObject({ code: 'ETIMEDOUT' })
  })

  it('leaves a slow disk its answer, also one that comes right as the time is over', async () => {
    silentDisk.path = folder('slow')
    const slow = await underWay(silentDisk.path, () => stat(join(dir, 'slow')))
    await pass(LOOK_MS - 100)
    void answers()
    expect((await slow.asked).isDirectory()).toBe(true)

    let answer = (_: string): void => {}
    const last = await underWay(folder('last'), () => new Promise<string>((go) => { answer = go }))
    vi.advanceTimersByTime(LOOK_MS)
    answer('answered')
    expect(await last.asked).toBe('answered')
    expect(logged).toEqual([])
  })

  it('is logged once with how much of it the loop was held, and no path, when a disk is given up on', async () => {
    silentDisk.path = VOLUME
    const { asked } = await underWay(VOLUME, () => stat(VOLUME))
    now += 2_500 // Held.
    await pass(LOOK_MS)
    await expect(asked).rejects.toMatchObject({ code: 'ETIMEDOUT' })
    await expect(answeredAt(VOLUME, () => stat(VOLUME))).rejects.toMatchObject({ code: 'ETIMEDOUT' })
    expect(logged).toEqual(['[accounts] disk given up on · waited 4500 ms · loop held 2500 ms'])
  })

  // Each hold also falls in a look at the file threads, which then reads them as taken. The last look begins before 15 s,
  // and it and the wait after it are 40 timers at most, each 500 ms here: 35 s. By its timers alone it would be 50 s.
  it('ends by the clock too for a disk that does not answer, with the loop held again and again', async () => {
    silentDisk.path = VOLUME
    const { asked } = await underWay(VOLUME, () => stat(VOLUME))
    const end = endOf(asked)
    const heldUntil = async (time: number): Promise<void> => {
      while (now < time) {
        vi.advanceTimersByTime(100)
        await pass(0)
        now += 500 // Held, in the very turn a look began: its answer is read after.
        await stat('/')
        await pass(0)
      }
    }
    await heldUntil(12_000)
    expect(end.is).toBe('waiting')
    await heldUntil(35_000)
    expect(end.is).toBe('ETIMEDOUT')
  })

  describe.skipIf(!posix)('while the process\'s file threads are all taken', () => {
    async function taken(ask: () => Promise<void>): Promise<void> {
      const pipes = Array.from({ length: 4 }, (_, i) => join(dir, `pipe-${i}`))
      execFileSync('mkfifo', pipes)
      let over = false
      const others = Promise.all(pipes.map(async (pipe) => (await open(pipe)).close())).finally(() => { over = true })
      try { await ask() } finally { await letGo(pipes, () => over) }
      await others
    }

    it('is 10 s at most', () => taken(async () => {
      const end = endOf((await underWay(dir, () => readdir(dir))).asked)
      for (let looks = 0; looks < 4; looks++) await pass(LOOK_MS)
      expect(end.is).toBe('waiting')
      await pass(LOOK_MS)
      expect(end.is).toBe('ETIMEDOUT')
    }))

    it('leaves an answer that comes right at that end', () => taken(async () => {
      let answer = (_: string): void => {}
      const { asked } = await underWay(dir, () => new Promise<string>((go) => { answer = go }))
      for (let looks = 0; looks < 4; looks++) await pass(LOOK_MS)
      now += LOOK_MS
      vi.advanceTimersByTime(LOOK_MS)
      answer('answered')
      expect(await asked).toBe('answered')
    }))

    it('goes on with one timer once a thread is free again', async () => {
      let answer = (_: string): void => {}
      let asked: Promise<string> | undefined
      await taken(async () => {
        asked = (await underWay(dir, () => new Promise<string>((go) => { answer = go }))).asked
        await pass(LOOK_MS)
        await pass(200)
      })
      expect(vi.getTimerCount()).toBe(1)
      answer('answered')
      expect(await asked).toBe('answered')
      expect(vi.getTimerCount()).toBe(0)
    })

    it('is not over sooner by a hold longer than that', async () => {
      let asked: Promise<string[]> | undefined
      await taken(async () => {
        asked = (await underWay(dir, () => readdir(dir))).asked
        const end = endOf(asked)
        now += 10_500 // Held.
        await pass(LOOK_MS)
        await pass(LOOK_MS)
        expect(end.is).toBe('waiting')
      })
      expect(await asked).toHaveLength(4)
    })
  })
})

// These two are last: without the fix each leaves its place held, a turn fewer for every test after it.
it('an ask that throws at once lets its place be asked again', async () => {
  const place = folder('throws')
  const throws = (() => { throw new Error('bad') }) as () => Promise<string[]>
  await expect(answeredAt(place, throws)).rejects.toThrow('bad')
  // Bounded well past a loaded machine's answer: only a place still held misses it.
  expect(await Promise.race([answeredAt(place, () => readdir(place)), delay(10_000, 'still waiting')])).toEqual([])
})

it('an ask that throws at once is logged by its kind alone, and a rejection is not logged', async () => {
  const logged: string[] = []
  vi.spyOn(console, 'log').mockImplementation((...line) => { logged.push(line.map(String).join(' ')) })
  const place = folder('logged')
  const error = Object.assign(new Error(`${place}/private`), { code: 'EPERM' })
  const throws = (() => { throw error }) as () => Promise<string[]>
  await expect(answeredAt(place, () => readdir(join(place, 'gone')))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(answeredAt(place, throws)).rejects.toBe(error)
  expect(logged).toEqual([expect.stringContaining('EPERM')])
  expect(logged.join('\n')).not.toContain(place)
})
