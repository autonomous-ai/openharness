/**
 * What of the person's Codex setup comes to an account's folder (setup.ts): all of it but the sign-in and what Codex keeps
 * of each folder's own as it runs (#5900). Every other folder of System default's is that folder, linked, so a rule approved,
 * a skill installed or an update is in every account at once; a file at the top is a copy; config.toml comes by key, the
 * tables in a table each as one. Nothing comes that takes Codex off the account's sign-in or to another folder, and what
 * Harness writes into each folder itself doesn't either. The conversations, `sessions` and `archived_sessions`, are linked
 * by the history step (codexHistory.ts), which first moves what the account has there.
 *
 * The account's config.toml is edited as text, as engines/kit/hookReview.ts edits it: only what Harness wrote there is
 * replaced, and every other line stays as it is.
 */
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parse as parseToml, stringify } from 'smol-toml'
import { DIAL_PLUGIN_ID } from '../devices/dialSkill.js'
import { headers, structure } from '../engines/kit/hookReview.js'
import { holdsKey, isConnection, SAVED_COPY } from './claudeSetup.js'
import { CODEX_HISTORY_FOLDERS } from './codexHistory.js'
import type { EngineSetup, MergedFile, OpenFile, SetupFolders } from './setup.js'

type Table = Record<string, unknown>
/** Where a value stands in config.toml: a key, or a key of a table's. */
type Path = readonly [outer: string, inner?: string]
interface Span { start: number; end: number }
/** A header and its fields; or, with no path, the fields above the first header. */
interface Block extends Span { path: readonly string[] }

/**
 * What Codex keeps of each folder's own as it runs. Linked, it would be every account's: one sign-in for all of them, and
 * two accounts' agents in one daemon and one database (app-server-transport/src/transport/mod.rs). By its reason:
 * - the sign-in, and the locks Codex takes to renew it;
 * - the databases (`*.sqlite` below) and their backups, the daemon's folders, the writer locks and the shell snapshots;
 * - what is keyed to the sign-in or to this folder: the models' cache, the cloud's configuration, the version check, the
 *   installation's id;
 * - `hooks.json`, which Harness writes in each folder at each start;
 * - the prompts typed and the threads' names: files, which Windows can't link, and Codex rewrites the names by a rename;
 * - `.env`, which can hold a key;
 * - the conversations, which the history step links (codexHistory.ts).
 */
const RUNTIME = new Set(['auth.json', 'auth.lock', 'auth.json.lock', 'secrets', 'mcp-oauth-locks',
  'db-backups', 'app-server-control', 'app-server-daemon', 'packages', 'ipc', 'proxy', 'tmp', 'thread-writer-locks', 'rollout-migrations',
  'shell_snapshots', 'log', 'models_cache.json', 'cloud-config-bundle-cache.json', 'version.json', 'installation_id',
  'hooks.json', 'history.jsonl', 'session_index.jsonl', ...CODEX_HISTORY_FOLDERS])
/**
 * Codex's own too: hidden (`.env`, `.credentials.json`, `.tmp` and the sandbox's), a database with its journal, a managed
 * configuration a server sent, the pickers' usage, the Windows sandbox's files, a profile's own config (`<profile>.config.toml`,
 * which can name another provider: Harness never picks a profile), and anything named for a sign-in, so one a later Codex
 * adds stays with its account without being listed here.
 */
const OWN_NAME = /^\.|\.sqlite(?:-wal|-shm|-journal)?$|^managed-config-.*\.json$|usage|sandbox|.\.config\.toml$|auth|credential|token/i

/** Lowercase: on a disk that ignores case, `Auth.JSON` is auth.json. */
const isOwn = (name: string): boolean => RUNTIME.has(name.toLowerCase()) || OWN_NAME.test(name)

/** What Harness and Codex write in each folder of a folder that an earlier release copied and that is linked now: Harness's
 *  own rules (engines/codex/hookContract.ts), and the skills Codex puts there at its start. No change of the account's. */
const WRITTEN_IN_EACH = /^rules\/harness\.rules$|^skills\/\.system\//

/** What names another provider, address, sign-in or place for Codex's records than the account's own. A provider that
 *  nothing names does nothing, so none comes. `profile` picks one of `profiles`, whose provider can be another. `log_dir`
 *  would put every account's logs database in one place (core/src/config/mod.rs). */
const ELSEWHERE = /^(?:profile|model_providers?|sqlite_home|log_dir)$|_base_url$|^forced_|_credentials_store$|^experimental_thread_store/
/** Features that rewrite rollouts in `sessions`, which is every account's, checking only their own folder's writer locks:
 *  an agent of another account that writes the same one meanwhile would lose what it wrote. Off by default (0.175.0). */
const REWRITES_ROLLOUTS = new Set(['local_thread_store_compression', 'background_paginated_rollout_migration'])
/** Chosen from the provider's models. */
const OF_ITS_PROVIDER = /^(?:review_)?model/
/** They name a file, from config.toml's own folder when the path is not whole. Codex doesn't start without some. */
const FILES = new Set(['model_instructions_file', 'model_catalog_json', 'experimental_compact_prompt_file', 'config_file', 'path'])
const [, DIAL_MARKETPLACE] = DIAL_PLUGIN_ID.split('@')

const config: MergedFile = {
  name: 'config.toml',
  from: (source) => join(source, 'config.toml'),
  theirs(text, folders) {
    const root = parse(text)
    const otherProvider = (root.model_provider || 'openai') !== 'openai'
    const keys = new Map<string, string>()
    let withKey = 0
    for (const [path, value] of values(root)) {
      const [outer] = path
      let kept = value
      if (outer === 'mcp_servers') {
        // Whole, also with a key in it: without its servers an agent loses its tools.
        if (isConnection(value)) continue
      } else {
        if (staysBehind(path, value) || otherProvider && OF_ITS_PROVIDER.test(outer)) continue
        const { some, left } = withoutKeys(path, value)
        withKey += left
        if (some === undefined) continue
        kept = moved(some, path.at(-1)!, folders)
      }
      keys.set(JSON.stringify(path), written(path, kept))
    }
    return { keys, withKey }
  },
  open: (text) => openConfig(text ?? ''),
}

export const codexSetup: EngineSetup = {
  copied: [],
  shared: {
    folder: (name) => !isOwn(name),
    // config.toml is merged by key: Codex replaces a linked one's target, and a sign-in of the person's in it must not come.
    file: (name) => !isOwn(name) && !SAVED_COPY.test(name.toLowerCase()),
  },
  writtenInEach: (path) => WRITTEN_IN_EACH.test(path),
  stays: () => false,
  merged: [config],
}

/** Harness writes its hooks' reviews and the dial's plugin into each folder itself. A folder's trust comes: it is the
 *  person's choice, not the sign-in's (#5900). */
function staysBehind([outer, inner]: Path, value: unknown): boolean {
  return ELSEWHERE.test(outer)
    || outer === 'features' && inner !== undefined && REWRITES_ROLLOUTS.has(inner)
    || outer === 'hooks' && inner === 'state'
    || outer === 'profiles' && isTable(value) && Object.keys(value).some((name) => ELSEWHERE.test(name))
    || outer === 'plugins' && inner === DIAL_PLUGIN_ID
    || outer === 'marketplaces' && inner === DIAL_MARKETPLACE && isTable(value) && value.source_type === 'local'
}

/** [value] without what holds a key, and how much did: of a list of tables or the commands' variables that one alone, as
 *  each stands by itself; of anything else the whole, which Codex may not read with a part of it gone. */
function withoutKeys(path: Path, value: unknown): { some?: unknown; left: number } {
  const name = path.at(-1)!
  if (Array.isArray(value) && value.some(isTable)) {
    const some = value.filter((item) => !isLocked(item, name))
    return { some: some.length ? some : undefined, left: value.length - some.length }
  }
  if (isTable(value) && path.join('.') === 'shell_environment_policy.set') {
    const all = Object.entries(value)
    const some = all.filter(([variable, item]) => !isLocked(item, variable))
    return { some: some.length ? Object.fromEntries(some) : undefined, left: all.length - some.length }
  }
  return isLocked(value, name) ? { left: 1 } : { some: value, left: 0 }
}

const isLocked = (value: unknown, name: string): boolean => holdsKey(value, name) || hasHeaders(value)

/** A header can be a sign-in whatever its name. */
function hasHeaders(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasHeaders)
  return isTable(value) && Object.entries(value).some(([name, item]) => isTable(item) && /headers$/i.test(name) || hasHeaders(item))
}

/** [value] with each file it names from System default's folder whole: the person's own, which the account's links lead to. */
function moved(value: unknown, name: string, folders: SetupFolders): unknown {
  if (Array.isArray(value)) return value.map((item) => moved(item, name, folders))
  if (isTable(value)) return Object.fromEntries(Object.entries(value).map(([inner, item]) => [inner, moved(item, inner, folders)]))
  if (typeof value !== 'string') return value
  return FILES.has(name) && !value.startsWith('~') ? resolve(folders.source, value) : value
}

function openConfig(before: string): OpenFile {
  const root = parse(before)
  const blocks = blocksOf(before)
  const shape = structure(before)
  const puts = new Map<string, string>()
  const textOf = ({ start, end }: Span): string => before.slice(start, end)

  /** Where [path]'s value is, in the form Harness writes; empty for another form, or where its table takes no more.
   *  Undefined: there is none. */
  function find([outer, inner]: Path): Span[] | undefined {
    const name = inner ?? outer
    const holder = inner === undefined ? root : root[outer]
    if (holder === undefined) return undefined
    if (!isTable(holder)) return []
    if (holder[name] === undefined) {
      // A table written in one line or by dots can't be gone on with under a header.
      return inner === undefined || blockOf(outer) || parses(`${before}\n${header(outer)}`) ? undefined : []
    }
    const tables = blocks.filter(({ path }) => path[0] === outer && (inner === undefined || path[1] === inner))
    if (tables.length) return tables
    const fields = blockOf(inner === undefined ? undefined : outer)
    if (!fields) return []
    const at = `\n${shape.slice(fields.start, fields.end)}`.indexOf(`\n${toml({ [name]: true }).slice(0, -'true\n'.length)}`)
    if (at < 0) return []
    const start = fields.start + at
    return [{ start, end: start + before.slice(start, fields.end).split('\n')[0].length }]
  }

  /** The table named [outer]'s own fields, or the ones above every table. */
  function blockOf(outer?: string): Block | undefined {
    return blocks.find(({ path }) => path.length === (outer === undefined ? 0 : 1) && path[0] === outer)
  }

  return {
    // A comment the account put inside is a change of its own too, so the text is told apart and not the value.
    at: (key) => find(JSON.parse(key) as Path)?.map(textOf).join('\n\n'),
    put(key, value) { puts.set(key, value) },
    text() {
      const edits: Array<Span & { text: string }> = []
      /** New fields, by the table they go in. */
      const fields = new Map<string | undefined, string[]>()
      const tables: string[] = []
      const wanted = parse(before)
      for (const [key, value] of puts) {
        const path = JSON.parse(key) as Path
        const [outer, inner] = path
        setValue(wanted, path, value)
        const there = find(path) ?? []
        // One that became a table, or no table, has its place elsewhere.
        const inPlace = there.length > 0 && isHeader(textOf(there[0])) === isHeader(value)
        for (const [i, { start, end }] of there.entries()) {
          edits.push(inPlace && i === 0 ? { start, end, text: value } : { start: before.slice(0, start).trimEnd().length, end, text: '' })
        }
        if (inPlace) continue
        if (isHeader(value)) tables.push(value)
        else {
          const table = inner === undefined ? undefined : outer
          fields.set(table, [...fields.get(table) ?? [], value])
        }
      }
      const added: string[] = []
      for (const [outer, lines] of fields) {
        const block = blockOf(outer)
        if (!block) added.push(header(outer!) + lines.join('\n'))
        else if (block.end) edits.push({ start: block.end, end: block.end, text: lines.map((line) => `\n${line}`).join('') })
        else edits.push({ start: 0, end: 0, text: `${lines.join('\n')}\n${before && '\n'}` })
      }
      let [next, at] = ['', 0]
      for (const { start, end, text } of edits.sort((a, b) => a.start - b.start)) {
        next += before.slice(at, start) + text
        at = Math.max(at, end)
      }
      next += before.slice(at)
      for (const table of [...added, ...tables]) next += `${next && !next.endsWith('\n') ? '\n' : ''}${next && '\n'}${table}\n`
      // The lines are found by their look, so what the parser reads is compared: Codex doesn't start on a broken file.
      if (!isDeepStrictEqual(parse(next), wanted)) throw Object.assign(new Error('UNSAFE_EDIT'), { code: 'UNSAFE_EDIT' })
      return next
    },
  }
}

/** Each value of [root] by its path. */
function* values(root: Table): Iterable<[Path, unknown]> {
  for (const [outer, value] of Object.entries(root)) {
    if (!isTable(value)) yield [[outer], value]
    else for (const [inner, item] of Object.entries(value)) yield [[outer, inner], item]
  }
}

/** [value] as Harness writes it: a line, or its own header and the ones below it. */
function written([outer, inner]: Path, value: unknown): string {
  const text = toml({ [inner ?? outer]: value })
  if (!isHeader(text)) return text.trimEnd()
  const tables = inner === undefined ? text : toml({ [outer]: { [inner]: value } })
  return blocksOf(tables).slice(1).map(({ start, end }) => tables.slice(start, end)).join('\n\n')
}

/** Puts in [root] what [text] writes at [path]. */
function setValue(root: Table, [outer, inner]: Path, text: string): void {
  const there = parse(text)
  if (inner === undefined) root[outer] = there[outer]
  else ((root[outer] ??= Object.create(null)) as Table)[inner] = (isHeader(text) ? there[outer] as Table : there)[inner]
}

function blocksOf(text: string): Block[] {
  const shape = structure(text)
  const list = headers(shape)
  return [{ start: 0, path: [] }, ...list.map(({ start, text: line }) => ({ start, path: pathOf(line) }))]
    .map(({ start, path }, i) => ({ start, end: fieldsEnd(text, shape, start, list[i]?.start ?? text.length), path }))
}

/** The names in a header. */
function pathOf(line: string): string[] {
  const path: string[] = []
  for (let at: unknown = parse(line.trim()); isTable(at);) {
    const [name] = Object.keys(at)
    if (name === undefined) break
    path.push(name)
    at = at[name]
    if (Array.isArray(at)) [at] = at as unknown[]
  }
  return path
}

/** Where the last field from [start] ends, before [next]. A comment below it is about what comes next. */
function fieldsEnd(text: string, shape: string, start: number, next: number): number {
  let end = next
  for (const line of text.slice(start, next).split('\n').reverse()) {
    const from = end - line.length
    // A line that differs from its shape is in a string of several lines.
    if (!/^\s*(?:#[^]*)?$/.test(line) || line !== shape.slice(from, end)) return end
    end = from - 1
  }
  return start
}

/** Its tables have no prototype, so a name in them is the file's own, whatever it is. */
const parse = (text: string): Table => parseToml(text, { integersAsBigInt: true, maxDepth: 64 })
const toml = (table: Table): string => stringify(table, { numbersAsFloat: true })
const header = (name: string): string => toml({ [name]: {} })
const isHeader = (text: string): boolean => text.startsWith('[')
/** A date is an object too. */
const isTable = (value: unknown): value is Table => typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)

function parses(text: string): boolean {
  try {
    parse(text)
    return true
  } catch { return false }
}
