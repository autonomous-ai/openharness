// Quillmesh SDK for Node.js 3.0.1
// Docs: https://docs.quillmesh.dev/sdk/node
//
// Calls queue messages in memory; drain() sends the queue as one batch. A client made with an empty project token
// keeps its queue local and drops it on drain(): local runs and unit tests send nothing.

const VERSION = '3.0.1'
const DEFAULT_HOST = 'https://ingest.quillmesh.dev'
const DEFAULT_MAX_QUEUE = 500

export function createClient(options = {}) {
  if ('writeKey' in options) throw new TypeError('createClient: writeKey was renamed to projectToken in 3.0')
  const { projectToken, host = DEFAULT_HOST, maxQueue = DEFAULT_MAX_QUEUE } = options
  if (typeof projectToken !== 'string') throw new TypeError('createClient: projectToken must be a string ("" keeps events local)')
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
    capture(event, properties = {}) {
      named('capture', event, 'event')
      enqueue({ type: 'capture', event, properties })
    },
    identifyUser(userId, traits = {}) {
      named('identifyUser', userId, 'userId')
      enqueue({ type: 'identify', userId, traits })
    },
    capturePage(name, properties = {}) {
      named('capturePage', name, 'name')
      enqueue({ type: 'pageview', name, properties })
    },
    mergeUsers(previousId, userId) {
      named('mergeUsers', previousId, 'previousId')
      named('mergeUsers', userId, 'userId')
      enqueue({ type: 'merge', previousId, userId })
    },
    /** A copy of the messages not yet sent. */
    pending() {
      return queue.map((message) => ({ ...message }))
    },
    async drain() {
      const batch = queue.splice(0)
      if (projectToken === '') return { sent: 0, dropped: batch.length }
      if (batch.length === 0) return { sent: 0, dropped: 0 }
      const response = await fetch(`${host}/v3/batch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${projectToken}` },
        body: JSON.stringify({ batch }),
      })
      if (!response.ok) {
        // A 429 is the ingest API asking to wait: the batch stays for the next drain().
        queue.unshift(...batch)
        if (response.status === 429) return { sent: 0, dropped: 0, retryAfter: Number(response.headers.get('retry-after') ?? 1) }
        throw new Error(`Quillmesh refused the batch: HTTP ${response.status}`)
      }
      return { sent: batch.length, dropped: 0 }
    },
  }
}
