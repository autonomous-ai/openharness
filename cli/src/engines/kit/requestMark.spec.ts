import { createHmac } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hookCredentialPath, loadOrCreateHookCredential } from '../../lib/hookAuth.js'

/** The mark's module as a process started over [dataDir] loads it. */
const processOver = async (dataDir: string) => {
  vi.stubEnv('ADAPTER_DATA_DIR', dataDir)
  vi.resetModules()
  return import('./requestMark.js')
}

describe('a request\'s mark', () => {
  const folders: string[] = []
  const folder = () => { const made = mkdtempSync(join(tmpdir(), 'request-mark-')); folders.push(made); return made }
  let logged: string[]
  beforeEach(() => {
    logged = []
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line: unknown[]) => { logged.push(line.join(' ')) })
  })
  afterEach(() => {
    vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules()
    for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true })
  })

  it('is the same in every process of this computer, and another on another', async () => {
    const [here, there] = [folder(), folder()]
    for (const dataDir of [here, there]) loadOrCreateHookCredential(dataDir)
    const first = (await processOver(here)).requestMark('npm test')
    expect(first).toMatch(/^[0-9a-f]{8}$/)
    expect((await processOver(here)).requestMark('npm test')).toBe(first)
    expect((await processOver(here)).requestMark('npm tess')).not.toBe(first)
    expect((await processOver(there)).requestMark('npm test')).not.toBe(first)
    expect(logged).toEqual([])
  })

  it('has a key of its own, read as the first mark is made and never again', async () => {
    const dataDir = folder()
    const marks = await processOver(dataDir)
    const credential = loadOrCreateHookCredential(dataDir)
    const mark = marks.requestMark('npm test')
    expect(mark).toBe((await processOver(dataDir)).requestMark('npm test'))
    expect(mark).not.toBe(createHmac('sha256', credential).update('npm test').digest('hex').slice(0, 8))
    rmSync(hookCredentialPath(dataDir))
    expect(marks.requestMark('npm test')).toBe(mark)
    expect(logged).toEqual([])
  })

  it.each([null, 'not a secret'])('is this process\'s alone when the computer\'s secret can\'t be read (%s): said once in fixed words, and none is made', async (written) => {
    const dataDir = folder()
    if (written !== null) writeFileSync(hookCredentialPath(dataDir), written, { mode: 0o600 })
    const marks = await processOver(dataDir)
    const mark = marks.requestMark('npm test')
    expect(marks.requestMark('npm test')).toBe(mark)
    expect(logged).toEqual([expect.stringMatching(/^\[question\] /)])
    for (const kept of ['npm test', 'not a secret', dataDir]) expect(logged[0]).not.toContain(kept)
    expect(existsSync(hookCredentialPath(dataDir)) ? readFileSync(hookCredentialPath(dataDir), 'utf8') : null).toBe(written)
    expect((await processOver(dataDir)).requestMark('npm test')).not.toBe(mark)
  })

  it('for a frame, is this process\'s alone', async () => {
    const dataDir = folder()
    loadOrCreateHookCredential(dataDir)
    const marks = await processOver(dataDir)
    const mark = marks.processMark('npm test')
    expect(mark).toMatch(/^[0-9a-f]{8}$/)
    expect(marks.processMark('npm test')).toBe(mark)
    expect(mark).not.toBe(marks.requestMark('npm test'))
    expect((await processOver(dataDir)).processMark('npm test')).not.toBe(mark)
  })
})
