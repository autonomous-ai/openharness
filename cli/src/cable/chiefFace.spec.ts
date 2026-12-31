import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chiefFace } from './chiefFace.js'

describe('whether a round dial shows Chief', () => {
  let root: string
  let account: string | null
  /** Harness starts. */
  const start = () => chiefFace(join(root, 'chief-face.json'), () => account)
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'chief-face-')); account = 'a1' })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  it('not before he came up', () => {
    const face = start()
    expect([face.isSignedIn(), face.isShown()]).toEqual([true, false])
    face.came()
    expect(face.isShown()).toBe(true)
  })

  it('not with nobody signed in, whoever was before', () => {
    const face = start()
    face.came()
    account = null
    expect([face.isSignedIn(), face.isShown()]).toEqual([false, false])
    face.came(); face.refused()
    account = 'a1'
    expect(face.isShown()).toBe(true)
  })

  it('not for another account until he came up there', () => {
    const face = start()
    face.came()
    account = 'a2'
    expect(face.isShown()).toBe(false)
    face.came()
    account = 'a1'
    expect([face.isShown(), start().isShown()]).toEqual([true, true])
  })

  it('from the first moment of the next start on, though nothing is reached there', () => {
    start().came()
    expect(start().isShown()).toBe(true)
  })

  it('a refusal in the middle of a run leaves him until the next start, and he is back as he comes up again', () => {
    const face = start()
    face.came(); face.refused()
    expect(face.isShown()).toBe(true)
    const next = start()
    expect(next.isShown()).toBe(false)
    next.came()
    expect([next.isShown(), start().isShown()]).toEqual([true, true])
  })

  it('a refusal as Harness starts, before he came up in that run, takes him away', () => {
    start().came()
    const face = start()
    expect(face.isShown()).toBe(true)
    face.refused()
    expect(face.isShown()).toBe(false)
  })

  it('keeps what tells accounts apart and nothing else, and the last eight of them', () => {
    const face = start()
    for (let i = 0; i < 10; i++) { account = `a${i}`; face.came() }
    face.refused()
    const { accounts } = JSON.parse(readFileSync(join(root, 'chief-face.json'), 'utf8')) as { accounts: unknown[] }
    expect(accounts).toEqual([...[2, 3, 4, 5, 6, 7, 8].map((i) => ({ account: `a${i}` })), { account: 'a9', refused: true }])
  })
})
