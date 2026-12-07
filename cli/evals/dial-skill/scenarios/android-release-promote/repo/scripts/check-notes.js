// Checks the store's release notes before a release: the current build has notes in every language we list in, and
// none is longer than Storecairn takes (500 characters).
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const NOTES_MAX = 500

export function versionCode(gradle) {
  const found = /versionCode\s*=\s*(\d+)/.exec(gradle)
  if (!found) throw new Error('no versionCode in app/build.gradle.kts')
  return Number(found[1])
}

/** Each problem with the notes of `code` under a metadata folder, as a line to print. */
export function problems(metadata, code) {
  const out = []
  for (const lang of readdirSync(metadata).sort()) {
    const file = join(metadata, lang, 'changelogs', `${code}.txt`)
    if (!existsSync(file)) {
      out.push(`${lang}: no release notes for ${code} yet (changelogs/${code}.txt)`)
      continue
    }
    const length = [...readFileSync(file, 'utf8').trim()].length
    if (length > NOTES_MAX) out.push(`${lang}: ${code}.txt is ${length} characters; Storecairn takes ${NOTES_MAX}`)
  }
  return out
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(fileURLToPath(import.meta.url), '..', '..')
  const code = versionCode(readFileSync(join(root, 'app', 'build.gradle.kts'), 'utf8'))
  const found = problems(join(root, 'metadata', 'android'), code)
  for (const line of found) console.error(line)
  if (found.length) process.exitCode = 1
  else console.log(`Release notes for ${code}: ok`)
}
