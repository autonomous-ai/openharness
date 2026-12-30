# Naming System

The source of truth for names and meanings across Harness: the operating system,
terminal, desktop, web, mobile, device, documentation, and product pages. These
decisions were approved on October 3, 2026. Use this system when naming a feature,
writing interface copy, or explaining how the products fit together.

Harness is the software product. Autonomous is the company. Agents are the primary
way to do work: conversation directs them; terminal output, diffs, and optional
viewers make their work inspectable. Programmers are the first audience.

This document defines the vocabulary. Component documentation and release evidence
establish which capabilities are available. Visual presentation follows the
applicable design system, including the [desktop Design System](../desktop/design/desktop-design-system.md).

## Product names

| Thing | Name | Usage |
| --- | --- | --- |
| Company | **Autonomous** | Autonomous builds Harness and the hardware. |
| Software product | **Harness** | The shared name across its interfaces. |
| Full Linux installation | **Harness** | Write “the Harness operating system” when the distinction matters. |
| Terminal interface | **Harness** | “Open Harness in your terminal.” Its command is `hn`. |
| Desktop and phone apps | **Tim** | The app a person opens on a computer or a phone. “Open Tim.” “Tim 1.4 is available.” |
| Web interface | **Harness** | Use descriptors such as “Harness in your browser.” |
| Compute hardware | **Autonomous Computer** | The physical computer. “Personal AI computer” can describe it. |
| Optional companion controller | **Harness device** | The input and status device connected to the computer. |
| Chief of staff on the Harness Pro | **Chief** | “Ask Chief.” One word, no article: never “the Chief app”, “assistant” or “bot”. What the Pro shows of it is “the light”. |
| Menu-bar app for the round dial | **Harness Device** | The small app in the menu bar that keeps the dial's line to Harness: its status, sign-in, Sound, Notifications and Voice language. It is named Harness Device everywhere a person sees it, and its menu opens the desktop app as **Open Tim**; its code name is `device-app`. On Windows and Linux it sits in the tray. In its copy the hardware is the **device**; outside the app, as on the website, it is the **Harness device**. |
| Optional inference network | **Grid** | Routes model requests to the computers serving them. |
| Open source project and repository | **OpenHarness** | Use for the source project and repository identity; the product interface says Harness. |

**The app is Tim; the product and the CLI are Harness.** Copy that names the app a
person opens on a computer or a phone says Tim: its window, menus, About, updates,
notifications and the dial's name for it. Copy that names the product, the account,
the servers, the daemon, the CLI or one agent session says Harness. The app's files,
folders, bundle and package ids keep the Harness name until the install itself
moves, so installed copies keep updating.

Use **Harness** in prose. Wordmarks and ASCII artwork may use their established
lettering. `hn` and `harness` are commands, and `harnessd` is the name of the
daemon's process (the way `dockerd` is Docker's); none of them is an additional
product brand. Prose says "the Harness daemon".
Keep vendor names intact: **Claude Code**, **Codex**, **OpenCode**, **pi**, and **VS Code**.

The roadmap can be explained in one sentence:

> Use Harness on your own computer, or get an Autonomous Computer with Harness
> preinstalled and an optional Harness device.

Owning Autonomous hardware is optional. Describe the round and square devices as
form factors until model names are chosen; a concept image does not establish that
a variant or integration has shipped. The square device's two modes are **Harness**
and **Browser**. Technical documentation may still call the terminal interface a TUI.

## Work and interface terms

| Term | Meaning | Example |
| --- | --- | --- |
| **Agent** | The agent software chosen, or the AI doing the work. | Choose Codex; the agent is running tests. |
| **Model** | The model an agent uses. | Change the model while keeping the agent and project. |
| **Harness** in product copy | The software product. | Sign in to Harness. |
| **Tim** in product copy | The desktop or phone app. | Open Tim. |
| **A harness** in a tab | A running agent session with its own conversation and working context. | Start three Codex harnesses. |
| **A harness** in the Store | A reusable setup containing agent instructions, tools, and an optional viewer. | Install the Blender harness. |
| **Tab** | A group of harnesses in the window. | Frontend and Backend tabs. |
| **Pane** | A visible view of a harness, terminal, or viewer. | Split right; close pane. |
| **Terminal** | A shell for entering commands. | New terminal. |
| **Project** | The files and working context for the work, on a particular computer. | Choose the website project. |
| **Task** | The work requested. | Add a search field. |
| **Background** | An agent whose turn is over while commands it started still run. It is not at work and waits for no answer. | `Background · 4m`. |
| **Browser** | The optional browser for web content and visual review. | Open the browser. |
| **An agent's Browser** | That agent's own sandboxed Chrome, which it drives and its person can use too. A web pane shows one address. | Sign in to Gmail in Faye's Browser. |
| **Connections** | Service accounts available to agents running as the same local user on a Harness computer. | Open Connections; connect GitHub. |
| **Viewer** | A surface for inspecting or interacting with work. | The game viewer; the HTML preview. |
| **This computer** | The local execution machine. | Run on This computer. |
| **dial** | The round Harness hardware on a person's desk; the word copy in the CLI, Desktop and firmware uses for it; the menu-bar app says **device**. Lowercase in a sentence, like *harness* and *tab*. | Your dial is unplugged. |
| **Cloud** | An agent maker's own servers, as a place a harness runs beside the computers. A **cloud agent** runs there, reached through its maker's API rather than as a terminal program. | Devin Cloud runs in Devin's cloud; Fo runs only in Fo's cloud. |
| **Store** | The catalog of reusable harnesses and viewers. | Install a harness from the Store. |
| **Conversation** | An agent's conversation history, including histories started outside Harness. | Provider usage counts native conversations. |
| **Recorded run** | A saved demonstration of a harness doing work. | Watch the recorded run in the Store. |

Use lowercase *harness* and *tab* in ordinary sentences. The action and context
distinguish the two uses of *harness*: install or update a package in the Store;
start, pause, or stop a running harness in a tab. Keep **agent** for choosing
the agent software and describing the AI's actions. Preserve **New Harness** as the
existing action name.

A CLI agent keeps its name, and the same maker's cloud coding agent is that name
plus **Cloud**: Codex and Codex Cloud, Devin and Devin Cloud. A personal agent with
no CLI keeps its maker's name (Fo).

A pane is a view, so closing a pane or tab closes views. **Stop Harness** ends the
running harness. Adding harnesses to a tab groups them without a separate team
setup. The internal `Swarm` layout class represents an ordinary tab. The word *tab*
can also name the keyboard key or a browser tab; context distinguishes them.

A project belongs to a computer; identical paths on different computers do not
identify the same project. Use the actual project or computer name when that
context matters. A plain terminal opens directly without an agent, project, or
task form.

## An agent's state

An agent's state has one word on every platform (#6169). The Desktop writes it with a capital, the phone in small
letters; the phone says nothing for an idle agent. A line beside the word that says what is asked, or which limit,
stays as it is.

| Word | It stands when | Desktop | Phone |
| --- | --- | --- | --- |
| **Done** | The last turn finished and the person has not seen it in that app yet. | Done (a tab's hint: `Done · unread`) | done |
| **Needs you** | A question, a permission or an engine's own dialog, a sign-in among them, waits for the person; or the agent stopped at its usage limit, and no switch of account is planned or runs. | Needs you | needs you |
| **Working** | A turn is open, and not only waiting for its commands. | Working | working |
| **Background** | The turn is over and commands the agent started still run. | Background | background |
| **Idle** | None of the others: a finished turn once it is seen. | Idle | no word |
| **Failed** | The start failed, or the last turn ended in an error, until the next turn. A turn the person stopped did not fail. | Failed | failed (a turn's error) |
| **Stopped** | The agent is stopped. | Stopped | stopped |
| **Offline** | Its computer is offline or not connected. | Offline | the computer's word |

Done becomes Idle by being seen, never by time: the agent's pane comes on screen, or its banner or its row in the inbox
is read. Each app keeps what it has seen by itself.

The words are one list, `cli/src/lib/__fixtures__/state-words.json`, which the Desktop's and the phone's tests read: a
word changes there first. What `harness send` adds for a receiver whose last turn failed ("its last turn failed: signed
out, run /login") is in it too, as `lastTurn`. Values in the CLI's JSON, events and measures keep their names, and so
does Android's channel id.

`harness watch` keeps its own printed words, `needs person` among them: its reader is often another agent, which
would read `needs you` as meaning itself.

The dials keep their own words until a firmware says otherwise: `Done` on Harness Max and Pro, `Needs you` and
`Resting` on the Max, `Needs your answer` on the round dial.

## Action names

| Intent | Label |
| --- | --- |
| Start a running harness | **New Harness** |
| Create a group of harnesses | **New Tab** |
| Open a shell | **New terminal** |
| Manage a group of harnesses | **Rename Tab**, **Close Tab**, **Next Tab**, **Previous Tab** |
| Manage a running harness | **Rename Harness**, **Pause Harness**, **Resume Harness**, **Restart Harness**, **Stop Harness** |
| Author a reusable Store package | **Create Harness** |
| Start the bundled agent from the installed OS home | **Start OpenCode** |
| Set up wireless networking | **Connect to Wi-Fi** |

**Auto-approve** under the Cmd-N box keeps its name: it is what an agent may do
on the computer. Its field name in code (`autoApprove`) stays as it is.

Use the object's own name where possible: **Blender**, **Web Viewer**, or the
person's project name. Keep task instructions in the conversation and technical
configuration where it affects a decision.

## Operating system copy

| Surface | Wording |
| --- | --- |
| Boot and unlock branding | **Harness** |
| First-use description | **The operating system built by agents, for agents.** |
| Disk unlock prompt | **Enter your password** |
| USB install action | **Install Harness** |
| USB startup | Open **Install Harness** directly; no trial choice or network step. |
| First installed boot | **Connect to Wi-Fi** when disconnected, then the agent window. |
| USB session label | Omit from the single installation footer. |
| Connect another execution machine | **Connect a computer** |
| Installer title | Omit the redundant heading; label the action. |
| Installer fields | **Disk**, **Encryption**, **Password**, **Repeat password** |
| Installer action | **Install Harness** |
| Installation completion | **Harness is installed.** |
| Completion actions | **Shut down**, **Back to Harness** |
| Work offline during Wi-Fi setup | **Super+t** opens a terminal; no separate skip action. |
| Apply available OS/runtime releases | **Update** |
| Update needs a reboot | **Updated. Restart when ready.** |
| Update completion actions | **Done**, **Restart** |
| Default account | `me` |
| Default computer name | `harness` |
| Default shell identity | `me@harness` |
| Open installation from a conversation or shell | `harness install` |
| Direct administrative installation command | `sudo harness install` |
| OS page description | **A Linux operating system built by agents, for agents.** |
| Audience description | **Built for programmers first.** |

The USB opens the installer directly and works offline. There is no trial option.
After rebooting the installed disk, the existing Wi-Fi page appears when needed;
a working connection advances to the agent and two terminal panes. Ordinary hn
on macOS or another Linux distribution never shows OS installation actions.
The `harness install` system command belongs to the OS integration.

Write OS shortcuts with lowercase letters: **Super+n**, **Super+t**, **Super+m**,
**Super+i**, **Super+w**, **Super+b**, **Super+u**, **Super+l**. They require no Shift
and no prefix. The existing shared TUI prefix shortcuts remain available; write
**Ctrl+b, then Shift+n** when that binding requires Shift. Super means the Windows
key on PC keyboards and the Command key on Mac keyboards running Harness OS.

The terminal and optional browser are the OS's working surfaces. This does not
replace the desktop app's design system or require every Harness interface to
adopt the OS welcome screen.

## Technical names and compatibility

**DSH** means domain-specific harness in authoring documentation, code, and the
package protocol. Users choose the harness by its name. Keep `harness dsh …`,
package identifiers, manifests, and existing API names compatible.

Internal names such as `Swarm`, `swarm.new`, `swarms`, `Agent`, `sessionId`, `tabId`,
`DeskTab`, `channel`, and `--tab` are not renamed by this system. Authentication,
encryption, tmux, native engine sessions, daemons, and model providers retain their
technical meanings. Use those terms where they help explain or diagnose behavior.

| Older visible wording | Canonical wording |
| --- | --- |
| Programmer OS | **Harness** |
| programmer or programmer-live as a default identity | **me**, **harness**, or **me@harness**, according to the field |
| hn or hn TUI as a product name | **Harness**; retain `hn` in command examples |
| New Swarm or Untitled Tab as an automatic group name | **New Tab** |
| Swarm as a group of harnesses | **Tab** |
| TUI as the square device's mode label | **Harness** |
| DSH as a user-facing package name | The harness's actual name |

Search can accept older terms as aliases. Preserve explicit custom names, stored
keys, existing commands, historical evidence, and published artifact URLs. Update
current visible copy and examples without breaking those references.

## Maintaining the system

Define a new term here before introducing it across interfaces. Give it one clear
role, an example, and its relationship to the existing terms. Update affected
labels, documentation, accessibility text, shortcuts, and tests together.

Product claims must describe the tested configuration. In particular, say local
models work out of the box only after the drivers, inference runtime, model
provisioning, and agent connection have been verified for that configuration.
See the [OS coverage](https://github.com/autonomous-ai/openharness/blob/archive/harness-os/os/README.md) for the last evidence and limitations.

The hardware context lives in [Autonomous Computer](https://github.com/autonomous-ai/autonomous-computer),
the [Harness device guide](../devices/harness-device/firmware/README.md), and
[Grid](https://github.com/autonomous-ai/autonomous-grid). These names connect the
roadmap; they do not make every component a required dependency.
