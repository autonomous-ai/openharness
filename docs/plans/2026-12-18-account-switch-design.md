# Several Claude Code and Codex accounts, and switching at a usage limit (#5661)

## Intent

Ken's goal: **the agent switches accounts smoothly and continues its work.** Every choice below is measured against it:
the same conversation, no lost message, no fresh start, and nothing for the person to do beyond one tap (or none, with
the automatic setting on).

Today an agent at its account's usage limit stops, and the person starts a new conversation under another account by
hand. Harness already knows the accounts' folders, reads their usage and sees the limit, but cannot move a running
agent.

## Goals

- At a limit, an agent in a Harness pane goes on under the person's next account, in the same pane and conversation, by
  one choice on the dial, phone or Desktop.
- With "Switch accounts automatically" on (off by default), it does so without a tap.
- Settings ▸ Agents ▸ Accounts shows each engine's accounts per machine, their usage, sign-in and order. The status bar
  and ⌘K ▸ Models change the account this machine uses for new agents; from a pane's model chip, that pane's.
- An agent runs the whole account workflow itself, with no question to the person: it sees the quota and who runs where,
  starts agents on an account, switches, and hears of limits and switches as they happen.
- An account at its limit is picked by none of the person's linked machines until it resets.
- macOS, Linux and Windows.

## Non-goals

- Engines other than Claude Code and Codex, API keys, and cloud agents.
- Moving an agent outside a Harness pane: it rings only, naming the account with room.
- Moving running agents unasked when the person picks the account for new ones. A pane moves when its own is picked;
  `Use` asks whether the others go too, and `Move all agents here` moves them ([Move all](2026-12-22-use-for-running-design.md), #5820).
- A setting for usage reads or for how agents restart. Pausing an account: it is not in the approved menu; the person
  drags it last or removes it.
- Carrying a conversation to another engine beyond today's change-agent handoff.

## Anti-goals

- A fresh conversation started silently, or a message sent twice.
- A login read, copied or sent. Harness never opens a login file (`loginReads.spec.ts`); it asks the engine's own CLI.
- An email, account id or organization in a log, a count, GitHub or a fixture.
- A rule, list or record in the core for this feature.

## Decisions

- **PM, on the issue:** design first. No credential leaves the machine: only usage readings and cooldowns cross
  machines, by account key. Measures by kind only. One path: reuse the quota stop, `usage_read` and the profile links.
- **Ken, on the issue, 2026-12-18:** the automatic switch needs no further sign-off to ship. It stays off by default,
  and the person turning it on, with its warning line, is the consent. The PM cleared the earlier gate.
- **Leader, on the approaches:** 1a, 2a, 3a and 4a (below).
  - The core change is allowed and stays generic: restart takes a new home, idle only, never a fresh conversation.
    Builder07 gives it a core review.
  - A hand pick is for new agents only; running ones move at a limit.
  - The limits that count are the 5-hour and weekly ones, and a model's weekly one when the agent runs that model.
    Credits, spend and team limits ring as today.
  - The dial's pick, then Send, counts as one tap.
- **Leader, from Ken's screen notes:** what the Accounts screen holds ([below](#the-accounts-screen)). No usage-polling
  toggle and no restart-mode choice: an idle agent moves at once, a busy one when it goes idle.
- **Ken's decision, 2026-12-18 (issuecomment-7832662302):** every Claude Code agent Harness starts, new or restarted,
  from any surface, runs with `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1`. It is his exception to the rule that agents run
  with their default settings, and replaces his earlier call for switched agents only. What he accepts with it: no
  warning when one organization's session goes on under another account ([below](#claude-codes-account-screen)).
- **Leader, on the spec, 2026-12-18:** go, with the calls at the end. The core part is reviewed by Builder07 as a design
  before any core code, and lands first, in its own pull request. What the row keeps about a moved conversation must not
  be a record for this feature.
- **Leader:** account folders Harness makes may take the person's settings, skills and custom agents. The person's own
  folders are not touched.
- **Ken's decisions, 2026-12-18:** agents check quota and switch, for themselves or another agent, with no confirmation
  (issuecomment-7834142359). The person's own switch is in ⌘K ▸ Models, not in a pane's menu (issuecomment-7834210593),
  so a hand pick from a pane's chip now moves that pane.
- **Ken's decision, 2026-12-18 (issuecomment-7835362364):** the tools give an agent everything it needs to decide, act
  and follow, so a person can build workflows for their agents.
- **PM, on the agents' part:** the owner only, a guest and another account each refused by a test; labels only; the same
  path and bounds as a tap, and no loop of switches; a core review if any of it lands in the core.
- **The real check:** Ken has two Claude accounts, so Claude Code gets one. There is no second Codex account yet: Codex
  ships with a named failure if the server refuses, never a silent fresh chat, and is checked once there is one.

## What we know

Seen with the real CLIs, made-up accounts and loopback only:

- **Claude Code 2.1.351** resumes a copied session by id, keeps the id and sends the whole history. The transcript names
  its owner's account and organization. When the lab's server turns the check on, a launch under another account first
  shows "This session belongs to another account". Subagent transcripts, the task list and file history are separate
  files; without them, messaging an earlier subagent, the task list and rewinding code fail.
- **Codex 0.178.0** resumes a copied rollout by id, keeps the id and sends the whole history with the old account's
  encrypted reasoning. `--last` silently starts a new chat. A forked thread needs its parents' rollouts. An account
  check ships switched off, and would refuse by name. If the server refuses the encrypted reasoning, the turn stops and
  so does every later one.
- Either engine's old process must be gone first: Claude Code's "continue automatically" stays armed, and a running
  Codex stays on the old account.

**Whether the labs' servers take one account's conversation from another:**

- **Claude Code: yes,** checked by the PO on 2026-12-18 with Ken's two accounts, in throwaway homes. A session copied
  from the first to the second and resumed by its id, with the variable below, went on under the same id with no error.
  Without the variable, "This session belongs to another account" showed. Not checked: that the usage counts on the
  second.
- **On a destination at its own limit** the resumed turn ends in `You've hit your weekly limit`, an error. So a
  destination's usage is read before anything is copied.
- **Codex: not known,** and not checked before it ships. If the server refuses, the row says `Codex can't continue this
  conversation on <B>`, with `Go back to <A>`, and the count says `server_refused`.

## Approaches

| Question | Picked | Not picked |
|---|---|---|
| How a running agent changes account | **The core's restart takes a new home.** Same agent, pane and session | Close and create another: new agent and pane, and closing an agent closes the harnesses it started |
| How the session reaches the new account | **Copy that session's files at the switch.** Works on every platform and disk; the old copy stays | Links: our path check refuses a linked Codex session, and other disks and Windows need a second way. Sharing the whole history folder: the issue rules it out |
| How the choice shows | **An accounts service publishes it**; Desktop, phone and devices draw it | A question raised through the core: a core door for one feature |
| How a cooldown reaches other machines | **Sealed, machine to machine**, over the link the owner's tools already use between linked machines | A backend table: the backend would hold account hashes |

## How it works

### The pieces

- **`accounts`, a new service in the edge host** (`SERVICE_HOSTS`), with the other light services: a process of its own
  would cost 61 to 77 MiB on every computer. On Windows services run in the core's process, so all its file work is
  asynchronous. It owns the order, the names, the account in use, the cooldowns, the choice of the next account and the
  switch. It works with no dial attached.
- **The core** gains one thing: `agent_restart` takes a home, for any client ([below](#the-cores-part)).
- **The devices service** draws the choice on the dials.
- **The usage service** stays the one usage reader. `usage_read` names Claude Code's account as it names Codex's.
- **The Desktop and phone** draw the screen, the switcher and the choice.

The service acts on agents as this computer's owner's tool, through the local API every client uses: restart, and the
message after it. It needs no entry in the core's list of turn deliverers.

### Accounts and who they are

- **System default** is the engine's normal login on this machine: the login shell's `CLAUDE_CONFIG_DIR` or
  `CODEX_HOME`, else `~/.claude` or `~/.codex`. It is used as is and never moved or changed. It is always first in the
  order.
- **Added accounts** are signed in through Harness, each in a folder Harness makes, in the order they drag (#5844; Ken, 2026-12-21). A
  folder the person made is never added: `accounts_add` with a path answers `FOLDER_REFUSED`. One an earlier release
  added leaves the list at the next start, once in the log, with its files untouched; the core still knows it, so an
  agent on it resumes there.
- **Identity** comes from the engine's CLI, asked under that folder:
  - Claude Code: `claude auth status --json` gives the email, organization and plan. The account key is a hash of the
    email and the stored login's organization, made as `accountKey` makes Codex's. When the two organizations it prints
    differ, the identity is unknown.
  - Codex: its app-server. The id it names is the ChatGPT workspace's, and each user of one has limits of their own, so
    the key is a hash of the user's email, which it answers too, and that id. With no email the identity is unknown.
- The key is the same on every machine. The name shown is the person's own (Rename), else what the CLI says. A name, a
  place in the order and the number in `Account 2` belong to the account, so they go to the person's other linked
  machines, as a cooldown does: by its key, each with the time it was changed, and nothing else. System default is a
  place, not an account: it keeps that name on every machine, and its row says the name its account has elsewhere.
- Two folders with one key are one account: one quota, never a move from one to the other. When System default is also
  an added account, the screen says so once, and the person can dismiss it.
- An API key, a token in the environment, an unknown identity or a signed-out folder is never a destination. An agent on
  an API key or such a token gets no choice and no switch.
- **The account folder counts too.** Claude Code takes these from the folder's own `settings.json`, whatever login is
  saved there: `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL` or a flag for Bedrock, Vertex or
  another such service (`CLAUDE_CODE_USE_FOUNDRY`, `_ANTHROPIC_AWS`, `_GATEWAY`) in its `env`, and `apiKeyHelper`.
  Codex's is a `config.toml` there that names another `model_provider`. With any of them the account is not a
  subscription: no choice, no switch, never a destination. Only whether one is set is kept, never its value. A
  `settings.json` that can't be read makes the identity unknown.

### The account new agents use

The service keeps each engine's account in use on this machine. Clients read it and pass its folder in `agent_create`,
as the Desktop's account picker does today. With none picked, a new agent uses System default. With the service down, or
the picked folder gone, the Desktop holds the start with a line, never on System default by itself. With the automatic
setting on, a new agent skips an account that is cooling down and takes the next; the pick itself does not change.

### Seeing the limit

One stop, one reader. The service follows this machine's Claude Code and Codex agents by their rows, and watches each
one's transcript file. When it grows, it reads the typed stop from the end:

- Claude Code: `apiError: "usage_limit_reached"` with `rate_limit_info` (which window, when it resets).
- Codex: `codex_error_info: "usage_limit_exceeded"`, with the reset in the `token_count` before it.

It becomes today's `QuotaStop`. When those fields are missing, as in an older CLI, the stop's own words go through
today's `quotaStop()` parser. A "usage limit" that names no window counts as the 5-hour one when its reset is within 5
hours or missing, else as the weekly one. Claude Code's usage-limit menu follows a turn that ended on the limit, so the
typed stop stands for it. The screen is never read for a limit, so old scrollback and quoted text never count.

For panes, the devices service takes its stop from this service, and its own two pane readers go. Outside a pane its
readers stay as they are.

A stop counts only when all of these hold; otherwise it rings as today:

- its window is one that counts (Decisions) and its reset is still ahead;
- it came after the person last picked an account for that agent. The account for new agents never answers a stuck
  agent's choice: only a pick for that agent does, also after a restart;
- it has not been handled already (by agent and the stop's own time);
- the account is the one that agent was launched on.

### Cooldown

`{ engine, account key, window, model?, until, hitAt }`. `until` is the reset time, else 5 hours after the stop. A
model's weekly limit blocks the account only for agents on that model. It ends at `until`, or when a later reading shows
room in that window, which the other machines are told too. A usage reading that is spent makes one too, to its reset. A
hand pick of that account sets it aside on this machine alone, until `until`, whatever another machine sends.

Each new one goes to the person's other **linked** machines that are online, as a sealed request over the link their own
tools use today (`openDaemon` with a machine id). It needs no dial and no backend change. The service asks the others
for theirs as it starts, before it chooses an account and as an agent is used when their last answer is over 10 minutes
old, and as a list is opened when it is over a minute old. Nothing tells a service that its computer woke or that the
relay is back, so using it is what asks. A machine that is not linked meets the limit once itself.

### Choosing the next account

In the person's order, the first account that is signed in (asked then, from local files), not cooling down, and not the
same key:

1. first those whose reading shows room: at most 60 minutes old, or with its window's reset already past;
2. then those with no reading, or an older one.

### The choice

Shown on the pane, phone and dials, and in Needs you:

- `<A> hit its limit (resets 3:45 pm)` with `Switch to <B>` and `Not now`.
- No account left: `Every Claude account hit its limit · <A> resets 3:45 pm` with `Use Codex` and `Not now`.
  `Use Codex` is today's change-agent handoff, shown only when Codex is signed in here and has room.
- No other account anywhere: `Claude Code hit its limit (resets 3:45 pm)` with `Not now`.
- A turn that the same limit refuses again has its line and its row in Needs you, and no second alert.
- `Not now` closes the row and does nothing more. While Claude Code's own limit menu is open in the pane it is `Wait`
  instead, which also answers that menu's `Wait here, then continue…`: the agent goes on by itself at the reset. On a
  dial that one says `Wait till 3:45 PM`. The row also goes when the person sends that agent a message, or the limit
  resets.
- On the Pro dial it is a Needs you row with two labelled choices, which firmware from #5587 on draws. It takes the
  place of the quota row and of Claude Code's own limit menu for that agent, so one stop is one row. A label is at most
  41 bytes, so a long name is cut. A dial on another of the person's computers shows the same row, also a limit's with
  no choice, and says which computer. Older firmware and round dials show the line, and the choice is made on the phone
  or computer.
- Outside a pane: today's ring, with `<B> has room` added.

A choice names the stop it answers, and `Switch to <B>` the account too. One that arrives twice, or after the stop is gone, does nothing more.

### The switch

One at a time on a machine. For an agent:

1. **Close the engine's own limit menu**, if it is open, with its "stop and wait" answer, as a client answers any
   question.
2. **Wait until it is idle:** not working, not waiting on the person, no unsent text. Unsent text is never thrown away:
   the row says `Send or clear your text first`. An automatic switch also leaves an agent with background commands
   alone, since a restart ends them: it shows the choice, with `2 background commands will stop`.
3. **Check the destination again:** still signed in, still the next account, and its usage read afresh shows room. With
   no answer to that reading in 5 s, its last one decides. If it is not, before anything is copied or closed:
   - **the person's tap** goes to the account its button named or nowhere, as a conversation can't be taken back from an
     account it reached. The line then offers the new one, or says what is true by then, with no second alert;
   - **an automatic switch** chooses again;
   - **an account picked by name** is never replaced: the switch ends there and says why.
4. **Bring the session's files** to the new folder. The old process only reads by then, so nothing is closed yet.
   - Claude Code: nothing is copied. Every account's history is System default's ([below](#history)), so the
     conversation is one file under both. Before it looks, the switch links both accounts' history again, which does
     nothing to one linked already. An account whose history stays its own, on another disk or in a folder the person
     linked, is offered to nobody, and refused before anything closes when asked for, with `<B> keeps its own history`. One that could not be linked this time, as a Windows folder
     with a file open in it, is refused the same way with `Couldn't switch just now. Try again.`, and the next try links it.
   - Codex: the rollout at the same dated path, its parents', and its subagents', each written beside its place and
     renamed into it: Codex looks an earlier subagent up there, and so do the agent's cards.

   The switch keeps how far each file went. A copy already there is replaced only when the conversation in it is the
   beginning of the newer one; the bookkeeping lines an engine adds as it exits don't count. A forked Codex thread's
   parent already there is kept, archived or not, when it is the same as far as the fork reads it. Otherwise the switch
   stops here and says `<B> already has another copy of this conversation`. So it does for a copy that changed while the
   files were copied, and for a Codex conversation that goes back to an account it was on before an earlier prompt was
   edited: Codex there would go on in the old one, under the same id.
5. **Restart through the core** into the new home, naming the session and the size of the transcript it copied. The core
   holds the agent's input meanwhile, and starts it again on the old account itself if it does not come back. If it
   starts but cannot go on there, in another conversation or refused, the service sends it back the same way. The row
   says why. Never a fresh conversation.
6. **Send "Continue where you left off. Use the same models as before, subagents too." once**, to the agent that hit the
   limit, when the core says it is ready and its session id is the same. If the person's own message is already on its way
   to it, also one whose turn hasn't started, that message carries the work on and this one is not sent: either way the engine sends the prompt the limit
   cut off with it. If it is not known whether it was taken, it is not sent again, and the row says so.
7. The pane shows `Switched from <A> to <B> · same conversation`.

A daemon that restarts midway reads the switch's saved step: before step 5 it is dropped, after it the agent's own row
says which home it is on, and the message is sent only if it was never handed to the core.

**A known limit:** Codex runs no hook before its first prompt. When the whole daemon dies just as a Codex starts in the new
home, nobody can say which account it is on until then. The row says so, it is told nothing, and the person's next message
settles it. Claude Code says it as it starts, and goes on by itself.

**Subagents and teams.** Harnesses the agent started keep running in their own panes. Subagents inside the engine come
back with the session, on the models its transcript and settings name. A test on each engine checks that the model asked
for is the same before and after.

**Codex's managed daemon.** Harness starts Codex with `--no-daemon`, so ending the pane's process is enough. A pane
whose Codex is served by its folder's daemon gets the conversation released there first, as today (`nativeControl.ts`).
Other folders' daemons are never touched.

### The core's part

`agent_restart` takes `home`: a listed account folder of the agent's engine, or the machine's default. It says nothing
of accounts, limits or switching. With it, the restart does this, and a restart without it stays as it is:

1. **Who may send it.** The owner's app, under today's rule for a folder. A tool client, which the accounts service is,
   may send only a listed account folder, for both engines: a home's settings run commands as the owner, so it is as
   strong as launch flags. `agent_create` takes any absolute `codexHome` today, from anyone; a tool is held to the list
   there too. Codex gets the listing check Claude Code has, so its lister becomes a core file. This is tidiness, not a
   security boundary: any local process can make a folder the list finds. A guest is refused, as for any restart.
2. **The slow steps come first.** The engine check, the native inspection and the launch are done before anything is
   held. The hold has a step budget as the host move's has, under the gate's 90 seconds for both tries together. The
   hooks and the entries of Harness's connections are written into the new home among these steps, with the calls
   `agent_create` makes for a home today.
3. **Input is held** with the host move's gate (`lib/hostMove/gate.ts`), from the last idle check until the new engine
   is published. Anything that reached the agent in the hold before its engine is stopped ends the restart with nothing
   changed. What was held is delivered to the engine that runs at the end.
4. **Idle until the stop, not at two moments.** `agent_close`'s check, and its rule that a turn or a hold begun since
   revokes the attempt for good. Running background commands refuse it unless the request says they may end, as close's
   do. The refusal is `SESSION_NOT_IDLE` with the reason.
5. **The conversation is the one that was copied.** With `home` the request must name the session id and the size in
   bytes of the transcript as it was copied, not as it was read before. Checked inside the hold, another session or
   another size refuses with `AGENT_CHANGED`, and nothing is closed. The service then copies again, three times at most.
6. **The pending home is written before the stop,** on the agent's launch record. The row itself changes on publication,
   the home and the transcript's path together, once the new engine is back. A core that stops in between settles it
   from the first hook's own evidence, Codex's home header or Claude Code's transcript path, never from a process's
   environment. An engine's first hook is checked against the pending home until then.
7. **Never a fresh conversation.** Both tries only resume: today's fresh retry is off in both homes. If no engine comes
   back in the new home, the core resumes in the old one, in the same hold, and answers `RESTART_FAILED` with which one
   runs. If that fails too, the answer says that none runs, the held input is refused to its senders, and the receipt
   stays unconfirmed. When the pane shows that the engine is gone, the agent ends as stopped and can be resumed. When it
   can't show that, the launch record stays, so no second engine starts beside a late one: Stop, then Resume.
8. **The folder's trust** is recorded in the new home only if the old one had it. It is a new write into that account's
   `.claude.json`, with a test of its own.

**No field for where a conversation began.** Every Claude Code launch carries the variable, and the saved data's keys no
longer hold the home, so nothing has to remember it.

**Two ways back.** The core's own covers an engine that does not start. The service's covers one that starts and cannot
go on: another conversation, the account screen, or the server's refusal. Only the service can see those.

**Saved data keyed by home.** The session checkpoint's key drops `codexHome`, as it has the agent's id.
`conversationKey` keeps it: the old copy stays on disk as a conversation of its own. Git history and token usage, kept
outside the core, find a moved conversation's data under its old key once.

**The readers of a row's home,** 44 files in the core and 30 outside, read it as fixed today. The plan splits them into
what changes (building a launch, admitting a hook, discovery filling the home, the keys above) and what only reads.
Discovery by session id can find the old copy and would bind the row back to the old home: it has a test.

**Compatibility.** A client sends `home` only to a core that names the feature when it connects: an older core ignores
the field, and would restart the agent on the old account and report success. After a downgrade Claude Code's account
screen shows again, as it does today. An older release does not find a Codex checkpoint saved for an agent that moved,
so after a downgrade its delete leaves that copy.

**A known limit:** keys typed into a pane from outside Harness (`tmux attach`) are not held, as in a host move.

### Automatic

One more account-wide experiment, `switch_accounts`, off unless true. With it on:

- an agent that hits a limit switches without a tap, when there is an account to go to;
- the other agents on that account, on every machine, move too: idle ones at once, one after another, busy ones when
  they go idle. They resume silently; only an agent that hit the limit gets the message;
- a hand switch or pick waiting on that machine always goes first, then an agent's ask, and an automatic one that has
  not reached step 5 is dropped;
- when an agent's destination also hits its limit, that is a new stop. An account cooling down is never picked again, so
  a chain ends at the last account.

### Agents check quota and switch

Agents see the quota, move themselves or another agent, and hear what happens to the ones they work with, with no
question to the person (Ken's decisions, issuecomment-7834142359 and 7835362364). All but `watch` are MCP tools too:

| To | Command | What it gives |
|---|---|---|
| Decide | `harness accounts` | On this computer and the linked ones that answer, each account's label and engine, the 5-hour and the weekly percent used with their resets, `Limited until`, whether it is signed in, and the agents on it |
| | `harness accounts --next <engine>` | The account an automatic switch would pick now, by the same function, for the caller or the agent named; with no room anywhere, the first reset |
| | `harness ps`, `harness show` | Each agent's account, and its limit |
| Act | `harness switch [<name>] --account <label>` | Moves an agent on its own machine, or the caller. It answers how it ended: switched, already there, refused and why, or went back |
| | `harness new … --account <label>` | A new agent on that account |
| Follow | `harness wait`, `harness watch` | When an agent hits a limit, which one and its reset; when it was switched, from and to, by a tap, an agent or automatically; when a switch failed |

**It is the same switch.** Idle only, unsent text blocks it, never a fresh chat, back on failure, the same line in the
pane. An agent's ask comes after the person's and before the automatic setting's; the person's later tap or pick wins.
The destination must be signed in with a subscription and have room by a fresh reading, else the command says why and
nothing happens. No other account takes its place. Background commands are never ended: it is refused.

**An agent that is working,** as a caller always is, moves when its turn ends. The caller is told at once, and after the
switch gets the continue message once. If the switch didn't happen, it gets one line saying so, so it is never left
standing. Another agent gets the message only if it stood at its limit. The wait is 30 minutes at most; the pane shows
it, with `Cancel`. Who asked for another agent hears how it ended from `harness wait`, the one command that waits long.

**Following.** An agent that stopped at a limit has not finished. `harness wait` then ends with the code for "needs the
person" and says the limit, its reset and the account with room. When a switch is on its way it goes on, to the end of
the work. `watch` prints a line for each limit and switch. They hear them at once: the service holds their question
until there is something to say. Each event is told once, also after a restart or a lost connection.

**Nothing is reserved.** `--next` moves nothing and keeps no place: two agents that ask get the same answer, and the
switch checks again.

**Labels, never an email.** A tool sees `System default`, the person's own name for an account, or `Account 2`: a number
given as the account is added, never used again, and the same on every linked machine. A name with an `@` in it counts
as none. Two accounts with one label on one machine are refused until the person renames one. Nothing personal is in
what the commands take, print, refuse with or log.

**No rounds.** An agent may move one agent once in 10 minutes, unless that agent is at its limit. An account at its
limit is never a destination, so a chain ends at the last one.

**Who.** The person's own agents, inside Harness or out, and the person at a terminal. A guest, a shared tab and another
account are refused, and a guest's harness can't be moved.

**The risk, said once.** Nothing asks first, so the warning of the automatic setting isn't seen here. `harness switch
--help` and `docs/cli.md` say that a lab may see moving at a limit as avoiding it, and lock an account. Each switch
shows its line in the pane.

**The guide** has four scenarios: before heavy work, an agent at its limit, several agents over several accounts, and
every account spent. It is in `harness accounts --help` and in Harness's skill, and the agents' help points to it, so no
agent's prompt grows. The tools' answers name the next step.

### ⌘K ▸ Models

The person's own switch is in the Models list, not a menu on the pane (Ken's decision, issuecomment-7834210593).

```
Subscriptions                              pane: Builder12 · Claude Code
● Personal        · Anthropic    71% left · resets 3:45 pm
  Work            · Anthropic    93% left · resets Mon 9:00 am  [Switch this pane]
  Team            · OpenAI       Limited · resets 6:10 pm
```

- **From a pane's model chip,** picking an account moves that pane's agent, by the same switch. The list is of the
  pane's machine. A working agent moves when its turn ends.
- **From ⌘K alone,** it sets the account for new agents on this computer, as the status bar does. No pane changes.
- `●` is the pane's account, or the one in use. An account at its limit can't take a pane.
- A pane on a local, shared or API model goes back to its own account first, as today.
- It takes the place of `&`'s rows for the same engine's other accounts, which start a new conversation.

### Claude Code's account screen

At a launch under another account or organization, Claude Code can ask whether to exit, change login, or copy the
conversation to the new account. The person would have to answer it twice, at the computer, and the copy gets a new
session id. People meet this screen today, on macOS and Windows, when a session is resumed under another account. It
stops a smooth switch, so:

- Harness starts every Claude Code agent with `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1`, Claude Code's own setting for
  this: a new pane, a restarted one, a fork, a restore, on every machine (Ken's decision). The session id stays.
- It is set in one place, Claude Code's launch entry (`engines/claude/launch.ts`), for the engine's own process in a
  Harness pane. The shell after the engine doesn't have it. On Windows that shell gets the person's own value or an
  empty one, which Claude Code reads as off. The person's settings files are never written.
- The session's owner stays the first account, in the transcript.
- A Claude Code the person starts themselves, in any shell, still asks.
- The variable may not cover an organization with limited data retention, whose refusal has its own words. Should the
  screen or a refusal still show, at the launch or at the first message, the switch has failed: the row says why, with
  `Go back to <A>`, and the message is not sent a second time. Harness can't go back by itself there: the core restarts
  no agent that stands at a question.

### The person's own setup

Each Claude Code folder has its own settings, instructions, skills, custom agents, plugins and MCP servers. A bare
account folder would bring the agent back without them, and its subagents on other models.

Only the sign-in differs between Claude Code accounts (#5844). What the person has in System default is every account's,
so an install, an update or a change applies whichever account an agent runs on. It is done when the account is made, and
again before a switch into it:

- **Folders are linked** to System default's own, a junction on Windows: skills, agents, commands, plugins, rules, output
  styles, and any folder another tool keeps there. One the account has files of its own in stays, and is counted. A copy
  an earlier release made gives way to its link when it is still as Harness wrote it.
- **Files at the top are copied**, and follow System default's until the account changes its own. `CLAUDE.md` comes as an
  import of `~/.claude/CLAUDE.md`. Saved copies (`.bak`, `.old`, `.tmp`) don't come: one can hold a key.
- **`settings.json` is merged by key**, as Claude Code replaces that file itself, which would break a link. What the
  account changed is kept. Keys, tokens, sign-in helpers, and Harness's own hooks and permission rules, which it installs
  per folder, are left out.
- **`.claude.json` brings what the person chose**: a fixed list of preferences, and each project's allowed tools, MCP
  choices and trust. Their MCP servers come by name, whole, also one that holds a key: it is the same person on the same
  computer. The file is the person's alone to read (0600). No name or value of it is in a log line, an error or an answer
  to an app. The login, Claude Code's counters, a variable that names a key, and the consent to bypass permissions stay
  each account's own.
- **Claude Code's runtime state stays apart**: the sign-in, `sessions`, caches, logs, and anything hidden.
- Codex: `AGENTS.md`, `AGENTS.override.md`, `rules`, `skills` and `prompts` are copied file by file, and `config.toml`
  merged by key; a file or key the account changed is left. #5845 decides whether it follows the links. Another model
  provider never comes: it would take the account off its subscription.

### History

Claude Code keeps a conversation's files at the top of its folder. An added account's are System default's, so every
account has every conversation, memory and prompt, and a switch copies none of them (#5844).

- **Linked:** `projects` (memory too), `session-env`, `file-history`, `shell-snapshots`, `todos`, `paste-cache`,
  `tasks`, `plans` and `transcripts` are links to System default's folders: junctions on Windows. `sessions` stays the
  account's own. `history.jsonl` gets the account's lines System default's lacks, then is a link to it, or on Windows a
  hard link with a record beside it.
- **When:** as Harness makes the folder, before anyone signs in, and at a start for an account an earlier release made.
  That start pass looks only at accounts not linked yet.
- **What the account held already** moves in, before the link: each file first gets its name in System default's folder
  too, the same file by a hard link. Claude Code appends to a conversation by its path, so a line it writes while the
  move runs lands in that one file, through the folder or through the link. Then the folder is set aside, the link
  placed, and the names in it that are left go. A file System default has too stays beside, under
  `<name>.harness-merge`: a transcript where one is the start of the other is the longer one; a memory file comes in
  beside, with a line in the memory's index. A call cut short goes on at the next one, and loses nothing. At most 200,000
  entries a call: a folder past that stays the account's own until a later call.
- **Left as it is:** a folder that is a link of the person's own, something that is not a folder, and history on another
  disk than System default's, where a rename is not enough: that account keeps its own, and a switch to or from it is
  refused. On Windows, a folder with a file open in it waits for the next call: the next switch, or the next start.
- **Removing** an account, or a folder nobody signed in to, removes the links and never what they lead to.
- **The log** says counts and reasons, never a name: `[accounts] claude history · linked 10 · moved 3 · kept 1`.

### The accounts screen

Settings ▸ Agents ▸ Accounts, in our words and design system:

- **Top:** `Switch accounts automatically`, marked Beta, with `At a usage limit, agents move to the next account in this
  order and carry on.` and the warning `The labs may treat this as avoiding their limits and lock the account.`
- **Per engine:** the System default row, then search with a count, then the added accounts in order, dragged to change
  it, and `Add account`, which starts a sign-in.
- **An added account's row:** name, `This machine`, `Active`, organization and plan, the usage bar with percent used and
  `resets in 3h 11m`, refresh, and ⋯. Signed out: `Sign in to see usage`. At its limit: `Limited`.
- An account with no name of the person's also says `Account 2`, which is what agents call it.
- **⋯:** `Use` while another account is in use, `Rename`, `Sign in again`, and `Remove…` in red, with a confirm. System
  default's is `Use` alone, also while it is signed out.
- **Remove** takes the account out of Harness. For a folder Harness made, it first signs out with the engine's own
  logout. Conversations stay on disk. It is refused while an agent runs on the account.
- **Other machines ›** shows another machine's accounts, with the same rows and menus.
- **Signing in** is the same for this computer and any other ([below](#signing-in-here-or-on-another-computer)).

**Status bar:** each engine's accounts with percent used. A click lists them, with `Use <B> on this machine` and `Manage
accounts…`. The strip says percent left today; it changes to percent used, so one screen never shows both.

The design doc, its gallery and a Flutter click-through change in the same pull request.

### Signing in, here or on another computer

The person sits at A and adds an account on B, with A's browser. It is the phone's sign-in (`engine_sign_in`,
`lib/engineSignIn.ts`), not a second way: B runs the engine's own login and reads its page, and A opens it, catches the
redirect and hands it back. New are the account's folder, and a Desktop that does what the phone's `BrowserHandoff`
does.

1. `Add account` ▸ `Sign in` makes the account's folder on B, links it, and copies the person's setup into it.
2. B starts the login in that folder (`engine_sign_in` with the account's id, which B turns into a folder it lists) and
   answers with the page, after today's check that it is the engine's own.
3. A listens on the page's `localhost` port, on both loopbacks, and opens the page in its browser.
4. The person signs in. The browser returns to A's `localhost`; A checks the path and the `state`, shows `Signed in`,
   and sends the redirect to B through the sealed relay. B gives it to the login waiting on that port, and nowhere else.
5. B's login ends by itself and saves the sign-in on B. The row appears, with its name and usage.

There is no code to paste. The redirect's code is of no use without the secret the login on B keeps, and no login file
crosses. When B is this computer, the redirect reaches the login by itself and A listens on nothing.

```
Add Claude Code account · Mac Studio            Add Codex account · Mac Studio
┌──────────────────────────────────────┐        ┌──────────────────────────────────────┐
│ Sign in with your browser            │        │ Open the page and enter this code    │
│ Use the account you want to add.     │        │                                      │
│                                      │        │   ABCD-12345   [Copy]                │
│ [Open again]  [Copy link]            │        │                                      │
│                                      │        │ [Open page]                          │
│ Waiting for Mac Studio…     [Cancel] │        │ Waiting for Mac Studio…     [Cancel] │
└──────────────────────────────────────┘        └──────────────────────────────────────┘
 the usual way, both engines                     Codex, when A's port is taken

┌──────────────────────────────────────┐
│ Paste the code from the page         │
│ [ _                                ] │  focused already; Claude Code, when A's port
│ Waiting for Mac Studio…     [Cancel] │  is taken or the link was copied
└──────────────────────────────────────┘
```

**When the redirect can't be caught,** because A's port is taken or the person copies the link to open it elsewhere:

- **Claude Code** also prints a page that ends on a code. A shows the field, and the code goes into the login's input on
  B.
- **Codex** always returns to port 1455 or 1457, and its page shows no code. B runs `codex login --device-auth` instead:
  its page and one-time code are shown on A, and B hears by itself when the person is done. Only the exact page
  `https://auth.openai.com/codex/device` is taken.

**What to know:**

- A browser already signed in to another account may go on with that one, hence `Use the account you want to add.` The
  row shows which account came back, and says when it is one already there.
- `codex login` signs the folder out before its page opens, on either path, and a sign-in left there stays signed out.
  So `Sign in again` on a Codex account that is signed in asks first: `This signs <A> out until you finish.`
- On macOS and Windows `codex login` also opens its page in B's own browser. On this computer A then opens none itself.
- The folder's first-run screens are recorded as done, as the phone's sign-in does, so a switched agent meets none.
- One sign-in at a time on a machine, 15 minutes at most. `Cancel` ends it, but never by a signal while Claude Code may
  be saving or renewing a login: one under 60 s old ends at its 60 s, and one being taken finishes.
- An added account is on no list until somebody has signed in to its folder. Left before that, its folder is taken away
  as its sign-in ends, so up to 60 s after `Cancel`; after one that ended otherwise (it failed, its time was up, the app
  or Harness closed) 5 minutes later, so that `Try again` has its folder. If the browser finished it all the same, the
  account stays. Only a folder that `Add account` made is taken away, by its mark in it, which a finished sign-in takes
  off: never one where somebody is or was signed in, or can't be told, nor one that an agent uses (#5798).
- An older B would ignore the account and sign System default out. So the request carries no `engine`, which an older B
  refuses, and only a request that says so starts a login.

**Checked** with Claude Code 2.1.351 and Codex 0.178.0 in throwaway homes: the pages and the one-time code they give
online, which today's check takes as their own, with nobody signing in; and the whole way against a local stand-in with
made-up accounts: a caught redirect and a pasted code for Claude Code, a caught redirect (through Codex's app-server,
which runs the same login server) and the device code for Codex. **Not checked:** a real sign-in, and any of it on
Windows or Linux.

### On the person's other computers

From any of their computers the person sees, sets and does the same with any agent and any account (AGENTS.md 14):

| What | How |
|---|---|
| Switching an agent | From any computer's pane, the phone, a dial or an agent's command. The switch runs on the computer the agent lives on, to an account signed in there. The pane's line shows wherever that pane is open |
| The limit and the choice | With the agent, on every computer, phone and dial of the person |
| Adding, signing in, removing, the account for new agents | For any computer, from any computer |
| An account's name, place in the order and `Account 2` | One for the account, on every linked computer; the last name and the last drag win. Two computers that meet for the first time may both have an `Account 2`: the one named so later changes, once |
| Percent used | The account's newest reading on any computer, in the apps |
| A limit, and its early end | Known on every linked computer. One that was off or asleep asks as an agent is next used there, or a list opened |
| The automatic setting | One for all computers |

**What can't be the same, and why:**

- **A sign-in stays on its computer.** No login crosses, so an account is signed in once on each, and an agent can't go
  to an account its computer has no sign-in for. A computer's list has the accounts added there, and one that is signed
  out says `Sign in to see usage`.
- **The account for new agents is picked for each computer,** as each has its own sign-ins. So a pick of an account at
  its limit counts there alone; that it is at its limit shows everywhere.
- **System default is each computer's own login,** so it can be another account on each.
- **An agent's `harness accounts`** gives each computer's own readings, with their age past 10 minutes: an answer that
  holds no key can't say that two rows are one account.
- **A computer that is off or doesn't answer** shows as such, and nothing can be changed there until it is back.
- **A computer that isn't linked** hears of no limit, name or order: they travel sealed between linked computers only.

### Measures

By kind only, with no account and no id: switches by engine and by tap, agent or automatic, by outcome (`done`,
`went_back`, `refused`, `server_refused`, `no_account`), each one refused once more by why
(`account_switch_refused_<why>`, #5993), "every account at its limit" by engine, and a limit menu Harness doesn't know,
once a stop (`account_limit_menu_unknown`, #6023). The backend takes the names first.

## Parts

One pull request each, in this order:

1. **Core:** restart into a home, with every reader of the home. Middle-sized. Builder07 reviews its design before any
   code.
2. **CLI:** the accounts service: accounts, identity, order, the person's setup in the folders Harness makes, the stop,
   the choice, the switch, cooldowns and their exchange. Nothing offers a switch yet.
3. **Devices:** the dial's choice, the pane stops taken from the service, the counters (backend first). The real Claude
   Code check it waited for has passed.
4. **Desktop and phone:** the screen, the switcher, the choice, the pane's line, and ⌘K ▸ Models on the Desktop.
5. **Automatic:** the setting, off by default with its warning, and the moves it makes.
6. **Agents:** `harness accounts`, `harness switch`, what `ps`, `show`, `wait`, `watch` and `new` gain, the MCP tools
   and the guide. After part 2 and part 3's counter names, beside part 4. Two lines in a core file let agents run them
   without asking, so it gets a core review.

## Cases

Each is a test that fails first, in the part that owns it.

| Case | Expected |
|---|---|
| A limit before the person's last pick for that agent | No choice, no switch |
| A hand switch or pick while an automatic one waits | The hand one wins |
| API key, token or unknown identity | Rings as today |
| A key, a token, another address, another service or `apiKeyHelper` in the account folder's `settings.json`, or another `model_provider` in its `config.toml` | Rings as today, and never a destination |
| Signed out, cooling down, or the same account in two folders | Skipped |
| Room against no reading | Room first |
| A spent reading, old, its reset ahead | Skipped |
| The destination reached its limit since the choice was shown | Skipped before the copy: a tap goes nowhere and the line offers the next account, or is the second line; an automatic switch takes the next one |
| The 5-hour limit, the weekly limit | Each read from the stop and from the usage reading, each with its own reset |
| Both spent | The account cools down until the later reset; the 5-hour reset alone does not bring it back |
| A model's weekly limit | Blocks only agents on that model |
| Every account at its limit | The second line, first reset named |
| No other account anywhere | The limit's line names the engine, with `Not now` alone, or `Wait` with Claude Code's menu open |
| The limit quoted in an answer, or in old scrollback | Nothing |
| No reset time | 5 hours |
| Two agents on one account stop together | One cooldown, two choices; automatic moves both, one after another |
| Unsent text in the box | Nothing closed; the row says why |
| Background commands running | A tap goes ahead after the line; automatic asks |
| A message of the person's already on its way | Delivered once, in place of the continue message |
| The engine's limit menu open | Closed first, then switched |
| A turn that starts between the copy and the stop (Codex) | Nothing closed; copied again, three times at most |
| A message sent during the restart | Held, and delivered once to the engine that runs after it |
| The core stops between the old engine's stop and the new one's publication | Settled from the first hook: one engine, and a row that names its home |
| Neither home brings the engine back | None runs, the held input is refused to its senders, the agent can be resumed |
| A resume inside the engine after the copy | Refused by the session id, nothing closed |
| Discovery finds the old copy by its id | The row stays on the new home |
| A tool sends a folder that is not a listed account, at a create or a restart | Refused, for both engines |
| A restart into a home sent to an older core | Not sent; today's ring |
| The dial's open card | Still open and answerable after the switch |
| The choice tapped twice, or on two devices | One switch |
| The resume fails | Back on the old account, same conversation, reason shown |
| The destination has another copy (Codex) | Refused before anything closes |
| An account whose history is its own, on another disk or in a folder the person linked | Offered to nobody; asked for, refused before anything closes, `history_apart`, said on the row |
| A Claude Code account whose history could not be linked this time (Windows, a file open) | Linked again at the switch; if it still can't be, refused before anything closes, `not_ready`, and the next try links it |
| A switch back to the first account (Codex) | Its older copy is replaced, nothing lost |
| A forked Codex thread | Its parents are carried |
| Codex refuses the owner at the launch | Back on the old account, named on the row |
| The server refuses Codex's history at the first turn | Named on the row, with `Go back to <A>`; no fresh chat, no second try |
| Claude Code's account screen, with a lab that asks | Shown in no pane Harness starts: new, restarted, forked, restored. Still shown for a Claude Code the person starts in a shell |
| A custom agent, skill and MCP server in System default | There after a switch into a folder Harness made |
| The daemon restarts at each step | No second message, no lost agent |
| One conversation open in two panes | Not switched; the row says so |
| Outside a Harness pane | Rings, names the account with room |
| Subagents and teams | Same models asked for after the switch |
| A hand pick for a pane, its agent idle | Moves with no message, same conversation |
| A hand pick or an agent's ask, the agent working | Moves at the turn's end; 30 minutes at most, then the row says so |
| The account picked by name is signed out or at its limit | Refused with the reason; no other account is taken |
| The person taps or picks while an agent's ask waits | The person's wins; the ask is gone |
| An agent switches itself | Answered at once; moved at the turn's end; one continue message |
| Its own switch doesn't happen | One line tells it, unless the person has unsent text there |
| Agents move one agent back and forth, or each other | One switch of an agent in 10 minutes, unless it is at its limit |
| A page or a message talks an agent into a switch | The same bounds: a person's own agent, on a person's own account |
| Two accounts with one label | Refused, with what to rename |
| An email given as the label | Refused, and not repeated |
| A guest, a shared tab, another account, or a guest's harness | Refused |
| `harness switch` with no name, outside a pane | Refused; `harness accounts` works |
| A machine that doesn't answer | One line says so; the others are listed |
| An agent waited on stops at a limit | `wait` ends as "needs the person", with the limit and its reset; never as done |
| It stood there before the wait or watch began | The same, at once |
| A limit, then at once an automatic switch | `wait` goes on to the end of the work; `watch` says both |
| That switch goes back | Both say so; then as any agent at a limit |
| The reset passes, and the agent has not gone on | Still not done: the line says the limit has reset |
| The service restarts, or the line to another machine drops | No event lost, none told twice |
| The accounts service slow or down, or an older machine | `ps`, `show`, `wait` and `watch` as today, without the account |
| A machine on part 2's release, which answers with emails | Read as an older machine; nothing of its answer is shown |
| No account has room | `--next` gives the first reset; the agent waits for it or tells the person |
| A new agent asked for on an account that is signed out or at its limit | Refused; it doesn't start on another |
| An account named or dragged while another computer is off | That one has it once it is used again |
| Two computers name one account at once | The later change, the same on both |
| An order from a computer that lacks some of the accounts | Those keep their places |
| An account removed on one computer | Still on the others; added again, it has its name, place and number |
| A limit on a computer with no dial | Every dial of the person rings once, with the choice; the pick switches it there |
| The choice picked on the dials of two computers | One switch |

## Design (docs/feature-design-rules.md)

Reviewed revision: this spec as of 31fb138477, with the PO's two additions. Reviewer: the PO, 2026-12-18. The core's
part: Builder07, issuecomment-7830911214. What came later is Ken's decisions and the rule that every computer is one
Harness; the pull request of each part has it reviewed with its code.

**1. Growth.**

| Record | Created | Updated | Ends | Lost or purged | Again under the same key |
|---|---|---|---|---|---|
| Account (this machine's file) | Added by a sign-in | Its last key, in use | Removed: a mark here, as today's list finds Harness's folders by itself | Folder gone: shown as missing, then removed by hand | Linked again: same folder |
| Mark of an account being added (an empty file in its folder) | With the folder | Never | A finished sign-in, or with the folder when nobody signed in | Lost: a signed-out account, listed, removed by hand | Asked again: the same folder and mark |
| An account's name, place and number (each linked machine's file, by key, 64 an engine) | As the account is first signed in | Name and place: the last change wins. Number: the first given wins | Stays when the account is removed, as another machine may have it | Over 64: those with no folder here, the longest unchanged first. The file lost: asked of the others; with none, numbered again in the list's order | The same name, place and number |
| Cooldown (this machine's file, 64 at most) | A stop here, a spent reading, or another machine's | The later `until` wins; set aside here by a hand pick | At `until`, or a reading with room: marked so until then, for the machines that missed it | Dropped past 31 days or over 64, earliest end first | A new stop makes a new one |
| Choice (memory) | A stop that counts | Its destination, as readings change | Answered, reset, or a message sent | The daemon restarts: rebuilt from the saved stop if its reset is ahead | One per agent |
| Switch (this machine's file, one per agent) | A tap, an agent's ask or automatic | Its step | Done, back on the old account, cancelled, or 30 minutes of waiting | Older than a day: dropped at start | One at a time; the person's goes first |
| An agent's last move by an agent (memory) | Its restart | At the next one | After 10 minutes | The daemon restarts: gone, so one more is allowed | One per agent |
| Event: a limit or a switch's end (with the switch file, 64 at most) | With the stop or the switch's end | Never | After a day | Over 64: the oldest; the file lost: what it held is not told | Same stop or switch, one event |
| Handled stop (with the switch file) | Handled | Never | Its reset passes | With its agent | Same stop, same key |
| Record of the setup copied into a folder Harness made (hashes only) | With the folder | At each copy | With `Remove…` | Lost: files already there count as the account's own | Made again at the next copy |
| Copied session (Codex) | Step 4 | By the engine | By the engine's own clean-up | Stays after the agent is deleted, as any session does | Replaced when it is the beginning of the newer one |
| Claude Code history (System default's, linked) | At the folder's making, or a start | By the engine | Never by Harness: a removal takes the links only | A call cut short goes on at the next | Clashes kept beside under `.harness-merge` |

**2. Concurrency.** The service is the one writer of its files, written beside and renamed. One queue per machine for
switches; a pick jumps it, and one waiting for a turn's end holds no place in it. The core's restart holds its own
per-agent lock and refuses a changed agent. Two machines never write one record: each keeps its own copy of the
cooldowns and of the accounts' names, places and numbers, merged by rules that give both the same whoever hears whom
first: the later `until`, the last change, the first number. A change made after hearing another wins, though its clock
is behind. The old process and the new one never run together: the core ends the first before it starts the second.

**3. Read cost.** `harness accounts` asks 32 machines at most, 5 s each, and starts no usage reading. `accounts_list`:
at most 32 accounts per engine, under 20 KB. The agent's frame says that something changed, and an app then reads the
list. `usage_read` names Claude Code's account from the key the service saved, so a reading starts no process. A stop
reads the last 256 KB of one transcript. `claude auth status` runs when the screen opens, after a sign-in and before a
switch; the answer stands for 60 seconds. No timer polls, but for an account being added: looked at every 5 minutes until
it is signed in to or gone. `harness ps` asks each machine one thing more, from memory,
and goes on without it after 2 s. `wait` and `watch` hold one question a machine, asked again every 25 s, as the core
gives a service 30 s to answer; 64 at once.

**4. Scale.** 10x is 30 accounts, 30 machines and 200 agents. A cooldown, a name or a drag is one small request per
linked machine, at most 16 (`ACCOUNT_MACHINES_MAX`); asking for all of them is one, under 70 KB, at most once a minute
while lists are opened and once in 10 minutes while agents work. Two hundred idle agents move one after another, which
takes minutes; a progress count is on the engine's row. The first thing to slow is the copy of a large transcript: its
size and time are logged, with a target under 2 s for 100 MB.

**5. Compatibility.**
- An older CLI answers `accounts_*` with `UNSUPPORTED`: the Desktop and phone show no accounts for that machine, and
  today's usage.
- An older Desktop or phone never asks: the agent rings as today.
- An older CLI on another machine: `harness accounts` says to update it, and ⌘K ▸ Models keeps today's rows for it.
- What `ps`, `show`, `wait` and `watch` print today stays; fields, lines and events are added. One answer changes: a
  Codex agent that stopped at a limit read as done.
- An older machine answers the cooldown request `UNSUPPORTED`: logged by code, and skipped. A dial on an older machine
  shows the limit's line from a newer one, with no choice.
- An older core never gets a restart with a home ([the core's part](#the-cores-part)).
- Readers of an agent's home treat it as fixed: part 1 takes each one.
- `claude_profiles_*` gains the relay's seal, as `codex_profiles_*` has.

**6. Migration and rollback.** Backend first (the setting's column and the counter names), then the CLI, then the apps.
`claude-profiles.json` and its Codex twin stay as they are; order and names go in a new file, so a rolled back release
lists the same folders unordered. An agent already switched keeps its new home in fields the old release reads. A rolled
back release shows Claude Code's account screen again. The backend change is one nullable boolean, read as off when
missing.

**7. Audience.** Accounts, names, emails and organizations go only to the owner's own clients and dials, sealed on the
relay, and a name the person gave goes to their other linked computers the same way. A guest, a shared tab and another
account never get them: `accounts_*` is the account's own only, a stricter rule than control of the machine. Harness's
commands and MCP tools give an agent labels, percent, resets and states, and no email, organization, id, key or folder.
An agent could still ask the local API itself: any process of the person on that computer, an agent's shell too, counts
as the owner there. A page or message that talks an agent into a switch can do no more than move one of the person's
agents to another of their accounts with room, once in 10 minutes, with a line in the pane. A guest with `Can control`
who types into the owner's agent can have it run these, as any command today. A shared pane's line says `Switched
accounts`, with no names. Logs hold kinds, codes and counts. The backend sees one boolean and counts.

**8. Identity.** Each agent runs under the login of the folder it is launched on, on its own machine. Never another
machine's, never a guest's: a guest's harness is refused. When the login is missing, the switch stops and says so.

**9. Failure.** Each failure in [Cases](#cases) ends as a line on the agent's row, with the agent running on one account
or the other. A cooldown that did not reach a machine is logged by code and asked for again as above. The service down:
today's ring from the engine's own words, with no choice. Both restarts failing leaves a stopped agent that can be
resumed, as any is.

**10. Platforms.** macOS, Linux and Windows on the computer; phone and dials for the choice. On Windows the copy is read
while the old process still runs, and nothing of the old folder is renamed or removed. WSL folders are not accounts
here.

## Left to the builder

- The file and request names, and how the Desktop lays out a row within the design system.
- Whether the copy is verified by size or by hash.

## Calls I made, for your check

1. System default is a destination too, always first, and only its place can't be dragged. Otherwise a person with one
   added account could never go back.
2. There is no pause (Non-goals).
3. Automatic never ends background commands; it asks.
4. Unsent text blocks a switch, by tap too.
5. `Use Codex` is today's handoff: a new conversation that is told about the old one.
6. The status bar changes from percent left to percent used.
7. Every machine's accounts can be added, signed in and removed from any of the person's computers.
8. With the automatic setting on, new agents skip an account at its limit.
9. Folders today's list finds by itself are never a destination until the person adds them.
10. Cooldowns reach linked machines only. Another machine meets the limit once itself.
11. A message of the person's already on its way takes the place of "Continue where you left off. Use the same models as
    before, subagents too."
12. A fork of a switched conversation counts as switched: it holds the first account's conversation, and would ask.
13. Folders made by today's `Add Claude account…` are Harness's own: they get the person's setup like a new one, and
    files already there stay.
14. Codex's server refused the conversation when the first turn after a switch ends in an error that is neither a limit
    nor an overload.
15. A dial shows the choice for agents on any of the person's computers, as it rings for their questions (#5597), but no
    `Use Codex`. The phone's Accounts page has usage, order, name and account in use.
16. `harness new` uses the account in use, from an agent's shell too.
17. On older Pro firmware and on round dials, the dial shows the limit and the choice is made on the phone or computer.
18. ⌘K ▸ Models says percent left, as Ken's decision has it. The status bar, its menu and the Accounts screen say
    percent used (call 6).
19. An agent moves one agent once in 10 minutes, and waits 30 minutes at most for a turn to end.
20. `&` no longer lists the same engine's other accounts: one way to change account, and it keeps the conversation.
21. An agent's tools say `Account 2` for an account with no name, and the Accounts screen shows that number. It is the
    same on every linked computer, or an agent that read one computer's list would move an agent on another to the wrong
    account.
22. The phone switches an agent by hand from its page's menu (`Account`), as a pane's chip does (#5897). It also
    switches at a limit, and sets the account for new agents.
23. An agent that stopped at a limit ends `harness wait` with exit 3, "needs the person", as Claude Code's limit menu
    does today, though another agent may move it.
24. `harness switch` to the account an agent is on already is a success, so a workflow can run it twice.
25. `harness new` takes `--account`: an agent just started can't be moved, as it is at work.
26. An account's name, order and number are the same on every linked computer. The account for new agents is each
    computer's own, and System default takes no name.
