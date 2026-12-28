import { createHash } from 'node:crypto'
import type { ChiefSignal } from './chiefSignal.js'

// A verbose report can identify a run more narrowly than a command. Represent
// each comparison by an opaque part of the existing check key (121 bytes).
// The names, settings, build and hardware never leave the worker.
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const qualified = /^(tests:[a-f0-9]{32}:[a-f0-9]{32}):([a-f0-9]{24}):[a-f0-9]{24}$/

// Claude and Codex expose a 2,000-character prefix and a 600-character
// suffix. Only join them at an unambiguous full test line in the overlap.
export function reportText(output: string, tail?: string) {
  const marker = '\n…[truncated]'
  if (!output.endsWith(marker)) return !tail || output.endsWith(tail) ? output : tail
  if (!tail || tail.length > 600) return ''
  const head = output.slice(0, -marker.length)
  const anchor = /\n\S{1,180}\.py::[^\n]{1,220} (?:PASSED|FAILED)[^\n]*\n/.exec(tail)
  if (!anchor) return ''
  const at = head.indexOf(anchor[0])
  if (at < anchor.index || head.lastIndexOf(anchor[0]) !== at) return ''
  const offset = at - anchor.index
  return tail.startsWith(head.slice(offset)) ? head.slice(0, offset) + tail : ''
}

export function identifyRun(check: string, log: string, { passed, failed }: { passed: number; failed: number }) {
  if (!passed && !failed || passed + failed > 128) return check
  const names = new Set<string>()
  const failures: string[] = []
  const labels = new Map<string,string>()
  for (const line of log.split('\n')) {
    const label = /^(build|hardware|settings):[ \t]*(.*)$/i.exec(line.trim())
    if (label) {
      const key = label[1].toLowerCase()
      if (labels.has(key)) return check
      labels.set(key, label[2])
      continue
    }
    const test = /^(\S{1,180}\.py::[^\r\n]{1,220}?)\s+(PASSED|FAILED)(?:\s+\[\s*\d+%\])?$/.exec(line.trim())
    if (!test) continue
    if (names.has(test[1])) return check
    names.add(test[1])
    if (test[2] === 'FAILED') failures.push(test[1])
  }
  if (names.size !== passed + failed || failures.length !== failed) return check
  const build = labels.get('build'), board = labels.get('hardware'), settings = labels.get('settings')
  if (!build || !/^(?:[\da-f]{40}|[\da-f]{64})$/i.test(build) ||
      !board || !/^[\w][\w .-]{1,79}$/.test(board) || !settings || !/^[\da-f]{64}$/i.test(settings)) return check
  return [check, digest([build.toLowerCase(), board, [...names].sort()]).slice(0,32),
    digest(settings.toLowerCase()).slice(0,24), digest(failures.sort()).slice(0,24)].join(':')
}

// A pass on the same test suite can resolve a failure with different settings.
// A different set of failed tests starts a new count.
export const suiteOf = (check: string) => qualified.exec(check)?.[1] ?? check

type Work = { groups: string[]; events: ChiefSignal[]; changed?: number; gap?: boolean }
const recent = (e: ChiefSignal, now: number) => e.at <= now && now - e.at <= 30 * 60_000

// A previous failure can still be worth showing. Only a new failure of that
// same check can justify asking the worker to do anything automatically.
export function freshRepeat({ events, changed = events.length }: Work, now: number) {
  const last = events.findLastIndex(e => e.kind === 'result' && e.check)
  if (last < events.length - changed) return
  const a = events[last]
  const before = events.slice(0, last).findLast(e => e.kind === 'result' && e.check)
  if (!(a.failed || a.error) || !before || !(before.failed || before.error) || before.id === a.id ||
      a.check !== before.check || a.failed !== before.failed || a.passed !== before.passed ||
      !recent(a, now) || !recent(before, now)) return
  return a
}

export function matchingPass(work: Work, batch: Work[], now: number) {
  if (work.gap) return
  const a = freshRepeat(work, now)
  if (!a?.check || !a.failed || a.passed === undefined) return
  const match = qualified.exec(a.check)
  if (!match) return
  for (const [i, other] of batch.entries()) {
    if (other === work || other.gap || !work.groups.some(g=>other.groups.includes(g))) continue
    const b = other.events.findLast(e => e.kind === 'result' && e.check)
    if (!b?.check || b.error || b.failed !== 0 || b.passed !== a.passed + a.failed || !recent(b, now)) continue
    const pass = qualified.exec(b.check)
    if (pass && pass[1] === match[1] && pass[2] !== match[2]) return { row:i+1, passed:b.passed }
  }
}
