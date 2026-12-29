import { expect, it } from 'vitest'
import type { Capture, CaptureRead, Screen, Snapshot } from './ledger.js'
import { verifyProblems } from './verify.js'

const BASELINE = '0.174.0'
const APPROVAL = { id: 'view:ApprovalOverlay', where: 'codex-rs/tui/src/bottom_pane/approval_overlay.rs', text: 'impl BottomPaneView for ApprovalOverlay {' }
const NEW_PROMPT = { id: 'view:NewPrompt', where: 'codex-rs/tui/src/new_prompt.rs', text: 'impl BottomPaneView for NewPrompt {' }
const base: Snapshot = { engine: 'codex', version: BASELINE, vendorRef: 'openai/codex@rust-v0.174.0 2d42293d1d32079068f1e4ed8aa70fdbf146ec01', sources: [APPROVAL] }
const next: Snapshot = { engine: 'codex', version: '0.175.0', vendorRef: 'openai/codex@rust-v0.175.0 0000000000000000000000000000000000000000', sources: [APPROVAL, NEW_PROMPT] }

// Stands in for Harness's readers: the file name says how the capture reads.
const read = (_engine: unknown, capture: Capture): CaptureRead =>
  capture.file === 'missing.txt' ? 'missing' : capture.file === 'misread.txt' ? 'misread' : 'reads'

const ok: Capture = { file: 'ok.txt', version: BASELINE }
const approval = (patch: Partial<Screen>): Screen => ({
  id: 'approval',
  since: BASELINE,
  sources: [APPROVAL.id],
  outcome: { read: 'permission', captures: [ok] },
  ...patch,
})
const atBaseline = (ledger: Screen[]) => verifyProblems('codex', BASELINE, ledger, [base], BASELINE, read)

it('a version past the baseline with a new source no screen maps does not count as verified', () => {
  expect(verifyProblems('codex', '0.175.0', [], [base, next], BASELINE, read)).toEqual([
    'codex 0.175.0: source view:NewPrompt (codex-rs/tui/src/new_prompt.rs) is new since 0.174.0 and no screen maps it',
  ])
})

it('the same version counts as verified once a screen maps its new source', () => {
  const ledger: Screen[] = [{ id: 'new-prompt', since: '0.175.0', sources: [NEW_PROMPT.id], outcome: { notAWait: 'person-started' } }]
  expect(verifyProblems('codex', '0.175.0', ledger, [base, next], BASELINE, read)).toEqual([])
})

it('a patch above the verified version has no snapshot of its own', () => {
  expect(verifyProblems('codex', '0.174.1', [], [base], BASELINE, read)).toEqual(['no codex snapshot for 0.174.1'])
})

it('no baseline snapshot', () => {
  expect(verifyProblems('codex', '0.175.0', [], [next], BASELINE, read)).toEqual(['no codex snapshot for the baseline 0.174.0'])
})

it('open past the baseline', () => {
  expect(atBaseline([approval({ since: '0.175.0', outcome: { open: '#5623' } })])).toEqual([
    'screen approval: open, but since 0.175.0 is above the baseline 0.174.0',
  ])
})

it('a new source an open screen maps does not count as verified', () => {
  const ledger: Screen[] = [{ id: 'held', since: BASELINE, sources: [APPROVAL.id, NEW_PROMPT.id], outcome: { open: '#5623' } }]
  expect(verifyProblems('codex', '0.175.0', ledger, [base, next], BASELINE, read)).toEqual([
    'screen held: open, but source view:NewPrompt is new since the baseline 0.174.0',
  ])
})

it('open that names no item', () => {
  expect(atBaseline([approval({ outcome: { open: '5622' } })])).toEqual(['screen approval: open names no item (#<digits>): "5622"'])
})

it('read with no capture', () => {
  expect(atBaseline([approval({ outcome: { read: 'permission', captures: [] } })])).toEqual([
    'screen approval: reads as permission with no capture',
  ])
})

it('a capture that is missing', () => {
  const captures = [{ file: 'missing.txt', version: BASELINE }]
  expect(atBaseline([approval({ outcome: { read: 'permission', captures } })])).toEqual(['screen approval: capture missing.txt is missing'])
})

it('a capture older than since', () => {
  const captures = [{ file: 'cable/__fixtures__/quotaStops.ts', export: 'QUOTA_CASES', key: 'weekly', version: '0.165.0' }]
  expect(atBaseline([approval({ outcome: { read: 'quota', captures } })])).toEqual([
    'screen approval: capture cable/__fixtures__/quotaStops.ts QUOTA_CASES "weekly" is from 0.165.0, before since 0.174.0',
  ])
})

it('a capture whose name states another version', () => {
  const file = 'engines/codex/__fixtures__/codex-0.172.0-approval-100x30.txt'
  expect(atBaseline([approval({ outcome: { read: 'permission', captures: [{ file, version: '0.174.0' }] } })])).toEqual([
    `screen approval: capture ${file} is from 0.174.0, but its name says 0.172.0`,
  ])
})

it('a capture that does not read as its kind', () => {
  const captures = [{ file: 'misread.txt', version: BASELINE }]
  expect(atBaseline([approval({ outcome: { read: 'permission', captures } })])).toEqual([
    'screen approval: capture misread.txt does not read as permission',
  ])
})

it('a blank notAWait', () => {
  expect(atBaseline([approval({ outcome: { notAWait: '  ' } })])).toEqual(['screen approval: notAWait gives no reason'])
})

it('a blank fromSource', () => {
  expect(atBaseline([approval({ outcome: { read: 'permission', fromSource: ' ', captures: [ok] } })])).toEqual([
    'screen approval: fromSource names no source',
  ])
})

it('a source id in no snapshot', () => {
  expect(atBaseline([approval({ sources: ['view:Gone'] })])).toEqual(['screen approval: source view:Gone is in no codex snapshot'])
})

it('a since that is not a version is a problem, not a crash', () => {
  const ledger = [approval({ since: '2.1' }), approval({ id: 'held', since: '2.1', outcome: { open: '#5623' } })]
  expect(atBaseline(ledger)).toEqual(['screen approval: since "2.1" is not a version', 'screen held: since "2.1" is not a version'])
})

it('a capture version that is not a version is a problem', () => {
  const captures = [{ file: 'ok.txt', version: 'unknown' }]
  expect(atBaseline([approval({ outcome: { read: 'permission', captures } })])).toEqual([
    'screen approval: capture ok.txt "unknown" is not a version',
  ])
})

it('a screen listed twice is a problem', () => {
  expect(atBaseline([approval({}), approval({})])).toEqual(['screen approval: listed twice'])
})

it('a new source with its own version needs a capture at or after that version, not the screen it joins', () => {
  const dated = { ...NEW_PROMPT, version: '0.174.5' }
  const snapshots = [base, { ...next, sources: [APPROVAL, dated] }]
  const joined = (version: string): Screen[] => [
    approval({ sources: [APPROVAL.id, dated.id], outcome: { read: 'permission', captures: [{ file: 'ok.txt', version }] } }),
  ]
  expect(verifyProblems('codex', '0.175.0', joined(BASELINE), snapshots, BASELINE, read)).toEqual([
    'screen approval: source view:NewPrompt is from 0.174.5, but no capture is at or after it',
  ])
  expect(verifyProblems('codex', '0.175.0', joined('0.174.5'), snapshots, BASELINE, read)).toEqual([])
})

it('a new source with no version of its own is from the lowest snapshot that lists it', () => {
  const later: Snapshot = { ...next, version: '0.176.0' }
  const snapshots = [base, later, next]
  const fromSource = (version: string): Screen[] => [
    approval({
      sources: [APPROVAL.id, NEW_PROMPT.id],
      outcome: { read: 'permission', fromSource: NEW_PROMPT.where, captures: [{ file: 'ok.txt', version }] },
    }),
  ]
  expect(verifyProblems('codex', '0.176.0', fromSource(BASELINE), snapshots, BASELINE, read)).toEqual([
    'screen approval: source view:NewPrompt is from 0.175.0, but no capture is at or after it',
  ])
  expect(verifyProblems('codex', '0.176.0', fromSource('0.175.0'), snapshots, BASELINE, read)).toEqual([])
})

it('a new source a notAWait screen maps needs no capture', () => {
  const ledger = [approval({}), approval({ id: 'new-prompt', sources: [NEW_PROMPT.id], outcome: { notAWait: 'person-started' } })]
  expect(verifyProblems('codex', '0.175.0', ledger, [base, next], BASELINE, read)).toEqual([])
})

it('a new source dropped before the baseline and brought back is from the snapshot that brings it back', () => {
  const older: Snapshot = { ...next, version: '0.173.0' }
  const ledger = [approval({ sources: [APPROVAL.id, NEW_PROMPT.id] })]
  expect(verifyProblems('codex', '0.175.0', ledger, [older, base, next], BASELINE, read)).toEqual([
    'screen approval: source view:NewPrompt is from 0.175.0, but no capture is at or after it',
  ])
})
