/**
 * The tabs a log entry is under (docs/plans/2026-12-10-account-agent-messages-design.md, section 3, "The log"). A
 * message between two tabs is logged under each end's tabs: the sender's computer writes it under the sender's, the
 * receiving computer under the recipient's, each copy marked `to` or `from` the other end's tab when that end is not in
 * it, and never twice in one tab. Kept beside the message (store.ts `Entry.tabs`), never in it: a release without log
 * tabs reads the message as it always did, under its `tabId`, the primary tab.
 */
import type { Member } from './directory.js'
import { LIMITS } from './model.js'

/** The other end's tabs, for a copy in a tab that end is not in: one first tab per recipient, so at most
 *  `LIMITS.recipients`. */
export interface OtherTabs { way: 'to' | 'from'; tabIds: string[] }
export interface LogTab { tabId: string; other?: OtherTabs }

/** The directory holds at most the desk's 24 tabs: 64 bounds what a saved file can make one entry cost. */
export const LOG_TABS_MAX = 64
/** As a message's own `tabId` (model.ts `parseMessage`). */
const TAB_ID_CHARS = 64

/**
 * The tabs one computer writes an entry under. The sender's own tabs when it is here, then each recipient-here's, each
 * tab once (the sender's rule wins a tab both give). A sender's tab is marked `to` the first own tab of each recipient
 * not in it; a recipient's, `from` `primary` when the sender is not in it. `tabsOf` gives a harness's own tabs only, the
 * account's: another account's tab is in nobody's.
 *
 * `[]` when `primary` is in no end's own tabs (a message in another account's tab), when no end here is in one, or when
 * the answer would be `primary` alone, unmarked: the entry is then under `message.tabId`, as before log tabs.
 */
export function logTabsFor(input: { from: Member; to: readonly Member[]; here: (m: Member) => boolean;
  primary: string; tabsOf: (m: Member) => readonly string[] }): LogTab[] {
  const { from, to, here, primary } = input
  const fromTabs = input.tabsOf(from), toTabs = to.map(input.tabsOf)
  if (!fromTabs.includes(primary) && !toTabs.some((tabs) => tabs.includes(primary))) return []
  const out = new Map<string, LogTab>()
  if (here(from)) {
    for (const tabId of fromTabs) {
      if (out.has(tabId)) continue
      const away = [...new Set(toTabs.flatMap((tabs) => tabs.includes(tabId) ? [] : tabs.slice(0, 1)))].slice(0, LIMITS.recipients)
      out.set(tabId, away.length ? { tabId, other: { way: 'to', tabIds: away } } : { tabId })
    }
  }
  to.forEach((member, i) => {
    if (!here(member)) return
    for (const tabId of toTabs[i]) {
      if (!out.has(tabId)) out.set(tabId, fromTabs.includes(tabId) ? { tabId } : { tabId, other: { way: 'from', tabIds: [primary] } })
    }
  })
  const tabs = [...out.values()].slice(0, LOG_TABS_MAX)
  return tabs.length === 1 && tabs[0].tabId === primary && !tabs[0].other ? [] : tabs
}

const isTabId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= TAB_ID_CHARS

function parseLogTab(value: unknown): LogTab | null {
  const v = value as { tabId?: unknown; other?: { way?: unknown; tabIds?: unknown } | null } | null
  if (!v || typeof v !== 'object' || !isTabId(v.tabId)) return null
  if (v.other === undefined) return { tabId: v.tabId }
  const o = v.other
  if (!o || typeof o !== 'object' || (o.way !== 'to' && o.way !== 'from') || !Array.isArray(o.tabIds) || o.tabIds.length < 1
    || o.tabIds.length > LIMITS.recipients || !o.tabIds.every(isTabId)) return null
  return { tabId: v.tabId, other: { way: o.way, tabIds: [...o.tabIds] } }
}

/** An entry's saved tabs, each with only its own fields; null for any that does not parse, or a tab given twice, which
 *  would put the entry twice in one tab's log. */
export function parseLogTabs(value: unknown): LogTab[] | null {
  if (!Array.isArray(value) || value.length > LOG_TABS_MAX) return null
  const tabs: LogTab[] = [], seen = new Set<string>()
  for (const item of value) {
    const tab = parseLogTab(item)
    if (!tab || seen.has(tab.tabId)) return null
    seen.add(tab.tabId)
    tabs.push(tab)
  }
  return tabs
}
