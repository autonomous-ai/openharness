// Picking a shape from the palette.
//
// Three ways in, and they must not contradict each other: a click and a digit
// apply straight away, while the arrows only MOVE — rearranging the grid under
// someone who is still reading the choices would be the picker answering for
// them.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/measurement/product_measurement.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/widgets/layout_palette.dart';
import 'package:harness/widgets/pane_grid.dart';

/// Every choice the palette applied, and nothing else it might count.
class _Choices extends ProductMeasurement {
  _Choices()
    : super(surface: 'desktop', automatic: false, sendSetup: (_) async => {});

  final applied = <LayoutChoice>[];

  @override
  void layoutChosen(LayoutChoice choice) => applied.add(choice);
}

/// The strip the palette draws: the grid shapes, then List. Spelled out here
/// rather than read from `PanePreset.paletteFor`, so a palette that drops or
/// moves List fails these tests instead of agreeing with itself.
List<PanePreset> _cards(int count) => [
  ...PanePreset.forCount(count),
  if (count >= 2) PanePreset.list,
];

AppNotifier _withPanes(int n, {ProductMeasurement? measurement}) {
  final notifier = AppNotifier(
    config: AppConfig.dev,
    authSession: AuthSession(),
    configStore: null,
    productMeasurement: measurement,
  );
  for (var i = 0; i < n; i++) {
    notifier.panes.add(TerminalPane(id: i, machineId: 'm', agentId: 'a$i'));
  }
  return notifier;
}

Future<AppNotifier> _open(
  WidgetTester tester, {
  int panes = 3,
  PanePreset? preset,
  ProductMeasurement? measurement,
}) async {
  final notifier = _withPanes(panes, measurement: measurement);
  if (preset != null) notifier.setPreset(panes, preset);
  await _show(tester, notifier);
  return notifier;
}

/// Open the palette over [notifier], as ⇧⌘L does.
Future<void> _show(WidgetTester tester, AppNotifier notifier) async {
  await tester.pumpWidget(
    MaterialApp(
      home: Builder(
        builder: (context) => TextButton(
          onPressed: () => showLayoutPalette(context, notifier),
          child: const Text('open'),
        ),
      ),
    ),
  );
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('picking a shape re-lays the grid there and then', (
    tester,
  ) async {
    // The end-to-end the other tests here do NOT cover: they set the shape
    // before the grid is built, which proves the arithmetic and nothing about
    // the app. This one taps the picker with a grid on screen and measures what
    // the tap did to it.
    final notifier = _withPanes(6);
    await tester.binding.setSurfaceSize(const Size(1512, 900));
    await tester.pumpWidget(
      MaterialApp(
        home: ListenableBuilder(
          listenable: notifier,
          builder: (context, _) => Column(
            children: [
              TextButton(
                onPressed: () => showLayoutPalette(context, notifier),
                child: const Text('open'),
              ),
              Expanded(child: PaneGrid(notifier: notifier)),
            ],
          ),
        ),
      ),
    );
    await tester.pump();

    double columnsOnScreen() {
      final grid = tester.getRect(find.byType(PaneGrid));
      final tile = tester.getRect(find.byKey(notifier.panes[0].cellKey));
      return (grid.width / tile.width).roundToDouble();
    }

    // Explicit pumps, not pumpAndSettle: a tile that has not attached yet spins
    // forever, so "settle" never arrives and the wait says nothing about the
    // layout.
    await tester.tap(find.text('open'));
    await tester.pump(const Duration(milliseconds: 300));
    await tester.tap(find.text('3 columns'));
    await tester.pump(const Duration(milliseconds: 300));

    expect(notifier.presetFor(6), PanePreset.balanced3);
    expect(columnsOnScreen(), 3, reason: 'the grid followed the pick');
  });

  testWidgets('an arrow moves the cursor and changes nothing yet', (
    tester,
  ) async {
    final notifier = await _open(tester);
    final before = notifier.presetFor(3);

    await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
    await tester.pump();

    expect(notifier.presetFor(3), before, reason: 'moving is not choosing');
    expect(find.byType(Dialog), findsOneWidget, reason: 'still open');
  });

  testWidgets('moving the layout highlight keeps the diagrams in place', (
    tester,
  ) async {
    final notifier = await _open(tester);
    final choices = PanePreset.forCount(3);
    List<Rect> rectangles() => [
      for (final choice in choices)
        tester.getRect(
          find.ancestor(
            of: find.text(choice.label),
            matching: find.byType(TextButton),
          ),
        ),
    ];
    final before = rectangles();
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
    await tester.pump();
    expect(rectangles(), before);
    await tester.pumpWidget(const SizedBox());
    notifier.dispose();
  });

  testWidgets('Enter takes the shape the arrows landed on', (tester) async {
    final notifier = await _open(tester);
    final choices = PanePreset.forCount(3);

    await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();

    expect(notifier.presetFor(3), choices[1]);
    expect(find.byType(Dialog), findsNothing, reason: 'picking closes it');
  });

  testWidgets('the cursor starts on the shape already in use', (tester) async {
    // So the first arrow press steps off the current shape rather than jumping
    // to the top of the list.
    final choices = PanePreset.forCount(3);
    final notifier = await _open(tester, preset: choices[2]);

    await tester.sendKeyEvent(LogicalKeyboardKey.arrowLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(notifier.presetFor(3), choices[1]);
  });

  testWidgets('repeated arrows wrap through the available choices', (
    tester,
  ) async {
    final notifier = await _open(tester);
    final choices = _cards(3);

    for (var i = 0; i < choices.length + 3; i++) {
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
    }
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();

    expect(notifier.presetFor(3), choices[3 % choices.length]);
  });

  testWidgets('a digit picks straight away, without the arrows', (
    tester,
  ) async {
    final notifier = await _open(tester);
    final choices = PanePreset.forCount(3);

    await tester.sendKeyEvent(LogicalKeyboardKey.digit3);
    await tester.pumpAndSettle();

    expect(notifier.presetFor(3), choices[2]);
    expect(find.byType(Dialog), findsNothing);
  });

  testWidgets('a digit with no shape behind it does nothing', (tester) async {
    // There are at most seven choices, so 9 names none of them. Closing on it
    // would throw away the choice someone was in the middle of making.
    final notifier = await _open(tester);
    final before = notifier.presetFor(3);

    await tester.sendKeyEvent(LogicalKeyboardKey.digit9);
    await tester.pumpAndSettle();

    expect(notifier.presetFor(3), before);
    expect(find.byType(Dialog), findsOneWidget);
  });

  testWidgets('a big grid offers the column counts, and they are pickable', (
    tester,
  ) async {
    final notifier = await _open(
      tester,
      panes: 6,
      preset: PanePreset.balanced2,
    );
    final choices = PanePreset.forCount(6);
    expect(choices.first, PanePreset.balanced2);

    // RIGHT, not down. Down used to be a second spelling of "one along"; it
    // moves a ROW now, which is what the arrow on the cap says.
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();

    expect(notifier.presetFor(6), choices[1]);
    expect(notifier.presetFor(6), PanePreset.balanced3);
  });

  for (final (size, selected) in [
    (const Size(1200, 800), PanePreset.columns),
    (const Size(800, 1200), PanePreset.rows),
  ]) {
    testWidgets('saved automatic split selects ${selected.label} at $size', (
      tester,
    ) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = size;
      addTearDown(tester.view.reset);
      final notifier = await _open(
        tester,
        panes: 2,
        preset: PanePreset.splitLong,
      );
      expect(find.text('Split'), findsNothing);
      expect(find.text('Columns'), findsOneWidget);
      expect(find.text('Rows'), findsOneWidget);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(notifier.presetFor(2), selected);
      await tester.pumpWidget(const SizedBox());
      notifier.dispose();
    });
  }

  testWidgets('saved regular grid highlights the matching balanced choice', (
    tester,
  ) async {
    final notifier = await _open(tester, panes: 6, preset: PanePreset.cols3);
    expect(find.text('Auto'), findsNothing);
    expect(find.text('3 columns'), findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(notifier.presetFor(6), PanePreset.balanced3);
    await tester.pumpWidget(const SizedBox());
    notifier.dispose();
  });

  testWidgets('down moves a ROW of the strip, not one along it', (
    tester,
  ) async {
    // Six shapes and List form a row of four over three, so down from the
    // first lands on the fifth — the one drawn underneath it. Reported from the
    // desk: it used to walk sideways, which is worse than a key that waits.
    final notifier = await _open(tester, panes: 3);
    final choices = _cards(3);

    await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();

    expect(notifier.presetFor(3), choices[4]);
  });

  testWidgets('the strip comes round at both ends', (tester) async {
    final notifier = await _open(tester, panes: 3);
    final choices = _cards(3);

    // Left from the first shape appears at the last.
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();

    expect(notifier.presetFor(3), choices.last);
  });

  testWidgets('List is the last card, and a click, Enter and 7 apply it', (
    tester,
  ) async {
    final grid = PanePreset.forCount(3);
    expect(grid, hasLength(6));

    var notifier = await _open(tester, preset: grid.first);
    expect(find.byKey(const ValueKey('layout-choice-7')), findsOneWidget);
    expect(find.byKey(const ValueKey('layout-choice-8')), findsNothing);
    expect(
      find.descendant(
        of: find.byKey(const ValueKey('layout-choice-7')),
        matching: find.text('List'),
      ),
      findsOneWidget,
    );
    await tester.tap(find.text('List'));
    await tester.pumpAndSettle();
    expect(notifier.presetFor(3), PanePreset.list);
    expect(find.byType(Dialog), findsNothing, reason: 'picking closes it');
    await tester.pumpWidget(const SizedBox());
    notifier.dispose();

    notifier = await _open(tester, preset: grid.first);
    for (var i = 0; i < 6; i++) {
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
    }
    expect(notifier.presetFor(3), grid.first, reason: 'moving is not choosing');
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(notifier.presetFor(3), PanePreset.list);
    expect(find.byType(Dialog), findsNothing);
    await tester.pumpWidget(const SizedBox());
    notifier.dispose();

    notifier = await _open(tester, preset: grid.first);
    await tester.sendKeyEvent(LogicalKeyboardKey.digit7);
    await tester.pumpAndSettle();
    expect(notifier.presetFor(3), PanePreset.list);
    expect(find.byType(Dialog), findsNothing);
    await tester.pumpWidget(const SizedBox());
    notifier.dispose();
  });

  testWidgets('the Layout key walks onto List', (tester) async {
    final notifier = await _open(tester, preset: PanePreset.forCount(3).first);
    for (var i = 0; i < 6; i++) {
      expect(advanceLayoutPalette(), isTrue);
      await tester.pump();
    }
    expect(
      find.byType(Dialog),
      findsOneWidget,
      reason: 'stepping is not choosing',
    );
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(notifier.presetFor(3), PanePreset.list);
    await tester.pumpWidget(const SizedBox());
    notifier.dispose();
  });

  testWidgets('a List tab opens the palette with List marked current', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    final notifier = await _open(tester, preset: PanePreset.list);
    expect(find.bySemanticsLabel('List, current layout'), findsOneWidget);
    expect(find.bySemanticsLabel(RegExp(', current layout')), findsOneWidget);

    // The cursor rests on List too, so Enter keeps it.
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(notifier.presetFor(3), PanePreset.list);
    await tester.pumpWidget(const SizedBox());
    notifier.dispose();
    semantics.dispose();
  });

  testWidgets('each choice applied counts once', (tester) async {
    final choices = _Choices();
    final notifier = await _open(
      tester,
      preset: PanePreset.forCount(3).first,
      measurement: choices,
    );

    await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
    await tester.pump();
    expect(choices.applied, isEmpty, reason: 'arrows choose nothing');

    await tester.tap(find.text('List'));
    await tester.pumpAndSettle();
    expect(choices.applied, [LayoutChoice.list]);

    await _show(tester, notifier);
    await tester.sendKeyEvent(LogicalKeyboardKey.digit1);
    await tester.pumpAndSettle();
    expect(choices.applied, [LayoutChoice.list, LayoutChoice.grid]);

    await _show(tester, notifier);
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
    await tester.tap(find.byTooltip('Close'));
    await tester.pumpAndSettle();
    expect(find.byType(Dialog), findsNothing);
    expect(choices.applied, [
      LayoutChoice.list,
      LayoutChoice.grid,
    ], reason: 'closing chooses nothing');
    await tester.pumpWidget(const SizedBox());
    notifier.dispose();
  });

  testWidgets(
    'two panes offer Columns, Rows and List; one pane offers nothing',
    (tester) async {
      var notifier = await _open(tester, panes: 2);
      for (final label in ['Columns', 'Rows', 'List']) {
        expect(find.text(label), findsOneWidget, reason: label);
      }
      expect(find.byKey(const ValueKey('layout-choice-3')), findsOneWidget);
      expect(find.byKey(const ValueKey('layout-choice-4')), findsNothing);
      await tester.pumpWidget(const SizedBox());
      notifier.dispose();

      notifier = await _open(tester, panes: 1);
      expect(find.text('Add another pane to choose a layout.'), findsOneWidget);
      expect(find.text('List'), findsNothing);
      expect(find.byKey(const ValueKey('layout-choice-1')), findsNothing);
      await tester.pumpWidget(const SizedBox());
      notifier.dispose();
    },
  );
}
