// Codex profile discovery on Windows (#5399). Codex reads one thing, the CODEX_HOME variable (else %USERPROFILE%\.codex),
// so a Windows user names a second home with a .cmd, .bat or .ps1 wrapper on Path, a PowerShell profile, the variable
// the daemon inherited, or a %USERPROFILE%\.codex-* folder. Each is read as data, never run, under the same bounds.
// The first part runs on any OS against a fixture of what Node answers on NTFS (files 0o100666: no execute bit); the
// second runs on the Windows runner against real files.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { discoverCodexProfiles, resetDiscoveryForTests, type DiscoveryFs } from './codexProfileDiscovery.js'
import { profileLabel } from './codexProfiles.js'

afterEach(() => resetDiscoveryForTests())

const HOME = 'C:\\Users\\u'
const NPM = 'C:\\Users\\u\\AppData\\Roaming\\npm'

/** A file system of Windows paths: folders list their names, files hold their bytes. `calls` logs each call. */
function fixture(files: Record<string, string | Buffer>, calls: string[] = []): DiscoveryFs {
  const tree = new Map<string, Set<string> | Buffer>()
  const folder = (path: string): Set<string> => {
    const node = tree.get(path)
    if (node instanceof Set) return node
    const made = new Set<string>()
    tree.set(path, made)
    const cut = path.lastIndexOf('\\')
    if (cut > 2) folder(path.slice(0, cut)).add(path.slice(cut + 1))
    return made
  }
  for (const [path, content] of Object.entries(files)) {
    const cut = path.lastIndexOf('\\')
    folder(path.slice(0, cut)).add(path.slice(cut + 1))
    tree.set(path, Buffer.isBuffer(content) ? content : Buffer.from(content))
  }
  const node = (path: string) => {
    const found = tree.get(path)
    if (found === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
    return found
  }
  return {
    readdir: async (path) => {
      calls.push(`readdir ${path}`)
      const found = node(path)
      if (!(found instanceof Set)) throw Object.assign(new Error(`ENOTDIR: ${path}`), { code: 'ENOTDIR' })
      return [...found]
    },
    stat: async (path) => {
      calls.push(`stat ${path}`)
      const found = node(path)
      return { isFile: () => Buffer.isBuffer(found), size: Buffer.isBuffer(found) ? found.length : 0, mode: Buffer.isBuffer(found) ? 0o100666 : 0o40666 }
    },
    realpath: async (path) => (node(path), path),
    access: async (path) => void node(path),
    open: async (path) => {
      const found = node(path)
      if (!Buffer.isBuffer(found)) throw Object.assign(new Error(`EISDIR: ${path}`), { code: 'EISDIR' })
      return {
        read: async (buffer, offset, length, position) => ({ bytesRead: found.copy(buffer, offset, position, position + length) }),
        close: async () => {},
      }
    },
  }
}

/** UTF-16LE with its byte-order mark: what Windows PowerShell's `>>` and Out-File write. */
const utf16 = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])

const ENVIRONMENT = {
  Path: `C:\\Windows\\system32;${NPM};C:\\Program Files\\nodejs`,
  USERPROFILE: HOME,
  OneDrive: `${HOME}\\OneDrive`,
  APPDATA: `${HOME}\\AppData\\Roaming`,
  TERM: 'xterm',
}

async function scan(files: Record<string, string | Buffer>, environment: Record<string, string> = ENVIRONMENT, calls: string[] = []) {
  return discoverCodexProfiles({ home: HOME, environment, platform: 'win32' }, { fs: fixture(files, calls) })
}

async function found(files: Record<string, string | Buffer>, environment: Record<string, string> = ENVIRONMENT) {
  return [...(await scan(files, environment)).paths].sort()
}

describe('codex profile discovery on Windows paths, on any OS', () => {
  it('finds a %USERPROFILE%\\.codex-* folder with its config, as on a Mac', async () => {
    expect(await found({
      [`${HOME}\\.codex\\config.toml`]: '',
      [`${HOME}\\.codex-work\\config.toml`]: '',
      [`${HOME}\\.codex-empty\\notes.txt`]: '',
    })).toEqual([`${HOME}\\.codex`, `${HOME}\\.codex-work`])
  })

  it('reads .cmd, .bat and .ps1 wrappers on Path as data, by their name, with no execute bit', async () => {
    expect(await found({
      // npm's own shims name no CODEX_HOME.
      [`${NPM}\\codex.cmd`]: '@ECHO off\r\nGOTO start\r\n:start\r\nSETLOCAL\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n',
      [`${NPM}\\codex.ps1`]: '#!/usr/bin/env pwsh\r\n$basedir=Split-Path $MyInvocation.MyCommand.Definition -Parent\r\n& "node$exe"  "$basedir/node_modules/@openai/codex/bin/codex.js" $args\r\n',
      [`${NPM}\\codex-a.cmd`]: '@echo off\r\nset "CODEX_HOME=C:\\Users\\u\\.codex-a"\r\ncodex %*\r\n',
      [`${NPM}\\codex-b.ps1`]: '$env:CODEX_HOME = "$env:USERPROFILE\\.codex-b"\r\n& codex @args\r\n',
      [`${NPM}\\codex-c.bat`]: 'set CODEX_HOME=%USERPROFILE%\\.codex-c&& codex %*\r\n',
      [`${NPM}\\codex-d.cmd`]: '@call "C:\\tools\\codex-d-inner.cmd" %*\r\n',
      'C:\\tools\\codex-d-inner.cmd': 'SET "CODEX_HOME=D:\\codex-d"\r\n',
      [`${NPM}\\codex.exe`]: Buffer.from([0x4d, 0x5a, 0x90, 0x00]),
    })).toEqual([`${HOME}\\.codex-a`, `${HOME}\\.codex-b`, `${HOME}\\.codex-c`, 'D:\\codex-d'])
  })

  it('reads PowerShell profiles under Documents and OneDrive, with what they dot-source, in UTF-8 or UTF-16', async () => {
    expect(await found({
      [`${HOME}\\Documents\\PowerShell\\Microsoft.PowerShell_profile.ps1`]:
        "\ufefffunction codex-f { $env:CODEX_HOME = 'C:\\Users\\u\\.codex-f'; codex @args }\r\n. \"$HOME\\scripts\\codex-env.ps1\"\r\n",
      [`${HOME}\\scripts\\codex-env.ps1`]: "Set-Item -Path Env:CODEX_HOME -Value 'C:\\Users\\u\\.codex-g'\r\n",
      [`${HOME}\\OneDrive\\Documents\\WindowsPowerShell\\profile.ps1`]: utf16("$env:CODEX_HOME = 'C:\\Users\\u\\.codex-h'\r\n"),
      [`${HOME}\\Documents\\WindowsPowerShell\\Microsoft.PowerShell_profile.ps1`]:
        "[Environment]::SetEnvironmentVariable('CODEX_HOME', 'C:\\Users\\u\\.codex-i', 'User')\r\n",
    })).toEqual([`${HOME}\\.codex-f`, `${HOME}\\.codex-g`, `${HOME}\\.codex-h`, `${HOME}\\.codex-i`])
  })

  it('takes the inherited CODEX_HOME, and reads Path however Windows spells it', async () => {
    const files = { [`${NPM}\\codex-a.cmd`]: 'set "CODEX_HOME=C:\\Users\\u\\.codex-a"\r\n' }
    const { Path, ...rest } = ENVIRONMENT
    expect(await found(files, { ...rest, PATH: Path, CODEX_HOME: 'E:\\codex-inherited' }))
      .toEqual([`${HOME}\\.codex-a`, 'E:\\codex-inherited'])
  })

  it('takes nothing computed, relative, remote or out of bounds, and nothing but CODEX_HOME', async () => {
    expect(await found({
      [`${NPM}\\computed.ps1`]: '$env:CODEX_HOME = "$(Get-Location)\\.codex-x"\r\n$env:CODEX_HOME = $codexHome\r\n',
      [`${NPM}\\invoked.ps1`]: "Invoke-Expression '$env:CODEX_HOME = \"C:\\evil\"'\r\niex \"`$env:CODEX_HOME='C:\\evil2'\"\r\n",
      [`${NPM}\\remote.ps1`]: "$env:CODEX_HOME = '\\\\server\\share\\codex'\r\n$env:CODEX_HOME = '\\\\?\\C:\\device'\r\n",
      [`${NPM}\\unknown.cmd`]: 'set CODEX_HOME=%NOT_SET%\\x\r\nset CODEX_HOME=!DELAYED!\\x\r\nset CODEX_HOME=.codex-rel\r\nset /p CODEX_HOME=Where? \r\n',
      [`${NPM}\\other.cmd`]: 'set "OTHER_HOME=C:\\Users\\u\\.codex-other"\r\n',
      [`${NPM}\\escaped.cmd`]: 'set CODEX_HOME=C:\\Users\\u\\.codex^&x\r\n',
      [`${NPM}\\huge.cmd`]: `set "CODEX_HOME=C:\\Users\\u\\.codex-huge"\r\nrem ${'x'.repeat(64 * 1024)}\r\n`,
      [`${NPM}\\notes.txt`]: 'set "CODEX_HOME=C:\\Users\\u\\.codex-txt"\r\n',
    })).toEqual([])
  })

  it('takes after `=` only a quoted string or a lone $env: or $HOME, as PowerShell does', async () => {
    expect(await found({
      // A bare word after `=` is a command PowerShell runs, and `$env:X\y` does not parse: neither sets CODEX_HOME.
      [`${NPM}\\bare.ps1`]: '$env:CODEX_HOME = C:\\Users\\u\\.codex-bare\r\n$env:CODEX_HOME = $env:USERPROFILE\\.codex-joined\r\n',
      [`${NPM}\\lone.ps1`]: '$env:CODEX_HOME = $env:WORK_CODEX\r\n',
      [`${NPM}\\joined.ps1`]: "$env:CODEX_HOME='C:\\a'+'\\b'\r\n",
      [`${NPM}\\braced.ps1`]: "${env:CODEX_HOME} = 'C:\\Users\\u\\.codex-braced'\r\n",
    }, { ...ENVIRONMENT, WORK_CODEX: 'C:\\Users\\u\\.codex-work' })).toEqual([`${HOME}\\.codex-braced`, `${HOME}\\.codex-work`])
  })

  it('reads the user\'s own Path folders first, however many system folders come before them', async () => {
    const system = Array.from({ length: 30 }, (_, i) => `C:\\Program Files\\tool${i}`).join(';')
    expect(await found({ [`${NPM}\\codex-a.cmd`]: 'set "CODEX_HOME=C:\\Users\\u\\.codex-a"\r\n' }, { ...ENVIRONMENT, Path: `${system};${NPM}` }))
      .toEqual([`${HOME}\\.codex-a`])
  })

  it('reads a folder PowerShell adds to Path with +=', async () => {
    expect(await found({
      [`${HOME}\\Documents\\PowerShell\\profile.ps1`]: '$env:Path += ";C:\\Users\\u\\tools"\r\n',
      [`${HOME}\\tools\\codex-z.cmd`]: 'set "CODEX_HOME=C:\\Users\\u\\.codex-z"\r\n',
    })).toEqual([`${HOME}\\.codex-z`])
  })

  it('reads the forms profiles write: a trailing comment, Env:\\, -Force, an ANSI file', async () => {
    expect(await found({
      [`${NPM}\\a.ps1`]: "[Environment]::SetEnvironmentVariable('CODEX_HOME', 'C:\\Users\\u\\.codex-a', 'User') # work\r\n",
      [`${NPM}\\b.ps1`]: "Set-Item Env:\\CODEX_HOME 'C:\\Users\\u\\.codex-b' -Force\r\n",
      [`${NPM}\\c.cmd`]: Buffer.from('set "CODEX_HOME=C:\\Users\\Jos\xe9\\.codex-c"\r\n', 'latin1'),
    })).toEqual(['C:\\Users\\Jos\u00e9\\.codex-c', `${HOME}\\.codex-a`, `${HOME}\\.codex-b`])
  })

  it('takes no alternate data stream, no HOME cmd does not have, and no XDG_CONFIG_HOME that is not a local path', async () => {
    const calls: string[] = []
    const result = await scan({
      [`${NPM}\\stream.cmd`]: 'set "CODEX_HOME=C:\\Users\\u\\.codex::$INDEX_ALLOCATION"\r\nset CODEX_HOME=%HOME%\\.codex-home\r\n',
    }, { ...ENVIRONMENT, XDG_CONFIG_HOME: '\\\\server\\share\\config' }, calls)
    expect([...result.paths]).toEqual([])
    expect(calls.filter((call) => call.includes('server'))).toEqual([])
  })

  it('takes at most 64 profiles, marked incomplete past them', async () => {
    const lines = Array.from({ length: 100 }, (_, i) => `set "CODEX_HOME=C:\\codex-${i}"`).join('\r\n')
    const result = await scan({ [`${NPM}\\many.cmd`]: lines })
    expect(result.paths.size).toBe(64)
    expect(result.complete).toBe(false)
  })

  it('looks at a script a file names again and again once', async () => {
    const calls: string[] = []
    await scan({
      [`${NPM}\\again.cmd`]: 'call "C:\\same.cmd"\r\n'.repeat(2000),
      'C:\\same.cmd': 'rem nothing\r\n',
    }, ENVIRONMENT, calls)
    expect(calls.filter((call) => call === 'stat C:\\same.cmd')).toHaveLength(1)
  })

  it('follows a wrapper no deeper than its bound', async () => {
    const files: Record<string, string> = { [`${NPM}\\codex-deep.cmd`]: 'call "C:\\deep\\1.cmd"\r\n' }
    for (let level = 1; level <= 6; level++) {
      files[`C:\\deep\\${level}.cmd`] = `set "CODEX_HOME=C:\\deep\\home-${level}"\r\ncall "C:\\deep\\${level + 1}.cmd"\r\n`
    }
    expect(await found(files)).toEqual(['C:\\deep\\home-1', 'C:\\deep\\home-2', 'C:\\deep\\home-3', 'C:\\deep\\home-4'])
  })
})

describe('a profile\'s label', () => {
  it('is its folder\'s name on Windows, as on a Mac', () => {
    expect(profileLabel('C:\\Users\\u\\.codex-work', 'win32')).toBe('.codex-work')
    expect(profileLabel('/Users/u/.codex-work', 'darwin')).toBe('.codex-work')
    // A backslash is a character of a Mac's or Linux's file name, not a separator.
    expect(profileLabel('/home/u/odd\\name', 'linux')).toBe('odd\\name')
  })
})

describe.runIf(process.platform === 'win32')('codex profile discovery on the Windows runner', () => {
  const homes: string[] = []
  afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }) })

  it('finds each way a Windows user names a second CODEX_HOME, in real files', async () => {
    const home = mkdtempSync(join(tmpdir(), 'codex-discovery-'))
    homes.push(home)
    const write = (path: string, content: string) => {
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, content)
    }
    const bin = join(home, 'AppData', 'Roaming', 'npm')
    write(join(home, '.codex-work', 'config.toml'), '')
    write(join(bin, 'codex-a.cmd'), `@echo off\r\nset "CODEX_HOME=${home}\\.codex-a"\r\ncodex %*\r\n`)
    write(join(bin, 'codex-b.ps1'), '$env:CODEX_HOME = "$env:USERPROFILE\\.codex-b"\r\n& codex @args\r\n')
    write(join(home, 'Documents', 'PowerShell', 'Microsoft.PowerShell_profile.ps1'),
      `function codex-c { $env:CODEX_HOME = '${home}\\.codex-c'; codex @args }\r\n`)
    const result = await discoverCodexProfiles({ home, environment: { Path: `${bin};C:\\Windows\\system32`, USERPROFILE: home } })
    expect([...result.paths].sort()).toEqual(
      [join(home, '.codex-a'), join(home, '.codex-b'), join(home, '.codex-c'), join(home, '.codex-work')])
    expect(result.complete).toBe(true)
  })
})
