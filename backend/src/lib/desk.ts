/**
 * The desk document and the operations that change it — pure, so the merge rule can be tested
 * without a database.
 *
 * ONE RULE: every op is idempotent and an op on a tab that is gone is dropped, never an error. That
 * is the whole of how two windows racing merge — close a tab here while a pane is being added to it
 * there, and the add lands on nothing. A window that was offline for a day replays its queue against
 * a desk that moved, and every op still means what it meant.
 */
import { z } from 'zod'

export const DESK_MAX_TABS = 24      // the window's own ceiling (localWsServer.ts, appSwarmsFrom)
export const DESK_MAX_PANES = 20     // the apps' own desk cap (`deskMaxPanes`, Desktop and mobile): pane.add, layout entries
/**
 * The apps' own ceiling (`AppNotifier.maxPanes`, Desktop and mobile). Read leniently, write strictly: a stored or seeded
 * tab of up to this many panes is kept whole, and only pane.add is held to DESK_MAX_PANES, so a rollback, or a lower cap
 * later, never loses a tab or a pane for the count alone. A stored tab this backend cannot parse (more panes than this,
 * a pane or a field it does not know) is still dropped whole (parseTabs).
 */
export const DESK_READ_MAX_PANES = 64
export const DESK_NAME_MAX = 80

const id = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/)
const machineId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const agentId = z.string().min(1).max(160)
const name = z.string().trim().min(1).max(DESK_NAME_MAX)

export const deskPaneSchema = z.object({ machineId, agentId }).strict()
// A preset's key is the pane count it is for, 2 to the apps' ceiling, written as JSON writes a number ('10', never '010').
const presetKey = z.string().regex(/^[1-9][0-9]*$/).refine((k) => Number(k) >= 2 && Number(k) <= DESK_READ_MAX_PANES)
/**
 * How the tab's tiles are laid out — the same on every computer since 2026-09-22 (owner: "máy kia không
 * có layout"). `presets` is pane-count → the named shape chosen; `sizes` is the window's arrangement
 * keys → tiles as fractions of the canvas (`[left, top, right, bottom]`, 0..1), which is why they travel:
 * a window of any size draws them. Focus, zoom and pins stay each window's own.
 * Its shape takes any tab an app can hold; what the desk keeps of it is held to the cap (layoutKept).
 */
const tile = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)])
/** A window keeps 64 arrangements of its own (Desktop, `savePaneSizes`); the desk keeps 16 of them (layoutKept). */
const DESK_LAYOUT_SIZES_MAX = 64
// Counted before any entry is read: a 2 MiB body could otherwise carry ~60k arrangements to validate and drop.
const atMostSizes = z.unknown().refine((v) => typeof v !== 'object' || v === null || Object.keys(v).length <= DESK_LAYOUT_SIZES_MAX)
export const deskLayoutSchema = z.object({
  presets: z.record(presetKey, z.string().min(1).max(32)).optional(),
  sizes: atMostSizes.pipe(z.record(z.string().min(1).max(80), z.array(tile).min(2).max(DESK_READ_MAX_PANES))).optional(),
  // The terminal client's (hn) exact arrangement, as tmux writes a layout (`acfd,120x31,0,0{…}`):
  // other terminals lay the tab out so; the desktop and phone keep to presets and sizes.
  tmux: z.string().min(1).max(4096).optional(),
}).strict()
export type DeskLayout = z.infer<typeof deskLayoutSchema>
export const deskTabSchema = z.object({
  id,
  name,
  nameIsCustom: z.boolean().optional(),
  panes: z.array(deskPaneSchema).max(DESK_READ_MAX_PANES),
  layout: deskLayoutSchema.optional(),
}).strict()
// A tab as stored: a layout that does not parse (a key of a later backend's) is dropped, never the tab and its panes.
const storedTabSchema = deskTabSchema.extend({ layout: deskLayoutSchema.optional().catch(undefined) })

export type DeskPane = z.infer<typeof deskPaneSchema>
export type DeskTab = z.infer<typeof deskTabSchema>
export interface DeskDoc { revision: number; tabs: DeskTab[] }

export const deskOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('tab.create'), id, name, nameIsCustom: z.boolean().optional(), index: z.number().int().min(0).optional() }).strict(),
  z.object({ op: z.literal('tab.close'), id }).strict(),
  z.object({ op: z.literal('tab.rename'), id, name, nameIsCustom: z.boolean().optional() }).strict(),
  z.object({ op: z.literal('tab.move'), id, index: z.number().int().min(0) }).strict(),
  z.object({ op: z.literal('pane.add'), tabId: id, machineId, agentId, index: z.number().int().min(0).optional() }).strict(),
  z.object({ op: z.literal('pane.remove'), tabId: id, machineId, agentId }).strict(),
  z.object({ op: z.literal('pane.move'), tabId: id, machineId, agentId, index: z.number().int().min(0) }).strict(),
  // The whole layout at once, replacing what was there: a drag on one computer is the layout everywhere.
  z.object({ op: z.literal('tab.layout'), id, layout: deskLayoutSchema }).strict(),
  // First sync from a computer that already had tabs of its own: every tab whose id the desk does
  // not know is appended, as it was, kept as a read keeps it (tabKept). The person closes the extras;
  // nothing of theirs is dropped.
  z.object({ op: z.literal('seed'), tabs: z.array(deskTabSchema).max(DESK_MAX_TABS) }).strict(),
])
export type DeskOp = z.infer<typeof deskOpSchema>

export const deskOpsBodySchema = z.object({
  ops: z.array(deskOpSchema).min(1).max(200),
}).strict()

/**
 * `tabs` as stored (Json), validated tab by tab and kept as tabKept keeps them: every read path (this route,
 * agentMessages) serves a tab of up to DESK_READ_MAX_PANES whole. A tab that does not parse is dropped rather than served.
 */
export function parseTabs(raw: unknown): DeskTab[] {
  if (!Array.isArray(raw)) return []
  const out: DeskTab[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const parsed = storedTabSchema.safeParse(item)
    if (!parsed.success || seen.has(parsed.data.id)) continue
    seen.add(parsed.data.id)
    out.push(tabKept(parsed.data))
    if (out.length >= DESK_MAX_TABS) break
  }
  return out
}

/** At most 16 arrangements per tab — a window keeps 64 of its own, but the desk carries what matters. */
const DESK_MAX_SIZES = 16
/**
 * What the desk keeps of a layout: its entries for up to DESK_MAX_PANES panes, then the last 16 arrangements. An entry
 * over the cap (a preset for more panes, an arrangement of more tiles: harnesses beside viewers) is dropped, never
 * refused: a 400 would hold every later desk write of that window behind its batch.
 */
function layoutKept(layout: DeskLayout, dropped?: DeskDropped): DeskLayout {
  const out: DeskLayout = {}
  const allPresets = Object.entries(layout.presets ?? {})
  const presets = allPresets.filter(([count]) => Number(count) <= DESK_MAX_PANES)
  if (presets.length) out.presets = Object.fromEntries(presets)
  if (layout.tmux) out.tmux = layout.tmux
  const allSizes = Object.entries(layout.sizes ?? {})
  const underCap = allSizes.filter(([, tiles]) => tiles.length <= DESK_MAX_PANES)
  const sizes = underCap.slice(-DESK_MAX_SIZES)
  if (sizes.length) out.sizes = Object.fromEntries(sizes)
  if (dropped) dropped.layoutEntries += allPresets.length - presets.length + allSizes.length - underCap.length
  return out
}

const samePane = (a: DeskPane, b: { machineId: string; agentId: string }): boolean =>
  a.machineId === b.machineId && a.agentId === b.agentId

/**
 * A tab as the desk keeps it, read, seeded or laid out: every pane once, as pane.add keeps them, and what layoutKept
 * keeps of its layout (none if empty).
 */
function tabKept({ layout, ...tab }: DeskTab, dropped?: DeskDropped): DeskTab {
  const panes = tab.panes.filter((pane, i) => tab.panes.findIndex((p) => samePane(p, pane)) === i)
  const kept = layout && layoutKept(layout, dropped)
  return kept && Object.keys(kept).length ? { ...tab, panes, layout: kept } : { ...tab, panes }
}

/**
 * What a batch of writes dropped over the cap — a pane.add on a full tab, a layout entry for more panes — for the one
 * log line its route writes (routes/desk.ts). Reads are not counted: what they drop was written by another backend.
 */
export interface DeskDropped { panes: number; layoutEntries: number }

const clampIndex = (index: number | undefined, length: number): number =>
  index === undefined ? length : Math.max(0, Math.min(index, length))

/**
 * Apply one op to a copy of `tabs`. Returns the new list and whether anything changed — an op that
 * finds its tab gone, or its pane already there, changes nothing and says so. What it drops over the
 * cap is added to `dropped`.
 */
export function applyDeskOp(tabs: DeskTab[], op: DeskOp, dropped?: DeskDropped): { tabs: DeskTab[]; changed: boolean } {
  const next = tabs.map((t) => ({ ...t, panes: [...t.panes] }))
  const at = (tabId: string) => next.findIndex((t) => t.id === tabId)
  switch (op.op) {
    case 'tab.create': {
      if (at(op.id) >= 0) return { tabs: next, changed: false }        // already there: the same click twice
      if (next.length >= DESK_MAX_TABS) return { tabs: next, changed: false }
      const tab: DeskTab = { id: op.id, name: op.name, panes: [], ...(op.nameIsCustom ? { nameIsCustom: true } : {}) }
      next.splice(clampIndex(op.index, next.length), 0, tab)
      return { tabs: next, changed: true }
    }
    case 'tab.close': {
      const i = at(op.id)
      if (i < 0) return { tabs: next, changed: false }
      next.splice(i, 1)
      return { tabs: next, changed: true }
    }
    case 'tab.rename': {
      const i = at(op.id)
      if (i < 0) return { tabs: next, changed: false }
      const custom = op.nameIsCustom ?? next[i].nameIsCustom
      if (next[i].name === op.name && !!next[i].nameIsCustom === !!custom) return { tabs: next, changed: false }
      next[i] = { ...next[i], name: op.name, ...(custom ? { nameIsCustom: true } : {}) }
      if (!custom) delete next[i].nameIsCustom
      return { tabs: next, changed: true }
    }
    case 'tab.move': {
      const i = at(op.id)
      if (i < 0) return { tabs: next, changed: false }
      const [tab] = next.splice(i, 1)
      const dest = clampIndex(op.index, next.length)
      next.splice(dest, 0, tab)
      return { tabs: next, changed: dest !== i }
    }
    case 'pane.add': {
      const i = at(op.tabId)
      if (i < 0) return { tabs: next, changed: false }
      const panes = next[i].panes
      if (panes.some((p) => samePane(p, op))) return { tabs: next, changed: false }
      if (panes.length >= DESK_MAX_PANES) {
        if (dropped) dropped.panes++
        return { tabs: next, changed: false }
      }
      panes.splice(clampIndex(op.index, panes.length), 0, { machineId: op.machineId, agentId: op.agentId })
      return { tabs: next, changed: true }
    }
    case 'pane.remove': {
      const i = at(op.tabId)
      if (i < 0) return { tabs: next, changed: false }
      const panes = next[i].panes
      const j = panes.findIndex((p) => samePane(p, op))
      if (j < 0) return { tabs: next, changed: false }
      panes.splice(j, 1)
      return { tabs: next, changed: true }
    }
    case 'pane.move': {
      const i = at(op.tabId)
      if (i < 0) return { tabs: next, changed: false }
      const panes = next[i].panes
      const j = panes.findIndex((p) => samePane(p, op))
      if (j < 0) return { tabs: next, changed: false }
      const [pane] = panes.splice(j, 1)
      const dest = clampIndex(op.index, panes.length)
      panes.splice(dest, 0, pane)
      return { tabs: next, changed: dest !== j }
    }
    case 'tab.layout': {
      const i = at(op.id)
      if (i < 0) return { tabs: next, changed: false }
      const tab = tabKept({ ...next[i], layout: op.layout }, dropped)
      if (JSON.stringify(next[i].layout ?? null) === JSON.stringify(tab.layout ?? null)) return { tabs: next, changed: false }
      next[i] = tab
      return { tabs: next, changed: true }
    }
    case 'seed': {
      let changed = false
      for (const tab of op.tabs) {
        if (at(tab.id) >= 0 || next.length >= DESK_MAX_TABS) continue
        next.push(tabKept(tab, dropped))
        changed = true
      }
      return { tabs: next, changed }
    }
  }
}

export function applyDeskOps(tabs: DeskTab[], ops: DeskOp[], dropped?: DeskDropped): { tabs: DeskTab[]; changed: boolean } {
  let current = tabs
  let changed = false
  for (const op of ops) {
    const result = applyDeskOp(current, op, dropped)
    current = result.tabs
    changed ||= result.changed
  }
  return { tabs: current, changed }
}
