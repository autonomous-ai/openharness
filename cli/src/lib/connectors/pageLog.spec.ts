import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DAEMON_LOG_FILE } from '../daemonState.js'
import { buildLogBundle } from '../logBundle.js'
import { asBackgroundPage, connectionsCommand } from './command.js'
import { PageServer, rememberPage } from './page.js'
import { Store } from './store.js'

// The page is started as a process of its own: here, a stand-in that writes one line where it was told to write, then
// runs the page in this process so the command finds it. No browser is opened.
const started: { stdio: unknown[] }[] = []
const pages: PageServer[] = []
let vault: Store
vi.mock('../openInBrowser.js', () => ({ openInBrowser: () => {} }))
// The background page's setup is process-wide: watched here, never installed in this test process.
const setUp: string[] = []
vi.mock('../log.js', async (original) => ({
  ...(await original<typeof import('../log.js')>()),
  ignoreLogWriteErrors: () => { setUp.push('ignoreLogWriteErrors') },
  installTimestampedConsole: () => { setUp.push('installTimestampedConsole') },
  exitOnFatal: (tag: string, fd: number) => { setUp.push(`exitOnFatal ${tag} ${fd}`) },
}))
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawn: (_command: string, _args: string[], options: { stdio: unknown[] }) => {
    started.push(options)
    const [, out, err] = options.stdio
    if (typeof out === 'number') writeSync(out, 'the page\'s output\n')
    if (typeof err === 'number') writeSync(err, '[connections] page answered 503: EACCES\n')
    const page = new PageServer(vault)
    pages.push(page)
    void page.listen().then(port => rememberPage(vault, port, page.key))
    return { unref: () => {} }
  },
}))

/** Every console and stdout or stderr write for the rest of the test, as text, none of it shown. */
function watchOutput(): { lines: string[] } {
  const lines: string[] = []
  for (const level of ['log', 'warn', 'error', 'info'] as const) {
    const spy = vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')) })
    onTestFinished(() => spy.mockRestore())
  }
  for (const stream of [process.stdout, process.stderr]) {
    const spy = vi.spyOn(stream, 'write').mockImplementation((chunk: unknown) => { lines.push(String(chunk)); return true })
    onTestFinished(() => spy.mockRestore())
  }
  return { lines }
}

describe('the page started in the background (#5437)', () => {
  let home: string
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'page-log-'))
    vault = new Store(join(home, 'connections'), {})
    started.length = 0
  })
  afterEach(() => { while (pages.length) pages.pop()!.close(); rmSync(home, { recursive: true, force: true }) })

  it('writes its lines to the daemon\'s log, which the exported bundle takes, never to nowhere', async () => {
    mkdirSync(dirname(DAEMON_LOG_FILE), { recursive: true })
    writeFileSync(DAEMON_LOG_FILE, 'the daemon\'s line\n')
    const said: string[] = []
    expect(await connectionsCommand([], { out: text => said.push(text), err: text => said.push(text) }, vault)).toBe(0)
    expect(said).toEqual(['Connections opened in the browser.\n'])
    expect(started).toHaveLength(1)
    expect(started[0].stdio[0]).toBe('ignore')
    expect(typeof started[0].stdio[2]).toBe('number')
    const log = readFileSync(DAEMON_LOG_FILE, 'utf8')
    // Appended: the daemon's lines stay.
    expect(log.startsWith('the daemon\'s line\n')).toBe(true)
    expect(log).toContain('[connections] page answered 503: EACCES\n')
    expect(log).toContain('the page\'s output\n')
    const bundle = buildLogBundle({ logsDir: join(home, 'logs'), dataDir: dirname(DAEMON_LOG_FILE), home, version: 'test', redact: text => text })
    expect(bundle.included.some(name => name.startsWith('harness.log'))).toBe(true)
  })

  it('still opens when the log cannot be opened, and says so by the error\'s kind', async () => {
    rmSync(DAEMON_LOG_FILE, { force: true })
    mkdirSync(DAEMON_LOG_FILE, { recursive: true })
    try {
      const said: string[] = []
      expect(await connectionsCommand([], { out: text => said.push(text), err: text => said.push(text) }, vault)).toBe(0)
      expect(started[0].stdio).toEqual(['ignore', 'ignore', 'ignore'])
      // The error's code, whatever the platform names it; never the log's path.
      expect(said).toEqual([expect.stringMatching(/^The Harness log could not be opened \([A-Z]+\): Connections will not be logged\.$/), 'Connections opened in the browser.\n'])
    } finally { rmSync(DAEMON_LOG_FILE, { recursive: true, force: true }) }
  })

  it('stamps and names the background page\'s lines, and makes a crash one line of its kind', () => {
    setUp.length = 0
    const io = asBackgroundPage()
    expect(setUp).toEqual(['ignoreLogWriteErrors', 'installTimestampedConsole', 'exitOnFatal [connections page] 2'])
    const output = watchOutput()
    io.err('A connection is being changed elsewhere. Try again.')
    expect(output.lines).toEqual(['[connections page] A connection is being changed elsewhere. Try again.'])
    // The page's address carries the key that opens it: never written to the log, on any stream.
    io.out('http://127.0.0.1:1/#the-key\n')
    expect(output.lines).toHaveLength(1)
  })

  it('serves in the background with nothing that holds its key in its output, and prints the address in the foreground', async () => {
    // The page serves until a test ends it: closed at once here.
    vi.spyOn(PageServer.prototype, 'serveUntilIdle').mockImplementation(function (this: PageServer) { this.close(); return Promise.resolve() })
    for (const argv of [['serve', '--background'], ['serve', '--background', '--port', '0'], ['serve', '--port', '0', '--background']]) {
      const output = watchOutput()
      expect(await connectionsCommand(argv, undefined, vault)).toBe(0)
      expect(output.lines.filter(line => line.includes('/#'))).toEqual([])
    }
    const output = watchOutput()
    expect(await connectionsCommand(['serve'], undefined, vault)).toBe(0)
    expect(output.lines).toEqual([expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/#[\w-]{43}\n$/)])
  })
})
