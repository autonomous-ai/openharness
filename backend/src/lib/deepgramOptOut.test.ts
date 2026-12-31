import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { transcribe } from './deepgram.js'
import { transcribeWavWithDeepgram } from './deepgramWav.js'
import { deepgramLiveUrl } from './deepgramListen.js'

vi.mock('../config/env.js', () => ({ env: { DEEPGRAM_API_KEY: 'dg-key' } }))

// Customer audio must never train Deepgram's models: every request opts out of its Model Improvement Program.
const urls: string[] = []

beforeEach(() => {
  urls.length = 0
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    urls.push(String(url))
    return new Response(JSON.stringify({ results: { channels: [{ alternatives: [{ transcript: 'hi' }] }] } }), { status: 200 })
  }))
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const query = (url: string) => Object.fromEntries(new URL(url).searchParams)

describe('every Deepgram request', () => {
  it('opts the dial\'s WAV out of model improvement and keeps its params', async () => {
    await transcribeWavWithDeepgram(Buffer.from('wav'), 'audio/wav', 'vi')
    expect(urls).toHaveLength(1)
    expect(urls[0]).toMatch(/^https:\/\/api\.deepgram\.com\/v1\/listen\?/)
    expect(query(urls[0])).toEqual({
      model: 'nova-2', language: 'vi', punctuate: 'true', smart_format: 'false', mip_opt_out: 'true',
    })
  })

  it('opts the device\'s PCM out of model improvement and keeps its params', async () => {
    await transcribe(Buffer.from('pcm'), 8000, 'fr')
    expect(urls).toHaveLength(1)
    expect(urls[0]).toMatch(/^https:\/\/api\.deepgram\.com\/v1\/listen\?/)
    expect(query(urls[0])).toEqual({
      model: 'nova-3', language: 'fr', punctuate: 'true', smart_format: 'false',
      encoding: 'linear16', sample_rate: '8000', channels: '1', mip_opt_out: 'true',
    })
  })

  // #5666: the live stream is nova-3 in every language, vi included, where the pre-recorded WAV above stays nova-2.
  it('opts the live stream out of model improvement, with nova-3 in vi and no key in its URL', () => {
    const url = deepgramLiveUrl({ lang: 'vi', sr: 16000 })
    expect(url).toMatch(/^wss:\/\/api\.deepgram\.com\/v1\/listen\?/)
    expect(query(url)).toEqual({
      model: 'nova-3', language: 'vi', encoding: 'linear16', sample_rate: '16000', channels: '1',
      interim_results: 'true', punctuate: 'true', smart_format: 'false', endpointing: '300', mip_opt_out: 'true',
    })
    expect(url).not.toContain('dg-key')
  })

  // The words a stream names are a person's own.
  it('asks for redacted usage records on a stream that names words, and is the very same request on any other', () => {
    const plain = 'wss://api.deepgram.com/v1/listen?model=nova-3&language=vi&encoding=linear16&sample_rate=16000&channels=1&interim_results=true&punctuate=true&smart_format=false&endpointing=300&mip_opt_out=true'
    expect(deepgramLiveUrl({ lang: 'vi', sr: 16000 })).toBe(plain)
    expect(deepgramLiveUrl({ lang: 'vi', sr: 16000, terms: true })).toBe(`${plain}&redact_usage=true`)
  })
})
