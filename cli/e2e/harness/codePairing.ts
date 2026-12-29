/**
 * A phone that links with a computer by the code on its screen, as the phone app does it (mobile viewer/code_link.dart): over
 * the relay, before it has a session there. It says its key and a label, and no kind. The person's half is the computer's
 * own `harness pair`.
 */
import { WebSocket } from 'ws'
import * as C from '../../src/lib/e2ee/core.js'
import { localDaemonFetch } from '../../src/testing/localDaemon.js'
import type { IsolatedDaemon } from './daemon.js'
import type { FakeBackend } from './fakeBackend.js'

type Frame = { type: string; payload?: Record<string, unknown> }

export async function linkByCode(options: { backend: FakeBackend; machineId: string; daemon: IsolatedDaemon; identity: C.Identity; token: string; label: string }, ms = 20_000): Promise<void> {
  const { backend, machineId, daemon, identity, token, label } = options
  const ws = new WebSocket(`${backend.wsUrl}/api/web-ws?autonomousEnv=prod`, [token])
  const [pairId, code, ci] = [C.newPairId(), C.newPairCode(), C.pairContext(machineId, 'web')]
  const send = (type: string, payload: Record<string, unknown>): void => ws.send(JSON.stringify({ type, payload }))
  let isk: Uint8Array | null = null
  let th: Uint8Array | null = null
  let timer: NodeJS.Timeout | undefined
  let asked = false
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('the phone could not link by its code in time')), ms)
      ws.on('error', reject)
      ws.on('open', () => send('machine_select', { machineId }))
      ws.on('message', (raw) => {
        const { type, payload = {} } = JSON.parse(raw.toString()) as Frame
        if (type === 'connected' && !asked) {
          asked = true
          send('e2e_pair_intent', { requestId: 'link', pairId: C.b64e(pairId), label, role: 'web' })
        }
        else if (type === 'e2e_pair_intent_result') {
          if (!payload.accepted) return reject(new Error(`no pairing: ${String(payload.error)}`))
          localDaemonFetch(daemon.dataDir, daemon.configuredPort)(`http://127.0.0.1:${daemon.port}/api/pair`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }),
          }).then(async (res) => { if (!res.ok) reject(new Error(`the computer took no code: ${await res.text()}`)) }, reject)
        } else if (type === 'e2e_pake' && payload.round === 1) {
          const { y, Y } = C.cpaceStart(C.cpaceGenerator(code, pairId, ci))
          const Ya = C.b64d(String(payload.ya))
          isk = C.cpaceISK(pairId, C.cpaceShared(Ya, y), Ya, Y)
          th = C.transcriptHash(pairId, ci, Ya, Y)
          send('e2e_pake', { pairId: C.b64e(pairId), round: 2, yb: C.b64e(Y), mac: C.b64e(C.macTag(C.kcKeys(isk, ci).web, th)) })
        } else if (type === 'e2e_pake' && payload.round === 3) {
          const own = JSON.stringify({ id: C.b64e(identity.pub), sig: C.b64e(C.pairBindSig(identity.priv, th!)) })
          send('e2e_pake', { pairId: C.b64e(pairId), round: 4, enc: C.b64e(C.aeadSeal(C.pairKey(isk!, ci), 4, C.utf8('e2e-id'), C.utf8(own))) })
        } else if (type === 'e2e_pake' && payload.round === 5) {
          if (payload.ok) resolve()
          else reject(new Error(`the pairing failed: ${String(payload.error)}`))
        }
      })
    })
  } finally {
    clearTimeout(timer)
    ws.close()
  }
}
