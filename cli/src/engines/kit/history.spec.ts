import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { SessionEvent } from './events.js'
import type { HistoryPage } from '../../lib/transcriptPages.js'
import { pagedHistory } from './history.js'

/**
 * The kit's paging for Claude Code's and Codex's readers, over a pager and a replay of the test's own: what a page says
 * of itself that a reader walking a turn at a time needs reaches the answer.
 */
let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'kit-history-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

const session = () => {
  const transcriptPath = join(dir, 'session.jsonl')
  writeFileSync(transcriptPath, 'a line\n')
  return { sessionId: 'session', transcriptPath, touchedAt: 0, codexHome: null }
}
const replay = (lines: string[]): SessionEvent[] => lines.map((content) => ({ type: 'text_delta', payload: { content } }))
/** A pager whose every page is the newer part of a turn too long for one page, its cursor inside the turn. */
const cut = (clipped: boolean) => async (): Promise<HistoryPage> =>
  ({ lines: ['newer part'], hasMore: true, oldestCursor: 'mid-turn', clipped })

it('a paged read of a page cut inside a turn says so', async () => {
  expect(await pagedHistory(session(), { limit: 1 }, cut(true), replay))
    .toMatchObject({ events: replay(['newer part']), hasMore: true, oldestCursor: 'mid-turn', clipped: true })
  expect(await pagedHistory(session(), { limit: 1 }, cut(false), replay)).not.toHaveProperty('clipped')
})

it('the whole thread\'s read keeps the answer it always had', async () => {
  expect(await pagedHistory(session(), {}, cut(true), replay)).not.toHaveProperty('clipped')
})
