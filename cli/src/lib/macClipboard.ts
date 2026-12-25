/**
 * A picture on a Mac's clipboard, and whether the clipboard is still ours (#6162). A Mac counts who took its clipboard: the
 * count that came with our own write is still the count for as long as nobody else has copied. So one run of `osascript`,
 * which ships with the OS, writes the picture, says so, and stays to be asked. It never reads what somebody copied.
 */
import { spawn, type ChildProcess } from 'node:child_process'

export type MacCopy =
  | { state: 'written'; stillOurs(): Promise<boolean>; done(): void }
  /** `empty`: the write worked and nothing lies there, as for a user with no window session (#5085). */
  | { state: 'empty' | 'failed'; reason: string }

/** The path and the pasteboard's name are its arguments, never put into it. `clearContents` answers the count of our own
 *  ownership, and nothing else is ever taken for it: a second read would leave a gap for somebody's copy to hide in.
 *  AppKit's numbers come as strings here. What lies there is asked for its types, never its data, and the count comes after
 *  that: a copy between the two read as `empty`, which says that this user has no clipboard.
 *
 *  `clearContents` itself can answer the count of a copy that came right behind it, about once in 65 writes against somebody
 *  who copied every 2 ms: the count reads as ours, and our picture was refused each time. Whoever copies clears first and puts
 *  second, so for 200 ms it looks whether something comes to lie there or the count moves on: another's copy, which showed
 *  within 3 ms. It doesn't clear again, which would wipe that copy. Somebody who only clears in that moment, as a password
 *  manager does, still reads as `empty`.
 *
 *  Then it waits for a line on its stdin and answers each with a word, until its stdin ends. */
const SCRIPT = `
ObjC.import('AppKit')
function run(argv) {
  const say = (word) => { $.NSFileHandle.fileHandleWithStandardOutput.writeData($(word + '\\n').dataUsingEncoding($.NSUTF8StringEncoding)) }
  const png = $.NSData.dataWithContentsOfFile(argv[0])
  if (png.isNil()) { say('no_file'); return }
  const board = argv.length > 1 ? $.NSPasteboard.pasteboardWithName(argv[1]) : $.NSPasteboard.generalPasteboard
  const own = Number(board.clearContents)
  const ours = () => Number(board.changeCount) === own
  const set = board.setDataForType(png, 'public.png')
  const types = () => ObjC.deepUnwrap(board.types) || []
  const there = types().includes('public.png')
  if (!ours()) { say('other'); return }
  if (!set || !there) {
    const nothing = () => types().length === 0 && ours()
    for (let looks = 0; looks < 40 && nothing(); looks++) $.NSThread.sleepForTimeInterval(0.005)
    say(nothing() ? 'empty' : 'other')
    return
  }
  say('held')
  const asked = $.NSFileHandle.fileHandleWithStandardInput
  while (Number(asked.availableData.length) > 0) say(ours() ? 'ours' : 'other')
}`
/** All it ever says. Anything else on its output is none of ours and goes nowhere. */
const WORDS = new Set(['no_file', 'other', 'empty', 'held', 'ours'])

const WRITE_MS = 5_000
const ANSWER_MS = 2_000
const END_MS = 2_000

/** Puts the PNG at [path] on the clipboard. [board]: a pasteboard's name; absent, the general one. Tests always name one. */
export async function copyPictureOnMac(path: string, board?: string): Promise<MacCopy> {
  let tool: ChildProcess
  try {
    // Only a name left out means the general one: an empty name by mistake must not write to the person's clipboard.
    const named = board === undefined ? [] : [board]
    tool = spawn('osascript', ['-l', 'JavaScript', '-e', SCRIPT, path, ...named], { stdio: ['pipe', 'pipe', 'ignore'] })
  } catch {
    return { state: 'failed', reason: 'ended' }
  }
  let ended = false, said = ''
  let answer: ((word: string) => void) | undefined
  /** Its next word: `timed_out` where none came within [ms], `ended` once it is gone. */
  const nextWord = (ms: number): Promise<string> => new Promise((resolve) => {
    if (ended) { resolve('ended'); return }
    const timer = setTimeout(() => answer?.('timed_out'), ms)
    answer = (word) => { answer = undefined; clearTimeout(timer); resolve(word) }
  })
  const gone = () => { ended = true; answer?.('ended') }
  tool.on('error', gone)
  // `close`, not `exit`: it says why and ends in one go, and its last word may be read after its exit.
  tool.on('close', gone)
  tool.stdin?.on('error', () => { /* EPIPE: it has ended, which `close` says */ })
  tool.stdout?.on('data', (chunk) => {
    const lines = (said + String(chunk)).split('\n')
    said = lines.pop()!
    for (const line of lines) if (WORDS.has(line)) answer?.(line)
  })

  const first = await nextWord(WRITE_MS)
  if (first !== 'held') {
    tool.kill('SIGKILL')
    return { state: first === 'empty' ? 'empty' : 'failed', reason: first }
  }
  // It holds nothing the daemon has to wait for: it ends as its stdin does, and that ends with the daemon. The pipes are
  // sockets of their own to Node, which its types don't say.
  type Unrefable = { unref(): void }
  ;(tool.stdin as unknown as Unrefable).unref()
  ;(tool.stdout as unknown as Unrefable).unref()
  tool.unref()

  let ours = true
  let last = Promise.resolve(true)
  const ask = async (): Promise<boolean> => {
    if (!ours) return false
    tool.stdin!.write('\n')
    // A word that comes after its time is nobody's: from then on nothing is asked any more.
    ours = await nextWord(ANSWER_MS) === 'ours'
    return ours
  }
  return {
    state: 'written',
    // One question at a time: two lines at once would be read as one.
    stillOurs: () => (last = last.then(ask)),
    done: () => {
      tool.stdin!.end()
      setTimeout(() => tool.kill('SIGKILL'), END_MS).unref()
    },
  }
}
