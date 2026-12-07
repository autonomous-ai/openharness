/**
 * A tap on an agent outside Harness brings it forward (docs/specs/2026-11-13-device-claude-orca.md): its own pane, where
 * its app has a way in that asks for no new permission, and on macOS the app itself, by its bundle id; on Linux its window,
 * through the raise (linuxRaise.ts, docs/plans/2026-11-19-dial-linux-design.md § 2.1); on Windows the app by its bundle,
 * through Windows' raise (windowsRaise.ts, docs/plans/2026-11-19-dial-windows-design.md, part C), or a herdr client's
 * window by its process (docs/plans/2026-11-25-dial-herdr-windows-app-design.md). Here is only what every
 * app shares: each pane, and whether it comes before its app, instead of it or after it, is its adapter's (adapter.ts). Every
 * value of a tap came from a hook: a bundle is one of the apps below, a pane is checked by its adapter, and each command
 * runs with no shell, every value one argument. A pick in the dial's list of apps brings that app forward too
 * (docs/plans/2026-11-16-dial-pick-brings-app-design.md): the dial's word is only a key into the bundles below, or into
 * the raise's window classes.
 */
import { isAbsolute } from 'node:path'
import type { HostAdapter, Pane } from './adapter.js'
import { frontAppId } from './frontApp.js'
import { APP_BUNDLES, BUNDLE_APPS, HARNESS_BUNDLE, inCmux, inHerdr, WINDOWS_TERMINAL_BUNDLE } from './hostDetect.js'
import type { LinuxRaise } from './linuxRaise.js'
import { RUN_TIMEOUT_MS, type OrcaDeps } from './orca.js'
import type { WindowsRaise } from './windowsRaise.js'

/** Every app a tap brings forward. Alacritty and Windows Terminal are known by their bundle ids alone: no other hint names
 *  them. Only one of these ever reaches `open`, never a hint's own value. */
const BUNDLES: ReadonlySet<string> = new Set([...Object.values(APP_BUNDLES), 'org.alacritty', WINDOWS_TERMINAL_BUNDLE])
/** `open`'s own path, so no `open` earlier on PATH runs instead. */
const OPEN = '/usr/bin/open'

/** The `open` every command of the devices runs: `bin`, the raw `HARNESS_OPEN_BIN` (read in services/devices.ts), when it
 *  is an absolute path, else `OPEN`. It is for the end-to-end tests, whose harness points it at a fake that records its
 *  arguments and opens nothing (e2e/harness/daemon.ts). A relative one is never looked up on PATH. */
export function openPath(bin?: string): string {
  return bin && isAbsolute(bin) ? bin : OPEN
}

/** What a tap can open of an agent: its app, by bundle id, and its own pane in it. */
export interface OpenTarget {
  bundle?: string
  pane?: Pane
}

/** The bundle a tap brings forward: the app the agent's own window belongs to wins over its host's. An hc terminal's is
 *  Herdr's window, whatever bundle id the process that started Herdr Core handed down to it; a cmux terminal's is cmux,
 *  though it may carry Ghostty's, which cmux is built on. */
export function bundleOf(host: string, hints: Readonly<Record<string, string>>): string | undefined {
  if (inHerdr(hints)) return APP_BUNDLES.herdr
  if (inCmux(hints)) return APP_BUNDLES.cmux
  const own = hints.__CFBundleIdentifier
  return own && BUNDLES.has(own) ? own : APP_BUNDLES[host]
}

export interface OpenDeps {
  run: OrcaDeps['run']
  platform: NodeJS.Platform
  /** The apps whose pane a tap brings forward: a pane of any other is none. */
  adapters: readonly HostAdapter[]
  log(line: string): void
  /** The raw `HARNESS_OPEN_BIN` (openPath). */
  bin?: string
  /** Linux's way to bring a window forward, where macOS runs `open -b`; none on macOS. */
  raise?: LinuxRaise
  /** Windows' way to bring an app forward by its bundle, where macOS runs `open -b`; none elsewhere. */
  windows?: WindowsRaise
  /** An agent's window as the observed source knows it: its process and app (observed.ts windowOf), and `outer` when the
   *  process is the outer lookup's answer (the agent's multiplexer client, or on Windows the terminal holding herdr's),
   *  not the agent's own. */
  windowOf?(agentId: string): { pid?: number; app?: string; outer?: true } | undefined
  /** Called just before every `open -b`, Linux raise and Windows raise, and the focus of a pane that brings its app
   *  itself (tap 'instead'): the filter takes the next front report as the dial's, so the app it brought keeps tmux's
   *  or herdr's page (docs/plans/2026-11-26-dial-mux-host-pages-design.md § 6). `app` is the one its front report names,
   *  none for a window known by its process alone. */
  bringing?(app?: string): void
}

export function createOpenActions(deps: OpenDeps): {
  can(agentId: string, target: OpenTarget): boolean
  open(agentId: string, target: OpenTarget): Promise<boolean>
  /** Brings Harness Desktop forward, starting it when it is not running; there on macOS, and on Windows with a raise. */
  desktop?: () => Promise<boolean>
  /** Brings a picked app forward by its id; undefined when nothing ran. There on macOS, and on Linux and Windows with a
   *  raise. */
  bring?: (app: string) => Promise<'ok' | 'failed' | undefined>
} {
  const windows = deps.windows
  // Windows brings an app forward by its bundle, as macOS does: every path that takes a bundle takes it there too.
  const byBundle = deps.platform === 'darwin' || !!windows
  const raise = deps.raise
  const openBin = openPath(deps.bin)
  // The last pick wins, so the front app ends matching the dial's ring (spec decision 4): one bring runs at a time for
  // any app, and a later one takes the single waiting place, answering the one it replaces at once.
  let bringing = false
  let waiting: { pick: () => Promise<boolean>; answer(outcome: Promise<'ok' | 'failed' | undefined> | undefined): void } | undefined
  const dropWaiting = (): void => {
    waiting?.answer(undefined)
    waiting = undefined
  }

  // The target's pane, when the opener holds its adapter, which brings it forward before or instead of its app and can
  // here (the Claude app's link is macOS's). One that comes after its app is the source's to raise once the app came
  // (observed.ts focus).
  const paneOn = (target: OpenTarget): { adapter: HostAdapter; pane: Pane } | undefined => {
    const pane = target.pane
    const adapter = pane && deps.adapters.find((known) => known.id === pane.adapter)
    return adapter && adapter.tap !== 'after' && adapter.canFocus(pane) ? { adapter, pane } : undefined
  }
  // On Linux the agent's window as the observed source knows it, not its bundle: a bundle names only the host's app
  // there, none for an app learnt from the agent's parents. A row no process holds (an app's own store lists it) has no
  // window the source knows, so its app is the one its bundle names; without it a failed link brought nothing (X5).
  const windowFor = (agentId: string, target: OpenTarget): { pid?: number; app?: string } | undefined => {
    const window = deps.windowOf?.(agentId)
    if (window) return window
    const bundle = target.bundle
    return bundle !== undefined && Object.hasOwn(BUNDLE_APPS, bundle) ? { app: BUNDLE_APPS[bundle] } : undefined
  }
  // On Linux the agent's window, by its process or its app's class: the app the raise is handed (raiseWindow), as GNOME
  // raises by class alone.
  const can = (agentId: string, target: OpenTarget): boolean =>
    !!paneOn(target) || (byBundle && !!target.bundle) || !!raise?.ready({ agent: true, app: windowFor(agentId, target)?.app })
  // Harness Desktop is started by its launcher on Windows, never raised: a running one takes the launch over and comes
  // forward itself (windowsRaise.ts).
  const forward = async (bundle: string): Promise<boolean> => {
    deps.bringing?.(frontAppId(bundle))
    return windows
      ? bundle === HARNESS_BUNDLE ? windows.desktop() : windows.app(bundle)
      : (await deps.run(openBin, ['-b', bundle], RUN_TIMEOUT_MS)).code === 0
  }

  // herdr is no app: a pick of its page brings the app of the agent the dial lands on, Herdr.app's for a Herdr.app
  // terminal, by that agent's open (cableHost.ts pickLanded, docs/plans/2026-11-26-dial-mux-host-pages-design.md §5).
  const bundleFor = (app: string): string | undefined => {
    if (app === 'harness') return HARNESS_BUNDLE
    if (app === 'herdr') return undefined
    return Object.hasOwn(APP_BUNDLES, app) ? APP_BUNDLES[app] : undefined
  }
  // On Linux a pick raises its app's window by the app's class, which only a desktop found and the app's own row give:
  // a pick has no process. With neither, nothing runs and nothing is logged (herdr, whose agents have no window of their
  // own there, has no class).
  const pickOf = (app: string): (() => Promise<boolean>) | undefined => {
    if (raise) return raise.ready({ agent: false, app }) ? () => { deps.bringing?.(app); return raise.raise({ app }) } : undefined
    const bundle = bundleFor(app)
    return bundle ? () => forward(bundle) : undefined
  }

  // On Windows the window of the process herdr's lookup found holding the agent's client, in a terminal with no page
  // (Windows Terminal, Alacritty): only that answer's pid, never the agent's own, whose window is herdr's server's console.
  // No bundle names that terminal: a pane's hints are herdr's first client's, so only the lookup's app gives one
  // (observed.ts placeApp).
  const ownerWindow = (agentId: string): (() => Promise<boolean>) | undefined => {
    const window = windows && deps.windowOf?.(agentId)
    const pid = window?.outer ? window.pid : undefined
    return windows && pid !== undefined ? () => { deps.bringing?.(); return windows.window(pid) } : undefined
  }

  // Linux's raise brings forward the agent's window, where macOS brings its app: the window of [pid] when the pane's app
  // named the process holding it (a multiplexer's client its focus switched), else of the agent's own process.
  const raiseWindow = (linux: LinuxRaise, agentId: string, target: OpenTarget, pid?: number): Promise<boolean> => {
    const window = windowFor(agentId, target)
    deps.bringing?.(window?.app)
    return linux.raise({ pid: pid ?? window?.pid, app: window?.app })
  }

  async function bringNow(pick: () => Promise<boolean>): Promise<'ok' | 'failed'> {
    bringing = true
    try {
      return (await pick()) ? 'ok' : 'failed'
    } catch {
      return 'failed'
    } finally {
      bringing = false
      const next = waiting
      waiting = undefined
      // Failed or not, the last pick made meanwhile still runs.
      next?.answer(bringNow(next.pick))
    }
  }

  async function bring(app: string): Promise<'ok' | 'failed' | undefined> {
    const pick = pickOf(app)
    if (!bringing) return pick ? bringNow(pick) : undefined
    // A pick with nothing to bring is still the last pick: the one waiting would turn the dial away from it.
    dropWaiting()
    if (!pick) return undefined
    return new Promise((answer) => { waiting = { pick, answer } })
  }

  async function open(agentId: string, target: OpenTarget): Promise<boolean> {
    const own = paneOn(target)
    const bundle = byBundle ? target.bundle : undefined
    // A pane instead of its app brings the app itself (the Claude app's link, cursor-folder's `open -b`, Herdr.app's
    // focus): the filter is told as before the opener's own. A row its app's own source lists (Herdr Core's, cmux's)
    // carries its pane alone, so its adapter names the app.
    if (own?.adapter.tap === 'instead') {
      const brought = bundle ?? own.adapter.bundle
      deps.bringing?.(brought ? frontAppId(brought) : windowFor(agentId, target)?.app)
    }
    const shown = own ? await own.adapter.focus(own.pane) : false
    if (own && shown === true) {
      // A pane that comes before its app still needs its app at the front; one instead of it (the Claude app's link)
      // brought the app itself. The pane came, whatever the raise did.
      if (own.adapter.tap === 'before') {
        if (bundle) await forward(bundle)
        else if (raise) await raiseWindow(raise, agentId, target, own.adapter.windowPid?.(own.pane))
        else await ownerWindow(agentId)?.()
      }
      return true
    }
    // A failed or refused focus still raises the client's window on Windows, as Linux's fallback raises the agent's (PM
    // 2026-11-26).
    const app = bundle ? () => forward(bundle) : raise ? () => raiseWindow(raise, agentId, target) : ownerWindow(agentId)
    if (!app) return false
    // The Claude app's link is undocumented and may change with any release: the app still comes forward. Which app
    // only, never its session, pane or handle. A pane refused has said so already.
    if (own && !shown) deps.log(`[device] open · ${own.adapter.id} · fallback`)
    return app()
  }

  return {
    can,
    async open(agentId, target) {
      // A tapped notice turns the dial to its own app: a pick waiting would turn it away again.
      dropWaiting()
      // One open at a time per agent is the host's: a tap, rest or pick on an agent whose open runs joins it before its
      // source reads anything (cableHost.ts openThrough).
      if (!can(agentId, target)) return false
      return open(agentId, target)
    },
    // A tap on a Harness agent with no window, which turns the dial to Harness's ring: it drops a pick waiting, as `open`.
    desktop: byBundle ? () => { dropWaiting(); return forward(HARNESS_BUNDLE) } : undefined,
    bring: byBundle || raise ? bring : undefined,
  }
}
