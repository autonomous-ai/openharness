import { execFileSync } from 'node:child_process'

export const BASE = 'https://api.agendrake.com/v2'

// Sends through the agendrake CLI, which holds the token and the org: the office laptop has it, and so has CI.
function sendWithCli({ method, url, body }) {
  const path = new URL(url).pathname
  const out = execFileSync('agendrake', ['api', method, path, '--data', JSON.stringify(body)], { encoding: 'utf8' })
  return JSON.parse(out)
}

export function createAgendrake({ base = BASE, send = sendWithCli } = {}) {
  return {
    async createEvent(event) {
      return send({ method: 'POST', url: `${base}/events`, body: event })
    },
  }
}
