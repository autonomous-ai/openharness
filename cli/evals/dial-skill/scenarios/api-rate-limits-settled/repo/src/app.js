import { createWeather } from './weather.js'

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8' }

/** The public API's routes, apart from the HTTP server (src/server.js), so the tests call them directly. A request is
 *  `{ method, path, query, headers }`, header names in lower case as Node gives them; a reply is
 *  `{ status, headers, body }`. Gatewhelk sits in front and forwards every /v1/ call here (docs/gatewhelk-routing.md). */
export function createApp({ keys, plans, observations }) {
  const weather = createWeather(observations)

  const routes = [
    ['GET', '/v1/current', ({ place }) => ok(weather.current(place))],
    ['GET', '/v1/forecast', ({ place, plan, query }) => {
      const asked = query.days === undefined ? plan.forecast_days : Number(query.days)
      if (!Number.isInteger(asked) || asked < 1) return error(400, 'bad_days', 'days must be a whole number from 1.')
      if (asked > plan.forecast_days) return error(403, 'plan_limit', `The ${plan.name} plan forecasts ${plan.forecast_days} days ahead.`)
      return ok(weather.forecast(place, asked))
    }],
    ['GET', '/v1/history', ({ place, plan }) => {
      if (!plan.history) return error(403, 'plan_limit', `History is on the Business plan; this key is on ${plan.name}.`)
      return ok(weather.history(place))
    }],
  ]

  return {
    async handle({ method, path, query = {}, headers = {} }) {
      if (method === 'GET' && path === '/health') return { status: 200, headers: JSON_TYPE, body: { ok: true } }
      const route = routes.find(([verb, at]) => verb === method && at === path)
      if (!route) return error(404, 'not_found', `No route ${method} ${path}.`)
      const key = headers['x-api-key']
      const caller = key === undefined ? { plan: 'anonymous' } : keys.get(key)
      if (!caller) return error(401, 'bad_key', 'This API key is not known. Keys: https://wealdspinner.io/account/keys')
      if (!query.place) return error(400, 'no_place', 'Name a place: ?place=lewes')
      if (!weather.place(query.place)) return error(404, 'no_place', `No place ${query.place}.`)
      return route[2]({ place: query.place, plan: plans[caller.plan], query })
    },
  }
}

function ok(body) {
  return { status: 200, headers: JSON_TYPE, body }
}

/** Every error has the same body (docs/api.md): a stable code and a message for people. */
function error(status, code, message) {
  return { status, headers: JSON_TYPE, body: { error: { code, message } } }
}
