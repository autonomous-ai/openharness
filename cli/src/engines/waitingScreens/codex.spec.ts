import { expect, it } from 'vitest'
import { NEWEST_VERIFIED_CODEX } from '../../devices/codexPlugin.js'
import { CODEX_SCREENS } from './codex.js'
import { type Snapshot, WAITING_SCREENS_BASELINE } from './ledger.js'
import { readCapture } from './readCapture.js'
import { readSnapshots } from './snapshot.js'
import { verifyProblems } from './verify.js'

it(`Codex ${NEWEST_VERIFIED_CODEX} has every waiting screen read`, () => {
  expect(verifyProblems('codex', NEWEST_VERIFIED_CODEX, CODEX_SCREENS, readSnapshots('codex'), WAITING_SCREENS_BASELINE.codex, readCapture)).toEqual([])
})

it('a version past the verified one with a view no screen maps does not count as verified', () => {
  const snapshots = readSnapshots('codex')
  const newest = snapshots.find((snapshot) => snapshot.version === NEWEST_VERIFIED_CODEX)!
  const next: Snapshot = {
    ...newest,
    version: '0.179.0',
    sources: [
      ...newest.sources,
      { id: 'view:NewPrompt', where: 'codex-rs/tui/src/new_prompt.rs', text: 'impl BottomPaneView for NewPrompt {' },
    ],
  }
  const baseline = WAITING_SCREENS_BASELINE.codex
  expect(verifyProblems('codex', '0.179.0', CODEX_SCREENS, [...snapshots, next], baseline, readCapture)).toEqual([
    'codex 0.179.0: source view:NewPrompt (codex-rs/tui/src/new_prompt.rs) is new since 0.174.0 and no screen maps it',
  ])
})
