/**
 * The tab of the account's desk a harness opens in (#5656): whether the caller's own is full, which one `--tab` names,
 * and the one `pane.add` that puts a harness there. A tab's panes are the one count on the harnesses an agent starts
 * (docs/plans/2026-12-18-spawn-cap-design.md).
 *
 * The desk is the backend's (backend/src/lib/desk.ts), read and written through this computer's daemon as the apps do.
 * What is refused here is early, not final: the backend holds the cap, and the write's answer says where the pane is.
 */
import { readFileSync } from 'node:fs'
import { agentSettingsPath, ownsAgentSettings } from '../lib/agentSettings.js'
import { readAuthSession } from '../lib/authSession.js'
import { shownText } from '../lib/cleanText.js'
import { localCredentialHeaders } from '../lib/localCredential.js'
import { daemonFetch } from '../lib/localTransport.js'
import type { StartWord } from '../messages/startLog.js'
import { openDaemon, type Where } from './daemon.js'
import type { LedgerMember } from './ledger.js'

/** The backend's number (backend/src/lib/desk.ts): deskTab.spec.ts fails when the two differ. */
export const DESK_MAX_PANES = 128

const DESK_MS = 3_000
const SHARES_MS = 5_000
const LOG_MS = 2_000

export interface DeskTab { id: string; name: string; named: boolean; panes: LedgerMember[] }
export interface Added { state: 'added' | 'full' | 'gone' | 'failed'; tab: DeskTab | null }
export interface DeskDoor {
  /** Null when the desk cannot be read within 3 s. */
  tabs(): Promise<DeskTab[] | null>
  /** One `pane.add`, asked twice at most, 3 s each: adding twice is once. */
  add(tabId: string, pane: LedgerMember): Promise<Added>
  /** The desk tabs shared with another account; null when that cannot be known. */
  shared(): Promise<ReadonlySet<string> | null>
  /** Never rejects, 2 s at most: a start does not depend on its log line. */
  log(word: StartWord): Promise<void>
}

/** What [work] answers, or null once it failed or [ms] passed. */
async function within<T>(ms: number, work: () => Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<null>((resolve) => { timer = setTimeout(resolve, ms, null) })
  try { return await Promise.race([work(), late]) } catch { return null } finally { clearTimeout(timer) }
}

const filled = (value: unknown): value is string => typeof value === 'string' && !!value
/** A desk tab's id as the backend takes it, so one is safe to show and to send. */
const TAB_ID = /^[A-Za-z0-9_-]{1,64}$/

function paneOf(value: unknown): LedgerMember[] {
  const pane = value as Partial<LedgerMember> | null
  return filled(pane?.machineId) && filled(pane.agentId) ? [{ machineId: pane.machineId, agentId: pane.agentId }] : []
}

function tabOf(value: unknown): DeskTab[] {
  const tab = value as { id?: unknown; name?: unknown; nameIsCustom?: unknown; panes?: unknown } | null
  if (!filled(tab?.id) || !TAB_ID.test(tab.id) || typeof tab.name !== 'string' || !Array.isArray(tab.panes)) return []
  return [{ id: tab.id, name: tab.name, named: tab.nameIsCustom === true, panes: tab.panes.flatMap(paneOf) }]
}

/** The desk in an answer, or null: a proxy's page or an answer with no tabs is not an account that has none. */
function tabsOf(answer: unknown): DeskTab[] | null {
  const body = answer as { success?: unknown; data?: { tabs?: unknown } | null } | null
  const tabs = body?.success === true ? body.data?.tabs : null
  return Array.isArray(tabs) ? tabs.flatMap(tabOf) : null
}

/**
 * Whether this computer keeps Agent Messages off for whoever is signed in here: no tab is shared then. Read from the
 * copy itself, as `readAgentSettings` gives off for one that is missing or another account's too (just signed in), and
 * a shared tab would pass.
 */
function messagesKeptOff(dataDir: string): boolean {
  try {
    const kept = JSON.parse(readFileSync(agentSettingsPath(dataDir), 'utf8'))
    return kept.agentMessages === false && ownsAgentSettings(kept, readAuthSession())
  } catch { return false }
}

export function deskDoor(where: Where, deps: { fetch?: typeof globalThis.fetch; open?: typeof openDaemon } = {}): DeskDoor {
  const open = deps.open ?? openDaemon
  const desk = (path: string, ops?: unknown[]): Promise<DeskTab[] | null> => within(DESK_MS, async () => {
    const response = await (deps.fetch ?? daemonFetch(where.dataDir, where.port))(`http://127.0.0.1:${where.port}${path}`, {
      method: ops ? 'POST' : 'GET',
      headers: { 'x-adapter-local': '1', ...localCredentialHeaders(where.dataDir), ...(ops ? { 'content-type': 'application/json' } : {}) },
      ...(ops ? { body: JSON.stringify({ ops }) } : {}),
      signal: AbortSignal.timeout(DESK_MS),
    })
    return response.status === 200 ? tabsOf(await response.json()) : null
  })
  const messages = (payload: Record<string, unknown>, ms: number): Promise<Record<string, unknown> | null> => within(ms, async () => {
    const daemon = await open(where)
    try { return await daemon.request('agent_messages', payload, ms) } finally { daemon.close() }
  })
  return {
    tabs: () => desk('/api/desk'),
    async add(tabId, pane) {
      const ops = [{ op: 'pane.add', tabId, machineId: pane.machineId, agentId: pane.agentId }]
      // The answer can be lost after the write landed: asked again, the pane is there.
      const tabs = await desk('/api/desk/ops', ops) ?? await desk('/api/desk/ops', ops)
      if (!tabs) return { state: 'failed', tab: null }
      const tab = tabs.find((each) => each.id === tabId)
      if (!tab) return { state: 'gone', tab: null }
      return { state: shows(tab, pane) ? 'added' : 'full', tab }
    },
    async shared() {
      if (messagesKeptOff(where.dataDir)) return new Set()
      const tabs = (await messages({ action: 'shares' }, SHARES_MS))?.deskTabs
      return Array.isArray(tabs) && tabs.every(filled) ? new Set(tabs) : null
    },
    async log(word) { await messages({ action: 'start_outcome', word }, LOG_MS) },
  }
}

const shows = (tab: DeskTab, pane: LedgerMember): boolean =>
  tab.panes.some((each) => each.machineId === pane.machineId && each.agentId === pane.agentId)
const isFull = (tab: DeskTab): boolean => tab.panes.length >= DESK_MAX_PANES

/** How much of a tab's id names it: what a refusal shows, and the least `--tab` takes. */
const ID_START = 8
const idStart = (tab: DeskTab): string => tab.id.slice(0, ID_START)

/** A name as it is compared: as it is shown (`tabWord`), so one read in a refusal finds its tab and two that read the
 *  same are two; and in one Unicode form, as a shell can hand over the other of what the app saved (`Việt`). */
const nameKey = (name: string): string => shownText(name).normalize('NFC').trim().toLowerCase()

/** The tabs [asked] names: by name, else by id. One the person never named is found by its id alone: each window makes
 *  its name up, so the person may read another one there. */
export function findTabs(tabs: readonly DeskTab[], asked: string): DeskTab[] {
  const key = nameKey(asked), word = asked.trim()
  const named = tabs.filter((tab) => tab.named && nameKey(tab.name) === key)
  return named.length ? named : tabs.filter((tab) => tab.id === word || (word.length >= ID_START && tab.id.startsWith(word)))
}

/** The tabs showing [caller] when every one is full, else none: the app opens its harness in the first with room. */
export function fullTabs(tabs: readonly DeskTab[], caller: LedgerMember): DeskTab[] {
  const showing = tabs.filter((tab) => shows(tab, caller))
  return showing.every(isFull) ? showing : []
}

/** A tab as a line names it. Another account can have named it, so its name is shown without terminal controls. */
export const tabWord = (tab: DeskTab): string => tab.named ? `"${shownText(tab.name)}"` : `tab ${idStart(tab)}`

const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

export function fullLine(tabs: readonly DeskTab[]): string {
  const words = tabs.map(tabWord)
  const all = words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)} are` : `${words[0]} is`
  return sentence(`${all} full: a tab holds ${DESK_MAX_PANES} harnesses.`)
}

export type Refused = { word: Exclude<StartWord, 'PANE_ADDED' | 'PANE_NOT_ADDED'>; message: string }
const refused = (word: Refused['word'], why: string): Refused => ({ word, message: `${why} Nothing was started.` })

/**
 * The tab to add a new harness's pane to, or why it may not start. Null is none to add: with no tab [asked] the app
 * opens it beside [caller], so it is refused only when that is known to have no room. [local]: it starts on this
 * computer; one started on another opens beside no one.
 */
export async function pickTab(door: DeskDoor, ask: { asked: string | null; caller: LedgerMember | null; local: boolean }): Promise<{ tab: DeskTab | null } | Refused> {
  const { asked, caller } = ask
  if (asked === null) {
    const full = caller && ask.local ? fullTabs(await door.tabs() ?? [], caller) : []
    return full.length ? refused('TAB_FULL', fullLine(full)) : { tab: null }
  }
  const tabs = await door.tabs()
  if (!tabs) return refused('TABS_UNREADABLE', 'Harness could not read your tabs. Try again in a moment.')
  const found = findTabs(tabs, asked), name = shownText(asked)
  if (!found.length) {
    const all = tabs.map((tab) => tab.named ? tabWord(tab) : `${idStart(tab)} (no name)`).join(', ')
    return refused('TAB_UNKNOWN', all ? `No tab is named "${name}". Tabs: ${all}.` : `No tab is named "${name}": this account has no tabs.`)
  }
  if (found.length > 1) {
    return refused('TAB_DOUBLED', `${found.length} tabs are named "${name}". Use the start of its id: ${found.map(idStart).join(', ')}.`)
  }
  const [tab] = found
  if (isFull(tab)) return refused('TAB_FULL', fullLine([tab]))
  // A harness in a shared tab is shown to the other accounts, which only the person decides. The caller's own tab is
  // where its harnesses open anyway.
  if (!caller || !shows(tab, caller)) {
    const shared = await door.shared()
    if (!shared) return refused('TABS_UNREADABLE', `Harness could not tell whether ${tabWord(tab)} is shared with another account. Try again in a moment.`)
    if (shared.has(tab.id)) return refused('TAB_SHARED', sentence(`${tabWord(tab)} is shared with another account. Only the person puts a harness there, in the app.`))
  }
  return { tab }
}

/** Adds [pane] to the tab, and logs whether it is there. */
export async function place(door: DeskDoor, tabId: string, pane: LedgerMember): Promise<Added> {
  const added = await door.add(tabId, pane)
  await door.log(added.state === 'added' ? 'PANE_ADDED' : 'PANE_NOT_ADDED')
  return added
}

/** Where the harness [called] is now. [tab] is its tab as `tabWord` gives it, or `its tab`. */
export function placedLine(added: Added, called: string, tab: string): string {
  switch (added.state) {
    case 'added': return `The person sees it in ${tab}.`
    case 'full': return `${called} runs, but ${tab} filled meanwhile. It is in ⌘O.`
    case 'gone': return `${called} runs, but ${tab} was closed meanwhile. It is in ⌘O.`
    case 'failed': return `${called} runs, but Harness could not put it in ${tab}. It is in ⌘O.`
  }
}
