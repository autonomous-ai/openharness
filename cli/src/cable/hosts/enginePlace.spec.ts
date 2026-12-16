import { describe, expect, it } from 'vitest'
import { enginePlace, underPlace, type PlaceRow } from './enginePlace.js'

const table = (...rows: PlaceRow[]): Map<number, PlaceRow> => new Map(rows.map((row) => [row.pid, row]))
const row = (pid: number, ppid: number, executable: string, args = executable, more: Partial<PlaceRow> = {}): PlaceRow =>
  ({ pid, ppid, executable, args, generation: `g${pid}`, ...more })

const terminal = row(100, 1, '/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal')
const zsh = row(200, 100, '-zsh')

describe('enginePlace', () => {
  it('a native Claude Code in zsh: the place is zsh, with its generation', () => {
    expect(enginePlace(300, table(terminal, zsh, row(300, 200, 'claude')), 'claude')).toEqual({ pid: 200, generation: 'g200' })
  })

  it('a native Codex under its npm launcher: the place is the shell above node, not node', () => {
    const codex = row(300, 250, 'codex',
      '/opt/homebrew/lib/node_modules/@openai/codex/node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/codex/codex')
    const node = row(250, 200, 'node', 'node /opt/homebrew/bin/codex')
    expect(enginePlace(300, table(terminal, zsh, node, codex), 'codex')).toEqual({ pid: 200, generation: 'g200' })
  })

  const npm = String.raw`C:\Users\u\AppData\Roaming\npm`
  const codexExe = row(400, 390, String.raw`${npm}\node_modules\@openai\codex\vendor\x86_64-pc-windows-msvc\codex\codex.exe`)
  const node = row(390, 380, String.raw`C:\Program Files\nodejs\node.exe`,
    String.raw`"C:\Program Files\nodejs\node.exe" "${npm}\node_modules\@openai\codex\bin\codex.js"`)
  const pwsh = row(370, 360, String.raw`C:\Program Files\PowerShell\7\pwsh.exe`)
  const windowsTerminal = row(360, 4, 'WindowsTerminal.exe')
  const cmdExe = String.raw`C:\WINDOWS\system32\cmd.exe`

  it.each([
    ['its npm shim', String.raw`${cmdExe} /d /s /c "${npm}\codex.cmd"`],
    ['the shim and its arguments in one quoted line', String.raw`${cmdExe} /d /s /c ""${npm}\codex.cmd" resume 0199a1b2""`],
    ['CMD /C in capitals, from a folder with a space', String.raw`CMD.EXE /C "C:\Program Files\nodejs\codex.cmd"`],
  ])('Codex on Windows: codex.exe ← node codex.js ← cmd.exe /c %s ← pwsh: the place is pwsh', (_, args) => {
    const cmd = row(380, 370, cmdExe, args)
    expect(enginePlace(400, table(windowsTerminal, pwsh, cmd, node, codexExe), 'codex')).toEqual({ pid: 370, generation: 'g370' })
  })

  it.each([
    ['an interactive cmd.exe', `"${cmdExe}" `],
    ['a cmd.exe that keeps running (/k)', String.raw`${cmdExe} /k "${npm}\codex.cmd"`],
    ['a cmd.exe whose /c runs another command', String.raw`${cmdExe} /c C:\work\start.bat`],
  ])('%s is a place', (_, args) => {
    const claude = row(500, 490, String.raw`C:\Users\u\.local\bin\claude.exe`)
    const cmd = row(490, 360, cmdExe, args)
    expect(enginePlace(500, table(windowsTerminal, cmd, claude), 'claude')).toEqual({ pid: 490, generation: 'g490' })
  })

  it("a bun runner of the engine's script is skipped", () => {
    const bun = row(250, 200, 'bun', 'bun /Users/u/.bun/install/global/node_modules/@anthropic-ai/claude-code/cli.js')
    expect(enginePlace(300, table(terminal, zsh, bun, row(300, 250, 'claude')), 'claude')).toEqual({ pid: 200, generation: 'g200' })
  })

  it('an interactive shell that ran the engine with -c is the place', () => {
    const sh = row(200, 100, '/bin/sh', '/bin/sh -i -c exec "$0" "$@" sh codex')
    expect(enginePlace(300, table(terminal, sh, row(300, 200, 'codex')), 'codex')).toEqual({ pid: 200, generation: 'g200' })
  })

  it('a shell running the engine with zsh -c is the place', () => {
    const shell = row(200, 100, 'zsh', 'zsh -c claude --resume 0199a1b2')
    expect(enginePlace(300, table(terminal, shell, row(300, 200, 'claude')), 'claude')).toEqual({ pid: 200, generation: 'g200' })
  })

  it('a process launchd holds has none', () => {
    expect(enginePlace(300, table(row(300, 1, 'codex', 'codex app-server')), 'codex')).toBeUndefined()
  })

  it('launchers up to launchd: none', () => {
    const launcher = row(250, 1, 'node', 'node /opt/homebrew/bin/codex app-server')
    expect(enginePlace(300, table(launcher, row(300, 250, 'codex')), 'codex')).toBeUndefined()
  })

  it('a pid the table does not hold: none', () => {
    expect(enginePlace(300, table(terminal, zsh), 'claude')).toBeUndefined()
  })

  it('a parent started after its child ends the walk: none', () => {
    const later = row(490, 360, String.raw`C:\Program Files\PowerShell\7\pwsh.exe`, 'pwsh.exe', { startMarker: 'w:2000' })
    const claude = row(500, 490, 'claude.exe', 'claude.exe', { startMarker: 'w:1000' })
    expect(enginePlace(500, table(windowsTerminal, later, claude), 'claude')).toBeUndefined()
  })
})

describe('underPlace', () => {
  const tool = row(400, 300, '/bin/ls')
  const rows = table(terminal, zsh, row(300, 200, 'claude'), tool)

  it('a process under the shell is', () => {
    expect(underPlace(300, rows, { pid: 200, generation: 'g200' })).toBe(true)
    expect(underPlace(400, rows, { pid: 200, generation: 'g200' })).toBe(true)
  })

  it('the shell itself is not', () => {
    expect(underPlace(200, rows, { pid: 200, generation: 'g200' })).toBe(false)
  })

  it('the same pid with another generation is not', () => {
    expect(underPlace(300, rows, { pid: 200, generation: 'g999' })).toBe(false)
  })

  it('a process elsewhere is not', () => {
    expect(underPlace(100, rows, { pid: 200, generation: 'g200' })).toBe(false)
  })
})
