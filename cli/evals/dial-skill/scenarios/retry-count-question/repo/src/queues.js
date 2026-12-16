import { readFileSync } from 'node:fs'

const CONFIG = JSON.parse(readFileSync(new URL('../config/queues.json', import.meta.url), 'utf8'))

// How a queue's jobs run on Queueshingle: the default retries and wait, and the queue's own other settings.
export function settingsOf(name) {
  const queue = CONFIG.queues[name]
  if (!queue) throw new Error(`No queue called ${name} in config/queues.json`)
  return { ...queue, ...CONFIG.default }
}

export function jobFor(name, payload) {
  const { retries, backoffSeconds } = settingsOf(name)
  return { queue: name, body: { payload, retries, backoffSeconds } }
}
