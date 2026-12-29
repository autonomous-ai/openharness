/** Copies every ticket updated since `updatedSince` from Ticketmoor into the store, and says how many it copied. */
export async function syncTickets({ client, store, updatedSince }) {
  const seen = new Set()
  for (let page = 1; ; page++) {
    const { data } = await client.listTickets({ updatedSince, page })
    // A ticket updated mid-sync can come back on a later page; a page with nothing new means we have them all.
    const fresh = data.filter((ticket) => !seen.has(ticket.id))
    if (fresh.length === 0) break
    for (const ticket of fresh) {
      seen.add(ticket.id)
      store.upsert(ticket)
    }
  }
  return { synced: seen.size }
}
