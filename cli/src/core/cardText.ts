/**
 * Engine errors, rewritten for a 1.9" round screen.
 *
 * A CLI writes for someone sitting at a terminal: it links to a settings page, quotes a trace id, tells
 * you to check the pane. None of that is actionable on a device — the reader cannot follow a URL, and a
 * long sentence pushes the one fact that matters off the card. So each rule here keeps the WHAT and the
 * WHEN and drops the rest, rather than truncating, which cuts the end — where the useful part usually is.
 *
 * The core writes these into the cards it sends every device (core/turns/funnel.ts, core/input.ts), so
 * the text is the core's: a device, in its own process, draws what it is sent.
 *
 * A usage-quota stop is not rewritten here: the devices read it themselves (cable/quotaStop.ts), so the
 * core keeps no rule for one engine's quota wording (#5343).
 */

const AGENT_DID_NOT_ACCEPT = 'The agent did not accept the message. Please try again.'

/** Any http(s) link, together with the "Visit …" lead-in that introduces one. */
const URL_CLAUSE = /(?<!\s)(?:\s*(?:visit|see|go to|open))?\s+https?:\/\/\S+/gi

export function deviceErrorText(message: string, engine?: string | null): string {
  if (message === AGENT_DID_NOT_ACCEPT && engine === 'claude') {
    return "Couldn't confirm delivery to Claude. Check its pane."
  }
  // Nothing engine-specific matched: still drop what the device can never act on.
  const stripped = message
    .replace(URL_CLAUSE, '')
    .replace(/(?<!\s)\s*\(trace ID:\s*[0-9a-f]+\)/i, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,])/g, '$1')
    .trim()
  return stripped || message
}
