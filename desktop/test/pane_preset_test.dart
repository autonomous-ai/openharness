// The shape you pick is the shape you get.
//
// Every preset carries a list of unit rectangles (`PanePreset.tiles`). The
// palette PAINTS that list, so if the grid ever laid tiles out somewhere else,
// the picker would be advertising a shape the app does not build — and the only
// symptom would be a person picking the wrong one. So these tests measure the
// real laid-out tiles and hold them against the same list.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/desk_sync.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/widgets/pane_grid.dart';

AppNotifier _withPanes(int n) {
  final notifier = AppNotifier(
    config: AppConfig.dev,
    authSession: AuthSession(),
    configStore: null,
  );
  for (var i = 0; i < n; i++) {
    notifier.panes.add(TerminalPane(id: i, machineId: 'm', agentId: 'a$i'));
  }
  return notifier;
}

/// Where each tile actually landed, as fractions of the grid.
Future<List<Rect>> _layout(
  WidgetTester tester,
  AppNotifier notifier, {
  bool swarmMode = false,
  Size size = const Size(1600, 1500),
}) async {
  // Measure the entire canvas, including panes below the visible scroll area.
  await tester.binding.setSurfaceSize(size);
  await tester.pumpWidget(
    MaterialApp(
      home: PaneGrid(notifier: notifier, swarmMode: swarmMode),
    ),
  );
  await tester.pump();
  final grid = tester.getRect(find.byType(PaneGrid));
  // Find every cell in one tree walk instead of scanning the whole tree twice
  // per pane, and require each key exactly once before measuring the same
  // rendered corners as getRect. Offstage too: a tab's grid lays a tile out of
  // view where it is, unpainted (#5612).
  final cellKeys = {for (final pane in notifier.panes) pane.cellKey};
  final cells = find
      .byWidgetPredicate(
        (widget) => cellKeys.contains(widget.key),
        skipOffstage: false,
      )
      .evaluate()
      .toList();
  expect(cells.map((cell) => cell.widget.key), unorderedEquals(cellKeys));
  final rectanglesByKey = {
    for (final cell in cells) cell.widget.key: _cellRect(cell),
  };
  final rectangles = [
    for (final pane in notifier.panes) rectanglesByKey[pane.cellKey]!,
  ];
  final height = rectangles.fold<double>(
    grid.height,
    (height, rect) => (rect.bottom - grid.top).clamp(height, double.infinity),
  );
  return [
    for (final r in rectangles)
      () {
        return Rect.fromLTRB(
          (r.left - grid.left) / grid.width,
          (r.top - grid.top) / height,
          (r.right - grid.left) / grid.width,
          (r.bottom - grid.top) / height,
        );
      }(),
  ];
}

Rect _cellRect(Element cell) {
  final box = cell.renderObject! as RenderBox;
  return Rect.fromPoints(
    box.localToGlobal(Offset.zero),
    box.localToGlobal(box.size.bottomRight(Offset.zero)),
  );
}

/// Dividers eat a few pixels, so an edge lands near its fraction, not on it.
/// 0.02 of 1600px is 32px — wide enough for any divider, far too narrow to let
/// a half pass as a third.
void _expectShape(List<Rect> actual, List<Rect> want) {
  expect(actual.length, want.length);
  for (var i = 0; i < want.length; i++) {
    expect(actual[i].left, closeTo(want[i].left, 0.02), reason: 'tile $i left');
    expect(actual[i].top, closeTo(want[i].top, 0.02), reason: 'tile $i top');
    expect(
      actual[i].right,
      closeTo(want[i].right, 0.02),
      reason: 'tile $i right',
    );
    expect(
      actual[i].bottom,
      closeTo(want[i].bottom, 0.02),
      reason: 'tile $i bottom',
    );
  }
}

/// [_expectShape], except that past [deskMaxArrangedTiles] tiles Main left's
/// main pane is taller than the area even at 3000px, and a tab's grid draws
/// it area-tall, still while the rest scroll (#4864, #5612): only its column
/// is held to its slot.
void _expectSlots(List<Rect> actual, List<Rect> want) {
  if (want.length <= deskMaxArrangedTiles) return _expectShape(actual, want);
  _expectShape(actual.skip(1).toList(), want.skip(1).toList());
  expect(actual.first.left, closeTo(want.first.left, 0.02), reason: 'main');
  expect(actual.first.right, closeTo(want.first.right, 0.02), reason: 'main');
  expect(actual.first.top, closeTo(0, 0.02), reason: 'main');
}

void main() {
  testWidgets(
    'automatic Tab layouts match the prior geometry at narrow and wide sizes',
    (tester) async {
      for (final size in [const Size(880, 600), const Size(1800, 900)]) {
        for (final count in [6, 17]) {
          final notifier = _withPanes(count);
          notifier.setPreset(count, PanePreset.auto);
          final legacy = await _layout(tester, notifier, size: size);
          final swarm = await _layout(
            tester,
            notifier,
            size: size,
            swarmMode: true,
          );
          for (var i = 0; i < count; i++) {
            expect(
              (swarm[i].topLeft - legacy[i].topLeft).distance,
              lessThan(0.000001),
            );
            expect(
              (swarm[i].bottomRight - legacy[i].bottomRight).distance,
              lessThan(0.000001),
            );
          }
          await tester.pumpWidget(const SizedBox());
          notifier.dispose();
        }
      }
    },
  );

  for (final count in [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 16, 20, 32, 64]) {
    for (final preset in PanePreset.forCount(count)) {
      testWidgets('$count tiles · ${preset.id} is laid out as it is drawn', (
        tester,
      ) async {
        final notifier = _withPanes(count);
        notifier.setPreset(count, preset);
        // Tall enough that a main pane beside ten rows (20 tiles) fits: a tile
        // taller than the area is drawn area-tall and follows the scroll
        // (#4864), so its drawn box is not its slot on the canvas.
        const size = Size(1600, 3000);
        final legacy = await _layout(tester, notifier, size: size);
        _expectSlots(legacy, preset.tilesFor(count));
        final swarm = await _layout(
          tester,
          notifier,
          swarmMode: true,
          size: size,
        );
        _expectSlots(swarm, preset.tilesFor(count));
        // Nor is that main pane compared across the two grids: only the
        // tab's grid draws it area-tall.
        for (var i = count > deskMaxArrangedTiles ? 1 : 0; i < count; i++) {
          expect(
            (swarm[i].topLeft - legacy[i].topLeft).distance,
            lessThan(0.000001),
          );
          expect(
            (swarm[i].bottomRight - legacy[i].bottomRight).distance,
            lessThan(0.000001),
          );
        }
        await tester.pumpWidget(const SizedBox());
        notifier.dispose();
      });
    }
  }

  test('every size but one tile has something to choose', () {
    // The first cut offered nothing above four, on the theory that the window
    // decides. The window decides how many columns FIT; it does not decide how
    // many someone wants.
    expect(PanePreset.forCount(1), isEmpty);
    for (var n = 2; n <= deskMaxArrangedTiles; n++) {
      expect(PanePreset.forCount(n).length, greaterThan(1), reason: '$n tiles');
    }
  });

  testWidgets('five tiles: a full-height middle, two stacked either side', (
    tester,
  ) async {
    // Drawn on paper and handed over: three columns, the middle one whole, the
    // outer two split. The numbers in that drawing are the tile order — 1 and 4
    // down the left, 2 in the middle, 3 and 5 down the right — so a person
    // reading across the top gets 1, 2, 3.
    final notifier = _withPanes(5);
    final shape = await _layout(tester, notifier);

    expect(shape[0].right, closeTo(1 / 3, 0.02), reason: 'tile 1: left column');
    expect(shape[0].bottom, closeTo(1 / 2, 0.02), reason: 'tile 1: top half');
    expect(
      shape[1].top,
      closeTo(0, 0.02),
      reason: 'tile 2 runs the full height',
    );
    expect(shape[1].bottom, closeTo(1, 0.02));
    expect(shape[2].left, closeTo(2 / 3, 0.02), reason: 'tile 3: right column');
    expect(
      shape[3].top,
      closeTo(1 / 2, 0.02),
      reason: 'tile 4 is under tile 1',
    );
    expect(
      shape[4].left,
      closeTo(2 / 3, 0.02),
      reason: 'tile 5 is under tile 3',
    );
    expect(shape[4].bottom, closeTo(1, 0.02));
  });

  test('a big grid offers concrete balanced arrangements', () {
    expect(PanePreset.forCount(5).first, PanePreset.middleMain);
    for (var count = 5; count <= deskMaxPanes; count++) {
      for (final preset in PanePreset.forCount(count)) {
        final columns = preset.statedColumns;
        // A shape that is not a lattice carries its own rectangles instead —
        // `middleMain` is a full-height column with two stacked either side, and
        // no column count describes that.
        if (columns == null) {
          expect(preset.tilesFor(count).length, count, reason: preset.id);
          continue;
        }
        // More columns than tiles is the same grid with empty air in it.
        expect(columns <= count, isTrue, reason: '$columns cols, $count tiles');
      }
    }
  });

  test('2 to 20 tiles offer the shapes and defaults they offered before', () {
    // Pinned as they were before tabs passed 20 (#5612): up to
    // [deskMaxArrangedTiles] tiles nothing changes.
    const balanced = [
      PanePreset.balanced2,
      PanePreset.balanced3,
      PanePreset.balanced4,
      PanePreset.balanced5,
    ];
    const mains = [PanePreset.mainAndGrid, PanePreset.mainOverGrid];
    final offered = {
      2: const [PanePreset.columns, PanePreset.rows],
      3: const [
        PanePreset.cols3,
        PanePreset.twoOverOne,
        PanePreset.oneOverTwo,
        PanePreset.mainLeft,
        PanePreset.mainRight,
        PanePreset.rows,
      ],
      4: const [
        PanePreset.quad,
        PanePreset.mainAndStack,
        PanePreset.mainOverGrid,
        PanePreset.cols4,
        PanePreset.rows,
      ],
      5: const [
        PanePreset.middleMain,
        PanePreset.balanced3,
        PanePreset.twoOverThree,
        PanePreset.mainAndGrid,
        PanePreset.mainOverGrid,
        PanePreset.cols5,
      ],
      6: const [PanePreset.balanced2, PanePreset.balanced3, ...mains],
      for (final count in [7, 8, 11, 12, 16])
        count: [...balanced.take(3), ...mains],
      9: const [
        PanePreset.balanced2,
        PanePreset.balanced3,
        PanePreset.balanced5,
        ...mains,
      ],
      for (final count in [10, 13, 14, 15, 17, 18, 19, 20])
        count: [...balanced, ...mains],
    };
    expect(offered.keys, unorderedEquals([for (var n = 2; n <= 20; n++) n]));
    for (var count = 2; count <= deskMaxArrangedTiles; count++) {
      expect(PanePreset.forCount(count), offered[count], reason: '$count');
      expect(PanePreset.paletteFor(count), [
        ...offered[count]!,
        PanePreset.list,
      ], reason: '$count');
      expect(PanePreset.defaultFor(count), switch (count) {
        2 => PanePreset.splitLong,
        3 => PanePreset.cols3,
        4 => PanePreset.quad,
        5 => PanePreset.middleMain,
        _ => PanePreset.auto,
      }, reason: '$count');
    }
  });

  for (final count in [21, 25, 64, 128]) {
    test('$count tiles offer Main left and List, and show Main left', () {
      expect(PanePreset.paletteFor(count), [
        PanePreset.mainAndGrid,
        PanePreset.list,
      ]);
      expect(PanePreset.forCount(count), [PanePreset.mainAndGrid]);
      expect(PanePreset.defaultFor(count), PanePreset.mainAndGrid);
      for (final preset in PanePreset.values) {
        expect(
          preset.supportsCount(count),
          preset == PanePreset.mainAndGrid || preset == PanePreset.list,
          reason: preset.id,
        );
      }
      // List draws its grid's geometry as the count's default.
      expect(
        PanePreset.list.tilesFor(count),
        PanePreset.mainAndGrid.tilesFor(count),
      );
    });
  }

  test(
    'the lattice drawn is the lattice built, row-major with a short last row',
    () {
      // Seven tiles in three columns is three rows, the last holding one.
      final tiles = PanePreset.cols3.tilesFor(7);
      expect(tiles.length, 7);
      expect(tiles.first, const Rect.fromLTRB(0, 0, 1 / 3, 1 / 3));
      expect(tiles[3].top, closeTo(1 / 3, 1e-9), reason: 'second row starts');
      expect(tiles.last.left, closeTo(0, 1e-9), reason: 'last row starts left');
    },
  );

  test('an id written by the build that named columns by hand still opens', () {
    // Saved layouts from before the column count was general must not silently
    // fall back to the default shape.
    expect(PanePreset.byId('threeColumns'), PanePreset.cols3);
    expect(PanePreset.byId('fourColumns'), PanePreset.cols4);
  });

  test('every offered preset describes exactly that many tiles', () {
    for (var count = 2; count <= deskMaxPanes; count++) {
      for (final preset in PanePreset.forCount(count)) {
        expect(preset.tilesFor(count).length, count, reason: preset.id);
      }
    }
  });

  test('ids are what persist, and they are not the enum order', () {
    // Reordering the enum must not silently repoint saved layouts at a
    // different shape, so the id is the NAME. Round-trip proves it.
    for (final preset in PanePreset.values) {
      expect(PanePreset.byId(preset.id), preset);
    }
    expect(PanePreset.byId('a shape from a newer release'), isNull);
    expect(PanePreset.byId(null), isNull);
  });

  testWidgets('two tiles are separated by exactly one gap', (tester) async {
    // Measured against [kPaneGap] rather than against a number typed here:
    // these three tests asserted a 1px line for a release after the grid
    // stopped drawing one, which is what a test holding its own copy of a
    // design value always eventually does.
    final notifier = _withPanes(2);
    notifier.setPreset(2, PanePreset.columns);
    await _layout(tester, notifier);

    final left = tester.getRect(find.byKey(notifier.panes[0].cellKey));
    final right = tester.getRect(find.byKey(notifier.panes[1].cellKey));
    expect(right.left - left.right, closeTo(kPaneGap, 0.01));
  });

  testWidgets('and so are two rows', (tester) async {
    final notifier = _withPanes(2);
    notifier.setPreset(2, PanePreset.rows);
    await _layout(tester, notifier);

    final top = tester.getRect(find.byKey(notifier.panes[0].cellKey));
    final bottom = tester.getRect(find.byKey(notifier.panes[1].cellKey));
    expect(bottom.top - top.bottom, closeTo(kPaneGap, 0.01));
  });

  testWidgets('a big grid keeps the same single gap', (tester) async {
    // One gap between neighbours whichever way you cross it, and the same one
    // a two-tile grid uses — the lattice must not double it where a row and a
    // column meet.
    final notifier = _withPanes(6);
    notifier.setPreset(6, PanePreset.cols3);
    await _layout(tester, notifier);

    final first = tester.getRect(find.byKey(notifier.panes[0].cellKey));
    final second = tester.getRect(find.byKey(notifier.panes[1].cellKey));
    final below = tester.getRect(find.byKey(notifier.panes[3].cellKey));
    expect(
      second.left - first.right,
      closeTo(kPaneGap, 0.01),
      reason: 'column gap',
    );
    expect(
      below.top - first.bottom,
      closeTo(kPaneGap, 0.01),
      reason: 'row gap',
    );
  });

  testWidgets('no boundary offers a resize cursor', (tester) async {
    // Dragging is gone, and the surest sign it is really gone is that nothing
    // on screen still invites it.
    final notifier = _withPanes(4);
    await _layout(tester, notifier);

    final resizable = find.byWidgetPredicate(
      (w) =>
          w is MouseRegion &&
          (w.cursor == SystemMouseCursors.resizeColumn ||
              w.cursor == SystemMouseCursors.resizeRow),
    );
    expect(resizable, findsNothing);
  });
}
