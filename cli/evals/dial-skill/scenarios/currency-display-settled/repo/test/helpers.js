import { readFileSync } from 'node:fs'

// Responses recorded from the catalog service and Ratespindle (keys and ids replaced); the tests never reach the network.
export function recorded(name) {
  const { status, headers, body } = JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
  return new Response(JSON.stringify(body), { status, headers })
}

// A fetch that answers each call with the next recorded response, and keeps the requests it was given.
export function replay(...names) {
  const requests = []
  const fetch = async (url, init) => {
    requests.push({ url: String(url), headers: init?.headers ?? {} })
    return recorded(names[Math.min(requests.length, names.length) - 1])
  }
  return { fetch, requests }
}
