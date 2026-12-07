import { PLAN_NAMES, renderBoxPage } from './box-page.js'
import { SeedtallyError } from './seedtally/client.js'

/** The box pages' routes, apart from the web front end, so the tests call them directly. A request is
 *  `{ method, path, body }`, the body already parsed from the page's form. */
export function createApp({ boxes, seedtally }) {
  const routes = [
    ['GET', /^\/boxes\/([\w-]+)$/, async ({ box }) => {
      const deliveries = await seedtally.listDeliveries(box.seedtallyId)
      return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: renderBoxPage(box, deliveries) }
    }],
    ['POST', /^\/boxes\/([\w-]+)\/plan$/, async ({ box, body }) => {
      if (!PLAN_NAMES.includes(body?.plan)) return { status: 400, body: { error: `no plan ${body?.plan}` } }
      await seedtally.changePlan(box.seedtallyId, body.plan)
      boxes.update(box.ref, { plan: body.plan })
      return backTo(box)
    }],
  ]

  return {
    async handle({ method, path, body }) {
      for (const [verb, pattern, route] of routes) {
        const match = pattern.exec(path)
        if (!match || verb !== method) continue
        const box = boxes.get(match[1])
        if (!box) return { status: 404, body: { error: `no box ${match[1]}` } }
        try {
          return await route({ box, body, params: match.slice(2) })
        } catch (error) {
          if (!(error instanceof SeedtallyError)) throw error
          return { status: 502, body: { error: `Seedtally answered ${error.status} ${error.code}` } }
        }
      }
      return { status: 404, body: { error: 'not found' } }
    },
  }
}

/** After a form's POST, the browser goes back to the box page. */
function backTo(box) {
  return { status: 303, headers: { location: `/boxes/${box.ref}` } }
}
