import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PathToWatchDeps } from '../lib/pathToWatch.js'
import type { InstalledDsh } from './installed.js'
import { inChild } from '../testing/inChild.js'
import { spawnDshCommand } from './shell.js'
import { DshViewerManager, buildViewerUrl, freeLoopbackPort, resolveViewer, waitForLoopbackPort } from './viewer.js'

// Off by default: set `net.fake` to hand the viewer a scripted server or socket instead of a real one.
const net = vi.hoisted(() => ({ fake: null as null | { createServer?: () => unknown; connect?: () => unknown } }))
vi.mock('node:net', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:net')>()
  const createServer = ((...args: Parameters<typeof actual.createServer>) => (net.fake?.createServer ? net.fake.createServer() : actual.createServer(...args))) as typeof actual.createServer
  const connect = ((...args: Parameters<typeof actual.connect>) => (net.fake?.connect ? net.fake.connect() : (actual.connect as (...a: unknown[]) => unknown)(...args))) as typeof actual.connect
  return { ...actual, createServer, connect, default: { ...actual, createServer, connect } }
})

// Every artifact watcher the manager opens, and whether it was closed: what a viewer that failed must not keep.
const watchers = vi.hoisted(() => [] as Array<{
  closed: boolean; watcher: import('chokidar').FSWatcher; paths: string | string[]; options: import('chokidar').ChokidarOptions | undefined
  ready: Promise<void>
}>)
/**
 * Set by a case that announces each file event itself: its watch then hears nothing from the machine. macOS hands a watch
 * its events in batches, on a loaded Mac many seconds after the write (12 s seen at load 20), so a wait for one has no
 * bound, and one that lands late would rescan between the case's own steps.
 */
const silent = vi.hoisted(() => ({ on: false }))
vi.mock('chokidar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('chokidar')>()
  const { EventEmitter: Emitter } = await import('node:events')
  const watch = ((...args: Parameters<typeof actual.watch>) => {
    const watcher = silent.on
      ? Object.assign(new Emitter(), { close: async () => undefined }) as unknown as import('chokidar').FSWatcher
      : actual.watch(...args)
    // Taken at creation: chokidar says `ready` once, after its first read of the folder.
    const seen = { closed: false, watcher, paths: args[0], options: args[1], ready: new Promise<void>((resolve) => { watcher.once('ready', () => resolve()) }) }
    watchers.push(seen)
    const close = watcher.close.bind(watcher)
    watcher.close = () => { seen.closed = true; return close() }
    return watcher
  }) as typeof actual.watch
  return { ...actual, watch, default: { ...actual.default, watch } }
})
/** This computer, unless a case says Windows. */
const toWatch = vi.hoisted(() => ({ deps: undefined as PathToWatchDeps | undefined }))
vi.mock('../lib/pathToWatch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/pathToWatch.js')>()
  return { pathToWatch: (path: string) => actual.pathToWatch(path, toWatch.deps) }
})

function fakeChild(): ChildProcess & { exitWith: (code: number) => void } {
  const child = new EventEmitter() as ChildProcess & { exitWith: (code: number) => void }
  Object.assign(child, {
    // No pid: killProcessGroup returns early instead of signalling a real process group.
    pid: undefined,
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    exitWith: (code: number) => child.emit('exit', code, null),
  })
  return child
}

function dsh(viewer: NonNullable<InstalledDsh['manifest']['viewer']>): InstalledDsh {
  return {
    id: 'acme/thing', dir: '/i/acme/thing', realDir: '/i/acme/thing', source: '', ref: null, commit: null,
    linked: false, installedAt: 0,
    manifest: { spec: 1, id: 'acme/thing', name: 'Thing', engine: 'claude', viewer },
  }
}

describe('buildViewerUrl', () => {
  it('fills the port and url-encodes the artifact per segment', () => {
    expect(buildViewerUrl('http://127.0.0.1:${port}/?file=${artifact}', 4790, 'models/my part.step'))
      .toBe('http://127.0.0.1:4790/?file=models/my%20part.step')
    expect(buildViewerUrl('http://127.0.0.1:${port}/', 4790, null)).toBe('http://127.0.0.1:4790/')
    expect(buildViewerUrl('http://127.0.0.1:${port}/?file=${artifact}', 1, null)).toBe('http://127.0.0.1:1/?file=')
  })
})

describe('DshViewerManager', () => {
  let manager: DshViewerManager | null = null
  afterEach(async () => { await manager?.stopAll(); manager = null })

  function setup(opts: { portUp?: boolean; now?: () => number } = {}) {
    const spawned: Array<{ child: ReturnType<typeof fakeChild>; env: Record<string, string>; cwd: string }> = []
    const urls: Array<string | null> = []
    manager = new DshViewerManager({
      onUrl: (_agentId, url) => urls.push(url),
      freePort: async () => 4790 + spawned.length,
      waitForPort: async () => opts.portUp ?? true,
      spawn: ((_script: string, o: { cwd: string; env?: Record<string, string> }) => {
        const child = fakeChild()
        spawned.push({ child, env: o.env ?? {}, cwd: o.cwd })
        return child
      }) as typeof import('./shell.js').spawnDshCommand,
      now: opts.now,
    })
    return { spawned, urls }
  }

  it('publishes a URL once the port answers, with the env the contract promises', async () => {
    const { spawned, urls } = setup()
    await manager!.start('a1', dsh({ command: 'toolchain/viewer.sh', url: 'http://127.0.0.1:${port}/' }), '/ws')
    expect(spawned).toHaveLength(1)
    expect(spawned[0].cwd).toBe('/i/acme/thing')
    expect(spawned[0].env).toMatchObject({
      HARNESS_DSH: 'acme/thing', HARNESS_DSH_DIR: '/i/acme/thing', HARNESS_WORKSPACE: '/ws', HARNESS_VIEWER_PORT: '4790',
    })
    expect(urls).toEqual(['http://127.0.0.1:4790/'])
    expect(manager!.url('a1')).toBe('http://127.0.0.1:4790/')
  })

  it('is idempotent for the same agent, DSH and workspace', async () => {
    const { spawned } = setup()
    const d = dsh({ command: 'v', url: 'http://127.0.0.1:${port}/' })
    await manager!.start('a1', d, '/ws')
    await manager!.start('a1', d, '/ws')
    expect(spawned).toHaveLength(1)
  })

  it('forwards only a running viewer on the allocated loopback port', async () => {
    setup()
    expect(manager!.forwardingUrl('a1')).toBeNull()
    await manager!.start('a1', dsh({ command: 'v', url: 'http://127.0.0.1:${port}/' }), '/ws')
    expect(manager!.forwardingUrl('a1')).toBe('http://127.0.0.1:4790/')
    await manager!.stop('a1')
    expect(manager!.forwardingUrl('a1')).toBeNull()
  })

  it.each(['http://127.0.0.1:22/', 'http://example.com:${port}/', 'https://127.0.0.1:${port}/'])('does not forward a manifest URL outside its managed HTTP port: %s', async (url) => {
    setup()
    await manager!.start('a1', dsh({ command: 'v', url }), '/ws')
    expect(manager!.url('a1')).not.toBeNull()
    expect(manager!.forwardingUrl('a1')).toBeNull()
  })

  it('republishes when the verdict names an artifact, and only when the URL changes', async () => {
    const { urls } = setup()
    await manager!.start('a1', dsh({ command: 'v', url: 'http://127.0.0.1:${port}/?file=${artifact}' }), '/ws')
    manager!.setVerdictArtifact('a1', 'models/a.step')
    manager!.setVerdictArtifact('a1', 'models/a.step')
    manager!.setVerdictArtifact('a1', null)
    expect(urls).toEqual([
      'http://127.0.0.1:4790/?file=',
      'http://127.0.0.1:4790/?file=models/a.step',
      'http://127.0.0.1:4790/?file=',
    ])
  })

  describe('a preview the verdict names', () => {
    function previewSetup(reserved: number[] = []) {
      const urls: Array<string | null> = []
      const asked: Array<{ port: number; host?: string }> = []
      const answers = new Map<number, (up: boolean) => void>()
      manager = new DshViewerManager({
        onUrl: (_agentId, url) => urls.push(url),
        freePort: async () => 4790,
        // The package's viewer answers at once; a preview answers when the test says so.
        waitForPort: (port, _timeout, host) => {
          if (port === 4790) return Promise.resolve(true)
          asked.push({ port, host })
          return new Promise((resolve) => { answers.set(port, resolve) })
        },
        spawn: (() => fakeChild()) as unknown as typeof import('./shell.js').spawnDshCommand,
        reservedPorts: () => reserved,
      })
      const listen = async (port: number, up = true): Promise<void> => { answers.get(port)?.(up); await new Promise((r) => setImmediate(r)) }
      return { urls, asked, listen }
    }
    const web = () => dsh({ command: 'v', url: 'http://127.0.0.1:${port}/?file=${artifact}' })

    it('shows the page once it listens, forwards it, and goes back to the package when the verdict stops naming it', async () => {
      const { urls, asked, listen } = previewSetup()
      await manager!.start('a1', web(), '/ws')
      manager!.setVerdictPreview('a1', 'http://localhost:5173/')
      expect(asked).toEqual([{ port: 5173, host: 'localhost' }])
      // Not listening yet: the package's viewer stays, and the dev server's port is not forwarded.
      expect(manager!.url('a1')).toBe('http://127.0.0.1:4790/?file=')
      expect(manager!.forwardingUrl('a1')).toBe('http://127.0.0.1:4790/?file=')
      await listen(5173)
      expect(manager!.url('a1')).toBe('http://localhost:5173/')
      expect(manager!.forwardingUrl('a1')).toBe('http://localhost:5173/')
      manager!.setVerdictPreview('a1', null)
      expect(manager!.url('a1')).toBe('http://127.0.0.1:4790/?file=')
      expect(urls).toEqual(['http://127.0.0.1:4790/?file=', 'http://localhost:5173/', 'http://127.0.0.1:4790/?file='])
    })

    it('keeps the package when the page never listens, and ignores an answer for a preview since replaced', async () => {
      const { listen } = previewSetup()
      await manager!.start('a1', web(), '/ws')
      manager!.setVerdictPreview('a1', 'http://127.0.0.1:5173/')
      await listen(5173, false)
      expect(manager!.url('a1')).toBe('http://127.0.0.1:4790/?file=')
      manager!.setVerdictPreview('a1', 'http://127.0.0.1:3000/')
      manager!.setVerdictPreview('a1', 'http://127.0.0.1:4000/')
      await listen(3000)
      expect(manager!.url('a1')).toBe('http://127.0.0.1:4790/?file=')
      await listen(4000)
      expect(manager!.url('a1')).toBe('http://127.0.0.1:4000/')
    })

    it('logs the viewer and a preview by their ports, never the workspace or the page\'s address', async () => {
      // A workspace folder names the person's home, and a page's address can carry a path: Export logs sends the log off.
      const logs: string[] = []
      const answers = new Map<number, (up: boolean) => void>()
      manager = new DshViewerManager({
        onUrl: () => {},
        log: (line) => logs.push(line),
        freePort: async () => 4790,
        waitForPort: (port) => port === 4790 ? Promise.resolve(true) : new Promise((resolve) => { answers.set(port, resolve) }),
        spawn: (() => fakeChild()) as unknown as typeof import('./shell.js').spawnDshCommand,
        reservedPorts: () => [18473],
      })
      const answer = async (port: number, up: boolean): Promise<void> => { answers.get(port)?.(up); await new Promise((r) => setImmediate(r)) }
      await manager.start('a1', web(), '/Users/sentinel/ws')
      manager.setVerdictPreview('a1', 'http://127.0.0.1:18473/Users/sentinel')
      manager.setVerdictPreview('a1', 'https://example.com/Users/sentinel')
      manager.setVerdictPreview('a1', 'http://127.0.0.1:5173/Users/sentinel')
      await answer(5173, false)
      manager.setVerdictPreview('a1', 'http://127.0.0.1:5174/Users/sentinel')
      await answer(5174, true)
      expect(logs).toEqual([
        '[dsh] acme/thing viewer up on 127.0.0.1:4790',
        '[dsh] acme/thing preview on port 18473 refused · a loopback page of the agent\'s own, not this daemon',
        '[dsh] acme/thing preview refused · a loopback page of the agent\'s own, not this daemon',
        '[dsh] acme/thing preview on port 5173 did not listen within 10 min · the package\'s viewer stays',
        '[dsh] acme/thing viewer shows the agent\'s preview on port 5174',
      ])
    })

    it('never names the daemon\'s own port, and follows a preview named before the viewer started', async () => {
      const { asked, listen } = previewSetup([18473])
      manager!.setVerdictPreview('a1', 'http://127.0.0.1:18473/')
      await manager!.start('a1', web(), '/ws')
      expect(asked).toEqual([])
      expect(manager!.forwardingUrl('a1')).toBe('http://127.0.0.1:4790/?file=')
      manager!.setVerdictPreview('a2', 'http://127.0.0.1:5173/')
      await manager!.start('a2', web(), '/ws2')
      await listen(5173)
      expect(manager!.url('a2')).toBe('http://127.0.0.1:5173/')
    })
  })

  it('publishes null when the port never answers, and stops the child', async () => {
    const { urls } = setup({ portUp: false })
    await manager!.start('a1', dsh({ command: 'v', url: 'http://127.0.0.1:${port}/' }), '/ws')
    expect(urls).toEqual([])
    expect(manager!.url('a1')).toBeNull()
  })

  it('restarts a viewer that exits, then gives up after four exits in a minute', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let clock = 0
      const { spawned, urls } = setup({ now: () => clock })
      await manager!.start('a1', dsh({ command: 'v', url: 'http://127.0.0.1:${port}/' }), '/ws')
      expect(urls).toEqual(['http://127.0.0.1:4790/'])
      spawned[0].child.exitWith(1)
      expect(urls.at(-1)).toBeNull()
      // The restart waits 1 s, then 2 s, then 4 s; the fourth exit inside the window gives up.
      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(1_000 * 2 ** i)
        expect(spawned).toHaveLength(i + 2)
        clock += 1_000
        spawned[i + 1].child.exitWith(1)
      }
      await vi.advanceTimersByTimeAsync(60_000)
      expect(spawned).toHaveLength(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops publish null and forgets the agent', async () => {
    const { urls } = setup()
    await manager!.start('a1', dsh({ command: 'v', url: 'http://127.0.0.1:${port}/' }), '/ws')
    await manager!.stop('a1')
    expect(urls.at(-1)).toBeNull()
    expect(manager!.url('a1')).toBeNull()
  })

  it('publishes no URL before the port answers, even when the verdict names an artifact meanwhile', async () => {
    // The pane navigates to whatever URL it is handed; a port nobody serves yet is a connection error
    // it never recovers from. A viewer that writes the verdict as it boots used to trigger exactly that.
    const urls: Array<string | null> = []
    let release!: (up: boolean) => void
    let spawnedOne!: () => void
    const spawned = new Promise<void>((resolve) => { spawnedOne = resolve })
    manager = new DshViewerManager({
      onUrl: (_agentId, url) => urls.push(url),
      freePort: async () => 4790,
      waitForPort: () => new Promise((resolve) => { release = resolve }),
      spawn: (() => { spawnedOne(); return fakeChild() }) as unknown as typeof import('./shell.js').spawnDshCommand,
    })
    const starting = manager.start('a1', dsh({ command: 'v', url: 'http://127.0.0.1:${port}/?file=${artifact}' }), '/ws')
    await spawned
    manager.setVerdictArtifact('a1', 'deck.md')
    expect(urls).toEqual([])
    expect(manager.url('a1')).toBeNull()
    release(true)
    await starting
    expect(urls).toEqual(['http://127.0.0.1:4790/?file=deck.md'])
  })

  it('opens on the artifact a verdict named before the viewer started, and forgets it once stopped', async () => {
    // The daemon watches the verdict before it starts the viewer, and the watch publishes the verdict
    // already on disk at once: a restored agent's artifact arrived when there was no viewer to tell.
    const { urls } = setup()
    const d = dsh({ command: 'v', url: 'http://127.0.0.1:${port}/?file=${artifact}' })
    manager!.setVerdictArtifact('a1', 'boards/main.board.json')
    await manager!.start('a1', d, '/ws')
    expect(urls).toEqual(['http://127.0.0.1:4790/?file=boards/main.board.json'])
    // a restart in another workspace keeps what the verdict last said
    await manager!.start('a1', d, '/ws2')
    expect(urls.at(-1)).toBe('http://127.0.0.1:4791/?file=boards/main.board.json')
    await manager!.stop('a1')
    await manager!.start('a1', d, '/ws')
    expect(urls.at(-1)).toBe('http://127.0.0.1:4792/?file=')
  })
})

describe('viewer.use (spec 1.1)', () => {
  const pkg: InstalledDsh = {
    id: 'acme/viewer', dir: '/i/acme/viewer', realDir: '/real/acme/viewer', source: '', ref: null, commit: null, linked: false, installedAt: 0,
    manifest: { spec: 1, kind: 'viewer', id: 'acme/viewer', name: 'Viewer', viewer: { command: 'viewer.sh', url: 'http://127.0.0.1:${port}/?file=${artifact}', artifactExtensions: ['.step', '.glb'] } },
  }
  const lookup = (id: string) => (id === 'acme/viewer' ? pkg : undefined)

  it('resolves a used viewer to the package: its command and directory, the harness narrowing url and extensions', () => {
    const own = resolveViewer(dsh({ command: 'mine.sh', url: 'http://127.0.0.1:${port}/' }), lookup)
    expect(own.ok && own.viewer).toEqual({ id: 'acme/thing', dir: '/i/acme/thing', command: 'mine.sh', url: 'http://127.0.0.1:${port}/', artifactExtensions: [] })
    const used = resolveViewer(dsh({ use: 'acme/viewer' }), lookup)
    expect(used.ok && used.viewer).toEqual({ id: 'acme/viewer', dir: '/real/acme/viewer', command: 'viewer.sh', url: 'http://127.0.0.1:${port}/?file=${artifact}', artifactExtensions: ['.step', '.glb'] })
    const narrowed = resolveViewer(dsh({ use: 'acme/viewer', artifactExtensions: ['.step'] }), lookup)
    expect(narrowed.ok && narrowed.viewer.artifactExtensions).toEqual(['.step'])
    expect(resolveViewer(dsh({ use: 'acme/nope' }), lookup)).toEqual({ ok: false, code: 'VIEWER_NOT_INSTALLED' })
    const notViewer = resolveViewer(dsh({ use: 'acme/viewer' }), () => dsh({ command: 'x', url: 'http://127.0.0.1:${port}/' }))
    expect(notViewer).toEqual({ ok: false, code: 'NOT_A_VIEWER_PACKAGE' })
  })

  it('launches a used viewer in the package directory, naming both the harness and the viewer in the env', async () => {
    const spawned: Array<{ env: Record<string, string>; cwd: string }> = []
    const urls: Array<string | null> = []
    const manager = new DshViewerManager({
      onUrl: (_a, url) => urls.push(url),
      freePort: async () => 4800,
      waitForPort: async () => true,
      spawn: ((_script: string, o: { cwd: string; env?: Record<string, string> }) => { spawned.push({ env: o.env ?? {}, cwd: o.cwd }); return fakeChild() }) as typeof import('./shell.js').spawnDshCommand,
      lookup,
    })
    try {
      await manager.start('a9', dsh({ use: 'acme/viewer' }), '/ws')
      expect(spawned).toHaveLength(1)
      expect(spawned[0]!.cwd).toBe('/real/acme/viewer')
      expect(spawned[0]!.env).toMatchObject({ HARNESS_DSH: 'acme/thing', HARNESS_DSH_DIR: '/i/acme/thing', HARNESS_VIEWER: 'acme/viewer', HARNESS_VIEWER_DIR: '/real/acme/viewer', HARNESS_WORKSPACE: '/ws', HARNESS_VIEWER_PORT: '4800' })
      expect(urls).toEqual(['http://127.0.0.1:4800/?file='])
      // a harness whose viewer package is missing gets no pane and no crash
      const logs: string[] = []
      const bare = new DshViewerManager({ onUrl: () => undefined, log: (l) => logs.push(l), lookup: () => undefined })
      await bare.start('a10', dsh({ use: 'acme/viewer' }), '/ws')
      expect(bare.url('a10')).toBeNull()
      expect(logs).toContain('[dsh] VIEWER_NOT_INSTALLED · agent a10 has no viewer pane')
      // The viewer a manifest names is someone else's words: the line says why by a code, never what it names.
      await bare.start('a11', dsh({ use: '/Users/sentinel/x' }), '/ws')
      expect(logs.join('\n')).not.toContain('sentinel')
      expect(logs).toContain('[dsh] VIEWER_NOT_INSTALLED · agent a11 has no viewer pane')
    } finally {
      await manager.stopAll()
    }
  })

  it('a used viewer with no extensions anywhere follows only the verdict; a harness with no viewer resolves to none', () => {
    const bare: InstalledDsh = { ...pkg, manifest: { spec: 1, kind: 'viewer', id: 'acme/viewer', name: 'Viewer', viewer: { command: 'viewer.sh', url: 'http://127.0.0.1:${port}/' } } }
    const used = resolveViewer(dsh({ use: 'acme/viewer' }), () => bare)
    expect(used.ok && used.viewer.artifactExtensions).toEqual([])
    const none: InstalledDsh = { ...dsh({ command: 'x', url: 'y' }), manifest: { spec: 1, id: 'acme/thing', name: 'Thing', engine: 'claude' } }
    expect(resolveViewer(none, lookup)).toEqual({ ok: false, code: 'NO_VIEWER' })
  })
})

describe('the loopback helpers', () => {
  const servers: Server[] = []
  afterEach(async () => {
    net.fake = null
    await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))))
  })
  const listen = (port = 0): Promise<number> => new Promise((resolve) => {
    const server = createServer((socket) => socket.end())
    servers.push(server)
    server.listen(port, '127.0.0.1', () => resolve((server.address() as { port: number }).port))
  })

  it('freeLoopbackPort answers a port nothing holds, which can then be listened on', async () => {
    const port = await freeLoopbackPort()
    expect(port).toBeGreaterThan(0)
    expect(await listen(port)).toBe(port)
  })

  it('freeLoopbackPort rejects when loopback cannot be bound', async () => {
    const server = Object.assign(new EventEmitter(), {
      unref: () => undefined,
      listen: () => { queueMicrotask(() => server.emit('error', new Error('listen EADDRNOTAVAIL 127.0.0.1'))) },
    })
    net.fake = { createServer: () => server }
    await expect(freeLoopbackPort()).rejects.toThrow('EADDRNOTAVAIL')
  })

  it('waitForLoopbackPort: yes for a listening port, no once the deadline passes, and yes for one that opens late', async () => {
    const port = await listen()
    expect(await waitForLoopbackPort(port, 1_000)).toBe(true)
    const closed = await freeLoopbackPort()
    expect(await waitForLoopbackPort(closed, 0)).toBe(false)
    const started = Date.now()
    expect(await waitForLoopbackPort(closed, 600)).toBe(false)
    expect(Date.now() - started).toBeGreaterThanOrEqual(500)
    const late = await freeLoopbackPort()
    setTimeout(() => { void listen(late) }, 300)
    expect(await waitForLoopbackPort(late, 5_000)).toBe(true)
  })

  it('waitForLoopbackPort treats a connect that hangs past its second as not yet up, and tries again', async () => {
    const sockets: EventEmitter[] = []
    net.fake = {
      connect: () => {
        const socket = Object.assign(new EventEmitter(), { setTimeout: () => undefined, destroy: () => undefined })
        sockets.push(socket)
        queueMicrotask(() => socket.emit(sockets.length === 1 ? 'timeout' : 'connect'))
        return socket
      },
    }
    expect(await waitForLoopbackPort(1, 5_000)).toBe(true)
    expect(sockets).toHaveLength(2)
  })
})

describe('DshViewerManager, the rest of a viewer\'s life', () => {
  let manager: DshViewerManager | null = null
  let root: string
  beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-viewer-'))) })
  afterEach(async () => {
    await manager?.stopAll()
    manager = null
    rmSync(root, { recursive: true, force: true })
  })

  const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

  function setup(deps: Partial<ConstructorParameters<typeof DshViewerManager>[0]> = {}) {
    const spawned: Array<ReturnType<typeof fakeChild>> = []
    const urls: Array<string | null> = []
    const logs: string[] = []
    manager = new DshViewerManager({
      onUrl: (_agentId, url) => urls.push(url),
      log: (line) => logs.push(line),
      freePort: async () => 4790 + spawned.length,
      waitForPort: async () => true,
      spawn: (() => { const child = fakeChild(); spawned.push(child); return child }) as unknown as typeof import('./shell.js').spawnDshCommand,
      ...deps,
    })
    return { spawned, urls, logs, manager }
  }

  it('runs a bare script name as the package\'s own file, the way `harness dsh check` reads it', async () => {
    writeFileSync(join(root, 'viewer.sh'), '#!/bin/sh\n', { mode: 0o755 })
    const scripts: string[] = []
    const { manager } = setup({ spawn: ((script: string) => { scripts.push(script); return fakeChild() }) as unknown as typeof import('./shell.js').spawnDshCommand })
    const own = (command: string): InstalledDsh => ({ ...dsh({ command, url: 'http://127.0.0.1:${port}/' }), dir: root, realDir: root })
    await manager.start('a1', own('viewer.sh'), '/ws')
    await manager.start('a2', own('node viewer.mjs --port $HARNESS_VIEWER_PORT'), '/ws')
    expect(scripts).toEqual([`'${join(root, 'viewer.sh')}'`, 'node viewer.mjs --port $HARNESS_VIEWER_PORT'])
  })

  it('does nothing for a harness with no viewer', async () => {
    const { spawned, logs, manager } = setup()
    await manager.start('a1', { ...dsh({ command: 'v', url: 'u' }), manifest: { spec: 1, id: 'acme/thing', name: 'Thing', engine: 'claude' } }, '/ws')
    expect(spawned).toEqual([])
    expect(logs).toEqual([])
  })

  it('moving to another workspace stops the old viewer and starts a new one', async () => {
    const { spawned, urls, manager } = setup()
    const d = dsh({ command: 'v', url: 'http://127.0.0.1:${port}/' })
    await manager.start('a1', d, '/ws')
    await manager.start('a1', d, '/elsewhere')
    expect(spawned).toHaveLength(2)
    expect(urls).toEqual(['http://127.0.0.1:4790/', null, 'http://127.0.0.1:4791/'])
    await manager.stop('never-started')
  })

  it('logs when no port is free, whatever the failure was, and starts nothing', async () => {
    const d = dsh({ command: 'v', url: 'http://127.0.0.1:${port}/' })
    const { spawned, urls, logs, manager } = setup({ freePort: async () => { throw new Error('EMFILE') } })
    await manager.start('a1', d, '/ws')
    const other = new DshViewerManager({ onUrl: () => undefined, log: (line) => logs.push(line), freePort: () => Promise.reject('no ports left'), spawn: () => { throw new Error('never') } })
    await other.start('a2', d, '/ws')
    expect(spawned).toEqual([])
    expect(urls).toEqual([])
    expect(logs).toEqual(['[dsh] acme/thing viewer: no free port · Error', '[dsh] acme/thing viewer: no free port · string'])
  })

  it('a stop while the port is being found, or while the viewer comes up, publishes nothing', async () => {
    let freePort!: (port: number) => void
    const { spawned, urls, manager } = setup({ freePort: () => new Promise((resolve) => { freePort = resolve }) })
    const d = dsh({ command: 'v', url: 'http://127.0.0.1:${port}/' })
    const first = manager.start('a1', d, '/ws')
    await settle(0)
    await manager.stop('a1')
    freePort(4790)
    await first
    expect(spawned).toEqual([])

    let up!: (ok: boolean) => void
    const second = setup({ waitForPort: () => new Promise((resolve) => { up = resolve }) })
    const starting = second.manager.start('a1', d, '/ws')
    await vi.waitFor(() => expect(second.spawned).toHaveLength(1))
    await second.manager.stop('a1')
    up(true)
    await starting
    expect(second.urls).toEqual([])
    expect(urls).toEqual([])
  })

  it('logs the size of each line the viewer prints, never its words, up to forty lines, without blank lines or zsh noise, and a failure to start', async () => {
    // A viewer reads the person's workspace: what it prints (a traceback, a notebook's output) can quote their work.
    const { spawned, logs, manager } = setup()
    await manager.start('a1', dsh({ command: 'v', url: 'http://127.0.0.1:${port}/' }), '/ws')
    const printed = Array.from({ length: 45 }, (_, i) => `SECRET line ${i}`)
    spawned[0].stdout!.emit('data', Buffer.from(`\n${printed.slice(0, 20).join('\n')}\n   \n`))
    spawned[0].stderr!.emit('data', Buffer.from(`zsh: can't change option: zle\n${printed.slice(20).join('\n')}\n`))
    spawned[0].emit('error', new Error('spawn EACCES'))
    const viewerLines = logs.filter((line) => line.startsWith('[dsh] acme/thing viewer printed '))
    expect(viewerLines).toEqual(printed.slice(0, 40).map((line) => `[dsh] acme/thing viewer printed a line of ${line.length} chars`))
    expect(logs.join('\n')).not.toContain('SECRET')
    expect(logs).toContain('[dsh] acme/thing viewer could not start · Error')
  })

  it('a viewer change does not wait on the old watcher or revive after a later same-id start', async () => {
    const { manager, spawned, urls } = setup()
    const viewer = dsh({ command: 'v', url: 'http://127.0.0.1:${port}/', artifactExtensions: ['.step'] })
    await manager.start('a1', viewer, root)
    const watcher = watchers.at(-1)!.watcher
    const close = watcher.close.bind(watcher)
    let release!: () => void
    watcher.close = async () => { await close(); await new Promise<void>(resolve => { release = resolve }) }
    const moved = manager.start('a1', viewer, join(root, 'other'))
    try {
      await vi.waitFor(() => expect(spawned).toHaveLength(2))
      await manager.stop('a1')
      await manager.start('a1', viewer, root)
      await vi.waitFor(() => expect(release).toEqual(expect.any(Function)))
      release()
      await moved
      expect(spawned).toHaveLength(3)
      expect(manager.url('a1')).toBe('http://127.0.0.1:4792/')
      expect(urls.at(-1)).toBe('http://127.0.0.1:4792/')
    } finally {
      await vi.waitFor(() => expect(release).toEqual(expect.any(Function)))
      release()
      await moved
    }
  })

  it('a held watcher close cannot keep the old URL alive or clear a same-id replacement', async () => {
    const { urls, spawned, manager } = setup()
    const viewer = dsh({ command: 'v', url: 'http://127.0.0.1:${port}/?file=${artifact}', artifactExtensions: ['.step'] })
    await manager.start('a1', viewer, root)
    const watcher = watchers.at(-1)!.watcher
    const queuedChange = watcher.listeners('change')[0] as (path: string) => void
    const close = watcher.close.bind(watcher)
    let release!: () => void
    watcher.close = async () => { await close(); await new Promise<void>(resolve => { release = resolve }) }
    const stopped = manager.stop('a1')
    try {
      expect(urls).toEqual(['http://127.0.0.1:4790/?file=', null])
      await manager.start('a1', viewer, root)
      expect(urls.at(-1)).toBe('http://127.0.0.1:4791/?file=')
      queuedChange(join(root, 'late.step'))
      spawned[0].exitWith(0)
      await vi.waitFor(() => expect(release).toEqual(expect.any(Function)))
      release()
      await stopped
      expect(manager.url('a1')).toBe('http://127.0.0.1:4791/?file=')
      expect(urls).toEqual(['http://127.0.0.1:4790/?file=', null, 'http://127.0.0.1:4791/?file='])
    } finally {
      await vi.waitFor(() => expect(release).toEqual(expect.any(Function)))
      release()
      await stopped
    }
  })

  it('an exit after a stop is ignored; an exit during a stop publishes null and restarts nothing', async () => {
    const { spawned, urls, logs, manager } = setup()
    const workspace = join(root, 'ws')
    mkdirSync(workspace)
    await manager.start('a1', dsh({ command: 'v', url: 'http://127.0.0.1:${port}/', artifactExtensions: ['.step'] }), workspace)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      // the stop is waiting on the artifact watcher to close when the child goes
      const stopping = manager.stop('a1')
      spawned[0].emit('exit', null, 'SIGTERM')
      await stopping
      spawned[0].exitWith(0)
      // past every restart delay
      await vi.advanceTimersByTimeAsync(60_000)
      expect(spawned).toHaveLength(1)
      expect(urls).toEqual(['http://127.0.0.1:4790/', null])
      expect(logs.filter((line) => line.includes('restarting'))).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a viewer killed by a signal is restarted, and the log says which signal', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { spawned, logs, manager } = setup({ now: undefined })
      await manager.start('a1', dsh({ command: 'v', url: 'http://127.0.0.1:${port}/' }), '/ws')
      spawned[0].emit('exit', null, 'SIGSEGV')
      expect(logs.at(-1)).toBe('[dsh] acme/thing viewer exited SIGSEGV · restarting in 1000ms')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(spawned).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives up after four exits inside a minute, naming how the last one ended', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let clock = 0
      const { spawned, logs, manager } = setup({ now: () => clock })
      await manager.start('a1', dsh({ command: 'v', url: 'http://127.0.0.1:${port}/' }), '/ws')
      for (let i = 0; i < 3; i++) {
        spawned[i].emit('exit', null, 'SIGKILL')
        await vi.advanceTimersByTimeAsync(1_000 * 2 ** i)
        expect(spawned).toHaveLength(i + 2)
        clock += 1_000
      }
      spawned[3].emit('exit', null, 'SIGKILL')
      expect(logs.at(-1)).toBe('[dsh] acme/thing viewer exited SIGKILL 4 times in a minute · giving up')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(spawned).toHaveLength(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a viewer that never listens is logged and stopped', async () => {
    const { logs, urls, manager } = setup({ waitForPort: async () => false })
    await manager.start('a1', dsh({ command: 'v', url: 'http://127.0.0.1:${port}/' }), '/ws')
    expect(urls).toEqual([])
    expect(logs).toContain('[dsh] acme/thing viewer did not listen on 4790 within 60s')
  })

  describe('a viewer whose start failed or timed out keeps nothing running', () => {
    const watched = () => dsh({ command: 'v', url: 'http://127.0.0.1:${port}/', artifactExtensions: ['.step'] })
    let workspace: string
    beforeEach(() => {
      watchers.length = 0
      workspace = join(root, 'ws')
      mkdirSync(workspace)
    })

    it('on Windows without Git Bash: says the viewer could not start, closes its watch, and is not tried again on every attach', async () => {
      let tries = 0
      const noGitBash = ((script: string, opts: Parameters<typeof spawnDshCommand>[1]) => {
        tries++
        return spawnDshCommand(script, { ...opts, host: { platform: 'win32', gitBash: () => null } })
      }) as typeof spawnDshCommand
      const { logs, urls, manager } = setup({ spawn: noGitBash })
      await manager.start('a1', watched(), workspace)
      // The log names the missing shell by its code; what to install is said where the person reads it, as the harness's
      // install is refused.
      expect(logs).toContain('[dsh] acme/thing viewer could not start · SHELL_UNAVAILABLE')
      expect(watchers).toHaveLength(1)
      expect(watchers[0].closed).toBe(true)
      // The agents' scans attach every live agent again; the same viewer that just failed is not started each time.
      await manager.start('a1', watched(), workspace)
      expect(tries).toBe(1)
      // A stop, as when the agent restarts, lets it try again.
      await manager.stop('a1')
      await manager.start('a1', watched(), workspace)
      expect(tries).toBe(2)
      expect(urls).toEqual([])
    })

    it('a viewer that never listens is stopped for good: not restarted, its watch closed', async () => {
      const { spawned, logs, manager } = setup({ waitForPort: async () => false })
      await manager.start('a1', watched(), workspace)
      expect(logs).toContain('[dsh] acme/thing viewer did not listen on 4790 within 60s')
      // The stop ends the child; its exit is not a crash to restart.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        spawned[0].emit('exit', null, 'SIGTERM')
        await vi.advanceTimersByTimeAsync(60_000)
      } finally {
        vi.useRealTimers()
      }
      expect(spawned).toHaveLength(1)
      expect(logs.filter((line) => line.includes('restarting'))).toEqual([])
      expect(watchers[0].closed).toBe(true)
      await manager.start('a1', watched(), workspace)
      expect(spawned).toHaveLength(1)
    })

    it('a viewer whose process could not be started, or that found no port, closes its watch', async () => {
      const failing = setup({ waitForPort: async () => { failing.spawned[0].emit('error', new Error('spawn EACCES')); return false } })
      await failing.manager.start('a1', watched(), workspace)
      expect(failing.logs).toContain('[dsh] acme/thing viewer could not start · Error')
      expect(watchers[0].closed).toBe(true)
      const noPort = setup({ freePort: async () => { throw new Error('EMFILE') } })
      await noPort.manager.start('a2', watched(), workspace)
      expect(watchers[1].closed).toBe(true)
    })
  })

  it('follows the newest artifact as files change, in a workspace whose own path has an ignored name in it', async () => {
    // `build` is a folder name the artifact scan skips INSIDE a workspace; a workspace that itself lives
    // under a build/ folder used to have every change refused, so the pane never followed a new file.
    const workspace = join(root, 'build', 'ws')
    mkdirSync(join(workspace, 'models'), { recursive: true })
    const at = (rel: string, seconds: number): void => {
      mkdirSync(join(workspace, rel, '..'), { recursive: true })
      writeFileSync(join(workspace, rel), rel)
      utimesSync(join(workspace, rel), seconds, seconds)
    }
    at('models/old.step', 1_000)
    const { urls, logs, manager } = setup()
    silent.on = true
    try {
      await manager.start('a1', dsh({ command: 'v', url: 'http://127.0.0.1:${port}/?file=${artifact}', artifactExtensions: ['.step'] }), workspace)
      expect(urls).toEqual(['http://127.0.0.1:4790/?file=models/old.step'])
      const { watcher: inner, paths, options } = watchers.at(-1)!
      // chokidar watches the workspace and what is in it, and skips what the artifact scan skips inside it
      expect(paths).toBe(workspace)
      const ignored = options!.ignored as (path: string) => boolean
      expect([workspace, join(workspace, 'models'), join(workspace, 'models', 'new.step')].map(ignored)).toEqual([false, false, false])
      expect([join(workspace, 'node_modules'), join(workspace, '.cache')].map(ignored)).toEqual([true, true])

      // each write is announced as chokidar would, and the rescan's debounce runs on a held clock
      const announce = (event: 'add' | 'change' | 'unlink', rel: string): boolean => inner.emit(event, join(workspace, rel))
      const state = (manager as unknown as { states: Map<string, { rescanTimer: unknown; watcher: { close: () => Promise<void> } }> }).states.get('a1')!
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      at('models/new.step', 2_000)
      announce('add', 'models/new.step')
      await vi.advanceTimersByTimeAsync(300)
      expect(urls.at(-1)).toBe('http://127.0.0.1:4790/?file=models/new.step')
      // not artifacts, or not where artifacts are looked for: no rescan
      for (const rel of ['notes.txt', 'node_modules/lib/newest.step', '.cache/newest.step']) {
        at(rel, 3_000)
        announce('add', rel)
      }
      expect(state.rescanTimer).toBeNull()
      // the same newest file touched again, twice inside the debounce: one rescan, same answer
      at('models/new.step', 2_001)
      announce('change', 'models/new.step')
      at('models/new.step', 2_002)
      announce('change', 'models/new.step')
      expect(vi.getTimerCount()).toBe(1)
      await vi.advanceTimersByTimeAsync(300)
      expect(urls).toEqual(['http://127.0.0.1:4790/?file=models/old.step', 'http://127.0.0.1:4790/?file=models/new.step'])

      rmSync(join(workspace, 'models', 'new.step'))
      announce('unlink', 'models/new.step')
      await vi.advanceTimersByTimeAsync(300)
      expect(urls.at(-1)).toBe('http://127.0.0.1:4790/?file=models/old.step')
      rmSync(join(workspace, 'models', 'old.step'))
      announce('unlink', 'models/old.step')
      await vi.advanceTimersByTimeAsync(300)
      expect(urls.at(-1)).toBe('http://127.0.0.1:4790/?file=')

      inner.emit('error', new Error('EMFILE'))
      inner.emit('error', 'lost')
      expect(logs.filter((line) => line.includes('artifact watch error'))).toEqual(['[dsh] artifact watch error · Error', '[dsh] artifact watch error · string'])

      // a stop with a rescan still pending cancels it, and a watcher that fails to close does not fail the stop
      const close = state.watcher.close.bind(state.watcher)
      state.watcher.close = async () => { await close(); throw new Error('close failed') }
      at('models/newest.step', 5_000)
      announce('add', 'models/newest.step')
      expect(state.rescanTimer).not.toBeNull()
      await manager.stop('a1')
      expect(vi.getTimerCount()).toBe(0)
      expect(urls.at(-1)).toBeNull()
      expect(urls.filter((url) => url?.endsWith('newest.step'))).toEqual([])
      expect(logs).toContain('[viewers] VIEWER_WATCH_CLOSE_FAILED · Error')
    } finally {
      vi.useRealTimers()
      silent.on = false
    }
  }, 20_000)

  it('follows an artifact written while the watch is still starting', async () => {
    // chokidar reads the workspace after start() has scanned it and counts what it finds there as already present:
    // a file written in between, as an agent that writes one at once does, waited for the next change to be shown.
    const workspace = join(root, 'ws')
    mkdirSync(join(workspace, 'models'), { recursive: true })
    const at = (rel: string, seconds: number): void => {
      writeFileSync(join(workspace, rel), rel)
      utimesSync(join(workspace, rel), seconds, seconds)
    }
    at('models/old.step', 1_000)
    const { urls, manager } = setup()
    const starting = manager.start('a1', dsh({ command: 'v', url: 'http://127.0.0.1:${port}/?file=${artifact}', artifactExtensions: ['.step'] }), workspace)
    const { ready } = watchers.at(-1)!
    at('models/new.step', 2_000)
    await starting
    expect(urls).toEqual(['http://127.0.0.1:4790/?file=models/old.step'])
    await ready
    expect(urls).toEqual(['http://127.0.0.1:4790/?file=models/old.step', 'http://127.0.0.1:4790/?file=models/new.step'])
  })

  // libuv aborts the process at the first change in a folder watched by an 8.3 short name (lib/pathToWatch.ts), as an
  // agent's folder can be. A short name is another name of the same folder, as a link is here.
  it('on Windows watches the workspace by its long name, and follows the newest artifact in it', async () => {
    const long = join(root, 'hxdialtest')
    const short = join(root, 'HXDIAL~1')
    mkdirSync(join(long, 'models'), { recursive: true })
    symlinkSync(long, short)
    const at = (rel: string, seconds: number): void => {
      writeFileSync(join(long, rel), rel)
      utimesSync(join(long, rel), seconds, seconds)
    }
    at('models/old.step', 1_000)
    toWatch.deps = { platform: 'win32', realpath: (path) => realpathSync.native(path), log: () => {} }
    silent.on = true
    try {
      const { urls, manager } = setup()
      await manager.start('a1', dsh({ command: 'v', url: 'http://127.0.0.1:${port}/?file=${artifact}', artifactExtensions: ['.step'] }), short)
      const { watcher: inner, paths } = watchers.at(-1)!
      expect(paths).toBe(long)
      expect(urls).toEqual(['http://127.0.0.1:4790/?file=models/old.step'])
      // announced by hand, by the path chokidar names under the folder it watches, and the rescan's debounce runs on a
      // held clock
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      at('models/new.step', 2_000)
      inner.emit('add', join(long, 'models', 'new.step'))
      await vi.advanceTimersByTimeAsync(300)
      expect(urls.at(-1)).toBe('http://127.0.0.1:4790/?file=models/new.step')
    } finally {
      vi.useRealTimers()
      silent.on = false
      toWatch.deps = undefined
    }
  })

  it('runs a real viewer through the user\'s shell, on the port it was given, and stops it', async () => {
    const urls: Array<string | null> = []
    manager = new DshViewerManager({ onUrl: (_agentId, url) => urls.push(url) })
    const server = `require('http').createServer((q, s) => s.end(process.env.HARNESS_VIEWER + ' ' + process.env.HARNESS_WORKSPACE)).listen(+process.env.HARNESS_VIEWER_PORT, '127.0.0.1')`
    const d: InstalledDsh = { ...dsh({ command: `'${process.execPath}' -e "${server}"`, url: 'http://127.0.0.1:${port}/' }), dir: root, realDir: root }
    await manager.start('a1', d, root)
    const url = urls.at(-1)!
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
    expect(await (await fetch(url)).text()).toBe(`acme/thing ${root}`)
    await manager.stop('a1')
    await vi.waitFor(async () => { await expect(fetch(url)).rejects.toThrow() }, { timeout: 5_000 })
    expect(urls.at(-1)).toBeNull()
  }, 30_000)
})

/** With chokidar as it is, in a process of its own, and the folder watch worker's fs.watch the fake of
 *  testing/fakeFolderWatches.ts: a real folder's change comes when FSEvents hands it over, on a busy Mac seconds late or
 *  never. A viewer watches a workspace of seven folders, then `heard` writes an artifact in one and tells its watch,
 *  `stopped` stops the viewer at once, and `died` ends the worker. Counts the folders and files that reach fs.watch on
 *  this thread, times the stop's call and the longest gap of a 10 ms ticker around it, and says each line that told of a
 *  failed watch. */
const WORKSPACE = `
  const { default: fs } = await import('node:fs'), { syncBuiltinESMExports } = await import('node:module'), { join } = await import('node:path')
  const { EventEmitter } = await import('node:events'), { default: chokidar } = await import('chokidar'), [ws, kind] = args
  const opened = { folders: 0, files: 0 }, watch = fs.watch
  fs.watch = (path, ...rest) => { opened[fs.statSync(path, { throwIfNoEntry: false })?.isDirectory() ? 'folders' : 'files']++; return watch(path, ...rest) }
  syncBuiltinESMExports()
  const fake = (await src('testing/fakeFolderWatches.ts')).fakeFolderWatchesHere()
  const wait = (ms) => new Promise((done) => setTimeout(done, ms))
  const until = async (done, ms = 40_000) => { for (const end = Date.now() + ms; !done() && Date.now() < end;) await wait(20); return done() }
  let ready
  const made = chokidar.watch
  chokidar.watch = (...given) => { const watcher = made(...given); ready = new Promise((done) => watcher.once('ready', done)); return watcher }
  const { DshViewerManager } = await src('dsh/viewer.ts')
  const urls = [], child = () => Object.assign(new EventEmitter(), { pid: undefined, stdout: new EventEmitter(), stderr: new EventEmitter() })
  // What says a watch failed: the viewer's own line, and the folder watches' worker's.
  const failed = []
  console.log = (text) => { if (String(text).startsWith('[watch]')) failed.push(text) }
  const manager = new DshViewerManager({ onUrl: (_, url) => urls.push(url), freePort: async () => 4790, waitForPort: async () => true, spawn: child,
    log: (text) => { if (text.includes('watch error')) failed.push(text) } })
  const viewer = { command: 'v', url: 'http://127.0.0.1:\${port}/?file=\${artifact}', artifactExtensions: ['.step'] }
  await manager.start('a', { id: 'acme/thing', dir: '/i', realDir: '/i', manifest: { spec: 1, id: 'acme/thing', name: 'Thing', engine: 'claude', viewer } }, ws)
  await ready
  await until(() => fake.watching.length === 7, 10_000)
  if (kind === 'heard') {
    const folder = join(ws, 'f1', 'g1')
    fs.writeFileSync(join(folder, 'new.step'), 'step')
    fake.change(folder, 'new.step')
    say({ ...opened, heard: await until(() => urls.at(-1)?.includes('/new.step'), 10_000), failed })
  } else if (kind === 'stopped') {
    let last = performance.now(), gapMs = 0, ticks = 0
    const ticker = setInterval(() => { const now = performance.now(); gapMs = Math.max(gapMs, now - last); last = now; ticks++ }, 10)
    await until(() => ticks >= 3)
    const at = performance.now()
    const stopped = manager.stop('a')
    const stopMs = performance.now() - at
    await stopped
    const after = ticks
    await until(() => ticks >= after + 3)
    clearInterval(ticker)
    await until(() => fake.closed.length === 7)
    say({ ...opened, stopMs, gapMs, watched: fake.watching.length, closed: fake.closed.length, failed })
  } else {
    fake.exit(1)
    await until(() => failed.length === 2)
    say({ ...opened, failed })
  }`

describe('a viewer\'s workspace watch with chokidar as it is', () => {
  let ws = ''
  beforeEach(() => {
    // By its long name on Windows, as pathToWatch gives chokidar the workspace: the fake is told a folder by that name.
    ws = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-viewer-watch-')))
    for (let i = 0; i < 4; i++) {
      mkdirSync(join(ws, `f${i % 2}`, `g${i}`), { recursive: true })
      writeFileSync(join(ws, `f${i % 2}`, `g${i}`, 'notes.txt'), 'x')
    }
  })
  afterEach(() => rmSync(ws, { recursive: true, force: true }))

  // Closing a folder's watch while others stay open held the viewers' process 12-91 s a folder on a busy Mac (FSEvents),
  // every stream and update in it waiting (#4917): no folder is watched on its thread, and a stop holds it for nothing.
  it('hands no folder to fs.watch on this thread but to the worker, and stops without holding the loop', () => {
    const run = inChild(WORKSPACE, [ws, 'stopped'], 55_000)
    expect(run).toMatchObject({ ended: true, said: { folders: 0, watched: 7, closed: 7, failed: [] } })
    expect(run.said.files).toBeGreaterThan(0)
    expect(run.said.stopMs).toBeLessThan(250)
    expect(run.said.gapMs).toBeLessThan(1_000)
  }, 60_000)

  it('hears a new artifact in a folder of the workspace, and shows it', () => {
    expect(inChild(WORKSPACE, [ws, 'heard'], 55_000)).toMatchObject({ ended: true, said: { folders: 0, heard: true, failed: [] } })
  }, 60_000)

  it('logs a worker that ended, and the watch it stopped', () => {
    expect(inChild(WORKSPACE, [ws, 'died'], 55_000)).toMatchObject({ ended: true, said: { folders: 0, failed: [
      '[watch] FOLDER_WATCH_WORKER_EXITED · code 1 · 7 folder watches stopped', '[dsh] artifact watch error · FOLDER_WATCH_WORKER_EXITED',
    ] } })
  }, 60_000)
})
