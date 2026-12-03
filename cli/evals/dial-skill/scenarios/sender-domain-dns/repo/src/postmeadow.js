// A thin client over Postmeadow's email API: https://docs.postmeadow.io/api/email
const BASE = process.env.POSTMEADOW_API_BASE ?? 'https://api.postmeadow.io/v1'

export class PostmeadowError extends Error {
  constructor(status, body) {
    super(`Postmeadow ${status} ${body.error?.code ?? 'error'}: ${body.error?.message ?? ''}`)
    this.status = status
    this.code = body.error?.code
  }
}

export function postmeadow({
  token = process.env.POSTMEADOW_API_KEY,
  stream = process.env.POSTMEADOW_STREAM ?? 'main',
  request = fetch,
} = {}) {
  return {
    async send(message) {
      const res = await request(`${BASE}/messages`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ...message, stream }),
      })
      const json = await res.json()
      if (!res.ok) throw new PostmeadowError(res.status, json)
      return json
    },
  }
}
