// Six tiles and up: the automatic grid.
//
// The shape is not ceil(sqrt(n)) — it is "as many columns as the WIDTH can
// carry at 40 usable terminal columns", because a tile narrower than that shows
// a grid wider than its own box and silently loses the right-hand text. So the
// tests here are about width and height, not about counts.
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

Future<void> _pump(
  WidgetTester tester,
  int n,
  Size size, {
  PanePreset? preset,
}) async {
  final notifier = _withPanes(n);
  if (preset != null) notifier.setPreset(n, preset);
  await tester.binding.setSurfaceSize(size);
  await tester.pumpWidget(
    MaterialApp(
      home: ColoredBox(
        color: const Color(0xFF181818),
        child: PaneGrid(notifier: notifier),
      ),
    ),
  );
  await tester.pump();
}

bool hasScrollableContent(WidgetTester tester) => tester
    .stateList<ScrollableState>(find.byType(Scrollable))
    .any((state) => state.position.maxScrollExtent > 0);

void main() {
  test('a tab holds 128 panes, one cap signed in or out (#5612)', () {
    expect(deskMaxPanes, 128);
  });

  for (final n in [5, 6, 7, 8, 9]) {
    testWidgets('$n tiles lay out without overflowing', (tester) async {
      // The failure this guards is real and was hit while building it: dividing
      // the height evenly among six rows gave 115px a tile against a 46px
      // header, and the pane's own chrome overflowed its box. A render overflow
      // is a bug at any window size.
      await _pump(tester, n, const Size(1750, 900));
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets(
    'a window too short to hold the rows scrolls instead of squeezing',
    (tester) async {
      // Squeezing is the tempting answer and wrong twice: the daemon clamps the
      // terminal at twelve rows anyway, so a shrunk tile just loses its own
      // bottom, and the chrome overflows. Nine usable tiles behind a scrollbar
      // beat nine unusable ones in view.
      await _pump(tester, 9, const Size(1750, 420));
      expect(tester.takeException(), isNull);
      expect(hasScrollableContent(tester), isTrue);
    },
  );

  for (final (count, presets) in [
    (
      deskMaxArrangedTiles,
      [PanePreset.auto, PanePreset.mainAndGrid, PanePreset.mainOverGrid],
    ),
    // Past [deskMaxArrangedTiles] a tab is Main left or List.
    (deskMaxPanes, [PanePreset.mainAndGrid, PanePreset.list]),
  ]) {
    for (final preset in presets) {
      for (final size in [const Size(880, 600), const Size(1750, 900)]) {
        testWidgets('$count tiles lay out without overflowing · ${preset.id} · '
            '${size.width.toInt()}x${size.height.toInt()}', (tester) async {
          // The canvas grows past the window and scrolls rather than
          // squeezing a tile under the terminal's 40x12 floor.
          await _pump(tester, count, size, preset: preset);
          expect(tester.takeException(), isNull);
        });
      }
    }
  }

  testWidgets('a window too short to hold $deskMaxPanes rows scrolls', (
    tester,
  ) async {
    await _pump(tester, deskMaxPanes, const Size(1750, 420));
    expect(tester.takeException(), isNull);
    expect(hasScrollableContent(tester), isTrue);
  });

  testWidgets('a window with the room does not scroll', (tester) async {
    await _pump(tester, 6, const Size(1750, 900));
    expect(hasScrollableContent(tester), isFalse);
  });

  testWidgets('four tiles keep the shape they were tuned to', (tester) async {
    // Four panes keep equal quadrants as the defaults on either side change.
    await _pump(tester, 4, const Size(1750, 900));
    expect(tester.takeException(), isNull);
    expect(hasScrollableContent(tester), isFalse);
  });
}
