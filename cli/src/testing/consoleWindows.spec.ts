/** Whose a console window is, by the programs that led to it (e2e/harness/consoleWindows.ts, #5772): the judgement, on every
 *  platform. What the watch sees on Windows is dialWindowsTools.e2e.ts's. */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { classicHost, readWindow } from '../../e2e/harness/consoleWindows.js'

const OURS = 4100
/** A line of the watch: the window's class, then each program that led to it, the last one first. */
const line = (...programs: [pid: number, started: number, name: string][]): string => ['ConsoleWindowClass', ...programs.flat()].join('|')

describe('readWindow', () => {
  it('a window is ours when this run is among the programs that led to it, whatever started the run', () => {
    expect(readWindow(line([900, 50, 'conhost.exe'], [800, 40, 'cmd.exe'], [OURS, 30, 'node.exe'], [700, 20, 'svchost.exe'], [600, 10, 'services.exe']), OURS))
      .toEqual({ ours: true, says: 'ConsoleWindowClass of conhost.exe < cmd.exe < node.exe' })
  })

  it.each(['services.exe', 'wininit.exe', 'winlogon.exe', 'Services.exe'])('a window whose programs lead up to %s without this run is another\'s', (root) => {
    expect(readWindow(line([900, 50, 'ping.exe'], [700, 20, 'svchost.exe'], [600, 10, root], [500, 5, 'smss.exe']), OURS))
      .toEqual({ ours: false, says: `ConsoleWindowClass of ping.exe < svchost.exe < ${root}` })
  })

  it('a window one of whose programs has gone counts as ours: nobody can say whose it is', () => {
    expect(readWindow(line([900, 50, 'ping.exe'], [800, 40, 'cmd.exe']), OURS)).toEqual({ ours: true, says: 'ConsoleWindowClass of ping.exe < cmd.exe < gone' })
    expect(readWindow('ConsoleWindowClass', OURS)).toEqual({ ours: true, says: 'ConsoleWindowClass of gone' })
  })

  // CI's Windows ARM machine opens a `wsl` window whose starter has ended before the watch's first look (#5779).
  it('a window of a program the computer is known to open is the computer\'s, whatever led to it', () => {
    expect(readWindow(line([900, 50, 'wsl.exe']), OURS)).toEqual({ ours: false, says: 'ConsoleWindowClass of wsl.exe < gone, a program of the computer\'s' })
    expect(readWindow(line([900, 50, 'WSL.EXE'], [800, 40, 'cmd.exe']), OURS).ours).toBe(false)
    // Another program whose starter has gone is not.
    expect(readWindow(line([900, 50, 'cmd.exe']), OURS)).toEqual({ ours: true, says: 'ConsoleWindowClass of cmd.exe < gone' })
    // Nor is one this run is shown to have started.
    expect(readWindow(line([900, 50, 'wsl.exe'], [OURS, 30, 'node.exe']), OURS)).toEqual({ ours: true, says: 'ConsoleWindowClass of wsl.exe < node.exe' })
  })

  it('a parent that started after its child is another program under the pid of one that has gone', () => {
    expect(readWindow(line([900, 50, 'ping.exe'], [700, 60, 'svchost.exe'], [600, 10, 'services.exe']), OURS))
      .toEqual({ ours: true, says: 'ConsoleWindowClass of ping.exe < gone' })
    // This run itself, under such a pid, started nothing.
    expect(readWindow(line([900, 50, 'ping.exe'], [OURS, 60, 'node.exe'], [600, 10, 'services.exe']), OURS).says).toBe('ConsoleWindowClass of ping.exe < gone')
  })

  // Where Windows Terminal is the default, as on CI's windows-latest, a console that any program opens is shown by it, and a
  // service of Windows starts it: our own window read as the computer's there (#5774).
  it.each(['WindowsTerminal.exe', 'OpenConsole.exe', 'conhost.exe'])('a window of %s that a service started counts as ours: it shows another program\'s console, and does not say whose', (host) => {
    expect(readWindow(line([900, 50, host], [700, 20, 'svchost.exe'], [600, 10, 'services.exe']), OURS))
      .toEqual({ ours: true, says: `ConsoleWindowClass of ${host} < svchost.exe, for a program it does not name` })
    // Started by the program itself, it is that program's.
    expect(readWindow(line([900, 50, host], [800, 40, 'ping.exe'], [700, 20, 'svchost.exe'], [600, 10, 'services.exe']), OURS).ours).toBe(false)
  })

  it('a start Windows does not tell, 0, proves no such thing', () => {
    expect(readWindow(line([900, 50, 'ping.exe'], [700, 0, 'svchost.exe'], [600, 10, 'services.exe']), OURS).ours).toBe(false)
    expect(readWindow(line([900, 0, 'ping.exe'], [700, 20, 'svchost.exe'], [600, 10, 'services.exe']), OURS).ours).toBe(false)
  })

  it('starts are told apart by the last digit of a FILETIME, which a double does not hold', () => {
    const at = '13410000000000000'
    expect(readWindow(`ConsoleWindowClass|900|${at}1|ping.exe|700|${at}2|svchost.exe|600|${at}0|services.exe`, OURS).ours).toBe(true)
    expect(readWindow(`ConsoleWindowClass|900|${at}2|ping.exe|700|${at}1|svchost.exe|600|${at}0|services.exe`, OURS).ours).toBe(false)
  })
})

describe('classicHost', () => {
  const CLASSIC = '{B23D10C0-E52E-411E-9D5B-C09FDF709C7D}'
  const dir = mkdtempSync(join(tmpdir(), 'console-choice-'))
  const saved = join(dir, 'choice.json')
  afterEach(() => rmSync(saved, { force: true }))
  /** The account's choice, in memory: Windows Terminal for both. */
  const account = (values: Array<string | null> = ['{terminal-console}', '{terminal}']) => ({
    values, read: () => [...values], write: (next: Array<string | null>) => { values.splice(0, values.length, ...next) },
  })

  it('makes new consoles the classic host\'s, and puts the account\'s choice back after', () => {
    const choice = account()
    const undo = classicHost(saved, choice)
    expect(choice.values).toEqual([CLASSIC, CLASSIC])
    undo()
    expect(choice.values).toEqual(['{terminal-console}', '{terminal}'])
    expect(existsSync(saved)).toBe(false)
  })

  it('a choice that was none is none again', () => {
    const choice = account([null, null])
    classicHost(saved, choice)()
    expect(choice.values).toEqual([null, null])
  })

  // A run killed midway never undoes: what it found is kept in [saved] first, and the next watch puts it back before it reads.
  it('a watch killed midway leaves what it found, and the next puts it back', () => {
    const choice = account()
    classicHost(saved, choice)
    expect(existsSync(saved)).toBe(true)
    const undo = classicHost(saved, choice)
    expect(choice.values).toEqual([CLASSIC, CLASSIC])
    undo()
    expect(choice.values).toEqual(['{terminal-console}', '{terminal}'])
  })
})
