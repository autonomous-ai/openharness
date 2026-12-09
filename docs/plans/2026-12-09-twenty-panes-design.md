# A tab holds up to 20 panes (#4963)

## Why

A larger builder team should fit in one team tab: a PM and up to 19 builders. Today a tab holds 9 panes.

## Where the 9 is (read in the code, 2026-12-09)

- **The backend desk** (`backend/src/lib/desk.ts`, `DESK_MAX_PANES = 9`): a tab's `panes` (`deskTabSchema`, so `seed` and
  `parseTabs` drop a whole tab of more), its layout `sizes` (at most 9 tiles), `pane.add` (does nothing on a full tab),
  and the preset keys (`/^[2-9]$/`).
- **Desktop:** `deskTabFull` (`app_state.dart`), `_freezeDeskLayouts` (skips a tab of more than 9), the main+grid shapes
  (`pane_preset.dart`, only up to 9), `PaneLayoutStore.maxPanes = 9` (the legacy single-layout file), refusal copy that
  names 9, tests and docs.
- **Mobile:** `PaneLayoutStore.maxPanes = 9` (legacy file).
- Desktop and mobile themselves already allow 64 panes a tab (`AppNotifier.maxPanes`). The terminal client (`tui/`)
  also reads the desk, but it is out of scope by the user's word (2026-12-09): the team no longer maintains it, and
  this change leaves `tui/` untouched.
- ⌘1–⌘9 select tabs, not panes; the pane-by-number commands have no key.
- The pane area already scrolls when panes do not fit (#4811, #4864); each terminal keeps its 40×12 floor.
- `scripts/watch-builders.sh` already runs one `harness watch` per builder: the 8 is the names in one watch and is not
  reached; a computer takes 64 watches. Builders on other computers: at most 4 other computers watch harnesses on one
  computer at once (`HARNESS_WATCHES_MAX`).

## Goal

A tab holds up to 20 panes on every surface that shows the desk, with no other behavior change. Decided (Ken, approach
A; PM 2026-12-09):
- The backend desk's cap goes from 9 to 20 in this pull request, with every spot that assumes 9 (above).
- ⌘1–⌘9 keep selecting tabs. Panes are reached by click and the existing spatial pane keys (⌘H/J/K/L, ⌘ arrows).
- Each terminal keeps its 40×12 floor; the pane area scrolls, as today.
- `watch-builders.sh` keeps one watch per builder, checked with 20 builders on one computer; `docs/joining.md` states the
  limits (20 panes a tab; at most 4 other computers watching one computer). `harness watch` is unchanged.

Non-goals: no new keys, no new layout shapes beyond what the existing presets give at 10–20 panes (the lattice and
`auto`), no change to the 64-pane app limit or to `harness watch`.

## Design

- **One number per side.** The backend's `DESK_MAX_PANES` becomes 20, and the preset key rule accepts 2–20. The apps'
  desk cap follows one constant each (Desktop, mobile) set to 20, used by `deskTabFull`, `_freezeDeskLayouts` and the
  legacy layout file; the main+grid shapes are offered up to 20 where their tiles keep the floor.
- **Shapes at 10–20 panes:** the existing default for 6+ (`auto`: columns by width ÷ floor width, rows past the
  viewport, scrolling) and the lattice. No new shape.
- **Copy:** every refusal or doc that names 9 names 20 (short, Naming System).
- **Script and docs:** `watch-builders.sh` unchanged in behavior; checked with 20 builders. `docs/joining.md`
  `## Limits` gains the two limits. `docs/keyboard.md`'s line on ⌘1–⌘9 stays (tabs).

## Data (docs/feature-design-rules.md)

The desk is synced data (`Desk.tabs`, one document per user, written by `POST /api/desk/ops`).

1. **Growth:** unchanged in kind: a tab holds up to 20 `(machineId, agentId)` pairs instead of 9, each once, and
   `sizes` up to 20 tiles per arrangement (16 arrangements a tab, `DESK_MAX_SIZES`; a write may carry at most 64, as
   many as a window keeps); 24 tabs a desk. Bound per desk: 24 × 20 panes. Records are deleted as today
   (`pane.remove`, `tab.close`).
2. **Concurrency:** unchanged: ops are idempotent and applied in order under `revision`; a full tab still drops
   `pane.add`, at 20.
3. **Read cost:** the desk is read whole. Its worst case, measured with the backend's own serialization (24 tabs,
   the longest ids, every preset, 16 arrangements of 20 tiles in the longest number JSON prints, the longest tmux
   layout), depends on the characters: names, agent ids, keys and the tmux layout take any language.

   | Characters | 20 panes a tab | 64 panes a tab (seeded) |
   |---|---|---|
   | ASCII | 1.09 MB (test: under 1.1 MB) | 1.43 MB (test: under 1.5 MB) |
   | CJK (3 bytes in UTF-8) | 1.53 MB | 2.19 MB |
   | Escaped by JSON (`\u0001`, 6 bytes) | 2.19 MB | 3.35 MB |

   A heavy real desk is ~175 KB. All are far under MongoDB's 16 MiB document; one ops body is held to 2 MiB.
4. **Scale:** 10× (200 panes a tab) is not allowed: the schema caps at 20. The first warning is the desk's document
   size; the plan names it.
5. **Compatibility:** every reader of `Desk.tabs` is listed by the plan (backend `parseTabs`, `agentMessages`, `zoo`,
   control routes; Desktop; mobile). An older app meeting a tab of more than 9 panes skips that
   tab's layout and keeps every pane, without crashing (`_freezeDeskLayouts` today); an older app cannot add a 10th
   pane (the backend accepts it, the old app's own check refuses first). A test on each app shows a tab over its own
   limit keeps its panes and drops only its layout.
6. **Migration and rollback:** no data migration. Order: backend first, then Desktop and mobile. **Read leniently,
   write strictly** (PM, 2026-12-09): `parseTabs` accepts a tab of up to the apps' own limit (64 panes) and keeps every
   pane, dropping only a layout over the cap; only writes (`pane.add`, `seed`) are held at 20. So a rollback, or a lower
   cap later, never loses a tab or a pane for the count alone. (A backend rolled back to the release before this one
   drops on read, whole, every tab it cannot parse: a tab of more than 9 panes, and any tab whose layout holds a preset
   keyed 10 or more or an arrangement of more than 9 tiles, which a window keeps after those panes close, so a 3-pane
   tab can be lost too. Once this release has stored such a layout, it is fixed forward.)
7. **Audience:** unchanged: the desk is the owner's, read and written under their session; shared tabs keep their rule.
8. **Identity:** unchanged.
9. **Failure:** `pane.add` on a full tab is dropped as today; the app shows its existing refusal with 20. A write that
   drops a pane or a layout entry over the cap logs one line of counts (`desk write dropped what is over the cap`),
   with no user, tab, machine or agent.
10. **Platforms:** backend; Desktop on macOS, Windows, Linux; mobile on iOS and Android.

## Tests

- Backend: a tab of 20 panes and a layout of 20 tiles are accepted; 21 is refused as 10 is today; preset keys 2–20;
  `parseTabs` keeps a tab of more than 20 (up to 64) with every pane and drops only a layout over the cap; a write past 20 (`pane.add`, `seed`) is refused.
- Desktop: a Flutter test that opens 20 panes in a tab and clicks through them as a person does (focus each, the area
  scrolls to it); the 21st is refused with the existing copy; a tab of more panes than the app's limit from the desk
  keeps its panes and skips its layout.
- Mobile: the same limit; a tab over its limit keeps its panes.
- The design doc and gallery change only if what is shown changes (the refusal copy).
- `watch-builders.sh`: 20 builders on one computer, each watched (a local check).

## Numbers

Frame time and memory on Desktop with 9 and with 20 panes, before and after (the panes are live terminals).

## Platforms

Backend; Desktop (macOS, Windows, Linux); mobile (iOS, Android). The terminal client is out of scope (user, 2026-12-09).
