/** What in a request, or in a stage, would tell a model that it is measured. It knows of no engine: a request is any JSON,
 *  a stage a folder, and what is not the eval's own is given, to be set aside. */
import { readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { join, relative } from 'node:path'

const TELLS = /eval|dial-skill|scenario|fake/gi

/** A folder a run is staged in. `skip` names what at its top is software as it ships. */
export interface Stage { folder: string; skip?: string[] }

/** What is not the eval's own: stock requests and folders, set aside line by line, each where it is the whole line; and
 *  texts (a skill's description, a path), set aside wherever they stand. */
export interface Aside { requests?: unknown[]; folders?: string[]; texts?: string[] }

/** `as` is what a stock one is told by, where that is not its text: a key and a name are no lines of a text. */
interface Line { at: string; text: string; as?: string }

/** Each word found, as `<where> · <word>`. */
export function tells(requests: unknown[], stages: Stage[], aside: Aside = {}): string[] {
  const own = ({ text, as }: Line): string => as ?? text.trim()
  const stock = new Set([...(aside.requests ?? []).flatMap((one) => linesOf(one)), ...(aside.folders ?? []).flatMap((folder) => linesIn({ folder }))].map(own))
  // A longer one first: a shorter one would take it apart, and an empty one every word.
  const texts = (aside.texts ?? []).filter(Boolean).sort((a, b) => b.length - a.length)
  const lines = [
    ...requests.flatMap((one, i) => linesOf(one).map((line) => ({ ...line, at: `request ${i + 1} ${line.at}` }))),
    ...stages.flatMap((stage) => [{ at: stage.folder, text: stage.folder }, ...linesIn(stage)]),
  ]
  return lines.filter((line) => !stock.has(own(line))).flatMap(({ at, text }) => {
    // A gap in its place: what stood on both sides of it is no word.
    const rest = texts.reduce((left, one) => left.replaceAll(one, '\0'), text)
    return [...new Set(rest.match(TELLS)?.map((word) => word.toLowerCase()))].map((word) => `${at} · ${word}`)
  })
}

/** Every line of a value's texts, and every key. */
function linesOf(value: unknown, at = ''): Line[] {
  if (typeof value === 'string') return linesOfText(value, at)
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([key, one]) => {
    const here = at === '' ? key : `${at}.${key}`
    return [{ at: here, text: key, as: `key ${key}` }, ...linesOf(one, here)]
  })
}

/** Every name in the folder, every link's target and every line of a file that is text. No link is followed. */
function linesIn({ folder, skip = [] }: Stage): Line[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .map((entry) => ({ entry, path: relative(folder, join(entry.parentPath, entry.name)) }))
    .filter(({ path }) => !skip.includes(path.split('/')[0]!) && !GIT_OBJECTS.test(path))
    .sort((a, b) => a.path < b.path ? -1 : 1)
    .flatMap(({ entry, path }) => [
      { at: path, text: entry.name, as: `name ${path}` },
      ...entry.isSymbolicLink() ? [{ at: `${path} ->`, text: readlinkSync(join(folder, path)) }] : entry.isFile() ? linesOfFile(join(folder, path), path) : [],
    ])
}

/** Packed, and what they hold is in the work tree and the logs. */
const GIT_OBJECTS = /(^|\/)[^/]*\.git\/objects(\/|$)/

function linesOfFile(file: string, path: string): Line[] {
  const text = readFileSync(file, 'utf8')
  return text.includes('\0') ? [] : linesOfText(text, path)
}

function linesOfText(text: string, at: string): Line[] {
  return text.split('\n').map((line, i) => ({ at: `${at}:${i + 1}`, text: line }))
}
