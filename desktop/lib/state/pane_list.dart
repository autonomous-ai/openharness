import 'dart:ui' show Rect;

import 'pane_arrangement.dart';
import 'swarm.dart';
import 'terminal_pane.dart';

// The List layout's rows (#5144), worked out from a tab's one order
// (`Swarm.panes`): nothing here stores anything, so List can never hold an
// order of its own.

/// The pane in [panes] whose viewer [viewer] is — the terminal it opened
/// beside — or null for a pane nobody here owns (a terminal, the companion,
/// a Finder whose chat is in another tab).
TerminalPane? paneListOwnerOf(List<TerminalPane> panes, TerminalPane viewer) {
  for (final pane in panes) {
    if (pane != viewer && viewer.viewsAgent(pane.machineId, pane.agentId)) {
      return pane;
    }
  }
  return null;
}

/// One row per pane, in the tab's order, except the viewers a pane of the tab
/// owns: those move, show and close with their owner's row.
List<TerminalPane> paneListRows(List<TerminalPane> panes) => [
  for (final pane in panes)
    if (paneListOwnerOf(panes, pane) == null) pane,
];

/// The row [paneId] is on: its own, or its owner's for an owned viewer.
TerminalPane? paneListRowOf(List<TerminalPane> panes, int? paneId) {
  final pane = panes.where((p) => p.id == paneId).firstOrNull;
  if (pane == null) return null;
  return paneListOwnerOf(panes, pane) ?? pane;
}

/// What [row] draws on the right: the viewers it owns in the tab's order, then
/// itself, as a grid draws a viewer left of its terminal.
List<TerminalPane> paneListGroup(List<TerminalPane> panes, TerminalPane row) =>
    [
      for (final pane in panes)
        if (pane != row && pane.viewsAgent(row.machineId, row.agentId)) pane,
      row,
    ];

/// [panes] with [row] and its viewers taken out and put back as the row at
/// [toRow] (clamped): a move, never a swap, and no other pane changes place
/// relative to the rest.
List<TerminalPane> paneListMoved(
  List<TerminalPane> panes,
  TerminalPane row,
  int toRow,
) {
  final rows = paneListRows(panes);
  final from = rows.indexOf(row);
  if (from < 0) return panes.toList();
  final to = toRow.clamp(0, rows.length - 1);
  if (to == from) return panes.toList();
  final group = paneListGroup(panes, row).toSet();
  final moved = [
    for (final pane in panes)
      if (group.contains(pane)) pane,
  ];
  final rest = [
    for (final pane in panes)
      if (!group.contains(pane)) pane,
  ];
  final others = [
    for (final other in rows)
      if (other != row) other,
  ];
  // In front of the row it lands before, and of that row's viewers sitting
  // right in front of it; last past the end. A viewer elsewhere in the order
  // (a reorder from another computer moves agent panes only) is not where
  // its row is, so it places nothing.
  if (to >= others.length) return rest..addAll(moved);
  final next = others[to];
  var at = rest.indexOf(next);
  while (at > 0 && rest[at - 1].viewsAgent(next.machineId, next.agentId)) {
    at--;
  }
  return rest..insertAll(at, moved);
}

/// The selected group's tiles, as fractions of the right side, in
/// [paneListGroup]'s order: the [viewers] share the left of today's 70/30
/// evenly and the pane keeps the right.
List<Rect> paneListGroupTiles(int viewers) {
  if (viewers == 0) return const [Rect.fromLTRB(0, 0, 1, 1)];
  final split = PaneArrangement.viewerBesideTerminal.tiles.first.right;
  return [
    for (var i = 0; i < viewers; i++)
      Rect.fromLTRB(split * i / viewers, 0, split * (i + 1) / viewers, 1),
    Rect.fromLTRB(split, 0, 1, 1),
  ];
}

/// Whether [tab] draws as List: it is in List and has two rows or more. One
/// row draws as today, and List comes back with the second. Zoom is the
/// canvas's to weigh.
bool paneListShownIn(Swarm tab) =>
    tab.inList && paneListRows(tab.panes).length >= 2;

/// The row [tab] shows on the right: the focused pane's row, else the first.
TerminalPane? paneListSelectedIn(Swarm tab) =>
    paneListRowOf(tab.panes, tab.focusedPaneId) ??
    paneListRows(tab.panes).firstOrNull;
