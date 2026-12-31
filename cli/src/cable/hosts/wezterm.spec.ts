import { describe, expect, it, vi } from 'vitest'
import type { Place } from './adapter.js'
import { MAX_TEXT, type OrcaDeps } from './orca.js'
import inTerminals from './__fixtures__/museInTerminals.json' with { type: 'json' }
import { RECORDED_WEZTERM } from '../../testing/recordedWezterm.js'
import { FOCUS_READ_MS } from './focusPoll.js'
import { museBox } from './museBox.js'
import { cutScreen, type DialogFound, SCREEN_BOUNDS } from './screenRead.js'
import { screenFor } from '../../engines/screens.js'
import { createWeztermAdapter, createWeztermTabAdapter, FOCUS_CLIENTS_MAX, LISTED_PANES_MAX } from './wezterm.js'

const APP_WEZTERM = '/Applications/WezTerm.app/Contents/MacOS/wezterm'
const FAKE_PATH_WEZTERM = '/fake/bin/wezterm'

interface Call { file: string; args: string[]; timeoutMs: number }

/** A recording runner that runs nothing, so no spec moves the developer's own WezTerm: each call answers the next of
 *  [codes], then exit 0. */
function recorder(over: Partial<OrcaDeps> = {}, codes: Array<number | null> = []) {
  const calls: Call[] = []
  const deps: OrcaDeps = {
    run: async (file, args, timeoutMs) => {
      calls.push({ file, args, timeoutMs })
      return { code: codes.length ? codes.shift()! : 0, stdout: '' }
    },
    onPath: (name) => (name === 'wezterm' ? FAKE_PATH_WEZTERM : null),
    exists: () => false,
    platform: 'darwin',
    ...over,
  }
  return { calls, adapter: createWeztermAdapter(deps) }
}

/** A place, by default an agent on the pseudo-terminal of WezTerm's own pane. */
const place = (hints: Record<string, string>, host = 'wezterm', ptyOwner: string | null = 'wezterm'): Place =>
  ({ host, app: 'wezterm', hints, ...(ptyOwner === null ? {} : { ptyOwner }) })
const pane = (id: string) => ({ adapter: 'wezterm', id })
/** The pane of an agent WezTerm did not make the terminal of, as paneOf gives it. */
const heldPane = (id: string) => ({ ...pane(`held:${id}`), held: true })
// Every command says --no-auto-start: with no WezTerm running, `wezterm cli` would start a mux server that outlives it.
const activate = (file: string, id: string): Call =>
  ({ file, args: ['cli', '--no-auto-start', 'activate-pane', '--pane-id', id], timeoutMs: 10_000 })
const send = (id: string, text: string, file = FAKE_PATH_WEZTERM): Call =>
  ({ file, args: ['cli', '--no-auto-start', 'send-text', '--pane-id', id, '--no-paste', '--', text], timeoutMs: 10_000 })

describe('the WezTerm adapter', () => {
  it('its id is wezterm, it taps before its app, it types, and it has no show', () => {
    const { adapter } = recorder()
    expect(adapter.id).toBe('wezterm')
    expect(adapter.tap).toBe('before')
    expect(adapter.show).toBeUndefined()
    expect(adapter.canShow).toBeUndefined()
    expect(adapter.type).toBeTypeOf('function')
    expect(adapter.canType?.(pane('7'))).toBe(true)
    expect(adapter.canFocus(pane('7'))).toBe(true)
  })

  it('types the words, then Enter on its own', async () => {
    const { calls, adapter } = recorder()
    expect(await adapter.type!(pane('7'), 'hello there', 'claude')).toBe(true)
    expect(calls).toEqual([send('7', 'hello there'), send('7', '\r')])
  })

  // A card's words are for the session that rang: each thing sent of them is asked of right before it goes.
  it('a card\'s words go, and are submitted, only while its session is at its prompt; a plain voice\'s are asked nothing', async () => {
    const steps = async (left: number, session?: string) => {
      const { calls, adapter } = recorder()
      const atPrompt = vi.fn(() => left-- > 0)
      const typed = await adapter.type!(pane('7'), 'yes', 'claude', atPrompt, ...(session === undefined ? [] : [session]))
      return { typed, words: calls.filter(({ args }) => args.includes('yes')).length, enter: calls.filter(({ args }) => args.includes('\r')).length,
        asked: atPrompt.mock.calls.length }
    }
    expect(await steps(9, 'S1')).toEqual({ typed: true, words: 1, enter: 1, asked: 2 })
    expect(await steps(1, 'S1')).toEqual({ typed: false, words: 1, enter: 0, asked: 2 })
    expect(await steps(0, 'S1')).toEqual({ typed: false, words: 0, enter: 0, asked: 1 })
    expect(await steps(0)).toEqual({ typed: true, words: 1, enter: 1, asked: 0 })
    const { calls, adapter } = recorder()
    expect(await adapter.type!(pane('7'), 'yes', 'claude', undefined, 'S1')).toBe(false)
    expect(calls.filter(({ args }) => args.includes('yes'))).toEqual([])
    expect(adapter.pins).toBe(true)
  })

  // A multiplexer, a terminal or an editor started in a WezTerm pane keeps its variables: that pane shows whichever of
  // their panes is in front, or a shell that runs whatever is typed. Only the process that made the agent's
  // pseudo-terminal says whose it is (Place.ptyOwner): any but WezTerm's, or none read yet, only focuses.
  it('types only into a pane whose pseudo-terminal is the agent\'s', async () => {
    const { calls, adapter } = recorder()
    const held = [
      ...['tmux', 'zellij', 'kitty', null].map((owner) => place({ WEZTERM_PANE: '7' }, 'wezterm', owner)),
      ...['tmux', 'zellij', 'herdr', 'rex', 'kitty'].map((host) => place({ WEZTERM_PANE: '7' }, host, null)),
    ]
    for (const at of held) {
      const found = adapter.paneOf(at)!
      expect(found, `${at.host} ${at.ptyOwner}`).toEqual(heldPane('7'))
      expect(adapter.canType!(found)).toBe(false)
      expect(await adapter.type!(found, 'hello', 'claude')).toBe(false)
      expect(calls).toEqual([])
    }
    expect(await adapter.focus(pane('held:7'))).toBe(true)
    expect(calls).toEqual([activate(FAKE_PATH_WEZTERM, '7')])
  })

  // The observed source reads the field alone, never an id's form: a held pane is tapped after the agent's other panes,
  // and takes no words, rest or key.
  it('a held pane says so; an own one does not', () => {
    const { adapter } = recorder()
    expect(adapter.paneOf(place({ WEZTERM_PANE: '7' }))).toStrictEqual(pane('7'))
    for (const ptyOwner of [undefined, null, 'kitty']) {
      expect(adapter.paneOf({ ...place({ WEZTERM_PANE: '7' }), ptyOwner }), String(ptyOwner)).toStrictEqual(heldPane('7'))
    }
  })

  // `code .` run in WezTerm's pane 7: Codex in VS Code's terminal carries WEZTERM_PANE=7, and detectHost says WezTerm.
  it('a terminal started from the pane takes no words', async () => {
    const { calls, adapter } = recorder()
    const found = adapter.paneOf(place({ WEZTERM_PANE: '7', TERM_PROGRAM: 'vscode' }, 'wezterm', null))!
    expect(found).toEqual(heldPane('7'))
    expect(adapter.canType!(found)).toBe(false)
    expect(await adapter.type!(found, 'hello', 'claude')).toBe(false)
    expect(calls).toEqual([])
  })

  // WezTerm started from an Orca terminal keeps its handle: WezTerm's own pane is where the agent is.
  it('the agent\'s own pane takes words whatever other host\'s variables it inherited', () => {
    const { adapter } = recorder()
    const inherited = place({ WEZTERM_PANE: '7', ORCA_TERMINAL_HANDLE: 'term_0f8e2c1a-0000-4000-8000-000000000000', TMUX_PANE: '%1' }, 'tmux')
    expect(adapter.paneOf(inherited)).toEqual(pane('7'))
    expect(adapter.canType!(pane('7'))).toBe(true)
  })

  it('one send at a time for a pane', async () => {
    const calls: Call[] = []
    let release = () => {}
    const { adapter } = recorder({
      run: (file, args, timeoutMs) => {
        calls.push({ file, args, timeoutMs })
        return calls.length === 1 ? new Promise((resolve) => { release = () => resolve({ code: 0, stdout: '' }) }) : Promise.resolve({ code: 0, stdout: '' })
      },
    })
    const first = adapter.type!(pane('7'), 'first', 'claude')
    expect(await adapter.type!(pane('7'), 'second', 'claude')).toBe(false)
    expect(await adapter.type!(pane('8'), 'other', 'claude')).toBe(true)
    release()
    expect(await first).toBe(true)
    expect(await adapter.type!(pane('7'), 'third', 'claude')).toBe(true)
    expect(calls).toEqual([send('7', 'first'), send('8', 'other'), send('8', '\r'), send('7', '\r'), send('7', 'third'), send('7', '\r')])
  })

  it('a first command that fails sends no Enter', async () => {
    const { calls, adapter } = recorder({}, [1, null, 0, 1])
    expect(await adapter.type!(pane('7'), 'hello', 'claude')).toBe(false)
    expect(await adapter.type!(pane('7'), 'hello', 'claude')).toBe(false)
    expect(await adapter.type!(pane('7'), 'hello', 'claude')).toBe(false)
    expect(calls).toEqual([send('7', 'hello'), send('7', 'hello'), send('7', 'hello'), send('7', '\r')])
  })

  it('words starting with a dash, and with control characters', async () => {
    const { calls, adapter } = recorder()
    expect(await adapter.type!(pane('7'), '--help\nnow\u001b[2J', 'claude')).toBe(true)
    expect(calls).toEqual([send('7', '--help now [2J'), send('7', '\r')])
    expect(await adapter.type!(pane('7'), '', 'claude')).toBe(false)
    expect(await adapter.type!(pane('7'), 'x'.repeat(MAX_TEXT + 1), 'claude')).toBe(false)
    expect(await adapter.type!(pane('7; rm -rf /'), 'hello', 'claude')).toBe(false)
    expect(calls).toHaveLength(2)
  })

  it('no wezterm found: canType is false', async () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const { calls, adapter } = recorder({ platform, onPath: () => null })
      expect(adapter.canType!(pane('7')), platform).toBe(false)
      expect(await adapter.type!(pane('7'), 'hello', 'claude')).toBe(false)
      expect(calls).toEqual([])
    }
    const app = recorder({ onPath: () => null, exists: (path) => path === APP_WEZTERM })
    expect(app.adapter.canType!(pane('7'))).toBe(true)
    expect(await app.adapter.type!(pane('7'), 'hello', 'claude')).toBe(true)
    expect(app.calls).toEqual([send('7', 'hello', APP_WEZTERM), send('7', '\r', APP_WEZTERM)])
  })

  // canType runs at every look, each second for each WezTerm agent, and finding wezterm walks PATH.
  it('wezterm is looked for once; again only while none was found, or after a run that failed', async () => {
    const found: Array<string | null> = [null, FAKE_PATH_WEZTERM]
    let looks = 0
    const { adapter } = recorder({ onPath: () => { looks++; return found.length ? found.shift()! : FAKE_PATH_WEZTERM } }, [1])
    expect(adapter.canType!(pane('7'))).toBe(false)
    for (let look = 0; look < 3; look++) expect(adapter.canType!(pane('7'))).toBe(true)
    expect(looks).toBe(2)
    expect(await adapter.focus(pane('7'))).toBe(false)
    expect(adapter.canType!(pane('7'))).toBe(true)
    expect(looks).toBe(3)
    expect(await adapter.focus(pane('7'))).toBe(true)
    expect(adapter.canType!(pane('7'))).toBe(true)
    expect(looks).toBe(3)
  })

  it('paneOf takes a pane number, and refuses any other', () => {
    const { adapter } = recorder()
    expect(adapter.paneOf(place({ WEZTERM_PANE: '7' }))).toEqual(pane('7'))
    expect(adapter.paneOf(place({ TERM_PROGRAM: 'WezTerm', WEZTERM_PANE: '3' }))).toEqual(pane('3'))
    expect(adapter.paneOf(place({ TERM_PROGRAM: 'WezTerm' }))).toBeUndefined()
    for (const id of ['7; rm -rf /', '--help', '-1', '7 ', '1234567890', '']) {
      expect(adapter.paneOf(place({ WEZTERM_PANE: id })), id).toBeUndefined()
    }
  })

  it('focus activates the pane', async () => {
    const { calls, adapter } = recorder({}, [0, 1, null])
    expect(await adapter.focus(pane('7'))).toBe(true)
    expect(await adapter.focus(pane('7'))).toBe(false)
    expect(await adapter.focus(pane('7'))).toBe(false)
    expect(calls).toEqual([activate(FAKE_PATH_WEZTERM, '7'), activate(FAKE_PATH_WEZTERM, '7'), activate(FAKE_PATH_WEZTERM, '7')])
  })

  it('WezTerm\'s own binary is used on macOS when PATH has none', async () => {
    const looked: string[] = []
    const { calls, adapter } = recorder({ onPath: () => null, exists: (path) => { looked.push(path); return path === APP_WEZTERM } })
    expect(await adapter.focus(pane('7'))).toBe(true)
    expect(calls).toEqual([activate(APP_WEZTERM, '7')])
    expect(looked).toEqual([APP_WEZTERM])
  })

  it('on Linux with none on PATH nothing runs, and the app\'s binary is never looked for', async () => {
    const looked: string[] = []
    const { calls, adapter } = recorder({ platform: 'linux', onPath: () => null, exists: (path) => { looked.push(path); return true } })
    expect(await adapter.focus(pane('7'))).toBe(false)
    expect(calls).toEqual([])
    expect(looked).toEqual([])
  })

  it('a pane id not in its form runs nothing', async () => {
    const { calls, adapter } = recorder()
    for (const id of ['7; rm -rf /', '--help', '-1', '7 ', '1234567890', '']) {
      expect(await adapter.focus(pane(id)), id).toBe(false)
    }
    expect(calls).toEqual([])
  })
})

/** A runner that runs nothing and answers each call the next of [answers], then exit 1: WezTerm's tab adapter reads
 *  what `list` printed. */
function tabRecorder(answers: Array<{ code: number | null; stdout: string }>, over: Partial<OrcaDeps> = {}) {
  const calls: Call[] = []
  let front: string | undefined = 'wezterm'
  const deps: OrcaDeps = {
    run: async (file, args, timeoutMs) => {
      calls.push({ file, args, timeoutMs })
      return answers.shift() ?? { code: 1, stdout: '' }
    },
    onPath: (name) => (name === 'wezterm' ? FAKE_PATH_WEZTERM : null),
    exists: () => false,
    platform: 'linux',
    ...over,
  }
  const adapter = createWeztermTabAdapter({ ...deps, front: () => front })
  return { calls, adapter, toFront: (app: string | undefined) => { front = app } }
}

/** An agent in a multiplexer whose client is in a WezTerm pane, as the outer lookup placed it. */
const outerPlace = (outer?: Place['outer']): Place => ({ host: 'herdr', app: 'wezterm', hints: {}, ...(outer ? { outer } : {}) })
const tab = (tty: string) => ({ adapter: 'wezterm-tab', id: tty })
const list: Call = { file: FAKE_PATH_WEZTERM, args: ['cli', '--no-auto-start', 'list', '--format', 'json'], timeoutMs: 10_000 }
const listed = { code: 0, stdout: RECORDED_WEZTERM.list }
const done = { code: 0, stdout: '' }
const recordedEntries = JSON.parse(RECORDED_WEZTERM.list) as Array<Record<string, unknown>>

describe("WezTerm's tab of an outer place", () => {
  it("a place in WezTerm's window by its client's tty is a tab that comes after the app", () => {
    const { adapter } = tabRecorder([])
    expect(adapter.id).toBe('wezterm-tab')
    expect(adapter.tap).toBe('after')
    expect(adapter.paneOf(outerPlace({ app: 'wezterm', tty: '/dev/pts/0', pid: 41 }))).toStrictEqual(tab('/dev/pts/0'))
    expect(adapter.canFocus(tab('/dev/pts/0'))).toBe(true)
    const mac = tabRecorder([], { platform: 'darwin' }).adapter
    expect(mac.paneOf(outerPlace({ app: 'wezterm', tty: '/dev/ttys004' }))).toStrictEqual(tab('/dev/ttys004'))
    expect(mac.paneOf(outerPlace({ app: 'wezterm', tty: '/dev/pts/0' }))).toBeUndefined()
    const notTabs: Array<Place['outer']> = [undefined, { app: 'kitty', tty: '/dev/pts/0' }, { app: 'wezterm' }, { app: 'wezterm', pid: 41 },
      ...['/dev/ttys004', '/dev/pts/../x', '/dev/pts/0 ', 'pts/0', ''].map((tty) => ({ app: 'wezterm', tty }))]
    for (const outer of notTabs) expect(adapter.paneOf(outerPlace(outer)), JSON.stringify(outer)).toBeUndefined()
    // An agent in WezTerm's own pane is WezTerm's own adapter's.
    expect(adapter.paneOf({ host: 'wezterm', app: 'wezterm', hints: { WEZTERM_PANE: '7' }, tty: '/dev/pts/0' })).toBeUndefined()
    const windows = tabRecorder([], { platform: 'win32' }).adapter
    expect(windows.paneOf(outerPlace({ app: 'wezterm', tty: '/dev/pts/0' }))).toBeUndefined()
    expect(windows.canFocus(tab('/dev/pts/0'))).toBe(false)
    expect(adapter.canFocus(tab('/dev/pts/../x'))).toBe(false)
  })

  it('a rest shows it only while WezTerm is in front', () => {
    const { adapter, toFront, calls } = tabRecorder([])
    expect(adapter.canShow(tab('/dev/pts/0'))).toBe(true)
    expect(adapter.canShow(tab('/dev/ttys004'))).toBe(false)
    for (const app of ['kitty', 'terminal-app', undefined]) {
      toFront(app)
      expect(adapter.canShow(tab('/dev/pts/0')), String(app)).toBe(false)
    }
    toFront('wezterm')
    expect(adapter.canShow(tab('/dev/pts/0'))).toBe(true)
    expect(calls).toEqual([])
  })

  // Activating a pane in a tab not in front also makes that tab its window's active one (the recording's
  // tabBecameActive), so no activate-tab runs.
  it("show lists once and activates the pane holding the client's tty", async () => {
    const recorded: Call = { file: FAKE_PATH_WEZTERM, args: RECORDED_WEZTERM.activatePane.argv.slice(1), timeoutMs: 10_000 }
    const { calls, adapter } = tabRecorder([listed, done, listed, done, listed])
    expect(await adapter.show(tab('/dev/pts/0'), 'agent-1')).toBe('ok')
    expect(calls).toEqual([list, recorded])
    expect(await adapter.focus(tab('/dev/pts/2'))).toBe(true)
    expect(calls.slice(2)).toEqual([list, activate(FAKE_PATH_WEZTERM, '2')])
    // No pane holds the client's tty: nothing is activated.
    expect(await adapter.show(tab('/dev/pts/9'), 'agent-1')).toBe('failed')
    expect(calls.slice(4)).toEqual([list])
  })

  it('a list out of form activates nothing and fails', async () => {
    const target = recordedEntries[0]!
    const other = recordedEntries[1]!
    const entries = (...more: unknown[]) => JSON.stringify([target, ...more])
    const panes = (count: number) => JSON.stringify(Array.from({ length: count }, (_, n) => ({ ...target, pane_id: n, tty_name: `/dev/pts/${n}` })))
    const outOfForm = [
      '',
      'not json',
      '{}',
      JSON.stringify(target),
      entries(null),
      entries('pane'),
      entries({ ...other, pane_id: '1' }),
      entries({ ...other, pane_id: -1 }),
      entries({ ...other, pane_id: 1.5 }),
      entries({ ...other, pane_id: 1234567890 }),
      entries({ ...other, pane_id: undefined }),
      entries({ ...other, tty_name: undefined }),
      panes(LISTED_PANES_MAX + 1),
    ]
    expect(LISTED_PANES_MAX).toBe(256)
    for (const stdout of outOfForm) {
      const { calls, adapter } = tabRecorder([{ code: 0, stdout }, { code: 0, stdout }])
      expect(await adapter.show(tab('/dev/pts/0'), 'agent-1'), stdout.slice(0, 80)).toBe('failed')
      expect(await adapter.focus(tab('/dev/pts/0')), stdout.slice(0, 80)).toBe(false)
      expect(calls).toEqual([list, list])
    }
    // At the bound, the list is read.
    const { calls, adapter } = tabRecorder([{ code: 0, stdout: panes(LISTED_PANES_MAX) }, done])
    expect(await adapter.show(tab('/dev/pts/255'), 'agent-1')).toBe('ok')
    expect(calls).toEqual([list, activate(FAKE_PATH_WEZTERM, '255')])
  })

  // WezTerm's tty_name is an Option: a pane on an SSH or serial domain has none, and is no pane a client could be on.
  it("a pane with no tty (an SSH domain's tty_name: null) is passed over: the client's pane is still activated", async () => {
    const stdout = JSON.stringify([{ ...recordedEntries[1]!, tty_name: null }, recordedEntries[0]!])
    const { calls, adapter } = tabRecorder([{ code: 0, stdout }, done])
    expect(await adapter.show(tab('/dev/pts/0'), 'agent-1')).toBe('ok')
    expect(calls).toEqual([list, activate(FAKE_PATH_WEZTERM, '0')])
  })

  it('a list that failed: failed, and wezterm is looked for again', async () => {
    let looks = 0
    const failed = { code: 1, stdout: '' }
    const { calls, adapter } = tabRecorder([failed, { code: null, stdout: '' }, listed, done, listed, failed, listed],
      { onPath: () => { looks++; return FAKE_PATH_WEZTERM } })
    expect(await adapter.show(tab('/dev/pts/0'), 'agent-1')).toBe('failed')
    expect(looks).toBe(1)
    expect(await adapter.focus(tab('/dev/pts/0'))).toBe(false)
    expect(looks).toBe(2)
    expect(await adapter.show(tab('/dev/pts/0'), 'agent-1')).toBe('ok')
    expect(looks).toBe(3)
    // An activate that failed is looked for again too.
    expect(await adapter.show(tab('/dev/pts/0'), 'agent-1')).toBe('failed')
    expect(looks).toBe(3)
    expect(await adapter.show(tab('/dev/pts/9'), 'agent-1')).toBe('failed')
    expect(looks).toBe(4)
    expect(calls).toEqual([list, list, list, activate(FAKE_PATH_WEZTERM, '0'), list, activate(FAKE_PATH_WEZTERM, '0'), list])
    // None found: nothing runs.
    const none = tabRecorder([], { onPath: () => null })
    expect(await none.adapter.show(tab('/dev/pts/0'), 'agent-1')).toBe('failed')
    expect(none.calls).toEqual([])
  })
})

/** A runner that runs nothing and answers each call the next of [answers], then exit 1: the focused pane is read from
 *  what `list-clients` printed, a dialog's pane from what `list` printed and its screen from what `get-text` did. */
function focusRecorder(answers: Array<{ code: number | null; stdout: string }>, over: Partial<OrcaDeps> = {}) {
  const calls: Call[] = []
  const deps: OrcaDeps = {
    run: async (file, args, timeoutMs) => {
      calls.push({ file, args, timeoutMs })
      return answers.shift() ?? { code: 1, stdout: '' }
    },
    onPath: (name) => (name === 'wezterm' ? FAKE_PATH_WEZTERM : null),
    exists: () => false,
    platform: 'linux',
    ...over,
  }
  return { calls, adapter: createWeztermAdapter(deps) }
}

const clients = RECORDED_WEZTERM.listClients
const listClients: Call = { file: FAKE_PATH_WEZTERM, args: clients.argv.slice(1), timeoutMs: FOCUS_READ_MS }
const recordedClient = (JSON.parse(clients.gui.stdout) as Array<Record<string, unknown>>)[0]!
const answer = (...entries: unknown[]) => ({ code: 0, stdout: JSON.stringify(entries) })

describe("WezTerm's focused pane (docs/plans/2026-11-23-dial-wezterm-kitty-focus-follow-design.md)", () => {
  it('one list-clients, with the binary the verbs use, within FOCUS_READ_MS', async () => {
    const { calls, adapter } = focusRecorder([
      { code: clients.gui.exitCode, stdout: clients.gui.stdout },
      { code: 0, stdout: clients.afterKey.stdout },
      { code: 0, stdout: clients.afterActivate.stdout },
    ])
    expect(await adapter.focusedPane()).toBe('0')
    expect(calls).toEqual([{ file: FAKE_PATH_WEZTERM, args: ['cli', '--no-auto-start', 'list-clients', '--format', 'json'], timeoutMs: 2_000 }])
    expect(await adapter.focusedPane()).toBe('2')
    expect(await adapter.focusedPane()).toBe('0')
    expect(calls).toEqual([listClients, listClients, listClients])
  })

  // Only the GUI's one client was recorded: of several, the one the person typed or clicked in last is the one in front.
  it('of several clients, the one idle least; of equals, the first', async () => {
    const idle = (id: number, secs: number, nanos: number) => ({ ...recordedClient, focused_pane_id: id, idle_time: { secs, nanos } })
    const { adapter } = focusRecorder([
      answer(idle(4, 8, 0), idle(5, 2, 5)),
      answer(idle(4, 2, 5), idle(5, 2, 9)),
      answer(idle(4, 1, 900), idle(5, 2, 5)),
      answer(idle(4, 2, 5), idle(5, 2, 5)),
    ])
    expect(await adapter.focusedPane()).toBe('5')
    expect(await adapter.focusedPane()).toBe('4')
    expect(await adapter.focusedPane()).toBe('4')
    expect(await adapter.focusedPane()).toBe('4')
  })

  it('no client listed is null', async () => {
    const { adapter } = focusRecorder([answer()])
    expect(await adapter.focusedPane()).toBeNull()
  })

  const withPane = (focused_pane_id: unknown) => answer({ ...recordedClient, focused_pane_id })
  const withIdle = (idle_time: unknown) => answer({ ...recordedClient, idle_time })
  // Unrecorded: WezTerm's ClientInfo.focused_pane_id is an Option, null for a client with no pane yet (`wezterm connect`).
  it('a client with no focused pane is passed over; with none other, null', async () => {
    const idleLeast = { ...recordedClient, focused_pane_id: null, idle_time: { secs: 0, nanos: 0 } }
    const { adapter } = focusRecorder([answer(idleLeast, recordedClient), withPane(null)])
    expect(await adapter.focusedPane()).toBe('0')
    expect(await adapter.focusedPane()).toBeNull()
  })
  it.each<[string, { code: number | null; stdout: string }]>([
    ['no GUI (exit 1)', { code: clients.noGui.exitCode, stdout: clients.noGui.stdout }],
    ['a timeout (exit null)', { code: null, stdout: '' }],
    ['not JSON', { code: 0, stdout: 'not json' }],
    ['not an array', { code: 0, stdout: '{}' }],
    [`${FOCUS_CLIENTS_MAX + 1} clients`, answer(...Array.from({ length: FOCUS_CLIENTS_MAX + 1 }, () => recordedClient))],
    ['an entry null', answer(recordedClient, null)],
    ["focused_pane_id '1'", withPane('1')],
    ['focused_pane_id -1', withPane(-1)],
    ['focused_pane_id 1.5', withPane(1.5)],
    ['focused_pane_id 1e10', withPane(1e10)],
    ['focused_pane_id missing', withPane(undefined)],
    ['idle_time missing', withIdle(undefined)],
    ["idle_time secs '2'", withIdle({ secs: '2', nanos: 0 })],
    ['idle_time with no nanos', withIdle({ secs: 2 })],
  ])('out of form is undefined: %s', async (_, out) => {
    const { calls, adapter } = focusRecorder([out])
    expect(await adapter.focusedPane()).toBeUndefined()
    expect(calls).toEqual([listClients])
  })

  it(`${FOCUS_CLIENTS_MAX} clients are read`, async () => {
    expect(FOCUS_CLIENTS_MAX).toBe(16)
    const { adapter } = focusRecorder([answer(...Array.from({ length: FOCUS_CLIENTS_MAX }, () => recordedClient))])
    expect(await adapter.focusedPane()).toBe('0')
  })

  it('reads only focused_pane_id and idle_time', async () => {
    const { username: _u, hostname: _h, pid: _p, workspace: _w, ...bare } = recordedClient
    const { adapter } = focusRecorder([answer(bare), answer({ ...bare, username: 7, hostname: null, pid: 'x', workspace: [] })])
    expect(await adapter.focusedPane()).toBe('0')
    expect(await adapter.focusedPane()).toBe('0')
  })

  it('a failed call looks for the binary again at the next read, as the verbs do', async () => {
    let looks = 0
    const { calls, adapter } = focusRecorder([{ code: 1, stdout: '' }, { code: 0, stdout: clients.gui.stdout }],
      { onPath: () => { looks++; return FAKE_PATH_WEZTERM } })
    expect(await adapter.focusedPane()).toBeUndefined()
    expect(await adapter.focusedPane()).toBe('0')
    expect(looks).toBe(2)
    expect(calls).toEqual([listClients, listClients])
  })

  it('no wezterm found runs nothing and is undefined', async () => {
    const { calls, adapter } = focusRecorder([], { onPath: () => null })
    expect(await adapter.focusedPane()).toBeUndefined()
    expect(calls).toEqual([])
  })
})

/** An engine process the dialog look found on a terminal WezTerm made (#5624). */
const found = (pid: number, tty: string): DialogFound => ({ pid, tty, window: pid - 1, makers: [pid - 2] })
const getText = RECORDED_WEZTERM.getText
const missingText = RECORDED_WEZTERM.getTextMissing

describe("a startup dialog in WezTerm's pane outside Harness (#5624)", () => {
  it('dialogPanes reads the list once and names the pane on each tty', async () => {
    const { calls, adapter } = focusRecorder([listed])
    const panes = await adapter.dialogPanes([found(10, 'pts/0'), found(20, 'pts/2'), found(30, 'pts/9')])
    expect(panes).toEqual(new Map<number, unknown>([[10, pane('0')], [20, pane('2')], [30, 'no pane']]))
    expect(calls).toEqual([list])
    // macOS names the tty as `ps` does too, `ttys004` for `/dev/ttys004`.
    const mac = focusRecorder([{ code: 0, stdout: JSON.stringify([{ ...recordedEntries[0]!, pane_id: 4, tty_name: '/dev/ttys004' }]) }],
      { platform: 'darwin' })
    expect(await mac.adapter.dialogPanes([found(10, 'ttys004')])).toEqual(new Map([[10, pane('4')]]))
    // Nothing found: nothing listed.
    const none = focusRecorder([])
    expect(await none.adapter.dialogPanes([])).toEqual(new Map())
    expect(none.calls).toEqual([])
  })

  it('no wezterm, a list that failed or one out of form: each process found is not read', async () => {
    const two = [found(10, 'pts/0'), found(20, 'pts/2')]
    const notRead = new Map([[10, 'not read'], [20, 'not read']])
    for (const answer of [{ code: 1, stdout: '' }, { code: null, stdout: '' }, { code: 0, stdout: 'not json' },
      { code: 0, stdout: JSON.stringify([{ ...recordedEntries[0]!, pane_id: '0' }]) }]) {
      const { calls, adapter } = focusRecorder([answer])
      expect(await adapter.dialogPanes(two), JSON.stringify(answer)).toEqual(notRead)
      expect(calls).toEqual([list])
    }
    const none = focusRecorder([], { onPath: () => null })
    expect(await none.adapter.dialogPanes(two)).toEqual(notRead)
    expect(none.calls).toEqual([])
  })

  it('readScreen gets the visible screen with its escapes', async () => {
    const { calls, adapter } = focusRecorder([{ code: getText.exitCode, stdout: getText.stdout }])
    const text = await adapter.readScreen!(pane(String(getText.argv[5])), SCREEN_BOUNDS)
    expect(calls).toEqual([{ file: FAKE_PATH_WEZTERM, args: getText.argv.slice(1), timeoutMs: 2_000 }])
    expect(getText.argv.slice(1)).toEqual(['cli', '--no-auto-start', 'get-text', '--pane-id', getText.argv[5], '--escapes'])
    // WezTerm ends each row in \r\n and writes each colour reset after an `ESC ( B` (the recording): read as printed, the
    // charset escape stays in front of the question's words and Claude Code's reader finds no dialog. The screen comes in
    // the form a tmux capture has, rows ending in \n and SGR alone.
    expect(screenFor('claude').inspect(getText.stdout).dialog).toBeNull()
    expect(text).toBe(cutScreen(getText.stdout.replaceAll('\u001b(B', '').replaceAll('\r\n', '\n'), SCREEN_BOUNDS))
    expect(screenFor('claude').inspect(text!).dialog).toBe('trust')
  })

  it('a pane no pane has, a failed run or one past its time reads null', async () => {
    const { calls, adapter } = focusRecorder([{ code: missingText.exitCode, stdout: missingText.stdout }, { code: null, stdout: '' }])
    expect(missingText.exitCode).not.toBe(0)
    expect(await adapter.readScreen!(pane('99'), SCREEN_BOUNDS)).toBeNull()
    expect(await adapter.readScreen!(pane('1'), SCREEN_BOUNDS)).toBeNull()
    expect(calls.map(({ args }) => args)).toEqual([missingText.argv.slice(1), ['cli', '--no-auto-start', 'get-text', '--pane-id', '1', '--escapes']])
    // A pane out of form, a held one among them, is never asked; with no wezterm nothing runs.
    for (const id of ['held:1', '1; rm -rf /', '--help', '']) expect(await adapter.readScreen!(pane(id), SCREEN_BOUNDS), id).toBeNull()
    expect(calls).toHaveLength(2)
    const none = focusRecorder([], { onPath: () => null })
    expect(await none.adapter.readScreen!(pane('1'), SCREEN_BOUNDS)).toBeNull()
    expect(none.calls).toEqual([])
  })
})

/** Muse Code 1.5.5 in WezTerm 20240203 (Ubuntu 24.04, 110x36), as `get-text` and `list` gave it. */
describe("Muse's box in a WezTerm pane (museTerminal.ts)", () => {
  const said = ({ text, list }: { text: string; list: unknown }) => [{ code: 0, stdout: text }, { code: 0, stdout: JSON.stringify(list) }]
  const recorded = inTerminals.wezterm

  it('reads the screen, its size and its cursor, and the box off it', async () => {
    const { calls, adapter } = focusRecorder(said(recorded.pasted))
    const shown = (await adapter.boxScreen(pane('0')))!
    expect(calls).toEqual([['get-text', '--pane-id', '0'], ['list', '--format', 'json']]
      .map((args) => ({ file: FAKE_PATH_WEZTERM, args: ['cli', '--no-auto-start', ...args], timeoutMs: 2_000 })))
    expect([shown.columns, shown.rows.length, shown.cursor]).toEqual([110, 36, { row: 13, column: 40, shown: true }])
    expect(museBox(shown)).toEqual({ text: 'ghi chú tiếp, path C:\\new\\table, yes 1' })
    expect(museBox((await focusRecorder(said(recorded.permission)).adapter.boxScreen(pane('0')))!)).toEqual({ refused: 'unread' })
  })

  // A row that fills the width is taken for one wrapped onto the next: 38 rows for a window of 36.
  it('takes the last rows alone where get-text starts above the screen', async () => {
    expect(recorded.scrolled.text.split('\n')).toHaveLength(39)
    const shown = (await focusRecorder(said(recorded.scrolled)).adapter.boxScreen(pane('0')))!
    expect(shown.rows).toHaveLength(36)
    expect(museBox(shown)).toEqual({ text: '' })
  })

  it('is not read where a command fails, the pane is not listed, or anything is out of form', async () => {
    const [text, list] = said(recorded.pasted)
    const [entry] = recorded.pasted.list
    const other = (entries: unknown) => [text, { code: 0, stdout: JSON.stringify(entries) }]
    for (const answers of [[{ code: 1, stdout: '' }, list], [text, { code: 1, stdout: '' }], [text, { code: 0, stdout: 'x' }], other({}),
      other([null]), other([{ ...entry, pane_id: 7 }]), other([{ ...entry, size: undefined }]), other([{ ...entry, cursor_y: 'x' }]),
      other(Array.from({ length: LISTED_PANES_MAX + 1 }, () => entry)), [{ code: 0, stdout: 'one row' }, list]]) {
      expect(await focusRecorder(answers).adapter.boxScreen(pane('0'))).toBeNull()
    }
    for (const [{ calls, adapter }, at] of [[focusRecorder([], { onPath: () => null }), pane('0')], [focusRecorder([]), pane('held:0')]] as const) {
      expect([await adapter.boxScreen(at), await adapter.paste(at, 'x', () => true), await adapter.enter(at, () => true)]).toEqual([null, false, false])
      expect(calls).toEqual([])
    }
  })

  it('pastes the words as one paste of our own marks, whatever mode the pane is in, and Enter alone', async () => {
    const { calls, adapter } = focusRecorder([{ code: 0, stdout: '' }, { code: 0, stdout: '' }])
    expect(await adapter.paste(pane('0'), 'y, C:\\new\nline', () => true)).toBe(true)
    expect(await adapter.enter(pane('0'), () => true)).toBe(true)
    expect(calls.map(({ args }) => args.slice(2))).toEqual([
      ['send-text', '--pane-id', '0', '--no-paste', '--', '\u001b[200~y, C:\\new line\u001b[201~'],
      ['send-text', '--pane-id', '0', '--no-paste', '--', '\r'],
    ])
    // What a slow start sends late may answer what opened meanwhile.
    expect(calls.map(({ timeoutMs }) => timeoutMs)).toEqual([10_000, 100])
    expect([await adapter.paste(pane('0'), 'x', () => false), await adapter.enter(pane('0'), () => false)]).toEqual([false, false])
    expect(calls).toHaveLength(2)
  })
})
