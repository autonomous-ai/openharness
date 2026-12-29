import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionEvent } from '../kit/events.js'
import { otherTranscriptFor } from './transcripts.js'

const exported = vi.hoisted((): SessionEvent => ({ type: 'text_delta', payload: { content: 'exported' } }))
const written = vi.hoisted((): SessionEvent => ({ type: 'text_delta', payload: { content: 'written' } }))
/** What Amp's own export answers, and whether Amp's code loads. */
const amp = vi.hoisted(() => ({ thread: ['m'] as string[] | null, loads: true }))
vi.mock('../inProcess.js', () => ({
  loadEngine: async (engine: string) => engine !== 'amp' || !amp.loads ? null : {
    readAmpThread: async () => amp.thread, ampThreadToEvents: () => [exported],
    ampMessagesToEvents: (lines: string[]) => lines.map(() => written), lastAmpTurnText: () => null,
  },
}))

const NO_PAGER = { page: () => Promise.reject(new Error('no pages')) }

describe('the other engines\' history and last turn', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'other-transcripts-')); Object.assign(amp, { thread: ['m'], loads: true }) })
  afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }) })

  // A folder stands for whatever is not a regular file (kit/transcriptOpen.spec.ts has the rest). Windows opens no folder.
  it.skipIf(process.platform === 'win32')('Amp\'s history is its own export\'s though its transcript is not a regular file; another engine\'s is refused', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const transcriptPath = join(dir, 'thread.jsonl')
    mkdirSync(transcriptPath)
    const session = { sessionId: 'T-0123456789abcdef', transcriptPath, touchedAt: 1, store: null }
    const refused = { code: 'ENGINE_TRANSCRIPT_REFUSED' }
    await expect(otherTranscriptFor('pi')!.historyPage(session, {}, NO_PAGER)).rejects.toMatchObject(refused)
    await expect(otherTranscriptFor('pi')!.lastTurnText(session)).rejects.toMatchObject(refused)
    expect((await otherTranscriptFor('amp')!.historyPage(session, {}, NO_PAGER)).events).toEqual([exported])
    expect(await otherTranscriptFor('amp')!.lastTurnText(session)).toBeNull()
  })

  it.each([['no limit', {}], ['a page', { limit: 10 }]] as const)('Amp\'s transcript that is not a regular file is refused when its export does not answer, or its code does not load (%s)', async (_, ask) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const transcriptPath = join(dir, 'thread.jsonl')
    mkdirSync(transcriptPath)
    const page = () => otherTranscriptFor('amp')!.historyPage({ sessionId: 'T-0123456789abcdef', transcriptPath, touchedAt: 1, store: null }, ask, NO_PAGER)
    amp.thread = null
    await expect(page()).rejects.toMatchObject({ code: 'ENGINE_TRANSCRIPT_REFUSED' })
    amp.loads = false
    await expect(page()).rejects.toMatchObject({ code: 'ENGINE_TRANSCRIPT_REFUSED' })
    // Nothing fell back to it.
    expect(warn).not.toHaveBeenCalled()
  })

  it.each([['no limit', {}], ['a page', { limit: 10 }]] as const)('Amp\'s export is not dated by a transcript that is not a regular file (%s)', async (_, ask) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const transcriptPath = join(dir, 'thread.jsonl')
    mkdirSync(transcriptPath)
    utimesSync(transcriptPath, 1, 1)
    const page = await otherTranscriptFor('amp')!.historyPage({ sessionId: 'T-0123456789abcdef', transcriptPath, touchedAt: 1, store: null }, ask, NO_PAGER)
    expect(page.events).toEqual([exported])
    expect(page.timestamp).not.toBe(new Date(1_000).toISOString())
  })

  it('Amp\'s transcript answers when its export does not, and one that is empty or missing is an empty page', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const transcriptPath = join(dir, 'thread.jsonl')
    const events = async () => (await otherTranscriptFor('amp')!.historyPage({ sessionId: 'T-0123456789abcdef', transcriptPath, touchedAt: 1, store: null }, {}, NO_PAGER)).events
    amp.thread = null
    expect(await events()).toEqual([])
    writeFileSync(transcriptPath, '')
    expect(await events()).toEqual([])
    writeFileSync(transcriptPath, 'one\n')
    expect(await events()).toEqual([written])
  })
})
