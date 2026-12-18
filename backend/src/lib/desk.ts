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
/**
 * The apps' one cap (`deskMaxPanes`, Desktop and phone), one number for reads and writes: pane.add, a stored or seeded
 * tab, a preset's key and an arrangement's tiles in the schema. A stored tab of more is not served and is kept as
 * stored, as any tab this backend cannot parse (UnreadTab).
 */
export const DESK_MAX_PANES = 128
/**
 * The most tiles an arrangement (`sizes`) the desk keeps may have. Past 20 tiles a tab is Main left or List and is never
 * sized by hand (Desktop `deskMaxArrangedTiles`); and 16 arrangements of 128 tiles a tab would put a full seed over the
 * 2 MiB body bound (routes/desk.ts).
 */
export const DESK_MAX_ARRANGED_TILES = 20
export const DESK_NAME_MAX = 80

const id = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/)
const machineId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const agentId = z.string().min(1).max(160)
const name = z.string().trim().min(1).max(DESK_NAME_MAX)

export const deskPaneSchema = z.object({ machineId, agentId }).strict()
/**
 * A start from a repository whose agent does not exist yet (#5664): the tile that clones, so every computer and the
 * phone show it. `index` is its place among the tab's tiles, agents and clones together; `panes` stays agents only, so
 * no reader of `panes` changes. Only `owner/name`, as GitHub names them (desktop `github_repository.dart`): never the
 * address, which can carry an SSH alias, and never the task.
 */
const creationId = z.string().regex(/^[A-Za-z0-9_-]{16,96}$/)
const repository = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/)
  .refine((r) => !['.', '..'].includes(r.slice(r.indexOf('/') + 1)))
const engine = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/)
const tileIndex = z.number().int().min(0).max(DESK_MAX_PANES)
export const deskCloneSchema = z.object({ machineId, creationId, repository, engine, index: tileIndex }).strict()
// A preset's key is the pane count it is for, 2 to the apps' cap, written as JSON writes a number ('10', never '010').
const presetKey = z.string().regex(/^[1-9][0-9]*$/).refine((k) => Number(k) >= 2 && Number(k) <= DESK_MAX_PANES)
/**
 * How the tab's tiles are laid out — the same on every computer since 2026-09-22 (owner: "máy kia không
 * có layout"). `presets` is pane-count → the named shape chosen; `sizes` is the window's arrangement
 * keys → tiles as fractions of the canvas (`[left, top, right, bottom]`, 0..1), which is why they travel:
 * a window of any size draws them. Focus, zoom and pins stay each window's own.
 * Its shape takes any tab an app can hold; what the desk keeps of it is held to DESK_MAX_ARRANGED_TILES (layoutKept).
 */
const tile = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)])
/** A window keeps 64 arrangements of its own (Desktop, `savePaneSizes`); the desk keeps 16 of them (layoutKept). */
const DESK_LAYOUT_SIZES_MAX = 64
// Counted before any entry is read: a 2 MiB body could otherwise carry ~60k arrangements to validate and drop.
const atMostSizes = z.unknown().refine((v) => typeof v !== 'object' || v === null || Object.keys(v).length <= DESK_LAYOUT_SIZES_MAX)
export const deskLayoutSchema = z.object({
  presets: z.record(presetKey, z.string().min(1).max(32)).optional(),
  sizes: atMostSizes.pipe(z.record(z.string().min(1).max(80), z.array(tile).min(2).max(DESK_MAX_PANES))).optional(),
  // The terminal client's (hn) exact arrangement, as tmux writes a layout (`acfd,120x31,0,0{…}`):
  // other terminals lay the tab out so; the desktop and phone keep to presets and sizes.
  tmux: z.string().min(1).max(4096).optional(),
}).strict()
export type DeskLayout = z.infer<typeof deskLayoutSchema>
export const deskTabSchema = z.object({
  id,
  name,
  nameIsCustom: z.boolean().optional(),
  panes: z.array(deskPaneSchema).max(DESK_MAX_PANES),
  layout: deskLayoutSchema.optional(),
  clones: z.array(deskCloneSchema).max(DESK_MAX_PANES).optional(),
}).strict()
// A tab as stored: a layout that does not parse (a key of a later backend's) is dropped, never the tab and its panes.
const storedTabSchema = deskTabSchema.extend({ layout: deskLayoutSchema.optional().catch(undefined) })

export type DeskPane = z.infer<typeof deskPaneSchema>
export type DeskClone = z.infer<typeof deskCloneSchema>
export type DeskTab = z.infer<typeof deskTabSchema>
/**
 * A stored tab this backend cannot read whole: a later backend's (more panes, a field it does not know). It is never
 * served and no op changes it, closes it or reuses its id, and every write stores it as it was, at its place: a backend
 * rolled back below what was written must not erase the tab on the next write. A close is kept out too: no app this
 * backend serves sees the tab, and an app of the later backend closes it once that backend is back. It counts toward
 * DESK_MAX_TABS.
 */
export interface UnreadTab { id: string; unread: unknown }
export type StoredTab = DeskTab | UnreadTab
const isUnread = (tab: StoredTab): tab is UnreadTab => 'unread' in tab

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
  // A clone tile placed (#5664). One the tab has already stays as it is: a move is clone.move.
  z.object({ op: z.literal('clone.add'), tabId: id, machineId, creationId, repository, engine, index: tileIndex }).strict(),
  // Moved. A clone that is gone stays gone: a move landing after its agent filled the tile must not bring it back.
  z.object({ op: z.literal('clone.move'), tabId: id, machineId, creationId, index: tileIndex }).strict(),
  // It leaves: its agent fills it (with a pane.add in the same write), or it was cancelled, closed or retried.
  z.object({ op: z.literal('clone.remove'), tabId: id, machineId, creationId }).strict(),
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
 * `tabs` as stored (Json), validated tab by tab and kept as tabKept keeps them. A tab with an id that does not parse is
 * an UnreadTab; an item with no id or an id already seen is no tab anything can name, and is dropped.
 */
export function storedTabs(raw: unknown): StoredTab[] {
  if (!Array.isArray(raw)) return []
  const out: StoredTab[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const tabId = id.safeParse((item as { id?: unknown } | null)?.id)
    if (!tabId.success || seen.has(tabId.data)) continue
    seen.add(tabId.data)
    const parsed = storedTabSchema.safeParse(item)
    out.push(parsed.success ? tabKept(parsed.data) : { id: tabId.data, unread: item })
  }
  return out
}

/** What apps are served: the tabs this backend reads, at most DESK_MAX_TABS. */
export const servedTabs = (tabs: StoredTab[]): DeskTab[] =>
  tabs.filter((t): t is DeskTab => !isUnread(t)).slice(0, DESK_MAX_TABS)

/** What a write stores: every tab, an UnreadTab as it was. */
export const tabsToStore = (tabs: StoredTab[]): unknown[] => tabs.map((t) => isUnread(t) ? t.unread : t)

/** The tabs every read path (the desk route, agentMessages) serves, each of up to DESK_MAX_PANES whole. */
export const parseTabs = (raw: unknown): DeskTab[] => servedTabs(storedTabs(raw))

/** At most 16 arrangements per tab — a window keeps 64 of its own, but the desk carries what matters. */
const DESK_MAX_SIZES = 16
/**
 * What the desk keeps of a layout: every preset (the schema holds their keys to DESK_MAX_PANES), its arrangements of up
 * to DESK_MAX_ARRANGED_TILES tiles, then the last 16 of those. An arrangement of more tiles is dropped, never refused:
 * a 400 would hold every later desk write of that window behind its batch.
 */
function layoutKept(layout: DeskLayout, dropped?: DeskDropped): DeskLayout {
  const out: DeskLayout = {}
  if (layout.presets && Object.keys(layout.presets).length) out.presets = layout.presets
  if (layout.tmux) out.tmux = layout.tmux
  const allSizes = Object.entries(layout.sizes ?? {})
  const arranged = allSizes.filter(([, tiles]) => tiles.length <= DESK_MAX_ARRANGED_TILES)
  const sizes = arranged.slice(-DESK_MAX_SIZES)
  if (sizes.length) out.sizes = Object.fromEntries(sizes)
  if (dropped) dropped.layoutEntries += allSizes.length - arranged.length
  return out
}

const samePane = (a: DeskPane, b: { machineId: string; agentId: string }): boolean =>
  a.machineId === b.machineId && a.agentId === b.agentId
const sameClone = (a: DeskClone, b: { machineId: string; creationId: string }): boolean =>
  a.machineId === b.machineId && a.creationId === b.creationId
/** A tab's tiles, agents and clones together: what DESK_MAX_PANES caps. */
const tilesOf = (tab: DeskTab): number => tab.panes.length + (tab.clones?.length ?? 0)
/** The tab with `clones`, or without the key when there are none. */
function withClones(tab: DeskTab, clones: DeskClone[]): DeskTab {
  const { clones: _, ...rest } = tab
  return clones.length ? { ...rest, clones } : rest
}

/**
 * A tab as the desk keeps it, read, seeded or laid out: every pane once, as pane.add keeps them, and what layoutKept
 * keeps of its layout (none if empty).
 */
function tabKept({ layout, clones = [], ...tab }: DeskTab, dropped?: DeskDropped): DeskTab {
  const panes = tab.panes.filter((pane, i) => tab.panes.findIndex((p) => samePane(p, pane)) === i)
  // Each start once, and only as many as the tab has tiles left for its panes.
  const once = clones.filter((clone, i) => clones.findIndex((c) => sameClone(c, clone)) === i)
  const room = Math.max(0, DESK_MAX_PANES - panes.length)
  if (dropped) dropped.panes += Math.max(0, once.length - room)
  const kept = layout && layoutKept(layout, dropped)
  const base = kept && Object.keys(kept).length ? { ...tab, panes, layout: kept } : { ...tab, panes }
  return withClones(base, once.slice(0, room))
}

/**
 * What a batch of writes dropped over the cap — a pane.add on a full tab, an arrangement of more tiles — for the one
 * log line its route writes (routes/desk.ts). Reads are not counted: what they drop was written by another backend.
 */
export interface DeskDropped { panes: number; layoutEntries: number }

const clampIndex = (index: number | undefined, length: number): number =>
  index === undefined ? length : Math.max(0, Math.min(index, length))

/**
 * Apply one op to a copy of `tabs`. Returns the new list and whether anything changed — an op that
 * finds its tab gone, or its pane already there, changes nothing and says so. What it drops over the
 * cap is added to `dropped`. An op only ever adds a DeskTab, so a list of DeskTabs stays one.
 */
export function applyDeskOp(tabs: DeskTab[], op: DeskOp, dropped?: DeskDropped): { tabs: DeskTab[]; changed: boolean }
export function applyDeskOp(tabs: StoredTab[], op: DeskOp, dropped?: DeskDropped): { tabs: StoredTab[]; changed: boolean }
export function applyDeskOp(tabs: StoredTab[], op: DeskOp, dropped?: DeskDropped): { tabs: StoredTab[]; changed: boolean } {
  const next: StoredTab[] = tabs.map((t) => isUnread(t) ? t : withClones({ ...t, panes: [...t.panes] }, [...t.clones ?? []]))
  // An id an UnreadTab holds is taken (create, seed) but names no tab an op may change (UnreadTab).
  const taken = (tabId: string) => next.some((t) => t.id === tabId)
  const at = (tabId: string) => next.findIndex((t) => t.id === tabId && !isUnread(t))
  const tabAt = (i: number) => next[i] as DeskTab
  // An app's index counts the tabs it is served: the place of that tab among all, or the end.
  const place = (index: number | undefined): number => {
    const served = next.flatMap((t, i) => isUnread(t) ? [] : [i])
    return index !== undefined && index < served.length ? served[index] : next.length
  }
  switch (op.op) {
    case 'tab.create': {
      if (taken(op.id)) return { tabs: next, changed: false }        // already there: the same click twice
      if (next.length >= DESK_MAX_TABS) return { tabs: next, changed: false }
      const tab: DeskTab = { id: op.id, name: op.name, panes: [], ...(op.nameIsCustom ? { nameIsCustom: true } : {}) }
      next.splice(place(op.index), 0, tab)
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
      const tab = tabAt(i)
      const custom = op.nameIsCustom ?? tab.nameIsCustom
      if (tab.name === op.name && !!tab.nameIsCustom === !!custom) return { tabs: next, changed: false }
      const renamed: DeskTab = { ...tab, name: op.name, ...(custom ? { nameIsCustom: true } : {}) }
      if (!custom) delete renamed.nameIsCustom
      next[i] = renamed
      return { tabs: next, changed: true }
    }
    case 'tab.move': {
      const i = at(op.id)
      if (i < 0) return { tabs: next, changed: false }
      const [tab] = next.splice(i, 1)
      const dest = place(op.index)
      next.splice(dest, 0, tab)
      return { tabs: next, changed: dest !== i }
    }
    case 'pane.add': {
      const i = at(op.tabId)
      if (i < 0) return { tabs: next, changed: false }
      const panes = tabAt(i).panes
      if (panes.some((p) => samePane(p, op))) return { tabs: next, changed: false }
      if (tilesOf(tabAt(i)) >= DESK_MAX_PANES) {
        if (dropped) dropped.panes++
        return { tabs: next, changed: false }
      }
      panes.splice(clampIndex(op.index, panes.length), 0, { machineId: op.machineId, agentId: op.agentId })
      return { tabs: next, changed: true }
    }
    case 'pane.remove': {
      const i = at(op.tabId)
      if (i < 0) return { tabs: next, changed: false }
      const panes = tabAt(i).panes
      const j = panes.findIndex((p) => samePane(p, op))
      if (j < 0) return { tabs: next, changed: false }
      panes.splice(j, 1)
      return { tabs: next, changed: true }
    }
    case 'pane.move': {
      const i = at(op.tabId)
      if (i < 0) return { tabs: next, changed: false }
      const panes = tabAt(i).panes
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
      const tab = tabKept({ ...tabAt(i), layout: op.layout }, dropped)
      if (JSON.stringify(tabAt(i).layout ?? null) === JSON.stringify(tab.layout ?? null)) return { tabs: next, changed: false }
      next[i] = tab
      return { tabs: next, changed: true }
    }
    case 'clone.add': {
      const i = at(op.tabId)
      if (i < 0) return { tabs: next, changed: false }
      const clones = tabAt(i).clones ?? []
      if (clones.some((c) => sameClone(c, op))) return { tabs: next, changed: false }
      if (tilesOf(tabAt(i)) >= DESK_MAX_PANES) {
        if (dropped) dropped.panes++
        return { tabs: next, changed: false }
      }
      const { op: _, tabId: __, ...clone } = op
      next[i] = withClones(tabAt(i), [...clones, clone])
      return { tabs: next, changed: true }
    }
    case 'clone.move': {
      const i = at(op.tabId)
      if (i < 0) return { tabs: next, changed: false }
      const clones = tabAt(i).clones ?? []
      const j = clones.findIndex((c) => sameClone(c, op))
      if (j < 0 || clones[j].index === op.index) return { tabs: next, changed: false }
      clones[j] = { ...clones[j], index: op.index }
      return { tabs: next, changed: true }
    }
    case 'clone.remove': {
      const i = at(op.tabId)
      if (i < 0) return { tabs: next, changed: false }
      const clones = tabAt(i).clones ?? []
      const j = clones.findIndex((c) => sameClone(c, op))
      if (j < 0) return { tabs: next, changed: false }
      clones.splice(j, 1)
      next[i] = withClones(tabAt(i), clones)
      return { tabs: next, changed: true }
    }
    case 'seed': {
      let changed = false
      for (const tab of op.tabs) {
        if (taken(tab.id) || next.length >= DESK_MAX_TABS) continue
        next.push(tabKept(tab, dropped))
        changed = true
      }
      return { tabs: next, changed }
    }
  }
}

export function applyDeskOps(tabs: DeskTab[], ops: DeskOp[], dropped?: DeskDropped): { tabs: DeskTab[]; changed: boolean }
export function applyDeskOps(tabs: StoredTab[], ops: DeskOp[], dropped?: DeskDropped): { tabs: StoredTab[]; changed: boolean }
export function applyDeskOps(tabs: StoredTab[], ops: DeskOp[], dropped?: DeskDropped): { tabs: StoredTab[]; changed: boolean } {
  let current = tabs
  let changed = false
  for (const op of ops) {
    const result = applyDeskOp(current, op, dropped)
    current = result.tabs
    changed ||= result.changed
  }
  return { tabs: current, changed }
}
