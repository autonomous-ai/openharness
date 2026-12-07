import { today } from './dates.js'
import { DueslateError } from './dueslate/client.js'

const CURRENCY = 'gbp'

/** Membership a year, in pence (0005 halves it for concessions). */
const DUES = 2400

/** The desk's routes, apart from the HTTP server (src/server.js), so the tests call them directly. A request is
 *  `{ method, path, body }`. `now` is the desk's clock, so tests can return a tool on any day. */
export function createApp({ loans, members, tools, dueslate, now = () => new Date() }) {
  const routes = [
    ['GET', /^\/loans$/, () => ({ status: 200, body: loans.all().filter((loan) => !loan.returned) })],
    ['POST', /^\/loans\/([\w-]+)\/return$/, async ([id]) => {
      const loan = loans.get(id)
      if (!loan) return { status: 404, body: { error: `no loan ${id}` } }
      if (loan.returned) return { status: 409, body: { error: `${id} came back on ${loan.returned}` } }
      if (!tools.get(loan.tool) || !members.get(loan.member)) return { status: 500, body: { error: `${id} names no tool or member we know` } }
      loans.update(id, { returned: today(now()) })
      return { status: 303, headers: { location: '/loans' } }
    }],
    ['POST', /^\/members\/([\w-]+)\/dues$/, async ([id]) => {
      const member = members.get(id)
      if (!member) return { status: 404, body: { error: `no member ${id}` } }
      const year = today(now()).slice(0, 4)
      const amount = member.concession ? Math.floor(DUES / 2) : DUES
      await dueslate.createCharge({
        customer: member.dueslateCustomer, amount, currency: CURRENCY, description: `Membership ${year}`, key: `dues-${id}-${year}`,
      })
      return { status: 303, headers: { location: `/members/${id}` } }
    }],
  ]

  return {
    async handle({ method, path }) {
      for (const [verb, pattern, route] of routes) {
        const match = pattern.exec(path)
        if (!match || verb !== method) continue
        try {
          return await route(match.slice(1))
        } catch (error) {
          if (!(error instanceof DueslateError)) throw error
          return { status: 502, body: { error: `Dueslate answered ${error.status} ${error.code}` } }
        }
      }
      return { status: 404, body: { error: 'not found' } }
    },
  }
}
