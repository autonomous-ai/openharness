import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { RegisteredSession } from '../../lib/registry.js'
import type { LiveState } from '../../engines/facets/live.js'
import { TRANSCRIPT_REPLACED } from '../../engines/kit/identityScan.js'
import { OTHER_ENGINES } from '../../engines/otherEngines.js'
import { TranscriptRefused } from '../../engines/kit/transcriptOpen.js'
import { createSessionNormalizers } from './normalizers.js'
import { createTurnReplacements } from './turnReplacement.js'
import * as transcriptBoundary from '../../lib/transcriptBoundary.js'
import { TRANSCRIPT_BACK } from '../../lib/transcriptControls.js'
import { noOtherStreams } from '../../testing/otherStreams.js'

const dirs: string[] = []
const unheld = (hold?: string) => ({ hold: vi.fn((_session: RegisteredSession): string | undefined => hold), refused: vi.fn() })
const setup = (file = true) => {
  const dir = mkdtempSync(join(tmpdir(), 'replacement-control-')); dirs.push(dir)
  const transcriptPath = join(dir, 'session.jsonl'); writeFileSync(transcriptPath, '{}\n')
  const session = { agentId: 'agent', engine: 'claude', sessionId: 'session', transcriptPath: file ? transcriptPath : null } as RegisteredSession
  const normalizers = createSessionNormalizers(noOtherStreams(), { open: () => false, closed: () => {}, forget: () => {} }), replacements = createTurnReplacements(normalizers, unheld())
  return { session, normalizers, replacements }
}
const parser = (): LiveState => ({ engine: 'claude', turnOpen: true,
  snapshot: () => ({ identity: 'old-turn', turnOpen: true, continued: true }), closeTurn: vi.fn() })
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks() })

it('retains exact ordered cancellation boundaries through retries without closing the replacement turn', () => {
  const { session, normalizers, replacements } = setup(), old = parser(), next = parser()
  normalizers.liveParsers.set(session.sessionId, old)
  const pending = replacements.stage(session), initial = pending.plan()
  expect(pending.handle.snapshot()).toEqual(old.snapshot())
  pending.handle.closeTurn('cancel')
  expect(pending.handle.turnOpen).toBe(false)
  expect(() => pending.commit(initial, next)).toThrow('control changed')
  // Its code is what the daemon's log says of the hold (lib/log.ts errorKind).
  expect(() => pending.commit(initial, next)).toThrow(expect.objectContaining({ code: 'TURN_CONTROL_CHANGED' }))
  expect(pending.plan().closes.map(close => close.offset)).toEqual([3])
  expect(replacements.stage(session)).toBe(pending)
  pending.handle.closeTurn('cancel')
  expect(pending.plan().closes).toHaveLength(1)
  appendFileSync(session.transcriptPath!, '{}\n')
  pending.handle.closeTurn('cancel')
  const plan = pending.plan()
  expect(plan.closes.map(close => close.offset)).toEqual([3, 6])
  expect(pending.commit(plan, next)).toBe(true)
  expect(normalizers.liveParsers.get(session.sessionId)).toBe(next)
  expect(next.closeTurn).not.toHaveBeenCalled()
  expect(pending.commit(plan, next)).toBe(false)
})
it.each(['hook', 'abandoned', 'stop'] as const)('retains uncorrelated %s even when a cold parser has no open turn', reason => {
  const { session, normalizers, replacements } = setup(), pending = replacements.stage(session)
  expect(pending.handle.snapshot()).toMatchObject({ turnOpen: false, continued: false })
  if (reason === 'stop') pending.stop(); else pending.handle.closeTurn(reason)
  expect(() => pending.commit(pending.plan())).toThrow('Stop could not be matched')
  pending.handle.closeTurn('cancel')
  expect(pending.commit(pending.plan())).toBe(true)
  expect(normalizers.liveParsers.size).toBe(0)
})
it.each(['replace', 'truncate', 'prefix', 'partial', 'missing', 'no-file'] as const)('holds %s evidence without advancing the recorded boundary', kind => {
  const { session, replacements } = setup(kind !== 'no-file'), pending = replacements.stage(session)
  if (kind === 'partial') writeFileSync(session.transcriptPath!, '{')
  pending.handle.closeTurn('cancel')
  if (kind === 'replace') { renameSync(session.transcriptPath!, session.transcriptPath! + '.old'); writeFileSync(session.transcriptPath!, '{}\n') }
  if (kind === 'truncate') writeFileSync(session.transcriptPath!, '')
  if (kind === 'prefix') writeFileSync(session.transcriptPath!, '[]\n')
  if (kind === 'missing') renameSync(session.transcriptPath!, session.transcriptPath! + '.old')
  expect(() => pending.plan()).toThrow()
  if (kind === 'truncate') { pending.handle.closeTurn('cancel'); expect(pending.plan().closes.map(close => close.offset)).toEqual([0]) }
})
it.skipIf(process.platform === 'win32').each(['before', 'after'] as const)('a transcript that is not a regular file is refused as it is, and a Cancel tells so and leaves nothing: %s its boundary is taken', when => {
  const { session, normalizers } = setup(), row = unheld(), replacements = createTurnReplacements(normalizers, row)
  const pending = replacements.stage(session)
  if (when === 'after') expect(replacements.cancel(session)).toBeUndefined()
  const plan = when === 'after' ? pending.plan() : undefined
  rmSync(session.transcriptPath!); mkdirSync(session.transcriptPath!)
  if (plan) {
    expect(() => pending.plan()).toThrow(TranscriptRefused)
    expect(() => pending.check(plan)).toThrow(TranscriptRefused)
  }
  expect(row.refused).not.toHaveBeenCalled()
  expect(replacements.cancel(session)).toBeUndefined()
  expect(row.refused).toHaveBeenCalledExactlyOnceWith(session)
  expect(pending.plan().closes).toEqual([])
})
it.skipIf(process.platform === 'win32')('a Cancel refused after its boundary was taken supersedes the last one', () => {
  const { session, replacements } = setup()
  expect(replacements.cancel(session)).toBeUndefined()
  const file = session.transcriptPath!, boundary = transcriptBoundary.recoveryBoundary
  appendFileSync(file, '{}\n')
  vi.spyOn(transcriptBoundary, 'recoveryBoundary').mockImplementationOnce((...args) => {
    const taken = boundary(...args)
    renameSync(file, `${file}.was`); mkdirSync(file)
    return taken
  })
  expect(replacements.cancel(session)).toBeUndefined()
  rmSync(file, { recursive: true }); renameSync(`${file}.was`, file)
  expect(replacements.cancel(session)).toBeUndefined()
  expect(replacements.stage(session).plan().closes.map(close => close.offset)).toEqual([6])
})
it.skipIf(process.platform === 'win32')('a Cancel of a transcript that is not a regular file, under another hold, is told in the words a replaced one has', () => {
  const { session, normalizers } = setup(), row = unheld('native evidence unavailable'), replacements = createTurnReplacements(normalizers, row)
  rmSync(session.transcriptPath!); mkdirSync(session.transcriptPath!)
  expect(replacements.cancel(session)).toBe('the transcript was replaced or truncated')
  expect(row.refused).not.toHaveBeenCalled()
  rmSync(session.transcriptPath!, { recursive: true }); writeFileSync(session.transcriptPath!, '{}\n')
  expect(() => replacements.stage(session).plan()).toThrow(/^the transcript was replaced or truncated$/)
  expect(() => replacements.stage(session).plan()).toThrow(expect.objectContaining({ code: 'TRANSCRIPT_REPLACED_OR_TRUNCATED' }))
})
it('a Stop and a Cancel under its own hold leave nothing to match, and supersede what earlier ones left', () => {
  const { session, normalizers } = setup(), row = unheld(), replacements = createTurnReplacements(normalizers, row)
  const pending = replacements.stage(session), next = parser()
  row.hold.mockReturnValue(TRANSCRIPT_REPLACED)
  pending.stop(); pending.handle.closeTurn('hook')
  expect(pending.commit(pending.plan(), next)).toBe(true)
  row.hold.mockReturnValue(undefined)
  const again = replacements.stage(session)
  again.handle.closeTurn('cancel'); again.stop()
  row.hold.mockReturnValue(TRANSCRIPT_REPLACED)
  writeFileSync(session.transcriptPath!, '{')
  again.handle.closeTurn('cancel')
  expect(again.handle.turnOpen).toBe(false)
  expect(again.plan().closes).toEqual([])
  expect(again.commit(again.plan(), next)).toBe(true)
  expect(row.refused).not.toHaveBeenCalled()
})
const left = {
  'a Stop': ['stop'], 'a Cancel': ['cancel'], 'a Cancel, then a Stop': ['cancel', 'stop'], 'a Cancel with no place to keep': ['no place', 'cancel'],
}
it.each(OTHER_ENGINES.flatMap(engine => Object.keys(left).map(what => [engine, what as keyof typeof left] as const)))('%s: the first reading of a transcript that was replaced, then is back, has nothing to resolve: %s', (engine, what) => {
  const { session, replacements } = setup(), pending = replacements.stage({ ...session, engine, interpretationHold: TRANSCRIPT_BACK })
  for (const control of left[what]) {
    if (control === 'stop') pending.stop()
    else if (control === 'cancel') pending.handle.closeTurn('cancel')
    else writeFileSync(session.transcriptPath!, '{')
  }
  const plan = pending.plan()
  expect(plan.closes).toEqual([])
  expect(pending.commit(plan)).toBe(true)
})
it.each(['claude', 'codex', 'terminal'] as const)('%s: a transcript that was replaced, then is back, keeps what there is to resolve', engine => {
  const { session, replacements } = setup(), pending = replacements.stage({ ...session, engine, interpretationHold: TRANSCRIPT_BACK })
  pending.handle.closeTurn('cancel')
  expect(pending.plan().closes).toHaveLength(1)
  pending.stop()
  expect(() => pending.commit(pending.plan())).toThrow('Stop could not be matched')
})
it('bounds retained control work without throwing through eager cancellation', () => {
  const { session, replacements } = setup(), pending = replacements.stage(session)
  for (let i = 0; i <= 128; i++) { pending.handle.closeTurn('cancel'); appendFileSync(session.transcriptPath!, '{}\n') }
  expect(() => pending.plan()).toThrow('too many')
  expect(() => pending.plan()).toThrow(expect.objectContaining({ code: 'TOO_MANY_BOUNDARIES' }))
})
it('revokes forgotten, rebound and replaced interpretation without closing another parser', () => {
  const { session, normalizers, replacements } = setup()
  const first = replacements.stage(session), next = parser()
  normalizers.liveParsers.set(session.sessionId, next)
  expect(first.commit(first.plan(), next)).toBe(false)
  const second = replacements.stage(session)
  expect(second).toBe(first)
  const third = replacements.stage({ ...session, transcriptPath: null })
  expect(third).toBe(second)
  replacements.forget(session.sessionId)
  expect(third.commit(third.plan(), next)).toBe(false)
  expect(next.closeTurn).not.toHaveBeenCalled()
})

it('contains a non-Error filesystem failure while eagerly closing the turn', () => {
  const { session, replacements } = setup(), pending = replacements.stage(session)
  vi.spyOn(transcriptBoundary, 'recoveryBoundary').mockImplementationOnce(() => { throw 'file service unavailable' })
  expect(() => pending.handle.closeTurn('cancel')).not.toThrow()
  expect(pending.handle.turnOpen).toBe(false)
  expect(() => pending.plan()).toThrow('file service unavailable')
})
it('retains a completed control record when its installed parser is later absent', () => {
  const { session, normalizers, replacements } = setup(), pending = replacements.stage(session)
  pending.handle.closeTurn('cancel')
  expect(pending.commit(pending.plan())).toBe(true)
  expect(normalizers.liveParsers.has(session.sessionId)).toBe(false)
  expect(replacements.stage(session)).toBe(pending)
  expect(pending.handle.turnOpen).toBe(false)
  expect(pending.plan().closes).toHaveLength(1)
})
const opened = (openedAt?: number, turnOpen = true): LiveState => ({ engine: 'claude', turnOpen,
  snapshot: () => ({ identity: 'turn', turnOpen, continued: false, ...(openedAt === undefined ? {} : { openedAt }) }), closeTurn: vi.fn() })
it('an Interrupt that names its turn closes it with no Stop to match; a turn it cannot name keeps one', () => {
  for (const [at, kept] of [[100, false], [undefined, true]] as const) {
    const { session, normalizers, replacements } = setup()
    normalizers.liveParsers.set(session.sessionId, opened(at))
    const pending = replacements.stage(session)
    replacements.stop(session, 100); pending.handle.closeTurn('hook')
    expect(pending.handle.turnOpen).toBe(false)
    const plan = pending.plan()
    if (kept) expect(() => pending.check(plan)).toThrow(expect.objectContaining({ code: 'STOP_UNMATCHED' }))
    else expect(pending.commit(plan, opened(200))).toBe(true)
  }
})
it('a reading installed with no hold ends the turn an Interrupt named while it read, and no other', () => {
  const { session, replacements } = setup()
  const named = opened(100), later = opened(200), unnamed = opened(), closed = opened(100, false), another = opened(50)
  // A reading that went past the turn leaves nothing of the Interrupt: each is one of its own.
  for (const next of [named, later, unnamed, closed]) { replacements.stop(session, 100); replacements.settle(session, next) }
  replacements.stop(session, 100)
  replacements.settle({ ...session, engine: 'codex' }, another)
  expect([named, later, unnamed, closed, another].map(next => vi.mocked(next.closeTurn).mock.calls)).toEqual([[['hook']], [], [], [], []])
})
