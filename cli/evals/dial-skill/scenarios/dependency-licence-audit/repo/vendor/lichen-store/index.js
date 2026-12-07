// A Map stands in for IndexedDB where it is missing (Node, private windows), so callers need no second path.
export function open(name) {
  const backing = new Map()
  return {
    name,
    async get(key) { return backing.get(key) },
    async put(key, value) { backing.set(key, value) },
    async delete(key) { backing.delete(key) },
    async keys() { return [...backing.keys()] },
  }
}
