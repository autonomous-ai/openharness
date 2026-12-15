import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DAEMON_LOG_FILE } from '../daemonState.js'
import { buildLogBundle } from '../logBundle.js'
import { connectionsCommand } from './command.js'
import { PageServer, rememberPage } from './page.js'
import { Store } from './store.js'

// The page is started as a process of its own: here, a stand-in that writes one line where it was told to write, then
// runs the page in this process so the command finds it. No browser is opened.
const started: { stdio: unknown[] }[] = []
const pages: PageServer[] = []
let vault: Store
vi.mock('../openInBrowser.js', () => ({ openInBrowser: () => {} }))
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
    const said: string[] = []
    expect(await connectionsCommand([], { out: text => said.push(text), err: text => said.push(text) }, vault)).toBe(0)
    expect(said).toEqual(['Connections opened in the browser.\n'])
    expect(started).toHaveLength(1)
    expect(started[0].stdio[0]).toBe('ignore')
    expect(typeof started[0].stdio[2]).toBe('number')
    const log = readFileSync(DAEMON_LOG_FILE, 'utf8')
    expect(log).toContain('[connections] page answered 503: EACCES\n')
    expect(log).toContain('the page\'s output\n')
    const bundle = buildLogBundle({ logsDir: join(home, 'logs'), dataDir: dirname(DAEMON_LOG_FILE), home, version: 'test', redact: text => text })
    expect(bundle.included.some(name => name.startsWith('harness.log'))).toBe(true)
  })
})
