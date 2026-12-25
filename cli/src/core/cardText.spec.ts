import { runInNewContext } from 'node:vm'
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

  it.each([
    ['a lead-in at the start', 'Visit https://a.co now', 'now'],
    ['each lead-in, in any case', 'a SEE https://a.co b go to https://b.co c Open http://c.co d', 'a b c d'],
    ['line breaks around the lead-in', 'Failed.\n\nVisit\n\thttps://a.co\nTry again', 'Failed.\nTry again'],
    ['two links in a row', 'Failed https://a.co  https://b.co again', 'Failed again'],
    ['a lead-in between two links', 'Failed https://a.co see https://b.co again', 'Failed again'],
    ['only the second of two lead-ins', 'Failed visit see https://a.co', 'Failed visit'],
    ['the end of a word that ends as a lead-in', 'They oversee https://a.co now', 'They over now'],
    ['the lead-in alone where "go to" has two spaces', 'Failed go  to https://a.co', 'Failed go to'],
  ])('drops a link with %s', (_name, message, text) => {
    expect(deviceErrorText(message)).toBe(text)
  })

  it.each([
    ['at the start of the text', 'https://a.co failed'],
    ['after a bracket', 'Failed (https://a.co) again'],
    ['right after a lead-in', 'Failed, visithttps://a.co'],
    ['with nothing after its slashes', 'Failed, see https:// again'],
  ])('keeps a link %s', (_name, message) => {
    expect(deviceErrorText(message)).toBe(message)
  })

  it.each([
    ['at the start of the text', '(trace ID: ab12) Denied', 'Denied'],
    ['with the space before it', 'Denied \n (trace ID: ab12): again', 'Denied: again'],
    ['right after a word, in any case', 'Denied(TRACE ID:ab12).', 'Denied.'],
    ['once', 'Denied (trace ID: ab) (trace ID: cd)', 'Denied (trace ID: cd)'],
    ['only when it is whole', 'Denied (trace ID: xyz) (trace ID: ) (trace ID: ab', 'Denied (trace ID: xyz) (trace ID: ) (trace ID: ab'],
  ])('drops a trace id %s', (_name, message, text) => {
    expect(deviceErrorText(message)).toBe(text)
  })

  /** The call runs on the test's own thread, where only vm can hold it to a limit. The limit is generous: a case asks
   *  for an answer, not how fast this computer is. */
  const textInTime = (message: string): string =>
    runInNewContext('text(message)', { text: deviceErrorText, message }, { timeout: 5_000 })

  it('answers for a long text', () => {
    const space = ' \n'.repeat(100_000)
    expect(textInTime(`Failed${space}again`)).toBe('Failed again')
    expect(textInTime(`Failed${space}visit${space}https://a.co${space}again`)).toBe('Failed again')
  }, 30_000)

  it('answers for a long text with a trace id', () => {
    const space = ' \n'.repeat(100_000)
    expect(textInTime(`Denied${space}again${space}(trace ID:${space}ab12)`)).toBe('Denied again')
  }, 30_000)
})
