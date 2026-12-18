import { readFileSync } from 'node:fs'

export function contents(manual) {
  return [...manual.matchAll(/^(##+) (.+)$/gm)].map(([, marks, title]) => '- ' + title)
}

if (import.meta.main) {
  console.log(contents(readFileSync(new URL(`../manuals/${process.argv[2]}.md`, import.meta.url), 'utf8')).join('\n'))
}
