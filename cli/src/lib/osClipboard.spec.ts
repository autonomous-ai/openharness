import { execFile } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isWsl, writeImageToOsClipboard } from './osClipboard.js'

vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: vi.fn(),
}))

/** osascript, faked: exits with `code` after printing `stdout` and `stderr`. */
function osascriptExits(code: number, stdout: string, stderr = ''): void {
  vi.mocked(execFile).mockImplementation(((_file: string, _args: string[], _options: unknown, callback: (
    error: Error | null, stdout: string, stderr: string,
  ) => void) => {
    callback(code === 0 ? null : Object.assign(new Error(`Command failed: osascript`), { code }), stdout, stderr)
  }) as unknown as typeof execFile)
}

describe('writeImageToOsClipboard on macOS', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.mocked(execFile).mockReset() })
  const onMac = () => vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }))

  // A user with no GUI session (another user at the screen) has no pasteboard: osascript's write exits 0 and the
  // clipboard holds nothing, so Ctrl+V attached no image and nobody was told (#5085). The write reads itself back.
  it('fails with a fixed reason and code when the write leaves no image on the clipboard', async () => {
    onMac()
    osascriptExits(0, '0\n')
    expect(await writeImageToOsClipboard('/tmp/a "b".png', new Uint8Array([1]))).toEqual({
      state: 'failed',
      reason: 'the clipboard holds no image after the write (no GUI session for this user?)',
      code: 'mac_clipboard_empty',
    })
    const [file, args, options] = vi.mocked(execFile).mock.calls[0] as unknown as [string, string[], { timeout: number }]
    expect(file).toBe('osascript')
    expect(args).toEqual([
      '-e', 'set the clipboard to (read (POSIX file "/tmp/a \\"b\\".png") as «class PNGf»)',
      '-e', 'try', '-e', 'return count of (clipboard info for «class PNGf»)', '-e', 'on error', '-e', 'return 0', '-e', 'end try',
    ])
    expect(options).toMatchObject({ timeout: 5_000 })
  })

  it('is written when the clipboard holds the image after the write', async () => {
    onMac()
    osascriptExits(0, '1\n')
    expect(await writeImageToOsClipboard('/tmp/a.png', new Uint8Array([1]))).toEqual({ state: 'written' })
  })

  it('fails with what osascript said when it exits non-zero', async () => {
    onMac()
    osascriptExits(1, '', 'execution error: Not authorized. (-1743)\n')
    expect(await writeImageToOsClipboard('/tmp/a.png', new Uint8Array([1])))
      .toEqual({ state: 'failed', reason: 'execution error: Not authorized. (-1743)' })
  })
})

describe('writeImageToOsClipboard on Windows', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  // Claude Code takes an image on Alt+V there, so a replayed Ctrl+V attached nothing: the pasted path is what works.
  it('leaves the clipboard alone, so the saved file\'s path is pasted', async () => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
    expect(await writeImageToOsClipboard('C:\\p.png', new Uint8Array([1]))).toMatchObject({ state: 'unavailable' })
  })
})

describe('isWsl', () => {
  it('knows WSL by the distro WSL names, or by its kernel when that is unset', () => {
    expect(isWsl({ WSL_DISTRO_NAME: 'Ubuntu' }, '6.8.0-45-generic')).toBe(true)
    expect(isWsl({}, '5.15.167.4-microsoft-standard-WSL2')).toBe(true)
  })

  it('knows WSL by its interop socket, for a daemon started without the distro name on a kernel of its own', () => {
    expect(isWsl({ WSL_INTEROP: '/run/WSL/1_interop' }, '6.6.0-custom')).toBe(true)
  })

  it('leaves a plain Linux machine alone', () => {
    expect(isWsl({}, '6.8.0-45-generic')).toBe(false)
  })
})
