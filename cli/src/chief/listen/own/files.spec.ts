import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmdirSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Watcher } from '../../../watcher/watcher.js'
import { Files, LOOK_MS, type FileNews, type FilesDeps } from './files.js'

const NOW = Date.parse('2026-12-29T09:00:00.000Z'), HOUR = 3_600_000
let folder: string, path: string, files: Files, told: FileNews[], old: FileNews[], anew: string[], logged: string[], opened: number, look: () => void
/** Once, as the follower opens a file: it knows by then how much it will read. */
let onOpen: (() => void) | undefined
/** Every line the follower itself writes to the log. */
let printed: ReturnType<typeof vi.spyOn>[]

/** [isDeaf]: it hears of no write, as where no watch can be had. [followBySize]: Windows' way. */
const open = ({ isDeaf = false, followBySize = false } = {}): Files => new Files({
  told: (news) => { if (news.isOld) old.push(news); else told.push(news) }, anew: (key) => anew.push(key), log: (line) => logged.push(line), now: () => NOW,
  every: (ms, act) => { expect(ms).toBe(LOOK_MS); look = act; return () => {} },
  watcher: (options) => {
    const watcher = new Watcher({ ...options, followBySize, openFile: (one) => { opened++; onOpen?.(); onOpen = undefined; return options.openFile(one) } })
    if (isDeaf) watcher.start = () => {}
    return watcher
  },
} satisfies FilesDeps)

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'listen-files-'))
  path = join(folder, 'shed.jsonl')
  told = []
  old = []
  anew = []
  logged = []
  opened = 0
  onOpen = undefined
  printed = (['log', 'warn', 'error'] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args) => { logged.push(args.join(' ')) }))
})
afterEach(async () => {
  await files.close()
  for (const one of printed) one.mockRestore()
  rmSync(folder, { recursive: true, force: true })
  // No path, no word and no name of a conversation in any line, whatever went wrong.
  expect(logged.filter((line) => /shed|agent-a|listen-files|[\\/]/.test(line))).toEqual([])
})

/** A line of a conversation: made-up words, with its time, and as long as is asked. */
const line = (text: string, long = 0, at = NOW - 60_000): string => `${JSON.stringify({ type: 'assistant', timestamp: new Date(at).toISOString(), text, more: 'x'.repeat(long) })}\n`
const lines = (name: string, count: number, long = 0): string[] => Array.from({ length: count }, (_, i) => line(`${name} ${i}`, long))
const wordsOf = (all: string[]): string[] => all.map((one) => (JSON.parse(one) as { text: string }).text)
const words = (): string[] => wordsOf(told.map((news) => news.line))
/** Waits for the file's news, never for a time. */
const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 15_000, interval: 20 })
const untilTold = (all: string[]): Promise<void> => until(() => expect(words()).toEqual(all))
const KEY = 'agent-a'
const follow = (more: object = {}): Promise<void> => files.follow({ key: KEY, engine: 'claude', path, ...more })

describe.each([['heard of', false], ['looked at by its size', true]])('a file that is %s', (_, followBySize) => {
  beforeEach(() => { files = open({ followBySize }) })

  // Lines shorter and longer than what a file is known by, so that no line ends where one did before.
  describe.each([0, 900])('with lines of %i letters more', (long) => {
    it('is read from its start when a larger one took its place', async () => {
      writeFileSync(path, lines('old', 20, long).join(''))
      await follow()
      expect(words()).toEqual(wordsOf(lines('old', 20, long)))
      told.length = 0
      const other = lines('another', 60, long + 7)
      writeFileSync(`${path}.tmp`, other.join(''))
      renameSync(`${path}.tmp`, path)
      await untilTold(wordsOf(other))
      expect(anew).toEqual([KEY])
    })

    it('is read from its start when it was written anew, larger, where it was', async () => {
      // Its first lines stay as they were: what a file begins with does not tell that the rest is another.
      const first = lines('first', 12, long)
      writeFileSync(path, [...first, ...lines('old', 20, long)].join(''))
      await follow()
      told.length = 0
      const other = [...first, ...lines('written anew', 60, long + 7)]
      writeFileSync(path, other.join(''))
      await untilTold(wordsOf(other))
      expect(anew).toEqual([KEY])
    })
  })

  it('is told on, each line once, with the byte it starts at', async () => {
    writeFileSync(path, line('one'))
    await follow()
    appendFileSync(path, line('hai 😀'))
    await untilTold(['one', 'hai 😀'])
    appendFileSync(path, `\n${line('three')}${line('four')}`)
    await untilTold(['one', 'hai 😀', 'three', 'four'])
    const second = Buffer.byteLength(line('one')), third = second + Buffer.byteLength(line('hai 😀'))
    expect(told.map(({ place }) => place.at)).toEqual([0, second, third, third + 1 + Buffer.byteLength(line('three'))])
    expect(anew).toEqual([])
  })

  it('has a line told that is written as soon as the one before it was', async () => {
    writeFileSync(path, line('0'))
    await follow()
    // A second change within 50 ms of one is told to nobody, and what the first told of is read by then.
    for (let n = 1; n <= 10; n++) {
      appendFileSync(path, line(String(n)))
      await vi.waitFor(() => expect(words()).toHaveLength(n + 1), { timeout: 5_000, interval: 1 })
    }
    expect(words()).toEqual(Array.from({ length: 11 }, (_, n) => String(n)))
  })

  it('has a half-written last line told once, when it is whole', async () => {
    writeFileSync(path, line('one'))
    await follow()
    const whole = Buffer.from(line('hai 😀 hai'))
    for (const [from, to] of [[0, 90], [90, 92], [92, whole.length]]) {
      appendFileSync(path, whole.subarray(from, to))
      // It was read that far: a file of its own beside it, written after, was told.
      const mark = join(folder, `mark${to}`), before = told.length
      writeFileSync(mark, line('mark'))
      await files.follow({ key: `mark${to}`, engine: 'claude', path: mark })
      if (to < whole.length) expect(told.slice(before).map(({ key }) => key)).toEqual([`mark${to}`])
    }
    await until(() => expect(told.filter(({ key }) => key === KEY)).toHaveLength(2))
    expect(wordsOf(told.filter(({ key }) => key === KEY).map((news) => news.line))).toEqual(['one', 'hai 😀 hai'])
  })

  it('is read from its start when it was cut short, and on from there', async () => {
    writeFileSync(path, lines('old', 20).join(''))
    await follow()
    told.length = 0
    writeFileSync(path, line('cut to this one'))
    await untilTold(['cut to this one'])
    appendFileSync(path, line('and on'))
    await untilTold(['cut to this one', 'and on'])
    expect(anew).toEqual([KEY])
  })

  it('is told once it is there, and once it is there again', async () => {
    await follow()
    writeFileSync(path, line('here now'))
    await untilTold(['here now'])
    unlinkSync(path)
    writeFileSync(path, lines('back', 3).join(''))
    await untilTold(['here now', 'back 0', 'back 1', 'back 2'])
  })

  it('is Cursor\'s, written anew whole at each step: only what is new in it is told', async () => {
    const steps = lines('step', 30, 40)
    await files.follow({ key: KEY, engine: 'cursor', path })
    for (const count of [1, 2, 9, 30]) {
      // In its place, then where it was, which leaves it empty for a moment.
      if (count % 2) { writeFileSync(`${path}.tmp`, steps.slice(0, count).join('')); renameSync(`${path}.tmp`, path) } else writeFileSync(path, steps.slice(0, count).join(''))
      // Looked at too: one that takes the file's place at once after a write is not always heard of (files.ts `tailAnew`).
      await until(() => { look(); expect(words()).toEqual(wordsOf(steps.slice(0, count))) })
    }
    const last = told.at(-1)!
    expect(last.place.at).toBe(Buffer.byteLength(steps.slice(0, 29).join('')))
    // After a restart too, from the last line told: that one again, and what came.
    await files.close()
    files = open({ followBySize })
    told.length = 0
    writeFileSync(path, [...steps, line('one more')].join(''))
    await files.follow({ key: KEY, engine: 'cursor', path, place: last.place })
    await untilTold(['step 29', 'one more'])
    // The others are there to be read with.
    expect(old).toHaveLength(29)
    expect(told.at(-1)!.changedAt).toBeGreaterThan(NOW - 24 * HOUR)
    expect(anew).toEqual([])
  })

  it('has nothing opened for it when nothing is new', async () => {
    writeFileSync(path, lines('old', 5).join(''))
    await follow()
    const before = opened
    look()
    // The follower's own looks, and ours, were at it: another file came and was told since.
    const other = join(folder, 'other')
    await files.follow({ key: 'b', engine: 'claude', path: other })
    writeFileSync(other, line('other'))
    await until(() => expect(words().at(-1)).toBe('other'))
    expect(opened - before).toBe(1)
  })
})

describe('where a conversation is read on from', () => {
  beforeEach(() => { files = open() })
  const again = async (place: FileNews['place']): Promise<void> => {
    await files.close()
    files = open()
    told.length = 0
    await follow({ place })
  }

  it('is the line it was read to, that line told again', async () => {
    writeFileSync(path, lines('old', 20).join(''))
    await follow()
    const { place } = told[11]
    appendFileSync(path, line('while it was down'))
    await again(place)
    expect(words()).toEqual([...wordsOf(lines('old', 20)).slice(11), 'while it was down'])
    expect(anew).toEqual([])
  })

  it('stays so for a file that grows past what it is known by', async () => {
    // A first line of 100 bytes, then of 510, 511, 512, 513: known by what there was then.
    for (const long of [0, 200, 412, 413, 414, 415, 900]) {
      writeFileSync(path, line('one', long))
      await follow()
      const { place } = told.at(-1)!
      appendFileSync(path, lines('more', 9, 300).join(''))
      await again(place)
      expect(words()).toEqual(['one', ...wordsOf(lines('more', 9))])
      const last = told.at(-1)!.place
      await again(last)
      expect(words()).toEqual(['more 8'])
      expect(anew).toEqual([])
      await files.close()
      files = open()
      unlinkSync(path)
    }
  })

  it('is the start of a file that took its place meanwhile, or was written anew', async () => {
    writeFileSync(path, lines('old', 20, 30).join(''))
    await follow()
    const { place } = told[11]
    const first = lines('old', 8, 30)
    for (const other of [lines('another', 40), [...first, ...lines('another', 40, 11)], lines('short', 2), []]) {
      anew.length = 0
      writeFileSync(path, other.join(''))
      await again(place)
      expect(words()).toEqual(wordsOf(other))
      if (other.length) expect(anew).toEqual([KEY])
    }
  })

  it('is where the last day begins, with no place yet', async () => {
    const old = Array.from({ length: 900 }, (_, i) => line(`old ${i}`, 3_000, NOW - 48 * HOUR + i)), day = Array.from({ length: 900 }, (_, i) => line(`day ${i}`, 3_000, NOW - 23 * HOUR + i))
    const undated = `${JSON.stringify({ type: 'mode', text: 'no time' })}\n`
    writeFileSync(path, [undated, ...old, undated, ...day].join(''))
    await follow()
    expect(words()).toEqual(['no time', ...wordsOf(day)])
    expect(anew).toEqual([])
  })

  it('is its end when all of it is older than a day', async () => {
    writeFileSync(path, [line('old', 0, NOW - 30 * HOUR), line('old too', 0, NOW - 25 * HOUR)].join(''))
    await follow()
    appendFileSync(path, line('new'))
    await untilTold(['new'])
  })

  it('is, of lines that tell no time, all of a file written within the day, and nothing of an older one', async () => {
    const undated = (text: string): string => `${JSON.stringify({ role: 'assistant', text })}\n`
    writeFileSync(path, undated('one') + undated('two'))
    utimesSync(path, NOW / 1000 - 3_600, NOW / 1000 - 3_600)
    await follow()
    expect(words()).toEqual(['one', 'two'])
    const other = join(folder, 'other')
    writeFileSync(other, undated('long ago'))
    utimesSync(other, NOW / 1000 - 90_000, NOW / 1000 - 90_000)
    await files.follow({ key: 'b', engine: 'cursor', path: other })
    expect(words()).toEqual(['one', 'two'])
  })

  it('is 32 MB from its end at most, at the start of a line', async () => {
    const MB = 1024 * 1024
    writeFileSync(path, lines('long', 40, MB).join(''))
    await follow()
    expect(words().at(-1)).toBe('long 39')
    expect(words()).toHaveLength(31)
  }, 30_000)
})

it('is told whole, line by line, when it grows and is looked at in the middle of a long read', async () => {
  // Over 3 MB, so read in four parts, with a line over each border.
  writeFileSync(path, lines('long', 3_000, 900).join(''))
  const looked = vi.spyOn(Files.prototype as unknown as { lookAt(): Promise<void> }, 'lookAt')
  let parts = 0, moved = (): void => {}
  files = new Files({
    told: (news) => told.push(news), anew: (key) => anew.push(key), log: (text) => logged.push(text), now: () => NOW,
    every: (_, act) => { look = act; return () => {} },
    watcher: (options) => {
      const watcher = new Watcher({ ...options, followBySize: false, openFile: async (one) => {
        const handle = await options.openFile(one), read = handle.read.bind(handle) as (...args: unknown[]) => Promise<{ bytesRead: number }>
        handle.read = (async (...args: unknown[]) => {
          const result = await read(...args)
          // Half a line is held from the part before. This one waits until the look is over, or has moved the follower's place.
          if (result.bytesRead > 100_000 && ++parts === 2) {
            const isMoved = new Promise<void>((done) => { moved = done })
            appendFileSync(path, line('long 3000', 900))
            look()
            await Promise.race([isMoved, looked.mock.results.at(-1)!.value as Promise<void>])
          }
          return result
        }) as unknown as typeof handle.read
        return handle
      } }), setTail = watcher.setTail.bind(watcher)
      watcher.setTail = (...all) => { setTail(...all); moved() }
      return watcher
    },
  })
  await follow()
  await until(() => expect(words().at(-1)).toBe('long 3000'))
  looked.mockRestore()
  expect(parts).toBeGreaterThanOrEqual(3)
  expect(words()).toEqual(Array.from({ length: 3_001 }, (_, i) => `long ${i}`))
  expect(anew).toEqual([])
}, 60_000)

describe('a file nobody tells of', () => {
  beforeEach(() => { files = open({ isDeaf: true }) })
  /** Written a while ago, and not heard since. */
  const old = (): void => utimesSync(path, Date.now() / 1000 - 5, Date.now() / 1000 - 5)

  it('is looked at every 10 s, and the log says it once, with the engine\'s name', async () => {
    writeFileSync(path, line('one'))
    await follow()
    const said = (): string[] => logged.filter((one) => one.startsWith('[chief]'))
    for (const text of ['two', 'three']) {
      appendFileSync(path, line(text))
      old()
      expect(words()).not.toContain(text)
      look()
      await until(() => expect(words().at(-1)).toBe(text))
    }
    expect(words()).toEqual(['one', 'two', 'three'])
    expect(said()).toEqual(['[chief] listen: a conversation of claude is not heard as it is written · looked at every 10 s'])
  })

  it('has a line told that is written as the file is opened, with no other look', async () => {
    writeFileSync(path, line('one'))
    await follow()
    appendFileSync(path, line('two'))
    onOpen = () => appendFileSync(path, line('three'))
    look()
    await untilTold(['one', 'two', 'three'])
  })

  it('is watched anew, and heard from then on', async () => {
    await files.close()
    const started = vi.spyOn(Watcher.prototype, 'addSession')
    files = open({ isDeaf: true })
    writeFileSync(path, lines('step', 2).join(''))
    await files.follow({ key: KEY, engine: 'cursor', path })
    writeFileSync(path, lines('step', 3).join(''))
    old()
    look()
    await untilTold(['step 0', 'step 1', 'step 2'])
    expect(started).toHaveBeenCalledTimes(2)
    started.mockRestore()
  })

  it('is opened once when it grew, whoever finds it first', async () => {
    writeFileSync(path, line('one'))
    await follow()
    // Each open is followed by this, the follower's and the look's own.
    const checked = vi.spyOn(Files.prototype as unknown as { check(): Promise<void> }, 'check')
    appendFileSync(path, line('two'))
    look()
    await untilTold(['one', 'two'])
    expect(checked).toHaveBeenCalledTimes(1)
    checked.mockRestore()
  })

  it('is seen to be another, even one of the same length', async () => {
    writeFileSync(path, lines('old', 3).join(''))
    await follow()
    writeFileSync(`${path}.tmp`, lines('new', 3).join(''))
    renameSync(`${path}.tmp`, path)
    look()
    await untilTold(['old 0', 'old 1', 'old 2', 'new 0', 'new 1', 'new 2'])
  })

  it('is Cursor\'s, cut short for good', async () => {
    writeFileSync(path, lines('step', 5).join(''))
    await files.follow({ key: KEY, engine: 'cursor', path })
    writeFileSync(path, [...lines('step', 2), line('other')].join(''))
    look()
    await until(() => expect(words().at(-1)).toBe('other'))
    expect(words()).toEqual(['step 0', 'step 1', 'step 2', 'step 3', 'step 4', 'other'])
  })

  it('is no file at first: said once, and read once it is one', async () => {
    mkdirSync(path)
    await follow()
    look()
    await until(() => expect(logged.filter((one) => one.startsWith('[chief]'))).toEqual(['[chief] listen: a conversation of claude is no regular file · looked at every 10 s']))
    rmdirSync(path)
    writeFileSync(path, line('one'))
    await until(() => { look(); expect(words()).toEqual(['one']) })
  })

  it('is not told once it was left', async () => {
    writeFileSync(path, line('one'))
    await follow()
    files.leave(KEY)
    appendFileSync(path, line('two'))
    look()
    // One that takes the same file is told it all.
    await files.follow({ key: 'b', engine: 'claude', path })
    expect(told.map(({ key }) => key)).toEqual([KEY, 'b', 'b'])
  })
})
