/**
 * Harness's own hook blocks recorded as reviewed, where the engine asks a person to review a hook before it
 * first runs (facets/hooks.ts `HookReviewRecord`): Codex 0.162 shows "Hooks need review" in the first Codex
 * pane, and a person who picks "Continue without trusting" switches Harness's hooks off without knowing it.
 *
 * The record is the engine's own, written as the engine writes it on "Trust all": a table per hook in its
 * config file, keyed by the settings file in the engine's home (`reviewedAs`), the event, the block and
 * the hook, holding the hash the engine computes of the hook. The hash is the engine's: the hook normalized
 * (its matcher only where the engine honours one, a timeout always, clamped as the engine clamps it, `async`),
 * every object's keys sorted, compact JSON, sha256. It is matched against `codex app-server` `hooks/list` of codex-cli 0.169.0
 * (hookReview.spec.ts). Should an engine hash differently, it sees a changed hook and asks again, which is
 * where it was before.
 *
 * Only Harness's own blocks, never another hook in the same file. The config file is edited the way
 * folderTrust.ts edits it: through a symlink, atomically, and only where the table cannot end up defined twice.
 */
import { parse as parseToml } from 'smol-toml'
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { HookReviewRecord } from '../facets/hooks.js'
import { accountHome } from '../../lib/accountHome.js'
import { errorKind, outsideHome } from '../../lib/log.js'
import { HookPreparationHeld, inspectHookFile, runHookPreparation, type HookPreparationAttempt } from './nativeHookFiles.js'
import { env } from '../../config/env.js'
import { isMessagesBlock, messagesCommand, messagesHookWritten } from './messagesHook.js'
import { isOurs, type HookBlock, type Settings } from './notifyHooks.js'

/** Harness's own: notify.mjs's blocks, as [platform] reads a hook (a PowerShell line is ours on Windows only), and
 *  Agent Messages' (kit/messagesHook.ts). */
const harnessOwn = (block: HookBlock, platform: NodeJS.Platform): boolean => isOurs(block, platform) || isMessagesBlock(block)

/** Every object's keys sorted, as the engine sorts them before it hashes. */
function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortedKeys((value as Record<string, unknown>)[key])]))
  }
  return value
}

const identityHash = (identity: unknown): string => `sha256:${createHash('sha256').update(JSON.stringify(sortedKeys(identity))).digest('hex')}`

/** Events Codex gives 1 s when none is named and caps at 3 s, hashing the clamped value (codex-rs
 *  `normalize_command_hook`, `SESSION_END_DEFAULT_TIMEOUT_SEC`/`SESSION_END_MAX_TIMEOUT_SEC`, 0.150.0 to 0.169.0). */
const SHORT_EVENTS = new Set(['interrupt', 'session_end'])

/** The timeout the engine hashes: a short event's clamped to 1-3 s, any other at least 1. */
const hashedTimeout = (label: string, timeout: number | undefined, defaultTimeout: number): number =>
  SHORT_EVENTS.has(label) ? Math.min(3, Math.max(1, timeout ?? 1)) : Math.max(1, timeout ?? defaultTimeout)

/** The engine's hash of one command hook, as `hooks/list` reports it in `currentHash`. */
export function reviewHash(record: HookReviewRecord, event: string, matcher: string | undefined, hook: { command: string; timeout?: number; async?: boolean }): string {
  const label = record.events[event]
  return identityHash({
    event_name: label,
    ...(record.matcherEvents.includes(event) && matcher !== undefined ? { matcher } : {}),
    hooks: [{ type: 'command', command: hook.command, timeout: hashedTimeout(label, hook.timeout, record.defaultTimeout), async: hook.async === true }],
  })
}

/** Whether a hook may be recorded as reviewed, as the engine then runs it without asking: only the exact line this
 *  install writes, notify.mjs's [line] or Agent Messages', and that one only while the script it runs is written
 *  (kit/messagesHook.ts). A line that only has the shape of Harness's is found, replaced and taken out as its own, but
 *  never recorded. */
const trustable = (line: string) => (command: string): boolean => command === line
  || (command === messagesCommand(env.HARNESS_AGENT_MESSAGES_DIR) && messagesHookWritten(env.HARNESS_AGENT_MESSAGES_DIR))

/** The records Harness's own blocks in `settings` need: key → hash, under each of [settingsFiles]; only the hooks
 *  [trusted] keeps. */
export function reviewRecords(record: HookReviewRecord, settingsFiles: string | readonly string[], settings: Settings,
  platform: NodeJS.Platform = process.platform, trusted: (command: string) => boolean = () => true): Map<string, string> {
  const records = new Map<string, string>()
  for (const [event, label] of Object.entries(record.events)) {
    const blocks = settings.hooks?.[event]
    if (!Array.isArray(blocks)) continue
    // An optional Messages block can precede a required notify block. Approving
    // only the first would report a prepared launch with SessionStart disabled.
    for (const [blockIndex, block] of blocks.entries()) {
      if (!harnessOwn(block, platform)) continue
      for (const [hookIndex, hook] of block.hooks.entries()) {
        if (!harnessOwn({ hooks: [hook] }, platform) || hook.type !== 'command' || typeof hook.command !== 'string') continue
        // A hook edited into a shape Harness does not write is one the engine reads its own way: it asks.
        if ((hook.timeout !== undefined && typeof hook.timeout !== 'number') || (block.matcher !== undefined && typeof block.matcher !== 'string')) continue
        if (!trusted(hook.command)) continue
        const hash = reviewHash(record, event, block.matcher, hook)
        for (const file of [settingsFiles].flat()) records.set(`${file}:${label}:${blockIndex}:${hookIndex}`, hash)
      }
    }
  }
  return records
}

/**
 * The settings file of [home], as the engine may key it: by the home's real folder, and, for the engine's default home where
 * a link leads to it, by that home as spelled too. Which one a run of the engine uses hangs on its own environment, so both
 * are kept. The default home is told by its path. Installed by its real one, it is looked up, and only where the config
 * already holds records under its spelling: another home may share or copy that config, and then they are not its own.
 * Never on Windows, where the installer refuses a link on the way.
 */
export function reviewedAs(record: HookReviewRecord, home: string, config: { directory: string; content: string | null },
  settingsFile: string, platform: NodeJS.Platform): string[] {
  const name = basename(settingsFile), real = join(config.directory, name)
  const own = join(accountHome(), record.defaultHome), spelled = join(own, name)
  if (platform === 'win32' || spelled === real) return [real]
  if (join(home, name) === spelled) return [real, spelled]
  if (!config.content?.includes(`${JSON.stringify(spelled).slice(0, -1)}:`)) return [real]
  try { return realpathSync(own) === config.directory ? [real, spelled] : [real] } catch { return [real] }
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** One key, bare or quoted: `hooks`, `"hooks"` and `'hooks'` name the same table. */
const segment = (key: string): string => `(?:${escape(key)}|"${escape(key)}"|'${escape(key)}')`
/** `hooks.state` as a header path, however its dots are spaced and its keys quoted. */
export const tablePath = (table: string): string => table.split('.').map(segment).join(String.raw`[ \t]*\.[ \t]*`)
/** A key in a header: bare, or a one-line string. */
const KEY = String.raw`(?:[A-Za-z0-9_-]+|"(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*')`
const HEADER = new RegExp(String.raw`^[ \t]*\[\[?[ \t]*${KEY}(?:[ \t]*\.[ \t]*${KEY})*[ \t]*\]\]?[ \t]*(?:#.*)?\r?$`)

/**
 * The text as it is read for its structure: multi-line strings blanked to spaces, newlines kept, so that a line
 * inside a string is never taken for a header or a key, and every offset still points into the real text. Codex
 * refuses a config.toml that does not parse, every setting in it lost: a header appended in the wrong place would
 * cost a person far more than a hook review. The text has no BOM: inspectHookFile reads past one.
 */
export const structure = (text: string): string => text
  .replace(/"""[\s\S]*?"""|'''[\s\S]*?'''/g, (string) => string.replace(/[^\n]/g, ' '))

/** How many arrays and inline tables a line opens, less those it closes; its strings and comment left out. */
const opens = (line: string): number => {
  const bare = line.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '').replace(/#.*/, '')
  return (bare.match(/[[{]/g)?.length ?? 0) - (bare.match(/[\]}]/g)?.length ?? 0)
}

interface Line { start: number; end: number; text: string }
/** The table headers, in order: a line of an array or inline table that spans lines (`["a"]`) is a value. */
export function headers(shape: string): Line[] {
  const found: Line[] = []
  let depth = 0
  let start = 0
  for (const text of shape.split('\n')) {
    if (depth === 0 && HEADER.test(text)) found.push({ start, end: start + text.length, text })
    else depth = Math.max(0, depth + opens(text))
    start += text.length + 1
  }
  return found
}

/** The key a quoted TOML key names; null for an escape JSON does not share. */
export function tomlKey(quoted: string): string | null {
  if (quoted.startsWith("'")) return quoted.slice(1, -1)
  try { return JSON.parse(quoted) as string } catch { return null }
}

/**
 * The table, or the table above it, defined in a form a header appended after it could collide with: an
 * inline table, dotted keys, an array of tables, or values in the table's own body. Codex writes
 * `[hooks.state]` with nothing in it, then a header per hook.
 */
function definedOtherwise(shape: string, table: string): boolean {
  const [top, sub] = table.split('.')
  const list = headers(shape)
  const body = (i: number): string => shape.slice(list[i].end, list[i + 1]?.start ?? shape.length)
  const preamble = shape.slice(0, list[0]?.start ?? shape.length)
  if (new RegExp(String.raw`^[ \t]*${segment(top)}[ \t]*[.=]`, 'm').test(preamble)) return true
  const topHeader = new RegExp(String.raw`^[ \t]*\[[ \t]*${segment(top)}[ \t]*\]`)
  const tableHeader = new RegExp(String.raw`^[ \t]*\[[ \t]*${tablePath(table)}[ \t]*\]`)
  const arrayOfTables = new RegExp(String.raw`^[ \t]*\[\[[ \t]*${segment(top)}(?:[ \t]*\.[ \t]*${segment(sub)})?[ \t]*\]\]`)
  return list.some((line, i) => arrayOfTables.test(line.text)
    || (topHeader.test(line.text) && new RegExp(String.raw`^[ \t]*${segment(sub)}[ \t]*[.=]`, 'm').test(body(i)))
    || (tableHeader.test(line.text) && /^[ \t]*[^\s#]/m.test(body(i))))
}

/**
 * The config file's text with each record in place: an existing table's hash replaced when it differs, a
 * missing table appended. 'unsafe' when the file defines the table, or a record, in a form this could make
 * invalid; the engine then asks the person, as it would anyway.
 */
export function withReviewRecords(text: string, record: HookReviewRecord, records: Map<string, string>): string | 'unchanged' | 'unsafe' {
  if (definedOtherwise(structure(text), record.table)) return 'unsafe'
  const header = new RegExp(String.raw`^[ \t]*\[[ \t]*${tablePath(record.table)}[ \t]*\.[ \t]*("(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*')[ \t]*\]`)
  const field = new RegExp(String.raw`^([ \t]*${segment(record.key)}[ \t]*=[ \t]*)([^\n]*)$`, 'm')
  const value = /^("(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*')[ \t]*(?:#.*)?\r?$/
  let next = text
  for (const [key, hash] of records) {
    const shape = structure(next)
    const list = headers(shape)
    const found = list.flatMap((line, i) => {
      const match = header.exec(line.text)
      return match ? [{ i, key: tomlKey(match[1]) }] : []
    })
    if (found.some((one) => one.key === null)) return 'unsafe'
    const ours = found.filter((one) => one.key === key)
    if (ours.length > 1) return 'unsafe'
    if (ours.length === 1) {
      const at = list[ours[0].i].end
      const line = field.exec(shape.slice(at, list[ours[0].i + 1]?.start ?? shape.length))
      if (line) {
        // Only a one-line string is read and replaced; anything else (a multi-line string, another type) is
        // a record this does not understand, and a second key beside it would not parse.
        const from = at + line.index + line[1].length
        const quoted = value.exec(next.slice(from, at + line.index + line[0].length))
        if (!quoted) return 'unsafe'
        if (tomlKey(quoted[1]) === hash) continue
        next = next.slice(0, from) + JSON.stringify(hash) + next.slice(from + quoted[1].length)
      } else {
        next = `${next.slice(0, at)}\n${record.key} = ${JSON.stringify(hash)}${next.slice(at)}`
      }
      continue
    }
    // A TOML basic string is a JSON string, except that DEL must be escaped too.
    const table = `[${record.table}.${JSON.stringify(key).replace(/\x7f/g, '\\u007f')}]`
    next = `${next.replace(/\s*$/, '')}${next.trim() ? '\n\n' : ''}${table}\n${record.key} = ${JSON.stringify(hash)}\n`
  }
  return next === text ? 'unchanged' : next
}

/**
 * `harness uninstall`: the config file's text without each record [owned] calls Harness's (its key and hash), in the
 * one form Harness, and the engine on "Trust all", writes it: its own table holding the hash and nothing else. The
 * table goes with the blank lines after it, up to the next header; every other byte of the text stays (a BOM the file
 * had is not in it, and the file is written without one). A record with more in its table is the engine's or the
 * person's and is kept.
 */
export function withoutReviewRecords(text: string, record: HookReviewRecord, owned: (key: string, hash: string) => boolean): { text: string; removed: number } {
  const shape = structure(text)
  const list = headers(shape)
  const header = new RegExp(String.raw`^[ \t]*\[[ \t]*${tablePath(record.table)}[ \t]*\.[ \t]*("(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*')[ \t]*\][ \t]*\r?$`)
  const only = new RegExp(String.raw`^\r?\n[ \t]*${segment(record.key)}[ \t]*=[ \t]*("(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*')[ \t]*\r?(?:\n[ \t\r]*)*$`)
  const spans: Array<[number, number]> = []
  for (const [i, line] of list.entries()) {
    const match = header.exec(line.text)
    const key = match ? tomlKey(match[1]) : null
    if (key === null) continue
    const end = list[i + 1]?.start ?? text.length
    const body = only.exec(shape.slice(line.end, end))
    const hash = body ? tomlKey(body[1]) : null
    if (hash !== null && owned(key, hash)) spans.push([line.start, end])
  }
  let next = text
  for (const [start, end] of [...spans].reverse()) next = next.slice(0, start) + next.slice(end)
  // The installer appended a record after the text's trailing space, trimmed: taking the last one out ends the
  // text where the person's did.
  if (spans.at(-1)?.[1] === text.length) next = next.trim() ? next.replace(/\s*$/, '\n') : ''
  return { text: next, removed: spans.length }
}

/** Inspect approvals before publishing hooks. An unreadable or conflicting
 * config cannot authorize even the first write of the installation. [line]: the notify.mjs line this install writes.
 * [pruned]: the settings as they were before
 * Harness's blocks were taken out of them, whose records of those blocks go in the same write. Agent Messages' block is
 * recorded only while its script is written, whichever stage writes first; until then the record an earlier install
 * wrote goes in this write too, though the block itself may not be taken out, and the engine asks before running it. */
export function prepareReviewed(record: HookReviewRecord, home: string, settingsFile: string, settings: Settings, line: string,
  platform: NodeJS.Platform = process.platform, pruned?: Settings) {
  const config = join(home, record.fileName), observed = inspectHookFile(config, 0o600)
  // Codex uses the home plus the literal hooks filename, even when that leaf is
  // an alias. The config's own leaf alias does not change that home.
  const keyed = reviewedAs(record, home, observed, settingsFile, platform)
  const records = reviewRecords(record, keyed, settings, platform, trustable(line))
  if (records.size === 0) throw new HookPreparationHeld('the hooks have no verifiable approval records')
  const text = observed.content ?? ''
  try { parseToml(text, { integersAsBigInt: true, maxDepth: 64 }) }
  catch { throw new HookPreparationHeld('the hook review configuration is not complete TOML') }
  const next = withReviewRecords(text, record, records)
  if (next === 'unsafe') throw new HookPreparationHeld('the hook review configuration cannot be safely updated')
  // A record [settings] still needs, the same hook at the same place, stays; one of a block taken out, or not trusted, goes.
  const gone = pruned ? reviewRecords(record, keyed, pruned, platform) : new Map<string, string>()
  const every = reviewRecords(record, keyed, settings, platform)
  const output = withoutReviewRecords(next === 'unchanged' ? text : next, record,
    (key, hash) => records.get(key) !== hash && (gone.get(key) === hash || every.get(key) === hash)).text
  try { parseToml(output, { integersAsBigInt: true, maxDepth: 64 }) }
  catch { throw new HookPreparationHeld('the prepared hook reviews are not complete TOML') }
  observed.prepare(output)
  return {
    verify: observed.verify,
    commit: async (attempt: HookPreparationAttempt) => {
      const published = await observed.replace(output, attempt)
      // The file by its name, never its path, which names the person's home.
      if (output !== text) console.log(record.messages.recorded.replace('{config}', () => record.fileName + outsideHome(config)))
      return published
    },
  }
}

/** Record the exact settings already on disk. Failure is explicit so launch
 * remains held until both the hook and its approval are confirmed durable. */
export async function recordReviewed(record: HookReviewRecord, home: string, settingsFile: string, line: string): Promise<boolean> {
  const config = join(home, record.fileName)
  try { return await runHookPreparation([settingsFile, config], async attempt => {
    const source = inspectHookFile(settingsFile)
    const settings = JSON.parse(source.content ?? 'null') as Settings
    if (!settings || typeof settings !== 'object' || Array.isArray(settings) || !settings.hooks || typeof settings.hooks !== 'object') return false
    const prepared = prepareReviewed(record, home, settingsFile, settings, line)
    source.verify(); const published = await prepared.commit(attempt)
    source.verify(); published.verify()
    return true
  }) } catch (err) {
    console.error(record.messages.skipped.replace('{config}', () => record.fileName + outsideHome(config)), err instanceof HookPreparationHeld ? err.hold : errorKind(err))
    return false
  }
}
