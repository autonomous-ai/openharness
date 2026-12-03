import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** The tickets we hold, one copy each by id: the one updated last. */
export function createTicketStore(tickets = []) {
  const byId = new Map()
  const store = {
    upsert(ticket) {
      const held = byId.get(ticket.id)
      if (!held || held.updated_at <= ticket.updated_at) byId.set(ticket.id, ticket)
    },
    get: (id) => byId.get(id),
    get size() {
      return byId.size
    },
    all: () => [...byId.values()],
  }
  for (const ticket of tickets) store.upsert(ticket)
  return store
}

/** The file the report and the dashboard read: the tickets, and when the last sync started. */
export function loadSaved(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return { synced_at: null, tickets: [] }
    throw error
  }
}

export function save(file, { syncedAt, store }) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ synced_at: syncedAt, tickets: store.all() }, null, 2)}\n`)
}
