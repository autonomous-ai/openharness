import { afterEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error — the tool server's helpers are plain ESM, run by Node inside the browser's container.
import { answer, connectWithRetry, roleSnapshot, setWindow, typeWithin, windowWithin, withTimeout } from '../../../assets/browser/browser-tools-lib.mjs'

describe('roleSnapshot', () => {
  it('gives each interactive line a ref', () => {
    const aria = ['- main:', '  - heading "Mail" [level=1]', '  - button "Send"', '  - button "Send"', '  - textbox "To"', '  - text: hello'].join('\n')
    const { text, refs } = roleSnapshot(aria)
    expect(text).toBe([
      '- main:', '  - heading "Mail" [level=1]', '  - button "Send" [ref=e1]', '  - button "Send" [ref=e2]', '  - textbox "To" [ref=e3]',
      '  - text: hello',
    ].join('\n'))
    expect(refs).toEqual({
      e1: { role: 'button', name: 'Send', nth: 0 },
      e2: { role: 'button', name: 'Send', nth: 1 },
      e3: { role: 'textbox', name: 'To', nth: 0 },
    })
  })

  it('an unnamed ref counts every element of its role; escaped quotes in a name are read', () => {
    const { text, refs } = roleSnapshot(['- link', '- link "Say \\"hi\\""', '- link', '- checkbox [checked]'].join('\n'))
    expect(text).toBe(['- link [ref=e1]', '- link "Say \\"hi\\"" [ref=e2]', '- link [ref=e3]', '- checkbox [ref=e4] [checked]'].join('\n'))
    expect(refs).toEqual({
      e1: { role: 'link', nth: 0 },
      e2: { role: 'link', name: 'Say "hi"', nth: 0 },
      // getByRole('link') without a name also matches the named link before it.
      e3: { role: 'link', nth: 2 },
      e4: { role: 'checkbox', nth: 0 },
    })
  })
})

describe('connectWithRetry', () => {
  it('tries 3 times with timeouts 5000, 7000, 9000 and sleeps 250, 500', async () => {
    const timeouts: number[] = []
    const sleeps: number[] = []
    const connect = async (timeoutMs: number) => { timeouts.push(timeoutMs); throw new Error('refused') }
    await expect(connectWithRetry(connect, async (ms: number) => { sleeps.push(ms) })).rejects.toThrow('Browser is not reachable')
    expect(timeouts).toEqual([5000, 7000, 9000])
    expect(sleeps).toEqual([250, 500])
  })

  it('returns the first connection that works', async () => {
    let tries = 0
    const connect = async () => { tries += 1; if (tries < 2) throw new Error('refused'); return 'browser' }
    await expect(connectWithRetry(connect, async () => {})).resolves.toBe('browser')
    expect(tries).toBe(2)
  })

  it('concurrent connects share one attempt', async () => {
    let tries = 0
    const connect = async () => { tries += 1; return { id: tries } }
    const [a, b] = await Promise.all([connectWithRetry(connect, async () => {}), connectWithRetry(connect, async () => {})])
    expect(tries).toBe(1)
    expect(a).toBe(b)
    // Once it settles, the next call connects again (the server keeps the connection, not the helper).
    await connectWithRetry(connect, async () => {})
    expect(tries).toBe(2)
  })
})

describe('withTimeout', () => {
  it('rejects with "<what> timed out"', async () => {
    await expect(withTimeout(new Promise(() => {}), 5, 'browser_click')).rejects.toThrow('browser_click timed out')
  })

  it('passes the work\'s own answer and failure through', async () => {
    await expect(withTimeout(Promise.resolve(7), 1000, 'x')).resolves.toBe(7)
    await expect(withTimeout(Promise.reject(new Error('boom')), 1000, 'x')).rejects.toThrow('boom')
  })
})

describe('answer', () => {
  const handlers = () => ({
    call: async (params: unknown) => ({ called: params }),
    window: async (params: unknown) => ({ sized: params }),
    text: async (params: unknown) => ({ typed: params }),
  })

  it('routes text to text', async () => {
    await expect(answer({ id: 4, method: 'text', params: { text: 'chào' } }, handlers())).resolves.toEqual({ typed: { text: 'chào' } })
  })

  it('routes tools/call to call and window to window', async () => {
    const params = { name: 'browser_click', arguments: { ref: 'e1' }, _harness: { human: 'auto' } }
    await expect(answer({ id: 1, method: 'tools/call', params }, handlers())).resolves.toEqual({ called: params })
    await expect(answer({ id: 2, method: 'window', params: { width: 1280, height: 800 } }, handlers()))
      .resolves.toEqual({ sized: { width: 1280, height: 800 } })
  })

  it('initialize, tools/list and ping are unknown methods', async () => {
    for (const method of ['initialize', 'tools/list', 'ping', 'resources/list']) {
      await expect(answer({ id: 3, method, params: {} }, handlers()), method).resolves.toBeNull()
    }
  })
})

// A fake CDP `send` that behaves as Chrome on the image was measured to (#5308): on a window that is not `normal`,
// `setWindowBounds` with `windowState: 'normal'` only restores the window's old size (`restore`) and drops any size
// it carries; on a `normal` window a size is taken, kept inside the 1080x1920 screen. A state of `undefined` is a
// window whose `getWindowForTarget` bounds carry no `windowState`, which CDP means as `normal`.
function measuredChrome(windowState: string | undefined, restore = { width: 508, height: 590 }) {
  const sent: Array<[string, unknown]> = []
  let bounds = { left: 0, top: 0, width: 1080, height: 1920, windowState: windowState ?? 'normal' }
  const send = async (method: string, params?: { bounds?: { left?: number; top?: number; width?: number; height?: number; windowState?: string } }) => {
    sent.push([method, params])
    if (method === 'Browser.getWindowForTarget') {
      const { windowState: state, ...rest } = bounds
      return { windowId: 7, bounds: windowState === undefined ? rest : { ...rest, windowState: state } }
    }
    if (method === 'Browser.getWindowBounds') return { bounds }
    const asked = params?.bounds ?? {}
    if (bounds.windowState !== 'normal') {
      if (asked.windowState === 'normal') bounds = { ...bounds, ...restore, windowState: 'normal' }
      return {}
    }
    bounds = {
      left: asked.left ?? bounds.left,
      top: asked.top ?? bounds.top,
      width: Math.min(asked.width ?? bounds.width, 1080),
      height: Math.min(asked.height ?? bounds.height, 1920),
      windowState: asked.windowState ?? bounds.windowState,
    }
    return {}
  }
  return { send, sent }
}

describe('setWindow', () => {
  it('a maximized, minimized or full-screen window is restored alone first, then sized: the answer is the size asked for', async () => {
    for (const state of ['maximized', 'minimized', 'fullscreen']) {
      const chrome = measuredChrome(state)
      await expect(setWindow(chrome.send, { width: 900, height: 1000 })).resolves.toEqual({ width: 900, height: 1000 })
      expect(chrome.sent).toEqual([
        ['Browser.getWindowForTarget', undefined],
        ['Browser.setWindowBounds', { windowId: 7, bounds: { windowState: 'normal' } }],
        ['Browser.setWindowBounds', { windowId: 7, bounds: { left: 0, top: 0, width: 900, height: 1000, windowState: 'normal' } }],
        ['Browser.getWindowBounds', { windowId: 7 }],
      ])
    }
  })

  it('a normal window, or one whose state is missing, is sized in one call', async () => {
    for (const state of ['normal', undefined]) {
      const chrome = measuredChrome(state)
      await expect(setWindow(chrome.send, { width: 900, height: 1000 })).resolves.toEqual({ width: 900, height: 1000 })
      expect(chrome.sent.filter(([method]) => method === 'Browser.setWindowBounds')).toEqual([
        ['Browser.setWindowBounds', { windowId: 7, bounds: { left: 0, top: 0, width: 900, height: 1000, windowState: 'normal' } }],
      ])
    }
  })

  it('asks for the window, sets it at 0,0 with the size and windowState normal, and answers the bounds Chrome reports', async () => {
    const sent: Array<[string, unknown]> = []
    const send = async (method: string, params?: unknown) => {
      sent.push([method, params])
      if (method === 'Browser.getWindowForTarget') return { windowId: 7, bounds: { left: 40, top: 30, width: 1920, height: 1080, windowState: 'normal' } }
      if (method === 'Browser.getWindowBounds') return { bounds: { left: 0, top: 0, width: 1920, height: 1040, windowState: 'normal' } }
      return {}
    }
    // Chrome keeps the window inside the screen: the answer is its size, not the one asked for.
    await expect(setWindow(send, { width: 2400, height: 1400 })).resolves.toEqual({ width: 1920, height: 1040 })
    expect(sent).toEqual([
      ['Browser.getWindowForTarget', undefined],
      ['Browser.setWindowBounds', { windowId: 7, bounds: { left: 0, top: 0, width: 2400, height: 1400, windowState: 'normal' } }],
      ['Browser.getWindowBounds', { windowId: 7 }],
    ])
  })

  it('passes a CDP failure on', async () => {
    const send = async (method: string) => {
      if (method === 'Browser.setWindowBounds') throw new Error('Protocol error (Browser.setWindowBounds): Browser window not found')
      return { windowId: 7, bounds: {} }
    }
    await expect(setWindow(send, { width: 1280, height: 800 })).rejects.toThrow('Browser window not found')
  })
})

describe('windowWithin', () => {
  const size = { width: 900, height: 1000 }

  /**
   * A normal window's CDP session: what it was sent, whether it was detached, and an answer to the window held by
   * `gate`, whose ask `asking` says is out.
   */
  function session(gate: Promise<void> = Promise.resolve()) {
    const sent: string[] = []
    let detach!: () => void
    const detached = new Promise<void>((done) => { detach = done })
    let out!: () => void
    const asking = new Promise<void>((done) => { out = done })
    const send = async (method: string) => {
      sent.push(method)
      if (method === 'Browser.getWindowForTarget') {
        out()
        await gate
        return { windowId: 7, bounds: { windowState: 'normal' } }
      }
      if (method === 'Browser.getWindowBounds') return { bounds: { ...size, windowState: 'normal' } }
      return {}
    }
    return { sent, detached, asking, send, detach: async () => detach() }
  }

  it('sizes the window through the session it opens, and detaches it', async () => {
    const cdp = session()
    await expect(windowWithin(async () => cdp, size, 1_000)).resolves.toEqual(size)
    await cdp.detached
    expect(cdp.sent).toEqual(['Browser.getWindowForTarget', 'Browser.setWindowBounds', 'Browser.getWindowBounds'])
  })

  // The daemon has answered it as failed, and the panel may already have asked another size (#5308).
  it('a session that opens after its time sends Chrome nothing, and is detached', async () => {
    const cdp = session()
    let open!: (opened: typeof cdp) => void
    await expect(windowWithin(() => new Promise((done) => { open = done }), size, 5)).rejects.toThrow('window timed out')
    open(cdp)
    await cdp.detached
    expect(cdp.sent).toEqual([])
  })

  it('a CDP answer that comes after its time sets no size', async () => {
    let answer!: () => void
    const cdp = session(new Promise((done) => { answer = done }))
    await expect(windowWithin(async () => cdp, size, 5)).rejects.toThrow('window timed out')
    answer()
    await cdp.detached
    expect(cdp.sent).toEqual(['Browser.getWindowForTarget'])
  })

  // A stream that ends and opens again, or a panel built anew, asks while its old ask is still out (#5308).
  it('a window asked again meanwhile sends Chrome nothing more for the older size, and only the newer is set', async () => {
    let answer!: () => void
    const older = session(new Promise((done) => { answer = done }))
    const asked = windowWithin(async () => older, { width: 640, height: 600 }, 1_000)
    await older.asking
    const newer = session()
    await expect(windowWithin(async () => newer, size, 1_000)).resolves.toEqual(size)
    answer()
    await expect(asked).rejects.toThrow('window asked again')
    await older.detached
    expect(older.sent).toEqual(['Browser.getWindowForTarget'])
  })
})

/**
 * A tab as Chrome has it, for typeWithin: its document (visible or not, and whether the focus is in it or in one of its
 * frames), and its frames, the focused one a cross-site frame in its own process when the spec says so. Its page CDP
 * session's Input.insertText reaches the focused frame, as Chrome's InputHandler::InsertText sends it to the focused
 * widget of the main frame's page (content/browser/devtools/protocol/input_handler.cc).
 */
function tab(seen: { visible: boolean; focus: 'none' | 'main' | 'cross-site frame' }, gate: Promise<void> = Promise.resolve()) {
  const fields = { main: '', 'cross-site frame': '' }
  const sent: string[] = []
  let detached = false
  const document = { visibilityState: seen.visible ? 'visible' : 'hidden', hasFocus: () => seen.focus !== 'none' }
  return {
    fields, sent,
    get detached() { return detached },
    page: {
      // What runs in the page runs here against its document.
      evaluate: async (fn: () => unknown) => {
        await gate
        vi.stubGlobal('document', document)
        try { return fn() } finally { vi.unstubAllGlobals() }
      },
    },
    session: {
      send: async (method: string, params: { text: string }) => {
        sent.push(method)
        if (method === 'Input.insertText' && seen.focus !== 'none') fields[seen.focus] += params.text
        return {}
      },
      detach: async () => { detached = true },
    },
  }
}
type Tab = ReturnType<typeof tab>

function typing(tabs: Tab[], open: (page: Tab['page']) => Promise<Tab['session']> = async page => tabs.find(t => t.page === page)!.session) {
  return (text: string, ms = 1_000) => typeWithin(async () => tabs.map(t => t.page), open, text, ms)
}

describe('typeWithin', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('inserts the text on the tab the person sees, with the focus in it, through Input.insertText, and detaches', async () => {
    const behind = tab({ visible: false, focus: 'main' })
    const seen = tab({ visible: true, focus: 'main' })
    await expect(typing([behind, seen])('chào')).resolves.toBe('typed')
    expect(seen.fields.main).toBe('chào')
    expect(seen.sent).toEqual(['Input.insertText'])
    expect(seen.detached).toBe(true)
    expect(behind.sent).toEqual([])
  })

  it('reaches a field in a cross-site frame through the page\'s own session', async () => {
    const seen = tab({ visible: true, focus: 'cross-site frame' })
    await expect(typing([seen])('bạn')).resolves.toBe('typed')
    expect(seen.fields).toEqual({ main: '', 'cross-site frame': 'bạn' })
  })

  it('refuses and inserts nothing when no tab has the focus: the address bar, the find box or another window has it', async () => {
    const tabs = [tab({ visible: true, focus: 'none' }), tab({ visible: false, focus: 'none' })]
    await expect(typing(tabs)('chào')).resolves.toBe('refused')
    expect(tabs.flatMap(t => t.sent)).toEqual([])
    await expect(typeWithin(async () => [], async () => { throw new Error('no tab') }, 'chào', 1_000)).resolves.toBe('refused')
  })

  // Playwright turns on focus emulation in every tab it attaches to (crPage.js, Emulation.setFocusEmulationEnabled),
  // and Chrome then reports each one visible (EmulationHandler::SetFocusEmulationEnabled raises its capturer count) and
  // focused (FocusController::IsFocused). Two tabs that pass say nothing of which one the person sees.
  it('refuses and inserts nothing when more than one tab passes: two windows, or tabs under focus emulation', async () => {
    const tabs = [tab({ visible: true, focus: 'main' }), tab({ visible: true, focus: 'main' })]
    await expect(typing(tabs)('chào')).resolves.toBe('refused')
    expect(tabs.flatMap(t => t.sent)).toEqual([])
  })

  it('a tab whose check fails is not the one', async () => {
    const broken = tab({ visible: true, focus: 'main' })
    broken.page.evaluate = async () => { throw new Error('Execution context was destroyed') }
    const seen = tab({ visible: true, focus: 'main' })
    await expect(typing([broken, seen])('ạ')).resolves.toBe('typed')
    expect(seen.fields.main).toBe('ạ')
  })

  it('past its deadline it refuses, and inserts nothing after', async () => {
    let answer!: () => void
    const slow = tab({ visible: true, focus: 'main' }, new Promise((done) => { answer = done }))
    await expect(typing([slow])('ạ', 5)).resolves.toBe('refused')
    answer()
    await new Promise(done => setTimeout(done, 0))
    expect(slow.sent).toEqual([])

    // A session that opens after the deadline is detached unused.
    const late = tab({ visible: true, focus: 'main' })
    let open!: () => void
    const opening = new Promise<void>((done) => { open = done })
    await expect(typing([late], async () => { await opening; return late.session })('ạ', 5)).resolves.toBe('refused')
    open()
    await vi.waitFor(() => { expect(late.detached).toBe(true) })
    expect(late.sent).toEqual([])
  })

  // Sent, the insert may have happened before the failure came back: the keys must not type it again.
  it('a failed insert is unknown', async () => {
    const seen = tab({ visible: true, focus: 'main' })
    seen.session.send = async () => { throw new Error('Protocol error') }
    await expect(typing([seen])('ạ')).resolves.toBe('unknown')
    expect(seen.detached).toBe(true)
  })

  it('logs nothing of the text', async () => {
    const said = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error'), vi.spyOn(process.stderr, 'write')]
    const seen = tab({ visible: true, focus: 'main' })
    seen.session.send = async () => { throw new Error('Protocol error') }
    await typing([seen])('bí mật')
    await typing([tab({ visible: true, focus: 'none' })])('bí mật')
    await typing([tab({ visible: true, focus: 'main' }, new Promise(() => {}))])('bí mật', 5)
    for (const spy of said) expect(spy).not.toHaveBeenCalled()
  })
})
