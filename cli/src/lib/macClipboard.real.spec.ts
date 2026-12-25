/**
 * A Mac's clipboard says whether it is still ours, proved with the real `osascript` on a pasteboard of this run's own (#6162).
 * The person's own clipboard is never read or written: [write] is the only call of copyPictureOnMac here, and it always names
 * [board]; the stranger knows no other either.
 *
 * What this can't show: Ctrl+V in an agent reads the general pasteboard, and a user with no window session has none. The first
 * is proved on a Mac nobody uses (e2e/pictureClipboardMac.e2e.ts), the second by no test.
 *
 * No GitHub job runs the CLI's specs on a Mac: a run by hand is the proof. `--reporter=verbose` prints its numbers.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { clipboardTurn } from './clipboardTurn.js'
import { copyPictureOnMac, type MacCopy } from './macClipboard.js'

const board = `harness-proof-${randomUUID()}`

/** Somebody else, who copies words to the pasteboard named: `copy <ms>` every 2 ms for so long, once at least, and says how
 *  often; `types` says what lies there. The end of its stdin ends it, and the pasteboard with it. */
const STRANGER = `
ObjC.import('AppKit')
function run(argv) {
  const say = (word) => { $.NSFileHandle.fileHandleWithStandardOutput.writeData($(word + '\\n').dataUsingEncoding($.NSUTF8StringEncoding)) }
  const board = $.NSPasteboard.pasteboardWithName(argv[0])
  const stdin = $.NSFileHandle.fileHandleWithStandardInput
  say('ready')
  for (let line = stdin.availableData; Number(line.length) > 0; line = stdin.availableData) {
    const [command, ms] = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(line, $.NSUTF8StringEncoding)).trim().split(' ')
    if (command === 'types') { say(JSON.stringify(ObjC.deepUnwrap(board.types) || [])); continue }
    const over = Date.now() + Number(ms)
    let copies = 0
    do {
      board.clearContents
      board.setStringForType('words of somebody else', 'public.utf8-plain-text')
      copies++
      $.NSThread.sleepForTimeInterval(0.002)
    } while (Date.now() < over)
    say(String(copies))
  }
  board.releaseGlobally
}`

/** The smallest PNG there is. */
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
/** As large as a picture may be: the longer its write takes, the more falls in between. */
const PICTURE_BYTES = 8 * 1024 * 1024

/** How long [work] took goes into [times]. */
async function timed<T>(times: number[], work: () => Promise<T>): Promise<T> {
  const begun = performance.now()
  const result = await work()
  times.push(performance.now() - begun)
  return result
}
const spread = (times: readonly number[]): string => {
  const sorted = [...times].sort((a, b) => a - b)
  return `p50 ${sorted[Math.floor(sorted.length / 2)]!.toFixed(1)} ms, longest ${sorted.at(-1)!.toFixed(1)} ms`
}

describe.runIf(process.platform === 'darwin')('a Mac\'s clipboard, on a pasteboard of its own', () => {
  let picture: string, small: string, stranger: ChildProcess, strangerEnded: Promise<unknown>, words: AsyncIterator<string>
  const copies: Array<Extract<MacCopy, { state: 'written' }>> = []

  const ask = async (command: string): Promise<string> => {
    stranger.stdin!.write(`${command}\n`)
    return (await words.next()).value as string
  }
  const types = async () => JSON.parse(await ask('types')) as string[]

  /** Our own write. */
  const write = async (): Promise<MacCopy> => {
    const copy = await copyPictureOnMac(picture, board)
    if (copy.state === 'written') copies.push(copy)
    return copy
  }
  const written = async () => {
    const copy = await write()
    if (copy.state !== 'written') throw new Error(`not written: ${copy.reason}`)
    return copy
  }
  /** Our own tools still running, by pid: [of]'s children that have [board] among their arguments, but the stranger. */
  const tools = (of = process.pid): number[] => {
    try {
      return execFileSync('pgrep', ['-P', String(of), '-f', board], { encoding: 'utf8' })
        .split('\n').filter(Boolean).map(Number).filter((pid) => pid !== stranger.pid)
    } catch (error) {
      if ((error as { status?: number }).status === 1) return [] // its word for none
      throw error
    }
  }
  /** By itself: done() ends a tool by force only after 2 s. */
  const noToolLeft = () => vi.waitFor(() => expect(tools()).toEqual([]), { timeout: 1_900 })

  beforeAll(async () => {
    const folder = mkdtempSync(join(tmpdir(), 'mac-clipboard-'))
    picture = join(folder, 'picture.png')
    small = join(folder, 'small.png')
    const pixel = Buffer.from(PIXEL, 'base64'), png = Buffer.alloc(PICTURE_BYTES)
    pixel.copy(png)
    writeFileSync(picture, png)
    writeFileSync(small, pixel)
    stranger = spawn('osascript', ['-l', 'JavaScript', '-e', STRANGER, board], { stdio: ['pipe', 'pipe', 'inherit'] })
    strangerEnded = once(stranger, 'exit')
    words = createInterface({ input: stranger.stdout! })[Symbol.asyncIterator]()
    expect((await words.next()).value).toBe('ready')
  })
  afterEach(async () => {
    for (const copy of copies.splice(0)) copy.done()
    await noToolLeft()
  })
  afterAll(async () => {
    stranger.stdin!.end()
    await strangerEnded
  })

  it('its own write is still its own, asked twice', async () => {
    const copy = await written()
    expect([await copy.stillOurs(), await copy.stillOurs()]).toEqual([true, true])
    expect(await types()).toContain('public.png') // and there for others to take
  })

  it('a stranger copies after the write: not ours', async () => {
    const copy = await written()
    await ask('copy 0')
    expect(await copy.stillOurs()).toBe(false)
  })

  it('a stranger copies between the clear and the picture: not written, or not ours', async ({ annotate }) => {
    let between = 0, kept = 0, strangers = 0
    for (let run = 1; run <= 50; run++) {
      const copying = ask(`copy ${8 * run}`)
      const copy = await write()
      strangers += Number(await copying)
      if (copy.state !== 'written') {
        expect(copy).toEqual({ state: 'failed', reason: 'other' })
        between++
        continue
      }
      if (await copy.stillOurs()) {
        kept++
        // AppKit names a PNG by its older name and as a TIFF too; words have none of those.
        const there = await types()
        expect(there).toContain('public.png')
        expect(there).not.toContain('public.utf8-plain-text')
      }
      copy.done()
    }
    await annotate(`a copy in between in ${between} of 50 runs, after the write in ${50 - between - kept}, before it in ${kept}; ${strangers} copies in all`)
    expect(between).toBeGreaterThan(0)
  }, 180_000)

  // With a small picture and three writers at once, about one write in 65 met a copy in that very moment: 4 to 11 in 12 s.
  it('a stranger copies in the moment of the clear: never told as a user with no clipboard', async ({ annotate }) => {
    const ends: Record<string, number> = {}
    let over = false
    const copying = ask('copy 20000').finally(() => { over = true })
    const writer = async (): Promise<void> => {
      while (!over) {
        const copy = await copyPictureOnMac(small, board)
        ends[copy.state] = (ends[copy.state] ?? 0) + 1
        if (copy.state === 'written') copy.done()
      }
    }
    await Promise.all([writer(), writer(), writer()])
    await annotate(`${await copying} copies in all; our writes: ${JSON.stringify(ends)}`)
    expect(ends.failed).toBeGreaterThan(0)
    expect(ends.empty ?? 0).toBe(0)
  }, 40_000)

  it('a second write of ours ends the first: only the last is ours', async () => {
    const first = await written(), second = await written()
    expect([await first.stillOurs(), await second.stillOurs()]).toEqual([false, true])
  })

  it('the tool is killed: not ours within 2 s, and nothing hangs', async () => {
    const copy = await written()
    const running = tools()
    expect(running).toHaveLength(1)
    process.kill(running[0]!, 'SIGKILL')
    const begun = performance.now()
    expect(await copy.stillOurs()).toBe(false)
    expect(performance.now() - begun).toBeLessThan(2_000)
  })

  it('the daemon is killed: its tool ends by itself', async () => {
    const script = `const { copyPictureOnMac } = await import(${JSON.stringify(new URL('./macClipboard.ts', import.meta.url).href)})
      console.log((await copyPictureOnMac(${JSON.stringify(small)}, ${JSON.stringify(board)})).state)
      setInterval(() => {}, 1_000)`
    const daemon = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', script],
      { cwd: fileURLToPath(new URL('../..', import.meta.url)), stdio: ['ignore', 'pipe', 'inherit'] })
    const ended = once(daemon, 'exit')
    try {
      const [said] = await once(daemon.stdout!, 'data')
      expect(String(said)).toBe('written\n')
      const [tool, ...more] = tools(daemon.pid)
      expect(more).toEqual([])
      daemon.kill('SIGKILL')
      await ended
      await vi.waitFor(() => expect(() => process.kill(tool!, 0)).toThrow('ESRCH'), { timeout: 5_000 })
    } finally { daemon.kill('SIGKILL') }
  }, 20_000)

  it('three writers at once, each in its turn: every one is ours at its end', async ({ annotate }) => {
    const writes: number[] = [], questions: number[] = []
    const one = async (): Promise<boolean> => {
      const copy = await timed(writes, write)
      if (copy.state !== 'written') return false
      const ours = await timed(questions, copy.stillOurs)
      copy.done()
      return ours
    }
    const rounds = async (writer: () => Promise<boolean | null>) => {
      const all: Array<Array<boolean | null>> = []
      for (let round = 0; round < 20; round++) all.push(await Promise.all([writer(), writer(), writer()]))
      return all
    }
    const inTurn = await rounds(() => clipboardTurn(one, { until: performance.now() + 60_000 }))
    await annotate(`60 in turn: the write ${spread(writes)}; "still ours?" ${spread(questions)}`)
    expect(inTurn.flat()).toEqual(Array(60).fill(true))
    const lost = (await rounds(one)).filter((round) => round.includes(false)).length
    await annotate(`without turns ${lost} of 20 rounds lost one`)
    expect(lost).toBeGreaterThan(0)
  }, 180_000)

  it('leaves no osascript behind after done()', async () => {
    const copy = await written()
    expect(tools()).toHaveLength(1)
    copy.done()
    await noToolLeft()
  })
})
