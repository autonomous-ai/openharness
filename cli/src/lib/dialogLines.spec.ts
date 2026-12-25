import { describe, expect, it } from 'vitest'

import { DIAL_NEEDS_DIALOG_KINDS } from './dialUsageContract.js'
import { DIALOG_LINES } from './dialogLines.js'

describe('the dialog lines (#5479)', () => {
  it('has one fixed line for each dialog that waits on the person (#5479, #5622, #5623, #5653, #5900, #6144, #6154, #6173)', () => {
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
      scrolled: 'Scroll down to answer',
      cut: 'Answer on the computer',
      draft: 'Clear your message to answer',
      daemon: "Fix Codex's server?",
      sandbox: 'Set up the sandbox?',
      verify: "Verify it's you?",
      safety: 'Review the safety stop?',
      open_elsewhere: 'Open in another app',
      other_account: "Another account's conversation",
    })
  })

  it('the contract counts the same kinds', () => {
    expect(Object.keys(DIALOG_LINES).sort()).toEqual([...DIAL_NEEDS_DIALOG_KINDS].sort())
  })

  // The apps keep a line of 1 to 80 characters, trimmed, and show "Needs you" otherwise: no kind shipped falls back.
  it('each line fits every app and fills no slot (#5694)', () => {
    for (const line of Object.values(DIALOG_LINES)) {
      expect(line, line).toBe(line.trim())
      expect([...line].length, line).toBeGreaterThanOrEqual(1)
      expect([...line].length, line).toBeLessThanOrEqual(80)
      expect(line, line).not.toMatch(/[{}]/)
    }
  })
})
