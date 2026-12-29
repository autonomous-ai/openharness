/**
 * The backend's REST control plane, as the CLI's commands call it: one bounded JSON call and the signed-in headers,
 * and the bounds the gateway's own calls share. The base URL is lib/backendHttpBase.ts, which the core and the gateway
 * take without this file: the core's process loaded these calls for it and never made one (the audit of 2026-11-12).
 */
import { AuthSessionManager } from './authRefresh.js'
import { readAuthSession, type AuthSession } from './authSession.js'
import { backendHttpBase } from './backendHttpBase.js'
import { refusalLine } from './accountLine.js'
import { codeOf } from './knownLine.js'

// How long a control-plane call the daemon proxies for a local client (`/api/machines`, `/api/auth/me`)
// may wait on the backend. Under the desktop app's own 30s receive timeout, so a slow backend is
// reported by the daemon in words rather than by the app as a timeout.
export const PROXY_BACKEND_TIMEOUT_MS = 20_000

/** Bounds the `POST /api/grid/name` a grid set-up makes (`ensureGrid`, `harness grid login`), so a
 *  stalled control-plane connection cannot hold it open. */
export const GRID_MINT_TIMEOUT_MS = 10_000

/** One control-plane call, returning the backend's `data` envelope; throws on a non-2xx / bad body.
 *  `signal` lets a caller bound the request — a bare `fetch` that accepts the TCP handshake and then
 *  never answers would otherwise await forever. */
export async function requestJson<T>(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<T> {
  // A GET/DELETE with no body must not carry a content-type — some proxies reject that pairing.
  // Always bounded: a caller that passes no signal gets the proxy's own bound, so a black-holed
  // backend (packets dropped, never refused) is an error in 20s and not a process that never exits —
  // `harness start` used to hang here, and the desktop app, waiting on that start, hung with it.
  const res = await fetch(`${backendHttpBase()}${path}`, {
    method,
    headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: signal ?? AbortSignal.timeout(PROXY_BACKEND_TIMEOUT_MS),
  })
  const json = (await res.json().catch(() => ({}))) as { success?: boolean; data?: T; error?: { code?: unknown } }
  if (!res.ok || json.success === false) {
    // A refusal is told by its code's own line when it tells the person what to do, else by its status: the backend's
    // message is another program's words, and it reached `harness login`'s terminal and the Desktop's sign-in screen as
    // it came (#5366). `status` and the backend's `code` ride along, for a caller that answers a refusal differently
    // from a backend that is down; a code that is words is no code.
    throw Object.assign(refusalLine(res.status, json.error?.code), { status: res.status, code: codeOf(json.error?.code, 'BACKEND_ERROR') })
  }
  return json.data as T
}

/** POST JSON to the backend and return its `data` envelope; throws on a non-2xx / bad body. */
export async function postJson<T>(path: string, body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<T> {
  return requestJson<T>('POST', path, body, headers, signal)
}

/**
 * Bearer + environment headers for a control-plane call, refreshing a stale SSO token first.
 *
 * Returns the session too, because every caller also needs `machineId` to tell THIS computer's
 * machine apart from the others in the answer.
 */
export async function controlPlaneAuth(): Promise<{ session: AuthSession; headers: Record<string, string> }> {
  const session = readAuthSession()
  if (!session) throw new Error('Not signed in. Run `harness login`.')
  const accessToken = await new AuthSessionManager(backendHttpBase()).accessToken()
  return {
    session,
    headers: { authorization: `Bearer ${accessToken}`, 'x-autonomous-env': session.autonomousEnv },
  }
}
