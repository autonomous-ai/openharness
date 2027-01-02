import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, renameSync, rmdirSync, rmSync, truncateSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Watcher } from '../../../watcher/watcher.js'
import { Files, LOOK_MS, REST_LOOKS, type FileNews, type FilesDeps } from './files.js'

/** What is asked of a conversation's file from its opening to its closing, as it was done, with how much a read asked for. A
 *  test that steps between two of them has [then] act once the one numbered [at] is done, 0 for the opening and -1 for
 *  what comes before it. [looks]: how often its size was asked for by its name;
 *  [tries]: how often it was to be opened. */
interface Asked { calls: string[]; longest: number; looks?: number; tries?: number; at?: number; then?: () => void }
const asked = vi.hoisted(() => new Map<string, Asked>())
vi.mock('../../../engines/kit/transcriptOpen.js', async (original) => {
  const own = await original<typeof import('../../../engines/kit/transcriptOpen.js')>()
  const transcriptStat = ((path: string, ...more: [NodeJS.Platform, { bigint: true }]) => {
    const one = asked.get(path)
    if (one) one.looks = (one.looks ?? 0) + 1
    return own.transcriptStat(path, ...more)
  }) as typeof own.transcriptStat
  return { ...own, transcriptStat, openTranscript: async (path: string): Promise<FileHandle> => {
    const one = asked.get(path)
    if (!one) return own.openTranscript(path)
    one.tries = (one.tries ?? 0) + 1
    const isAt = (at: number): void => {
      if (one.at !== at) return
      one.at = undefined
      one.then!()
    }
    const done = (call: string): void => isAt(one.calls.push(call) - 1)
    isAt(-1)
    const handle = await own.openTranscript(path)
    for (const name of ['stat', 'read', 'close'] as const) {
      const call = handle[name].bind(handle) as (...args: unknown[]) => Promise<unknown>
      handle[name] = (async (...args: unknown[]) => {
        const result = await call(...args)
        if (name === 'read') one.longest = Math.max(one.longest, args[2] as number)
        done(name)
        return result
      }) as never
    }
    done('open')
    return handle
  } }
})

const NOW = Date.parse('2026-12-29T09:00:00.000Z'), HOUR = 3_600_000
let folder: string, path: string, files: Files, told: FileNews[], old: FileNews[], anew: string[], logged: string[], opened: number, look: () => void
/** As long as an agent at rest waits for its look. */
const lookAtRest = (): void => { for (let n = 0; n < REST_LOOKS; n++) look() }
/** Once, as the follower opens a file: it knows by then how much it will read. */
let onOpen: (() => void) | undefined
/** Every line the follower itself writes to the log. */
let printed: ReturnType<typeof vi.spyOn>[]

/** So long from one look by its size to the next. */
const SIZE_MS = 1_000
/** [isDeaf]: it hears of no write, as where no watch can be had. [followBySize]: Windows' way. */
const open = ({ isDeaf = false, followBySize = false } = {}): Files => new Files({
  told: (news) => { if (news.isOld) old.push(news); else told.push(news) }, anew: (key) => anew.push(key), log: (line) => logged.push(line), now: () => NOW,
  every: (ms, act) => { expect(ms).toBe(LOOK_MS); look = act; return () => {} },
  followBySize, sizeMs: SIZE_MS,
  watcher: (options) => {
    const watcher = new Watcher({ ...options, openFile: (one) => { opened++; onOpen?.(); onOpen = undefined; return options.openFile(one) } })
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
  asked.clear()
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

  // As long as it was and the same just before its place: only its start tells of the one, only its number of the other.
  it.each([['was written anew with another first line', 0, false], ['gave its place to one with another line in its middle', 10, true]])('is read from its start when it %s', async (_, at, isReplaced) => {
    const before = lines('old', 20), other = [...before.with(at, line(`odd ${at}`)), line('more')]
    writeFileSync(path, before.join(''))
    await follow()
    told.length = 0
    writeFileSync(isReplaced ? `${path}.tmp` : path, other.join(''))
    if (isReplaced) renameSync(`${path}.tmp`, path)
    await untilTold(wordsOf(other))
    expect(anew).toEqual([KEY])
  })

  it('is read from its start when it is shorter than its place as it is looked at, and longer again as it is read', async () => {
    const before = lines('old', 20), other = [...before.with(10, line('odd 10')), line('more')]
    writeFileSync(path, before.join(''))
    await follow()
    told.length = 0
    const one: Asked = { calls: [], longest: 0, at: -1, then: () => {
      // All it is known by at its start is still there.
      truncateSync(path, Buffer.byteLength(before.slice(0, 8).join('')))
      // Once its size was asked for.
      one.at = 1
      one.then = () => writeFileSync(path, other.join(''))
    } }
    asked.set(path, one)
    appendFileSync(path, line('new'))
    await untilTold(wordsOf(other))
    expect(anew).toEqual([KEY])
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

  it('is asked for each thing once when it grew', async () => {
    writeFileSync(path, lines('old', 20).join(''))
    await follow()
    const one: Asked = { calls: [], longest: 0 }
    asked.set(path, one)
    appendFileSync(path, line('new'))
    await until(() => expect(one.calls.at(-1)).toBe('close'))
    expect(words().at(-1)).toBe('new')
    expect(one.calls).toEqual(['open', 'stat', 'read', 'read', 'close'])
  })

  it('is read at once up to 1 MB when it grew, and the rest in small blocks', async () => {
    writeFileSync(path, lines('old', 20).join(''))
    await follow()
    const one: Asked = { calls: [], longest: 0 }, more = lines('new', 1_400, 900)
    asked.set(path, one)
    appendFileSync(path, more.join(''))
    await untilTold(wordsOf([...lines('old', 20), ...more]))
    await until(() => expect(one.calls.at(-1)).toBe('close'))
    // The first 1 MB with what is before it, what the file begins with, and the small blocks after.
    const rest = Math.ceil((Buffer.byteLength(more.join('')) - 1024 * 1024) / (64 * 1024))
    expect(one.calls).toEqual(['open', 'stat', ...Array<string>(2 + rest).fill('read'), 'close'])
    expect(one.longest).toBeLessThanOrEqual(1024 * 1024 + 512)
  })

  it('is told by whole lines when it is written anew between the two reads of a growth past a block', async () => {
    // Its last block begins where the lines of before end, or the lines of before would not be asked for again.
    const some = lines('old', 2_000, 300), before = [...some, line('up to the block', 1024 * 1024 - 1_000 - Buffer.byteLength(some.join('')))], other = lines('another', 2_800, 377)
    writeFileSync(path, before.join(''))
    await follow()
    told.length = 0
    // The first of them has the lines, the second what the file begins with.
    asked.set(path, { calls: [], longest: 0, at: 2, then: () => writeFileSync(path, other.join('')) })
    appendFileSync(path, line('new', 5_000))
    await untilTold(wordsOf(other))
    expect(anew).toEqual([KEY])
  })

  // The first lines stay as they were in all but one: what a file begins with does not tell that the rest is another.
  describe.each<[string, (old: string[]) => string[], 'write' | 'rename' | 'cut' | 'append']>([
    ['a larger one takes its place', (old) => [...old.slice(0, old.length >> 1), ...lines('another', 60, 11)], 'rename'],
    ['a smaller one takes its place', (old) => [...old.slice(0, old.length >> 1), line('short')], 'rename'],
    ['another takes its place', () => lines('another', 60, 11), 'rename'],
    ['it is written anew, larger', (old) => [...old.slice(0, old.length >> 1), ...lines('another', 60, 11)], 'write'],
    ['it is written anew, smaller', (old) => [...old.slice(0, old.length >> 1), line('short')], 'write'],
    ['it is cut short', (old) => old.slice(0, old.length >> 1), 'cut'],
    ['it is added to', () => [line('added')], 'append'],
  ])('when %s while it is read', (_, make, how) => {
    // A file known by all that is before its place, and one longer than that. Windows refuses a rename over an open file.
    it.skipIf(process.platform === 'win32' && how === 'rename').each([2, 20])('is told as it is then, each line once, from %i lines on', async (count) => {
      const before = lines('old', count), then = make(before)
      const all = Array.from({ length: 10 }, (_, n) => ({ key: `step ${n - 1}`, path: join(folder, `file${n}`), one: { calls: [], longest: 0, at: n - 1 } as Asked }))
      const wordsOfOne = (key: string): string[] => wordsOf(told.filter((news) => news.key === key).map((news) => news.line))
      for (const { key, path, one } of all) {
        writeFileSync(path, before.join(''))
        await files.follow({ key, engine: 'claude', path })
        one.then = () => {
          if (how === 'append') appendFileSync(path, then.join(''))
          else if (how === 'cut') truncateSync(path, Buffer.byteLength(then.join('')))
          else if (how === 'write') writeFileSync(path, then.join(''))
          else { writeFileSync(`${path}.tmp`, then.join('')); renameSync(`${path}.tmp`, path) }
        }
        asked.set(path, one)
      }
      told.length = 0
      for (const { path } of all) appendFileSync(path, line('new'))
      // The line added first is told or not, as it was there when the file was read or was not.
      const isTold = (key: string, more: string[]): void => {
        const one = wordsOfOne(key)
        expect([key, ...one[0] === 'new' && how !== 'append' ? one.slice(1) : one]).toEqual([key, ...how === 'append' ? ['new'] : [], ...wordsOf(then), ...more])
      }
      // One with a number past the last call is only read.
      const isStepped = ({ one }: typeof all[number]): boolean => one.at === undefined
      await until(() => { for (const each of all) if (isStepped(each)) isTold(each.key, []); else expect(each.one.calls.at(-1)).toBe('close') })
      const stepped = all.filter(isStepped)
      expect(stepped.length).toBeGreaterThan(4)
      // Nothing of it comes again with what is written next.
      asked.clear()
      for (const { path } of stepped) appendFileSync(path, line('last'))
      await until(() => { look(); for (const { key } of stepped) expect(wordsOfOne(key).at(-1)).toBe('last') })
      for (const { key } of stepped) isTold(key, ['last'])
    })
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
  // Over 2 MB, so read in many parts, with a line over each border.
  writeFileSync(path, lines('long', 3_000, 900).join(''))
  const looked = vi.spyOn(Files.prototype as unknown as { lookAt(): Promise<void> }, 'lookAt')
  let parts = 0, moved = (): void => {}
  files = new Files({
    told: (news) => told.push(news), anew: (key) => anew.push(key), log: (text) => logged.push(text), now: () => NOW,
    every: (_, act) => { look = act; return () => {} },
    followBySize: false,
    watcher: (options) => {
      const watcher = new Watcher({ ...options, openFile: async (one) => {
        const handle = await options.openFile(one), read = handle.read.bind(handle) as (...args: unknown[]) => Promise<{ bytesRead: number }>
        handle.read = (async (...args: unknown[]) => {
          const result = await read(...args)
          // Half a line is held from the part before. This one waits until the look is over, or has moved the follower's place.
          if (result.bytesRead > 10_000 && ++parts === 2) {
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

/** As Windows has it of a file that is held open: heard of never, looked at by its size. */
const BY_SIZE = { followBySize: true, isDeaf: true }
const timer = (): unknown => (files as unknown as { timer?: unknown }).timer
const said = (): string[] => logged.filter((one) => one.startsWith('[chief]'))

describe.each([['heard of', {}], ['looked at by its size', BY_SIZE]])('a file that is %s, of an agent the events tell of', (_, how) => {
  let one: Asked
  /** The longest that a word waits: while it is gathered, or for the next look. */
  const most = 'isDeaf' in how ? SIZE_MS : 2_000
  const soon = 'isDeaf' in how ? SIZE_MS + 300 : 1_300
  /** At work, with nothing read since. */
  const atWork = async (): Promise<void> => {
    files = open(how)
    writeFileSync(path, lines('old', 20).join(''))
    await follow()
    files.standsAt(KEY, 'work')
    told.length = 0
    asked.set(path, one = { calls: [], longest: 0, looks: 0 })
  }
  const lateness = async (write: () => void, text: string): Promise<number> => {
    const at = performance.now()
    write()
    await until(() => expect(words().at(-1)).toBe(text))
    return performance.now() - at
  }
  const add = (text: string) => (): void => appendFileSync(path, line(text))

  it('is told the first line at once where it is heard of, and gathers the next for some seconds at most', async () => {
    await atWork()
    expect(await lateness(add('first'), 'first')).toBeLessThan(soon)
    const before = opened, written: number[] = [], late: number[] = []
    for (let n = 0; n < 30 || late.length < 30;) {
      if (n < 30) { add(`more ${n++}`)(); written.push(performance.now()) }
      await new Promise((done) => setTimeout(done, 100))
      while (late.length < told.length - 1) late.push(performance.now() - written[late.length])
    }
    expect(words()).toEqual(['first', ...Array.from({ length: 30 }, (_, n) => `more ${n}`)])
    expect(Math.max(...late)).toBeLessThan(most + 400)
    // Over three seconds and what is still gathered then: once in each time that a word waits.
    expect(opened - before).toBeLessThanOrEqual(Math.ceil((3_000 + most) / most) + 1)
  }, 20_000)

  it('is read at once when it is asked for, and once more a moment later', async () => {
    await atWork()
    await lateness(add('first'), 'first')
    const at = performance.now()
    add('asked')()
    await files.readNow(KEY)
    expect(words()).toEqual(['first', 'asked'])
    // Its state came before this line was there.
    await lateness(add('last'), 'last')
    expect(performance.now() - at).toBeLessThan(1_300)
    // With nothing new at that look, what comes is still told as soon as any other.
    await files.readNow(KEY)
    const looks = one.looks!
    await until(() => expect(one.looks).toBeGreaterThan(looks))
    expect(await lateness(add('and on'), 'and on')).toBeLessThan(most + 400)
  })

  it('is told whole at once when it was cut short after a quiet', async () => {
    await atWork()
    expect(await lateness(() => writeFileSync(path, line('cut') + line('to these')), 'to these')).toBeLessThan(soon)
    expect(words()).toEqual(['cut', 'to these'])
  })

  it('is read from its start when another took its place while its words were gathered', async () => {
    await atWork()
    await lateness(add('first'), 'first')
    writeFileSync(`${path}.tmp`, lines('another', 60).join(''))
    renameSync(`${path}.tmp`, path)
    await untilTold(['first', ...wordsOf(lines('another', 60))])
    expect(anew).toEqual([KEY])
  })

  it('is not said to be unheard for what was gathered', async () => {
    await atWork()
    await lateness(add('first'), 'first')
    add('second')()
    utimesSync(path, Date.now() / 1000 - 5, Date.now() / 1000 - 5)
    await untilTold(['first', 'second'])
    expect(said()).toEqual([])
  })

  it('has what was gathered read when it comes to rest', async () => {
    await atWork()
    await lateness(add('first'), 'first')
    add('second')()
    files.standsAt(KEY, 'rest')
    await untilTold(['first', 'second'])
  })

  it('has no timer left once it is left, or Listen is closed', async () => {
    for (const end of [() => files.leave(KEY), () => files.close()]) {
      await atWork()
      await lateness(add('first'), 'first')
      expect(timer()).toBeDefined()
      add('second')()
      await end()
      expect(timer()).toBeUndefined()
      expect(words()).toEqual(['first'])
      await files.close()
    }
  })
})

/** Only to be written to: its size is told, and no one opens it. Windows has no such mode, nor has root. */
const canShut = process.platform !== 'win32' && process.getuid?.() !== 0

describe.skipIf(!canShut).each([['heard of', {}], ['looked at by its size', BY_SIZE]])('a file that is %s and cannot be opened', (_, how) => {
  const isUnlooked = (stands: string): boolean => stands === 'rest' && 'isDeaf' in how
  const looksAt = (stands: string): void => { if (stands === 'rest') lookAtRest(); else look() }
  let one: Asked
  /** Followed, then shut, with a line more in it. */
  const shut = async (stands: 'untold' | 'work' | 'rest'): Promise<void> => {
    files = open(how)
    writeFileSync(path, line('one'))
    await follow()
    files.standsAt(KEY, stands)
    asked.set(path, one = { calls: [], longest: 0, tries: 0 })
    chmodSync(path, 0o200)
    appendFileSync(path, line('two'))
    if (isUnlooked(stands)) looksAt(stands)
  }
  const its = (): string[] => wordsOf(told.filter(({ key }) => key === KEY).map((news) => news.line))

  it.each(['untold', 'work', 'rest'] as const)('is told soon when it can be after the second try, its agent %s', async (stands) => {
    await shut(stands)
    await until(() => expect(one.tries).toBe(2))
    chmodSync(path, 0o600)
    const at = performance.now()
    await until(() => expect(its()).toEqual(['one', 'two']))
    expect(performance.now() - at).toBeLessThan(2_000)
  })

  it.each(['work', 'rest'] as const)('is waited for by whoever asks for it, its agent %s', async (stands) => {
    await shut(stands)
    const reading = files.readNow(KEY).then(its)
    await until(() => expect(one.tries).toBeGreaterThanOrEqual(2))
    chmodSync(path, 0o600)
    const at = performance.now()
    expect(await reading).toEqual(['one', 'two'])
    // Not only once the next words are gathered.
    expect(performance.now() - at).toBeLessThan(1_300)
  })

  it('is not waited for where it is left as it is tried', async () => {
    await shut('work')
    Object.assign(one, { at: -1, then: () => files.leave(KEY) })
    await files.readNow(KEY)
    expect(its()).toEqual(['one'])
  })

  it.each<[string, () => unknown]>([
    ['it was tried for the last time', () => {}],
    ['it is there no more', () => unlinkSync(path)],
    ['it is left', () => files.leave(KEY)],
    ['Listen is closed', () => files.close()],
  ])('is waited for no longer once %s', async (_, ends) => {
    await shut('work')
    const reading = files.readNow(KEY)
    await until(() => expect(one.tries).toBeGreaterThanOrEqual(1))
    await ends()
    await reading
    expect(one.tries).toBeLessThanOrEqual(5)
    expect(its()).toEqual(['one'])
  })

  it.each(['untold', 'work', 'rest'] as const)('is tried a few times as it is, then once a look and an ask, its agent %s', async (stands) => {
    await shut(stands)
    const other = join(folder, 'other')
    writeFileSync(other, '')
    await files.follow({ key: 'b', engine: 'claude', path: other })
    let marks = 0, before = 0
    /** How many tries more until none came for longer than there is between two: lines of another file come meanwhile. */
    const triesMore = async (): Promise<number> => {
      await until(() => expect(one.tries).toBeGreaterThan(before))
      for (let from = performance.now(), last = one.tries; performance.now() - from < 800;) {
        appendFileSync(other, line(`mark ${++marks}`))
        await until(() => expect(words().at(-1)).toBe(`mark ${marks}`))
        if (one.tries !== last) { from = performance.now(); last = one.tries }
      }
      const more = one.tries! - before
      before = one.tries!
      return more
    }
    const few = await triesMore()
    expect(few).toBeGreaterThanOrEqual(3)
    // The one that heard of it is the follower's.
    expect(few).toBeLessThanOrEqual('isDeaf' in how ? 3 : 4)
    // Heard of no more, it is watched anew, which tries it twice.
    looksAt(stands)
    expect(await triesMore()).toBeLessThanOrEqual('isDeaf' in how ? 1 : 2)
    await files.readNow(KEY)
    expect(await triesMore()).toBe(1)
    // Another state of it is tried as the first was. macOS cannot watch anew what cannot be opened: a look finds this one.
    appendFileSync(path, line('three'))
    if (isUnlooked(stands) || !('isDeaf' in how)) looksAt(stands)
    expect(await triesMore()).toBeLessThanOrEqual('isDeaf' in how ? 3 : 4)
    chmodSync(path, 0o600)
    looksAt(stands)
    await until(() => expect(its()).toEqual(['one', 'two', 'three']))
  }, 30_000)
})

it('is not read again and again for half a line that stands in it, looked at by its size', async () => {
  files = open(BY_SIZE)
  writeFileSync(path, line('one'))
  await follow()
  const read = vi.spyOn(files as unknown as { read(): Promise<void> }, 'read'), one: Asked = { calls: [], longest: 0, looks: 0 }
  asked.set(path, one)
  appendFileSync(path, line('two').slice(0, 40))
  await until(() => expect(one.looks).toBeGreaterThanOrEqual(3))
  // It grew, and is then as it was.
  expect(read.mock.calls.length).toBeLessThanOrEqual(3)
  appendFileSync(path, line('two').slice(40))
  await untilTold(['one', 'two'])
})

it('gathers nothing for a file that could not be read yet: Cursor\'s, at work, as it is written anew', async () => {
  files = open()
  const steps = lines('step', 9), one: Asked = { calls: [], longest: 0 }
  writeFileSync(path, steps.slice(0, 8).join(''))
  await files.follow({ key: KEY, engine: 'cursor', path })
  files.standsAt(KEY, 'work')
  await until(() => expect(timer()).toBeUndefined())
  asked.set(path, one)
  writeFileSync(path, steps[0])
  await until(() => expect(one.calls.at(-1)).toBe('close'))
  const at = performance.now()
  // More than once: a write within 50 ms of the one before is told to nobody.
  await vi.waitFor(() => { if (words().length < 9) { writeFileSync(path, steps.join('')); throw new Error('not told yet') } }, { timeout: 15_000, interval: 200 })
  expect(performance.now() - at).toBeLessThan(1_300)
  expect(words()).toEqual(wordsOf(steps))
})

it('wakes for nothing while its files are heard of and quiet', async () => {
  files = open()
  writeFileSync(path, line('one'))
  await follow()
  await until(() => expect(timer()).toBeUndefined())
  files.standsAt(KEY, 'work')
  expect(timer()).toBeUndefined()
})

describe('files looked at by their size', () => {
  beforeEach(() => { files = open(BY_SIZE) })
  const make = async (key: string): Promise<{ path: string; one: Asked }> => {
    const path = join(folder, key), one: Asked = { calls: [], longest: 0, looks: 0 }
    writeFileSync(path, line(`${key} 0`))
    await files.follow({ key, engine: 'claude', path })
    asked.set(path, one)
    return { path, one }
  }

  it('are looked at by what the events say of the agent', async () => {
    const rest = await make('rest'), work = await make('work'), untold = await make('untold'), quiet = await make('quiet')
    appendFileSync(untold.path, line('to the untold'))
    await until(() => expect(words().at(-1)).toBe('to the untold'))
    files.standsAt('rest', 'rest')
    files.standsAt('work', 'work')
    // Past the look that was to come as it came to rest.
    await until(() => expect(work.one.looks).toBeGreaterThanOrEqual(3))
    const before = [rest, work, untold, quiet].map(({ one }) => one.looks!), from = performance.now()
    await until(() => expect(work.one.looks! - before[1]).toBeGreaterThanOrEqual(2))
    // Once in some seconds, written to or not.
    expect(performance.now() - from).toBeGreaterThan(SIZE_MS)
    for (const [i, { one }] of [[2, untold], [3, quiet]] as const) expect(one.looks! - before[i]).toBeLessThanOrEqual(3)
    expect(rest.one.looks! - before[0]).toBe(0)
    appendFileSync(rest.path, line('at rest'))
    lookAtRest()
    await until(() => expect(words().at(-1)).toBe('at rest'))
    // The events stop coming.
    files.standsAt('rest', 'untold')
    appendFileSync(rest.path, line('untold'))
    // A file that is held open may be given its time only later.
    utimesSync(rest.path, Date.now() / 1000 - 5, Date.now() / 1000 - 5)
    await until(() => expect(words().at(-1)).toBe('untold'))
    expect(said()).toEqual([])
  })

  it('are looked at from the first on, also one that is empty then', async () => {
    writeFileSync(path, '')
    await follow()
    appendFileSync(path, line('one'))
    await untilTold(['one'])
  })

  it('are looked at 64 at a time, each in its turn', async () => {
    const all: Array<{ one: Asked }> = []
    for (let n = 0; n < 300; n++) all.push(await make(`many ${n}`))
    const own = files as unknown as { tick(): void; lookAt(): Promise<void> }, looked = vi.spyOn(own, 'lookAt'), tick = own.tick.bind(files), each: Array<{ at: number; looks: number }> = []
    own.tick = () => { const at = performance.now(), before = looked.mock.calls.length; tick(); each.push({ at, looks: looked.mock.calls.length - before }) }
    const before = all.map(({ one }) => one.looks!)
    await until(() => { for (const [i, { one }] of all.entries()) expect(one.looks! - before[i]).toBeGreaterThanOrEqual(2) })
    expect(Math.max(...each.map(({ looks }) => looks))).toBe(64)
    // More than one tick takes: the next comes no sooner than any other.
    each.forEach(({ at, looks }, i) => { if (looks === 64 && i + 1 < each.length) expect(each[i + 1].at - at).toBeGreaterThan(245) })
  })

  // Just so many were due at a tick that came late, and more a moment after it: two heaps came together.
  it('are looked at 64 at a time, also when no more than that are due and others soon after', async () => {
    for (let n = 0; n < 128; n++) await make(`many ${n}`)
    const own = files as unknown as { tick(): void; lookAt(): Promise<void>; arm(): void; byKey: Map<string, { due: number }> }
    const looked = vi.spyOn(own, 'lookAt').mockResolvedValue(), tick = own.tick.bind(files), each: Array<{ at: number; looks: number }> = []
    own.tick = () => { const at = performance.now(), before = looked.mock.calls.length; tick(); each.push({ at, looks: looked.mock.calls.length - before }) }
    const now = performance.now()
    ;[...own.byKey.values()].forEach((one, i) => { one.due = now + (i < 64 ? 20 : 60) })
    own.arm()
    await until(() => expect(looked).toHaveBeenCalledTimes(128))
    // A timer may come a hair before they are due: that tick looks at none, and comes again at once.
    const [first, next] = each.filter(({ looks }) => looks)
    expect([first.looks, next.looks]).toEqual([64, 64])
    expect(next.at - first.at).toBeGreaterThan(245)
  })
})

describe('a file nobody tells of', () => {
  beforeEach(() => { files = open({ isDeaf: true }) })
  /** Written a while ago, and not heard since. */
  const old = (): void => utimesSync(path, Date.now() / 1000 - 5, Date.now() / 1000 - 5)

  it('is looked at every 10 s, and the log says it once, with the engine\'s name', async () => {
    writeFileSync(path, line('one'))
    await follow()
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

  // The daemon tells of a turn that begins, and its words are read as it ends: only a file at work can lose words for long (2026-12-31).
  it('is looked at every 10 s while its agent is at work, and every five minutes at rest', async () => {
    writeFileSync(path, line('one'))
    await follow()
    const one: Asked = { calls: [], longest: 0, looks: 0 }
    asked.set(path, one)
    files.standsAt(KEY, 'rest')
    for (let n = 1; n < REST_LOOKS; n++) look()
    expect(one.looks).toBe(0)
    look()
    await until(() => expect(one.looks).toBe(1))
    expect(REST_LOOKS * LOOK_MS).toBe(300_000)
    files.standsAt(KEY, 'work')
    appendFileSync(path, line('two'))
    old()
    look()
    await untilTold(['one', 'two'])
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

  it.skipIf(!process.getuid)('of another user is not told, also where one took the place of the person\'s own, and that is said once', async () => {
    writeFileSync(path, line('one'))
    await follow()
    expect(words()).toEqual(['one'])
    // To this process every file here is another's now.
    const user = vi.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1)
    const other = `${path}.other`
    writeFileSync(other, line('of another'))
    await files.follow({ key: 'other', engine: 'claude', path: other })
    expect(words()).toEqual(['one'])
    rmSync(path)
    writeFileSync(path, line('two'))
    for (let i = 0; i < 3; i++) { look(); await files.readNow(KEY) }
    expect(words()).toEqual(['one'])
    expect(logged.filter((one) => one.startsWith('[chief]'))).toEqual(['[chief] listen: a conversation of claude is another user\'s · it is not read'])
    // And then it is neither opened nor told of, still or written to.
    const before = [opened, logged.length]
    for (let i = 0; i < 5; i++) { appendFileSync(path, line('more')); look(); await files.readNow(KEY) }
    expect([opened, logged.length]).toEqual(before)
    rmSync(path)
    writeFileSync(path, line('two'))
    user.mockRestore()
    await until(() => { look(); expect(words()).toEqual(expect.arrayContaining(['one', 'two', 'of another'])) })
  })

  it.skipIf(!process.getuid)('is waited for by whoever asks for it, once it is this user\'s again', async () => {
    writeFileSync(path, line('one'))
    await follow()
    const user = vi.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1)
    look()
    await until(() => expect(logged.filter((one) => one.includes('another user'))).toHaveLength(1))
    user.mockRestore()
    appendFileSync(path, line('two'))
    await files.readNow(KEY)
    expect(words()).toEqual(['one', 'two'])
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
