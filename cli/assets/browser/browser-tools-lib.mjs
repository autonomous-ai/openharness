// Pure helpers of the tool server (browser-tools.mjs), apart so the CLI's specs can run them without a browser.

// The roles a person acts on. Only these get a ref: the agent clicks, types and selects, and a ref on every heading
// or cell would only make the snapshot longer (the prior art's "role" mode, minus its content refs).
const INTERACTIVE = new Set([
  'button', 'checkbox', 'combobox', 'link', 'listbox', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option',
  'radio', 'searchbox', 'slider', 'spinbutton', 'switch', 'tab', 'textbox', 'treeitem',
])

// `- role "name" rest`, as Playwright's ariaSnapshot() writes a line; a name may hold escaped quotes.
const LINE = /^(\s*-\s*)(\w+)(?:\s+"((?:[^"\\]|\\.)*)")?(.*)$/

/**
 * Adds `[ref=eN]` to each interactive line of an aria snapshot. A ref resolves through
 * `getByRole(role, { name, exact: true }).nth(nth)`, or `getByRole(role).nth(nth)` without a name.
 */
export function roleSnapshot(aria) {
  const refs = {}
  const seen = new Map()
  const lines = aria.split('\n').map(line => {
    const match = LINE.exec(line)
    if (!match || !INTERACTIVE.has(match[2].toLowerCase())) return line
    const [, prefix, roleRaw, quoted, rest] = match
    const role = roleRaw.toLowerCase()
    const name = quoted === undefined ? undefined : quoted.replace(/\\(.)/g, '$1')
    // getByRole(role) without a name matches every element of that role, named or not, so an unnamed ref counts
    // them all; a named one counts only its own name.
    const nth = name === undefined ? seen.get(role) ?? 0 : seen.get(`${role}\0${name}`) ?? 0
    seen.set(role, (seen.get(role) ?? 0) + 1)
    if (name !== undefined) seen.set(`${role}\0${name}`, nth + 1)
    const ref = `e${Object.keys(refs).length + 1}`
    refs[ref] = name === undefined ? { role, nth } : { role, name, nth }
    return `${prefix}${roleRaw}${quoted === undefined ? '' : ` "${quoted}"`} [ref=${ref}]${rest}`
  })
  return { text: lines.join('\n'), refs }
}

const ATTEMPTS = 3
const pending = new WeakMap()

/**
 * Connects at most three times, with timeouts of 5, 7 and 9 s and a pause of 250 ms more after each failure (the
 * prior art's pw-session.ts). Concurrent calls with the same `connect` share one attempt, so two tool calls never
 * open two CDP connections.
 */
export function connectWithRetry(connect, sleep) {
  const shared = pending.get(connect)
  if (shared) return shared
  const attempt = (async () => {
    for (let n = 0; n < ATTEMPTS; n += 1) {
      try {
        return await connect(5000 + n * 2000)
      } catch {
        if (n < ATTEMPTS - 1) await sleep(250 + n * 250)
      }
    }
    // The CDP error names the endpoint and Playwright's internals; the agent and its person need only this.
    throw new Error('Browser is not reachable')
  })().finally(() => pending.delete(connect))
  pending.set(connect, attempt)
  return attempt
}

/** Every CDP command and tool call is bounded, so a hung page never holds the agent's turn. */
export function withTimeout(work, ms, what) {
  let timer
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms) })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

/**
 * The URL, when the tools may open it: http, https or about:blank. Anything else is refused, file:// above all: the
 * proxy secret is a file in the container, and a page that tells the agent to open it would put the password in the
 * agent's context. Chrome's policy blocks file:// too (policy.json).
 */
export function navigable(url) {
  let parsed = null
  try { parsed = new URL(url) } catch { /* refused below */ }
  if (parsed?.protocol === 'http:' || parsed?.protocol === 'https:' || parsed?.href === 'about:blank') return url
  throw new Error('Only http and https URLs open in the Browser')
}

/**
 * The answer to one line from the daemon: `tools/call` is `call(params)`, `window` is `window(params)`, `text` is
 * `text(params, id)`, `cancel` is `cancel(params)`, taken before anything is awaited, anything else null, which the
 * script answers as an unknown method. There is no MCP handshake: the daemon writes calls only, so a
 * relay that still runs and sends `initialize`, `tools/list` or `ping` is told the method is unknown.
 */
export async function answer(message, { call, window, text, cancel }) {
  if (message.method === 'cancel') return cancel(message.params ?? {})
  if (message.method === 'tools/call') return await call(message.params ?? {})
  if (message.method === 'window') return await window(message.params ?? {})
  if (message.method === 'text') return await text(message.params ?? {}, message.id)
  return null
}

/**
 * The texts being inserted, by their line's id, and the daemon's cancels of them. Its ids only grow, so the highest
 * cancelled counts for every text at or below it, one still in its look included. A cancel is answered once its text
 * settled: a text not sent stops at its next step, an insert out once Chrome answers it (typeWithin), and one for a
 * text not running at once. An insert already sent that Chrome has not answered in 900 ms can land after the keys
 * typed next. `type(id, typing)` runs `typing(cancelled)`.
 */
export function texts() {
  let cancelledTo = 0
  const running = new Map()
  return {
    type(id, typing) {
      const typed = typing(() => id <= cancelledTo)
      running.set(id, typed)
      const settled = () => running.delete(id)
      typed.then(settled, settled)
      return typed
    },
    cancel(id) {
      if (Number.isInteger(id)) cancelledTo = Math.max(cancelledTo, id)
      return Promise.resolve(running.get(id)).then(() => true, () => true)
    },
  }
}

/**
 * A session that is gone, in exact words: playwright-core 1.58.2's for a closed or detached session or target (its
 * TargetClosedError's 'Target page, context or browser has been closed', 'Target closed', 'Target crashed',
 * 'Internal server error, session closed.', 'Session already detached') and Chrome's ('No session with given id',
 * 'Session with given id not found'). Not 'Inspected target navigated or closed', which a live session hears in a
 * cross-process navigation, nor any other protocol error. Playwright's message is its default one only while nothing
 * here closes a page or browser with a reason.
 */
const GONE = /has been closed|target closed|target crashed|session closed|already detached|no session with given id|session with given id not found/i

/**
 * One CDP session per tab, kept as long as the tool server lives (#6424): after the find box closed with Escape, a
 * session to a tab that is opened and then detached makes Chrome drop every plain letter typed after it until a reload
 * (measured in Chrome 159). `open(page)` makes a page's session on first need; every later ask shares it, and with it
 * its isolated world. A tab that closes takes its session along: it leaves the cache, detached by nobody here; a tab
 * already closed is refused, never cached. One open at a time per tab: an ask while it is out waits on it, each ask
 * bounded on its own at `ms` (a text's LOOK_MS unless named), so a session that opens late is still the tab's one
 * session; one that fails to open is tried again on the next ask. One whose send rejects as GONE, Chrome having detached it under a live tab (a
 * prerendered page swapped in), is dropped, so the next ask opens a fresh one; an ordinary error (a look that fails
 * on a navigation) keeps it, so no error leaves another session attached. What is given out has `send` only.
 */
export function keptSessions(open) {
  const kept = new Map()
  return (page, ms = LOOK_MS) => {
    if (page.isClosed()) return Promise.reject(new Error('The tab is closed'))
    if (!kept.has(page)) page.once('close', () => kept.delete(page))
    let entry = kept.get(page)
    if (!entry) {
      const opened = (async () => open(page))().then(session => ({
        send: (method, params) => session.send(method, params).catch((error) => {
          if (GONE.test(error?.message) && kept.get(page) === opened) kept.set(page, null)
          throw error
        }),
      }))
      opened.catch(() => { if (kept.get(page) === opened) kept.set(page, null) })
      kept.set(page, entry = opened)
    }
    return withTimeout(entry, ms, 'Opening a session')
  }
}

/**
 * Chrome's window at 0,0 with this size, not maximized, through CDP rather than the window manager. Chrome keeps the
 * window inside the screen, so the answer is the size Chrome reports after, not the one asked for. `send(method,
 * params)` is the page's CDP session.
 *
 * A window that is not `normal` (maximized, minimized, full screen) is restored by a call of its own first: Chrome given
 * `normal` and a size together on a maximized window only restores its old size and reports success (900x1000 asked,
 * 508x590 taken, measured on the image, #5308). openbox draws a maximize button, so a person can maximize it from the
 * stream. A state missing from the answer is `normal`, CDP's default.
 */
export async function setWindow(send, { width, height }) {
  const { windowId, bounds: before } = await send('Browser.getWindowForTarget')
  if ((before.windowState ?? 'normal') !== 'normal') await send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } })
  await send('Browser.setWindowBounds', { windowId, bounds: { left: 0, top: 0, width, height, windowState: 'normal' } })
  const { bounds } = await send('Browser.getWindowBounds', { windowId })
  return { width: bounds.width, height: bounds.height }
}

let windows = 0

/**
 * `setWindow` through the CDP session `open()` gives, the tab's kept one (keptSessions), which nothing here detaches;
 * bounded at `ms` (`window timed out`).
 * Work still running past it sends Chrome nothing more: the daemon has answered the window as not set, and the panel
 * may have asked another size since (#5308). Opening alone can outlast it: connectWithRetry tries for up to 21.75 s.
 * A newer window ends it too (`window asked again`): windows run side by side, and a stream that opens again or a
 * panel built anew asks while the old ask is out, so only the newest size reaches Chrome.
 */
export async function windowWithin(open, size, ms) {
  const ask = ++windows
  let over = false
  const refused = () => over ? 'window timed out' : ask !== windows ? 'window asked again' : null
  try {
    return await withTimeout((async () => {
      const session = await open()
      return await setWindow((method, params) => {
        const why = refused()
        return why ? Promise.reject(new Error(why)) : session.send(method, params)
      }, size)
    })(), ms, 'window')
  } finally {
    over = true
  }
}

/** How long one look at Chrome may take, a tab's or its target list's: one that does not answer in it does not qualify. */
const LOOK_MS = 200
/** How long past a text's deadline an insert already sent is waited on for Chrome's answer. */
const INSERT_MS = 400
/** Past this many tabs a text is refused rather than look at each (a session per tab, a window per page). */
const TABS_MAX = 32
/**
 * How far below the toolbars Chrome's find box reaches, across the whole window: Chrome moves the box left for a
 * sign-in button, a right-to-left language, a narrow window or a match under it. The box (FindBarView, one text field
 * in a padded bar) measured about 48 px at the default font; the margin covers its shadow and a larger font.
 */
const FIND_STRIP = 64
/**
 * How much narrower than its window the page may be: a frame's border on each side. Split view, a side panel or
 * DevTools docked at the side take far more.
 */
const BORDERS = 16
/**
 * How tall the bars above the page may be: the image's Chrome measured 91 px (the tab strip and the toolbar) and 125
 * with the bookmarks bar (#6424), and a few px more. DevTools docked below adds its own height, at least 72 px
 * (chrome/browser/devtools/devtools_contents_resizing_strategy.cc, kMinDevToolsHeight), as do an infobar and a
 * download bar: refused, the text goes as keys.
 */
const TOOLBARS_MAX = 132

/**
 * Run in the tab's isolated world, where nothing the page defines reaches: how tall Chrome's toolbars are above the
 * page, in screen pixels, or null unless the page is the whole width of its window under bars Chrome's own could be
 * (a size it cannot tell is null too); and whether the focus is in a field a person types into, through open shadow
 * roots. A field inside a frame is not seen from here.
 */
const LOOK = `(() => {
  let e = document.activeElement
  while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement
  const field = !!e && (e.isContentEditable || e.localName === 'textarea'
    || (e.localName === 'input' && ['text', 'search', 'email', 'url', 'tel', 'password'].includes(e.type)))
  const width = Math.round(innerWidth * devicePixelRatio)
  const height = Math.round(innerHeight * devicePixelRatio)
  const told = [outerWidth, outerHeight, width, height].every(size => Number.isFinite(size) && size > 0)
  const toolbars = outerHeight - height
  const whole = told && outerWidth - width >= 0 && outerWidth - width <= ${BORDERS} && toolbars >= 0 && toolbars <= ${TOOLBARS_MAX}
  return { toolbars: whole ? toolbars : null, field }
})()`

/**
 * A viewer's committed text (#6424), inserted with CDP Input.insertText on the tab Chrome has in front, which reaches
 * its focused widget, a cross-site frame's included (InputHandler::InsertText): 'typed'; 'refused', nothing sent, so
 * the daemon sends the text as keys into whatever has the focus; or 'unknown', an insert sent that failed or did not
 * answer by `ms`, which may have gone in, and which the daemon never types again.
 *
 * `at` is where the person last pressed, whether a Tab came since, whether the find box is open, and the press before
 * (rfbShaper.ts). It is refused unless that press was in the tab's page, below Chrome's toolbars and, with the find box
 * open, not where the box stands; when the press before was in the toolbars, whose menus and bubbles may hang over the
 * page (Find... in its menu); and, after a Tab, unless the focus is in a field: a Tab past a page's last field hands
 * the focus to Chrome's bar and clears the page's. It is refused too unless the page fills its window below the bars
 * (LOOK): in split view the first page of the list is the one shown last, not the pane pressed.
 *
 * The tab in front is the first page of `targets()`, Chrome's /json/list, which DevToolsHttpHandler sorts by each
 * WebContents' last active time; only a WebContents that is shown takes one (WebContentsImpl::
 * UpdateVisibilityAndNotifyPageAndView). Playwright's focus emulation leaves it be: its capture keeps a tab's own
 * visibility (EmulationHandler::SetFocusEmulationEnabled), while it makes document.hasFocus() and visibilityState
 * say every tab is focused and seen. It is refused unless every page of the list is a tab of one window: on Linux
 * nothing marks a tab active when its window is raised over another, and Playwright's attach marks a shown tab active
 * (its capture is an activity), so with two windows the first may be behind the one the person sees; DevTools, in no
 * tab strip, has no window. `pages()` are Playwright's, `open(page)` gives a page's CDP session, which is kept
 * (keptSessions): nothing here detaches it. Every look is
 * bounded by LOOK_MS, all of it by `ms`; past `ms` nothing more is sent, and no session is waited on but an insert
 * already sent, until Chrome answers it or INSERT_MS more. `cancelled()` says the daemon gave the text up: checked
 * after each step and just before the insert, it is then 'unknown' and nothing more is sent. Its words are never said.
 */
export function typeWithin({ targets, pages, open, cancelled }, text, at, ms) {
  let state = 'looking'
  const look = work => withTimeout(work, LOOK_MS, 'look')
  const send = (session, method, params) => state === 'over' ? Promise.reject(new Error('over')) : session.send(method, params)
  return new Promise((resolve) => {
    const finish = (outcome) => {
      if (state === 'over') return
      clearTimeout(timer)
      state = 'over'
      resolve(outcome)
    }
    let timer = setTimeout(() => {
      if (state === 'sent') timer = setTimeout(() => finish('unknown'), INSERT_MS)
      else finish('refused')
    }, ms)
    const tabOf = (id, page) => look((async () => {
      const session = await open(page)
      const { targetInfo } = await send(session, 'Target.getTargetInfo')
      return targetInfo.targetId === id ? session : null
    })()).catch(() => null)
    ;(async () => {
      // Counted first: past TABS_MAX, Chrome's list is not fetched at all.
      const all = await pages()
      if (all.length > TABS_MAX) return 'refused'
      const ids = (await look(targets())).filter(target => target.type === 'page').map(target => target.id)
      if (cancelled?.()) return 'unknown'
      if (ids.length === 0 || ids.length > TABS_MAX) return 'refused'
      const tab = (await Promise.all(all.map(page => tabOf(ids[0], page)))).find(Boolean)
      if (cancelled?.()) return 'unknown'
      if (!tab) return 'refused'
      const seen = await look((async () => {
        const windows = await Promise.all(ids.map(targetId => send(tab, 'Browser.getWindowForTarget', { targetId })))
        if (new Set(windows.map(found => found.windowId)).size !== 1) return null
        const { frameTree } = await send(tab, 'Page.getFrameTree')
        const world = await send(tab, 'Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'harness-text' })
        const { result } = await send(tab, 'Runtime.evaluate', { expression: LOOK, contextId: world.executionContextId, returnByValue: true })
        return { bounds: windows[0].bounds, ...result.value }
      })())
      if (!seen || seen.toolbars === null) return 'refused'
      const { bounds: b, toolbars, field } = seen
      const inPage = at.x >= b.left && at.x < b.left + b.width && at.y >= b.top + toolbars && at.y < b.top + b.height
      const inFind = at.findOpen && at.y < b.top + toolbars + FIND_STRIP
      const p = at.previous
      const afterBars = p && p.x >= b.left && p.x < b.left + b.width && p.y >= b.top && p.y < b.top + toolbars
      if (!inPage || inFind || afterBars || (at.tabbed && !field) || state !== 'looking') return 'refused'
      // Read late, the daemon gave it up and sent the keys behind it: inserted now, it would land after them.
      if (cancelled?.()) return 'unknown'
      state = 'sent'
      await send(tab, 'Input.insertText', { text })
      return 'typed'
    })().then(finish, () => finish(state === 'sent' ? 'unknown' : 'refused'))
  })
}
