import { readFileSync } from 'node:fs'

/** The crateholm sandbox endpoint's signing secret on the Brisklabel dashboard: the deliveries in
 *  test/fixtures/brisklabel/ were recorded from that endpoint. Production's secret lives in .env only. */
export const SANDBOX_SECRET = 'bkl_sig_uiBPhEv88B8NfiSmAiIquByV'

const FIXTURES = new URL('./fixtures/brisklabel/', import.meta.url)

/** A recorded delivery as the server hands it over, and the time (ms) it arrived: 1.2 s after Brisklabel signed it. */
export function loadDelivery(name) {
  const headers = JSON.parse(readFileSync(new URL('headers.json', FIXTURES), 'utf8'))[name]
  const body = readFileSync(new URL(name, FIXTURES), 'utf8')
  return { headers, body, receivedAt: Number(headers['brisklabel-timestamp']) * 1000 + 1200 }
}
