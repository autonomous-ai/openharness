import { clinicById } from './clinics.js'
import { freeSlots } from './slots.js'

// The routes, over a plain request object so the server and the tests share them.
export function createApp({ clinics, appointments }) {
  const routes = [
    ['GET', /^\/v1\/clinics\/([\w-]+)$/, 200, ([id]) => clinicOr404(id)],
    ['GET', /^\/v1\/clinics\/([\w-]+)\/slots$/, 200, ([id], { query }) => ({ slots: freeSlots(clinicOr404(id), query.date, appointments.all) })],
    ['POST', /^\/v1\/appointments$/, 201, (_, { body }) => appointments.book(body ?? {})],
    ['POST', /^\/v1\/appointments\/([\w-]+)\/cancel$/, 200, ([id]) => appointments.cancel(id)],
    ['GET', /^\/v1\/patients\/([\w-]+)\/appointments$/, 200, ([patient]) => ({ appointments: appointments.ofPatient(patient) })],
  ]

  function clinicOr404(id) {
    const clinic = clinicById(id, clinics)
    if (!clinic) throw Object.assign(new Error(`no clinic ${id}`), { status: 404 })
    return clinic
  }

  async function handle({ method, path, query = {}, body }) {
    for (const [verb, pattern, status, run] of routes) {
      const found = pattern.exec(path)
      if (verb !== method || !found) continue
      try {
        return { status, body: await run(found.slice(1), { query, body }) }
      } catch (error) {
        if (!error.status) throw error
        return { status: error.status, body: { error: error.message } }
      }
    }
    return { status: 404, body: { error: 'no such route' } }
  }

  return { handle }
}
