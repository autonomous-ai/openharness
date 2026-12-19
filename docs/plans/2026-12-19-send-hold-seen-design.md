# A held plain message is seen: logged on the target, told to the sender (#5747)

## The problem

A plain `harness send` to an idle Claude Code harness is typed into its pane only when the pane reads as an empty, ready
prompt. When it does not, the message waits for the target's next tool call. On one reporter's computer idle targets
waited 10-12 hours. Two gaps hid it:

- The target's daemon logs no line when a typed attempt is held (`team_waiting_*`).
- The sender sees only `queued`, whether the message is typed a second later or never.

The cause on the reporter's computer is still open. This change makes the next case visible; it does not close #5747.

## Where

Both changes are in the Agent Messages service (`cli/src/messages/`), which runs in the daemon's edge host, not in the
core. The core already reports each refused attempt to the mailbox with its reason; nothing changes there.

## 1. The target logs why a plain message is held

- In the target computer's mailbox (`messages/mailbox.ts`), where it records a refused attempt's reason code.
- One line when a delivery's hold starts, and when its code changes, at most one line a minute per delivery, the
  newest code winning. Never one line per retry. A hold starts only at the core's refusal of a typed attempt: a
  message parked behind a working agent's turn is normal traffic and logs nothing.
- One line when a held delivery ends: typed, taken by the hook, read, expired or failed, with how long it was held.
  The hold's start is kept with the delivery (`heldAt`, a time alone), so the length counts through a restart; after
  one, the hold's next refusal logs one fresh `held` line.
- The reason code and the engine only: no ids, names or text.
- When the core cannot say whether a turn is closed, one line per failure streak, by the error's kind:
  `[agent-messages] agent activity unavailable: <kind>`. The core is asked at most once a second per agent.

```
[agent-messages] held · PANE_DIALOG · engine=claude
[agent-messages] hold over · typed · after 11 h 42 min
```

## 2. The sender sees the hold

- In the sender's Messages service, `send` (`messages/service.ts`): the message is handed over first, as today. Then
  it waits at most 3 s in all, ending at each recipient's first verdict (typed, or held with a reason, from the local
  mailbox or the target's status push), and answers with what it knows. Event-driven, no polling. `--fyi` does not
  wait.
- The message is handed over before the wait. A repeat is sent as a new message: one someone means must go. The
  CLI's own wait (30 s, as the core's for the service) stays above `send`'s worst (names 8 s, hand-over 10 s, wait
  3 s). The wait never takes a send past 25 s from when the service heard it (the CLI's 30 s less a 5 s margin): one
  whose earlier steps used that answers at once. A send the CLI gives up on says `The daemon did not answer in time. The message may have been sent: run
  harness send to see.`
- The CLI's line is unchanged in form (`state · reason`); `--json` carries the code.
- A new code, `PANE_NOT_READY`, for a pane that does not read as ready while the agent's turn is known to be closed:
  `queued · idle, but its pane isn't ready: arrives when it next runs`. When the turn is not known to be closed, the
  words stay as today (`working: arrives at its next tool call`).

## Approaches

- **Chosen: both in the Messages service.** It already holds each delivery's reason and pushes it to the sender.
- **Log in the core, where the hold is decided:** the core gains a rule for one feature, which the core rules forbid.
- **A separate `harness send --status` the sender runs later:** a second step every sender would have to remember.

## Platforms

Every platform Agent Messages runs on (macOS, Linux, Windows); nothing here is platform-specific.
