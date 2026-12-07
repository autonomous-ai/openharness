export function recorder() {
  const sent = []
  return { sent, send: (payload) => sent.push(payload) }
}

export function memoryStorage(values = {}) {
  const map = new Map(Object.entries(values))
  return { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) }
}
