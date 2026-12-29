import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/pane_arrangement.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_font_store.dart';
import 'package:harness/widgets/pane_grid.dart';
import 'package:harness/widgets/terminal_panel.dart';
import 'package:xterm/xterm.dart';

import 'swarm_state_test.dart' show createApp;
import 'swarm_screen_test.dart' show terminal;

void main() {
  for (final count in [3, 4, 5, 6, 9, 16]) {
    testWidgets(
      'all $count-pane choices retain views and reveal latest output',
      (tester) async {
        final app = createApp();
        app.machineStates['m']!.nodeOnline = true;
        for (var i = 0; i < count; i++) {
          final session = terminal('a$i', []);
          session.terminal.write(
            List.generate(200, (line) => 'pane $i line $line\r\n').join(),
          );
          app.adoptSessionForTest(session);
        }
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = const Size(1600, 1000);
        addTearDown(tester.view.reset);
        await tester.pumpWidget(
          MaterialApp(home: PaneGrid(notifier: app, swarmMode: true)),
        );
        await tester.pump();
        Finder view(TerminalPane pane, {bool skipOffstage = true}) =>
            find.byWidgetPredicate(
              (w) => w is TerminalView && w.terminal == pane.session!.terminal,
              skipOffstage: skipOffstage,
            );
        // Every view, painted or not: one out of view is kept (#5612).
        final views = [
          for (final pane in app.panes) view(pane, skipOffstage: false),
        ];
        final states = [for (final view in views) tester.state(view)];
        final focus = app.focusedPaneId;
        for (final preset in PanePreset.forCount(count)) {
          // Each painted pane scrolled back through its history.
          for (final pane in app.panes) {
            if (view(pane).evaluate().isEmpty) continue;
            tester.widget<TerminalView>(view(pane)).scrollController!.jumpTo(0);
          }
          await tester.pump();
          app.setPreset(count, preset);
          await tester.pump();
          for (var i = 0; i < count; i++) {
            expect(tester.state(views[i]), same(states[i]), reason: preset.id);
            // One out of view shows the latest once scrolled into view.
            if (view(app.panes[i]).evaluate().isEmpty) {
              await tester.ensureVisible(views[i]);
              await tester.pump();
            }
            final scroll = tester
                .widget<TerminalView>(views[i])
                .scrollController!;
            expect(
              scroll.offset,
              scroll.position.maxScrollExtent,
              reason: '$count ${preset.id} pane $i',
            );
          }
          expect(app.focusedPaneId, focus);
          expect(tester.takeException(), isNull);
        }
        await tester.pumpWidget(const SizedBox());
        app.dispose();
      },
    );
  }

  testWidgets(
    'changed terminal metrics update the grid without a font-size change',
    (tester) async {
      final app = createApp();
      app.machineStates['m']!.nodeOnline = true;
      for (var i = 0; i < 6; i++) {
        app.adoptSessionForTest(terminal('a$i', []));
      }
      app.setPreset(6, PanePreset.cols2);
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1000, 800);
      addTearDown(tester.view.reset);
      final previous = terminalFontStore.value;
      // Change only the in-memory ValueNotifier; no persistence method is called.
      addTearDown(() => terminalFontStore.value = previous);
      await tester.pumpWidget(
        MaterialApp(home: PaneGrid(notifier: app, swarmMode: true)),
      );
      await tester.pump();
      final scroll = tester
          .widget<SingleChildScrollView>(
            find.byType(SingleChildScrollView).first,
          )
          .controller!;
      final before = scroll.position.maxScrollExtent;
      terminalFontStore.value = TerminalStyle(
        fontSize: previous.fontSize,
        fontFamily: previous.fontFamily,
        fontFamilyFallback: previous.fontFamilyFallback,
        height: 4,
      );
      await tester.pump();
      expect(scroll.position.maxScrollExtent, greaterThan(before + 500));
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
  );

  testWidgets(
    'both scroll positions restore on the first frame across different Tab sizes',
    (tester) async {
      final app = createApp();
      app.machineStates['m']!.nodeOnline = true;
      for (var i = 0; i < 12; i++) {
        app.adoptSessionForTest(terminal('a$i', []));
      }
      app.setPreset(12, PanePreset.cols2);
      app.activeSwarm.savePaneSizes(
        '12:manual',
        PaneArrangement(PanePreset.cols2.tilesFor(12)),
      );
      // A focused pane in view at the top: no tab scrolls to reveal it.
      app.focusPane(app.panes.first.id);
      final first = app.activeSwarmId;
      app.newSwarm();
      for (var i = 12; i < 18; i++) {
        app.adoptSessionForTest(terminal('a$i', []));
      }
      app.setPreset(6, PanePreset.cols2);
      app.activeSwarm.savePaneSizes(
        '6:manual',
        PaneArrangement(PanePreset.cols2.tilesFor(6)),
      );
      app.focusPane(app.panes.first.id);
      final second = app.activeSwarmId;
      app.selectSwarm(first);
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(600, 500);
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(home: PaneGrid(notifier: app, swarmMode: true)),
      );
      await tester.pump();
      final scroll = tester
          .widget<SingleChildScrollView>(
            find.byType(SingleChildScrollView).first,
          )
          .controller!;
      scroll.jumpTo(600);
      await tester.pump();
      expect(scroll.position.maxScrollExtent, greaterThan(600));
      final horizontal = tester
          .widgetList<SingleChildScrollView>(find.byType(SingleChildScrollView))
          .singleWhere((view) => view.scrollDirection == Axis.horizontal)
          .controller!;
      expect(horizontal.position.maxScrollExtent, greaterThan(200));
      // The horizontal thumb remains reachable while vertically scrolled.
      await tester.pump(const Duration(milliseconds: 300));
      await tester.dragFrom(const Offset(60, 497), const Offset(80, 0));
      await tester.pump();
      expect(horizontal.offset, greaterThan(0));
      expect(scroll.offset, 600);
      horizontal.jumpTo(200);
      await tester.pump();
      app.selectSwarm(second);
      await tester.pump();
      expect(scroll.offset, 0);
      expect(horizontal.offset, 0);
      scroll.jumpTo(120);
      horizontal.jumpTo(90);
      await tester.pump();
      app.selectSwarm(first);
      await tester.pump();
      expect(scroll.offset, 600);
      expect(horizontal.offset, 200);
      app.selectSwarm(second);
      await tester.pump();
      expect(scroll.offset, 120);
      expect(horizontal.offset, 90);
      app.newSwarm();
      await tester.pump();
      expect(scroll.offset, 0);
      expect(scroll.position.maxScrollExtent, 0);
      expect(horizontal.offset, 0);
      expect(horizontal.position.maxScrollExtent, 0);
      app.selectSwarm(first);
      await tester.pump();
      expect(scroll.offset, 600);
      expect(horizontal.offset, 200);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );

  testWidgets(
    'tab, zoom and preset changes keep each terminal under the same ancestors',
    (tester) async {
      final app = createApp();
      app.machineStates['m']!.nodeOnline = true;
      for (var i = 0; i < 4; i++) {
        app.adoptSessionForTest(terminal('a$i', []));
      }
      final first = app.activeSwarmId;
      final pane = app.panes.first;
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1280, 800);
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(home: PaneGrid(notifier: app, swarmMode: true)),
      );
      await tester.pump();
      final cell = tester.element(find.byKey(pane.cellKey));
      List<Element> ancestors() {
        final result = <Element>[];
        cell.visitAncestorElements((e) {
          result.add(e);
          return e.widget is! PaneGrid;
        });
        return result;
      }

      final before = ancestors();
      final renderer = tester.state(
        find.byWidgetPredicate(
          (w) => w is TerminalView && w.terminal == pane.session!.terminal,
        ),
      );
      app.newSwarm();
      app.adoptSessionForTest(terminal('a5', []));
      app.dismissError();
      await tester.pump();
      expect(ancestors(), before);
      expect(find.byType(TerminalPanel), findsOneWidget);
      app.selectSwarm(first);
      await tester.pump();
      app.focusPane(pane.id);
      app.toggleZoomPane();
      await tester.pump();
      expect(ancestors(), before);
      expect(find.byType(TerminalPanel), findsOneWidget);
      app.toggleZoomPane();
      app.setPreset(4, PanePreset.mainAndStack);
      await tester.pump();
      expect(ancestors(), before);
      expect(
        tester.state(
          find.byWidgetPredicate(
            (w) => w is TerminalView && w.terminal == pane.session!.terminal,
          ),
        ),
        same(renderer),
      );
      expect(find.byType(TerminalPanel), findsNWidgets(4));
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
  );

  // The pane area ends at the top of the footer's strip (#4811): a focused
  // pane stays above it when the window gets shorter, and the area's own
  // scrollbar shows the rows below.
  ScrollController verticalScroll(WidgetTester tester) => tester
      .widgetList<SingleChildScrollView>(find.byType(SingleChildScrollView))
      .firstWhere((view) => view.scrollDirection == Axis.vertical)
      .controller!;
  bool verticalThumbShown(WidgetTester tester) {
    final controller = verticalScroll(tester);
    return tester
        .widgetList<RawScrollbar>(
          find.byWidgetPredicate((w) => w is RawScrollbar),
        )
        .any(
          (bar) =>
              identical(bar.controller, controller) &&
              bar.thumbVisibility == true,
        );
  }

  Finder panel(TerminalPane pane) => find.descendant(
    of: find.byKey(ValueKey('pane-frame:${pane.id}')),
    matching: find.byType(TerminalPanel),
  );

  testWidgets(
    'a shorter window keeps the focused pane above the footer and shows the vertical scrollbar',
    (tester) async {
      final app = createApp();
      app.machineStates['m']!.nodeOnline = true;
      for (var i = 0; i < 4; i++) {
        app.adoptSessionForTest(terminal('a$i', []));
      }
      app.setPreset(4, PanePreset.quad);
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1400, 832);
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(home: PaneGrid(notifier: app, swarmMode: true)),
      );
      await tester.pump();
      final focused = app.panes.last;
      await tester.tap(panel(focused));
      // Past the double-click window the click leaves open.
      await tester.pump(const Duration(milliseconds: 300));
      expect(app.focusedPaneId, focused.id);
      expect(verticalThumbShown(tester), isFalse);

      tester.view.physicalSize = const Size(1400, 470);
      await tester.pump();
      final grid = tester.getRect(find.byType(PaneGrid));
      final frame = tester.getRect(
        find.byKey(ValueKey('pane-frame:${focused.id}')),
      );
      expect(verticalScroll(tester).position.maxScrollExtent, greaterThan(0));
      expect(frame.bottom, lessThanOrEqualTo(grid.bottom));
      expect(verticalThumbShown(tester), isTrue);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );

  testWidgets(
    'a tab shown again after the window got shorter keeps its focused pane above the footer',
    (tester) async {
      final app = createApp();
      app.machineStates['m']!.nodeOnline = true;
      for (var i = 0; i < 4; i++) {
        app.adoptSessionForTest(terminal('a$i', []));
      }
      app.setPreset(4, PanePreset.quad);
      final focused = app.panes.last;
      app.focusPane(focused.id);
      final quad = app.activeSwarmId;
      app.newSwarm();
      app.adoptSessionForTest(terminal('a4', []));
      final other = app.activeSwarmId;
      app.selectSwarm(quad);
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1400, 832);
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(home: PaneGrid(notifier: app, swarmMode: true)),
      );
      await tester.pump();
      app.selectSwarm(other);
      await tester.pump();

      tester.view.physicalSize = const Size(1400, 470);
      await tester.pump();
      app.selectSwarm(quad);
      await tester.pump();

      expect(verticalScroll(tester).position.maxScrollExtent, greaterThan(0));
      expect(
        tester.getRect(find.byKey(ValueKey('pane-frame:${focused.id}'))).bottom,
        lessThanOrEqualTo(tester.getRect(find.byType(PaneGrid)).bottom),
      );
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );

  testWidgets(
    'a workspace opened in a short window shows its focused pane above the footer on its first frame',
    (tester) async {
      final app = createApp();
      app.machineStates['m']!.nodeOnline = true;
      for (var i = 0; i < 4; i++) {
        app.adoptSessionForTest(terminal('a$i', []));
      }
      app.setPreset(4, PanePreset.quad);
      final focused = app.panes.last;
      app.focusPane(focused.id);
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1400, 470);
      addTearDown(tester.view.reset);
      // Read as the first frame was painted, before any later callback can
      // scroll: the window never shows the pane under the footer, even once.
      late final Rect pane;
      late final Rect grid;
      tester.binding.addPostFrameCallback((_) {
        pane = tester.getRect(find.byKey(ValueKey('pane-frame:${focused.id}')));
        grid = tester.getRect(find.byType(PaneGrid));
      });
      await tester.pumpWidget(
        MaterialApp(home: PaneGrid(notifier: app, swarmMode: true)),
      );

      expect(verticalScroll(tester).position.maxScrollExtent, greaterThan(0));
      expect(pane.bottom, lessThanOrEqualTo(grid.bottom));
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );

  testWidgets(
    'a tab shown for the first time in a short window shows its focused pane above the footer',
    (tester) async {
      final app = createApp();
      app.machineStates['m']!.nodeOnline = true;
      for (var i = 0; i < 4; i++) {
        app.adoptSessionForTest(terminal('a$i', []));
      }
      app.setPreset(4, PanePreset.quad);
      final focused = app.panes.last;
      app.focusPane(focused.id);
      final quad = app.activeSwarmId;
      app.newSwarm();
      app.adoptSessionForTest(terminal('a4', []));
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1400, 470);
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(home: PaneGrid(notifier: app, swarmMode: true)),
      );
      await tester.pump();
      app.selectSwarm(quad);
      await tester.pump();

      expect(verticalScroll(tester).position.maxScrollExtent, greaterThan(0));
      expect(
        tester.getRect(find.byKey(ValueKey('pane-frame:${focused.id}'))).bottom,
        lessThanOrEqualTo(tester.getRect(find.byType(PaneGrid)).bottom),
      );
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );

  for (final zoomed in [false, true]) {
    testWidgets(
      '${zoomed ? 'a zoomed pane' : 'one pane'} fills a shorter window with no scrollbar',
      (tester) async {
        final app = createApp();
        app.machineStates['m']!.nodeOnline = true;
        for (var i = 0; i < (zoomed ? 4 : 1); i++) {
          app.adoptSessionForTest(terminal('a$i', []));
        }
        if (zoomed) app.setPreset(4, PanePreset.quad);
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = const Size(1400, 832);
        addTearDown(tester.view.reset);
        await tester.pumpWidget(
          MaterialApp(home: PaneGrid(notifier: app, swarmMode: true)),
        );
        await tester.pump();
        final pane = app.panes.last;
        await tester.tap(panel(pane));
        await tester.pump(const Duration(milliseconds: 300));
        if (zoomed) {
          app.toggleZoomPane();
          await tester.pump();
        }
        for (final height in [832.0, 470.0]) {
          tester.view.physicalSize = Size(1400, height);
          await tester.pump();
          expect(
            tester.getRect(find.byKey(ValueKey('pane-frame:${pane.id}'))),
            tester.getRect(find.byType(PaneGrid)),
            reason: 'height $height',
          );
          expect(verticalScroll(tester).position.maxScrollExtent, 0);
          expect(verticalThumbShown(tester), isFalse);
        }
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox());
        app.dispose();
      },
      variant: TargetPlatformVariant.only(TargetPlatform.macOS),
    );
  }

  testWidgets(
    'automatic split follows a tall viewport and a resize keeps hidden geometry',
    (tester) async {
      final app = createApp();
      app.machineStates['m']!.nodeOnline = true;
      app.adoptSessionForTest(terminal('a0', []));
      app.adoptSessionForTest(terminal('a1', []));
      final first = app.activeSwarmId;
      final panes = [...app.panes];
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(800, 1200);
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(home: PaneGrid(notifier: app, swarmMode: true)),
      );
      await tester.pump();
      final upper = tester.getRect(find.byKey(panes.first.cellKey));
      final lower = tester.getRect(find.byKey(panes.last.cellKey));
      expect(upper.left, lower.left);
      expect(lower.top - upper.bottom, closeTo(kPaneGap, 0.001));
      final hiddenSize = panes.first.lastViewSize;
      app.newSwarm();
      await tester.pump();
      tester.view.physicalSize = const Size(1400, 800);
      await tester.pump();
      expect(panes.first.lastViewSize, hiddenSize);
      app.selectSwarm(first);
      await tester.pump();
      final left = tester.getRect(find.byKey(panes.first.cellKey));
      final right = tester.getRect(find.byKey(panes.last.cellKey));
      expect(left.top, right.top);
      expect(right.left - left.right, closeTo(kPaneGap, 0.001));
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
  );
}
