/**
 * What the daemon makes of the Mac's clipboard tool, on every system: the tool is a stand-in the test drives, and the clock is
 * faked. No program runs here. macClipboard.real.spec.ts has the real tool.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyPictureOnMac, type MacCopy } from './macClipboard.js'

vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawn: vi.fn(),
}))

/** No such file, so that even a real tool would leave every clipboard as it is. */
const PICTURE = '/no/such/folder/picture.png'
const BOARD = 'harness-stand-in'

/** The next tool started, driven by the test. */
function tool() {
  const pipe = () => Object.assign(new PassThrough(), { unref: vi.fn() })
  const stdin = pipe(), stdout = pipe()
  const child = Object.assign(new EventEmitter(), { stdin, stdout, kill: vi.fn(), unref: vi.fn() })
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ChildProcess)
  let asked = ''
  stdin.on('data', (chunk) => { asked += String(chunk) })
  return {
    child,
    says: (word: string) => { stdout.write(`${word}\n`) },
    /** How many questions it was asked. */
    asked: () => asked.split('\n').length - 1,
    exits: () => { child.emit('exit', 0, null) },
    /** As Node has it: `close` comes after `exit`, once what the tool said is read. */
    ends: async () => { child.emit('exit', 0, null); stdout.end(); await heard(); child.emit('close', 0, null) },
  }
}
/** What was said so far has been read. */
const heard = () => vi.advanceTimersByTimeAsync(0)

/** A write that went in, and its tool. */
async function written() {
  const started = tool()
  const copying = copyPictureOnMac(PICTURE, BOARD)
  started.says('held')
  const copy = await copying
  expect(copy.state).toBe('written')
  return { ...started, copy: copy as Extract<MacCopy, { state: 'written' }> }
}

/** The tool's own script, run by Node on a clipboard the test plays: whether that [took] our picture, and what lies there and its
 *  count by the ms the script has waited. What it says, and how long it waited for that. */
function played({ took = false, types, count }: { took?: boolean; types(ms: number): string[]; count(ms: number): number }) {
  tool()
  void copyPictureOnMac(PICTURE, BOARD)
  const script = vi.mocked(spawn).mock.calls[0]![1][3]!
  let ms = 0
  const said: string[] = []
  const board = {
    clearContents: '7', // AppKit's numbers come as strings
    setDataForType: () => took,
    get types() { return types(ms) },
    get changeCount() { return String(count(ms)) },
  }
  const $ = Object.assign((text: string) => ({ dataUsingEncoding: () => text }), {
    NSData: { dataWithContentsOfFile: () => ({ isNil: () => false }) },
    NSFileHandle: {
      fileHandleWithStandardOutput: { writeData: (text: string) => { said.push(text.trim()) } },
      fileHandleWithStandardInput: { availableData: { length: '0' } },
    },
    NSPasteboard: { pasteboardWithName: () => board },
    NSThread: { sleepForTimeInterval: (seconds: number) => { ms += seconds * 1_000 } },
  })
  const ObjC = { import: () => {}, deepUnwrap: (value: unknown) => value }
  runInNewContext(`${script}\nrun(argv)`, { $, ObjC, argv: [PICTURE, BOARD] }, { timeout: 1_000 })
  return { said, ms }
}

describe('copyPictureOnMac', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); vi.mocked(spawn).mockReset() })

  // `clearContents` may answer the count of a copy that came right behind it, and our picture is refused there.
  describe('our picture did not go in, and the count reads as ours', () => {
    const theirs = ['public.utf8-plain-text']
    it.each([
      ['somebody\'s words lie there', () => theirs, () => 7],
      ['somebody\'s words come late', (ms: number) => ms >= 150 ? theirs : [], () => 7],
      ['somebody\'s picture lies there', () => ['public.png'], () => 7],
      ['the count moves on', () => [], (ms: number) => ms >= 150 ? 8 : 7],
    ])('%s: another\'s copy', (_what, types, count) => {
      const { said, ms } = played({ types, count })
      expect(said).toEqual(['other'])
      expect(ms).toBeLessThanOrEqual(150)
    })

    it('nothing lies there for 200 ms: this user has no clipboard', () => {
      expect(played({ types: () => [], count: () => 7 })).toEqual({ said: ['empty'], ms: 200 })
    })
  })

  it('our picture went in: said at once', () => {
    expect(played({ took: true, types: () => ['public.png'], count: () => 7 })).toEqual({ said: ['held'], ms: 0 })
  })

  it.each(['no_file', 'other', 'empty'])('%s: its state and fixed reason, no tool left', async (word) => {
    const { child, says } = tool()
    const copying = copyPictureOnMac(PICTURE, BOARD)
    says(word)
    expect(await copying).toEqual({ state: word === 'empty' ? 'empty' : 'failed', reason: word })
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
  })

  // The tool says why and ends in one go, and Node may tell its exit before its last word is read.
  it('its last word counts though its exit is heard first', async () => {
    const { exits, says, ends } = tool()
    const copying = copyPictureOnMac(PICTURE, BOARD)
    exits()
    await heard()
    says('empty')
    await ends()
    expect(await copying).toEqual({ state: 'empty', reason: 'empty' })
  })

  it('a word that comes in two pieces is one word', async () => {
    const { child } = tool()
    const copying = copyPictureOnMac(PICTURE, BOARD)
    child.stdout.write('he')
    await heard()
    child.stdout.write('ld\n')
    expect(await copying).toMatchObject({ state: 'written' })
  })

  it('no word in 5 s: failed, the tool ended', async () => {
    const { child } = tool()
    const ended = vi.fn()
    void copyPictureOnMac(PICTURE, BOARD).then(ended)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(ended).not.toHaveBeenCalled()
    expect(child.kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(ended).toHaveBeenCalledExactlyOnceWith({ state: 'failed', reason: 'timed_out' })
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
  })

  it('it ends without a word of its own: failed, and what it printed is not the reason', async () => {
    const { says, ends } = tool()
    const copying = copyPictureOnMac(PICTURE, BOARD)
    says(`execution error: ${PICTURE}`)
    await ends()
    expect(await copying).toEqual({ state: 'failed', reason: 'ended' })
  })

  it('it cannot be started: failed', async () => {
    const { child } = tool()
    const copying = copyPictureOnMac(PICTURE, BOARD)
    child.emit('error', new Error('spawn osascript ENOENT'))
    expect(await copying).toEqual({ state: 'failed', reason: 'ended' })
  })

  // Node gives a child no pipes at all where the process is out of files (EMFILE), and tells the error after.
  it('it cannot be started and has no pipes: failed', async () => {
    const child = Object.assign(new EventEmitter(), { kill: vi.fn(), unref: vi.fn() })
    vi.mocked(spawn).mockReturnValueOnce(child as unknown as ChildProcess)
    const copying = copyPictureOnMac(PICTURE, BOARD)
    child.emit('error', new Error('spawn osascript EMFILE'))
    expect(await copying).toEqual({ state: 'failed', reason: 'ended' })
  })

  it('the start itself throws: failed', async () => {
    vi.mocked(spawn).mockImplementationOnce(() => { throw new Error('spawn ENOMEM') })
    expect(await copyPictureOnMac(PICTURE, BOARD)).toEqual({ state: 'failed', reason: 'ended' })
  })

  it('it is let go once it holds the clipboard, and not before: the daemon can end beside it', async () => {
    const { child, says } = tool()
    const copying = copyPictureOnMac(PICTURE, BOARD)
    const letGo = [child.unref, child.stdin.unref, child.stdout.unref]
    for (const unref of letGo) expect(unref).not.toHaveBeenCalled()
    says('held')
    await copying
    for (const unref of letGo) expect(unref).toHaveBeenCalledOnce()
  })

  it('asked with no answer in 2 s: false, and the late answer is not the next one\'s', async () => {
    const { copy, says, asked } = await written()
    const answered = vi.fn()
    void copy.stillOurs().then(answered)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(answered).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(answered).toHaveBeenCalledExactlyOnceWith(false)
    says('ours')
    await heard()
    expect(await copy.stillOurs()).toBe(false)
    expect(asked()).toBe(1)
  })

  it('two questions at once go one after the other', async () => {
    const { copy, says, asked } = await written()
    const first = copy.stillOurs(), second = copy.stillOurs()
    await heard()
    expect(asked()).toBe(1)
    says('ours')
    expect(await first).toBe(true)
    await heard()
    expect(asked()).toBe(2)
    says('other')
    expect(await second).toBe(false)
  })

  it('somebody else copied: not ours, and it stays so without another question', async () => {
    const { copy, says, asked } = await written()
    const first = copy.stillOurs()
    await heard()
    says('other')
    expect(await first).toBe(false)
    expect(await copy.stillOurs()).toBe(false)
    expect(asked()).toBe(1)
  })

  it('the tool ends while it is asked: not ours at once, and from then on', async () => {
    const { copy, child, ends } = await written()
    const first = copy.stillOurs()
    await heard()
    // A tool that has just ended takes no more: the write says so on the pipe, which nobody waits for.
    child.stdin.emit('error', new Error('write EPIPE'))
    await ends()
    expect(await first).toBe(false)
    expect(await copy.stillOurs()).toBe(false)
  })

  it('the tool ended before it is asked: not ours at once', async () => {
    const { copy, ends } = await written()
    await ends()
    expect(await copy.stillOurs()).toBe(false)
  })

  it('done() closes its stdin; one still there 2 s later is ended by its handle', async () => {
    const { copy, child } = await written()
    copy.done()
    expect(child.stdin.writableEnded).toBe(true)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(child.kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
  })

  it('the board\'s name is an argument, and absent for the general one', async () => {
    tool()
    void copyPictureOnMac(PICTURE, BOARD)
    tool()
    void copyPictureOnMac(PICTURE)
    const [named, general] = vi.mocked(spawn).mock.calls as unknown as Array<[string, string[], unknown]>
    const script = named![1][3]!
    expect(named).toEqual(['osascript', ['-l', 'JavaScript', '-e', script, PICTURE, BOARD], { stdio: ['pipe', 'pipe', 'ignore'] }])
    expect(general).toEqual(['osascript', ['-l', 'JavaScript', '-e', script, PICTURE], { stdio: ['pipe', 'pipe', 'ignore'] }])
    expect(script).not.toContain(PICTURE)
    expect(script).not.toContain(BOARD)
  })
})
