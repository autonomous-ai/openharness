import { execFileSync, spawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { existsSync, fstatSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyPictureOnMac, type MacCopy } from './macClipboard.js'
import { isWsl, picturesProved, writeImageToOsClipboard, type OsClipboardImageResult } from './osClipboard.js'

vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  // What lies on a developer's Mac is theirs: no tool of the system's runs here.
  execFile: vi.fn(() => { throw new Error('a program was started') }),
  spawn: vi.fn(),
}))
vi.mock('./macClipboard.js', () => ({ copyPictureOnMac: vi.fn() }))

describe('writeImageToOsClipboard on macOS', () => {
  const written = () => ({ state: 'written' as const, stillOurs: vi.fn(async () => true), done: vi.fn() })
  const write = (copy: MacCopy): Promise<OsClipboardImageResult> => {
    vi.mocked(copyPictureOnMac).mockResolvedValue(copy)
    return writeImageToOsClipboard('/tmp/a "b".png')
  }
  beforeEach(() => { vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } })) })
  afterEach(() => { vi.unstubAllGlobals(); vi.mocked(copyPictureOnMac).mockReset() })

  it('proved, and nothing written to know it', () => {
    expect(picturesProved()).toBe(true)
    expect(copyPictureOnMac).not.toHaveBeenCalled()
  })

  it('writes on the general clipboard, which is the one an agent reads', async () => {
    expect(await write(written())).toMatchObject({ state: 'written' })
    expect(copyPictureOnMac).toHaveBeenCalledExactlyOnceWith('/tmp/a "b".png') // a second argument would name another
  })

  it('hands on whose copy it is, and the end of the asking', async () => {
    const copy = written()
    const clipboard = await write(copy) as Extract<OsClipboardImageResult, { state: 'written' }>
    expect(await clipboard.stillOurs!()).toBe(true)
    copy.stillOurs.mockResolvedValue(false)
    expect(await clipboard.stillOurs!()).toBe(false)
    expect(copy.done).not.toHaveBeenCalled()
    clipboard.done!()
    expect(copy.done).toHaveBeenCalledOnce()
  })

  // A user with no window session (another user at the screen) has no clipboard: the write works, nothing lies there, and
  // Ctrl+V attached no image and nobody was told (#5085).
  it('a write that leaves nothing: a fixed reason and code, and not proved until one works again', async () => {
    const empty: MacCopy = { state: 'empty', reason: 'empty' }
    expect(await write(empty)).toEqual({
      state: 'failed',
      reason: 'the clipboard holds no image after the write (no GUI session for this user?)',
      code: 'mac_clipboard_empty',
    })
    expect(picturesProved()).toBe(false)
    expect(await write({ state: 'failed', reason: 'timed_out' })).toEqual({ state: 'failed', reason: 'timed_out' })
    expect(picturesProved()).toBe(false)
    await write(written())
    expect(picturesProved()).toBe(true)
  })

  it('any other failure says nothing of the next picture', async () => {
    expect(await write({ state: 'failed', reason: 'other' })).toEqual({ state: 'failed', reason: 'other' })
    expect(picturesProved()).toBe(true)
  })
})

describe('writeImageToOsClipboard on Windows', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  // Claude Code takes an image on Alt+V there, so a replayed Ctrl+V attached nothing: the pasted path is what works.
  it('leaves the clipboard alone, so the saved file\'s path is pasted', async () => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
    expect(await writeImageToOsClipboard('C:\\p.png')).toMatchObject({ state: 'unavailable' })
  })
})

/**
 * `xclip` and `wl-copy` as the daemon meets them: this script of the test's own, first on the test's PATH, never the real
 * tool. As the real one does, each run takes the picture from its stdin and leaves a copy of itself behind, which holds the
 * error pipe it inherited. That copy ends when the test says so and never by itself, so the test is the X server: the order
 * of the ends is the test's, not the machine's speed. (It is a `sleep`, so that nothing is left if a test is cut off.)
 */
const TOOL = `#!/bin/sh
n=1
while ! mkdir "$RUNS/$n" 2>/dev/null; do n=$((n + 1)); done
echo "$*" > "$RUNS/$n/args"
[ "$TOOL" = hangs ] && exec sleep 60
cat > "$RUNS/$n/picture"
[ "$TOOL" = fails ] && exit 1
sleep 60 &
echo $! > "$RUNS/$n/holder"
[ "$TOOL" = takes ] && [ "$n" -gt 1 ] && kill "$(cat "$RUNS/$((n - 1))/holder")"
[ "$TOOL" = waits ] && read -r _ < "$RUNS/go"
exit 0
`

// No Windows computer runs these tools, nor a script of this kind.
describe.skipIf(process.platform === 'win32')('writeImageToOsClipboard on Linux', () => {
  interface Run { tool: ChildProcess; stdin: unknown; exited: Promise<void>; closed: Promise<void>; over: boolean }
  /** The tool's runs in this test, in order, and the folder they write into. */
  let runs: Run[]
  let folder: string
  let picture: string
  let writing: boolean
  const happened = new EventEmitter()

  beforeEach(async () => {
    const { spawn: start } = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    runs = []
    writing = false
    folder = mkdtempSync(join(tmpdir(), 'clipboard-'))
    for (const name of ['xclip', 'wl-copy']) writeFileSync(join(folder, name), TOOL, { mode: 0o755 })
    picture = join(folder, 'a.png')
    writeFileSync(picture, Buffer.alloc(300_000, 'a picture')) // more than a pipe holds
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } }))
    vi.stubEnv('PATH', `${folder}:/usr/bin:/bin`)
    vi.stubEnv('RUNS', folder)
    vi.stubEnv('TOOL', '')
    vi.stubEnv('DISPLAY', ':0')
    vi.stubEnv('WAYLAND_DISPLAY', undefined)
    vi.stubEnv('WSL_DISTRO_NAME', undefined)
    vi.mocked(spawn).mockImplementation(((command: string, args: string[], options: SpawnOptions) => {
      const tool = start(command, args, options)
      const run: Run = {
        tool,
        stdin: (options.stdio as unknown[])[0],
        exited: new Promise((resolve) => { tool.once('exit', () => resolve()) }),
        closed: new Promise((resolve) => { tool.once('close', () => { run.over = true; resolve() }) }),
        over: false,
      }
      runs.push(run)
      happened.emit('next')
      return tool
    }) as unknown as typeof spawn)
    // Every wait of the clipboard's is the test's to end. The tools are real processes, and what is heard of them is real.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  })

  afterEach(async () => {
    for (const [at, run] of runs.entries()) {
      if (run.over) continue
      if (existsSync(join(folder, `${at + 1}`, 'holder'))) await end(at + 1)
      else run.tool.kill('SIGKILL')
    }
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.mocked(spawn).mockReset()
  })

  /** The copy the [n]th run left behind. */
  const holder = (n: number): number => {
    const pid = Number(readFileSync(join(folder, `${n}`, 'holder'), 'utf8'))
    if (!(pid > 1)) throw new Error(`run ${n} left no copy`) // a 0 would name this very process group
    return pid
  }
  /** Somebody copies, or a later run of ours takes the clipboard: the [n]th run's copy ends, and that is heard here. */
  const end = async (n: number): Promise<void> => {
    process.kill(holder(n), 'SIGKILL')
    await runs[n - 1]!.closed
  }
  /** The same with this process held up meanwhile: the copy is gone, and nothing of it has been heard yet. */
  const endUnheard = (n: number): void => {
    const pid = holder(n)
    process.kill(pid, 'SIGKILL')
    for (const last = Date.now() + 10_000; Date.now() < last;) {
      try { process.kill(pid, 0) } catch { return }
    }
    throw new Error(`the copy of run ${n} did not end`)
  }
  /** What can be heard by now has been. */
  const rounds = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise((resolve) => { setImmediate(resolve) }) }

  /** A picture on its way: `answer` once there is one. */
  const write = (path = picture) => {
    const one: { result: Promise<OsClipboardImageResult>; answer?: OsClipboardImageResult } = { result: writeImageToOsClipboard(path) }
    const over = (answer?: OsClipboardImageResult) => { one.answer = answer; writing = false; happened.emit('next') }
    writing = true
    one.result.then(over, () => over())
    return one
  }
  /** The tool's [n]th run, as it begins. A write that ends without it fails the test here. */
  const begun = async (n: number): Promise<Run> => {
    while (runs.length < n) {
      if (!writing) throw new Error(`the write ended after ${runs.length} runs of the tool`)
      await once(happened, 'next')
    }
    return runs[n - 1]!
  }
  /** The tool's [n]th run has said "done", and what follows from that alone has happened. */
  const ran = async (n: number): Promise<void> => { await (await begun(n)).exited; await rounds() }
  /** A first picture, on a clipboard that held somebody else's copy: runs 1 and 2, and 2 holds it now. Its `stillOurs`. */
  const onClipboard = async (): Promise<() => Promise<boolean>> => {
    const first = write()
    await ran(2)
    await end(1)
    const copy = await first.result
    if (copy.state !== 'written' || !copy.stillOurs) throw new Error('the first picture is not on the clipboard')
    return copy.stillOurs
  }

  it('ours while the holder runs, not ours 20 ms after it ends', async () => {
    const stillOurs = await onClipboard()
    const asked = stillOurs()
    await vi.advanceTimersByTimeAsync(20)
    expect(await asked).toBe(true)

    let answer: boolean | undefined
    const again = stillOurs().then((ours) => { answer = ours })
    await end(2)
    await vi.advanceTimersByTimeAsync(19)
    await rounds()
    expect(answer).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    await again
    expect(answer).toBe(false)
  })

  // A daemon held up for longer than the 20 ms finds its timer due before it has looked at any pipe.
  it('not ours where somebody copied while this process was held up', async () => {
    const stillOurs = await onClipboard()
    const asked = stillOurs()
    endUnheard(2)
    vi.advanceTimersByTime(20)
    expect(await asked).toBe(false)
  })

  it('not ours once a later picture of ours lies there', async () => {
    const stillOurs = await onClipboard()
    const next = write()
    await ran(3)
    await end(2)
    expect(await next.result).toMatchObject({ state: 'written' })
    const asked = stillOurs()
    await vi.advanceTimersByTimeAsync(20)
    expect(await asked).toBe(false)
  })

  it('written only once the holder of our last picture has ended; failed when it has not in 1 s', async () => {
    await onClipboard()
    const next = write()
    await ran(3)
    expect(next.answer).toBeUndefined() // the tool said "done", and our last picture still lies there
    await end(2)
    expect(await next.result).toMatchObject({ state: 'written' })

    const stuck = write()
    await ran(4)
    await vi.advanceTimersByTimeAsync(999)
    await rounds()
    expect(stuck.answer).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(await stuck.result).toMatchObject({ state: 'failed' })

    // The holder that stayed keeps the next picture from nothing.
    const after = write()
    await ran(5)
    await end(4)
    expect(await after.result).toMatchObject({ state: 'written' })
    expect(runs).toHaveLength(5) // one run a picture, but for the first
  })

  it('the same where that end is heard before the tool has said "done"', async () => {
    await onClipboard()
    execFileSync('mkfifo', [join(folder, 'go')])
    vi.stubEnv('TOOL', 'waits')
    const next = write()
    await begun(3)
    await end(2)
    await writeFile(join(folder, 'go'), '\n')
    expect(await next.result).toMatchObject({ state: 'written' })
    expect(runs).toHaveLength(3)
  })

  it('after somebody else\'s copy it writes twice, and is `written` as the first of the two ends', async () => {
    const first = write()
    await ran(1)
    await ran(2)
    expect(first.answer).toBeUndefined() // both said "done", and somebody else's copy may still lie there
    await end(1)
    expect(await first.result).toMatchObject({ state: 'written' })
    expect(runs).toHaveLength(2)
  })

  it('a first one that ended before the second was made proves nothing: once more', async () => {
    const first = write()
    await (await begun(1)).exited
    endUnheard(1)
    await ran(2)
    expect(first.answer).toBeUndefined()
    await ran(3)
    expect(first.answer).toBeUndefined()
    await end(2)
    expect(await first.result).toMatchObject({ state: 'written' })
    expect(runs).toHaveLength(3)
  })

  it('somebody copied over our last picture, unheard yet: it lies there no more, so twice', async () => {
    await onClipboard()
    endUnheard(2)
    const next = write()
    await ran(4)
    expect(next.answer).toBeUndefined()
    await end(3)
    expect(await next.result).toMatchObject({ state: 'written' })
    expect(runs).toHaveLength(4)
  })

  it('a copy gone before its proof came is not `written`: it starts again', async () => {
    await onClipboard()
    const next = write()
    await ran(3)
    await end(3)
    await end(2)
    await ran(5)
    expect(next.answer).toBeUndefined()
    await end(4)
    expect(await next.result).toMatchObject({ state: 'written' })
    expect(runs).toHaveLength(5)
  })

  it('somebody copies over each of them: failed after four, never `written`', async () => {
    const lost = write()
    for (const n of [1, 2, 3, 4]) {
      await (await begun(n)).exited
      endUnheard(n)
    }
    expect(await lost.result).toMatchObject({ state: 'failed' })
    expect(runs).toHaveLength(4)
    await runs[3]!.closed // the answer did not wait for it, and what is over has nothing left to end after the test
  })

  it('a tool that fails holds nothing: the picture before it is still the one that has to go', async () => {
    await onClipboard()
    vi.stubEnv('TOOL', 'fails')
    expect(await write().result).toMatchObject({ state: 'failed' })
    vi.stubEnv('TOOL', '')
    const next = write()
    await ran(4)
    expect(next.answer).toBeUndefined()
    await end(2)
    expect(await next.result).toMatchObject({ state: 'written' })
    expect(runs).toHaveLength(4)
  })

  it('the file is the tool\'s stdin, and no byte of it is read here', async () => {
    await onClipboard()
    const isPicture = (fd: number) => { try { return fstatSync(fd).ino === statSync(picture).ino } catch { return false } }
    for (const [at, run] of runs.entries()) {
      expect(run.stdin).toEqual(expect.any(Number)) // an open file, not a pipe to write into
      expect(isPicture(run.stdin as number)).toBe(false) // and closed here again
      expect(readFileSync(join(folder, `${at + 1}`, 'picture')).equals(readFileSync(picture))).toBe(true)
      expect(readFileSync(join(folder, `${at + 1}`, 'args'), 'utf8')).toBe('-selection clipboard -t image/png -i\n')
    }
  })

  it('a picture that is no longer there: failed, and no tool runs', async () => {
    expect(await write(join(folder, 'gone.png')).result).toEqual({ state: 'failed', reason: 'the picture could not be read' })
    expect(runs).toHaveLength(0)
  })

  it('a tool that never exits is given up after 5 s and ended', async () => {
    vi.stubEnv('TOOL', 'hangs')
    const stuck = write()
    const { tool, exited } = await begun(1)
    await vi.advanceTimersByTimeAsync(4_999)
    await rounds()
    expect(stuck.answer).toBeUndefined()
    expect(tool.signalCode).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(await stuck.result).toMatchObject({ state: 'failed' })
    await exited
    expect(tool.signalCode).toBe('SIGKILL')
  })

  it('past those 5 s it writes nothing more: the clipboard may be another picture\'s by then', async () => {
    const late = write()
    await (await begun(1)).exited
    vi.advanceTimersByTime(5_000)
    expect(await late.result).toMatchObject({ state: 'failed' })
    expect(runs).toHaveLength(1)
  })

  it('the daemon can exit with a holder alive', () => {
    vi.stubEnv('TOOL', 'takes')
    const daemon = `const { writeImageToOsClipboard } = await import(${JSON.stringify(new URL('./osClipboard.ts', import.meta.url).href)})
      Object.defineProperty(process, 'platform', { value: 'linux' })
      console.log((await writeImageToOsClipboard(${JSON.stringify(picture)})).state)`
    const { status, stdout } = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', daemon], {
      cwd: fileURLToPath(new URL('../..', import.meta.url)), encoding: 'utf8', timeout: 20_000,
    })
    expect({ status, stdout }).toEqual({ status: 0, stdout: 'written\n' })
    const last = holder(2)
    expect(process.kill(last, 0)).toBe(true) // it outlives the daemon, so the picture can still be pasted
    process.kill(last, 'SIGKILL')
  })

  it('Wayland: written once, and nothing said of whose it is', async () => {
    vi.stubEnv('WAYLAND_DISPLAY', 'wayland-0')
    const copy = await write().result
    expect(copy).toEqual({ state: 'written' })
    expect(copy).not.toHaveProperty('stillOurs')
    expect(runs).toHaveLength(1)
    expect(readFileSync(join(folder, '1', 'args'), 'utf8')).toBe('--type image/png\n')
    expect(readFileSync(join(folder, '1', 'picture')).equals(readFileSync(picture))).toBe(true)
  })

  it.each<[Record<string, string>, boolean]>([
    [{ DISPLAY: ':0' }, true],
    [{ DISPLAY: ':0', WAYLAND_DISPLAY: 'w' }, false],
    [{}, false],
    [{ DISPLAY: ':0', WSL_DISTRO_NAME: 'U' }, false],
  ])('proved %j: %s', (env, proved) => {
    for (const name of ['DISPLAY', 'WAYLAND_DISPLAY', 'WSL_DISTRO_NAME']) vi.stubEnv(name, env[name])
    expect(picturesProved()).toBe(proved)
  })

  it('proved is asked each time: not without xclip, nor on Windows', () => {
    expect(picturesProved()).toBe(true)
    vi.stubEnv('PATH', join(folder, 'nothing'))
    expect(picturesProved()).toBe(false)
    vi.stubEnv('PATH', folder)
    expect(picturesProved()).toBe(true)
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
    expect(picturesProved()).toBe(false)
  })
})

describe('isWsl', () => {
  it('knows WSL by the distro WSL names, or by its kernel when that is unset', () => {
    expect(isWsl({ WSL_DISTRO_NAME: 'Ubuntu' }, '6.8.0-45-generic')).toBe(true)
    expect(isWsl({}, '5.15.167.4-microsoft-standard-WSL2')).toBe(true)
  })

  it('leaves a plain Linux machine alone', () => {
    expect(isWsl({}, '6.8.0-45-generic')).toBe(false)
  })
})
