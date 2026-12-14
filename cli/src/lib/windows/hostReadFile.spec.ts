import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeExecutable } from '../../testing/executableFixture.js'
import { removeRootSync } from '../../testing/removeRoot.js'
import { HOST_READ_HEADER_BYTES, HOST_READ_REFUSAL_BYTES, HOST_READ_TIMEOUT_MS, hostReadFile, type HostRun } from './hostReadFile.js'
import { installedPtyHost } from './installedHost.js'

// The host's file name on this OS, as launch.ts looks for it in a version folder.
const BINARY = process.platform === 'win32' ? 'harness-pty.exe' : 'harness-pty'
/** The host's folder, a path of this OS, as launch.ts gives the host's. */
const HOST_FOLDER = resolve(sep, 'h')
const HOST = join(HOST_FOLDER, BINARY)
const FILE = 'C:\\T\\x'
const MAX = 21
const FOLDER = 'C:\\Users\\Đức\\AppData\\Local\\Temp'
/** The host's read failed, and why: the cause the refusal names. */
const readerOld = (cause: 'exit 2' | 'timed out' | 'not found' | 'bad answer') => ({ refused: 'reader_old', cause })
const HEADER_AND_BYTES = '{"size":9}\nthe build'

const dirs: string[] = []
afterEach(() => {
  // A stubbed TEMP would otherwise move every later test's folder.
  vi.unstubAllEnvs()
  // A host the test just ran from the folder can hold its .exe locked for a moment after it exits on Windows (EPERM).
  for (const dir of dirs.splice(0)) removeRootSync(dir)
})

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'host-read-'))
  dirs.push(dir)
  return dir
}

/** A host that exited with [status] after writing [stdout], or that Node could not run as asked ([error]). */
const answering = (status: number | null, stdout = '', error?: Error) =>
  vi.fn<HostRun>(() => ({ status, stdout: Buffer.from(stdout), ...(error ? { error } : {}) }))
const readWith = (run: HostRun) => hostReadFile(FILE, MAX, { binary: () => HOST, run })
const failed = (code: string): Error => Object.assign(new Error(`spawnSync ${code}`), { code })

/** A runtime folder with hosts 0.0.1 and 0.0.2 installed, and `current-pty` naming [current]. */
function runtimeWith(current: string, scripts: Partial<Record<'0.0.1' | '0.0.2', string>> = {}): string {
  const runtime = folder()
  for (const version of ['0.0.1', '0.0.2'] as const) {
    mkdirSync(join(runtime, 'pty', version), { recursive: true })
    writeExecutable(join(runtime, 'pty', version, BINARY), scripts[version] ?? '#!/bin/sh\nexit 0\n')
  }
  writeFileSync(join(runtime, 'pty', 'current-pty'), `${current}\n`)
  return runtime
}

describe('hostReadFile', () => {
  it('reads the header and the bytes the host wrote', () => {
    const run = answering(0, HEADER_AND_BYTES)
    expect(readWith(run)).toEqual({ bytes: Buffer.from('the build'), size: 9 })
    expect(run).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith(HOST, ['read-file', '--max', '21', '--', FILE],
      { cwd: HOST_FOLDER, env: expect.any(Object), timeout: 10_000, maxBuffer: 196_666, windowsHide: true })
    expect(HOST_READ_TIMEOUT_MS).toBe(10_000)
    expect(HOST_READ_HEADER_BYTES).toBe(64)
    expect(HOST_READ_REFUSAL_BYTES).toBe(196_666)
    // A send's max, past the longest refusal: a read's answer sets the room.
    const send = answering(0, HEADER_AND_BYTES)
    hostReadFile(FILE, 20 * 1024 * 1024 + 1, { binary: () => HOST, run: send })
    expect(send.mock.calls[0]![2].maxBuffer).toBe(20 * 1024 * 1024 + 65)
  })

  it('runs the host with no variable of the caller\'s but SystemRoot, and PATH its System32 alone', () => {
    vi.stubEnv('NODE_OPTIONS', '--require ./x.js')
    vi.stubEnv('__COMPAT_LAYER', 'RunAsInvoker')
    vi.stubEnv('TEMP', 'C:\\Elsewhere')
    vi.stubEnv('PATH', 'C:\\Elsewhere\\bin')
    vi.stubEnv('Path', 'C:\\Elsewhere\\bin')
    vi.stubEnv('SystemRoot', 'D:\\Windows')
    const run = answering(0, HEADER_AND_BYTES)
    readWith(run)
    // With none, Windows' own folder.
    vi.stubEnv('SystemRoot', undefined)
    readWith(run)
    expect(run.mock.calls.map((call) => call[2].env)).toEqual([
      { SystemRoot: 'D:\\Windows', PATH: 'D:\\Windows\\System32' },
      { SystemRoot: 'C:\\Windows', PATH: 'C:\\Windows\\System32' },
    ])
  })

  it('reads an empty file, and a read of exactly max bytes with the whole file\'s size', () => {
    expect(readWith(answering(0, '{"size":0}\n'))).toEqual({ bytes: Buffer.alloc(0), size: 0 })
    // The CLI asks for one byte past its limit, so a file too large still arrives here, and its caller names its size.
    expect(readWith(answering(0, `{"size":26214400}\n${'b'.repeat(MAX)}`)))
      .toEqual({ bytes: Buffer.from('b'.repeat(MAX)), size: 26214400 })
  })

  it('takes a refusal naming the longest folder Windows can name, whatever max is', () => {
    /** A host that wrote [line] and exited 1, cut at maxBuffer as spawnSync cuts it. */
    const writing = (line: string): HostRun => (_file, _args, { maxBuffer }) => {
      const out = Buffer.from(line)
      if (out.length <= maxBuffer) return { status: 1, stdout: out }
      return { status: null, stdout: out.subarray(0, maxBuffer), error: failed('ENOBUFS') }
    }
    // 32,767 UTF-16 units, each 6 bytes once escaped (`\u001f`): no refusal line is longer.
    for (const folder of [`${FOLDER}\\2`, '\u001f'.repeat(32_767)]) {
      const line = `${JSON.stringify({ refused: 'not_a_file', folder })}\n`
      for (const max of [1, MAX]) {
        expect(hostReadFile(FILE, max, { binary: () => HOST, run: writing(line) }), `${folder.length} ${max}`)
          .toEqual({ refused: 'not_a_file', folder })
      }
    }
  })

  it('keeps the folder a refusal names, or none', () => {
    for (const refused of ['outside', 'not_a_file', 'linked'] as const) {
      expect(readWith(answering(1, `${JSON.stringify({ refused, folder: FOLDER })}\n`))).toEqual({ refused, folder: FOLDER })
    }
    expect(readWith(answering(1, '{"refused":"outside"}\n'))).toEqual({ refused: 'outside', folder: null })
    expect(readWith(answering(1, '{"refused":"missing","code":"ERROR_FILE_NOT_FOUND"}\n')))
      .toEqual({ refused: 'missing', code: 'ERROR_FILE_NOT_FOUND' })
    expect(readWith(answering(1, '{"refused":"missing","code":"1920"}\n'))).toEqual({ refused: 'missing', code: '1920' })
  })

  it('fails closed on anything else, naming its cause', () => {
    const never = vi.fn<HostRun>()
    expect(hostReadFile(FILE, MAX, { binary: () => null, run: never })).toEqual(readerOld('not found'))
    expect(hostReadFile(FILE, MAX, { binary: () => { throw new Error('no home') }, run: never })).toEqual(readerOld('not found'))
    expect(never).not.toHaveBeenCalled()

    const causes: Array<[string, HostRun, ReturnType<typeof readerOld>]> = [
      ['no binary there', answering(null, '', failed('ENOENT')), readerOld('not found')],
      ['timed out', answering(null, HEADER_AND_BYTES, failed('ETIMEDOUT')), readerOld('timed out')],
      ['an older host: usage on stderr, exit 2', answering(2), readerOld('exit 2')],
      ['exit 2 with a read', answering(2, HEADER_AND_BYTES), readerOld('exit 2')],
      ['exit 2 with a refusal', answering(2, '{"refused":"outside"}\n'), readerOld('exit 2')],
    ]
    for (const [what, run, cause] of causes) expect(readWith(run), what).toEqual(cause)

    const badAnswers: Array<[string, HostRun]> = [
      ['wrote more than the buffer holds', answering(0, HEADER_AND_BYTES, failed('ENOBUFS'))],
      ['could not be run', answering(null, '', failed('EACCES'))],
      ['off Windows', answering(3, '{"unsupported":true}\n')],
      ['ended by a signal, no exit', answering(null, HEADER_AND_BYTES)],
      ['a header with no newline', answering(0, '{"size":9}')],
      ['a header that is not JSON', answering(0, 'size 9\nthe build')],
      ['a header with another key', answering(0, '{"size":9,"path":"C:\\\\T\\\\x"}\nthe build')],
      ['a negative size', answering(0, '{"size":-1}\n')],
      ['a size that is not whole', answering(0, '{"size":1.5}\nx')],
      ['a size as text', answering(0, '{"size":"9"}\nthe build')],
      ['a size past a safe integer', answering(0, '{"size":9007199254740993}\nx')],
      ['a refusal with exit 0', answering(0, '{"refused":"outside"}\n')],
      ['more bytes than max', answering(0, `{"size":22}\n${'b'.repeat(MAX + 1)}`)],
      ['a read with exit 1', answering(1, HEADER_AND_BYTES)],
      ['a refusal with a second line', answering(1, '{"refused":"outside"}\n{"refused":"linked"}\n')],
      ['a refusal and an empty line', answering(1, '{"refused":"outside"}\n\n')],
      ['a refusal over two lines', answering(1, '{"refused":\n"outside"}\n')],
      ['a refusal with no newline', answering(1, '{"refused":"outside"}')],
      ['an unknown refusal', answering(1, '{"refused":"elsewhere","folder":"C:\\\\T"}\n')],
      ['missing with no code', answering(1, '{"refused":"missing"}\n')],
      ['a code that is a path', answering(1, '{"refused":"missing","code":"C:\\\\Users\\\\ken\\\\notes.txt"}\n')],
      ['missing naming a folder', answering(1, '{"refused":"missing","code":"ERROR_FILE_NOT_FOUND","folder":"C:\\\\T"}\n')],
      ['a refusal with another key', answering(1, '{"refused":"linked","folder":"C:\\\\T","path":"C:\\\\T\\\\x"}\n')],
      ['a refusal with another key and no folder', answering(1, '{"refused":"linked","code":"ERROR_FILE_NOT_FOUND"}\n')],
      ['a folder that is null', answering(1, '{"refused":"outside","folder":null}\n')],
      ['an empty folder', answering(1, '{"refused":"outside","folder":""}\n')],
      ['a folder that is a number', answering(1, '{"refused":"outside","folder":7}\n')],
      ['a refusal that is not an object', answering(1, 'null\n')],
      ['a run that throws', () => { throw new Error('spawnSync EINVAL') }],
    ]
    for (const [what, run] of badAnswers) expect(readWith(run), what).toEqual(readerOld('bad answer'))
  })

  it('a rolled-back host fails closed: current-pty names a version without read-file', () => {
    const runtime = runtimeWith('0.0.1')
    const run = answering(2)
    expect(hostReadFile(FILE, MAX, { binary: () => installedPtyHost(runtime), run })).toEqual(readerOld('exit 2'))
    expect(run).toHaveBeenCalledTimes(1)
    expect(run.mock.calls[0]![0]).toBe(join(runtime, 'pty', '0.0.1', BINARY))
  })

  it.skipIf(process.platform === 'win32')('a rolled-back host fails closed when it runs', () => {
    const runtime = runtimeWith('0.0.1', {
      '0.0.1': '#!/bin/sh\necho "usage: harness-pty serve | version | ps --json" >&2\nexit 2\n',
      '0.0.2': `#!/bin/sh\nprintf '{"size":9}\\nthe build'\n`,
    })
    expect(hostReadFile(FILE, MAX, { binary: () => installedPtyHost(runtime) })).toEqual(readerOld('exit 2'))
    // The newer host, once current-pty names it, reads: the refusal above was the older host's answer.
    writeFileSync(join(runtime, 'pty', 'current-pty'), '0.0.2\n')
    expect(hostReadFile(FILE, MAX, { binary: () => installedPtyHost(runtime) })).toEqual({ bytes: Buffer.from('the build'), size: 9 })
  })

  it.skipIf(process.platform === 'win32')('runs the host from its own folder', () => {
    const dir = folder()
    const host = join(dir, BINARY), said = join(dir, 'folder')
    writeExecutable(host, `#!/bin/sh\npwd -P > '${said}'\nprintf '{"size":2}\\nok'\n`)
    expect(realpathSync(process.cwd())).not.toBe(realpathSync(dir))
    expect(hostReadFile(FILE, MAX, { binary: () => host })).toEqual({ bytes: Buffer.from('ok'), size: 2 })
    expect(readFileSync(said, 'utf8')).toBe(`${realpathSync(dir)}\n`)
  })

  it.skipIf(process.platform === 'win32')('passes the path to the host as one argument', () => {
    const dir = folder()
    const host = join(dir, BINARY)
    const said = join(dir, 'arguments')
    writeExecutable(host, `#!/bin/sh\nprintf '%s\\n' "$@" > '${said}'\nprintf '{"size":2}\\nok'\n`)
    const path = 'C:\\Users\\Đức\\Báo cáo & "ảnh" 100%.zip'
    expect(hostReadFile(path, MAX, { binary: () => host })).toEqual({ bytes: Buffer.from('ok'), size: 2 })
    expect(readFileSync(said, 'utf8')).toBe(`read-file\n--max\n21\n--\n${path}\n`)
  })

  // A shell script is no program on Windows. Node, copied as the host, runs the script `read-file` it is given only from a
  // working folder that holds one.
  it.runIf(process.platform === 'win32')('on Windows runs the host from its own folder', () => {
    const dir = folder()
    const host = join(dir, BINARY), said = join(dir, 'folder')
    copyFileSync(process.execPath, host)
    writeFileSync(join(dir, 'read-file'), `process.getBuiltinModule('node:fs').writeFileSync(${JSON.stringify(said)}, process.cwd())
process.stdout.write('{"size":2}\\nok')
`)
    expect(realpathSync.native(process.cwd())).not.toBe(realpathSync.native(dir))
    expect(hostReadFile(FILE, MAX, { binary: () => host })).toEqual({ bytes: Buffer.from('ok'), size: 2 })
    expect(realpathSync.native(readFileSync(said, 'utf8'))).toBe(realpathSync.native(dir))
  })

  it.runIf(process.platform === 'win32')('on Windows passes the path to the built host as one argument', (context) => {
    // The harness-pty.exe built from this checkout's pty/, which windows.yml names: on CI every case runs.
    const host = process.env.HARNESS_PTY_BIN
    if (!host) {
      if (process.env.CI) throw new Error('Set HARNESS_PTY_BIN to the harness-pty.exe built from pty/ to run this case.')
      return context.skip()
    }
    // The account's folder, as the host names it when it refuses a path outside it, unopened.
    const outside = hostReadFile(join(process.env.SystemRoot ?? 'C:\\Windows', 'win.ini'), MAX, { binary: () => host })
    const account = 'folder' in outside ? outside.folder : null
    if (!account) throw new Error(`The built host named no folder: ${JSON.stringify(outside)}`)
    const dir = mkdtempSync(join(account, 'host-read-'))
    dirs.push(dir)
    writeFileSync(join(dir, 'Báo cáo & ảnh 100%.zip'), 'ok')
    const read = (name: string) => hostReadFile(join(dir, name), MAX, { binary: () => host })
    expect(read('Báo cáo & ảnh 100%.zip')).toEqual({ bytes: Buffer.from('ok'), size: 2 })
    // A `"` reaches it too: no file's name holds one, and without it the name is the file's above.
    expect(read('Báo cáo & "ảnh" 100%.zip')).toEqual({ refused: 'missing', code: 'ERROR_INVALID_NAME' })
  })
})
