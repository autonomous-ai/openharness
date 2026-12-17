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

it('a version past the baseline with a view no screen maps does not count as verified', () => {
  const base = readSnapshots('codex').find((snapshot) => snapshot.version === WAITING_SCREENS_BASELINE.codex)!
  const next: Snapshot = {
    ...base,
    version: '0.175.0',
    sources: [...base.sources, { id: 'view:NewPrompt', where: 'codex-rs/tui/src/new_prompt.rs', text: 'impl BottomPaneView for NewPrompt {' }],
  }
  expect(verifyProblems('codex', '0.175.0', CODEX_SCREENS, [base, next], WAITING_SCREENS_BASELINE.codex, readCapture)).toEqual([
    'codex 0.175.0: source view:NewPrompt (codex-rs/tui/src/new_prompt.rs) is new since 0.174.0 and no screen maps it',
  ])
})
