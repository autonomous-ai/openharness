# Personal Chief

The owner's Chief runs in the existing devices process, outside the daemon core. The
Pro keeps Decisions, Home and Live. Desktop uses the same coordinator from any
owned computer. Both reuse the existing session search and message transport.
The first coordinator is the machine provisioned for the Pro relay.

## Design

| Record | Created and updated | End, loss and rejoin |
| --- | --- | --- |
| Preferences | Explicit owner feedback only. Keep the latest 32 masked instructions. | Forget removes the named entry. A reset removes all. Rejoining reads the same account file. |
| Spoken answers | A tap on Reply or a question just opened on the paired Pro identifies one current card. Keep the question revision and any spoken suggestion for the immediate response in memory only. The owner’s own words answer the question. A request for advice is a conversation. Only an explicit choice of the stated suggestion can send its words. | Consume the response once. Recheck the question, recipient, session and connection immediately before delivery. Expire on interruption, cancellation, lock, disconnect, changed question or timeout. A generic cue or Home conversation never grants permission. No new logs, audio storage or grant. |
| Predictions | Freeze up to 32 proposed choices in the owner's policy file before receiving an answer. Opening one starts a two-minute feedback window. | An explicit correction may teach the policy. Dismissal, receipt and silence never become labels. Reset clears predictions. An older reader can reject this newer file, so preserve the previous file when rolling back. |
| Decisions | Keep at most 128 short, masked observations and explicit corrections. Show the last 20. | Remove on forget, reset or eviction. Skips and silence contribute no training label. |
| Automatic help | Once a message is accepted, move its frozen recommendation to the existing private decision history. Keep the local acceptance time, queued status and a one-way reference to the worker. Resolve that reference against the current roster for the owner's question. Never persist a display name in a training example or give a receipt a reward. | A matching fresh test result updates the same entry. A late result from a different binding cannot close it. Recovery across process restarts shows the saved receipt and any unknown result. Forget removes the entry. |
| Authority | One value per category. Only an owner settings request can increase authority. | Missing or invalid state never grants an action. Downgrade takes effect before the next dispatch. |
| Test help | A separate per-owner choice for repeated checks. Missing means Ask, including when Follow-ups was already Act. Present no control on a client connected to a host that lacks this category. | Recheck the live permission and both current session bindings before any automatic help. Revoke immediately. No learned preference, gap or incomplete model answer can grant permission. |
| Test evidence | For a complete verbose test report, fingerprint the check, exact build, hardware, test names, failures and settings locally. Transport only opaque comparison keys and counts with the existing result. Never forward tool output, labels, commands, secrets, or settings. | Compare two actual failures with a recent complete pass in the same project. A different environment, ambiguous report, lost source or stale response rules out a match. Keep only the existing bounded per-session window in memory. A matching report can justify a fixed suggestion to compare settings. It cannot prove causation or authorize changing a setting. |
| Session evidence | The player library and tabs identify sessions. On demand, read bounded reports and public messages from their own daemon. | Access loss, disconnect or lock cancels live reads. No transcript copy in policy state. |
| Missing instruction | After a source gap without a visible request, look up the last visible human request once for this binding. Use the existing session index and verify the owner and source before and after the read. At most four reads share one 750 ms budget. | Treat the result as context for the new event. Only categories and batch-local references reach the manager. Discard the passage after review. A missing or partial history cannot authorize a send. |
| Watch | The stream pushes masked changes. Keep recent events in a bounded working queue on the connected Mac. For each worker, use at most 32 events to identify words shared with an active wait and the last resource booking. These references exist only in RAM and expire with the worker. Quiet evidence older than 12 hours is excluded. Trust the source machine and binding verified by Harness. | Discard a replaced binding. On a gap, check the source through Harness. A missing source remains unknown. |
| Earlier versions | A linked computer that explicitly reports an unsupported stream can supply its existing progress cards. Bind the visible update to the current session on that same computer. Keep at most 64 pending updates per peer in memory. | Suppress repeats, ignore hidden or undelivered cards and drop an unverifiable binding. Mark the evidence partial. Never authorize an automatic reply from it. A permission refusal cannot enable this route. |
| Management review | The same Codex conversation receives each batch and the owner's follow-ups. Qwen4 evaluates the changes. Ground the card in evidence from the work. | Keep the isolated thread live between turns. Codex currently requires an ephemeral thread for isolated tools. On restart recheck sources. Ignore obsolete results. Reject invented references. Never execute model text as a command. |
| Decisions in the tray | Push an open choice through the existing Needs path independently of Talk. Keep it quiet during Good Night. | Pin the exact question revision and recipient. Verify delivery and the result separately. Remove the card on resolution or withdrawal. |
| Follow-up in Ask mode | Keep one named session and its computer in memory for the next utterance. | Clear on interrupt, lock, disconnect or after two minutes. Only an explicit “Say, …” makes a preview. Check the same recipient again before Send. |
| Ranks | One bounded set of outstanding notices, keyed to the actual question revision. | Discard on revision, expiry, cancellation or disconnect. A timeout uses the local order. |
| Training | Explicit comparisons only, isolated by owner. Keep candidate weights separate until evaluated. | A removed example invalidates derived weights. Do not pool owners or download raw transcripts. |
| Speaking volume | A percentage in the existing private per-Pro desk record. Apply it to outgoing voice samples only. | Reuse the last saved level when the Pro reconnects. Missing settings or older hosts use the original level. A preference reset leaves the speaker at the chosen level. |

1. Growth follows the table. Entries have text limits and the private file has a byte limit.
2. One devices process owns updates. A synchronous atomic replacement publishes each complete revision.
   Desktop writes compare the revision it displayed. Stale requests reload. Check recipients and
   question versions again at delivery, even after an authorized choice. Never replay an uncertain send.
3. The existing encrypted harness_device_settings request carries an explicit Chief query or edit.
   No personal fields in inventory broadcasts. A reply includes the current bounded view, replacing
   removed rows. Reuse the CLI's registered machine connections and session_get. No terminal scraping.
4. At 1,000 sessions, rank before clipping the spoken queue. Cap each inference batch and run it
   during the existing grouping delay. Record counts, inference time and timeouts without content.
   Give the optional personal scorer 200 ms. On a cold start, give the usual ranker the
   rest of the same window. Recheck the pending items and the owner's preferences before
   sending that request and before using the result. A model outage cannot hold an urgent cue.
   Matching check names in different tabs stay separate when Chief groups or snoozes failures.
5. Older Desktop ignores this path. Older hosts reject the new patch. Existing dial settings,
   replies and approved sends still use their own handlers. No change to the wire format of audio.
6. New account state is separate from the old desk. Deploy the host before the clients.
   Rollback leaves the file unread by old hosts. No production database migration.
7. The service checks owner access before opening the policy. Only the signed-in coordinator
   can use its relay. No private histories in logs, notifications, shares, or model-training traces.
   Inference uses short masked text. GPU testing uses fictional data only.
8. Scope the file to the signed-in account. Use the existing session owner checks.
   A disconnected or shared host cannot take over. A model has no approval or shell tool.
9. Report storage failures and unavailable hosts. Keep the local notification order during model
   failures. On Pro with `played: 1`, count only the items mentioned by the cue and only
   after a matching successful speaker receipt. Retry a failed cue once. Previous versions
   can only confirm transfer. A receipt cannot prove the human heard the sound.
10. The host and Flutter client target macOS, Linux and Windows. A paired USB Pro handles
    voice. The isolated TRL job runs on Linux with CUDA. No change to the phone or web.

### One Chief on the connected Mac

The [architecture diagram](chief-roadmap.md#architecture) is the product agreement. Each
computer streams its agent events. The Mac connected to the Pro runs one continuing Codex
thread for management and owner questions. Use a private Codex home tied to the signed-in
account. Validate the thread, model and permitted tools when starting or resuming it.
On sign-out close the old session and discard its buffers before accepting another account.

The original conversations remain with the agents. The existing Harness index supports
targeted lookups for missing context. A session can contribute to several projects or none.
Keep uncertain information with its source. Use the existing reminder, question, delivery
and policy records. No separate Chief memory database is planned.

A timer is useful when a promised check becomes due without a new event. A send receipt
prevents a blind retry. Proof of the requested result is a separate check. Neither is
required for receiving the live stream.

## Running a decision

The current host reuses an isolated, ephemeral Codex thread for management and
owner questions until the thread closes. It cannot resume the same thread across
a host restart. The existing Qwen4 relay provides inference.
The only optional read tool searches Harness. It can ask twice. A lookup
considers up to 1,000 registered sessions and searches relevant computers three
at a time. All computers share 750 ms for discovery and 2.2 s for the full
lookup. The reply contains at most six masked results in 8 KiB and counts
completed, partial and unavailable searches separately. A message receipt supplies evidence of coordination.
A title does not establish authority. A shared project prefix can group
workers without a PM. The briefing keeps decisions, failures and blockers
from ungrouped sessions. With no groups it uses the sessions directly.
For another app, the current registry must bind the same engine and session
to the local computer and owner both before and after the read. Use its
existing session_tail for visible asks and answers only. Do not copy tool
lists, paths or account identifiers into the conversation. The binding never
authorizes a send or a new login. A named session can supply both the earliest human request still in view
and a newer constraint alongside recent reported attempts. Never turn a
teammate’s request into an owner instruction or claim a complete history.

A direct “I’m going to bed” or “Good night” ends Talk silently. A request like
“Turn it down, I’m going to sleep” saves both settings together. “Good morning”
on the next Talk opens the top decision with the number of turns Chief saw
finish while locked. A sleep phrase in a dictated reply stays in that reply.
If a decision is resolved on another computer while speech is in flight, its
late receipt can’t schedule another alert or create a stale feedback example.

Ask “Can you see all my sessions?” to count registered, reachable sessions.
The host answers locally from its current roster and existing machine states.
A missing or stale machine list and a full roster are explicit limits. The
answer counts availability only. It does not claim every thread has been read.

With the Pro unplugged, use `harness hardware list --json` to find the paired
computer, then `harness hardware chief --machine ID --ask "What needs a decision?"`.
An owned, online coordinator answers through the same read-only tools. Text
requests cannot authorize or send messages.

A spoken “Remember that …” applies to the next request. “Instead, …” corrects
the most recent suggestion for two minutes. “Just this time” adds no example.
Changing a draft supplies a preference pair only after the edited reply was
accepted. An unedited approval adds history without inventing a rejected option.
On Desktop, a change in Settings → Chief applies at the coordinator.
On this branch, a clear direct answer captured for a freshly opened question
is the owner’s instruction in every mode. Chief uses the current card’s reply
route and reports the delivery result. Asking for advice never sends it.
The older draft path remains for other requests. A plan involving multiple workers
retains its separate review. “Forget everything” also restores the original
permissions and clears recent conversation context.

| Permission | Ask | Recommend | Act |
| --- | --- | --- | --- |
| Alerts | Keep local order. | Rank pending notices within the same 3.5 seconds. | Also group watched completions with the next decision in the same batch. |
| Follow-ups | Ask what to say, then preview your words for Send. | Prepare a fixed status check for review. | “Follow up with [name]” sends that check to one unambiguous available session. |
| Test help | Show a repeated failure. | Recommend the next step for review. | After two failures of the same check, allow one fixed progress request or one verified comparison with a passing worker and a request to rerun. Never approve or change settings. |
| Replies | Wait for wording or a request for a draft. | Read the opened question with a suggested reply. | Deliver only the explicit, exact dictation described above. |

A priority like “Remember my priority is launch” also influences the offline
order. For an exact recurring notice, reuse its newest “too early” or “too late”
correction before calling either model. This uses the saved comparison. It
never hides a decision, breaks a tie between duplicate labels, or authorizes
an action. Forget removes the comparison from this order immediately.
“What do you remember about me?” recalls both local priorities and
spoken preferences. A change while ranking discards that ranking.

## Personal training

The prototype uses the existing private provisioning file. To enable training,
the operator provisions a restricted SSH alias named harness-chief-gpu and a
fixed command named harness-chief-policy running the [offline worker](../../../scripts/chief/README.md)
under a dedicated login. Provision the host key and limit that login to this
command. Only then set the optional training flag to true on the coordinator.
No login, key or address ships with the build. Leave the flag off to use
instant preferences and Qwen ranking only.

After twelve comparisons, at 02:00 local time the coordinator submits a changed
dataset once. The worker checks a chronological holdout and accepts only an
improvement. Scoring compares “Notify now” with “Wait” within each row. For
training, “too late” favors notifying and “too early” favors waiting. The
original correction stays available to the owner. If a score is still running
at 02:00, the trainer starts after it finishes and checks consent again. A slow
worker cannot extend the grouping deadline. Removal invalidates the active
version and queues a purge before another training run. A worker outage leaves
the old model unavailable until the purge succeeds.
