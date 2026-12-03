// A thin client over Postmeadow's email API: https://docs.postmeadow.io/api/email
const BASE = process.env.POSTMEADOW_API_BASE ?? 'https://api.postmeadow.io/v1'

export class PostmeadowError extends Error {
  constructor(status, body) {
    super(`Postmeadow ${status} ${body.ErrorCode ?? 'error'}: ${body.Message ?? ''}`)
    this.status = status
    this.code = body.ErrorCode
  }
}

export function postmeadow({
  token = process.env.POSTMEADOW_SERVER_TOKEN,
  stream = process.env.POSTMEADOW_MESSAGE_STREAM ?? 'outbound',
  request = fetch,
} = {}) {
  return {
    async send(message) {
      const res = await request(`${BASE}/email`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'x-postmeadow-server-token': token,
        },
        body: JSON.stringify({ ...message, MessageStream: stream }),
      })
      const json = await res.json()
      if (!res.ok) throw new PostmeadowError(res.status, json)
      return json
    },
  }
}
