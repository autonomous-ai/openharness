import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/agent_swipe.dart';
import 'package:harness_mobile/phone/desk_tab_filter_bar.dart';
import 'package:harness_mobile/phone/find_row.dart';
import 'package:harness_mobile/phone/phone_shell.dart';
import 'package:harness_mobile/phone/phone_shell_scope.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/desk_sync.dart';
import 'package:harness_mobile/state/pending_question.dart';

import 'agent_pager_fixture.dart';
import 'desk_fixture.dart';
import 'voice_fakes.dart';

/// Find's tab chip is the phone's one kept pick (`AppNotifier.activeDeskTabId`), and within a tab
/// Find lists the tab's harnesses in the desktop's order (`DeskTab.panes`).
///
/// 'Find in a tab' mounts Find without the phone's shell, so a tap pushes the pager with the list
/// Find handed `openAgentPager`: what a person opening from here gets, in that order. 'through the
/// phone' clicks through the shell itself: an agent opened, Find swiped in and out, a restart.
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
        expect(find.widgetWithText(FindHeader, 'needs you'), findsNothing);
        expect(says('b', 'needs you'), isTrue);
        expect(says('b', '"Ship it?"'), isTrue);
        expect(says('d', 'current'), isTrue);
        expect(says('a', 'stopped'), isTrue);

        // The question answered: the row's words change, not its place.
        app.stateOf('m')!.blockedAgents.remove('b');
        app.notifyListeners();
        await tester.pump();

        expect(listed(tester), ['d', 'b', 'a']);
        expect(says('b', 'needs you'), isFalse);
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

  group('through the phone', () {
    final tabs = [
      deskTab('t1', 'Desktop', ['a', 'b']),
      deskTab('t2', 'Docker', ['c']),
    ];

    /// `m`'s agents under their names; `d` is on no tab.
    void name(AppNotifier app) {
      app.stateOf('m')!.agents = [
        for (final id in pagerAgentIds)
          Agent(
            id: id,
            name: names[id]!,
            engine: 'claude',
            project: const AgentProject(name: 'work', cwd: '/work'),
            terminalAvailable: true,
          ),
      ];
    }

    /// The app over a desk already read, as a phone that has been open a while.
    Future<AppNotifier> phone({MemoryKeyValueStore? store}) async {
      final app = await deskApp(
        PagerConn(),
        opensTerminals: false,
        tabs: tabs,
        storage: store,
      );
      name(app);
      return app;
    }

    /// The same phone launched again over [store], its desk not read yet.
    AppNotifier relaunched(MemoryKeyValueStore store) {
      final app = pagerApp(PagerConn(), storage: store);
      // Nothing here is about the terminals themselves — see [deskApp].
      app.stateOf('m')!.terminalCapabilityAvailable = false;
      app.api = DeskApi(tabs: tabs);
      name(app);
      return app;
    }

    Future<void> mountShell(WidgetTester tester, AppNotifier app) async {
      await tester.pumpWidget(MaterialApp(home: PhoneShell(notifier: app)));
      await tester.pump();
    }

    /// Takes the shell down, runs its clocks and the kept state's writes out, then disposes [app].
    Future<void> shutDown(WidgetTester tester, AppNotifier app) async {
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 30));
      app.dispose();
    }

    String onScreen(WidgetTester tester) =>
        tester.widget<TerminalPage>(find.byType(TerminalPage).first).agentId;

    /// An agent opened as a notification or Computers opens one.
    Future<void> open(WidgetTester tester, String id) async {
      tester
          .widget<PhoneShellScope>(find.byType(PhoneShellScope))
          .onOpenAgent('m', id);
      await tester.pump();
      await tester.pump();
      expect(onScreen(tester), id);
    }

    /// Find swiped in from the terminal, as a person pulls it.
    Future<void> openFind(WidgetTester tester) async {
      await tester.dragFrom(
        tester.getCenter(find.byType(TerminalPage).first) -
            const Offset(120, 0),
        const Offset(300, 0),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.byType(TerminalSearchOverlay), findsOneWidget);
    }

    /// Find swiped back out, nothing opened.
    Future<void> closeFind(WidgetTester tester) async {
      await tester.fling(
        find.byType(TerminalSearchOverlay),
        const Offset(-300, 0),
        1500,
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.byType(TerminalSearchOverlay), findsNothing);
    }

    Future<void> pick(WidgetTester tester, String name) async {
      await tester.tap(chip(name));
      await tester.pump();
    }

    /// [id]'s row in Find, not its name on the terminal behind it.
    Finder row(String id) => find.descendant(
      of: find.byType(TerminalSearchOverlay),
      matching: find.text(names[id]!, findRichText: true),
    );

    /// A row tapped: Find closes and the shell opens the agent.
    Future<void> openFrom(WidgetTester tester, String id) async {
      await tester.tap(row(id).first);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pump();
      expect(find.byType(TerminalSearchOverlay), findsNothing);
      expect(onScreen(tester), id);
    }

    List<String> rows() => [
      for (final id in pagerAgentIds)
        if (row(id).evaluate().isNotEmpty) id,
    ];

    testWidgets('a tab picked in Find is still picked after an agent opened '
        'from it', (tester) async {
      final app = await phone();
      await mountShell(tester, app);
      await open(tester, 'a');
      await openFind(tester);
      await pick(tester, 'Docker');
      await openFrom(tester, 'c');

      await openFind(tester);

      expect(lit(tester), 't2');
      await shutDown(tester, app);
    });

    testWidgets('a tab picked in Find, then Find closed without opening '
        'anything, stays picked', (tester) async {
      final app = await phone();
      await mountShell(tester, app);
      await open(tester, 'a');
      await openFind(tester);
      await pick(tester, 'Docker');
      await closeFind(tester);
      // Home rebuilds on the notify, with `a` (in Desktop) still on screen.
      await tester.pump();
      await tester.pump();

      await openFind(tester);

      expect(lit(tester), 't2');
      expect(rows(), ['c']);
      await shutDown(tester, app);
    });

    testWidgets('the pick outlives a restart while the desk answers late, '
        'All too', (tester) async {
      // A tab: kept, and still there once the desk answers.
      var store = MemoryKeyValueStore();
      var app = await phone(store: store);
      await mountShell(tester, app);
      await open(tester, 'a');
      await openFind(tester);
      await pick(tester, 'Docker');
      await shutDown(tester, app);
      expect(store.values['phone_last_tab_v1'], 't2');

      app = relaunched(store);
      await mountShell(tester, app);
      // Not read yet: the pick is not judged against an empty desk.
      expect(store.values['phone_last_tab_v1'], 't2');
      await syncDesk(app);
      await tester.pump();
      // Lost, the pick would be All, and on All opening `c` moves nothing.
      await open(tester, 'c');
      await openFind(tester);
      expect(lit(tester), 't2');
      await shutDown(tester, app);

      // All: the key goes.
      store = MemoryKeyValueStore();
      app = await phone(store: store);
      await mountShell(tester, app);
      await open(tester, 'a');
      await openFind(tester);
      await pick(tester, 'Docker');
      await pick(tester, 'All');
      await shutDown(tester, app);
      expect(store.values.containsKey('phone_last_tab_v1'), isFalse);

      app = relaunched(store);
      await mountShell(tester, app);
      await syncDesk(app);
      await tester.pump();
      // A `Docker` wrongly kept would move to `Desktop` when `a` opens; All stays.
      await open(tester, 'a');
      await openFind(tester);
      expect(lit(tester), isNull);
      await shutDown(tester, app);
    });

    testWidgets('a tab closed on another computer leaves Find on All', (
      tester,
    ) async {
      final app = await phone();
      await mountShell(tester, app);
      await open(tester, 'a');
      await openFind(tester);
      await pick(tester, 'Docker');
      await closeFind(tester);

      deskApiOf(app)
        ..tabs = [tabs.first]
        ..revision += 1;
      await syncDesk(app);
      await tester.pump();

      await openFind(tester);
      expect(lit(tester), isNull);
      expect(chip('Docker'), findsNothing);
      await shutDown(tester, app);
    });

    testWidgets('an agent opened outside the picked tab moves the chip to its '
        'tab, or to All', (tester) async {
      final app = await phone();
      await mountShell(tester, app);
      await open(tester, 'a');
      await openFind(tester);
      await pick(tester, 'Desktop');
      await closeFind(tester);

      await open(tester, 'c');
      await openFind(tester);
      expect(lit(tester), 't2');
      await closeFind(tester);

      // On no tab: All.
      await open(tester, 'd');
      await openFind(tester);
      expect(lit(tester), isNull);
      await closeFind(tester);

      // On All, nothing moves it.
      await open(tester, 'a');
      await openFind(tester);
      expect(lit(tester), isNull);
      await shutDown(tester, app);
    });
  });
}
