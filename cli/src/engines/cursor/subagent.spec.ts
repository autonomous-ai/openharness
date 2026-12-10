import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inChild } from '../../testing/inChild.js'
import { loadCursorReplayTaskLinks } from './subagent.js'
import { builtinSqlite, overrideBuiltinSqlite } from '../../lib/sqliteBuiltin.js'

const parent = 'aaaaaaaa-1111-4222-8333-444444444444'
const child = 'bbbbbbbb-1111-4222-8333-444444444444'
let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cursor-subagent-'))
  // A child transcript counts only under Cursor's data root.
  vi.stubEnv('CURSOR_DATA_DIR', root)
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

function chat(id: string): void {
  const dir = join(root, 'chats', 'workspace', id)
  mkdirSync(dir, { recursive: true })
  const meta = Buffer.from(JSON.stringify({ agentId: id,
    subagentInfo: { parentAgentId: parent, toolCallId: 'task-1' },
  })).toString('hex')
  const db = new (builtinSqlite()!)(join(dir, 'store.db'), { readOnly: false })
  try {
    db.exec(`CREATE TABLE meta(key TEXT, value TEXT); INSERT INTO meta VALUES('0','${meta}');`)
  } finally { db.close() }
}

describe('Cursor subagent Task output', () => {
  it.skipIf(!builtinSqlite())('is the child\'s final answer, not the narration before its tool calls', async () => {
    chat(parent)
    chat(child)
    const dir = join(root, 'projects', 'project', 'agent-transcripts', child)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${child}.jsonl`), [
      { role: 'user', message: { content: [{ type: 'text', text: 'Find the bug' }] } },
      { role: 'assistant', message: { content: [
        { type: 'text', text: 'Let me search the logs.' },
        { type: 'tool_use', name: 'Grep', input: { pattern: 'error' } },
      ] } },
      { role: 'assistant', message: { content: [{ type: 'text', text: 'Found it: a null check.' }] } },
      { type: 'turn_ended', status: 'success' },
    ].map((line) => JSON.stringify(line)).join('\n'))

    const links = await loadCursorReplayTaskLinks(root, parent)
    expect(links).toMatchObject([{ agentId: child, toolUseId: 'task-1', output: 'Found it: a null check.' }])
  })

  it.skipIf(!builtinSqlite())('reads Cursor\'s store through builtinSqlite, the one way the CLI loads node:sqlite', async () => {
    chat(parent)
    chat(child)
    const dir = join(root, 'projects', 'project', 'agent-transcripts', child)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${child}.jsonl`), [
      { role: 'user', message: { content: [{ type: 'text', text: 'Find the bug' }] } },
      { role: 'assistant', message: { content: [{ type: 'text', text: 'Found it: a null check.' }] } },
      { type: 'turn_ended', status: 'success' },
    ].map((line) => JSON.stringify(line)).join('\n'))
    const opened: string[] = []
    overrideBuiltinSqlite(class extends builtinSqlite()! {
      constructor(path: string | URL, options: { readOnly: boolean }) {
        super(path, options)
        opened.push(String(path))
      }
    })
    try {
      const links = await loadCursorReplayTaskLinks(root, parent)
      expect(links).toMatchObject([{ agentId: child, toolUseId: 'task-1' }])
      expect(opened.some((p) => p.endsWith(join(child, 'store.db')))).toBe(true)
    } finally {
      overrideBuiltinSqlite(undefined)
    }
  })

  // What this reader opens is checked, whatever discovery found.
  it.skipIf(process.platform === 'win32' || !builtinSqlite())('is none for a child transcript that is not a regular file', () => {
    chat(parent)
    chat(child)
    const dir = join(root, 'projects', 'project', 'agent-transcripts', child)
    mkdirSync(dir, { recursive: true })
    const transcript = join(dir, `${child}.jsonl`)
    writeFileSync(transcript, JSON.stringify({ type: 'turn_ended', status: 'success' }) + '\n')
    const run = inChild(`const fs = (await import('node:fs')).default, { syncBuiltinESMExports } = await import('node:module')
      const { notAFile } = await src('testing/notAFile.ts')
      const { loadCursorReplayTaskLinks } = await src('engines/cursor/subagent.ts')
      let changed = false
      for (const name of ['open', 'readFile']) {
        const real = fs.promises[name]
        fs.promises[name] = (path, ...rest) => {
          if (path === args[2] && !changed) { changed = true; notAFile(path) }
          return real(path, ...rest)
        }
      }
      syncBuiltinESMExports()
      say({ read: await within(() => loadCursorReplayTaskLinks(args[0], args[1])), changed })`, [root, parent, transcript], 8_000)
    expect(run).toMatchObject({ ended: true, said: { read: { value: [] }, changed: true } })
  })
})
