import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackendLine } from './backendLine.js'
import { requestJson } from './controlPlane.js'

/** Another program's words: long, with markup and a stack line. None of it may reach a person (#5366). */
const OUTSIDE = 'OUTSIDE-WORDS-5366 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/api/handler.js:42:13)\n'.repeat(30).slice(0, 2000)

afterEach(() => { vi.unstubAllGlobals() })

/** The backend answers [status] with [body], as it came. */
function answers(status: number, body: string, type = 'application/json'): void {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status, headers: { 'content-type': type } })))
}

const refusal = (code: unknown): string => JSON.stringify({ success: false, error: { code, message: OUTSIDE } })

describe('requestJson', () => {
  it('a refusal is thrown as the backend\'s line by its status; its code rides along (#5366)', async () => {
    answers(502, refusal('SSO_FAILED'))
    const thrown = await requestJson('POST', '/api/auth/exchange', {}).catch((err: unknown) => err)
    expect(thrown).toBeInstanceOf(BackendLine)
    expect(thrown).toMatchObject({ message: 'Harness answered 502. Try again shortly.', status: 502, code: 'SSO_FAILED' })
    expect(String((thrown as Error).message)).not.toContain('OUTSIDE-WORDS-5366')

    // A code that is itself words is not a code.
    answers(502, refusal(OUTSIDE))
    const worded = await requestJson('GET', '/api/machines').catch((err: unknown) => err)
    expect(worded).toMatchObject({ message: 'Harness answered 502. Try again shortly.', status: 502, code: 'BACKEND_ERROR' })
    expect(JSON.stringify({ ...(worded as object), message: (worded as Error).message })).not.toContain('OUTSIDE-WORDS-5366')

    // A proxy's own page, not the backend's envelope.
    answers(503, OUTSIDE, 'text/html')
    await expect(requestJson('GET', '/api/machines')).rejects.toMatchObject({ message: 'Harness answered 503. Try again shortly.', status: 503 })

    // qrSignIn tells an expired code by these two.
    answers(401, refusal('QR_INVALID'))
    await expect(requestJson('POST', '/api/auth/qr/claim', {})).rejects.toMatchObject({ status: 401, code: 'QR_INVALID' })

    // An ok status that says `success: false` is a refusal too.
    answers(200, refusal('SSO_FAILED'))
    await expect(requestJson('POST', '/api/auth/exchange', {})).rejects.toMatchObject({ message: 'Harness answered 200. Try again shortly.', code: 'SSO_FAILED' })
  })

  it('returns the backend\'s data on success', async () => {
    answers(200, JSON.stringify({ success: true, data: { ok: 1 } }))
    expect(await requestJson('GET', '/api/machines')).toEqual({ ok: 1 })
  })
})
