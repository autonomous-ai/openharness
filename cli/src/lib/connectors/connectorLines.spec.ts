import { describe, expect, it } from 'vitest'

import { BACKEND_LINES } from '../backendLine.js'
import { lineOf } from '../knownLine.js'
import { CONNECTOR_LINES, type ConnectorLineKind } from './connectorLines.js'

describe('the connections lines (#5378)', () => {
  it("keeps the backend's lines as the backend says them, by a spread (#5378)", () => {
    for (const [kind, line] of Object.entries(BACKEND_LINES)) {
      expect(CONNECTOR_LINES[kind as ConnectorLineKind]).toBe(line)
    }
  })

  it('names {status} only where a status is given: the backend\'s answer and a server\'s (#5378)', () => {
    const kinds = Object.keys(CONNECTOR_LINES) as ConnectorLineKind[]
    expect(kinds.filter((kind) => CONNECTOR_LINES[kind].includes('{status}')).sort()).toEqual(['answered', 'server_answered'])
    expect(lineOf(CONNECTOR_LINES, 'server_answered', 418)).toBe('The server answered 418. Check the address.')
  })

  it('says a grant that is gone, an unknown encoding and a held engine in fixed words (#5378)', () => {
    const { grant_gone, unknown_encoding, claude_busy, codex_busy, claude_unrecorded, codex_unrecorded } = CONNECTOR_LINES
    expect({ grant_gone, unknown_encoding, claude_busy, codex_busy, claude_unrecorded, codex_unrecorded }).toEqual({
      grant_gone: 'This account needs to be connected again in Connections.',
      unknown_encoding: 'This connection asked for an encoding this version of Harness does not know. Update Harness.',
      claude_busy: 'Claude Code is busy with a command. Try again in a minute.',
      codex_busy: 'Codex is busy with a command. Try again in a minute.',
      claude_unrecorded: 'Harness could not write its data folder, so it did not run Claude Code.',
      codex_unrecorded: 'Harness could not write its data folder, so it did not run Codex.',
    })
  })
})
