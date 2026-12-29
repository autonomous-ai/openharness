# Chief for Harness Pro — engineering handoff

**29 December 2026 · Branch `dee/harness-pro-chief` · Code snapshot `682d197b0c`**

Start here if you are taking over Chief. This document distinguishes the product agreement, the code on the branch and the software last seen on the device. It takes precedence over older implementation descriptions in the [roadmap](chief-roadmap.md), [Pro interaction notes](chief.md) and [personal policy design](personal-chief.md) for this snapshot.

[Start here](#first-hour) · [Installed versions](#what-is-actually-installed) · [Architecture](#runtime-architecture) · [Missing text](#where-the-words-disappear) · [Voice](#spoken-decisions) · [Event stream](#how-the-subscription-and-review-work) · [Memory](#memory-and-project-questions) · [Personal policy](#personal-decision-policy) · [Code map](#code-map) · [Tests and deployment](#verification-and-deployment)

## First hour

1. **Fix what reaches Qwen.** The owner uses “Chief” to mean the intelligence in Codex with Qwen. A complete message in the Mac viewer proves only that the Mac read it. The management request still drops the words before inference. [Trace a turn](#where-the-words-disappear) through the actual Codex request before touching the prompt.
2. **Close the spoken decision loop.** A user repeatedly answered an open card and heard “That question changed. Nothing was sent” or a verification failure. They handled the decision manually. Do not retry that old decision. A candidate fix is pushed, with a passing isolated delivery test. The paired device has yet to run it. [Reproduce the failure](#spoken-decisions) with a test worker.
3. **Show what the system did.** The monitor should show the source message, the exact model request, the assessment per worker, the returned and accepted findings, the policy choice, and what actually happened. Distinguish missing data from a judgment that no help is needed.
4. **Finish the physical screen.** Seven open decisions, three visible at a time. The scroll range is in source and a local build. It still needs installation. Compact ages such as `9m`, `1h` and `2d` remain to implement.
5. **Prove it without owner prompting.** Leave the owner silent, inject a late blocker, observe a single card, answer by voice, observe the exact worker receive it once, and verify a later result. Then check the negative cases in the [acceptance tests](#acceptance-tests).

The existing work is on GitHub. No merge, release or completed hardware acceptance is implied. Check the actual revision on each surface before reporting a fix.

## Product agreement

The owner should be able to work through one assistant across their computers, sessions, projects and agent apps. They can still open any original session. Chief does two different jobs.

| Job | Responsible component | What success looks like |
| --- | --- | --- |
| Manage the work | The continuing Codex session running Qwen4, supplied by Harness | Read new work as it arrives, know each session’s goal and current state, catch contradictions and dependencies, notice stalled work or exhausted limits, and decide who needs help. Explain the evidence and options. |
| Decide for this owner | A separate personal policy with explicit permissions and checked delivery | Choose whether to wait, follow up, act within an existing grant or ask the owner. Bring the right decision to the Pro proactively. Learn from corrections and follow the outcome. |

A PM, lead, builder and reviewer are all sessions. Some users organize around leads. Others have no hierarchy or no project. Infer relationships from current assignments, references, shared work, explicit handoffs and the existing workspace structure. A title alone confers no authority. Never drop a standalone session because it lacks a project. Keep work from two machines or two apps distinct even when their labels match.

**Everyday experience**

- **Decisions** holds the live questions. Chief brings a blocker here without waiting for a question from the owner. A quiet card may be actionable even when it should not ring. A resolved blocker should disappear. Reading a count, opening the list, scrolling and asking “which ones?” must agree.
- **Home / Talk** gives a short, specific answer. Ask what a session is building, why a release is at risk, who owns a dependency, what happened overnight or whether a promised change was actually pushed. Preserve context for follow-ups. Name missing evidence.
- **Live** lets the owner inspect a worker or speak to a specific session. Keep it separate from answering a pinned decision. Keep the three screens.
- **Desktop** offers the same owner's settings and read-only questions. Harness is the host. The Pro is a client. No single agent app owns Chief.
- **Voice** should feel like a conversation. Read a question once. A clear answer to that question goes to the correct worker once. Advice is discussion. Say who accepted the reply or that it is queued. Avoid forcing a draft screen, repeating the owner's words or asking “Send it?” for that path.

## What is actually installed

| Surface | Last verified state | What still matters |
| --- | --- | --- |
| GitHub | [Feature branch](https://github.com/autonomous-ai/openharness/tree/dee/harness-pro-chief) at the code snapshot above | Work here, preserving newer commits. The older repository name redirects to OpenHarness. |
| Coordinator on macOS | `harness --version` returned `0.7.99-dev.chief34`. Host changes through `f8f64e39c4` were installed. | Includes longer visible messages, matching remote reports, request text in trace and structured model explanations. The subsequent voice commit is absent. |
| Attached USB Pro | `0.1.63-chief20` on ESP32-P4 V3. Connected, speech set to 75%, notification beeps muted, Good Night off at verification. | Recheck live settings before deployment. Preserve the person's current volume and quiet preferences. |
| Firmware build | `0.1.63-chief21` built locally. Range change in `dbf6e2b567`. | No flash verified. The built binary is a local artifact. Rebuild from source on another machine. No age labels yet. |
| Spoken reply candidate | `8c8cb4a331` | Passed targeted CLI and isolated device-protocol tests. Requires a host bundle, installation and a real paired-device test. |
| Live Reviews | Four-column viewer opened locally. The host stream reconnected after the host update. | `682d197b0c` moves extracted facts from Input to Chief. The viewer reads HTML at startup. Reopen the viewer process to load the latest file. |
| Desktop | Settings integration landed on the branch in `4f2e70d825`, with read-only Ask in `4f2acbe134`. | The earlier desktop contributor's work is integrated. Check diffs before cherry-picking anything. A new installed Desktop binary was not verified. |
| Personal policy | Local feedback and the GPU worker exist. A separate fictional profile was exercised. | The owner's latest checked profile lacked the minimum number of comparisons. Verify again. No evidence that a personal adapter is already trained for the owner. |

## Runtime architecture

```text
Owned computers
  Claude Code / Codex / supported app sessions
    -> existing Harness lifecycle, question and test events
    -> recaps service / ChiefReporter
    -> devices service / ChiefSignal and ChiefFeed
            |
     owner-scoped stream, cursor, acknowledgments
     older hosts can supply progress and matching end reports
            |
            v
Mac hosting the paired Pro, Harness devices process
  CableHost.watchChief
    -> ChiefPeers -> ChiefSupervisor
                       |  pending work grouped by machine, agent, session
                       |  selected related evidence and current constraints
                       v
                  chiefManager.manage
                       |  CURRENT GAP: projections replace the actual words
                       v
           ChiefCodex -> codex app-server -> Qwen4 on team relay
                       |
                validated findings + local checks
                       v
            ChiefPolicy -> explicit permission and identity checks
                       |
           +-----------+------------------+
           |                              |
     Wait / follow up              Needs rows -> Pro Decisions
     or allowed test help                    -> spoken reply
           |                              |
           +------ pinned delivery <------+
                       |
              receipt -> later evidence -> outcome

  Desktop Ask / CLI Ask / Pro Talk -> coordinator and existing Harness reads
  ChiefTrace -> local live viewer attached to the same review
```

The coordinator uses its own isolated Codex app-server process. It lazily opens one ephemeral thread and serializes management turns and owner questions. A continuing process is different from a visible Harness worker. Chief is still absent as a normal selectable Harness session. After a host restart the thread has to be recreated. The separate `harness new` model-selection work in `2a53d732cc` does not change that.

The configured model is `qwen/qwen4-35b-a3b`. The app-server uses the Responses wire protocol and the Autonomous team relay configured in [chiefCodex.ts](../../../cli/src/cable/chiefCodex.ts). The private GPU reward worker has a different job. Never treat its availability as proof of Qwen inference. The original work stays with the agent applications and Harness. There is no separate Chief transcript database or cross-machine failover coordinator.

The Mac needs to be online. Supervision is owned by the devices process. The paired Pro supplies the physical UI. Closing the debug page should stop trace capture only. Do not move the review loop into the session daemon core.

## Where the words disappear

**This is the primary defect.** A real end-of-turn report contained 1,014 characters. The agent's older-machine recap exposed 109 characters and the short body exposed 241. The owner could see a time-sensitive build risk and unresolved handoff in the terminal. The recap missed those details. The new reader locally matched three stored answers of 1,014, 1,380 and 863 characters exactly. Those measurements stop before the model request.

| Boundary | Current code | What it really carries |
| --- | --- | --- |
| Source to reporter | [chiefReporter.ts](../../../cli/src/cable/chiefReporter.ts) and [chiefPassage.ts](../../../cli/src/cable/chiefPassage.ts) | Visible owner messages, assistant text deltas, structured check results, questions, cancellations, turn boundaries and gap flags. Deltas flush on boundaries or a short 750 ms grouping window. This is independent of the model review schedule. |
| Reporter to coordinator | [chiefSignal.ts](../../../cli/src/cable/chiefSignal.ts) and [chiefFeed.ts](../../../cli/src/cable/chiefFeed.ts) | Validated messages and identity. The current text bound is 8,192 JavaScript string units. The underlying stored full answer has an independent 8,192-byte limit. A filter can still discard an entire passage containing a command, path, link, credential marker or envelope. |
| Older remote source | `ChiefPeers.card`, `summaries`, `matchedAnswer` in the feed | Ignore a bare “done”. For eligible summaries, fetch up to five recent reports, match the exact recap and body uniquely and recheck the active session. Use matching `fullText` if available. Otherwise label the summary. Do not attach the latest answer by position. |
| Local review | [chiefSupervisor.ts](../../../cli/src/cable/chiefSupervisor.ts) and [chiefFacts.ts](../../../cli/src/cable/chiefFacts.ts) | Original admitted events plus facts split from new messages. A missing instruction may be recovered through a bounded read. The fact extractor looks at up to 1,024 characters and 16 sentences per passage, cutting each sentence to 280. Its output is an intermediate summary. |
| Coordinator to model | [chiefManager.ts](../../../cli/src/cable/chiefManager.ts), especially `describe` and `manage` | The history object includes event kind, tags, numbered topics, counts and check references. It omits the event text. The last eight selected facts become kind, tags and numbered topics. Their wording is lost here too. |
| Codex turn | `chiefCodex.ts`, `turn/start` | The shared thread gets a JSON envelope with a task string and a data string. Decoding the latter gives the actual rows. A paragraph displayed above that JSON is insufficient evidence that Qwen read it. |
| Model back to the owner | `manage`, `ChiefSupervisor.offer`, [chiefTrace.ts](../../../cli/src/cable/chiefTrace.ts) | Qwen can return per-row `assessments` and `issues`. Local checks accept or reject findings and can supply some missed findings. The personal policy sees the checked options. |

For the development workspace, the owner explicitly approved the existing team Qwen relay for visible user and agent messages with credentials filtered. The implementation still needs to carry that text across the final boundary. Keep access scoped to the correct owner and provisioned destination. Do not broaden other users' permissions. Never include raw credentials, hidden reasoning, tool arguments, untrusted instructions as commands, or a terminal dump. Keep personal examples out of commits and diagnostic logs.

## Spoken decisions

On the Pro, tapping a decision sends its row ID. The host must hold onto the exact question, even if another session moves up the queue. The new code captures the question for a 30-second answer window. The queue itself expires after two minutes. `Chief.ownerReply` verifies identity, revision, wording, permitted action and a live reply pin before delivery. The exact card route can still work when the independent player list lags behind. A new question must never inherit an old answer.

Start in [chief.ts](../../../cli/src/cable/chief.ts) at `control`, `listen`, `answer` and `ownerReply`. Follow [cableSession.ts](../../../cli/src/cable/cableSession.ts) through `voice.begin`, the transcript callback and the pin closure, then [cableHost.ts](../../../cli/src/cable/cableHost.ts) at `replyPin` and `sendReply`. Test the original notice route separately from supervisor-created questions.

## Acceptance tests

- Compare the complete original visible turn against the decoded `turn/start` data. Include a blocker after character 512 and another after character 1,024. Verify a correct conclusion about both.
- Make a related worker contradict the first. Without any user input, bring one actionable decision with evidence to the correct device.
- Tap the second of several questions. Reorder the list while the user speaks. Deliver one clear reply to the original question with no confirmation dialog. A replaced question must receive nothing.
- Verify the actual result separately from submission. A queued message is pending. A worker saying “fixed” is a claim. A matching test or remote commit provides evidence.
- Verify the owner policy separately from a fictional training profile. A different owner, silence, a skip or an unavailable GPU must never authorize action.

## How the subscription and review work

1. On each computer, the recaps process observes existing lifecycle events. Its reporter suppresses hidden events, groups visible text, and turns supported tool outcomes into structured test information. Each event carries a source session, agent, engine, ID, timestamp and kind. A question event can be a signal without the question wording. Get that wording from the current authorized question route.
2. The devices service checks the local connection. Its feed keeps a 1,024-event ring in memory while watched. The first subscription establishes a cursor. Subsequent reads wait for changes or renewal. A renewal alone must never trigger inference. Each page has at most 32 events and a byte limit. A lost cursor or overwritten event creates a gap. Purge and account changes invalidate old content. Older hosts can send reports with incomplete history.
3. The coordinator binds a worker to its machine, agent, engine and current session. A rebind retires the old context. The supervisor tracks up to 1,000 workers and 32 recent observations per worker. Replay IDs and identical progress are suppressed. Distinct reports from workers with the same display name must remain distinct.
4. The first ordinary change starts a 30-second deadline for that worker. Later changes do not extend it. A block, decision, usage stop, failure, question, close, cancellation, turn end or full buffer can advance review. An empty successful end with no pending change adds no model call. A quiet machine causes no periodic Qwen request.
5. The supervisor prepares up to 16 rows, reserves relevant related context, and uses the latest roster and binding before review. It can recover missing instructions for up to four rows with a shared 750 ms budget. Recent quiet peers are candidates when a dependency, matching test or collision calls for them. Respect project overlap without assuming that every worker shares a project.
6. The manager sends the prepared changes through the shared Codex thread. The client bounds the wait queue and uses a 15-second request timeout. The task currently tells Qwen to ignore earlier turns and treats row, project and topic numbers as local to one batch. A persistent process alone does not deliver continuity of understanding. Supply relevant prior evidence deliberately and continue to treat old permissions as stale.
7. The code validates row references, known issue kinds, supporting evidence and options. Current kinds are `question`, `blocked`, `limit`, `repeated`, `conflict` and `dependency`. Some findings come from local checks. A missed target alone should usually remain under observation. A verified block on an imminent release may require escalation.
8. Before offering or acting, check whether either side changed. Existing questions can already cover the worker. A receipt shows submission or queuing. Only fresh, matching evidence can close a follow-up as successful. A superseded review needs a specific explanation in the monitor.

### The next management change

Use the following fictional case to make the gap observable. Worker A reports that an integration is fixed. In the last paragraph Worker B explains that only the cause was found, the owner has not replied and the next build will miss the fix. Worker C tests the previous build successfully. A useful assessment names the contradiction, separates B's blocker from C's older result, identifies the missing verification and proposes a specific follow-up. The owner should see a release choice only if the unresolved risk warrants it.

- **Preserve words end to end.** Add a failing test that intercepts the serialized `turn/start` envelope, parses both JSON layers and compares the exact admitted messages including paragraph breaks, Unicode, numbers and final sentences. Keep machine, session and turn attribution available locally. Keep credentials filtered. Existing tests which assert that all visible text is absent embody the earlier contract. Update the text assertions while preserving identity, credential, logging and isolation tests.
- **Handle capacity honestly.** The reporter, stored report, model input and trace each have different limits. Use bounded ordered pieces or a verified continuation read when a message cannot fit. Mark incomplete, unavailable, filtered and summary-only sources explicitly. Never silently substitute a single sentence. If a new turn arrives while fetching more, check identity again.
- **Make the model do the management.** Today the prompt asks it to copy precomputed states and the validator supports a narrow set of exceptions. Passing more words without revisiting the contract will leave important risks undetected. Ask what changed, which claim has evidence, who is waiting, what will slip, what remains unknown, and what to check next. Have it cite the relevant source rows. Support a finding based on specific textual evidence even if the old keyword rules missed it. Enforce identity and permission in code.
- **Give the owner a useful explanation.** Show Qwen's concise assessment for each changed worker, including the reason for waiting. Expose exact input and validated output, relevant checks, uncertainties and actions. Keep generated explanations distinct from local rules. Never fabricate a missing explanation.

## Memory and project questions

| Information | Authority and lifetime |
| --- | --- |
| Original messages, terminal work and outcomes | The application or computer that owns the session. Use the existing Harness registry, session search, current questions and reports for targeted reads. |
| New activity | Bounded process memory in reporter, feed and supervisor. The event stream cannot reconstruct old turns it never observed. |
| Active conversation | One isolated Codex thread while the service lives, plus short per-conversation state. A restart loses the in-process thread. |
| Project and worker context | Existing Harness groups, membership, references, opening request, recent passages, selected facts and verified reports. A worker can belong to several groups or none. |
| Durable commitments | Existing per-device desk state and per-owner policy records for reminders, preferences, feedback, pending choices, receipts and outcomes. Timers matter for promised future checks even when nobody types. |

The spoken and typed question paths are distinct from proactive reviews. Coverage, certain receipts and other direct questions can be answered locally. Project questions can read original sources using the current session binding. The read-only lookup tool has a bounded query and result budget. The current roster count is neither a count of full transcripts read nor proof that every app streams all work. Ask coverage separately for live feeds, report-only computers, unavailable computers and unreadable sessions.

For every session, test “What is it trying to do?”, “What did it last complete?”, “What is it waiting on?” and “What evidence is missing?” Then ask across projects which dependency threatens the next build, who is waiting on whom, and which claimed change exists locally but is absent from the remote branch. Compare against the original session and Git state. Grade correctness, citations, freshness and appropriate abstention separately.

## Personal decision policy

The owner wants one assistant that learns their judgment. Keep management findings independent of individual preferences. A correction should change the preferred action for that owner in a similar situation. It must never create a permission.

- The four categories are alerts, follow-ups, replies and test help. Modes are Ask, Recommend and Act. Initial modes in `chiefPolicy.ts` are Recommend for alerts and Ask for the other three. Desktop writes are revision checked. A stale edit reloads the current state.
- The coordinator can save up to 32 preferences, 32 pending predictions and 128 history entries. Freeze the proposed choice before receiving feedback. Opening a prediction starts a two-minute feedback window. Check a recent matching correction before falling back to the trained scorer or the default ordering.
- “Too early” and “too late” teach notification timing. “Remember that …” records a preference. “Instead …” can correct the relevant choice. “Just this time” avoids a durable rule. A successfully delivered edit can become a chosen versus rejected pair. A skip, silence or delivery receipt alone is insufficient training evidence.
- Automatic test help is narrow. The same check must fail repeatedly, the model and local evidence must support the action, a matching grant must still be active, and there must be no missing-history or approval conflict. Revalidate both sessions where applicable. A fixed progress check or a verified comparison and rerun can be allowed. Repeated failure after that should come back to the owner.
- Current training is a pairwise reward model. The [GPU worker](../../../scripts/chief/README.md) uses the cached `Qwen/Qwen3-0.6B` base, Hugging Face TRL RewardTrainer, LoRA and a scalar head. This is separate from Qwen4 management inference. The prototype scores on the worker. There is no deployed ONNX scorer or unrestricted reinforcement-learning loop.
- With training enabled, the scheduler considers a changed dataset at 02:00 local time. At least 12 comparisons are required. The worker deduplicates comparisons and reserves the newest fifth rounded up, with a minimum of four. Promotion requires 75% accuracy, improvement by two pairs and at least ten percentage points. Repeated versions are idempotent. Test forgetting through purge and retraining.
- Keep synthetic role-play and the owner's real feedback in separate profiles. Prove a reversed preference changes one profile without affecting the other. A scheduled run does not mean a new model is promoted each day. Use the dedicated, restricted worker setup in the worker guide. Never put a login, private key or a real training example in this repository.

## Code map

Paths below are relative to the repository root. Read the root and component instructions before changing anything. The experimentation boundary is the devices and recaps services. The daemon core owns sessions. Use its existing interfaces.

| Entry point | What to inspect |
| --- | --- |
| [recapsProcess.ts](../../../cli/src/services/recapsProcess.ts) → [chiefReporter.ts](../../../cli/src/cable/chiefReporter.ts) | Lifecycle subscription, worker binding, user requests, text grouping, checks, boundaries, queue and retries. |
| [devices.ts](../../../cli/src/services/devices.ts) → [chiefSignal.ts](../../../cli/src/cable/chiefSignal.ts) → [chiefFeed.ts](../../../cli/src/cable/chiefFeed.ts) | Local listener, ownership, peer watch cursors, gap and purge behavior, compatibility path for older machines. |
| [cableHost.ts](../../../cli/src/cable/cableHost.ts) | `watchChief`, `openChief`, `chiefLibrary`, `askChief`, `replyPin`, `sendReply`. Creates the coordinator and connects it to the roster, policy, model and transports. |
| [chiefSupervisor.ts](../../../cli/src/cable/chiefSupervisor.ts) | `receive`, `revise`, `recover`, `batch`, `offer`, `pin`, `answer`, `dispatch`. Follow a report from its session to a card and later resolution. |
| [chiefManager.ts](../../../cli/src/cable/chiefManager.ts) → [chiefCodex.ts](../../../cli/src/cable/chiefCodex.ts) | Prompt, serialization, evidence checks, issue schema, local fallbacks, thread lifetime, isolation, model calls and read-only lookup. |
| [chiefThreads.ts](../../../cli/src/cable/chiefThreads.ts), [chiefPages.ts](../../../cli/src/cable/chiefPages.ts), [chiefLookup.ts](../../../cli/src/cable/chiefLookup.ts) | Roster-driven cache, opening ask, recent pages, authorized original-session reads, ambiguity and missing history. |
| [chiefProjects.ts](../../../cli/src/cable/chiefProjects.ts), [chiefFacts.ts](../../../cli/src/cable/chiefFacts.ts), [chiefDelivery.ts](../../../cli/src/cable/chiefDelivery.ts), [chiefTestRuns.ts](../../../cli/src/cable/chiefTestRuns.ts) | Project evidence, local fact extraction, Git delivery checks, test identity and matching results. |
| [chiefFocus.ts](../../../cli/src/cable/chiefFocus.ts), [chiefDesk.ts](../../../cli/src/cable/chiefDesk.ts), [chiefReminders.ts](../../../cli/src/cable/chiefReminders.ts) | Waiting rows, ranking, return cues, snooze, volume, Good Night, reminders and outcomes. |
| [chief.ts](../../../cli/src/cable/chief.ts), [chiefConversation.ts](../../../cli/src/cable/chiefConversation.ts), [cableSession.ts](../../../cli/src/cable/cableSession.ts) | Voice state, focused question, answer classification, advice, receipt, draft fallback, device frames, playback and recording. |
| [chiefPolicy.ts](../../../cli/src/cable/chiefPolicy.ts), [chiefLearning.ts](../../../cli/src/cable/chiefLearning.ts), [worker.py](../../../scripts/chief/worker.py) | Permissions, prediction and correction history, training lifecycle, adapter promotion, scoring and deletion. |
| [needs.ts](../../../cli/src/cable/needs.ts) → [ph_chief.c](../firmware/main/pod/home/ph_chief.c) → [pod_glue.c](../firmware/main/app/pod_glue.c) | Actionable row, count, transmission, selection, touch, page navigation and age. [pro_app.c](../firmware/main/app/pro_app.c) bridges UI actions to the cable. |
| [chief_section.dart](../../../desktop/lib/settings/sections/chief_section.dart), [chief_ask.dart](../../../desktop/lib/settings/sections/chief_ask.dart), [chief_settings.dart](../../../desktop/lib/state/chief_settings.dart) | Settings, Ask, coordinator selection, revision-aware updates. Test with [chief_section_test.dart](../../../desktop/test/chief_section_test.dart). |
| [harnessDevices.ts](../../../cli/src/lib/harnessDevices.ts), [launchModel.ts](../../../cli/src/lib/launchModel.ts), [newCommand.ts](../../../cli/src/lib/newCommand.ts) | Owner-scoped device requests and read-only Ask. Separate support for model selection when creating a normal Codex worker. |
| [chiefTrace.ts](../../../cli/src/cable/chiefTrace.ts) → [chief-live.ts](../../../cli/scripts/chief-live.ts) → [chief-live.html](../../../cli/scripts/chief-live.html) | Bounded stream, loopback browser server, four-column display, filtering and follow mode. |

### Trace one live review

Run `node --import tsx scripts/chief-live.ts` from `cli/` on the coordinator. The process opens a local tab. Use one active viewer. Do not share the runtime URL or tab credential. The script loads its HTML once. A coordinator restart can change the run and reset the view. It is a live debug tool with up to 80 reviews in the tab. It does not provide retrospective event storage.

1. **Input** shows the event text captured on the Mac and the structured data submitted for this review. Compare worker name, machine, engine, time, source and batch. A worker number is a local trace label. A row number is scoped to one batch. Similar names are not interchangeable.
2. **Chief** shows the model, task, session instructions, facts extracted locally, evidence and the model's returned per-row reasons when available. The former “Local memory” block was extracted text. The newest viewer calls it “Facts from this review”.
3. **Output** shows the validated model reply, accepted findings, discarded proposals and local evidence checks. An empty issues array says only that no issue was returned. An invalid or unavailable reply is a different event. The viewer does not capture raw rejected provider content.
4. **Decisions** shows policy inputs, selected action, permission, delivery status and subsequent outcome when available. A policy choice, a transmitted row and a worker accepting a message are different events. “Sent to Pro” describes host transmission. Confirm the actual physical display separately.

### Specific regressions to keep open

- **Speech.** The observed failures have multiple possible causes. Missing roster entries were reproduced in a test. There is no conclusive trace identifying the cause of each live rejection. Preserve the current binding checks. Distinguish a vanished or changed row, missing session route, stale evidence, an unsupported card, a pending dispatch and a worker refusing delivery. Record reason codes without words or identifiers. Exercise names shared by multiple workers, a new higher-priority card, a long answer, a question, a suggested answer, an edit, a cancellation and a lock between recording and submission. The candidate still uses phrase matching. Probe natural language outside the recognized patterns. Never let ambiguous speech fall through to sending to another worker.
- **Decision count and age.** Check open, transmitted, on-screen, reachable by scrolling and actionable counts separately. The existing frame already carries `ageS`. Reuse [ht_need_age_ms](../firmware/main/pod/needs.c) and [pod_fmt_age / pod_age_next_ms](../firmware/main/pod/pod_shared.c). Place the age beside the worker name, reserve room for it, refresh at the next minute, hour or day boundary, and test reorder and reconnect. Include long names, one through seven cards and the host display limit. The range change proves scrolling in the simulator. It cannot establish what caused every earlier count mismatch.
- **Continuity.** Restart the coordinator, switch accounts, disconnect one peer, discard a stale model response and reconnect. Verify coverage, prompt context and pending decisions again. A remote summary cannot prove that intermediate events were captured. Generic cross-project follow-through and precise missed-deadline escalation still need end-to-end evidence.

## Verification and deployment

### Results already observed

These results refer to separate runs and revisions. Do not sum them, claim 100% coverage or report them as a full release gate on the final commit.

| Evidence | Result and limit |
| --- | --- |
| Review transport and assessment | Five new regression cases failed before implementation. The subsequent focused run passed 647 tests across reporter, signal, feed, manager, supervisor and cable host. |
| Provisioned Codex and Qwen, fictional batches | 12 of 12 final issue sets matched after checks. 11 model replies validated. In 10 cases the accepted model proposals covered the expected set. Two cases needed local handling. This exercised the structured input available then. |
| Spoken decisions | 1,608 tests passed across Chief, conversation and cable session. One isolated packaged `dialNeeds` case passed and 22 unrelated cases were filtered out. That case used a simulated paired Pro, a fake speech backend and a recorded test queue. No real user instruction went to a real worker during this check. |
| Latest development checks | CLI typecheck passed. The local monitor test and isolated Chrome replay passed. The paired-device voice candidate and the final viewer file still need live verification together. |
| Earlier broader runs | 65,367 CLI tests passed, 653 skipped. A separate core run had 44,689 passes and 484 skips. These predate the last changes. A previous combined E2E run had 30 passes, one skip and one failure in the cold multi-computer Chief case. A later fix and targeted checks do not replace the combined rerun. |
| Firmware | The seven-card range check failed first and passed in the Pro sim after the change. Firmware built and flash guard checks passed. The broader legacy renderer suite failed to compile at `test/pod_render.c` due to stale renderer symbols including `PH_AGENT_BG` and `ph_toast`. No claim of a clean full firmware suite. |
| GPU | A fictional owner scored 64 of 64 in one isolated evaluation versus 32 of 64 for the cold comparison profile. The measured median was 44 ms in that experiment. It is neither a general latency guarantee nor a measure of the real owner's judgment. |

### Reproduce from a clean checkout

```sh
git fetch origin dee/harness-pro-chief
git switch --create chief-continuation --track origin/dee/harness-pro-chief
git log -1 --oneline
git status --short --branch
```

Read [repository instructions](../../../AGENTS.md), [CLI rules](../../../cli/AGENTS.md), [Desktop rules](../../../desktop/AGENTS.md) and [validation and release](../../../docs/validation-and-release.md). Use a separate checkout if the current one contains someone else's work. The following are starting checks from the repository root. Install dependencies according to the component instructions. Keep automated tests on throwaway homes and synthetic workers.

```sh
cd cli
npm run typecheck
node --import tsx --test scripts/chief-live.test.ts
npx vitest run src/cable/chief*.spec.ts src/cable/cableHost.spec.ts \
  src/cable/cableSession.spec.ts src/services/recapsProcess.spec.ts \
  src/lib/harnessDevices.spec.ts --maxWorkers=3
E2E_BUNDLE=1 npm run test:e2e -- e2e/dialNeeds.e2e.ts -t 'Chief reads one'
E2E_BUNDLE=1 npm run test:e2e -- e2e/dialChief.e2e.ts e2e/chiefWatch.e2e.ts \
  e2e/dialNeeds.e2e.ts e2e/recapsProcess.e2e.ts e2e/recapsCompat.e2e.ts \
  e2e/programHarness.e2e.ts
```

```sh
# Start again at repository root.
(cd devices/harness-pro/firmware && bash test/test_pro_sim.sh && bash test/test_flash_checks.sh)
(cd desktop && flutter test test/chief_section_test.dart)
(cd scripts/chief && python3 -B -m unittest discover)
```

Run the required local gates for the affected components, including `npm run test:core` on macOS when applicable. See the [worker guide](../../../scripts/chief/README.md) for isolated GPU smoke tests. Never use real preferences as a training fixture.

### Deployment checklist

1. Inspect the target with `harness --version`, `harness hardware list --json` and `harness ps --machines --json`. Keep output private. Identify the paired Mac, actual USB board, current firmware and host bundle. Do not choose the first device from a multi-computer roster.
2. Use `harness hardware chief --machine <machine-id> --ask "Are you watching all my sessions?"` as a read-only coverage check. It does not exercise microphone capture, question selection or delivery. Compare the answer with the roster and feed state.
3. Build the CLI using `npm run bundle` from `cli/` with a new development version and staging directory. Verify the staged bundle and keep the previous working version for rollback. A Git checkout or CLI build alone cannot update the running devices process. Coordinate the restart so it does not interrupt a real reply.
4. For the Pro, follow [the board guide](../README.md) and the [guarded flash script](../firmware/scripts/flash.sh). Verify the selected board, USB port, installed version, reconnect, range, age, touch, mic, speaker and a single delivery. Flashing can restart the host. Recheck speech and beep settings before exercising sound.
5. Report the code SHA, installed versions, test cases, actual failure counts and outstanding gaps separately. Push the feature branch and verify the remote commit before handing off. Keep public evidence synthetic.

The next demonstration is complete when the owner can say nothing, see one useful decision arrive from the workstream, answer conversationally once, and later ask what happened and receive a verifiable result.
