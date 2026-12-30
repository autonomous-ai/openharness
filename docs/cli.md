# The daemon and CLI

One thing to know from the start: **the daemon only knows about panes it created.** Sessions you
start from the app are tmux sessions named `harness-*`, owned by the daemon. A `claude` you launch
by hand in your own tmux is not picked up. Another machine needs Node ≥ 20 and tmux; `sqlite3` only
for the engines that keep their conversations in SQLite (OpenCode, Kilo, Hermes, Devin). There is no
token to copy between machines: a durable computer id in Harness's folder
([where Harness keeps its files](#where-harness-keeps-its-files)) keeps later starts attached to the same machine
record.

`harness` is one pure-JS bundle in that folder's `cli`, run by the managed Node. Everything below
works the same on a headless Linux server; the app is not required on a machine, only the daemon.

| Command | What it does |
|---|---|
| `harness login [--google\|--apple\|--qr] [--force] [--json]` | Sign in and save this computer's session: Google or Apple in the browser, or a QR a signed-in phone scans. With no flag at a terminal it asks which. `--force` signs in as a different account. `--json` emits NDJSON for GUI clients. |
| `harness start [-f] [--repair]` | Start the daemon from the saved session. `-f` runs in the foreground for a supervisor. `--repair` re-verifies the managed Node runtime. |
| `harness stop` · `harness logout` · `harness reset` | Stop the daemon · stop and clear the SSO session · stop and clear all local state. |
| `harness status` · `harness version` · `harness update [--force]` | Running, pid, machine id, session count · version · update now. |
| `harness dsh list` · `harness dsh update <owner/name>` | Installed harness package versions and available updates · update one package while preserving its workspaces. |
| `harness hooks hermes` | For a Hermes `config.yaml` that has its own `hooks:`, which Harness leaves alone and its log names this command for: the entries to add by hand under that mapping and `terminal.client_env_passthrough`, under each config's path. The port is the running daemon's; the rest is built from this shell's environment (`HERMES_HOME`, the data folder, the other engines' homes, the managed Node), so a daemon started with another environment installs other entries. Prints nothing when no Hermes home has a config; another engine, or none, exits 1. |
| `harness machines [list] [--json]` · `harness machines delete <id>` | This account's machines · remove another machine (never this one): its key off the account's list, then the machine. Needs Harness running here. |
| `harness machines engines <machine> [--engine E]… [--json]` | Asks that machine now, over the machine link, which engines it has (`engines_probe`, answered there): one JSON line per engine with `machineId`, `engine`, `installed` (`true` or `null`), `signedIn` (claude and codex only, else `null`), `installable` and `firstPrompt` (whether its Harness can start that engine with a first prompt; `null` from an older Harness). `null` means unknown, never "not there": the probe reads a missing command, a timed-out login shell and a failed spawn alike, so only a failed start says an engine is missing. `--engine` narrows the probe to the engines named, so the answer comes sooner. For a device that hands work to its person's machines (#1788). |
| `harness pair <code>` · `harness pairings` · `harness unpair <#\|fp\|--all>` | Pair a browser with the code the web client shows; list; unpair. |
| `harness pair <verb> [--json]` · `harness pair talk <words…>` · `harness pair mcp` | Your paired daemon's control interface (below): read every harness on every machine; talk to the daemon. |
| `harness remote-password set\|status\|clear` | This machine's persistent password for machine-to-machine links. |
| `harness link connect <id> [--name=<label>]` · `harness link list` · `harness link unlink <id>` | Let this machine reach another of yours, terminating E2EE here; list; unlink. |
| `harness remote` | From a Tim terminal tile: choose another of your machines (linking it on the spot if needed), open a terminal there and move this tile to it. |
| `harness devices [list] [--json]` · `show <#\|fp>` · `remove <fp>` · `history [--json]` · `dismiss [<#\|fp>]` · `rebaseline [--yes]` | The account's devices as this machine verified them (below): list · one in full · take one out on every device · every add and removal, newest first · mark new ones seen · review and trust a frozen list again. |
| `harness grid login [--force] [--json]` · `harness grid logout` | Sign the `grid` CLI in with this computer's account, no second browser. |
| `harness grid env <grid>` | `<grid>`'s relay address and key as shell exports, through the harness's own `grid`: `eval "$(harness grid env <grid>)"` before pointing an OpenAI-compatible client at `$OPENAI_BASE_URL`. |
| `harness flash [flags]` | Re-flash a plugged-in Harness device over USB. Flags pass straight to the flasher. |
| `harness device notify "<question>" [--suggest "<recommendation>"] [--waiting\|--proceeding] [--json]`, `harness device notify --list [--json]`, `harness device notify --done <id>\|all` | For an agent in any app (Tim, Orca, a terminal, VS Code, Cursor, the Claude app, the ChatGPT app): ring every dial of the account when the person must decide or act, and keep working: this computer's, and each one plugged into a linked computer of the same account (one whose key this computer pinned), never another account's. It sends one line: `Waiting · <question> · Suggest: <suggestion>`, `Waiting · <question>`, `Proceeding · <question> · Doing: <suggestion>`, `Proceeding · <question>`, `<question> · Suggest: <suggestion>` or `<question>`. `--suggest` takes the next word and the last one wins; both state flags read as `--waiting`; every other word, also one that starts with `-`, is the question. The line is at most 120 characters and 239 bytes: the suggestion keeps 40 at most, and the question is cut first. When the line cut the question or the suggestion, the command also sends the whole text: the same composition at 480 characters and 956 bytes, its suggestion 80 at most. Before either is composed, a key in the question or the suggestion is masked as `[secret]`: a known shape (an OpenAI, Anthropic, GitHub, Slack, Stripe, AWS, GitLab or Google key, a private key, a JWT), a token after Bearer, Basic or Authorization:, a URL's password, a 40-character AWS secret key, or a run of 32 or more letters and digits that looks random; stderr then says `harness device notify: <n> secrets masked as [secret]` (`1 secret` for one), whatever the answer, and never the key. A card shown prints `shown <id>`, and `shown` alone outside an agent's session. A card also goes to each linked computer whose dial is plugged in, 16 at most, never sent twice. With no dial here, it prints `shown <id>` once a dial elsewhere took it within 3 s. One no dial took prints `no dial` and stores nothing, and stderr names each computer that took nothing: `harness device notify: <computer> did not answer`. When the account's only dials are on computers this one holds no key for (each computer pins the others from the account's device log, on its own), it prints why and what helps in place of `no dial`: `no dial: <computer> is not trusted here yet; it will be once both are signed in and online`; `… is not trusted here: your device list changed; review it with harness devices rebaseline` (the list froze, or a fork suspended that key); `… was removed from your devices; sign in on <computer> again to add it back`; or `… was unpaired here; link it again with harness link connect <its id>` (after `harness unpair`). It writes the reason's kind to stderr (`not linked · not_yet`, `frozen`, `suspended`, `removed` or `unpaired`); `--json` has `unlinked`, each computer's name and reason. `harness device claude status` and `codex status` say the same as `dial`. One a dial elsewhere refused for its limits (40 cards from this computer, a burst of 5, refilled 1 a second), and none took, prints `limited`. With the devices not running here while a linked computer has a dial, the command starts them and waits up to 5 s; past that it prints `no dial` and stderr says `harness device notify: devices did not start in 5 s`. A dial elsewhere shows the card as `<agent> · <computer>`, with Reply and ✕ but no Clarify; a tap says `On <computer>` and opens nothing; a Reply's words reach the agent here, as a Reply on this computer's dial does. A card closes on every dial as it closes here, also as its agent leaves, and shows again there with no ring when its agent comes back. A computer lost for a minute has its cards closed there with no ring; back, they show again with no ring. A notice whose line and whole text are those of an open card of the caller's is that card: it prints `shown <its id>`, and nothing is shown, rung or counted. An agent holds up to 10 waiting and plain cards together, and one proceeding card, which a newer one replaces. The computer holds 40 cards across its agents. A card past its agent's limit is refused: it prints `limited`, nothing is stored and no card is dropped, so the agent closes one first. When the 40 are full, a new card takes the place of the oldest card that waits for its agent (restored and not yet found, or of an agent that left: on no dial), with the log line `[device] notices · full · dropped a card waiting for its agent`; a card on the dial is never dropped, and with no card waiting for its agent the new card is refused as `limited`. A card shown sounds, unless its agent's last card that sounded is under 60 s old, the same text sounded for it in the last 10 minutes, or 20 cards sounded on this computer in the last hour: then it is shown with no sound, and stays quiet when it comes back. The dial shows one an agent, its newest card, whole under the agent's name, pinned, with one option, "In <app>", and with its place, `(1/m)`, when the agent holds more. A newer card rings and takes the dial; the one it covered comes back as a row with no sound when it goes. A card stays until its agent closes it with `--done <id>` or `--done all`, or it is 24 hours old, or, waiting for its agent, a new card takes its place at the full 40; when the agent exits or crashes its proceeding card closes, and its waiting and plain cards leave the dial and come back with no ring when the same session does (resumed, or reopened in Harness); a `/clear` in Claude Code is no exit: the old conversation's cards close, waiting ones too; unplugging the last dial closes none but the proceeding card of a session that only a list read while a dial is in holds (herdr's, cmux's, an app's own), which goes as if its agent left: a dial plugged in again shows them with no second ring; a turn start closes no waiting or plain card, nor do the person's words through the dial, which count as a typed prompt. A dial that says `needs` (the round dial's firmware since #4711, the Pro's since #4741) shows every card as a row of its own with its own ring and no place, 8 rows at most: those that ring first, then one for each agent, then the newest, with a count of every row; and Reply on one answers it alone: the words reach the session that rang, with the whole text quoted, and only that card closes. Clarify, beside Reply on a Claude Code card outside a Harness pane, has the agent ask that question again, in full, in its own app: the card closes and the app comes to the front. Clarify goes at once: pressed while the agent works, it is queued behind that turn. A notice sent in the turn Clarify starts at an agent at rest prints `not needed`, exits 0, writes nothing on stderr but a masked count and has no id: no card, no ring, nothing of the limits; and the plugin's Stop hook gives that turn no second look. The turn of a Clarify queued behind another rings as any. Such a dial whose firmware asks for the whole text (`needs.text`) shows it on the card's page, scrolled with a finger; a round dial on 0.1.7 shows the line there; the Harness Pro and `--list` show the line. The round dial shows no list, only a pill that counts the Needs you rows. The round dial's agent face shows no card: it keeps the agent's last recap (Diego, 2026-12-03). A proceeding card, one in a Harness pane and one from no session have no Reply. A new conversation in a Harness pane (`/clear`, `/new`, or a fork or resume under a new session) closes the cards of the one before. The proceeding card also goes when a newer one replaces it and at the agent's next prompt: an outside agent's at the person's own (typed, or spoken through the dial once the words reached it), never another session's message or a prompt Claude Code submits itself; a Harness agent's at its next turn start, which may be another session's message. While the agent holds a card, its turn ends make no sound; a failed turn still rings. A Harness Pro gets the card back as a row with no sound when its agent's turn starts or ends, as a Pro before 0.1.19 drops the question there. A tap on "In <app>" opens the agent in that app and the card stays, and the person answers there. A tap on a card from a session no list holds opens nothing and says `Open it in its app.`: the card stays on the Pro and the Max, whose ✕ ends it, and goes at the tap on the round dial, which has none. `--list` prints the caller's open cards, oldest first, one a line: `<id> <age> <kind> <line>` (`--json`: an array of `{id, ageS, kind, line}`). `--done` prints nothing. Both ring nothing and exit 0, an unknown id too, and outside an agent's session they do nothing. A notice still pending when the daemon restarts comes back in the dial's list without ringing again, for up to 24 hours. With the Notifications setting on Needs you, the dial's list (Harness Pro) holds only these notices, questions and failed turns, and each agent's stop on its usage quota, one row in its failed turn's place (`Usage limit reached · Resets 15:40`) until its next turn starts, with Reply where a card would have one, whose words reach the agent as they are; and an ordinary finished turn's recap stays on its agent's face. With it on All, an outside agent's ordinary finished turn the person is watching draws its tile alone, with no sound. Any question text prints `shown <id>`, `shown`, `no dial`, `limited` or `not needed` and exits 0; no question (flags alone other than `--list` or `--done`, which exit 0, or only `--help` or `-h`) prints the usage and exits 1, sending nothing. Where the devices run inside the core with no listener of their own (Harness OS), it prints `no dial`. Claude Code and Codex run it without a permission question on macOS, Linux and Windows, typed as `harness`, which is how agents type it. On Windows Codex may ask for it typed another way: `codex execpolicy check` matches the launcher's full path (`C:\Users\<u>\.harness\bin\harness.exe`) only with `--resolve-host-executables`, and an upper-case `HARNESS.EXE` never. A deny or an ask of yours for it in Claude Code's `settings.json`, by name or by path, wins even when you add it after Harness's allow: the next daemon start or launch takes Harness's rules for it out. |
| `harness device claude status [--json]` · `enable` · `disable` | From the first dial plugged in on this computer or on a linked computer of the account, the devices service sets Claude Code up by itself, once, and keeps it current as Harness updates: its `harness-device` plugin and the `dial` skill in each home it knows. These take that away or bring it back. Whether the dial is on for Claude Code: its plugin is on and `disable` has not removed it · clear the removal, install the plugin, or turn it on, and write the skill to `$CLAUDE_CONFIG_DIR/skills/dial/SKILL.md` (`~/.claude` by default) and back into each home the devices service set up · uninstall the plugin and remove the skill from the homes Harness wrote it into, but for a skills folder Codex holds it in; Harness leaves them removed until `enable`. With no `claude` found while the plugin is on, it says so and exits 1. The plugin comes from a folder Harness writes in its data folder, `claude-marketplace`, which Claude Code reads in place: no Git and no GitHub. A step that fails prints Claude Code's line and why in parentheses, such as `(network)`, and exits 1. A `claude` command is never ended, and one of Claude Code's runs at a time: `enable` and `disable` wait up to 15 s for one that runs, and `status` waits for none. With one not over they print once, whatever the homes, `Claude Code has been working (plugin install) for 3 minutes. Try again in a minute.`, or past 10 minutes `Claude Code has been working (plugin install) for 3 hours. If it does not end, restart this computer.`, and exit 1, asking no other home. One that could not be recorded is not started: `Harness could not write its data folder (ENOSPC), so it did not run Claude Code.`, exit 1; `status` prints that line too, then the rest, and exits 0. `status` asks Claude Code its version alone: `installed` is whether its settings have the plugin's entry and `enabled` whether that is on, each `null` when they cannot be read. It lists the commands that run in `running`, each `{command, pid, minutes}`, left out when there are none; beside one, or when what runs is not known, `supported` and `claudeVersion` are `null`. A folder Harness cannot write prints `Harness could not write Claude Code's plugin folder. (<code>)`, such as `(EACCES)`, and exits 1, after turning on a plugin already installed. A build that carries no plugin, one run from the sources, prints `This Harness build carries no Claude Code plugin.` and exits 1. `enable` and `disable` also turn the plugin on or off in each Orca account's Claude Code home; a home that fails says so in one line. `harness uninstall` takes out the plugin and the skill too. A `dial` skill the person wrote is never changed. The plugin also adds one line about the dial to each Claude Code session's context when it starts, resumes, clears or compacts, while Harness's own dial skill is in that home. When a turn ends on a question and the dial would ring, the plugin stops it once, so Claude Code decides whether to ring. When a turn ends while a dial is attached, here or on a linked computer of the account, and the agent holds open waiting or plain cards, but rang nothing and ran no `--done` since its turn began, whoever began it (the person, another session's message, a background command's end or a wake), the plugin reminds it of them, so it closes each whose need is gone: `` Dial: you have open cards: <id> <head>; <id> <head>. Close each whose need is gone (`harness device notify --done <id>`), and ring any new need. ``, its 10 oldest, each head its line cut to 80 characters. The person there or not, at most once an agent in 30 minutes, never on the second look or in a Clarify turn; the devices keep that in memory, so after a restart one comes again. A stop that gets both is told one line, the ask first. Claude Code reads it as context and goes on. |
| `harness device codex status [--json]` · `enable` · `disable` | From the first dial plugged in on this computer or on a linked computer of the account, the devices service sets Codex up by itself in each Codex home it knows, but one it only found under the system's temporary folders, once, and keeps it current as Harness updates: the dial skill, `ring-the-dial-when-you-need-the-person`, which tells Codex of the dial, and, with Codex 0.172.0 or later, its `harness-device` plugin, which shows Codex's waits outside a Harness pane on the dial. A change to the plugin reaches a Codex home only while no Codex session runs on this computer (Codex's own background server, with no session open and no turn running, does not hold it back), so a session never loses its hooks to an update. These take that away or bring it back. Whether the dial is on for Codex: a dial was plugged in here or on a linked computer of the account, or `enable` ran, and `disable` has not removed it · clear the removal, write the skill to `$CODEX_HOME/skills/ring-the-dial-when-you-need-the-person/SKILL.md` (`~/.codex` by default; the `dial` folder an older release wrote there goes) and back into each home the devices service set up, and set the plugin up in that home and each the devices service set it up in, but where the person turned it off in Codex · remove the skill from the homes Harness wrote it into, but for a skills folder Claude Code holds it in, and the plugin from the homes where Harness set it up; Harness leaves them removed until `enable`. The plugin comes from `claude-marketplace` in Harness's data folder, as Claude Code's does; a home whose `openharness` marketplace is the person's own is left alone. A home that fails prints `Could not set up the Codex plugin.` or `Could not remove the Codex plugin.`, with why in parentheses, and exits 1; an older Codex prints `Codex 0.172.0 or later is needed.` and exits 1. A `codex` command is never ended, and one of Codex's runs at a time: `enable` and `disable` wait up to 15 s for one that runs, and `status` waits for none. With one not over they print once, whatever the homes, `Codex has been working (plugin add) for 3 minutes. Try again in a minute.`, or past 10 minutes `Codex has been working (plugin add) for 3 hours. If it does not end, restart this computer.`, and exit 1, asking no other home. One that could not be recorded is not started: `Harness could not write its data folder (ENOSPC), so it did not run Codex.`, exit 1; `status` prints that line too, then the rest, and exits 0. `status` lists those that run in `running`, each `{command, pid, minutes}`, left out when there are none. A build that carries no plugin, one run from the sources, prints `This Harness build carries no Codex plugin.` and exits 1. With no `codex` found while the plugin is on, `disable` says so and exits 1. `harness uninstall` takes out the plugin and the skill too. A `dial` skill the person wrote is never changed. After a rollback to a release that wrote Codex's skill as `dial`, delete `skills/ring-the-dial-when-you-need-the-person` from each Codex home by hand: that release neither updates nor removes it. The plugin's hooks carry only the fields Harness's trust records cover (`type`, `command`, `timeout`), so Codex 0.172.0 and later trust them; a hook that fails lets Codex go on, Codex's default. The plugin also adds one line about the dial to each Codex session's context when it starts, resumes, clears or compacts, while Harness's own dial skill is in that home; one that holds it as `dial` alone (a skills folder Claude Code reads too) gets Claude Code's line, which names that skill. When a turn ends on a question and the dial would ring, the plugin stops it once, so Codex decides whether to ring. The plugin reminds Codex of its open cards as it does Claude Code, in the same line, as the stop's reason. |
| `harness device vscode enable` · `disable` · `harness device cursor enable` · `disable` | From the first dial plugged in on this computer, the devices service installs Harness's extension into VS Code and into Cursor by itself, once, through each editor's own CLI, and keeps it current as Harness updates. These take that away or bring it back, one editor at a time: `disable` uninstalls it, and Harness leaves it removed · `enable` clears that and installs it. Each prints one JSON line, `{"vscode":"on","version":"…"}` or `{"cursor":"off"}`. |
| `harness device orca enable` · `disable` | From the first dial plugged in on this computer, the devices service installs Harness Device's plugin into Orca by itself and keeps it current as Harness updates. Harness approves the plugin in Orca for you: its own worker process and read-only access to your workspaces; an update that asks for more access is not approved. These take that away or bring it back: `disable` uninstalls it, and Harness leaves it removed · `enable` clears that and installs it. Each prints one JSON line, `{"orca":"on"}` or `{"orca":"off"}`. |
| `harness eye look` · `harness eye listen <1-30>[s]` · `harness eye show "<text>"` | For an agent of any engine in its own Harness pane, on the computer Harness Eye is plugged into. `look` takes a photo of the device under test, and `listen` records its sound for that many seconds (`5` or `5s`). There is no Allow: an ask takes its turn in line, and while it looks or listens the Eye shows who asks and lights its red dot and LED. Only the Eye's wheel turns it on or off; nothing on the computer does. One ask is on the Eye at a time, and 4 wait in line. Status lines go to stderr (`2nd in line · Builder08 is looking` or `is listening`, then `looking…` or `listening…`). The last stdout line is the answer: the bare path of a JPEG or a WAV, whole even with spaces, with `deleted in 10 min` on stderr, as the file is deleted 10 minutes after it is written. `show` puts a line on the Eye and prints `shown`: printable ASCII, ✓ and ✗, any other character sent as `?`, cut at 60, one per agent every 2 s; `--` ends the flags, for a line that starts with a dash (`harness eye show -- "-5 V"`). Exit codes: 0 done; 2 usage (any other word or flag; nothing is sent); 4 the Eye could not (too dark, nothing in view, blurry, lens covered, `The Eye is off. Ask a person to turn it on.`, or no photo or sound came through); 5 no Eye or not an agent (`No Eye on this computer.`, `Update Harness.`, `Run it in a Harness agent.` outside its own Harness pane, the pane proof's own words when the pane can't be proven, as in a sandbox, as for `harness browser`, `The Eye is for this computer's own agents.`, or `The Eye can't name this engine.` in a plain terminal); 6 busy (`The Eye is busy: 4 in line.`, `You already asked.`, `No turn in 5 min. Ask again.`, `The Eye is busy. Ask again.`, `One line every 2 s.`). The command gives up after 420 s and exits 5. The files are in `eye` in Harness's data folder, which the devices process empties at its start: after a rollback to a release without the Eye, delete that folder by hand. |
| `harness autonomous-device discover\|status\|list\|pair\|revoke` | Pair Autonomous OS devices found on the LAN, directly, with no relay. |
| `harness autonomous-device addon state\|propose\|proposal` | Read what a paired device publishes, and propose what it might do ([device add-ons](autonomous-device-addons.md)). |

Interactive prompts read one line from stdin with `--stdin`; `--json` switches any of them to NDJSON.

The daemon answers on loopback at `http://127.0.0.1:18473` (`harness status` prints it as `local api`):
`/api/status` gives its health, this machine's fingerprint and its paired clients. It serves no web
page and never a transcript. Configuration is environment
variables (`BACKEND_WS_URL`, `WEB_URL`, `ADAPTER_DATA_DIR`, `ADAPTER_COMPUTER_ID`, `PORT`, and the
per-engine home directories); [`cli/README.md`](../cli/README.md) has the full table and the
`.env.example`.

## Where Harness keeps its files

On macOS and Windows everything is in `~/.harness` (`%USERPROFILE%\.harness`). On Linux Harness keeps its files in
two folders, the data root `$XDG_DATA_HOME/harness` (by default `~/.local/share/harness`) and the state root
`$XDG_STATE_HOME/harness` (by default `~/.local/state/harness`); a variable that is unset, empty or not an absolute
path is ignored. Which folders a Linux process uses:

1. The data root exists: the two roots.
2. Else `~/.harness` exists: `~/.harness` for both, not moved yet.
3. Else the two roots, a fresh install.

| Root | What it holds |
|---|---|
| data | `auth` (the SSO session), `computer-id`, `cli` (the CLI; `cli/data` is the daemon's data folder), `connections`, `agent-messages`, `bin`, `dsh` (installed harnesses), `claude-profiles`, `codex-profiles`, `desktop-app-v2` and Desktop's other `desktop-app*` folders, `viewer-app-v2`, `tui`, `devices`, `lessons`, `grid-fleet`, `community`, `memory`, and anything not listed here |
| state | `logs`, `runtime` (managed Node, tmux, PTY host), `hook-routes`, `s` (short socket folders), `run`, `shell-requests`, `pty`, `uninstalling`, `flasher`, `monitor` |

Every `~/.harness/<entry>` in these docs is in the root this table names. An override such as `ADAPTER_DATA_DIR`
still wins. On Windows, Harness's path settings and flags take folders on this computer only, and `~` is the account's
profile.

An existing `~/.harness` moves to the two roots the next time Harness starts (`harness start`, its `-f` and
`--if-down` forms, or systemd's start). The move waits while an update awaits its verdict, another start is moving,
an override names a folder inside `~/.harness`, tmux is older than 3.0 with a Harness pane open, or a PTY host runs;
a `~/.harness` that is itself a link never moves. `harness status` says why a move waits or failed, and what to do.
Agents already running keep working through links left in `~/.harness`, which go within minutes of the last one
ending. Afterwards a Harness older than this one starts as a new, signed-out computer.

Each process reads `XDG_DATA_HOME` and `XDG_STATE_HOME` itself, so set them for your whole session
(`~/.config/environment.d/` or `~/.profile`), not only in your shell's rc file, or the app and the terminal find
different folders. `harness service install` carries them into the systemd unit. Harness OS keeps the default
folders: its services start without your `XDG_DATA_HOME` and `XDG_STATE_HOME`.

After the move the Store sets each installed harness up again, two at a time.
A harness whose setup fails says `Needs setup` on its Store page, and `needs setup` in `harness dsh list`.
`harness dsh update <owner/name>` or the page's `Update` button sets it up again.

## A state file that cannot be read

- **Trust files** (keys, pairings, linked machines, the trust group, the device log, the sign-in) are left as they are.
  Harness trusts nobody new from one, and a command that would replace it fails with
  `✗ <name> cannot be read (<why>)`. `harness status` lists each one after its table:
  `! <full path> cannot be read (<why>) · move it aside to start over`. Move the file aside and Harness starts that
  store over; put a good copy back and it reads it again.
- **Every other state file** is moved to `<name>.unreadable`, where its bytes stay, and Harness starts it empty.

## The daemon's environment

On macOS and Linux, `harness start` (with or without `-f`) gives the daemon only these variables of the shell that ran
it. Anything else in that shell never reaches the daemon, its tmux server or a pane.

| Group | Variables |
|---|---|
| System | `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `TZ`, `LANG`, `LANGUAGE`, `LC_*`, `SSH_AUTH_SOCK`, `SSH_CONNECTION`, `__CF_USER_TEXT_ENCODING`, `TMUX_TMPDIR`, `ZDOTDIR`, `WSL_DISTRO_NAME`, `WSL_INTEROP` (WSL is known by them; the second is also how a pane runs Windows programs) |
| Linux desktop | `XDG_*`, `DBUS_SESSION_BUS_ADDRESS`, `DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY`, `SWAYSOCK`, `HYPRLAND_INSTANCE_SIGNATURE` |
| Network | `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `ALL_PROXY` and their lowercase forms, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR` |
| Harness | `HARNESS_*`, `HARNESSD_*`, `ADAPTER_*`, `DOTENV_CONFIG_PATH`, `NODE_ENV`, and every setting of the CLI's config (`BACKEND_WS_URL`, `WEB_URL`, `PORT` and the rest) |
| Harness OS | `npm_config_prefix`, `BROWSER` |
| Engine settings | `CLAUDE_CONFIG_DIR`, `PI_CODING_AGENT_DIR`, `PI_CODING_AGENT_SESSION_DIR`, `OPENCLAW_HOME`, `CODEX_PATH`, `CURSOR_CONFIG_DIR`, `CURSOR_DATA_DIR`, `OPENCODE_DB`, `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR`, `KILO_DB`, `GRID_HOME`, `GRID_CONTROL_PLANE_URL`, `LLAMA_SERVER`, `HC_SOCKET`, and each engine's home and path setting (`CODEX_HOME`, `CLAUDE_PATH` and the rest) |
| Provider credentials, for now | `ANTHROPIC_*`, `OPENAI_*`, `AWS_*`, `GOOGLE_*`, `GEMINI_*`, `AZURE_*`, `OPENROUTER_*`, `XAI_*`, `CLAUDE_CODE_USE_*`, `CLOUD_ML_REGION` |

Left out on purpose: `TERM` and `COLORTERM` (tmux sets a pane's own), `NODE_OPTIONS`, `TMUX`, `TMUX_PANE`,
`HC_SESSION`, `TYPESAFE_CREDENTIALS`, `GIT_SSH_COMMAND`, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM`,
`CLAUDE_CODE_OAUTH_TOKEN` (another tool, such as an account switcher, often puts it in the shell that ran the start),
and every variable that names an agent's own session (`CLAUDE_CODE_SESSION_ID`, `CODEX_THREAD_ID`, every `ORCA_*`),
under an allowed prefix too.

What you export in your shell's startup files still reaches your agents: every pane starts its engine through your
login shell.

Anything else the daemon or its agents need, `HC_SESSION`, `TYPESAFE_CREDENTIALS`, `GIT_SSH_COMMAND` and
`CLAUDE_CODE_OAUTH_TOKEN` among them, goes in the file `HARNESS_ENV_FILE` names (absolute, or relative to your home),
which every daemon process reads as it starts.

Provider keys will move to `HARNESS_ENV_FILE` next.

On Windows a start keeps its whole environment for now: a Windows pane has no login shell. It narrows once a start
reads your own variables from the registry.

The daemon's log says how many variables a start left out, never which:
`[env] started with N variables; M left out`.

After `harness service install`, launchd and systemd start the daemon with their own environment, as before.

However it starts, and on every platform, the daemon leaves out a `CLAUDE_CONFIG_DIR` or `CODEX_HOME` that leads into one
of Harness's own account folders, as in a pane of an agent on an added account: that folder is the account's, never System
default's. The log says so, with the engine alone. A folder you moved Claude Code or Codex to yourself stays.

## Automation

The app is one client of the daemon. Any process of the same OS user can be another: the loopback
WebSocket at `ws://127.0.0.1:18473/api/local-ws` takes a `machine_select` frame first
(`{ machineId, localProtocolVersion: 1 }`, no `Origin` header), then request frames with a `requestId`
and answers them with `<type>_result`. Since 0.4.21 every loopback request (REST and this WebSocket)
shows the daemon's local credential, `X-Harness-Local: <credential>` (or `Authorization: Bearer
<credential>`): the contents of the 0600 `hook-credential` file in `ADAPTER_DATA_DIR`
(`~/.harness/cli/data`, on Linux in the data root). Without it the daemon answers 401; `/api/status` then gives only its public fields. Selecting one of your other machines proxies the request
through this daemon's link to it.

What it answers: `agents_list`, `agent_create`, `agent_restart`, `agent_retarget`, `agent_delete`,
`agent_update`, `agent_recent`, `agent_handoff_prepare`, `agent_read_file` (media previews, in 128 KiB chunks),
`agent_instructions_read`, `agent_instructions_write`,
`fs_list_dir`, `engines_probe`, `codex_profiles_list`, `codex_profile_link`, `models_list`,
`usage_read`, `question_response`, `message`, `cancel`, and `terminal_open` for a
binary terminal channel with scroll, resync and paste. The same frames travel from the web client
over the relay.

`agent_handoff_prepare` (`{ agentId, changeId, targetEngine }`, owner-only, sealed over the relay)
runs before the app's Change agent closes the old engine. It writes
`.harness/handoff/<agent>-<change>.md` and `.transcript.md` into the agent's project: the person's
requests, the last answer, git state and the tool calls already run, secrets redacted, files 0600
in 0700 folders. In a git repository it first adds `**/.harness/handoff/` to `.git/info/exclude`,
or writes nothing. The reply is `{ agentId, file, gitRepo, cwd, degraded }` (`file` is null when
there was nothing to hand off or it could not be written) and never carries prompt text; the app
writes the new engine's prompt itself. Errors: `MISSING_AGENT_ID`, `BAD_CHANGE_ID`, `BAD_ENGINE`,
`UNKNOWN_AGENT`, `NO_PROJECT`, `BUSY`, `TIMEOUT` (5 s, nothing written), `OWNER_REQUIRED`,
`UNSUPPORTED`, `INTERNAL`.

Whose history goes in: the agent's own session first. A fork that has not answered on its own yet
(no session, or one that read fine and was empty) inherits the conversation it was forked from, cut
at the moment of the fork, and both files say so. A fork records its source's session when it is
made, and exactly that session is read; a fork recorded before that reads the source's current
session only when the source was bound to it by the fork. Up to 5 fork links are followed, each
parent must still exist and work in the same folder, and the walk stops on a cycle. Forks of
database-backed engines (OpenCode, Kilo, Hermes, Devin), and transcripts without timestamps, inherit
nothing. A live agent that is not a fork and is not bound to a session yet may have its session
found: for Claude only through the process record Claude keeps for its pid, for the other file
engines only a session born to that process; never one another agent holds, or one just deleted.

`degraded` lists what fell short: `transcript` (the session could not be read and the mirror's
newest requests and recaps were used instead, or no history was found), `git` (not a repository,
its state was unclear, or the exclude line could not be added), `file` (nothing was written: the
repository state was unclear, the exclude line or the files could not be written, or `.harness`
is not a plain folder).

`agent_restart` (`{ agentId }`) brings an agent back in its own pane, with its conversation. With `home` it comes back in
another home of its engine, so on the account signed in there. The caller copies the conversation's files there first.
A daemon that knows it has `restart-home` in the `features` of its `connected` frame; an older one ignores the field and
restarts in the same home.

| Field | What it is |
|---|---|
| `home` | A Claude Code or Codex home as this computer lists it, or `null` for the default one |
| `sessionId` | With `home`: the conversation that was copied |
| `transcriptBytes` | With `home`: its transcript's size as it was copied |
| `endBackground` | How many running background commands may end: with no more than those, what its engine started ends with it, as at a close; left out, none may |

Harness checks everything before it closes anything, holds what is typed or sent meanwhile for at most 88 seconds, and
never starts a new conversation. Refused, with nothing closed:

- `INVALID_HOME`: not a home this caller may name, the one it runs in, one on a computer that doesn't answer, or sent
  with `launchArgs` or to `agent_resume`.
  Claude Code's must be one this computer lists, and so must Codex's unless the owner's app asks.
- `HOME_UNSUPPORTED`: not a running Claude Code or Codex, or one whose own settings choose its home.
- `CONVERSATION_NOT_COPIED`: no transcript in that home, or one of another size.
- `AGENT_CHANGED`: the conversation went on, or the agent changed, since the copy.
- `SESSION_NOT_IDLE`, with `reason`: `working`, `needs_input`, `draft`, `background`, `used` or `unknown`.

When the new home doesn't start, Harness starts the old one. `RESTART_FAILED` then says in `reason` what came of it:
`old_home`, it runs where it ran, which is also the answer when it was never stopped, or `none`, neither started.
After `none`, an old launch that Harness had to hold back starts again by itself once it may. Without a `reason` the outcome isn't known, because what runs could not be saved or the old one was told to stop and was
not seen to: read the agent's home in `agents_list`. With a `creationId`, `agent_create_status` answers `created`, `failed` with `old_home`, or
`unconfirmed`, with `reason: 'none'` when neither started, and never starts anything again.
An agent whose daemon stopped in the middle of this restart only ever resumes its conversation from then on: a later plain
restart that can't resume it fails, and never starts a new one.

`agent_instructions_read` (`{ agentId, name }`) and `agent_instructions_write` (`{ agentId, name, text, version }`)
read and save an agent's instructions file, `agents/<name>.md` in the folder the agent works in, on the computer it runs
on, so the owner can edit it from any of their computers. The file goes through neither GitHub nor our servers: the
requests are sealed over the relay, never logged, and answered only to a process on this computer or to one of the
owner's own computers (`OWNER_REQUIRED` for a collaborator, never a guest). `name` is a file name every computer of the
account can keep: trimmed, 1 to 100 characters and at most 200 bytes with `.md`, no `/`, `\`, `< > : " | ? *` or control
character, not starting or ending with a dot, and not a Windows device name (`CON`, `PRN`, `AUX`, `NUL`, `COM0`-`COM9`,
`LPT0`-`LPT9`, in any case, with or without an extension); anything else is `BAD_NAME`. A read answers `{ text, version }`,
with `text: null` and `version: ''` when there is no file; `version` is the SHA-256 of the file's bytes in lowercase hex.
It also answers `shared`, only when there is any: `[{ name, path, loadedBy, text, truncated }]` for what instructs the
agent besides its own file, whether or not it has one, so a person sees what the agent really gets. Those are the files
its engines load: Claude Code reads `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md` in the agent's folder and in
every folder above it; Codex reads, in each folder from the project's root (the nearest folder with a `.git`, or the
agent's own folder where there is none, however far up) down to the agent's, the first of `AGENTS.override.md` and
`AGENTS.md` that is there as a file or a link, and nothing of that folder when it is empty. The `AGENTS.md` and
`CLAUDE.md` of the agent's folder come first and are always looked for. Up to five folders above the agent's are looked
in (the home folder too, when it is one of them), going up from the real path of its folder as the engines see it, and
never the root of the disk; above the project's root only what Claude Code loads there is read. `name` is the file's
name, `path` is where it is from the agent's folder (`CLAUDE.md`, `.claude/CLAUDE.md`, `../AGENTS.md`,
`../../CLAUDE.md`), and `loadedBy` the engines (`claude`, `codex`) that load it, which may be none: an `AGENTS.md` that
an `AGENTS.override.md` beside it takes Codex from, or an empty one (an empty override leaves that folder nothing). Each
is a plain file, or a link that, with every link on the way resolved, ends at a plain file inside the project (never a
place outside it, and no link above the project's root), so `CLAUDE.md` linked to `AGENTS.md` shows the one text under
both names. They are read only, and a save never touches them. Each is at most 64 KiB, with `truncated: true` when it
was cut (at a whole character), and one read carries about 256 KiB of them in all (the last one read may take it up to
320 KiB), with the agent's own file besides: the files after that are in `skipped`. One that is there and is not shown
never fails the read: it is in `skipped`, only when there is any, `[{ name, path, loadedBy, why }]`, with `why` one of
`link` (a link that leads out of the project or to nothing), `not_text` (not UTF-8), `unreadable` (this user may not
open it, or the disk fails on it), `not_a_file` (a folder, a named pipe, or a link to one) or `too_much` (the 256 KiB
are used); one that is not UTF-8, or that the disk fails on, is also logged by its `path` and a code. Both fields also
come beside an error of the agent's own file (`BAD_NAME`, `TOO_LARGE`, `NOT_UTF8`, `UNSAFE_PATH`, `READ_FAILED`), so
that error does not hide what instructs the agent; an error that comes before the folder is known (`OWNER_REQUIRED`,
`MISSING_AGENT_OR_NAME`, `AGENT_NOT_FOUND`) and a save's never carry them. A reader that predates the fields ignores
them. A write replaces the file only if `version` is the one the writer read (`''` for no
file), and answers `{ version }`. It makes `agents/` only once the save goes ahead, and saves of one file take turns in
the daemon, so of two that read the same version one is saved and the other is `CHANGED`. A file or text over 64 KiB is
refused, text with an unpaired surrogate is
`BAD_TEXT`, a file that is not UTF-8 is `NOT_UTF8` to a read and to a save over it (whatever `version` the save names), and
nothing is read or written through a link: `agents` or the file being one is `UNSAFE_PATH`. Errors: `MISSING_AGENT_OR_NAME`,
`BAD_NAME`, `AGENT_NOT_FOUND` (no such agent, or it has no folder), `OWNER_REQUIRED`, `TOO_LARGE`, `UNSAFE_PATH`,
`NOT_UTF8`, and `READ_FAILED` when the disk fails a read or `WRITE_FAILED` when it fails a save; and for a save `CHANGED` and
`BAD_TEXT`. An older daemon answers `UNSUPPORTED`. A daemon that knows both says
so in `terminal_capabilities`, as `features.agentInstructions: true` beside the other features (`mediaPreview`, ...), and an
app asks before it sends: a daemon does not seal a request type it has never heard of, so the text of a save would cross
the relay in the clear.

`question_response` carries the `requestId` of the `commander_question` it answers, and its
`question_response_result` comes back under that same id, to that client alone (sealed, over the relay):
`{ ok: true }` once the answer is typed, or `{ error: "STALE_QUESTION", detail }` when the dialog on
screen is no longer that question — nothing is typed then.

Engines report in over HTTP on the same port: `POST /api/hook/session-start`, `session-end`,
`turn-start`, `turn-stop`, `tool-start`, authenticated by a per-install token the daemon writes into
the hook it installs.

`harness new` makes a session from a shell, in the words the app's box uses, over this same socket:

```
harness new                                   claude, in the current directory
harness new codex --machine mini ~/code/auth  codex, on the machine called mini, in that folder
harness new codex my-game                     codex, in a new project ~/harnesses/my-game
harness new --plan --prompt "fix the flaky login test"
```

Words may come in any order: a path looks like a path, the first other word is the agent and a
second names a new project. `--machine <name>` picks the machine (id, name, or an unambiguous start
of a word in it); `@mini`, the old way, is refused with what to type instead. `--mode
auto|ask|plan|full`, `--name`, `--new [name]` and `--json` are the rest. There is still no
`harness split`: panes are arranged in the app.

`--tab "<name>"` opens it in that tab of yours, by the tab's name or the start of its id (8 characters or more); a tab
you never named is found by its id only. It is refused, with nothing started, when no tab or several have that name,
the tab is full (a tab holds 128 harnesses), or the tab is shared with another account and the agent asking is not in
it. With no `--tab`, a harness an agent starts opens in the agent's tab, on this computer or another (`--machine`): the
first tab showing the agent that has room. It is refused when every such tab is full.

A new Claude Code or Codex harness starts on the [account](#accounts) in use on its machine, as the Desktop's do, also from
an agent's shell that is on another, and `harness ensure`'s new one too. The machine is asked for it, and asked again while
its accounts service is starting, 10 s at most in all. With no answer by then the harness starts on System default, and
stderr says so: `Couldn't read the accounts on Mac Studio, so reviewer starts on System default.` `--json` of both commands
then has `"accountUnread": true`. A Harness from before accounts starts it there without a word. When the folder of the
account in use is gone, nothing is started: `Work's folder is gone. Choose another account.` The folder is in nothing either
command prints.

`--account <label>` starts it on that account instead, by the label `harness accounts` gives on the machine it starts on
(`System default`, the name you gave it, or `Account 2`); `harness_start` takes it as `account`. The machine reads the account
as it is now, 30 s at most, and is asked again while its accounts service is starting. No other account takes its place:
refused, nothing is started, and `--json` has the `code`.

| `code` | When | Exit |
|---|---|---|
| `UNKNOWN_ACCOUNT` | No account has that label, or it has an `@`: an email is never sent, nor said again | 1 |
| `SAME_LABEL` | Two accounts have it | 5 |
| `SIGNED_OUT` | Signed out, on an API key, its folder is gone, or it is being removed | 5 |
| `NO_ROOM` | At its limit | 5 |
| `PAUSED` | An agent asked for an account the person paused | 5 |
| `NO_ACCOUNTS` | The agent is not Claude Code or Codex | 5 |
| `NOT_YOURS` | The machine is another account's, shared with you | 5 |
| `UNSUPPORTED` | The machine's Harness is too old | 1 |
| `BUSY`, `SERVICE_UNAVAILABLE`, `SERVICE_FAILED`, `INTERNAL` | The account could not be read: try again | 1 |

`harness ps`, `show`, `wait`, `watch` and `close` take `--machine <name>` too, to read, wait for or close a
harness on another of your machines: `harness new claude --machine office --name check -- …`, then
`harness wait --machine office check` and `harness show --machine office check`.

`harness accounts` (`harness_accounts`) says the Claude Code and Codex [accounts](#accounts) on each of the person's
machines, by their labels alone, never an email: how much of the 5-hour and the weekly limit is used, when each resets,
and which harnesses run on each. Each machine has 10 s, and 32 others are asked at most. To an agent it ends with the step
for a harness that stands at a limit. `--next <claude|codex>` gives the one account to go to now, picked as at a usage
limit (below), for you, for the harness `--for` names, or for a new one. It moves nothing and keeps no place; with none
that has room it says the first reset and exits 1. An account the person paused says `paused` first on its line, and
`--next` never gives one: where only paused ones are left, it says so, with the first reset if there is one, and exits 1.
An account whose sign-in is unknown says the machine's own reason when it has one (`unknownLine`): on a Mac, a Codex
check that Harness ended says it may be waiting for keychain access.
`harness accounts --help` ends with the guide for agents: heavy work, a limit, every account spent, a paused account,
several agents. The skill has the same.

```
{"you", "machines": [{"machine", "current", "state": "ok" | "unreachable" | "unsupported" | "refused" | "failed" | "not_asked",
  "detail"?, "engines"?: [{"engine", "accounts": [{"label", "state", "fiveHour", "week", "readAt", "limited", "limitedModels",
  "agents", "moreAgents", "newAgents", "yours", "paused"?: true, "unknownLine"?}]}]}], "otherMachines"?, "next"}
{"machine", "engine", "after", "next", "firstReset", "code"?: "NONE_HAS_ROOM", "paused"?: true}     with --next
```

`harness switch [<name>] --account <label> [--now]` (`harness_switch`) moves a Claude Code or Codex agent to another account on its machine,
in the same pane and conversation, as the person's own [switch](#accounts) does. With no name it moves the agent that asks,
when its turn ends, and then tells it to go on. Nothing asks the person first: Claude Code and Codex run both commands and
both tools without a question. Anthropic or OpenAI may see moving at a limit as avoiding it, and lock an account. A Codex
agent goes on in the same conversation, which is one file under every account; when Codex refuses it there, it goes back to
the account it was on: `lab_refused` for another account's conversation, `went_back` for one open in another app.

An agent that works is moved when its turn ends, within 30 minutes, and an answer comes within 25 s: `harness wait` says how
it ended. One that waits on a choice in its terminal is moved once the person answers it, and the line says so.
It ends no background commands and touches no unsent text: either refuses it. An agent may move one agent once in 10 minutes,
unless that one is at its limit. The person always may, and their switch goes first.

`--now` (`now: true`) switches another agent at once. Typed by a person in a terminal it does what the Now on its row does
(#6398): it stops everything the agent runs, whatever that is, and unsent text in its terminal is lost. The agent is told to go
on, and gets the messages that waited in its queue. One at work is restarted where it is first, then moved. The answer names only what was left behind: `1 command didn't stop.`,
`A waiting message was lost.`, `A waiting command was not run.`

From an agent or a script `--now` stops the turn alone, as Esc does: `reviewer: stopped its turn, now on Work · same
conversation`. While background commands run, or where they can't be counted, it is refused with `COMMANDS` and nothing stops:
only the person can press `Now`. The stopped turn and its partial answer stay in the conversation, and it is told to go on, as
at a limit. A switch of it already waiting for its turn stops that turn, and a Now pressed meanwhile is the same one. One whose
pane didn't take the Esc goes on waiting.

`--now` is never for the agent that asks: its own switch happens when its turn ends.

`--json` answers `{"agent", "result", "from", "account", "asks"?: true, "stoppedTurn"?, "commands"?, "survivors"?, "code"?, "detail"?, "next"?}`,
`asks` for one that waits on a choice in its terminal, the three after it once `--now` stopped a turn, `"messageLost"` and
`"commandNotRun"` beside `"survivors"` where a person's `--now` left that behind, with `result` one of `switched`,
`already_there`, `waiting`, `switching`, `went_back` and `refused`. The last two have the `code`:

| `code` | When | Exit |
|---|---|---|
| `UNKNOWN_ACCOUNT` | No account has that label, or it has an `@` | 1 |
| `SAME_LABEL`, `SIGNED_OUT`, `NO_ROOM`, `PAUSED` | As for `harness new --account` | 5 |
| `NO_ACCOUNTS` | Another engine, an API key, a local or API model | 5 |
| `DRAFT`, `COMMANDS` | It has unsent text, or background commands that would stop | 5 |
| `TOO_SOON` | An agent moved it less than 10 minutes ago | 5 |
| `ALREADY` | The person's own switch is under way | 5 |
| `TWO_PANES` | Its conversation is open in another pane, or another app holds it (a Codex app-server, say) | 5 |
| `NOT_YOURS`, `NOT_RUNNING` | It is a guest's or another account's, or it was closed | 5 |
| `NOT_IN_PANE` | No name, and not in a Harness pane | 2 |
| `NOW_ON_SELF` | `--now` for the agent that asks | 2 |
| `WENT_BACK`, `LAB_REFUSED` | The account did not start, so it is where it was; or the engine's maker refused the conversation there | 1 |
| `BUSY`, `ASKS`, `WAITED`, `DISK`, `OTHER_COPY`, `HISTORY_APART`, `NOT_READY`, `HOME_UNKNOWN`, `CANCELLED`, `UNSURE`, `STOPPED` | It did not go through: the line says why. `BUSY`: it is at work. `ASKS`: it waits on a choice in its terminal, which the person answers. `NOT_READY`: something couldn't be read just now, so try again. `HOME_UNKNOWN`: no account lists its folder, so the person restarts it | 1 |
| `UNSUPPORTED` | The machine's Harness is too old | 1 |

What the other commands say of accounts, by label, where the machine's service answers in 2 s:

- **`harness ps`** has a column `ACCOUNT` once a harness runs on an account other than System default. **`harness show`** has
  the lines `account:` and `limit:`, on System default only at a limit with another account to go to.
- **`--json` of `ps`, `show` and `wait`** has `account` (`null`: on none; left out: not known), `limit`
  (`{"window": "5h" | "week" | "model" | "other", "model"?, "resetsAt", "next"}`, `next` the account with room) and
  `switching` (`{"to", "by": "tap" | "agent" | "auto", "waits"?: "turn" | "queue"}`, `waits` until the agent is touched: for
  its turn to end, or in the queue behind other switches), each only where there is one.
- **`harness wait`** ends with exit 3 for a harness that stopped at a limit, with the next step: `harness switch`, or for
  Codex `harness new codex --account <label>`, or the first reset to tell the person, or, where its machine did not say
  which account is next, `harness accounts --next <engine>`. One that is being switched is waited
  for until it is done on the other account; while the switch only waits, a question, a stop or a close ends the wait as
  ever, and so does an agent whose switch waits for its turn to end though it has been idle for 2 minutes. `--json` has `accountEvents`, what happened meanwhile, and `lastSwitch`. When its machine
  gives no answer in 10 s for the account of one that ended idle or with a question, or could not read its conversation in
  that time, whether it stopped at a limit is not known: it ends on what it was told last, the wait says so on stderr,
  `--json` has `accountUnknown: true`, and one that ended idle ends with exit 1, not 0.
- **`harness watch`** has three events more: `limit` (then `needs_person`, unless it is being switched), `switched` (`from`,
  `to`, `by`) and `not_switched` (the same, and `why`).

`harness close <name>`, run by the person, is refused while the harness is working or waiting for the person, unless
`--now`, before anything is asked. It first asks the computer the harness runs on how many live harnesses it started,
there and on each other computer of the account (`agent_messages { action: 'children' }`, 15 s at most). None, or none
left once the other computers are counted: it closes as before, and so it does when that computer's CLI is too old for
the ask. Some: on a terminal it says `Counting on Mac Studio…` while it waits for the other computers' counts, then how
many and where (`It started 3 harnesses: 2 here, 1 on Mac Studio.`, each computer that did not answer on a line of its
own) and asks `Close all, only <name>, or cancel? [a/o/c]`; anything but `a` or `o` prints `Nothing was closed.` and
exits 0. When the ask fails or does not answer, it asks the same with `Could not check what it started.` in place of the
counts. Close all (`a`, or `--with-children`) closes them with it, as before, after dropping any earlier keep. Only (`o`,
or `--only`) first keeps them, there and on each other computer, as the person's: when the keep fails on its own computer
it prints `Could not keep its harnesses. Nothing was closed.` and exits 1; after the close, a line on stderr names each
other computer that did not keep them (`Mac Studio did not keep them: they close with <name>.`). With no terminal, or
with `--json`, and neither flag, it closes nothing and exits 5: `CHILDREN_LIVE`, with the counts, or `CHILDREN_UNCHECKED`
when they could not be checked. Both flags together are a usage error. An agent's close asks nothing: a harness an agent
started starts none. A program's close (`--program-token-file`) asks nothing either: what its harness started closes
with it, as before, and either flag with its token is a usage error. `harness delete <name>` stops a running harness
too, so the person's delete of one asks the same first and takes the same flags (cancel prints `Nothing was
deleted.`); deleting a closed harness asks nothing.

`harness ps --machines` lists every machine of your account's own at once (never one shared with it), each under its
name: every machine is asked together, each for 5 s, and one that does not answer is listed as `unreachable` with why,
never left out. At most 32 other machines are asked; the rest are listed as `not_asked`. `--json` answers
`{"machines": [{"machineId", "machine", "current", "state": "ok" | "unreachable" | "not_asked", "detail"?,
"harnesses"?}]}`, each harness a row as `ps` gives it.

`harness show <name> --work` says a harness's work as facts instead of its last turn: its branch, its pull request
(number, state, title, address), the files and lines it changed and its checks. They are read on the machine that owns
the harness with the requests its pull request label already asks (`git_pull_request`, then `git_pull_requests_status`),
never by running git or gh here on another machine's folder. No pull request yet is `"pullRequest": "none"`; one its
machine could not read is `"unavailable"`; a pull request whose files and checks could not be read (gh signed out
there) is shown without them.

A cloud agent starts the same way: `harness new devin-cloud --machine office --repo acme/api -- <task>`.
`--repo` takes `owner/name` or a GitHub address; Cursor Cloud needs one, Devin Cloud works without.
`--acu-limit <n>` caps Devin Cloud's spend (5 when left out). `show` and `wait` read it from the cloud: its
state, what it said after the last thing it was told, and its links (`links` in JSON). `harness reply <name> --
<words>` says the person's answer, or what to do next, to a cloud harness; an agent does not.

`harness reply` also gives more work to a harness in a pane, for a program acting for the person (a lamp that checked
the answer and found it wrong), when the person has turned on `programs-reply` (`harness settings`, off by default).
Only an idle harness takes it: one that is working is refused until it finishes (exit 1), and one that may be waiting
on a question or a permission is the person's to answer. The machine it runs on checks both again and types the words
in once its composer is free, never over a draft, with `tell`'s limits. Then `harness wait` and `harness show`, as
after a start: `wait` does not return on the answer to the work before. An agent uses `harness tell` instead, for a
harness it started.
A program that owns the harness (`--program-token-file`) needs no switch: a harness that works or waits for the
person is refused at once (exit 5, `NOT_IDLE`), and one that has taken no words since it started (still on its first
task) is waited for until its screen is free or `--timeout` passes, then exit 5 (`ENGINE_NOT_READY`), nothing typed.

`harness route [--machine <name>] [--send] [--json] -- <words>` is the person's ⌘B for such a program (a lamp that
heard a request): which of a machine's harnesses in a pane the words belong to, or new work. It reads that machine's
harnesses as `ps` does (name, the person's last asks, what each is about) and asks this machine's router
(`services/router.ts`, Jev; the [design](design/2026-10-09-auto-router.md)), so no device need be paired and
nothing is asked of the backend beyond Jev's own route. `--json` answers `{"decided":"session", "id", "name",
"machine", "confidence", "reason"}` (Jev's odds and its trace: names and odds, never the words) or
`{"decided":"new", "reason"}`; new work is the caller's to start with `harness new`. When the router cannot be asked
it answers `ROUTER_UNAVAILABLE` (exit 1): nothing was decided, and the caller acts on nothing.

- **`--send`** types the words into the harness picked exactly as `harness reply` does: idle only, through its
  machine's mailbox. The answer adds `"sent": {"state": "queued"}`, or `{"error": "NOT_IDLE" | "NOT_RUNNING"}` with
  nothing sent. Exit 0 once decided, sent or not: read `sent`.
- **`NOT_IDLE`** means it is still on the last words, or waits for the person. Wait for it (`harness wait`, the
  answer's `next`) and send them with `harness reply`, or say so. Never start new work for them: a follow-up ("how is
  it going?") would become a second harness.
- **A follow-up that names nothing** ("and the other one?") goes where this computer's last words for that machine
  went within ten minutes: the `Told` line `reply` and `route --send` write in this computer's own ledger
  (`Ledger.lastToldBy`). Each computer keeps its own, so one lamp's follow-up never steers another's.
- **The caller policy is `reply`'s:** the person's `programs-reply` switch for the whole command, deciding included
  (exit 5 while it is off), and never an agent in a pane (`NOT_YOURS`).
- **Cost and time:** one decision is about $0.00017 and 0.4 to 0.7 s on Harness's key (bounded at 8 s), capped per
  account at 30 a minute and 1,000 a day.

`harness resume [--machine <name>] <name> [--json]` opens a closed harness again for such a program, so the words it
then sends with `harness reply` reach the session the person named instead of a new one (`reply` refuses a closed one
with `NOT_RUNNING`, and says so). It sends the machine's `agent_resume`, as Resume Harness does: the same harness id,
name and folder, and its conversation where its agent can resume one (Claude Code, Codex). `--json` answers
`{"ok": true, "name", "id", "state", "resumed", "effect", "next"}`; `"resumed": false` means it is open again in a new
conversation. One still running is left as it is and answered the same way. A name is found as `show` finds it (`ps
--all` lists those closed in the last week); an id finds any closed one the machine still keeps.

- **Only a resume:** launch flags and a permission mode stay the person's to change in the app.
- **A receipt:** the request carries a `creationId`. An answer that does not come within two minutes is asked after
  with `agent_create_status`, never with a second launch. `RESUME_UNCONFIRMED` (exit 1) means the machine has not
  confirmed the conversation yet: check its terminal, then run it again, which checks the same harness.
- **The caller policy is `reply`'s:** the person's `programs-reply` switch (exit 5 while it is off), and never an agent
  (`NOT_YOURS`). Any other refusal is the machine's code in `error` (exit 1), such as `AGENT_NOT_FOUND`,
  `AGENT_BUSY` or `DELETE_IN_PROGRESS`.

`harness watch <name>` follows one harness for a program that acts on it: a line each time it changes, one JSON
object a line with `--json`, until it stops or is gone (exit 4) or `--timeout` passes (exit 124; `0`, the default,
follows it as long as it lives). It decides as `wait` does: the maker's state for a cloud harness; the daemon's
activity, then the screen, then two idle looks on one turn for one here. The first line is how it stands now.

| event | when | with |
|---|---|---|
| `started` | installing or starting | |
| `working` | it works (a draft in its box counts) | `ask`: the last thing it was told |
| `needs_person` | a question or a permission; for a cloud harness, its maker's own state | `question`: its last words, to `--chars` (4000) |
| `held` | Harness cannot follow it until the person acts | `namedState`: what to do; a new line when it changes |
| `background` | idle after a turn, with background commands it started still running | `backgroundCommands`: how many; a new line each time the number changes |
| `done` | idle after a turn, once none runs | `summary`: its last answer, to `--chars`; `truncated`; `tools`; `backgroundCommands` |
| `idle` | idle with nothing asked of it, past its start | `backgroundCommands` |
| `failed` | the cloud says it failed | `summary`, `links` |
| `stopped` | stopped or gone | `summary`: its last answer, when it has one |

Every line has `at`, `name`, `id`, `agent` and `state` (as `show` says it), and `cloud` and `links` for a cloud
harness. The same state with new words (a second question, a new answer) is a new line carrying the whole words again;
the same words are never said twice. **A cloud harness's state is its maker's, not a guess:** Devin Cloud says
`waiting_for_user` both when it asks and when it has only finished (#1449), so `needs_person` comes either way: read
`question` and `cloud.providerStatus` to tell. A Devin put to sleep once it finished is `stopped`
(`providerStatus` `suspended`/`inactivity`), with its answer as `summary`. The words are the harness's own, as they
are, Devin's `ATTACHMENT:` lines included; `ask` leaves out the line `harness new` puts before a task. As `wait` does,
it follows a harness here by what Harness pushes when it changes (`agents_watch`: its activity, its turn's end, a
question opening or closing, the harness going), and looks again only then, to confirm an idle look, and once a minute
as a backstop. It looks every 3 s at a cloud harness, a harness on another machine (one `agents_list` over the machine
link each time) and on a daemon too old to push. It reads with the requests `wait` makes, over the same socket: one
`agents_list` a look, the screen for a harness here that the daemon does not already say is working, and the last
transcript page only when the harness changed. Nothing reports failing tests
during a turn yet, so there is no event for them.

`harness watch --mine` is one stream of those lines for every harness the caller started that is running, on every
machine, as an agent follows what it started inside a turn: each line also names its `machine` (`kid @office` in text).
This machine's are followed by push and another machine's are looked at every 3 s, as for one harness; a machine that
cannot be reached, or whose line drops, is said once on stderr and the rest are followed. It ends once every one has
stopped (exit 4). Only an agent has harnesses of its own: anyone else is refused (exit 5).

**Background commands.** A harness reads idle as soon as its turn ends, even when the turn left a command running in
the background (a build, a test suite, a dev server). Its engine tells it when such a command ends, and it usually
starts a turn to read it, so it is not done yet. When a harness here reads idle, `inspect` also answers how many it
still runs, read only then: `backgroundCommands`, a number, or `null` when Harness cannot know (never `0` then). `null`
blocks nothing and is read as before. `show` says `N background commands running` above its `Next:` and, by that number,
offers `wait` instead of `close`; its JSON carries `backgroundCommands` whenever it reads idle. `wait` does not return on
such a harness until none runs; a timeout meanwhile says the count (`<name>: timeout · 2 background commands running;
…`, and `backgroundCommands` in JSON). `watch` says `background` instead of `done`, and `done` once none runs; `done` and
`idle` carry the count (`0` or `null`). `close` without `--now` looks first and refuses such a harness (`<name>: 2
background commands running; --now closes anyway`, exit 1) without closing it; `--now` closes it, and the commands with
it. What is counted: Hermes's own list of the background processes it runs, on every platform; Claude Code's Bash tool
commands, on macOS and Linux. Every other engine, a cloud harness and Claude Code on Windows are not known (`null`);
Codex, Antigravity and Claude Code on Windows have the count under **Background** below. Never counted: MCP servers,
language servers and an engine's other helpers, and a command that left its engine (`nohup … &` whose shell exits,
`setsid`, a double fork).

**Background.** `ps` and `show` say `background` for a Claude Code, Codex or Antigravity agent whose turn is over while
commands it started still run, and `show` says how many. In `--json` the `state` stays `idle` (Antigravity's: `working`)
with `background` beside it: `{"count": 2}`, and `"waits": true` beside `working`. The field is there only then, so
`working` with a count means that the turn is over and only commands run. Antigravity's Background can come and go up to
a minute late. `wait`, `watch` and `close` don't read it: `wait` still returns for an idle Codex with commands running,
so `show` offers neither `wait` nor `close` for one.

`harness whoami` says, for an agent, where it is and what it may do before it acts (`--json` gives the same as
`context`); the top of an agent's `harness ps` begins with it, and `harness mcp` puts it in its instructions:

```
You: <agent> "<name>" (<id>), inside Harness, on <machine>.
Can start harnesses: <yes, or no and why>. <who can change it, and the command>
Yours: <open> open · <starts> of <max starts> starts in the last <minutes> minutes · other machines: <machine> (<state>), …
```

When its tab is full, the second line is `Can start harnesses: only in another tab.`, with why and how.

Run by the person, it prints the first line only: `You: the person, on <machine>.`

A tool of `harness mcp` refuses an argument it doesn't have or of another type, says which, and does nothing.

Every agent verb ends with what to run next, in one shape (`--json` gives the same as `next`, and `new` and `close`
add `effect`, what changed):

```
<name> on <machine>: starting. <agent>, in <folder>.
The person sees it in Tim, beside you.
Next: harness wait <name>  (until it has answered; then read it: harness show <name>)
```

`show` names `close` for an idle harness of the agent's own that runs no background commands, `wait` for a working one or
one whose `backgroundCommands` still run, and the person for one that needs the person; `close` says how many of the
agent's own are still open; an agent's `ps` ends with its idle one to read (first one not in Background, the only one it
says to close), its busy ones to wait for, or a start, and shows its own first and at most 15 rows (`--all` shows every
one).
A harness waiting on a question or a permission is shown as `needs the person` (JSON keeps `needs-input` and adds
`needsPerson: true`). One waiting on a dialog its engine draws for the person (Claude Code's account, a folder's trust,
a sign-in, Codex's update prompt or its model prompt, which also covers its required model switch and its rate-limit
nudge; Claude Code's bypass-mode warning, API key, organization settings, a held message from another session, an MCP
server's input, a costly resume, usage credits, auto mode's can't-check prompt or fullscreen offer; Codex's background
server's screens, its Windows sandbox setup, its user verification, its safety stop, or its refusal of a conversation
another app writes or another account made) is shown as
`needs you · <line>`, in Harness's own line (`Choose a Claude account`, `Trust this folder?`, `Sign in`, `Update
Codex?`, `Switch model?`, `Allow bypass mode?`, `Use this API key?`, `Approve org settings?`, `Deliver a held
message?`, `Answer an MCP server`, `Resume this conversation?`, `Use usage credits?`, `Stay in auto mode?`, `Try
fullscreen?`, `Fix Codex's server?`, `Set up the sandbox?`, `Verify it's you?`, `Review the safety stop?`, `Open in another app`,
`Another account's conversation`), never the
dialog's words; JSON adds `needsYou: <line>`. Codex's update prompt in a Codex Harness started, restored, restarted or
moved is answered by Harness: Skip, for that launch only, never `Skip until next version`; one the person started
themselves, in a terminal of their own or a Harness terminal, waits for them. `ps` reads the screens of at most 16 live harnesses, an agent's own
first, and lists each in `show`'s state; the rest keep their list's state.
An agent Harness cannot follow until the person acts is shown as `held`, with what to do
(`namedState`; JSON adds `needsPerson: true`): `wait` ends on it with exit 3. A harness is `starting` until it has
taken its first task. One whose launch failed is `failed`, with why (`failure`): `wait` ends on it with exit 1; one
its machine refused ends it with exit 4. One whose last turn ended in an error is `failed` in `ps` and `show` until its
next turn (JSON keeps its `state` and adds `lastTurn: "failed"`): `wait` ends on it as on an idle one. `harness send`
says so of a receiver after what became of the message, with why where Harness has words for it: `m1 → api: delivered
(as a prompt) · its last turn failed: signed out, run /login` (JSON: `lastTurn` and `lastTurnReason` beside its `state`).
A named state Harness recovers from by itself does not end `wait`: `show` prints it, and so does `wait` when its time is
up. A refusal (`SPAWN_LIMIT`, `TURNED_OFF`, `NOT_YOURS`) exits 5, with `code`, `reason` and `next` in its JSON. `harness
help agents` prints the commands, states, exit codes and rules on one screen, and `harness --help` starts with it when an
agent runs it.

## Codex's update screen

A Codex agent that starts or resumes with no task can stop at Codex's own "Update available" screen, which waits for a
key. Harness answers it with **Skip** (Esc: this launch only), so the agent goes on, on the version it has. Then, on macOS
and Linux, where that Codex is an npm global install (`<prefix>/lib/node_modules/@openai/codex`), Harness updates it behind
the agent: the `npm` beside it, run by the `node` beside it (for one with neither beside it, such as the Codex Harness
itself puts in `~/.local`, both of Harness's own Node), installs `@openai/codex@latest` into a folder of Harness's own
beside the package (`lib/node_modules/.harness-codex-update`), with no shell, its input closed, 5 minutes at most, one at a
time. After a failed try, Harness tries again a day later at the earliest. Only a newer Codex that answers there takes the old one's place, by two renames;
the old one waits in `lib/node_modules/@openai/.harness-codex-before-update` until the new one answers, else goes back.
New launches wait the moment of the swap out, as for a download. The next launch is on the new version, and npm knows
it as its own. Each step is a `[codex-update]` line in the daemon's log, and the next start clears what a stop left of
those two folders.

Nothing is updated:
- on Windows, nor for a Codex installed with Homebrew or any other way: those get Skip alone;
- where Codex showed no screen: after **Skip until next version**, or with its update check turned off
  (`check_for_update_on_startup = false` in Codex's `config.toml`). That setting is how to keep Harness from updating Codex;
- where that npm can't write its folders.

Each Codex left out says why once a start, with no path: `[codex-update] update · left out · not installed with npm`,
`· no node and npm to run` or `· its version not read`.

## Accounts

A person can have several Claude Code and Codex accounts on one computer, 32 of each besides **System default**, the
engine's normal login. Each has a folder of its own, which the engine is given as `CLAUDE_CONFIG_DIR` or `CODEX_HOME`:
one Harness made, or one the person linked. The daemon answers `accounts_list`, `accounts_add`, `accounts_update` and
`accounts_remove`, to the computer's owner alone; the Desktop shows them in Settings ▸ Accounts. Removing an account
signs a folder Harness made out with the engine's own logout, then deletes it. Each link in it goes, never what it leads
to, and what holds conversations stays there: Claude Code's history kept apart, Codex's `sessions`,
`archived_sessions` and `harness-kept`, and the conversations of agents that could not move to System default. A folder the
person linked is never signed out nor deleted: only the links Harness put in it to System default's go. Either leaves its engine's list.
Each row of `accounts_list` says which it is (`made`), so the Desktop's Remove says what goes. Every text the folder is
listed by leaves the list, and the number of a folder Harness made is never given to another: the next account made has
a new folder and a new id, and a request naming the removed one's id answers `NOT_FOUND`.
`claude_profiles_list`, `claude_profile_link`, `codex_profiles_list` and `codex_profile_link` answer the computer's
person alone, at it or at another of theirs, as `accounts_list` does: another account the computer is shared with gets
`OWNER_REQUIRED`. A list takes the first 256 of `observedPaths`.
`claude_profile_unlink` and `codex_profile_unlink` (`{ path }`) take a folder linked by hand off its list, for the
computer's person alone, as `accounts_remove` is; an account's own path is refused (`ACCOUNT_FOLDER`), as it leaves only
by Remove. A removed folder linked again with `claude_profile_link` or `codex_profile_link` is a new account, and what is in
it is never deleted for that Remove; a folder that is being deleted, or one inside it, answers `NOT_FOUND`.
One that stops part way stays listed (`FOLDER_NOT_REMOVED`), and can be removed again; while some of its agents are still
to move, the next start finishes it. The Desktop and the phone say `Couldn't delete Work's folder. Close any program using it, then try again.`
While the login shell doesn't say its
environment, no sign-in starts in a folder the person linked (`SHELL_NOT_READ`): that one may be System default's own, and
a login there would take the place of the person's. A folder whose disk doesn't answer within 2 s is as it was last known,
never gone: its account reads as unknown, the account in use stays so, and a request for it answers `NOT_ANSWERING`. The
same holds for all of an engine's added accounts while its list of linked folders can't be read.

`harness settings switch-accounts on|off` (`harness_settings`) turns the automatic switch on or off: agents at a usage
limit move to the account whose limit resets soonest. It is the same account setting as Settings ▸ Accounts, written
through the accounts service. As for the other settings, an agent turns it on only after asking the person, and the
question says the labs may treat it as avoiding their limits and lock the account; with `--person-said-yes` the service
logs that an agent did. Turning it off needs no one's yes (#5953).

| In Harness's data folder | What it holds |
|---|---|
| `claude-profiles/<n>`, `codex-profiles/<n>` | The folders Harness made. The engine keeps the account's settings and conversations there |
| `cli/data/accounts.json` | The folders, the one picked, each account's name, number, place and whether it is paused, what linked computers last said, and of each engine the highest number a folder Harness made has had. An account is a hashed key: no email, organization or login |
| `cli/data/accounts-state.json` | Which accounts are at a limit, and until when |
| `cli/data/accounts-setup/<id>.json` | Hashes of what Harness wrote in a folder it made, never the content |

**What comes from System default.** Only into a folder Harness made, as it makes it: 10,000 files and 200 MB at most.
What the account changed or deleted itself stays so. A link comes as a link to the same place, never as the files behind
it; on Windows a link to a file needs a right, and is left out without it.

| | Claude Code | Codex |
|---|---|---|
| Copied | `CLAUDE.md`, `keybindings.json`, `rules`, `output-styles`, `agents`, `commands`, `skills`, `plugins` | `AGENTS.md`, `AGENTS.override.md`, `rules`, `skills`, `prompts` |
| By key | `settings.json`, and the plugins' records | `config.toml` |
| MCP servers, whole, a key in one too | `mcpServers` of `.claude.json` | `mcp_servers` of `config.toml` |

**What never comes.**

- A login, and a setting that signs in or takes the engine off the account's own subscription: Claude Code's API key
  helpers and provider variables, Codex's providers, base URLs and `profile`.
- Any other setting, hook or rule that looks like it holds a key. Copied files are not searched.
- What a plugin of Claude Code's keeps for itself (`plugins/data`), and a clone's git config.
- Codex's trusted folders and hook reviews, and what Harness writes in each folder itself: its hooks, its rules, its
  connected services.

**Linked computers.** The same on each: an account's name, number and place, whether it is paused, the limits it is at,
where it is signed in, and the newest usage reading. They tell each other directly, sealed end to end, by the account's
key. Each computer's own: the folders, the logins, the setup, the one picked, and the email, which the engine there is
asked for.

**At a usage limit.** An agent that stops at its account's 5-hour or weekly limit is offered the next account on its own
row: `accountState` in its frame, of ids and codes only, as a guest may see that row. The next account is, of those signed
in, not paused, at no limit and with more than 1% left of each window, the one whose weekly limit resets soonest, as what is
left of a week is lost at its reset. Between weeks that reset within the same hour, and after them accounts whose weekly
reset is not known, the person's order decides: the first after the agent's own, going round. With Switch accounts
automatically on, the agent moves there and carries on, and new agents start there while the account in use is at its limit.
`accounts_choices` gives the owner the same with the accounts' names. Where no other account exists, that row says the limit
alone, with nothing to go to. Nothing is said of an agent on an API key, a provider, or a local or shared model. An account whose reading is older than its limit
is read again first: an old figure is never taken for room.

`accounts_switch` takes the answer, from the computer's owner alone: `{ agentId, stop, action }`, where `stop` names the
limit it answers and `action` is `switch`, with the offered account in `to`, `dismiss`, which takes that row's line away, `wait`, or `back` after the
engine's maker refused the conversation there; or `{ agentId, to }`, an account picked by name, at a limit or not.
A `switch` goes to that account or nowhere: where another one is next by then, nothing moves (`STALE_OFFER`, when that is
known at once) and the row offers the new one.
`{ agentId, action: 'cancel' }` ends one that waits for its agent's turn to end. One that arrives twice moves the agent once. `mayEnd` is how many background commands
may end, as many as the person was told of: they end with the old engine. Where more run by then, nothing ends, and the
row says the new count. `wait` takes the line away as `dismiss` does, and has Claude Code wait in its own limit menu, so it
goes on by itself at the reset: `menu` is that menu's rows as `commander_question` told them. The answer is typed only where
that very menu is open still, never into a question of the agent's own.

On the dials the limit is one row in Needs you and one ring, in place of the usage limit's row and of Claude Code's limit
menu. A dial that picks has its choices on the row; the round dial opens it as a question with the same ones. It is the
same on a dial at another of the person's computers, which says the times in its own clock. A press goes to the agent's
computer, which switches to the account the dial named or to none. A sign-in and the handoff to Codex are done in the app.

The agent stays the same one, in its pane, with its conversation:

1. Its engine's limit menu is closed, and unsent text is never touched: the switch stops there and says so.
2. The account is checked again, and the conversation's files are copied into its folder. The old folder's stay as they
   were. Where that folder has another copy that went its own way, nothing is replaced and nothing is switched.
3. The engine starts again there, in the same conversation. If it doesn't come back, the core starts it again on the old
   account.
4. After a limit it is told to go on, once, unless a message of the person's is already on its way. An agent moved at no
   limit is told only which background commands stopped, or, switched with a yes to their number, that they may have
   where Harness can't read them (Codex, and Claude Code on Windows).

A switch that a restart of Harness cut off goes on from its last step, and nothing is said twice.

**A sign-in from another computer.** It stays on the computer it is for: no login file crosses. That computer runs the
engine's own login in the account's folder (`engine_sign_in` with `account` and `start: true`) and answers with its page,
which the person opens where they are. The redirect caught there, or Claude's code, goes back sealed, to that login
alone. Codex can sign in by a one-time code instead (`device: true`), for when its two ports are taken where the person
is. A sign-in waits 15 minutes.

## Your devices

Signing in is what makes a device trusted: every computer and app signed in to the account adds its
key to the account's device key log, and the others trust it with no password. Nothing asks you to
confirm a device; instead every device shows you each one it did not know before.
`harness devices` is this machine's view, the same one Machines shows in the app (Computers, and
Phones & apps).

- **New.** A device added after this machine joined the account is flagged `new`
  and stays flagged across restarts until you confirm it on one of your trusted devices,
  or review it here. Confirming is "It's mine" in the apps, or `harness devices dismiss <#|fp>`
  here: it marks that device seen here and tells your other devices, which stop flagging it and show
  where it was confirmed (`harness devices show`: `confirmed on <device>`). Each device checks that
  confirmation itself: it counts only when signed by a device that device already trusts — not one
  that is itself new, suspended or removed there — and it never lifts a suspension. Reviewing
  (`harness devices dismiss` with no device) marks every one seen on this machine only.
  A computer whose access a device you haven't confirmed took out stays `new` whatever is dismissed: remove
  it (`harness machines delete <machineId>`) and sign in on it again. It comes back as a new computer.
- **Already on your account.** The first time a device reads the log it announces nothing; the apps
  show the devices that were already there once, until you press Got it.
- **Joined and left before you looked.** A new device that was removed before you saw it stays listed,
  with who removed it, until you dismiss that one: `harness devices dismiss <fp>`, or its own Got it
  in the apps.
- **Removed.** When another device is removed, the others say who removed it, or that it signed out.
  It is marked in red when a device you have not looked at yet did the removing.
- **Held by another key.** If another key already holds this computer's place (`harness status`
  says `not registered — another key holds this computer`), an earlier install is the usual reason:
  remove it from another device and this computer joins on its own. Marked in red when that key
  appeared after this computer joined.
- **Frozen.** When the backend serves a log that does not match what this machine verified, the list
  freezes and adds nothing until you review it: `harness devices rebaseline` shows what would change,
  `--yes` trusts it (Trust again in the apps). If devices disagree about the log, keys added after the
  point where they split are also **suspended** — not trusted here until that review, or until you
  `dismiss` one that is yours.
- **Another account.** The list belongs to the account this device last signed in to here. If the
  backend starts serving another account's list, the list freezes and Trust again refuses to switch:
  sign in again (`harness login`) to change accounts. Each account's marks are kept for when you
  return to it.
- **History.** `harness devices history` lists every add, rename, removal and sign-out, newest first,
  with who did it. Each entry is checked against what this machine already verified, so the backend
  cannot rewrite it; offline, it shows only the recent part.

A `history` or `dismiss` that answers *This needs a newer Harness running here* means the daemon
still running is an older version: `harness stop && harness start`.

## The dial on Linux

**Starts at login.** The installer leaves a login entry, `~/.config/autostart/harnessd.desktop` (under
`$XDG_CONFIG_HOME` when that is an absolute path), which runs `harness start` each time you log in; not before, so a
computer that restarts by itself waits for you to sign in. Turn it off in Harness Device's menu (Start at login) or where
your desktop keeps login items (GNOME's Startup Applications, KDE's Autostart); a later install leaves it off. GNOME,
KDE Plasma, XFCE, Cinnamon, MATE and LXQt run it; sway and Hyprland run it only with `dex` or `uwsm`. A server with
no desktop session never runs it: use `harness service install`. `harness uninstall` removes the entry when it is
still the installer's own; a file another app put there stays.

**No access to the dial.** The dial's port belongs to a group (`dialout` on Debian, Ubuntu and Fedora, `uucp` on
Arch). Desktop's Devices tab and `harness hardware watch` say which step is missing:

| It says | It means |
|---|---|
| `No access to the dial. Run: sudo usermod -aG <group> $USER, then log out and in.` | Your account is not in the port's group. |
| `No access to the dial yet. Log out and in.` | Your account is in the group; this login started before it was. |

**A tap brings the window forward.** A tap focuses the agent's pane, then brings its terminal's or editor's window
forward. What each desktop needs:

| Desktop | Needs |
|---|---|
| sway, Hyprland, KDE Plasma | Nothing to install |
| X11 (GNOME on X11 too) | `wmctrl` |
| GNOME on Wayland | The Activate Window By Title extension |
| Anything else | Nothing works: the tap chooses the pane inside its terminal only |

The daemon's log says which it found, once at start and again when it changes: `[device] raise · sway` (`hyprland`,
`kwin`, `gnome`, `x11`), or `[device] raise · none · <why>`, `<why>` one of `no desktop session`,
`gnome without the extension`, `unknown compositor`, `no swaymsg`, `no hyprctl`, `no wmctrl`. A raise that brought
nothing forward says `[device] raise · <desktop> · failed`, once until a raise ends otherwise.

**Links.** An agent in an app opens by the app's own link, through `xdg-open`, when an app has registered the link's
scheme (`xdg-mime query default x-scheme-handler/<scheme>`). With none, the tap falls back to the pane.

| Link | Registered by |
|---|---|
| `vscode://` | VS Code |
| `cursor://` | Cursor |
| `claude://` | The Claude desktop app (Linux beta) |
| `codex://` | The ChatGPT desktop app (Linux preview); its package also claims `http` and `https`, so it may be offered as a browser |

**kitty.** The dial reaches a kitty window only with remote control on. Add to `kitty.conf`, then restart kitty:

```
allow_remote_control socket-only
listen_on unix:/tmp/kitty
```

kitty adds its pid to that address (`/tmp/kitty-<pid>`), which is fine. An address over 64 characters is not used.
While remote control is off, the daemon's log says `[device] kitty · remote control off` once.

**Zellij** (0.44). A tap focuses the agent's pane, and the dial's words are typed into it. The dial does not follow
Zellij's focus: Zellij does not report it.

kitty and Zellij are found on the daemon's `PATH`, else where your login shell finds them, else in the usual install
folders.

**WezTerm.** The dial's words are typed into the agent's pane.

**Orca and herdr.** The dial's words are typed into an Orca terminal or a herdr pane only when Orca or herdr made the
agent's terminal. An agent started from one, in VS Code or another terminal, gets no words there, and a tap there only
after its other panes: VS Code started from an Orca terminal is tapped in VS Code. The daemon's log says
`[device] orca · held` or `[device] herdr · held` once.

**herdr inside a terminal.** An agent in a herdr pane is on the page of the app holding herdr's client, as on macOS:
WezTerm, kitty or Ghostty. herdr's client inside your tmux or Zellij is not placed: herdr (0.9.5) removes tmux's and
Zellij's variables from its panes, so the agent is on the Other page and a tap focuses its herdr pane, on macOS and
Linux. In WezTerm and kitty (kitty with remote control on) a swipe or a rest while that app is in front selects the tab
holding herdr's client, then the agent's herdr pane; a tap does the same and brings the window forward. Ghostty on
Linux, GNOME Terminal, Ptyxis, Konsole, Alacritty, foot and xterm offer no tab API: there the agent is on Ghostty's
page, else on the Other page, as on macOS; a swipe and a tap focus the herdr pane, a tap brings the client's window
forward where the desktop raises by process (X11, sway, KDE, Hyprland; not GNOME), and the tab holding the client is
not selected. The same holds for tmux's client in those terminals.

An idle agent in herdr or tmux is on that app's page as soon as the dial attaches. Run
`herdr integration install claude` so the dial focuses the right herdr pane.

## The daemon's control interface

`harness pair <verb>` is how the paired daemon ([daemons/BRAIN.md](../daemons/BRAIN.md)) reads and
drives Harness, and how you can too. A pairing code is never one of these verbs, so `harness pair <code>`
still pairs a browser. Every verb prints the daemon's JSON reply (`--json` for one line) and exits 1 on
a refusal.

```
harness pair status                               is pairing on, and with which daemon
harness pair list_machines                        the machines it can see (others while Harness is open here)
harness pair list_harnesses [--machine <id>]      every harness: working, waiting, idle, failed, stopped
harness pair read_harness <agentId> [--machine id] the open question with its options, recaps, asks
harness pair brief [--since <minutes>]            what happened since then, on every machine
harness pair talk <words…>                        talk to your daemon: starts or wakes its pair harness
```

The writes — `answer_question <agentId> <requestId> <choice>`, `send_prompt <agentId> <text…>`,
`stop_turn`, `start_harness <engine> <folder> [--name n] [-- prompt…]`, `pause_harness`,
`resume_harness`, and `say <line…>` — belong to the pair harness: they need its per-launch
`HARNESSD_PAIR_TOKEN` (or `HARNESSD_PAIR_TOKEN_FILE`) and are refused `TOKEN_REQUIRED` without it. Then the
account's autonomy dial decides: `watch` refuses them, `suggest` turns each into a line that waits for
your `y`, `act-on-key` lets the daemon drive harnesses it started and batches the rest behind one key.
Whatever the dial, it never deletes, restarts, forks or bypasses, never types into a terminal or its own
harness, and never approves a prompt that pushes, forces, deletes, deploys, publishes, drops or merges.

Per machine, `~/.config/harness/pair.jsonc` (or under `$XDG_CONFIG_HOME`; JSON with comments) holds
`"model": true` to let the daemon ask one small model for better status-line words (off by default),
and the `rules` it runs while the dial is `act-within-rules`: `{ "harness": "api*", "engine": "claude",
"project": "~/code/api", "question": "^Approve Bash command: npm test", "choice": "Yes" }`. A rule never
answers a push/force/delete/deploy/publish/drop/merge prompt, never picks "don't ask again", and approves
a permission prompt only when it is a read, test, build, formatter or in-project edit. What it did is
journaled and reported.

`harness pair mcp [--token-file <path>]` serves the same tools as a stdio MCP server named `harnessd`, for
an engine that speaks MCP. Both speak the loopback `pair` request (`{ verb, …arguments }` →
`pair_result`) after a `machine_select` with `tool: true`: a tool client is answered like any other but is
never counted as a person at this computer.
