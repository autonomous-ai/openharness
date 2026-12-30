import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import { Book } from './book.js'
import { addressOf, chosenOf, isKey, openOwnState, OWN_FILE, ownIn, readOwn, readOwnState, setOwn, STATE_FILE, takeOwn } from './ownModel.js'

/** Made up, of the forms keys have. */
const KEY = 'sk-made-up-0123456789abcdef', OTHER_KEY = 'sk-made-up-fedcba9876543210'
let folder: string

beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'own-model-')) })

describe('the own model of a mind', () => {
  it('is kept in a file of its owner alone, and read back as it was set', () => {
    setOwn(folder, 'mac', 'talk', { url: 'https://models.example/v1/', model: 'their-talk', key: KEY })
    expect(readOwn(folder)).toEqual({ talk: { n: 1, by: 'mac', url: 'https://models.example/v1', model: 'their-talk', key: KEY } })
    if (process.platform !== 'win32') expect(statSync(join(folder, OWN_FILE)).mode & 0o777).toBe(0o600)
    expect(chosenOf(readOwn(folder), 'talk')).toEqual({ url: 'https://models.example/v1', model: 'their-talk', key: KEY })
    expect(chosenOf(readOwn(folder), 'think')).toBeUndefined()
  })

  it('asks for the key again at a new address: the old one never goes there', () => {
    setOwn(folder, 'mac', 'think', { url: 'https://one.example', model: 'm', key: KEY })
    setOwn(folder, 'mac', 'think', { url: 'https://one.example', model: 'other' })
    expect(chosenOf(readOwn(folder), 'think')).toEqual({ url: 'https://one.example', model: 'other', key: KEY })
    setOwn(folder, 'mac', 'think', { url: 'https://two.example', model: 'other' })
    expect(chosenOf(readOwn(folder), 'think')).toEqual({ url: 'https://two.example', model: 'other' })
    expect(readFileSync(join(folder, OWN_FILE), 'utf8')).not.toContain(KEY)
  })

  it('back to ours is kept as such, so it is taken back everywhere', () => {
    setOwn(folder, 'mac', 'ideas', { url: 'https://one.example', model: 'm', key: KEY })
    setOwn(folder, 'mac', 'ideas', null)
    expect(readOwn(folder)).toEqual({ ideas: { n: 2, by: 'mac', gone: true } })
    expect(chosenOf(readOwn(folder), 'ideas')).toBeUndefined()
  })

  it('takes from another computer only what is newer, a mind at a time, and the higher computer between equal counts', () => {
    setOwn(folder, 'mac', 'talk', { url: 'https://one.example', model: 'm', key: KEY })
    expect(takeOwn(folder, { talk: { n: 1, by: 'aaa', url: 'https://old.example', model: 'm' } })).toEqual([])
    expect(takeOwn(folder, { talk: { n: 1, by: 'pc', url: 'https://two.example', model: 'm', key: OTHER_KEY }, think: { n: 1, by: 'aaa', gone: true } })).toEqual(['talk', 'think'])
    expect(readOwn(folder)).toEqual({ talk: { n: 1, by: 'pc', url: 'https://two.example', model: 'm', key: OTHER_KEY }, think: { n: 1, by: 'aaa', gone: true } })
    expect(takeOwn(folder, readOwn(folder))).toEqual([])
  })

  it('takes nothing that is not right, and an empty word changes nothing', () => {
    setOwn(folder, 'mac', 'talk', { url: 'https://one.example', model: 'm', key: KEY })
    const was = readFileSync(join(folder, OWN_FILE), 'utf8')
    for (const wrong of [undefined, null, [], {}, { talk: null }, { talk: { n: 9, by: 'pc', url: 'http://elsewhere.example', model: 'm' } },
      { talk: { n: 9, by: 'pc', url: 'https://x.example', model: 'm', key: 'with "quote"' } }, { talk: { n: 0, by: 'pc', gone: true } }, { talk: { n: 9, by: '../x', gone: true } }]) {
      expect(takeOwn(folder, ownIn(wrong))).toEqual([])
    }
    expect(readFileSync(join(folder, OWN_FILE), 'utf8')).toBe(was)
  })

  it('stays when the person says forget: it is a setting, and none of their words', () => {
    setOwn(folder, 'mac', 'talk', { url: 'https://one.example', model: 'm', key: KEY })
    new Book(folder).forget()
    expect(chosenOf(readOwn(folder), 'talk')?.key).toBe(KEY)
  })

  // Decided by the person: no keychain on any system, its dialogs are a nuisance. The file is all there is.
  it('starts no program: no keychain, no credential store', () => {
    for (const file of ['ownModel.ts', '../model.ts']) {
      const code = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8')
      expect(code).not.toMatch(/child_process|\bsecurity\b.*-password|secret-tool|CredRead|CredWrite|keytar|keyring/)
    }
  })

  it('is none where the file cannot be read', () => {
    writeFileSync(join(folder, OWN_FILE), 'not json', { mode: 0o600 })
    expect(readOwn(folder)).toEqual({})
  })
})

// What Harness Device shows beside each mind: "Model not responding", "API key rejected". Of this computer alone, as its Chief found it.
describe('how a mind\'s own model does here', () => {
  it('is nothing as Chief starts, as nothing was asked yet, and then as its last call went, mind by mind', () => {
    writeFileSync(join(folder, STATE_FILE), JSON.stringify({ talk: 'key' }))
    const state = openOwnState(folder)
    expect(readOwnState(folder)).toEqual({})
    state.heard('talk', 'down')
    state.heard('think', 'key')
    expect(readOwnState(folder)).toEqual({ talk: 'down', think: 'key' })
    state.heard('talk', 'took')
    expect(readOwnState(folder)).toEqual({ think: 'key' })
  })
  it('is written only where it changed: one a call would be a write a call', () => {
    const state = openOwnState(folder)
    state.heard('ideas', 'down')
    rmSync(join(folder, STATE_FILE))
    state.heard('ideas', 'down')
    expect(readOwnState(folder)).toEqual({})
  })
  it('is none of what cannot be read', () => {
    writeFileSync(join(folder, STATE_FILE), JSON.stringify({ talk: 'gone', think: 'down', other: 'key' }))
    expect(readOwnState(folder)).toEqual({ think: 'down' })
    writeFileSync(join(folder, STATE_FILE), '{')
    expect(readOwnState(folder)).toEqual({})
  })
})

describe('what may be set', () => {
  it('is an address in https, or plain http only to this computer itself', () => {
    expect(['https://a.example', 'https://a.example/root/', 'http://127.0.0.1:8080', 'http://localhost:1', 'http://[::1]:2'].map(addressOf))
      .toEqual(['https://a.example', 'https://a.example/root', 'http://127.0.0.1:8080', 'http://localhost:1', 'http://[::1]:2'])
    for (const wrong of ['http://a.example', 'http://10.0.0.2', 'https://me:pw@a.example', 'https://a.example/?k=1', 'ftp://a.example', 'a.example', 'file:///etc', 7]) expect(addressOf(wrong)).toBeUndefined()
  })

  it('is a key that cannot end a header or a line early', () => {
    expect(isKey(KEY)).toBe(true)
    for (const wrong of ['short', `${KEY} x`, `${KEY}\n`, `${KEY}\r`, `a"${KEY}`, `a'${KEY}`, `a\\${KEY}`, `a\`${KEY}`, `é${KEY}`, 'k'.repeat(513), 12345678]) expect(isKey(wrong)).toBe(false)
  })
})
