import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
// @ts-expect-error — the tool server's helpers are plain ESM, run by Node inside the browser's container.
import { answer, connectWithRetry, keptSessions, texts, roleSnapshot, setWindow, typeWithin, windowWithin, withTimeout } from '../../../assets/browser/browser-tools-lib.mjs'
import type { TextAt } from './rfbShaper.js'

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
    text: async (params: unknown, id: unknown) => ({ typed: params, id }),
    cancel: (params: unknown) => ({ cancelled: params }),
  })

  it('routes text to text with its line\'s id', async () => {
    await expect(answer({ id: 4, method: 'text', params: { text: 'chào' } }, handlers())).resolves.toEqual({ typed: { text: 'chào' }, id: 4 })
  })

  // A text read just before its cancel is still looking at Chrome when the cancel's line arrives: it must count at once.
  it('routes cancel to cancel before it awaits anything', async () => {
    const heard: unknown[] = []
    const answered = answer({ id: 5, method: 'cancel', params: { id: 4 } }, { ...handlers(), cancel: (params: unknown) => { heard.push(params); return true } })
    expect(heard).toEqual([{ id: 4 }])
    await expect(answered).resolves.toBe(true)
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
    const made = { sent, detached: false, asking, send, detach: async () => { made.detached = true } }
    return made
  }
  const settled = () => new Promise(done => setImmediate(done))

  // The session is the tab's kept one (keptSessions): detached, it would make Chrome drop letters typed after.
  it('sizes the window through the session it opens, and detaches it not', async () => {
    const cdp = session()
    await expect(windowWithin(async () => cdp, size, 1_000)).resolves.toEqual(size)
    await settled()
    expect(cdp.detached).toBe(false)
    expect(cdp.sent).toEqual(['Browser.getWindowForTarget', 'Browser.setWindowBounds', 'Browser.getWindowBounds'])
  })

  // The daemon has answered it as failed, and the panel may already have asked another size (#5308).
  it('a session that opens after its time sends Chrome nothing, and is not detached', async () => {
    const cdp = session()
    let open!: (opened: typeof cdp) => void
    await expect(windowWithin(() => new Promise((done) => { open = done }), size, 5)).rejects.toThrow('window timed out')
    open(cdp)
    await settled()
    expect(cdp.detached).toBe(false)
    expect(cdp.sent).toEqual([])
  })

  it('a CDP answer that comes after its time sets no size', async () => {
    let answer!: () => void
    const cdp = session(new Promise((done) => { answer = done }))
    await expect(windowWithin(async () => cdp, size, 5)).rejects.toThrow('window timed out')
    answer()
    await settled()
    expect(cdp.detached).toBe(false)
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
    expect(older.detached).toBe(false)
    expect(older.sent).toEqual(['Browser.getWindowForTarget'])
  })
})

/** What a document's focus can be on, as the isolated world reads it. */
const FOCUS = {
  input: { localName: 'input', type: 'text' },
  textarea: { localName: 'textarea' },
  editable: { localName: 'div', isContentEditable: true },
  shadowInput: { localName: 'x-search', shadowRoot: { activeElement: { localName: 'input', type: 'search' } } },
  checkbox: { localName: 'input', type: 'checkbox' },
  frame: { localName: 'iframe' },
  none: { localName: 'body' },
}

/**
 * Chrome as typeWithin sees it. Its window is at 0,0, 1000 x 800, with 80 pixels of toolbars above the page. Its target
 * list names the tab the person last brought in front first. Each tab has two worlds: the page's own, where it has
 * faked its size and hasFocus, and the isolated world its session creates, which sees Chrome's (`view`).
 */
function chrome(ids: string[], front = ids[0]!) {
  /** Each tab's window, by target id: one window unless the spec moves a tab. */
  const windows: Record<string, number> = Object.fromEntries(ids.map(id => [id, 1]))
  /** The window and the page as the isolated world reads them. */
  const view: Record<string, number | undefined> = { outerWidth: 1000, outerHeight: 800, innerWidth: 1000, innerHeight: 720, devicePixelRatio: 1 }
  const tabs = ids.map((id) => {
    const tab = {
      id,
      focus: FOCUS.input as Record<string, unknown>,
      text: '',
      sent: [] as string[],
      detached: false,
      /** Holds every answer of its session until it settles. */
      gate: Promise.resolve() as Promise<unknown>,
      /** Playwright's page: it says 'close' once, when the tab closes. */
      page: Object.assign(new EventEmitter(), { id, isClosed: () => false }),
      session: {
        send: async (method: string, params: Record<string, unknown> = {}) => {
          tab.sent.push(method)
          await tab.gate
          if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: id, type: 'page' } }
          if (method === 'Browser.getWindowForTarget') {
            const target = (params.targetId as string | undefined) ?? id
            if (!(target in windows)) throw new Error('No web contents in the target')
            // As in Chrome, the window's bounds are as tall as outerHeight says.
            return { windowId: windows[target], bounds: { left: 0, top: 0, width: 1000, height: view.outerHeight, windowState: 'normal' } }
          }
          if (method === 'Browser.getWindowBounds') return { bounds: { width: 1000, height: view.outerHeight, windowState: 'normal' } }
          if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: `frame-${id}` } } }
          if (method === 'Page.createIsolatedWorld') return params.frameId === `frame-${id}` ? { executionContextId: 7 } : {}
          if (method === 'Runtime.evaluate') {
            const isolated = params.contextId === 7
            for (const [name, value] of Object.entries(view)) vi.stubGlobal(name, value)
            // The page says it fills its window.
            if (!isolated) {
              vi.stubGlobal('innerWidth', 1000)
              vi.stubGlobal('innerHeight', 800)
              vi.stubGlobal('devicePixelRatio', 1)
            }
            vi.stubGlobal('document', { activeElement: isolated ? tab.focus : FOCUS.input, hasFocus: () => true, visibilityState: 'visible' })
            try {
              return { result: { value: (0, eval)(params.expression as string) as unknown } }
            } finally {
              vi.unstubAllGlobals()
            }
          }
          if (method === 'Input.insertText') tab.text += params.text as string
          return {}
        },
        detach: async () => { tab.detached = true },
      },
    }
    return tab
  })
  const list = [{ id: 'worker', type: 'service_worker' }, ...[front, ...ids.filter(id => id !== front)].map(id => ({ id, type: 'page' }))]
  const chromeOf = {
    tabs,
    windows,
    view,
    targets: async () => list,
    pages: async () => tabs.map(tab => tab.page),
    /** How many sessions were opened. */
    opens: 0,
    open: async (page: { id: string }) => {
      chromeOf.opens++
      return tabs.find(tab => tab.page === page)!.session
    },
  }
  return chromeOf
}
type Chrome = ReturnType<typeof chrome>

/** A press in the page, below the toolbars. */
const IN_PAGE = { x: 500, y: 400, tabbed: false }
const type = (c: Chrome, at: TextAt = IN_PAGE, text = 'chào', ms = 1_000) => typeWithin(c, text, at, ms)

describe('typeWithin', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('inserts into the tab in front, through Input.insertText, and detaches no session it opened', async () => {
    const c = chrome(['a', 'b'], 'b')
    await expect(type(c)).resolves.toBe('typed')
    expect(c.tabs.map(tab => tab.text)).toEqual(['', 'chào'])
    expect(c.tabs[0]!.sent).toEqual(['Target.getTargetInfo'])
    expect(c.tabs[1]!.sent.at(-1)).toBe('Input.insertText')
    expect(c.tabs.map(tab => tab.detached)).toEqual([false, false])
  })

  // After the find box closed with Escape, a session opened to a tab and detached makes Chrome drop every plain letter
  // typed after it, until a reload (Chrome 159): a text detaches nothing, whatever its outcome.
  it('detaches no session after a text, typed, refused, cancelled or past its deadline', async () => {
    const typed = chrome(['a', 'b'])
    await expect(type(typed)).resolves.toBe('typed')
    const refused = chrome(['a', 'b'])
    await expect(type(refused, { x: 500, y: 40, tabbed: false })).resolves.toBe('refused')
    const cancelled = chrome(['a', 'b'])
    let sent = false
    const send = cancelled.tabs[0]!.session.send
    cancelled.tabs[0]!.session.send = async (method, params) => {
      if (method === 'Runtime.evaluate') sent = true
      return send(method, params)
    }
    await expect(typeWithin({ ...cancelled, cancelled: () => sent }, 'chào', IN_PAGE, 1_000)).resolves.toBe('unknown')
    vi.useFakeTimers()
    const late = chrome(['a', 'b'])
    late.tabs[0]!.gate = new Promise(() => {})
    const unanswered = type(late, IN_PAGE, 'chào', 150)
    await vi.advanceTimersByTimeAsync(150)
    await expect(unanswered).resolves.toBe('refused')
    for (const c of [typed, refused, cancelled, late]) expect(c.tabs.map(tab => tab.detached)).toEqual([false, false])
  })

  it('a window then a text on the same page open one session in all, and detach none', async () => {
    const c = chrome(['a'])
    const open = keptSessions(c.open)
    await expect(windowWithin(() => open(c.tabs[0]!.page), { width: 1000, height: 800 }, 1_000)).resolves.toEqual({ width: 1000, height: 800 })
    await expect(type({ ...c, open })).resolves.toBe('typed')
    expect(c.opens).toBe(1)
    expect(c.tabs[0]!.detached).toBe(false)
  })

  it('a second text on the same tab opens no second session', async () => {
    const c = chrome(['a', 'b'])
    const kept = { ...c, open: keptSessions(c.open) }
    await expect(type(kept)).resolves.toBe('typed')
    expect(c.opens).toBe(2)
    await expect(type(kept)).resolves.toBe('typed')
    await expect(type(kept, { x: 500, y: 40, tabbed: false })).resolves.toBe('refused')
    expect(c.opens).toBe(2)
    expect(c.tabs.map(tab => tab.text)).toEqual(['chàochào', ''])
    // Texts side by side share the one opening.
    const both = chrome(['a'])
    const open = keptSessions(both.open)
    await Promise.all([type({ ...both, open }), type({ ...both, open })])
    expect(both.opens).toBe(1)
  })

  // Its session goes with the tab, which Chrome detaches: nothing here detaches it.
  it('a closed page\'s session leaves the cache; one that did not open is tried again', async () => {
    const c = chrome(['a'])
    const open = keptSessions(c.open)
    const page = c.tabs[0]!.page
    const first = await open(page)
    expect(await open(page)).toBe(first)
    expect(c.opens).toBe(1)
    page.emit('close', page)
    await open(page)
    expect(c.opens).toBe(2)
    expect(c.tabs[0]!.detached).toBe(false)

    const failing = chrome(['a'])
    let fails = true
    const opening = failing.open
    const retried = keptSessions(async (p: { id: string }) => {
      if (fails) throw new Error('Target closed')
      return opening(p)
    })
    await expect(retried(failing.tabs[0]!.page)).rejects.toThrow('Target closed')
    fails = false
    await expect(retried(failing.tabs[0]!.page)).resolves.toBeDefined()
    expect(failing.opens).toBe(1)
    expect(failing.tabs[0]!.page.listenerCount('close')).toBe(1)
  })

  /** A tab as keptSessions sees it, and sessions it can open: each says which it is through what it was sent. */
  function keeping() {
    const page = Object.assign(new EventEmitter(), { isClosed: (): boolean => false })
    type Session = { send: Mock<(method: string) => Promise<number>>; detach: Mock<() => Promise<void>> }
    const made: Session[] = []
    const make = (): Session => {
      const session: Session = { send: vi.fn(async (_method: string) => made.indexOf(session)), detach: vi.fn(async () => {}) }
      made.push(session)
      return session
    }
    return { page, made, make }
  }

  it('a page already closed is never cached: refused, with nothing opened and no listener', async () => {
    const { page, make } = keeping()
    const open = vi.fn(async () => make())
    page.isClosed = () => true
    await expect(keptSessions(open)(page)).rejects.toThrow()
    expect(open).not.toHaveBeenCalled()
    expect(page.listenerCount('close')).toBe(0)
  })

  // Opening alone may hang on a busy Chrome: each ask is bounded, and none starts a second open while one is out, so
  // the session that opens late is the tab's one session, and none is left attached beside it.
  it('one open at a time per tab: asks during a slow open wait on it, each within its 200 ms, and it is then the tab\'s session', async () => {
    vi.useFakeTimers()
    const outcome = (asked: Promise<unknown>) => {
      const seen: { value?: string } = {}
      asked.then(() => { seen.value = 'opened' }, (error: Error) => { seen.value = error.message })
      return seen
    }
    const { page, made, make } = keeping()
    const opened: (() => void)[] = []
    const open = vi.fn(() => new Promise<ReturnType<typeof make>>((done) => { opened.push(() => done(make())) }))
    const sessionOf = keptSessions(open)
    const first = outcome(sessionOf(page))
    await vi.advanceTimersByTimeAsync(100)
    const second = outcome(sessionOf(page))
    expect(open).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(99)
    expect(first.value).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(first.value).toMatch(/timed out/)
    expect(second.value).toBeUndefined()
    // Past the first's bound, the open still out: a third ask starts none either.
    const third = outcome(sessionOf(page))
    expect(open).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(100)
    expect(second.value).toMatch(/timed out/)
    opened[0]!()
    await vi.advanceTimersByTimeAsync(0)
    expect(third.value).toBe('opened')
    await expect((await sessionOf(page)).send('m')).resolves.toBe(0)
    expect(open).toHaveBeenCalledTimes(1)
    expect(made).toHaveLength(1)
    expect(made[0]!.detach).not.toHaveBeenCalled()
  })

  // A window waits as long as its own call may (TOOL_MS); a text's looks stay at LOOK_MS.
  it('each ask may name its own bound: one of 1 s takes a session that opens in 500 ms', async () => {
    vi.useFakeTimers()
    const { page, make } = keeping()
    const open = vi.fn(() => new Promise<ReturnType<typeof make>>((done) => { setTimeout(() => done(make()), 500) }))
    const sessionOf = keptSessions(open)
    const text = sessionOf(page).then(() => 'opened', (error: Error) => error.message)
    const window = sessionOf(page, 1_000).then(() => 'opened', (error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(500)
    await expect(text).resolves.toMatch(/timed out/)
    await expect(window).resolves.toBe('opened')
    expect(open).toHaveBeenCalledTimes(1)
  })

  // Chrome can detach a session under a live tab (a prerendered page swapped in): its sends reject from then on, with
  // playwright-core 1.58.2's TargetClosedError. A look that fails on a live session (a navigation) keeps it.
  it('a session whose send rejects as gone is dropped, never detached, and the next ask opens a fresh one; an ordinary error keeps it', async () => {
    const { page, made, make } = keeping()
    const open = vi.fn(async () => make())
    const sessionOf = keptSessions(open)
    const first = await sessionOf(page)
    // Chrome's 'Inspected target navigated or closed' comes on a live session in a cross-process navigation.
    for (const ordinary of ['Protocol error (Runtime.evaluate): Cannot find context with specified id', 'Protocol error (Input.insertText): Execution context was destroyed', 'Protocol error (Runtime.evaluate): Inspected target navigated or closed']) {
      made[0]!.send.mockRejectedValueOnce(new Error(ordinary))
      await expect(first.send('m')).rejects.toThrow(ordinary)
      await expect((await sessionOf(page)).send('m')).resolves.toBe(0)
    }
    expect(open).toHaveBeenCalledTimes(1)
    for (const gone of ['Target page, context or browser has been closed', 'Protocol error (Runtime.evaluate): Internal server error, session closed.', 'Session already detached. Most likely the page has been closed.', 'Protocol error (Page.getFrameTree): No session with given id', 'Protocol error (Page.getFrameTree): Session with given id not found.', 'Target closed', 'Target crashed ']) {
      const { page: tab, made: sessions, make: making } = keeping()
      const opening = vi.fn(async () => making())
      const kept = keptSessions(opening)
      const session = await kept(tab)
      sessions[0]!.send.mockRejectedValueOnce(new Error(gone))
      await expect(session.send('m')).rejects.toThrow()
      await kept(tab)
      expect(opening, gone).toHaveBeenCalledTimes(2)
    }
    made[0]!.send.mockRejectedValueOnce(new Error('Target page, context or browser has been closed'))
    await expect(first.send('m')).rejects.toThrow('has been closed')
    await expect((await sessionOf(page)).send('m')).resolves.toBe(1)
    expect(open).toHaveBeenCalledTimes(2)
    expect(made[0]!.detach).not.toHaveBeenCalled()
    // A rejection on the dropped one leaves the fresh one be.
    made[0]!.send.mockRejectedValueOnce(new Error('Target page, context or browser has been closed'))
    await expect(first.send('m')).rejects.toThrow('has been closed')
    await expect((await sessionOf(page)).send('m')).resolves.toBe(1)
    expect(open).toHaveBeenCalledTimes(2)
    expect(page.listenerCount('close')).toBe(1)
  })

  // Kept for as long as the tool server lives, the sessions are no more than the tabs a text may look at.
  it('past 32 tabs a text opens no session, so the kept ones stay at most 32', async () => {
    const many = chrome(Array.from({ length: 33 }, (_, n) => `t${n}`))
    const open = keptSessions(many.open)
    await expect(type({ ...many, open })).resolves.toBe('refused')
    expect(many.opens).toBe(0)
    const most = chrome(Array.from({ length: 32 }, (_, n) => `t${n}`))
    const kept = keptSessions(most.open)
    await expect(type({ ...most, open: kept })).resolves.toBe('typed')
    await expect(type({ ...most, open: kept })).resolves.toBe('typed')
    expect(most.opens).toBe(32)
  })

  // The page's own world says its toolbars are 0 tall; only the isolated world's measure counts.
  it('a press on Chrome\'s toolbars or outside its window refuses, whatever the page says of itself', async () => {
    for (const at of [{ x: 500, y: 40 }, { x: 500, y: 79 }, { x: 1000, y: 400 }, { x: 500, y: 800 }, { x: -1, y: 400 }]) {
      const c = chrome(['a'])
      await expect(type(c, { ...at, tabbed: false }), JSON.stringify(at)).resolves.toBe('refused')
      expect(c.tabs[0]!.text).toBe('')
    }
    await expect(type(chrome(['a']), { x: 0, y: 80, tabbed: false })).resolves.toBe('typed')
  })

  // A menu or bubble opened from Chrome's bars (Find... in its menu) may hang over the page: a press right after a press
  // in the bars may be in it, not in the page (#6424).
  it('a press right after a press in Chrome\'s bars refuses; after one in the page or outside the window it types', async () => {
    for (const previous of [{ x: 990, y: 50 }, { x: 0, y: 0 }, { x: 999, y: 79 }]) {
      const c = chrome(['a'])
      await expect(type(c, { ...IN_PAGE, previous }), JSON.stringify(previous)).resolves.toBe('refused')
      expect(c.tabs[0]!.text).toBe('')
    }
    for (const previous of [{ x: 500, y: 80 }, { x: 1000, y: 50 }, { x: 990, y: 600 }]) {
      await expect(type(chrome(['a']), { ...IN_PAGE, previous }), JSON.stringify(previous)).resolves.toBe('typed')
    }
  })

  // Split view shows two tabs side by side in one window, and the first page of Chrome's list is the one shown last,
  // not the pane pressed; a side panel or DevTools docked at the side narrows the page too. DevTools docked below makes
  // the bars above the page look taller by its own height (#6424).
  it('a page narrower than its window, or bars taller than Chrome\'s own, refuses; a border\'s few pixels do not', async () => {
    for (const view of [
      { innerWidth: 500 }, // split view, each tab half the window
      { innerWidth: 680 }, // a side panel, or DevTools docked at the side
      { innerWidth: 983 },
      { innerHeight: 400 }, // DevTools docked below
      { innerHeight: 800 - 91 - 72 }, // DevTools docked below at Chrome's least, 72 px, under the 91 px bars
      { innerHeight: 800 - 133 },
    ]) {
      const c = chrome(['a'])
      Object.assign(c.view, view)
      await expect(type(c), JSON.stringify(view)).resolves.toBe('refused')
      expect(c.tabs[0]!.text).toBe('')
      expect(c.tabs[0]!.sent).not.toContain('Input.insertText')
    }
    for (const view of [
      { innerWidth: 984 }, // a frame's border on each side
      { innerHeight: 800 - 132 }, // the tab strip, the toolbar and the bookmarks bar: 125 px measured
      { innerWidth: 500, innerHeight: 360, devicePixelRatio: 2 }, // the page zoomed to 200 %
      { innerHeight: 800 }, // full screen: no bars
    ]) {
      const c = chrome(['a'])
      Object.assign(c.view, view)
      await expect(type(c, { x: 500, y: 700, tabbed: false }), JSON.stringify(view)).resolves.toBe('typed')
    }
  })

  it('a window or page whose size it cannot tell refuses', async () => {
    for (const view of [
      { outerWidth: 0 }, { outerHeight: 0 }, { innerWidth: 0 }, { innerHeight: 0 }, { devicePixelRatio: undefined },
      { outerWidth: Number.NaN }, { innerHeight: 900 },
    ]) {
      const c = chrome(['a'])
      Object.assign(c.view, view)
      await expect(type(c), JSON.stringify(view)).resolves.toBe('refused')
      expect(c.tabs[0]!.text).toBe('')
    }
  })

  // The find box stands over the page, under the toolbars (#6424): a press there is in the box, not the page. Chrome
  // moves it left for a sign-in button, a right-to-left language, a narrow window or a match under it.
  it('with the find box open, a press in its strip refuses across the whole width; lower it types', async () => {
    const open = { tabbed: false, findOpen: true as const }
    for (const at of [{ x: 800, y: 80 }, { x: 500, y: 143 }, { x: 0, y: 100 }, { x: 499, y: 100 }]) {
      await expect(type(chrome(['a']), { ...at, ...open }), JSON.stringify(at)).resolves.toBe('refused')
    }
    for (const at of [{ x: 800, y: 144 }, { x: 0, y: 144 }]) {
      await expect(type(chrome(['a']), { ...at, ...open }), JSON.stringify(at)).resolves.toBe('typed')
    }
    await expect(type(chrome(['a']), { x: 800, y: 100, tabbed: false })).resolves.toBe('typed')
  })

  // A Tab past a page's last field hands the focus to Chrome's own bar, and the document's focus goes with it.
  it('after a Tab, only a field takes the text: a form\'s three fields do, a Tab out of the last one does not', async () => {
    const tabbed = { ...IN_PAGE, tabbed: true }
    for (const focus of [FOCUS.input, FOCUS.textarea, FOCUS.editable, FOCUS.shadowInput]) {
      const c = chrome(['a'])
      c.tabs[0]!.focus = focus
      await expect(type(c, tabbed), JSON.stringify(focus)).resolves.toBe('typed')
    }
    for (const focus of [FOCUS.none, FOCUS.checkbox, FOCUS.frame]) {
      const c = chrome(['a'])
      c.tabs[0]!.focus = focus
      await expect(type(c, tabbed), JSON.stringify(focus)).resolves.toBe('refused')
      expect(c.tabs[0]!.text).toBe('')
      // With no Tab since the press, the press says where the focus is.
      await expect(type(c)).resolves.toBe('typed')
    }
  })

  // On Linux nothing marks a tab active when its window is raised over another (no occlusion there), and Playwright's
  // attach marks a shown tab active (EmulationHandler::SetFocusEmulationEnabled's capture is an activity): with two
  // windows, the first of the list may be behind the one the person sees.
  it('two windows, or a page in the list in none of Chrome\'s tab windows, refuse and insert nothing', async () => {
    const two = chrome(['a', 'b'], 'b')
    two.windows.b = 2
    await expect(type(two)).resolves.toBe('refused')
    expect(two.tabs.map(tab => tab.text)).toEqual(['', ''])
    expect(two.tabs.flatMap(tab => tab.sent)).not.toContain('Input.insertText')

    const devtools = chrome(['a'])
    devtools.targets = async () => [{ id: 'a', type: 'page' }, { id: 'devtools', type: 'page' }]
    await expect(type(devtools)).resolves.toBe('refused')
    expect(devtools.tabs[0]!.text).toBe('')
  })

  // What one text does to Chrome is bounded: a session per tab, a window look per page.
  it('more than 32 tabs refuse at once, counted before Chrome\'s list is fetched, opening no session', async () => {
    const many = chrome(Array.from({ length: 33 }, (_, n) => `t${n}`))
    const listed = vi.fn(many.targets)
    many.targets = listed
    await expect(type(many)).resolves.toBe('refused')
    expect(listed).not.toHaveBeenCalled()
    expect(many.tabs.flatMap(tab => tab.sent)).toEqual([])
    await expect(type(chrome(Array.from({ length: 32 }, (_, n) => `t${n}`)))).resolves.toBe('typed')
  })

  it('a tab in front that it cannot find, or no tab, refuses', async () => {
    const gone = chrome(['a'])
    gone.targets = async () => [{ id: 'closed', type: 'page' }, { id: 'a', type: 'page' }]
    await expect(type(gone)).resolves.toBe('refused')
    const none = chrome([])
    await expect(type(none)).resolves.toBe('refused')
    const broken = chrome(['a'])
    broken.targets = async () => { throw new Error('fetch failed') }
    await expect(type(broken)).resolves.toBe('refused')
    expect(broken.tabs[0]!.text).toBe('')
  })

  it('a tab that does not answer in 200 ms is not the one, and no check outlasts it', async () => {
    vi.useFakeTimers()
    const c = chrome(['a', 'b'], 'b')
    c.tabs[1]!.gate = new Promise(() => {})
    const typed = type(c, IN_PAGE, 'chào', 1_000)
    let outcome: string | undefined
    void typed.then((value: string) => { outcome = value })
    await vi.advanceTimersByTimeAsync(199)
    expect(outcome).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(outcome).toBe('refused')

    // A list that does not come in 200 ms refuses as soon.
    const slow = chrome(['a'])
    slow.targets = () => new Promise(() => {})
    const late = type(slow)
    await vi.advanceTimersByTimeAsync(200)
    await expect(late).resolves.toBe('refused')
  })

  // The daemon has gone on by then: its keys may already be on their way.
  it('past its deadline it refuses, and sends Chrome nothing more', async () => {
    vi.useFakeTimers()
    const c = chrome(['a'])
    let answer!: () => void
    c.tabs[0]!.gate = new Promise<void>((done) => { answer = done })
    const typed = type(c, IN_PAGE, 'chào', 150)
    await vi.advanceTimersByTimeAsync(150)
    await expect(typed).resolves.toBe('refused')
    answer()
    await vi.advanceTimersByTimeAsync(0)
    expect(c.tabs[0]!.sent).toEqual(['Target.getTargetInfo'])
    expect(c.tabs[0]!.detached).toBe(false)

    // Chrome not reached in time.
    const slow = chrome(['a'])
    slow.pages = () => new Promise(() => {})
    const unreached = type(slow, IN_PAGE, 'chào', 150)
    await vi.advanceTimersByTimeAsync(150)
    await expect(unreached).resolves.toBe('refused')

    // A session that opens after the answer is kept unused.
    const opening = chrome(['a'])
    let open!: () => void
    const opened = new Promise<void>((done) => { open = done })
    const session = opening.open
    opening.open = async (page) => { await opened; return session(page) }
    const unopened = type(opening, IN_PAGE, 'chào', 150)
    await vi.advanceTimersByTimeAsync(150)
    await expect(unopened).resolves.toBe('refused')
    open()
    await vi.advanceTimersByTimeAsync(0)
    expect(opening.tabs[0]!.detached).toBe(false)
    expect(opening.tabs[0]!.sent).toEqual([])
  })

  // A busy tool server read the text late: the daemon gave up on it and sent the keys behind it (an Enter), and its
  // cancel was in the input before the look ended. Nothing is inserted, so nothing lands after that Enter.
  // Given up, it stops at its next step, so its cancel is answered at once: it looks at no page once cancelled.
  it('a text cancelled during its look stops before its next look, inserts nothing, and is unknown', async () => {
    let cancelled = false
    const looking = chrome(['a', 'b'])
    const targets = looking.targets
    looking.targets = async () => { cancelled = true; return targets() }
    await expect(typeWithin({ ...looking, cancelled: () => cancelled }, 'chào', IN_PAGE, 1_000)).resolves.toBe('unknown')
    expect(looking.tabs.flatMap(tab => tab.sent)).toEqual([])

    let paged = false
    const tabbed = chrome(['a'])
    const send = tabbed.tabs[0]!.session.send
    tabbed.tabs[0]!.session.send = async (method, params) => {
      if (method === 'Target.getTargetInfo') paged = true
      return send(method, params)
    }
    await expect(typeWithin({ ...tabbed, cancelled: () => paged }, 'chào', IN_PAGE, 1_000)).resolves.toBe('unknown')
    expect(tabbed.tabs[0]!.sent).toEqual(['Target.getTargetInfo'])
  })

  it('a text cancelled before its insert inserts nothing, and is unknown', async () => {
    let cancelled = false
    const late = chrome(['a'])
    const send = late.tabs[0]!.session.send
    // Cancelled in its last look.
    late.tabs[0]!.session.send = async (method, params) => {
      if (method === 'Runtime.evaluate') cancelled = true
      return send(method, params)
    }
    await expect(typeWithin({ ...late, cancelled: () => cancelled }, 'chào', IN_PAGE, 1_000)).resolves.toBe('unknown')
    expect(late.tabs[0]!.text).toBe('')
    expect(late.tabs[0]!.sent).not.toContain('Input.insertText')
    expect(late.tabs[0]!.detached).toBe(false)
    await expect(typeWithin({ ...chrome(['a']), cancelled: () => false }, 'chào', IN_PAGE, 1_000)).resolves.toBe('typed')
  })

  // The daemon writes the keys typed meanwhile once a cancel is answered: nothing of the text, an insert on its way to
  // Chrome included, may land after.
  it('a cancel is answered once its text settled; one for a text not running at once', async () => {
    const inserting = texts()
    let settle!: (outcome: string) => void
    let cancelled!: () => boolean
    const typed = inserting.type(4, (asked: () => boolean) => {
      cancelled = asked
      return new Promise(done => { settle = done })
    })
    let answered: unknown
    void inserting.cancel(4).then((value: unknown) => { answered = value })
    expect(cancelled()).toBe(true)
    await new Promise(done => setImmediate(done))
    expect(answered).toBeUndefined()
    settle('unknown')
    await expect(typed).resolves.toBe('unknown')
    await new Promise(done => setImmediate(done))
    expect(answered).toBe(true)
    await expect(inserting.cancel(9)).resolves.toBe(true)
  })

  // The daemon's ids only grow: the highest cancelled covers a text cancelled before, still in its look.
  it('a text cancelled and still looking inserts nothing when a later text is cancelled too', async () => {
    const inserting = texts()
    const a = chrome(['a'])
    let look!: () => void
    const looked = new Promise<void>(done => { look = done })
    const targets = a.targets
    a.targets = async () => { await looked; return targets() }
    const first = inserting.type(4, (cancelled: () => boolean) => typeWithin({ ...a, cancelled }, 'chào', IN_PAGE, 1_000))
    void inserting.cancel(4)
    const second = inserting.type(6, () => new Promise(() => {}))
    void inserting.cancel(6)
    look()
    await expect(first).resolves.toBe('unknown')
    expect(a.tabs[0]!.sent).not.toContain('Input.insertText')
    void second
    // A text not cancelled still goes in.
    const c = chrome(['a'])
    await expect(inserting.type(7, (cancelled: () => boolean) => typeWithin({ ...c, cancelled }, 'chào', IN_PAGE, 1_000))).resolves.toBe('typed')
  })

  // Sent, the insert may have happened before its answer: the keys must not type it again.
  it('an insert that fails, or does not answer 400 ms past the deadline, is unknown', async () => {
    const failed = chrome(['a'])
    const send = failed.tabs[0]!.session.send
    failed.tabs[0]!.session.send = async (method, params) => {
      if (method === 'Input.insertText') throw new Error('Protocol error')
      return send(method, params)
    }
    await expect(type(failed)).resolves.toBe('unknown')

    vi.useFakeTimers()
    const hung = chrome(['a'])
    const hungSend = hung.tabs[0]!.session.send
    hung.tabs[0]!.session.send = (method, params) => method === 'Input.insertText' ? new Promise(() => {}) : hungSend(method, params)
    const typed = type(hung, IN_PAGE, 'chào', 150)
    await vi.advanceTimersByTimeAsync(150 + 400)
    await expect(typed).resolves.toBe('unknown')
  })

  // The daemon lets the keys typed meanwhile go once the text's cancel is answered, which waits on the text (texts): an
  // insert already out is waited on, so its answer, not the deadline, says it is in.
  it('an insert sent by the deadline is waited on until Chrome answers it, 400 ms past the deadline at most', async () => {
    vi.useFakeTimers()
    const late = chrome(['a'])
    const send = late.tabs[0]!.session.send
    let answer!: () => void
    late.tabs[0]!.session.send = (method, params) => method === 'Input.insertText'
      ? new Promise((done) => { answer = () => done(send(method, params)) })
      : send(method, params)
    const answered = type(late, IN_PAGE, 'chào', 500)
    let outcome: string | undefined
    void answered.then((value: string) => { outcome = value })
    await vi.advanceTimersByTimeAsync(500 + 299)
    // Sent: Chrome holds its answer.
    expect(answer).toBeDefined()
    expect(outcome).toBeUndefined()
    answer()
    await vi.advanceTimersByTimeAsync(0)
    expect(outcome).toBe('typed')

    const silent = chrome(['a'])
    const silentSend = silent.tabs[0]!.session.send
    silent.tabs[0]!.session.send = (method, params) => method === 'Input.insertText' ? new Promise(() => {}) : silentSend(method, params)
    const unanswered = type(silent, IN_PAGE, 'chào', 500)
    let gone: string | undefined
    void unanswered.then((value: string) => { gone = value })
    await vi.advanceTimersByTimeAsync(899)
    expect(gone).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(gone).toBe('unknown')
  })

  it('logs nothing of the text', async () => {
    const said = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error'), vi.spyOn(process.stderr, 'write')]
    const failed = chrome(['a'])
    failed.tabs[0]!.session.send = async () => { throw new Error('Protocol error') }
    await type(failed, IN_PAGE, 'bí mật')
    await type(chrome(['a']), { x: 1, y: 1, tabbed: false }, 'bí mật')
    for (const spy of said) expect(spy).not.toHaveBeenCalled()
  })
})
