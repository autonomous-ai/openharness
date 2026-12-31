/**
 * A WezTerm pane (docs/specs/2026-11-15-device-host-adapter.md): a tap activates it by `wezterm cli`, then WezTerm comes
 * forward as every app does, and the dial's words are typed into it by `wezterm cli send-text`. The pane id came from a
 * hook, so it is checked against its form before each command, which runs with no shell.
 *
 * WezTerm's tab of an outer place (docs/plans/2026-11-21-dial-linux-followups-design.md, "The tab"): the WezTerm pane
 * holding a multiplexer's client, found by the client's tty in `wezterm cli list`, and activated after WezTerm is in front.
 *
 * A startup dialog outside a pane (#5624): the pane of an engine process WezTerm made the terminal of, found by that
 * process's tty in the same list, and its visible screen read by `wezterm cli get-text`.
 */
import { type HostAdapter, type Pane, type Place, stillThere } from './adapter.js'
import { FOCUS_READ_MS } from './focusPoll.js'
import { CONTROL, MAX_TEXT, RUN_TIMEOUT_MS, type OrcaDeps } from './orca.js'
import type { Shown } from './museBox.js'
import { type BoxTerminal, ENTER_MS } from './museTerminal.js'
import { cutScreen, SCREEN_BOUNDS, type DialogFound, type DialogMiss, type ScreenBounds } from './screenRead.js'
import { clientTtyForm } from './tabs.js'
import type { PaneSwitch } from './types.js'

const APP_WEZTERM = '/Applications/WezTerm.app/Contents/MacOS/wezterm'
const WEZTERM_PANE = /^[0-9]{1,9}$/
// A pane that holds the agent's terminal but is not its own: words typed there land in whatever that terminal shows.
const HELD = 'held:'
// With no WezTerm running, `wezterm cli` would start a mux server of its own that outlives the command.
const CLI = ['cli', '--no-auto-start']
/** The most panes a `wezterm cli list` is read with: a longer one is not WezTerm's answer to rely on. */
export const LISTED_PANES_MAX = 256
/** The most clients a `wezterm cli list-clients` is read with: a longer one is not WezTerm's answer to rely on. */
export const FOCUS_CLIENTS_MAX = 16

/** `wezterm cli`, found once: canType runs at every look, each second for each WezTerm agent, and finding it walks PATH.
 *  None found, or a run that failed, is asked again: WezTerm installed, moved or removed since. */
function weztermCli(deps: OrcaDeps) {
  let found: string | null = null
  const binary = () =>
    (found ??= deps.onPath('wezterm') ?? (deps.platform === 'darwin' && deps.exists(APP_WEZTERM) ? APP_WEZTERM : null))
  /** What the command printed, or null when it failed. */
  const run = async (wezterm: string, args: string[], timeoutMs = RUN_TIMEOUT_MS): Promise<string | null> => {
    let out: string | null = null
    try {
      const { code, stdout } = await deps.run(wezterm, [...CLI, ...args], timeoutMs)
      if (code === 0) out = stdout
      return out
    } finally {
      if (out === null) found = null
    }
  }
  return { binary, run }
}

export function createWeztermAdapter(deps: OrcaDeps): HostAdapter & BoxTerminal & {
  /** The focused pane's id (`<n>`, as paneOf builds it) of the client idle least; null when no client is listed;
   *  undefined when the call failed or its answer is out of form anywhere. */
  focusedPane(): Promise<string | null | undefined>
  /** Each found process's pane by its tty, keyed by its pid, from one `list`: `no pane` when no pane is on that tty,
   *  `not read` for every one when there is no wezterm or the list failed or is out of form. */
  dialogPanes(found: readonly DialogFound[]): Promise<ReadonlyMap<number, Pane | DialogMiss>>
} {
  // Per pane, the words being typed: two sends at once would mix in its prompt. Busy queues nothing.
  const sending = new Set<string>()
  const cli = weztermCli(deps)
  const ran = async (wezterm: string, args: string[], within?: number): Promise<boolean> => (await cli.run(wezterm, args, within)) !== null
  return {
    id: 'wezterm',
    tap: 'before',
    paneOf(place: Place): Pane | undefined {
      const id = place.hints.WEZTERM_PANE
      if (!id || !WEZTERM_PANE.test(id)) return undefined
      // A multiplexer, a terminal or an editor started in a WezTerm pane keeps its variables, and that pane shows whichever
      // of their panes is in front, or a shell that runs what is typed: only a pane WezTerm made the agent's terminal for
      // takes words. Any other only focuses.
      return place.ptyOwner === 'wezterm' ? { adapter: 'wezterm', id } : { adapter: 'wezterm', id: `${HELD}${id}`, held: true }
    },
    // `wezterm cli` runs on every platform.
    canFocus: () => true,
    async focus(pane) {
      const id = pane.id.startsWith(HELD) ? pane.id.slice(HELD.length) : pane.id
      if (!WEZTERM_PANE.test(id)) return false
      const wezterm = cli.binary()
      if (!wezterm) return false
      return ran(wezterm, ['activate-pane', '--pane-id', id])
    },
    canType: (pane) => WEZTERM_PANE.test(pane.id) && cli.binary() !== null,
    async type(pane, text, _engine, atPrompt, session) {
      if (text === '' || text.length > MAX_TEXT || !WEZTERM_PANE.test(pane.id) || sending.has(pane.id)) return false
      const wezterm = cli.binary()
      if (!wezterm) return false
      // `--` keeps words that start with a dash from being read as flags; `--no-paste` types them as keys, so the agent
      // does not take them as a bracketed paste, and Enter, sent on its own, submits them.
      const still = stillThere(session, atPrompt)
      const send = async (words: string) => still() && ran(wezterm, ['send-text', '--pane-id', pane.id, '--no-paste', '--', words])
      sending.add(pane.id)
      try {
        return await send(text.replace(CONTROL, ' ')) && await send('\r')
      } finally {
        sending.delete(pane.id)
      }
    },
    // WezTerm names no session: the source's hooks do.
    pins: true,
    // `list`'s `is_active` is a pane's place in its own tab only, so it cannot say which tab or window has focus:
    // `list-clients` names the pane keyboard input goes to (docs/plans/2026-11-23-dial-wezterm-kitty-focus-follow-design.md).
    async focusedPane() {
      const wezterm = cli.binary()
      if (!wezterm) return undefined
      const listed = await cli.run(wezterm, ['list-clients', '--format', 'json'], FOCUS_READ_MS)
      return listed === null ? undefined : focusedOfClients(listed)
    },
    async dialogPanes(found) {
      if (found.length === 0) return new Map()
      const wezterm = cli.binary()
      const listed = wezterm === null ? null : await cli.run(wezterm, ['list', '--format', 'json'])
      const panes = listed === null ? undefined : ttyPanes(listed)
      // `ps` names a tty without its folder (`pts/2`, `ttys004`); WezTerm's `tty_name` is its path.
      return new Map(found.map(({ pid, tty }): [number, Pane | DialogMiss] => {
        if (!panes) return [pid, 'not read']
        const id = panes.get(`/dev/${tty}`)
        return [pid, id === undefined ? 'no pane' : { adapter: 'wezterm', id }]
      }))
    },
    // A held pane is not this form, so it is never read.
    async boxScreen(pane) {
      const wezterm = WEZTERM_PANE.test(pane.id) ? cli.binary() : null
      if (!wezterm) return null
      const [text, listed] = await Promise.all([
        cli.run(wezterm, ['get-text', '--pane-id', pane.id], SCREEN_BOUNDS.timeoutMs),
        cli.run(wezterm, ['list', '--format', 'json'], SCREEN_BOUNDS.timeoutMs),
      ])
      return text === null || listed === null ? null : shownOf(pane.id, text, listed)
    },
    async paste(pane, words, still) {
      const wezterm = WEZTERM_PANE.test(pane.id) ? cli.binary() : null
      return !!wezterm && still() && ran(wezterm, ['send-text', '--pane-id', pane.id, '--no-paste', '--', pasted(words)])
    },
    async enter(pane, still) {
      const wezterm = WEZTERM_PANE.test(pane.id) ? cli.binary() : null
      return !!wezterm && still() && ran(wezterm, ['send-text', '--pane-id', pane.id, '--no-paste', '--', '\r'], ENTER_MS)
    },
    // `get-text` with no range reads the visible screen alone (the recording's pane). A held pane is not this form, so it
    // is never read.
    async readScreen(pane: Pane, bounds: ScreenBounds) {
      if (!WEZTERM_PANE.test(pane.id)) return null
      const wezterm = cli.binary()
      if (!wezterm) return null
      const text = await cli.run(wezterm, ['get-text', '--pane-id', pane.id, '--escapes'], bounds.timeoutMs)
      return text === null ? null : cutScreen(screenOfText(text), bounds)
    },
  }
}

/** Words marked as a paste by us: `send-text`'s own way sends them as keys where the terminal has the mode off, and a
 *  key may answer what stands over the box. */
const pasted = (words: string): string => `\u001b[200~${words.replace(CONTROL, ' ')}\u001b[201~`

/** Pane [id]'s screen from `get-text`'s [text] and the size and cursor `list` gives of it. A row that fills the width is
 *  taken for one wrapped onto the next, and `get-text` starts as far above the screen as such a line does: the screen is
 *  its last rows (RECORDED_WEZTERM.museScrolled). */
function shownOf(id: string, text: string, listed: string): Shown | null {
  let entries: unknown
  try {
    entries = JSON.parse(listed)
  } catch {
    return null
  }
  if (!Array.isArray(entries) || entries.length > LISTED_PANES_MAX) return null
  const pane = entries.find((entry: unknown) => String((entry as { pane_id?: unknown } | null)?.pane_id) === id) as Record<string, unknown> | undefined
  const size = pane?.size as { rows?: unknown; cols?: unknown } | undefined
  const rows = text.split(/\r?\n/)
  // The last row ends in a line end too.
  if (rows.at(-1) === '') rows.pop()
  const { rows: height, cols: columns } = size ?? {}
  const { cursor_x: column, cursor_y: row, cursor_visibility: visibility } = pane ?? {}
  if (![height, columns, column, row].every(Number.isInteger) || rows.length < Number(height)) return null
  return { columns: Number(columns), rows: rows.slice(-Number(height)), cursor: { row: Number(row), column: Number(column), shown: visibility === 'Visible' } }
}

/** `get-text --escapes`' [text] in the form the engines' screen readers read, a tmux capture's: WezTerm ends each row in
 *  \r\n and writes each colour reset after an `ESC ( B` (RECORDED_WEZTERM.getText). Left in, that charset escape, which
 *  no screen reader strips, stands before the trust question's words, and Claude Code's reader found no dialog. */
function screenOfText(text: string): string {
  return text.replaceAll('\u001b(B', '').replaceAll('\r\n', '\n')
}

/** The `focused_pane_id` of the client idle least in `wezterm cli list-clients --format json`'s [stdout], of equals the
 *  first; null when none is listed; undefined when the list is out of form anywhere: an answer not wholly WezTerm's
 *  names no pane in front. Only `focused_pane_id` and `idle_time` are read. `idle_time` counts from the client's last
 *  key or click, so the least is the one the person is at; only the GUI's one client was recorded. A `focused_pane_id`
 *  of null, unrecorded, is WezTerm's own word (its ClientInfo's Option) for a client with no focused pane, as a
 *  `wezterm connect` with no pane yet: it is passed over. */
function focusedOfClients(stdout: string): string | null | undefined {
  let entries: unknown
  try {
    entries = JSON.parse(stdout)
  } catch {
    return undefined
  }
  if (!Array.isArray(entries) || entries.length > FOCUS_CLIENTS_MAX) return undefined
  let focused: { id: string; secs: number; nanos: number } | null = null
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) return undefined
    const { focused_pane_id: id, idle_time: idle } = entry as { focused_pane_id?: unknown; idle_time?: unknown }
    if ((id !== null && (typeof id !== 'number' || !WEZTERM_PANE.test(String(id)))) || typeof idle !== 'object' || idle === null) return undefined
    const { secs, nanos } = idle as { secs?: unknown; nanos?: unknown }
    if (typeof secs !== 'number' || !Number.isFinite(secs) || typeof nanos !== 'number' || !Number.isFinite(nanos)) return undefined
    if (id === null) continue
    if (focused === null || secs < focused.secs || (secs === focused.secs && nanos < focused.nanos)) {
      focused = { id: String(id), secs, nanos }
    }
  }
  return focused?.id ?? null
}

/** The id of the pane on each tty in `wezterm cli list --format json`'s [stdout], of two on one the first; undefined when
 *  the list is out of form anywhere: an answer not wholly WezTerm's names no pane to activate or read. Only `pane_id` and
 *  `tty_name` are read. A `tty_name` of null is WezTerm's own word for a pane on no tty (an SSH or serial domain's): no
 *  process of this computer is on it, so it is passed over. */
function ttyPanes(stdout: string): Map<string, string> | undefined {
  let entries: unknown
  try {
    entries = JSON.parse(stdout)
  } catch {
    return undefined
  }
  if (!Array.isArray(entries) || entries.length > LISTED_PANES_MAX) return undefined
  const panes = new Map<string, string>()
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) return undefined
    const { pane_id: id, tty_name: name } = entry as { pane_id?: unknown; tty_name?: unknown }
    if (typeof id !== 'number' || !WEZTERM_PANE.test(String(id)) || (typeof name !== 'string' && name !== null)) return undefined
    if (name !== null && !panes.has(name)) panes.set(name, String(id))
  }
  return panes
}

/** The WezTerm pane holding a multiplexer's client, by the client's tty: a rest activates it while WezTerm is in front,
 *  and a tap once WezTerm came forward. */
export function createWeztermTabAdapter(deps: OrcaDeps & { front(): string | undefined }):
HostAdapter & Required<Pick<HostAdapter, 'canShow' | 'show'>> {
  const cli = weztermCli(deps)
  // Windows' WezTerm names no tty a client could be found by.
  const form = clientTtyForm(deps.platform)
  const inForm = (pane: Pane) => form?.test(pane.id) === true
  // One list a verb. Activating a pane also makes its tab its window's active one (recordedWezterm.ts activatePane),
  // so no activate-tab runs.
  const activate = async (pane: Pane): Promise<boolean> => {
    if (!inForm(pane)) return false
    const wezterm = cli.binary()
    if (!wezterm) return false
    const listed = await cli.run(wezterm, ['list', '--format', 'json'])
    const id = listed === null ? undefined : ttyPanes(listed)?.get(pane.id)
    return id !== undefined && (await cli.run(wezterm, ['activate-pane', '--pane-id', id])) !== null
  }
  return {
    id: 'wezterm-tab',
    tap: 'after',
    paneOf(place: Place): Pane | undefined {
      const tty = place.outer?.app === 'wezterm' ? place.outer.tty : undefined
      return tty !== undefined && form?.test(tty) ? { adapter: 'wezterm-tab', id: tty } : undefined
    },
    canFocus: inForm,
    canShow: (pane) => inForm(pane) && deps.front() === 'wezterm',
    focus: activate,
    show: async (pane): Promise<PaneSwitch> => (await activate(pane) ? 'ok' : 'failed'),
  }
}
