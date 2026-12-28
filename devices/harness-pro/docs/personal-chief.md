# Personal Chief

The owner's Chief runs in the existing devices process, outside the daemon core. The
Pro keeps Decisions, Home and Live. Desktop uses the same coordinator from any
owned computer. Both reuse the existing session search and message transport.
The first coordinator is the machine provisioned for the Pro relay.

## Design

| Record | Created and updated | End, loss and rejoin |
| --- | --- | --- |
| Preferences | Explicit owner feedback only. Keep the latest 32 masked instructions. | Forget removes the named entry. A reset removes all. Rejoining reads the same account file. |
| Decisions | Keep at most 128 short, masked observations and explicit corrections. Show the last 20. | Remove on forget, reset or eviction. Skips and silence contribute no training label. |
| Authority | One value per category. Only an owner settings request can increase authority. | Missing or invalid state never grants an action. Downgrade takes effect before the next dispatch. |
| Session evidence | The player library and tabs identify sessions. On demand, read bounded reports and public messages from their own daemon. | Access loss, disconnect or lock cancels live reads. No transcript copy in policy state. |
| Watch | Keep a bounded, owner-scoped queue of masked events and outstanding reviews in the private SQLite file beside the policy. Key by source machine, registered agent, conversation and stable event id. Keep the latest 32 observations per binding and at most 1,000 bindings. | Commit before scheduling a review. Retire on replacement, purge or reset. A source gap invalidates action and calls for a fresh read. An unavailable machine cannot receive a command. |
| Management review | The coordinator combines observations and related local evidence. Background inference uses only row numbers, categories, numeric ranges and opaque within-batch references. Build card copy from grounded local evidence. | A newer observation supersedes a pending result. Ignore malformed, late or ungrounded options. Never trust model text as a command. |
| Decisions in the tray | Store one current decision per binding in the same database. Publish through Needs when the result changes, independent of Talk. No ring or takeover during Good Night. Keep the proposal separate from its permission. | An answer pins its exact version. Check ownership and the live recipient before dispatch. Record the dispatch first. Never retry an uncertain delivery. Remove the card on a verified resolution or withdrawal. |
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

### Persistent project memory

Read the [product agreement](chief-roadmap.md) before extending Chief. The owner’s existing
per-machine search index still owns the source turns. The devices process stores a separate
private SQLite projection beside the owner’s Chief preferences. The account’s machine ID
selects the file. Use the existing SQLite binding and private state checks. A missing or
incompatible binding, unsafe path or corrupt file disables this projection with a named
diagnostic. It cannot prevent reading the live roster or the operation of the Pro.

| Record | Write, bound and reuse | Removal and failure |
| --- | --- | --- |
| Session | Key by machine, engine and stable agent. Store the verified source session and last indexed turn when known, latest observation and a digest for replay. Bound the active roster at 1,000. | On a different binding, replace the old record. A lower turn number alone never advances it. Only an explicitly offline machine may supply a dated saved answer when its worker has disappeared. |
| Evidence | Keep up to 48 short masked facts per session, with role, turn when known, source digest, kind and observation time. Keep the first visible goal when newer instructions arrive. | Never store whole messages, tools, file paths from the index, credentials or model text as proof. A newer fact does not turn the older one into a live blocker. |
| Project | Keep membership for up to 128 tabs and named families. Derive the current project from the joined facts in SQLite so a change cannot leave a second summary stale. | Replace membership for refreshed sessions. Delete associated facts and links with the session. |
| Verification | Retain checked branch and commit evidence with the observation time and exact source. | A different checkout, unknown remote state or expired observation cannot confirm delivery. |

Use a single writer on the coordinator. Publish facts, membership and the cursor in one
transaction. A stale read after a newer write, lock, reset or sign-out cannot publish.
On a replay, reuse source fingerprints. Local rules run without inference. A model can
label masked source excerpts only, with a reference checked against the same input.
An owner question receives bounded, masked evidence and never raw session or account IDs.
On disconnect clear live buffers. On sign-out deny all reads and close the previous owner.
A forget or purge removes the projection before another answer. Keep only counts and
elapsed times in logs. A rollback ignores the new file. No core or backend schema change.

## Running a decision

On a named request, Codex starts with a private temporary home and the existing
Qwen4 relay. Its only optional tool searches Harness. It can ask twice. A lookup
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
On Desktop, a change in Settings → Chief applies at the coordinator. Only an
explicit “Reply, …” to a pinned question with Replies set to Act can bypass
the second readback. Generated replies always wait for review. “Forget everything” also restores the
original permissions and clears recent conversation context.

| Permission | Ask | Recommend | Act |
| --- | --- | --- | --- |
| Alerts | Keep local order. | Rank pending notices within the same 3.5 seconds. | Also group watched completions with the next decision in the same batch. |
| Follow-ups | Ask what to say, then preview your words for Send. | Prepare a fixed status check for review. | “Follow up with [name]” sends that check to one unambiguous available session. |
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
