import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { alive } from '../testing/spawnedRuns.js'
import { tiedScene } from '../testing/tiedStandIn.js'

const MODULE = JSON.stringify(new URL('./codexRateLimits.ts', import.meta.url).href)
const q = JSON.stringify

describe.skipIf(process.platform === 'win32')('the rate-limit read\'s Codex', () => {
  it('gets no signal and the end of its input when the process that started it is killed, and goes by itself', async () => {
    const scene = tiedScene()
    const fake = join(scene.dir, 'codex')
    writeFileSync(fake, [
      '#!/bin/sh',
      ...['TERM', 'INT', 'HUP'].map((signal) => `trap "echo ${signal} >> '${scene.dir}/signals'" ${signal}`),
      `echo $$ >> '${scene.log}'`,
      'cat >/dev/null',
      `echo eof > '${scene.dir}/eof'`,
      '',
    ].join('\n'), { mode: 0o755 })
    const noted = (name: string): string | null => {
      try { return readFileSync(join(scene.dir, name), 'utf8') } catch { return null }
    }
    // The fake ends with its input, so with this process, which ends by itself after 60 s whatever becomes of the case.
    const [pid] = await scene.killsItsProcess(`import { readCodexRateLimits } from ${MODULE}
void readCodexRateLimits({ codexPath: ${q(fake)} })
setTimeout(() => process.exit(1), 60_000)`)
    await vi.waitFor(() => expect(alive(pid!)).toBe(false), { timeout: 10_000, interval: 20 })
    expect(noted('signals')).toBeNull()
    expect(noted('eof')).toBe('eof\n')
  }, 90_000)
})
