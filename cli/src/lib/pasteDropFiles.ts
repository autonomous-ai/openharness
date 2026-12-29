/**
 * Where bytes from a client-side paste/drop land on disk on THIS machine, and how long they stick
 * around. Two callers share this one directory and one prune sweep:
 *
 *  - `pasteImage()`'s no-native-clipboard fallback (osClipboard.ts returned 'unavailable') — needs
 *    the file only long enough for the OS to ingest it on a successful clipboard write, but on the
 *    fallback path the path itself is what gets pasted, so it has to keep resolving afterwards.
 *  - `pasteFile()` (a dropped non-image file) — ALWAYS just writes and pastes the path; there is no
 *    clipboard step to skip.
 *
 * Both need the same thing: a durable-enough file and a bound on how much accumulates over time.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { env } from '../config/env.js'

/** Where they land. */
const PASTE_DROPS_DIR = join(env.ADAPTER_DATA_DIR, 'paste-drops')
const RETENTION_MS = 24 * 60 * 60 * 1000

/** Best-effort: a prune failure must never block a paste/drop that is otherwise fine. */
async function pruneStale(): Promise<void> {
  try {
    const now = Date.now()
    const entries = await readdir(PASTE_DROPS_DIR)
    await Promise.all(entries.map(async (name) => {
      const path = join(PASTE_DROPS_DIR, name)
      try {
        const info = await stat(path)
        if (now - info.mtimeMs > RETENTION_MS) await rm(path, { force: true })
      } catch { /* raced with something else touching the same file — ignore */ }
    }))
  } catch { /* directory not there yet, or unreadable — nothing to prune */ }
}

async function ensureDir(): Promise<void> {
  await mkdir(PASTE_DROPS_DIR, { recursive: true })
  await pruneStale()
}

/**
 * A file name a client sent, as it may stand in a path someone reads: letters of every language, digits, spaces,
 * dots, dashes and underscores stay, anything else (separators, symbols, what shows nothing) becomes _. The gateway's
 * kept files take the same rule.
 */
export const plainFileName = (name: string): string =>
  name.replaceAll(/[^\p{L}\p{M}\p{N} ._-]|\p{Default_Ignorable_Code_Point}/gu, '_')

/** One path segment after a random prefix, never read as a path itself; capped, with a generic name if nothing
 *  usable survives. */
function sanitizeFilename(name: string): string {
  const stripped = plainFileName(name.trim()).slice(-120)
  return stripped.length > 0 ? stripped : 'file'
}

/** Writes `bytes` to a freshly named PNG file under the harness data dir, pruning anything older
 *  than a day from the same directory first, and returns its absolute path. Used only by
 *  `pasteImage()`'s fallback path — the name is opaque (a PNG needs no recognizable name) and does
 *  not carry a client-supplied filename. */
export async function writePasteImageFile(bytes: Uint8Array): Promise<string> {
  await ensureDir()
  const path = join(PASTE_DROPS_DIR, `${randomUUID()}.png`)
  await writeFile(path, bytes)
  return path
}

/** Writes `bytes` under a name derived from `originalFilename` (sanitized, prefixed with a short
 *  random id to avoid collisions) so the path pasted into the pane stays recognizable — e.g.
 *  `.../a1b2c3d4-report.pdf` rather than an opaque id. Used by `pasteFile()` for a dropped file. */
export async function writePasteDropFile(originalFilename: string, bytes: Uint8Array): Promise<string> {
  await ensureDir()
  const path = dropPath(originalFilename)
  await writeFile(path, bytes)
  return path
}

const dropPath = (originalFilename: string) => join(PASTE_DROPS_DIR, `${randomUUID().slice(0, 8)}-${sanitizeFilename(originalFilename)}`)
