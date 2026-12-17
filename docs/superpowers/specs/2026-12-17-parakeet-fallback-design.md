# Parakeet as the fallback on an empty Deepgram answer (#5574)

> Replaced (12-17, Diego, #5574 7801633787, 7802429220 and 7802670479): the fallback is gpt-4o-transcribe through
> OpenRouter, sent the clip with its silent edges trimmed; see #5574 7801676039.

## Why

Diego's Vietnamese voice turns on the Pro sometimes end with "Didn't catch that". The audio reaches Deepgram whole, and
Deepgram (nova-2, `vi`) answers HTTP 200 with an empty transcript. That was about 4 of 40 heard vi turns in the log
since 12-15, two of them in a row at 12-17 03:24Z. Diego chose NVIDIA's Parakeet as the fallback: "neu deepgram tra ve
rong thi goi qua parakeet neu parakeet support ngon ngu do". NVIDIA has a Vietnamese model of its own,
`parakeet-ctc-0.6b-vi`.

Decisions so far, on #5574:
- the design: comment 7794452289;
- the go, option A, NVIDIA's hosted API: comment 7794864733;
- the gRPC client, option 1: comment 7794895906.

## Goals

- A heard, single-segment clip in any language a hosted Parakeet model serves, which Deepgram answers with no words,
  gets one more try by Parakeet before the dial says "Didn't catch that".
- The outcome of every fallback is logged as numbers only: model, lang, ms, chars, outcome. Never the text.
- No key, a failure or a timeout changes nothing the person sees: the upload goes on to Deepgram. Today only a raised
  clip gets a retry, and for it that is the unraised Deepgram retry it would have had. For an unraised clip it repeats
  the request Deepgram already answered empty: a known cost, paid only while Parakeet fails, and seen as the fallback
  line's `status`.

## Non-goals

- A language no hosted Parakeet model serves (ja today): no call.
- A fallback for Cursor's voice route or the Wi-Fi device's PCM path (`lib/deepgram.ts`).
- A self-hosted Parakeet (option B), and any Python.
- A Gemini fallback. It can invent a sentence on noise, and a voice turn goes straight to an agent as an instruction.

## Anti-goals

- No words the person did not say reach an agent. A fallback is tried only for speech the dial's own gate heard.
- The key appears nowhere but the backend's secret: not in the repo, a log, an error, the PR or a response.
- No second Deepgram call where today there is none (#5340: an unraised clip sent again is the same request).

## Constraints

- **The hosted API.** NVIDIA's build.nvidia.com API runs under its API Trial Service Terms. Diego takes them: the Pro
  is in trial use and Parakeet is only the fallback.
- **The call.** It is gRPC only, at `grpc.nvcf.nvidia.com:443`. Each function serves one call (the real calls of 12-17):
  the vi function only `riva.asr.RivaSpeechRecognition/StreamingRecognize` (unary `Recognize` is `INVALID_ARGUMENT`),
  the European one only unary `Recognize`. The row names its call.
  - TLS, with metadata `function-id` and `authorization: Bearer <NVIDIA_API_KEY>`.
  - `RecognitionConfig`: `encoding=LINEAR_PCM`, `sample_rate_hertz` from the WAV header, `language_code` from the table's row,
    `max_alternatives=1`, `enable_automatic_punctuation=true`, `audio_channel_count=1`.
  - The audio is the WAV's PCM data. Streaming sends `streaming_config` (that config, `interim_results=false`) first,
    then the PCM in messages of at most 32 KB, and joins the final results as unary joins its results.
  - Each model's function id is in the table, as NVIDIA's API pages show it. NVIDIA can change
    it, so it lives in the table, and a `NOT_FOUND` status is logged as such.
  - The first shipped table, with codes and calls from NVIDIA's pages, failed on the real calls of 12-17: vi needs
    streaming, and the European function refuses `en-US` but takes `en`. The table below is from those calls.
- **Rule 9.** TypeScript only. The client is `@grpc/grpc-js` with `@grpc/proto-loader` (the leader's pick 1), and
  NVIDIA's MIT proto files are vendored under `backend/src/lib/riva/`: `riva_asr.proto`, `riva_audio.proto`,
  `riva_common.proto` from `nvidia-riva/common`, with their license.
- **The key.** It comes from one backend secret, `NVIDIA_API_KEY`, optional in `config/env.ts`. With no key the
  fallback is off, and the backend logs that once at start.
- **Bounds.**
  - One Parakeet call per upload. Its deadline is 5 s plus 250 ms a second of audio, so 20 s for the longest clip,
    60 s: on 12-17 the vi stream took 7.2-7.7 s for a 55.9 s clip and timed out twice at a fixed 5 s.
  - On a slow uplink the daemon's retry window (`VOICE_RETRY_BY_MS`) can end before a 20 s Parakeet deadline leaves
    time for the route's Deepgram attempt; the retry then ends "timed out". Accepted: a 5 s deadline simply failed long
    vi clips.
  - At most one fallback upload per voice turn: the daemon's existing single retry.
  - The route's per-user rate limit and the daily voice quota hold as they do today. The retry is its own upload and is
    charged as the retry is today.
- **Old and new.** An old daemon never sends `fallback=1` and ignores the new response field. A new daemon against an
  old backend never sees the field and behaves as today.

## Approaches

1. **The daemon's retry carries `fallback=1` (chosen; the leader's go).** The backend's first answer says whether a
   fallback exists for its language. On an empty, heard, single-segment answer, the daemon's one retry asks for it.
   - It reuses the retry that exists, and the daemon keeps the knowledge of `heard`.
   - It costs a second upload, about 0.65 s at 03:24Z.
2. **The fallback inside the first request.** The daemon adds `heard=1` to a single-segment upload, and the backend
   calls Parakeet right after an empty Deepgram answer.
   - It saves the second upload and the second quota charge.
   - It was not chosen: the go names the retry, and the retry path is already measured and logged. Worth a later look
     if the second upload proves slow.
3. **The backend tries Parakeet on every empty answer.** Rejected: the backend cannot tell silence from missed speech.
   It would spend trial calls on silence and risk words on noise.

## The design

### The backend (`backend/`)

- **`lib/parakeet.ts`** (new): `PARAKEET_MODELS`, the table, one row per hosted model (decided: comment 7795004776),
  each with its function id and a `language_code` per dial language:

  | Model (hosted) | Function id | Call | Languages → `language_code` | Source |
  |---|---|---|---|---|
  | `parakeet-ctc-0.6b-vi` | `f3dff2bb-99f9-403d-a5f1-f574a757deb0` | streaming | vi → `vi-VN` (`vi` is refused) | build.nvidia.com/nvidia/parakeet-ctc-0_6b-vi/api |
  | `parakeet-tdt-0.6b` (25 European languages) | `2b940e91-a70e-4483-a958-d50408b96589` | unary | en → `en`, de → `de`, fr → `fr`, es → `es`, it → `it` (short codes; `en-US` is refused) | build.nvidia.com/nvidia/parakeet-tdt-0_6b/api |

  - **ja:** no hosted Parakeet function was found (the Japanese model is on Hugging Face only), so it gets no row: no
    call, and "Didn't catch that".
  - **Verification:** the ids were read from NVIDIA's API pages; the calls and codes are from the real calls of 12-17
    (#5574). A wrong id logs `status=NOT_FOUND`, and a refused code logs
    `status=INVALID_ARGUMENT`, on the fallback line.
  - `parakeetFallback(lang)`: whether a row exists and a key is set.
  - `transcribeWithParakeet(audio: Buffer, lang)`: reads the WAV's rate and its PCM data, then makes one call, the
    row's `Recognize` or `StreamingRecognize`, with a deadline of 5 s plus 250 ms a second of audio. It returns
    `{ transcript, outcome, ms, status? }`.
    - `outcome` is `text`, `empty`, `timeout` or `failed`. `status` is the gRPC status name, for example `NOT_FOUND`
      or `UNAUTHENTICATED`, or a fixed name for a failure outside the call, never an error's message: `AUDIO` (a WAV
      with no whole 16-bit mono sample), `CLIENT` (the client, its credentials or its metadata could not be made, for
      example a key with illegal characters) or `RESPONSE` (the answer could not be read).
    - It never throws, and the transcript is trimmed. `NVIDIA_API_KEY` is trimmed where it is read.
    - The gRPC client, its TLS credentials included, is created on the first call, never at import, and reused. Its
      idle timeout is 5 min, not grpc-js's 30, since a NAT may drop a quiet connection sooner.
- **`routes/voice.ts`:**
  - Reads `fallback` from the query; only `1` counts.
  - **With `fallback=1`, `parakeetFallback(lang)` and a clip of at most 60 s (the daemon's segment):** calls
    `transcribeWithParakeet` instead of Deepgram.
    - Logs `voice-stt fallback { user, model, lang, ms, chars, outcome, status? }`.
    - On `text` or `empty`, answers `{ transcript, lang }`. On `failed` or `timeout`, the same upload goes on to
      Deepgram as any other, so a raised clip's unraised retry (#5173) still finds the words when Parakeet is down.
      After that fall-through, the plain `voice-stt` line's `sttMs` and the Server-Timing `stt` include Parakeet's
      wait; the fallback line's `ms` is Parakeet's part.
    - The quota commit, its release and the usage counting are as on the Deepgram path.
  - **Otherwise:** Deepgram, as today.
  - **Every success answer** gains `fallback: boolean`, from `parakeetFallback(lang)`, which says whether an empty
    answer here can be retried with `fallback=1`.
- **`config/env.ts`:** `NVIDIA_API_KEY`, optional.
  - The once-at-start line (`parakeet fallback off: no NVIDIA_API_KEY`) is written where the voice routes register.
  - The PR body names the secret and where deploy sets it: the same place as `DEEPGRAM_API_KEY`.
- **`package.json`:** `@grpc/grpc-js` and `@grpc/proto-loader`, pinned in `package-lock.json` and `pnpm-lock.yaml`,
  whichever the backend keeps.
- **The protos ship.** `backend/build.mjs` compiles only `.ts`, and `Dockerfile.k8s` ships only `dist/`. Without a
  step for them, the vendored `.proto` files would not be in the image, and the first real call would fail.
  - The build copies `src/lib/riva/*.proto` into `dist/lib/riva/`.
  - A test loads the service definition from the path the built code reads.

### The daemon (`cli/`)

- **`cable/cableHost.ts` `transcribe`:**
  - Takes an optional `{ fallback?: boolean }`. With it, the URL gains `&fallback=1`.
  - Returns `{ transcript, fallback }`, where `fallback` is the answer's `fallback === true`. The type changes in
    `cableSession.ts`'s host interface and in its one caller.
- **`cable/voiceSegments.ts`:**
  - Keeps the recording as the dial sent it for every single-segment recording, not only a raised one.
  - Records whether the one answer offered a fallback.
  - `again(ms)` sends, once, when the recording went up raised (as today) or when the answer offered a fallback. With
    a fallback offered it asks with `fallback: true`, sending the dial's own audio, unraised.
  - **A raised clip in a language with a row (my call):** its one retry goes to Parakeet, unraised, instead of to Deepgram unraised as today.
    - It still sends the audio unraised, which is #5173's point: a raise that hurt cannot miss twice.
    - It gives Deepgram's empty answer to a different model rather than to the same one again.
    - One retry per turn, and `VOICE_RETRY_BY_MS`, stay as they are.
  - Otherwise it returns undefined: several segments, unraised with no fallback, a second call, or no time left.
- **`cable/cableSession.ts`:** the existing rule stands: retry only when the transcript is empty and `level.heard`.
  Its `voice retry · …` line stays.

### Tests (red, then green)

- **Backend, `lib/parakeet.test.ts`**, with a fake gRPC server on localhost, or the client's call stubbed:
  - the WAV's PCM, `vi-VN`, the rate from the header, the two metadata keys and the function id are sent, and the
    text comes back;
  - the deadline gives `timeout`, and it grows with the clip, for both calls;
  - a gRPC error gives `failed` with its status name;
  - an empty result gives `empty`;
  - no key gives `parakeetFallback` false and no call.
- **Backend, `routes/voice` spec:**
  - `fallback=1` with vi calls Parakeet and not Deepgram, and logs the line with exactly its fields, none of them text;
  - `fallback=1` with a language not in the table goes to Deepgram;
  - no `fallback` goes to Deepgram;
  - the success answer carries `fallback` true for vi and for en (a non-vi row) with a key, false for ja and with no
    key;
  - `fallback=1` with en calls the European model (the non-vi row, red then green); `lib/parakeet.test.ts` pins its
    unary call with `en`, and vi's streaming call with `vi-VN`;
  - a Parakeet failure or timeout goes on to Deepgram, whose words answer; an empty Parakeet answer does not;
  - the quota is committed.
- **CLI, `voiceSegments.spec`:**
  - an unraised single segment with a fallback offered: `again` sends once, with `fallback: true`;
  - a raised single segment with a fallback offered: `again` sends once, unraised, with `fallback: true`;
  - unraised with none offered: undefined;
  - raised: sends, as today;
  - several segments: undefined.
- **CLI, `cableHost` spec:** `fallback: true` adds `&fallback=1`, and the answer's `fallback` is read.
- **CLI, `cableSession.spec`:**
  - empty, heard, vi with a fallback offered: one retry, and its words go to the agent;
  - `heard=0`: no retry.

### Platforms and release

- Backend: deploys through the PM in Ken's window, and Diego sets `NVIDIA_API_KEY` then.
- CLI: the next CLI release.
- The two ship in either order.

## Design (docs/feature-design-rules.md)

1. **Growth:** nothing is stored. The answer and the log line are all that remain, and the log line holds no text.
2. **Concurrency:** one gRPC client per backend process, reused across calls. Each call is independent, and nothing is
   locked.
3. **Read cost:**
   - Sent: one WAV's PCM per fallback, at most 60 s, so 1.92 MB at 16 kHz, because only a single-segment recording
     gets a retry.
   - Loaded: the same buffer the route already holds.
4. **Scale:**
   - A fallback is at most one call for each heard, empty turn in a language with a row: about 1 in 10 vi turns today.
   - At 10x, the trial API's limit is unknown (NVIDIA doesn't publish it). The metric that warns first is the fallback
     line's `outcome=failed` with `status=RESOURCE_EXHAUSTED`.
5. **Compatibility:**
   - An old daemon never sends `fallback=1` and ignores the `fallback` field.
   - A new daemon against an old backend sees no field and keeps today's retry.
   - A rolling deploy mixes both safely.
6. **Migration and rollback:**
   - No data and no migration.
   - Rolling back the backend drops the field, and new daemons go back to today's behavior.
   - Rolling back the CLI leaves the field unread.
7. **Audience:**
   - The route checks sign-in as today.
   - Every account's heard, empty clip in a language with a row goes to one more third party, NVIDIA, under its API Trial Service Terms (see
     Audience): its PCM, its rate and its `language_code`, never an account id.
   - The transcript goes back only to the caller and is never logged.
8. **Identity:** the backend calls NVIDIA with Diego's `NVIDIA_API_KEY`, one service key, never a person's login. A
   person cannot pass a key.
9. **Failure:**
   - No key: the start line, the fallback off, and the field `false`.
   - A NVIDIA error or timeout: the fallback line names the outcome and the status, and Deepgram answers the upload, as
     it would have with no fallback.
   - A changed function id: `status=NOT_FOUND` on every fallback line.
10. **Platforms:** the backend (Linux, k8s) and the CLI daemon on macOS, Windows and Linux, which only add a query flag
    and read a field.

## Audience (decided: comment 7794990014)

- **Every account:** the fallback runs for every account's heard, empty turn in a language with a row. Diego: "minh chi dung fallback thoi,
  nen ko co van de j dau, mo cho tat ca di". An earlier pick of listed accounts only (7794960532) is replaced.
- **What goes to NVIDIA:** the clip's PCM, its sample rate and the row's `language_code`. No account id, no transcript, no other field.
- **The switch:** the key alone turns it on. With no key the fallback is off, logged once at start (no ids).

## Left to the builder

- Stubbing the gRPC client in tests or running a real local gRPC server.
- Where the WAV parsing for the rate and the data offset lives. `lib/wav.ts` already reads the header.
- The exact once-at-start log line's place.
