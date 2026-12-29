// A snapshot is the lister's output for one engine at one version, committed beside the engine's captures so the
// check reads the vendor's sources offline (#5625).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Engine, Snapshot, Source } from './ledger.js'

const SNAPSHOT_NAME = /^screen-sources-(\d+\.\d+\.\d+)\.json$/

/** Sources sorted by id in code-unit order, so the committed file does not move with the machine's locale. */
export function snapshotOf(engine: Engine, version: string, vendorRef: string, sources: readonly Source[]): Snapshot {
  const byId = new Map<string, Source>()
  for (const source of sources) if (!byId.has(source.id)) byId.set(source.id, source)
  const sorted = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return { engine, version, vendorRef, sources: sorted }
}

/** A fixed key order, so a new lister run on the same sources writes the same bytes. */
export function snapshotText(snapshot: Snapshot): string {
  const ordered = {
    engine: snapshot.engine,
    version: snapshot.version,
    vendorRef: snapshot.vendorRef,
    sources: snapshot.sources.map((s) => ({ id: s.id, version: s.version, where: s.where, text: s.text })),
  }
  return `${JSON.stringify(ordered, null, 2)}\n`
}

export function snapshotFolder(engine: Engine): string {
  return fileURLToPath(new URL(`../${engine}/__fixtures__/`, import.meta.url))
}

export function snapshotFile(engine: Engine, version: string): string {
  return join(snapshotFolder(engine), `screen-sources-${version}.json`)
}

/** Every snapshot of an engine; a file that is not what its name says throws, naming it, rather than passing. */
export function readSnapshots(engine: Engine, folder = snapshotFolder(engine)): Snapshot[] {
  const snapshots: Snapshot[] = []
  for (const name of readdirSync(folder)) {
    const version = SNAPSHOT_NAME.exec(name)?.[1]
    if (!version) continue
    let snapshot: Snapshot
    try {
      snapshot = JSON.parse(readFileSync(join(folder, name), 'utf8')) as Snapshot
    } catch (error) {
      throw new Error(`${name}: not JSON (${(error as Error).message})`)
    }
    if (snapshot.engine !== engine) throw new Error(`${name}: engine ${snapshot.engine}, not ${engine}`)
    if (snapshot.version !== version) throw new Error(`${name}: version ${snapshot.version}, not ${version}`)
    snapshots.push(snapshot)
  }
  return snapshots
}
