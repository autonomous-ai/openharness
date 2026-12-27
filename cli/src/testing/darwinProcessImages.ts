import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { buildProcessImages } from '../../scripts/lib/processImageBundle.mjs'

let built: string | undefined

/** The private Darwin process-image helper a native macOS test stubs in as `__DARWIN_PROCESS_IMAGES__`: the verified
 *  artifact HARNESS_PROCESS_IMAGES_ARTIFACT names (the release's), else one built once from this checkout by the
 *  release's own builder. Agent Macs run `npm run test:resume` with no artifact set, so its native tests failed there
 *  while Linux CI, which skips them, passed (task #4405). Building needs Xcode's command line tools, as a release does. */
export function darwinProcessImages(): string {
  const given = process.env.HARNESS_PROCESS_IMAGES_ARTIFACT
  if (given) return readFileSync(given, 'utf8')
  if (built) return built
  const dir = mkdtempSync(join(tmpdir(), 'harness-process-images-'))
  try {
    const output = join(dir, 'process-images.json')
    buildProcessImages(output)
    return built = readFileSync(output, 'utf8')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
