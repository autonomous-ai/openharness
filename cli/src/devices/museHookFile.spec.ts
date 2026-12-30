/** The hook file Muse runs on Windows: the line in its settings, what the file runs, and a real run through cmd.exe. */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { isMuseHookLine, MUSE_HOOK_FILE, museHookLine, museHookRun } from './museHookFile.js'

const AT = 'C:\\Users\\An\\.harness\\cli\\data\\'

it('names the file with no quote and no argument, each sign cmd.exe reads as its own behind a caret', () => {
  expect(museHookLine(`${AT}${MUSE_HOOK_FILE}`)).toBe(`${AT}${MUSE_HOOK_FILE}`)
  expect(museHookLine(`C:\\Users\\An Binh (1) & ^co\\${MUSE_HOOK_FILE}`)).toBe(`C:\\Users\\An^ Binh^ ^(1^)^ ^&^ ^^co\\${MUSE_HOOK_FILE}`)
  expect(museHookLine(`C:\\Users\\Nguyễn Ánh\\${MUSE_HOOK_FILE}`)).toBe(`C:\\Users\\Nguyễn^ Ánh\\${MUSE_HOOK_FILE}`)
  for (const sign of ['%', '!', ',', ';', '=']) expect(() => museHookLine(`C:\\a${sign}b\\${MUSE_HOOK_FILE}`)).toThrow('Hook preparation is waiting')
  // A blank of another kind: a line that is not known again would be added at each look.
  for (const blank of ['\u3000', '\u00a0', '\t']) expect(() => museHookLine(`C:\\山田${blank}太郎\\${MUSE_HOOK_FILE}`)).toThrow('Hook preparation is waiting')
})

it('knows its own line, however the path is written, and no other', () => {
  for (const line of [`${AT}${MUSE_HOOK_FILE}`, `C:\\An^ Binh\\${MUSE_HOOK_FILE}`]) expect(isMuseHookLine(line)).toBe(true)
  for (const line of [undefined, 7, MUSE_HOOK_FILE, `C:\\a\\my-${MUSE_HOOK_FILE}`, `C:\\a\\${MUSE_HOOK_FILE} x`, `echo C:\\a\\${MUSE_HOOK_FILE}`, `C:\\a\\x.cmd`]) expect(isMuseHookLine(line)).toBe(false)
})

it('runs the arguments whole, those cmd.exe would misread told from where the file is', () => {
  const file = `C:\\Users\\Nguyễn Ánh\\.harness\\data\\${MUSE_HOOK_FILE}`
  expect(museHookRun(['C:\\Program Files\\node.exe', 'C:\\Users\\Nguyễn Ánh\\.harness\\100%\\notify.mjs', '--port', '18473', '--data-dir', 'C:\\Users\\Nguyễn Ánh\\.harness\\data\\'], file))
    .toBe('@"C:\\Program Files\\node.exe" "%~dp0..\\100%%\\notify.mjs" --port 18473 --data-dir "%~dp0."\r\n')
  // On another drive nothing leads there in plain letters, and a batch file is read in a code page nobody knows.
  expect(() => museHookRun(['D:\\Ánh\\node.exe'], file)).toThrow('Hook preparation is waiting')
})

it.runIf(process.platform === 'win32')('runs as Muse runs it: cmd.exe /C, every quote in the line escaped', async () => {
  const root = mkdtempSync(join(tmpdir(), 'muse hook & (1) ệ '))
  try {
    const script = join(root, 'notify.mjs'), file = join(root, 'data', MUSE_HOOK_FILE), out = join(root, 'out.json')
    writeFileSync(script, `import { readFileSync, writeFileSync } from 'node:fs'
writeFileSync(process.argv[2], JSON.stringify([process.argv.slice(3), readFileSync(0, 'utf8')]))`)
    mkdirSync(join(root, 'data'))
    writeFileSync(file, museHookRun([process.execPath, script, out, '--data-dir', root], file))
    const child = spawn('cmd.exe', ['/C', museHookLine(file)], { stdio: ['pipe', 'inherit', 'inherit'] })
    child.stdin.end('{"prompt":"tiếng Việt"}')
    expect(await new Promise((done) => { child.on('close', done) })).toBe(0)
    const [[flag, dir], input] = JSON.parse(readFileSync(out, 'utf8')) as [string[], string]
    expect([flag, join(dir), input]).toEqual(['--data-dir', root, '{"prompt":"tiếng Việt"}'])
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10 })
  }
})
