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
  changes the account this machine uses for new agents.
- An account at its limit is picked by none of the person's linked machines until it resets.
- macOS, Linux and Windows.

## Non-goals

- Engines other than Claude Code and Codex, API keys, and cloud agents.
- Moving an agent outside a Harness pane: it rings only, naming the account with room.
- Moving running agents when the person picks an account by hand.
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
- **Ken's call, 2026-12-18, for a smooth switch:** Harness sets `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1`, **only for
  agents it switched**. This is an exception to the rule that agents run with their default settings, scoped to switched
  sessions ([below](#claude-codes-account-screen)).
- **Leader, on the spec, 2026-12-18:** go, with the calls at the end. The core part is reviewed by Builder07 as a design
  before any core code, and lands first, in its own pull request. What the row keeps about a moved conversation must not
  be a record for this feature.
- **Leader:** account folders Harness makes may take the person's settings, skills and custom agents. The person's own
  folders are not touched.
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
- **Added accounts** are the folders the person linked or signed in through Harness, in the order they drag. Folders
  today's list finds by itself (`~/.claude-*` and others) are offered under `Add account`. They are never a destination
  until added.
- **Identity** comes from the engine's CLI, asked under that folder:
  - Claude Code: `claude auth status --json` gives the email, organization and plan. The account key is a hash of the
    email and the stored login's organization, made as `accountKey` makes Codex's. When the two organizations it prints
    differ, the identity is unknown.
  - Codex: the account its app-server already names.
- The key is the same on every machine. The name shown is the person's own (Rename), else what the CLI says.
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
as the Desktop's account picker does today. With the service down, or none picked, a new agent uses System default. With
the automatic setting on, a new agent skips an account that is cooling down and takes the next; the pick itself does not
change.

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
- it came after the person last picked an account for that agent or machine;
- it has not been handled already (by agent and the stop's own time);
- the account is the one that agent was launched on.

### Cooldown

`{ engine, account key, window, model?, until, hitAt }`. `until` is the reset time, else 5 hours after the stop. A
model's weekly limit blocks the account only for agents on that model. It ends at `until`, or when a later reading shows
room in that window. A usage reading that is spent makes one too, to its reset. A hand pick of that account sets it
aside on this machine alone, until `until`, whatever another machine sends.

Each new one goes to the person's other **linked** machines that are online, as a sealed request over the link their own
tools use today (`openDaemon` with a machine id). It needs no dial and no backend change. The service asks the others
for theirs as it starts, and before it chooses an account when their last answer is over 10 minutes old. A machine that
was away or is not linked meets the limit once itself.

### Choosing the next account

In the person's order, the first account that is signed in (asked then, from local files), not cooling down, and not the
same key:

1. first those whose reading shows room: at most 60 minutes old, or with its window's reset already past;
2. then those with no reading, or an older one.

### The choice

Shown on the pane, phone and dials, and in Needs you:

- `<A> hit its limit (resets 3:45 pm)` with `Switch to <B>` and `Wait`.
- No account left: `Every Claude Code account is at its limit · first reset 3:45 pm (<A>)` with `Wait` and `Use Codex`.
  `Use Codex` is today's change-agent handoff, shown only when Codex is signed in here and has room.
- `Wait` closes the row and leaves the engine's own choice alone. The row also goes when the person sends that agent a
  message, or the limit resets.
- On the Pro dial it is a Needs you row with two labelled choices, which firmware from #5587 on draws. It takes the
  place of the quota row and of Claude Code's own limit menu for that agent, so one stop is one row. A label is at most
  41 bytes, so a long name is cut. Older firmware and round dials show the line, and the choice is made on the phone or
  computer.
- Outside a pane: today's ring, with `<B> has room` added.

A choice names the stop it answers. One that arrives twice, or after the stop is gone, does nothing more.

### The switch

One at a time on a machine. For an agent:

1. **Close the engine's own limit menu**, if it is open, with its "stop and wait" answer, as a client answers any
   question.
2. **Wait until it is idle:** not working, not waiting on the person, no unsent text. Unsent text is never thrown away:
   the row says `Send or clear your text first`. An automatic switch also leaves an agent with background commands
   alone, since a restart ends them: it shows the choice, with `2 background commands will stop`.
3. **Check the destination again:** still signed in, still the next account, and its usage read afresh shows room. If
   not, choose again, before anything is copied or closed. With no answer to that reading in 5 s, its last one decides.
4. **Copy the session's files** into the new folder, each written beside its place and renamed into it. The old process
   only reads by then, so nothing is closed yet.
   - Claude Code: the transcript, its `subagents` and `tool-results`, `tasks/<id>` and `file-history/<id>`;
   - Codex: the rollout at the same dated path, its parents', and its subagents': Codex looks an earlier subagent up
     there, and so do the agent's cards.

   The switch keeps how far each file went. A copy already there is replaced only when the conversation in it is the
   beginning of the newer one; the bookkeeping lines an engine adds as it exits don't count. A forked Codex thread's
   parent already there is kept when it is the same as far as the fork reads it. Otherwise the switch stops here and
   says `<B> already has another copy of this conversation`.
5. **Restart through the core** into the new home, naming the session and the size of the transcript it copied. The core
   holds the agent's input meanwhile, and starts it again on the old account itself if it does not come back. If it
   starts but cannot go on there, in another conversation or refused, the service sends it back the same way. The row
   says why. Never a fresh conversation.
6. **Send "Continue where you left off. Use the same models as before, subagents too." once**, to the agent that hit the
   limit, when the core says it is ready and its session id is the same. If the person's own message is already queued
   for it, that message carries the work on and this one is not sent: either way the engine sends the prompt the limit
   cut off with it. If it is not known whether it was taken, it is not sent again, and the row says so.
7. The pane shows `Switched from <A> (limit) to <B> · same conversation`.

A daemon that restarts midway reads the switch's saved step: before step 5 it is dropped, after it the agent's own row
says which home it is on, and the message is sent only if it was never handed to the core.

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

**One row field, and what it is for.** `claudeConversationHome`: the home a Claude Code conversation belongs to, when
that is not the one it runs in. It is the mark that the conversation moved, and it serves Ken's exception for switched
sessions. Claude Code's launch entry holds one rule (`engines/claude/launch.ts`): a conversation resumed in a home other
than its own gets `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1`. It is applied once, in `inspectNativeLaunch` beside the line
that sets the home, which every launch passes through: restart, resume, restore after a reboot, a change of model, fork,
and the host move's old pane. Going back to its own home drops the field. A fork carries the field: a fork made in a
terminal from a moved conversation still names the first account as its owner, and so does a fork of that fork (seen
with 2.1.351).

**Two ways back.** The core's own covers an engine that does not start. The service's covers one that starts and cannot
go on: another conversation, the account screen, or the server's refusal. Only the service can see those.

The rule holds for any client's restart with a home. It matches "only agents Harness switched" while the accounts
service is the one that sends a home, and the pull request says so.

**Saved data keyed by home.** The session checkpoint's key drops `codexHome`, as it has the agent's id.
`conversationKey` keeps it: the old copy stays on disk as a conversation of its own. Git history and token usage, kept
outside the core, find a moved conversation's data under its old key once.

**The readers of a row's home,** 44 files in the core and 30 outside, read it as fixed today. The plan splits them into
what changes (building a launch, admitting a hook, discovery filling the home, the keys above) and what only reads.
Discovery by session id can find the old copy and would bind the row back to the old home: it has a test.

**Compatibility.** A client sends `home` only to a core that names the feature when it connects: an older core ignores
the field, and would restart the agent on the old account and report success. An older release drops the row field at
its next save, so after a downgrade Claude Code's account screen shows again.

**A known limit:** keys typed into a pane from outside Harness (`tmux attach`) are not held, as in a host move.

### Automatic

One more account-wide experiment, `switch_accounts`, off unless true. With it on:

- an agent that hits a limit switches without a tap, when there is an account to go to;
- the other agents on that account, on every machine, move too: idle ones at once, one after another, busy ones when
  they go idle. They resume silently; only an agent that hit the limit gets the message;
- a hand switch or pick waiting on that machine always goes first, and an automatic one that has not reached step 5 is
  dropped;
- when an agent's destination also hits its limit, that is a new stop. An account cooling down is never picked again, so
  a chain ends at the last account.

### Claude Code's account screen

At a launch under another account or organization, Claude Code can ask whether to exit, change login, or copy the
conversation to the new account. The person would have to answer it twice, at the computer, and the copy gets a new
session id. People meet this screen today, on macOS and Windows, when a session is resumed under another account. It
stops a smooth switch, so:

- Harness starts an agent it switched with `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1`, Claude Code's own setting for this.
  The person's tap, or the automatic setting, is the answer to that question. The session id stays.
- The session's owner stays the first account, so the agent's row keeps this for its later restarts and resumes.
- It is set for no other agent. A session the person resumes themselves under another account still asks.
- The variable may not cover an organization with limited data retention, whose refusal has its own words. Should the
  screen or a refusal still show, at the launch or at the first message, the switch has failed: it goes back to the old
  account and says why, and the message is not sent a second time.

### The person's own setup

Each Claude Code folder has its own settings, instructions, skills, custom agents, plugins and MCP servers. A bare
account folder would bring the agent back without them, and its subagents on other models.

- **A folder Harness made** (by `Add account`) takes them from System default: when it is made, and again before a
  switch into it, if they changed.
  - `skills`, `agents`, `commands` and `CLAUDE.md` are copied file by file. A file that account changed or deleted
    itself is left as it is. `plugins` is copied too, with the paths inside its records pointed at the new folder.
  - Settings are merged by key, and what that account changed itself is kept. Keys, tokens, sign-in helpers, and
    Harness's own hooks and permission rules, which it installs per folder, are left out.
  - MCP servers: those of Harness's connections, as a create adds them today. The person's own, from `.claude.json`, are
    merged by name; nothing else of that file is kept, logged or used.
- **A folder the person made** is used as it is. If Claude Code asks a question of its own there as it starts, such as
  about a project's MCP server approved only in the old account, the start runs out of time and the harness goes back.
  Harness answers no such question for the person, and never writes to the project.
- Codex: the same for `config.toml`, `AGENTS.md`, `skills` and `prompts`.

### The accounts screen

Settings ▸ Agents ▸ Accounts, in our words and design system:

- **Top:** `Switch accounts automatically`, marked Beta, with `At a usage limit, agents move to the next account in this
  order and carry on.` and the warning `The labs may treat this as avoiding their limits and lock the account.`
- **Per engine:** the System default row, then search with a count, then the added accounts in order, dragged to change
  it, and `Add account` with its menu (`Sign in`, `Use a folder…`).
- **An added account's row:** name, `This device`, `Active`, organization and plan, the usage bar with percent used and
  `resets in 3h 11m`, refresh, and ⋯. Signed out: `Sign in to see usage`. At its limit: `Limited`.
- **⋯:** `Rename`, `Sign in again`, and `Remove…` in red, with a confirm.
- **Remove** takes the account out of Harness. For a folder Harness made, it first signs out with the engine's own
  logout. Conversations stay on disk. It is refused while an agent runs on the account.
- **Other machines ›** shows another machine's accounts, with the same rows and menus. Only `Use a folder…` differs: it
  offers the folders found there, as a folder picker shows this computer's own.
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
│ Sign in in your browser              │        │ Open the page and enter this code    │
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
- An older B would ignore the account and sign System default out. So the request carries no `engine`, which an older B
  refuses, and only a request that says so starts a login.

**Checked** with Claude Code 2.1.351 and Codex 0.178.0 in throwaway homes: the pages and the one-time code they give
online, which today's check takes as their own, with nobody signing in; and the whole way against a local stand-in with
made-up accounts: a caught redirect and a pasted code for Claude Code, a caught redirect (through Codex's app-server,
which runs the same login server) and the device code for Codex. **Not checked:** a real sign-in, and any of it on
Windows or Linux.

### Measures

By kind only, with no account and no id: switches by engine and by tap or automatic, by outcome (`done`, `went_back`,
`refused`, `server_refused`, `no_account`), and "every account at its limit" by engine. The backend takes the names
first.

## Parts

One pull request each, in this order:

1. **Core:** restart into a home, with every reader of the home. Middle-sized. Builder07 reviews its design before any
   code.
2. **CLI:** the accounts service: accounts, identity, order, the person's setup in the folders Harness makes, the stop,
   the choice, the switch, cooldowns and their exchange. Nothing offers a switch yet.
3. **Devices:** the dial's choice, the pane stops taken from the service, the counters (backend first). The real Claude
   Code check it waited for has passed.
4. **Desktop and phone:** the screen, the switcher, the choice, the pane's line.
5. **Automatic:** the setting, off by default with its warning, and the moves it makes.

## Cases

Each is a test that fails first, in the part that owns it.

| Case | Expected |
|---|---|
| A limit before the person's last pick | No choice, no switch |
| A hand switch or pick while an automatic one waits | The hand one wins |
| API key, token or unknown identity | Rings as today |
| A key, a token, another address, another service or `apiKeyHelper` in the account folder's `settings.json`, or another `model_provider` in its `config.toml` | Rings as today, and never a destination |
| Signed out, cooling down, or the same account in two folders | Skipped |
| Room against no reading | Room first |
| A spent reading, old, its reset ahead | Skipped |
| The destination reached its limit since the choice was shown | Skipped before the copy; the next account, or the second line |
| A model's weekly limit | Blocks only agents on that model |
| Every account at its limit | The second line, first reset named |
| The limit quoted in an answer, or in old scrollback | Nothing |
| No reset time | 5 hours |
| Two agents on one account stop together | One cooldown, two choices; automatic moves both, one after another |
| Unsent text in the box | Nothing closed; the row says why |
| Background commands running | A tap goes ahead after the line; automatic asks |
| A message of the person's already queued | Delivered once, in place of the continue message |
| The engine's limit menu open | Closed first, then switched |
| A turn that starts between the copy and the stop | Nothing closed; copied again, three times at most |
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
| The destination has another copy | Refused before anything closes |
| A switch back to the first account | Its older copy is replaced, nothing lost |
| A forked Codex thread | Its parents are carried |
| Codex refuses the owner at the launch | Back on the old account, named on the row |
| The server refuses Codex's history at the first turn | Named on the row, with `Go back to <A>`; no fresh chat, no second try |
| Claude Code's account screen, with a lab that asks | Not shown for a switched agent, nor at its next restart; shown still for a session the person resumes |
| A custom agent, skill and MCP server in System default | There after a switch into a folder Harness made |
| The daemon restarts at each step | No second message, no lost agent |
| One conversation open in two panes | Not switched; the row says so |
| Outside a Harness pane | Rings, names the account with room |
| Subagents and teams | Same models asked for after the switch |

## Design (docs/feature-design-rules.md)

Reviewed revision: ______  Reviewer: ______

**1. Growth.**

| Record | Created | Updated | Ends | Lost or purged | Again under the same key |
|---|---|---|---|---|---|
| Account (this machine's file) | Added or linked | Name, order, in use | Removed: a mark here, as today's list finds Harness's folders by itself | Folder gone: shown as missing, then removed by hand | Linked again: same folder, new name and place |
| Cooldown (this machine's file, 64 at most) | A stop here, a spent reading, or another machine's | The later `until` wins; set aside here by a hand pick | At `until`, or a reading with room | Dropped past 31 days or over 64, earliest end first | A new stop makes a new one |
| Choice (memory) | A stop that counts | Its destination, as readings change | Answered, reset, or a message sent | The daemon restarts: rebuilt from the saved stop if its reset is ahead | One per agent |
| Switch (this machine's file, one per agent) | A tap or automatic | Its step | Done or back on the old account | Older than a day: dropped at start | One at a time |
| Handled stop (with the switch file) | Handled | Never | Its reset passes | With its agent | Same stop, same key |
| Record of the setup copied into a folder Harness made (hashes only) | With the folder | At each copy | With `Remove…` | Lost: files already there count as the account's own | Made again at the next copy |
| Copied session | Step 4 | By the engine | By the engine's own clean-up | Stays after the agent is deleted, as any session does | Replaced when it is the beginning of the newer one |

**2. Concurrency.** The service is the one writer of its files, written beside and renamed. One queue per machine for
switches; a pick jumps it. The core's restart holds its own per-agent lock and refuses a changed agent. Two machines
never write one record: each keeps its own cooldowns, and the later `until` wins. The old process and the new one never
run together: the core ends the first before it starts the second.

**3. Read cost.** `accounts_list`: at most 32 accounts per engine, under 20 KB. The agent's frame says that something
changed, and an app then reads the list. `usage_read` names Claude Code's account from the key the service saved, so a
reading starts no process. A stop reads the last 256 KB of one transcript. `claude auth status` runs when the screen
opens, after a sign-in and before a switch; the answer stands for 60 seconds. No timer polls.

**4. Scale.** 10x is 30 accounts, 30 machines and 200 agents. A cooldown is one small request per linked machine, at
most 16 (`ACCOUNT_MACHINES_MAX`). Two hundred idle agents move one after another, which takes minutes; a progress count
is on the engine's row. The first thing to slow is the copy of a large transcript: its size and time are logged, with a
target under 2 s for 100 MB.

**5. Compatibility.**
- An older CLI answers `accounts_*` with `UNSUPPORTED`: the Desktop and phone show no accounts for that machine, and
  today's usage.
- An older Desktop or phone never asks: the agent rings as today.
- An older machine answers the cooldown request `UNSUPPORTED`: logged by code, and skipped.
- An older core never gets a restart with a home ([the core's part](#the-cores-part)).
- Readers of an agent's home treat it as fixed: part 1 takes each one.
- `claude_profiles_*` gains the relay's seal, as `codex_profiles_*` has.

**6. Migration and rollback.** Backend first (the setting's column and the counter names), then the CLI, then the apps.
`claude-profiles.json` and its Codex twin stay as they are; order and names go in a new file, so a rolled back release
lists the same folders unordered. An agent already switched keeps its new home in fields the old release reads, but not
where the conversation began: a rolled back release shows Claude Code's account screen at its next restart. The backend
change is one nullable boolean, read as off when missing.

**7. Audience.** Accounts, names, emails and organizations go only to the owner's own clients and dials, sealed on the
relay. A guest and a shared tab never get them: `accounts_*` is owner only. An agent could: any process of the person on
that computer, an agent's shell too, counts as the owner to the local API, and could also ask for a switch. No `harness`
command prints accounts. A shared pane's line says `Switched accounts`, with no names. Logs hold kinds, codes and
counts. The backend sees one boolean and counts.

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
11. A message of the person's already queued takes the place of "Continue where you left off. Use the same models as
    before, subagents too."
12. A fork of a switched conversation counts as switched: it holds the first account's conversation, and would ask.
13. Folders made by today's `Add Claude account…` are Harness's own: they get the person's setup like a new one, and
    files already there stay.
14. Codex's server refused the conversation when the first turn after a switch ends in an error that is neither a limit
    nor an overload.
15. A dial shows no choice for agents on other computers, and no `Use Codex`. The phone's Accounts page has usage,
    order, name and account in use.
16. `harness new` uses the account in use, from an agent's shell too.
17. On older Pro firmware and on round dials, the dial shows the limit and the choice is made on the phone or computer.
