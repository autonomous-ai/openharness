/**
 * `maskCut`: a text someone else cut may end in part of a key no shape matches any more, so the run at its cut is
 * dropped before the rest is masked. Every secret here is fake, joined at run time.
 */
import { describe, expect, it } from 'vitest'
import { maskSecrets } from './secretMask.js'
import { cutMasked, maskCut } from './secretMaskCut.js'

// Fake secrets are joined at run time, so no line of source holds a whole token for a secret scanner to flag.
const fake = (...parts: string[]) => parts.join('')
const KEY = fake('sk-', 'F4keKey0'.repeat(4))
const BEARER = 'Authorization: Bearer F4keT0kenF4keT0ken'
const END = fake('-----END ', 'PRIVATE KEY-----')

describe('maskCut', () => {
  it('drops the part of a key at a tail cut', () => {
    expect(maskCut(`use ${KEY.slice(0, 7)}`, { tail: true })).toEqual({ text: 'use', count: 0 })
  })

  it("keeps the cutter's ellipsis", () => {
    expect(maskCut(`use ${KEY.slice(0, 7)}…`, { tail: true }).text).toBe('use…')
  })

  it('masks a run a shape still matches whole, never drops it', () => {
    expect(maskCut(`use ${KEY}`, { tail: true })).toEqual({ text: 'use [secret]', count: 1 })
    // `sk-` and 22 characters still match.
    expect(maskCut('key=' + KEY.slice(0, 25), { tail: true }).text).toBe('key=[secret]')
  })

  it('drops the part of a key at a head cut', () => {
    expect(maskCut(`${KEY.slice(-7)} and more`, { head: true }).text).toBe('and more')
  })

  it('masks the rest', () => {
    expect(maskCut(`${BEARER} then ${KEY.slice(0, 7)}`, { tail: true }).text).toBe('Authorization: Bearer [secret] then')
  })

  it('a text ending in white space drops nothing', () => {
    expect(maskCut('done. ', { tail: true }).text).toBe('done. ')
  })

  it('one run cut mid-key leaves nothing', () => {
    expect(maskCut(KEY.slice(0, 7), { tail: true }).text).toBe('')
    expect(maskCut(`${KEY.slice(0, 7)}…`, { tail: true }).text).toBe('…')
  })

  it('keeps a whole masked key followed by punctuation at a tail cut', () => {
    expect(maskCut(`use ${KEY}.`, { tail: true }).text).toBe('use [secret].')
    expect(maskCut(`key="${KEY}"`, { tail: true }).text).toBe('key="[secret]"')
    expect(maskCut(`run \`${KEY}\`),`, { tail: true }).text).toBe('run `[secret]`),')
  })

  it('keeps a whole masked key after punctuation at a head cut', () => {
    expect(maskCut(`"${KEY}", more`, { head: true }).text).toBe('"[secret]", more')
  })

  it('a head cut inside a private key drops it through its END line', () => {
    expect(maskCut(`AbC123+/xyz\nQwE456==\n${END}\nthen done`, { head: true })).toEqual({ text: 'then done', count: 0 })
  })

  it('a head cut before a whole private key masks it', () => {
    const pem = fake('-----BEGIN ', 'PRIVATE KEY-----\nAbC123\n', END)
    expect(maskCut(`cut words ${pem} end`, { head: true }).text).toBe('words [secret] end')
  })

  it('no flag is maskSecrets', () => {
    expect(maskCut(`a ${KEY}`, {})).toEqual(maskSecrets(`a ${KEY}`))
  })
})

describe('cutMasked', () => {
  it('keeps a text within its bound whole', () => {
    expect(cutMasked('use [secret] now', 16, '…')).toBe('use [secret] now')
  })

  it('cuts by code point, the ellipsis within the bound', () => {
    expect(cutMasked('🙂'.repeat(10), 5, '…')).toBe(`${'🙂'.repeat(4)}…`)
    expect(cutMasked('🙂'.repeat(10), 5)).toBe('🙂'.repeat(5))
  })

  it('never ends in part of a mask', () => {
    expect(cutMasked('use [secret] now', 8, '…')).toBe('use…')
    expect(cutMasked('use [secret] now', 8)).toBe('use')
    expect(cutMasked('use [secret] now', 12)).toBe('use [secret]')
    expect(cutMasked('use [secret] now', 13, '…')).toBe('use [secret]…')
  })

  it('cuts a bracket that is no mask where it falls', () => {
    expect(cutMasked('a [b] c d e', 4)).toBe('a [b')
  })
})
