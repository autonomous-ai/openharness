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
