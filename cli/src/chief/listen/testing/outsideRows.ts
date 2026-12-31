/** The agents outside Harness as the devices' process writes them down (shared/outsideFile.ts), made up. */
import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { OUTSIDE_FILE, type OutsideRow } from '../../shared/outsideFile.js'

/** An id is of version 5, as each one's is that is made of its conversation. */
export const outsideId = (n: number): string => `aaaaaaaa-0000-5000-8000-${String(n).padStart(12, 'b')}`
export const outsideRow = (n: number, more: Partial<OutsideRow> = {}): OutsideRow => ({
  id: outsideId(n), engine: 'claude', conversation: `talk-${n}`, name: 'shed', folder: 'garden', app: 'iTerm', state: 'working', since: '2026-12-30T08:00:00.000Z', hasTerminal: true, ...more,
})
/** Another file in its place, as every write of it is. */
export function putOutside(folder: string, ...rows: OutsideRow[]): void {
  const path = join(folder, OUTSIDE_FILE)
  writeFileSync(`${path}.tmp`, JSON.stringify({ at: new Date().toISOString(), rows }))
  renameSync(`${path}.tmp`, path)
}
