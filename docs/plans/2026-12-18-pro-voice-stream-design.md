# Pro: streaming voice, words while you speak (#5666) — design

Status: **draft for Diego's sign-off. No code until he approves.**
Mockup: `mockup/pro-voice-stream/index.html` (git-ignored, on the Mac Studio).

## 1. Why

Diego wants the Pro's voice to feel like ChatGPT's Live Dictation and Claude Code's `/voice`:

- the words appear while he speaks;
- the turn is final about half a second after he stops.

Today nothing shows while he talks. After the tap that stops, the screen waits a median of 1.5 s for the text.

## 2. Today, measured (the "before")

**What happens today:**
- The Pro already streams its mic to the daemon while he talks: 16 kHz mono 16-bit PCM in 1 KB (32 ms) cable frames. `pro_recorder.c` is the sender and `pro_rec` logs `produced=delivered`.
- The daemon cuts the audio into segments of about 60 s (`voiceSegments.ts`).
- At `voice.end` it posts the last segment as one WAV to `POST /api/voice/stt`.
- The backend calls Deepgram's pre-recorded API.
- The daemon answers the Pro once, with `voice.transcript` or `voice.error`.

**Where the data came from:**
- The window is the daemon's dial logs, 12-11 to 12-18, on the five Pros that left logs on the Mac Studio.
- The span starts at the daemon's `voice N s → stt` line, logged at `voice.end`, which is the stop.
- It ends at its `voice turn …` line, logged when the transcript is ready and before routing and `sendTurn`.
- Only clips whose transcript had text are counted.
- The span is "stop → text ready". Routing and delivery to the pane come after it, in both flows alike, and §6's target uses this same span.

**Since 12-16** (the current backend path, n = 21):

| Clip length | n | Stop → text, p50 | p90 | max |
|---|---|---|---|---|
| 2–5 s | 7 | 1,376 ms | 1,509 ms | 1,781 ms |
| 5–10 s | 2 | 1,078 ms | 1,342 ms | 1,342 ms |
| 10 s and more | 12 | 1,754 ms | 2,220 ms | 3,869 ms |
| all | 21 | **1,517 ms** | **2,091 ms** | 3,869 ms |

**Over the whole window** (12-11 to 12-18, n = 63): p50 2,220 ms, p90 3,271 ms. It ran about 2.5 s before 12-16 and about 1.5 s after.

**Where the 1.5 s goes.** The daemon's `cable: stt` lines (n = 72) split it like this:
- **Deepgram, p50 804 ms (p90 1,145 ms).** This is the pre-recorded call inside the backend.
- **Network, p50 773 ms (p90 1,543 ms).** This is the whole WAV's upload and the answer's way back.
- The rest is small: quota about 30 ms, read under 10 ms.

**Short clips (under 2 s):** none reached an agent with text in this window. Most were gate-silent taps.

**Empty answers:** 11 of the 76 clips where the gate heard speech came back empty. That is the #5574 problem. The gpt-4o-transcribe fallback now covers it, and those answers are not in the table above.

**What streaming removes:** the upload (the audio is already at the backend when he stops) and most of Deepgram's work (it transcribes while he talks).

**What is left after the stop:** one finalize round trip, daemon → backend → Deepgram and back. Its size is the main unknown (§9) and the first thing the real calls measure.

## 3. Goals, non-goals, anti-goals

**Goals**
- On the Pro, the words appear on its Talk screen while Diego speaks: confirmed words in white, the still-changing tail in grey.
- The turn's final text reaches the agent about 0.5 s after the tap that stops.
- If streaming fails in any way, the turn still gets its text through today's path. The person never loses a turn to the new flow.

**Non-goals**
- The round dial and the Max: they keep today's flow, byte for byte.
- The Wi-Fi device path (`/api/device-ws`): untouched.
- Endpointing. The person's tap still ends the turn; we never auto-send on a pause.
- Editing the text on the Pro.
- A language picker change. The turn's language comes from the Pro's `voiceLang` setting, as today.

**Anti-goals** (a failure even if it works)
- A turn that used to work now fails, sends twice, or is charged twice.
- Words shown on the Pro that the agent never got, or the reverse.
- Any change of behaviour for the round dial, the Max, or the pre-recorded route.
- Transcript text, audio, keys or identifiers in logs or measures.

## 4. Approaches considered

**A. The daemon opens a streaming socket to the backend, which proxies Deepgram's live API (chosen).**
- The Pro's uplink is unchanged: it already streams 32 ms PCM frames.
- The daemon forwards each frame to a new backend WebSocket, `/api/voice-stream-ws`.
- The backend opens Deepgram's live socket with the server's key, relays its results, and meters the seconds.
- Interim text goes back down the cable as a new `voice.partial` message.
- **Why chosen:** the key never leaves the backend, as the issue asks. It reuses the backend's `ws` server, the device-socket token auth and the voice quota. The Pro gains only a screen and one message.

**B. The daemon talks to Deepgram directly with a short-lived key the backend grants.**
- Deepgram can issue temporary keys.
- One hop less, so it is faster after the stop.
- **Not chosen:** it puts a Deepgram credential on the person's computer, and it moves metering out of the backend. The issue says the backend proxies the socket.

**C. Fake streaming: the daemon re-posts the growing clip to the pre-recorded route every ~1 s.**
- No new socket.
- **Not chosen:** it is costly (each second is paid many times), slow (each post is about 1.5 s today, §2) and puts load on the quota. Interims would lag by seconds.

**Reuse check.** `backend/src/lib/deepgram.ts`, the Wi-Fi PCM path, is not a live client. It buffers the device's streamed PCM and sends one pre-recorded request at `voice_end`. No Deepgram live code exists anywhere in the backend. What we do reuse:
- `deepgramListen.ts`'s query building: `mip_opt_out`, model and params.
- The language handling from `deepgramWav.ts` (`VOICE_WAV_LANGS`, `pickLang`).
- **The model is not shared:** the stream uses **nova-3 for every language, vi included** (Diego-lead, 12-18, comment 7830599172, because speed is the point). The pre-recorded path keeps `vi` → nova-2.
- `wsServer.ts` `createWss` and `server.ts`'s upgrade router.
- The token-as-subprotocol auth from `deviceWs.ts`.
- `voiceQuota`.
- `recordVoiceUsage`.

## 5. The design

### 5.1 The split: who takes the new flow

> Replaced by #5916: every cable dial streams; no board or hello condition. The daemon streams the Talk turn and card
> Reply of the Pro, the Max and the round dial alike, as nothing on the cable differs since #5804. `voiceStream` and
> `CABLE_HELLO_VOICE_STREAM` are gone. The rest of this section is the split as first built.

**The Pro advertises the flow:**
- Its hello gains `voiceStream: "v1"`.
- It is behind `CABLE_HELLO_VOICE_STREAM` in `pro_cable.c`. That macro defaults to 1, following `CABLE_BOARD` / `CABLE_HELLO_OTA`.
- The Max's `CMakeLists.txt` sets `CABLE_HELLO_VOICE_STREAM=0`, so the Max, which compiles the same file, never sends it.

**The daemon opens a stream only when all three hold:**
1. `hello.voiceStream === 'v1'`;
2. `hello.board === 'pro'` (a second lock, so a Max build mistake cannot opt it in);
3. the turn is a Talk-screen turn (§5.6).

**How the daemon reads the flag:**
- It is read beside the other capability strings (`cableSession.ts` ~:1863).
- It is reset in `resetCapabilities()` and listed in `capabilitiesNamed()`, so it shows in the `cable: dial … caps` line.

**The branch point:**
- `voice.begin` (~:2616) constructs either `VoiceStream` (new) or `VoiceSegments` (today).
- Both satisfy one small interface: `push`, `finish`, `abort`, `level`, `again`, `counts`. These are exactly the methods `cableSession` calls today.
- Extracting that interface is a type-only change.
- `VoiceSegments`, `transcribe()`, `answerVoice()` and the route are not changed in behaviour.
- A test pins that a round-dial hello and a Max hello still build `VoiceSegments`.

**Old and new mixed:** an old daemon ignores the unknown capability. A Pro with the new firmware then simply gets today's flow and draws today's screen, because no `voice.partial` ever arrives.

### 5.2 The protocol, end to end

> Replaced by #5804: the daemon sends the Pro no `voice.partial`; the Pro keeps its own Talk screen. The stream underneath stays.

```
Pro ──PCM 0x02 (1 KB / 32 ms)──▶ daemon ──binary WS (same chunk)──▶ backend ──binary──▶ Deepgram live
Pro ◀──voice.partial (≤ 10/s)── daemon ◀──{partial}/{done}────────── backend ◀──Results── Deepgram
Pro ──voice.end──▶ daemon ──{finalize}──▶ backend ──{"type":"Finalize"}──▶ Deepgram
Pro ◀──voice.transcript (as today)── daemon ◀──{done, text}── backend ◀──from_finalize Results
```

#### Cable (Pro ↔ daemon)

**Uplink: no change.** `voice.begin {lang, sr, uploadId, agentId?, replyId?}`, PCM frames `0x02`, then `voice.end` / `voice.abort`.

**Downlink, new message `voice.partial`** (JSON frame `0x01`):

```json
{"t":"voice.partial","uploadId":"<16 hex>","n":7,"text":"…open a new pull request for the","stable":31,"cut":true,"state":"live"}
```

- `n`: 1, 2, 3 … per turn. The Pro drops any `n` ≤ the last one it drew.
- `text`: the whole visible tail of the transcript: confirmed words, then the interim words. NFC-normalised so the Pro's precomposed Vietnamese letters match.
  - At most **400 UTF-8 bytes**, cut at a word boundary from the front. The cap is in bytes because the Pro's buffer is.
  - 400 bytes is about 8 rows of `ph_rg_36` across 600 px in English, and about 6 in Vietnamese. The screen shows the last 7.
  - The frame is ≤ 600 bytes, far under the 8 KB frame cap and the Pro's 512-token JSON guard.
- `stable`: how many **UTF-8 bytes** of `text`, from the start, are confirmed (Deepgram `is_final`). These draw white; the rest draw grey. The daemon puts the split on a character boundary.
- `cut`: true when older words were dropped from the front.
- `state`: `live`, or `batch` once the stream failed and the batch path took over (§5.4). On `batch` the Pro greys the words not yet confirmed.

**Why the whole tail every time, not deltas:**
- Each frame stands alone, and the newest one wins.
- The Pro needs no reassembly and no ack.
- A lost partial is not free, though:
  - every daemon frame to a Pro carries a `seq`;
  - the Pro reads a gap or a bad CRC as a loss and asks for a `resync`, at most once per 2 s (`pro_cable.c` `link_resync`), and the daemon answers with its snapshot.
  - A frame with **no** `seq` is worse: the Pro reads it as "daemon restarted" and drops the link and the voice (`s_forgotten`).
  - So partials carry `seq` like every frame, and a lost one costs one resync, the same as any lost frame today.
  - The rate below keeps that exposure small: about 1–2 extra small frames a second during a turn.

**Rate:**
- The daemon coalesces: at most one `voice.partial` per 200 ms, and only when the text changed.
- The daemon's `send()` has no priority classes. Partials go in order with every other frame, at most 5 a second and in practice 1–2, since Deepgram sends interims about every 0.5–1 s.
- That is ≤ 3 KB/s down.
- The uplink stays today's 32 KB/s.
- Partials keep coming between `voice.end` and the final, as Deepgram flushes; the Pro draws them in the finalizing state.

**Final:** `voice.transcript` as today. The Pro starts reading its `text` (it ignores it today) to draw the final words before the sent scene.

**The Pro's bounds:**
- One 512-byte buffer for the visible text, plus `n` and `stable`.
- A partial whose `uploadId` is not the open turn's is dropped.
- A partial after the Pro left Talk is dropped.
- `stable` past the end is clamped.

#### Daemon ↔ backend: `wss://<backend>/api/voice-stream-ws`

**Connect:**
- `?lang=<turn lang>&sr=16000&autonomousEnv=<env>`.
- The access token is the first WebSocket subprotocol, as `/api/device-ws` and the relay do.
- The daemon gets the token from the devices process's `wiring.accessToken` (already wired). No core change.
- Handshake timeout is 3 s.
- A 401 before the upgrade: the daemon takes a fresh token (`accessToken({force: true, failedToken})`) and connects once more, as the batch post does.

**Daemon → backend frames:**
- Binary: the PCM chunk, as the cable delivered it (≤ 8 KB; today 1 KB).
- Text `{"type":"finalize"}` after `voice.end`.
- Text `{"type":"close"}` on abort.

**Backend → daemon frames** (text JSON):
- `{"type":"ready","model":"nova-3"}` once Deepgram's socket is open.
- `{"type":"partial","text":"…","final":false|true,"start":s,"end":s}` per Deepgram `Results`.
- `{"type":"done","text":"<all final segments joined>","ms":n}` after the finalize. `ms` is the backend-side finalize time.
- `{"type":"error","code":"…"}`, then a close. Codes:
  - `DAILY_VOICE_LIMIT_REACHED` (with `resetAt`)
  - `VOICE_QUOTA_UNAVAILABLE`
  - `UPSTREAM_FAILED`
  - `UPSTREAM_SLOW`
  - `TOO_LONG`
  - `BAD_AUDIO`

**Backend bounds:**
- `maxPayload` 16 KB.
- Audio per stream ≤ 615 s, the same cap as the daemon's `VOICE_MAX_MS`.
- A 10 s pre-auth handshake (the router's).
- No audio for 15 s closes the stream: `TOO_LONG` / idle.
- The per-account rate limit is shared with `/api/voice/stt`: the same Redis limiter name, so 10 turns a minute counts both.
  - It is refused as HTTP 429 before the upgrade, not as a frame. The daemon takes a 429 handshake to the batch path, as any other refusal (#5804): its first post may be a minute later, and one refused too ends the turn in today's words.
  - There is no separate open-stream cap per account. The rate limit and the quota already bound it, and an in-process count would not hold across pods.

**Backpressure:**
- The backend forwards each chunk straight to Deepgram and buffers nothing of its own.
- If Deepgram's socket `bufferedAmount` passes 256 KB (about 8 s of audio), it sends `UPSTREAM_SLOW` and closes.
- The daemon treats that like any stream failure (§5.4).

#### Backend ↔ Deepgram

**URL:** `wss://api.deepgram.com/v1/listen?model=<same choice as deepgramWav>&language=<lang>&encoding=linear16&sample_rate=16000&channels=1&interim_results=true&punctuate=true&smart_format=false&endpointing=300&mip_opt_out=true`

**Why `endpointing=300`:** it only makes Deepgram mark segments final at pauses, so words turn white sooner. We never end the turn on it.

**Messages and keep-alive:**
- `{"type":"KeepAlive"}` every 5 s while no audio has arrived. Deepgram closes after about 10 s without audio. The Pro streams silence too, so this matters only before the first chunk.
- On the daemon's finalize: `{"type":"Finalize"}`. The backend waits for the `Results` with `from_finalize: true`, then sends `done` and `{"type":"CloseStream"}`. An answer that ends over 100 ms before the audio sent is not the last (#6305): the backend sends `CloseStream`, and `done` once an answer reaches the end.

**Timeouts:**
- Deepgram open: 3 s, else `UPSTREAM_FAILED`.
- Finalize answer, to the end of the audio: **2 s**, else `done` with what it has, marked `"partial":true`. That is shorter than the daemon's 2.5 s, so the daemon always hears a `done` before it gives up.
- A partial `done` pays only up to its last confirmed word (§5.5). The daemon treats a missing or partial final as a stream failure (§5.4).

### 5.3 The daemon's `VoiceStream` (new, `cli/src/cable/voiceStream.ts`)

**Construction:** it is built in `voice.begin` for a stream-capable Pro. It opens the socket at once, so the first audio does not wait for the open.

**`push(chunk)`:**
1. Appends the chunk to the kept clip: one growing buffer, bounded by the existing `VOICE_MAX_BYTES`.
2. Sends the chunk if the socket is open. Otherwise it queues it, bounded by the same 615 s, and flushes on `ready`.

**`level()`:**
- It meters the kept clip at `finish()`, with the same meter `VoiceSegments` runs on its segments. So `peak`, `rms`, `clip`, `heard`, `voice` and `floor` mean the same on the same audio.
- `gain` is 0: the stream sends the audio as recorded.
- A batch takeover (§5.4) applies today's per-segment gain on its own path, and its `level()` is the one reported.

**On `partial`:**
- It keeps the confirmed segments, with their end times in the audio, and the current interim.
- It calls `onPartial(tail, stable)`. `cableSession` passes this in; it coalesces to 200 ms and sends `voice.partial`.
- Confirmed segments are joined as `VoiceSegments.finish()` joins its texts: no separator for `ja`, a space otherwise.

**`finish()`:**
1. Sends `finalize`.
2. Resolves with `done.text`.
3. Has a deadline of 2.5 s from `voice.end`.

**`again(ms)`:** the empty-answer path.
- It runs when the stream's whole `done` came back empty and the gate heard speech.
- It posts the kept clip, unchanged, through today's `transcribe(..., {fallback: true})`, always with the fallback. That is gpt-4o-transcribe, then Deepgram pre-recorded if it fails.
- **This is a new rule for the new flow.** Today's `VoiceSegments.again` offers the fallback only when the backend offered it. A stream that heard speech and returned nothing has already tried Deepgram, so the retry goes straight to the other engine.
- Only for clips ≤ 305 s, the route's `FALLBACK_MAX_MS` (#5804; 60 s before), and its `FALLBACK_MAX_BYTES`.
- Over that it returns undefined, as `VoiceSegments.again` does for a multi-segment clip. An empty answer then ends as "Didn't catch that".

**`abort()`:** sends `close`, closes the socket and drops the kept clip.

**`counts()`:**
- A stream turn reports `segments=1 early=0 retries=<0|1>`, the 1 being the retry above.
- A batch takeover reports its `VoiceSegments` counts.
- Stream turns add their own log line (§7).

### 5.4 Failures: every turn still gets its text

**The one rule: confirmed words stay, and only the rest of the audio goes to today's path.**
- Deepgram's confirmed (`is_final`) segments are final, and each carries its end time in the audio.
- The kept clip is the same bytes in the same order. So the audio after the last confirmed word starts at a known offset.
- When the stream cannot give a trustworthy final, the daemon does four things:
  1. sends `close` and ignores any later frame from that socket;
  2. sends the Pro `voice.partial` with `state:"batch"`;
  3. feeds the audio from that offset into a fresh `VoiceSegments`, exactly today's path: segments, gain, retries, the fallback;
  4. joins the confirmed text, then the batch text. A rest that holds speech and comes back empty is asked for once more (`again()`), for 15 s at most and never past 55 s from the stop; then the confirmed text goes alone (#6306).
- With no confirmed segment, the whole clip goes.

**Why from the offset and not the whole clip:**
- After a long talk only the short tail is posted, so one failure late in a 10-minute clip does not post 11 segments back to back.
- That keeps it inside the 10-a-minute rate limit and the Pro's 65 s reply wait.

**Socket fails to open**
- Causes: handshake 3 s, an HTTP refusal after the one token refresh (a 429 included, #5804), `UPSTREAM_FAILED`.
- When it shows: before `voice.end`.
- What happens: batch path at once, on the whole clip so far. Later chunks go straight to it, so long clips upload in segments while he talks, as today. No partials are shown.

**Socket drops mid-turn, or an `error` frame other than the daily limit (`VOICE_QUOTA_UNAVAILABLE` included: the batch post may well get its own reserve)**
- When it shows: while he speaks.
- What happens: batch path at once, from the last confirmed offset, with later chunks fed to it as they come. The confirmed words stay white; the rest turn grey.

**`DAILY_VOICE_LIMIT_REACHED`**
- When it shows: at open or mid-turn.
- What happens: no batch path, because it would be refused the same way. `voice.error` with today's quota words at `voice.end`. The recording itself is not cut short, as today.

**Finalize gets no `done` within 2.5 s, or `done` is partial**
- When it shows: after `voice.end`.
- What happens: batch path from the last confirmed offset, then join.

**`done` with empty text while the gate heard speech**
- When it shows: after `voice.end`.
- What happens: `again()`, gpt-4o-transcribe on the kept clip (≤ 305 s, §5.3). Then "Didn't catch that" only if that is empty too.

**`done` with empty text, gate heard nothing**
- When it shows: after `voice.end`.
- What happens: "Didn't catch that", no retry, as today.
- A quiet voice is the exception (#5804): a clip of 1 s or more that today's path would raise goes to it once, whole, as `end=batch kind=quiet`.

**No partial at all for 4 s of audio, socket open**
- When it shows: while he speaks.
- What happens: keep streaming. Decide at `finalize` by the rules above. The person sees the listening screen as today.

**Cable drop / Pro reset mid-turn**
- When it shows: anywhere.
- What happens: today's handling. The session close aborts the open turn, and `abort()` closes the stream. The backend charges nothing for a stream that never reached `done`. No text is sent.

**Backend restart (deploy drain, close 1012)**
- When it shows: anywhere.
- What happens: the same as a mid-turn drop.

**Daemon restart mid-turn**
- When it shows: anywhere.
- What happens: today's handling. The Pro drops the voice on the new daemon's frames. The backend stream idles out in 15 s, uncharged.

**"Trustworthy" in one line:** a whole (not partial) `done` arrived within 2.5 s.

**A quiet press costs its seconds.** Today a recording under 1 s that the gate heard nothing in is never uploaded. A stream has already sent it, and a whole `done` pays all its audio. So an accidental half-second press on the Pro now costs half a second, and its `voice turn` line says `sent=1`. Accepted: the Pro's Talk is a deliberate tap.

**After a takeover,** the batch path uploads even a short quiet tail when words were already confirmed, so the last interim word is not dropped. That is an option of `VoiceSegments`, off by default, so other turns are unchanged.

**No double send:** the agent gets text only from `answerVoice()`, once, as today. Partials are display-only and never reach the agent.

**No double charge:**
- The backend charges the whole audio on a whole `done`, and otherwise only up to the last confirmed word (§5.5).
- The backend's finalize deadline (2 s) is shorter than the daemon's (2.5 s), so a whole `done` always lands before the daemon gives up.
- A daemon that gives up closes first and ignores what follows.
- A batch takeover posts only the audio after the last confirmed word, and the batch route charges that, as today. So each second is charged once, but for a rest asked again after an empty answer (#6306), charged a second time when the fallback answers. A whole recording sent again after a `done` with no words (`again()`, or a quiet voice, #5804) is charged twice: by the stream and by the batch route.

### 5.5 Metering (backend)

The quota API reserves a known duration up front. A stream does not know its length, so it reserves as it goes.

1. **Before the upgrade,** `snapshotForUser` (new) reads the account bucket `reserveForUser` charges. A spent account is refused with `DAILY_VOICE_LIMIT_REACHED` and never opens Deepgram.
2. **10 s slices as the audio arrives.**
   - When the received audio enters slice n, the backend reserves `stream-<id>-<n>` for 10 s.
   - The slice stays pending.
   - Each reserve runs in the quota's own transaction, so two streams of one account see each other and stop at the real limit.
   - A refusal gives `DAILY_VOICE_LIMIT_REACHED`; a quota service error gives `VOICE_QUOTA_UNAVAILABLE`. Either way the stream ends.
3. **What is charged at the end:**
   - **A whole `done`:** all the audio received, to the millisecond.
   - **Any other end** (the client's `close`, a dropped socket, idle, `TOO_LONG`, a quota stop, an upstream failure, a partial `done`): the audio up to the end of the last confirmed segment Deepgram returned (0 if none).
   - **Why:** confirmed text was handed to the client, so it is paid for. The daemon's fallback posts only the audio after that point (§5.4), so no second gets charged twice. A client cannot take the text and leave unpaid (review of PR 1).
4. **Settled once, after `done`/close goes out:**
   - Slices wholly inside the charged amount are committed.
   - Slices wholly beyond it are released.
   - The slice across it is released, and an exact remainder is reserved and committed.
   - If that last reserve is refused (the account hit its limit in the meantime), it is logged as `quota_race` and the loss is under 10 s.
   - Then `recordVoiceUsage` with the dial surface, once, so the `voice_dial_*` counters stay continuous.
   - Pending slices left by a crash auto-release after 20 min, as today.
5. **Accepted edges:**
   - An account with under 10 s left cannot start a stream, because its first slice is refused. Today's batch path still takes such a clip if it fits.
   - A backend crash before settling leaves the slices to the 20-minute auto-release, and that stream goes uncharged.

### 5.6 Which turns stream

The Pro sends three kinds of turn (`pro_cable.c` `voice.begin`): to the agent on screen (`agentId`), routed (no `agentId`, Talk from Recap), and a card's Reply (`replyId`).

**Stream:** all three. The first two are drawn by the Talk screen, which the mockup shows. A card's Reply streams since #5804: it draws the Talk scene from the card's own fields (`ph_need.c`) and ends on the card, and its words are handled as before.

**Today's batch path, unchanged:**
- **Form, search, draft, question, carry and selection turns.** The Pro does not send these today. If it ever does, they keep the batch path.

Widening the set later is one condition in `voice.begin`.

### 5.7 The Pro's screen (see the mockup)

| State | When | What shows |
|---|---|---|
| Listening | Talk opened, no partial yet | Today's screen, unchanged: title, LISTEN pet 2× (or the wave) |
| Live | First `voice.partial` | Pet moves up and shrinks to 1×. Text block from y ≈ 250, `ph_rg_36`, rows 46 px apart, x 60–660, left-aligned. Confirmed words in `PH_INK`, interim tail in `PH_MUTED` |
| Live, long | Text over 7 rows | The last 7 rows, newest at the bottom (ending at y 600). The row above scrolls out under the Recap's 28 px top fade |
| Finalizing | Tap to stop, until `voice.transcript` | All text in ink, small pet in its SEND scene (no pet: today's three sending sparkles), three muted dots under the text |
| Stream failed | `voice.partial state:"batch"` (§5.4) | Confirmed words stay ink, the rest turn grey, three dots. The mockup's 09 shows the case with nothing confirmed yet: all grey |
| Sent | `voice.transcript` | Final text in ink for 400 ms, then today's sent scene |
| Error | `voice.error` | Today's: Talk closes, the notice pill ("Didn't catch that", quota words) |

**Frame budget:**
- Text changes at most 5 times a second; in practice 1–2.
- The compositor diffs damage in 24-line strips. A text change redraws at most the 7 rows, 322 px of strips.
- From the logs: a full 720×720 raster is about 9.3 ms (`raster_avg_us`), so a text update is about 5 ms. The pet keeps its 33 ms step.
- Each row is its own text run (`HT_TEXT_BYTES 128` per run). 7 rows plus the pet fit well inside `HT_RUNS 192`.

**Fonts:** Inter's atlases carry U+0020–U+00FF and the Vietnamese precomposed letters. The daemon sends NFC text, so diacritics draw. Anything outside the atlas falls back as today.

## 6. Targets

| Measure | Target | How measured |
|---|---|---|
| Word lag: a word's end in the audio → that word on the Pro | p50 ≤ 300 ms | Daemon: partial arrival time − (stream start + Deepgram word end), on the daemon's clock |
| First text: stream start → first words on the Pro | reported, no target | Daemon: first non-empty partial − first PCM chunk. It includes his own pause before speaking, so it is read next to word lag |
| Final: tap → text ready | p50 ≤ 500 ms, p90 ≤ 900 ms | Daemon: `voice.end` → transcript ready (its `voice turn` line), the same span as §2's before. Routing and `voice.transcript` come after it, in both flows alike |
| Fallback rate | under 5 % of stream turns | Daemon log, per day |

**Before:** the final is p50 1,517 ms, p90 2,091 ms (§2), and no words show while he speaks.

**Feasibility, stated plainly:**
- **First text:** Deepgram needs some audio before its first interim, so "first text within 300 ms of speech" is not reachable from the start of speech. The 300 ms target is set on word lag, which is what "words appear while he speaks" feels like.
- **Final:** the 500 ms rests on the finalize round trip: daemon → backend → Deepgram → back. The first real calls measure it before any firmware work (plan PR 1). If it is over 500 ms, the plan says so before going on.

## 7. Measures (no content, no identifiers)

**Daemon, one line per stream turn** (#5804 took out `shown=`, as the Pro is sent no `voice.partial`):

```
cable: voice stream open=<ms> first=<ms> lag=<p50 ms> partials=<n> final=<ms> end=done|batch|again|error kind=<code>
```

**Backend, one line per stream:**

```
voice-stream {user, model, lang, audioMs, openMs, firstPartialMs, partials, finalizeMs, chars, outcome, unpaidMs, flushed?, code?}
```

`user` is the same internal id `voice-stt` logs today. No text.

**Product usage:** the existing `voice_dial_clips`, `voice_dial_audio_s` and `voice_dial_transcribe_ms`, via `recordVoiceUsage` (§5.5). No new metric names.

## 8. Security and data

- The Deepgram key stays in the backend. The daemon uses its existing account token, as a subprotocol, never in a URL or a log.
- Nothing new is stored. Audio is held only in memory for the turn: daemon up to 615 s (19.7 MB), already today's cap. The backend holds nothing.
- The text travels over the existing cable and the existing TLS socket. It is drawn on the Pro and dropped when Talk closes. It is never logged.
- The server enforces access: auth before upgrade, per-account stream cap, rate limit and quota.
- What someone else can shape (Deepgram's JSON) is parsed in the backend and bounded: text ≤ 4 KB per result. The daemon cuts it again to 400 UTF-8 bytes for the cable. None of this touches the daemon core.

## 9. Risks

1. **Vietnamese accuracy, streaming against pre-recorded.**
   - Today's pre-recorded `vi` uses nova-2, because nova-3 returned empty answers there.
   - Live, on 3 invented vi clips, nova-2 showed its first words 2.3–3.4 s after the start; nova-3 did so in about 1.2 s, with the same accuracy (comment 7830585503).
   - **Decision (Diego-lead, 12-18):** the stream uses nova-3 for vi.
   - The guard: PR 1's real calls run the same vi clips through nova-3 and nova-2 live and count empty or short finals. If nova-3 empties more, stop and post.
   - The final always falls back to gpt-4o-transcribe when empty.
2. **The finalize round trip may exceed 500 ms from Vietnam** (backend region, then Deepgram in the US). It is measured first (plan PR 1). If it is too slow, option B (§4) is the faster path, and Diego decides it.
3. **Cost.** Deepgram's list price for live nova-3 is about 1.8× pre-recorded: about $0.0077 against $0.0043 a minute, with a lower promotional live rate posted. Confirm on our plan. Only the Pro's Talk turns and card Replies stream. A batch takeover pays the tail twice at most (stream uncharged, batch charged).
4. **Cable bandwidth.**
   - The uplink is unchanged at 32 KB/s; the Pro already streams it.
   - The new downlink is small: ≤ 5 frames/s, ≤ 600 B each, in practice 1–2/s. The newest frame repairs the screen.
   - #5191's daemon → Pro byte loss can tear a partial like any frame. The Pro then asks for one `resync` (at most once per 2 s), as it does for any lost frame today.
   - Partials add a little to that exposure during a turn. The firmware PR posts the `resync` count per voice turn.
   - The final stays on `voice.transcript`, with today's seq and replay on resync.
5. **Frame budget.** The text redraw is about 5 ms per change at 1–5 changes a second, next to the pet's 33 ms step (§5.7). Measured on the device in the firmware PR (`pro: frames` line).
6. **Two answers for one turn.** Partials and the final differ in what Deepgram revised: the final may correct a grey word. The final replaces the screen text before the sent scene, so what the person last sees is what the agent got.
7. **Backend WebSockets behind the ingress.** Long sockets (up to 615 s) must not be cut by an idle timeout.
   - The daemon's relay and device sockets already stay open for hours through the same ingress.
   - The production real calls include a long clip to confirm it.
8. **The Max shares Pro code.** The Max compiles `pro_cable.c` and the pod model. So:
   - every new `pro_app_*` call the firmware PR adds needs its `max_app.c` side;
   - the PR builds the Max image and checks that its hello has no `voiceStream`.

## 10. Left to the builder

- Names inside files, the exact coalescing timer, the test fakes (a local `ws` server standing in for Deepgram and for the backend).
- The scratch layout code behind the mockup is a starting point for `ph_talk.c`, not a spec. The spec is the table in §5.7 and the mockup PNGs.
- `docs/cable.md` (Pro) gains `voice.partial` and the `voiceStream` capability in the firmware PR. The daemon's frame list doc gains them in the daemon PR.
