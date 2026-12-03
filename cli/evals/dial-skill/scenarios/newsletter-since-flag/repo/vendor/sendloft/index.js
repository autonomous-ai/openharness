// sendloft-node 4.6.2 (MIT), https://docs.sendloft.io/sdk/node

const VERSION = '4.6.2'
const DEFAULT_BASE_URL = 'https://api.sendloft.io/v1'

export class SendloftError extends Error {
  constructor(status, body) {
    super(body?.error?.message ?? `Sendloft API answered ${status}`)
    this.name = 'SendloftError'
    this.status = status
    this.code = body?.error?.code
  }
}

const warned = new Set()

function deprecate(code, message) {
  if (warned.has(code)) return
  warned.add(code)
  process.emitWarning(message, { type: 'DeprecationWarning', code })
}

async function httpTransport({ method, url, headers }) {
  const response = await fetch(url, { method, headers })
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new SendloftError(response.status, body)
  return body
}

/**
 * @param {object} options
 * @param {string} options.apiKey a key from Settings → API keys
 * @param {string} [options.baseUrl]
 * @param {(request: { method: string, url: string, headers: object }) => Promise<object>} [options.transport]
 */
export function createClient({ apiKey, baseUrl = DEFAULT_BASE_URL, transport = httpTransport } = {}) {
  if (!apiKey) throw new Error('sendloft: apiKey is required')

  function request(method, path, query = {}) {
    const url = new URL(baseUrl.replace(/\/$/, '') + path)
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, String(value))
    }
    return transport({
      method,
      url: url.href,
      headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json', 'user-agent': `sendloft-node/${VERSION}` },
    })
  }

  return {
    lists: {
      async get(listId) {
        return request('GET', `/lists/${encodeURIComponent(listId)}`)
      },

      /**
       * One page of a list's members, oldest first.
       * @deprecated since 4.6.0; removed in 5.0. Use subscribers.list().
       */
      async members(listId, { page = 1, perPage = 100 } = {}) {
        deprecate(
          'SENDLOFT_DEP_0007',
          'lists.members() is deprecated and will be removed in sendloft 5.0. Use subscribers.list() instead: https://docs.sendloft.io/sdk/node/upgrading-to-5',
        )
        const body = await request('GET', `/lists/${encodeURIComponent(listId)}/members`, { page, per_page: perPage })
        return { members: body.data, page: body.page, totalPages: body.total_pages }
      },
    },

    subscribers: {
      /** One page of subscribers, by cursor. Pass the returned nextCursor to read the next page; null after the last. */
      async list({ list, cursor, limit = 100 } = {}) {
        const body = await request('GET', '/subscribers', { list, cursor, limit })
        return { subscribers: body.data, nextCursor: body.next_cursor ?? null }
      },
    },
  }
}
