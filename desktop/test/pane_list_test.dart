// The List layout's state, without a window (#5144): which panes are rows,
// which viewers go with which row, how a row moves, and that `list` reads as
// the count's default grid wherever a grid's geometry is asked for.
import 'dart:ui' show Rect;

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/desk_sync.dart' show deskMaxPanes;
import 'package:harness/state/pane_arrangement.dart';
import 'package:harness/state/pane_list.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/swarm.dart';
import 'package:harness/state/terminal_pane.dart';

TerminalPane _agent(int id, String agentId) =>
    TerminalPane(id: id, machineId: 'm', agentId: agentId);

TerminalPane _web(int id, String owner) => TerminalPane(
  id: id,
  machineId: 'm',
  kind: PaneKind.web,
  ownerAgentId: owner,
);

Swarm _listTab(List<TerminalPane> panes) {
  final tab = Swarm(id: 't')..panes.addAll(panes);
  for (var n = 2; n <= deskMaxPanes; n++) {
    tab.presets[n] = PanePreset.list;
  }
  return tab;
}

void main() {
  final web = _web(10, 'a1');
  final a1 = _agent(1, 'a1');
  final a2 = _agent(2, 'a2');
  final companion = TerminalPane(
    id: 11,
    machineId: 'm',
    kind: PaneKind.companion,
  );
  // A Finder whose chat is in another tab: nobody here owns it.
  final finder = TerminalPane(
    id: 12,
    machineId: 'm',
    kind: PaneKind.finder,
    finderRoot: '/work',
    ownerAgentId: 'a9',
  );
  final panes = [web, a1, a2, companion, finder];

  test('rows leave out the viewers their owners hold', () {
    expect(paneListRows(panes), [a1, a2, companion, finder]);
    expect(paneListOwnerOf(panes, web), a1);
    expect(paneListOwnerOf(panes, finder), isNull);
    expect(paneListOwnerOf(panes, companion), isNull);
    expect(paneListOwnerOf(panes, a1), isNull);
  });

  test('a viewer\'s row is its owner\'s', () {
    expect(paneListRowOf(panes, web.id), a1);
    expect(paneListRowOf(panes, a2.id), a2);
    expect(paneListRowOf(panes, finder.id), finder);
    expect(paneListRowOf(panes, null), isNull);
    expect(paneListRowOf(panes, 99), isNull);
  });

  test('a group is its viewers, then its pane', () {
    expect(paneListGroup(panes, a1), [web, a1]);
    expect(paneListGroup(panes, a2), [a2]);
    // Where the viewer sits in the tab's order does not change what is drawn.
    expect(paneListGroup([a1, a2, web], a1), [web, a1]);
  });

  test('a move removes and inserts, never swaps, and keeps groups whole', () {
    final a3 = _agent(3, 'a3');
    final a4 = _agent(4, 'a4');
    final order = [web, a1, a2, a3, a4];
    expect(paneListMoved(order, a1, 2), [a2, a3, web, a1, a4]);
    expect(paneListMoved(order, a4, 0), [a4, web, a1, a2, a3]);
    // A row past either end lands at that end.
    expect(paneListMoved(order, a1, 99), [a2, a3, a4, web, a1]);
    expect(paneListMoved(order, a4, -3), [a4, web, a1, a2, a3]);
    // To its own row: the same order.
    expect(paneListMoved(order, a1, 0), order);
    expect(paneListMoved(order, a3, 2), order);
  });

  test('a move lands next to its row even when that row\'s viewer sits '
      'apart from it', () {
    final a3 = _agent(3, 'a3');
    // A reorder from another computer moves agent panes only, so a1's viewer
    // can stay in front of a2: the rows read a2, a1, a3.
    final order = [web, a2, a1, a3];
    expect(paneListMoved(order, a3, 1), [web, a2, a3, a1]);
    expect(paneListRows(paneListMoved(order, a3, 1)), [a2, a3, a1]);
    // Before a row whose viewer is right in front of it: before the viewer.
    expect(paneListMoved([a2, web, a1, a3], a3, 1), [a2, a3, web, a1]);
  });

  test(
    'group tiles: the viewers share the left 70%, the pane the right 30%',
    () {
      expect(paneListGroupTiles(0), [const Rect.fromLTRB(0, 0, 1, 1)]);
      expect(paneListGroupTiles(1), PaneArrangement.viewerBesideTerminal.tiles);
      expect(paneListGroupTiles(2), [
        const Rect.fromLTRB(0, 0, .35, 1),
        const Rect.fromLTRB(.35, 0, .7, 1),
        const Rect.fromLTRB(.7, 0, 1, 1),
      ]);
    },
  );

  test('List shows from two rows', () {
    final alone = _listTab([web, a1]);
    expect(alone.inList, isTrue);
    expect(paneListShownIn(alone), isFalse, reason: 'one row: drawn as today');
    expect(paneListShownIn(_listTab([a1, a2])), isTrue);
    expect(
      paneListShownIn(Swarm(id: 'grid')..panes.addAll([a1, a2])),
      isFalse,
      reason: 'a grid tab',
    );
  });

  test('the selected row is the focused pane\'s row, else the first', () {
    final tab = _listTab([web, a1, a2]);
    expect(paneListSelectedIn(tab), a1, reason: 'nothing focused');
    tab.focusedPaneId = a2.id;
    expect(paneListSelectedIn(tab), a2);
    tab.focusedPaneId = web.id;
    expect(paneListSelectedIn(tab), a1, reason: 'a viewer selects its owner');
  });

  test('list reads as the default grid wherever geometry is asked', () {
    for (var n = 2; n <= deskMaxPanes; n++) {
      expect(
        PanePreset.list.tilesFor(n),
        PanePreset.defaultFor(n)!.tilesFor(n),
        reason: '$n panes',
      );
      expect(PanePreset.forCount(n), isNot(contains(PanePreset.list)));
    }
    expect(
      PanePreset.list.tilesFor(7, columns: 2),
      PanePreset.auto.tilesFor(7, columns: 2),
      reason: 'the measured columns, as the grid has them',
    );
    expect(PanePreset.list.tilesFor(1), [const Rect.fromLTRB(0, 0, 1, 1)]);
    expect(PanePreset.list.tilesFor(0), isEmpty);
    expect(PanePreset.list.id, 'list');
    expect(PanePreset.list.label, 'List');
    expect(PanePreset.byId('list'), PanePreset.list);
    expect(PanePreset.list.supportsCount(1), isFalse);
    expect(PanePreset.list.supportsCount(2), isTrue);
    expect(PanePreset.list.supportsCount(64), isTrue);
    expect(
      PanePreset.matchingChoice(4, PanePreset.list.tilesFor(4)),
      PanePreset.quad,
    );
  });

  test('a List tab reads in its own order, and stays List as panes go', () {
    final a3 = _agent(3, 'a3');
    final tab = _listTab([a1, a2, a3]);
    // A stale arrangement that reads the other way round.
    tab.savePaneSizes(
      '3:manual',
      PaneArrangement(const [
        Rect.fromLTRB(2 / 3, 0, 1, 1),
        Rect.fromLTRB(1 / 3, 0, 2 / 3, 1),
        Rect.fromLTRB(0, 0, 1 / 3, 1),
      ]),
    );
    expect(tab.panesInReadingOrder, [a1, a2, a3]);
    tab.remove(a2);
    expect(tab.panes, [a1, a3]);
    expect(tab.presets.values.toSet(), {PanePreset.list});
    expect(tab.presets.keys, [for (var n = 2; n <= deskMaxPanes; n++) n]);
    tab.forgetPreset(2);
    expect(tab.inList, isTrue);
    expect(tab.presets[2], PanePreset.list);

    final grid = Swarm(id: 'grid')
      ..presets[2] = PanePreset.rows
      ..presets[3] = PanePreset.cols3;
    expect(grid.inList, isFalse);
    grid.forgetPreset(2);
    expect(grid.presets, {3: PanePreset.cols3});
  });
}
