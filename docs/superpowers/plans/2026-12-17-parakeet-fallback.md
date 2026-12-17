# Parakeet fallback (#5574) Implementation Plan

> Replaced (12-17, Diego, #5574 7801633787, 7802429220 and 7802670479): the fallback is gpt-4o-transcribe through
> OpenRouter, sent the clip with its silent edges trimmed; see #5574 7801676039.

> **For agentic workers:** execute this plan as [docs/joining/phases.md](../../joining/phases.md) phase 3 says, task by
> task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When Deepgram returns no words for a heard, single-segment dial clip in a language a hosted Parakeet model
serves, the daemon's one retry asks the backend for NVIDIA's Parakeet instead, before the dial says "Didn't catch that".

**Architecture:** The backend gains `lib/parakeet.ts` (one gRPC `Recognize` call to `grpc.nvcf.nvidia.com:443`, 5 s
deadline, never throws), NVIDIA's MIT Riva protos vendored under `lib/riva/` and copied into the build, and the voice
route's `fallback=1` query plus a `fallback: boolean` field on every success answer. The daemon's `transcribe` reads that
field and can send `&fallback=1`. `VoiceSegments.again()` retries once when the clip went up raised (as today) or when the
answer offered a fallback, and then sends the dial's own audio, unraised, asking for the fallback.

**Tech Stack:** TypeScript, Fastify, Vitest, `@grpc/grpc-js`, `@grpc/proto-loader`, esbuild (backend build).

**Spec:** [docs/superpowers/specs/2026-12-17-parakeet-fallback-design.md](../specs/2026-12-17-parakeet-fallback-design.md)
(decisions on #5574: 7794452289, 7794864733, 7794895906, 7794990014 every account, 7795004776 every hosted language).

## Global Constraints

- Table, one row per hosted model, looked up by the dial's `lang`:
  - `parakeet-ctc-0.6b-vi`, function `f3dff2bb-99f9-403d-a5f1-f574a757deb0`: vi → `vi-VN`.
  - `parakeet-tdt-0.6b`, function `2b940e91-a70e-4483-a958-d50408b96589`: en → `en-US`, de → `de-DE`, fr → `fr-FR`,
    es → `es-ES`, it → `it-IT`.
  - ja: no row, no call.
- The call: `Recognize` of the vendored `riva_asr.proto`'s `RivaSpeechRecognition` at `grpc.nvcf.nvidia.com:443`, TLS,
  metadata `function-id: <row's id>` and `authorization: Bearer <NVIDIA_API_KEY>`. `RecognitionConfig`:
  `encoding=LINEAR_PCM`, `sample_rate_hertz` from the WAV header, `language_code` from the row, `max_alternatives=1`,
  `enable_automatic_punctuation=true`, `audio_channel_count=1`. `audio` is the WAV's PCM data.
- One Parakeet call per upload, deadline 5 s. Outcomes `text | empty | timeout | failed`. `status` is the gRPC status name
  (for example `NOT_FOUND`), on `failed` only. It never throws. The transcript is trimmed, and is `''` on every outcome
  but `text`.
- The switch: `NVIDIA_API_KEY` alone (optional in `config/env.ts`). No key, or an empty one: off. Every account; there is
  no user list, no `PARAKEET_FALLBACK_USERS`, no user check. Start line, once where the voice routes register, exactly
  `parakeet fallback off: no NVIDIA_API_KEY`, with no ids.
- The route: only the query value `fallback=1` asks. Log line exactly `voice-stt fallback` with
  `{ user, model, lang, ms, chars, outcome }` and `status` only when present. Never the text, never the key, never an
  error's details. A fallback with outcome `text` or `empty` commits the quota and counts usage as the Deepgram path
  does; one with outcome `failed` or `timeout` releases the reservation (the person's seconds come back, decided:
  comment 7795321946) and counts no usage. A fallback that gives nothing answers 200 with `transcript: ''`.
- Every success answer gains `fallback: boolean` = `parakeetFallback(lang)`.
- The daemon: one retry per turn; `VOICE_RETRY_BY_MS` unchanged; a retry only when the transcript is empty and
  `level.heard`; with a fallback offered the retry sends the dial's unraised audio with `fallback=1`, raised or not.
- Old and new mix both ways: an old daemon never sends `fallback=1` and ignores the field; a new daemon against an old
  backend reads `fallback: false` and keeps today's rule. The phone reads only `data.transcript` and is unaffected.
- `@grpc/grpc-js` and `@grpc/proto-loader` at exact versions in `backend/package.json` and `backend/package-lock.json`.
  The backend keeps `package-lock.json` (CI's `npm ci`, both Dockerfiles). `backend/pnpm-lock.yaml` is stale (it lacks
  `prom-client`, added in #1880) and stays untouched.
- No core file: none of the CLI files touched here is in `cli/src/architecture.coreFiles.txt` (checked). The cable code
  runs in the devices process.
- No fixed sleeps. Use fake timers, an injected deadline, or an event to wait on.
- Mac Studio: `export PATH="$HOME/.local/node22/bin:$PATH"` in each command; run suites with `HARNESS_TEST_WORKERS=4`.
  `<wt>` below is your task worktree. Its `node_modules` come as [roles.md](../../joining/roles.md) says: cloned where the
  lockfile matches, `npm ci` otherwise. Tasks 2 and 3 start after Task 1 changed `backend/package-lock.json`.
- Every commit ends with:
  ```
  Harness-Agent: Builder13 (builder, Claude Code, tab Leader)
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```

## Review Focus

1. **A long clip comes back as several results**, one for each pause. Expected: every result's words, joined by one
   space and trimmed, not only the first. Test: Task 2, `joins the words of every result`.
2. **An older backend, a proxy, or a `fallback` value that is not `true`**. Expected: the daemon reads
   `fallback: false`, and an unraised clip is not sent again. Test: Task 5, `an answer with no fallback field, or one that
   is not true, offers none`.
3. **A gRPC error whose details echo the request** (the key, words). Expected: the result and every log line carry only
   the status name. Tests: Task 2, `a gRPC error is failed with its status name, and nothing of its details`; Task 3, the
   canary checks in the fallback tests.
4. **A `fallback=1` WAV the dial did not write**: a chunk before `data` (macOS tools write `FLLR`), stereo, or 8-bit.
   Expected: samples found past other chunks; a format LINEAR_PCM mono cannot carry is `failed`, nothing is sent, and the
   route answers 200 with no words. Tests: Task 2, `wav.test.ts`, and `a WAV it cannot send as 16-bit mono PCM is failed`.
5. **`fallback` query values other than exactly `1`** (`true`, `01`, repeated), and an ask with no key or no row.
   Expected: Deepgram as today, and the answer's `fallback` is false when there is no key or no row. Test: Task 3,
   `only fallback=1 asks`.

## Tasks

| Task | Component | Depends on | Effort |
|---|---|---|---|
| 1. Riva service vendored and shipped | backend | none | high |
| 2. Parakeet client | backend | 1 | xhigh |
| 3. Voice route fallback | backend | 2 | high |
| 4. `VoiceSegments` retries by the fallback | cli | none | high |
| 5. The host asks for and reads the fallback | cli | 4 | high |

The backend chain (1 → 2 → 3) and the CLI chain (4 → 5) run in parallel. Longest chain: 1 → 2 → 3.

---

### Task 1: Riva service vendored and shipped

**Files:**
- Create: `backend/src/lib/riva/LICENSE`, `backend/src/lib/riva/riva/proto/riva_asr.proto`, `riva_audio.proto`,
  `riva_common.proto`. Fetched byte for byte. The upstream folder `riva/proto/` is kept because `riva_asr.proto` imports
  `riva/proto/riva_audio.proto`: a flat copy would need edited imports.
- Create: `backend/src/lib/rivaAsr.ts`
- Modify: `backend/build.mjs`, `backend/package.json`, `backend/package-lock.json`, `THIRD_PARTY_NOTICES.md`
- Test: `backend/src/lib/productionBuild.test.ts` (add one test)

**Interfaces:**
- Produces: `loadRivaAsr(root?: string): grpc.ServiceClientConstructor` in `backend/src/lib/rivaAsr.ts`. `root` defaults
  to `fileURLToPath(new URL('./riva/', import.meta.url))`, so the built `dist/lib/rivaAsr.js` reads `dist/lib/riva/`.
  It loads `riva/proto/riva_asr.proto` with `includeDirs: [root]`, `keepCase: true`, `enums: String`, `longs: String`,
  `defaults: true`, `oneofs: true`, and returns `RivaSpeechRecognition` at the package path the proto declares
  (expected `nvidia.riva.asr`). Field names stay snake_case (`sample_rate_hertz`), and enums are strings (`'LINEAR_PCM'`).
- Produces: `node build.mjs [outdir]`. The default is `dist`. After esbuild it copies `src/lib/riva/` whole (protos and
  LICENSE) to `<outdir>/lib/riva/`.

- [ ] **Step 1: Install the backend's dependencies**

Run: `cd <wt>/backend && export PATH="$HOME/.local/node22/bin:$PATH" && npm ci --no-audit --no-fund`
Expected: exit 0 (postinstall runs `prisma generate`).

- [ ] **Step 2: Fetch the protos and license at one pinned commit, and record it**

```bash
cd <wt>/backend && SHA=$(git ls-remote https://github.com/nvidia-riva/common.git HEAD | cut -f1) && echo "riva common $SHA" \
&& mkdir -p src/lib/riva/riva/proto \
&& for f in riva_asr riva_audio riva_common; do curl -fsSL --proto '=https' -o "src/lib/riva/riva/proto/$f.proto" \
     "https://raw.githubusercontent.com/nvidia-riva/common/$SHA/riva/proto/$f.proto" || exit 1; done \
&& curl -fsSL --proto '=https' -o src/lib/riva/LICENSE "https://raw.githubusercontent.com/nvidia-riva/common/$SHA/LICENSE" \
&& shasum -a 256 src/lib/riva/LICENSE src/lib/riva/riva/proto/*.proto \
&& grep -n '^package\|^import' src/lib/riva/riva/proto/*.proto && head -1 src/lib/riva/LICENSE
```
Expected: a 40-hex SHA, which goes in the notices and the commit message, with the four sha256 sums for the PR body.
`LICENSE` starts `MIT License`. The imports are only `riva/proto/riva_audio.proto`, `riva/proto/riva_common.proto`
and `google/protobuf/*` well-known types. Stop and report if a fetch fails, the license is not MIT, or any other proto is
imported.

- [ ] **Step 3: Pin the two packages**

Run: `cd <wt>/backend && export PATH="$HOME/.local/node22/bin:$PATH" && npm view @grpc/grpc-js version && npm view @grpc/proto-loader version`
Then: `npm install --save-exact --no-audit --no-fund @grpc/grpc-js@<that> @grpc/proto-loader@<that>`
Expected: both appear under `dependencies` with no `^`. `git -C <wt> status --short backend` shows `package.json` and
`package-lock.json` changed, and `pnpm-lock.yaml` unchanged.

- [ ] **Step 4: Write the failing test** in `productionBuild.test.ts`, inside `describe('the production build')`:

```ts
it('ships the Riva protos where the built client loads them (#5574)', () => {
  const backend = fileURLToPath(new URL('../..', import.meta.url))
  // Under node_modules, so the built code finds its packages as dist/ does in the image.
  const cache = join(backend, 'node_modules', '.cache')
  mkdirSync(cache, { recursive: true })
  const out = mkdtempSync(join(cache, 'build-test-'))
  onTestFinished(() => rmSync(out, { recursive: true, force: true }))
  execFileSync(process.execPath, ['build.mjs', out], { cwd: backend, stdio: 'pipe' })
  const client = pathToFileURL(join(out, 'lib', 'rivaAsr.js')).href
  const path = execFileSync(process.execPath, ['--input-type=module', '-e',
    `const { loadRivaAsr } = await import(${JSON.stringify(client)}); console.log(loadRivaAsr().service.Recognize.path)`],
    { cwd: out, encoding: 'utf8' })
  expect(path.trim()).toBe('/nvidia.riva.asr.RivaSpeechRecognition/Recognize')
  for (const file of ['riva/proto/riva_asr.proto', 'riva/proto/riva_audio.proto', 'riva/proto/riva_common.proto', 'LICENSE']) {
    expect(readFileSync(join(out, 'lib/riva', file))).toEqual(readFileSync(join(src, 'lib/riva', file)))
  }
}, 120_000)
```
If Step 2 shows a package other than `nvidia.riva.asr`, use the proto's path in the expectation.

- [ ] **Step 5: Run it and see it fail**

Run: `cd <wt>/backend && export PATH="$HOME/.local/node22/bin:$PATH" && npm test -- src/lib/productionBuild.test.ts`
Expected: FAIL. `build.mjs` ignores the argument (it writes `dist/`, which git ignores), and `<out>/lib/rivaAsr.js` does
not exist.

- [ ] **Step 6: Implement** `loadRivaAsr` as above. In `build.mjs`, add `const outdir = process.argv[2] ?? 'dist'`, use it
for esbuild's `outdir`, and after the build add `cpSync('src/lib/riva', join(outdir, 'lib/riva'), { recursive: true })`.
Add a short comment saying why: `Dockerfile.k8s` ships only `dist/`, and the Parakeet client reads its protos at run time.
The doc comment in `rivaAsr.ts` names the source repository and the commit SHA.

- [ ] **Step 7: Notices.** Add `## NVIDIA Riva common` to `THIRD_PARTY_NOTICES.md`: the three vendored paths, unchanged
from `https://github.com/nvidia-riva/common` at `<SHA>`, the license beside them, and the LICENSE text verbatim in a code
block, as the Orca entry does.

- [ ] **Step 8: Run it, the build and typecheck**

Run: `cd <wt>/backend && export PATH="$HOME/.local/node22/bin:$PATH" && npm test -- src/lib/productionBuild.test.ts && npm run typecheck && npm run build && ls dist/lib/riva/riva/proto`
Expected: 5 tests pass, typecheck is clean, and `ls` lists the three protos.

- [ ] **Step 9: Commit**

```bash
git -C <wt> add backend/src/lib/riva backend/src/lib/rivaAsr.ts backend/build.mjs backend/package.json backend/package-lock.json backend/src/lib/productionBuild.test.ts THIRD_PARTY_NOTICES.md
git -C <wt> commit -m "Backend: vendor NVIDIA's Riva ASR protos (nvidia-riva/common <SHA>) and ship them in the build (#5574)" -m "<trailers>"
```

---

### Task 2: Parakeet client

**Files:**
- Modify: `backend/src/config/env.ts` (beside `DEEPGRAM_API_KEY`: `NVIDIA_API_KEY: z.string().optional()`, with a comment:
  the voice route's Parakeet fallback; unset means off)
- Modify: `backend/src/lib/wav.ts` (add `wavPcm`)
- Create: `backend/src/lib/wav.test-support.ts`, `backend/src/lib/wav.test.ts`
- Create: `backend/src/lib/parakeet.ts`, `backend/src/lib/parakeet.test.ts`

**Interfaces:**
- Consumes: `loadRivaAsr()` (Task 1).
- Produces, `backend/src/lib/wav.ts`: `wavPcm(audio: Buffer): { sampleRate: number; pcm: Buffer } | null`. Non-null only
  when `wavDurationMs(audio) !== null`, the format is mono and 16-bit, and a `data` chunk is found by walking the chunks
  from byte 12 (each chunk is 8 bytes plus its size, padded to even). `pcm` is the data chunk, cut at the end of the
  buffer when the chunk claims more.
- Produces, `backend/src/lib/wav.test-support.ts`:
  `wavFile(o?: { seconds?: number; rate?: number; channels?: number; bits?: number; before?: Buffer }): Buffer`. It builds
  PCM WAV with varied non-zero samples (defaults: 0.5 s, 16 kHz, mono, 16-bit), and `before` is a whole chunk placed
  between `fmt ` and `data`.
- Produces, `backend/src/lib/parakeet.ts`:
  ```ts
  export const PARAKEET_ADDRESS = 'grpc.nvcf.nvidia.com:443'
  export const PARAKEET_DEADLINE_MS = 5_000
  export const PARAKEET_MODELS: ReadonlyArray<{ model: string; functionId: string; languageCodes: Readonly<Record<string, string>> }>
  export interface ParakeetRoute { model: string; functionId: string; languageCode: string }
  export function parakeetModel(lang: string): ParakeetRoute | undefined   // Object.hasOwn on languageCodes
  export function parakeetFallback(lang: string): boolean                  // a row and a non-empty env.NVIDIA_API_KEY, read at call time
  export type ParakeetOutcome = 'text' | 'empty' | 'timeout' | 'failed'
  export interface ParakeetResult { transcript: string; outcome: ParakeetOutcome; ms: number; status?: string }
  export type ParakeetTranscriber = (audio: Buffer, lang: string) => Promise<ParakeetResult>
  export function createParakeet(target: { address: string; credentials: grpc.ChannelCredentials; deadlineMs: number }): ParakeetTranscriber
  export const transcribeWithParakeet: ParakeetTranscriber   // createParakeet({ address: PARAKEET_ADDRESS, credentials: grpc.credentials.createSsl(), deadlineMs: PARAKEET_DEADLINE_MS })
  ```
  `createParakeet` makes its client on the first call that sends, and reuses it after. With no row, no key or a
  `wavPcm` null it answers `{ transcript: '', outcome: 'failed', ms: 0 }` and sends nothing. `DEADLINE_EXCEEDED` is
  `timeout` with no status. Any other error is `failed` with `status: grpc.status[code]` when the code is a known one.
  Results' first alternatives' transcripts are each trimmed, the empty ones dropped, and the rest joined with `' '`:
  `text` when the join is non-empty, else `empty`. `ms` is `Math.round(performance.now() - started)`. The module never
  logs (the route does), never puts the key or an error's `details`/`message` in its result, and never throws.

- [ ] **Step 1: Write the failing tests**

`wav.test.ts`, with `wavPcm` against `wavFile`:
- `the rate and samples of a 44-byte header`: `wavPcm(wavFile({ rate: 22_050 }))` equals
  `{ sampleRate: 22_050, pcm: file.subarray(44) }`.
- `finds the samples past another chunk`: with `before` = a 12-byte `FLLR` chunk, `pcm` equals the data chunk's bytes.
- `refuses what LINEAR_PCM mono cannot carry`: `channels: 2`, `bits: 8`, a header with no `data` chunk, and a non-WAV are
  each `null`.

`parakeet.test.ts`: env is mocked as `deepgramWav.test.ts` does
(`const env = vi.hoisted(() => ({ NVIDIA_API_KEY: undefined as string | undefined }))`,
`vi.mock('../config/env.js', () => ({ env }))`). A real `grpc.Server` on `127.0.0.1:0` with insecure credentials serves
`loadRivaAsr().service`. Its `Recognize` records `{ request: call.request, metadata: call.metadata }` into `seen` and
answers by the test's `answer`. `afterAll` calls `server.forceShutdown()`. `beforeEach` sets
`env.NVIDIA_API_KEY = 'test-nvidia-key'` and empties `seen`. The helper
`local = (deadlineMs = 10_000) => createParakeet({ address, credentials: grpc.credentials.createInsecure(), deadlineMs })`.

```ts
it('sends the WAV\'s PCM at its own rate, the row\'s language and function id and the key, and gives back the words', async () => {
  answer = (_call, done) => done(null, { results: [{ alternatives: [{ transcript: ' xin chào ' }] }] })
  const audio = wavFile({ rate: 22_050 })
  expect(await local()(audio, 'vi')).toEqual({ transcript: 'xin chào', outcome: 'text', ms: expect.any(Number) })
  expect(seen).toHaveLength(1)
  expect(seen[0]!.request.config).toMatchObject({ encoding: 'LINEAR_PCM', sample_rate_hertz: 22_050, language_code: 'vi-VN',
    max_alternatives: 1, enable_automatic_punctuation: true, audio_channel_count: 1 })
  expect(Buffer.from(seen[0]!.request.audio)).toEqual(audio.subarray(44))
  expect(seen[0]!.metadata.get('function-id')).toEqual(['f3dff2bb-99f9-403d-a5f1-f574a757deb0'])
  expect(seen[0]!.metadata.get('authorization')).toEqual(['Bearer test-nvidia-key'])
})
```
- `asks the European model for en, with en-US (the non-vi row)`: lang `en` → `function-id` is
  `['2b940e91-a70e-4483-a958-d50408b96589']` and `language_code` is `'en-US'`.
- `has a row for vi, en, de, fr, es and it, and none for ja`: `parakeetModel` over
  `['vi','en','de','fr','es','it','ja','constructor']` equals vi → `{ model: 'parakeet-ctc-0.6b-vi', functionId: 'f3dff2bb-…', languageCode: 'vi-VN' }`;
  en, de, fr, es, it → `{ model: 'parakeet-tdt-0.6b', functionId: '2b940e91-…', languageCode: 'en-US' | 'de-DE' | 'fr-FR' | 'es-ES' | 'it-IT' }`;
  ja and constructor → `undefined`.
- `joins the words of every result`: results `' xin chào '` and `'các bạn'` give `'xin chào các bạn'`, outcome `text`.
- `no words is empty`: `{ results: [] }`, and one alternative `'  '`, each give `{ transcript: '', outcome: 'empty', ms: expect.any(Number) }`.
- `past its deadline is timeout`: `answer = () => {}` (held), `local(50)` gives
  `{ transcript: '', outcome: 'timeout', ms: expect.any(Number) }` (no `status` key).
- `a gRPC error is failed with its status name, and nothing of its details`: for `NOT_FOUND` and `UNAUTHENTICATED`,
  `done({ code, details: 'Bearer test-nvidia-key xin chào' })` gives
  `{ transcript: '', outcome: 'failed', ms: expect.any(Number), status: 'NOT_FOUND' | 'UNAUTHENTICATED' }`, and
  `JSON.stringify(result)` contains neither `test-nvidia-key` nor `xin`.
- `nobody listening is failed, UNAVAILABLE, and does not throw`: `createParakeet({ address: '127.0.0.1:1', … })` gives
  `outcome: 'failed', status: 'UNAVAILABLE'`.
- `with no key the fallback is off and nothing is sent`: with `env.NVIDIA_API_KEY` `undefined`, and again with `''`,
  `parakeetFallback('vi')` is false, `local()(wavFile(), 'vi')` gives `outcome: 'failed'`, and `seen` stays empty. With
  the key, `parakeetFallback` is true for `vi` and `en` and false for `ja`.
- `a WAV it cannot send as 16-bit mono PCM is failed, and nothing is sent`: `wavFile({ channels: 2 })` gives
  `outcome: 'failed'`, and `seen` stays empty.

- [ ] **Step 2: Run them and see them fail**

Run: `cd <wt>/backend && export PATH="$HOME/.local/node22/bin:$PATH" && npm test -- src/lib/wav.test.ts src/lib/parakeet.test.ts`
Expected: FAIL, because `wavPcm`, `./parakeet.js` and `wavFile` do not exist.

- [ ] **Step 3: Implement** `env.NVIDIA_API_KEY`, `wavPcm`, `wavFile` and `lib/parakeet.ts` per the Interfaces. The
table's doc comment gives each row's API page (spec table) and says the ids were read from those pages, not from a call:
a wrong id shows `status=NOT_FOUND`, and a refused code `INVALID_ARGUMENT`. Per-call metadata is a `grpc.Metadata` with
the two keys. The deadline is the call option `{ deadline: Date.now() + deadlineMs }`.

- [ ] **Step 4: Run them, and typecheck**

Run: `cd <wt>/backend && export PATH="$HOME/.local/node22/bin:$PATH" && npm test -- src/lib/wav.test.ts src/lib/parakeet.test.ts src/lib/productionBuild.test.ts && npm run typecheck`
Expected: all pass, and typecheck is clean. The vitest process exits on its own: no handle is left open.

- [ ] **Step 5: Commit**

```bash
git -C <wt> add backend/src/config/env.ts backend/src/lib/wav.ts backend/src/lib/wav.test-support.ts backend/src/lib/wav.test.ts backend/src/lib/parakeet.ts backend/src/lib/parakeet.test.ts
git -C <wt> commit -m "Backend: Parakeet client, one Recognize call per clip with a 5 s deadline, vi and five European languages (#5574)" -m "<trailers>"
```

---

### Task 3: Voice route fallback

**Files:**
- Modify: `backend/src/routes/voice.ts`
- Test: `backend/src/routes/voice.test.ts`

**Interfaces:**
- Consumes: `parakeetFallback`, `parakeetModel`, `transcribeWithParakeet`, `ParakeetResult` (Task 2).
- Produces: `POST /api/voice/stt?lang=<l>[&fallback=1]` → `{ transcript, lang, fallback: boolean }`.

Route shape (inside today's `try`, with everything around it unchanged):
`const offered = parakeetFallback(lang)`, and `viaParakeet = query.fallback === '1' && offered`. With `viaParakeet`:
`result = await transcribeWithParakeet(audio, lang)`, `transcript = result.outcome === 'text' ? result.transcript : ''`,
and `logger.info('voice-stt fallback', { user, model: parakeetModel(lang)!.model, lang, ms: result.ms, chars, outcome, ...(status && { status }) })`.
That line replaces the `voice-stt` line for this upload. Otherwise Deepgram and its `voice-stt` line as today. Both then
run the same commit, usage count (time around the call), Server-Timing, and
`sendSuccess(reply, { transcript, lang, fallback: offered })`. In `voiceRoutes`, before the route:
`if (!env.NVIDIA_API_KEY) logger.info('parakeet fallback off: no NVIDIA_API_KEY')`. The file's header comment names
`fallback=1`, the answer's field, and that Parakeet is paid on NVIDIA's key.

- [ ] **Step 1: Write the failing tests**

At the top of `voice.test.ts`, mock `transcribeWithParakeet` the way `transcribeWavWithDeepgram` is mocked
(`vi.mock('../lib/parakeet.js', …importActual…, transcribeWithParakeet)`). Keep the original key, set
`env.NVIDIA_API_KEY = undefined` in the top `beforeEach`, and restore it in `afterEach`, so a local `.env` cannot change
results. Update the first test's expected body to `{ transcript: 'hello there', lang: 'en', fallback: false }`. Add a
helper `ask(app, query, user?, extra?)` that posts `wav(3)` to `${VOICE_STT_PATH}?${query}`.

Add `describe('the Parakeet fallback (#5574)')`. Its `beforeEach` sets `env.NVIDIA_API_KEY = 'test-nvidia-key'` and
`transcribeWithParakeet.mockResolvedValue({ transcript: 'xin chào', outcome: 'text', ms: 840 })`.

```ts
it('fallback=1 in vi asks Parakeet, not Deepgram, and logs numbers only', async () => {
  const logged = (['debug', 'info', 'warn', 'error'] as const).map((level) => vi.spyOn(logger, level).mockImplementation(() => {}))
  const res = await ask(app, 'lang=vi&fallback=1', 'user-1', DIAL)
  expect(res.statusCode).toBe(200)
  expect(res.json().data).toEqual({ transcript: 'xin chào', lang: 'vi', fallback: true })
  expect(transcribeWithParakeet).toHaveBeenCalledWith(expect.any(Buffer), 'vi')
  expect(transcribeWavWithDeepgram).not.toHaveBeenCalled()
  expect(logged[1]).toHaveBeenCalledWith('voice-stt fallback',
    { user: 'user-1', model: 'parakeet-ctc-0.6b-vi', lang: 'vi', ms: 840, chars: 8, outcome: 'text' })
  const lines = JSON.stringify(logged.map((spy) => spy.mock.calls))
  expect(lines).not.toContain('xin'); expect(lines).not.toContain('test-nvidia-key')
  expect(usedSeconds('user-1')).toBe(3)
  expect([...store.reservations.values()].map((r) => r.status)).toEqual(['committed'])
  expect(recordVoiceUsage).toHaveBeenCalledOnce()
})
```
- `fallback=1 in en asks Parakeet with the European model`: `transcribeWithParakeet` is called with `'en'`, and the log's
  `model` is `'parakeet-tdt-0.6b'` with `lang: 'en'`. The function id and `en-US` are pinned in Task 2's test, where the
  lookup lives.
- `fallback=1 in a language with no row, or with no key, goes to Deepgram`: `lang=ja&fallback=1` calls Deepgram with
  `'ja'` and answers `fallback: false`. With `env.NVIDIA_API_KEY = undefined`, `lang=vi&fallback=1` calls Deepgram and
  answers `fallback: false`. `transcribeWithParakeet` is never called.
- `only fallback=1 asks`: `lang=vi`, `lang=vi&fallback=true`, `lang=vi&fallback=01` and `lang=vi&fallback=1&fallback=1`
  each call Deepgram, never Parakeet.
- `every answer says whether a fallback exists for its language`: with the key, Deepgram answers for `vi`, `en`, `ja` carry
  `fallback` `true`, `true`, `false`. With no key, `vi` carries `false`.
- `a failed or timed-out fallback answers 200 with no words, names its status, and gives the seconds back`: the mock resolves
  `{ transcript: '', outcome: 'failed', ms: 120, status: 'NOT_FOUND' }`, then `{ transcript: '', outcome: 'timeout', ms: 5000 }`.
  Each answers 200 with `{ transcript: '', lang: 'vi', fallback: true }`. The log lines are
  `{ user, model, lang: 'vi', ms: 120, chars: 0, outcome: 'failed', status: 'NOT_FOUND' }` and the same without
  `status` for `timeout`. `usedSeconds('user-1')` is 0, both reservations are `released`, and no usage is recorded.
  A fallback with outcome `empty` commits its reservation (Parakeet heard it and answered).
- `says once at start that the fallback is off with no key`: spy on `logger.info`, then `build()` and close an app with no
  key and one with the key. The `parakeet fallback` lines equal exactly `[['parakeet fallback off: no NVIDIA_API_KEY']]`.

- [ ] **Step 2: Run them and see them fail**

Run: `cd <wt>/backend && export PATH="$HOME/.local/node22/bin:$PATH" && npm test -- src/routes/voice.test.ts`
Expected: FAIL. Deepgram is called for `fallback=1`, and the answers have no `fallback`.

- [ ] **Step 3: Implement** the route shape above.

- [ ] **Step 4: Run them, the whole backend unit suite (dependencies changed) and typecheck**

Run: `cd <wt>/backend && export PATH="$HOME/.local/node22/bin:$PATH" && npm test -- src/routes/voice.test.ts && HARNESS_TEST_WORKERS=4 npm test && npm run typecheck`
Expected: all pass (the Redis-backed tests skip without Redis, as locally), and typecheck is clean.

- [ ] **Step 5: Commit**

```bash
git -C <wt> add backend/src/routes/voice.ts backend/src/routes/voice.test.ts
git -C <wt> commit -m "Voice route: fallback=1 asks Parakeet for a language with a row, and every answer says whether it can (#5574)" -m "<trailers>"
```

---

### Task 4: `VoiceSegments` retries by the fallback

**Files:**
- Modify: `cli/src/cable/voiceSegments.ts`
- Modify: `cli/src/cable/cableSession.ts`, one line: the `VoiceSegments` construction, a bridge that Task 5 replaces
- Test: `cli/src/cable/voiceSegments.spec.ts`

**Interfaces:**
- Produces, in `voiceSegments.ts`:
  ```ts
  export interface Transcription { transcript: string; fallback: boolean }
  export interface TranscribeOptions { fallback?: boolean }
  export type SegmentTranscriber = (pcm: Buffer, signal: AbortSignal, options?: TranscribeOptions) => Promise<Transcription>
  ```
- State: `asSent` is now kept for every single-segment recording (no segment cut before it and an empty queue at
  finish), not only a raised one. `raised(pcm, 1)` returns the same buffer, so this costs no copy. `sentRaised` is
  `gain !== 1` for that recording. `offered` is the one answer's `fallback === true`, set in `answered()`. `answered()`
  pushes `answer.transcript`, so an answer that is not text still fails the recording through `settle()`, as today.
- `again(ms)`: `undefined` unless `asSent` exists, the recording is not stopped, `ms > 0`, and `sentRaised || offered`.
  It sends `asSent` with `offered ? { fallback: true } : undefined`, and resolves
  `{ text: typeof answer?.transcript === 'string' ? answer.transcript.trim() : '', end }`. It runs once, as today.
- Bridge in `cableSession.ts` (the line `transcribe: (pcm, signal) => this.host.transcribe(pcm, rate, lang, signal)`):
  `.then(transcript => ({ transcript, fallback: false }))`, until Task 5.

- [ ] **Step 1: Write the failing tests.** Move the spec's fakes to the new answer: `Call.resolve(text: string, fallback = false)`
resolves `{ transcript: text, fallback }`, `answering(...)` answers `{ transcript, fallback: false }`, and any inline
`SegmentTranscriber` fake changes the same way. The `not text` test keeps `resolve(5 as unknown as string)`. In
`describe('again()')` add:

```ts
it('with a fallback offered, sends a recording that went up as it came once more, asking for the fallback', async () => {
  const loud = setup()
  const pcm = hum(2, 6000)
  loud.segments.push(pcm)
  const done = loud.segments.finish()
  loud.calls[0]!.resolve('', true)
  await expect(done).resolves.toBe('')
  expect(loud.segments.level().gain).toBe(0)
  const again = loud.segments.again(5_000)!
  expect(loud.calls[1]!.pcm.equals(pcm)).toBe(true)
  expect(loud.transcribe.mock.calls[1]![2]).toEqual({ fallback: true })
  loud.calls[1]!.resolve(' xin chào ')
  await expect(again).resolves.toEqual({ text: 'xin chào', end: 'answered' })
  expect(loud.segments.again(5_000)).toBeUndefined()
  expect(loud.transcribe).toHaveBeenCalledTimes(2)
})
```
- `with a fallback offered, a raised recording goes once more as the dial sent it, asking for the fallback`: like
  `missed()`, but `calls[0]!.resolve('', true)`. Then `calls[1]!.pcm.equals(pcm)` is true, the options equal
  `{ fallback: true }`, and it is called twice in all.
- In the existing `sends the recording once more as the dial sent it…` (raised, none offered): add
  `expect(transcribe.mock.calls[1]![2]).toBeUndefined()`.
- `with a fallback offered, a recording a segment was cut from is not sent again`: a transcriber answering
  `{ transcript: '', fallback: true }` to `tone(61, 16_000, 1000)` gives `again(5_000)` `undefined` and `sent()` length 2.
- The existing `went up as it came` test (none offered → `undefined`) stays as it is.

- [ ] **Step 2: Run them and see them fail**

Run: `cd <wt>/cli && export PATH="$HOME/.local/node22/bin:$PATH" && npm ci --no-audit --no-fund && HARNESS_TEST_WORKERS=4 npx vitest run src/cable/voiceSegments.spec.ts`
Expected: FAIL. Answers are objects where strings are read, and an unraised clip is never sent again.

- [ ] **Step 3: Implement** per the Interfaces. Update `again()`'s doc comment: once, when the recording went up raised
(#5173) or its answer offered the backend's fallback (#5574), always as the dial sent it.

- [ ] **Step 4: Run them, the session spec (bridge) and typecheck**

Run: `cd <wt>/cli && export PATH="$HOME/.local/node22/bin:$PATH" && HARNESS_TEST_WORKERS=4 npx vitest run src/cable/voiceSegments.spec.ts src/cable/cableSession.spec.ts && npm run typecheck`
Expected: all pass, and typecheck is clean.

- [ ] **Step 5: Commit**

```bash
git -C <wt> add cli/src/cable/voiceSegments.ts cli/src/cable/voiceSegments.spec.ts cli/src/cable/cableSession.ts
git -C <wt> commit -m "Dial voice: an empty answer that offers the backend's fallback is sent once more, unraised, asking for it (#5574)" -m "<trailers>"
```

---

### Task 5: The host asks for and reads the fallback

**Files:**
- Modify: `cli/src/cable/cableHost.ts` (`transcribe`), `cli/src/cable/cableSession.ts` (the `CableHost.transcribe`
  signature and doc; the `VoiceSegments` construction; the retry comment in `answerVoice`)
- Test: `cli/src/cable/cableVoice.spec.ts` (where the host's `transcribe` is tested), `cli/src/cable/cableSession.spec.ts`
- Fakes only (typecheck): `cli/src/cable/cableHost.spec.ts`, `cli/src/cable/cableFleet.spec.ts`,
  `cli/src/cable/serialWindows.spec.ts`

**Interfaces:**
- Consumes: `Transcription`, `TranscribeOptions` (Task 4).
- Produces: `CableHost.transcribe(pcm: Buffer, sampleRate: number, lang: string, signal?: AbortSignal, options?: TranscribeOptions): Promise<Transcription>`.
  `DaemonCableHost.transcribe` appends `&fallback=1` to the URL when `options?.fallback`, and returns
  `{ transcript: json.data?.transcript ?? '', fallback: json.data?.fallback === true }`. `CableHostWiring.transcribe` (the
  tests' and the eval's stand-in) stays `Promise<string>` and is answered `{ transcript, fallback: false }`, so
  `services/devices.ts`, `devices.spec.ts` and the dial eval do not change. The session passes everything through:
  `transcribe: (pcm, signal, options) => this.host.transcribe(pcm, rate, lang, signal, options)`.

- [ ] **Step 1: Write the failing tests**

`cableVoice.spec.ts`, in `describe('cabled voice transcription')`:
```ts
it('asks for the fallback with fallback=1, and reads whether the answer offers one (#5574)', async () => {
  const { host, fetchMock } = setup()
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ success: true, data: { transcript: '', fallback: true } }),
    { headers: { 'content-type': 'application/json' } }))
  await expect(host.transcribe(pcm, 16000, 'vi', undefined, { fallback: true })).resolves.toEqual({ transcript: '', fallback: true })
  expect(fetchMock.mock.calls[0]![0]).toBe('https://api.example.test/api/voice/stt?lang=vi&fallback=1')
})
```
- `an answer with no fallback field, or one that is not true, offers none`: `ok()` gives
  `{ transcript: 'a test sentence', fallback: false }`, and `data.fallback: 'yes'` gives `fallback: false`.
- The existing `.resolves.toBe('a test sentence')` lines become
  `.resolves.toEqual({ transcript: 'a test sentence', fallback: false })`. The first test's URL equality still pins that
  no `fallback` is sent without options. In `cableHost.spec.ts`, `'Eval words'` becomes
  `toEqual({ transcript: 'Eval words', fallback: false })`.

`cableSession.spec.ts`, in `describe('an empty transcript of a recording the gate heard')`:
- `speak(answers, pcm = quietVoice(), offered = false)`: its fake answers `{ transcript: answers.shift() ?? '', fallback: offered }`
  and records each call's fifth argument in `asked`. Move the inline loud voice to a `loudVoice()` helper beside
  `quietVoice()`.
- `with a fallback offered, a recording that went up as it came is transcribed once more by the fallback, and its words go to the agent`:
  `speak(['', 'xin chào'], loudVoice(), true)`. `told` is one `voice.transcript` with `text: 'xin chào'` and `agentId: 'a1'`.
  `transcribe` is called twice, `asked[1]` equals `{ fallback: true }`, `handed[1].equals(pcm)` is true,
  `host.sendTurn` is called once with `('a1', 'xin chào', undefined, TELL)`, the lines contain
  `'cable: voice retry · transcript=8'`, and no line contains `xin`.
- `with a fallback offered, a raised recording asks for it, sent unraised`: `speak(['', 'xin chào'], quietVoice(), true)`.
  `handed[0]` is not equal to `pcm`, `handed[1]` equals it, and `asked[1]` equals `{ fallback: true }`.
- `with a fallback offered, a recording the gate heard nothing in is not sent again`: `speak(['', 'xin chào'], Buffer.alloc(38_400), true)`.
  `told` is `[{ t: 'voice.error', message: "Didn't catch that", uploadId: 'reply' }]`, `transcribe` is called once, and no
  `cable: voice retry` line appears.
- In the existing `is transcribed once more…` (raised, none offered): `asked[1]` is `undefined`.

Then move every `CableHost` fake to the new answer, with a helper per spec file
(`const said = (transcript: string, fallback = false) => ({ transcript, fallback })`): about 44 in
`cableSession.spec.ts` (`makeHost`'s default and each `transcribe` override, `Promise<string>` → `Promise<Transcription>`),
`talk()` and its overrides in `cableVoice.spec.ts`, 3 in `cableFleet.spec.ts`, and 1 in `serialWindows.spec.ts`.
`npm run typecheck` lists any left over.

- [ ] **Step 2: Run them and see them fail**

Run: `cd <wt>/cli && export PATH="$HOME/.local/node22/bin:$PATH" && HARNESS_TEST_WORKERS=4 npx vitest run src/cable/cableVoice.spec.ts src/cable/cableSession.spec.ts`
Expected: FAIL. The URL has no `&fallback=1`, the host returns a string, and the loud clip is not sent again.

- [ ] **Step 3: Implement** per the Interfaces. Remove Task 4's bridge. Update the `CableHost.transcribe` doc: `options.fallback`
asks the backend for its fallback transcriber, and the answer says whether one exists for this language. Update the
comment above `answerVoice`'s `retry`: sent once more when it went up raised (#5173) or when the answer offered the
backend's fallback (#5574). The condition and the `voice retry · …` line stay.

- [ ] **Step 4: Run the specs, the gates these files need, and typecheck**

```bash
cd <wt>/cli && export PATH="$HOME/.local/node22/bin:$PATH" && HARNESS_TEST_WORKERS=4 npx vitest run src/cable/voiceSegments.spec.ts src/cable/cableVoice.spec.ts src/cable/cableHost.spec.ts src/cable/cableSession.spec.ts src/cable/cableFleet.spec.ts src/cable/serialWindows.spec.ts \
 && HARNESS_TEST_WORKERS=4 npm run test:core && npx vitest run src/cable/serial.real.spec.ts --maxWorkers=1 && npm run typecheck
```
Expected: all pass. `test:core` is needed because `cableVoice.spec.ts` and `cableHost.spec.ts` are in
`architecture.coreSpecs.txt`, and `cli-serial` because `serialWindows.spec.ts` matches its paths. Typecheck is clean.

- [ ] **Step 5: Commit**

```bash
git -C <wt> add cli/src/cable/cableHost.ts cli/src/cable/cableSession.ts cli/src/cable/cableVoice.spec.ts cli/src/cable/cableSession.spec.ts cli/src/cable/cableHost.spec.ts cli/src/cable/cableFleet.spec.ts cli/src/cable/serialWindows.spec.ts
git -C <wt> commit -m "Dial voice: the daemon asks with fallback=1 and reads whether the backend offers a fallback (#5574)" -m "<trailers>"
```

---

## Verification

**Local gates** (`python3 scripts/local-checks.py --list` over the branch's paths):
- `cli-core`: `npm run test:core` in `cli/` on macOS (selected by `cableVoice.spec.ts` and `cableHost.spec.ts`).
- `cli-serial`: `npx vitest run src/cable/serial.real.spec.ts --maxWorkers=1` in `cli/` on macOS (selected by
  `serialWindows.spec.ts`).
- No other local gate is required. No backend path selects one.

**What PR CI does not run** ([the table](../../validation-and-release.md#what-pr-ci-does-not-run)):
- CLI per-file coverage gates: `test:core` (above). None of the others applies: no `src/core/`, `src/services/` or
  `src/harnessd/` file changes.
- CLI serial specs: `cli-serial` (above).
- The full CLI end-to-end suite: one run of **Actions → CLI end to end → Run workflow** on the branch. The dial's voice is
  a user-facing flow, and `e2e/dialPaneFollow.e2e.ts` drives it through `e2e/harness/fakeBackend.ts`, whose answer has no
  `fallback` field. That is the "new daemon, old backend" shape, and it must still send exactly one
  `POST /api/voice/stt?lang=en`.
- The others (guest, Desktop, device app, OS, VS Code, Codex hook trust): none, because no file in their area changes.

**PR CI will run** backend-desk and backend-integration, the CLI suites, and windows-e2e on x64 (`cli/src/cable/`) and also
on arm64, because `serialWindows.spec.ts` has `Windows` in its name. A lockfile change also blocks reuse of earlier
results. Expect the arm64 time; it is not an extra run.

**End-to-end checks:**
1. The build ships the protos. Task 1's test builds with the real `build.mjs` and loads the client from the built path.
   `Dockerfile.k8s` copies `dist/` whole, so no Docker build is needed. On the Mac Studio, after Task 1:
   `npm run build && ls dist/lib/riva/riva/proto` lists the three files.
2. Old and new mix. Covered by tests: the backend answers an old daemon's upload (no `fallback=1`) from Deepgram (Task 3).
   A new daemon reads a missing field as `false` (Task 5, and the e2e run above).
3. The real NVIDIA call, before deploy: **needs Diego**, as the key holder, on his Mac. From `<wt>/backend` after Task 2,
   with two short 16 kHz mono WAVs, one Vietnamese and one English (for example
   `say -v Linh -o vi.wav --file-format=WAVE --data-format=LEI16@16000 "Xin chào, hôm nay trời đẹp quá"`; `wavPcm` reads
   past macOS's `FLLR` chunk):
   ```bash
   read -rs NVIDIA_API_KEY && export NVIDIA_API_KEY HARNESS_BILLING_ENABLED=false && npx tsx -e '
   const { readFile } = await import("node:fs/promises"); const { transcribeWithParakeet } = await import("./src/lib/parakeet.ts")
   for (const [file, lang] of [["vi.wav", "vi"], ["en.wav", "en"]]) {
     const r = await transcribeWithParakeet(await readFile(file), lang); console.log(lang, r.outcome, r.status ?? "", r.ms, r.transcript) }'
   ```
   He should see `vi text …` and `en text …` with his words. `failed NOT_FOUND` means a wrong function id, and
   `failed INVALID_ARGUMENT` a refused language code (see open question 2).
4. Hot path numbers for the PR body: the Deepgram path gains one in-memory table lookup and a boolean in the answer, so
   no measurable change. The fallback's own time is the `ms` on its log line.

**PR body:** name the secret `NVIDIA_API_KEY`, which deploy sets in the same place as `DEEPGRAM_API_KEY` (Diego sets it
in Ken's window). Also list the Riva commit SHA and the four sha256 sums, the platforms (backend: Linux k8s; CLI: macOS,
Windows and Linux, which add a query flag and read a field), the red-then-green runs per task, and the gates above.

## Decisions (comment 7795321946)

1. **Refund:** a `failed` or `timeout` fallback releases the reservation; `text` and `empty` commit it (Task 3).
2. **The first real call** is in production after the deploy. The builder watches the first `voice-stt fallback`
   lines and posts their outcome and ms on #5574 (never the text), and says at once if the first is `NOT_FOUND` or an
   auth error (`UNAUTHENTICATED`, `PERMISSION_DENIED`). Check 3 in Verification is not run before the deploy.
3. After the final review (M2): a failed or timed-out fallback falls through to Deepgram for the same upload; the Global
   Constraints' and Task 3's "answers 200 with no words / releases" text is superseded by this.
