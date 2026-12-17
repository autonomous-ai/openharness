import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/agent_swipe.dart';
import 'package:harness_mobile/phone/desk_tab_filter_bar.dart';
import 'package:harness_mobile/phone/find_row.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/desk_sync.dart';
import 'package:harness_mobile/state/pending_question.dart';

import 'agent_pager_fixture.dart';
import 'desk_fixture.dart';

/// Find's tab chip is the phone's one kept pick (`AppNotifier.activeDeskTabId`), and within a tab
/// Find lists the tab's harnesses in the desktop's order (`DeskTab.panes`).
///
/// Find is mounted without the phone's shell, so a tap pushes the pager with the list Find handed
/// `openAgentPager`: what a person opening from here gets, in that order.
void main() {
  final now = DateTime.now();
  final names = {'a': 'alpha', 'b': 'bravo', 'c': 'charlie', 'd': 'delta'};

  /// `m` runs a, b, c, d — named alpha, bravo, charlie, delta so each title is one row. Their
  /// recency runs a, b, c, d, newest first, so the ranked order is never the desktop's d, b, a.
  Future<AppNotifier> rig({
    List<String> stopped = const [],
    List<String> desktop = const ['d', 'b', 'a'],
    List<DeskTab> more = const [],
  }) async {
    final app = await deskApp(
      PagerConn(),
      opensTerminals: false,
      tabs: [
        deskTab('t1', 'Desktop', desktop),
        deskTab('t2', 'Docker', ['c']),
        ...more,
      ],
    );
    addTearDown(app.dispose);
    app.stateOf('m')!.agents = [
      for (final (i, id) in pagerAgentIds.indexed)
        Agent(
          id: id,
          name: names[id]!,
          engine: 'claude',
          project: const AgentProject(name: 'work', cwd: '/work'),
          updatedAt: now.subtract(Duration(minutes: i + 1)),
          status: stopped.contains(id) ? 'stopped' : 'active',
          sessionId: stopped.contains(id) ? 'session-$id' : null,
          terminalAvailable: !stopped.contains(id),
        ),
    ];
    return app;
  }

  Future<void> mount(
    WidgetTester tester,
    AppNotifier app, {
    String showing = 'd',
  }) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: TerminalSearchOverlay(
            notifier: app,
            animation: const AlwaysStoppedAnimation(1),
            onClose: () {},
            showing: (machineId: 'm', agentId: showing),
          ),
        ),
      ),
    );
    await tester.pump();
  }

  Finder chip(String name) => find.descendant(
    of: find.byType(DeskTabFilterBar),
    matching: find.text(name),
  );

  Finder titles(String id) => find.text(names[id]!, findRichText: true);
  Finder title(String id) => titles(id).first;

  String? lit(WidgetTester tester) =>
      tester.widget<DeskTabFilterBar>(find.byType(DeskTabFilterBar)).selected;

  /// The agents listed, top to bottom.
  List<String> listed(WidgetTester tester) {
    final shown = [
      for (final id in pagerAgentIds)
        if (titles(id).evaluate().isNotEmpty) id,
    ];
    double top(String id) => tester.getTopLeft(title(id)).dy;
    return shown..sort((a, b) => top(a).compareTo(top(b)));
  }

  /// Whether [id]'s row says [words] anywhere in it.
  bool says(String id, String words) => find
      .descendant(
        of: find.ancestor(of: title(id), matching: find.byType(FindRow)),
        matching: find.textContaining(words, findRichText: true),
      )
      .evaluate()
      .isNotEmpty;

  List<String> handedOver(WidgetTester tester) => [
    for (final entry
        in tester
            .widget<AgentSwipeHost>(find.byType(AgentSwipeHost))
            .neighbours!
            .entries)
      entry.agent.id,
  ];

  /// Takes Find down and runs its clocks out, so no timer outlives the test.
  Future<void> unmount(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 30));
  }

  group('Find in a tab', () {
    testWidgets('a chip picked is still picked when Find opens again', (
      tester,
    ) async {
      final app = await rig();
      await mount(tester, app);

      await tester.tap(chip('Docker'));
      await tester.pump();
      expect(app.activeDeskTabId, 't2');

      // Closed without opening anything, then opened again.
      await tester.pumpWidget(const SizedBox());
      await mount(tester, app);

      expect(lit(tester), 't2');
      expect(listed(tester), ['c']);
      await unmount(tester);
    });

    testWidgets(
      "in a tab Find lists the desktop's order: the one asking keeps its place and its mark",
      (tester) async {
        final app = await rig(stopped: ['a']);
        app.stateOf('m')!.blockedAgents['b'] = PendingQuestion(
          machineId: 'm',
          agentId: 'b',
          requestId: 'r',
          answerKey: 'q',
          prompt: 'Ship it?',
          options: const ['yes'],
          multi: false,
          since: now,
        );
        app.selectDeskTab('t1');
        await mount(tester, app);

        expect(listed(tester), ['d', 'b', 'a']);
        expect(find.text('needs you'), findsNothing);
        expect(says('b', 'asking'), isTrue);
        expect(says('b', '"Ship it?"'), isTrue);
        expect(says('d', 'current'), isTrue);
        expect(says('a', 'paused'), isTrue);

        // The question answered: the row's words change, not its place.
        app.stateOf('m')!.blockedAgents.remove('b');
        app.notifyListeners();
        await tester.pump();

        expect(listed(tester), ['d', 'b', 'a']);
        expect(says('b', 'asking'), isFalse);
        await unmount(tester);
      },
    );

    testWidgets("the list a row opens with is the tab in the desktop's order", (
      tester,
    ) async {
      final app = await rig();
      app.selectDeskTab('t1');
      await mount(tester, app);

      await tester.tap(title('a'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));

      expect(handedOver(tester), ['d', 'b', 'a']);
      await unmount(tester);
    });

    testWidgets('typed, a tab narrows the matches and keeps their order', (
      tester,
    ) async {
      final app = await rig();
      await mount(tester, app, showing: 'c');
      await tester.enterText(find.byType(TextField), 'work');
      await tester.pump();
      final ranked = [
        for (final id in listed(tester))
          if (id != 'c') id,
      ];
      expect(ranked, isNot(['d', 'b', 'a']));

      await tester.tap(chip('Desktop'));
      await tester.pump();

      expect(listed(tester), ranked);
      await tester.tap(title(ranked.first));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));

      expect(handedOver(tester), ranked);
      await unmount(tester);
    });

    testWidgets('Show all tabs puts the pick back on All', (tester) async {
      final app = await rig(more: [deskTab('t3', 'Empty', [])]);
      app.selectDeskTab('t3');
      await mount(tester, app);

      final showAll = find.text('Show all tabs', findRichText: true);
      expect(showAll, findsWidgets);
      await tester.tap(showAll.first);
      await tester.pump();

      expect(app.activeDeskTabId, isNull);
      expect(lit(tester), isNull);
      await unmount(tester);
    });
  });
}
