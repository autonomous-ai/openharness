import { describe, expect, it } from 'vitest'
import { deviceErrorText } from './cardText.js'

describe('deviceErrorText', () => {
  it('makes Claude submit-verification failures device-friendly', () => {
    expect(deviceErrorText('The agent did not accept the message. Please try again.', 'claude'))
      .toBe("Couldn't confirm delivery to Claude. Check its pane.")
  })

  it('keeps the generic text for non-Claude engines and unrelated errors', () => {
    expect(deviceErrorText('The agent did not accept the message. Please try again.', 'codex'))
      .toBe('The agent did not accept the message. Please try again.')
    expect(deviceErrorText('This agent process is no longer running.', 'claude'))
      .toBe('This agent process is no longer running.')
  })

  it('leaves a Codex usage limit to the devices, its links dropped as any engine error', () => {
    // Verbatim from a real rollout. The devices read the stop themselves (cable/quotaStop.ts), so the
    // core only drops the link it drops from every error.
    expect(deviceErrorText(
      "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more"
      + ' credits or try again at Aug 5th, 2026 11:09 AM.',
      'codex',
    )).toBe("You've hit your usage limit. to purchase more credits or try again at Aug 5th, 2026 11:09 AM.")

    expect(deviceErrorText("You've hit your usage limit.", 'codex')).toBe("You've hit your usage limit.")
  })

  it('drops links and trace ids from any other engine error', () => {
    expect(deviceErrorText(
      'Error: 500 [object Object] Type "continue" to try again. If the issue persists, contact support:'
      + ' https://commandcode.ai/discord',
      'commandcode',
    )).toBe('Error: 500 [object Object] Type "continue" to try again. If the issue persists, contact support:')

    expect(deviceErrorText(
      'Permission denied: high demand for this model. (trace ID: acb60788b786ddfb16a00ddb3d83b053)',
      'devin',
    )).toBe('Permission denied: high demand for this model.')

    // A message with nothing to strip is passed through untouched.
    expect(deviceErrorText('This agent process is no longer running.', 'pi'))
      .toBe('This agent process is no longer running.')
    // One that is nothing but a link keeps it: an empty card says less than a link nobody can follow.
    expect(deviceErrorText(' https://example.com/status', 'pi')).toBe(' https://example.com/status')
  })
})
