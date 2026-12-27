import { validPullRequestUrl } from '../lib/sessionWorkWire.js'

type Row = Record<string, unknown>
type Reading = 'pending' | 'failing' | 'passing' | 'Merged' | 'Closed'

function readings(rows: Row[]) {
  const result = new Map<string, Reading | undefined>()
  for (const { url, status, state, ci } of rows) {
    if (status !== 'found' || typeof url !== 'string' || url.length > 350 || !validPullRequestUrl(url)) continue
    let reading: Reading
    if (state === 'Merged' || state === 'Closed') reading = state
    else if ((state === 'Open' || state === 'Draft') && (ci === 'pending' || ci === 'failing' || ci === 'passing'))
      reading = ci
    else continue
    const key = url.toLowerCase()
    // Two computers may report different snapshots of the same PR. Wait for agreement.
    result.set(key, result.has(key) && result.get(key) !== reading ? undefined : reading)
  }
  return result
}

export class ChiefChecks {
  private readonly watched = new Map<string, 'pending' | 'failing'>()

  start(rows: Row[]): number {
    this.clear()
    for (const [url, reading] of readings(rows)) {
      if (reading === 'pending' || reading === 'failing') this.watched.set(url, reading)
      if (this.size === 12) break
    }
    return this.size
  }

  get size(): number {
    return this.watched.size
  }

  clear(): void {
    this.watched.clear()
  }

  compare(rows: Row[]) {
    const counts = { passed: 0, failed: 0, merged: 0, closed: 0 }
    const current = readings(rows)
    for (const [url, previous] of this.watched) {
      const reading = current.get(url)
      if (!reading || reading === previous) continue
      if (reading === 'pending' || reading === 'failing') {
        if (reading === 'failing') counts.failed++
        this.watched.set(url, reading)
        continue
      }
      if (reading === 'Merged') counts.merged++
      else if (reading === 'Closed') counts.closed++
      else counts.passed++
      this.watched.delete(url)
    }
    return counts
  }
}
