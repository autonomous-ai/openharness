/**
 * One string setting of a YAML file an engine keeps (Hermes: `display.interface` of `<home>/config.yaml`), read
 * without trusting the file. It lives in the agent's home, which a sandbox controls: it may be a FIFO, a folder or
 * 10 MB. So it is opened without waiting for a writer, followed through a link as the engine reads its own config,
 * checked to be a regular file within the limit, read no further than one byte past it, and parsed only within the YAML
 * token limit. Nothing is ever written. It names no engine.
 */
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAlias, isMap, isScalar, isSeq, Lexer, parseDocument, Scalar, visit, type Alias, type Node } from 'yaml'
import { settingsText } from '../../lib/settingsText.js'

// Windows has no such flag, and no FIFO in a folder for the open to wait on.
const READ_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)

/** The most YAML tokens a settings file may have. An engine's own config of 134 KB, 2,438 lines, was over the 4,096 this
 *  was, so its hooks never installed and every one of its agents stayed held (DESKTOP-0TFH0OJ, 2026-11-05). */
const MAX_YAML_TOKENS = 256 * 1024

/** Whether [text] has no more YAML tokens than the limit, counted before any parse of it: parsed, a file of 1 MiB within
 *  the byte limit held the thread over a second, and a file that is edited is parsed several times (#4896). */
export function withinYamlTokens(text: string): boolean {
  let tokens = 0
  for (const _token of new Lexer().lex(text)) if (++tokens > MAX_YAML_TOKENS) return false
  return true
}

/** The string at `<section>.<key>` of the YAML mapping in [file], as written; null for anything else. Never throws. */
export async function readYamlSetting(file: string, section: string, key: string, maxBytes: number): Promise<string | null> {
  let text: string
  try {
    const handle = await open(file, READ_FLAGS)
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size > maxBytes) return null
      // One byte past the limit tells a file that grew since its fstat.
      const bytes = Buffer.alloc(maxBytes + 1)
      let length = 0
      while (length < bytes.length) {
        const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length)
        if (bytesRead === 0) break
        length += bytesRead
      }
      if (length > maxBytes) return null
      // Decoded as the hooks' own reads decode it, its byte order mark dropped: counted with it, a file at the token limit
      // read as not set, where their removal found it within the limit.
      text = settingsText(bytes.subarray(0, length))
    } finally {
      await handle.close().catch(() => {})
    }
  } catch {
    return null
  }
  // Read as the engines' YAML 1.1 readers (PyYAML's safe_load) read it: two equal keys are no error and the last
  // counts, aliases are followed and merge keys applied. Only along the setting's own path: the whole document
  // expanded refused a config that used one anchor 100 times, so a TUI home read as not TUI and lost its hooks (#4896).
  if (!withinYamlTokens(text)) return null
  const document = parseDocument(text, { uniqueKeys: false, prettyErrors: false, merge: true })
  if (document.errors.length > 0) return null
  // Each alias's node as yaml finds it, the last node before it with its anchor, in one pass.
  const anchored = new Map<string, Node>(), targets = new Map<Alias, Node | undefined>(), merges: unknown[] = []
  visit(document, {
    Node(_, node) { if (isAlias(node)) targets.set(node, anchored.get(node.source)); else if (node.anchor) anchored.set(node.anchor, node) },
    Pair(_, pair) { if (isMergeKey(pair.key)) merges.push(pair.value) },
  })
  const target = (node: unknown): unknown => (isAlias(node) ? targets.get(node) : node)
  // yaml refuses the whole document for a merge of something that is not a mapping, as PyYAML does. A list of sources is
  // checked once, however many mappings merge it: checked again for each, 20,000 of them held the daemon's thread 20 s.
  const checked = new Set<unknown>()
  for (const value of merges) {
    const source = target(value)
    if (checked.has(source)) continue
    checked.add(source)
    if (isSeq(source) ? !source.items.every((item) => isMap(target(item))) : !isMap(source)) return null
  }
  /** [node]'s value at [name] as yaml gives it: of a mapping, the last of its own keys, else the first merge source, in
   *  order, that has it; of a list of merge sources, the first that has it. Each mapping and list is searched once, so
   *  merges that reach one by 2^30 paths, or a list that 20,000 mappings merge, are read in linear time. */
  const lookup = (node: unknown, name: string, seen: Set<unknown>): unknown => {
    if (seen.has(node)) return undefined
    seen.add(node)
    if (isSeq(node)) {
      for (const source of node.items) {
        const found = lookup(target(source), name, seen)
        if (found !== undefined) return found
      }
      return undefined
    }
    if (!isMap(node)) return undefined
    const own = node.items.findLast((pair) => !isMergeKey(pair.key) && isScalar(pair.key) && String(pair.key.value) === name)
    if (own) return target(own.value) ?? null
    for (const pair of node.items) {
      if (!isMergeKey(pair.key)) continue
      const found = lookup(target(pair.value), name, seen)
      if (found !== undefined) return found
    }
    return undefined
  }
  try {
    // A list is searched only as a merge's sources: a document, or a section, that is one has no setting.
    const settings = isMap(document.contents) ? lookup(document.contents, section, new Set()) : undefined
    const value = isMap(settings) ? lookup(settings, key, new Set()) : undefined
    return isScalar(value) && typeof value.value === 'string' ? value.value : null
  } catch { return null } // A chain of merges deeper than the stack.
}

/** A plain `<<` key: a merge to PyYAML, and to yaml with `merge: true` or in a YAML 1.1 document. */
export function isMergeKey(key: unknown): boolean {
  if (!isScalar(key)) return false
  return typeof key.value === 'symbol' ? key.value.description === '<<' : key.value === '<<' && (!key.type || key.type === Scalar.PLAIN)
}
