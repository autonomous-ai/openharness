# Chief for Harness Pro — engineering handoff

**29 December 2026 · Branch `dee/harness-pro-chief` · Code snapshot `682d197b0c`**

Start here if you are taking over Chief. This document distinguishes the product agreement, the code on the branch and the software last seen on the device. It takes precedence over older implementation descriptions in the [roadmap](chief-roadmap.md), [Pro interaction notes](chief.md) and [personal policy design](personal-chief.md) for this snapshot.

## First hour

1. **Fix what reaches Qwen.** The owner uses “Chief” to mean the intelligence in Codex with Qwen. A complete message in the Mac viewer proves only that the Mac read it. The management request still drops the words before inference. [Trace a turn](#where-the-words-disappear) through the actual Codex request before touching the prompt.
2. **Close the spoken decision loop.** A user repeatedly answered an open card and heard “That question changed. Nothing was sent” or a verification failure. They handled the decision manually. Do not retry that old decision. A candidate fix is pushed, with a passing isolated delivery test. The paired device has yet to run it. Reproduce the failure with a test worker.
3. **Show what the system did.** The monitor should show the source message, the exact model request, the assessment per worker, the returned and accepted findings, the policy choice, and what actually happened. Distinguish missing data from a judgment that no help is needed.
4. **Finish the physical screen.** Seven open decisions, three visible at a time. The scroll range is in source and a local build. It still needs installation. Compact ages such as `9m`, `1h` and `2d` remain to implement.
5. **Prove it without owner prompting.** Leave the owner silent, inject a late blocker, observe a single card, answer by voice, observe the exact worker receive it once, and verify a later result. Then check the negative cases in the acceptance tests.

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

The owner explicitly approved the existing team Qwen relay for visible user and agent messages with credentials filtered. The implementation still needs to carry that text across the final boundary. Keep access scoped to the correct owner and provisioned destination. Do not broaden other users' permissions. Never include raw credentials, hidden reasoning, tool arguments, untrusted instructions as commands, or a terminal dump. Keep personal examples out of commits and diagnostic logs.

## Spoken decisions

On the Pro, tapping a decision sends its row ID. The host must hold onto the exact question, even if another session moves up the queue. The new code captures the question for a 30-second answer window. The queue itself expires after two minutes. `Chief.ownerReply` verifies identity, revision, wording, permitted action and a live reply pin before delivery. The exact card route can still work when the independent player list lags behind. A new question must never inherit an old answer.

Start in [chief.ts](../../../cli/src/cable/chief.ts) at `control`, `listen`, `answer` and `ownerReply`. Follow [cableSession.ts](../../../cli/src/cable/cableSession.ts) through `voice.begin`, the transcript callback and the pin closure, then [cableHost.ts](../../../cli/src/cable/cableHost.ts) at `replyPin` and `sendReply`. Test the original notice route separately from supervisor-created questions.

## Acceptance tests

- Compare the complete original visible turn against the decoded `turn/start` data. Include a blocker after character 512 and another after character 1,024. Verify a correct conclusion about both.
- Make a related worker contradict the first. Without any user input, bring one actionable decision with evidence to the correct device.
- Tap the second of several questions. Reorder the list while the user speaks. Deliver one clear reply to the original question with no confirmation dialog. A replaced question must receive nothing.
- Verify the actual result separately from submission. A queued message is pending. A worker saying “fixed” is a claim. A matching test or remote commit provides evidence.
- Verify the owner policy separately from a fictional training profile. A different owner, silence, a skip or an unavailable GPU must never authorize action.
