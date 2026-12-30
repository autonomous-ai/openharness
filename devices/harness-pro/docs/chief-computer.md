# Chief at the computer's end of the Pro, and whose words he takes

## What it is, and where
The devices process speaks with the Pro over USB. Frames, times and rules are in `devices/harness-pro/docs/chief.md`: change that and the code together.
- `cli/src/cable/cableSession.ts`: one session per dial, for every kind of dial: frames, recordings, lists, the image of an update.
- `cli/src/cable/chiefPro.ts`: `ChiefDesk` (all Pros here, and the line to Chief's process) and `ChiefPro` (one Pro: talk, light, clips, quiet, what was heard).
- `chiefSpeech.ts`, `chiefLoud.ts`, `chiefVolume.ts`: his voice as sound, piece by piece, loud enough for a small speaker.
- `voiceStream.ts` (streaming recognizer), `voiceSegments.ts` (the second one, whole recordings), `voiceLevel.ts` (how loud somebody was), `voiceAhead.ts`, `voiceTerms.ts`.
- `cli/src/devices/chiefClient.ts`: the same line at Chief's end.
- Whose words they are, in `cli/src/chief/brain`: first code (`room.ts`), then loudness and what else was heard there (`toWhom.ts`), then one small question to the model; it comes together in `isForUs` in `talk.ts`. `cli/src/chief/standby.ts`: his fixed sentences, by which another Chief knows him.

## Tests (in `cli`; times at a load of about 30 on 24 cores)
| What | How | Takes |
|---|---|---|
| The brain | `npx vitest run src/chief --shard=1/4 --maxWorkers=4` to `4/4`, side by side | 41 to 67 s each |
| Talk and clips | `npx vitest run src/cable/chiefPro.spec.ts src/cable/cableSessionChief.spec.ts` | 26 s |
| The session | `npx vitest run src/cable/cableSession.spec.ts`, one file | 138 s |
| The Pro's real firmware on this code, 108 flows, 32 of them on LIVE | `devices/harness-pro/firmware/test/real_cable.sh 1 2` (minutes, seed) | 1 min |
| How long they are waited for as they stop, by chance | the same, with `"by chance in an office"` behind it: how many of 30 sentences were cut, and how long after the last word it shut | 30 s |
| LIVE with that firmware, the real daemon and Chief's process | `PRO_SIM=… npx vitest run --config vitest.e2e.config.ts e2e/chiefLivePro.e2e.ts` in `cli` | 2 min |
| A story, whole daemon and Chief process | `TMPDIR=/tmp npx vitest run --config vitest.e2e.config.ts e2e/<file> -t "<story>"` | 1.3 to 3.2 min |
| The same with the real firmware | as above with `PRO_SIM=<out>/pro_sim`, built by `test/pro_sim.sh <firmware> <out>`: `chiefReaches*.e2e.ts` | 1.3 to 3.2 min |
In `e2e/harness`: `chiefPro.ts` is a stand-in Pro, `realPro.ts` the real firmware on the same port, `chiefRelay.ts` the models and the voice.
Run the real firmware after any change to the cable: the stand-in Pro's touches take no time, and its recognizer knows a whole sentence at the first sound.

Red, and why:
- "has Change agent's words as the app writes them" (`src/chief/listen/authors.spec.ts`) reads a Desktop file: red only in a checkout without `desktop/`.
- "says at the top of the marks how often Chief would have chosen as they did" (`watch/page.spec.ts`) runs into 10 s under load; alone it is green.
- `chiefNews`, `chiefNewcomer`, `chiefFailures` as whole files above a load of 60. Story by story they pass.
- `chiefBeside.e2e.ts` red once in many is mostly real: it needs the moment. Read its timeline first.
- A run of stories that is stopped or dies leaves its worlds behind: each a tmux server with its engines, parent 1, folder `htmux-*`. They hold
  pseudo-terminals, 340 of a Mac's 511 after one day, and then every story fails with "fork failed: Device not configured", and nobody on that Mac
  can open a pane. Look for them after a stopped run: `ps -axo pid,ppid,etime,command | grep "tmux start-server"`.
- Every story's daemon runs `ps` often: with a dozen stories at once each of these takes a second, and what is timed comes late.

## Open, the worst first
1. **Two Pros within earshot: one "Yes." may count for both.** At the next desk both Chiefs ask at the same moment, one person says "Yes.", and both agents have it.
   Why: before either has heard the other Chief or knows a voice, loudness cannot tell two people who sit equally near. A few metres apart it is rarer: 2 of 9 played days had one wrong send, measured before point 2 was mended and not since.
   See: `CHIEF_SEED=12 CHIEF_APART=0.5` before the command of a story, with `chiefOffice.e2e.ts` (0.25 is a few metres, 0.5 the next desk).
   Do: play those days again first. Then, if needed, a mark in his own sound, or let the speech service tell that the same was heard louder elsewhere.
2. **The weights for near and far were fitted on wrong loudness.** One is asked back for nothing ("Open it, yes?"), or somebody else is answered.
   Why: until 2026-12-30 a recording's loudness had the silence before the words in it. That is mended (`voiceLevel.ts`); `PER_DB`, `FURTHER`, `MOSTLY`, `KNOWN` in `toWhom.ts` and `FAR` in `talk.ts` are still from before.
   See and do: one day of `loud=` in the log line `voice turn agent=@chief`, theirs and the room's apart, and fit them again.
3. **An order to somebody else in the room is answered.** After "Are you coming for lunch?", "Get us a table." or "Can you pass me that?" gets "That is not sent yet. Say it once more?" or the like. Nothing is sent.
   Why: while few others were heard lately (`room.lean() > 0`), what reads as an order or a known ask is theirs without asking the model (`isHome` in `looksLike`, `talk.ts`).
   See: in `reviewWhom.spec.ts`, `puts()`, "Can you say that again?", the lunch question with the judge at -3.5, then the order: the judge is never asked.
   Do: ask it whenever somebody else spoke within the last minute.
4. **A `voice.end` lost on the wire leaves the recording open at the computer.** Chief then begins nothing on that Pro until they speak or touch it. The same with a recording that began before a new Harness had greeted the Pro. Rare.
   Why: `voice` in `cableSession.ts` ends with its end, the next begin, an abort or the cable; `talking()` stays "chief". Noticed beside `real_cable.sh`; there is no spec.
   Do: a red spec, then take `chief.control` `last` and `over` for its end too.
5. **A sentence said twice within 45 seconds is his, whoever said it.** A colleague who repeats something at home gets an answer. On purpose: the person who got silence and says it again must be heard (`wasPassed` in `isForUs`).

## Measured and dropped
- Loudness as the 90th percentile of all the microphone heard: after 3 s of thinking a "Yes." was -40 dB instead of -22. Now it is the 10th loudest 20 ms of the loudest second. A voice and the same 12 dB lower are told apart wrongly in under 1 of 100 instead of 17 (49 sentences, 7 synthetic voices, 0.5 to 10 s of silence).
- Lines about another Chief in the judge's prompt (`prompts/whom.md`): what kept more of the other Chief out lost more of the person's own words. `testing/whomScore.ts` measures it on the real model.
- Trusting loudness after 3 known sentences instead of 5: 192 against 190 wrong sends in 300 simulated days.
- Silence for all that comes from far: loses 8 of 100 of one's own sentences.
- A mark in his sound, 14 tones 16 dB under it, not built: 29 of 30 sentences found at 20 dB over the room's noise, 14 of 30 at 12 dB. Nobody has judged yet whether one hears it.
- Clips made ready at a pause: gone, as the model is asked early instead.
- Moving a test's clock on fast to show "awake, but nobody there": the Pro's heartbeat runs in real time, so the computer takes it for silent and opens the cable anew.
