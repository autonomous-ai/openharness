// Claude-like pane: on each key it replays the redraw bytes recorded from Claude Code, so a run
// does not depend on Claude Code's version. Launched ONLY in a newly created fixture pane.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, dirname } from 'node:path'

const root = process.env.HARNESS_CONNECTED_ROOT
const index = Number(process.argv[2])
const sessionLines = Number(process.argv[4])
assert(root?.startsWith('/private/tmp/harness-connected-') && dirname(root) === '/private/tmp')
assert(process.env.HOME === join(root, 'home') && process.stdin.isTTY && process.stdout.isTTY)
assert(Number.isInteger(index) && index >= 0 && index < 48)
assert(Number.isInteger(sessionLines) && sessionLines >= 0 && sessionLines <= 100000)
const fixture = JSON.parse(readFileSync(process.argv[3], 'utf8'))
assert(fixture.schema === 1 && Array.isArray(fixture.keys) && fixture.keys.length > 0 && fixture.keys.length <= 1000)
// One buffer per key: a key's chunks go out in one write, as the recorded redraw arrived.
const redraws = fixture.keys.map(key => Buffer.concat(key.chunks.map(chunk => Buffer.from(chunk, 'base64'))))
let keys = 0, bytes = 0
function write(value) { bytes += Buffer.byteLength(value); process.stdout.write(value) }
function state() { return { pid: process.pid, index, keys, bytes } }

// A seeded transcript (the same for the same index), so runs compare.
const words = ['the', 'session', 'reads', 'a', 'file', 'and', 'writes', 'tests', 'for', 'each', 'change', 'then', 'runs', 'them']
let seed = 0x9e3779b9 ^ index
function word() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return words[seed % words.length]
}
process.stdin.setRawMode(true)
process.stdin.resume()
// Key 0 is the box shown at start; the n-th key typed replays recorded key n (mod K). The rig types
// letters and spaces, and two of them can arrive in one read: one redraw per key.
process.stdin.on('data', data => {
  for (const byte of data) {
    if (byte === 0x20 || (byte >= 0x61 && byte <= 0x7a)) write(redraws[++keys % redraws.length])
  }
})
for (let start = 0; start < sessionLines; start += 1000) {
  write(Array.from({ length: Math.min(1000, sessionLines - start) }, (_, row) =>
    `${start + row}  ${Array.from({ length: 8 }, word).join(' ')}\r\n`).join(''))
}
write(redraws[0])
write(`RESOURCE ${index} READY\r\n`)
createServer(socket => {
  let input = ''
  socket.on('data', chunk => {
    input += chunk
    assert(input.length < 4096, 'Oversized fixture command')
    const end = input.indexOf('\n')
    if (end < 0) return
    try {
      const command = JSON.parse(input.slice(0, end))
      assert(command.mode === undefined, 'The replay pane has no modes')
      socket.end(JSON.stringify({ success: true, ...state() }) + '\n')
    } catch (error) { socket.end(JSON.stringify({ success: false, error: String(error) }) + '\n') }
  })
}).listen(join(root, `worker-${index}.sock`))
