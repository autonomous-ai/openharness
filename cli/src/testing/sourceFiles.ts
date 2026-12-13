import { readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Every file under [root], as a path from it with `/` on every platform, but those in a folder whose name starts with a
 * dot. Specs that read the daemon's source list it here: engines/pluginPosts.spec.ts makes and removes scratch folders
 * in src/.tmp while they run, and one that went mid-walk failed the walk with ENOENT.
 */
export function sourceFiles(root: string): string[] {
  const walk = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const file = dir ? `${dir}/${entry.name}` : entry.name
    return !entry.isDirectory() ? [file] : entry.name.startsWith('.') ? [] : walk(file)
  })
  return walk('')
}

/**
 * The lines without their comments, so line numbers stay and the code beside a comment is still read. A comment starts
 * outside a string literal, at a line's start or after whitespace, which a URL's `://` is not: `//` to the line's end,
 * `/*` to its `*\/` on this line or a later one, and `#` in a shell script. A literal ends with its line, so a quote in a
 * regular expression hides no more than the rest of that line.
 */
export function withoutComments(lines: string[], shell: boolean): string[] {
  let inBlock = false
  return lines.map((line) => {
    let code = ''
    let quote = ''
    for (let at = 0; at < line.length; at++) {
      const char = line[at]
      if (inBlock) {
        if (line.startsWith('*/', at)) { inBlock = false; at++ }
        continue
      }
      if (quote) {
        // An escaped character, a quote among them, does not end the literal.
        if (char === '\\') { code += line.slice(at, at + 2); at++; continue }
        if (char === quote) quote = ''
      } else {
        const starts = at === 0 || /\s/.test(line[at - 1])
        if (starts && (shell ? char === '#' : line.startsWith('//', at))) break
        if (starts && !shell && line.startsWith('/*', at)) { inBlock = true; at++; continue }
        if (/['"`]/.test(char)) quote = char
      }
      code += char
    }
    return code
  })
}
