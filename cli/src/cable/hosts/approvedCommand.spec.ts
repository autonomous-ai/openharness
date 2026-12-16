/**
 * The approved command, read from a child's command line: each engine's captured wrapper gives back the command it
 * ran, any other line gives nothing, and only a whole summary equal to the prompt's approves it.
 */
import { describe, expect, it } from 'vitest'
import { askedSummary } from '../../deviceClaude/asked.js'
import { approvedCommand, approves, hasCapturedForm, wholeSummary } from './approvedCommand.js'
import {
  argv, child, CODEX_LINUX, CODEX_MAC, CODEX_WIN, GIT_BASH, LINUX, line, MAC, NAMES, RAN, type CapturedName,
} from './__fixtures__/approvedCommandLines.js'

/** Fake keys, joined at run time: GitHub's push protection refuses a token-shaped literal on one line. */
const fake = (...parts: string[]) => parts.join('')
const KEY = fake('sk-', 'F4keKey0'.repeat(4))

describe('approvedCommand', () => {
  it('the captured lines are stored as taken, and each builder gives its row back from the command it ran', () => {
    for (const name of NAMES) expect(line(name).endsWith('\n') || line(name).includes('\r'), name).toBe(false)
    expect(line('windows-codex').split('\n')).toHaveLength(2) // its one real LF
    expect(MAC(RAN.posix)).toEqual(child('macos-claude-bash'))
    expect(LINUX(RAN.posix)).toEqual(child('linux-claude-bash'))
    expect(CODEX_MAC(RAN.posix)).toEqual(child('macos-codex'))
    expect(CODEX_LINUX(RAN.posix)).toEqual(child('linux-codex'))
    expect(GIT_BASH(RAN.gitBash)).toEqual(child('windows-claude-gitbash'))
    expect(CODEX_WIN(RAN.codexWindows)).toEqual(child('windows-codex'))
  })

  it('each Windows argv is its line as CommandLineToArgvW reads it', () => {
    const heads = {
      'windows-claude-gitbash': ['C:\\x\\git\\bin\\bash.exe -c "', 'C:\\x\\git\\bin\\bash.exe', '-c'],
      'windows-codex': ['"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "',
        'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', '-Command'],
    } as const
    for (const [name, [head, program, flag]] of Object.entries(heads)) {
      const text = line(name as CapturedName)
      // Nothing on these lines that the documented rules read in more than one way.
      expect(text).not.toMatch(/\t|""|\\\\+"/)
      expect(text.startsWith(head) && text.endsWith('"'), name).toBe(true)
      expect(argv(name as CapturedName)).toEqual([program, flag, text.slice(head.length, -1).replaceAll('\\"', '"')])
    }
    // A backslash before anything but a quote stays as it is.
    expect(argv('windows-claude-gitbash')[2]).toContain(`export TEMP='C:\\Users\\person\\AppData\\Local\\Temp'`)
    expect(argv('windows-codex')).toEqual(['C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      '-Command', `try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}\n${RAN.codexWindows}`])
  })

  it.each([
    ['claude', 'darwin', 'macos-claude-bash', RAN.posix], ['claude', 'linux', 'linux-claude-bash', RAN.posix],
    ['claude', 'win32', 'windows-claude-gitbash', RAN.gitBash], ['codex', 'darwin', 'macos-codex', RAN.posix],
    ['codex', 'linux', 'linux-codex', RAN.posix], ['codex', 'win32', 'windows-codex', RAN.codexWindows],
  ] as const)('%s on %s: the captured row gives the command it ran, and approves its prompt', (engine, platform, name, ran) => {
    expect(approvedCommand(engine, platform, child(name))).toBe(ran)
    expect(approves(engine, platform, child(name), askedSummary('Bash', { command: ran }))).toBe(true)
  })

  it.each([
    ['claude', 'darwin', MAC], ['claude', 'linux', LINUX], ['claude', 'win32', GIT_BASH],
    ['codex', 'darwin', CODEX_MAC], ['codex', 'linux', CODEX_LINUX], ['codex', 'win32', CODEX_WIN],
  ] as const)('%s on %s: any command in its captured row, quotes and all, uncut', (engine, platform, form) => {
    for (const command of ['npm test', `echo "it's"`, `echo ${'a'.repeat(245)}`]) {
      expect(approvedCommand(engine, platform, form(command))).toBe(command)
      expect(approves(engine, platform, form(command), askedSummary('Bash', { command }))).toBe(command.length < 197)
    }
  })

  it('anchors on the tail: the Linux line\'s earlier \'eval\' is not the command', () => {
    expect(line('linux-claude-bash').split('eval')).toHaveLength(3)
    expect(approvedCommand('claude', 'linux', child('linux-claude-bash'))).toBe(RAN.posix)
  })

  it('a Windows row without its argv matches nothing, its line never read', () => {
    expect(approvedCommand('claude', 'win32', { args: line('windows-claude-gitbash') })).toBeNull()
    expect(approvedCommand('codex', 'win32', { args: line('windows-codex') })).toBeNull()
  })

  it('Claude Code\'s PowerShell tool holds its command on no part of its line', () => {
    expect(line('windows-claude-powershell-tool')).not.toContain('ping')
    expect(approvedCommand('claude', 'win32', { args: line('windows-claude-powershell-tool') })).toBeNull()
  })

  it.each([
    ['caffeinate', 'claude', 'darwin', { args: 'caffeinate -i -t 300' }],
    ['a login shell', 'codex', 'darwin', { args: `/bin/zsh -lc ${RAN.posix}` }],
    ['a shell not captured', 'codex', 'linux', { args: `/bin/sh -c ${RAN.posix}` }],
    ['a word after the tail', 'claude', 'darwin', { args: `${line('macos-claude-bash')}; echo` }],
    ['a Linux sandbox around the shell', 'claude', 'linux', { args: `bwrap --die-with-parent -- ${line('linux-claude-bash')}` }],
    ['Codex\'s Windows argv without its first line', 'codex', 'win32',
      { args: line('windows-codex'), nativeArgv: [argv('windows-codex')[0], '-Command', RAN.codexWindows] }],
    ['Codex\'s Windows row read as Claude Code\'s', 'claude', 'win32', child('windows-codex')],
    ['Claude Code\'s Git Bash row read as Codex\'s', 'codex', 'win32', child('windows-claude-gitbash')],
    ['another engine', 'cursor', 'darwin', child('macos-codex')],
  ] as const)('%s gives no command', (_, engine, platform, row) => {
    expect(approvedCommand(engine, platform, row)).toBeNull()
  })

  it('a wrapper holding another command does not approve the prompt', () => {
    expect(approves('claude', 'darwin', MAC(`${RAN.posix} && rm -rf build`), RAN.posix)).toBe(false)
  })

  it('a tab macOS ps prints as \\011 does not match the prompt\'s line', () => {
    expect(approves('claude', 'darwin', MAC('echo a\\011b'), askedSummary('Bash', { command: 'echo a\tb' }))).toBe(false)
  })

  it('a summary is whole only when one line, no key masked, and short of the cut', () => {
    expect(wholeSummary(RAN.posix)).toBe(true)
    expect(wholeSummary(askedSummary('Bash', { command: `${RAN.posix}\necho done` }))).toBe(false)
    expect(wholeSummary(askedSummary('Bash', { command: `export OPENAI_API_KEY=${KEY} && npm test` }))).toBe(false)
    expect(wholeSummary('a'.repeat(196))).toBe(true)
    expect(wholeSummary('a'.repeat(197))).toBe(false)
    const cut = askedSummary('Bash', { command: `ab${'🙂'.repeat(60)}` })
    expect(Buffer.byteLength(cut)).toBe(198) // a cut short of 200, which a check for 200 would miss
    expect(wholeSummary(cut)).toBe(false)
  })

  it('only the captured engines and platforms have a form', () => {
    expect(['claude', 'codex'].flatMap((e) => ['darwin', 'linux', 'win32'].map((p) => hasCapturedForm(e, p as NodeJS.Platform))))
      .toEqual(Array(6).fill(true))
    expect(hasCapturedForm('claude', 'freebsd')).toBe(false)
    expect(hasCapturedForm('cursor', 'darwin')).toBe(false)
  })
})
