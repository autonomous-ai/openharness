import { describe, expect, it } from 'vitest'
import type { Place } from './adapter.js'
import { createCtermAppAdapter, ctermConversation } from './ctermApp.js'
import type { AppLinkDeps } from './appLink.js'
import { detectApp, detectHost } from './hostDetect.js'

const SESSION = 'A1B2C3D4-E5F6-4A7B-8C9D-0E1F2A3B4C5D'
const OTHER = '5D4C3B2A-1F0E-4D9C-8B7A-6F5E4D3C2B1A'
const OPEN = '/usr/bin/open'
/** Values a hook or a forged hint could send that are no CTerm session: none may reach the link. */
const FORGED = ['', '--help', `${SESSION}0`, SESSION.slice(1), SESSION.replace('A1', 'Z1'), SESSION.replaceAll('-', ''),
  ` ${SESSION}`, `${SESSION}\n`, `${SESSION}\n${OTHER}`, `${SESSION}/${OTHER}`, `${SESSION}/../x`, `${SESSION}?run=ls`,
  `${SESSION}#x`, `${SESSION}%2Fx`, `{${SESSION}}`, `cterm://session/${SESSION}`, `${SESSION}; rm -rf /`, '$(id)']

interface Call { file: string; args: string[]; timeoutMs: number }

/** A recording runner that runs nothing: each call answers the next of [codes], then exit 0. CTerm is in front. */
function recorder(over: Partial<AppLinkDeps> = {}, codes: Array<number | null> = []) {
  const runs: Call[] = []
  const adapter = createCtermAppAdapter({
    run: async (file, args, timeoutMs) => {
      runs.push({ file, args, timeoutMs })
      return { code: codes.length ? codes.shift()! : 0, stdout: '' }
    },
    platform: 'darwin',
    onPath: () => null,
    inFront: () => true,
    ...over,
  })
  return { runs, adapter }
}

/** The place the observed source gives a hook's hints. */
const detected = (hints: Record<string, string>): Place => ({ host: detectHost(hints), app: detectApp(hints), hints })
const terminal = (more: Record<string, string> = {}) => ({ TERM_PROGRAM: 'CTerm', CTERM_SESSION: SESSION, ...more })
const pane = (id = SESSION) => ({ adapter: 'cterm', id })
const link = (session = SESSION, file = OPEN): Call =>
  ({ file, args: ['-b', 'net.doubletapsoftware.cterm', `cterm://session/${session}`], timeoutMs: 10_000 })

describe('the CTerm adapter (#6259)', () => {
  it("its id is cterm, a tap is its own, and its bundle is CTerm's", () => {
    const { adapter } = recorder()
    expect(adapter.id).toBe('cterm')
    expect(adapter.tap).toBe('instead')
    expect(adapter.bundle).toBe('net.doubletapsoftware.cterm')
  })

  it('shows a tab and nothing more: no words, no scroll', () => {
    const { adapter } = recorder()
    expect(Object.keys(adapter).filter((key) => /type|scroll|page|prompt|stop/i.test(key))).toEqual([])
  })

  it('takes the session from a CTerm terminal, as the hint has it', () => {
    const { adapter } = recorder()
    expect(adapter.paneOf(detected(terminal()))).toEqual(pane())
    expect(adapter.paneOf(detected(terminal({ __CFBundleIdentifier: 'net.doubletapsoftware.cterm' })))).toEqual(pane())
    expect(adapter.paneOf(detected(terminal({ CTERM_SESSION: SESSION.toLowerCase() })))).toEqual(pane(SESSION.toLowerCase()))
  })

  it('has no pane for a CTerm that sends no session, or one out of form', () => {
    const { adapter } = recorder()
    expect(adapter.paneOf(detected({ TERM_PROGRAM: 'CTerm' }))).toBeUndefined()
    for (const session of FORGED) {
      expect(adapter.paneOf(detected(terminal({ CTERM_SESSION: session }))), JSON.stringify(session)).toBeUndefined()
    }
  })

  // Every program started from a CTerm tab inherits CTERM_SESSION: there it names the tab the other app was started from.
  it('has no pane for a session another app or a multiplexer inherited', () => {
    const { adapter } = recorder()
    const inherited: Array<Record<string, string>> = [
      { CTERM_SESSION: SESSION },
      terminal({ TERM_PROGRAM: 'vscode' }),
      terminal({ TERM_PROGRAM: 'ghostty' }),
      terminal({ TERM_PROGRAM: 'tmux', TMUX_PANE: '%3' }),
      terminal({ TMUX_PANE: '%3' }),
      terminal({ KITTY_WINDOW_ID: '1' }),
      terminal({ __CFBundleIdentifier: 'com.mitchellh.ghostty' }),
    ]
    for (const hints of inherited) {
      expect(adapter.paneOf(detected(hints)), JSON.stringify(hints)).toBeUndefined()
      // Each hint is checked here again, whatever host the place names (adapter.ts rule 1).
      expect(adapter.paneOf({ host: 'cterm', app: 'cterm', hints }), JSON.stringify(hints)).toBeUndefined()
    }
    expect(adapter.paneOf({ host: 'ghostty', app: 'ghostty', hints: terminal() })).toBeUndefined()
  })

  // CTerm runs on macOS alone: its session elsewhere names no app of this computer.
  it('off macOS it has no pane, and nothing opens', async () => {
    for (const platform of ['linux', 'win32'] as const) {
      const { runs, adapter } = recorder({ platform })
      expect(adapter.paneOf(detected(terminal())), platform).toBeUndefined()
      expect(adapter.canShow(pane()), platform).toBe(false)
      expect(await adapter.focus(pane()), platform).toBe(false)
      expect(await adapter.show(pane(), 'agent-1'), platform).toBe('failed')
      expect(runs, platform).toEqual([])
    }
  })

  it("a tap is one open of CTerm's link, sent to CTerm alone", async () => {
    const { runs, adapter } = recorder()
    expect(await adapter.focus(pane())).toBe(true)
    expect(runs).toEqual([link()])
    // The end-to-end harness points HARNESS_OPEN_BIN at a fake that opens nothing.
    const fake = recorder({ bin: '/x/fake-open' })
    expect(await fake.adapter.focus(pane())).toBe(true)
    expect(fake.runs).toEqual([link(SESSION, '/x/fake-open')])
  })

  it('a rest shows the tab only while CTerm is in front', async () => {
    let front = true
    const { runs, adapter } = recorder({ inFront: () => front })
    expect(adapter.canShow(pane())).toBe(true)
    expect(await adapter.show(pane(), 'agent-1')).toBe('ok')
    expect(runs).toEqual([link()])
    front = false
    expect(adapter.canShow(pane())).toBe(false)
  })

  it('a link that fails runs nothing else: a tap answers false, a rest failed', async () => {
    const { runs, adapter } = recorder({}, [1, null, 1])
    expect(await adapter.focus(pane())).toBe(false)
    expect(await adapter.focus(pane())).toBe(false)
    expect(await adapter.show(pane(), 'agent-1')).toBe('failed')
    expect(runs).toEqual([link(), link(), link()])
  })

  it('a pane out of form opens nothing', async () => {
    const { runs, adapter } = recorder()
    for (const id of FORGED) {
      expect(await adapter.focus(pane(id)), JSON.stringify(id)).toBe(false)
      expect(await adapter.show(pane(id), 'agent-1'), JSON.stringify(id)).toBe('failed')
    }
    expect(runs).toEqual([])
  })

  it('a second rest of that agent while one runs is busy, and opens nothing more', async () => {
    const runs: Call[] = []
    let end!: () => void
    const { adapter } = recorder({ run: (file, args, timeoutMs) => {
      runs.push({ file, args, timeoutMs })
      return new Promise((resolve) => { end = () => resolve({ code: 0, stdout: '' }) })
    } })
    const first = adapter.show(pane(), 'agent-1')
    expect(await adapter.show(pane(), 'agent-1')).toBe('busy')
    end()
    expect(await first).toBe('ok')
    expect(runs).toEqual([link()])
  })

  // #6331: a sleeping agent has no terminal of its own to name, only its conversation.
  describe("a sleeping agent's conversation", () => {
    const conversation = (session: string): Call =>
      ({ file: OPEN, args: ['-b', 'net.doubletapsoftware.cterm', `cterm://conversation/${session}`], timeoutMs: 10_000 })

    it("a tap and a rest are one open each of CTerm's conversation link, sent to CTerm alone", async () => {
      const { runs, adapter } = recorder()
      expect(adapter.canFocus(ctermConversation(SESSION))).toBe(true)
      expect(await adapter.focus(ctermConversation(SESSION))).toBe(true)
      expect(await adapter.show(ctermConversation(OTHER), 'agent-1')).toBe('ok')
      expect(runs).toEqual([conversation(SESSION), conversation(OTHER)])
    })

    it('a session out of form opens nothing', async () => {
      const { runs, adapter } = recorder()
      for (const session of [...FORGED, `conversation/${SESSION}`, `../session/${SESSION}`]) {
        expect(await adapter.focus(ctermConversation(session)), JSON.stringify(session)).toBe(false)
        expect(await adapter.show(ctermConversation(session), 'agent-1'), JSON.stringify(session)).toBe('failed')
      }
      expect(runs).toEqual([])
    })

    it('off macOS nothing opens', async () => {
      for (const platform of ['linux', 'win32'] as const) {
        const { runs, adapter } = recorder({ platform })
        expect(await adapter.focus(ctermConversation(SESSION)), platform).toBe(false)
        expect(runs, platform).toEqual([])
      }
    })
  })
})
