/**
 * The weekly sign-in pin guard (#5412): an engine's real login, started as the daemon starts it on Linux
 * (lib/engineSignIn.ts `startEngineLogin`: the same command, BROWSER a script that only writes down the page it is
 * handed), its pages read as the daemon reads them (`printedPageIn`, the BROWSER page) and put through the daemon's own
 * `printedPage` and `signInPage`, against `SIGN_IN_PINS`: Claude Code's opaque printed page is `unconfirmed` unless its
 * BROWSER page passed, as the daemon sends it only then (#5460). The login is ended once its pages are read, or at the time given. codex-hook-trust.yml
 * runs it in a container with no network (cli/e2e/signInPins/), on the latest Claude Code and Codex from npm.
 */
import { LOCAL_PAGE_WAIT_MS, MAX_OUTPUT, printedPage, printedPageIn, signInPage, startEngineLogin, type EngineLogin,
  type SignInEngine, type SignInPageFrom, type SignInRefusal } from '../../src/lib/engineSignIn.js'

/** A page's result: it passes (`ok`), the check that refused it, or no page came (`none`). Fixed words only. */
export type PinVerdict = 'ok' | SignInRefusal | 'none'
/** Each page an engine's login gives, and its result. `page` is the URL as the login gave it: a public sign-in page. */
export interface PinCheck { engine: SignInEngine; from: SignInPageFrom; page: string | null; verdict: PinVerdict }
export interface PinOptions {
  /** The login's whole time: past it, a page not read is `none`. */
  timeoutMs: number
  /** How the login starts: the daemon's own, as on Linux; a test's fake. */
  start?: (engine: SignInEngine) => EngineLogin
}

/** The pages each engine gives on Linux: Claude Code prints its code page and hands BROWSER its localhost one; Codex
 *  prints its localhost page (lib/engineSignIn.ts, #5390). */
const PAGES: Record<SignInEngine, readonly SignInPageFrom[]> = { claude: ['printed', 'browser'], codex: ['printed'] }
const POLL_MS = 50

export async function checkSignInPins(engine: SignInEngine, options: PinOptions): Promise<PinCheck[]> {
  const login = (options.start ?? ((e: SignInEngine) => startEngineLogin(e, 'linux')))(engine)
  let output = ''
  const read = (chunk: Buffer): void => { if (output.length < MAX_OUTPUT) output += chunk.toString('utf8') }
  login.child.stdout?.on('data', read)
  login.child.stderr?.on('data', read)
  // Its input stays open and empty, as the daemon's does: Claude Code waits there for a code.
  login.child.on('error', () => {})
  const pageOf = (from: SignInPageFrom): string | null => from === 'printed' ? printedPageIn(engine, output) : login.page?.() ?? null
  const deadline = performance.now() + options.timeoutMs
  let exited = false
  login.child.once('close', () => { exited = true })
  // Read before the login is done: done takes its folder away, with the BROWSER page in it.
  let pages: (string | null)[] = []
  // When each page was first read, to a poll: the daemon waits LOCAL_PAGE_WAIT_MS after the printed page for BROWSER's,
  // so the guard allows a poll less, never green where the daemon would refuse.
  const at: (number | null)[] = PAGES[engine].map(() => null)
  try {
    for (;;) {
      pages = PAGES[engine].map(pageOf)
      pages.forEach((page, i) => { if (page !== null && at[i] === null) at[i] = performance.now() })
      if (pages.every((page) => page !== null) || exited || performance.now() >= deadline) break
      await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    }
  } finally {
    login.end()
    login.done()
  }
  const checks = PAGES[engine].map((from, i): PinCheck => {
    const page = pages[i] ?? null
    if (page === null) return { engine, from, page, verdict: 'none' }
    const checked = from === 'printed' ? printedPage(engine, page) : signInPage(engine, page, from)
    if ('refused' in checked) return { engine, from, page, verdict: checked.refused }
    return { engine, from, page, verdict: 'opaque' in checked && checked.opaque ? 'unconfirmed' : 'ok' }
  })
  // Claude Code's opaque printed page passes as the daemon sends it: beside a BROWSER page that passed, and came within
  // the daemon's wait after it (#5460).
  const printedAt = at[PAGES[engine].indexOf('printed')], browserAt = at[PAGES[engine].indexOf('browser')]
  const browserOk = checks.find((c) => c.from === 'browser')?.verdict === 'ok'
    && printedAt !== null && browserAt !== null && browserAt - printedAt <= LOCAL_PAGE_WAIT_MS - POLL_MS
  for (const c of checks) if (c.verdict === 'unconfirmed' && browserOk) c.verdict = 'ok'
  return checks
}
