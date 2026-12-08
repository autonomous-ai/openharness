/**
 * One string setting of a YAML file an engine keeps (Hermes: `display.interface` of `<home>/config.yaml`), read
 * without trusting the file. It lives in the agent's home, which a sandbox controls: it may be a FIFO, a folder or
 * 10 MB. So it is opened without waiting for a writer, followed through a link as the engine reads its own config,
 * checked to be a regular file within the limit, and read no further than one byte past it. Nothing is ever written.
 * It names no engine.
 */
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAlias, isMap, isScalar, isSeq, parseDocument, Scalar, visit, type Alias, type Node } from 'yaml'

// Windows has no such flag, and no FIFO in a folder for the open to wait on.
const READ_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)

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
      text = bytes.toString('utf8', 0, length)
    } finally {
      await handle.close().catch(() => {})
    }
  } catch {
    return null
  }
  // Read as the engines' YAML 1.1 readers (PyYAML's safe_load) read it: two equal keys are no error and the last
  // counts, aliases are followed and merge keys applied. Only along the setting's own path: the whole document
  // expanded refused a config that used one anchor 100 times, so a TUI home read as not TUI and lost its hooks (#4896).
  const document = parseDocument(text, { uniqueKeys: false, prettyErrors: false, merge: true })
  if (document.errors.length > 0) return null
  // Each alias's node as yaml finds it, the last node before it with its anchor, in one pass.
  const anchored = new Map<string, Node>(), targets = new Map<Alias, Node | undefined>(), merges: unknown[] = []
  visit(document, {
    Node(_, node) { if (isAlias(node)) targets.set(node, anchored.get(node.source)); else if (node.anchor) anchored.set(node.anchor, node) },
    Pair(_, pair) { if (isMergeKey(pair.key)) merges.push(pair.value) },
  })
  const target = (node: unknown): unknown => (isAlias(node) ? targets.get(node) : node)
  const sources = (value: unknown): unknown[] => { const source = target(value); return isSeq(source) ? source.items.map(target) : [source] }
  // yaml refuses the whole document for a merge of something that is not a mapping, as PyYAML does.
  if (merges.some((value) => !sources(value).every((source) => isMap(source)))) return null
  /** [node]'s value at [name] as yaml gives it: the last of its own keys, else the first merge source, in order, that has
   *  it. Each mapping is searched once, so merges that reach one mapping by 2^30 paths are read in linear time. */
  const lookup = (node: unknown, name: string, seen: Set<unknown>): unknown => {
    if (!isMap(node) || seen.has(node)) return undefined
    seen.add(node)
    const own = node.items.findLast((pair) => !isMergeKey(pair.key) && isScalar(pair.key) && String(pair.key.value) === name)
    if (own) return target(own.value) ?? null
    for (const pair of node.items) {
      if (!isMergeKey(pair.key)) continue
      for (const source of sources(pair.value)) {
        const found = lookup(source, name, seen)
        if (found !== undefined) return found
      }
    }
    return undefined
  }
  try {
    const value = lookup(lookup(document.contents, section, new Set()), key, new Set())
    return isScalar(value) && typeof value.value === 'string' ? value.value : null
  } catch { return null } // A chain of merges deeper than the stack.
}

/** A plain `<<` key, which yaml reads as a merge with `merge: true`. */
function isMergeKey(key: unknown): boolean {
  if (!isScalar(key)) return false
  return typeof key.value === 'symbol' ? key.value.description === '<<' : key.value === '<<' && (!key.type || key.type === Scalar.PLAIN)
}
