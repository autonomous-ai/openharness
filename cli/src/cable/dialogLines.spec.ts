import { describe, expect, it } from 'vitest'

import { DIAL_NEEDS_DIALOG_KINDS } from '../lib/dialUsageContract.js'
import { DIALOG_LINES, dialogLine, isPersonDialog } from './dialogLines.js'

describe('the dialog lines (#5479)', () => {
  it('has one fixed line for each dialog that waits on the person (#5479, #5622, #5623)', () => {
    expect(DIALOG_LINES).toEqual({
      account: 'Choose a Claude account',
      trust: 'Trust this folder?',
      sign_in: 'Sign in',
      update: 'Update Codex?',
      model: 'Switch model?',
      bypass: 'Allow bypass mode?',
      api_key: 'Use this API key?',
      org_settings: 'Approve org settings?',
      held_message: 'Deliver a held message?',
      mcp_input: 'Answer an MCP server',
      resume: 'Resume this conversation?',
      credits: 'Use usage credits?',
      auto_mode: 'Stay in auto mode?',
      renderer: 'Try fullscreen?',
      daemon: "Fix Codex's server?",
      sandbox: 'Set up the sandbox?',
      verify: "Verify it's you?",
    })
    expect(dialogLine('account')).toBe('Choose a Claude account')
  })

  it('knows only its own kinds', () => {
    expect(isPersonDialog('trust')).toBe(true)
    for (const value of ['rewind', 'toString', '', 1]) expect(isPersonDialog(value), String(value)).toBe(false)
  })

  it('the contract counts the same kinds', () => {
    expect(Object.keys(DIALOG_LINES).sort()).toEqual([...DIAL_NEEDS_DIALOG_KINDS].sort())
  })
})
