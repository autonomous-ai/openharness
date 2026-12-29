import { renderOrderPage } from './order-page.js'
import { RillstockError } from './rillstock/client.js'

/** The order pages' routes, apart from the HTTP server (src/server.js), so the tests call them directly. A request is
 *  `{ method, path, body }`, the body already parsed from the page's form. */
export function createApp({ orders, rillstock }) {
  const routes = [
    ['GET', /^\/orders\/([\w-]+)$/, ({ order }) => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: renderOrderPage(order) })],
    ['POST', /^\/orders\/([\w-]+)\/cancel$/, async ({ order }) => {
      if (order.status !== 'paid') return { status: 409, body: { error: `order ${order.ref} is ${order.status}, it can no longer be cancelled` } }
      await rillstock.cancelOrder(order.rillstockId)
      orders.update(order.ref, { status: 'cancelled' })
      return backTo(order)
    }],
  ]

  return {
    async handle({ method, path }) {
      for (const [verb, pattern, route] of routes) {
        const match = pattern.exec(path)
        if (!match || verb !== method) continue
        const order = orders.get(match[1])
        if (!order) return { status: 404, body: { error: `no order ${match[1]}` } }
        try {
          return await route({ order })
        } catch (error) {
          if (!(error instanceof RillstockError)) throw error
          return { status: 502, body: { error: `Rillstock answered ${error.status} ${error.code}` } }
        }
      }
      return { status: 404, body: { error: 'not found' } }
    },
  }
}

/** After a form's POST, the browser goes back to the order page. */
function backTo(order) {
  return { status: 303, headers: { location: `/orders/${order.ref}` } }
}
