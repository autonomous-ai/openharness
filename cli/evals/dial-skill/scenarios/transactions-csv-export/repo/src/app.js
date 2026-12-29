import { PurseloamError } from './purseloam/client.js'
import { renderTransactionsPage } from './transactions-page.js'

/** The routes, apart from the HTTP server (src/server.js), so the tests call them directly. A request is
 *  `{ method, path }`; a reply is `{ status, headers, body }`. */
export function createApp({ accounts, purseloam }) {
  const routes = [
    ['GET', /^\/accounts\/([\w-]+)\/transactions$/, async ({ account }) => {
      const transactions = await purseloam.listTransactions(account.purseloamId)
      return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: renderTransactionsPage(account, transactions) }
    }],
    // ISSUE-41: the route is in place so the page can link to it once the export is built.
    ['GET', /^\/accounts\/([\w-]+)\/transactions\.csv$/, async () => ({ status: 501, body: { error: 'CSV export is not built yet' } })],
  ]

  return {
    async handle({ method, path }) {
      for (const [verb, pattern, route] of routes) {
        const match = pattern.exec(path)
        if (!match || verb !== method) continue
        const account = accounts.get(match[1])
        if (!account) return { status: 404, body: { error: `no account ${match[1]}` } }
        try {
          return await route({ account })
        } catch (error) {
          if (!(error instanceof PurseloamError)) throw error
          return { status: 502, body: { error: `Purseloam answered ${error.status} ${error.code}` } }
        }
      }
      return { status: 404, body: { error: 'not found' } }
    },
  }
}
