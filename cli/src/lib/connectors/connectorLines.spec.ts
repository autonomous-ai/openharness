import { describe, expect, it } from 'vitest'

import { BACKEND_LINES } from '../backendLine.js'
import { KnownLine, lineOf, shownLine } from '../knownLine.js'
import { errorKind } from '../log.js'
import { CONNECTOR_LINES, type ConnectorLineKind } from './connectorLines.js'
import { GatewayError } from './gateway.js'
import { SignInError } from './oauth.js'
import { ConnectorError } from './store.js'

describe('the connections lines (#5378)', () => {
  it("keeps the backend's lines as the backend says them, by a spread (#5378)", () => {
    for (const [kind, line] of Object.entries(BACKEND_LINES)) {
      expect(CONNECTOR_LINES[kind as ConnectorLineKind]).toBe(line)
    }
  })

  it('names {status} only where a status is given: the backend\'s answer and a server\'s (#5378)', () => {
    const kinds = Object.keys(CONNECTOR_LINES) as ConnectorLineKind[]
    expect(kinds.filter((kind) => CONNECTOR_LINES[kind].includes('{status}')).sort()).toEqual(['answered', 'server_answered'])
    expect(lineOf(CONNECTOR_LINES, 'server_answered', { status: 418 })).toBe('The server answered 418. Check the address.')
  })

  it('says a grant that is gone, an unknown encoding and a held engine in fixed words (#5378)', () => {
    const { grant_gone, unknown_encoding, claude_busy, codex_busy, claude_stuck, codex_stuck, claude_unrecorded, codex_unrecorded } = CONNECTOR_LINES
    expect({ grant_gone, unknown_encoding, claude_busy, codex_busy, claude_stuck, codex_stuck, claude_unrecorded, codex_unrecorded }).toEqual({
      grant_gone: 'This account needs to be connected again in Connections.',
      unknown_encoding: 'This connection asked for an encoding this version of Harness does not know. Update Harness.',
      claude_busy: 'Claude Code is busy with a command. Try again in a minute.',
      codex_busy: 'Codex is busy with a command. Try again in a minute.',
      claude_stuck: 'Claude Code is busy with a command. If it does not end, restart this computer.',
      codex_stuck: 'Codex is busy with a command. If it does not end, restart this computer.',
      claude_unrecorded: 'Harness could not write its data folder, so it did not run Claude Code.',
      codex_unrecorded: 'Harness could not write its data folder, so it did not run Codex.',
    })
  })
})

describe('ConnectorError (#5378)', () => {
  it('is a known line: its kind\'s words, a status number at most, a code for the log alone (#5378)', () => {
    const unknown = new ConnectorError('unknown_connection')
    expect(unknown.message).toBe('Unknown connection.')
    expect(unknown.kind).toBe('unknown_connection')
    expect(unknown.code).toBeUndefined()
    expect(unknown).toBeInstanceOf(KnownLine)
    expect(new SignInError('server_answered', { status: 418 }).message).toBe('The server answered 418. Check the address.')
    const answered = new GatewayError('answered', { status: 503, code: 'BACKEND_ERROR' })
    expect(answered).toMatchObject({ message: 'Harness answered 503. Try again shortly.', code: 'BACKEND_ERROR' })
    expect(answered).toBeInstanceOf(ConnectorError)
    expect(shownLine(new SignInError('grant_gone'), 'x')).toEqual({ line: 'This account needs to be connected again in Connections.', kind: 'grant_gone' })
  })

  it('keeps each subclass\'s own name, as the log names it (#5378)', () => {
    expect([new ConnectorError('unknown_connection'), new GatewayError('grant_gone'), new SignInError('no_token')].map((error) => error.name))
      .toEqual(['ConnectorError', 'GatewayError', 'SignInError'])
    expect(errorKind(new GatewayError('grant_gone', { code: 'NOT_CONNECTED' }))).toBe('GatewayError NOT_CONNECTED')
    expect(errorKind(new SignInError('no_token', { code: 'HTTP_400' }))).toBe('SignInError HTTP_400')
  })
})
