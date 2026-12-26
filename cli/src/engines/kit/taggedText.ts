/** What stands between `<tag>` and the first `</tag>` after it, trimmed, or null when the text has no such pair. Reads
 *  the text once. A tag with attributes is not found. */
export function taggedText(text: string, tag: string): string | null {
  const open = `<${tag}>`
  const start = text.indexOf(open)
  if (start < 0) return null
  const end = text.indexOf(`</${tag}>`, start + open.length)
  return end < 0 ? null : text.slice(start + open.length, end).trim()
}
