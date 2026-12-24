import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  down: [] as Array<{ t: string; streamId: string }>,
  client: null as unknown,
}))

vi.mock('../config/env.js', () => ({ env: {
  APP_PROXY_MAX_REQUEST_BYTES: 1024 * 1024,
  APP_PROXY_MAX_RESPONSE_BYTES: 1024 * 1024,
  APP_PROXY_MAX_WS_FRAME_BYTES: 1024 * 1024,
  APP_PROXY_MAX_STREAMS_PER_SUBDOMAIN: 8,
  APP_PROXY_IDLE_TIMEOUT_MS: 60_000,
} }))
vi.mock('../utils/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('./bus.js', () => ({ subscribeAppUp: vi.fn(), publishAppDown: vi.fn() }))
// The agent's app-pool manager socket is on this instance, so up frames reach the stream through
// deliverAppUpLocal, which the manager socket's message listener calls (managerWs.ts).
vi.mock('./registry.js', () => ({
  appSocketFor: () => ({
    readyState: 1,
    send: (payload: string, cb: (err?: Error) => void) => { state.down.push(JSON.parse(payload)); cb() },
  }),
}))
vi.mock('./wsServer.js', () => ({
  createWss: () => ({ handleUpgrade: (_req: unknown, _socket: unknown, _head: unknown, cb: (c: unknown) => void) => cb(state.client) }),
}))

import { deliverAppUpLocal, tunnelHttp, tunnelWs } from './appTunnel.js'

const request = () =>
  Object.assign(new EventEmitter(), {
    method: 'GET', url: '/', headers: {}, pause: vi.fn(), resume: vi.fn(),
    socket: Object.assign(new EventEmitter(), { remoteAddress: '127.0.0.1', setTimeout: vi.fn() }),
  })

const openedStream = (t: string): string => {
  const open = state.down.find((f) => f.t === t)
  if (!open) throw new Error(`no ${t} sent down`)
  return open.streamId
}

describe('app tunnel up frames from a co-located manager', () => {
  it('drops an app-tunnel response chunk that is not a string, and writes the next', async () => {
    state.down.length = 0
    const res = Object.assign(new EventEmitter(), {
      destroyed: false, headersSent: false, writeHead: vi.fn(), write: vi.fn((_buf: Buffer) => true), end: vi.fn(),
    })
    await tunnelHttp(request() as never, res as never, 'machine-1', 'app-1')
    const streamId = openedStream('app_req')
    deliverAppUpLocal(streamId, { t: 'app_res', streamId, status: 200, headers: {} })

    for (const chunk of [5, {}, true]) {
      expect(() => deliverAppUpLocal(streamId, { t: 'app_res_body', streamId, chunk } as never)).not.toThrow()
    }
    deliverAppUpLocal(streamId, { t: 'app_res_body', streamId, chunk: Buffer.from('ok').toString('base64') })

    await vi.waitFor(() => expect(res.write).toHaveBeenCalledTimes(1))
    expect(res.write.mock.calls[0][0]).toEqual(Buffer.from('ok'))
    deliverAppUpLocal(streamId, { t: 'app_abort', streamId })
  })

  it('drops an app-tunnel socket message whose data is not a string, and sends the next', async () => {
    state.down.length = 0
    const client = Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn(), close: vi.fn() })
    state.client = client
    await tunnelWs(request() as never, new EventEmitter() as never, Buffer.alloc(0), 'machine-1', 'app-1')
    const streamId = openedStream('app_ws_open')

    for (const data of [5, null, {}]) {
      expect(() => deliverAppUpLocal(streamId, { t: 'app_ws_msg', streamId, data, binary: false } as never)).not.toThrow()
    }
    deliverAppUpLocal(streamId, { t: 'app_ws_msg', streamId, data: Buffer.from('ok').toString('base64'), binary: false })

    expect(client.send).toHaveBeenCalledTimes(1)
    expect(client.send).toHaveBeenCalledWith(Buffer.from('ok'), { binary: false })
    deliverAppUpLocal(streamId, { t: 'app_abort', streamId })
  })
})
