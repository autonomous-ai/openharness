import { afterEach, describe, expect, it, vi } from 'vitest'
import { ENGINE_PROBE_REQUESTS, type CoreApi } from '../core/api.js'
import { runEngineProbeService } from './engineProbeProcess.js'
import { runServiceProcess, type ServiceProcessOptions } from './process.js'
import { serviceLinks } from './processCoreApi.js'

// The real default reaches a real socket: never in a test.
vi.mock('./process.js', () => ({ runServiceProcess: vi.fn(() => ({ stop: vi.fn() })) }))

describe('the engine probe in its own process', () => {
  afterEach(() => vi.clearAllMocks())

  it('answers the probe from this process, with the asker the core named', async () => {
    let options: ServiceProcessOptions | null = null
    runEngineProbeService({
      dataDir: '/data', socketPath: '/data/daemon-1.sock', machineId: 'm', token: 't',
      run: (given) => { options = given; return { stop: vi.fn() } },
      start: (core) => ({ engines_probe: (payload, asker) => ({ dataDir: core.dataDir, engines: payload.engines, guest: asker.guest ?? null }) }),
    })
    expect(options).toMatchObject({ name: 'engineProbe', socketPath: '/data/daemon-1.sock', machineId: 'm', token: 't' })
    expect(await options!.requests.engines_probe!({ engines: ['claude'] }, { local: false, owner: false, guest: 'kim@acme.io' }))
      .toEqual({ dataDir: '/data', engines: ['claude'], guest: 'kim@acme.io' })
  })

  it('counts a sign-in over its own link, and one no core takes is lost (#5944)', async () => {
    let options!: ServiceProcessOptions, api!: CoreApi
    runEngineProbeService({
      dataDir: '/data', socketPath: '/data/daemon-1.sock', machineId: 'm', token: 't',
      run: (given) => { options = given; return { stop: vi.fn() } },
      start: (core) => { api = core; return {} },
    })
    expect(() => api.count!('account_sign_in_claude_done')).not.toThrow()
    const query = vi.fn(async (): Promise<Record<string, unknown>> => ({ ok: true }))
    // As the service's process holds it while connected (services/process.ts), under the name it runs as.
    serviceLinks.set(options.name, { query })
    try {
      api.count!('account_sign_in_codex_expired')
      expect(query.mock.calls).toEqual([['count', { metric: 'account_sign_in_codex_expired' }]])
      query.mockRejectedValueOnce(new Error('gone'))
      expect(() => api.count!('account_sign_in_codex_failed')).not.toThrow()
      await new Promise((resolve) => setImmediate(resolve))
    } finally { serviceLinks.delete(options.name) }
  })

  it('runs as a real service by default, answering every request the core routes to it', () => {
    runEngineProbeService({ dataDir: '/data', socketPath: '/data/daemon-1.sock', machineId: 'm', token: 't' })
    const options = vi.mocked(runServiceProcess).mock.calls.at(-1)![0]
    expect(options.name).toBe('engineProbe')
    expect(Object.keys(options.requests)).toEqual([...ENGINE_PROBE_REQUESTS])
  })
})
