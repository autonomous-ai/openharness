// The platform hands us { method, path, query } and sends back what we return: a status, and a JSON body.

export function json(status, body) {
  return { status, headers: { 'content-type': 'application/json' }, body }
}

export function error(status, code, message) {
  return json(status, { error: { code, message } })
}

export const notFound = (message) => error(404, 'not_found', message)
