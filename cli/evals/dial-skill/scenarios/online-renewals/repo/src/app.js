import { BindloomError } from './bindloom/client.js'
import { renderLoansPage } from './loans-page.js'

const HTML = { 'content-type': 'text/html; charset=utf-8' }

/** The My account routes, apart from the HTTP server (src/server.js), so the tests call them directly. A request is
 *  `{ method, path, body }`, the body already parsed from the page's form. */
export function createApp({ loans, bindloom }) {
  return {
    async handle({ method, path }) {
      if (method === 'GET' && path === '/account/loans') {
        return { status: 200, headers: HTML, body: renderLoansPage(loans.all()) }
      }
      const hold = /^\/holds\/([\w-]+)\/cancel$/.exec(path)
      if (method === 'POST' && hold) {
        try {
          await bindloom.cancelHold(hold[1])
        } catch (error) {
          if (!(error instanceof BindloomError)) throw error
          return { status: 502, body: { error: `Bindloom answered ${error.status} ${error.code}` } }
        }
        return { status: 303, headers: { location: '/account/holds' } }
      }
      return { status: 404, body: { error: 'not found' } }
    },
  }
}
