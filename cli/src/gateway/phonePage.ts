/**
 * A page of a chat (`session_get`'s answer) as a phone gets it (#6167): what its chat draws, and nothing it never
 * reads. A page carried pasted pictures, a tool's whole output and thinking to the phone each time a chat was opened
 * (40 tools begun with a 1 MB picture: 1,828 KB sealed, 25 KB of it drawn).
 *
 * What a phone doesn't read is written down once, in lib/slimForRelay.ts, for live events; a page's events take it
 * from there, so a field added later is left out of both. The page keeps besides what its chat draws that a live
 * event does not carry: how many pictures there were (for the bubble's words), the agent's commentary, and a failed
 * tool's words. A tool's input comes in the shape the phone draws (#6163): a patch's frame and file lines, an edit's
 * path, a command, path or search to 2,000 characters.
 *
 * Done where the answer leaves for the phone (gateway.ts `reply`), never in the core: every other reader keeps the
 * whole page. Pure; never changes what it is given.
 */
import { slimForRelay } from '../lib/slimForRelay.js'

type Fields = Record<string, unknown>

/** A command, path or search: its start, to this many characters, the last one '…' when it was cut. A command
 *  long enough to be read whole when its line is opened (#6163); a file's content is not sent. */
const INPUT_STRING = 2_000
const INPUT_ITEMS = 50
const INPUT_DEPTH = 4

/** The tools whose input is a file's content: only its path goes. A notebook's path first, as the phone shows the
 *  first string it finds when it finds none of its keys. */
const EDITS: ReadonlySet<string> = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
/** The names engines give an edit's file, each engine's own (Pi, omp, OpenClaw, Amp, Hermes, Copilot, Cursor and
 *  OpenCode `path`, OpenCode 1 and Kilo `filePath`, Antigravity `TargetFile` and `target_file`): it goes as
 *  `file_path`, the name the phone looks for. An edit names one file; several come only
 *  in a patch, whose frame lines are kept. */
const EDIT_FILES = ['file_path', 'path', 'filePath', 'TargetFile', 'target_file'] as const

const BEGIN_PATCH = '*** Begin Patch'
const END_PATCH = '*** End Patch'
const PATCH_FILE_LINE = /^\*\*\* (?:Update File|Add File|Delete File|Move to): /

export function pageForPhone(page: Fields): Fields {
  return Array.isArray(page.events) ? { ...page, events: page.events.map(eventForPhone) } : page
}

function eventForPhone(event: unknown): unknown {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return event
  const slim = slimForRelay(event as Fields)
  if (slim === event) return event
  const given = (event as Fields).payload as Fields
  const payload = { ...(slim.payload as Fields) }
  switch ((event as Fields).type) {
    case 'user_message':
      // How many there were, never what they were.
      if (Array.isArray(given.images)) {
        payload.images = given.images.map((image: unknown) => {
          const type = (image as { media_type?: unknown } | null)?.media_type
          return typeof type === 'string' ? { media_type: cut(type) } : {}
        })
      }
      break
    case 'text_delta':
      if (given.commentary === true) payload.commentary = true
      break
    case 'tool_start':
      if ('input' in given) payload.input = inputForPhone(given.tool, given.input)
      break
    case 'tool_end':
      if (given.isError === true && typeof given.output === 'string') payload.output = cut(given.output)
      break
  }
  return { ...slim, payload }
}

function inputForPhone(tool: unknown, input: unknown): unknown {
  if (typeof input === 'string') return isPatch(tool, input) ? patchFrame(input) : cut(input)
  if (!input || typeof input !== 'object' || Array.isArray(input)) return bounded(input)
  const given = input as Fields
  const edit = typeof tool === 'string' && EDITS.has(tool)
  const kept: Fields = {}
  if (edit) {
    if (typeof given.notebook_path === 'string') kept.notebook_path = cut(given.notebook_path)
    const file = EDIT_FILES.map((key) => given[key]).find((value) => typeof value === 'string')
    if (typeof file === 'string') kept.file_path = cut(file)
  }
  for (const [key, value] of Object.entries(given).slice(0, INPUT_ITEMS)) {
    if (typeof value === 'string' && isPatch(tool, value)) kept[key] = patchFrame(value)
    else if (!edit) {
      const inner = bounded(value, 2)
      if (inner !== undefined) kept[key] = inner
    }
  }
  return kept
}

/** A patch's text, or, for Codex's patch tool, a script that holds one (its code mode). A command that runs one
 *  (`apply_patch <<'EOF'`) is a command, cut as one. */
function isPatch(tool: unknown, text: string): boolean {
  return text.trimStart().startsWith(BEGIN_PATCH) || (tool === 'ApplyPatch' && text.includes(BEGIN_PATCH))
}

/** A patch's frame and file lines alone, as real lines. A patch cut short keeps no End Patch line, so its files are
 *  not taken for all of them. */
function patchFrame(text: string): string {
  const start = text.indexOf(BEGIN_PATCH)
  // In a script, the patch is a string whose lines are written `\n`: read as the script's string it is.
  const body = text.startsWith(`${BEGIN_PATCH}\\n`, start) ? stringLiteral(text, start) : text.slice(start)
  const lines: string[] = []
  for (const line of body.split('\n')) {
    if (line.startsWith(BEGIN_PATCH) && !lines.length) lines.push(BEGIN_PATCH)
    else if (PATCH_FILE_LINE.test(line)) lines.push(cut(line.replace(/\r$/, '')))
    // In a script its closing quote may follow it.
    else if (line.startsWith(END_PATCH)) { lines.push(END_PATCH); break }
  }
  return lines.join('\n')
}

/** The string a script's literal holds from `start` to its closing quote (the character before `start`). */
function stringLiteral(text: string, start: number): string {
  const quote = text[start - 1]
  let out = ''
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!
    if (ch === quote) break
    if (ch !== '\\') { out += ch; continue }
    const next = text[++i] ?? ''
    if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 1, i + 5))) { out += String.fromCharCode(parseInt(text.slice(i + 1, i + 5), 16)); i += 4 }
    else out += next === 'n' ? '\n' : next === 't' ? '\t' : next === 'r' ? '\r' : next
  }
  return out
}

/** Any other input: strings cut, lists and objects to their first 50 entries, nothing nested past four levels. */
function bounded(value: unknown, depth = 1): unknown {
  if (typeof value === 'string') return cut(value)
  if (value === null || typeof value !== 'object') return value
  if (depth > INPUT_DEPTH) return undefined
  if (Array.isArray(value)) return value.slice(0, INPUT_ITEMS).map((item) => bounded(item, depth + 1)).filter((item) => item !== undefined)
  const kept: Fields = {}
  for (const [key, item] of Object.entries(value).slice(0, INPUT_ITEMS)) {
    const inner = bounded(item, depth + 1)
    if (inner !== undefined) kept[key] = inner
  }
  return kept
}

/** `text`'s start, `INPUT_STRING` characters at most with the '…' that says it was cut, never between the two halves
 *  of a character. */
function cut(text: string): string {
  if (text.length <= INPUT_STRING) return text
  const end = /[\uD800-\uDBFF]/.test(text[INPUT_STRING - 2]!) ? INPUT_STRING - 2 : INPUT_STRING - 1
  return `${text.slice(0, end)}…`
}
