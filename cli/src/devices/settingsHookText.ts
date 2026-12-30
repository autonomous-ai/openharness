// Harness's hooks in and out of an engine's settings by its text alone, so every byte of the person's stays: their layout,
// line ends and lists on one line, which writing the whole file anew would lose (devices/museHooks.ts).
import { HookPreparationHeld } from '../engines/kit/nativeHookFiles.js'
import { isManagedHook } from '../engines/kit/notifyHooks.js'
import { hostPlatform } from '../engines/kit/windowsFiles.js'
import { isMuseHookLine } from './museHookFile.js'

export interface SettingsHook { type: string; command: string; timeout?: number; async?: boolean }
/** One member or element of a JSON container in a file's text: its own span, and where its value starts. */
interface Span { start: number; value: number; end: number; key?: string }

/** The end of the JSON string that starts at [at]. */
function stringEnd(text: string, at: number): number {
  for (at++; text[at] !== '"'; at++) if (text[at] === '\\') at++
  return at + 1
}

/** The end of the JSON value that starts at [at]. */
function valueEnd(text: string, at: number): number {
  if (text[at] === '"') return stringEnd(text, at)
  if (text[at] !== '{' && text[at] !== '[') return at + /[\s,\]}]|$/.exec(text.slice(at))!.index
  for (let depth = 0; ;) {
    if (text[at] === '"') { at = stringEnd(text, at); continue }
    if (text[at] === '{' || text[at] === '[') depth++
    else if (text[at] === '}' || text[at] === ']') depth--
    at++
    if (depth === 0) return at
  }
}

/** What the container that opens at [open] holds. [text] is whole JSON: it was parsed before. */
function spans(text: string, open: number): Span[] {
  const found: Span[] = []
  const next = (at: number): number => { while (/[\s,:]/.test(text[at])) at++; return at }
  for (let at = next(open + 1); text[at] !== '}' && text[at] !== ']'; at = next(at)) {
    const start = at
    let key: string | undefined
    if (text[open] === '{') {
      at = stringEnd(text, at)
      key = JSON.parse(text.slice(start, at)) as string
      at = next(at)
    }
    const value = at
    at = valueEnd(text, at)
    found.push({ start, value, end: at, key })
  }
  return found
}

/** [key]'s member of the object that opens at [open]. Named twice, nothing says which of them the engine reads. */
function memberOf(text: string, open: number, key: string): Span | undefined {
  const named = spans(text, open).filter((span) => span.key === key)
  if (named.length > 1) throw new HookPreparationHeld('a settings member is named twice')
  return named[0]
}

/** [text] with [piece] last in the container that opens at [open], laid out as the one before it. `withoutSpan` of it gives
 *  [text] back. */
function withLast(text: string, open: number, piece: string): string {
  const all = spans(text, open), last = all.at(-1)
  if (!last) return text.slice(0, open + 1) + piece + text.slice(open + 1)
  const before = all.at(-2)?.end ?? open
  return `${text.slice(0, last.end)},${/\s*$/.exec(text.slice(before + 1, last.start))![0]}${piece}${text.slice(last.end)}`
}

/** [text] without the [index]th of the container that opens at [open], with the comma and the blanks that were its own. */
function withoutSpan(text: string, open: number, index: number): string {
  const all = spans(text, open), { start, end } = all[index]
  if (index > 0) return text.slice(0, all[index - 1].end) + text.slice(end)
  return text.slice(0, start) + text.slice(all.length > 1 ? all[1].start : end)
}

export const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const ours = (hook: unknown): boolean => object(hook) && (isManagedHook(hook, hostPlatform()) || isMuseHookLine(hook.command))
const root = (text: string): number => text.indexOf('{')

/** Where `hooks`, and [event]'s list in it, open in [text], and that list; each absent where the file has none. */
function listOf(text: string, event: string): { hooks?: number; list?: number; blocks: unknown[] } {
  const hooks = memberOf(text, root(text), 'hooks')?.value
  if (hooks === undefined) return { blocks: [] }
  if (text[hooks] !== '{') throw new HookPreparationHeld('the hooks member is not an object')
  const member = memberOf(text, hooks, event)
  if (!member) return { hooks, blocks: [] }
  const blocks: unknown = JSON.parse(text.slice(member.value, member.end))
  if (!Array.isArray(blocks)) throw new HookPreparationHeld('a hook event is not a list')
  return { hooks, list: member.value, blocks }
}

/**
 * [text] without Harness's hooks in [event], and how many there were. One alone in its block goes with it, and a list or a
 * `hooks` left with none goes too. The limit: an empty one of the person's from before goes with them, which says the same
 * to the engine.
 */
function withoutOurs(text: string, event: string): { text: string; removed: number } {
  for (let removed = 0; ; removed++) {
    const { hooks, list, blocks } = listOf(text, event)
    const at = blocks.findIndex((block) => object(block) && Array.isArray(block.hooks) && block.hooks.some(ours))
    if (at < 0) return { text, removed }
    const own = (blocks[at] as { hooks: unknown[] }).hooks
    if (own.length > 1) text = withoutSpan(text, memberOf(text, spans(text, list!)[at].value, 'hooks')!.value, own.findIndex(ours))
    else if (blocks.length > 1) text = withoutSpan(text, list!, at)
    else {
      const events = spans(text, hooks!)
      text = events.length > 1 ? withoutSpan(text, hooks!, events.findIndex(({ key }) => key === event))
        : withoutSpan(text, root(text), spans(text, root(text)).findIndex(({ key }) => key === 'hooks'))
    }
  }
}

/** [text] without any hook of Harness's, and how many there were. */
export function withoutHooks(text: string): { text: string; removed: number } {
  let removed = 0
  const hooks = memberOf(text, root(text), 'hooks')
  // A `hooks` that is no object holds none of them, nor does an event that is no list.
  for (const event of hooks && text[hooks.value] === '{' ? spans(text, hooks.value).filter(({ value }) => text[value] === '[').map(({ key }) => key!) : []) {
    const left = withoutOurs(text, event)
    text = left.text
    removed += left.removed
  }
  return { text, removed }
}

/** [text] with [hook] once in each of [events]. One of Harness's that is there already keeps its place. */
export function withHook(text: string, events: readonly string[], hook: SettingsHook): string {
  const block = JSON.stringify({ hooks: [hook] })
  for (const event of events) {
    const { list, blocks } = listOf(text, event)
    const own = blocks.flatMap((one, index) => object(one) && Array.isArray(one.hooks) ? one.hooks.filter(ours).map((found: unknown) => ({ found, index, alone: (one.hooks as unknown[]).length === 1 })) : [])
    if (own.length === 1 && own[0].alone) {
      const at = spans(text, list!)[own[0].index], found = own[0].found as Record<string, unknown>
      const current = Object.keys(found).length === Object.keys(hook).length && Object.entries(hook).every(([key, value]) => found[key] === value)
      if (!current) text = text.slice(0, at.value) + block + text.slice(at.end)
      continue
    }
    text = withoutOurs(text, event).text
    const left = listOf(text, event), named = `${JSON.stringify(event)}:[${block}]`
    text = left.list !== undefined ? withLast(text, left.list, block)
      : left.hooks !== undefined ? withLast(text, left.hooks, named)
        : withLast(text, root(text), `"hooks":{${named}}`)
  }
  return text
}
