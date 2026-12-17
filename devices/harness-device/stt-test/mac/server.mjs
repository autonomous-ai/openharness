// Speech-to-text test on this Mac (#5617, a test tool: never merged, released or shared).
// The page records the Mac's microphone as a 16 kHz mono WAV and posts it here; this server calls the picked
// service with the keys in ~/.config/dial-stt/keys.env and answers the time and the text. It listens on
// 127.0.0.1 only. Keys never leave this process: not to the page, not to a log. Error bodies are never shown,
// since OpenAI's 401 quotes part of the key and gRPC messages may carry headers.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import grpc from '@grpc/grpc-js'
import loader from '@grpc/proto-loader'

const here = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.STT_PORT) || 8787
const KEYS_FILE = path.join(os.homedir(), '.config/dial-stt/keys.env')
const MAX_BODY = 8 * 1024 * 1024 // 4 min of 16 kHz mono 16-bit, with room
const CALL_MS = 60_000

function keys() {
  const out = {}
  for (const line of fs.readFileSync(KEYS_FILE, 'utf8').split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#') || !t.includes('=')) continue
    out[t.slice(0, t.indexOf('=')).trim()] = t.slice(t.indexOf('=') + 1).trim()
  }
  return out
}

function words(status) {
  if (status === 401 || status === 403) return 'Key refused'
  return `Service error ${status}`
}

async function post(url, headers, body) {
  const started = Date.now()
  try {
    const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(CALL_MS) })
    const ms = Date.now() - started
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* not JSON */ }
    return { status: res.status, ms, json }
  } catch (e) {
    return { status: 0, ms: Date.now() - started, error: e?.name === 'TimeoutError' ? 'Timed out' : "Can't connect" }
  }
}

async function deepgram(lang, wav) {
  const k = keys().DEEPGRAM_API_KEY
  if (!k) return { error: 'No key' }
  const r = await post(`https://api.deepgram.com/v1/listen?model=nova-2&language=${lang}`,
    { Authorization: `Token ${k}`, 'Content-Type': 'audio/wav' }, wav)
  if (r.error) return r
  if (r.status !== 200) return { ms: r.ms, error: words(r.status) }
  const text = r.json?.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? ''
  return { ms: r.ms, text, error: text ? undefined : 'No words' }
}

// OpenRouter's speech-to-text (docs: openrouter.ai/docs/guides/overview/multimodal/stt): a JSON body with the
// audio as base64 in input_audio, the text in `text`. Used for the Whisper row whenever OPENROUTER_API_KEY is set.
async function openrouter(model, wav) {
  const k = keys().OPENROUTER_API_KEY
  const r = await post('https://openrouter.ai/api/v1/audio/transcriptions',
    { Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' },
    JSON.stringify({ model, input_audio: { data: Buffer.from(wav).toString('base64'), format: 'wav' } }))
  if (r.error) return r
  if (r.status === 402) return { ms: r.ms, error: 'No credit on the OpenRouter account' }
  if (r.status === 404 && /guardrail/i.test(r.json?.error?.message ?? '')) return { ms: r.ms, error: 'Blocked by a guardrail in the OpenRouter workspace' }
  if (r.status !== 200) return { ms: r.ms, error: words(r.status) }
  const text = r.json?.text ?? ''
  return { ms: r.ms, text, error: text ? undefined : 'No words' }
}

async function whisper(model, wav) {
  if (keys().OPENROUTER_API_KEY) return openrouter(`openai/${model}`, wav)
  if (model !== 'gpt-4o-transcribe') return { error: 'Needs OPENROUTER_API_KEY' }
  const k = keys().OPENAI_API_KEY
  if (!k) return { error: 'No key' }
  const form = new FormData()
  form.append('model', model)
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'clip.wav')
  const r = await post('https://api.openai.com/v1/audio/transcriptions', { Authorization: `Bearer ${k}` }, form)
  if (r.error) return r
  if (r.status === 429 && r.json?.error?.type === 'insufficient_quota') return { ms: r.ms, error: 'No credit on the OpenAI account' }
  if (r.status !== 200) return { ms: r.ms, error: words(r.status) }
  const text = r.json?.text ?? ''
  return { ms: r.ms, text, error: text ? undefined : 'No words' }
}

// NVIDIA's hosted Parakeet (gRPC). The English function takes 'en' (it refuses 'en-US' since #5617's test); the
// Vietnamese function id in backend/src/lib/parakeet.ts no longer serves (INVALID_ARGUMENT for every code).
const PARAKEET = { en: { fid: '2b940e91-a70e-4483-a958-d50408b96589', code: 'en' } }
let riva = null
function rivaClient() {
  if (riva) return riva
  const protoRoot = path.resolve(here, '../../../../backend/src/lib/riva')
  const def = loader.loadSync('riva/proto/riva_asr.proto', { includeDirs: [protoRoot], keepCase: true, longs: String, enums: String, defaults: true })
  const C = grpc.loadPackageDefinition(def).nvidia.riva.asr.RivaSpeechRecognition
  riva = new C('grpc.nvcf.nvidia.com:443', grpc.credentials.createSsl())
  return riva
}
const GRPC_NAMES = Object.fromEntries(Object.entries(grpc.status).map(([k, v]) => [v, k]))

function parakeet(lang, wav) {
  const route = PARAKEET[lang]
  if (!route) return Promise.resolve({ error: 'Not available (no working Vietnamese model id)' })
  const k = keys().NVIDIA_API_KEY
  if (!k) return Promise.resolve({ error: 'No key' })
  const pcm = wav.subarray(44)
  const md = new grpc.Metadata()
  md.set('function-id', route.fid)
  md.set('authorization', `Bearer ${k}`)
  const started = Date.now()
  return new Promise((done) => {
    rivaClient().Recognize({ config: { encoding: 'LINEAR_PCM', sample_rate_hertz: 16000, language_code: route.code, max_alternatives: 1,
      enable_automatic_punctuation: true, audio_channel_count: 1 }, audio: pcm }, md, { deadline: Date.now() + CALL_MS }, (err, res) => {
      const ms = Date.now() - started
      if (err) {
        const name = GRPC_NAMES[err.code] ?? String(err.code)
        return done({ ms, error: name === 'UNAUTHENTICATED' || name === 'PERMISSION_DENIED' ? 'Key refused' : name === 'DEADLINE_EXCEEDED' ? 'Timed out' : `Service error ${name}` })
      }
      const text = (res?.results ?? []).map((r) => r.alternatives?.[0]?.transcript ?? '').join(' ').trim()
      done({ ms, text, error: text ? undefined : 'No words' })
    })
  })
}

const SERVICES = {
  'deepgram-vi': (w) => deepgram('vi', w),
  'deepgram-en': (w) => deepgram('en', w),
  'parakeet-en': (w) => parakeet('en', w),
  'parakeet-vi': (w) => parakeet('vi', w),
  'whisper': (w) => whisper('gpt-4o-transcribe', w),
  'whisper-large-v3': (w) => whisper('whisper-large-v3', w),
}

// Every clip is kept, for reproducing what a service heard (#5617: Whisper's inventions on real clips with pauses):
// the WAV and a sidecar .json (service, ms, text or error) in ~/.config/dial-stt/clips/, folder 700 and files 600,
// outside every repo. Nothing of a clip goes to the log but the line above. A failed save never fails the answer.
const CLIPS = path.join(os.homedir(), '.config/dial-stt/clips')
function keepClip(service, wav, out) {
  try {
    fs.mkdirSync(CLIPS, { recursive: true, mode: 0o700 })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const base = path.join(CLIPS, `${stamp}-${service}`)
    fs.writeFileSync(`${base}.wav`, wav, { mode: 0o600 })
    const seconds = wav.length > 44 ? Math.round(((wav.length - 44) / 32000) * 10) / 10 : 0
    fs.writeFileSync(`${base}.json`, JSON.stringify({ at: new Date().toISOString(), service, seconds, ms: out.ms ?? null,
      text: out.text ?? null, error: out.error ?? null }, null, 2) + '\n', { mode: 0o600 })
  } catch {
    console.log('clip not kept')
  }
}

const page = fs.readFileSync(path.join(here, 'index.html'))
http.createServer((req, res) => {
  if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    return res.end(page)
  }
  const m = req.method === 'POST' && /^\/transcribe\?service=([a-z0-9-]+)$/.exec(req.url ?? '')
  if (!m || !SERVICES[m[1]]) { res.writeHead(404); return res.end() }
  const chunks = []
  let size = 0
  req.on('data', (c) => { size += c.length; if (size > MAX_BODY) req.destroy(); else chunks.push(c) })
  req.on('end', async () => {
    const wav = Buffer.concat(chunks)
    let out
    try { out = await SERVICES[m[1]](wav) } catch { out = { error: 'Failed' } }
    console.log(`${m[1]}: ${out.error ?? 'ok'}${out.ms !== undefined ? `, ${out.ms} ms` : ''}`)
    keepClip(m[1], wav, out)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(out))
  })
}).listen(PORT, '127.0.0.1', () => console.log(`Speech test: http://127.0.0.1:${PORT}  (Ctrl-C to stop)`))
