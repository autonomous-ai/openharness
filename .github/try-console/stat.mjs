// Watches the newest session.jsonl under a folder: its size and last write time, by path (fs.stat) and by a handle of
// its own (fs.fstat), each time one changes, until a stop file appears.
import { closeSync, existsSync, fstatSync, openSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
const [root, stop] = process.argv.slice(2)
const newest = () => {
  let best = null
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name === 'session.jsonl') { const m = statSync(p).birthtimeMs; if (!best || m > best.m) best = { p, m } } } }
  try { walk(root) } catch {}
  return best?.p ?? null
}
let file = null, fd = null, last = ''
const t = setInterval(() => {
  if (existsSync(stop)) { clearInterval(t); if (fd !== null) closeSync(fd); return }
  const now = newest()
  if (now !== file) { if (fd !== null) closeSync(fd); file = now; fd = file ? openSync(file, 'r') : null; console.log(`${Date.now()} file ${file}`) }
  if (!file) return
  const s = statSync(file), f = fstatSync(fd)
  const line = `path size ${s.size} mtime ${s.mtimeMs} | handle size ${f.size} mtime ${f.mtimeMs}`
  if (line !== last) { console.log(`${Date.now()} ${line}`); last = line }
}, 50)
