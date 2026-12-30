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
 * On Linux, the sound server's own list of sources (pactl, PulseAudio and PipeWire): 3 to 4 ms a look, and in a talk its own word of
 * a change, told within 20 ms (measured 2026-12-30). Without pactl it is not known.
 * On Windows, Core Audio's list of who uses each microphone, read by one Windows PowerShell with nothing opened: 1.6 s a look, most of
 * it to compile. In a talk one stays and looks every half second: its first word after 1.6 s, an app told 0.35 s after it takes the
 * microphone and 0.2 s after it frees it, 0.2 % of a core, 72 MB, and gone 0.1 s after Chief is (measured 2026-12-30, Windows 11
 * 26300, which writes no times of use in the registry's CapabilityAccessManager).
 * End to end, HARNESSD_TEST_MICROPHONE_FILE stands in for the microphone: "held" in it is an app at it, anything else or no file is
 * none, and the real one is never looked at.
 */
import { execFile, spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { harnessdEnv } from '../../lib/harnessdEnv.js'
import { encodedCommandArgs, modulesByPath, powershellPath, withPrelude } from '../../lib/windows/powershell.js'

const LOOK_MS = 2_000
/** Windows compiles its look first. */
const WINDOWS_LOOK_MS = 10_000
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
/** What a program prints is read, so it prints it in no language of the person's. */
const env = (): NodeJS.ProcessEnv => ({ ...process.env, LC_ALL: 'C' })
const runs: Run = async (file, args, { timeout }) => (await execFileP(file, args, { timeout, env: env(), windowsHide: true })).stdout

/** Core Audio's own list of who uses each microphone: a session is active (1) while its app records. Nothing is opened. A method
 *  that is not called stands for its place alone. C# 5, compiled by Windows PowerShell. */
const SESSIONS = String.raw`using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class ChiefMicrophone {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class Devices { }
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDevices { void EnumAudioEndpoints(int flow, int states, out IDeviceList list); }
  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDeviceList { void GetCount(out int count); void Item(int at, out IDevice device); }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDevice { void Activate(ref Guid iid, int context, IntPtr with, [MarshalAs(UnmanagedType.IUnknown)] out object made); }
  [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ISessions { void GetAudioSessionControl(); void GetSimpleAudioVolume(); void GetSessionEnumerator(out ISessionList list); }
  [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ISessionList { void GetCount(out int count); void GetSession(int at, out ISession session); }
  [ComImport, Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ISession { void GetState(out int state); }

  const int CAPTURE = 1, PLUGGED_IN = 1, ALL_CONTEXTS = 23, ACTIVE = 1, UNPLUGGED = unchecked((int)0x88890004);

  static bool Records(IDevice device) {
    Guid iid = typeof(ISessions).GUID; object made; ISessionList list; int count;
    device.Activate(ref iid, ALL_CONTEXTS, IntPtr.Zero, out made);
    ((ISessions)made).GetSessionEnumerator(out list);
    list.GetCount(out count);
    for (int i = 0; i < count; i++) {
      ISession session; int state;
      list.GetSession(i, out session);
      session.GetState(out state);
      if (state == ACTIVE) return true;
    }
    return false;
  }

  public static int Look() {
    IDeviceList list; int count;
    ((IDevices)new Devices()).EnumAudioEndpoints(CAPTURE, PLUGGED_IN, out list);
    list.GetCount(out count);
    for (int i = 0; i < count; i++) {
      IDevice device;
      list.Item(i, out device);
      try { if (Records(device)) return 1; }
      catch (COMException error) { if (error.ErrorCode != UNPLUGGED) throw; }
    }
    return 0;
  }

  public static void Watch(int chief) {
    using (Process parent = Process.GetProcessById(chief)) {
      int was = -1;
      do {
        int now = Look();
        if (now != was) { was = now; Console.Out.WriteLine(now); Console.Out.Flush(); }
      } while (!parent.WaitForExit(${WATCH_MS}));
    }
  }
}`
const windowsArgs = (call: string): string[] =>
  encodedCommandArgs(withPrelude(`${modulesByPath()}\nAdd-Type -Language CSharp -TypeDefinition @'\n${SESSIONS}\n'@\n[ChiefMicrophone]::${call}`))

const LOOKS: Partial<Record<NodeJS.Platform, (run: Run) => Promise<boolean>>> = {
  async darwin(run) {
    const { running } = JSON.parse(await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SCRIPT], { timeout: LOOK_MS })) as { running?: unknown }
    if (running !== 0 && running !== 1) throw new Error('the microphone gave no answer')
    return running === 1
  },
  // PipeWire's and PulseAudio's own word: a source runs while something records from it. What the computer plays is one too, its monitor.
  async linux(run) {
    return (await run('pactl', ['list', 'short', 'sources'], { timeout: LOOK_MS })).split('\n')
      .some((line) => { const [, name = '', ...rest] = line.trim().split('\t'); return rest.at(-1) === 'RUNNING' && !name.endsWith('.monitor') })
  },
  async win32(run) {
    const said = (await run(powershellPath(), windowsArgs('Look()'), { timeout: WINDOWS_LOOK_MS })).trim()
    if (said !== '0' && said !== '1') throw new Error('the microphone gave no answer')
    return said === '1'
  },
}

/** True while some app records from the microphone. Throws where that is not known: Chief then goes on as it would. */
export async function isMicHeld({ platform = process.platform, run = runs, file = harnessdEnv().HARNESSD_TEST_MICROPHONE_FILE }: { platform?: NodeJS.Platform; run?: Run; file?: string } = {}): Promise<boolean> {
  if (file) return (await readFile(file, 'utf8').catch(() => '')).trim() === 'held'
  const look = LOOKS[platform]
  if (!look) throw new Error(`not known on ${platform}`)
  return look(run)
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
const stays = (file: string, args: readonly string[]): Child => spawn(file, args, { stdio: ['ignore', 'pipe', 'ignore'], env: env(), windowsHide: true })

/** Tells [told] whether some app records from the microphone, now and at each change, until it is stopped. Where that is not known it
 *  tells nothing: the talk goes on as it would. */
export function watchMic(told: (isHeld: boolean) => void, { platform = process.platform, run = stays, look = runs, log, file = harnessdEnv().HARNESSD_TEST_MICROPHONE_FILE }: { platform?: NodeJS.Platform; run?: typeof stays; look?: Run; log: (line: string) => void; file?: string }): () => void {
  let isOver = false, was: boolean | undefined, child: Child | undefined, timer: NodeJS.Timeout | undefined
  const stop = (): void => {
    if (isOver) return
    isOver = true
    clearInterval(timer)
    child?.kill()
  }
  const fails = (): void => {
    if (isOver) return
    stop()
    log('microphone: not watched in this talk')
  }
  const tells = (is: boolean): void => { if (!isOver && is !== was) told(was = is) }
  /** One program that stays, and what it says, a line at a time. */
  const follows = (program: string, args: readonly string[], heard: (line: string) => void): void => {
    let half = ''
    child = run(program, args)
    child.stdout.on('data', (bytes) => {
      const lines = (half + String(bytes)).split('\n')
      half = lines.pop()!
      for (const line of lines) if (!isOver) heard(line)
    })
    child.on('error', fails)
    child.on('exit', fails)
  }
  let isLooking = false, isNext = false
  /** One look at a time: what changes while one is taken is looked at after it. */
  const looks = (): void => {
    if (isLooking) { isNext = true; return }
    isLooking = true
    isMicHeld({ platform, run: look, file }).then(tells, fails).finally(() => {
      isLooking = false
      if (isNext && !isOver) { isNext = false; looks() }
    })
  }
  const says = (line: string): void => { const said = line.trim(); if (said === '0' || said === '1') tells(said === '1') }

  if (file) timer = setInterval(looks, WATCH_MS)
  else if (platform === 'darwin') follows('/usr/bin/osascript', ['-l', 'JavaScript', '-e', WATCH], says)
  else if (platform === 'win32') follows(powershellPath(), windowsArgs(`Watch(${process.pid})`), says)
  else if (platform === 'linux') {
    follows('pactl', ['subscribe'], (line) => { if (/ on source #/.test(line)) looks() })
    looks()
  }
  return stop
}
