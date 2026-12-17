// A tab of 20 harnesses on the desk, clicked through as a person does
// (#4963, Task D2): each pane is reached and shown whole and ⌘-digits still
// select tabs. A full tab ([deskMaxPanes], #5612) refuses the next harness
// asked for in ⌘O in words, the desk keeping what it holds.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/desk_sync.dart';
import 'package:harness/state/terminal_pane.dart';

import 'support/desk_api.dart';
import 'support/open_harness.dart';
import 'support/pane_footer_matrix.dart' show PaneArea;
import 'support/restart_connection.dart';
import 'support/resource_picker.dart';
import 'swarm_interactions_test.dart' show chord;
import 'swarm_screen_test.dart' show mount, terminal;
import 'swarm_state_test.dart' show createApp;

const _fullCopy = 'This tab is full. Open a new tab to add more.';
const _goneCopy = 'That result is no longer available. Search again.';

/// The frames of [panes] in the window, painted or not: a tile out of view is
/// laid out offstage (#5612).
Finder _frames(List<TerminalPane> panes) {
  final keys = {for (final pane in panes) ValueKey('pane-frame:${pane.id}')};
  return find.byWidgetPredicate(
    (w) => keys.contains(w.key),
    skipOffstage: false,
  );
}

void main() {
  testWidgets('twenty panes in a tab: each is reached and shown', (
    tester,
  ) async {
    final api = DeskApi();
    final app = createApp(connected: true)..api = api;
    for (var i = 0; i < deskMaxArrangedTiles; i++) {
      app.adoptSessionForTest(terminal('a$i', []));
    }
    final full = app.activeSwarm;
    app.newSwarm(name: 'Second');
    app.adoptSessionForTest(terminal('a21', []));
    final second = app.activeSwarm;
    app.selectSwarm(full.id);
    await app.deskStartForTest();
    await mount(tester, app);
    expect(api.tab(full.id)!.panes, hasLength(deskMaxArrangedTiles));
    expect(_frames(full.panes), findsNWidgets(deskMaxArrangedTiles));

    // Every pane by a person's input alone: a click on it when it is in
    // view, else the spatial pane key toward it.
    final grid = PaneArea(tester, app, full.panes.first.id).grid;
    bool inView(Rect frame) =>
        frame.top >= grid.top &&
        frame.bottom <= grid.bottom &&
        frame.left >= grid.left &&
        frame.right <= grid.right;
    Rect frameOf(int paneId) => tester.getRect(
      find.byKey(ValueKey('pane-frame:$paneId'), skipOffstage: false),
    );
    var scrolled = false;
    for (final pane in full.panesInReadingOrder) {
      for (var step = 0; app.focusedPaneId != pane.id && step < 8; step++) {
        final target = frameOf(pane.id);
        if (inView(target)) {
          await tester.tapAt(target.center);
          await tester.pump(const Duration(milliseconds: 100));
          continue;
        }
        final at = frameOf(app.focusedPaneId!);
        await chord(
          tester,
          target.top >= at.bottom - 1
              ? LogicalKeyboardKey.arrowDown
              : target.bottom <= at.top + 1
              ? LogicalKeyboardKey.arrowUp
              : target.left >= at.right - 1
              ? LogicalKeyboardKey.arrowRight
              : LogicalKeyboardKey.arrowLeft,
        );
      }
      expect(app.focusedPaneId, pane.id);
      final area = PaneArea(tester, app, pane.id);
      expect(area.problems(), isEmpty, reason: 'pane ${pane.agentId}');
      if (area.scroll.offset > 0) scrolled = true;
    }
    expect(scrolled, isTrue, reason: 'the area scrolled to a pane');

    // ⌘-digits select tabs, never panes.
    await chord(tester, LogicalKeyboardKey.digit2);
    expect(app.activeSwarm, same(second));
    await chord(tester, LogicalKeyboardKey.digit1);
    expect(app.activeSwarm, same(full));
    expect(_frames(full.panes), findsNWidgets(deskMaxArrangedTiles));

    await tester.pumpWidget(const SizedBox());
    app.dispose();
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  testWidgets(
    'a full tab: the next harness asked for in ⌘O is refused in words',
    (tester) async {
      final api = DeskApi();
      final app = createApp(connected: true, agents: deskMaxPanes + 1)
        ..api = api;
      for (var i = 0; i < deskMaxPanes; i++) {
        app.adoptSessionForTest(terminal('a$i', []));
      }
      final full = app.activeSwarm;
      await app.deskStartForTest();
      await mount(tester, app);
      expect(api.tab(full.id)!.panes, hasLength(deskMaxPanes));

      await openHarnessPicker(tester);
      await tester.enterText(resourceField, 'Agent $deskMaxPanes');
      await tester.pump();
      expect(resourceSearch(tester).selected?.agentId, 'a$deskMaxPanes');
      // The picker counts as the tab does, so it says why before anything
      // is asked of the machine.
      expect(resourceSearch(tester).canAccept, isFalse);
      expect(find.text(_fullCopy), findsOneWidget);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      await app.deskFlushForTest();
      await tester.pump();

      expect(find.text(_goneCopy), findsNothing);
      expect(_frames(full.panes), findsNWidgets(deskMaxPanes));
      expect(full.panes.any((p) => p.agentId == 'a$deskMaxPanes'), isFalse);
      expect(api.tab(full.id)!.panes, hasLength(deskMaxPanes));
      expect(api.addsOf('a$deskMaxPanes'), isEmpty);

      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );

  testWidgets('a result gone before it opens is told as gone', (tester) async {
    final connection = RestartConnection();
    final app = createApp(
      connectionForTest: (_) => connection,
      connected: true,
    );
    app.machineStates['m']!.agents.add(
      const Agent(
        id: 'saved',
        name: 'Saved work',
        engine: 'codex',
        sessionId: 'conversation',
        status: 'stopped',
      ),
    );
    app.adoptSessionForTest(terminal('a0', []));
    final kept = app.activeSwarm;
    app.newSwarm(name: 'Gone');
    final gone = app.activeSwarm;
    await mount(tester, app);

    await openHarnessPicker(tester);
    await tester.enterText(resourceField, 'Saved work');
    await tester.pump();
    expect(resourceSearch(tester).selected?.agentId, 'saved');
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();
    final request = connection.requests.single;
    // Its tab closes while the stopped harness resumes.
    await app.closeSwarm(gone.id);
    connection.restartReplies.single.complete(
      restartReceipt(
        request['creationId'] as String,
        agentId: 'saved',
        sessionId: 'conversation',
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));

    expect(find.text(_goneCopy), findsOneWidget);
    expect(kept.panes.any((p) => p.agentId == 'saved'), isFalse);

    await tester.pumpWidget(const SizedBox());
    app.dispose();
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  testWidgets(
    'a stopped harness asked for in ⌘O into a full tab is not resumed, and the person is told',
    (tester) async {
      final connection = RestartConnection();
      final api = DeskApi();
      final app = createApp(
        connectionForTest: (_) => connection,
        connected: true,
      )..api = api;
      app.machineStates['m']!.agents.add(
        const Agent(
          id: 'saved',
          name: 'Saved work',
          engine: 'codex',
          sessionId: 'conversation',
          status: 'stopped',
        ),
      );
      for (var i = 0; i < deskMaxPanes; i++) {
        app.adoptSessionForTest(terminal('a$i', []));
      }
      final full = app.activeSwarm;
      await app.deskStartForTest();
      await mount(tester, app);

      await openHarnessPicker(tester);
      await tester.enterText(resourceField, 'Saved work');
      await tester.pump();
      expect(resourceSearch(tester).selected?.agentId, 'saved');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));

      // Nothing is resumed that the tab cannot take.
      expect(connection.types, isEmpty);
      expect(find.text(_fullCopy), findsOneWidget);
      expect(find.text(_goneCopy), findsNothing);
      expect(full.panes.any((p) => p.agentId == 'saved'), isFalse);
      expect(api.addsOf('saved'), isEmpty);

      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );
}
