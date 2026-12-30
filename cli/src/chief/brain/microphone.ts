/**
 * Whether another app has the computer's microphone (chief.md, "Quiet"): Chief begins nothing by itself while somebody is in a
 * call or dictating. Looked at once, as it would begin, never polled.
 *
 * On a Mac, CoreAudio's "running somewhere" of the default input, read by osascript: no permission is asked and nothing is
 * opened, 0.11 s a look (measured 2026-12-30: it turns 14 to 25 ms after an app takes or frees it; AVFoundation's
 * isInUseByAnotherApplication stayed false all along). The Pro's microphone is the Pro's: it never shows here.
 * Elsewhere it is not known until it is measured there. End to end, HARNESSD_TEST_MICROPHONE_FILE stands in for the
 * microphone: "held" in it is an app at it, anything else or no file is none, and the real one is never looked at.
 */
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { harnessdEnv } from '../../lib/harnessdEnv.js'

const LOOK_MS = 2_000

/** The default input's kAudioDevicePropertyDeviceIsRunningSomewhere, through two calls of AudioObjectGetPropertyData. */
const SCRIPT = `ObjC.bindFunction('AudioObjectGetPropertyData', ['int', ['unsigned int', 'void *', 'unsigned int', 'void *', 'void *', 'void *']])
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
const dev = get(1, 'dIn ')
JSON.stringify({ dev, running: typeof dev === 'number' ? get(dev, 'gone') : null })`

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
