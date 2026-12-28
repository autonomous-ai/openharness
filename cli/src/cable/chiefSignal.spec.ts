import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { tellDevices } from '../devices/listenerClient.js'
import { createDevicesProof } from '../devices/listenerPipe.js'
import { listenForDevices, REFUSED } from '../services/devicesListener.js'
import { chiefSignal, chiefSignalHandler, type ChiefSignal } from './chiefSignal.js'

const event: ChiefSignal = {
  agent: 'worker-a', session: 'thread-a', engine: 'codex', id: 'result:52', kind: 'result',
  at: 1_800_000_000_000, text: '', check: 'wake test', passed: 18, failed: 2, error: true, gap: false,
}

describe('the local Chief listener', () => {
  it('accepts a full batch over a private test socket or pipe and declines unknown fields', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'c-'))
    const receive = vi.fn()
    const log = vi.fn()
    const listener = await listenForDevices(dir, process.platform)({ chiefSignal: chiefSignalHandler(receive) }, log)
    try {
      expect(listener, JSON.stringify(log.mock.calls)).not.toBeNull()
      const proof = createDevicesProof({ liveness: { alive: pid => pid === process.pid } })
      const events = Array.from({ length: 16 }, (_, i) => ({ ...event, id: 'id-' + i, text: '話'.repeat(512) }))
      const message = { type: 'chiefSignal', events }
      expect(await tellDevices(dir, message, { proof })).toBe(true)
      expect(await tellDevices(dir, { ...message, owner: 'other' }, { proof })).toBe(false)
      expect(receive).toHaveBeenCalledTimes(1)
      expect(receive).toHaveBeenCalledWith(events)
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/worker|thread|話/)
    } finally {
      await listener?.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('accepts the bounded observations and passes only validated data, with no reply from the receiver', () => {
    const receive = vi.fn((_events: ChiefSignal[]) => ({ action: 'never return this' }))
    const handler = chiefSignalHandler(receive)
    const message = { type: 'chiefSignal', events: [event, { ...event, kind: 'progress', text: 'a'.repeat(512) }] }
    expect(handler.handle(message, new AbortController().signal)).toBeUndefined()
    expect(receive).toHaveBeenCalledWith(message.events)
    expect(receive.mock.calls[0][0][0]).not.toBe(event)
    expect(handler.perSecond).toBeGreaterThan(0)
    expect(handler.maxBytes).toBeLessThanOrEqual(64 * 1024)
    for (const kind of ['request', 'progress', 'attempt', 'result', 'question', 'answered', 'end', 'cancel', 'purge']) {
      expect(chiefSignal.safeParse({ ...event, kind }).success).toBe(true)
    }
  })

  it('refuses the whole message for foreign fields, bad bounds, malformed identities or a different route', () => {
    const receive = vi.fn()
    const handler = chiefSignalHandler(receive)
    const message = { type: 'chiefSignal', events: [event] }
    for (const bad of [
      {}, { ...message, type: 'notice' }, { ...message, owner: 'other' }, { ...message, events: [] },
      { ...message, events: Array(100).fill(event) },
      ...[
        { agent: '' }, { session: 'bad\nid' }, { engine: 'x'.repeat(100) }, { agent: 'owner@example.invalid' },
        { id: '' }, { id: 'x'.repeat(512) }, { kind: 'send' }, { at: -1 }, { at: 1.5 }, { text: 'x'.repeat(513) },
        { text: '\x1b[2J' }, { text: 'token=hiddenvalue' }, { check: 'Lamp_hidden' }, { check: 'x'.repeat(512) },
        { agent: 'Lamp_hidden' }, { session: 'ghp_' + 'a'.repeat(40) }, { id: 'sk-' + 'abc'.repeat(10) },
        { text: 'private@example.invalid' }, { text: '[Harness] private roster' }, { text: 'password is private' },
        { text: '<system-reminder>private</system-reminder>' }, { check: 'account=private' },
        { passed: -1 }, { failed: 0.5 }, { failed: 2 ** 53 },
        { error: 1 }, { gap: 'no' }, { machine: 'foreign' }, { owner: 'other' }, { command: 'fake command' },
        { action: { type: 'reply' } },
      ].map(extra => ({ ...message, events: [event, { ...event, ...extra }] })),
    ]) expect(handler.handle(bad, new AbortController().signal)).toBe(REFUSED)
    expect(receive).not.toHaveBeenCalled()
  })
})
