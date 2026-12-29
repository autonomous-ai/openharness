import { expect, it } from 'vitest'
import { NEWEST_VERIFIED_CLAUDE } from '../../devices/claudePlugin.js'
import { CLAUDE_SCREENS } from './claude.js'
import { WAITING_SCREENS_BASELINE, type Snapshot } from './ledger.js'
import { readCapture } from './readCapture.js'
import { readSnapshots } from './snapshot.js'
import { verifyProblems } from './verify.js'

it(`Claude Code ${NEWEST_VERIFIED_CLAUDE} has every waiting screen read`, () => {
  expect(verifyProblems('claude', NEWEST_VERIFIED_CLAUDE, CLAUDE_SCREENS, readSnapshots('claude'), WAITING_SCREENS_BASELINE.claude, readCapture)).toEqual([])
})

// #5640 and #5648 read the last screens #5622 left open: an open screen is the baseline's own state, which the check
// lets pass, so this is what holds the ledger to having none.
it('leaves no Claude Code screen open', () => {
  expect(CLAUDE_SCREENS.filter((screen) => 'open' in screen.outcome).map((screen) => screen.id)).toEqual([])
})

it('a version past the baseline with a bullet no screen maps does not count as verified', () => {
  const base = readSnapshots('claude').find((snapshot) => snapshot.version === WAITING_SCREENS_BASELINE.claude)!
  const next: Snapshot = {
    engine: 'claude',
    version: '2.1.352',
    vendorRef: 'anthropics/claude-code@v2.1.352 0000000000000000000000000000000000000000',
    sources: [
      ...base.sources,
      { id: '2.1.352:00000000', version: '2.1.352', where: 'CHANGELOG.md ## 2.1.352', text: 'Added a test dialog' },
    ],
  }
  expect(verifyProblems('claude', '2.1.352', CLAUDE_SCREENS, [base, next], WAITING_SCREENS_BASELINE.claude, readCapture)).toEqual([
    'claude 2.1.352: source 2.1.352:00000000 (CHANGELOG.md ## 2.1.352) is new since 2.1.351 and no screen maps it',
  ])
})
