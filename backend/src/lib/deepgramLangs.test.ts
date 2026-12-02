import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VOICE_LANGS, normalizeLang, transcribe } from './deepgram.js'
import { VOICE_WAV_LANGS, transcribeWavWithDeepgram } from './deepgramWav.js'

vi.mock('../config/env.js', () => ({ env: { DEEPGRAM_API_KEY: 'dg-key' } }))

// German on both voice paths, and the two copies of the language list kept as twins: one getting a code the
// other lacks would transcribe that language as English on one path only.
const urls: string[] = []

beforeEach(() => {
  urls.length = 0
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    urls.push(String(url))
    return new Response(JSON.stringify({ results: { channels: [{ alternatives: [{ transcript: 'hallo' }] }] } }), { status: 200 })
  }))
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const query = (url: string) => Object.fromEntries(new URL(url).searchParams)

describe('the voice languages', () => {
  it('normalizeLang keeps de', () => {
    expect(normalizeLang('de')).toBe('de')
  })

  it('the device PCM path sends German to nova-3', async () => {
    await transcribe(Buffer.from('pcm'), 16000, 'de')
    expect(query(urls[0])).toMatchObject({ model: 'nova-3', language: 'de' })
  })

  it('the WAV path sends German to nova-3', async () => {
    await transcribeWavWithDeepgram(Buffer.from('wav'), 'audio/wav', 'de')
    expect(query(urls[0])).toMatchObject({ model: 'nova-3', language: 'de' })
  })

  it('the twins hold the same seven codes in the same order, German last', () => {
    expect([...VOICE_LANGS]).toEqual(['en', 'vi', 'es', 'fr', 'ja', 'it', 'de'])
    expect([...VOICE_WAV_LANGS]).toEqual([...VOICE_LANGS])
  })
})
