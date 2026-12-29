# Pro: streaming voice (#5666) — plan

Design: [2026-12-18-pro-voice-stream-design.md](2026-12-18-pro-voice-stream-design.md).
Status: **draft for Diego's sign-off. No code until he approves.**

## How the plan is organised

- Three pull requests, in order: backend, daemon, Pro firmware.
- Each is safe alone, and each merges only after real calls posted with ms.
- Every task is red-then-green: the failing test first, at the layer where the behaviour lives.
- No fixed sleeps. Fake timers and local fake servers instead.

| PR | Safe alone because |
|---|---|
| 1. Backend: `/api/voice-stream-ws` | Nobody calls the route until PR 2 ships. The pre-recorded route and the Wi-Fi path are untouched. |
| 2. Daemon: `VoiceStream` + `voice.partial` | It takes the stream only on a hello with `voiceStream:"v1"` and `board:"pro"`, which no released firmware sends. Round dial and Max are pinned by tests. |
| 3. Pro firmware: hello flag + live text | An old daemon ignores the flag, so the Pro keeps today's flow and today's screen. The Max build sets the flag off. |

**Before PR 1's real calls:** a Deepgram key on the Mac Studio, for the pre-merge real calls only. Read from `~/.config/dial-stt/keys.env` as `DEEPGRAM_API_KEY`; never printed, logged or committed. Asked of Diego through Diego-lead, one card.

**Gates:**
- `HARNESS_TEST_WORKERS=4`.
- Backend: `npm test -- <files>` plus the backend CI checks.
- Daemon: `npm run typecheck`, the touched suites, `npm run test:core` on Node 24 (receipt in the PR), `scripts/local-checks.py --run`.
- Firmware: the host tests, `pod_render` goldens, an `idf.py build` for the Pro and the Max.

## PR 1: backend `/api/voice-stream-ws`

**Files:**
- `backend/src/lib/deepgramLive.ts` (new): the live client.
- `backend/src/lib/voiceStreamWs.ts` (new): the socket handler.
- `backend/src/lib/deepgramListen.ts`: a `wss` variant of the URL builder, the same params code.
- `backend/src/lib/wsServer.ts`: a `voiceStream` entry in `WS_LIMITS` (16 KB).
- `backend/src/server.ts`: one route in the upgrade router.

**Tasks:**

1. **The live model is nova-3 for every language** (Diego-lead 12-18). `deepgramWav.ts` is not touched: pre-recorded `vi` stays nova-2.
2. **Live URL.**
   - Test: `deepgramLiveUrl({lang:'vi', sr:16000})` carries `wss://api.deepgram.com/v1/listen`, `model=nova-3`, `language=vi`, `encoding=linear16`, `sample_rate=16000`, `channels=1`, `interim_results=true`, `punctuate=true`, `smart_format=false`, `endpointing=300`, `mip_opt_out=true`.
   - The URL holds no key.
3. **`deepgramLive` against a fake Deepgram** (a local `ws` server in the test).
   - It sends `Authorization: Token` on the upgrade.
   - It forwards binary chunks unchanged.
   - It maps `Results` to `{partial, final, start, end, text}`.
   - KeepAlive is sent every 5 s with no audio (fake timers).
   - `finalize()` sends `Finalize`, waits for `from_finalize`, then sends `CloseStream`.
   - Open timeout 3 s gives `UPSTREAM_FAILED`. Finalize timeout 2 s gives a partial `done`.
   - `bufferedAmount` over 256 KB gives `UPSTREAM_SLOW`.
   - Result text over 4 KB is cut.
4. **Auth and refusals before the upgrade.**
   - No token or a bad token gives 401.
   - The rate limit is shared with `/api/voice/stt`: the same limiter name, so 6 posts plus 5 streams in a minute makes the 11th a 429.
   - Quota at 0 gives `DAILY_VOICE_LIMIT_REACHED` with `resetAt`.
   - A quota service error gives `VOICE_QUOTA_UNAVAILABLE`.
5. **The relay:** `ready`, then `partial…`, then `finalize`, then `done {text, ms}`, with the joined final text.
   - `close` from the client closes Deepgram and charges nothing.
   - 15 s without audio closes the stream.
   - Over 615 s of audio gives `TOO_LONG`.
   - `maxPayload` over 16 KB closes.
6. **Metering:**
   - First, a test for a new `voiceQuota.snapshotForUser`: the remaining ms of the account bucket `reserveForUser` charges, checked against reserving in the same bucket.
   - A whole `done` (with text or empty) calls `reserveForUser(…, 'stream-'+id, exactMs)`, then `commit`, then `recordVoiceUsage` (dial surface). This happens once.
   - An error, a `close` before `done`, or a partial `done` charges nothing.
   - Mid-stream, audio past the snapshot's remaining ms gives `DAILY_VOICE_LIMIT_REACHED`, then a close.
   - A reserve refused at `done` still sends `done`, charges nothing, and logs `outcome:"quota_race"`.
7. **Logs:**
   - One `voice-stream {…}` line per stream, with exactly the fields in design §7.
   - A test asserts no `text` field and no transcript in any logged object.
   - Start line: `voice stream off: no DEEPGRAM_API_KEY`. The route then refuses with 503.

**Real calls before merge** (team rule):
- A script, kept in the scratchpad and never committed, runs `deepgramLive` with the real key.
- It uses the invented `say` clips from #5574 (`scratchpad/nvcf/`), paced at real time in 32 ms chunks.
- Calls:
  - vi short (~3 s) and long (~30 s), nova-3, with nova-2 live on the same clips for comparison (a scratch URL override, not product code);
  - en short and long, nova-3.
- Post per call: model, outcome, `firstPartialMs`, partial count, `finalizeMs`, word match, inserted words. No text.
- **Count empty or short vi finals, nova-3 against nova-2, on the same clips.** Include the quiet and paused clips from #5574 (`vipause*`, `vi_hum4`, `co_tap`). If nova-3 empties more, stop and post before merge.
- **Also measure the finalize round trip from the Mac Studio.** If it is over 500 ms here, stop and tell Diego-lead before PR 2 (design §9.2).

**Platforms:** backend only (Linux containers). Deploy by the PM; the route is unused until PR 2.

## PR 2: daemon `VoiceStream` and `voice.partial`

**Files:**
- `cli/src/cable/voiceStream.ts` (new).
- `cli/src/cable/voiceSegments.ts`: export the `VoiceTurn` interface and the meter `level()` uses, so `VoiceStream` meters the same way. Types and a move only.
- `cli/src/cable/cableSession.ts`:
  - the capability;
  - the branch in `voice.begin`;
  - `voice.partial` coalescing;
  - the stream log line.
- `cli/src/cable/cableHost.ts`: the stream URL, derived from the backend base, plus a component constant. **Not** `config/env.ts`, which is a core file.
- The cable frame doc.
- Nothing in `cli/src/core/`.

**Tasks:**

1. **Split pinned first.** These tests stay green before and after the change:
   - A round-dial hello (no `board`), then `voice.begin`, builds `VoiceSegments`.
   - A Max hello (`board:'max'`, with or without `voiceStream:'v1'`) builds `VoiceSegments`.
   - A Pro hello without `voiceStream` builds `VoiceSegments`.
2. **Capability.**
   - A Pro hello with `voiceStream:'v1'` sets it.
   - `resetCapabilities()` clears it.
   - `capabilitiesNamed()` lists it.
   - A turn with `agentId`, and a routed turn (no `agentId`), build `VoiceStream`.
   - A Reply turn (`replyId`) builds `VoiceSegments`. So do form, search, draft, question, carry and selection turns.
3. **`VoiceStream`, against a fake backend `ws` server:**
   - The socket opens at construction, with the token as subprotocol and `lang`/`sr`/env in the query.
   - A 401 at the upgrade takes a forced fresh token and connects once more.
   - Chunks before `ready` queue and flush in order.
   - `level()` equals `VoiceSegments.level()` on the same PCM for `peak`/`rms`/`clip`/`heard`/`voice`/`floor`, with `gain` 0.
   - `finish()` sends `finalize` and resolves with `done.text`, with a 2.5 s deadline.
   - `abort()` sends `close` and closes.
   - Confirmed segments join with a space, none for `ja`.
4. **`voice.partial`:**
   - One frame per change, at most one per 200 ms (fake timers).
   - `n` increases. Each frame carries the session's `seq` like every frame to a Pro.
   - `text` is NFC, at most 400 UTF-8 bytes, cut at a word from the front, with `cut` set. Vietnamese and emoji cases are covered.
   - `stable` is in UTF-8 bytes, on a character boundary.
   - `state:"batch"` is sent once on a takeover.
   - Partials keep flowing between `voice.end` and the final. None after `voice.transcript` or `voice.error`, or after an abort.
5. **Failures**, one test per row of design §5.4:
   - open refused or timed out;
   - mid-turn drop;
   - `error` frame;
   - finalize timeout;
   - partial `done`;
   - empty `done` with heard speech, which leads to `again()` with `{fallback:true}` on the kept clip;
   - empty `done` with gate-silent audio, which leads to "Didn't catch that" with no retry;
   - quota and rate codes, which lead to `voice.error` with no batch retry;
   - cable drop, which leads to abort and no text sent.

   For each, assert:
   - the agent receives the text exactly once (or not at all);
   - the daemon sent `close` before the batch path started, and ignored later frames from that socket;
   - the batch path got the audio from the last confirmed word's offset (the whole clip when none), and the chunks after it as they came;
   - the final text is the confirmed text joined with the batch text;
   - the log line's `end=`.
   - Also: a takeover late in a 10-minute clip posts only the tail (one segment), not the whole clip.
6. **Bounds.** The kept clip stops at `VOICE_MAX_BYTES`, the same cap and log as today.
7. **Log line:** `cable: voice stream …` exactly as in design §7. A test asserts no text in it.

**Real calls before merge:**
- Against production, after PR 1 is deployed.
- A scratch script drives `VoiceStream` through the CLI's real auth, feeding the same invented clips at real time.
- Calls: vi and en, short and long.
- Post per call: `open`, `first`, `lag` p50, `final`, `end`. Plus the same through today's `VoiceSegments` for the before/after.

**Platforms:** the daemon on macOS, Linux and Windows. The stream is pure Node `ws`, with no platform code. Tests run in CI on all three; the real calls run on the Mac Studio. Release: CLI, by the PM.

## PR 3: Pro firmware, flag and live text

**Files:**
- `devices/harness-pro/firmware/main/cable/pro_cable.c`:
  - the hello flag behind `CABLE_HELLO_VOICE_STREAM`;
  - `voice.partial`;
  - reading `voice.transcript`'s `text`.
- `devices/harness-max/firmware/main/CMakeLists.txt`: `CABLE_HELLO_VOICE_STREAM=0`.
- `devices/harness-max/firmware/main/max_app.c`: the Max's side of any new `pro_app_*` call (the Max compiles `pro_cable.c` and the pod model). It does nothing: the Max never gets a partial.
- `main/pod/home/ph_talk.c` and the pod model: the live text, finalizing and grey states.
- `test/pod_render.c`: the new screens.
- `devices/harness-pro/docs/cable.md`.

**Tasks:**

1. **Hello.**
   - Host test: the Pro's hello carries `voiceStream:"v1"`.
   - A build with `CABLE_HELLO_VOICE_STREAM=0` does not.
   - An `idf.py build` of the Max, with a `strings` check of the image, shows no `voiceStream`.
2. **`voice.partial` handling** (host tests):
   - A wrong `uploadId` is dropped.
   - `n` ≤ last is dropped.
   - Text over 512 bytes is cut safely.
   - Bad UTF-8 is cut at the last whole character.
   - Outside Talk, the message is dropped.
   - `stable` past the end is clamped.
   - `state:"batch"` greys the unconfirmed words.
3. **Screens** (pod_render goldens, matching the approved mockup PNGs):
   - `talk:fw:live1`, `live3`, `livelong`, `livevi`, `finalizing`, `fallback`;
   - wave variants;
   - `listen` unchanged from today's golden.
4. **Final text, then sent.** On `voice.transcript` the screen shows its `text` in ink for 400 ms, then today's sent scene. Host test with the fake clock.
5. **Frame budget.** On the device, the `pro: frames` line during a 30 s live turn shows `frame_max_us` within today's band and `gap_max_ms` under 100. Posted in the PR, with the count of `resync`s per voice turn.

**Device check:**
- A flash of Diego's Pro, with Diego-lead's go before any daemon stop, and the chip id checked.
- Real turns, vi and en, short (~3 s) and long (~30 s).
- Post per turn: first-text ms, final ms (the daemon's stream line), `end=`, the fallback rate over the session.
- Also: one cable unplug mid-turn, one Wi-Fi off mid-turn (stream failure, so the batch path), one quota refusal if a test account allows.

**Release:** the Pro firmware upload on the Mac Studio (Diego logs gcloud in when rung, through Diego-lead). The Max build is unchanged.

## After the three

- A day of use on Diego's Pro.
- Read the daemon's stream lines: final p50/p90 against the 1,517/2,091 ms before, word lag, and the fallback rate.
- Post on #5666 and close it with the final report.
