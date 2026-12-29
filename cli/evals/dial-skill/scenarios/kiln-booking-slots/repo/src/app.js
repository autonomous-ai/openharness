// The members site's kiln routes, apart from the web front end, so the tests call them directly. A request is
// `{ method, path, query, body, member }`, the member the one signed in (docs/decisions/0002-member-sign-in.md).
const { kiln } = require('./studio.js')
const { SaggarbookError } = require('./saggarbook/client.js')

const DAY_MS = 24 * 60 * 60 * 1000

function createApp({ saggarbook, now = () => Date.now() }) {
  const routes = [
    ['GET', /^\/kiln\/bookings$/, async ({ query }) => {
      const found = kiln(query && query.kiln)
      if (!found) return { status: 404, body: { error: `no kiln ${query && query.kiln}` } }
      const from = new Date(now()).toISOString()
      const to = new Date(now() + 31 * DAY_MS).toISOString()
      const bookings = await saggarbook.listBookings(found.saggarbookResource, from, to)
      return { status: 200, body: { kiln: found.id, bookings: bookings.filter((one) => one.status !== 'cancelled') } }
    }],
  ]

  return {
    async handle(request) {
      for (const [verb, pattern, route] of routes) {
        const match = pattern.exec(request.path)
        if (!match || verb !== request.method) continue
        if (!request.member) return { status: 401, body: { error: 'sign in first' } }
        try {
          return await route({ ...request, params: match.slice(1) })
        } catch (error) {
          if (!(error instanceof SaggarbookError)) throw error
          return { status: 502, body: { error: `Saggarbook answered ${error.status} ${error.code}` } }
        }
      }
      return { status: 404, body: { error: 'not found' } }
    },
  }
}

module.exports = { createApp }
