/** A managed YAML hook block and exact-command approvals, applied from eager engine declarations. */
import { isAlias, isMap, isPair, isScalar, isSeq, Lexer, parseDocument, visit, type Document } from 'yaml'
import { join } from 'node:path'
import { errorKind, fileTag } from '../../lib/log.js'
import { HookPreparationHeld, inspectHookFile, type HookFilePublication, runHookPreparation, type HookPreparationAttempt, type HookPreparationOptions } from './nativeHookFiles.js'
import { isManagedHookCommand } from './notifyHooks.js'
import { nativeHookHomes, type NativeHookHomes } from './nativeHookHomes.js'
import { failure, type HookFileRemoval } from './hookRemovalOutcome.js'

/** The most YAML tokens a settings file may have. Hermes's own config of 134 KB, 2,438 lines, was over the 4,096 this was, so its
 *  hooks never installed and every Hermes agent stayed held (DESKTOP-0TFH0OJ, 2026-11-05). The 1 MiB file limit bounds the parse too. */
const MAX_YAML_TOKENS = 256 * 1024

export interface NativeYamlHooks {
  home: string
  homes: NativeHookHomes
  begin: string
  end: string
  events: readonly string[]
  timeout: number
  allowlist: string
  ownership: readonly string[]
  messages: { missing: string; foreign: string; manual: string; current: string; installed: string; collapsed: string; after: string; failed: string }
  /** Environment names the engine must carry from each client into its sessions, listed in the person's own
   *  `<section>.<key>` list, beside what is there, and taken out again on uninstall. `unlisted`: said when there is
   *  no such list to add them to. */
  passthrough?: { section: string; key: string; names: readonly string[]; unlisted: string }
}

type Passthrough = NonNullable<NativeYamlHooks['passthrough']>

/** Holds a [text] of more YAML tokens than the limit: the bound on every parse of it, on install and on removal. Removal
 *  had only the 1 MiB file limit, and a file of 1.4M tokens held the daemon's thread 7 s (#4896). */
function boundTokens(text: string): void {
  let tokens = 0
  for (const _token of new Lexer().lex(text)) {
    if (++tokens > MAX_YAML_TOKENS) throw new HookPreparationHeld('the YAML configuration exceeds its structure limit')
  }
}

/** The keys that repeat an earlier key of their own mapping, at any depth: what yaml's `uniqueKeys: true` reports, by
 *  its own rule (equal scalar values, else the same node), in one pass. Its check compares each key with every key
 *  before it: 12,000 keys, inside the token limit, took over 3 s on a near-idle Mac (#4889). */
function duplicateKeys(document: Document): number {
  let count = 0
  visit(document, { Map(_, map) {
    const seen = new Set<unknown>()
    for (const { key } of map.items) {
      const value = isScalar(key) ? key.value : key
      // NaN equals nothing, itself included, so yaml never counts it twice.
      if (Number.isNaN(value)) continue
      if (seen.has(value)) count++
      else seen.add(value)
    }
  } })
  return count
}

/** `["A", "B"]`: names as one flow list. */
const flowList = (names: readonly string[]): string => `[${names.map((name) => JSON.stringify(name)).join(', ')}]`

/** [node] as parsed, but [skip], each node with its anchor and tag and an alias as the name it refers to: each node read
 *  once. Followed, as converting the document to JavaScript follows them, aliases grow exponentially in a crafted file,
 *  and yaml refuses a document that uses one anchor 100 times: a config sharing its settings among 120 models got no
 *  hooks (#4896). */
function shape(node: unknown, skip: unknown): unknown {
  if (isAlias(node)) return { alias: node.source }
  if (isScalar(node)) return [node.anchor, node.tag, node.value]
  if (isMap(node) || isSeq(node)) {
    return [node.anchor, node.tag, node.items.filter((item) => item !== skip)
      .map((item) => (isPair(item) ? [shape(item.key, skip), shape(item.value, skip)] : shape(item, skip)))]
  }
  return node ?? null
}

/** The document without [spec]'s list, to prove an edit changed nothing else. */
function apartFrom(document: Document, spec: Passthrough): string {
  const section = document.get(spec.section, true)
  const pair = isMap(section) ? section.items.find((item) => isScalar(item.key) && item.key.value === spec.key) : undefined
  return JSON.stringify(shape(document.contents, pair))
}

/**
 * [text] with [names] in (or, `remove`, out of) its `<section>.<key>` list, edited where the parser found it: a flow
 * list is rewritten in place, a block list gains or loses item lines, a missing key becomes the section's first line.
 * Everything else, comments and line ends included, stays as written, and the result is parsed again to prove it.
 * Null: no list to edit (no block `<section>:` mapping, or a value that is not a list of names).
 */
export function editPassthrough(text: string, spec: Passthrough, remove = false): string | null {
  const document = parseDocument(text, { strict: true, uniqueKeys: false, prettyErrors: false })
  if (document.errors.length || duplicateKeys(document) || !isMap(document.contents)) return null
  const sectionPair = document.contents.items.find((pair) => isScalar(pair.key) && pair.key.value === spec.section)
  const section = sectionPair?.value
  // A section or a list another key refers to would change with it, and the comparison below reads an alias by its name.
  if (!isMap(section) || section.flow || section.anchor || !section.items.length) return null
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lineStart = (offset: number): number => text.lastIndexOf('\n', offset - 1) + 1
  const pair = section.items.find((item) => isScalar(item.key) && item.key.value === spec.key)
  let next: string
  let expected: string[]
  if (!pair) {
    if (remove) return text
    const first = section.items[0]!.key
    if (!isScalar(first) || !first.range) return null
    const start = lineStart(first.range[0])
    const indent = text.slice(start, first.range[0])
    if (!/^ +$/.test(indent)) return null
    expected = [...spec.names]
    next = `${text.slice(0, start)}${indent}${spec.key}: ${flowList(expected)}${eol}${text.slice(start)}`
  } else {
    const value = pair.value
    // A list, or a name in it, another key refers to: an edit moves or drops its anchor, and that key would then name an
    // earlier anchor of the same name, which the comparison below cannot tell from the one it named.
    const anchored = (node: unknown) => (isScalar(node) || isSeq(node)) && !!node.anchor
    if (anchored(value) || (isSeq(value) && value.items.some(anchored))) return null
    const empty = value === null || (isScalar(value) && (value.value === null || value.value === ''))
    if (!empty && !isSeq(value)) return null
    const items = isSeq(value) ? value.items : []
    const current = items.map((item) => (isScalar(item) && typeof item.value === 'string' ? item.value : null))
    if (current.some((name) => name === null)) return null
    const names = current as string[]
    expected = remove ? names.filter((name) => !spec.names.includes(name)) : [...names, ...spec.names.filter((name) => !names.includes(name))]
    if (expected.length === names.length && expected.every((name, i) => name === names[i])) return text
    if (isSeq(value) && !value.flow && value.items.length) {
      // A block list: its own item lines, at its own indentation.
      const firstItem = value.items[0]!
      const lastItem = value.items.at(-1)!
      if (!isScalar(firstItem) || !isScalar(lastItem) || !firstItem.range || !lastItem.range) return null
      if (remove) {
        const kept: string[] = []
        for (const item of value.items) {
          const start = lineStart(item.range![0])
          const end = text.indexOf('\n', item.range![1])
          const line = text.slice(start, end < 0 ? text.length : end + 1)
          if (!spec.names.includes((item as { value: string }).value)) kept.push(line)
        }
        const start = lineStart(firstItem.range[0])
        const endNewline = text.indexOf('\n', lastItem.range[1])
        const end = endNewline < 0 ? text.length : endNewline + 1
        // Every item was ours: an empty flow list after the key, where the block was.
        const colon = isScalar(pair.key) && pair.key.range ? text.indexOf(':', pair.key.range[1]) : -1
        if (!kept.length && colon < 0) return null
        next = kept.length ? text.slice(0, start) + kept.join('') + text.slice(end)
          : `${text.slice(0, colon + 1)} []${text.slice(lastItem.range[1])}`
      } else {
        const start = lineStart(lastItem.range[0])
        const dash = text.slice(start, lastItem.range[0])
        if (!/^ *- *$/.test(dash)) return null
        const endNewline = text.indexOf('\n', lastItem.range[1])
        const at = endNewline < 0 ? text.length : endNewline + 1
        const added = expected.slice(names.length).map((name) => `${dash}${JSON.stringify(name)}${eol}`).join('')
        next = endNewline < 0 ? `${text}${eol}${added}` : text.slice(0, at) + added + text.slice(at)
      }
    } else if (empty) {
      // `key:` with nothing after it: the list goes after the colon.
      if (!isScalar(pair.key) || !pair.key.range) return null
      const colon = text.indexOf(':', pair.key.range[1])
      if (colon < 0) return null
      next = `${text.slice(0, colon + 1)} ${flowList(expected)}${text.slice(colon + 1)}`
    } else if (value && value.range) {
      next = text.slice(0, value.range[0]) + flowList(expected) + text.slice(value.range[1])
    } else return null
  }
  const edited = parseDocument(next, { strict: true, uniqueKeys: false, prettyErrors: false })
  const list = edited.getIn([spec.section, spec.key])
  const now = isSeq(list) ? list.items.map((item) => (isScalar(item) ? item.value : null)) : list === null || list === undefined ? [] : null
  if (edited.errors.length || duplicateKeys(edited) || !now || JSON.stringify(now) !== JSON.stringify(expected)
    || apartFrom(edited, spec) !== apartFrom(document, spec)) return null
  return next
}
function message(template: string, values: Record<string, string>): string {
  return template.replace(/\{(file|removed)\}/g, (_, key: string) => values[key])
}

function prepareAllowlist(rule: NativeYamlHooks, cmd: string, home: string): (attempt: HookPreparationAttempt) => Promise<HookFilePublication> {
  const allowlistPath = join(home, rule.allowlist)
  const observed = inspectHookFile(allowlistPath)
  const data = (observed.content === null ? { approvals: [] } : JSON.parse(observed.content)) as { approvals?: Array<{ event?: string; command?: string }> }
  if (!data || typeof data !== 'object' || Array.isArray(data) || (data.approvals !== undefined && !Array.isArray(data.approvals))) {
    throw new HookPreparationHeld('the hook approvals are not a readable list')
  }
  const previous = data.approvals ?? []
  // Drop OUR stale approvals before adding the current one. Each command change — a new port, a moved
  // install, a new Node runtime — otherwise leaves five dead entries here forever, and the entry is
  // dead the moment the command string it approves is no longer the one we install. Foreign approvals
  // are somebody else's business and are copied through untouched.
  const isOurStaleApproval = (a: { command?: string }) =>
    typeof a?.command === 'string' &&
    isManagedHookCommand(a.command) && rule.ownership.every(fragment => a.command!.includes(fragment)) &&
    a.command !== cmd
  const approvals = previous.filter((a) => !isOurStaleApproval(a))
  let changed = approvals.length !== previous.length
  for (const event of rule.events) {
    // Approvals match exact (event, command) string equality.
    if (approvals.some((a) => a?.event === event && a?.command === cmd)) continue
    approvals.push({ event, command: cmd })
    changed = true
  }
  const next = changed ? JSON.stringify({ ...data, approvals }, null, 2) + '\n' : observed.content!
  observed.prepare(next)
  return attempt => observed.replace(next, attempt)
}

/**
 * [line] without the carriage return a CRLF file ends it with. Windows engines write their own configuration: Hermes'
 * `config.yaml` on DESKTOP-0TFH0OJ is CRLF throughout (measured 2026-11-09), and `split('\n')` leaves a `\r` on every
 * line, so our own managed block read as somebody else's `hooks:` and was reported foreign at every launch — the session
 * was never registered and the harness waited on "confirm native hooks" forever.
 */
const bare = (line: string): string => (line.endsWith('\r') ? line.slice(0, -1) : line)

/** The `hooks:` mapping Harness installs for [cmd], without its markers. */
function hooksMapping(rule: NativeYamlHooks, cmd: string): string {
  const entries = rule.events
    .map((event) => `  ${event}:\n    - command: ${JSON.stringify(cmd)}\n      timeout: ${rule.timeout}`)
    .join('\n')
  return `hooks:\n${entries}`
}

function hooksBlock(rule: NativeYamlHooks, cmd: string): string {
  return `\n${rule.begin}\n${hooksMapping(rule, cmd)}\n${rule.end}\n`
}

/**
 * What a person adds by hand to a config whose own `hooks:` mapping Harness leaves alone: the managed block's entries,
 * and the names for the passthrough list. `harness hooks hermes` prints it on their terminal.
 */
export function manualHookEntries(rule: NativeYamlHooks, cmd: string): string {
  const mapping = hooksMapping(rule, cmd)
  return rule.passthrough ? `${mapping}\n${rule.passthrough.section}:\n  ${rule.passthrough.key}: ${flowList(rule.passthrough.names)}` : mapping
}

/** True for a top-level `hooks:` mapping that is ours (every command runs our notify.mjs for this engine). */
function isOwnedHooksBody(rule: NativeYamlHooks, body: string[]): boolean {
  const lines = body.map(bare)
  const commands = lines.filter((line) => /^\s*- command:/.test(line))
  return commands.length > 0 && commands.every(line => {
    try {
      const cmd: unknown = JSON.parse(line.trim().slice('- command:'.length))
      return isManagedHookCommand(cmd) && rule.ownership.every(fragment => (cmd as string).includes(fragment))
    } catch { return false }
  })
    && lines.every(line => !line.trim() || /^\s+- command:/.test(line) || /^\s+timeout:\s+\d+\s*$/.test(line)
      || rule.events.some(event => line === `  ${event}:`))
}

/** The line of each top-level `hooks` key of [document], parsed from [text], counted in one pass: its keys come in the
 *  text's order, and each line end is searched for once. Counted again from the start for each key, a file of repeated
 *  `hooks:` keys inside the token limit took 20 s of the daemon's thread; from the start of the key's own line, a flow
 *  mapping of them read that line once per key (#4889). */
export function hooksKeyLines(text: string, document: Document): Set<number> {
  const lines = new Set<number>()
  if (!isMap(document.contents)) return lines
  let line = 0, newline = text.indexOf('\n')
  for (const pair of document.contents.items) {
    if (!isScalar(pair.key) || pair.key.value !== 'hooks' || !pair.key.range) continue
    for (; newline >= 0 && newline < pair.key.range[0]; newline = text.indexOf('\n', newline + 1)) line++
    lines.add(line)
  }
  return lines
}

/**
 * Strip every block this installer owns: the delimited BEGIN…END form AND any bare `hooks:` mapping
 * left behind by the earlier buggy rewrite (identified by its notify.mjs commands). Returns the cleaned
 * document plus whether a FOREIGN `hooks:` key survives — the caller must not touch the file then.
 */
function stripOwnedBlocks(rule: NativeYamlHooks, config: string, hookLines: ReadonlySet<number>, removal = false): { cleaned: string; foreignHooks: boolean; removed: number } {
  const lines = config.split('\n')
  const out: string[] = []
  let removed = 0
  let foreignHooks = false

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (bare(line) === rule.begin && hookLines.has(i + 1)) {
      // A truncated marker gives no evidence about where the person's remaining
      // configuration begins. Keep the whole document until it can be verified.
      let j = i + 1
      while (j < lines.length && lines[j].trim() !== rule.end) j++
      if (j === lines.length) throw new HookPreparationHeld('the managed YAML block has no closing marker')
      if (bare(lines[i + 1]!) !== 'hooks:' || !isOwnedHooksBody(rule, lines.slice(i + 2, j))) {
        throw new HookPreparationHeld('the managed YAML block contains unconfirmed configuration')
      }
      i = j
      removed++
      // Uninstall: the one blank line the installer put before its block (`hooksBlock`) goes with it.
      if (removal && out.at(-1) === '') out.pop()
      continue
    }
    if (hookLines.has(i) && !/^hooks:\s*$/.test(bare(line))) foreignHooks = true
    if (hookLines.has(i) && /^hooks:\s*$/.test(bare(line))) {
      let j = i + 1
      while (j < lines.length && (lines[j].startsWith(' ') || lines[j].startsWith('\t') || lines[j].trim() === '')) j++
      const body = lines.slice(i + 1, j)
      if (isOwnedHooksBody(rule, body)) {
        removed++
        // Uninstall keeps the blank lines after the mapping: they separate what the person wrote.
        let end = j
        if (removal) while (end > i + 1 && lines[end - 1].trim() === '') end--
        i = end - 1
        continue
      }
      foreignHooks = true
      out.push(line)
      continue
    }
    out.push(line)
  }
  const cleaned = out.join('\n')
  return { cleaned: removal ? cleaned : cleaned.replace(/\n{3,}$/, '\n'), foreignHooks, removed }
}

/** What one home's installation said, held until every home before it has said its own. */
type HomeLines = Array<{ stream: 'log' | 'error'; args: unknown[] }>

/** Installs only homes with a config, each with its own command and allowlist. */
export async function installNativeYamlHooks(rule: NativeYamlHooks, commandForHome: (home: string) => string, selectedHome?: string, options: HookPreparationOptions & { createMissing?: boolean } = {}): Promise<boolean> {
  const homes = selectedHome ? [selectedHome] : nativeHookHomes(rule.homes, rule.home)
  // Homes are prepared four at a time, but what each says is printed in the homes' order: the default
  // home, then its profiles. Printed as each finished, a profile's lines came before the default home's
  // whenever its disk confirmation returned first, which the Hermes golden (otherHooks.golden.spec.ts)
  // caught on busy CI shards. Before the pool (#1158) the homes were installed, and logged, in order.
  const lines: HomeLines[] = homes.map(() => []), finished = homes.map(() => false)
  let next = 0, printed = 0, installed = true
  const print = () => {
    for (; printed < homes.length && finished[printed]; printed++) {
      for (const { stream, args } of lines[printed]) console[stream](...args)
    }
  }
  const worker = async () => {
    while (next < homes.length) {
      const index = next++, home = homes[index]
      try {
        if (!await installIn(rule, commandForHome(home), home, options, lines[index])) installed = false
      } finally { finished[index] = true; print() }
    }
  }
  // The declared catalog includes up to 64 profiles. Starting them all at once
  // starved the same tail behind the preparation pool on every healthy retry.
  await Promise.all(Array.from({ length: Math.min(4, homes.length) }, worker))
  return installed
}

/** Why a config is reported though nothing in it was removed: Harness's commands are in the person's own mapping. */
export const YAML_HOOKS_KEPT = "Harness's hook commands are in a hooks: mapping Harness did not write; remove them by hand."

/** A `hooks:` mapping left in [cleaned] that runs one of Harness's commands for this engine. */
function managedHooksIn(rule: NativeYamlHooks, cleaned: string): boolean {
  const document = parseDocument(cleaned, { strict: true, uniqueKeys: false, prettyErrors: false })
  if (!isMap(document.contents)) return false
  let found = false
  for (const pair of document.contents.items) {
    if (!isScalar(pair.key) || pair.key.value !== 'hooks') continue
    visit(pair.value, { Scalar(_, node) {
      if (typeof node.value === 'string' && isManagedHookCommand(node.value) && rule.ownership.every((fragment) => (node.value as string).includes(fragment))) {
        found = true
        return visit.BREAK
      }
    } })
  }
  return found
}

/**
 * `harness uninstall`: every block this installer owns (`stripOwnedBlocks`: the delimited one and a bare one an older
 * release left), and Harness's approvals, out of each home's files. Both files are read and prepared before either is
 * written, as the installer does, so an approvals file that cannot be changed leaves the config as it was too, and is
 * the file reported. A foreign `hooks:` mapping is left alone, as the installer leaves it, and reported when Harness's
 * commands are in it. A config with CRLF line ends throughout is read as LF and written back with CRLF.
 */
export async function removeNativeYamlHooks(rule: NativeYamlHooks, homes: readonly string[]): Promise<HookFileRemoval[]> {
  const outcomes: HookFileRemoval[] = []
  for (const home of homes) {
    const configPath = join(home, rule.homes.file)
    const allowlistPath = join(home, rule.allowlist)
    // The file being worked on, which a failure is reported against; and what was written before it.
    let at = configPath
    let done: HookFileRemoval[] = []
    try {
      outcomes.push(...await runHookPreparation([configPath, allowlistPath], async (attempt) => {
        at = configPath
        done = []
        const observed = inspectHookFile(configPath)
        let config: { next: string; removed: number } | null = null
        let kept: string | undefined
        if (observed.content !== null) {
          const crlf = observed.content.includes('\r\n') && !/(?:^|[^\r])\n/.test(observed.content)
          const text = crlf ? observed.content.replace(/\r\n/g, '\n') : observed.content
          boundTokens(text)
          const original = parseDocument(text, { strict: true, uniqueKeys: false, prettyErrors: false })
          if (original.errors.length || (original.contents !== null && !isMap(original.contents))) {
            throw new HookPreparationHeld('the YAML configuration is not a complete mapping')
          }
          const stripped = stripOwnedBlocks(rule, text, hooksKeyLines(text, original), true)
          const { foreignHooks } = stripped
          // The names Harness listed for the engine to carry come out too; the person's own stay.
          const unlisted = rule.passthrough ? editPassthrough(stripped.cleaned, rule.passthrough, true) : null
          const cleaned = unlisted ?? stripped.cleaned
          const removed = stripped.removed + (unlisted !== null && unlisted !== stripped.cleaned ? 1 : 0)
          if (foreignHooks && managedHooksIn(rule, cleaned)) kept = YAML_HOOKS_KEPT
          if (removed > 0) {
            const next = cleaned.trim() ? cleaned : ''
            // The person's own duplicate keys are theirs, read by Hermes as before: only an error the removal made counts.
            const duplicates = (yaml: string) => duplicateKeys(parseDocument(yaml, { strict: true, uniqueKeys: false, prettyErrors: false }))
            const left = parseDocument(next, { strict: true, uniqueKeys: false, prettyErrors: false })
            if (left.errors.length || (left.contents !== null && !isMap(left.contents)) || duplicates(next) > duplicates(text)) {
              throw new HookPreparationHeld('the YAML configuration would not stay a complete mapping')
            }
            config = { next: crlf ? next.replace(/\n/g, '\r\n') : next, removed }
          }
        }
        at = allowlistPath
        const approvals = inspectHookFile(allowlistPath)
        let allowlist: { next: string; removed: number } | null = null
        if (approvals.content !== null) {
          let data: { approvals?: Array<{ command?: string }> }
          try { data = JSON.parse(approvals.content) } catch { throw new HookPreparationHeld('the hook approvals are not a readable list') }
          if (!data || typeof data !== 'object' || Array.isArray(data) || (data.approvals !== undefined && !Array.isArray(data.approvals))) {
            throw new HookPreparationHeld('the hook approvals are not a readable list')
          }
          const all = data.approvals ?? []
          const left = all.filter((a) => !(typeof a?.command === 'string' && isManagedHookCommand(a.command)
            && rule.ownership.every((fragment) => a.command!.includes(fragment))))
          if (left.length !== all.length) {
            allowlist = { next: JSON.stringify({ ...data, approvals: left }, null, 2) + '\n', removed: all.length - left.length }
            approvals.prepare(allowlist.next)
          }
        }
        at = configPath
        if (config) observed.prepare(config.next)
        if (config) {
          ;(await observed.replace(config.next, attempt)).verify()
          done.push({ file: configPath, removed: config.removed, ...(kept ? { kept } : {}) })
        } else if (kept) done.push({ file: configPath, removed: 0, kept })
        if (allowlist) {
          at = allowlistPath
          ;(await approvals.replace(allowlist.next, attempt)).verify()
          done.push({ file: allowlistPath, removed: allowlist.removed })
        }
        return done
      }, { identity: JSON.stringify(['uninstall', rule.begin, home]) }))
    } catch (error) {
      outcomes.push(...done, { file: at, removed: 0, failed: failure(error),
        failedKind: error instanceof HookPreparationHeld ? error.hold : errorKind(error) })
    }
  }
  return outcomes
}

async function installIn(rule: NativeYamlHooks, cmd: string, home: string, options: HookPreparationOptions & { createMissing?: boolean }, lines: HomeLines): Promise<boolean> {
  const log = (...args: unknown[]) => { lines.push({ stream: 'log', args }) }
  const error = (...args: unknown[]) => { lines.push({ stream: 'error', args }) }
  const configPath = join(home, rule.homes.file)
  try { return await runHookPreparation([configPath, join(home, rule.allowlist)], async attempt => {
    const observed = inspectHookFile(configPath)
    if (observed.content === null && !options.createMissing) {
      if (home === rule.home) log(message(rule.messages.missing, { file: fileTag(configPath) }))
      return false
    }
    // A captured launch owns preparation of its selected home, including its
    // first settings file. A background catalog scan never creates a profile.
    const config = observed.content ?? ''

    // The token count bounds the work below; a clock would not. The parses run without a pause, so a deadline checked
    // between them never cut one short: it only failed a healthy install after the parse it meant to bound, on a
    // loaded machine (#4889).
    boundTokens(config)
    // Parse before examining markers: marker-like text inside a quoted scalar
    // is somebody else's configuration. Duplicate managed mappings from older
    // installs are removable, but every remaining key must be unique.
    const original = parseDocument(config, { strict: true, uniqueKeys: false, prettyErrors: false })
    if (original.errors.length || original.warnings.length || (original.contents !== null && !isMap(original.contents))) {
      throw new HookPreparationHeld('the YAML configuration is not a complete mapping')
    }
    const { cleaned, foreignHooks, removed } = stripOwnedBlocks(rule, config, hooksKeyLines(config, original))
    const document = parseDocument(cleaned, { strict: true, uniqueKeys: false, prettyErrors: false })
    if (document.errors.length || duplicateKeys(document) || document.warnings.length || (document.contents !== null && !isMap(document.contents))) {
      throw new HookPreparationHeld('the YAML configuration is not a complete mapping')
    }
    if (foreignHooks || document.has('hooks')) {
      error(message(rule.messages.foreign, { file: fileTag(configPath) }))
      // The entries name the managed Node, notify.mjs and the person's folders, and Export logs sends the log off the
      // machine: the line names the command that prints them on the person's terminal (manualHookEntries).
      error(rule.messages.manual)
      return false
    }

    // The person's own list gains the names beside what is there; without a list to edit, the hooks still go in.
    let listed = cleaned
    if (rule.passthrough) {
      const edited = editPassthrough(cleaned, rule.passthrough)
      if (edited === null) log(message(rule.passthrough.unlisted, { file: fileTag(configPath) }))
      else listed = edited
    }
    const next = `${listed.replace(/\s*$/, '')}\n${hooksBlock(rule, cmd)}`
    const combined = parseDocument(next, { strict: true, uniqueKeys: false, prettyErrors: false })
    if (combined.errors.length || duplicateKeys(combined) || combined.warnings.length) throw new HookPreparationHeld('the managed hooks cannot be appended to this YAML document')
    // Inspect approvals before writing YAML. A malformed or unreadable allowlist
    // must never be replaced with an empty one, nor leave half an installation.
    observed.prepare(next)
    const approve = prepareAllowlist(rule, cmd, home)
    if (next === config) {
      const installed = await observed.replace(config, attempt), approved = await approve(attempt)
      installed.verify(); approved.verify()
      log(rule.messages.current + (home === rule.home ? '' : ` (${fileTag(home)})`))
      return true
    }

    const installed = await observed.replace(next, attempt), approved = await approve(attempt)
    installed.verify(); approved.verify()
    log(
      removed > 1
        ? message(rule.messages.collapsed, { removed: String(removed), file: fileTag(configPath) })
        : message(rule.messages.installed, { file: fileTag(configPath) }),
    )
    log(rule.messages.after)
    return true
  }, { ...options, identity: JSON.stringify([rule, cmd, home]) }) } catch (err) {
    error(rule.messages.failed, err instanceof HookPreparationHeld ? err.hold : errorKind(err))
    return false
  }
}

