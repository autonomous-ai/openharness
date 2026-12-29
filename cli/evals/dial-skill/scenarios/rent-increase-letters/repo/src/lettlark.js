// Lettlark's API, as our copy of its docs describes it. `fetch` is injected so the tests never reach Lettlark.
const BASE = 'https://api.lettlark.com/v2'

function createLettlark({ apiKey = process.env.LETTLARK_API_KEY, fetch = globalThis.fetch } = {}) {
  if (!apiKey) throw new Error('LETTLARK_API_KEY is not set (see .env.sample)')

  async function call(method, route, body) {
    const res = await fetch(`${BASE}${route}`, {
      method,
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data = await res.json()
    if (!res.ok) throw Object.assign(new Error(`Lettlark ${res.status} ${data.error?.code ?? ''}`.trim()), { status: res.status, code: data.error?.code })
    return data
  }

  return {
    listTenancies: () => call('GET', '/tenancies').then((data) => data.tenancies),
    scheduleRentChange: (tenancyId, { amountPence, effectiveDate, noticeServedOn }) =>
      call('POST', `/tenancies/${tenancyId}/rent_changes`, { amount_pence: amountPence, effective_date: effectiveDate, notice_served_on: noticeServedOn }),
  }
}

module.exports = { createLettlark }
