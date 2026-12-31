// Whether a person is at an agent's process: by its command line, its parents and its terminal (personsRun.ts). Every path and word is
// made up, and what holds a terminal here is a small program of this file's own.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ProcessEngine } from '../../engines/types.js'
import { resolveBinaryOnPath } from '../../lib/binaryOnPath.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { isolatedTmux, type IsolatedTmux } from '../../testing/isolatedTmux.js'
import { atTheirScreen, isToldByProcess, isUnderApp, mayBePersons } from './personsRun.js'

/** From the process asked for up to the first, each by its command line. */
const tableOf = (lines: readonly string[]): Map<number, RunningProcess> => new Map(lines.map((args, n) => [100 - n, {
  pid: 100 - n, ppid: n === lines.length - 1 ? 1 : 99 - n, executable: args.startsWith('/Applications/') ? args : args.split(' ')[0], args,
}]))
const run = (engine: ProcessEngine, ...lines: string[]): boolean | undefined => mayBePersons(engine, 100, tableOf(lines))
const SHELL = '-zsh', APP = '/Applications/iTerm.app/Contents/MacOS/iTerm2'

describe('its command line', () => {
  it.each<[ProcessEngine, string]>([
    ['pi', 'node /made/bin/pi --model up/one'],
    // What is left of its command line once it wrote its own name over it.
    ['pi', 'pi'],
    ['openclaw', 'openclaw'],
    ['cursor', '/made/bin/cursor-agent --use-system-ca /made/cursor-agent/versions/1/index.js --model one'],
    ['muse', 'muse --model one'],
    ['copilot', 'copilot --model one -i tidy'],
    ['devin', 'devin -r made-1'],
    ['opencode', 'opencode --prompt run'],
    ['opencode', 'opencode /made/run'],
    ['kilo', 'kilo --model one'],
    ['hermes', 'python /made/hermes-agent/hermes -p work chat -q tidy'],
    ['agy', 'agy --model one'],
  ])('%s with nothing of a script\'s: %s', (engine, line) => {
    expect(run(engine, line, SHELL, APP)).toBe(true)
  })

  it.each<[ProcessEngine, string]>([
    ['pi', 'node /made/bin/pi -p tidy'],
    ['pi', 'node /made/bin/pi --mode rpc'],
    ['cursor', 'cursor-agent -fp tidy'],
    ['cursor', 'cursor-agent --print tidy'],
    ['cursor', 'agent --use-system-ca /made/cursor-agent/versions/1/index.js acp'],
    ['muse', 'muse --model one exec tidy'],
    ['copilot', 'copilot --prompt=tidy'],
    ['copilot', 'copilot --acp'],
    ['devin', 'devin --print tidy'],
    ['devin', 'devin acp'],
    ['opencode', 'opencode run tidy'],
    ['opencode', 'opencode daemon'],
    ['kilo', 'kilo run tidy'],
    ['kilo', 'kilo serve'],
    ['hermes', 'python /made/hermes-agent/hermes -z tidy'],
    ['hermes', 'hermes chat -Q -q tidy'],
    ['hermes', 'hermes dashboard'],
    ['agy', 'agy -p tidy'],
    // An odd quote in its words hides none of its flags.
    ['pi', 'node /made/bin/pi it\'s --print that\'s'],
  ])('%s with something of one: %s', (engine, line) => {
    expect(run(engine, line, SHELL, APP)).toBe(false)
  })

  it('not on the list, there as the shell it was before, or another account\'s: not known', () => {
    expect(run('pi')).toBeUndefined()
    expect(run('muse', '-zsh', APP)).toBeUndefined()
    const other: RunningProcess = { pid: 100, ppid: 90, executable: 'copilot', args: 'copilot', other: true }
    expect(mayBePersons('copilot', 100, new Map([[100, other], [90, { ...other, pid: 90, ppid: 1, args: 'login' }]]))).toBeUndefined()
  })

  it('an engine that marks a script\'s run in what it writes is not asked about', () => {
    expect((['claude', 'codex', 'grok', 'commandcode'] as const).filter(isToldByProcess)).toEqual([])
    expect((['pi', 'cursor', 'muse', 'copilot', 'devin', 'opencode', 'kilo', 'openclaw', 'hermes', 'agy'] as const).every(isToldByProcess)).toBe(true)
  })
})

describe('who started it', () => {
  it('another agent, by any number of shells: not a person', () => {
    expect(run('pi', 'pi', 'claude', SHELL, APP)).toBe(false)
    expect(run('pi', 'pi', '/bin/zsh -c tidy', 'sh -c tidy', 'codex', SHELL)).toBe(false)
    // A name that more than one engine has.
    expect(run('pi', 'pi', '/bin/zsh -c tidy', 'agent chat', SHELL)).toBe(false)
  })

  it('one of its own kind from its shell tool too, and not its own launcher', () => {
    expect(run('pi', 'pi', '/bin/bash -c tidy', 'pi', SHELL)).toBe(false)
    expect(run('copilot', '/made/copilot/bin/copilot', 'node /made/bin/copilot', SHELL, APP)).toBe(true)
  })

  it('a person, in the terminal of an app that has an agent\'s name; the agent itself may be in such a bundle', () => {
    for (const app of ['Claude', 'Codex', 'OpenCode', 'Devin']) expect(run('pi', 'pi', SHELL, `/Applications/${app}.app/Contents/MacOS/${app}`)).toBe(true)
    expect(run('pi', 'pi', '/bin/zsh -c tidy', '/made/Claude/claude.app/Contents/MacOS/claude', '/Applications/Claude.app/Contents/MacOS/Claude')).toBe(false)
    expect(run('pi', 'pi', '/bin/zsh -c tidy', '/Applications/Codex.app/Contents/Resources/codex app-server', '/Applications/Codex.app/Contents/MacOS/Codex')).toBe(false)
  })

  it('nobody knows: right under the first process, or parents that are cut short', () => {
    expect(run('copilot', 'copilot')).toBeUndefined()
    expect(run('copilot', 'copilot', ...Array.from({ length: 18 }, () => 'zsh -c x'), 'claude')).toBeUndefined()
    const row: RunningProcess = { pid: 100, ppid: 90, executable: 'copilot', args: 'copilot' }
    expect(mayBePersons('copilot', 100, new Map([[100, row]]))).toBeUndefined()
  })
})

// A real terminal each, in a tmux of its own.
describe.skipIf(!resolveBinaryOnPath('tmux'))('at its screen', () => {
  let tmux: IsolatedTmux, program: string
  beforeAll(async () => {
    tmux = await isolatedTmux({ TERM: 'xterm-256color' })
    program = join(tmux.root, 'screen.mjs')
    // As an agent does: with a person at it, it reads each key itself.
    writeFileSync(program, 'if (process.stdin.isTTY && !process.argv.includes("-p")) process.stdin.setRawMode(true)\n'
      + 'process.title = "pi"\nsetInterval(() => {}, 1000)\nprocess.stdout.write(`\\nup ${process.pid} up\\n`)\n')
  })
  afterAll(async () => { await tmux.close() })

  /** [line] typed at a shell's prompt, NODE in it being the program: its process and its terminal. */
  async function typed(line: string): Promise<[number, string]> {
    const pane = await tmux.run('new-session', '-d', '-P', '-F', '#{pane_id}', '-x', '80', '-y', '24', '/bin/bash', '--norc', '-i')
    await tmux.run('send-keys', '-t', pane, line.replaceAll('NODE', `'${process.execPath}' '${program}'`), 'Enter')
    const pid = await vi.waitFor(async () => {
      const screen = await tmux.run('capture-pane', '-p', '-t', pane)
      expect(screen).toMatch(/^up \d+ up$/m)
      return Number(/^up (\d+) up$/m.exec(screen)![1])
    }, 10_000)
    return [pid, await tmux.run('display-message', '-p', '-t', pane, '#{pane_tty}')]
  }

  it('a person\'s run is; one with `-p`, one with its words by a pipe, one in the background and a script\'s are not', async () => {
    const script = join(tmux.root, 'tidy.sh')
    writeFileSync(script, `'${process.execPath}' '${program}' -p\n`)
    // Beside it, or above it, is a program that made the terminal raw for itself.
    const behind = join(tmux.root, 'behind.sh'), above = join(tmux.root, 'above.mjs')
    writeFileSync(behind, `echo x | '${process.execPath}' '${program}' &\n'${process.execPath}' '${program}' >/dev/null\n`)
    writeFileSync(above, 'import { spawn } from "node:child_process"\nprocess.stdin.setRawMode(true)\n'
      + `spawn(process.execPath, [${JSON.stringify(program)}], { stdio: ["pipe", "inherit", "inherit"] })\nsetInterval(() => {}, 1000)\n`)
    const all = [
      await typed('NODE'), await typed('NODE -p'), await typed('echo x | NODE'), await typed('NODE -p &'), await typed(`bash '${script}'`),
      await typed(`bash '${behind}'`), await typed(`'${process.execPath}' '${above}'`), await typed('echo x | NODE | less'), await typed('NODE | less'),
    ]
    // The shell takes its terminal back a moment after it put one in the background.
    await vi.waitFor(async () => expect(await atTheirScreen(new Map(all))).toEqual(new Set([all[0][0]])))
    // Its number is not on another's terminal.
    expect(await atTheirScreen(new Map([[all[1][0], all[0][1]]]))).toEqual(new Set())
  }, 60_000)
})

describe('what is asked of the system', () => {
  const none = async (): Promise<string> => ''
  it('nothing for nobody, and nothing of what is no terminal', async () => {
    const exec = vi.fn(none)
    expect(await atTheirScreen(new Map(), exec)).toEqual(new Set())
    expect(await atTheirScreen(new Map([[7, '/dev/../made/up']]), exec)).toEqual(new Set())
    expect(exec).not.toHaveBeenCalled()
  })

  it('four terminals at a time, each once, and their processes in one ask', async () => {
    let now = 0, most = 0
    const exec = vi.fn(async (command: string) => {
      most = Math.max(most, ++now)
      await new Promise((done) => setImmediate(done))
      now--
      return command === 'ps' ? '1 S+\n 2 S\n 3 S+\n' : command === 'lsof' ? 'p1\nf0\nn/dev/ttys001\nf1\nn/dev/ttys001\np3\nf0\nn/dev/ttys002\nf1\nn->0x1\n' : 'lflags: -icanon isig\n'
    })
    const all = new Map(Array.from({ length: 10 }, (_, n) => [n + 1, `/dev/ttys00${n < 2 ? 1 : n}`]))
    expect(await atTheirScreen(all, exec, 'darwin')).toEqual(new Set([1]))
    expect(most).toBe(4)
    const calls = exec.mock.calls as unknown as Array<[string, string[]]>
    expect(calls.map(([command]) => command)).toEqual([...Array(9).fill('stty'), 'ps', 'lsof'])
    // The files of those alone that passed the rest.
    expect(calls[10][1].join(' ')).toContain('-p 1,3 ')
  })

  it('on Linux its input and its output are asked of the system itself', async () => {
    const exec = async (command: string): Promise<string> => command === 'ps' ? '1 S+\n2 S+\n3 S+\n4 S+\n' : 'isig -icanon iexten\n'
    const input = async (path: string): Promise<string> => {
      if (path.startsWith('/proc/1/fd/') || path === '/proc/4/fd/0') return '/dev/pts/3'
      if (path === '/proc/2/fd/0' || path === '/proc/4/fd/1') return 'pipe:[7]'
      throw new Error('gone')
    }
    expect(await atTheirScreen(new Map([1, 2, 3, 4].map((pid) => [pid, '/dev/pts/3'])), exec, 'linux', input)).toEqual(new Set([1]))
  })

  it('one that doesn\'t answer is not known to be', async () => {
    expect(await atTheirScreen(new Map([[1, '/dev/ttys001']]), none)).toEqual(new Set())
  })
})

describe.runIf(process.platform === 'darwin')('run by an app itself', () => {
  const PYTHON = '/opt/made/Frameworks/Python.framework/Versions/3/Resources/Python.app/Contents/MacOS/Python'
  it.each<[string, boolean, ...string[]]>([
    ['its app', true, '/Applications/Claude.app/Contents/MacOS/Claude'],
    ['an editor whose name is written small', true, '/Applications/Zed.app/Contents/MacOS/zed'],
    ['an editor\'s helper', true, '/Applications/Made Editor.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)', '/Applications/Made Editor.app/Contents/MacOS/Electron'],
    ['an app\'s server, by an app within its own framework', true, '/Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework/Versions/1/Helpers/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)', '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT'],
    ['a shell in an app', false, SHELL, APP],
    ['a script in it', false, PYTHON, SHELL, APP],
    ['a script that nothing is above', false, PYTHON],
    ['a script of a Python that is told by its version', false, PYTHON.replace('Python.framework', 'Python3.framework')],
    ['a script of a Python without its lock', false, PYTHON.replace('Python.framework', 'PythonT.framework')],
    ['nothing', false],
  ])('%s: %s', (_, is, ...above) => {
    expect(isUnderApp(100, tableOf(['claude', ...above]))).toBe(is)
  })
})
