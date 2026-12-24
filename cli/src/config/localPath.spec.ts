import { readFileSync } from 'node:fs'
import { win32 } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  assertHarnessSettings, HARNESS_PATH_SETTINGS, LocalPathRefused, pathEntries, pathFlag, plainPath, refusedFlag, refusedFolder, refusedPath,
} from './localPath.js'
import { envFilePath, homePath } from './envFields.js'

const vectors = JSON.parse(readFileSync(new URL('./__fixtures__/local-path-vectors.json', import.meta.url), 'utf8')) as { refused: string[]; taken: string[] }
const plainVectors = JSON.parse(readFileSync(new URL('./__fixtures__/plain-path-vectors.json', import.meta.url), 'utf8')) as { plain: [string, string][]; kept: string[] }

describe('refusedPath', () => {
  it.each(vectors.refused)('refuses %j on Windows', (value) => {
    expect(refusedPath(value, 'win32')).toBe(true)
  })
  it.each(vectors.taken)('takes %j on Windows', (value) => {
    expect(refusedPath(value, 'win32')).toBe(false)
  })
  it('takes every value off Windows', () => {
    for (const value of [...vectors.refused, ...vectors.taken]) {
      expect(refusedPath(value, 'darwin')).toBe(false)
      expect(refusedPath(value, 'linux')).toBe(false)
    }
  })
})

describe('plainPath', () => {
  it.each(plainVectors.plain)('makes %j plain on Windows', (written, plain) => {
    expect(plainPath(written, 'win32')).toBe(plain)
  })
  it.each(plainVectors.kept)('keeps %j as written on Windows', (value) => {
    expect(plainPath(value, 'win32')).toBe(value)
  })
  it('keeps every value as written off Windows', () => {
    for (const value of [...plainVectors.plain.map(([written]) => written), ...plainVectors.kept]) {
      expect(plainPath(value, 'darwin')).toBe(value)
      expect(plainPath(value, 'linux')).toBe(value)
    }
  })
})

describe('assertHarnessSettings', () => {
  const share = '\\\\127.0.0.1\\x'
  it.each(['HARNESS_ENV_FILE', 'DOTENV_CONFIG_PATH', 'ADAPTER_DATA_DIR', 'ADAPTER_COMPUTER_ID_FILE', 'HARNESS_PTY_DIR', 'CODEX_HOME', 'DSH_DIR'])(
    'refuses %s on a network share, naming the setting and never its value', (name) => {
      const error = (() => { try { assertHarnessSettings({ [name]: share }, 'win32') } catch (e) { return e } })()
      expect(error).toBeInstanceOf(LocalPathRefused)
      expect((error as Error).message).toBe(`${name} must be a full path on this computer.`)
      expect((error as Error).message).not.toContain('127.0.0.1')
    })

  it('refuses a program setting that names a share, and takes a bare name, which is looked up on PATH', () => {
    expect(() => assertHarnessSettings({ CODEX_PATH: `${share}\\codex.exe` }, 'win32')).toThrow('CODEX_PATH must be a full path on this computer.')
    expect(() => assertHarnessSettings({ CODEX_PATH: 'codex', HARNESS_TUI_BIN: 'harness-tui' }, 'win32')).not.toThrow()
  })

  it('never refuses what the OS owns, nor a list setting', () => {
    const owned = { USERPROFILE: share, HOMEDRIVE: '\\\\h', HOMEPATH: '\\s', APPDATA: share, LOCALAPPDATA: share, TEMP: share, TMP: share,
      SystemRoot: share, ComSpec: `${share}\\cmd.exe`, ProgramFiles: share, PATH: `${share};C:\\Windows`, HARNESS_HOMEBREW_PREFIXES: share }
    expect(() => assertHarnessSettings(owned, 'win32')).not.toThrow()
    for (const name of Object.keys(owned)) expect(HARNESS_PATH_SETTINGS).not.toHaveProperty(name)
  })

  it('takes local values and empty ones, and every value off Windows', () => {
    expect(() => assertHarnessSettings({ ADAPTER_DATA_DIR: 'C:\\h\\data', HARNESS_ENV_FILE: '', CODEX_HOME: '.codex' }, 'win32')).not.toThrow()
    expect(() => assertHarnessSettings({ ADAPTER_DATA_DIR: share }, 'linux')).not.toThrow()
  })
})

describe('pathFlag', () => {
  it('refuses a flag that names a share or a drive-relative path, naming the flag', () => {
    expect(() => pathFlag('--to', '\\\\h\\s\\out.zip', 'win32')).toThrow('--to must be a full path on this computer.')
    expect(() => pathFlag('--to', 'C:out.zip', 'win32')).toThrow(LocalPathRefused)
    expect(pathFlag('--to', 'out.zip', 'win32')).toBe('out.zip')
    expect(refusedFlag('--file', '\\\\h\\s\\a.txt', 'win32')).toBe('--file must be a full path on this computer.')
    expect(refusedFlag('--file', 'a.txt', 'win32')).toBeNull()
    expect(refusedFlag('--file', undefined, 'win32')).toBeNull()
    expect(refusedFolder('\\\\h\\s\\repo', 'win32')).toBe('The folder must be on this computer: map a network folder to a drive letter.')
    expect(refusedFolder('Z:\\repo', 'win32')).toBeNull()
    expect(refusedFolder(null, 'win32')).toBeNull()
    expect(pathFlag('--to', '\\\\h\\s', 'darwin')).toBe('\\\\h\\s')
  })
})

describe('pathEntries', () => {
  it("drops PATH's network entries on Windows and keeps the rest in order", () => {
    expect(pathEntries('\\\\h\\tools;C:\\Windows;;//h/bin;C:\\Git\\cmd;\\\\?\\UNC\\h\\s', 'win32')).toEqual(['C:\\Windows', 'C:\\Git\\cmd'])
    expect(pathEntries('/usr/bin:/bin', 'darwin')).toEqual(['/usr/bin', '/bin'])
    expect(pathEntries(undefined, 'win32')).toEqual([])
    // A relative entry is looked in from whatever folder the lookup runs in: dropped on Windows.
    expect(pathEntries('tools;.\\bin;\\root;C:rel;C:\\ok', 'win32')).toEqual(['C:\\ok'])
    // As Node's spawn reads a Windows PATH: a quoted entry may hold a `;`, and a quoted share is a share.
    expect(pathEntries('"C:\\a;b";"\\\\h\\s";\'C:\\c\'', 'win32')).toEqual(['C:\\a;b', 'C:\\c'])
  })

  it("reads this host's PATH as Windows' on a Windows host, where only a drive's full paths count", () => {
    expect(pathEntries('C:\\bin;/usr/bin;\\\\h\\s', undefined, ';')).toEqual(['C:\\bin'])
    expect(pathEntries('/usr/bin:/bin', undefined, ':')).toEqual(['/usr/bin', '/bin'])
    // A test on a Mac or Linux reads a Windows PATH of this host's folders.
    expect(pathEntries('/tmp/x;\\\\h\\s', 'win32', ':')).toEqual(['/tmp/x'])
  })
})

describe('the readers that resolve a setting', () => {
  it('homePath and envFilePath refuse a share on Windows rather than resolve it', () => {
    expect(() => homePath('\\\\h\\s', 'C:\\Users\\a', win32)).toThrow(LocalPathRefused)
    expect(() => envFilePath({ HARNESS_ENV_FILE: '\\\\h\\s\\x.env' }, 'C:\\Users\\a', 'win32')).toThrow('HARNESS_ENV_FILE must be a full path on this computer.')
  })
})
