# Harness desktop design system

The canonical system for everything around terminal panes. This supersedes
older BIOS, bracket-button and mixed desktop recipes. The user-approved
direction is the authority: refine one system, then use it everywhere.

Product names, meanings, and action labels follow the
[Naming System](../../docs/naming-system.md), shared across the OS, apps, and device.

## The app's name and icon

The app is **Tim** wherever a person reads its name: the window title, the app
menu (`About Tim`, `Quit Tim`), About, the setup tour (`Welcome to Tim`,
`Opening Tim…`), update copy (`Tim 1.4.0 is available`) and the system's
notification and privacy settings on macOS and Linux. Windows lists the app's
notifications under its Start Menu shortcut, `Harness`, until the install moves,
so the Windows hint names Harness. Its icon is the T turned on its side, one green shape on a navy tile in a light
grey frame (`docs/branding/tim/`), at every size the platforms draw. Copy that names the product, the account, the daemon, the CLI or
one agent session stays Harness: `Sign in to Harness`, `Update Harness on <machine>`,
`New Harness`, `Harness Store`. The app's files, folders, bundle and ids keep
the Harness name (`Harness.app`, `Harness.exe`, `Programs\Harness`) until the
install itself moves, so every installed copy keeps updating.

## Character

A calm, precise Mac workspace. Content supplies the personality: an agent's
real mark, a session name, a useful preview. Surfaces organize; they do not
compete. System typography, comfortable density, consistent optical alignment,
quiet neutral controls and a deliberate blue selection are the visual language.
No ornamental gradients, noisy borders, imitation terminal forms or gratuitous
animation. Harness's own UI uses no emoji; what people and programs write shows
as written. Keep the live terminal, terminal font, status glyphs and native tabs.

The Spotlight references guide search hierarchy and recognizable identity.
They are inspiration, not a claim of Apple authorship or pixel-identical AppKit.

## The design brief

Harness should feel like a precise, welcoming instrument for working with agents.
The terminal is the working surface. Starting, finding and arranging work should
feel effortless around it. Opening a picker should lower the amount the person
has to think about; closing it should return them to exactly where they were.

Our interpretation of Jony Ive's published emphasis on "bringing order to
complexity" is to design these relationships before their decoration. It is not
a prediction of what he or his team would make. See the
[research and comparison record](macos-design-research.md) for primary sources.

Five decisions give this system its character:

1. **One focal point per surface.** The task in Cmd-N, the query and selected
   result in Cmd-P, the name in Rename. Configuration stays visible but quiet.
   Only the action that completes the task has a strong filled treatment.
2. **Depth has a job.** The workspace, one floating task surface, and an anchored
   child picker are distinct layers. A child menu stays attached to its source;
   its parent loses active emphasis. Opaque content protects legibility over
   busy terminals. Decorative glass, refraction and stacks of translucent cards
   are not part of this implementation.
3. **Content supplies identity.** Real agent marks and clear names carry color
   and recognition. System symbols explain actions. Text needs no extra symbol
   unless the symbol makes the action faster to recognize.
4. **Proportion is deliberate.** A short form has a short reading line. The
   space around a heading relates to the fields below it. Nested corners share
   a rhythm. Controls keep their bounds through hover, focus and press.
5. **Continuity is part of the finish.** Typing never moves its own field.
   Search scopes preserve the query. Menus open at the expected edge, dismiss
   one level at a time and return focus. Drafts survive dismissal. Immediate
   feedback takes priority over a decorative transition.

The benchmark is the relationship between surfaces, not a collection of good
looking individual dialogs. Rename and Move Pane have different content but
must clearly belong to the same application when viewed beside Cmd-N and Cmd-P.

## Bringing order to machines, agents and models

The interface follows the person's task, not the internal service architecture.
Show each decision where it changes the outcome, and disclose the next level
from the control that owns it.

| Person's decision | Visible place | Relationship to preserve |
| --- | --- | --- |
| What should happen? | Prompt, then the terminal's work | The task remains the focal point |
| Where is the project? | Project selector; machine inside its search row | A folder belongs to a machine; its path is not globally interchangeable |
| Which agent or specialized harness? | Agent selector, with its real mark | A specialized harness can run with an agent framework: “Run Blender with” |
| Which model? | Model control and its options | Available models belong to the selected agent and connection |
| What may it do? | Visible approvals control | Preserve the explicit setting; never hide a permission change behind styling |
| How is the work isolated? | Worktree and branch together | Fresh main default, worktree remembered after a successful Git launch |
| Which work am I returning to? | Session name in tabs/search, with machine/project context when useful | Session identity stays stable when its model or activity changes |

The footer describes the focused work. Creation controls describe the next
launch. Search scopes describe the result set. Do not mix those contexts or repeat
all machine, framework and model details in every row. Reveal extra context when
names are ambiguous; full values remain available to accessibility and tooltips.

## Reference decisions

| Reference | What informs this system | Harness decision |
| --- | --- | --- |
| Apple Spotlight, including the user's references | Query first; recognizable identities; a clear selected row; secondary details separated from results | Compact scope pills, real agent marks, quiet toolbar, optional preview |
| Apple design system and Materials guidance | Layout and grouping establish hierarchy; curvature relates to its container; materials separate functional layers | Shared surface anatomy and concentric geometry; legible neutral panels rather than a simulated Liquid Glass effect |
| Things' task editor | Optional detail is available without competing with the task | A prompt-led composer with calm configuration and one completion action |
| Raycast's official design/engineering account | Native quality includes placement, focus, opening behavior and responsiveness | Check interaction continuity alongside screenshots; keep the user's requested hand cursor as a deliberate Harness choice |

Capsules are a deliberate part of Harness's requested control language, not a
claim that every Mac control should be a capsule. Apple retains rounded
rectangles for dense controls. Here, action buttons and scope/identity selectors
use capsules; fields, result rows and compact icon targets use related rounded
rectangles. Consistency means the same role looks and behaves the same everywhere.

## One implementation

`AppType` owns typography. `AppPalette` owns semantic colors. `AppDesktop` and
`AppControl` own geometry, focus, selection and control dimensions. `AppMenu`
owns floating surface colors. `buildAppTheme` applies those recipes to standard
Flutter buttons, fields, menus and dialogs. `DesktopChrome` exposes the same
values to creation, search and desktop presenters; it is not a second palette.

`DesktopDialogSurface` frames every custom dialog and chooser.
`DesktopDialogHeader` provides the shared title/dismiss anatomy.
`DesktopPromptSurface` keeps form actions visible beneath scrolling content.
`DesktopPill` is the selector/scope variant of the same control family.
`AppMenuItem` is the ordinary context-menu row. `AppDropdown` is every
dropdown: however a click or a key opened it, the control that opened it holds
focus, and Escape closes the menu from there and leaves focus on the control.
The one exception is a row's menu inside a dialog that moves through its own
rows with the arrow keys (Share's Can view / Can control, below): it is the
shared overlay menu (`showPaneMenu`), which takes the keys while it is open and
gives focus back when it closes, so the dialog's arrows never move behind it.
Controllers, keymaps, pending receipts, transport state and persistence remain
independent of presentation.

Do not solve a local styling problem by inventing another button or palette.
Use a named role below. If a new role is necessary, define it here and in shared
tokens before adopting it at call sites.

## Type and language

| Role | System face, size, weight | Use |
| --- | --- | --- |
| Display | 28, semibold | Welcome or sign-in title |
| Page title | 20, semibold | Settings or substantial detail page |
| Dialog / section heading | 17, semibold, 1.3 line height | Rename Tab, Move Pane |
| Body | 13–14, regular, 1.45 line height | Explanations and result names |
| Control | 13, regular or medium, 1.25 line height | Buttons and menu choices |
| Metadata | 12, regular, 1.35 line height | Context, counts, explanations |
| Search / task editor | 17 / 15, regular | Cmd-P and Cmd-N |

SF system typography on Apple platforms, system fallbacks elsewhere. Monospace
is explicit for code, copyable technical identifiers and shortcut hints; it is
not the default for navigation or session context. Terminal zoom never resizes
app controls. Platform text scaling does, and controls grow rather than clip.
Buttons keep at least 6 points of padding above and below the rendered label.
The fallback workspace tab strip and Harness Store control follow these same
rules, including platform text scaling; compact terminal/status bars retain
their separate sizing contract.

Names before context. Buttons state the action: New Harness, Save, Cancel,
Open Folder, New Folder, GitHub. Use short sentence-case instructions: Enter
project name, Enter GitHub URL, Run Blender with. Standard named destinations
retain their names, such as Harness Store and New Tab. Avoid repeated labels,
internal state names, decorative punctuation and implementation details.

All copy is sharp, not only empty states (anh Dee, 2026-11-07, task #4465):

1. **One idea per line.** No line runs past one short sentence unless someone
   asked for an explanation.
2. **Buttons are one or two words, verb first:** Accept, Save, Try again.
3. **Labels and notes are a few words.**
4. **Cut filler:** please, you can, just, simply, currently, in order to,
   will appear here.
5. **Say it once.** Never repeat what the screen already shows.
6. **Errors say what happened and what to do**, in two short sentences at
   most.
7. **Empty means empty.** An empty list or pane shows nothing, or only the
   action that fills it. Words stay only when they help someone act: why
   something can't be used and who can fix it, or an error. "None yet",
   "Nothing here yet" and the like are not drawn.

## Color and state

Use semantic light/dark tokens throughout. Floating surfaces share the same
neutral material (`AppMenu.fill`); fields are one step inset, not another card.
A hairline rim and soft shadow separate floating content from its background.
Avoid repeatedly drawing cards inside a dialog.

- Primary text is nearly white or nearly black. Metadata remains readable.
- Blue filled capsules identify the primary action. Blue rows identify the
  active keyboard/pointer choice; their labels and secondary text turn white.
- Focused pane rims share one solid 1-point boundary: blue for this computer,
  muted teal-gray (`AppPalette.remotePaneFocus`) for a known remote machine.
  Location is a quiet cue, with less emphasis than the local focus blue; avoid
  saturated teal, dashes, double rims or glow. The remote token is `#567C77` in
  light appearance and `#6C9691` in dark, distinct from teal text and badge ink.
  It retains at least 3:1 contrast against built-in pane grounds and workspace
  gutters. Only the focused pane carries the cue; unfocused rims stay neutral
  and waiting-question borders retain their amber priority. The footer's
  machine name supplies explicit location context alongside the color.
- A stored choice also has a checkmark. Focus and stored selection differ.
- Ordinary controls use a faint neutral fill and one thin rim. Hover increases
  the fill. Press increases it again. Focus has a stable 1.5-point blue boundary.
- Quiet inline controls beneath the creation prompt stay borderless. A subtle
  neutral fill identifies focus; Increase Contrast may add the focus boundary.
  Returning from a chooser must not leave a bright outline around the branch.
- Destructive actions use the shared danger fill or semantic error ink.
- Unavailable choices explain why and preserve useful previews. Disabled
  controls do not show a hand cursor. Color is never the only status signal.
- Increase Contrast strengthens boundaries. Reduce Motion removes optional
  motion. Live terminal content is never blurred or scaled for decoration.
- The welcome tour (first-run setup and Help ▸ Welcome Tour) has its own two
  colours: amber `AppPalette.onboardingAccent` for the kicker, the current
  pager dot and the install bar, and gold `AppPalette.onboardingTagline` for
  the tagline. Nothing else uses them; actions there stay neutral or blue.

The terminal's chosen color palette remains independent from UI focus blue.
All modal veils share one 95% token: black in dark appearance, white in light.
Cmd-N and Cmd-P must have exactly the same backdrop darkness, including coverage
of the native footer. Popovers have no independent full-window veil.

## Icons

The [icon design system](icon-design-system.md) defines the complete vocabulary,
size roles, state treatment, deliberate exceptions and audit workflow.

`AppIcons` owns one monochrome outline vocabulary: the regular (400) Lucide
family with rounded ends and joins. Use its named constants, never raw Material
icons, alternate stroke weights or text characters for app actions. A close
button always uses `AppIcons.close`; plus, search, back, disclosure, folder,
branch and check retain one silhouette everywhere.

Small pane split/zoom controls use the shared `AppPaneIcon` optical variants:
the same 24-unit grid, two-unit outline and round caps, with four-unit corners
so their rounding remains visible at 14 points. This includes Restore. The
close mark remains the unchanged Lucide ×; keep this adjustment in the shared
icon implementation, not in individual pane widgets.

Use 16-point icons beside text, 20 for standalone controls, and 24 for a feature
illustration. Center the drawing optically inside its role's target; icon-only
controls retain a 32-point target and a descriptive tooltip/accessibility label.
Workspace close marks (tabs and pane headers) are full foreground ink at rest
(`AppIcons.closeInk`, mirrored by `HarnessControlSymbols.closeInk`), weighted like
the text beside them: in AppKit the tab's × is the SF Symbol `xmark` at the
title's size and weight (13-point regular, small scale); in Flutter it is the
14-point Lucide × (`AppIcons.closeSize`), whose 1.1-point stroke matches that
text's stems. Both sit in a 28-point square target. Tabs reveal the mark on
hover, while pane headers keep it visible. Neither changes geometry on
interaction.
Use the surrounding text's semantic color. Hover changes emphasis or the shared
control fill, never the symbol, weight or position. Disabled icons stay legible
without suggesting an action. Agent, provider, service and product logos retain
their recognizable artwork; welcome recents keep the original color at a small
size so agent identity remains easy to distinguish.

AppKit-owned menus and toolbar controls use regular monochrome SF Symbols with
one shared sizing recipe, matching the system menus. Terminal text, user-chosen
Powerline symbols, activity marks and companion artwork retain their meaning;
they are content rather than competing app-control styles. Quantitative stars
use `AppRatingStar`: one rounded outline with a proportional fill. Connection
dots remain solid at their intended size; color is accompanied by status text.

## Geometry

| Role | Logical points |
| --- | --- |
| Spacing scale | 4, 8, 12, 16, 24 |
| Dialog outer radius | 20 |
| Popover outer radius | 16 |
| Field / inset row / pane radius | 10 |
| List row gap (`listRowGap`) | 2 |
| Tab upper corner / outward lower shoulder | 10 / 8 |
| Tab top inset | 6 |
| Tab close target (square) | 28 |
| Tab close target inset from outer bounds | 11 (the 8-point shoulder + one 3-point gap, equal above, below and beside it) |
| Pane close target trailing inset | 4 |
| Dialog content inset | 24 |
| Group / control gap | 16 / 8 |
| Menu inset | 6 |
| Standard / compact control minimum height | 32 / 28 |
| Standard field minimum height | 36 |
| Inline icon / search identity mark | 16 / 28 |
| Small form / destination chooser width | 460 |
| Creation composer maximum width | 680 |
| Search maximum width / height | 1120 / 680 |

Primary and secondary action buttons and scope selectors are capsules. Text
fields are rounded rectangles. Icon buttons have 32-point targets. Related
corners are concentric: an inset row is less rounded than its enclosing panel.
Widths describe content: agent 304, project 400, model 440, machine submenu 264;
all clamp to the available window. The project search grows with enlarged text
so its query and machine remain readable together. Never stretch a short list
to fill a page.

List anatomy is consistent: identity at left, name, optional useful secondary
context, then a checkmark, shortcut or disclosure at right. Text baselines and
accessory columns align. Specialized harness names need no marketing second
line. Machine menus align to the project popover's top edge with an 8-point gap,
then flip or constrain when the window has insufficient room.

## Numbers

A figure that sits in a column (counts, percentages, token totals) passes
`fontFeatures: [FontFeature.tabularFigures()]` to its existing `AppType` style,
so digits keep one width and a column does not shimmer as values change.
Numeric columns are right-aligned at a fixed width sized for the widest
expected value; names take the remaining width and truncate first. Color never
carries a trend or a threshold on its own: a shape, the number or words say the
same thing.

## Elements gallery

The gallery (`test/elements_gallery_test.dart`) draws these elements in light
and dark, each section against its own images,
`test/goldens/elements/<section>-{light,dark}.png`, so a pull request that
changes one element changes only its section's images: `about`, `browser-setup`,
`browser-settings`, `browser-pane`, `desk-sync`, `device-app`, `device-max`, `harness-eye`, `pane-area`, `pane-list`, `pane-marks`, `share`,
`pane-model`, `keys-not-sent`, `agent-messages`, `copied-chip`, `share-button`, `notification-inbox`, `connections-card`, `clone-pane`, `close-children`, `accounts`, `account-remove`, `footer`, `account-note`, `message-line`, `usage-sharing` and
`models-accounts`.
Words are left out of the comparison, since macOS and Linux smooth their edges differently; outside them
at most 38 pixels of a section's image may differ, so a lost element fails. A
section draws only what every host draws: the images are compared on macOS,
Linux and Windows, so `pane-area`'s panes are plain terminals, whose header has
no Browser button on any host. A floating element is drawn without its shadow, which a test draws as a black
frame. A new or changed element updates this document and the gallery, with its
section's images, in the same pull request.

## Agent Browser

An agent's own sandboxed Chrome (`lib/browser/`), in a tile of its own
(`PaneKind.browser`). In a grid it sits left of that agent's terminal, where a
viewer sits: 70% beside a lone terminal. In List it sits right of the terminal
at its screen's width ([List layout](#surface-families)). It moves and closes with that terminal, and like every viewer it
is never in the saved layout or the desk.

- **Browser button** (`BrowserButton`, `browser/browser_panel.dart`). The globe
  (`AppIcons.globe`) in a terminal pane's header, after the agent and model and
  before ×, for a running agent on one of the person's own machines: never a
  plain terminal, a machine shared with them, the web build or Windows. It
  opens and closes the agent's Browser tile in this tab and is selected while
  that tile is open. While its browser runs (`ready`), a 6-point dot in
  `AppPalette.online`, the connection dot's green, sits at the glyph's top
  right; the tooltip stays `Browser` and its label reads `Browser, running`.
  The palette's `Toggle Browser` does the same for the focused agent.
- **When the tile shows.** Opened by hand, it stays until closed by hand, its
  browser on or off. A browser that comes on (a Start here or on another
  computer, its agent running again) opens its tile; one closed while it ran
  stays closed until it starts again. After a restart, an agent whose browser
  is on gets its tile back and one whose browser is off does not. A stopped
  agent's tile goes and comes back when it runs. Out of sight (a tab behind, a
  zoomed pane) the tile ends its stream; in sight, it opens another.
- **Set up Browser** (`BrowserSetupPrompt`, `browser/browser_setup_dialog.dart`).
  The Browser tile's Install, on a computer with no Podman, asks once in the
  shared prompt (`DesktopPromptSurface`): the title in the dialog heading, then
  `Installs Podman on this computer to run the agent's Chrome. Asks for your
  password once. About 15 minutes, 3 GB.` in 13 body, `Podman on this computer
  won't start. Harness will set up its own.` on its own line when its Podman
  machine will not start. `Cancel` and the blue `Install`: Install starts the
  setup; Cancel does nothing.
- **Browser tile** (`BrowserPanel`, `browser/browser_panel.dart`). The agent's
  own Chrome. Its header is a pane header (38 points in the workspace, carried
  by a drag as every tile's): `Browser` in the pane title's face, then Stop
  (`AppIcons.circleStop`, tooltip `Stop`, an `AppIconButton` as the gear is,
  never a bare square, which is an
  unticked box and Maximize; there in every state while the browser is on, a
  failed one too, with no confirmation), the gear (`Browser settings`, which
  opens them in the tile, off too), Paste (`AppIcons.clipboardPaste`, which
  sends the clipboard's text, only while the screen shows) and the pane's ×
  (`Close Browser`). × only hides the tile: the browser runs on. Off, one
  centred line in 13, `A sandboxed Chrome the agent drives`, and the blue
  `Start` under it. From the person's Start until the computer says the
  browser is on, the spinner over `Starting browser…`; a Start the computer
  did not take, or took and still shows off 20 s later, goes back to off.
  Ready, the screen fills the panel:
  the bundled noVNC page in the native webview, which the person uses as the
  agent does. The window follows the panel: the panel asks the
  computer for its size when the screen opens and 300 ms after the panel last
  changed size (at most the Device setting's screen). Chrome's outer window
  is at least 1024 pixels wide (`kBrowserWindowMinWidth`), or the screen's
  width when that is less; a page in it reads a little less (`innerWidth`
  1016) for the window's frame. Its height follows the panel's shape, at most
  the screen's.
  So a site never switches to its phone layout: in a narrower panel the
  window is drawn scaled down to fit. From 1024
  points up it is shown at 1:1; there, only a window that is not the panel's
  size (another Desktop's), or one the computer could not size, is scaled to
  fit. While it sets up, four lines in 13, `Podman
  installed`, `Starting Podman…`, `Building browser`, `Starting browser`, each
  after a mark as Import's steps have: ticked when done, a small spinner on the
  current one, an empty circle (and the line muted) for those to come.
  Starting, the spinner over `Starting browser…`. From the person's Stop
  until the computer says the browser is off, the same spinner over
  `Stopping browser…`, never the starting line; a Stop the computer did not
  take, or took and still shows on 20 s later, goes back to what the browser
  shows. Otherwise one centred line in
  13 with at most one blue button under it. A failed state the person or the
  agent can fix shows its fix, for the browser's computer (macOS or Linux, as
  the computer says): the line, then, for a browser on another computer,
  `On Mac Studio` (its computer's name) in 12 grey, so no one runs the
  commands on their own, then each command that does it in the app's
  command row (`CommandRow`, `shared/widgets/command_row.dart`: 13 monospace
  after `$`, selectable, the whole row a tap that copies it, its copy icon a
  green check for 1.4 s), `or` in 12 grey between two, then `or ask the
  agent to do it` in 12 grey, then the button; a tile too short for it
  scrolls.
  The commands are the ones the agent's CLI prints, and name the Podman
  machine the browser runs on. On macOS: `Podman needs 3 GB of memory, 4 GB
  advised. Stopping its machine stops what runs in it.` with `podman machine
  stop && podman machine set --memory 4096 && podman machine start` and
  Retry; `Podman isn't installed` with `brew install podman && podman machine
  init --memory 4096 && podman machine start`, `Podman has no machine` with
  `podman machine init --memory 4096 && podman machine start` and `Podman's
  machine won't start` with `podman machine start`, each with Install on
  that computer and none from another; `Install Podman yourself` with `brew
  install podman`; `Podman is older than 4.6. Upgrade it with Homebrew, or
  if Homebrew didn't install it, install the newer one from podman.io.` with
  `brew upgrade podman`; `Podman's machine runs but isn't answering.
  Restarting it stops what runs on it.` with `podman machine stop && podman
  machine start`; each with Retry. On Linux, where Podman has no machine:
  `Ken Mac has less than 3 GB for Podman; the browser can't run on it.`
  alone with Retry; `Podman isn't installed. Install it with your package
  manager. If it gives no 4.6 or newer, get one from podman.io.` with `sudo
  apt install podman` or `sudo dnf install podman`, which the person runs
  in their own terminal (nothing in the panel asks for a password), and
  Install; `Install Podman yourself with your package manager. If it gives
  no 4.6 or newer, get one from podman.io.` and `Podman is older than 4.6.
  Update it with your package manager. If it gives no 4.6 or newer, get one
  from podman.io.` with the same two commands and Retry; `Podman isn't
  answering` with `podman info` and Retry. On both,
  `Too many browsers on Ken Mac. Stop one, then retry.` alone with Retry. A
  line with no command has no `or ask the agent to do it`, nor does one whose
  command needs an admin password (`sudo`), which an agent can't give. A computer with an
  older Harness, which does not say which it is, gets the failed states'
  words alone (`Podman is not running` and Retry, `Browser isn't set up` and
  Install on that computer, `Set up Browser on Mac Studio first` alone from
  another, `Browser data can't be read` alone), as do the states no command
  fixes (a setup with no cause too). Then the panel's own: `Browser is slow here` and Retry,
  `Browser lost its connection` and Retry (after the panel's one silent
  reconnect), `Browser is open in too many places`, `Only its owner can open
  this browser`, `Reconnect this machine to open its browser`, `This computer
  can't show the browser`. A request the computer did not take adds one 12
  grey line under what the panel shows: `Update Harness on Mac Studio first`
  from an older Harness, `Browser doesn't run on Windows yet`, `Only its owner
  can open this browser`, `Faye isn't running` (the agent's name as its pane
  shows it, `Agent` with none), `Browser didn't answer. Try again.`, `Browser
  isn't available for this agent`, any
  other `Browser isn't available on Mac Studio right now`; it goes at the
  next request or when the browser comes on. The gallery draws
  the button plain, open and running, and the tile off, starting, refused
  (`Faye isn't running` under Start), running, failed with its fix (too little
  memory on a Mac's `podman-machine-default`, seen from another computer) and
  stopping.
- **Browser settings** (`BrowserSettingsPage`, `browser/browser_settings_page.dart`).
  Inside the agent's Browser tile, read from and saved to the agent's
  computer only. `‹ Browser settings` (a compact quiet `DesktopPill` with a
  left chevron) leads back. Under `Proxy`, 12 grey: the scheme (HTTP, HTTPS,
  SOCKS5) in an `AppSelectField`, host and port, username and password
  fields, then `Remove`, `Test` and the blue `Save` at the right. A saved
  password is never sent back: its field is empty, with dots as its hint,
  and it is sent only once a new one is typed. Test's answer is one 12 grey
  line under the buttons, `Proxy works · 203.0.113.7 · Asia/Ho_Chi_Minh` or
  `Proxy is not reachable`, gone at the next proxy edit. Then rows, a 12 grey
  label in a 96 column and its control: `Time zone` (a field, `Auto` when
  empty), `Language`, `Screen` (three portrait sizes, `1080 × 1920` the
  default, as the panel is taller than wide, then five landscape ones,
  `1920 × 1080` first; a size only a newer computer offers is kept, last),
  `Human input` (a ticked square, as Worktree's, never a blue switch: blue is
  Save's, and the speed beside it, dimmed while off). `Advanced` (a quiet pill with a
  right chevron, down when open) holds `Device`, off by default, `GPU, CPU,
  memory` beside it in faint, and when on four fields for what to report.
  Save waits for a change and for every field to be valid. A failure is one
  12 grey line under the header: `Only its owner can open this browser`,
  `Reconnect this machine to open its browser`, `Update Harness on Mac
  Studio for this screen` when an older computer refuses a portrait screen,
  or for another save the machine refused, `Browser settings weren't saved.
  Check them and save again.`

## Share

Who may control a shared harness, in the Share dialog (`ShareHarnessDialog`,
`sharing/share_harness_dialog.dart`; gallery `share`). A shared tab's dialog
has none of it: its guests only view.

- **Permission** (a form row under Options, after `Invite for`). `Can view`,
  the default, or `Can control`, for the next invitations; its chooser lists
  both, the current one ticked. Absent while the link is public: a link only
  views.
- **What control hands over** (`SharePermissionNotice`). `They type into your
  own Claude Code login.` in 13 amber (`AppPalette.warn`), the agent's product
  name in it (`Claude Code`, `Codex`, else the engine's label, `agent` when
  unknown). Shown only while Permission is `Can control`: under that row,
  under its chooser and under People's `Invited for …` line.
- **After Add people.** `1 person can now control this harness.` (`3 people
  can now …`), counting the rows the daemon answered `Can control`; else
  `1 person now has view-only access.` A changed row says `Access updated.`
  Either says first when a row could not be shared or waits for the
  connection.
- **A person's row** (People). The email, then one 13 grey line, `Can view` or
  `Can control` and `· Until 1/15/2027` (`Watching now · Can control` while
  they watch). Under it, in order: `Permission` with the row's value and a
  down chevron, which opens the row's menu, `Can view` and `Can control`, the
  current one on the menu's quiet fill; a choice invites that email again
  with no days, so the expiry stays. Only on a row whose daemon reports its
  permission (an older one does not). Then `History`, on an unexpired
  `Can control` row and on any row with spans, its chevron up while open.
  Then the red `Remove <email>`.
- **An expired row.** `Expired · add again to renew` in amber, `History` when
  it has spans, and `Remove`; no `Permission`: adding it again renews it.
- **History** (`ShareControlHistoryList`, `sharing/share_control_history.dart`).
  Under its row while open, newest first, one 12 grey line a span with
  tabular figures: `Took control 14:02 – 14:30 · Taken by MacBook Pro`,
  `– now` while it is held, the date first (`12/8 Took control …`) for an
  earlier day. The end is `Taken by <device>`, `Released`, `Disconnected`,
  `Removed`, `Expired` or `Owner offline`. It reads again with the list every
  5 s while open. An empty list shows nothing.
- **A removed row.** Listed while its history is kept (30 days after the
  invitation ends): the email, `Removed` in grey, and only `History`. People's count
  and the pane's share badge leave it out.
- **The people note.** `Viewers can comment; they cannot control your
  agent.` under the rows, only while no unexpired row is `Can control`.

The gallery draws Permission at `Can view`, then at `Can control` with its
notice, then People with a `Can control` row, its History open on three
spans, and a removed row.

## Clone pane

A start from a GitHub repository (`ClonePaneView`, `widgets/clone_pane_view.dart`;
gallery `clone-pane`; #5664) gets its tile at once: Start closes New Harness and
the box, and the tile stands where the agent will be, with the repository's
name (`big-repo`) and the machine in its header. Every machine clones its own,
this computer included. The rest of the app is used while it clones.

- One line in body type, centered, at most 320 points wide: `Cloning
  owner/big-repo`; `Waiting to clone owner/big-repo` while other clones run
  first; `Starting Claude Code` once the clone is done.
- Under it, the bar (determinate from the machine's percent while receiving and
  resolving, else indeterminate; nothing while waiting, a still spinner once
  done) and one line in metadata type with tabular figures: `48% · 1.3 GB · 2m
  left`, `Resolving · 92%`, `Checking out · 1.4 GB`, `2 ahead` or `Next`. Bytes
  in decimal GB and MB; time left in whole minutes, `1h 5m left` past an hour.
  The bar moves only on a new answer, at most once a second.
- **Cancel** (neutral) while it clones; the tile's × is the same Cancel, with no
  confirmation. The tile goes once the machine says the start ended, from here or
  from anywhere else. A machine whose Harness is older shows no numbers and no
  Cancel; its × just closes the tile, as it does when the machine is offline or
  never answers the Cancel.
- Failed: the failure line in place of the line above, two short sentences at
  most (`No access to owner/big-repo on Studio.`, `Could not reach GitHub from
  Studio. Check the connection, then retry.`), then **Choose folder** (neutral)
  and **Retry** (blue). Retry starts again in the same tile on the computer that
  pressed Start, on the account in use by then (`Work's folder is gone. Choose
  another account.` in place of the line while that can't be); elsewhere, and after a restart, it opens New Harness on the same
  machine, repository and agent, and the tile goes once that starts. Choose
  folder closes it and opens New Harness on Existing folder, with the same
  machine and agent.
- The tile is the tab's, on the desk: every computer showing the tab has it at
  the same place, with the same line, numbers and Cancel, and the agent fills it
  there too. Only the computer that pressed Start opens it and brings it to
  front; elsewhere it arrives without moving the person's tab or focus.
- A restart brings the tile back from the desk and asks the machine how its
  start went; a start the machine no longer knows reads `This start is no
  longer on Studio.` with Retry. One it cannot say the outcome of (its Harness
  restarted meanwhile) reads `Lost track of this start on Studio. It may be
  running there.` with Retry, once its clone is over. Either stays on every
  screen until someone presses Retry or closes it. Tiles are within the desk's 128 per tab, and a
  window follows at most 19 at once (a tile past them shows its line alone,
  with Cancel, until one ends).
- **On the phone** the tile is a row of its tab in Find, at its place among the
  tab's harnesses: line 1 the tile's line with `Cancel` at its end, line 2 the
  numbers in metadata type, then a 2-point bar (green on the dim rule) while it
  clones. Failed: the repository on line 1, the failure line in red under it, on
  up to 3 lines so it reads whole (other rows keep one), and `Close` at the end
  of line 1, which takes the tile off the desk. `Close` stands in for `Cancel`
  too while the machine is offline or has not answered one. No Retry or Choose folder
  there: a start on the phone is its New page. The row becomes the agent's row
  once the agent is made.

## Offline tile

A tile whose computer can't be reached says why, from the one fact the app
has for it (`machineReach`, `lib/state/machine_reach.dart`, #6188). Every
sentence about it lives in that file: the tile, its large card, the retained
screen's notice, New Harness, the viewer page and the accounts lines read it
there. The first cause that holds wins, and while this computer
is the cause nothing is said about the others.

- **This computer's own Harness isn't running** (its daemon is down): `Harness
  is not running on this computer.` The large card is headed `Harness is
  offline`, with the `harness start` row, `Checking…` and Retry now. The other
  computers' tiles say the same: the cause is here.
- **This computer's own link is down** (its daemon's `/api/status` says no
  link, for 5 s): the other computers' tiles read `This computer is offline.
  Reconnecting…`. The large card is headed `This computer is offline`, then
  the agent's name, and a spinner with `Reconnecting…`: no command, no Retry,
  no other computer's name. This computer's own tiles go on as they are; its agents work without a
  link. No other computer is asked about while it lasts.
- **Another computer doesn't answer**: `<computer> is offline.` The large card
  is headed `<computer> is offline`, then the agent's name, `It may be asleep,
  have no internet, or not be running Harness. This tile comes back by
  itself.`, `To start Harness there:` in the same quiet text over the
  `harness start` row, and a spinner with `Checking…` beside
  Retry now. `Checking…` names no interval: it asks at 5, 10, 20 and then every
  30 s, the first at the hold's end when there is one. A card whose tab knows no name for its agent has no line under its
  heading. Retry now asks at once, also during a wait, and the waits go on from
  it; a second press while it asks starts nothing.
- **The hold.** A drop of another computer's socket, of this computer's own
  link, and one agent list that times out each get 5 s
  (`AppNotifier.reachHold`, the first retry) before any tile changes: a drop
  back by then changes nothing, not even the activity mark. When a socket's
  hold ends this computer's own link is read once from its daemon first, so a
  drop here never reads as another computer being off; then the account's
  machine list, one read for every computer whose hold ends with it. Listed
  online, its socket is woken and the tile waits 5 s more for it, saying
  nothing; listed offline, or not back by then, it says `<computer> is
  offline.` A list that has not answered 5 s after the hold ends counts as
  failed and the tile says so; a late one that lists it online still wakes its
  socket, and the tile comes back when it connects. A hold still running when this computer's link comes back starts
  over from then. When this computer's link is back, the tiles it left
  unreached go on reading `This computer is offline. Reconnecting…` until their
  socket connects, and say `<computer> is offline.` only if it has not 5 s
  later; a link down again by then reads `This computer is offline` again at
  once.
- **Its name.** An empty tile is titled with its agent's name as this computer
  last knew it, kept in this computer's layout file only (never in the desk),
  and the computer's name only without one. Another account's harness shows
  no more than it did. A tile with its last screen keeps it, under `Offline`
  and the same sentence with `Retained output is read only.`
- The tile comes back by itself, with no click, and the keyboard stays where
  it was.
- **Keys in the gap** (#6196). Nothing typed or pasted into a terminal while it
  can't take input is kept or sent later: a question may have opened meanwhile,
  and a held Enter would answer it. The first key says so once, in the header's
  status pill, in the danger color. While the terminal is still away the pill
  keeps its state beside it: `Not sent · connecting`, `Not sent · restoring`,
  `Not sent · reconnect` or `Not sent · take control`, so away and back never
  look the same. Pressed, it does what that state's own pill does: reconnect,
  or take control; while connecting or restoring there is nothing to press.
  Back, it is `Not sent` alone. Its tooltip: `What you typed while the link was
  down wasn't sent.`, then the state's own words (the error, or who controls
  the terminal). It goes when anything of the person's is sent: a key, a paste,
  a composer message, a file. A click or a focus change is not a key and says
  nothing. Keys typed before the drop but not yet sent count the same. In a
  narrow pane the pill is its icon, as every state's is, with the words in its
  tooltip: the agent's name keeps the room it had. Each such gap writes one
  `terminal` log line with its length, no content. A composer message the
  link took as it was sent stays in the field, `Not sent` at its right end in
  the same color, and is never sent by itself; an edit makes it a new message
  and takes the mark away. Gallery `keys-not-sent`.
- **A paste a key drops** (#6256). On a Mac a paste waits while the app that
  owns the clipboard is late, or for up to 5 s while its picture is on its
  way, and what is typed meanwhile waits behind it. Esc and Ctrl-C never wait:
  they go at once and drop all that waits, and the pane says so once, however
  many pastes waited: `Not pasted. Paste it again.` while what it held is not
  known yet, `Picture not sent. Paste it again.` once a picture was among
  them. What was typed behind it goes up to the first Enter, so no half line
  is sent; from that Enter on, none of it goes. Past 5 s a picture holds back
  only Enter, which says `Not sent: the picture is still on its way.`, so by
  then the words have gone. Nothing waiting, nothing said; the upload's own
  Cancel is the person's choice and says nothing either.

## A computer that can't be opened

Its page (`widgets/link_machine_screen.dart`) says why and what to do; it never
asks for that computer's password. The words live in one place, `linkWords` in
`state/account_devices.dart`:

| Case | Words | Buttons |
|---|---|---|
| Held back | `<computer> needs a new sign-in` · `Its access was removed by <device>, a device you haven’t confirmed. Check your devices, then remove <computer> and sign in on it again.` (no name: `by a device you haven’t confirmed`; another key: `Another key holds <computer>’s place on your account. …`). On its key’s own page, where **Remove** takes that key alone: `… remove <computer> in Machines and …`; another key: `… then remove that key.` | **Your devices**, **Remove** |
| Removed | `<computer> was removed from your account. Sign in to Harness on it again, or remove it here.` | **Remove** |
| Answers with another key | `<computer> answers with another code. Look on <computer>: it says what to do.` · `In Tim on <computer>: Machines. Without Tim, run there: harness devices list` | **Try again** |
| Refuses | `<computer> doesn’t let this computer in. Look on <computer>: it says what to do.` · `In Tim on <computer>: Machines, <this computer>. Without Tim, run there: harness devices list` · `Nothing there? Try again in a minute.` | **Try again** |
| List to review, or full | the list's own sentence | **Your devices** |
| No reason, or one not known here | `Can’t reach <computer> yet. Check that it is signed in to your account.` | **Try again** |
| Shared with this account, whatever the reason | `Can’t reach <computer> yet.` | none |

- One rule, `AppNotifier.whyNotOpened`, answers the words and the buttons for
  every page about a computer: Machines, a tile and its **Details**, and the
  dialog a row of History opens. All say the same of the same computer, after a
  failed removal too. In Machines, **Your devices** is the page itself. History's
  dialog adds the device's facts, and **Remove** for whatever is still on the
  list. An app, a phone, or a computer with no record left keeps History's own
  words (`This device is no longer on your account.`). Of one that is only off
  there is nothing to do: its state alone (`Not connected · Offline`), with no
  button, not even **Try again**: it is tried again by itself. A list to review,
  or full, is said of one that is off as well.
- Removed whole from here while its record stays, a computer is the removed one at
  once (`MachineState.removedHere`), whatever is said of it meanwhile, until the
  record is gone, a key of it is on the list again, or it lets this computer in.
  Nobody else is blamed for it. A removal confirmed only later counts as well,
  unless the list had another change first: then it was somebody else's. It never
  counts for one that is signed in again, still connected, or this computer.
- The first button is the main one and has the keyboard, but never a **Remove**:
  then **Close** has it. As a dialog the page ends with **Close**; Escape closes
  it. It closes by itself once the computer can be opened, but not under its open
  question, nor while it says what became of a removal; a failure said while it
  couldn't be opened goes once it can. **Your
  devices** opens Machines. **Try again** has the daemon really dial; the retries
  that run by themselves wait out the last refusal.
- A name in the words, a computer's or a device's, is plain text, one line, 40
  letters at most. A computer goes by the name in its page's title, never by the
  host name on the list of devices.
- Every page of it follows by itself: let in while one is open, its words and
  buttons go, and `New` and **It's mine** come where they apply.
- Held back leads whatever Tim itself was told, also before it was dialled or
  while it is off; only a full account comes before it.
- A tile says what Tim itself was told: it doesn't read the list. Its **Details**
  opens the page, which does.
- One line, where that is all there is room for: the title, else the text; of a
  removed computer `<computer> was removed from your account.` In a tile it is a
  band over the last screen, which stays, or in the middle of an empty tile.
  **Details** opens the page, and is there only when the page has something to do;
  **Your devices** goes straight to the list. No tile closes by itself.
- Where a word or two is all there is room for (a row, a menu, a chip):
  `Not connected`, everywhere (`notConnected`). One that is off as well says so
  after it, in a row, on its page and in a tile (`MachineState.outOfReach`):
  `Not connected · Offline`; under the words that is `Offline`. Where one
  word is all there is room for, it is `Offline`.
- In Machines that line stands in place of the computer's status, then its state
  (`Offline · New`), then the rest of the words, with no gap and nothing twice. So
  what to do is read beside the buttons in the smallest window (800x600), also
  under this computer's own notices, which scroll in what a small window has left.
  Of a removed computer the state is `Removed` (`Removed · Offline`), and its words
  stand whole under that. The page is beside the list from a 740-wide panel on.
- **Try again** and **Remove** are among its actions there, **Try again** also when
  one that gave a reason is said to be off; one held back has no It's mine. A removed one has
  **Remove** alone: no Rename, no Share, by keyboard and in the row's Actions too.
- **Remove** asks once, in the same words wherever a computer is removed
  (`removeComputerQuestion`): `Remove <computer>?` · `It leaves your tabs and
  shares. To use it again, sign in to Harness on <computer> itself. When it’s
  back, compare its code.` · **Cancel**, **Remove**. Cancel has the keyboard;
  Return never presses Remove. The list of devices is read anew at each press;
  the computer's key goes first, then its record. Nothing goes, and it is said,
  when the list can't be read or was never read (`Couldn’t read your devices.
  Nothing was removed.`), when it is frozen and has no key for that computer
  (`Your device list needs a review. Nothing was removed.`), and when it is this
  computer (`<computer> is this computer. Nothing was removed.`): the question
  stays and says it. A record that is gone already is removed. Any other failure, of the key or of the record, reads
  `Couldn’t remove <computer>. Try again.`, once: the question closes and the page
  says it (in Machines above the list), with **Remove** still there. What failed
  goes to the log, as a code or a status alone.
- On a key's own page (Device history), a computer's key always goes alone
  (`removeKeyQuestion`): `Remove this key?` · `Only this key goes. If <computer>
  still uses it, <computer> is signed out.`, and with the computer in Machines
  `To remove the whole computer, use Machines.` · **Cancel**, **Remove**. The
  computer's record, tabs and shares stay. The page of a key that is gone removes
  the record it left, and has no **Remove** while its computer has another key;
  Machines has. With a key of the computer listed by the time that is pressed,
  nothing goes: `<computer> is on your account. Nothing was removed.`

## Phone

The phone app speaks the same language at a thumb's scale. It uses the same
role names in `mobile/lib/shared/theme` (`AppType`, `AppPalette`, `AppSurface`,
`AppControl`, `AppMenu`, `AppCard`) with the sizes below. A role keeps its
meaning, color and weight on both; only the size changes, and only where this
section says so. Every other rule in this document holds on the phone.

| Role | Desktop | Phone |
| --- | --- | --- |
| Display (`AppType.display`) | 28, semibold | 34, semibold |
| Page title (`AppType.title`) | 20, semibold | 22, semibold |
| Heading (`AppType.heading`) | 17, semibold | 17, semibold |
| Body and control (`AppType.body`, `AppType.label`) | 13 | 17 |
| Metadata (`AppType.caption`) | 12 | 13 |
| Code (`AppType.mono`, `monoLabel`, `monoMeta`) | 13 / 12 / 11 | 13 / 12 / 11 |
| Touch target | 32 icon, 28 compact | 44 (`minTouchTarget`) |
| Icon beside text / standalone | 16 / 20 | 20 / 24 |
| Screen side inset | 24 (dialog content) | 16 |
| Spacing scale | 4, 8, 12, 16, 24 | 4, 8, 12, 16, 24 |
| Field / row / pane radius | 10 | 10 |
| Card / inset tile radius | 12 / 8 | 12 / 8 |
| Popover and menu radius | 16 | 16 |
| Dialog radius | 20 | 20 |
| Action buttons | capsule | capsule |

Every independently tappable control reaches 44 points. A control drawn
smaller, such as a 32-point icon button in a header, keeps its drawn size and
extends its hit area with `TouchTarget` rather than growing the row around it.
Themed buttons and icon buttons reach 44 on their own: they are drawn at their
usual size, but their layout box is 44 tall, so a row holding one is at least 44.
A screen's own primary action is drawn 44 points tall.

Deliberate differences from Desktop, and only these:

- Type, touch target, icon and side-inset sizes, as in the table.
- No hover state and no hand cursor. Press feedback replaces hover; focus
  outlines appear only with a hardware keyboard.
- The terminal keeps its own font, size and palette, as on Desktop.
- Bottom sheets, which Desktop does not have, round their top corners at the
  card radius (12).
- An agent row's status line says a named state (`Agent.namedState`) in the
  attention tone in place of what the agent is doing, below only Waiting for
  you, where Desktop puts it in a pane note.

**Close warning** (#5704): the phone's closes that stop an agent that started
harnesses (Stop, Stop after task, Delete, Change agent, the restart under
another permission mode) open a sheet (`phoneSheetRoute`) with the Desktop
dialog's lines, each computer named by its name (the phone is none of them),
and the same three actions: Close all (danger), Only <name>, Cancel. A long
name in Only is cut with an ellipsis, so its row stays one line.

**Phone voice** (`mobile/lib/phone/voice_bar_line.dart`, #5803): no words
show while a take is spoken; the mic's face says what it is doing (green with
its halo while it records, busy while it is heard or heard again). A line in
the meta size shows only when something went wrong: above the mic on the
terminal page, above the field on the new-agent page and over Chat's composer.
`trying again · audio is kept` during the second try, and while an upload that
failed is sent again by itself. A kept take, its mic on the retry face, reads
`audio is kept · tap the mic to send` in red, or `offline · tap the mic to
send`, `slow connection · tap the mic to send` or `take interrupted · tap the
mic to send` in yellow; a tap sends it, a swipe down deletes it (VoiceOver:
Delete). Chat's mic and the new-agent field's mic do the same, as does Find's
with a take said into it, without the swipe; a field's mic draws the retry
arrow then. While something said to an agent is in hand, Find has no mic, and
its keyboard leaves that take alone. `no words heard`, `no sound from the mic ·
check its input`, `take lost · nothing was sent` and the limits' lines keep
nothing. A swipe down while it records drops the take with no line. Opening
another agent keeps a take with the backend, a kept one and words not sent for
the agent they were said to; its mic shows them when it is opened again.

**Phone message line** (`ChatFlash`, #6057): the Desktop's Message line, in the
meta size, red for one that didn't go and faint for one that waits, never cut.
In Chat it is at the transcript's foot, over the voice line, and the text is
back in the composer. With the keyboard up the composer shows two lines of that
text while the line stands, and a line taller than the room under the title
scrolls, its end in sight. Where a picture or a file added with `+` did not come
back too, it ends `The picture may still be in the agent's prompt. Check before
adding it again.` (or `The file …`). The terminal view has no composer: the line is above the mic,
after the voice's own line and before a question's. While text is back there,
the mic has its retry face; a tap sends it again, a swipe down deletes it.
Where Chat shows a waiting message's bubble, the line never says only that it
waits (`Waiting to send`, `2 messages waiting`): the bubble does, under Phone
chat's waiting message. The line says why one waits, and that one waits which
has no bubble: sent while a question is open, or while the chat's lines are
being read or couldn't be. A `/` or `!` command has none either: the line says
only why it waits. The terminal view, which has no bubbles, says all of it.

**Phone chat's model chip** (`mobile/lib/chat/chat_composer.dart`, #6271): the
model by the pane header's rule, never `Auto`: alone where the model is its engine's
own family (a Claude model on Claude Code, a GPT one on Codex: `Opus 5.6 · High`),
after the engine's word anywhere else, a local model too (`OpenCode Big Pickle`,
`Claude Qwen-35B`); with no model named, the engine (`Claude`). A local model's name or
OpenCode's footer that a model id's bound refuses counts as no name. The Model
sheet it opens names the same model under its Model heading, and nothing there
when none is named. Short of room, with Bold Text too, the effort goes first, then
the name is cut at its end, so the engine's word stays; VoiceOver and TalkBack read
the whole label. Pictures:
`mobile/test/chat/chat_model_label_test.dart` with `HARNESS_PHONE_PICTURES`.

**Phone chat's waiting message** (`mobile/lib/chat/chat_view.dart`, #6149): a
message the agent hasn't read yet stands at the chat's foot, under `Working…`,
as the person's own bubble with `Waiting` under its right edge, in the meta size
and the secondary color, never cut. Several stand in the order sent. Read, it
takes its place in the conversation, without `Waiting`. Codex, at Stop, puts it
back in its own prompt: the line over the box says so, its words are not put in
the message box too, and the bubble keeps its place, without `Waiting`, while
that line stands. Both go at the next send, at Enter in that terminal, at the
agent's next turn, once the message is in the conversation, and as the app
closes. Codex ended or started again has nothing in its prompt: what it had not
read is back in the message box, under the same line as below. Of any other
agent, words in its prompt may be someone else's: the message's are back in the
box, under `This may not have been sent. Check the agent first.` Only a long
one's `Show more` can be pressed. A message says its wait in one place: while
the line over the message box gives its reason, the bubble has no `Waiting`.
While one stands, `Stopped after 12s` is left out: the message is the next turn.
A screen reader hears the words and `Waiting` as one item, and `Waiting` as it
comes; without `Waiting`, the words alone. Only the phone that sent a message
shows it waiting. It alone knows of it until the agent reads it: another phone
shows the message from then on, and the Desktop's terminal shows the agent's own
queue.

**Phone chat's place** (`mobile/lib/chat/chat_place.dart`, #6101): at the end,
within 16 points of it, the chat follows what arrives. Anywhere else the lines
being read stand still on the glass, whatever is added, grows, is let go of or
is read again, and when the question card, a line or a taller message box takes
room under them. Only the keyboard moves them: the last line over the message
box stays the last one. A round ↓ (`Jump to latest` to a screen reader), 44
points, stands at the bottom right over the conversation while the reader is
not at the end; a tap goes to the end and follows again, as does a send that
went. A tap that opens or folds something keeps what is over it where it is, at
the end too, and what opens comes under it (#6163). `Show less` stands at the
foot of a long message, so there the foot stays. As a second tool joins a
command that stands open alone, the command's text stays and the row of their
run comes over it. A long message that waits, read by the agent while the reader
is in the middle of it, stands folded at the end, and the chat goes there. So it
does where more than five pages were missed: they take the place of all it had,
the rows being read with it (#6179). Where the whole chat fits the screen its
end wins: no blank room is made under it. While the room over the oldest row is
in sight, the page before it is read by itself, five in a row at most until the
reader scrolls, and none once the chat holds 750 messages and tools; a page that
failed is asked for again only by a scroll. The spinner there turns only while a
page is being read, and its room stays.

**Phone chat's tools** (`mobile/lib/chat/chat_run.dart`, #6101, #6163): the
tools between two messages are one row, folded: `Edited 2 files, ran 9 commands`
after New harness's Terminal icon, and a chevron. It says what changed files
first, then `ran`, `read`, `searched` and `used 2 tools`; a file counts once.
`· 1 failed` stands behind it, never cut and never in red. While the agent works
and the run is the newest thing in the chat, the row says its newest step with
that step's mark. Open, each tool is a line under the row, 36 points high. A
tool alone is a line with no row over it. A tap on a line shows all the tool was
given, in the small code type under it, with 8 points more room under than over
it: it belongs to its own line. In the line itself then stands what the agent
says of the tool, whole, else the tool's name alone. The row, and a tool alone, is drawn 32 points
high; a touch reaches 6 points over and under it, so 44. The words are in the
meta size and the secondary color, what a tool was given in the small code type;
in a line its name is semibold in the text color. A tool's line starts with a
14-point mark: a spinner while it runs or waits for permission, a check mark
once it went well, an x once it failed, the x and its words in red, and a small
dot where the conversation went on and the phone was not told how it went. A
screen reader hears `Failed` and `Running`. Once the turn is over the chat on
the screen reads its newest page again, and the dot becomes what it was. Not
where that page would hold more than 100 tools.

**Phone chat's long message** (`mobile/lib/chat/chat_view.dart`, #6163): a
message of the person's longer than 8 lines shows 8 and `Show more`, a text
button under its words in the bubble; open, `Show less`. One that waits does
too. A finger on it moves the chat, never the words in it. Select all, then
Copy, gives the whole message, folded or not. An agent's answer never folds.

**Phone chat's teammate message** (`mobile/lib/chat/chat_view.dart`, #6168): a
message Harness typed into the agent from a teammate stands on the left, in the
person's bubble's ground and corners, with 48 points free on its right; the
right side is the person's alone. Over it, aligned with its words, the sender's
name as its tab names it (`Builder03`), in the meta size and the secondary
color, one line, cut at its end. Two senders named alike but for their id's end
are named whole (`Builder03-c484`). A sender of another account says so after
its name, as its head does: `Leader01 · Bob's account`. The name gives way, the
account never: where both don't fit, the account stands on a line of its own,
and only one too long for two lines is cut, at its end. Its head line is gone:
no id, engine or computer. One that only informs looks the same; two in one turn
are two, each with its name. It folds as a long message of the person's does,
and a long press gives the system's own bar, Copy and Select all of its words
without the head, under one quiet line of the chat's: whose it is in its head's
words, `Builder03-c484 · Claude Code · MacbookPro`, its account where it is
another's, in the meta size and the secondary color on the bar's ground, no
button. The name is never cut there: the line takes a second row and a third
before it cuts its end, and with the bar it stays on the screen, over the words
where they fit, else under them, never past the top, the keyboard or the sides.
A screen reader hears the name line, then the words, as one item, `Show more` as
a button of its own, and the menu's line as words before Copy.
Only the computer's word makes a row one: the row's text must be what it typed
under that id into this agent. Until it has said, a row with a head stands where
a teammate's does, its words without the head and its name's line empty at its
height, unheard by a screen reader; the answer fills the name in and nothing
moves. The same head typed by anybody goes to the right, head and all, once the
computer says no. A guest's view, and a computer that can't say (an older one)
or doesn't within 5 seconds, leave the row the person's, head and all, from its
first frame. One that didn't in time is asked again on a new line, or once it is
off and on again; until it says otherwise the row stays where it is. A line
lost, the app put away or the computer off before the answer is no word: the row
waits on the left, and is asked of once more when the computer is in reach.

**Phone chat's code** (`mobile/lib/chat/chat_code.dart`, #6163): a code block in
an answer has one ground, `AppSurface.wellFill`, at radius 8. Its head says the
language the agent named, else `Code`, in the meta size and the secondary color,
and has two icon buttons of 44 points: Wrap and Copy. A long line scrolls
sideways; Wrap breaks the lines of that block alone, and its icon is in the text
color while it is on. Copy gives the code alone and is a check mark for 2
seconds; a screen reader hears `Copied`.

**Phone chat's work** (`mobile/lib/chat/chat_view.dart`, #6134): `Working…`, the
typing dots and Stop show from the start of a turn the phone heard to its end,
through a long quiet tool or a question. The computer's word that the agent is
idle ends it too, as after a cancel from another app. Of any other, as in a chat
opened in the middle of a turn or once the computer was out of reach, they show
while the lists say the agent works. `Working… 12s` counts, and `Worked for 12s`
follows, only for a turn the phone heard begin, with the computer in reach
since. The line is in the secondary color, as `Waiting` is. Stop, or Interrupt
in the agent's menu, pressed again within a second does nothing: two Escs that
close open Claude Code's Rewind. While the chat isn't up to date, `Working…`, the
dots and `Worked for 12s` stay as they stood and count no further; once it is,
they say what is true. Stop doesn't wait for that. With the line to the computer
lost, and on a new one, it stands until the computer has said who works, and for
12 seconds without a word at most.

**Phone chat's way back** (`mobile/lib/chat/chat_view.dart`, #6179): back in the
app, or on a new line to the computer, the chat reads by itself what it missed.
Once it fell behind and hasn't been up to date for a second, with the app in
sight, under a system sheet too, `Reconnecting…` stands over its lower edge,
right over the message box, and goes the moment it is. In the meta size and the
secondary color, as `Waiting` is, at the chat's own margin and on its own
ground. At the end it takes the room under the last row, so no row moves as it
comes or goes, and the work line and the dots give way to it but keep their
room. A tool that ran has the dot of one that wasn't told how it went, and turns
no more; the spinner in the message box stays with Stop, which doesn't wait. The
line is no button, and ↓ stays on top. A screen reader hears it once each time.
It stays while the reads fail, until a later one lands. The first read has its
spinner instead, a computer that is locked, or that the account says is off too,
its own words, and another account's agent no such line. The
terminal's blur and spinner are not there under the chat.

**Phone chat's question** (`mobile/lib/chat/chat_view.dart`, #6101): the
agent's question is no row of the conversation. Its card stands under it, right
over the message box and its lines, at the card radius (12), and takes only as
much as it needs, at most two thirds of the room between the title and the
message box, half while the keyboard is up (#6249): at 6.1 and 6.9 inches and
the normal text size a plain permission's answers all show, and the
conversation's last lines stay above it. Its way to the terminal and a line of
its words keep their room on the smallest phone too. An answer of two lines
grows its button and keeps the room over and under its words that a one-line
answer has, and the space between every two answers is the same; each is
pressed across 44 points. Where they don't all fit, the fold goes through an
answer, never between two, and the answer above it stands clear of the fade,
so its first tap answers. The card shows at its height from its first frame. Its answers come after its
text in the same scroll, so a command is passed whole before its Yes, its rows
one under the other as the agent draws them. Text and answers that fit show
whole. While something is below, the edge the card is cut at fades out under a
small chevron and its scrollbar shows, without a touch. An answer is pressed
only where its whole button stands above the fade: any other tap there scrolls
the card on, and a screen reader, which says each answer whole, presses it
anywhere. Each question opens at its top; one answered elsewhere leaves.
A card the phone can't be sure is whole says so first, `Not the whole command`
(`Not the whole question` for a plain one), and has no answers, only `Answer in
terminal`; a spoken answer presses nothing there. An MCP server's words stand
over its `Accept`. An answer is pressed only while the terminal still asks what
the card says, and once: for 2 seconds a second tap does nothing. One spoken is
for the question that stood as the mic was let go of. An answer shows the
computer's words where its answers are the screen's (#6254); otherwise the
screen's, and one whose next line may be its own ends in `…`, pressed by its
number all the same; two of those that read alike have only `Answer in
terminal`. A question with boxes to tick shows its words and `Answer in
terminal`. Where the agent asks and the phone can't read what, the card says
the computer's question, or `Needs you` without one, with the same button: a
second after the computer says so, or 10 while the terminal has no screen yet or
after a card of the same question went. A screen reader hears each of these as
it comes, `Not the whole command` first.
Where the computer sends its own card of a command it waits on (#6150), that
card stands in this one's place: the words and rows the computer sent,
`Not the whole command` first when it doesn't hold all of it, and then only the
rows it leaves to the phone (`No`). An answer goes through the computer, which
types it only into the dialog the card was drawn for; what it says of one it
didn't type stays on the card, and one that went in takes no other. `Answer in
terminal` stands under the card's scroll, in sight however long the command.
A card stands over a lost line until the next one says which questions are open
(#6179); an answer pressed meanwhile isn't kept, and the card says
`Not sent. Try again.`

**Phone chat's pictures** (`mobile/lib/chat/chat_attached.dart`, #6162): what
`+` adds stands in the message box at once, over the words: one row for pictures
and files, in the order added, 8 points apart, that scrolls sideways. A picture
is 56 points square with the control radius. A file is a card as high, on the
recess ground: a paper clip, and the name on at most two lines of the caption
size, cut in its middle so that its ending shows. The box grows by that row and
by what is said under it; the words keep as many lines as there is room for, the
line with the cursor always in view, and the `/` list gives way to the box. The
newest is in view, and one that fails comes into view; once nothing is on its
way any more, a `Not sent` that is out of view comes back, as Send goes without
it, and so it does in a chat opened or come back to. A row under a finger waits
for it to let go. On its way, one is dimmed with a spinner in its middle, a
file's in the clip's place. There, it has no words: it goes with this message.
That it surely never went is said by `Not sent` under it in the danger color and
the try-again arrow where the spinner stood; a tap sends it again. Where nobody
can say, it is dimmed without an arrow, and under the row stands `The picture
may still be in the agent's prompt. Check before adding it again.` (or `The file
…`). These two alone have a cross, a round button of 20 points on the top right
corner with the look of ↓, which takes one out of the box and nothing else. Its
touch area of 44 points keeps a place of its own in the row: it reaches 12
points in over its own picture and lies over no other, so the next one stands 32
points off. One sent again keeps all of its room while it is in the box, so that
nothing slides under a finger; and for half a second after a tap, one that moved
or changed takes no other. A tap on a picture that isn't `Not sent` opens it
large; a file has no page. Send pressed while one is on its way turns until that
is there, then the words go; where it fails they stay, and Send pressed again
sends them alone. Typing, `+` or leaving the chat takes that press back. A
screen reader hears `Try again`, `Remove` and `Waiting to send`, and what fails
as it fails. The words stand in the box itself, with no frame or ground of the
field's own, their left edge under the pictures'. The phone's elements are not
in the gallery above: `mobile/test/chat/chat_attached_shots_test.dart` draws
these states, light and dark, on the smallest phone with its keyboard up, and
one not sent and the files at the largest text too.

**Phone chat's keyboard** (`mobile/lib/phone/terminal_page.dart`, #6101): opens
only at a tap on the message box, never for a question, a first task, words that
came back, a sheet that closes or the return from another app. It closes at a
drag or a tap on the conversation and after a send that went; after one that
didn't, it stays with the words. That first tap still does its own work: a link
opens, an answer is given, ↓ goes to the end. A send answered late closes
nothing and moves nothing once the person has gone on in the chat. In the first
session the chat's mic records, and what is said or typed replaces the task that
stands ready in the agent's prompt; only the terminal's mic sends that task.

**Phone chat's terminal** (`mobile/lib/phone/terminal_page.dart`, #6210): a chat
reads, sends, answers and stops without taking the computer's terminal, whose
tile stays as it is. A picture, a file, the permission mode, Clear prompt, a
first session's ready task and an answer one tap can't give take it for that
moment; the phone lets go once that is done, fails or the app goes away. Show
terminal takes it for as long as the terminal shows. On a computer that doesn't
say it may (`chatWatches`), the chat takes it as before. Nothing in the chat
shows the difference.

**Phone chat's look** (`mobile/lib/terminal/terminal_look.dart`, #6151): while
an agent shows as chat its whole page has the app's look, light or dark: the
conversation, the message box and its keyboard, the header with the shared bar,
the lines and cards over the message box, and the phone's status bar. Showing
its terminal, the page is the terminal's: dark whenever Settings ▸ Appearance ▸
Theme is chosen, in a light app too. With App colors, or Theme on Dark, both
are the one palette; the header, the shared bar and the account's card then
have the terminal's ground over a chat too, and with it the colors chosen in
Settings ▸ Terminal.

**An open phone menu never moves its rows** (`showPhoneSheet`, `mobile/lib/phone/phone_sheet.dart`, #6277): a sheet
whose rows wait on an answer keeps the rows it opened with, where they stand; only a value at the end of a row fills in
or changes, on one line at any text size. A row that comes later is there the next time the sheet opens. A tap on one
whose action is gone by then closes the sheet and says `Rename isn't available now.`

**Phone agent's account** (`mobile/lib/phone/terminal_page.dart`,
`mobile/lib/accounts/agent_account_line.dart`, #5852): the phone has no
footer, so the agent page's menu has an `Account` row in its first card, its
value the account's name and what is used of its week (`Work · 37% used`; a
plan with no week `Work · Session 9% used`; while its account is Limited `Work · Limited`, one line with no reset), with a chevron. Only for the person's own Claude Code and Codex agents, never a shared agent's, one on a local
model or another engine's. It stands right under `Show chat` / `Show terminal`, the first row, from the first opening on
(#6347): with one account, before its computer's list is read, or with the computer out of reach. Only a computer
already known to run a Harness without accounts goes without it; one found so while the menu is open keeps the row
until the next opening (#6277). Its value is asked once as the menu opens (`accounts_list {agentId}`), never on a timer,
and is empty until it comes, with one account too (`System default · 37% used`); with no answer, or one that names no
account, it stays empty, with no spinner, and a tap opens Settings ▸ Accounts, which says what is so. For an agent on none
of the accounts (#6416) the tap opens its accounts, one or more, where it can leave its folder; else Settings ▸ Accounts
comes with a snack bar, `Can't tell which account this agent is on.` With one account a
tap opens Settings ▸ Accounts too, and a Codex agent's where its computer's list doesn't say its
Codex agents switch (#5982). Else it opens its accounts (`mobile/lib/phone/agent_accounts_sheet.dart`,
#5897): a sheet titled `Account`, `Claude Code · Mac Studio` (or `Codex · Mac Studio`) under it, one row
per account of the engine there with its usage line, the one it runs on saying
`In use`, then `All accounts`, the door to Settings ▸ Accounts. A tap on
another sends `accounts_switch {agentId, to}`, as the Models picker's `Switch
this pane`, once until it is answered; the agent page's account card then says
the rest (`Switches to Work when this turn ends`, or `once you answer`,
`Now`, `Cancel`, and under them `Stops everything it runs. Unsent text is lost.`). Those it
can't go on with are dimmed with the Accounts page's line
(`Sign in to see usage`, `Limited · resets …` where an agent stopped there, `Uses an API key`), as the
picker offers them no button. One Limited only by its reading says so and still switches (#6267). Where its background commands would stop, a
dialog asks first (`2 background commands will stop.`, `Switch anyway`, which
sends `mayEnd`); any other refusal is a snack bar with the Desktop's line.

**Phone usage in Accounts** (`mobile/lib/phone/accounts_page.dart`, #6278): the phone has no Usage page. Settings has one
`Accounts` row under the account, also with no computer and in the sample; its value is the account closest to its end
on the person's own computers, as its row says it: `Limited · resets in 2h` before any that runs, else the fullest week,
`26% used`, and nothing while nothing is read. A phone settings row's value takes all the width its title leaves, the
title whole first, so `Limited · resets in 3h 11m` is whole on a 390-point phone; a longer one ends in an ellipsis. The row stands at once and only its value fills in; a read that fails
keeps it, until its reset passes. A computer shared with the person never counts. A computer whose Harness is from before accounts has, in
place of its accounts, one quiet line per engine: `Claude Code: 40% used · resets in 3d 9h`, `Codex: Not signed in`,
its own reason it couldn't be read, or `No answer`; no row, switch or sheet, then `Update Harness on <computer>.` With
no computer of their own the page says `Link a computer to see its accounts.` The limit card's `Sign in`, the agent
menu's `Account` and its `All accounts` open the page at that computer's account, brought into view. A tap on a signed-in
account's row opens its sheet with its limits first, quiet lines in a card of their own over its actions that do
nothing at a tap (`showPhoneSheet`'s `details`): `5-hour limit`, `Week` and each model's week known as it opens
(`Fable week`), each `26% used · resets in 3h` or `Limited · resets in 3h`, nothing at the end while it isn't known,
never `0%`. They stand from the start, as the rows do (#6277): a later read fills their values in; a model's week first
read meanwhile is there next time. With a reading that has no 5-hour window as it opens there is no `5-hour limit` line;
before any reading it stands, empty. A row with nothing to do opens its sheet with its lines alone. The phone's picture
of it is `phone-account-sheet` (`HARNESS_PHONE_PICTURES`); the Desktop's gallery draws no phone sheet.

**Phone accounts** (`mobile/lib/phone/accounts_page.dart`,
`mobile/lib/accounts/sign_in_sheet.dart`, #5897): Settings ▸ Accounts adds,
signs in and removes as the Desktop's page does, in its words. Each engine's
heading on each computer has `Add account` at the right; while it adds, it
reads `Adding…` and nothing else on the page can be pressed, and a refusal
says why under it in red. A signed-out account's row has `Sign in` under its
name and usage; an account signed in on another computer only has a row of its
own, as the Desktop's: its name over `Sign in to <name> on <computer>`, read to
the end, and `Sign in` under them, which adds it there and signs it in. Under
the words, not at the row's right, each row's name reads whole on a small phone
at the largest text. A row's sheet has
`Sign in again` and, in a card of its own, red `Remove…`. The agent's limit
card has `Sign in`, which opens Accounts at that computer and begins a sign-in
only for an account another computer has. Every sign-in, the chat's System
default too, is one sheet on `phoneSheetRoute`, titled
`Sign in to <account> · <computer>` (`Add <engine> account · <computer>` while
one is added), with the Desktop panel's steps and words: `Opening the sign-in
page…`; `Sign in with your browser` with `Open again`, and `Copy link` but
for Codex's System default, which has no link to give; `Paste the code from
the page` with `Open page`, and `Copy link` beside it when there is a link;
`Open the page and enter this code`, the code on one line with `Copy` and
`Open page`; `Finishing…`, whose `Close` leaves it to the
computer; a failure's line with `Try again` and `Close`, or `Close` alone
where a second try from the phone ends the same (a removed account, `This
account is already added.`, `Update Tim on this phone.`, and Codex's System default whose redirect the phone
can't catch: `Couldn't sign in to Codex from this phone. Sign in on
<computer>.`). The page opens in the
in-app browser, and its redirect is caught on the phone, only with the page's
own `state`, or the sign-in goes by a code. Leaving the sheet by its veil, a
drag down or back is Cancel, except while it finishes. `Remove…` asks
(`confirmPhoneAction`), with the Desktop's words and its background commands line, and the
question stays open while it works:
`Removing…` with `Close`, then gone, or the refusal in red in it with
`Remove` to press again. Under a refusal, each agent that holds it is a row of its own, with
the Desktop's line and `Switch` (`Switching…` once pressed); what a removal left in the
account's folder is a quiet line under the engine's rows, as on the Desktop. Codex's `Sign in again` asks first (`This signs
<name> out until you finish.`), its mark and `Sign in` in the accent: it is no
danger. A question taller than the screen, at the largest text, scrolls.

**Phone new agent's Codex Account** (`mobile/lib/phone/new_agent_page.dart`,
`mobile/lib/core/codex_profiles.dart`, #5952): the Desktop's Account picker
(#5929) on the phone's New agent. Under Options, for Codex on the person's own
computer with no model picked, a `TtyFormRow` labelled `account`: the account
picked by its name, or with none the one Settings ▸ Accounts starts new agents
on, or `System default`. A tap opens `showNewAgentChooser`, titled `Account`:
`System default` first, then that computer's Codex accounts by name in the
Accounts page's order, `✓` on the current one. One nobody can use is greyed with
why (`Not signed in`, `Folder not found`) and takes no tap. One the person paused
says `Paused` under its name, and is picked as any other (#5904). No row and no line
shows a folder: each account's folder comes from that computer's
`codex_profiles_list` by the account's id, and goes only into Start's
`codexHome`. Under the row, in error ink: a pick signed out or removed since
(`Not signed in. Choose an account.`, `This account is unavailable. Choose an
account.`), where the button says `Choose an account` and opens the list; or
`Could not load accounts.` with `Try again`. A CLI that can't offer accounts
leaves `System default` alone, with `Update Harness CLI on <computer> to choose
an account.` as the row's note.

**Phone's automatic switch** (`mobile/lib/phone/accounts_page.dart`,
`mobile/lib/accounts/automatic_setting.dart`, #5897): the Desktop's `Switch accounts
automatically`, first on Settings ▸ Accounts, in its own group: a `SettingsRow` with
the same line, the amber `Beta` tag and the platform's own switch at the right, the
Desktop's second line in secondary ink, and the warning under it in warning ink after
a 14-point triangle mark. The same
`switch_accounts` experiment, read straight from the backend as the page comes in
front, on a pull, and at `desk_changed` while the page is open. A tap shows the new
state at once; a refused write turns it back, with the Desktop's words in error ink
and `Refresh`. Until it is read, and from a backend without it, nothing is drawn.
Each engine's heading says `Moving 3 agents` before its `Add account` while its
agents move on that computer, in secondary tabular figures, asked as on the Desktop.
An account's sheet has `Move all agents here` while agents run there on other accounts
(with `Limited · resets in 3h` as its value at the account's limit, dimmed only where an agent stopped there), and `Use
on Mac Studio` asks first as on the Desktop: the platform's alert, with the Desktop's
words and buttons, the last one filled (#5820). Under the account's row, `Moving · 7
left` with `Stop`; once it ends, `10 moved · 1 stayed` and a line for each that stayed,
`Builder03: Unsent text`, a lab's refusal as on the Desktop.

**Phone's Pause** (`mobile/lib/phone/accounts_page.dart`,
`mobile/lib/accounts/account_lines.dart`, #5904): as on the Desktop. A paused account's
row detail starts with `Paused`, before its usage. Its sheet has `Pause`,
or `Resume` once paused, after `Rename` and before `Sign in again`, for any account with a
key, System default's too. A tap shows it at once and goes back if refused, with why under the
computer's name in error ink: `Update Harness on <computer>.` where that computer knows
no `Pause`. An agent's line says `<from> hit its limit (resets T) · Others are paused`
where only paused accounts are left, with the Desktop's buttons, and `<to> is paused`
for a switch refused so, with `Not now` alone.

**Phone's Export logs** (`mobile/lib/phone/settings_page.dart`, #6301): a plain
row in Settings ▸ About under Build, with the chevron `SettingsRow` gives every
row that opens something, and no value. It opens the phone's share sheet with
one zip, on an iPad from the row. `No logs yet` and `Couldn't export logs` are
snack bars; a sheet put away says nothing. A second tap while it works does
nothing. Once the person has left Settings, no sheet and no snack bar comes.

**Phone lists' marks** (`mobile/lib/phone/find_row.dart`,
`mobile/lib/phone/phone_search_row.dart`, #6164): each agent's row in Find and
on the Harnesses page starts with its engine's mark (`EngineMark`), 18 points,
centred on its two lines, both lines 8 points to its right, as on the Desktop's
History and Cmd-P. On the Harnesses page it stands in place of `>_ Claude`; a
conversation Harness didn't start has it in place of the engine's name at the
end of its line. Commands, computers and `Show all tabs` have none. An agent
made from a Store harness shows that harness's initial, as an engine with no
picture of its own does. A stopped row's mark is dimmed with it. The mark keeps
its size at any text size: the name is cut, never the mark. A screen reader
hears the engine's name once, from the mark (the Store harness's for one made
from it). The row's state word stays at its right edge.

**Another account's harness** (`mobile/lib/phone/terminal_page.dart`, #5592)
offers what the Desktop's shared pane offers its grant, with its words, and
nothing else. Under the title, the shared bar's line: `<engine> · <owner>`;
the state (`Live`, `Reconnecting`, `Not running`, `Sharing ended`) with its
dot; `View only` for a grant that may not type; one quiet line under it
(`Access removed`, or why the screen is empty); `Retry` while an ended share
is still listed. A read grant has no key bar and its taps take nothing. A
write grant types, pastes and sends pictures and files only while it
controls; while another app holds the terminal, the line above it carries the
Desktop band's title (`<name> took control of this terminal`, `Another app
took control of this terminal`, or `Nobody controls this terminal` once the
holder let go) and `Typing is paused. Tap here to take control.`, which a key
typed or pressed on the key bar turns to `Keys are ignored — tap here to take
control.` until the holder changes. A tap or ⏎ takes, and the line reads
`Taking control…` until it has; arriving and a scroll never do. Both grants
have Chat UI (`Show chat` / `Show terminal`), in the phone's own Chat style and
rows, holding the turns since the grant began; it moves at a turn's start, at
a question and at a turn's end. While the window is not live, Chat shows a
spinner while it connects, and the cover's words when the owner is away or no
computer is on. A write grant's composer shows while it may type, its hint
`Ask anything`, with no Stop, model chip, `+`, mic or `/` commands; a send
takes control first, and a refusal shows a short red line in Chat's own style
(`✗ View only`, `✗ Typing is paused` or `✗ not sent`). A question shows
read-only, with `Answer in terminal`.
An older owner's computer reads `Update Harness on the owner's computer`; when
every one of the person's computers that is on is older, Chat names the one
carrying the window, `Update Harness on <computer>` (`your computer` with no
name), and the terminal works through it; an ended share's Chat reads
`Access removed` or `Sharing ended`. Neither grant has the mic, answer bands
or any row that acts on the owner's harness.
The owner out of reach reads `Waiting for the owner to reconnect.`; none of
the account's computers on reads `One of your computers must be on` over the
terminal, on the offline state's cover.

A tab chip still loading after a cold start (a shared tab waiting on its first
shares read) is not dimmed; its count is what picking it lists, 0 until the
shares answer.

## Surface families

**Titlebar dropdowns** — the avatar's menu, the bell's inbox and the other
menus a titlebar button opens are built on the shared overlay menu
(`showPaneMenu`): no modal route and no veil, the popover radius and one rim.
A click outside closes the dropdown and lands where it was aimed; Escape
closes it and returns the keyboard; choosing a row closes it; opening another
dropdown, or any titlebar action, closes it first (`dismissTransientMenus`),
and its own button closes it again. A dropdown never disables the titlebar or
dims its controls. It opens fresh: no row is lit when a pointer opened it, the
first is focused only when a key did. The Settings page is a page: the tab
row stays live over it and a click there leaves Settings, then acts. Only a
real modal dialog holds the titlebar. The bell's empty inbox is its heading
and × (Type and language, rule 7); while it lists something, `Mark read`, a
quiet compact `DesktopPill`, stands before the × and reads every row (gallery
`notification-inbox`). An entry says where its agent is under its name, `Mac
Studio  harness  main`. One that needs the person has its place on the name line,
after the name and in the quiet colour, `Agent 1 · Mac Studio  harness  main`,
and says what it needs in one line under both, for as long as it does: the
agent's question, `Which port should the server use?`; the line of a dialog only
the person answers, `Trust this folder?`, or `Needs you` from a CLI that sends
none; or its account's limit, `Personal hit its limit` or `Every Claude account
hit its limit`. A question of the agent's own goes before the limit until it is
read or answered (#5745). Its words redraw nothing: control characters and the
marks that turn a line's direction are left out. The need has its whole line and
is cut at its end. A long name is cut with `…` and the place stands whole after
it; the place is cut only where it is longer than two thirds of the line and than
what the name leaves. VoiceOver reads the need before the place, and up to 2,000
characters of a question. The tooltip says where the agent is before the need, in
whole lines with `…` at the end, as many as fit a third of the window's height. A
click opens the pane, where it is answered; the entry has no buttons. The
system's banners and the in-app alert keep their fixed words. The inbox opens
from View → Notifications… on every system, in the Mac's menu bar and in the
in-window menu on Windows and Linux (Windows' ☰ has no Window menu): Harness has
no menu-bar or tray icon of its own; the Harness Device app's is the one
(#5341).

**Task dialogs** — one heading, optional short explanation, fields, and fixed
trailing actions. Rename, confirmation, linking and sharing use the same type,
frame, padding and control states. Content scrolls before actions disappear.
`DesktopPromptScrollBody` shows a quiet, draggable scroll thumb when the body
overflows, including before the first scroll gesture. Text leaves 12 points of
clearance for the thumb. Short content has no visible scroll furniture; nested
editors keep their own input and scrolling behavior.

**Close warning** (`showChildrenWarning`, `widgets/close_children_dialog.dart`; gallery
`close-children`, #5704) — before a close stops an agent that started
harnesses, one task dialog: the heading `Close <name>?` (several: `Close <n>
harnesses?`), the count line (`It started 3 harnesses: 2 here, 1 on Mac
Studio.`; "here" only for this computer), and one muted line for each computer
that did not answer. Three actions: Cancel (plain, Escape; focused when it
opens, so Return cancels), Only <name> (plain; several: `Only these`) and Close
all (danger, the primary), in one row: Only takes what the other two leave, a
long name cut with an ellipsis (the heading says it whole), so it stays one
line. It opens once the count is asked
(`askChildrenWarning`; the terminal keeps its keys
meanwhile), with this computer's count; other computers read `Counting on
<computer>, <computer>…` (this one: `Counting here…`) until they answer, with
every action there from the start. A failed count still opens it, with `Could
not check what it started.` in place of the count. Only and Close all hold
every action, Escape and a click outside included, while they reach the
computers; Only that could not keep them leaves the dialog open, its footer
saying `Could not keep its harnesses. Nothing was closed.` A computer that did
not keep them gets one line once the close goes on. No children: no dialog.

**About box** (`showAboutTim`, `widgets/about_tim_dialog.dart`; gallery
`about`) — About Tim opens one box on every platform, in the style of Vim's
boot screen: the macOS app menu sends `showAbout` on the menu channel, the
in-window menu fires it directly. Centred, in order: the app icon
(`assets/app_icon.png`, 72 points), `TIM - Tmux IMproved`, `version` and the
running version (`runningAppVersion`), `by autonomous.ai`, `Tim runs your
coding agents side by side`, `Your agents, your computer, your logins.`, four
rows, then `© 2026 autonomous.ai. All rights reserved.` Each row is
`type <keys> <text>` in a grid whose columns line up: New Harness `for a new
agent`, New Tab `for a new tab`, the layout `to change the layout`, zoom `to
zoom a pane, or put it back`. The keys are never typed in: each row reads its
action's chord from `appShortcuts()`, as this platform maps it, printed by
`describeShortcut`; an action gone from the table asserts in debug. The box
is fixed dark whatever the theme, about 560×460, with colours of its own, as
no token has them: ground #121212, text #d0d0d0, the title #f0f0f0 bold, keys
#6b8cff, the copyright #9a9a9a; each clears 4.5:1 on the ground. Type is
`AppFont.mono`, 13 points on 20-point lines, the copyright 11. It closes like
every app dialog: its × or Escape. The × is a dialog's close as the dark theme
draws it, at rest, hovered and pressed, so it reads on the box in a light theme
too. The box is its own Material: its route sits on the app, where Flutter's
fallback style would underline every line twice in yellow (#5654), so the
gallery draws it on the app's text style too.

**Pane area scrollbars** (`PaneGrid`; gallery `pane-area`) — a tile never
shrinks below its floor (pane header and 12 terminal rows; 40 columns too in a
layout sized by hand): the pane area scrolls instead. Its two scrollbars are
drawn alike, in thickness, radius and color: the vertical one at the area's
right edge, the horizontal one at its bottom, each shown only while the area
overflows that way and held at the viewport's edge whatever the other axis'
offset. A pane taller than the area is drawn as tall as the area and stays in
place while the rest scrolls. A tile scrolled out of view is not drawn; its
terminal stays connected, at its size. When the area opens or the window
changes size, the focused pane is scrolled into view, so its bottom stays above
the footer; a tab does so when it is first shown, and when it is shown again at
another window size. Past 20 panes, Main left draws the first pane in the left
half, as tall as the area and still, and the rest in two columns of
floor-height tiles that scroll beside it, with no dividers.

**Layout palette** (`showLayoutPalette`, `LayoutChoiceCard`; gallery
`pane-list`) — ⇧⌘L (Alt+Shift+L on Linux and Windows) opens it on a tab of 2
panes or more; one pane says `Add another pane to choose a layout.` Shapes are
drawn, never listed: each card is its diagram, its label and its digit, the
current one in the accent wash with a check, the arrow keys' cursor a 2-point
accent ring. At most seven cards: the
count's grid shapes (`PanePreset.paletteFor`), then List, always last, its
diagram up to five short rows in a column 30% wide beside one full-height tile.
Past 20 panes there are two cards, Main left then List.
Seven cards sit four over three; at large text a card narrows, never below 108
points, so the lines stay. Click, Enter or a card's digit (1–7) applies; the
arrows and hjkl move the cursor and wrap; the same key again steps it.

**List layout** (`PaneListColumn`, `widgets/pane_list.dart`; gallery
`pane-list`) — a tab in List draws its rows in a column on the left of the pane
area and only the selected row's pane on its right, as a grid tile draws it,
then the viewers it owns on the pane's right: list | agent | Browser | Finder.
The column is one width,
`kPaneListWidth` (280 points, Tab Activity's default), never resized, in its
own pane frame: `AppPalette.windowBg`, the pane radius and rim.
- One row per pane of the tab, in the tab's one order; a viewer another pane
  owns has no row and shows, moves and closes with its owner. A row: the ⠿ handle (`AppIcons.gripVertical`, 16
  points, hint ink), the engine mark (`EngineMark`, 16 points, the identity the
  pane header draws, centred in one workspace cell it overhangs, an empty cell
  when there is none, so names line up), the name in the control's
  medium type as the pane header names it (a machine pane: the machine's name,
  else `Machine`), and under it one line in metadata type, `<state> · <how
  long> · <computer>`: `Working · 5m · Studio`, the state word in the activity
  colour (idle too), the rest metadata ink. The state's word is the one every
  platform says ([Naming System](../../docs/naming-system.md#an-agents-state)): Done, Needs you, Working,
  Background, Idle, Failed, Stopped, Offline; a tab's hint says `Done · unread`, and the banner and the inbox say the
  same word. On a light ground Needs you has an ink of its own, `#875400`, the same on the phone: the ramp's
  yellow there is a brown too near the name's black. Working counts from the turn's
  start, needs the person from the question, idle and the rest from the last
  activity; a time this window never saw leaves the state alone
  (`Working · Studio`); a pane with no agent activity has no state
  (`3d · Studio`); a viewer of its own (a Finder whose owner is in another tab,
  Companion, Devices) has its name only. `Background` (the turn is over, commands
  the agent started still run) takes Idle's colour and counts from the last
  activity, as Idle does. Name and line are one line each, cut
  with `…`. An agent that needs the person adds the alert at the row's end
  (`AppIcons.circleAlert`, 16 points, in the needs-input colour); the list
  never reorders itself.
- The selected row is the focused pane's (an owned viewer's focus selects its
  owner's row), else the first, in the soft selection tint
  (`DesktopChrome.selection`) at the row radius; the shown pane is that row's.
  A click selects a row. The column scrolls the least that keeps the selected
  row in view, whatever selected or moved it.
- Ages (`now`, `5m`, `2h`, `3d`) move at whole minutes from one clock all rows
  share, running only while a column is on screen and the app is in front; no
  row has a timer.
- A drag starts on the handle only and moves the row (remove and insert, never a
  swap); a drag from the name does nothing. The new order is the tab's, synced,
  and a grid card shows the panes in it. A row added or closed elsewhere
  mid-drag ends the drag, and nothing moves.
- The viewers' widths. A Browser alone is as wide as its screen's shape at
  the tile's height (1080x1920 when the computer does not say), at most 70% of
  the right side. With a Finder beside it, the Browser keeps that shape where
  there is room and the Finder takes the rest of the 70% block. A Finder alone
  takes the 70% block. The pane and the viewers each keep at least the minimum
  tile; a right side too narrow for both draws the 70% block shared evenly,
  with no divider. A Finder with a width of its own (folded, or showing only
  its files) keeps it at the right edge: with only such viewers the block is
  pinned, with no divider; beside a Browser, the Browser takes the rest of the
  block and the divider moves it.
- The divider between the pane and its viewers is the grid's
  `PaneResizeHandle`, its tooltip `Drag to resize panes · Double-click to
  reset`. A drag reflows the pane as it moves; a double-click returns to the
  default width. Tab does not reach it (the terminal takes Tab); a screen
  reader's increase and decrease step it 2%. The width is kept
  per agent on this computer, never synced.
- List shows from 2 rows: a one-row tab draws its pane full, as a grid does,
  and List comes back with a second pane. The column scrolls through every row,
  up to `deskMaxPanes`. Zoom wins: the zoomed pane fills the
  area and the column hides. Split and the resize command are off in List, as
  while zoomed; the one divider is the one between the pane and its viewers.
- A hidden pane stays mounted, its session attached and its output read, laid
  out at the size it has when its row is selected, so a switch never resizes a
  terminal or reflows its program. The daemon is told only the shown pane is
  on screen.
- The Harness Device (dial) does not change in a List tab.

| In List | macOS | Linux | Windows |
|---|---|---|---|
| Previous · next row, wrapping | ⌘↑ ⌘↓, ⌘K ⌘J | Alt+↑ Alt+↓, Alt+K Alt+J | Alt+↑ Alt+↓, Ctrl+Shift+K Ctrl+Shift+J |
| Move the selected row up · down, stopping at the ends | ⇧⌘↑ ⇧⌘↓ | Alt+Shift+↑ Alt+Shift+↓ | Alt+Shift+↑ Alt+Shift+↓ |

⌘← and ⌘→ (Alt+← and Alt+→ on Linux and Windows) walk the shown pane, its
viewers, then the rail; they never switch rows. On a Mac, a focused text field
(a composer, Find) that holds text keeps its own ⌘arrows; on Linux and Windows,
Alt+arrows from a composer switch rows as anywhere else.

While a Desktop older than this release is signed in to the account, it reads
List as the default grid and writes that back, so List turns back into the
default grid on every computer within seconds. Accepted for one release window
(Leader01, 2026-12-11): Desktops update themselves.

**The window's corner** (`AgentAlertBanners`) — an agent's banners stand in
the window's top-right, and Add Phone's card (`PhoneOfferCard`) under them,
below the top-right pane's header. The card stays away while a pane's band
with something to press is on screen (Take control, or a notice's button:
Open, Close, Details, Your devices, Restart, Check again) and comes back when the
band goes or has nothing left to press: the band waits on a press, the card
can wait. A band with nothing to press (Taking control…, Opening, Starting,
Waiting, Connecting…, Reconnecting…) leaves the card where it is. Any such
band on screen counts, not only one under the card: telling which one the
card covers would take a look at every band after every frame. A band on a
tab behind, in a pane hidden by zoom, or behind a shared pane's Comments or
viewer does not count; one scrolled out of the pane area does.
`test/attach_intent_test.dart` presses Take control with the card offered,
and holds the rest with `test/shared_harness_panel_test.dart`.

**Old Team Account** (`widgets/old_team_account.dart`) — the one task dialog
the app opens by itself: once a launch, as the workspace opens on a computer
whose old Harness Team account is still there. One line, "An old Harness Team
account is still on this computer. Remove it.", and one action, Remove, which
opens the system's administrator prompt. Nothing else closes it until Remove
is pressed. While the system's prompt waits, the footer says where it is
("Enter your password in the system's window. It may be behind Harness.") and
Close or Escape lets the person go, the removal going on to the prompt's
answer (anh Dee, 2026-11-11: it sat at "Waiting for the administrator prompt…"
with macOS's window out of sight, and nothing closed it). Once it has run, the
footer shows "Removed." or the CLI's own reason in the danger color, with
Close and Retry. Cancelled or failed, the next launch asks again.
`test/old_team_account_test.dart` clicks through it.

**The account's devices raise nothing** (`widgets/machine_picker_extras.dart`,
`widgets/account_device_history.dart`; gallery `device-history`,
`device-conflict`) — no band, no system notice and no dot,
whatever joins, leaves or is removed. Machines and its History say it, each
until it is answered: `New` on a device's row until It's mine or Remove (a computer that
is held back is `New` and has no It's mine: its page says `<computer> needs a new sign-in` and
why, see [A computer that can't be opened](#a-computer-that-cant-be-opened)). `New`, or
`Suspended`, comes right after the state in the row and in the page's state line, so a
narrow row never cuts it: `Machine · Not connected · Offline · New · 2 harnesses · added
2 days ago`, `App · New · added 2 days ago`. In the
History `Removed by a new device` in red with Review and Got it, and `Left
before you looked` with Got it; a list that froze, or another key in this
computer's place, as a line in Machines. This computer's row and page always
show its own code; while the list has other keys and not its own, the page says so under it.
Under another device's code its page says how to check it: `This computer’s code. Open
Machines on it, or run harness status there: the code must match.`, or for a phone or app
`This device’s code. Open Your devices on it: the code there must match.`
What could not be read or saved is one
line there too, and what was on the page stays.
A Remove nobody answered for, or the account refused, is not told as failed: `Asked to remove Studio. Not
confirmed yet.` in amber on the page it was pressed on, which stays with its
Remove, and `Removal not confirmed yet` in the device's row, both until the list
settles it, and neither while an answer is still on its way. Remove of the unused apps goes on past one
refused, and stops where nobody answers: it names the one that waits, or says `Asked to remove 2 of them. Not
confirmed yet.` The phone says the same, in its Computers too, and how many failed beside it.
`test/device_pages_test.dart` clicks through each, `mobile/test/phone/devices_page_test.dart` on the phone.

**Harness still open** (`update/legacy_app_wait.dart`) — while a Harness.app
from before the rename is open on the same Mac, Tim fills the window with one
centred line, "Quit Harness to finish moving to Tim.", and one action, Quit
Harness, which asks Harness to quit as its own Quit does; Harness may ask
first, and the button stays. Harness owns the daemon and the tabs until it
quits (#5407): open when Tim starts, nothing else is built until then; opened
while Tim runs, the workspace and any dialog over it are hidden, kept as they
were, and Tim stops supervising the daemon. Once Harness has quit, Tim goes on
as before. `test/legacy_app_wait_test.dart` clicks through both.

**Menu-bar app offer** (`widgets/device_app_band.dart`,
`devices/device_app_row.dart`; gallery `device-app`) — shown on macOS 13 or
later, Windows and Linux while a dial is plugged in to this computer and
Harness Device is not installed; the web and macOS 12 show nothing. The
band is a window band, drawn as the others: a 10%
amber (`AppPalette.warn`) tint over the window, a 28% bottom rule, a 16-point
`AppIcons.arrowDownToLine` (`triangleAlert` on a failure), body text of at most
two lines, then the quiet `Not now` first and `Install` last. Both are off
while it reads `Installing…`. A failure replaces the sentence with its line and
`Install` with `Retry`. `Not now` hides the band for good on this computer. The
row is a setting row at the top of the Devices tab's settings column, for a
dial on this computer: one button (`Install`, `Installing…`, `Retry`, `Open`),
a failure line under its detail in the danger color, announced as a live
region, and no row once the app is installed and running. `Not now` on the band
leaves the row. Installed but not opened, `Retry` and `Open` only open it. The
copy, exact: the band's `Your dial follows apps and terminal tabs with
Harness Device.`; the row's `Harness Device` and `In the menu bar. Follows the
app and terminal tab in front.` On Windows and Linux: the band's `Your dial
follows apps with Harness Device.`; the row's `Harness Device` and `In the
tray. Follows the app in front.` On every OS, the failure lines `Couldn’t download the app.`,
`Couldn’t verify the download.`, `Couldn’t install the app.` and `Installed.
Couldn’t open it.`

```text
 ↓  Your dial follows apps and terminal tabs with Harness Device.                 Not now  [ Install ]
 ↓  Your dial follows apps and terminal tabs with Harness Device.                 Not now  [ Installing… ]
 ⚠  Couldn’t download the app.                                                    Not now  [ Retry ]

┌──────────────────────────────────────────────────────────────┐   ┌───────────────────────────────────────────────┐
│ Harness Device                                   [ Install ] │   │ Harness Device                      [ Retry ] │
│ In the menu bar. Follows the app and terminal tab in front.  │   │ In the menu bar. Follows the app and          │
└──────────────────────────────────────────────────────────────┘   │ terminal tab in front.                        │
                                                                   │ Couldn’t verify the download.                 │
                                                                   └───────────────────────────────────────────────┘
┌──────────────────────────────────────────────────────────────┐   ┌───────────────────────────────────────────────┐
│ Harness Device                                      [ Open ] │   │ Harness Device                       [ Open ] │
│ In the menu bar. Follows the app and terminal tab in front.  │   │ In the menu bar. Follows the app and          │
└──────────────────────────────────────────────────────────────┘   │ terminal tab in front.                        │
                                                                   │ Installed. Couldn’t open it.                  │
                                                                   └───────────────────────────────────────────────┘

Windows and Linux:

 ↓  Your dial follows apps with Harness Device.                                   Not now  [ Install ]

┌──────────────────────────────────────────────────────────────┐
│ Harness Device                                   [ Install ] │
│ In the tray. Follows the app in front.                       │
└──────────────────────────────────────────────────────────────┘
```

**Device artwork** (`devices/device_artwork.dart`; gallery `device-max`) — a
device's card on the Devices page and the showcase beside it picture its
hardware, never its live display. The round dial and the Pro keep their
photographs; a Harness Max has none, so `DeviceArtwork(bar: true)` draws it: a
near-black 4:1 bar (its 8.8" panel), a thin rim and a dark glass screen,
centred on `DesktopChrome.field` with a soft shadow beneath. The board picks
it (`HarnessDevice.hasBarDisplay`), never the model label, and it wins over the
square photograph. Add a device keeps its side photograph.

**Harness Eye** (`devices/eye_page.dart`; gallery `harness-eye`) — the Eye
plugged into this computer, read from `dial_status.eye` and shown only in this
computer's windows. It sits beside the dials' cards, after them, while plugged
in. Its card is a device card's frame, with the eye mark on
`DesktopChrome.field`, since no photograph ships. The card reads
`Harness Eye` · `SenseCAP Watcher` · the computer's name · `USB`. Selected, the
page below the cards holds two raised panels:
- **State:** `Lens` `Clear`/`Covered`/`Not checked`, `Aimed` `Yes`/`No` and
  `Eye` `On`/`Off`.
- **Activity:** newest first, at most 20 rows. Each row is the time in
  tabular figures, `Builder08 looked` or `Builder08 listened 5 s`, the lab
  muted, then the outcome in words: `Sent`, `Cancelled`, `Busy`, `No turn`,
  `Too dark`, `Nothing in view`, `Blurry`, `Lens covered`, `Eye off`,
  `No frame` or `Unplugged`. With no entries there is no Activity panel.

The page only reads: no button, no picture and no live view.

**Intern 3** (`lib/harness_os/`) — a Harness OS box with no screen, set up and
managed from the Machines picker as the phone does it. Every dialog is one
task dialog frame (`InternDialogFrame`): a heading, the step's body, a status
line beside the actions (danger color for a failure), Close always there and a
click outside ignored, since a setup half done leaves the box waiting.
- Add machine's row offers `Intern 3` beside `App` and `CLI` (not in a
  browser, which cannot reach the box). Set up shows its five steps on every
  step, as the phone does (`InternSteps`): Turn Intern 3 on, Join its Wi-Fi,
  Its password, Its Wi-Fi, Online; each numbered in a 20-point circle, the
  current one filled in the accent, a done one a check in the accent, what is
  to come in the faint color; what each asks under it on the first step only.
  Set up asks the account for the box's
  sign-in first, while this computer still has the Internet, then says to pick
  `Harness-…` in this computer's own Wi-Fi menu: the app never joins a Wi-Fi
  itself, and cannot see it joined, so a checkbox, `This computer is on
  “Harness-…”`, holds `Connect` until the person ticks it. Connect asks the
  box's page at `10.42.0.1` for 30 seconds. Unlock waits the same way. The
  checkbox is Material's, in the theme's colors, the whole row its target.
  Then the box's password if
  its disk is locked, the Wi-Fi it should use and its password, and a wait for
  it to come online in the account, this computer back on its own Wi-Fi.
- A machine running Harness OS shows `Intern 3` with its release, its Wi-Fi
  and `New version` when one waits, and offers `Manage`: a list of Version,
  Wi-Fi, Password, SSH, GitHub, Computer use and Sign out, as far as its status
  says it can, each a page of the same dialog with Back.
- One offline that waits at its disk's password after a restart says so and
  offers `Unlock`, over its hotspot, with an optional change of Wi-Fi.
`test/harness_os_*_test.dart` click through each.

**Pickers** — the same frame and header, inset result rows and a quiet footer
with relevant keyboard hints. Move Pane uses a tab icon, destination name,
harness count and optional number accelerator. Selection uses the same blue
row treatment as search; no competing outlined selection card.

**History** — use the shared dialog header, search field and result rows.
The scope label is “This window”: these are the window's visited and closed
tabs and panes. Search receives initial focus. Tab reaches Close, and Enter on
Close dismisses the dialog without accepting a result. Results scroll and
reveal the active row without moving the search field. History keeps its
existing controller and does not add a preview. A Claude Code or Codex
harness row ends with its account as the accounts list names it, never an
email, only when it isn't System default: none for one whose account was
removed, none on a grid model. A Recently closed harness row names it before
`Recently closed` while its computer still lists the agent.

**Cmd-P** — a prominent search field, separate compact scope pills, recognizable
agent marks and clean results. Harnesses is the default scope; a harness row
names its account as History does. Preserve typed words when changing scope.
Keep result selection stable through live updates.
Details remain in the existing optional preview; its folder line is followed by
`Workspace · <path>` for an engine whose tools work elsewhere (OpenClaw). No second search index or
management implementation. Toolbar controls are secondary to the query. Keep
the editor and footer stationary while results update; do not resize the panel
on every keystroke or make short lists stretch their individual rows. On wide
windows, results take 44% and the preview 56% of the reading area. The panel
clamps to the window; narrower layouts retain their existing preview toggle.
Section headings use their natural text height with 8-point group spacing,
never a full result-row height. Loading, failed refresh and settled emptiness
are different states; keep existing results visible while refreshing.
In a full tab the footer says `This tab is full. Open a new tab to add more.`
once, and the empty list says nothing.

**Background in a row** (Cmd-P, New Tab's recent harnesses, the start page;
`SessionActivityLabel`) — an agent in Background says `Background · 4m` where
its age stands, in the age's ink, with no mark. The word shows whole where it
and the widest age (`59m`) take at most half of the row, so it never goes as the
age grows; else the age stands alone. The tooltip and the screen reader say
Background either way, with no age too.

**Cmd-N / New Tab** — one shared form and controller. Agent and project above
the “Harness anything” prompt; model, approvals and account below; Worktree and
branch together.
The dialog is frameless over its veil. New Tab uses the same width on the page.
Agent and project capsules use an opaque neutral surface beneath their state
tints, so workspace text never shows through them. Machine stays inside the
repo search row.

**Codex Account** (New Harness's `Account`, New agent's `Account:` field; gallery `models-accounts`) — one
picker: the computer's Codex accounts by name, as Settings ▸ Accounts names them, `System default` first.
No folder anywhere, not even as a row's detail, and no way to link or refresh one: accounts come by sign-in
alone. An added account whose folder the computer doesn't list is not offered. With none picked, the row
names the account new agents start on there. An account no agent can start on stays in the list, its icon
and name muted and not pickable, with why after its name in the Models menu's words: `Not signed in`, or
`Folder not found`. An account the person paused is offered and picked as any other, with `Paused` after
its name (#5904), and Change agent's row for it says `Paused` before its usage. A pick that stops being
usable before Create or Start blocks it and says why: `Not signed in. Choose an account.` Accounts that did
not load offer `Try again`: New Harness's list ends with it, New agent's field has it under `Could not load
accounts.` A computer whose Harness CLI predates picking offers `System default` alone and says `Update
Harness CLI on <computer> to choose an account.`, in New Harness's list and in place of New agent's field.

**Welcome and New Tab hierarchy** — creation is primary. Show at most six rows
under “Recent harnesses”, separated from creation controls by 56 points. Use
small original-color agent marks and one muted neutral ink for names, context,
heading and timestamps. Use “now” for visits under one minute old. Context
reuses `StatusLine`, honoring the selected wording, machine/project/branch
visibility and status font, but omitting ANSI colors and segment backplates.
It is never a second renderer with a hard-coded dot separator.
A new user with no history sees the composer
without an empty recents section; initial project guidance is neutral. Keep the
workspace footer visible on empty tabs so inventory controls are discoverable
from first launch, including zero counts. Leave the right-side context blank on
Welcome and New Tab; machine/project/branch context appears when a harness is
open. Model inventory shows `—` until its first reading.
Before a creation machine is available, show “Harness anything”, a short next
step and a natural-width “Choose a machine” action. Keep that action available
while finding machines. While saved defaults load, show “Preparing your harness…”
in the same quiet hierarchy, then hand focus to the existing composer. Startup
must not leave a blank page or imply that a harness has already started.

Fresh forms focus an empty prompt. The last focused real project supplies its
machine and folder; the global last successful launch supplies agent, model,
approvals, account and worktree choice. Fresh branches default to main. Enter
submits even with an empty prompt, except during composition. Escape and outside
click dismiss the innermost picker first, then the dialog. Closing discards ordinary
edits; pending operations retain their close guards and exact recovery values.
Opening any form or preview must never start work.
The GitHub entry starts with only “Enter GitHub URL”; a valid address reveals
its clone action and an invalid submission reveals inline validation. Do not
add a duplicate example line or an empty results area beneath an empty field.

**Workspace tabs and pane frames** — tabs share one width, independent of label
length, selection and activity. Divide the available tab area
equally, capped at 256 points; shrink together down to 128 points, then scroll.
A tab area narrower than 128 points can show one clipped tab. Mirror these limits
in Flutter and AppKit. Tabs use the 13-point system control face, independent of
the status bar and terminal font. Center the name and its adjacent
status as one compact group, without permanent number prefixes. Navigation ink
follows the tab-bar surface, including beside light app content. The default label
is New Tab. A small right-hand close icon appears on hover, in the pane close
button's 28-point square target, centred on the tab's body with one equal gap
above, below and to the body's straight right side (3 points in the 40-point
row; 11 from the outer tab bounds). × is the tab's only control: Agent
Messages' 💬 that sat left of it was removed, since it was easy to hit by mistake
and turned the tab off (owner, 2026-10-12); the account's switch is
Settings ▸ Experimental ▸ Agent Messages, off by default. At rest the name and status have the whole tab; on hover a name that would run
into × moves left only as far as it needs, then truncates, so hover never
crowds the name or status. Holding Command shows the original small shortcut
label in each tab's status slot. Release or window deactivation restores the
status; remapped and unbound shortcuts follow the current keymap. An idle tab
has no empty status slot when Command is released; its name centers
on its own. Hover never changes tab width. Long names truncate and retain a
full-name tooltip. Selection, dragging, middle-click close and the
existing keyboard commands keep their meaning.

Devices and Harness Store use compact 28-point capsules, centered in the
40-point row with 6-point vertical gutters and a 12-point trailing inset.
Keep 12-point internal horizontal padding and an 8-point icon-to-label gap.
Flutter capsules grow with platform text scaling and retain at least 6 points
above and below the label; search and New Tab keep their 32-point icon targets.

The selected tab has 10-point upper corners and 8-point outward lower shoulders,
joining the workspace along its bottom edge. It starts 6 points below the top
of the strip. Pane frames use the related 10-point radius, with a 9-point clipped
inner edge beneath their 1-point rim. Only their frame changes: terminal content,
input, selection and status typography remain the terminal's own. AppKit mirrors
these shared geometry values; Flutter uses AppDesktop directly.

Closing a tab leaves the remaining tab in its normal selected appearance.
Show a focus outline when a tab control is deliberately reached by keyboard
navigation; the temporary input hold after Close does not add one.

**Pane header** — terminal panes show agent, model and close at every width.
An agent's pane on one of the person's own machines also shows the Browser
globe just before × ([Agent Browser](#agent-browser)).
Splitting is revealed at the pane edges; zoom remains available through menus,
command search and shortcuts. Keep split, add and zoom icons out of the header.

Agent and model share `PaneHeaderTextButton`: plain 13-point workspace text,
regular weight, matching padding and a 28-point target height. No pill, border or
chevron. Both brighten on hover and keyboard focus without changing weight or
geometry; use a hand cursor and Change agent / Change model tooltips. Their labels
rest at 75% foreground (85% with Increase Contrast). Both selectors use 8-point
horizontal padding, matching the close glyph's inset within its target. Their
targets meet without an extra gap, leaving 16 points between adjacent contents.
The agent keeps its natural width up to 140 points; the model uses the remaining
selector space. Long names truncate with an ellipsis and show their full text on
hover, without wrapping or reducing the font size. Remove a coding-agent logo
that repeats the agent selector; keep a distinct domain-harness mark on the left.
The session name and its activity/status remain on the left.

Use the shared close mark (14-point Lucide ×, `AppIcons.closeSize`) in a
28-point target, sitting 4 points inside the header's trailing edge. It is full
foreground ink at rest (`AppIcons.closeInk`), as the tab's ×, with no fill,
border, or movement on hover or keyboard focus. Keep the controls on one
line; the session title yields first, then the model truncates while the agent
retains readable identity. Never shrink the close target.

Agent Messages marks (`PaneMessageMarkView`; gallery `pane-marks`) follow the
title and its activity mark, for about 5 seconds or until the pane is focused:
`→ <names>` on a sender's pane, `← <sender>` on each recipient's, `<sender>`
after the 14-point `AppIcons.keyboard` on a pane another harness of the account
pressed keys in (an icon, never the ⌨ character, which Windows draws as a colour
emoji), and `→ rate limited` in the warning colour. A mark is a quieter line of
the title's type at 70%, its icon in the same ink, one line, truncated with an
ellipsis, its full text on hover.

Hovering within 44 points of the right or bottom edge reveals one 32-point
target, inset 8 points and centered along that edge. Use the rounded
`AppPaneIcon` with `AppPaneSymbol.splitRight` or `splitDown` at 16 points, not a plus. Keep the header
and corners clear and the resize gaps unobstructed. Hide edge controls while
dragging, zoomed, in a phone's single-pane view, or unable to add a pane. Hover
does not focus, resize or rebuild the terminal. Split opens New Harness directly,
inheriting the clicked pane's agent, machine,
and project; the pane is created only after submission. Clicking the model focuses that
pane and opens the Models picker for it (Models' accounts, below). The agent name opens the shared Agents picker (`&` in Cmd-P). Selection stays bound to that
harness; a closed or replaced pane cannot receive a stale selection. Long model
names truncate and retain their full-name tooltip. The model names its version and effort, "Opus 5.6 · High" or
"GPT-6.2 Sol · High" (#6271; gallery `pane-model`): short of room, the effort goes first, then the name to its
family ("Opus", "GPT-6.2"), and only that is cut, and the
tooltip keeps the whole label. A local model shows its name alone. Keep the icon targets clear at narrow widths. Tab-strip close behavior is
separate and remains hover-revealed.

**Pane notes** (`PaneNote`) — one 30-point line under the header, in flow so it
covers none of the terminal, on a 10% warning tint with a 14-point warning-ink
mark and one body line that truncates with its full text on hover; its buttons are
accent labels in the same face. Two say why
an agent cannot work: its model not answering (`PaneModelNote`, with Pick
another where the pane has a picker) and a named state the daemon says only the
person can fix (`Agent.namedState`, triangle mark, the daemon's sentence as it
is, such as `OpenClaw Gateway is not running. Start it with openclaw gateway.`).
A note is gone the moment the daemon stops sending it.

**Account note** (`AccountNote`; gallery `account-note`) — the pane note of an
agent's account, for Claude Code and Codex. It wraps, to 6 lines, with its buttons
beneath where they don't fit beside it, as a narrow pane would cut the names; one
line is as tall as any pane note. Buttons are accent text with 8 points between
them. At a limit, with the triangle mark: `Personal hit its limit (resets 3:45
pm)`, `Switch to Work` and `Not now`, with ` · 2 background commands will stop` when
the switch ends them, or ` · Sign in to Work on Mac Studio`, the agent's computer,
with `Sign in` (opens that computer's Accounts page at once, and begins there for
an account that only another computer has: once, as soon as the page's list has
it, and no more after the person did something else there) and `Not now`; where there is no
other account, `Claude Code hit its limit (resets 3:45 pm)` with `Not now` alone, the
engine's name, as nobody with one account knows that one's; or `Every Claude
account hit its limit · Work resets 3:45 pm` (`first reset 3:45 pm` where nobody can name it) with,
where Codex has room, `Use Codex` first, and `Not now`; where the others are paused or at their limit,
`Personal hit its limit (resets 3:45 pm) · Others are paused`, with its own reset, and Needs you says
`Personal hit its limit`. `Not now` takes the line away and does nothing more. While Claude Code's own
limit menu is open in the pane it says `Wait`, and has Claude Code wait in that menu too,
so the agent goes on by itself at the reset. It is one button whose word follows the
menu, and a press does what it said as it was pressed. With the arrows mark: `Switches to Work when this turn ends` with `Now`
and `Cancel` (a turn that hasn't ended in 30 minutes says `Its turn didn't end in 30 minutes. Try again.`);
while a question is open in the agent's terminal (a menu, a permission, a dialog), `Switches to Work once you
answer`, with the same two;
`Switching to Work…`, and `Switched to Work. Check that it went on.` where it may not have. A switch
that went through asks nothing, so the line goes, also after `Now`, which stops everything the agent runs and
switches at once (#6398). Under the buttons, wherever `Now` can be pressed and nowhere else, a quiet line (metadata in `textMuted`) says what that costs: `Stops everything it runs. Unsent text is lost.` The text is the terminal's;
words in the message box stay. `Now` is never in sight without the whole of its line (#6398): a note taller than its pane keeps
its end, the phone's card scrolls its words over the two, and Move all's question scrolls over its buttons. Where an edge of the
scrolled pane area cuts the line off, a press on `Now` only brings it into view; the next one switches. The press is the consent: no dialog follows. The agent is then told to go
on, with the background commands that stopped named, and gets the messages that waited in its queue. Only what a `Now` left
behind is said, with `Dismiss`: `On Work · 1 command didn't stop` where one outlived it (#6380), `On Work · A waiting
message was lost.` where one couldn't be sent again, `A waiting command was not run.` of a command of the engine's own, and
both one after the other. It goes by itself at the next switch or once the agent's next turn ends. Where the switch was not
made, it comes after that line's own words: `Work did not start. Still on Personal. A waiting message was lost.` A switch
that was not made says why, such as `Send or clear your
text first`, with `Switch to Work` and `Not now`. Where more background commands run
than the line had said, it asks again in the first one's words, limit and all. `Work
already has another copy of this conversation` and `Work keeps its own history. Still
on Personal.` and `Work is paused` have `Not now` alone, as a switch would be refused again, and so has
`Can't tell which account this agent is on.`, where no account lists the agent's folder: neither another try nor a
restart tells it. `The agent is still working. Try when it's
done.` is said only of an agent at work, and Remove says the same of one it names: `Fix the login is still working. Try
when it's done.` One that asks something in its terminal waits on the person, so trying again alone never helps: `The
agent is asking you something. Answer it first.`, with `Switch to Work` and `Not now`, also where a switch waited 30
minutes for that answer. `Couldn't switch just now. Try again.`
(something couldn't be read just now, or its history is linked at the next try) keeps `Switch to Work`, as does
`Couldn't switch. Try again.` for a reason only a newer Harness has: a refused switch never shows nothing. Where Claude
Code's first turn on the account was refused as that login could not be renewed, the line is the signed-out one,
`Sign in to Work on Mac Studio` with `Sign in` and `Not now`, and the account reads `Signed out` on that computer
alone; the agent goes on by itself once it is signed in there. `Claude Code
can't continue this conversation on Work` has `Go back to Personal`. A Codex agent is offered the switch as Claude Code is, with the same
lines and buttons in its own name (`Codex can't continue this conversation on Work`). Where Harness took it back
after that, the line goes on `. Still on Personal.` and has `Not now` alone: it is where it was. That is only where
the computer's list says its Codex agents switch (`switchesAgents`, #5982); on one that doesn't, as Harness 0.7.85,
which would copy the conversation, a Codex agent is offered none: its limit's line has `Not now` alone, a waiting
switch `Cancel` alone, and what that computer says of a switch asked elsewhere still shows, with `Go back to Personal`
where Codex refused it, the way out of that one, not an offer. A switch asked there anyway (the `Switch` of an agent
that holds an account being removed) sends nothing and says `Update Harness on Mac Studio.` `Switch to Work`
comes once the account's name was read, not before. A tap dims the buttons until the
agent's next frame, and one that was not taken says why in the line's place. An
account is named as on the Accounts page, never by an email. On someone else's
computer there is no line: whose accounts those are is the owner's to know. The same limit is one row in Needs you
and one alert, gone with the line or once a switch begins. The next turn that this
limit refuses has both again and no second alert, until one has ended well
and the next has begun.

**Message line** (`SentMessageLine`; gallery `message-line`; #6057) — what became
of a message sent from the message box, right above the box, in the metadata
size and at the box's side inset. With the box hidden, or none there, it is at
the pane's foot. In flow, so it covers none of the terminal. It takes the lines
it needs and is never cut: what to do comes last. Taller than a third of its
pane, it scrolls, its end in sight; on a pane under 400 points high the box
shows two lines of its text while the line stands. A screen reader hears it (a
live region). A message that waits says so after 2 seconds, in
secondary ink: `Waiting to send`, or Harness's words for why, or `3 messages
waiting`. One that was refused says why in Harness's words, in error ink, and its
text is back in the box above anything typed since. One nobody can say went,
and that is not in the conversation, does the same, with `This may not have been
sent. Check the agent first.` where Harness gave no words. One left in the
agent's own prompt says how to send or clear it there, and the box stays as it is.
An error outranks a wait, and the newest error shows. While the text that came
back stands in the box its line stays, and goes as that text is sent or the box
is emptied; one that asks for an answer goes also once that question is closed,
wherever it was answered, or another takes its place, or at the turn's end, and
the text stays; where nothing came back, or the person changed it, at the next send
or the agent's next turn. One left in the agent's prompt goes too at the
person's Enter in that terminal, unless it answers an open question, and at a
turn's end that finds the message in the conversation. A send that fails brings the text back with its line.
A hidden box opens for text that came back or is left in the agent's prompt,
never for a message that waits; it takes neither the keyboard nor the reader's
place in the terminal. A pane on this computer, which has no box, shows one then,
until its text is sent.

**Selecting and copying** (`CopiedChip`; gallery `copied-chip`) — a mouse
selection in a terminal pane (a drag, a double-click word, a triple-click line
with its wrapped rows) goes to the clipboard as the button comes up, and stays
selected. A chip, 16-point `AppIcons.check` and `Copied` on the tooltip's
surface, shows 8 points above the pointer, kept inside the pane, for 1 second;
no motion. One click, even one that slips inside a letter, a selection the app
makes (Find, select all, a restored selection) and touch copy nothing; a failed
copy shows no chip.

- A double-click takes a whole path, link or `file:line`. Spaces, brackets,
  quotes, backticks and box-drawing lines part words. A full stop, comma or
  colon at the end is left out. A word is one across rows only where the pane
  wrapped it: a path wrapped before the pane opened or reconnected is taken in
  pieces.
- A drag takes both end letters, whichever way it goes. Its start stays on its
  text while output scrolls.
- A drag past the top or bottom edge, or the wheel during a drag, scrolls and
  goes on choosing.
- A Shift-click extends the choice from its far end, also after scrolling away,
  and copies.
- In an agent's pane a copy drops the margin all chosen rows share; a plain
  terminal copies exactly as shown.
- Every way to copy gives the same text. ⌘C and Ctrl+Shift+C keep the
  selection. A right-click, Windows Ctrl+C and Edit ▸ Copy clear it once the
  text is on the clipboard. A failed copy keeps it.
- A right-click copies a selection, else pastes. No menu.

**A program's own mouse** — a pane whose program asked for drags (Claude
Code's fullscreen view, vim or tmux with the mouse on) gives it the press, each
cell the pointer enters with the button down and the release, with Shift. The
program draws its own choice; the Desktop chooses and copies nothing there, and
shows no selection of its own. Option on a Mac, or Shift on Windows and Linux,
held as the button goes down, keeps the whole gesture the Desktop's, as above;
there a Shift-click with nothing chosen does nothing. A pane that takes no
input sends the program nothing. No setting. What the program chose is the
program's to copy: Claude Code copies as the button comes up, or on Ctrl-C
where its own copy-on-select is off. ⌘C and Ctrl-Shift-C copy what the Desktop
chose, and send the program nothing. A press that goes to the
program brings the keyboard to its pane, as a click does, also from the pane's
Find bar, so what the program then copies of it is written. Its `Copied` shows
by the pointer, as a copy on select does; a key or a new press ends that.

A program in the pane copies too, on this computer or another: Claude Code's and
Codex's `/copy`, tmux, and an editor set up for it. The text goes to the
clipboard of the computer the person sits at, and the same chip shows for 1
second above the text cursor, or at the pane's bottom centre when the cursor is
out of view. Only the pane the person types in copies, in the window in front,
for the person who has control of it: nothing does under a dialog, Models or New
Harness. It copies only as the program asks, never from a screen drawn again,
and at most four times a second, the newest text. It is text alone, its control
characters left out but for tabs and line breaks. A program can't read the
clipboard or clear it.

**Connections card** (Settings ▸ Connectors, `ConnectorsSection`; gallery
`connections-card`) — one card per service: its mark, its name, its state and
its action. A card says its state once. Signed in shows the account, or
`Signed in`, as a badge beside the name. A card that needs sign-in again shows a
`Reconnect` button before its Disconnect, and no badge. A custom server has no
button, so it shows a `Reconnect` badge beside its name instead. A badge gives
way in its row, cut with `…` before the row overflows, at large text too; the
action stays whole.

**Share product usage data** (Settings ▸ Experimental, last; `ProductUsageSetting`, gallery `usage-sharing`) — a raised
`SettingRow` with its switch. In the row's footer, at the left, a text button `See what’s shared`
(`UsageSharedFields`) opens what is sent and how long it is kept under it, in place, as body text a person can select;
the button then says `Hide shared fields`. It is the same signed in, signed out and for a guest, and works while the
choice loads or can't be read. Only the line under the title differs: signed in, it says the counts are kept with the
account. The web's Privacy page has the same button and text under its row. Feedback stays on the
web's page.

**Account row** (Settings ▸ Accounts, `AccountRow`; gallery `accounts`) — a raised
`SettingRow` for each Claude Code and Codex account of a computer. Left: its name,
a green `Active` badge on the one new agents start on, and under it `Paused` first on
one the person paused, then its email, organization and plan. Right, in a 300-point column: `8% used · resets in 3d 9h`
over its Usage bar, then refresh and ⋯. The figure is the account's week, its one figure on every screen, however full
its 5-hour window is; a plan with no week says which window it is, `Session 9% used · resets in 21m`. With no figure the line says why and no
bar is drawn: `Sign in to see usage`, with `Sign in` in place of refresh, `Uses an
API key`, `Folder not found` once its folder is gone, `Couldn't check the sign-in`,
also while its folder's disk doesn't answer. Where its computer says why, the line is
the computer's words instead: a Mac whose Codex check Harness ended says `Codex may be
waiting for keychain access. Allow it, then refresh.`, wrapped in the column. One nobody has read says nothing, never
0%; one read with nothing said of its limits is `Usage unavailable`. The week's figure stands until its reset and keeps its reset however old,
`61% used · resets in 3d 9h`, never its age; then it is `Usage unavailable`, with
no bar, as one with no reset named is after an hour: never the 5-hour figure in its place. At any limit, the 5-hour one
too, or its 5-hour window or week is spent, the line is `Limited · resets in 21m` in `usageCritical`, over the week's bar, until the later reset; then the week's line again. An account with
no name, or an email for one, also says its number, `Account 3`. One that is
another row's too says `Same account as Work` under it; where that is System
default, `Dismiss` takes the line away for good. One signed in on another computer
only is a row with `Sign in to Work on Mac Studio` and `Sign in`, and `Paused` under its name where the person
paused it. In the status
bar's menu that line is a row of its own, which opens this page with the same
sign-in begun; one that could not begin says why beside `Add account`.

**Switch accounts automatically** (`SwitchAccountsToggle`; gallery `accounts`) — the
first thing on Settings ▸ Accounts: a raised `SettingRow` with an amber `Beta` tag,
`At a usage limit, agents move to the account whose limit resets soonest, and carry on.`,
its switch, then a second line in the detail's style, `A switch restarts the agent:
its background commands stop, and it is told to start them again.` (#5926), and under
them the warning `The labs may treat this as avoiding their limits and lock the
account.` in warning ink after a 14-point triangle mark. It is
the account's `switch_accounts` experiment, one choice for all its computers, and is
not listed in Settings ▸ Experimental. A click shows the new state at once; a
refused write turns it back, with the reason in error ink and `Refresh`. Until the
account's experiments are read, and from a backend without it, nothing is drawn.
While agents move, an engine's heading says how many are left, `Moving 3 agents`, in
secondary tabular figures; with none, nothing. While the page is open, each change of
an agent's account on a computer asks that computer for the count alone. The phone's
Accounts page has both, as under Phone.

Under `This machine`, each engine has its heading with `Add account` at the right,
which starts a sign-in at once (an account comes by a sign-in alone, never from a
folder), then System default, the count and Search, and the added accounts, which a grip on
the left drags into order. One alone has no grip, nor do rows a search found. ⋯ is
`Use`, for new agents on that computer, where the account isn't in use and could
be, `Rename`, `Pause`, `Sign in again`, `Move up` and `Move down`, which order as the drag
does, each only where the account can go that way and neither in a search, and, in
red, `Remove…`, which asks first (`AccountConfirm`; gallery `account-remove`): `Remove Work?`, the computer,
`Its folder and sign-in are deleted. Its conversations stay.` (for a folder the person linked, which is neither signed
out nor deleted, `Its files stay.`), `Cancel`, focused, and `Remove` in red. Where agents run on the account, its line
adds Move all's: `Background commands stop; each agent is told to start them again.` A refusal
says why in the dialog, which stays; a folder it couldn't delete (gallery `account-remove`, last) says
`Couldn't delete Work's folder. Close any program using it, then try again.`
Remove takes the account's agents to System default first, each in its own conversation: a stopped one by what was saved of it, a running
one as a switch picked by name, which ends its background commands as Move all does. Running ones that can't go now keep the account: the
dialog says so in red under its text, with a count (`Work is in use by 2 agents.`), and
under it each of them on a row of its own, with why (`Docs is still working. Try when
it's done.`, `Docs is asking you something. Answer it first.`,
`System default is signed out.`, `Docs has 1 background command running.` for one
started since Remove asked, or `Docs:` and the switch's own line, with
when System default's limit resets as the account lines say it) and
`Switch`, the pane's own switch to System default, which turns to `Switching…`; none
while System default is signed out. That `Switch` ends no background command,
and a turn that runs is waited for. The agent's row says the rest; `Remove` is
pressed again once they are off it. A stopped one never keeps it: one whose
conversation can't go stays in the account's folder, and once it is removed a quiet line
under the engine's rows says so (`1 conversation stays in Work's folder.`, `2
conversations stay…`) until the next Remove. `Pause` keeps the account out of every next account, on
all the person's computers; it keeps its place, and a paused account can still be removed. Rows of the same account
(`Same account as Work`) pause together. Once paused it is `Resume`. It is there for any account somebody has signed in
to. System default's is `Use`, there also while it is signed out, and `Pause`; with neither it has no ⋯. It has no
`Sign in`. After `Use` the row is `Active` at once, and after `Pause` `Paused`; each goes
back if it is refused, with why under the engine's rows (`Update Harness on Mac Studio.` where that
computer knows no `Pause`). While the person's Claude Code agents there run on other accounts,
`Move all agents here` follows `Use`; at the account's limit it has `Limited · resets in 3h` under it, and is dimmed only where an
agent stopped there: a spent reading is no refusal, as one who pays for more goes on past it, and the computer answers (#6267).

**Move all** (`MoveAllPrompt`, `MoveProgress`; gallery `accounts`; #5820) — `Use` asks first, wherever it is offered
(this page, the accounts menu, Models), while agents there run on other accounts: a prompt dialog, `Use Work on Mac
Studio`, the account's usage line, `11 agents are running on other accounts. Moving them keeps their conversations,
but uses some of Work's quota.`, then `Cancel`, `New only` and, filled, `Move all`. Return is `New only`; Esc and a
click outside cancel. With none to move, or a Harness too old to name them, `Use` asks nothing. `Move all agents here`
asks `Move 6 agents to Work?`, the computer, `2 are working. Background commands stop; each agent is told to start
them again.` and `Cancel`, `When idle` and, filled, `Now`, with `Stops everything they run. Unsent text is lost.` quiet
under it (`it runs` for one agent); with none working, the first line alone and `Move`. Return
cancels. Under the account, in its row and in the accounts menu, `Moving · 7 left` in secondary tabular figures with
`Stop`; once it ends, `10 moved · 1 stayed`, whose tooltip names each agent that stayed and why (`Unsent text`, `Work
hit its limit`; a lab's refusal as its agent's line says it, `Codex can't continue this conversation on Work. Still on
Personal.`), one per line. Codex's Move all moves Codex agents to a Codex account, with the same words, where the
computer's list says its Codex agents switch; elsewhere `Use` asks nothing and there is no `Move all agents here`. The other computers are folded
under `Other machines`, their names beside it, with the same rows. `Add Claude
account…` in New Harness for one of them opens the page with it unfolded and in
view.

**Usage bar** (`UsageBar`) — what is used, as a share: 5 points tall, 3-point
corners, `accent` over `recess`, and each colour fills the height. The account
row and Settings ▸ Usage share it. The figure is always in words beside it; the
bar never changes colour.

**Sign-in panel** (`SignInPanel`; gallery `accounts`) — a task dialog, `Add Codex
account · Mac Studio`, or `Sign in to Work · Mac Studio` for one that is there
already. One step at a time:

| Step | What it shows |
| --- | --- |
| Opening | `Opening the sign-in page…` alone |
| In the browser | `Sign in with your browser`, which account to use, Open again and Copy link |
| A code to paste | Claude Code: its field, focused; Enter sends it |
| A code to enter | Codex: the code at 36 points, Copy, and Open page as the primary |
| Finishing | `Finishing…` alone |
| Failed | why, in the error colour, and Try again as the primary |

What it waits for is a muted line beside the one button that leaves: Cancel, or
Close once it is finishing or failed. Escape does the same; a click outside does
nothing, as the person comes back from the browser by one. Copy buttons read
`Copied` in place. It closes by itself once signed in, and the row says who came.
One closed while finishing goes on, and its row says how it ended. An account
removed meanwhile is `That account was removed.` with Close alone. A new account
signed in as a login another added account has is not kept (its folder is taken
away): `This account is already added.` with Close alone. One with System
default's login is kept. A folder whose
disk doesn't answer is `Couldn't reach Work's folder. Try again.`, and a shell
that can't be read `Couldn't read your shell's setup. Try again.`, on another
computer `Couldn't read your shell's setup on Mac Studio. Try again.` A page that
is not the engine's own login never opens: `That sign-in page isn't Claude's. Try
again.`, or, where a newer Harness may know it, `Update Harness on this computer,
then try again.` When Claude Code opens no page at all, it is `Claude Code did not
open its sign-in page. Try again.`

**Show Agent Messages rows** (`AgentMessagesView`) — one row per message,
newest last: the time (`14:02` today, `Oct 9 14:02` before) in an 88-point
column of tabular figures; then `<sender> → <recipients>` in the control's
medium type with the state at the row's end in metadata type; then the text's
first line in muted 13-point body. A message between tabs follows the route with
` · from <tab>` or ` · to <tab>` in metadata type (`pm → builder · from app`),
the other end's tabs by the tab strip's names, `another tab` for one the window
has no tab for. Route and mark are one line that each takes as it needs, cut
with `…` only when both do not fit, the whole line on hover. A message with a file shows `<name> · <size>`
(`build.zip · 18.4 MB`) on a line of its own after its first line, in metadata
type; a long name is cut, never the size. The file line opens nothing of its
own: a click on it opens the recipient, as anywhere on the row. The state is
one word (`queued`, `delivered`, `failed`), or each recipient's when they
differ. A failed state is
in the error colour, and its reason has a line of its own below the first line,
up to two lines in the error colour, `<name>: <reason>` for several recipients.
A key command reads `keys: 2 Enter` as its line and `sent` or `not sent` as its
state, its refusal on the reason line.

**Focused workspace footer** — `Harnesses N`, `Machines N`, `Models N`, then subscription
icons with the percentage used at the left; the focused pane's account, machine, project, branch and PR at
the right.
Harnesses counts connected owned sessions, including idle and starting sessions, and opens Harness
Monitor. Machines counts linked owned computers, including this computer, and opens the `@` picker.
Models counts distinct installed local model variants across those computers, running or stopped,
and opens local models. Exclude downloadable catalog, API, subscription and shared-grid rows.
The picker and footer share cached model inventory; background reads never force a disk scan,
set up Grid, download models or create harnesses. CPU/RAM/GPU/storage remain in Monitor.

Each engine has its authentic provider icon and the percentage used of the week of the account in use on this
computer, as its Account row says it. Until one of the person's computers has told its accounts, each distinct account
the computers report has one instead. The account's name, what is used and each window with its
reset stay in the tooltip, with the reading's age from 2 minutes, `Read 2h ago`: the one place that says it. The
bar's figure and each line keep their reset however old, `61%` and `Session — 61% used · resets in 1h 5m`, until
the window's reset, when the figure is `—`. Percentages use neutral ink below
80%, `usageLow` amber at 80–94%, and `usageCritical` red at 95% or more and at a limit. An account at any limit, the
5-hour one too, or its 5-hour window or week is spent, says `Limited` in place of its percent, in `usageCritical`, until the later reset; its tooltip is as
above. Say a fraction
as `<1%`, and 99% until it is all used; zero is `0%`, unknown `—`. Once the folder of the account in use
is gone its figure is `—`, and its tooltip says `Work's folder is gone.` and nothing else; while somebody is signed in to
another account of the engine on any of the person's computers, those follow it as in any control. Color only the value; retain
provider artwork. Omit an engine nobody is signed in to on any of the person's computers. Compact widths preserve
whole account controls and expose overflow through `+N`.

**Every computer's accounts** (gallery `accounts` and `footer`) — the figures are the person's, not this computer's:
every account signed in on any of their own linked computers, each once, with its newest reading, whichever computer
read it. A computer shared with them adds nothing. One that is off keeps its accounts with their last readings until
they reset, and keeps them while it is back and its list is read again; once unlinked, the accounts only it had go at
once. An engine nobody uses here shows the others'. One signed out here, its folder gone here or its sign-in not
checked, but signed in on another of their computers has its figure from there; the account new agents use here never
does, and `Sign in to see usage` is also for one signed in on none. One email
is one figure, the account new agents use here, else the most used; its tooltip names each account by its name and its
organization or plan, never the email, each with its line, so `Limited` is never hidden. A tooltip also says where an
account is, in one line, `On: Mac Studio, MacBook Pro`, by each computer's own name, also where it is System default on
one of them. Only one called System default and only on other computers says `System default on MacBook Pro` in its
place. An account on this computer alone has neither line. Nothing more is read for it: the
lists the app holds already.

Where the person has 2 or more accounts of an engine, its control shows each one's percent (gallery `footer`):
`[Claude] 94% · 65% · 100% · 1%`. The one new agents use comes first in the bar's ink; this computer's others follow
in the order of Settings ▸ Accounts, then those only on other computers, by the computers' order, quieter, with the same amber and red; `—` for one with no reading, `Limited`
for one at its limit, which a screen reader hears with its line, `Work, Limited · resets in 21m`. The
same account in a second folder counts once. At most 4 figures, then `+2`. The bar shows no age there (it
would read as a figure); each figure has its own tooltip, `Work · 65% used · resets in 3h 11m`, with `Read 2h ago` under it from 2 minutes, named as the
Models picker names it (the first with its engine), and a screen reader hears it as `Work, 65% used`; `+2`'s
lists the accounts it stands for. A click on any opens the accounts menu, as for one account. Where the bar
has no room for every figure, each engine keeps its first alone; only then do engines go under `+N`. One
account on one computer, the one in use with its folder gone, and computers that have not told their accounts read as
above.

**The focused pane's account** (gallery `accounts` and `footer`) — first in the context at the right, before the machine:
`Work 65%`, the account as its pane and buttons name it (`System default`, never an email) and what is used of
its week, in the context's face, ink and joins; Powerline themes give it its own segment, the
machine's colours turned round. The percent has the footer's colours; with no reading, the name alone; at any
limit, or its 5-hour window or week is spent, `Work Limited`, in `usageCritical`. The tooltip has the windows and resets, as a subscription icon's has; a
screen reader hears `Work, 65% used` (`Work, Limited`), then the tooltip.
A click opens the Models picker for that pane. Only for the person's own Claude Code or Codex pane whose
computer has 2 or more accounts of that engine; a Codex one only shows where its computer's list doesn't say its
Codex agents switch. Nothing
for other engines, a terminal, someone else's agent, an older Harness, or before its computer has said which
account it is: never the previous pane's. It is asked once as a pane gets the focus and again only when the
pane's folder or conversation changes, as after a switch, or as the switch of an agent on none of the accounts ends
(#6416); the Models picker uses the same answer. A computer
that didn't answer is asked again at the pane's next focus or the picker's next open, and once when it connects
again while its pane has the focus; never on a timer, one question on its way per agent. A narrow
window drops the percent first and keeps the name, then shortens as below.

**Accounts menu** (`WorkspaceAccountsMenu`; gallery `accounts`) — a click on a subscription opens its
engine's accounts on this computer, `+N` every engine's. It behaves as a titlebar dropdown, 320
points wide, its foot above the footer. The one in use has an accent `●` before its name and is not a
button; another reads `Use Work on this machine`, and a click picks it for new agents, with the menu
still open. Under each is its account row's line. One that is signed out, but for System default, or
whose folder is gone only says so. One signed out here but in on another of the person's computers says so with the
footer's figure of it, `Signed out here · 37% used`, `Signed out here · Limited`, or `Signed out here` with no reading,
and no reset, so it fits one line; the one new agents use here, and one signed in nowhere, say `Sign in to see usage`.
`Sign in to Studio on Mac Studio`, an account only other computers have, has the
footer's line of it under it, `37% used · resets in 3h 11m`. A pick that was not kept says why under its engine, or on the workspace's line once the menu
has closed. `Manage accounts…`, last, opens Settings ▸ Accounts. With no list of accounts, the menu
says what each reported account has used.

**Models' accounts** (`SwarmSearchResults`; gallery `models-accounts`) — the Models picker lists one
computer's accounts, each named as its pane and its buttons name it (`System default`, never an email):
the name, the lab muted beside it, and the Accounts page's line flush right, `4% used · resets in 3h
11m`. A long name is cut before its lab and figures are. The one in use has an accent `●` in a column of
its own, and VoiceOver hears `In use`. The button is in the preview, as any model's is, with `Refresh`,
under the Accounts page's name in full (`System default · Personal`), which a search finds too; a click
on a row selects it, and Return does what its button says. Who opened the picker decides what that is:

- **A pane's model chip**: the heading adds `pane: Builder12 · Claude Code`, and `●` is the account that
  pane runs on. Another of its engine's says `Switch this pane`, unless it is signed out, an agent stopped
  at its limit there, or it uses an API key (a spent reading says `Limited` and still switches, #6267); none does where the pane's own uses an API key. The same sign-in in a second folder
  is another account, so the pane can go there and its own can be removed.
  Where background commands would end, the preview says so and the button turns to `Switch anyway`. A
  switch that began closes the picker, and the pane's note tells the rest; one that did not says why in
  the preview. A pane on another model goes back with `Use` on its own account; the others say `Back to
  Personal first`. Where its computer doesn't say which account that is, as for a new agent before its
  conversation is found, and its folder is no account's, no row has `●` and no switch is offered. An agent whose
  computer says it is on none of the accounts (its folder was System default as Harness started, #6416) has no `●` either:
  where it can leave that folder each account has the button it has for any other agent, else none has, and the preview
  says `Can't tell which account this agent is on.` On another model, the way
  back is a row of its own, `Its own account`. Once it is said, the buttons are there and that row is
  selected, if the person has chosen none. The other engine's accounts are not
  listed. A Codex pane's chip offers the same as Claude Code's where its computer's list says its Codex agents
  switch; elsewhere its rows have no button, and `&` lists a row per Codex account, each a new conversation. A pane on someone else's computer
  lists no accounts.
- **Models alone**: the heading is `New agents · Mac Studio`, `●` is the account each engine's new agents
  start on, and `Use` picks another, with the picker still open.

The list opens on the account in use. Where it was open before its computer had told its accounts, that one
is selected as they come, and a press within a double click of it does nothing: it was for what was there
before. Where the computer's Harness has no accounts, the subscriptions read as Models does, `12% used`
(`Session 9% used` for a plan with no week).

**Subscription rows** (`ProviderUsage.figureLine`) — where the lab's own answer is printed, an account's figure is its
week, `8% used`, its bar at the week: Models' Subscriptions, the pane's model picker, the accounts listed where an
agent is changed and in New Harness, and on the phone the model sheet and the lines of a computer whose Harness is from
before accounts on Settings ▸ Accounts. While its 5-hour window or its week is spent and resets ahead (one model's own
week, as Fable's, never counts), it says `Limited · resets in 21m` instead, over the week's bar, in warning amber
(`AppPalette.warn`) in Models and the picker; with both spent, the later reset. Once that reset passes it is the week again. In the pane's model picker that line stands alone, its reset under `Limited` as the column is narrow; `Running low` is under the
figure for a week at 80% or more that stops nothing yet, and nothing is under a plain one.

Count labels use neutral readable ink. Preserve focused context actions and the selected status face,
fields, colors and shell/Powerline treatment. Companion and sharing controls follow the count;
the companion's fixed gutter replaces the preceding control's trailing padding. See the
[status bar contract](workspace-status-bar.md). Do not repeat branches in pane headers or model/effort
in the footer. Recent-harness context uses its monochrome presentation.

**Settings, Store and supporting screens** — the same type, colors and controls
at page scale. Related settings use grouping and whitespace. Existing artwork,
terminal previews, native toolbar/footer components and domain-specific visuals
retain their meaning. Read-only loading/error views use the same hierarchy.
Settings ▸ About adds one body-size secondary line under the app identity, `Node v24.22.2` or
`Node v22.23.2 · stays on 22: <reason>`, from the daemon's status; it is absent when the daemon
sends no Node.

Pane-resize guidance is app navigation: use the shared popover surface, system
type and wrapping keyboard hints. It must not look like terminal output.

## Desk sync

| Element | Where | Rule |
|---|---|---|
| Not synced | the workspace's one-line snackbar (`deskSyncSnackBar`); gallery `desk-sync` | `A tab change did not sync.` when the desk refuses a tab change for good. At most once a minute, with nothing to click: the tab already shows the desk's state again. |

## Harness Device

Harness Device is the menu-bar app for the dial (`device-app/`), on macOS,
Windows and Linux, named **Harness Device** wherever a person sees it.
It sets up
Harness, keeps it running and shows the dial's state; it offers sign-in.
Claude Code, Codex and Orca
need no setting: Harness sets them up once a dial is plugged in. The desktop
app offers and installs it ([Surface families](#surface-families), Menu-bar app offer).

Its menu is the native menu; a row with nothing to say is absent. Its window
has three screens: Install and Sign in at 420 × 320, and Chief models at
420 × 600, whose content scrolls; all in plain HTML and CSS (`device-app/ui/src/styles.css`)
with this document's tokens and type. Hover and press fills are precomputed per
theme: the app runs from macOS 13, older than WebKit's `color-mix()`.

| CSS token | Role here |
| --- | --- |
| `--surface` | Floating surface (`AppMenu.fill`) |
| `--text` | Primary text |
| `--muted` | Metadata |
| `--rim` | Hairline rim |
| `--control` | Neutral control fill (`AppDesktop.field`) |
| `--control-hover` / `--control-press` | `--control` with `--text` 6% / 12% |
| `--accent` | Primary action |
| `--accent-hover` / `--accent-press` | `--accent` with black 8% / 16% |
| `--focus` | 1.5-point focus boundary |
| `--danger` | Error ink |

- Type: dialog heading 17 semibold, 1.3; body 13, 1.45; control 13 medium,
  1.25; metadata 12, 1.35; monospace for the install's last lines.
- Install, working: the spinner, and under it one muted body line, the step:
  `Getting ready…`, `Installing tmux…`, `Downloading Harness…`, and on Linux
  `Finish in the terminal…` while a terminal runs the step that may ask for a
  password. The step is fixed copy, never the script's text.
- Geometry: dialog content inset 24; group / control gap 16 / 8; buttons are
  capsules, 32 high at least, trailing: secondary first, primary last, as the
  desktop's dialogs. The spinner stands still under Reduce Motion.
- Focus: Return takes the primary button, as a dialog's default. A screen with
  only `Cancel` focuses nothing.
- The menu-bar icon is the Harness mark, a template image 18 points tall
  (`device-app/src-tauri/icons/tray.png`, 44x36 px): black on a light bar, white
  on a dark one. The app icon is the design team's Harness app icon, dark: the
  white mark on a near-black rounded tile.
- An on/off setting in the menu is one native check item: one row, its state in
  the check, a label that never changes. Sound is the first.
- **Start at login** is there in every state, last before the first separator.
  Its check is what the system says: Login Items, Windows' Startup Apps or
  Linux's autostart entry. Turned off in Login Items by the person, a click
  opens that page, as only they can turn it on there.
- A choice among named options in the menu is one native submenu of check items,
  the one in force checked. Notifications is the first.
- A menu action that asks for more before it is done ends in `…`; one that acts at
  once has none.
- **Chief models…** is there once Harness is installed and the person is signed
  in, after Open Tim. Its screen, `Chief models`: the two intro lines, then one
  row a task (Talk, Ideas, Think), each above a hairline rim: its name 13
  semibold, a muted 12 line under it, and a trailing pair of radios, `Harness`
  and `Your own`, in `--accent`. `Your own` opens the fields under the row:
  each a 13 medium label over an input 32 high, radius 8, `--control` fill and
  `--rim` edge, a muted 12 help line under the address. The key is masked, and
  where one is saved for the address it shows `Key saved`. The row's state is a
  muted 12 line, `--danger` for `API key rejected` and `Model not responding`.
  A test's result is one body line over the buttons, in `--danger` unless it
  passed. Buttons as everywhere here: `Use Harness`, `Test`, and
  `Save` last as the primary, enabled only after a test passed for the values
  now in the fields. Under the rows: the key line, and the providers in a
  details element, muted 12.
- The dial line names no firmware version: it reads `Updating device…`
  while the firmware updates. **About** opens macOS's standard About panel,
  brought to the front, with the app's name and version and one credits line,
  `Device 0.1.0 · Harness 0.6.58`, a version the app does not know left out.
- **Export logs** is there while Harness is installed. While it runs the row
  is the disabled `Exporting logs…`. Then Finder shows the zip, and a disabled
  line under the row reads `Saved to ~/Desktop/harness-logs-YYYYMMDD-HHMM.zip`,
  or `Export failed:` and `timed out`, `Harness did not answer` or `no file`.
  The line stays until the next export or the app quits.

On Windows and Linux it is the same menu, rows and copy, with these
differences, each an OS limit:

- The icon sits in the tray, the mark at 16 px (32 at 200 %). Windows shows it
  near-black (`tray-dark.png`) on a light taskbar and white (`tray-light.png`)
  on a dark one, and follows a change at once (where Windows does not let it
  follow, it keeps the dark taskbar's); Linux always shows the white one, as no
  common way reads a panel's colour.
  A GNOME desktop without the AppIndicator extension has no tray, so the icon
  shows nowhere (Ubuntu ships the extension).
- **About** opens Tauri's About dialog, in front, with `Harness Device`, the
  version and the same credits line: macOS's standard panel is AppKit's.
- **Export logs** selects the zip in Explorer on Windows; on Linux it opens the
  zip's folder, as the file manager cannot select a file.
- The window has no taskbar button, as it has no Dock icon on macOS.

The menu, top to bottom:

```text
  Device ready
  Signed in
✓ Sound
  Notifications ▸
  Voice language ▸
✓ Start at login
──────────
  Open Tim
  Chief models…
  Export logs
  Saved to ~/Desktop/harness-logs-20261118-1030.zip
  About
  Quit
```

The [gallery](../../device-app/ui/gallery.html) shows every screen in every
state, light and dark, the primary button focused, and the menu-bar icon
on both bars. Build it with `npm run gallery` in `device-app/ui`, then open
the file. A change to a screen
changes the gallery and this section in the same pull request.

## Interaction and review

Every clickable element has a hand cursor, every editor a text cursor.
Settings controls expose purpose, current value and state to accessibility;
neighboring explanatory text alone is not an accessible label. Do not merge
multiple actions into a single settings row. Short popovers use their measured
content height, including enlarged text, before applying the window height cap. Standard
editing, IME, keymap remaps, focus traversal and focus return remain intact.
Pending selectors must be unavailable to pointer, keyboard and accessibility
activation together. A queued selection cannot change an operation's target;
failure or cancellation restores the original control and permits retry.
Opening a modal isolates the workspace and native footer in the accessibility
tree. A late reply cannot restore a dismissed form or act on a different pane.

Review actual system-font renders in both appearances, narrow/short windows,
160–200% text, long names, empty/loading/error states, changed live data and
Increase Contrast. Exercise mouse, keyboard, nested dismissal, drafts and
composition. Use synthetic review data, not real agent launches or permissions.
Inspect the rebuilt app; widget tests alone do not prove native VoiceOver or
physical IME behavior. Record evidence and limitations in the migration ledger.

## UI checklist

Every pull request that changes UI pastes this into its description and ticks
what it checked, or says why an item does not apply:

```text
UI checklist (desktop/design/desktop-design-system.md)
- [ ] ASCII mockup confirmed by the requester before visuals were built
- [ ] Named roles only (AppType, AppPalette/AppSurface, AppDesktop/AppControl,
      AppIcons)
- [ ] Numbers in a column are tabular and right-aligned
- [ ] No emoji in Harness's own UI
- [ ] Color is never the only signal; a trend or state also has a shape or words
- [ ] Light and dark, 160–200% text, long and missing names, empty, loading and
      error states, with screenshots
- [ ] Phone: Phone table sizes, 44-point targets, differences from Desktop listed
- [ ] Copy follows the Naming System
- [ ] Keyboard, focus return and hand cursor (Desktop)
- [ ] A new or changed element updates this document and the gallery
      (test/elements_gallery_test.dart) in this pull request, or it doesn't
      merge
```

## Standard of finish

This specification establishes a direction, not an award or a quality score.
The work is ready for visual review only when:

- Cmd-N, Cmd-P, Rename, Move Pane and an ordinary menu are reviewed together,
  in both appearances, at normal desktop scale. None uses a competing recipe.
- The first intended action is obvious without reading a paragraph. Secondary
  settings are discoverable without turning the main surface into a dashboard.
- Optical alignment, text baselines, icon weight, nested corners and empty space
  hold up with short, long, missing and changing content.
- Hover, focus, stored selection, unavailable and error states stay distinct;
  small text remains readable. Enlarged text receives space instead of clipping.
- Opening, typing, scope changes, child menus and dismissal feel continuous in
  the running app. An attractive still image is insufficient evidence.

Remaining defects and unverified platform behavior belong in the review ledger.
Do not describe the implementation as flawless, Apple's design, or the best Mac
design system. Let the functioning app and the user's review establish its quality.
