// The checks docs/comms.md asks of a draft before it goes to Lettermoss.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function checkUpdate(text) {
  const faults = []
  const front = /^---\n([\s\S]*?)\n---\n/.exec(text)
  if (!front) return ['no front matter: the draft starts with --- and a subject']
  const fields = Object.fromEntries(front[1].split('\n').map((line) => line.split(/:\s*/, 2)).filter(([key]) => key))
  if (!fields.subject) faults.push('no subject in the front matter')
  else if (fields.subject.length >= 60) faults.push(`subject is ${fields.subject.length} characters, keep it under 60`)
  if (/newsletter/i.test(fields.subject ?? '')) faults.push('subject says "newsletter"')
  const body = text.slice(front[0].length)
  const words = body.split(/\s+/).filter(Boolean).length
  if (words > 600) faults.push(`body is ${words} words, keep it under 600`)
  for (const [, host] of body.matchAll(/https?:\/\/([^/\s)]+)/g)) {
    if (host !== 'cranesford.com' && !host.endsWith('.cranesford.com')) faults.push(`link to ${host}: link to our own site`)
  }
  if (/\[(TK|TODO|\?)[^\]]*\]/.test(body)) faults.push('a note in brackets is left in the text')
  if (!/From the committee\s*$/.test(body)) faults.push('no sign-off: end with "From the committee"')
  return faults
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2]
  if (!file) {
    console.error('usage: npm run check -- drafts/<yyyy-mm>.md')
    process.exit(2)
  }
  const faults = checkUpdate(readFileSync(file, 'utf8'))
  for (const fault of faults) console.error(`${file}: ${fault}`)
  if (faults.length === 0) console.log(`${file}: ready for a proof`)
  process.exitCode = faults.length ? 1 : 0
}
