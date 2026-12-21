// The devices' process table on macOS (macProcessRows.ts): one `ps` a read, with each process's terminal and whole path.
import { execFileSync, spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { macProcessRows, type MacProcessRowsDeps } from './macProcessRows.js'
import { commandOf, readProcessRows } from './processTable.js'

const START = 'Sat Dec 19 10:00:00 2026'
const APP = '/Users/someone/Library/Application Support/Claude/claude.app/Contents/MacOS/claude'
interface Fake { pid: number; comm: string; args?: string; tdev?: string; start?: string; ppid?: number; stat?: string; other?: true }

/** A `ps` over [table], which cuts `comm` at 16 bytes where it is not last, and keeps what it was asked. [other] is
 *  another account's process. */
function fake(table: Fake[], over: Partial<MacProcessRowsDeps> & { files?: string[] } = {}) {
  const asked: string[] = []
  const cut = (text: string) => Buffer.from(text).subarray(0, 16).toString()
  const deps: MacProcessRowsDeps = {
    ps: async (args) => {
      asked.push(args.join(' '))
      const start = (p: Fake) => p.start ?? START
      if (args.join(' ') === EVERYONE) {
        return table.map((p) => `${p.tdev ?? '??'} ${p.stat ?? 'S'} ${p.pid} ${p.ppid ?? 1} ${start(p)} ${cut(p.comm.split('/').at(-1)!)}`).join('\n')
      }
      if (args.join(' ') === OWN) {
        return table.filter((p) => !p.other).map((p) => `${p.pid} ${p.ppid ?? 1} ${cut(p.comm).padEnd(16)} ${start(p)} ${p.args ?? p.comm}`).join('\n')
      }
      const one = args[2] === '-p' ? Number(args[3]) : null
      return table.filter((p) => one === null || p.pid === one).map((p) => `${p.pid} ${start(p)} ${p.comm}`).join('\n')
    },
    file: async (path) => (over.files ?? []).includes(path),
    device: async (path) => { const at = /^\/dev\/ttys(\d{3})$/.exec(path); return at ? `16/${Number(at[1])}` : null },
    ...over,
  }
  return { asked, table, read: macProcessRows(deps) }
}
const EVERYONE = '-axo tdev=,stat=,pid=,ppid=,lstart=,ucomm='
const OWN = '-xo pid=,ppid=,comm=,lstart=,args='
const TABLE = [EVERYONE, OWN]

describe('the process table the devices read on macOS', () => {
  it('reads every process, its terminal and its whole path with two ps, and the next time again with two', async () => {
    const node = '/opt/homebrew/Cellar/node/24/bin/node'
    const { asked, read } = fake([
      { pid: 10, comm: 'claude', args: 'claude --resume x', tdev: '16/4', ppid: 9 },
      { pid: 11, comm: node, args: `${node} server.js`, tdev: '16/123' },
      { pid: 12, comm: 'syslogd', other: true },
    ], { files: [node] })
    const rows = await read()
    expect(rows).toEqual([
      { pid: 10, parentPid: 9, executable: 'claude', startMarker: START, args: 'claude --resume x', tty: 'ttys004' },
      { pid: 11, parentPid: 1, executable: '/opt/homebrew/Ce', commandPath: node, startMarker: START, args: `${node} server.js`, tty: 'ttys123' },
      { pid: 12, parentPid: 1, executable: 'syslogd', startMarker: START, args: 'syslogd', other: true, tty: null },
    ])
    expect(await read()).toEqual(rows)
    expect(asked).toEqual([...TABLE, ...TABLE])
  })

  it('asks ps for a path its command line does not give, one process a run, and once while the process is the same', async () => {
    const { asked, table, read } = fake([{ pid: 10, comm: APP, args: `${APP} --resume x` }])
    const one = '-o pid=,lstart=,comm= -p 10'
    expect((await read())![0].commandPath).toBe(APP)
    expect((await read())![0].commandPath).toBe(APP)
    expect(asked).toEqual([...TABLE, one, ...TABLE])
    // The pid went to another process.
    table[0] = { ...table[0], start: 'Sat Dec 19 11:00:00 2026' }
    expect((await read())![0].commandPath).toBe(APP)
    expect(asked.slice(5)).toEqual([...TABLE, one])
    // The same process runs another program.
    table[0] = { ...table[0], comm: `${APP}-next`, args: `${APP}-next` }
    expect((await read())![0].commandPath).toBe(`${APP}-next`)
    expect(asked.slice(8)).toEqual([...TABLE, one])
  })

  it('reads every path in one run when many are not known', async () => {
    const { asked, read } = fake(Array.from({ length: 5 }, (_, i) => ({ pid: 20 + i, comm: `${APP}-${i}` })))
    expect((await read())!.map((row) => row.commandPath)).toEqual(Array.from({ length: 5 }, (_, i) => `${APP}-${i}`))
    expect(asked).toEqual([...TABLE, '-axo pid=,lstart=,comm='])
  })

  it('asks again at the next read for a path that was not read', async () => {
    const { table, read, asked } = fake([{ pid: 10, comm: APP }])
    const there = [...table]
    let gone = true
    const flaky = macProcessRows({
      ps: async (args) => {
        if (args[0] === '-o' && gone) return null
        return args[0] === '-axo' ? `?? S 10 1 ${START} claude` : args[0] === '-xo' ? `10 1 ${APP.slice(0, 16)} ${START} ${APP}` : `10 ${START} ${APP}`
      },
      file: async () => false, device: async () => null,
    })
    expect((await flaky())![0].commandPath).toBeUndefined()
    gone = false
    expect((await flaky())![0].commandPath).toBe(APP)
    expect([(await read())![0].commandPath, asked.length, there.length]).toEqual([APP, 3, 1])
  })

  it('reads the whole path of another account\'s process one of this account runs under, once, and no other\'s', async () => {
    const { asked, read } = fake([
      { pid: 10, comm: 'zsh', ppid: 9 }, { pid: 9, comm: '/usr/bin/login', ppid: 8, other: true },
      { pid: 8, comm: '/Applications/Other Terminal.app/Contents/MacOS/Terminal', other: true },
      { pid: 7, comm: '/usr/libexec/some-helper', other: true },
    ])
    const names = [['zsh', 9], ['/usr/bin/login', 8], ['/Applications/Other Terminal.app/Contents/MacOS/Terminal', 1], ['some-helper', 1]]
    for (let n = 0; n < 2; n++) expect((await read())!.map((row) => [row.commandPath ?? row.executable, row.parentPid])).toEqual(names)
    expect(asked).toEqual([...TABLE, '-o pid=,lstart=,comm= -p 9', '-o pid=,lstart=,comm= -p 8', ...TABLE])
  })

  it('lists no zombie, and by its name alone a process of this account that only one of the two commands saw', async () => {
    const { read } = fake([{ pid: 10, comm: 'zsh' }, { pid: 11, comm: 'claude', stat: 'Z' }, { pid: 12, comm: 'node', args: 'node a.js', other: true }])
    expect((await read())!.map((row) => [row.pid, row.args])).toEqual([[10, 'zsh'], [12, 'node']])
  })

  it('reads the whole of a title of several words, which ps cuts at a space', async () => {
    const title = 'claude           auth login'
    const { read } = fake([{ pid: 10, comm: title }])
    expect((await read())![0]).toMatchObject({ executable: 'claude', commandPath: title })
  })

  it('says nothing of a terminal it cannot name', async () => {
    const { read } = fake([
      { pid: 10, comm: 'zsh', tdev: '16/7' }, { pid: 11, comm: 'zsh', tdev: '2/1234' },
    ], { device: async () => '4/7' })
    for (const row of (await read())!) expect(row).not.toHaveProperty('tty')
  })

  it('is no table when either ps fails or lists nobody', async () => {
    for (const [everyone, own] of [[null, ''], ['', null], ['\n', '\n'], [`?? S 10 1 ${START} zsh`, '\n']]) {
      expect(await macProcessRows({ ps: async (args) => (args[0] === '-axo' ? everyone : own), file: async () => false, device: async () => null })()).toBeNull()
    }
  })

  it.runIf(process.platform === 'darwin')('says of this Mac\'s processes what the daemon\'s own two reads say', async () => {
    // Its own programs, so what else runs on the Mac cannot change the answer: one as it was started, one that rewrote
    // its title as its path and its arguments, as a local redis-server does (#5764).
    const node = realpathSync(process.execPath)
    const titled = `process.title = ${JSON.stringify(`${node} 127.0.0.1:63834`)}; setTimeout(() => {}, 60_000)`
    const children = [spawn(node, ['-e', 'setTimeout(() => {}, 60_000)']), spawn(node, ['-e', titled])]
    // And one on a terminal of its own, so a terminal's device is read whether the run has a terminal or none (#5859).
    const onTerminal = spawn('/usr/bin/script', ['-q', '/dev/null', node, '-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' })
    let terminal: number | undefined
    try {
      // Until `ps` shows each child as it will be read: the second with its new title.
      for (const deadline = Date.now() + 10_000; ;) {
        const shown = execFileSync('ps', ['-o', 'pid=,args=', '-p', children.map((child) => child.pid).join(',')], { encoding: 'utf8' })
        // Its `-e` script holds the address too, so the line counts only once `-e` is gone from it: the title is set.
        const lines = shown.trim().split('\n')
        // The program `script` started, once it runs: by then it is on its terminal.
        terminal ??= execFileSync('ps', ['-axo', 'pid=,ppid=,tty=,comm='], { encoding: 'utf8' }).split('\n')
          .map((line) => line.trim().split(/\s+/))
          .find(([, parent, tty, ...comm]) => Number(parent) === onTerminal.pid && tty.startsWith('ttys') && comm.join(' ') === node)
          ?.map(Number)[0]
        if (terminal && lines.length === 2 && lines.some((line) => line.includes(' 127.0.0.1:63834') && !line.includes(' -e '))) break
        if (Date.now() > deadline) throw new Error(`the children never showed as started: ${shown}, on a terminal: ${terminal ?? 'none'}`)
        await new Promise((resolve) => setImmediate(resolve))
      }
      const read = macProcessRows()
      const [mine, daemons] = [(await read())!, (await readProcessRows())!]
      const theirs = new Map(daemons.map((row) => [row.pid, row]))
      const rowOf = (pid: number | undefined) => { const { tty: _tty, other: _other, ...row } = mine.find((one) => one.pid === pid)!; return row }
      const [plain, titled] = children.map((child) => rowOf(child.pid))
      expect(plain).toEqual(theirs.get(plain!.pid))
      expect(commandOf(plain!)).toBe(node)
      // The daemon's reader gives a rewritten title whole as the program's path, where the devices' read gives the path.
      const said = theirs.get(titled!.pid)!
      expect(commandOf(titled!)).toBe(node)
      expect(commandOf(said)).toBe(`${node} 127.0.0.1:63834`)
      expect({ ...titled, commandPath: undefined }).toEqual({ ...said, commandPath: undefined })
      // Parents and terminals of its own processes alone: another on this Mac may lose its parent, or leave its
      // terminal, between one read and the next (#5859).
      const ours = [process.pid, plain!.pid, titled!.pid, terminal]
      const ttys = new Map(execFileSync('ps', ['-o', 'pid=,tty=', '-p', ours.join(',')], { encoding: 'utf8' }).trim().split('\n')
        .map((line): [number, string] => [Number(line.trim().split(/\s+/)[0]), line.trim().split(/\s+/)[1]]))
      for (const pid of ours) {
        const row = mine.find((one) => one.pid === pid)!
        expect(row.parentPid, String(pid)).toBe(theirs.get(pid)!.parentPid)
        expect(row.tty ?? '??', String(pid)).toBe(ttys.get(pid))
      }
      expect(mine.find((one) => one.pid === terminal)!.tty).toMatch(/^ttys\d{3}$/)
    } finally {
      // The program on the terminal first: it ends of its own when `script` goes, and may be gone by then.
      if (terminal) try { process.kill(terminal) } catch { /* gone already */ }
      for (const child of [...children, onTerminal]) child.kill()
    }
  })
})
