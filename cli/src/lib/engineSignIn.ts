/**
 * Claude Code or Codex signed in on this machine from the phone's Chat UI, with no terminal and no code to copy: a
 * harness started on a computer where its engine is signed out opens on the engine's own first-run screens, which a chat
 * cannot show, so Chat UI asks for a sign-in instead (Pixel, 2026-11-26). The phone asks for the engine's login page,
 * opens it, and the person signs in there. The page returns to `http://localhost:PORT/callback`, which on the phone is the
 * phone itself: the phone catches that redirect, as it does for a sign-in in a pane (core/terminals/browser.ts), and sends
 * it here, and it is handed to the login waiting on that port on this machine.
 *
 * Brought back from the Swarm's sign-in (#3149, owner 2026-11-05 and 2026-11-06), deleted with it (#4303).
 *
 * Codex prints its localhost page ("navigate to this URL to authenticate: …") on every platform, and that printed page is
 * the one read. Claude Code prints a page for a browser elsewhere ("If the browser didn't open, visit: …"), whose end is
 * Claude's code page: kept as `codeUrl`, for a phone that cannot catch the redirect, whose code then goes into the
 * login's input. Its localhost page is the one it hands BROWSER, on every platform, so BROWSER is a script that only
 * writes it down (#5390, #5460). Claude Code 2.1.347 online prints an opaque page with neither client nor redirect
 * (`claude.ai/oauth/authorize?z-…`): sent only beside the page BROWSER was handed, once that one passed the pins (#5460).
 *
 * One sign-in at a time, by the phone's operation id: asked again under it, the phone reads how it goes; a new id ends the
 * one before. Bounded in time and output. One that ended well into an account's folder, and whose login the accounts are
 * asked about, is no longer at work: a new one needs no room for it, and it answers under its own id until 5 minutes after
 * it was replaced or its process ended, whichever is later (#6033).
 *
 * But a Claude Code that is under 60 s old, or whose sign-in is being taken (`checking`), is not ended by another: it renews
 * a login that is due at its start, and a signal then can cut that renewal. No real login has been seen lost by any of this.
 * The new one starts beside it, and each answers under its own id. The first is ended when neither holds, at most 5 minutes
 * later; until then a third is refused while the second may not be ended either. Older and not being taken, it is ended at
 * once: it renews only at its start, and it would hold its port. It stays tied (lib/tied.ts): on a restart within those
 * 60 s the renewal can be cut.
 *
 * A cancel ends a sign-in by the same rule: at once, or at its 60 s for a Claude Code that is younger. One being taken is
 * too late to cancel, and goes on.
 *
 * The same signs an added account in, into its own folder (#5661). Such a request names the account and never an engine:
 * an older Harness reads the engine alone, and would sign System default out. And only its `start` starts a login, so that
 * a look at one that is gone, as after a restart, signs no account out with nobody at its page.
 *
 * Codex's redirect is caught on two ports alone. When they are taken where the person is, an account is signed in by
 * `codex login --device-auth`: a page that is the same for everyone and a one-time code to enter there (#5661).
 */
import type { ChildProcess } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { stripVTControlCharacters } from 'node:util'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import { recordTrustIn, replaceConfigFile } from '../engines/kit/folderTrust.js'
import { windowsPrograms } from '../engines/kit/launchExecutable.js'
import { launchContract } from '../engines/launches.js'
import { CLAUDE_ENV } from './engineAccount.js'
import { engineEnvironment, engineProgram, isShellUnread, withShellNetwork } from './enginePath.js'
import { engineInstallPaths, engineInstallRecipe } from './engineInstall.js'
import { launchHomeOf, launchPersonalHome } from './engineHomes.js'
import { projectsRoot } from './projectFolder.js'
import { windowsLaunchCandidates } from './binaryOnPath.js'
import { KnownLine, lineOf, shownLine, type KnownLines } from './knownLine.js'
import { awakeTimeout, type AwakeTimeout } from './sleepAware.js'
import { spawnTied } from './tied.js'
import { windowsEngineArgv } from './windows/launch.js'
import { notStoreAppAlias } from './windows/storeAppAlias.js'
import { endChildTree } from './windows/endChildTree.js'
import { accountHome } from './accountHome.js'
import { isAdded, isAnothers, signInOver } from './addingAccount.js'

type Json = Record<string, unknown>

/** How long the person has to sign in on the phone. */
export const ENGINE_SIGN_IN_MS = 15 * 60_000
/** How long after its start a Claude Code may be renewing. This and the next are awake time: a plain timer set before a
 *  sleep would be spent by it, and end the sign-in at the wake. */
const RENEWS_MS = 60_000
/** How long a replaced one has beside the new one, and one being taken past its 15 minutes. */
const BESIDE_MS = 5 * 60_000
/** How many go on beside the current one: two in all. */
const MAX_BESIDE = 1
export const MAX_OUTPUT = 64 * 1024
const OPERATION_ID = /^[A-Za-z0-9_.:-]{1,128}$/

/** The engines the phone signs in here. */
export type SignInEngine = 'claude' | 'codex'

/** Each engine's printed page, after its own words: `claude auth login`'s for a browser elsewhere, whose end is Claude's
 *  code page, and `codex login`'s localhost page, which Codex rust-v0.177.4 prints on every platform
 *  (codex-rs/cli/src/login.rs:124-126; #5390). An http page is read too, so that [signInPage] refuses it at once: left
 *  unread, the sign-in would stay starting until its time is up (#5390). */
const PRINTED_PAGE: Record<SignInEngine, RegExp> = {
  claude: /visit:\s*(https?:\/\/[\x21-\x7e]+)(?=[^\x21-\x7e])/i,
  codex: /navigate to this URL to authenticate:\s*(https?:\/\/[\x21-\x7e]+)(?=[^\x21-\x7e])/i,
}

/** The page [engine]'s login printed. It ends at the first character that is not printable ASCII, and is read only once
 *  that character has come: the output is read chunk by chunk, and a chunk can end inside the page. [output] has its
 *  colour codes taken out already, each leaving a line break, which ends the page there (#5385). */
export function printedSignInPageOf(engine: SignInEngine, output: string): string | null {
  return PRINTED_PAGE[engine].exec(output)?.[1] ?? null
}

/** The page [engine]'s login printed in its whole [output] so far, as read: the whole output, not its last chunk, so a
 *  colour code split across two chunks is taken out too; each code, from ESC or C1's one-byte CSI, which are taken out
 *  alike, leaves a line break where it was, so the text after one is not joined to the page (#5385, #5390). The weekly
 *  pin guard reads the real logins' pages with it (scripts/lib/signInPins.ts, #5412). */
export function printedPageIn(engine: SignInEngine, output: string): string | null {
  return printedSignInPageOf(engine, withoutColours(output))
}

const withoutColours = (output: string): string => stripVTControlCharacters(output.replace(/[\x1b\x9b]/g, '\n$&'))

/** The first address after Codex's own words. An http one is read too, as [PRINTED_PAGE] reads one. */
const DEVICE_PAGE = /Open this link[\s\S]*?(https?:\/\/[\x21-\x7e]+)(?=[^\x21-\x7e])/i
/** The step that gives the code, up to the empty line that ends it. */
const DEVICE_STEP = /one-time code([\s\S]*?)(\n[ \t]*\r?\n|$)/i
/** Alone on its line, once that line has ended. Codex 0.178.0 gave 4 and 5. */
const DEVICE_CODE = /\n[ \t]*([A-Z0-9]{3,8}-[A-Z0-9]{3,8})[ \t]*\r?\n/

/** The page and the one-time code `codex login --device-auth` printed in its whole [output] so far, read as
 *  [printedPageIn] reads a page; null until both have come. Only Codex's own page is taken, to the letter: [issuer]'s,
 *  which the weekly pin guard alone sets. The code is known by its form, as a note in a colour of its own, `(expires in
 *  15 minutes)`, comes before it; a step that ended with none is refused (#5661). */
export function deviceSignInOf(output: string, issuer = 'https://auth.openai.com'):
  { page: string; code: string } | { refused: SignInRefusal } | null {
  const page = DEVICE_PAGE.exec(withoutColours(output))?.[1]
  if (!page) return null
  if (page !== `${issuer}/codex/device`) {
    const [scheme, , host] = page.split(/[/?#]/), [ownScheme, , ownHost] = issuer.split('/')
    return { refused: scheme !== ownScheme ? 'scheme' : host !== ownHost ? 'host' : page.includes('#') ? 'fragment' : 'path' }
  }
  const [, step = '', end = ''] = DEVICE_STEP.exec(output) ?? []
  const code = DEVICE_CODE.exec(withoutColours(step + end))?.[1]
  return code ? { page, code } : end ? { refused: 'form' } : null
}

/** Each engine's own sign-in hosts. Claude: Anthropic's; Claude Code 2.1.340, 2.1.341, 2.1.345, 2.1.346 and 2.1.347 print
 *  claude.com's page (`/cai/oauth/authorize`) for a subscription and platform.claude.com's (`/oauth/authorize`) for a
 *  Console account (each executable's strings, #5411); 2.1.6 and older, which Harness still signs in, claude.ai's or
 *  console.anthropic.com's ([SIGN_IN_PINS]). Codex: OpenAI's, from Codex's own source at rust-v0.177.4, the release
 *  Harness installs: `codex-rs/login/src/server.rs:78` `DEFAULT_ISSUER: &str = "https://auth.openai.com"`, whose page is
 *  `format!("{issuer}/oauth/authorize")` (:609). That issuer is only a default: a Codex set to another one is refused, as
 *  no host of another issuer is known here (#5385). */
const SIGN_IN_HOSTS: Record<SignInEngine, ReadonlySet<string>> = {
  claude: new Set(['claude.com', 'platform.claude.com', 'claude.ai', 'console.anthropic.com']),
  codex: new Set(['auth.openai.com']),
}

/** Claude Code 2.1.347's printed page online, whole: claude.ai's, with one key of its own, `z-` and 43 URL-safe characters,
 *  and neither client nor redirect (#5454's guard, then a run with a throwaway home, #5460). It names no login, so it is
 *  sent only beside the page Claude Code handed BROWSER, once that one passed the pins ([EngineSignIns] `look`). */
const OPAQUE_CLAUDE_PAGE = /^https:\/\/claude\.ai\/oauth\/authorize\?z-[A-Za-z0-9_-]{43}$/

/** Where an engine's page came from: the one its login printed, or the localhost one Claude Code handed BROWSER. */
export type SignInPageFrom = 'printed' | 'browser'

/** Where a page returns: exactly one of [urls], or [path] on this machine (`localhost` or `127.0.0.1`) at one of
 *  [ports], at any port when it names none. */
type SignInReturn = { urls: readonly string[] } | { path: string; ports?: readonly number[] }
interface SignInPin { client: string; returns: Partial<Record<SignInPageFrom, SignInReturn>> }

/** Each engine's own login, which its page must be for: its OAuth `client`, and where each page it gives `returns`, by
 *  where the page came from. Read from mixed output, or (Claude's) whatever BROWSER was handed, another program's
 *  page on the engine's own host, for a client or a redirect of its own, would sign the person in to that program, or have
 *  the phone's code replayed to the port where it waits (#5390, #5411). engineSignIn.spec.ts pins these values.
 *
 *  Claude Code's: from Claude Code 2.1.347 (same in 2.1.340–2.1.347), read as plain text in its executable's string table:
 *  its OAuth `CLIENT_ID`, and its `MANUAL_REDIRECT_URL`, Claude's code page, where the page it prints for a browser
 *  elsewhere returns: platform.claude.com's. Harness installs the latest Claude Code with no minimum for sign-in, so an
 *  older one prints its page too: read by string search of each version's npm tarball, nothing run, 1.0.100, 2.0.0,
 *  2.1.0, 2.1.4 and 2.1.6 print claude.ai's or console.anthropic.com's page for the same client, returning to
 *  console.anthropic.com's code page; 2.1.7, 2.1.9, 2.1.21, 2.1.47, 2.1.100, 2.1.200, 2.1.287 and 2.1.340–2.1.347 only
 *  claude.com's or platform.claude.com's, returning to platform.claude.com's, and none carries console.anthropic.com's.
 *  The page it hands BROWSER returns to its login on this machine, at a port it picks, on `/callback`
 *  (the pages caught on Harness OS, #4645). A Claude Code set to another client or OAuth host (`CLAUDE_CODE_OAUTH_CLIENT_ID`,
 *  `CLAUDE_CODE_CUSTOM_OAUTH_URL`) is refused, as a Codex set to another issuer is.
 *  Codex's: from Codex's source at rust-v0.177.4, the release Harness installs: its client,
 *  `codex-rs/login/src/auth/manager.rs` `CLIENT_ID`, and its login server on this machine,
 *  `http://127.0.0.1:{port}/auth/callback` (`server.rs:197`), at `server.rs:79` `DEFAULT_PORT` or, that one taken, `:81`
 *  `FALLBACK_PORT`, "the registered fallback port" (`bind_server`, :641-690). */
export const SIGN_IN_PINS = {
  claude: {
    client: '9d1c250a-e61b-44d9-88ed-5944d1962f5e',
    returns: {
      printed: { urls: ['https://platform.claude.com/oauth/code/callback', 'https://console.anthropic.com/oauth/code/callback'] },
      browser: { path: '/callback' },
    },
  },
  codex: { client: 'app_EMoamEEZ73f0CkXaXp7hrann', returns: { printed: { path: '/auth/callback', ports: [1455, 1457] } } },
} as const satisfies Record<SignInEngine, SignInPin>

/** Which check refused a page: its characters or its reading as a URL (`form`), its scheme, its host, its path, a
 *  fragment, its client or its redirect. The log names it, never the page, so a page Claude Code or Codex changed is told
 *  from another program's (#5411). `unconfirmed`: Claude's opaque page beside a page from BROWSER that is not a localhost
 *  one (#5460); with no page from BROWSER at all, nothing is refused ([EngineSignIns] `look`, #5844). */
export type SignInRefusal = 'form' | 'scheme' | 'host' | 'path' | 'fragment' | 'client' | 'redirect' | 'unconfirmed'

/** [page] as the phone is sent it, when it is [engine]'s own sign-in page, else the check that refused it. Each is read
 *  from the engine's mixed output, so another program's line can be caught there, or, Claude's, is whatever
 *  BROWSER was handed; the phone opens it: only the engine's own hosts' sign-in page passes, for the engine's own login as
 *  its page from [from] is ([SIGN_IN_PINS]; [ports]: Codex's login server's in place of its pin's, set by a test alone)
 *  (#5366, #5385, #5390, #5411). The phone parses it again with Dart's reader, so it is sent the page as checked here
 *  (WHATWG's `href`), never the engine's text, and only a page whose host a strict RFC 3986 reading gives too: printable
 *  ASCII, no backslash (`https://claude.com\@evil.example/` is claude.com here and evil.example to Dart), no userinfo, no
 *  port, and its authority as written is its host (`claude%2Ecom` is decoded here). */
export function signInPage(engine: SignInEngine, page: string, from: SignInPageFrom, ports?: readonly number[]):
  { page: string } | { refused: SignInRefusal } {
  if (!/^[\x21-\x7e]+$/.test(page) || page.includes('\\')) return { refused: 'form' }
  let url: URL
  try { url = new URL(page) } catch { return { refused: 'form' } }
  if (url.protocol !== 'https:') return { refused: 'scheme' }
  const authority = /^https:\/\/([^/?#]*)/i.exec(page)?.[1]?.toLowerCase()
  if (authority !== url.host || !SIGN_IN_HOSTS[engine].has(url.hostname) || url.username || url.password || url.port) {
    return { refused: 'host' }
  }
  if (!url.pathname.endsWith('/oauth/authorize')) return { refused: 'path' }
  // No engine's page has one, and a reader of the page may take what follows `#` otherwise.
  if (page.includes('#')) return { refused: 'fragment' }
  // Its client and its redirect are each given once, by their exact names, so no reader of the page takes a second one,
  // nor one whose name differs in case alone (`Client_ID`); a name written `client%5Fid` is read as `client_id` here.
  const once = (name: string): string | null => {
    const [first, ...more] = [...url.searchParams].filter(([key]) => key.toLowerCase() === name)
    return first?.[0] === name && !more.length ? first[1] : null
  }
  const pin: SignInPin = SIGN_IN_PINS[engine], returns = pin.returns[from], redirect = once('redirect_uri')
  if (once('client_id') !== pin.client) return { refused: 'client' }
  if (!returns || redirect === null) return { refused: 'redirect' }
  if ('urls' in returns) return returns.urls.includes(redirect) ? { page: url.href } : { refused: 'redirect' }
  const loopback = loopbackRedirectOf(url.href)
  return loopback && loopback.pathname === returns.path && (!returns.ports || (ports ?? returns.ports).includes(Number(loopback.port)))
    ? { page: url.href } : { refused: 'redirect' }
}

/** [printed], an engine's printed page, as the daemon takes it: put through [signInPage], or Claude Code's opaque page in
 *  its exact form ([OPAQUE_CLAUDE_PAGE]), taken but `opaque`: it names no login, so it is sent only beside the page BROWSER
 *  was handed, once that one passed ([EngineSignIns] `look`) (#5460). The weekly pin guard reads pages through it too
 *  (scripts/lib/signInPins.ts, #5412). */
export function printedPage(engine: SignInEngine, printed: string, ports?: readonly number[]):
  { page: string; opaque: boolean } | { refused: SignInRefusal } {
  if (engine === 'claude' && OPAQUE_CLAUDE_PAGE.test(printed)) return { page: printed, opaque: true }
  const checked = signInPage(engine, printed, 'printed', ports)
  return 'refused' in checked ? checked : { page: checked.page, opaque: false }
}

/** Where [page] returns to on this machine: its `http://localhost:PORT/…` redirect, or null for any other page. */
export function loopbackRedirectOf(page: string): URL | null {
  try {
    const redirect = new URL(new URL(page).searchParams.get('redirect_uri') ?? '')
    return redirect.protocol === 'http:' && (redirect.hostname === 'localhost' || redirect.hostname === '127.0.0.1') && redirect.port
      ? redirect : null
  } catch {
    return null
  }
}

/** [engine]'s executable here, by its full path: as a launch finds it, on the PATH of the person's shell too
 *  (lib/enginePath.ts). On Windows where Harness installs it first (lib/engineInstall.ts), else the PATH's: each
 *  path is looked for as a launch looks for it (kit/launchExecutable.ts): its `.exe`, or npm's `.cmd` shim, never the sh
 *  script npm writes beside the shim, which nothing on Windows runs; and past a Store app's alias, which is no engine
 *  (lib/windows/storeAppAlias.ts). There an engine found nowhere is not installed: never its bare name, which `spawn`
 *  looks for in the working folder before the PATH (docs/windows-rules.md; #5390). Elsewhere the same, but that a shell
 *  which said nothing is told as that: the engine may be on its PATH. */
export function engineExecutable(engine: SignInEngine, exists: (path: string) => boolean = executable): string {
  if (process.platform !== 'win32') {
    const program = engineProgram(engine)
    if (!program) throw new EngineSignInLine(isShellUnread() ? 'shellNotRead' : `${engine}NotInstalled`)
    return program
  }
  const recipe = engineInstallRecipe(engine)
  const installed = recipe ? engineInstallPaths(recipe, accountHome()).flatMap(windowsPrograms) : []
  const found = [...installed, ...windowsLaunchCandidates(engine)].find((path) => exists(path) && notStoreAppAlias(path))
  if (!found) throw new EngineSignInLine(`${engine}NotInstalled`)
  return found
}

function executable(path: string): boolean {
  try { accessSync(path, constants.X_OK); return true } catch { return false }
}

/** A login under way: its process, how it is ended ([endLogin]), and for Claude Code, the localhost page its BROWSER
 *  wrote (#5390, #5460). `opens`: it opens its page in this computer's browser by itself. `end` answers for one that is
 *  asked to end ([endCodex]): whether it did. */
export interface EngineLogin {
  child: ChildProcess; end: () => void | Promise<boolean>; page?: () => string | null; done: () => void; opens?: true
}

/** Where a login signs in: an added account's folder, as it was linked. `device`: by Codex's one-time code. */
export interface LoginAt { home: string; device?: true }

/** What names [home] to [engine]: the very text it was linked by, as a launch gives it, since Claude Code names its saved
 *  login by that text. Nothing for System default. */
const folderEnvironment = (engine: SignInEngine, home: string | undefined): NodeJS.ProcessEnv | undefined =>
  home === undefined ? undefined : { [engine === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME']: home }

/** How long a Codex that is asked to end has. */
const CODEX_ENDS_MS = 5_000

/** Asks [child], a Codex login, to end, and answers once it has: true; or false once it was killed for not doing so in
 *  time. From npm it is a wrapper whose child is the login: a SIGKILL ended the wrapper alone, and the login went on, its
 *  port held, and signed the account in after a cancel. SIGTERM is what the wrapper passes on (@openai/codex 0.179.0's
 *  bin/codex.js). `close` comes once nothing holds the login's output, so its child is gone too (#5661). */
const endCodex = (child: ChildProcess): Promise<boolean> => new Promise((answer) => {
  const late = setTimeout(() => {
    child.kill('SIGKILL')
    answer(false)
  }, CODEX_ENDS_MS)
  child.once('close', () => {
    clearTimeout(late)
    answer(true)
  })
  child.kill('SIGTERM')
})

/** Ends [child], a login of [engine] that runs. Claude Code's is one process from npm too, as its install puts the program
 *  itself in place (@anthropic-ai/claude-code 2.1.352). On Windows a kill is TerminateProcess of that one process, and the
 *  job Node starts it in holds it alone (docs/windows-rules.md): what it started, an engine's own program behind a wrapper
 *  (npm's codex.js runs codex.exe), with its login server on 127.0.0.1, ends with it only where that wrapper ties it so. So
 *  its whole tree is ended (lib/windows/endChildTree.ts), as a launch's engine is (lib/ptyHostBackend.ts `signalProcess`). */
function endLogin(engine: SignInEngine, child: ChildProcess): void | Promise<boolean> {
  if (process.platform === 'win32') void endChildTree(child)
  else if (engine === 'codex') return endCodex(child)
  else child.kill('SIGKILL')
}

/** Who the person signs in to, for what is said to them. */
const ACCOUNT: Record<SignInEngine, string> = { claude: 'Claude', codex: 'ChatGPT' }

/** The engine sign-in's area: a refused page, a login that ended unsigned, one that could not start, and an engine not
 *  here, by its engine. Never the login's own output, which mixes in other programs' words (#5366), nor an error's
 *  (#5390). */
type EngineSignInLineKind = `${SignInEngine}${'PageRefused' | 'NotStarted' | 'NotInstalled'}` | SignInEngine | 'claudeNoPage' | 'shellNotRead'
const ENGINE_SIGN_IN_LINES: KnownLines<EngineSignInLineKind> = {
  claudePageRefused: 'That sign-in page isn\'t Claude\'s. Try again.',
  codexPageRefused: 'That sign-in page isn\'t Codex\'s. Try again.',
  claudeNoPage: 'Claude Code did not open its sign-in page. Try again.',
  claude: 'Claude did not take it. Try again.',
  codex: 'Codex did not take it. Try again.',
  claudeNotStarted: 'Harness can\'t start Claude Code on this computer.',
  codexNotStarted: 'Harness can\'t start Codex on this computer.',
  claudeNotInstalled: 'Claude Code isn\'t installed on this computer.',
  codexNotInstalled: 'Codex isn\'t installed on this computer.',
  shellNotRead: 'Couldn\'t read your shell\'s setup. Try again.',
}

/** The person's shell said nothing, and an engine may be on its PATH alone. */
export const SHELL_NOT_READ = { error: 'SHELL_NOT_READ', detail: lineOf(ENGINE_SIGN_IN_LINES, 'shellNotRead') }

/** A line of the engine sign-in's own, thrown: its words are only ever the area's table's (#5378). */
export class EngineSignInLine extends KnownLine<EngineSignInLineKind> {
  constructor(kind: EngineSignInLineKind) {
    super(ENGINE_SIGN_IN_LINES, kind)
    this.name = 'EngineSignInLine'
  }
}

interface Job {
  id: string; engine: SignInEngine; home: string | undefined; login: EngineLogin; output: string; result: Json; timer: NodeJS.Timeout
  codeUrl: string | null; codeAt: number
  /** Its printed page is Claude's opaque one ([OPAQUE_CLAUDE_PAGE]): sent only once BROWSER's page passed. */
  opaque: boolean
  /** Its 60 s: null once they are over, and for Codex. */
  renews: AwakeTimeout | null
  /** Its 5 minutes, beside another or past its 15. */
  rest?: AwakeTimeout
  /** It signed in, and the accounts were asked whose its login is: its sheet reads their answer, whatever began since. */
  asked?: true
  /** Its process ended, was ended here, or could not start. */
  over: boolean
  /** It was asked to end here: settled once it is gone, or was killed. */
  ending?: Promise<void>
  /** Nobody is at it any more: no `Try again` comes. */
  left?: true
  /** The redirect's replay failed or timed out: the login's own exit says whether it took all the same. */
  undelivered?: boolean
  /** Why it was ended here, or asked to end (a cancel, Try again), the first reason only: what it is counted as, unless
   *  it signs in all the same. */
  end?: SignInEnd
  /** Counted already, or never to be: its account was removed ([EngineSignIns.endAll]). */
  counted?: true
}

const NOT_DELIVERED: Json = { error: 'NOT_DELIVERED', detail: 'The engine on this computer did not take the sign-in. Try again.' }
const BUSY: Json = { error: 'SIGN_IN_BUSY', detail: 'Too many sign-ins. Try again in a minute.' }
const CANCELLED: Json = { ok: true, state: 'cancelled' }
/** A login another added account has already (#5899). */
const ALREADY_ADDED: Json = { error: 'ALREADY_ADDED', detail: 'This account is already added.' }

/** How the last sign-in into an account's folder stands. `running`: its process, or one it started, is there still.
 *  `ended`: not signed in, and somebody may try again; `left`: nobody will. */
export type SignInStands = 'none' | 'running' | 'done' | 'ended' | 'left'
/** How a sign-in ended, as it is counted (#5944): once a sign-in, never a poll, a read or a refusal before it started. */
export type SignInEnd = 'done' | 'failed' | 'refused' | 'expired' | 'cancelled' | 'not_started' | 'already_added'
/** Of so many folders it is kept how their last one ended: twice the accounts there can be. */
const STOOD_MAX = 128

const awake = (then: () => void, ms: number): AwakeTimeout => awakeTimeout(then, ms, { tickMs: 1_000 })
/** One that a signal ended has no exit code. `over` alone is not enough: it waits for the output's end. */
const runs = ({ over, login: { child } }: Job): boolean => !over && child.exitCode === null && child.signalCode === null
/** A Claude Code whose sign-in is being taken: it stays so until its process ends. */
const beingTaken = ({ engine, result }: Job): boolean => engine === 'claude' && result.state === 'checking'
/** It stays so however its process ends, unless that says it is signed in: its browser finished it all the same. */
const cancelled = ({ result }: Job): boolean => result === CANCELLED

/** How long after its printed page Claude's localhost one may still be on its way from BROWSER. */
export const LOCAL_PAGE_WAIT_MS = 3_000
/** How long the opaque page waits for it: never sent alone, it has no code page to fall back on. Claude Code 2.1.353 on a
 *  MacBook Pro handed BROWSER its page 3.6 s after printing the opaque one (#5844). */
export const OPAQUE_PAGE_WAIT_MS = 30_000

/** What a request for an account does with a sign-in. One with none of these asks how the last one stands. */
const DOES = ['operationId', 'start', 'callback', 'code', 'device', 'cancel'] as const

export class EngineSignIns {
  private job: Job | null = null
  /** Those replaced and not ended, or [Job.asked], by their operation ids. */
  private readonly beside = new Map<string, Job>()
  /** Every one until it closes, those ended here too: what a login started can outlive it ([endCodex]). */
  private readonly unclosed = new Set<Job>()
  /** How the last one into each account's folder ended, the newest last. */
  private readonly stood = new Map<string, SignInStands>()
  /** The folders whose sign-in ended well and whose login the accounts are asked about: running until they answer. */
  private readonly checking = new Set<string>()
  constructor(
    private readonly start: (engine: SignInEngine, at?: LoginAt) => EngineLogin = (engine, at) => startEngineLogin(engine, undefined, at),
    private readonly replay: (url: string) => Promise<number> = loopbackGet,
    private readonly now: () => number = Date.now,
    /** What finishing the engine's own first-run screens records, once it is signed in. [environment]: an account's. */
    private readonly firstRun: (engine: SignInEngine, environment?: NodeJS.ProcessEnv) => void = finishFirstRun,
    /** The folder trust recorded for the harness's own folder, once it is signed in. [environment]: an account's. */
    private readonly trust: (engine: SignInEngine, folder: string, environment?: NodeJS.ProcessEnv) => void = trustHarnessFolder,
    private readonly log: (line: string) => void = (line) => console.log(line),
    /** Codex's login server's ports in place of its pin's ([SIGN_IN_PINS]): set by a test alone, whose fake listens where
     *  nothing else on the computer does, as another login may hold Codex's own two. */
    private readonly codexPorts?: readonly number[],
    /** Told once how each sign-in ended, by its engine alone (#5944). */
    private readonly ended: (engine: SignInEngine, end: SignInEnd) => void = () => {},
  ) {}

  /** `engine_sign_in` {operationId, engine, callback?, code?, cancel?, folder?}: starts the sign-in of [engine] under a
   *  new id; hands it the redirect the phone caught ([callback]) or the code Claude's page showed ([code]), or cancels it
   *  ([cancel]), which starts none; answers how it goes: `starting`, `page` with its `url` (and `codeUrl`), `checking`,
   *  `done`, `cancelled`, or an error. Once `done`, [folder], the harness's own folder, is trusted where Harness made it
   *  ([trustHarnessFolder]).
   *
   *  For an added account, {operationId, account, start?, device?, …}, with no engine: [account] is the folder its id
   *  stands for now, and only `start: true` starts a sign-in, with `device: true` Codex's by its one-time code. Its `page`
   *  says `opened` when the login opened it here itself, and `userCode`, the code to enter there. {account, cancel: true}
   *  alone, for one about to be signed out, ends every sign-in into that folder ([endAll]); {account} alone is answered how
   *  the last one stands ([SignInStands]). A `cancel` with `left: true` is from who won't try again. */
  async read(input: Json, account?: { engine: SignInEngine; home: string }): Promise<Json> {
    // Refused as an older Harness refuses it, which knows no account; and beside an engine, which that one would sign out.
    if (input.account !== undefined && (!account || input.engine !== undefined)) return { error: 'INVALID_REQUEST' }
    const engine = account?.engine ?? input.engine
    if (engine !== 'claude' && engine !== 'codex') return { error: 'INVALID_REQUEST' }
    const answer = await this.answer(input, engine, account?.home)
    if (answer.state === 'done' && typeof input.folder === 'string') {
      // Never a reason to fail a sign-in that took: the engine then asks, as it would have.
      try { this.trust(engine, input.folder, folderEnvironment(engine, account?.home)) } catch { /* the engine asks */ }
    }
    return answer
  }

  /** How the sign-in [operationId] into [home] ended, once it has: what its sheet reads after its folder was taken away, as one
   *  signed in as an account already added is (#5899). Null while it runs or is asked about, and for one not here. */
  endOf(operationId: string, engine: SignInEngine, home: string): Json | null {
    const id = `${operationId} ${engine} ${home}`, job = this.job?.id === id ? this.job : this.beside.get(id)
    return job && !this.unclosed.has(job) && job.result.state !== 'checking' ? job.result : null
  }

  private async answer(input: Json, engine: SignInEngine, home: string | undefined): Promise<Json> {
    // `firstRun`: the engine is signed in already, and a harness started before still waits on its first-run screens
    // (MSI, 2026-11-26: signed in from the phone, the app gone before it started the harness again). Recorded as
    // finishing them would, for the phone to start it again past them.
    if (input.firstRun === true) {
      try { this.firstRun(engine, folderEnvironment(engine, home)) } catch { return { error: 'FIRST_RUN_UNRECORDED', detail: 'Could not finish the setup on this computer.' } }
      return { ok: true, state: 'done' }
    }
    if (home !== undefined && input.cancel === true && input.operationId === undefined) return this.endAll(engine, home)
    if (home !== undefined && DOES.every((field) => input[field] === undefined)) return { ok: true, state: this.stands(home) }
    if (typeof input.operationId !== 'string' || !OPERATION_ID.test(input.operationId)) return { error: 'INVALID_REQUEST' }
    // An account's is found by its own requests alone, and no other's: a redirect or a code goes to no other login. No
    // operation id has a space.
    const id = home === undefined ? input.operationId : `${input.operationId} ${engine} ${home}`
    let job = this.job?.id === id ? this.job : this.beside.get(id)
    if (input.cancel === true) return job ? this.cancel(job, input.left === true) : CANCELLED
    if (!job) {
      // A redirect or a code for a sign-in no longer here (stopped as this computer's connection dropped): a new one would
      // never take it, so the phone is told to open the sign-in page again. For an account, so is all but a start.
      if (typeof input.callback === 'string' || typeof input.code === 'string' || (home !== undefined && input.start !== true)) {
        return { error: 'SIGN_IN_EXPIRED', detail: `The sign-in stopped on this computer. Open ${ACCOUNT[engine]}'s page again.` }
      }
      // Refused, never started as the other login: that one signs the account out too, and opens a page here.
      if (input.device !== undefined && (input.device !== true || home === undefined || engine !== 'codex')) return { error: 'INVALID_REQUEST' }
      if (!this.replace()) return BUSY
      const at: LoginAt | undefined = home === undefined ? undefined : input.device === true ? { home, device: true } : { home }
      try { job = this.job = this.begin(id, engine, at) } catch (error) {
        // An engine found nowhere, or a shell not read, its own line ([engineExecutable]); else a login Windows cannot start as
        // asked (lib/windows/launch.ts), or a batch file `spawn` refuses at once (EINVAL): a fixed line, as the error's
        // words name the program in the person's profile. The log names its kind (#5390).
        const { line, kind } = shownLine(error, lineOf(ENGINE_SIGN_IN_LINES, `${engine}NotStarted`))
        this.log(`[engine-sign-in] ${engine} · not started · ${kind}`)
        this.ended(engine, 'not_started')
        if (kind === 'shellNotRead') return SHELL_NOT_READ
        return { error: error instanceof KnownLine ? 'ENGINE_UNAVAILABLE' : 'ENGINE_LAUNCH_REFUSED', detail: line }
      }
    }
    this.look(job)
    if (job.result.state !== 'page') return job.result
    if (typeof input.callback === 'string') {
      const expected = loopbackRedirectOf(String(job.result.url))
      let caught: URL | null = null
      try { caught = new URL(input.callback) } catch { /* answered below */ }
      // Only to the port and path the login is waiting on: the phone must not reach any other port of this machine.
      if (!expected || !caught || caught.protocol !== 'http:' || caught.port !== expected.port || caught.pathname !== expected.pathname) {
        return { error: 'NOT_EXPECTED', detail: 'That sign-in is not the one this computer is waiting for. Try again.' }
      }
      job.result = { ok: true, state: 'checking' }
      try {
        await this.replay(`http://127.0.0.1:${expected.port}${caught.pathname}${caught.search}`)
      } catch {
        // A token exchange slower than the replay's wait still signs in: while the login runs, its exit decides. One
        // already gone did not take it.
        job.undelivered = true
        if (job.login.child.exitCode !== null && job.result.state === 'checking') job.result = NOT_DELIVERED
      }
      return job.result
    }
    if (typeof input.code === 'string' && input.code.trim()) {
      job.login.child.stdin?.write(`${input.code.trim()}\n`)
      job.result = { ok: true, state: 'checking' }
    }
    return job.result
  }

  /** Puts the current one beside, or ends it, for a new one to start. False, with nothing changed, when it would go beside
   *  and there is no room. */
  private replace(): boolean {
    const job = this.job
    if (job && runs(job) && (job.renews || beingTaken(job))) {
      const others = [...this.beside.values()]
      for (const other of others) if (!runs(other) && !other.asked) this.end(other)
      if (others.filter(runs).length >= MAX_BESIDE) return false
      this.putBeside(job)
    } else if (job?.asked) this.putBeside(job)
    else if (job) this.end(job)
    if (job) job.end ??= 'cancelled'
    this.job = null
    return true
  }

  /** Beside another for 5 minutes from now. */
  private putBeside(job: Job): void {
    clearTimeout(job.timer)
    job.rest?.cancel()
    job.rest = awake(() => this.end(job), BESIDE_MS)
    this.beside.set(job.id, job)
  }

  /** Cancels [job], unless it has ended or is being taken. Answers how it stands, once one asked to end is gone: what
   *  comes next, as the account's sign-out, finds no login of it at work. */
  private async cancel(job: Job, left: boolean): Promise<Json> {
    if (left) {
      job.left = true
      if (!this.unclosed.has(job) && job.result.state !== 'done') this.stoodAs(job, 'left')
    }
    if (!job.over && !beingTaken(job)) {
      job.result = CANCELLED
      job.end ??= 'cancelled'
      // Its 60 s are awake time, and its 15 minutes are not: spent by a sleep, they would end it at the wake.
      clearTimeout(job.timer)
      if (!job.renews) this.end(job)
    }
    await job.ending
    return job.result
  }

  private stands(home: string): SignInStands {
    const runs = this.checking.has(home) || [...this.unclosed].some((job) => job.home === home && job.login.child.pid !== undefined)
    return runs ? 'running' : this.stood.get(home) ?? 'none'
  }

  /** [job] signed in: an account's folder is kept, whatever the replay of its redirect said on the way. */
  private signedIn(job: Job, engine: SignInEngine, at: LoginAt | undefined, counts: (end: SignInEnd) => void): void {
    // Before anyone hears of it: what its engine says of the folder later may be wrong, as with a locked keychain (#5798).
    if (at) try { isAdded(at.home) } catch { /* `done` says it too, while this process lives */ }
    this.stoodAs(job, 'done')
    counts('done')
    // The harness waiting on its first-run screens starts again past them (the phone restarts it).
    try { this.firstRun(engine, folderEnvironment(engine, at?.home)) } catch { /* its screens ask, as before */ }
    job.result = { ok: true, state: 'done' }
  }

  /** Keeps how [job], a sign-in into an account's folder, ended, and tells that it did, System default's too. */
  private stoodAs({ home, engine }: Job, how: SignInStands): void {
    if (home !== undefined) {
      this.stood.delete(home)
      this.stood.set(home, how)
      if (this.stood.size > STOOD_MAX) this.stood.delete(this.stood.keys().next().value!)
    }
    signInOver(home ?? null, how === 'done', engine)
  }

  /** Ends every sign-in into [home] at once, a Claude Code in its 60 s or being taken too: that folder is signed out next,
   *  and one left running would sign it in again. So it answers only once their processes are gone. */
  private async endAll(engine: SignInEngine, home: string): Promise<Json> {
    const jobs = [...this.unclosed].filter((job) => job.engine === engine && job.home === home && job.login.child.pid !== undefined)
    await Promise.all(jobs.map((job) => {
      const closed = new Promise<void>((resolve) => { job.login.child.once('close', () => resolve()) })
      // Ended by the account's removal, it counts nothing: the person removed the account, not the sign-in. One they
      // cancelled or tried again before, which runs on in its 60 s or beside, keeps that count (#5944).
      if (!job.over) {
        job.result = CANCELLED
        if (!job.end) job.counted = true
      }
      this.end(job)
      return closed
    }))
    // A folder by that name may be another account's next.
    this.stood.delete(home)
    return CANCELLED
  }

  /** Ends [job], which is then no longer beside. */
  private end(job: Job): void {
    clearTimeout(job.timer)
    job.renews?.cancel()
    job.rest?.cancel()
    this.beside.delete(job.id)
    if (job.over) return
    const ending = runs(job) ? job.login.end() : undefined
    job.output = ''
    if (ending) job.ending = ending.then((ended) => { if (!ended) this.log(`[engine-sign-in] ${job.engine} · did not end · killed`) })
    job.over = true
    job.login.done()
  }

  /** Claude's page once both are known: the localhost one its BROWSER wrote, else (an older Claude Code that opens none)
   *  the code page alone, never the opaque one, which names no login (#5460). Codex's is set as it is read ([begin]). */
  private look(job: Job): void {
    if (job.result.state !== 'starting' || !job.codeUrl) return
    const local = job.login.page?.() ?? null
    // With no BROWSER, no localhost page is on its way, and the code page is not held back for one (#5390).
    if (!local && job.login.page && this.now() - job.codeAt < (job.opaque ? OPAQUE_PAGE_WAIT_MS : LOCAL_PAGE_WAIT_MS)) return
    // Nothing was refused when no page came: the person is not sent looking for a wrong one (#5844).
    if (!local && job.opaque) {
      this.end(job)
      job.end ??= 'refused'
      job.result = { error: 'SIGN_IN_FAILED', detail: lineOf(ENGINE_SIGN_IN_LINES, 'claudeNoPage') }
      this.log('[engine-sign-in] claude · no page from BROWSER')
      return
    }
    // The phone opens the localhost page first, so it is checked and sent as the printed one is (#5366).
    const checked = local && loopbackRedirectOf(local) ? signInPage('claude', local, 'browser')
      : job.opaque ? { refused: 'unconfirmed' as const } : { page: job.codeUrl }
    if ('refused' in checked) return this.refuse(job, checked.refused)
    job.result = { ok: true, state: 'page', url: checked.page, codeUrl: job.codeUrl }
  }

  /** Ends [job], whose page is not its engine's, with a fixed line: never the page itself, which is another program's
   *  words (#5366). The log names the engine and the check that refused it alone (#5411). */
  private refuse(job: Job, reason: SignInRefusal): void {
    this.end(job)
    job.end ??= 'refused'
    job.result = { error: 'SIGN_IN_FAILED', detail: lineOf(ENGINE_SIGN_IN_LINES, `${job.engine}PageRefused`) }
    this.log(`[engine-sign-in] ${job.engine} · page refused · ${reason}`)
  }

  private begin(id: string, engine: SignInEngine, at: LoginAt | undefined): Job {
    const login = at ? this.start(engine, at) : this.start(engine)
    const { child } = login
    const expire = (): void => {
      this.end(job)
      job.end ??= 'expired'
      job.result = { error: 'SIGN_IN_EXPIRED', detail: 'The sign-in took too long. Try again.' }
    }
    const job: Job = { id, engine, home: at?.home, login, output: '', codeUrl: null, codeAt: 0, opaque: false, result: { ok: true, state: 'starting' }, over: false,
      timer: setTimeout(() => {
        if (beingTaken(job)) job.rest = awake(expire, BESIDE_MS)
        else expire()
      }, ENGINE_SIGN_IN_MS),
      renews: engine === 'codex' ? null : awake(() => {
        job.renews = null
        if ((this.beside.has(id) || cancelled(job)) && !beingTaken(job)) this.end(job)
      }, RENEWS_MS) }
    this.unclosed.add(job)
    const ended = (): void => {
      job.over = true
      job.output = ''
      clearTimeout(job.timer)
      job.renews?.cancel()
      // One beside answers under its id until its 5 minutes are over.
      if (!this.beside.has(id)) job.rest?.cancel()
      login.done()
    }
    const counts = (end: SignInEnd): void => {
      if (job.counted) return
      job.counted = true
      this.ended(engine, end)
    }
    const read = (chunk: Buffer): void => {
      // Over, its output is let go: a one-time code is in there.
      if (job.over) return
      if (job.output.length < MAX_OUTPUT) job.output += chunk.toString('utf8')
      if (job.codeUrl || job.result.state !== 'starting') return
      if (at?.device) {
        const given = deviceSignInOf(job.output)
        if (!given) return
        if ('refused' in given) return this.refuse(job, given.refused)
        job.result = { ok: true, state: 'page', url: given.page, codeUrl: null, userCode: given.code }
        return
      }
      const printed = printedPageIn(engine, job.output)
      if (!printed) return
      // Claude's opaque page, in its exact form alone: held until BROWSER's page passes ([look]) (#5460).
      const checked = printedPage(engine, printed, this.codexPorts)
      if ('refused' in checked) return this.refuse(job, checked.refused)
      // Codex's is its localhost page, its only one (#5390).
      if (engine === 'codex') {
        job.result = { ok: true, state: 'page', url: checked.page, codeUrl: null, ...(at && login.opens ? { opened: true } : {}) }
        return
      }
      job.codeUrl = checked.page
      job.opaque = checked.opaque
      job.codeAt = this.now()
    }
    child.stdout?.on('data', read)
    child.stderr?.on('data', read)
    child.stdin?.on('error', () => { /* it exited before reading the code */ })
    child.on('error', () => {
      ended()
      // Nothing was started, so nothing closes.
      if (child.pid === undefined) {
        this.stoodAs(job, job.left ? 'left' : 'ended')
        counts(job.end ?? 'not_started')
      }
      if (cancelled(job)) return
      job.result = { error: 'ENGINE_UNAVAILABLE', detail: lineOf(ENGINE_SIGN_IN_LINES, `${engine}NotStarted`) }
    })
    child.on('close', (status) => {
      this.unclosed.delete(job)
      ended()
      // Asked to end, it says nothing of the sign-in: npm's wrapper of Codex 0.160.0 then ends with 0 (#5661).
      const signedIn = status === 0 && !job.ending, anothers = signedIn && at ? isAnothers() : null
      // A login another added account has already is not kept (#5899): asked first, the sign-in still running meanwhile.
      if (anothers && at) {
        this.checking.add(at.home)
        job.asked = true
        // Its 5 minutes anew: spent before its process ended, they could be over before the answer.
        if (this.job !== job) this.putBeside(job)
        job.result = { ok: true, state: 'checking' }
        void anothers(at.home).catch(() => false).then((refused) => {
          this.checking.delete(at.home)
          if (!refused) return this.signedIn(job, engine, at, counts)
          job.result = ALREADY_ADDED
          this.stoodAs(job, 'ended')
          counts('already_added')
          this.log(`[engine-sign-in] ${engine} · already added`)
        })
        return
      }
      // Signed in, whatever the replay of its redirect said on the way.
      if (signedIn) return this.signedIn(job, engine, at, counts)
      this.stoodAs(job, job.left ? 'left' : 'ended')
      // A non-zero exit, and a redirect not handed back, failed.
      counts(job.end ?? 'failed')
      if (job.ending) return
      if (job.result.error || cancelled(job)) return
      if (job.undelivered) { job.result = NOT_DELIVERED; return }
      // A fixed line, never its last line: the output mixes in other programs' words, which the phone would show as
      // the engine's (#5366). The exit code goes in the log.
      job.result = { error: 'SIGN_IN_FAILED', detail: lineOf(ENGINE_SIGN_IN_LINES, engine) }
      this.log(`[engine-sign-in] ${engine} did not take it · exit ${status}`)
    })
    return job
  }
}

/** What BROWSER is on Windows: a `.cmd` that writes the command line cmd.exe ran it by, never its arguments. Claude Code
 *  hands BROWSER its page, with `&` and `%` in it, quoted and escaped as its runtime does for cmd.exe (its npm builds:
 *  execa's cross-spawn, carets, and the page in quotes of its own); no batch reads such an argument safely, where
 *  `!CMDCMDLINE!`, read late, is never parsed. The page's own path is read before late reading is on, so a `!` in it stays.
 *  Written whole beside the page and moved in, as on Unix (#5385). [browserPageOf] takes the page out (#5460). */
const WINDOWS_BROWSER = [
  '@echo off',
  'setlocal DisableDelayedExpansion',
  'set "page=%HARNESS_SIGN_IN_PAGE%"',
  'setlocal EnableDelayedExpansion',
  '>"!page!.tmp" echo(!CMDCMDLINE!',
  'move /y "!page!.tmp" "!page!" >nul',
  '',
].join('\r\n')

/** The page a login handed BROWSER, from what BROWSER wrote: on Unix the page itself; on Windows the command line it was
 *  run by ([WINDOWS_BROWSER]), whose one URL it is, its carets (cmd.exe's escapes, never in a URL) taken out and up to the
 *  first space, quote or backslash, none of which a URL holds. None, or two, is no page: [signInPage] checks the one. */
export function browserPageOf(written: string, platform: NodeJS.Platform): string | null {
  if (platform !== 'win32') return written.trim() || null
  const pages = written.replaceAll('^', '').match(/https?:\/\/[^\s"\\]+/g) ?? []
  return pages.length === 1 ? pages[0]! : null
}

/** `claude auth login --claudeai`, or `codex login`, run as on [platform], its pages for the phone: each prints its own.
 *  Claude Code hands BROWSER its localhost page on every platform, so BROWSER is a script that only writes it down, and
 *  no browser opens on this computer (#5460). Codex opens its default browser on macOS and Windows, as it does when run
 *  by hand; on Linux, with no display passed and BROWSER set, none opens. Claude Code's input stays open for a code;
 *  Codex asks for none. Throws for a login that cannot start: the engine found nowhere, its own line
 *  ([engineExecutable]), `WindowsLaunchRefused` (lib/windows/launch.ts), or `spawn`'s EINVAL for a batch file. [at]: the
 *  account it signs in; System default when left out. By its one-time code Codex opens no page itself. */
export function startEngineLogin(engine: SignInEngine, platform: NodeJS.Platform = process.platform, at?: LoginAt): EngineLogin {
  const { WAYLAND_DISPLAY: _wayland, DISPLAY: _x11, ...env } = process.env
  const login = engine === 'claude' ? ['auth', 'login', '--claudeai'] : at?.device ? ['login', '--device-auth'] : ['login']
  // Run as a launch of the engine runs it (lib/windows/launch.ts): on Windows npm's `.cmd` shim as its script under node,
  // as `spawn` with no shell runs neither that shim nor the sh script beside it (#5390). Not by lib/engineProcess.ts
  // `startEngine`, though a login may renew: what that starts is untied and never ended, where a sign-in stays tied and is
  // ended on purpose (a refused page, a replaced sign-in, its time up; above).
  const program = engineExecutable(engine)
  const [file, ...args] = windowsEngineArgv(engine, [program, ...login])
  // Without what would take the sign-in's place: a key or another address the daemon was started with.
  // Windows takes a name in any letter case.
  const own = Object.fromEntries(Object.entries(env).filter(([name]) => !CLAUDE_ENV.includes(name.toUpperCase())))
  const environment = engineEnvironment(program, withShellNetwork(engine, own))
  // Hidden, as a launch starts its engine (lib/engineProcess.ts): the daemon has no console, so on Windows the login
  // would get one of its own, flashing up as the phone starts a sign-in (docs/windows-rules.md, rule 1). Node reads
  // windowsHide on Windows alone.
  const spawn = (browsing: NodeJS.ProcessEnv = {}): ChildProcess =>
    spawnTied(file!, args, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...environment, ...folderEnvironment(engine, at?.home), ...browsing }, windowsHide: true })
  // Claude Code reads BROWSER on every platform: its localhost page comes through it, the one its opaque printed page is
  // sent beside (#5460; 2.1.347 run with a throwaway home on macOS, its npm builds to 2.1.100 read: BROWSER on win32
  // too, else `rundll32`; on Linux xdg-open honours it with no display, #4645). Codex reads it on Linux alone, where it
  // keeps a browser from opening on this computer; its page is the one it printed. Other Unix (BSD), where Codex's
  // webbrowser crate reads it too, are not a Harness platform, and the printed page still works there (#5390).
  if (engine === 'codex' && platform !== 'linux') {
    const child = spawn()
    return { child, end: () => endLogin(engine, child), done: () => {}, ...(at?.device ? {} : { opens: true as const }) }
  }
  const folder = mkdtempSync(join(tmpdir(), `harness-${engine}-sign-in-`))
  const page = join(folder, 'page'), browser = join(folder, platform === 'win32' ? 'browser.cmd' : 'browser')
  // Never thrown: the timers that end a sign-in call it, and it would end the service, with the other sign-in (the tie).
  const done = (): void => { try { rmSync(folder, { recursive: true, force: true }) } catch { /* it stays in the temporary folder */ } }
  let child: ChildProcess
  try {
    // Written whole beside it and renamed in, so `page()` never reads a page cut short (#5385); `mv` by its path, as the
    // engine may run it with a search path of its own.
    writeFileSync(browser, platform === 'win32' ? WINDOWS_BROWSER
      : '#!/bin/sh\nprintf \'%s\\n\' "$1" > "$HARNESS_SIGN_IN_PAGE.tmp" && /bin/mv -f "$HARNESS_SIGN_IN_PAGE.tmp" "$HARNESS_SIGN_IN_PAGE"\n',
    { mode: 0o700 })
    child = spawn({ BROWSER: browser, HARNESS_SIGN_IN_PAGE: page })
  } catch (error) {
    // Refused as it starts (its script not written, or a start `spawn` refuses at once): no login is left to remove its
    // folder later (#5390).
    done()
    throw error
  }
  return {
    child,
    end: () => endLogin(engine, child),
    ...(engine === 'claude' ? { page: () => { try { return browserPageOf(readFileSync(page, 'utf8'), platform) } catch { return null } } } : {}),
    done,
  }
}

/** The program's own pages after its callback, followed as the phone's browser would. */
const FOLLOWED_PAGES = 3
/** The whole replay of a caught redirect, its pages included. */
const REPLAY_MS = 15_000

/** GET [url] on this machine: the login's own callback, which finishes it. A login that finishes on a page of its own,
 *  sent there by a redirect on the same port (Codex's callback answers 302 to its `/success`, and `codex login` ends only
 *  once a browser opens it), is followed there, as the phone's browser would have; nowhere else. The callback's status. */
async function loopbackGet(url: string): Promise<number> {
  // One wait for the whole replay, its redirects included, well inside the phone's 40 s for its answer: 20 s a page
  // let Codex's sign-in answer the phone after it gave up, which said "not reachable" over a sign-in that had taken
  // (MSI, 2026-11-26).
  const signal = AbortSignal.timeout(REPLAY_MS)
  const first = await fetch(url, { redirect: 'manual', signal })
  let answer = first, at = new URL(url)
  try {
    for (let page = 0; page < FOLLOWED_PAGES && answer.status >= 300 && answer.status < 400; page++) {
      const location = answer.headers.get('location')
      if (!location) break
      const next = new URL(location, at)
      if (next.protocol !== 'http:' || (next.hostname !== '127.0.0.1' && next.hostname !== 'localhost') || next.port !== at.port) break
      at = new URL(`http://127.0.0.1:${next.port}${next.pathname}${next.search}`)
      answer = await fetch(at, { redirect: 'manual', signal })
    }
  } catch {
    // The sign-in is the login's already; its exit says whether it took.
  }
  return first.status
}

/**
 * The folder trust a harness made on a computer where its engine had never run (MSI, 2026-11-26, after a factory reset):
 * its folder was trusted at its start only into a settings file already there (engines/kit/folderTrust.ts leaves a
 * missing one missing), so once signed in from Chat UI, Claude Code stopped at "Is this a project you trust?", which a
 * chat cannot show. Recorded here as its start would have, for the same folders only: one directly in the projects root,
 * where this daemon and the apps make the harnesses' folders, never one the person chose. The settings file is made
 * empty first when the engine has written none yet; the engine adds its own keys to it at its next start.
 */
export function trustHarnessFolder(engine: SignInEngine, folder: string, environment?: NodeJS.ProcessEnv): void {
  if (!isAbsolute(folder) || normalize(folder) !== folder || dirname(folder) !== projectsRoot(launchPersonalHome(environment))) return
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return
  const contract = launchContract(engine)?.trust
  if (!contract) return
  const file = join(launchHomeOf(contract.home, null, environment), contract.file)
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    try { writeFileSync(file, contract.format === 'json' ? '{}' : '', { mode: 0o600, flag: 'wx' }) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  recordTrustIn(contract, file, folder)
}

/**
 * Claude Code's "Welcome to Claude Code … Choose the text style" and its notes, the first time it runs on a machine:
 * finishing them writes `hasCompletedOnboarding: true` to `.claude.json` (in CLAUDE_CONFIG_DIR, else the home folder),
 * with the text style picked kept as `theme`. Recorded here as finishing them would, with Claude Code's own first choice,
 * once the person signed in from Chat UI, which cannot show those screens. Only ever adds: a file that is not an object,
 * or a key the person set already, stays as it is. Codex has no such screens.
 */
export function finishFirstRun(engine: SignInEngine, environment?: NodeJS.ProcessEnv): void {
  if (engine !== 'claude') return
  const file = join(launchHomeOf({ variable: 'CLAUDE_CONFIG_DIR', otherwise: 'home' }, null, environment), '.claude.json')
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    try {
      writeFileSync(file, JSON.stringify({ theme: 'dark', hasCompletedOnboarding: true }, null, 2), { mode: 0o600, flag: 'wx' })
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  let settings: unknown
  try { settings = JSON.parse(readFileSync(file, 'utf8')) } catch { return }
  if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) return
  const own = settings as Json
  if (own.hasCompletedOnboarding !== undefined && own.theme !== undefined) return
  replaceConfigFile(file, JSON.stringify({ theme: 'dark', hasCompletedOnboarding: true, ...own }, null, 2))
}
