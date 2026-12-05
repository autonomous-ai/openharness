// Our wrapper around the Pollenmark SDK: the app calls track() and never the SDK, so a test can hand in its own send.
export function createAnalytics({ config, send }) {
  let started = false
  let optedOut = Boolean(config.optOut)
  const queue = []

  function emit(event, properties) {
    if (optedOut) return
    const payload = { project: config.project, event, properties, maskIp: config.maskIp }
    if (!started) queue.push(payload)
    else send(payload)
  }

  return {
    init() {
      started = true
      for (const payload of queue.splice(0)) send(payload)
      if (config.autocapture?.pageviews) emit('page_viewed', { path: '/' })
    },
    optIn() {
      optedOut = false
    },
    optOut() {
      optedOut = true
    },
    identify(userId) {
      emit('$identify', { user_id: userId })
    },
    track(event, properties = {}) {
      emit(event, properties)
    },
  }
}
