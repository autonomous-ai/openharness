/**
 * Writing image bytes into the HOST OS's native clipboard — the machine this process itself runs
 * on, which for a relayed session is the remote machine, not the desktop client's. This is the
 * other half of native image paste: the engine attached to the tmux pane (Claude Code, Codex CLI,
 * ...) already reads its OWN OS clipboard on a paste keystroke — see terminalStreamManager.ts's
 * `pasteImage()` — so writing the clipboard here and then replaying that keystroke is all that's
 * needed; no OS-level keystroke synthesis is involved.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { closeSync, open } from 'node:fs'
import { release } from 'node:os'
import { setImmediate as nextRound } from 'node:timers/promises'
import { promisify } from 'node:util'
import { binaryOnPath } from './binaryOnPath.js'

export type OsClipboardImageResult =
  /** The picture lies there. `stillOurs`: whether it still does, or somebody has copied since; `done`: nobody asks any
   *  more. Each is absent where this system can't say, or has nothing to end. */
  | { state: 'written'; stillOurs?(): Promise<boolean>; done?(): void }
  /** No clipboard reachable at all right now (tool missing, or genuinely no X11/Wayland session) —
   *  not an error, just nothing to write to. Caller falls back to pasting a file path instead. */
  | { state: 'unavailable'; reason: string }
  /** The clipboard mechanism is present but the write itself failed. `code` names a known cause for the log, which
   *  keeps no reason's words (they can carry what the tool printed). */
  | { state: 'failed'; reason: string; code?: 'mac_clipboard_empty' }

/** How long the tools of one write have, all of them together: well within a turn at the clipboard (clipboardTurn.ts). */
const WRITE_MS = 5_000
/** How long the holder of the picture before may take to end once ours has the clipboard. */
const HOLDER_ENDS_MS = 1_000
/** How long the end of a holder may take to get here, before anybody is told that the clipboard is still ours. */
const STILL_OURS_MS = 20
/** Two runs put a picture there whoever's copy it held. More are needed only while somebody copies in between. */
const MOST_RUNS = 4

/**
 * What `xclip` and `wl-copy` leave behind: having loaded the picture, each forks into a background process that stays alive
 * to answer whoever pastes (X11 and Wayland know no "set once"), and that ends by itself as soon as anybody copies next. So
 * nobody ends it, and it outlives this daemon. It inherits the tool's error pipe, and Node says `close` only once every pipe
 * is closed: the tool's `exit` is the end of the write, and its `close` the end of what it left behind. Neither is polled.
 */
interface Holder { ended: Promise<void> }

type ToolRun = { ok: true; copy: Holder; before: Holder | null } | { ok: false; reason: string }

/** Ours that holds the clipboard, the last whose tool said "done"; null once that has ended, as somebody else's copy lies there. */
let holder: Holder | null = null

const openFile = promisify(open)

/** What has ended by now is heard after it. A daemon that was held up finds its timers due before it has looked at any pipe,
 *  and a pipe's end takes up to three rounds of the loop to become its process's `close`. */
const heard = async (): Promise<void> => { for (let round = 0; round < 3; round++) await nextRound() }

/**
 * One run of a clipboard tool, until it says "done" or [until] (performance.now()) has passed. The picture is its stdin as an
 * open file, so none of its bytes come through this process. `before`: the holder of ours that lived as it started.
 */
async function runTool(command: string, args: string[], pngPath: string, until: number): Promise<ToolRun> {
  let picture: number
  try { picture = await openFile(pngPath, 'r') } catch { return { ok: false, reason: 'the picture could not be read' } }
  let child: ChildProcess
  let before: Holder | null
  try {
    // A copy of somebody's that nobody here has heard of yet would let the holder it ended pass for a living one.
    await heard()
    if (performance.now() >= until) return { ok: false, reason: `no time left for ${command}` }
    before = holder
    child = spawn(command, args, { stdio: [picture, 'ignore', 'pipe'] })
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  } finally {
    closeSync(picture)
  }
  return new Promise((resolve) => {
    const copy: Holder = {
      ended: new Promise((ended) => {
        child.once('close', () => {
          if (holder === copy) holder = null
          ended()
        })
      }),
    }
    const answer = (run: ToolRun): void => {
      clearTimeout(limit)
      // The error pipe is a libuv handle of its own, held open by what the tool left behind: `child.unref()` alone kept the
      // event loop alive (reproduced live: the write was over and the process needed a hard timeout to end). It is a
      // `net.Socket`, which has `unref()`, though the `Readable` TypeScript sees here doesn't say so.
      const errorPipe = child.stderr as unknown as { unref(): void } | null
      errorPipe?.unref()
      child.unref()
      resolve(run)
    }
    const limit = setTimeout(() => {
      child.kill('SIGKILL')
      answer({ ok: false, reason: `${command} gave no answer in time` })
    }, until - performance.now())
    let said = ''
    child.stderr?.on('data', (chunk) => { said = (said + String(chunk)).slice(0, 1_000) }) // what it left may live for days
    child.on('error', (error) => answer({ ok: false, reason: error.message }))
    child.once('exit', (code) => {
      // Also where it was given up a moment before: what it left behind is ours all the same.
      if (code === 0) holder = copy
      answer(code === 0 ? { ok: true, copy, before } : { ok: false, reason: said.trim() || `exited with code ${code}` })
    })
  })
}

/** Whether [copy] has ended, or does within [ms]. */
function endsWithin(copy: Holder, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const limit = setTimeout(() => resolve(false), ms)
    void copy.ended.then(() => { clearTimeout(limit); resolve(true) })
  })
}

/** Whether the clipboard is still [copy]'s, with a moment for its end to get here. */
async function stillHeld(copy: Holder): Promise<boolean> {
  await new Promise((resolve) => { setTimeout(resolve, STILL_OURS_MS) })
  await heard()
  return holder === copy
}

/**
 * X11. `xclip` may say "done" before what it leaves behind owns the clipboard, and a Ctrl+V in between hands the agent what
 * lay there before. The end of our holder before it is the proof that the clipboard changed hands. With none of ours alive
 * somebody else's copy lies there, whose end nobody hears: so the picture is written twice, and the end of the first proves
 * the second. One that ended before the next was begun proves nothing about it, and the same goes on from there.
 */
async function writeX11Clipboard(pngPath: string): Promise<OsClipboardImageResult> {
  const until = performance.now() + WRITE_MS
  for (let runs = 0; runs < MOST_RUNS; runs++) {
    const run = await runTool('xclip', ['-selection', 'clipboard', '-t', 'image/png', '-i'], pngPath, until)
    if (!run.ok) return { state: 'failed', reason: run.reason }
    const { copy, before } = run
    if (!before) continue
    if (!await endsWithin(before, HOLDER_ENDS_MS)) return { state: 'failed', reason: 'the picture before it stayed on the clipboard' }
    if (holder === copy) return { state: 'written', stillOurs: () => stillHeld(copy) }
  }
  return { state: 'failed', reason: 'something else was copied each time' }
}

/** Whether a picture put on this computer's clipboard is proved to be the one an agent takes: Linux with X11 alone (#6162).
 *  Asked each time, never kept: `xclip` may be installed while the daemon runs. */
export function picturesProved(): boolean {
  return process.platform === 'linux' && !!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY && !isWsl() && binaryOnPath('xclip')
}

/** macOS: `osascript` ships with the OS, nothing to detect. Reads the PNG bytes back off disk (the
 *  `read … as «class PNGf»` idiom needs a POSIX file path, not stdin) — `pngPath` must already hold
 *  the picture. A zero exit is no proof here: a user with no GUI session (another user at the screen) has
 *  no pasteboard, the write exits 0 and the clipboard holds nothing, so Ctrl+V attached no image and
 *  nobody was told (Mac Studio, 2026-12-10, #5085). The same run reads back how many PNGs the clipboard
 *  holds, which costs no second process. */
function writeMacClipboard(pngPath: string): Promise<OsClipboardImageResult> {
  return new Promise((resolve) => {
    execFile(
      'osascript',
      [
        '-e', `set the clipboard to (read (POSIX file ${JSON.stringify(pngPath)}) as «class PNGf»)`,
        '-e', 'try', '-e', 'return count of (clipboard info for «class PNGf»)', '-e', 'on error', '-e', 'return 0', '-e', 'end try',
      ],
      { timeout: 5_000 },
      (error, stdout, stderr) => {
        if (error) resolve({ state: 'failed', reason: (typeof stderr === 'string' && stderr.trim()) || error.message })
        else if (Number(String(stdout).trim()) >= 1) resolve({ state: 'written' })
        else {
          resolve({
            state: 'failed',
            reason: 'the clipboard holds no image after the write (no GUI session for this user?)',
            code: 'mac_clipboard_empty',
          })
        }
      },
    )
  })
}

/** Running inside Windows Subsystem for Linux: WSL sets `WSL_DISTRO_NAME` for every process it
 *  starts, and its kernels name themselves `…-microsoft-standard-WSL2` for one that was not. */
export function isWsl(env: NodeJS.ProcessEnv = process.env, kernel: string = release()): boolean {
  return !!env.WSL_DISTRO_NAME || /microsoft/i.test(kernel)
}

/** Linux: which clipboard tool applies depends on the ACTIVE session, not the distro, so this is
 *  checked per-call rather than once at startup — `$WAYLAND_DISPLAY`/`$DISPLAY` reflect the
 *  session the daemon is currently running under. Neither set means no display server at all
 *  (a genuinely headless box), which no clipboard tool can fix. */
async function writeLinuxClipboard(pngPath: string): Promise<OsClipboardImageResult> {
  // Under WSL the Linux clipboard is WSLg's mirror of the Windows one, and WSLg syncs an image back
  // from Windows as BMP only (microsoft/wslg#833) — a PNG written here is replaced before the engine
  // reads it, and Codex/Claude Code then find no image at all (openharness#107). The path fallback
  // is the one that works there: both engines attach an image whose path is pasted.
  if (isWsl()) return { state: 'unavailable', reason: 'WSL: WSLg replaces a PNG on the clipboard with BMP' }
  if (process.env.WAYLAND_DISPLAY) {
    if (!binaryOnPath('wl-copy')) {
      return { state: 'unavailable', reason: 'wl-copy not found (install the wl-clipboard package)' }
    }
    const run = await runTool('wl-copy', ['--type', 'image/png'], pngPath, performance.now() + WRITE_MS)
    return run.ok ? { state: 'written' } : { state: 'failed', reason: run.reason }
  }
  if (process.env.DISPLAY) {
    if (!binaryOnPath('xclip')) {
      return { state: 'unavailable', reason: 'xclip not found (install the xclip package)' }
    }
    return writeX11Clipboard(pngPath)
  }
  return { state: 'unavailable', reason: 'no X11 or Wayland display on this machine' }
}

/**
 * Writes the picture saved at `pngPath` into this machine's native OS clipboard; the tool reads the file. Its caller has the
 * turn at the clipboard (clipboardTurn.ts). Never on Windows, where the keystroke replayed after it does nothing: Claude Code
 * takes an image on Alt+V there, not Ctrl+V, and a paste said it worked and attached nothing (Claude Code 2.1.318,
 * DESKTOP-0TFH0OJ, 2026-11-04). The saved file's path, pasted as text, is an image to every engine.
 */
export async function writeImageToOsClipboard(pngPath: string): Promise<OsClipboardImageResult> {
  if (process.platform === 'darwin') return writeMacClipboard(pngPath)
  if (process.platform === 'linux') return writeLinuxClipboard(pngPath)
  return { state: 'unavailable', reason: `no clipboard writer for ${process.platform}` }
}
