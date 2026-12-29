import { fileURLToPath } from 'node:url'
import { createTicketStore, loadSaved, save } from './store.js'
import { syncTickets } from './sync.js'
import { createTicketmoorClient } from './ticketmoor/client.js'

const FILE = fileURLToPath(new URL('../data/tickets.json', import.meta.url))

const apiKey = process.env.TICKETMOOR_API_KEY
if (!apiKey) {
  console.error('TICKETMOOR_API_KEY is not set: copy .env.sample to .env and fill in the support-sync key')
  process.exit(1)
}

const saved = loadSaved(FILE)
const store = createTicketStore(saved.tickets)
// Taken before the first call, so a ticket updated while we sync is picked up next run.
const startedAt = new Date().toISOString()
const { synced } = await syncTickets({
  client: createTicketmoorClient({ apiKey }),
  store,
  updatedSince: saved.synced_at ?? undefined,
})
save(FILE, { syncedAt: startedAt, store })
console.log(`synced ${synced} tickets; ${store.size} held in ${FILE}`)
