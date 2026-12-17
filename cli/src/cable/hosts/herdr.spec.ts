import { dirname } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screenFor } from '../../engines/screens.js'
import { fakeHerdr, type FakeHerdr } from '../../testing/fakeHerdr.js'
import { RECORDED_HERDR } from '../../testing/recordedHerdr.js'
import type { Pane, Place } from './adapter.js'
import { createHerdrClient, type HerdrAnswer, type HerdrPrompt } from './herdrClient.js'
import { createHerdrAdapter, herdrPaneParts, type HerdrAdapterDeps } from './herdr.js'
import { ptyMaker } from './scannedApp.js'
import { cutScreen, SCREEN_BOUNDS } from './screenRead.js'

const FAKE_PATH_HERDR = '/fake/bin/herdr'

interface Call { file: string; args: string[]; timeoutMs: number }

/** A recording runner that runs nothing, so no spec moves the developer's own herdr: each call answers the next of
 *  [codes], then exit 0. Beside it a recording client that opens no socket: its `prompt` answers what the test sets,
 *  `sent` by default, and its socket is there unless the test says otherwise. Terminal is in front unless the test
 *  says otherwise. */
function recorder(over: Partial<HerdrAdapterDeps> = {}, codes: Array<number | null> = []) {
  const calls: Call[] = []
  const prompt = vi.fn(async (_paneId: string, _kind: string, _text: string, _session?: string): Promise<HerdrPrompt> => ({ outcome: 'sent' }))
  const socketStamp = vi.fn((): string | undefined => '1:1')
  const request = vi.fn(async (_method: string, _params: Record<string, unknown>): Promise<HerdrAnswer> => ({ ok: false, fault: 'no_socket' }))
  // No herdr found running: herdr is on PATH or nowhere.
  const client = { prompt, socketStamp, request, binary: (): string | undefined => undefined }
  const deps: HerdrAdapterDeps = {
    run: async (file, args, timeoutMs) => {
      calls.push({ file, args, timeoutMs })
      return { code: codes.length ? codes.shift()! : 0, stdout: '' }
    },
    onPath: (name) => (name === 'herdr' ? FAKE_PATH_HERDR : null),
    exists: () => false,
    platform: 'darwin',
    client,
    front: () => 'terminal-app',
    names: () => true,
    log: () => {},
    ...over,
  }
  return { calls, prompt, socketStamp, request, adapter: createHerdrAdapter(deps) }
}

/** An agent at these hints, on a terminal herdr made. */
const place = (hints: Record<string, string>): Place => ({ host: 'herdr', app: 'herdr', hints, ptyOwner: 'herdr' })
const pane = (id: string) => ({ adapter: 'herdr', id })
const focusCall = (id: string): Call => ({ file: FAKE_PATH_HERDR, args: ['agent', 'focus', id], timeoutMs: 10_000 })
/** Lets every step already able to run take place. */
const turn = () => new Promise((resolve) => setImmediate(resolve))

/** An answer the test gives when it chooses. */
function held<T>() {
  let give!: (value: T) => void
  const answer = new Promise<T>((resolve) => { give = resolve })
  return { answer, give }
}

describe('the herdr adapter', () => {
  it('its id is herdr, it taps before its app, it types, and it shows', () => {
    const { adapter } = recorder()
    expect(adapter.id).toBe('herdr')
    expect(adapter.tap).toBe('before')
    expect(adapter.show).toEqual(expect.any(Function))
    expect(adapter.canShow).toEqual(expect.any(Function))
    expect(adapter.type).toEqual(expect.any(Function))
    expect(adapter.canFocus(pane('w1:p2'))).toBe(true)
  })

  it('paneOf takes a pane id, and refuses any other', () => {
    const { adapter } = recorder()
    expect(adapter.paneOf(place({ HERDR_PANE_ID: 'w1:p2' }))).toEqual(pane('w1:p2'))
    expect(adapter.paneOf(place({ __CFBundleIdentifier: 'com.mitchellh.ghostty', HERDR_PANE_ID: 'w1:p2' }))).toEqual(pane('w1:p2'))
    expect(adapter.paneOf(place({}))).toBeUndefined()
    for (const id of ['--help', 'w1:p1; rm -rf /', 'w1', ' w1:p1', 'w1:t1', 'p1']) {
      expect(adapter.paneOf(place({ HERDR_PANE_ID: id })), id).toBeUndefined()
    }
  })

  it('paneOf takes an id with herdr\'s letters, w2:pE', () => {
    const { adapter } = recorder()
    expect(adapter.paneOf(place({ HERDR_PANE_ID: 'w2:pE' }))).toEqual(pane('w2:pE'))
    expect(adapter.paneOf({ ...place({ HERDR_PANE_ID: 'w2:pE' }), outer: { app: 'terminal-app', tty: '/dev/ttys004' } }))
      .toEqual(pane('w2:pE:terminal-app'))
  })

  it('focus and show run herdr agent focus w2:pE', async () => {
    const { calls, adapter } = recorder()
    expect(await adapter.focus(pane('w2:pE'))).toBe(true)
    expect(await adapter.show!(pane('w2:pE:terminal-app'), 'agent-1')).toBe('ok')
    expect(calls).toEqual([focusCall('w2:pE'), focusCall('w2:pE')])
  })

  it('focus focuses the agent', async () => {
    const { calls, adapter } = recorder({}, [0, 1, null])
    expect(await adapter.focus(pane('w1:p2'))).toBe(true)
    expect(await adapter.focus(pane('w1:p2'))).toBe(false)
    expect(await adapter.focus(pane('w1:p2'))).toBe(false)
    expect(calls).toEqual([focusCall('w1:p2'), focusCall('w1:p2'), focusCall('w1:p2')])
  })

  it('with no herdr on PATH nothing runs', async () => {
    const { calls, adapter } = recorder({ onPath: () => null })
    expect(await adapter.focus(pane('w1:p2'))).toBe(false)
    expect(calls).toEqual([])
  })

  // herdr's zip on Windows puts it on no PATH: the herdr that wrote the marker is the one the client saw running.
  it('with no herdr on PATH a tap runs the herdr the client found running, and herdr on PATH first', async () => {
    const found = 'C:\\herdr\\herdr.exe'
    const { calls, adapter } = recorder({ onPath: () => null, platform: 'win32', client: { prompt: vi.fn(), request: vi.fn(), socketStamp: () => '1:1', binary: () => found } })
    expect(await adapter.focus(pane('w1:p2'))).toBe(true)
    expect(calls).toEqual([{ file: found, args: ['agent', 'focus', 'w1:p2'], timeoutMs: 10_000 }])
    const onPath = recorder({ platform: 'win32', client: { prompt: vi.fn(), request: vi.fn(), socketStamp: () => '1:1', binary: () => found } })
    expect(await onPath.adapter.focus(pane('w1:p2'))).toBe(true)
    expect(onPath.calls).toEqual([focusCall('w1:p2')])
  })

  it('a pane id not in its form runs nothing', async () => {
    const { calls, adapter, prompt } = recorder()
    for (const id of ['--help', 'w1:p1; rm -rf /', 'w1', ' w1:p1', 'w1:t1', 'p1',
      'w1:p2:Terminal', 'w1:p2:terminal-app:x', 'w1:p2:', 'w1:p2:1', 'w1:p2:nope']) {
      expect(await adapter.focus(pane(id)), id).toBe(false)
      expect(await adapter.show!(pane(id), 'agent-1'), id).toBe('failed')
      expect(adapter.canShow!(pane(id)), id).toBe(false)
      expect(await adapter.type!(pane(id), 'next', 'claude'), id).toBe(false)
    }
    expect(calls).toEqual([])
    expect(prompt).not.toHaveBeenCalled()
  })

  it('type sends the words with the agent\'s engine, and is true only when sent', async () => {
    const { adapter, prompt } = recorder()
    expect(await adapter.type!(pane('w1:p2'), 'next', 'claude')).toBe(true)
    expect(prompt.mock.calls).toEqual([['w1:p2', 'claude', 'next']])
    prompt.mockResolvedValueOnce({ outcome: 'busy' })
    expect(await adapter.type!(pane('w1:p2'), 'next', 'claude')).toBe(false)
    prompt.mockResolvedValueOnce({ outcome: 'failed', fault: 'rejected', code: 'agent_not_ready' })
    expect(await adapter.type!(pane('w1:p2'), 'next', 'claude')).toBe(false)
  })

  // A daemon started by launchd or systemd may not have the shell's XDG_CONFIG_HOME, and so no socket where herdr's is:
  // the words then skip herdr (observed.ts), and no other app types into a multiplexer's pane (orca.ts).
  it('it types only while herdr\'s socket is there, asked at each look', () => {
    const { adapter, socketStamp } = recorder()
    expect(adapter.canType!(pane('w1:p2'))).toBe(true)
    socketStamp.mockReturnValue(undefined)
    expect(adapter.canType!(pane('w1:p2'))).toBe(false)
    socketStamp.mockReturnValue('2:2')
    expect(adapter.canType!(pane('w1:p2'))).toBe(true)
  })

  it('prompt answers what the client answered', async () => {
    for (const answer of [{ outcome: 'sent' }, { outcome: 'busy' }, { outcome: 'failed', fault: 'rejected', code: 'agent_not_ready' }] as HerdrPrompt[]) {
      const { adapter, prompt } = recorder()
      prompt.mockResolvedValueOnce(answer)
      expect(await adapter.prompt('w1:p2', 'codex', 'run the tests')).toEqual(answer)
      expect(prompt.mock.calls).toEqual([['w1:p2', 'codex', 'run the tests']])
    }
  })

  // A card's words are for the session that rang it, which the client's read of the pane must name.
  it('the session a card\'s words are for goes to the client, by the prompt and by type', async () => {
    const { adapter, prompt } = recorder()
    expect(await adapter.prompt('w1:p2', 'claude', 'yes', 'S1')).toEqual({ outcome: 'sent' })
    expect(await adapter.type!(pane('w1:p2:terminal-app'), 'and this', 'claude', () => true, 'S1')).toBe(true)
    expect(prompt.mock.calls).toEqual([['w1:p2', 'claude', 'yes', 'S1'], ['w1:p2', 'claude', 'and this', 'S1']])
  })

  // Its read names a session only where herdr's Claude Code integration is in: without it, every card's words would be
  // refused, however often they are said.
  it('it holds a card\'s words to their session only in a pane whose session herdr\'s list names', () => {
    const { adapter } = recorder({ names: (paneId) => paneId === 'w1:p2' })
    const pins = (id: string) => (adapter.pins as (at: Pane) => boolean)(pane(id))
    expect(['w1:p2', 'w1:p2:terminal-app', 'w1:p3', 'w1:p3:terminal-app', 'held:w1:p2', 'w1'].map(pins))
      .toEqual([true, true, false, false, false, false])
  })

  it('paneKey is herdr:<pane id>', () => {
    expect(recorder().adapter.paneKey(pane('w1:p2'))).toBe('herdr:w1:p2')
  })

  // The devices match herdr's focus event, which names the bare id, by it (devices.ts herdrFocused).
  it('herdrPaneParts: the bare id, its app, and a held pane', () => {
    expect(herdrPaneParts(pane('w1:p2:iterm'))).toEqual({ id: 'w1:p2', app: 'iterm' })
    expect(herdrPaneParts(pane('w1:p2'))).toEqual({ id: 'w1:p2' })
    expect(herdrPaneParts(pane('held:w1:p2'))).toEqual({ id: 'w1:p2', held: true })
    for (const id of ['w1:p2:nope', 'x', 'held:x']) expect(herdrPaneParts(pane(id)), id).toBeUndefined()
  })

  // The client speaks herdr's pipe on Windows (herdrClient.ts): the words go over it, and a tap is the command, as
  // everywhere.
  it('on Windows it types while herdr\'s marker is there, and a tap runs the same command', async () => {
    const { calls, adapter, prompt, socketStamp } = recorder({ platform: 'win32' })
    expect(adapter.canType!(pane('w1:p2'))).toBe(true)
    socketStamp.mockReturnValue(undefined)
    expect(adapter.canType!(pane('w1:p2'))).toBe(false)
    expect(await adapter.type!(pane('w1:p2'), 'next', 'claude')).toBe(true)
    expect(prompt.mock.calls).toEqual([['w1:p2', 'claude', 'next']])
    expect(adapter.paneOf(place({ HERDR_PANE_ID: 'w1:p2' }))).toEqual(pane('w1:p2'))
    expect(await adapter.focus(pane('w1:p2'))).toBe(true)
    expect(calls).toEqual([focusCall('w1:p2')])
  })

  describe('a pane with its app', () => {
    const outerPlace = (outer?: Place['outer']): Place => ({ ...place({ HERDR_PANE_ID: 'w1:p2' }), ...(outer ? { outer } : {}) })

    it('paneOf adds the outer app when it is one of the apps', () => {
      const { adapter } = recorder()
      expect(adapter.paneOf(outerPlace({ app: 'terminal-app', tty: '/dev/ttys004' }))).toEqual(pane('w1:p2:terminal-app'))
      expect(adapter.paneOf(outerPlace({ app: 'orca' }))).toEqual(pane('w1:p2:orca'))
      expect(adapter.paneOf(outerPlace({ app: 'nope' }))).toEqual(pane('w1:p2'))
      expect(adapter.paneOf(outerPlace())).toEqual(pane('w1:p2'))
    })

    it('every verb takes the bare pane id', async () => {
      const { calls, adapter, prompt } = recorder()
      expect(await adapter.focus(pane('w1:p2:terminal-app'))).toBe(true)
      expect(calls).toEqual([focusCall('w1:p2')])
      expect(await adapter.type!(pane('w1:p2:terminal-app'), 'next', 'claude')).toBe(true)
      expect(prompt.mock.calls).toEqual([['w1:p2', 'claude', 'next']])
      expect(adapter.paneKey(pane('w1:p2:terminal-app'))).toBe('herdr:w1:p2')
    })

    it('canShow: only a pane with an app, only while that app is in front', () => {
      let front: string | undefined = 'terminal-app'
      const { adapter } = recorder({ front: () => front })
      expect(adapter.canShow!(pane('w1:p2:terminal-app'))).toBe(true)
      expect(adapter.canShow!(pane('w1:p2'))).toBe(false)
      front = 'ghostty'
      expect(adapter.canShow!(pane('w1:p2:terminal-app'))).toBe(false)
      front = undefined
      expect(adapter.canShow!(pane('w1:p2:terminal-app'))).toBe(false)
    })

    it('show focuses the pane: ok when herdr agent focus exits 0, else failed', async () => {
      for (const [code, switched] of [[0, 'ok'], [1, 'failed'], [null, 'failed']] as const) {
        const { calls, adapter } = recorder({}, [code])
        expect(await adapter.show!(pane('w1:p2:terminal-app'), 'agent-1'), String(code)).toBe(switched)
        expect(calls).toEqual([focusCall('w1:p2')])
      }
      const { calls, adapter } = recorder({ onPath: () => null })
      expect(await adapter.show!(pane('w1:p2:terminal-app'), 'agent-1')).toBe('failed')
      expect(calls).toEqual([])
    })

    it('the bare id and the id with its app share one turn', async () => {
      const ran = held<{ code: number | null; stdout: string }>()
      const run = vi.fn((_file: string, _args: string[], _timeoutMs: number) => ran.answer)
      const { adapter, prompt } = recorder({ run })
      const tap = adapter.focus(pane('w1:p2'))
      const shown = adapter.show!(pane('w1:p2:terminal-app'), 'agent-1')
      const words = adapter.prompt('w1:p2', 'claude', 'one')
      // A second prompt meanwhile is busy, the first still waiting its turn.
      expect(await adapter.prompt('w1:p2', 'claude', 'two')).toEqual({ outcome: 'busy' })
      await turn()
      expect(prompt).not.toHaveBeenCalled()
      ran.give({ code: 0, stdout: '' })
      expect(await tap).toBe(true)
      expect(await shown).toBe('ok')
      expect(await words).toEqual({ outcome: 'sent' })
      expect(run.mock.calls).toEqual([[FAKE_PATH_HERDR, ['agent', 'focus', 'w1:p2'], 10_000]])
      expect(prompt.mock.calls).toEqual([['w1:p2', 'claude', 'one']])
    })
  })

  // A terminal, an editor or a multiplexer started in a herdr pane keeps HERDR_PANE_ID: words sent to that pane over
  // herdr's socket land at its prompt, another agent's or a shell's.
  describe('the agent\'s own pane', () => {
    const madeBy = (owner: string | null | undefined, pid = 100): Place => ({ ...place({ HERDR_PANE_ID: 'w1:p2' }), pid, ptyOwner: owner })
    const held = { adapter: 'herdr', id: 'held:w1:p2', held: true }
    /** The adapter, its lines kept. */
    const logged = (platform: NodeJS.Platform = 'darwin') => {
      const logs: string[] = []
      return { logs, ...recorder({ platform, log: (line) => { logs.push(line) } }) }
    }

    it('a herdr pane is the agent\'s own only when herdr made its terminal', () => {
      const { adapter } = logged()
      expect(adapter.paneOf(madeBy('herdr'))).toEqual(pane('w1:p2'))
      expect(adapter.paneOf({ ...madeBy('herdr'), outer: { app: 'terminal-app' } })).toEqual(pane('w1:p2:terminal-app'))
      for (const owner of [undefined, null, 'wezterm']) {
        expect(adapter.paneOf(madeBy(owner)), String(owner)).toEqual(held)
        // Held, it carries no app: no rest shows it.
        expect(adapter.paneOf({ ...madeBy(owner), outer: { app: 'terminal-app' } }), String(owner)).toEqual(held)
      }
    })

    // The devices read the maker on Windows too, from the PTY host's process table: a pane is held there as elsewhere.
    it('Windows: the agent\'s own only when herdr made it, as elsewhere', () => {
      const { logs, adapter } = logged('win32')
      expect(adapter.paneOf(madeBy('herdr'))).toEqual(pane('w1:p2'))
      for (const owner of [undefined, null, 'wezterm']) expect(adapter.paneOf(madeBy(owner)), String(owner)).toEqual(held)
      expect(logs).toEqual(['[device] herdr · held'])
    })

    it('a held pane takes a tap alone: herdr agent focus runs on its bare id, a rest and words do nothing', async () => {
      const { calls, adapter, prompt } = logged()
      const pane = adapter.paneOf(madeBy(null))!
      expect(await adapter.focus(pane)).toBe(true)
      expect(calls).toEqual([focusCall('w1:p2')])
      calls.length = 0
      expect(adapter.canShow!(pane)).toBe(false)
      expect(await adapter.show!(pane, 'agent-1')).toBe('failed')
      expect(await adapter.type!(pane, 'next', 'claude')).toBe(false)
      for (const id of ['held:', 'held:w1', 'held:--help', 'held:w1:p2:terminal-app']) {
        expect(await adapter.focus({ adapter: 'herdr', id }), id).toBe(false)
      }
      expect(calls).toEqual([])
      expect(prompt).not.toHaveBeenCalled()
      // The key herdr's row of that pane has: the herdr source asks the observed agents by it before its words.
      expect(adapter.paneKey(pane)).toBe('herdr:w1:p2')
    })

    it('held is said once a caller, after the read, naming nothing', () => {
      const { logs, adapter } = logged()
      // Not read yet: nothing is said.
      adapter.paneOf(madeBy(undefined))
      expect(logs).toEqual([])
      adapter.paneOf(madeBy(null))
      adapter.paneOf(madeBy('wezterm'))
      adapter.paneOf(madeBy('herdr'))
      expect(logs).toEqual(['[device] herdr · held'])
      adapter.paneOf(madeBy(null, 200))
      expect(logs).toEqual(['[device] herdr · held', '[device] herdr · held'])
    })

    // herdr before 0.9.0 ran a `--no-session` client's panes under the client itself: that client, a `herdr` on the
    // person's terminal, made the agent's terminal.
    it('--no-session\'s client as maker is own', () => {
      const rows = [
        { pid: 100, ppid: 90, tty: 'pts/1', executable: 'claude' },
        { pid: 90, ppid: 80, tty: 'pts/1', executable: '/bin/sh' },
        { pid: 80, ppid: 70, tty: 'pts/0', executable: '/usr/local/bin/herdr' },
        { pid: 70, ppid: 1, tty: 'pts/0', executable: 'bash' },
      ]
      const { adapter } = logged('linux')
      expect(adapter.paneOf(madeBy(ptyMaker(100, rows)?.host))).toEqual(pane('w1:p2'))
    })
  })

  describe('one operation per pane at a time', () => {
    it('a second prompt for that pane is busy, and the client was asked once; another pane\'s prompt runs', async () => {
      const { adapter, prompt } = recorder()
      const first = held<HerdrPrompt>()
      prompt.mockReturnValueOnce(first.answer)
      const words = adapter.prompt('w1:p2', 'claude', 'one')
      expect(await adapter.prompt('w1:p2', 'claude', 'two')).toEqual({ outcome: 'busy' })
      expect(await adapter.prompt('w1:p3', 'claude', 'three')).toEqual({ outcome: 'sent' })
      first.give({ outcome: 'sent' })
      expect(await words).toEqual({ outcome: 'sent' })
      expect(prompt.mock.calls).toEqual([['w1:p2', 'claude', 'one'], ['w1:p3', 'claude', 'three']])
    })

    it('a focus for that pane runs its command only once the prompt has answered', async () => {
      const { calls, adapter, prompt } = recorder()
      const first = held<HerdrPrompt>()
      prompt.mockReturnValueOnce(first.answer)
      const words = adapter.prompt('w1:p2', 'claude', 'one')
      const focused = adapter.focus(pane('w1:p2'))
      // Another pane's tap does not wait.
      expect(await adapter.focus(pane('w1:p3'))).toBe(true)
      await turn()
      expect(calls).toEqual([focusCall('w1:p3')])
      first.give({ outcome: 'sent' })
      expect(await words).toEqual({ outcome: 'sent' })
      expect(await focused).toBe(true)
      expect(calls).toEqual([focusCall('w1:p3'), focusCall('w1:p2')])
    })

    it('a second focus while one runs is one command, and both answer its result', async () => {
      const ran = held<{ code: number | null; stdout: string }>()
      const run = vi.fn((_file: string, _args: string[], _timeoutMs: number) => ran.answer)
      const { adapter } = recorder({ run })
      const tap = adapter.focus(pane('w1:p2'))
      const again = adapter.focus(pane('w1:p2'))
      ran.give({ code: 1, stdout: '' })
      expect(await tap).toBe(false)
      expect(await again).toBe(false)
      expect(run.mock.calls).toEqual([[FAKE_PATH_HERDR, ['agent', 'focus', 'w1:p2'], 10_000]])
    })

    it('a prompt asks the client only once a focus under way has ended', async () => {
      const ran = held<{ code: number | null; stdout: string }>()
      const { adapter, prompt } = recorder({ run: async () => ran.answer })
      const focused = adapter.focus(pane('w1:p2'))
      const words = adapter.prompt('w1:p2', 'claude', 'one')
      // A second prompt meanwhile is busy, the first still waiting its turn.
      expect(await adapter.prompt('w1:p2', 'claude', 'two')).toEqual({ outcome: 'busy' })
      await turn()
      expect(prompt).not.toHaveBeenCalled()
      ran.give({ code: 0, stdout: '' })
      expect(await focused).toBe(true)
      expect(await words).toEqual({ outcome: 'sent' })
      expect(prompt.mock.calls).toEqual([['w1:p2', 'claude', 'one']])
    })

    it('the pane is free again after sent, busy, failed, and a focus that failed', async () => {
      const { calls, adapter, prompt } = recorder({}, [1])
      for (const answer of [{ outcome: 'sent' }, { outcome: 'busy' }, { outcome: 'failed', fault: 'timeout' }] as HerdrPrompt[]) {
        prompt.mockResolvedValueOnce(answer)
        expect(await adapter.prompt('w1:p2', 'claude', 'one')).toEqual(answer)
      }
      expect(await adapter.focus(pane('w1:p2'))).toBe(false)
      expect(await adapter.prompt('w1:p2', 'claude', 'two')).toEqual({ outcome: 'sent' })
      expect(await adapter.focus(pane('w1:p2'))).toBe(true)
      expect(prompt).toHaveBeenCalledTimes(4)
      expect(calls).toEqual([focusCall('w1:p2'), focusCall('w1:p2')])
    })
  })

  // A startup dialog of an agent outside a pane, read from herdr's own screen of the pane (#5624, Task 5).
  describe.skipIf(process.platform === 'win32')('a pane\'s screen', () => {
    let server: FakeHerdr
    beforeEach(async () => { server = await fakeHerdr() })
    afterEach(async () => {
      vi.useRealTimers()
      await server.stop()
    })
    /** The adapter over the real client, on the fake herdr, which answers `pane.read` as herdr 0.9.5 was recorded to. */
    const onFake = () => recorder({
      client: createHerdrClient({
        socketPath: server.path, endpoint: server.path, home: dirname(server.path), uid: process.getuid!(), platform: process.platform,
        rows: async () => null,
      }),
    }).adapter
    const readOf = (n: number) => server.requests.filter(({ request }) => (request as { method?: string }).method === 'pane.read')[n]

    it('readScreen asks herdr for the pane\'s visible text', async () => {
      const recorded = JSON.parse(RECORDED_HERDR.paneRead.answer).result.read.text as string
      const text = await onFake().readScreen!(pane('w1:p1:terminal-app'), SCREEN_BOUNDS)
      const { id: _id, ...asked } = JSON.parse(RECORDED_HERDR.paneRead.request)
      expect(readOf(0).request).toEqual({ id: expect.any(String), ...asked })
      expect(asked).toEqual({ method: 'pane.read', params: { pane_id: 'w1:p1', source: 'visible' } })
      expect(text).toBe(cutScreen(recorded, SCREEN_BOUNDS))
      expect(screenFor('claude').inspect(text!).dialog).toBe('trust')
    })

    it('a refused request or a failed socket reads null', async () => {
      const adapter = onFake()
      // herdr's recorded answer for a pane id no pane has: pane_not_found.
      expect(await adapter.readScreen!(pane('w1:p9'), SCREEN_BOUNDS)).toBeNull()
      server.answer('pane.read', 'close')
      expect(await adapter.readScreen!(pane('w1:p1'), SCREEN_BOUNDS)).toBeNull()
      await server.stop()
      expect(await adapter.readScreen!(pane('w1:p1'), SCREEN_BOUNDS)).toBeNull()
    })

    it('an answer past 2 s reads null', async () => {
      vi.useFakeTimers()
      const { adapter, request } = recorder()
      request.mockImplementation(() => new Promise<HerdrAnswer>(() => {}))
      let read: string | null | undefined
      void adapter.readScreen!(pane('w1:p1'), SCREEN_BOUNDS).then((text) => { read = text })
      await vi.advanceTimersByTimeAsync(SCREEN_BOUNDS.timeoutMs - 1)
      expect(read).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1)
      expect(read).toBeNull()
      expect(request).toHaveBeenCalledOnce()
    })

    it('an answer whose text is no string reads null', async () => {
      const adapter = onFake()
      for (const result of [{ type: 'pane_read', read: { text: 7 } }, { type: 'pane_read', read: 'text' }, { type: 'pane_read' }]) {
        server.answer('pane.read', { line: { result } })
        expect(await adapter.readScreen!(pane('w1:p1'), SCREEN_BOUNDS), JSON.stringify(result)).toBeNull()
      }
    })

    it('a pane id out of form is never asked', async () => {
      const adapter = onFake()
      for (const id of ['w1:p1; rm -rf /', 'w1', 'w1:p1:not-an-app']) {
        expect(await adapter.readScreen!(pane(id), SCREEN_BOUNDS), id).toBeNull()
      }
      expect(readOf(0)).toBeUndefined()
    })
  })
})
