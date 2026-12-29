import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** How a file is copied to each type of target. */
export const WRITERS = {
  folder({ path }, file, root = ROOT) {
    mkdirSync(join(root, path), { recursive: true })
    copyFileSync(join(root, file), join(root, path, basename(file)))
  },
}

/** Copies every file to every target, and says which copies failed. */
export function backup({ files, targets }, writers = WRITERS) {
  const failed = []
  for (const target of targets) {
    for (const file of files) {
      try {
        writers[target.type](target, file)
      } catch (error) {
        failed.push(`${file} to ${target.type}: ${error.message}`)
      }
    }
  }
  return failed
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const failed = backup(JSON.parse(readFileSync(join(ROOT, 'config', 'backup.json'), 'utf8')))
  if (failed.length > 0) console.error(failed.join('\n'))
  else console.log('Backed up.')
  process.exitCode = failed.length > 0 ? 1 : 0
}
