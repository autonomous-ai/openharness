/**
 * The agent browser's image, built on this machine from the files in the CLI (assets.ts); there is no registry. Its
 * tag names those files' hash and the ISO week, so a new CLI or a new week builds a fresh image (and so a current
 * Chrome), in the background while the older image keeps serving.
 */
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { errorKind } from '../../lib/log.js'
import { removeQuietly } from '../../lib/removePath.js'
import { browserAssetsHash, browserContextFiles } from './assets.js'
import { PodmanError, type Podman } from './podman.js'

const BUILD_TIMEOUT_MS = 15 * 60_000
const FAILURE_LINES = 50
const REPOSITORY = 'harness-browser'

/** `harness-browser:<hash>-<ISO year>w<ISO week>`, the week two digits so tags sort. */
export function imageTag(hash: string, now: Date): string {
  // The ISO week's year is the year of its Thursday.
  const thursday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 3 - ((now.getUTCDay() + 6) % 7)))
  const year = thursday.getUTCFullYear()
  const week = 1 + Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / (7 * 86_400_000))
  return `${REPOSITORY}:${hash}-${year}w${String(week).padStart(2, '0')}`
}

interface Image { name: string; created: number; containers: number }

/** This machine's harness-browser images, each by its tags. Podman names a locally built image `localhost/…`. */
async function listImages(podman: Podman): Promise<Image[]> {
  const { stdout } = await podman.run(['images', '--format', 'json', '--filter', `reference=localhost/${REPOSITORY}`])
  // An image whose tags were all removed has no Names.
  const rows = JSON.parse(stdout) as Array<{ Names?: string[]; Created: number; Containers: number }>
  return rows.flatMap(row => (row.Names ?? [])
    .map(name => name.replace(/^localhost\//, ''))
    .filter(name => name.startsWith(`${REPOSITORY}:`))
    .map(name => ({ name, created: row.Created, containers: row.Containers })))
}

/** A real context dir, never stdin: a Containerfile read from stdin has no context, and its COPY lines need the files. */
async function build(podman: Podman, tag: string): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'harness-browser-build-'))
  try {
    for (const [name, content] of Object.entries(browserContextFiles())) await writeFile(join(dir, name), content)
    await podman.run(['build', '-t', tag, dir], { timeoutMs: BUILD_TIMEOUT_MS })
  } catch (error) {
    // The build's own output says why (apt's error is on stdout); Podman's message names only the step that failed.
    const output = (error instanceof PodmanError && error.output) || (error as Error).message
    throw new PodmanError('image_failed', output.split('\n').slice(-FAILURE_LINES).join('\n'))
  } finally {
    removeQuietly(dir)
  }
}

// One build at a time per Podman: a second browser starting while the image builds waits on the same build, and a
// build for a newer tag waits for the one in flight.
const inFlight = new WeakMap<Podman, { tag: string; done: Promise<void> }>()
// The tag whose build failed last, and when, per Podman, until it builds: only the person's Start or Retry builds it
// again (decision 10). Built again at every start, a tag that does not build took minutes of CPU at each of an agent's
// stops and commands and at each restart, while its browser ran on the older image all along (review, #5080).
const failed = new WeakMap<Podman, { tag: string; at: number }>()

/** The build's log lines, logged once however many browsers wait on it. No tag: a log line carries kinds only. */
async function timedBuild(podman: Podman, tag: string, log: (line: string) => void, clock: () => number): Promise<void> {
  log('agent browser: image build started')
  const start = clock()
  const seconds = (end: number) => Math.round((end - start) / 1000)
  try {
    await build(podman, tag)
  } catch (error) {
    const at = clock()
    failed.set(podman, { tag, at })
    log(`agent browser: image build failed after ${seconds(at)} s · ${errorKind(error)}`)
    throw error
  }
  // Built, it is no failure: once its image is gone (`podman system reset`), any start builds it again.
  if (failed.get(podman)?.tag === tag) failed.delete(podman)
  log(`agent browser: image built in ${seconds(clock())} s`)
}

function buildOnce(podman: Podman, tag: string, log: (line: string) => void, clock: () => number): Promise<void> {
  const running = inFlight.get(podman)
  if (running?.tag === tag) return running.done
  const done = (running?.done.catch(() => {}) ?? Promise.resolve()).then(() => timedBuild(podman, tag, log, clock))
  const entry = { tag, done }
  inFlight.set(podman, entry)
  // Registered before any caller's wait, so a caller that goes on to build again never finds this one.
  const clear = () => { if (inFlight.get(podman) === entry) inFlight.delete(podman) }
  done.then(clear, clear)
  // Pruned once per build, however many browsers waited on it. A failed build was logged by timedBuild, and is also
  // thrown to a caller that has no older image to run.
  done.then(
    () => pruneImages(podman, tag).catch((error: unknown) => log(`agent browser: image prune failed · ${errorKind(error)}`)),
    () => {},
  )
  return done
}

/**
 * The tag to run: the current one when it exists; else the newest older image at once, while the current one builds
 * in the background; else the current one once built. Throws `image_failed` only when there is no image at all.
 * A tag whose build failed is built again only for [byPerson], the person's Start or Retry: any other start joins
 * their build in flight, or else runs the older image, or with none fails `image_failed`, building nothing.
 */
export async function ensureImage(podman: Podman, now: Date, log: (line: string) => void, byPerson = false, clock: () => number = Date.now): Promise<string> {
  const tag = imageTag(browserAssetsHash(), now)
  const images = await listImages(podman)
  if (images.some(image => image.name === tag)) return tag
  const older = images.sort((a, b) => b.created - a.created)[0]
  const failure = failed.get(podman)
  if (!byPerson && failure?.tag === tag && inFlight.get(podman)?.tag !== tag) {
    const ago = `it failed ${Math.round((clock() - failure.at) / 1000)} s ago`
    log(`agent browser: image build skipped · ${ago}; the person's Start or Retry builds it`)
    if (!older) throw new PodmanError('image_failed', `the image was not built again: ${ago}`)
    return older.name
  }
  const built = buildOnce(podman, tag, log, clock)
  if (!older) {
    await built
    return tag
  }
  // A failed background build never fails a browser: the older image serves until the person's Start or Retry.
  built.catch(() => {})
  return older.name
}

/** Removes every harness-browser tag but `keep` that no container uses, so at most two images exist at a time. */
export async function pruneImages(podman: Podman, keep: string): Promise<void> {
  for (const image of await listImages(podman)) {
    if (image.name !== keep && image.containers === 0) await podman.run(['rmi', image.name])
  }
}
