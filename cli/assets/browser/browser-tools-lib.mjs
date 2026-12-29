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
 * `text(params)`, anything else null, which the script answers as an unknown method. There is no MCP handshake: the daemon writes calls only, so a
 * relay that still runs and sends `initialize`, `tools/list` or `ping` is told the method is unknown.
 */
export async function answer(message, { call, window, text }) {
  if (message.method === 'tools/call') return await call(message.params ?? {})
  if (message.method === 'window') return await window(message.params ?? {})
  if (message.method === 'text') return await text(message.params ?? {})
  return null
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
 * `setWindow` through the CDP session `open()` gives, which ends with the call; bounded at `ms` (`window timed out`).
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
      try {
        return await setWindow((method, params) => {
          const why = refused()
          return why ? Promise.reject(new Error(why)) : session.send(method, params)
        }, size)
      } finally {
        await session.detach().catch(() => {})
      }
    })(), ms, 'window')
  } finally {
    over = true
  }
}

/** In the page: whether the person sees this tab and the focus is in it, or in one of its frames. False when Chrome's
 *  own address bar or find box, or another window, has the focus. */
const SEEN = () => document.visibilityState === 'visible' && document.hasFocus()

/**
 * A viewer's committed text (#6424), inserted with CDP Input.insertText on the tab the person sees through a session
 * `open(page)` gives, which ends with it: 'typed'; 'refused', nothing sent, so the daemon sends the text as keys into
 * whatever has the focus; or 'unknown', an insert sent that failed and may have gone in, which the daemon never types
 * again. Chrome sends a page session's insertText to the focused widget of its page, a cross-site frame's included
 * (InputHandler::InsertText). Only one tab may pass: Playwright's focus emulation makes every tab it attaches to pass
 * (crPage.js; Chrome's EmulationHandler::SetFocusEmulationEnabled, FocusController::IsFocused), and then which one the
 * person sees is not known. Past `ms` before the insert is sent, it is refused and nothing more is sent. Its words are
 * never said.
 */
export function typeWithin(pages, open, text, ms) {
  let state = 'waiting'
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (state !== 'waiting') return
      state = 'over'
      resolve('refused')
    }, ms)
    const done = (outcome) => {
      clearTimeout(timer)
      if (state !== 'over') resolve(outcome)
    }
    ;(async () => {
      const all = await pages()
      const seen = await Promise.all(all.map(page => page.evaluate(SEEN).catch(() => false)))
      const page = seen.filter(Boolean).length === 1 ? all[seen.indexOf(true)] : undefined
      if (!page || state !== 'waiting') return 'refused'
      const session = await open(page)
      try {
        if (state !== 'waiting') return 'refused'
        state = 'sent'
        await session.send('Input.insertText', { text })
        return 'typed'
      } finally {
        await session.detach().catch(() => {})
      }
    })().then(done, () => done(state === 'sent' ? 'unknown' : 'refused'))
  })
}
