# Harness Pro · Chief

Talk to Harness to set priorities and brief the team. Chief signals a waiting decision in amber and speaks short answers. The computer runs the conversation in the existing device process. The session core stays unchanged.

## Design

Chief keeps up to 64 one-way fingerprints of announced decisions and explicitly deferred notices in the existing private file for this Pro. Each combines the source, item and content. The fingerprints contain no readable text, identifier or transcript. A reconnect or repeated delivery cannot renew the same request for attention. A changed question can speak. A deferred question stays in Decisions and can always be opened deliberately. A one-time reminder can include a local due time or a test or completion event for the same worker. Only a request still open at that moment may speak. A different worker's result, a clock tick or elapsed silence alone cannot reopen an event reminder. These rules use the existing private file. The answer model can only suggest one of those dispositions for the selected item. The host validates it and it cannot be combined with a send. Forgetting preferences clears the fingerprints.

On a paired, unlocked Pro, session activity queues a bounded look at the visible conversation from the owning Harness daemon. Use its registered agent ID and paged `session_get`, never a path from a chat. Two reads at a time, one pending job per active worker, at most 1,000 registered sessions. Alternate new turns and initial reads when both are waiting. Catch up once for a newly seen session and refresh on a new turn and its finish. Coalesce activity during long turns. No timer scans, transcript files, new provider or background inference. The last 48 unique, masked passages per worker (24 KiB of text per worker) are searchable in volatile memory. On lock or disconnect, cancel and discard. Human requests, visible answers and teammate reports are separate evidence. A transient history read can retry once with a smaller page. Unlock rebuilds the conversation index even when Live was on another page. Tool calls, raw tool output, hidden reasoning and message envelopes are excluded. Only relevant excerpts for the named team enter its existing question request to Qwen. A person's request does not establish that work happened. Failure, truncation and unavailable sessions limit coverage. Only aggregate counts and elapsed time are logged.

The session keeps up to eight distinct masked outcomes per worker across 256 workers in RAM until lock or disconnect. Progress never replaces an outcome. For a named project, score every open question, current update and reported result in that team's roster against the question. Fill gaps from the existing fleet summary cache for up to 100 workers, three at a time. Chief also reads the last three reports directly from its PM or the requested worker on the computer that owns the session. Include coverage, concrete risks and matching results in the answer. Missing evidence is never a green status. This uses the existing owner-scoped `agent_recent` read. Only bounded, masked report text and the existing project facts go to the configured summarizer. Raw historical transcript pages, terminal output and tool calls stay out of model requests. The distinction between a request, a teammate report and an observed outcome travels with each excerpt. No new index, messages to workers, background calls or persisted reports. A branch question uses only the matching worker’s checkout from `agents_list` and answers locally. Missing or conflicting checkouts are unknown. The read has a shared deadline, stops on cancellation and logs only the count, duration and outcome.

The Pro has one interface. Its USB handshake starts on the light. A roster or notification only changes data. Live shows the waiting agents first in each filter. The Mac sends the existing question ID back to Chief when a person taps its badge. Only an aggregate waiting count is logged when it changes.

For a spoken reply to one pinned question, Chief reads the recipient and exact words, then asks “Send it?” Only the recording opened after playback returns the existing numeric proposal ID. That ID and its single-use draft live in memory on this connection. A literal spoken confirmation reuses the same recipient and question checks as a tap. Revisions require a fresh readback. Silence, cancellation, changed questions, expired drafts and lock never send. Unheard drafts remain readable. Plans and messages to several people keep explicit review. The voice turn uses the existing speech providers and introduces no stored audio or new service.

For a voice reply on the leading question, the Pro passes the current numeric focus ID on the existing `@chief` recording. This ID is already shared with the Pro for the visible decision. The Mac verifies the selected question before it reads the draft and again before delivery. Only the normal accepted reply reaches the agent. No new storage or logging of questions.

When the Mac puts Chief to sleep, a physical touch on its paired Pro can request a moment of display activity. The `wakeDisplay` control carries no user content. It is rate limited to one request per five seconds. Only the Mac session’s own return signal restores decisions and voice. The wake contact is consumed, so recording needs a fresh tap. Alerts never request a display wake. No new settings or saved data.

1. The owner-provisioned relay key and device binding live outside the checkout in a private file on this Mac. The third prototype adds a separate private file for explicit preferences and daily totals, described below. A bounded conversation, draft, latest results and PCM buffers are volatile. A disconnect drops them. A lock stops playback and clears the conversation. Only accepted messages enter the recipient's normal transcript and retention rules.
2. One conversation per connected Pro. Turn generation cancels outdated replies. A short-lived draft is bound to the actual recipient IDs and their displayed text. A fresh explicit confirmation can consume a proposal once. No automatic retry of a send, no approval or keypress channel.
3. Reuse the host's existing push for questions. The cross-machine library is read for a requested answer or confirmed delivery. Bound names, active and recent work, pending decisions and prior exchanges. No polling the model or scraping terminals. Do not upload the entire team history.
4. Exercise 100 workers, overlapping requests and reordered rosters. Measure first response, playback completion and transfer failures without text or names. Long replies fit in a bounded clip. The receiver acknowledges chunks. Speech must not monopolize the cable.
5. Only a Pro advertising chief v1 or v2 can enter this path. Older firmware never receives these frames. The recorder uses its existing start, stop, discard and Deepgram path. The new destination cannot be submitted to another agent on an old host.
6. Install the local CLI and firmware together. No database migration. Reinstalling a release CLI or removing the local credential removes model access. No credentials in the device. No changes to other computers.
7. Only the configured Pro gets the chief on this signed-in computer. The existing fleet determines the visible agents and eligible actions. Provider requests use the configured Autonomous staging relay over HTTPS without redirects. On user turns the relay receives the spoken text, short masked context and recent conversation for Qwen, then just the spoken answer for ElevenLabs. Private context is never spoken proactively.
8. The existing device service submits owner-confirmed text with its ordinary account, machine, capability and delivery checks. Agent output and model responses are data. A model does not get a shell, arbitrary endpoint or direct execution. No automatic approvals or group permission grants.
9. Show a short error on transcription, connectivity or model failure. Keep text visible when audio fails. An ambiguous send is unconfirmed. Microphone input, changing the screen and locking the Mac interrupt speech.
10. Target the USB Pro V3 and this Mac. All machines visible through the existing host are in scope. A second host needs its own provisioning. No listening in the background.

## Using it

- Blue is ready. Amber signals attention. Double-tap amber to hear the actual question or update. Hold for 550 ms to mute or unmute. When muted, the light is silver with amber sparks for a waiting request. Double-tap to read and swipe vertically through the questions.
- Swipe left for **Live**. Tap a worker to start a voice note. The worker’s tile becomes a green ring. Take your time, then tap it again to send or swipe up to discard. The recorder has a ten-minute cap. Only Chief speaks. The pinned grid icon sets one size across all tabs, including All. Swipe right to leave. Live remembers your tab.
- Swipe right for **Decisions**. The page stays in place when empty. Tap a question to discuss it with Chief. Swipe up for more than three. With speech muted, read the question on screen.
- Ask “What changed overnight?” or “How is Desk OS doing?” Then ask “What's blocking it?” Switch projects with “And Garden?”
- Say “Good night” to silence Chief until you start the next conversation. Work continues in the background.
- Tap the light once and talk. The ring moves with your voice. Pause for about a second and Chief answers. Tap the light to finish a question in a noisy room.
- A spoken priority can start the conversation. The Pro opens a 20-second listening window after playback of the alert and again after each spoken answer. The light stays clear. A sideways swipe closes the mic and leaves Chief. Silence ends the turn without submission. Say “That’s all” or swipe up from the bottom to finish early. A greeting, a silent alert and a read-only briefing do not start a recording. Muted mode takes one question on a tap. A draft pauses the mic until **Send**.
- Say “Tell me when Atlas finishes.” Chief brings back the result of a watched turn. Work you send automatically gets the same follow-up. A stopped turn or reported test failure takes priority. Swipe up from the bottom to clear a result. Watch by name again for another turn.
- Ask “Who needs me?” to hear one replyable question at a time. Say “Next” to skip, “Repeat” to hear it again, “What would you do?” for a suggested answer or “Reply, …” to dictate. Short decisions like “Go ahead” also open a draft. After the readback, say “Send it” or “Change that to…” and listen to the revised reply. Chief follows its next result. Say “Stop reading” to end the round.
- After “Three decisions are waiting”, ask “What are they?” Say “I’ll handle it” to leave the question in Decisions without a reminder. “Remind me at 3 PM” and “Bring this back after their tests pass” bring it back once if still open. A reminder never sends an answer.
- Ask Chief about remaining usage and linked GitHub checks. Say “Watch CI” to follow open checks for up to 30 minutes and “Stop watching CI” to finish early. Locking the Mac or disconnecting stops the watch.
- Tap an answer to interrupt and talk. Chief remembers up to four exchanges while connected and unlocked.
- Say “Tell Delta to isolate the first failing check.” Or, after discussing one waiting question, say “Reply to Atlas. Wait for CI to pass.” A direct reply can be confirmed by voice after a complete readback. New assignments and group messages still require **Send** on the screen. Cancel to discard. A draft expires after two minutes.
- A message can go to one to three uniquely named workers. One replyable card can take a reply. A changed or answered card cannot turn into a new task. A permission prompt, usage menu, ambiguous recipient or question with no voice route needs the original controls. Double-tap the light or open the question in **Decisions**.
- Holding the light controls speech for this boot, separate from the alert sound. New requests are grouped over 3.5 seconds, with at least a minute between unsolicited spoken prompts. After a long lock, Harness can announce waiting decisions and flag less than 15 GB free on this Mac. No names, questions or answers in those announcements.

## Pairing and scope

The prototype requires the USB Pro V3 and the matching local development CLI on a signed-in Mac. The host reads the owner-only file `~/.config/harness/pro-relay.key` containing the paired device MAC and relay credential. This file stays out of the checkout and the firmware. A staging relay credential is for this prototype only. A release build needs per-owner provisioning, rotation and authorization. The development CLI stays pinned until replaced. Removing the credential and reconnecting the dial returns it to Team mode.

The existing Harness service handles speech recognition through its Deepgram-first path. Qwen4 35B A3B answers on the Autonomous relay. ElevenLabs Turbo v4 uses Jade and returns 16 kHz mono PCM. The host checks one acknowledged 4 KiB chunk at a time and retries a missing acknowledgment once. The device holds up to 16 seconds in PSRAM. A touch interrupts playback. The screen retains the answer when speech is unavailable.

On demand, the brief counts the visible roster and prioritizes 100 workers, 20 waiting items, six other notices and 12 recent results. Disk space comes from the connected Mac. Chief reads the tightest reported account window in use and checks linked GitHub pull requests through Harness. Live reports the coverage. Merged counts only include confirmed merges today in the observed set. A missing source remains unknown. The model proposes text only. The host checks eligibility, device capabilities and the original card again on confirmation. A message is limited to 104 characters and a combined recipient label to 56 characters and 79 bytes. A single rewrite can shorten a draft. A tapped reply can only use its original card. The glass withholds **Send** if the full draft cannot be shown.

## Try the branch on a test Mac

Use a signed-in Harness Mac with its own provisioned Pro and relay access. The private file above is a JSON object with string fields `mac` and `key`. Set permissions to 0600. Never add this file to the checkout or copy another tester's credential.

From the repository root with CLI dependencies installed and ESP-IDF 5.5.4 active, build both halves together. The flash script checks the attached board against its V3 allowlist and restarts Harness. A different test unit needs its own verified board entry. For a port other than the default, set `FLASH_PORT` to the device shown by `harness hardware list --json`.

```sh
(cd cli && ADAPTER_VERSION=0.7.99-dev.chief24 npm run bundle)
make install-cli ARGS='--no-build --no-restart'
cd devices/harness-pro/firmware
idf.py -B build-chief -DPROJECT_VER=0.1.63-chief17 build
bash scripts/flash.sh --build-dir build-chief
```

To try the gestures without credentials or hardware, run `PRO_REVIEW_DIR=/tmp/pro-review bash test/test_pro_sim.sh` from the firmware directory. The replay uses synthetic messages and never sends a real prompt.

## Local verification

From `cli/`, use `npm test -- src/cable/chief*.spec.ts src/cable/cableHost.spec.ts src/cable/cableSession.spec.ts src/cable/voiceSegments.spec.ts src/cable/voiceStream.spec.ts src/architecture.spec.ts`, `npm run typecheck` and `npm run test:e2e -- e2e/dialChief.e2e.ts`. The isolated daemon negotiates the paired Pro with a disposable credential. Cable tests replace network traffic and recipients.

From `devices/harness-pro/firmware/`, run `bash test/test_pro_sim.sh` for the Chief interaction paths. The Pro simulator drives the same C code as the glass, including touch, the speech meter, pause detection, packet acknowledgments, lock and wake, and a double tap on **Send**. The speaker tests exercise the shared codec and interrupt path. The older `test/run.sh` and `test/golden.sh` suites still include legacy views. In particular, `test_pro_app.py` still references the deleted resting screen and `test_pro_voice_gate.py` expects a hold to open Talk. These old fixtures need migration.

## Pro check · CLI chief24 and firmware chief17

- The Mac stops streaming display lists, recaps, activity and statistics to a sleeping paired Pro. Turn tracking and the cable heartbeat continue. Wake refreshes the roster in place. In the cable replay, 100 reply fragments, 100 step updates and a roster change sent 201 display frames before this change and zero after. The changed roster and next activity appeared on wake.
- On the sleeping V3, USB receive traffic averaged 135 kB per minute over five minutes before the change and measured 27 kB in the first full minute after it. This short sample cannot establish that the USB receive fault is fixed.
- On macOS, 1,574 Chief and cable session tests, the TypeScript checks and the isolated pairing test passed. The attached Pro reported firmware chief17. Testing stayed silent on the physical speaker.
- Replay a project with a PM and 47 workers. A regression from worker 43 survives 60 unrelated PM updates. A cold read also finds worker 51 of 64. A request and a mid-turn observation remain separate, and another project stays out.
- A changed decision speaks again. Reconnect, elapsed time and unrelated results do not reopen deferred items. A requested test result or clock reminder fires once. The read-only case remains audible but cannot take dictation.
- The Pro simulator starts with the light, shows empty Decisions and pages vertically. It covers an interrupted announcement, a spoken follow-up, the second tap of a voice note and the absence of the old delivery dot. The cable parser test uses the Pro board.

## Earlier check · CLI chief20 and firmware chief16

- The cold start replay first showed the old header. The Pro now shows the light during pairing. It also passed the reconnect, fixed grid sizes, return to a tab, green recording ring, single send and multi-page Decisions replays.
- The overnight tests first lost the reports after a restart, confused an unacknowledged blocker with later progress and spoke after reconnect. The final run passed 1,546 checks across nine focused suites, TypeScript checks and the isolated Pro handshake.
- A synthetic 100-worker replay used Qwen4 and ElevenLabs. The owner asked about overnight work, one project and a possible release. Both runs reported the blocker and withheld the release claim. The first audio chunk was ready in 1.37 to 2.09 seconds after text input. No messages were sent to workers and no device played the test audio.
- On macOS and the ESP32-P4 V3, the four firmware writes verified. The host reported the Pro attached after installation. The quiet-night test checked that reports arrived without starting speech. Physical wake and speech recognition on this last build remain untested.

## Earlier prototypes

The notes below record experiments and earlier builds. Follow **Using it** and **Try the branch on a test Mac** above for the current Pro.

## Design for the second prototype

The Chief follows one live issue and returns when a delegated turn ends. This is a Mac device component using the existing cross-computer notices, turn events and account library. No new service or core record.

- Only the paired Pro can receive a focus card. Event changes carry a local version, a short masked preview and an optional existing notice ID. The card with the most urgent reported obstacle wins. An item under a finger cannot be exchanged for another. The original question opens on the Pro. A reply is a reviewable draft until the person taps Send.
- Merge bursts. Speak brief, category-specific advice or a result count on a fresh event, independent of the ordinary chime. Do not read private text aloud spontaneously or send a background prompt to the language model. A new answer never covers a recording, pending confirmation or held touch. Silent keeps the visual feed.
- A single timer handles reminders and a ten-minute Later. Work that is already unblocked retires the reminder. Only a deliberate question, brief or draft request sends masked work context for reasoning. Voice watches and successful sends follow named workers for the next result on this connection. Count a turn only once even if both a summary and a completion arrive. Show a failed last test run when the host supplies those counts. The count does not measure passing checks or merged changes.
- The desk keeps bounded volatile state. Clear private previews and speech on lock. While locked, keep bounded watch IDs and numeric turn outcomes. Drop names, recaps, drafts and conversation text. Names are looked up on return. Rebuild current issues from Harness on wake and drop the session on disconnect. One person's changes on another computer retire stale questions through the normal needs feed.
- Measure batches, delivery and latency without personal identifiers. Exercise a 100-worker burst, a stale card, an answer from elsewhere, a watch, a failed check, voice interruption, sleep and a physical speaker check. No permission or quota control is operated by model output.


## Prototype verification · December 27

- Paired build on macOS and ESP32-P4 v3.2, CLI `0.7.99-dev.chief2` with firmware `0.1.63-chief2`. The new priority frame uses the existing chief v1 link. All four flash segments passed readback verification.
- A synthetic burst of 100 ordinary completions sent 100 priority frames before batching and one afterward. Immediate attention and watched results follow a separate path. Device notices keep working with the ordinary chime muted.
- Host typecheck, 1,300 tests across Chief, cable sessions and architecture, and the isolated device daemon pairing test passed. Firmware host tests passed, including 1,100 recorder trials, the touchscreen simulator and both sets of 1,068 existing reference screens.
- Test speech went through the configured recognition service, Qwen and ElevenLabs with a simulated Pro, 100 fictional agents and an in-memory recipient. Two voice inputs led to one reviewed delivery, then a failed test report and its spoken explanation. No live work was assigned.
- On the physical unit the speaker driver reported all 35,840 samples of the greeting played, with no transfer retry. The Mac locked the screen after pairing. The microphone and room acoustics for this build were not measured on hardware.
- The two hardware heartbeats at 61 and 121 seconds showed one corrupt packet in the first minute and no further increase across 645 more frames. There were no message errors, sequence gaps, dropped transmissions or app resets in that interval.

## Design for the third prototype

This earlier design used Today. Decisions has since replaced that screen. Its Mac owns the record for the physical device. Work from every computer visible to the signed-in device service contributes to the same view. Another owner's Pro must never inherit this person's preferences.

1. Keep one current priority, one communication preference, a daily token warning threshold and today's aggregate counters. A spoken “forget my preferences” erases the preferences. Replace the counters at local midnight. Keep no audio, transcripts, recipient list, messages or raw usage events on disk. A short in-memory window compares recent turns. Clear private content and pending instructions on lock or disconnect.
2. The paired component writes one versioned, owner-only file next to its private pairing file. Serialize atomic replacements. Only persist explicit choices, and debounce numeric totals. On failure show a local warning. Never report a failed save as remembered.
3. Read at attach. Reuse the existing per-turn test, successful commit and token counts. A passing test report, a commit and a deployment are different things. Never infer money, hosted checks, remaining provider quota or production delivery from local counts. Include a small masked preference and summary only with a requested answer. The language model cannot set a preference or approve an action.
4. Keep at most 100 tracked workers, 20 current questions, 24 reports, one scheduled review and a bounded recent window. At 10x volume prioritize a shared blocker once. Record totals, latency and replay counts without names. No background model requests for triage.
5. The Today frame is additive. Older companions keep the basic conversation. Restore visible state after a gap without replaying a send. An active microphone, human confirmation or focus interval inhibits unsolicited speech. A short focus interval ends in a grouped catch-up.
6. No migration or core changes. Previous builds ignore the new file. Removing it resets this device’s preferences and counters.
7. A person can explicitly name a worker and a reviewer. Show both steps and exact instructions before a tap authorizes them. One fresh worker turn with positive test evidence and zero failures can release one read-only review request. On uncertainty, cancellation, lock, timeout, stale identity, other pending questions or a failed test, withhold the review. No shell, merge, deployment, destructive action or permissions on this path.
8. Existing host identity, visibility, send and reply checks apply. Device events carry no credential. Raw workspace content is never volunteered aloud.
9. The display names the current condition and intervention, including when a review could not start. No retry of uncertain deliveries. A new priority can arrive during conversation without taking the current touch.
10. Target this Mac and USB ESP32-P4 V3. Verify isolated host logic, turn ordering, simulated touch and audio, both font baselines, actual relay turns with fake recipients, flash integrity and post-boot telemetry.


## Chief 3 verification · December 27

On the paired Mac the local CLI is `0.7.99-dev.chief3`. The attached ESP32-P4 v3.2 reported `0.1.63-chief3` after the USB installer verified all four segments. The Mac retains the prior build. This is a local prototype.

- The host typecheck, 1,396 tests across the five suites above and the isolated pairing test passed. The firmware suite passed, including the touchscreen simulator and 1,100 recorder trials. Both sets of 1,068 reference screens passed.
- A 720 ms “Do it” recording used to end before reaching recognition. The new short-reply test passed, along with silence and tap rejection. The short recording also worked through both the streaming and fallback speech paths.
- Two matching failures in a simulated team of 100 produced one recommendation. The Pro simulator showed both messages. One tap sent the first instruction. A passing report released the second. The reviewer's failed checks came back on the glass with a spoken explanation. This used generated speech, real providers and in-memory recipients. No live agents received test work.
- A separate run deliberately dropped the frame for a scheduled review. The simulator requested a fresh snapshot, restored the pending review once and recorded exactly two actions, one to each intended recipient.
- Before account attachment the Pro accepted 71,680 bytes of greeting audio without a retry. The driver reported 35,840 samples played. An isolated USB burst of 1,536 frames (391,530 bytes) returned all 64 receipts, the slowest after 13 ms. No resync during the burst.
- During the live reconnect the Pro recorded three corrupt frames and four sequence gaps. The host saw three resyncs and one receipt timeout. From the 60 s heartbeat through 182 s, another 1,139 frames arrived with no further gaps or corruption. A longer working session, the room microphone and interrupt timing during real work remain unverified.

## Design for Chief 4

Make the next interruption a decision. Let the person ask what merged, where checks failed or which provider has capacity without a dashboard open.

1. On a paired, awake Pro only, use the existing owner tool transport to read the active team’s account windows and linked pull requests from Harness. Only the machine that owns a working folder resolves its branch. Check a bounded set of links via its Projects service, which enforces ownership and reads GitHub as that person. Treat a merge and a production deploy separately.
2. Start on wake or attachment, then coalesce work events. An explicit refresh or voice query can ask sooner. Bound hosts, candidates, pending checks and simultaneous reads. Coalesce concurrent reads. No timer polls an idle team. Age out stale readings. Cancel on lock, disconnect or timeout. Partial coverage is visible.
3. Account labels, machine and worker identifiers, titles, URLs, folders, raw account reports and credentials stay out of new files, logs and speech. Only provider totals, a conservative remaining percentage for the tightest window in use, its reset, check counts and aggregate outcomes reach the glass. Local code answers direct status questions. Requested briefings can use the same compact facts. No new server, core request, analytics stream or write to GitHub.
4. Deduplicate by PR URL for the team, separate counts for failures, pending checks and confirmed merges today. A PR lookup failure cannot count as passing, a commit cannot count as a merge, and a missing reading cannot count as spare quota. Use current status for each new answer. No approval, account change, merge or deployment follows from an observation.
5. Record aggregate observation duration and partial reads without identifiers. Validate on macOS and the USB ESP32-P4. Test the live daemon read independently of generated speech and simulated recipients. Check stale answers, a dropped packet and an incoming interruption under lock.

### Learning when to interrupt

The existing private, per-Pro preferences file may keep small numeric scores for the routine categories result, pace and token target. A deliberate Later on a routine issue is a negative signal, a request to explain it is a positive one. Dismissing a completed result with Done is neutral. A sufficiently deferred category stays visible and stops interrupting by voice until engagement. Questions, CI, failures, disk space, account limits and direct replies are outside this learning. Forgetting preferences resets the scores. No individual action history, times, worker or project identities are saved for this feature. No learned preference grants authority to send, approve or modify work.

### Following live checks

“Watch CI” explicitly follows the pending or failing GitHub checks for up to twelve verified, open pull requests already linked to the visible team. The watch retains only the selected URLs and their check states in memory. Each change can produce one aggregate result, checked against the same URL on the owner machine. A vanished link, missing report or unreported test run cannot make a watch go green. It never sends instructions or alters GitHub. Voluntary checks stop on cancellation, lock, disconnect or after 30 minutes. While a watch is active, the device reuses work-event reads and checks in at most once every two minutes in their absence. A direct status question can refresh sooner. The status line and speech use counts only.

### One conversation for a queue

“Walk me through my questions” starts a short spoken session for up to 20 replyable cards. Only on this explicit request does Chief read the selected masked question through the configured speaker service. “Next” moves past it with no send. “Reply, …” puts just those words into a draft for that card. Recheck identity and the unchanged question at the physical Send tap. Follow a confirmed reply with the next question in the same conversation. No new permission or automatic recording. Discard the in-memory queue on lock, disconnect, dismissal or two minutes of inactivity. No content or new persistent records for this feature.

### Design for a continuous round

Keep the name and question in view until the person has answered. The authenticated USB answer carries the masked question, name and count described below. Only the volatile view holds them. A preview pauses the microphone. Each card needs one touch to send. After the result or next question plays, continue an existing conversation. A send outside a conversation never starts one. Check the firmware with two simulated recipients, voice and touch.

## Chief 5 verification · December 27

- The initial host test kept an old top card during the second answer. The initial firmware replay dropped the question when the mic opened, then ended Chat after Send. The new three-question test and held-chat replay cover those behaviors. Single-tap requests remain single turns.
- On macOS, 1,993 host tests across 11 suites passed, along with the TypeScript checks and isolated daemon pairing test. Both font runs matched 1,068 screens each. New question, draft, listening and follow-up screens were also checked in the simulator.
- Using Deepgram and ElevenLabs with a synthetic 100-worker roster, two waiting questions produced one spontaneous announcement 60.4 seconds after the greeting. No listening or send followed the alert. One hold started a round, two taps sent two separate replies and the mic closed. Seven audio clips used 180 acknowledgments. The first spoken question took 4.56 seconds, down from 6.4 seconds in the previous paired replay. Timing includes variation in synthesized speech.
- A second pass used Qwen for a recommendation and a free-form decision. The preview showed the intended worker both times. A third pass mixed a successful result with a failing one. Chief put the failure first, announced one recommendation and never opened the mic. No test message went to a real worker.
- An independent signed-in read found linked pull requests and account windows with partial coverage. The voice replay read simulated quota, began watching checks and surfaced a passing result without a model call. The two-step handoff replay released review after a passing test report and surfaced the reported failure in review.
- This Pro V3.2 runs `0.1.63-chief5` with the local Mac CLI `0.7.99-dev.chief5`. Readback hashes matched on all four segments. Before account attachment the device accepted a 71,680-byte greeting over USB with no retries and reported 35,840 of 35,840 samples written in 2.51 seconds. An isolated 1,536-frame transfer returned all receipts, the slowest in 14 ms.
- Live reconnect produced six receipt timeouts and 12 resync log entries in the first minute. The board counted 13 sequence gaps and six corrupt frames. From 61 to 122 seconds the same connection received another 428 frames without another gap, corrupt frame or timeout. Chief entered sleep on Mac lock. The test verified driver output. Room acoustics, a live voice through the physical microphones and full-day interruption timing remain unverified.

### Design for an actionable shared failure

When a fresh shared CI failure leads an alert, check the current Harness roster locally, once for the group. Use the same eligibility rules as the requested two-step recommendation. Only offer “Do it” if both roles are available. The public cue contains a count and the proposed roles. No worker name, check text, background model prompt, new persisted record or target change. The existing two-minute proposal is local and volatile. “Do it” shows both messages. Only the physical **Send plan** tap can start a fix, with review still dependent on a fresh passing test report. Interrupting or locking while looking up a pair cancels the announcement.

## Chief 6 on the paired Mac

The 100-agent speech replay took one “Do it” from the first alert to a two-step preview without a briefing or language-model call. Only the Send plan tap authorized work. The reviewer received a request after the first worker reported 50 passes. A review failure returned to the Pro. Shortening the spoken prompt and naming the tap brought the alert from 7.44 to 6.48 seconds in this replay. The combined run passed 2,026 tests across 12 suites, type checking and isolated pairing. Host 0.7.99-dev.chief6 reconnected to Pro firmware 0.1.63-chief5. No real tasks were sent.

### Design for a spoken follow-up

Answer questions about the latest authorized plan from observed delivery and turn events. The person should hear who is waiting on whom, whether the request was delivered and what happens next. Keep one bounded response and the current reviewer reference only in this connection, clear on lock or disconnect and replace on the next plan. Use only names and test counts already visible to this person. A direct question may send the short answer to speech synthesis. No roster, prior conversation or worker output goes to the language model for this answer. A request sent to review does not prove the review started, passed or shipped. No extra actions or polling.

### Follow-up verification

The 100-worker replay initially sent both status questions to the model and gave it identical inputs for sent, queued and unconfirmed reviews. With the new local response, both questions used zero model calls in all four states including a held review. The simulator also verified the running, finished and failed review text in **Today**, on reopen and in the spoken reply. A green test report alone never claims an approval. An end-to-end synthetic voice replay went from the grouped cue to “Do it”, confirmed both steps with one tap and asked “Where did we land?” The result identified the reviewer and two failing tests with no additional dispatch or model call. Only in-memory recipients received those requests.

On this Mac the 0.7.99-dev.chief7 CLI reconnected to the same 0.1.63-chief5 Pro firmware. Type checks, 2,057 host tests and the isolated pairing exercise passed. No additional firmware flash was required. The on-device speaker driver and simulated conversation were exercised separately. The user's physical microphone and the sound in the room are still unverified.

### Design for returning to work

Use the same first card and one short spoken next step when Focus expires or the owner unlocks the Mac. Count turns finished during the break and decisions still open. A spoken question round starts only at the person's request. A ready shared fix keeps its two-step offer. Speak only counts, categories and actions, with a low-storage reminder when needed. Keep one temporary count on the Mac for the duration of Focus. Reuse local turn and question events and the existing speech connection. No new device fields, background model request, polling or stored records.

### Design for one decision at a time

An explicit Explain tap or “What would you do?” about one failed run can use its existing result and worker identity locally. Quote only observed test counts, never infer the cause. Offer the existing “Do it” preview to request a fix and retest from that same available worker. Recheck the issue and recipient at the preview and the tap. Start work only on physical Send. Use the existing temporary suggestion, review and result tracking. For an answerable question, “What would you do?” uses the same one-card draft path as a spoken walk. Keep unrelated workers and their questions out of that request. No new stored data or provider.

### Design for reporting a result

A completed watched turn can arrive behind a question Chief already announced. Use the latest observed test counts for that worker if the run reported positive passes and zero failures. Combine the result and the still-open decision in one spoken cue. No personal names, worker text or extra alert. Do not call a commit, release or approval complete. Answer a direct follow-up about an authorized solo fix from the same in-memory delivery, start and end signals already used for reviews. Discard the reference at lock or on replacement. No new storage, provider, listener or timer.

### Chief 8 verification on the paired Mac

- Two failing return tests reproduced a generic unlock and missing progress after Focus. The same 100-worker, 25-minute replay now announces four completed turns, one pending decision and the next action 3.5 seconds after either return. A test failure leads with Explain. A stopped turn leaves the question in front. The four tap and spoken paths reached the intended card.
- The original advice test included 100 workers when one was on screen. The new spoken question trial used Deepgram, a single Qwen request containing one worker and one question, and ElevenLabs. The synthetic recipient accepted the message only after Send. The second question stayed open. The firmware replay used three clips and 71 acknowledgments.
- In a separate live voice-service replay with 100 synthetic workers, Explain reported one failure and five passes. “Do it” opened one preview. A tap sent the fix. The original alert after a passing rerun only said another update was waiting. Now Chief reports six passing tests and offers the remaining decision together. “Where did we land?” named the worker and “Who needs me?” reached the other question. Seven clips, 261 acknowledgments, one simulated send, zero language-model calls. No unrequested recording or real recipient.
- Fourteen follow-up simulations passed, including the four previously failing return paths. Missing counts, a failing run and a different worker's passing tests did not produce a false pass for the worker in question. On macOS, 2,071 tests across 12 suites passed, along with type checking and the isolated daemon pairing test. The installed host 0.7.99-dev.chief8 matched the build and reconnected to the attached 0.1.63-chief5 Pro. The firmware did not change. Full conversations used simulated mic input. The sound in the room is unverified.

### Working count on large teams

The Pro receives the roster six workers at a time. The end of a USB write used to reset the offset even after the next page request had arrived. The Mac replied with the first six workers again and the Pro ended the sweep. In the failing test, request 8 asked for offset 6 and got offset 0. The reply now begins at worker 7. An older write cannot rewind a newer request. No change to the message format, stored data or polling rate.

In the same synthetic host and firmware replay with 100 workers, the header changed from a final six working to 100 working. The device requested 17 pages for the completed sweep. Five checks produced the correct final counts of 6/6, 20/20, 6/20, 24/100 and 100/100 active. During a slow transfer the display can still show a partial count until the other pages arrive.

### Chief 9 verification on the paired Mac

Type checking, 2,072 host tests in 12 suites and the isolated pairing test passed. The full fix, rerun, recall and next-question replay repeated with 260 audio acknowledgments, seven clips, one simulated recipient and no language-model calls. The Mac now runs 0.7.99-dev.chief9. The CLI and notification bundles matched the installed files. The attached 0.1.63-chief5 Pro appeared online and available after the restart.

A separate firmware simulation with 30 simultaneous questions exposed a remaining display limit. The Pro retained 20 questions. In the partial and card-only feeds Today counted some waiting workers as working. The first retained question still opened and the cue did not start the mic. The five working-count checks above used working, idle and offline statuses. They do not cover a queue of 30 concurrent questions.

### Design for the full spoken queue

The 20 rows in the device inbox can be a small part of the team. Only when the owner asks “Who needs me?” on a Chief v2 Pro, read the existing account list of open questions before the dial's display limit. Keep the existing eligibility, priority, deferral and reply checks. Cover up to 100 distinct replyable questions, one per worker, oldest first within priority. Preserve that order for the round, skip resolved requests, and leave new arrivals for the next round.

The Mac holds the round in memory. The Pro receives one question, one count and at most one preview as before. On v2 the remaining count may reach 100. The user still confirms each message individually. The original question and recipient must be current when a reply is drafted and confirmed, even when that question has left the tray. Only the named card is sent to the language model for a recommendation. Clearing, locking or disconnecting drops the conversation. No new storage, service, microphone triggers or polls. Ordinary notices, the 20-row tray and v1 devices keep their existing scope.

### Design for a natural second turn

One tap on the light starts the conversation. A brief clipped pulse when the mic opens can keep the visual meter high for a second. Detect speech separately. During the first 180 ms, reject heavily clipped blocks for pause detection and count clean speech immediately. Forward all original samples to the existing speech service during listening, including the quiet lead-in. Store no new audio. After sustained speech, allow a pause of 1.05 s plus the detector’s short release. Let playback finish before reopening the mic. Allow 20 seconds of quiet plus 150 ms for a word starting at the deadline. Abort a quiet turn without requesting a response. A complete spoken sign-off routes locally on the Mac after recognition and returns the Pro to the pending decision without a farewell or a new recording.

### How to find friction on every pass

Start with the person’s goal and both hands busy. Try it from the glass and the spoken prompts alone. Record taps, repeats, time from a pause to a reply, missed words and unexpected mic starts. Count a touch to authorize a send separately. The normal conversation needs one wake tap, zero follow-up taps and zero touches to leave. Never count a simulated opinion as user feedback.

Replay the worst interruption in `firmware/test/test_pro_sim.sh` before fixing it. Keep that test, review the rendered screens and repeat with generated speech and simulated recipients. Compare against the previous build using only timing and counts. The local firmware suite runs the hands-busy replay on every pass. Check the installed pair separately. Never record a room for testing.

### Conversation checks on the paired Mac

- The original replay reproduced a blank follow-up after a clipped 80 ms pulse. With the new detector the same pulse alone discards the turn at 20.15 s. No utterance is submitted. The first version also lost an immediate 250 ms answer and speech starting at 19.95 s. Both are now submitted on the first and second turns in the firmware simulator. Five successive long pauses renew the window past 90 seconds with one wake tap.
- With 100 simulated workers and generated speech through Deepgram and ElevenLabs, “Who needs me?”, “Next” and “That’s all, thanks” took one touch and sent no work. Both immediate and delayed follow-ups reached the second question. A separate replay used two deliberate Send touches for two simulated recipients and closed after silence. These tests bypass the physical mic and speaker.
- On this Intel Mac the audio processing loop took 0.035 μs of CPU per 10 ms block before the detector and 0.120–0.126 μs with it, across 100,000 blocks per pass. This measures host code. The Pro capture task consumes the same blocks.
- The original speech detector stayed open on a synthetic room with 20th and 90th percentile frame levels of 150 and 266, taken from numeric diagnostics. Raising the mean amplitude threshold to 275 kept both noise-only cases quiet and completed three speech cases in 100 runs each. A subsequent generated three-turn replay with the same background and an 80 ms clipped pulse before “Next” passed through the speech services. No room recording was used.
- Type checking, 2,368 tests across 13 host suites and isolated pairing passed. Each font matched 1,068 baseline screens. The new Chief screens were examined separately in the simulator. The full firmware host suite passed, including 1,100 recorder clips.
- The USB Pro reported `0.1.63-chief7` with local CLI `0.7.99-dev.chief10`. All four writes verified. Nine consecutive submitted Chief questions received nonempty transcripts and full spoken replies. The eight measured automatic mic starts were 214–265 ms after playback. Median time from the end of capture to the estimated start of playback was 2.315 s, excluding the pause detector. This uses completion timestamps and sample counts. It does not measure answer quality.

### Design for Chief and Live

The light stays centered while Chief listens, thinks and answers. The host keeps the recipient and question for a spoken follow-up. A spoken answer moves the light. Text is reserved for silent playback, a missing clip, an error or a message that needs review. The first tap on a Live tile records a voice note. The second sends it. Chief alone speaks and still previews assignments before sending.

### First-use review for every Pro build

From the firmware directory, run `PRO_REVIEW_DIR="$(mktemp -d)"` and then
`PRO_REVIEW_DIR="$PRO_REVIEW_DIR" bash test/test_pro_sim.sh`. The replay writes unlabelled 720 × 720 frames to that directory. It uses synthetic conversations. These frames come from the firmware compositor. No device, provider access or real recipients are needed.

Review the frames before reading the implementation. Give the second reviewer only a goal. Can they identify the first decision, answer the right person, find an idle favorite, send the next message, check remaining usage and get back to Chief? Compare the number of touches and page changes with the previous build. Flag every repeated instruction, uncertain recipient, hidden way back, competing choice or dead control. Fix the highest-cost hesitation, preserve its failing replay, then rerun the sequence. Test synthetic speech separately from physical interaction and record the difference.

### Paired Pro review on December 27

- The first independent review found that three dots hid the destinations. The chart and grid now double as shortcuts. A floating question looked like it belonged to the wrong tile. Each question now appears on the correct tile, and stays with the name during a voice reply. A second pass found a dead back arrow while recording. A live meter takes its place.
- Live runs one direct message per tap. A simulated 100-worker team started with two recent opens at positions 77 and 92 in the input list. Both appeared first. One swipe and two taps delivered two real speech transcriptions to two simulated recipients. The order stayed fixed through both receipts and updated on the next visit. Zero worker windows opened.
- One tap started a three-turn conversation with generated speech, simulated room noise and an 80 ms opening burst before the second utterance. Speech stopped the conversation on the third turn. A separate run confirmed two question replies with two deliberate approvals, then timed out in silence without a third submission. No test messages went to real workers.
- On the Mac, three 50-frame passes of the same 100-worker fixture took a median of 479 µs per full raster on the unpaired grid and 433 µs on the paired grid. Median scene builds took 21 and 19 µs. Best 24-row strip runs took 359 and 369 µs respectively. Replacing the repeated circles of the back arrow with two triangles reduced paired drawing commands from 124 to 91.
- Installed CLI `0.7.99-dev.chief11` on the paired Mac and firmware `0.1.63-chief8` on its USB Pro V3. The CLI type checks, 2,377 tests in 13 suites, the bundled Chief end-to-end test and the firmware host suite passed. Both fonts matched 1,068 golden frames each. The paired walkthrough adds the 30 separate frames above. The bundled device image passed all four write verifications.
- The backend reconnected with 20 available agents. At 181 seconds the Pro reported 1,503 received frames with zero sequence gaps, corrupt frames or malformed messages. The display slept on lock. The microphone, speaker and physical touches after this installation have not been evaluated in person.

### Returning to a decision

- On the paired Mac, system sleep was off and display sleep was set to ten minutes. macOS still reported the session unavailable during display sleep. The old firmware could appear ready, collect speech, then show a connection error. After the change, the first touch on sleeping glass requests display activity. A separate tap starts voice after the computer reports that the session has returned. A touch held across that transition stays consumed. An incoming alert wakes only the Pro and reveals no agent text. The session keeps its Live ordering.
- Five simulated turns with a 19-second pause kept the previous answer visible while the next sentence was spoken. Short spoken facts can use separate lines so a reset time stays together. A question being answered stays visible even if another question takes first place.
- A 100-worker replay used generated speech and simulated room noise with live transcription and synthesis. After four completed turns away, “What did I miss?” yielded the count, the first agent and their question. A spoken answer opened the matching preview without a second tap. Another replay used two simulated confirmations and allowed the final 20-second window to expire without sending silence.
- Three 50-frame passes on this Mac measured median scene build times of 5 µs for listening, 14 µs with a spoken answer visible and 10 µs with a question visible. Full rasters took 132, 174 and 170 µs respectively. These are host measurements. Touch, simulated display requests and room audio in these tests were programmatic. They do not exercise the physical panel or a real macOS wake.
- Installed CLI `0.7.99-dev.chief12` with firmware `0.1.63-chief9`. The cable reconnected after all four flash hashes matched. At 181 seconds the Pro reported 1,565 incoming frames, two corrupt frames and two sequence gaps, unchanged since the first minute, with zero malformed messages and no crash.

### Dictating a reply

The single action on an answerable card is **Reply**. A tap on the light remains a general conversation. A tap on **Reply** starts the same microphone with the visible question pinned. The question and recipient stay on screen while talking. Chief can suggest a response on request. Plain dictation opens a preview with the transcribed wording. The current confirmation is still necessary. If another question becomes more urgent during dictation, it cannot take over the reply.

- The old replay failed to keep the selected question on screen and did not open a microphone on the bottom action. The updated replay tested replacement during a tap, replacement during recording, dictation, cancellation, the general conversation, and the two-step plan. All 33 frames passed with both the simulator and the image’s font. The two font baselines each matched 1,068 screens. Both cable configurations passed 2,453 checks apiece. App, voice and screen tests passed.
- In a synthetic 100-worker replay a full sentence initially went through the general model, which the test blocked. After the change it appeared verbatim on the preview without a general model call. The mock recipient received those words only after **Send**. A separate replay verified the count and question after returning to work. Only generated test voices and synthetic tasks were used for the provider checks.
- On macOS the broader 15-suite run passed 2,522 tests. A final change kept the focus ID through transcription. The 283 focused tests, final type check, bundled end-to-end test and the two voice replays passed after that change.
- Installed CLI `0.7.99-dev.chief13` and Pro V3 firmware `0.1.63-chief10` on the paired Mac and board. All four writes passed their hash checks. The Mac reported the Pro attached with 20 agents available. The Pro reported two complete audio playbacks after restart. The new Reply touch flow was exercised in the simulator.

### Design for navigation

Swipe horizontally between Decisions, Chief and Live. Vertical motion scrolls the current list. The tabs scroll together under a pinned grid control. The layout is shared across all filters on this Pro. App picks wait for the matching list in the grid. Membership and delivery use existing IDs. The voice uses one delivery tag at synthesis. The screen, memory, agent messages and previews never receive that tag.

On Home the first tap starts talking immediately unless a pending message can take a double tap. In that case allow 250 ms for a second tap before opening the mic. A hold takes priority and consumes the lift. The active alert must finish playing while Home is visible and the priority still matches. Wait 180 ms after playback before starting capture. Interrupting speech, muting, switching away or locking cancels the invitation. A spoken follow-up goes to Chief with the existing context. An unanswered 20-second window discards the recording. Sound and speech use the existing paired voice path, with no new storage or permissions.

Live sorts by the time a person last prompted each session. A newer prompt wins even over many earlier messages. A paired computer may supply Codex and Claude Code prompt times from the local accounts' input histories. Read only bounded tails on connection and changes, privately on this computer. Prefer an exact engine session or its observed ID. When the binding is missing, use the unique local directory match described below. Keep only identity, directory and time in memory. No prompt text is sent, logged or stored. Local input history only exists where the person prompted the agent. Successful direct sends and confirmed Chief messages to any connected machine use the existing private per-device history, capped at 64 recipients for 30 days, with a digest and timestamp only. No new service, core dependency or wire data. Send at most nine ranked IDs to this device. Without evidence, let the device put questions before working and idle agents. Update the top row on a new prompt. Leave keys in place during a touch, voice note or receipt and while scrolled away.

### Paired Pro check, December 27

The simulator reproduced the old app room, fixed All tab, changing tile sizes, spoken captions and duplicate Today counts before the changes. The new walkthrough replays a ChatGPT selection with the app list arriving before its threads. It checks a one-thread grid, a return to All, switching apps on the Mac, reselecting the loaded app and a single swipe home. A separate replay compares the exact positions of the first three tiles before and after filtering.

The Today scenes cover a working agent, a shared failure, pending checks, an exhausted allowance, a missing reading, focus and a queued review. The headline either opens Review or plays a brief. Spoken answers, silent answers, fallback text and the remaining follow-up time after an empty transcript have separate checks.

On macOS the simulator passed with address and undefined behavior sanitizers using both the bundled and release fonts. The app and voice replays passed 215 checks. Both font runs matched 1,068 reference screens each. The local build gallery contains 51 simulator screens and a 16-second sample of the firmware renderer driven by synthetic audio levels. These use sample data.

### Design for a spoken update and a voice note

Double tapping amber asks the paired Chief for the current question or update. The host uses the same owner-scoped, unlocked sources and speech service as a spoken request. A reply stays attached to the question that was spoken and still needs a separate send. Muted mode reads locally on the display. Leaving Home discards an open recording.

Live orders the roster by the last submitted prompt or successful voice send. A missing local session ID may use a unique match between an active agent's working directory and a submitted prompt since registration. Codex's existing read-only index supplies up to 200 thread directories. Claude's history supplies its project path. Exact identities take precedence. Ambiguous matches are skipped. The match affects ordering only. No paths, prompt text or session bindings enter the device frame, desk file or logs.

Use the same owner-scoped reads. Count each enabled account on each reporting computer once, choosing its tightest current window. Do not identify people or infer shared subscriptions from identical labels. Only counts, percentages, window type and the earliest relevant reset cross the cable. An account with an old reading contributes to the unknown count. The device receives no account name, login, new identifier or history. The top decision opens the actual request by ID. After unlock or reconnect the host refreshes the data.

Keep tab membership in memory during a desktop window change on a paired Chief connection. Use only the existing IDs and show a tab only while a driveable session still belongs to it. A replacement list wins. Voice note delivery keeps its original destination until a deliberate second tap. Chief alone ends a spoken turn on silence.

### Prototype checks for 0.1.63-chief14

The paired build uses CLI 0.7.99-dev.chief16. The macOS gesture replay first reproduced a double tap opening a card, a blocked sideways swipe, an early Live send, a missing grid control and a stale top row. It now checks the spoken question, silent reading, a fresh mic after playback, swiping away without delivery, a long pause before a single send, and 3×3, 2×2 and 1×1 with team filters. Both font builds passed. The separate host tests exercise ranking without a bound session, ambiguous matches, account pools and a reply staying with its original question.

The host tests use synthetic conversations. They do not measure real speech accuracy or speaker quality. Changing the grid affects only this screen. The firmware build target is ESP32-P4 V3.2.

### Design for project questions

When the owner asks about a named project, the paired device service matches its Harness tab or a named worker in the current fleet. It reads up to two recent masked result headlines per worker and the latest assistant update if available. A follow-up refreshes the matching workers and can include the latest short, masked card body (at most 250 characters) for details missing from a headline. Existing pending decisions explain blockers. These are short reports, never raw terminal contents, full chat, prompts, code or files. A work-in-progress update is distinct from a completed result. The owner gets an explicit gap when a report is missing.

Chief keeps the last update and last recap per worker in two in-memory maps of up to 256 entries each. They use existing events. No new background requests or model calls. An explicit overview uses these events and waiting decisions from up to 24 visible projects, prioritizing questions and failures. A named project takes precedence over general shipping statistics. A short follow-up uses the same topic for up to a minute. “Here” means the selected Harness tab.

On a named question, fill gaps for up to six visible workers, three at a time, with a shared 1.1 second deadline. Prefer an exact worker, project lead, blocked workers and recent activity. Use the same authorized local or cross-computer summary read as agent details. An offline computer can be counted without reading it. Send only the matched team's short, masked reports to the existing staging relay on the owner's explicit question. Keep the topic in memory for the conversation and forget it on navigation, lock or disconnect. The rolling time index below stores no report text. A project answer cannot send, approve or watch anything. Count sources and read time without logging names, content or identifiers.

### Earlier allowance prototype

Only older prototypes use the Today view. In the paired USB frame include one remaining percentage per enabled account, in provider and computer order. Use the tighter current limit and mark a missing reading as unknown. Only ordinals and percentages appear. No account names, emails, identifiers or credentials leave the host. At most 12 computers with 32 accounts per provider per computer contribute. The existing spoken quota summary remains separate. A tap on a decision passes the chosen row ID through the paired control channel and checks it again before speaking. A changed decision cannot receive an answer to the prior one.

### Design for Decisions and the Live layout

Decisions uses the existing question rows and their IDs. Show only requests waiting for the owner. A tap carries the ID from touch down back to Chief. The list never asks for account data. Voice questions and proactive alerts still use account readings on the Mac.

All and every team on one Pro share one layout choice. Store only the column count, one byte from 1 to 3, with the display settings in local NVS. Default to 3 for missing or invalid data. Save only changes, after releasing the display lock. A layout is a screen preference. Each Pro keeps its own. The current tab and scroll position stay in memory during navigation so a swipe home never writes a name or ID to persistent storage.

### Design for the morning briefing

Keep a rolling index of the most recent report per worker on the paired computer. Record only a worker digest, a digest of the normalized headline and the time the device service received it. Keep up to 256 entries for 12 hours. Expire before reading or writing and clear with “Forget everything”. Reuse the private per-device file and its batched atomic writes. Nothing new goes into the daemon core, firmware storage or cloud history.

The host already receives turn events. No idle inference or background transcript reads. Lock clears the words in memory. On demand, resolve the current fleet and tab membership across machines and match the latest masked summaries against that index. Only matching reports count as observed in the window. Unmatched reports may describe current context but cannot establish overnight work. State the limit of coverage when evidence is missing. A disconnected computer cannot contribute a live report. Each screen’s observation window is local to its paired host.

Read at most eight missing project summaries for a briefing or six workers for a named question, in three lanes with one shared time limit. Send only bounded, cleaned excerpts from the selected reports, questions and live work to the existing voice model. Ignore any proposed action from that response. Measure sources and time without logging content or identifiers.

### Design for a quiet night

“Good night” ends the conversation without a spoken reply. Hold unsolicited speech until the next deliberate conversation on this Pro. Reconnecting, unlocking, a clock change and background reports cannot start speech. Keep one Boolean in the same private per-device state, independent of the speaker mute and notification chime. The Mac keeps collecting report times. The next tap to speak or to hear a decision ends this pause. No schedule, new screen or audio recording.
