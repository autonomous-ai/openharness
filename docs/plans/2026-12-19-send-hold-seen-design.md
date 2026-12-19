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
  newest code winning. Never one line per retry.
- One line when a held delivery ends: typed, taken by the hook, expired or stopped, with how long it was held.
- The reason code and the engine only: no ids, names or text.

```
[agent-messages] held · PANE_DIALOG · engine=claude
[agent-messages] hold over · typed · after 11 h 42 min
```

## 2. The sender sees the hold

- In the sender's Messages service, `send` (`messages/service.ts`): the message is handed over first, as today. Then
  it waits at most 3 s in all, ending at each recipient's first verdict (typed, or held with a reason, from the local
  mailbox or the target's status push), and answers with what it knows. Event-driven, no polling. `--fyi` does not
  wait.
- The message is handed over before the wait: a send cut off or timed out during the wait has sent it, and a retry of
  the same call must not send it twice.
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
