/** Our outgoing crates by order reference, each with the last tracking status its carrier reported. */
export function createShipmentStore(shipments = []) {
  const byReference = new Map(shipments.map((shipment) => [shipment.reference, { ...shipment, history: [] }]))
  const applied = new Set()
  return {
    get: (reference) => byReference.get(reference),
    /** Brisklabel delivers an event at least once: a retry of one already applied changes nothing. */
    applyTracking(eventId, { reference, status, detail, occurredAt }) {
      if (applied.has(eventId)) return
      applied.add(eventId)
      const shipment = byReference.get(reference)
      // A label printed outside this service (a return, a manual reship) has no shipment here.
      if (!shipment) return
      shipment.history.push({ status, detail, occurredAt })
      shipment.status = status
    },
  }
}
