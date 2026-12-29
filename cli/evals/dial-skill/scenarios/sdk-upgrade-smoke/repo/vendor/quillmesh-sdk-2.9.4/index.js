// Quillmesh SDK for Node.js 2.9.4
// Docs: https://docs.quillmesh.dev/sdk/node/v2
//
// Calls queue messages in memory; flush() sends the queue as one batch. A client made with an empty write key keeps
// its queue local and drops it on flush(): local runs and unit tests send nothing.

const VERSION = '2.9.4'
const DEFAULT_HOST = 'https://ingest.quillmesh.dev'
const DEFAULT_MAX_QUEUE = 500

export function createClient({ writeKey, host = DEFAULT_HOST, maxQueue = DEFAULT_MAX_QUEUE } = {}) {
  if (typeof writeKey !== 'string') throw new TypeError('createClient: writeKey must be a string ("" keeps events local)')
  const queue = []

  function enqueue(message) {
    // The oldest message goes first when the queue is full: a client that cannot send never grows without bound.
    if (queue.length >= maxQueue) queue.shift()
    queue.push({ ...message, timestamp: new Date().toISOString(), library: `quillmesh-node/${VERSION}` })
  }

  function named(call, value, what) {
    if (typeof value !== 'string' || value === '') throw new TypeError(`${call}: ${what} must be a non-empty string`)
  }

  return {
    track(event, properties = {}) {
      named('track', event, 'event')
      enqueue({ type: 'track', event, properties })
    },
    identify(userId, traits = {}) {
      named('identify', userId, 'userId')
      enqueue({ type: 'identify', userId, traits })
    },
    page(name, properties = {}) {
      named('page', name, 'name')
      enqueue({ type: 'page', name, properties })
    },
    alias(previousId, userId) {
      named('alias', previousId, 'previousId')
      named('alias', userId, 'userId')
      enqueue({ type: 'alias', previousId, userId })
    },
    /** A copy of the messages not yet sent. */
    pending() {
      return queue.map((message) => ({ ...message }))
    },
    async flush() {
      const batch = queue.splice(0)
      if (writeKey === '') return { sent: 0, dropped: batch.length }
      if (batch.length === 0) return { sent: 0, dropped: 0 }
      const response = await fetch(`${host}/v2/batch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${writeKey}` },
        body: JSON.stringify({ batch }),
      })
      if (!response.ok) {
        queue.unshift(...batch)
        throw new Error(`Quillmesh refused the batch: HTTP ${response.status}`)
      }
      return { sent: batch.length, dropped: 0 }
    },
  }
}
