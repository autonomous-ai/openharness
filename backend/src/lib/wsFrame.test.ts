import { describe, expect, it } from 'vitest'
import { metrics } from './metrics.js'
import { parseFrame } from './wsFrame.js'
import { droppedFrames } from './wsFrame.test-support.js'

describe('a socket text frame', () => {
  it('is its object when it parses to a plain object, and is not counted', async () => {
    const before = await droppedFrames('web')
    expect(parseFrame(Buffer.from('{"type":"ping","payload":{"n":1}}'), 'web')).toEqual({ type: 'ping', payload: { n: 1 } })
    expect(await droppedFrames('web')).toBe(before)
  })

  it.each(['null', '1', '"x"', '[]', 'true', 'garbage', ''])('is dropped when it is %j, and counted for its own socket alone', async text => {
    const device = await droppedFrames('device'), web = await droppedFrames('web')
    expect(parseFrame(Buffer.from(text), 'device')).toBeNull()
    expect(await droppedFrames('device')).toBe(device + 1)
    expect(await droppedFrames('web')).toBe(web)
  })

  it('is counted by its socket kind only, never by what it carried', async () => {
    parseFrame(Buffer.from('["secret-value"]'), 'observer')
    const lines = (await metrics.registry.metrics()).split('\n').filter(line => line.startsWith('ws_frames_dropped_total'))
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) expect(line).toMatch(/^ws_frames_dropped_total\{socket="[a-z-]+"\} \d+$/)
    expect(lines.join('\n')).not.toContain('secret-value')
  })
})
