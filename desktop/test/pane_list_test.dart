// The List layout's state, without a window (#5144): which panes are rows,
// which viewers go with which row, how a row moves, and that `list` reads as
// the count's default grid wherever a grid's geometry is asked for.
import 'dart:ui' show Rect, Size;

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

TerminalPane _browser(int id, String owner) => TerminalPane(
  id: id,
  machineId: 'm',
  kind: PaneKind.browser,
  ownerAgentId: owner,
);

TerminalPane _finder(int id, String owner, {double? fixedWidth}) =>
    TerminalPane(
      id: id,
      machineId: 'm',
      kind: PaneKind.finder,
      finderRoot: '/work',
      ownerAgentId: owner,
    )..fixedWidth = fixedWidth;

// cap = .7 * (1200 + 10) - 10 = 837; the block's most = 1200 - 10 - 300 = 890.
const _side = Size(1200, 800);
const _minimum = Size(300, 200);
const _chrome = Size(2, 41);
const _portrait = Size(1080, 1920);
const _landscape = Size(1920, 1080);

({List<Rect> tiles, bool resizable}) _layout(
  List<TerminalPane> group, {
  Size side = _side,
  Size screen = _portrait,
  double? block,
}) => paneListGroupLayout(
  group,
  side,
  gap: 10,
  minimum: _minimum,
  screen: screen,
  browserChrome: _chrome,
  block: block,
);

/// Each tile full height of [side], at the [lefts and rights] given in order.
void _expectTiles(
  List<Rect> tiles,
  List<(double, double)> spans, {
  Size side = _side,
}) {
  expect(tiles, hasLength(spans.length));
  for (var i = 0; i < spans.length; i++) {
    expect(
      tiles[i].left,
      moreOrLessEquals(spans[i].$1, epsilon: .01),
      reason: 'tile $i left',
    );
    expect(
      tiles[i].right,
      moreOrLessEquals(spans[i].$2, epsilon: .01),
      reason: 'tile $i right',
    );
    expect(tiles[i].top, 0, reason: 'tile $i top');
    expect(tiles[i].bottom, side.height, reason: 'tile $i bottom');
  }
}

/// The Browser's screen area, its tile less the chrome, has [screen]'s shape.
void _expectScreenShape(Rect tile, Size screen) => expect(
  (tile.width - _chrome.width) / (tile.height - _chrome.height),
  moreOrLessEquals(screen.width / screen.height, epsilon: 1e-9),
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

  test('a group is its pane, then its viewers, Browsers first', () {
    expect(paneListGroup(panes, a1), [a1, web]);
    expect(paneListGroup(panes, a2), [a2]);
    // Where the viewer sits in the tab's order does not change what is drawn.
    expect(paneListGroup([a1, a2, web], a1), [a1, web]);
    // Its Browsers, then its other viewers, each in the tab's order.
    final files = _finder(20, 'a1');
    final first = _browser(21, 'a1'), second = _browser(22, 'a1');
    expect(paneListGroup([files, web, first, a1, a2, second], a1), [
      a1,
      first,
      second,
      files,
      web,
    ]);
  });

  test('a viewer at a fixed width is last, at the right edge', () {
    final rail = _finder(20, 'a1', fixedWidth: 44);
    final browser = _browser(21, 'a1');
    final group = paneListGroup([rail, web, a1, browser], a1);
    expect(group, [a1, browser, web, rail]);
    expect(
      _layout(group).tiles.last.right,
      moreOrLessEquals(_side.width, epsilon: .01),
    );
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

  group('paneListGroupLayout', () {
    final agent = _agent(1, 'a1');
    final browser = _browser(20, 'a1');
    final finder = _finder(21, 'a1');

    test('no viewers: one full tile, not resizable', () {
      final layout = _layout([agent]);
      _expectTiles(layout.tiles, [(0, 1200)]);
      expect(layout.resizable, isFalse);
    });

    test('a portrait Browser alone is its screen\'s shape wide', () {
      final layout = _layout([agent, browser]);
      _expectTiles(layout.tiles, [(0, 761.06), (771.06, 1200)]);
      expect(layout.tiles[1].width, moreOrLessEquals(428.94, epsilon: .01));
      _expectScreenShape(layout.tiles[1], _portrait);
      expect(layout.resizable, isTrue);
    });

    test('a landscape Browser alone is capped at the 70% block', () {
      final layout = _layout([agent, browser], screen: _landscape);
      _expectTiles(layout.tiles, [(0, 353), (363, 1200)]);
      expect(layout.resizable, isTrue);
    });

    test('a portrait Browser beside a Finder keeps its shape', () {
      final layout = _layout([agent, browser, finder]);
      _expectTiles(layout.tiles, [(0, 353), (363, 791.94), (801.94, 1200)]);
      _expectScreenShape(layout.tiles[1], _portrait);
      expect(layout.resizable, isTrue);
    });

    test('a landscape Browser never squeezes a Finder below the minimum', () {
      final layout = _layout([agent, browser, finder], screen: _landscape);
      _expectTiles(layout.tiles, [(0, 353), (363, 890), (900, 1200)]);
      expect(layout.tiles[1].width, 527);
      expect(layout.tiles[2].width, 300);
      expect(layout.resizable, isTrue);
    });

    test(
      'a collapsed Finder keeps its width and the Browser takes the rest',
      () {
        final collapsed = _finder(22, 'a1', fixedWidth: 44);
        final layout = _layout([agent, browser, collapsed]);
        _expectTiles(layout.tiles, [(0, 353), (363, 1146), (1156, 1200)]);
        expect(layout.resizable, isTrue);
      },
    );

    test('only a Finder: today\'s 70% block, on the right', () {
      final layout = _layout([agent, finder]);
      _expectTiles(layout.tiles, [(0, 353), (363, 1200)]);
      expect(layout.resizable, isTrue);
    });

    test('only a Finder with a fixed width: that width, not resizable', () {
      final pinned = _finder(22, 'a1', fixedWidth: 260);
      final layout = _layout([agent, pinned]);
      _expectTiles(layout.tiles, [(0, 930), (940, 1200)]);
      expect(layout.resizable, isFalse);
    });

    test('two Browsers share the Browser\'s part evenly', () {
      final second = _browser(23, 'a1');
      final layout = _layout([agent, browser, second]);
      // The shape (428.94) is below the block's least, 300 + 10 + 300.
      _expectTiles(layout.tiles, [(0, 580), (590, 890), (900, 1200)]);
      expect(layout.resizable, isTrue);
    });

    test('a stored block is used, held between the minimums', () {
      _expectTiles(_layout([agent, browser], block: .5).tiles, [
        (0, 595),
        (605, 1200),
      ]);
      // .9 would leave the agent 79: it keeps the minimum.
      _expectTiles(_layout([agent, browser], block: .9).tiles, [
        (0, 300),
        (310, 1200),
      ]);
      // .1 would leave the Browser 111: it keeps the minimum.
      _expectTiles(_layout([agent, browser], block: .1).tiles, [
        (0, 890),
        (900, 1200),
      ]);
      final both = _layout([agent, browser, finder], block: .5);
      _expectTiles(both.tiles, [(0, 580), (590, 890), (900, 1200)]);
      expect(both.resizable, isTrue);
    });

    test('a short side holds a portrait Browser at the minimum', () {
      const short = Size(1200, 300);
      final layout = _layout([agent, browser], side: short);
      _expectTiles(layout.tiles, [(0, 890), (900, 1200)], side: short);
      expect(layout.resizable, isTrue);
    });

    test('a side too narrow for both minimums: the 70% block shared evenly, '
        'not resizable', () {
      const narrow = Size(560, 800);
      final layout = _layout([agent, browser, finder], side: narrow);
      // cap = .7 * 570 - 10 = 389, two viewers of (389 - 10) / 2.
      _expectTiles(layout.tiles, [
        (0, 161),
        (171, 360.5),
        (370.5, 560),
      ], side: narrow);
      for (final tile in layout.tiles) {
        expect(tile.width, greaterThanOrEqualTo(0));
      }
      for (var i = 1; i < layout.tiles.length; i++) {
        expect(
          layout.tiles[i].left,
          greaterThanOrEqualTo(layout.tiles[i - 1].right),
        );
      }
      expect(layout.resizable, isFalse);
    });
  });
}
