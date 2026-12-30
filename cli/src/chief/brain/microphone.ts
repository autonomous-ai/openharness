/**
 * Whether another app has the computer's microphone (chief.md, "Quiet"): Chief begins nothing by itself while somebody is in a
 * call or dictating, and a talk that is on is over as another app takes it. Looked at once as it would begin, and then only while
 * a talk is on: Chief at rest never polls it.
 *
 * On a Mac, CoreAudio's "running somewhere" of the default input, read by osascript: no permission is asked and nothing is
 * opened, 0.11 s a look (measured 2026-12-30: it turns 14 to 25 ms after an app takes or frees it; AVFoundation's
 * isInUseByAnotherApplication stayed false all along). In a talk one osascript stays and looks every half second: its first word
 * after 0.26 s, 0.4 % of a core, 16 to 21 MB, and none is left once Chief is gone, however it went (measured 2026-12-30). The Pro's
 * microphone is the Pro's: it never shows here.
 * Elsewhere it is not known until it is measured there. End to end, HARNESSD_TEST_MICROPHONE_FILE stands in for the
 * microphone: "held" in it is an app at it, anything else or no file is none, and the real one is never looked at.
 */
import { execFile, spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { harnessdEnv } from '../../lib/harnessdEnv.js'

const LOOK_MS = 2_000
/** How often a story's file is read while a talk is on, as often as osascript looks at the real one. */
const WATCH_MS = 500

/** The default input's kAudioDevicePropertyDeviceIsRunningSomewhere, through two calls of AudioObjectGetPropertyData. */
const INPUT = `ObjC.bindFunction('AudioObjectGetPropertyData', ['int', ['unsigned int', 'void *', 'unsigned int', 'void *', 'void *', 'void *']])
$.NSBundle.bundleWithPath('/System/Library/Frameworks/CoreAudio.framework').load
const cc = (s) => s.split('').reduce((n, c) => n * 256 + c.charCodeAt(0), 0)
function buffer(words) {
  let s = ''
  for (const w of words) for (let i = 0; i < 4; i++) s += String.fromCharCode((w >>> (8 * i)) & 255)
  return $.NSString.alloc.initWithString(s).dataUsingEncoding($.NSISOLatin1StringEncoding).mutableCopy
}
function first(data) {
  const s = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSISOLatin1StringEncoding))
  let n = 0; for (let i = 3; i >= 0; i--) n = n * 256 + s.charCodeAt(i); return n
}
function get(obj, sel) {
  const addr = buffer([cc(sel), cc('glob'), 0]), size = buffer([4]), out = buffer([0])
  const err = $.AudioObjectGetPropertyData(obj, addr.mutableBytes, 0, null, size.mutableBytes, out.mutableBytes)
  return err ? 'err ' + err : first(out)
}
const look = () => { const dev = get(1, 'dIn '); return { dev, running: typeof dev === 'number' ? get(dev, 'gone') : null } }
`
const SCRIPT = `${INPUT}JSON.stringify(look())`
/** 0 or 1 on a line of its own at first and at each change. Another default input is looked at as it becomes that. It ends by itself
 *  once Chief is gone, which had no time to stop it: its parent is launchd then. */
const WATCH = `${INPUT}ObjC.bindFunction('getppid', ['int', []])
const out = $.NSFileHandle.fileHandleWithStandardOutput
let was
while ($.getppid() !== 1) {
  const { running } = look()
  if (running !== was && (running === 0 || running === 1)) { was = running; out.writeData($(running + '\\n').dataUsingEncoding($.NSUTF8StringEncoding)) }
  delay(${WATCH_MS / 1_000})
}`

type Run = (file: string, args: readonly string[], options: { timeout: number }) => Promise<string>
const execFileP = promisify(execFile)
const osascript: Run = async (file, args, { timeout }) => (await execFileP(file, args, { timeout })).stdout

/** True while some app records from the default input. Throws where that is not known: Chief then goes on as it would. */
export async function isMicHeld({ platform = process.platform, run = osascript, file = harnessdEnv().HARNESSD_TEST_MICROPHONE_FILE }: { platform?: NodeJS.Platform; run?: Run; file?: string } = {}): Promise<boolean> {
  if (file) return (await readFile(file, 'utf8').catch(() => '')).trim() === 'held'
  if (platform !== 'darwin') throw new Error(`not known on ${platform}`)
  const { running } = JSON.parse(await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SCRIPT], { timeout: LOOK_MS })) as { running?: unknown }
  if (running !== 0 && running !== 1) throw new Error('the microphone gave no answer')
  return running === 1
}

/** Until it is stopped: [taken] each time an app takes it, as a call or a dictation does. What they say then is for that app. Not where one had it already: whoever begins a talk beside
 *  a call wants both. [isFree]: it was looked at just before. */
export function whenTaken(watch: (told: (isHeld: boolean) => void) => () => void, isFree: boolean, taken: () => void): () => void {
  return watch((isHeld) => {
    if (isHeld && isFree) taken()
    isFree = !isHeld
  })
}

/** What this needs of a child process. */
interface Child { stdout: { on(event: 'data', then: (bytes: Buffer) => void): unknown }; on(event: 'error' | 'exit', then: () => void): unknown; kill(): boolean }
const stays = (file: string, args: readonly string[]): Child => spawn(file, args, { stdio: ['ignore', 'pipe', 'ignore'] })

/** Tells [told] whether some app records from the default input, now and at each change, until it is stopped. Where that is not known
 *  it tells nothing: the talk goes on as it would. */
export function watchMic(told: (isHeld: boolean) => void, { platform = process.platform, run = stays, log, file = harnessdEnv().HARNESSD_TEST_MICROPHONE_FILE }: { platform?: NodeJS.Platform; run?: typeof stays; log: (line: string) => void; file?: string }): () => void {
  let isOver = false
  if (file) {
    let was: boolean | undefined
    const timer = setInterval(() => { void isMicHeld({ file }).then((is) => { if (!isOver && is !== was) told(was = is) }) }, WATCH_MS)
    return () => { isOver = true; clearInterval(timer) }
  }
  if (platform !== 'darwin') return () => {}
  const child = run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', WATCH])
  let half = ''
  child.stdout.on('data', (bytes) => {
    const lines = (half + String(bytes)).split('\n')
    half = lines.pop()!
    for (const line of lines) if (!isOver && (line === '0' || line === '1')) told(line === '1')
  })
  const fails = (): void => {
    if (isOver) return
    isOver = true
    log('microphone: not watched in this talk')
  }
  child.on('error', fails)
  child.on('exit', fails)
  return () => { if (!isOver) child.kill(); isOver = true }
}
