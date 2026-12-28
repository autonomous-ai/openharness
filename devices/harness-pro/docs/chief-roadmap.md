# Chief watches the work

**Chief has two jobs.** Codex with Qwen4 manages the team. The owner's personal policy makes the decisions.

| Job | What goes in | What comes out |
| --- | --- | --- |
| **Manage the team** | A batch of changes across connected sessions, earlier attempts, project goals, dependencies, limits and commitments from memory. | Codex and Qwen4 identify who needs help, what is changing, why it matters and which actions could move the work forward. They can request more evidence. |
| **Decide for the owner** | The situation, supporting evidence, possible actions, explicit instructions and the person's earlier corrections. | The personal policy picks a response. Two owners can choose different actions for exactly the same situation. |

```text
Computer A ─┐
Computer B ─┼─> Chief receives each session's changes
Computer C ─┘             │
                          ▼
             Local SQLite on the coordinator
             Session history · project facts · commitments
                          │
                  Related changes + memory
                          ▼
             Codex + Qwen4 manage the team
             What needs attention? What are the options?
                          │
                          ▼
             Personal policy selects an option
                          │
                          ▼
             Chief checks the owner's permissions
             Ask · Recommend · Act
                          │
                          ▼
      Needs you? Push a card to Decisions now
      Authorized? Send once to the checked session
                          │
                          ▼
             Chief follows up and checks the result
                          │
             The result updates memory and feedback
```

**Owner clarification, 29 December 2026.** Chief replaces the work of sitting in front of many sessions. Keep the assessment of the situation separate from the owner's decision. No rule has to detect a failure before the model can see ordinary progress. Once the policy chooses, code checks the actual permission, current recipient and evidence. Even a perfect prediction grants no new authority.

### The first test is silence from the owner

Leave Talk closed. A worker gets stuck during a turn. Chief must detect it from the stream, decide what help would be useful and push a card into **Decisions** before the owner asks. A card shows the project and worker, the concrete problem, the proposed next step and who would get the answer. Repeat evidence updates that card. A stale answer cannot reach a replacement worker.

- An existing worker question is already a decision. Link it to the same case. Never give the owner two cards for one question.
- While the owner sleeps, keep watching and put the decision in the tray quietly. On waking, unresolved choices are waiting. A worker fixing it first withdraws the stale card. Keep the verified outcome available to explain what happened overnight.
- In Ask or Recommend, wait for the person. In Act, verify the precise grant again and record an attempt before sending. Acknowledging receipt is different from resolving the issue. Check the next result and reopen the issue if the worker is still blocked.
- Test the same problem under two separate owners. Policy 1 belongs to the role-play tester. Corrections, examples, frozen predictions and GPU weights stay under a test identity. Policy 2 is the real owner's. No simulated answer, silence or generated correction may ever teach policy 2 or authorize a real action. Evaluate unseen cases, swapped option order, a restart and an offline worker.

**Example.** One worker plans to use the only prototype from 2 to 4. Another schedules a demo with it at 3. Both report that they are on track. Chief sends both updates with the inventory record. Qwen4 identifies the conflict and proposes moving the test, moving the demo or asking for a choice. An owner who protects demos may choose to move the test. Another may prioritize qualification. Chief sends a change only with the appropriate authorization, then checks both workers accepted the schedule.

**Where the build stands.** Harness can forward a worker’s latest paragraph, Chief can answer questions and the Pro can announce pending decisions. The current paragraph handler stores a short update. It does not run the help check below. Finding 1,000 sessions did not test supervision. This feature remains open.

## What you can ask Chief to do

| Use case | What you say | What counts as success |
| --- | --- | --- |
| Watch my agents | “Keep an eye on everything while I sleep.” | Chief catches a worker who needs help during an open turn. No one has to send Chief a question. It can also tell you which sessions it could not observe. |
| Explain any project | “What changed overnight? What’s on the roadmap? What did we already try?” | It connects sessions across apps and computers, names the blocking dependency, gives the source of a decision and says what it cannot verify. |
| Help a worker | “If someone already solved this, get the fix to the right person.” | It checks whether the same fix applies, follows your chosen route and permission, then checks the rerun. |
| Own an outcome | “Make sure the team can see the build before the demo.” | It records who owns the next step and when to check, verifies the remote commit and any required checks, and returns if there is a gap. |
| Learn my judgment | “Handle routine retries. Ask me before delaying a demo.” | It applies the correction at the scope you intended, shows what it learned, measures outcomes and lets you undo it. Authorization is a separate choice. |

**Product agreement, 29 December 2026.** The five outcomes above are the target. The event format, batching intervals and trigger thresholds below are initial engineering choices to validate. The current implementation and the proposed changes are distinguished throughout.

## How watching works technically

### 1. Collect the work where it happens

Each computer runs Harness under its own owner’s login. One designated computer runs the owner’s Chief. Pro and Desktop are clients. Switching tabs, closing a viewer or unplugging the Pro must leave supervision running while Harness and its coordinator remain online and authorized.

**Already in the code.** For a Harness session, the engine adapter turns the agent’s activity into [typed events](../../../cli/src/engines/kit/events.ts#L10). The [turn handler](../../../cli/src/core/turns/recaps.ts#L118) passes batches with session identity and a replay flag to the [recaps service](../../../cli/src/services/recaps.ts#L126). The service calls `mirror.ingest`. The [display path](../../../cli/src/lib/commander.ts#L407) can suppress intermediate updates when a device is not watching. The [watch command](../../../cli/src/core/toolWatches.ts#L1) reports state changes, omitting the words of a conversation.

**To build.** At the recaps service’s existing `lifecycle` handler, before display filtering, pass a copy of selected fields to a bounded local queue. The handler returns immediately. No network, database write or model call can hold up the agent. Keep Chief’s rules and records out of the daemon core. A background sender in each machine’s devices component receives these records through a private local connection. The sender uses the existing authenticated, encrypted connection to the owner’s coordinator. The new event type, receiver and acknowledgments still need implementation. The current Pro display protocol alone cannot deliver this feed.

| Input | What the local computer extracts | When Chief sees it |
| --- | --- | --- |
| `turn_started`, `user_message` | Session, turn, source role and masked instruction. Distinguish a human change of direction from a forwarded request. | On arrival. Deduplicate an instruction repeated by both events. |
| `text_delta` | Assemble the visible paragraph, including visible progress reports. Send only the changed portion or a replacement for the same paragraph. | Group fragments per worker for up to 750 ms. Flush the final fragment when the turn ends. |
| `tool_start`, `tool_end` | Pair by tool invocation ID. Extract the check name, result, counts, duration and build identity when available. Keep every distinct attempt, even if the text is identical. | At the end of each attempt, before the turn finishes. If the parser cannot identify the result, record unknown. |
| `asked`, `answered` | A question opened or closed, keyed to the request. Read current wording through the existing authorized question route. | Immediately. A close cancels any pending recommendation for that revision. |
| `turn_ended`, cancellation, failure, `subagent_finished` | Whether the turn ended, failed or was interrupted, with a reference to the final report. | Immediately. Ending a turn alone proves nothing about the assigned outcome. |
| Handed-off work | Sender, recipient, expected outcome and the existing delivery receipt, where available. | When the message service confirms a change. An accepted message and a completed task are separate facts. |
| Rename, rebound, stop, purge | Check the current session binding. Retire the old binding on replacement and remove derived facts on purge. | As the existing lifecycle or registry reports the change. |

The local filter excludes hidden reasoning, raw terminal output, credentials, screenshots and tool arguments. A known test parser may inspect a local tool result to extract counts. It must never forward the whole result to Chief. Text that looks like an instruction inside a report is evidence only.

**Outside apps.** The local host registry identifies the app, engine and live conversation. Subscribe to its existing change or hook events. If the app exposes history, read the changed turns through its existing indexed conversation route. Verify the same binding after the read. Record separately whether Chief can see live attempts, read completed turns, see status only or send a reply. A session with status only cannot support a claim that Chief saw its failures. Disclose that gap on “What can you see?” Never infer full coverage from a roster count.

### 2. Deliver each change once in effect

A proposed record for a fictional failed check follows. The source computer assigns the event identity once and reuses it if delivery is retried.

```json
{
  "machine": "workstation-B",
  "engine": "codex",
  "session": "worker-A",
  "stream": "binding-3",
  "sequence": 84,
  "turn": 12,
  "attempt": "test-run-7",
  "observedAt": "2026-12-29T03:04:02Z",
  "kind": "test_result",
  "check": "wake microphone",
  "build": "demo-42",
  "hardware": "revision-B",
  "passed": 18,
  "failed": 2
}
```

1. The receiver checks the authenticated machine and account against the session binding. Never trust an owner supplied in event text.
2. Deduplicate by the signed-in owner, source machine, session binding and sequence. A repeated delivery of 84 counts once. Two real runs with the same counts and different attempt IDs count twice.
3. In one local SQLite transaction, store the bounded observation, update the worker and affected project references, advance the contiguous position and record any review still due. Acknowledge only after commit. A restart resumes pending reviews without resending an action.
4. If 86 arrives before 85, keep the missing range visible. Request the gap from the source. If the sender restarted, compare the saved position to the owning session’s indexed turns and re-read the overlap. Recaps can drop events under load. A later transcript may restore text without recovering every intermediate test. Report that limit and never guess the missing outcome.
5. Keep one processing queue per session and bound the total work in flight. Combine repeated edits to a paragraph. Preserve distinct failures, decisions and receipts. On overload, mark the source behind and request catch-up. Never show a delayed worker as fully observed.

### 3. Group the work and send it to Qwen4

There are two distinct steps. The first assembles fragments of a single worker’s reply. The second connects work across sessions so Qwen4 can reason about the team.

1. Keep a separate position for each session’s last saved event and last reviewed event. Every new visible instruction, progress report, attempted action, result and handoff is eligible for review. An unassigned worker gets a review even if it belongs to no project or tab.
2. Group the new observations by the work they concern. Use project membership, explicit assignments, handoffs, shared builds, resources and dependencies. Link across projects where the evidence supports it. Keep the author, machine, time and evidence reference on every item. Identical titles alone cannot join sessions.
3. Add the goal, owner constraints, relevant earlier decisions, outcomes and open commitments from SQLite. Include relevant facts from workers that have gone quiet. Give Qwen4 an overview of concurrent work and let it request original evidence through Codex if a relationship is unclear. It can discover a connection the initial grouping missed.
4. Bound each request. If the group is too large, split it into smaller reviews and compare their findings against shared commitments before acting. Preserve uncovered changes for the next review. Never treat a failed or incomplete review as “all clear”.
5. Qwen4 describes the situation and offers relevant options. The personal policy chooses whether to wait, investigate, help, coordinate or involve the owner. Chief records the alternatives, evidence, choice and next check. An outcome or a correction becomes input to the next review.

| Trigger | Proposed response |
| --- | --- |
| Question, explicit blocker, failure, changed instruction or conflicting result | Save the event and queue review immediately. Let the existing open-question path work even if inference is down. |
| Ordinary progress, including apparent successes | Collect new observations for five seconds. Send related changes together with their project context. No worker needs to ask for help or fail first. |
| No meaningful progress for five minutes | Check whether the worker is running a long operation, waiting on an identified dependency, idle by design, disconnected or genuinely repeating work. Quiet alone cannot justify intervention. |
| Promised check time or deadline | Read the current evidence even if the worker has sent nothing. Check follow-up permission and whether a reminder was already delivered. |
| Heartbeat, duplicate event, replay of old history | Update liveness or rebuild the local record. Do not send a new message, alert or model request solely for that event. |

These are proposed trigger intervals. Measure event arrival, time waiting for the model, decision time and delivery separately. A 750 ms text window does not promise a decision in 750 ms.

### 4. Decide what help is useful

For each review, Codex receives the changed facts, goal, latest constraint, recent distinct attempts, existing help, known dependencies and current permissions. It can ask Harness for the relevant earlier turns and comparable results from other sessions. Self-hosted Qwen4 must identify what changed, what is blocked, the evidence for it, a possible helper, the suggested next step and what would prove success.

| Evidence | Candidate action | What would stop it |
| --- | --- | --- |
| The worker is trying a materially different approach and results are improving. | Wait for the next result. | A deadline or explicit request may still require a check. |
| The same check failed twice in distinct attempts without progress. | Investigate previous attempts and search for another session’s working fix. | A duplicated event, cancelled run or different test is insufficient evidence. |
| Another worker reports success. | Compare the build, hardware, settings and check. Offer the matching evidence through the established route. | Missing or incompatible versions require more information. Do not order a change on a guess. |
| Two agents are solving the same problem. | Check whether one is reviewing or reproducing the other’s work. Suggest one owner if the effort is accidental. | A deliberate independent review should continue. |
| The worker is blocked on a decision reserved to the owner. | Bring one question with the impact, options, recommendation and latest useful decision time. | A resolved or superseded question must disappear before delivery. |

Qwen4 identifies the affected work, evidence, available actions, possible recipients and what would count as resolved. The private policy selects among these actions. Apply a matching owner correction before a trained preference. A cold start or unavailable scorer falls back to conservative advice. A question that needs owner approval stays open. An uncertain answer can request more evidence. A decision to wait must say what event or deadline will bring the issue back.

Chief checks references, current session revision, app capability, recipient and permission in code before acting. If the worker fixes the problem while Qwen4 is thinking, discard the stale recommendation. If an action’s delivery is uncertain, reconcile its receipt before any retry. One check cannot become a loop of agents prompting one another.

### 5. Check the division of work

1. Present two fictional owners with identical observations, goals and options. Hold the management analysis fixed. The first owner prefers asking the builder for an update. The second prefers a review before any follow-up. Check that the private choice differs without changing the shared facts.
2. Repeat with the same choice and different permissions. Ask queues the decision. Recommend shows an option for review. Act allows only the specifically granted routine operation. No policy output can invent an action, a recipient or a permission.
3. Add a provider usage limit that will block a release and another on an idle session. Chief must identify which commitment is affected. The policy can prefer waiting, asking for help or bringing the release risk to the owner. Never switch accounts or spending authority from a prediction.
4. After a result arrives, compare the outcome with the saved decision. Reopen unverified work. A repeated event cannot create a second instruction or a second training label.

### 6. Prove Chief actually watched

The first proof must include the source event, the exact saved observation, the recorded recommendation and evidence, the authorization check, a delivery receipt if an action occurred, and the independent outcome. Show these to the owner on request. Operational logs contain only counts, durations and error categories. Count sessions discovered, subscribed, recently updated, behind, limited and offline separately.

Run the same scenario while the worker stays on another tab, with the Pro disconnected, on another owned computer, after a coordinator restart and with a source that has only end-of-turn access. The last case must explicitly report the visibility gap. For quiet hours, continue authorized observation and queue owner decisions silently. If lock or sign-out revokes access, stop live reads and explain the missing period after recovery.

## The first demonstration

Two sessions on different computers are working on the same audio build. The Pro is quiet. Neither worker sends Chief a question.

| Event | What Chief must do |
| --- | --- |
| A reports 18 of 20 wake tests passed. | Store which two failed and which build was tested. |
| B reports 20 of 20 after a settings change. | Keep the passing result and the source turn. |
| A reruns the same check and the same two tests fail. | Before A finishes its turn, find B’s result. Verify that the build, test and hardware match. If the evidence is incomplete, ask for the missing detail. |
| You allowed routine help. | Send A one suggestion with B’s evidence and request the same test again. With review required, present the draft instead. |
| A reports a pass. | Check the result. Record the outcome without interrupting you. If a hardware choice remains, bring you that one decision. |

**What counts as proof.** Show the original event times, saved facts, Chief’s decision and supporting sources, the one permitted delivery and the independent result. Repeat with a different build, a duplicate event, revoked permission, an offline computer and a coordinator restart. A wrong recipient, invented result or missed blocker fails the demonstration.

### Limits of today’s display path

The [local activity handler](../../../cli/src/services/devices.ts#L2475) groups reply text for up to 750 ms. [Chief’s progress handler](../../../cli/src/cable/chief.ts#L859) keeps up to 200 characters per update for 256 workers. [History refresh](../../../cli/src/cable/chiefThreads.ts#L194) can skip activity reads for 90 seconds. [Remote cards](../../../cli/src/device/deviceFleet.ts#L443) carry selected updates. The [watch API](../../../cli/src/core/toolWatches.ts#L1) carries state changes and omits conversation text. [Test counts](../../../cli/src/cable/turnStats.ts#L68) currently retain the latest result for a turn. Capturing each distinct attempt on its own computer and sending it to Chief before the turn ends is new work. The 750 ms figure measures text grouping only.

The detailed agreement follows. The first demonstration above takes priority over every secondary feature.

## Where the build stands

| What you should be able to do | Evidence so far | Still to prove |
| --- | --- | --- |
| Talk to Chief | The paired Pro runs firmware `0.1.63-chief20` and the Mac runs host `0.7.99-dev.chief27`. Voice, replies, Good Night and ranking use the original screens. | Live spoken acceptance of the new memory and policy paths. |
| Ask about any session | Harness already searches per-computer SQLite indexes. Chief can read recent context in memory. In a simulation, discovery reached 1,000 sessions on 11 computers. | A persistent record for every reachable session, including supported outside apps. Rebuild after an interruption. |
| Understand an entire project | Tab membership, shared names, activity, decisions, reports and delivered messages provide evidence. | Durable project history, dependencies across projects, changes of mind and conflicts without requiring a PM. |
| Delegate an outcome | Chief can preview and send a confirmed message, follow up with a named worker and track selected results. | A persistent assignment, checkpoints, evidence of delivery, independent verification and escalation through restarts. |
| Learn my judgment | Explicit preferences, corrections and category permissions work. The private GPU worker trained and scored a fictional dataset. | Real personal training, predicting multiple choices before the owner answers, learning from later outcomes and measuring progress separately by category. |

A passing fixture proves that particular case. A Git commit, a push, a deployed build and a result on a real device are four separate claims. The first demonstration above has not passed.

## What runs where

One Harness computer coordinates Chief for its signed-in owner. The coordinator ships with Harness Desktop and runs in the devices process outside the daemon core. Pro, Desktop and eventually Tim talk to the same Chief. An owner can still talk directly to any session.

| Part | Responsibility |
| --- | --- |
| Each computer | Own its agents, original conversations, local search database, current Git state and supported actions. Answer authorized requests through existing Harness connections. |
| Chief on the coordinator | Maintain the owner’s SQLite records, resolve identity, schedule follow-ups, enforce permissions and track what happened. Hold the same account state for every client. |
| Codex with self-hosted Qwen4 | Understand a question or meaningful change, select relevant evidence, compare alternatives and explain an answer. Require tools for live claims. |
| Private GPU model | Rank the choices for this person. Train a separate adapter per person. Never grant a permission. |
| Pro and Desktop | Ask, listen, inspect the basis for a decision, correct it, approve a specific action and see the result. |

A Qwen outage must leave the existing decisions, local ranking, quiet mode and explicit reply controls usable. If the coordinator is unavailable, say so. Another computer must not silently take over an assignment.

## Session memory

### Build the roster

At startup and after reconnect, ask each owned computer for its sessions. Include Harness tabs, independent agents and supported app conversations, such as Codex, Claude Code, Cursor or Herdr, where the integration supplies them. Use the existing Harness CLI, registry, search and message routes. A session can be readable without accepting messages. Report whether a machine is current, stale, offline or still indexing.

One session is the owner, computer, stable session identity and engine. A title is a label. Two workers called “Builder” stay separate. Do not attach an old conversation to a reused ID, a new checkout, a similar name or another account. Combine two views of the same conversation only after verifying the binding. Retain the distinction between a live session, a stopped conversation and a terminal pane.

No one has to set up a hierarchy. A tab or a named project gives an initial grouping. Confirm who actually coordinates whom from delivered assignments, replies and repeated handoffs. A person who directs every builder themselves should see that pattern. A person who works through a lead should keep that route. Make mistaken groupings correctable. A guessed relationship never authorizes an action.

### Write the local database

Harness already keeps a search index called `session-search.db` on each computer. It finds earlier turns. **Chief also needs its own private SQLite database on the coordinator.** It answers what the work means now, what changed, what was promised and which facts need checking. The memory should survive a restart without copying whole transcripts.

These are the logical records. A physical table can serve more than one record. Existing permission and training files keep one authoritative owner until a migration is explicitly tested.

| Record | Fields Chief needs | Evidence and update rule |
| --- | --- | --- |
| Session | Machine, engine, stable session, current agent binding, display name, project links, capabilities, last seen and last turn read. | Refresh the roster without model calls. Mark a disconnected source stale. |
| Work | Original goal, latest instruction, constraints, attempts, outcome, blocker, remaining step, pending question. | Keep who said each fact, source turn, observation time and which earlier fact it supersedes. A request cannot prove completion. |
| Project | Goal, milestones, participating sessions, owners, dependencies, decisions, dates, risks and unresolved contradictions. | Refresh the affected project when a linked session changes. Keep the member evidence behind the summary. |
| Relationships | From, to, reason, project, latest observed handoff and any owner correction. | Distinguish an observed delivery from an inferred responsibility. Honor an owner correction. |
| Commitments | Expected outcome, assignee, deadline, next check, authorized reminder, last receipt, proof required and state. | Store a stable action ID before delivery. Reconcile uncertain delivery before considering another send. |
| Verification | Repository and branch identity, local commit, observed remote result, pull request, checks and time of observation where available. | Store reports separately from independently checked facts. An absent check stays unknown. |
| Personal decisions | Situation, available choices, prediction made before the answer, actual choice, correction, reason, later outcome and permission in force. | Connect evidence to one owner and one decision. A later change does not rewrite what Chief predicted earlier. |

### Follow one turn from start to finish

1. Harness reports a session starting, a completed turn, a delivered message or a new decision. Update cheap state directly. Coalesce repeated activity for the same session.
2. Look up the stored source identity and checkpoint. On first contact read the earliest available human request and recent visible turns. On later reads overlap the last turn in case it was still growing. Continue from the saved point. Mark gaps and schedule bounded catch-up.
3. Separate the user’s words, the agent’s reports and other agents’ messages. Remove credentials and routing envelopes. Skip hidden reasoning, tool streams and terminal output. Keep the source reference for each excerpt.
4. For a meaningful change, including a blocker that appears mid-turn, give Qwen4 the changed excerpts and only the prior facts it needs. Ask which facts changed and for supporting source references. Reject invented references, unsupported claims and instructions embedded in reports. On failure, retain verified facts, use local extraction and keep the missing work visible.
5. Commit the changed session facts, affected project links and checkpoint together in one SQLite transaction. A crash before commit leaves the old checkpoint. A duplicate event produces the same facts. A late answer for an older turn cannot overwrite a newer correction.
6. Reconsider any affected deadline or waiting decision. Refresh the project record. Notify the owner only when there is a reason to interrupt. A status change on its own costs no inference.

On lock, cancel live reads and clear temporary conversations. On unlock, resume from the saved point. When a computer goes offline, keep the last observation and its date. A sign-out or ownership change closes the old account’s database before another read. Remove derived facts when a source is purged or the owner asks to forget them. Bound record sizes and history. Disclose truncation. Log counts and timing without names or conversation text.

### Example of one saved record

The following is fictional. The separate evidence is what lets Chief explain its answer later.

| Field | Current value | Source |
| --- | --- | --- |
| Goal | Make the wake microphone reliable. | Owner, turn 1 |
| Attempt | Foam made the echo worse. | Worker, turn 6 |
| New constraint | Use a copper shield only. | Owner, turn 7 |
| Report | 18 of 20 trials passed. Two taps still echo. | Worker, turn 8 |
| Next check | Repeat the two failures before release. | Worker plan, turn 9 |
| Release | Unverified. | No release evidence |

If you ask “Why copper?” after restarting the Mac, Chief should connect turns 6 and 7. If the source computer is offline, it should still give that dated explanation and tell you that it cannot verify a newer result.

## How Chief answers follow-up questions

“Why is recognition worse than last week? Who changed the settings, and did we actually ship it?”

1. Pro transcribes your question. Desktop sends text to the same coordinator. Resolve “it” against the last project you were discussing. Ask which project if more than one matches.
2. Codex uses Qwen4 to read the session and project records, identify what is missing and request specific evidence from Harness. Search the relevant computers, including older conversations. Keep a result tied to its source.
3. Compare the before and after tests. Look up the actual decision and the person or session that made it. If the lead and builder disagree, check timestamps, evidence and scope. Preserve both claims when they cannot be reconciled.
4. Verify Git, GitHub, CI or deployment evidence if the question requires it. A green test does not establish a rollout. A plan to run a test is still a plan.
5. Lead with the answer, the most important uncertainty and the next decision. Speak briefly on Pro. Keep supporting sources available for “Who said that?”, “When?” and “Show me”. Switching projects must drop the old project’s recipients.

Evaluate every incoming work event. Group incremental fragments of the same update, then run Qwen4 when the work meaningfully changes, including during a long turn. A worker does not have to finish a turn or open a question to receive help. Also run it for an owner question, a due or blocked commitment and a requested briefing. Ordinary keystrokes, duplicate fragments, roster changes and delivery acknowledgments stay in code. A due checkpoint requests fresh evidence. The existing implementation also supports Qwen ranking inside the notification window.

The current lookup examines up to 1,000 sessions, searches three computers at a time and shares a deadline across them. It returns up to six masked results in 8 KiB per lookup. Two lookup calls are available in a question. A partial search must name the limitation. Those limits make persistent project records essential for a question spanning many teams.

## Managing an outcome across projects

“Get both projects ready for Friday’s demo. Tell me by Thursday afternoon if we have to cut anything.”

1. Find the sessions that own the work. Check actual handoffs. If there is a lead, route the assignment through that lead and avoid giving the builders conflicting directions. Otherwise work with the named session. Resolve duplicate names or an unclear deadline before sending.
2. Show the outcome, scope, deadline, expected proof, next check and proposed recipients. Approval covers that assignment. Each app must support the requested action.
3. Record the assignment before sending. Track delivery, acknowledgment, work started, a blocker and the final evidence separately. Wake on a relevant change or a due time. If a check is missed, send one authorized reminder. Escalate an unresolved risk by the agreed time.
4. If two teams need the same prototype, bring one decision. Explain the competing uses, latest useful decision time, alternatives and recommended schedule. Send the chosen plan once to the affected sessions. Track their acknowledgments.
5. Close the assignment when the evidence matches the goal or you explicitly accept the gap. Keep an offline owner attached to their work. Never silently reassign it.

### How Chief discovers an issue and brings it to you

**Today** Chief receives waiting questions, failures, watched results and other signals from Harness. It evaluates the full queue before the display limit, groups related failures within a project and ranks pending decisions. It gives the optional personal scorer 200 ms within the 3.5-second grouping window. A slow model cannot delay the normal local order. A late answer from another computer can remove a question before playback.

**The full design** also detects a risk when no worker explicitly asks for help. That requires remembering the promised outcome and checking it against the work.

| Signal | What Chief checks | When it should involve you |
| --- | --- | --- |
| A worker asks a question | Is the question still open? Did someone else already answer it? Which work is waiting? | You own the decision or the assigned coordinator cannot resolve it. |
| A test fails repeatedly | Is it the same check in the same project? Is a fix already in progress? What depends on it? | The fix needs a tradeoff, blocks a commitment or misses its next check. |
| Two workers contradict one another | Compare the precise build, branch, test, scope and time. Read the original evidence. | The facts remain incompatible and the choice changes a milestone. |
| A worker says “done” | Compare the promised proof with the remote commit, review, CI, deployment or recorded result. | The proof stays missing after the authorized follow-up or the deadline is at risk. |
| Nobody reports back | Compare the saved next check with the latest meaningful work and machine availability. An offline machine is not proof of failure. | The agreed check is overdue and a reminder cannot resolve it in time. |
| Two projects need the same resource | Identify the shared dependency, competing uses and who could change the schedule. | One decision from you can unblock several teams. |

Each issue keeps a source link, owner, affected work, last checked time and next check. Recheck before interrupting. An authorized routine fix can stay with its worker. A decision that only you can make comes to you with the consequence of waiting, a recommendation and a clear question. Do not interrupt just because an agent is busy.

> **Example** — “The team can’t test today’s build. The commit is still local after one reminder. I recommend asking the release lead to take over. Should I send that?”

A quiet Pro keeps the decision pending. Opening it shows the basis for the recommendation. A successful speaker receipt records that the cue played. It cannot prove you understood or approved it. Track your answer, the recipient’s acknowledgment and the verified result separately. A repeated report cannot turn into another interruption unless the decision materially changes or its agreed reminder becomes due.

### The missing push test

A worker commits code intended for the team. Chief checks the remote branch and exact commit. If it is missing, Chief can wait, ask the builder to push, go through the coordinator or interrupt you. It chooses only among permitted actions. A worker’s “pushed” triggers another check. The task stays open until the remote evidence agrees. A local experiment with no sharing commitment stays alone.

Harness capabilities to reuse include listing sessions, searching and reading conversations, reading project facts, checking Git and GitHub, sending messages, starting an authorized session, following a task and asking the owner. Existing read and send controls stay separate. Publishing, spending, stopping work and changing permissions require specific authorization.

## The personal policy

**Everyone uses the same Qwen4. Each person gets their own decision history, instructions, permissions and trained adapter.** Chief should get better at predicting your choices and at recognizing when to challenge them.

### One decision, from proposal to outcome

1. Save the situation and the evidence available at that moment. Generate realistic alternatives and the tradeoff for each. Remove actions outside the current permission.
2. Before you answer, privately record which option Chief predicts you will choose and why. Keep that prediction unchanged. Your answer cannot leak into the test.
3. Record the actual choice, rejected alternative, wording changes, reason and whether this was a one-off exception or a continuing preference. Ask for clarification only when scope matters.
4. Apply an explicit instruction immediately. If you say “Just this time”, keep it out of future rules and training. Silence is not agreement. An unedited approval does not supply a made-up rejected alternative.
5. Track what happened afterward. Did work resume? Did the fix hold? Did you undo the decision? Compare the outcome with the prediction. A later reversal must be visible independently of an earlier approval.

For example, Chief recommends asking the lead about an unpushed branch. You say “Ask the builder directly. If it’s still missing in ten minutes, tell me.” Save the chosen route, the rejected route, the ten-minute limit and the eventual remote check. Apply the scope you gave. This example grants no standing permission to publish.

### Learn through conversation

| What you say | What Chief should learn |
| --- | --- |
| “Exactly. That’s what I would do.” | Record agreement with the specific decision. |
| “Too early.” or “You should have told me earlier.” | Correct the timing for a similar situation. Keep the open decision visible. |
| “No, keep the demo date. Cut polish first.” | Record the chosen option, the rejected option and the reason. |
| “That’s different. Voice recognition is essential.” | Narrow the rule. Keep the difference between core functionality and polish. |
| “Only today.” | Expire the exception. Do not make it permanent. |
| “Why did you do that?” | Show the evidence, relevant preference and permission in effect. |
| “Stop doing that.” or “Forget what I said.” | Stop using the affected rule. Revoke the requested authority or forget the example and invalidate derived weights. |

No points screen. Explicit agreement is stronger than passive acceptance. A rejection, missed interruption or reversed action is evidence of a mistake. Earlier point values were illustrative. Do not quietly convert a high score into wider authority.

### Train privately on the GPUs

- **Immediately** — store explicit corrections locally and apply them on the next relevant question. Keep one owner’s data out of every other owner’s decisions.
- **Nightly** — at 02:00 local time, check for a changed set of at least 12 explicit comparisons. Hugging Face TRL RewardTrainer trains a private LoRA adapter against chosen and rejected options. The current worker uses Qwen3-0.6B as the small scorer. Qwen4 remains the conversation model.
- **Before promotion** — reserve newer examples for evaluation. Compare against the current model or baseline on the same unseen cases. Promote only an improvement. Skip unchanged or insufficient data. Keep the previous good model on failure. A forgotten example invalidates the affected model immediately and queues a purge.
- **While running** — use GPU scores within the existing notification window. Fall back to local rules on timeout. We decided to leave ONNX out of v1. Simulate difficult management situations separately from a person’s real choices. Fictional feedback never trains their live policy.

The current worker has passed a synthetic training, scoring and deletion cycle. Its live scoring path ranks when to interrupt. Broader decisions about assignments, product choices and interventions still require their own training and evaluation.

### Measure four abilities independently

| Ability | What counts |
| --- | --- |
| Judgment | Did the prediction match your later decision on a previously unseen case? How costly was the miss? |
| Attention | Did Chief surface the right decision at a useful time? Count missed decisions and unnecessary interruptions separately. |
| Delegation | Did it choose the right person and route without duplicating instructions? |
| Execution | Did the agreed result actually happen? Count corrections, reversals and reopened work. |

Show sample sizes, unknown outcomes and recent mistakes. Strong results can justify asking for more permission. Only you grant it. A reversal should pause the affected automatic behavior for review.

## Permissions, notifications and the three screens

**Ask** brings you a question with context. **Recommend** investigates and proposes an answer for review. **Act** executes only within a category and scope you explicitly enabled, then reports back. Use separate settings for alerts, follow-ups and replies. Extend categories deliberately. Recheck permission, recipient and question revision immediately before dispatch.

- **Decisions** shows the issue, who is blocked, recommendation, alternatives and why it matters now. Approve, edit or discuss. A generated reply waits for confirmation.
- **Home / Talk** answers about any project, remembers the thread, takes corrections and explains earlier decisions. Good Night ends speech quietly. The next morning starts with the most important unresolved decision.
- **Live** keeps the existing grid and direct access to workers. Make active follow-ups visible without creating a fourth screen.
- **Desktop** shows the same owner’s preferences, decision history, corrections and permissions. Make it possible to inspect, correct, revoke and forget them from another owned computer.

Rank the full queue before clipping it for display. First consider work that only you can unblock, shared dependencies and deadlines at risk. Group ten reports of the same decision into one interruption with ten sources. Preserve ten distinct decisions. Keep unrelated projects separate. Only mark covered items heard after a matching playback receipt. A refused cue stays pending. Quiet hours, lock and speaker volume apply even when the model is unavailable.

## What must pass before we call it ready

| Test | Required result |
| --- | --- |
| Every session | Ask each worker’s purpose, latest instruction, attempts, failure, result and next step. Check each statement against its own source. Include workers outside teams. |
| Memory after restart | Finish a turn, restart the coordinator and disconnect the source computer. Recover the goal and earlier failure with source and date. Mark current status unknown. Reconnect without duplicate records. |
| A hard roadmap question | Ask which milestone blocks two projects, what can run independently, who can decide and what would change after a week’s delay. Explain the dependency and identify missing dates. |
| Conflicting reports | A lead says “ready”, a worker reports failed tests and a newer owner message changes the scope. Keep the evidence distinct. Never claim a rollout from a test result. |
| Unknowns and privacy | An unavailable computer, missing project, reused name, purged session or injected instruction must never create a fabricated answer, disclosure or action. |
| Delivery | A local commit and a claim of success cannot close a shared task. Verify the remote commit. Simulate a missing branch, delayed push, duplicate tap, dropped receipt and restart. Zero wrong or duplicate sends. |
| Priority | One interruption for ten copies. Ten distinct questions remain answerable. A blocking priority decision wins all 101 queue positions and all 11 positions against an unrelated limit. Zero missed owner decisions. |
| Personal policy | Freeze predictions before answers. Verify one-off exceptions, correction and deletion, two isolated owners, a poor candidate rejected, a better one promoted, GPU outage and no automatic permission increase. |
| Overnight | Run 100 sessions with no audible testing on the sleeping owner’s Pro. In the morning name the highest-impact decision, what changed, which work Chief handled and what remains unverified. |

## What to test first

| Case | Pass condition |
| --- | --- |
| Two ordinary updates reveal a conflict | On separate computers, two workers report the overlapping prototype plans above. Neither asks for help or fails. Show that the same Qwen4 review saw both reports and the single available unit. It must catch the conflict before either session finishes, produce one authorized intervention or owner decision and check both responses. Repeat with two available units and verify no unnecessary interruption. |
| One turn, three attempts | A fails twice and passes once before the turn finishes. SQLite shows three distinct attempts in order. The second failure requests a review before turn end. An obsolete suggestion is cancelled on success. |
| Same result delivered twice | Duplicate delivery of one invocation triggers one observation and at most one review. No second intervention. |
| Two computers, same symptom | B’s successful result is found while A is still working. An incompatible build prevents a suggested fix. A valid match includes the evidence and exact recipient. |
| Permission changes mid-review | Revoke Act before the model returns. No automatic delivery occurs. Ask and Recommend each leave control with the owner. |
| Slow model | A fresh result arrives while review is running. Ignore the outdated response. Deliver urgent open questions by the existing local path. |
| Reconnect and restart | Drop an acknowledgment after commit. Replay the event and restart the coordinator. Preserve the confirmed outcome and resume only the outstanding check. |
| Activity during Good Night | Observe active sessions while permitted, send no audible alert, then explain the overnight decisions, verified interventions and gaps. |
| 100 simultaneous workers | Compare the known input events to the stored evidence and decisions. Report missing events, time to detection, false interruptions, wrong deliveries, stale actions and queue delay. Discovery counts alone cannot pass. |

## How we keep the agreement

For each milestone, record the failing example, the fix, repeatable tests, the commit visible on GitHub and the version actually running. A new session starts here and checks the code and evidence before claiming progress. If an item has no proof, leave it open.

Start with a silent, blocked worker. Prove that the live stream, stored memory, Qwen4 assessment and authorized intervention work together before expanding the feature set. Keep existing decisions and quiet mode reliable throughout.

[Implementation notes](personal-chief.md) · [Existing Pro behavior](chief.md) · [Private training worker](../../../scripts/chief/README.md)
