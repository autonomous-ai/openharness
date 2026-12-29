// The shop's search box calls this with the search-only key, which is safe in the browser
// (https://docs.skimvole.io/api/query).
const API = 'https://api.skimvole.io/v3'

async function searchProducts({ appId, searchKey, query, limit = 20 }) {
  const res = await fetch(`${API}/apps/${appId}/indexes/products/query`, {
    method: 'POST',
    headers: { authorization: `Bearer ${searchKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ q: query, limit }),
  })
  if (!res.ok) throw new Error(`Skimvole ${res.status}: ${await res.text()}`)
  return (await res.json()).hits
}

module.exports = { searchProducts }
