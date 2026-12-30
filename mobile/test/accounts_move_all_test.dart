/// The phone's Accounts page, Move all (#5820): `Move all agents here` in an account's sheet, with When idle or Now, `Use`
/// that asks whether the running agents go too, and the progress under the account, tapped through as a person does.
library;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/settings_page.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'accounts_list_fixture.dart';
import 'phone_edge/edge_fixture.dart' hide settle;
import 'viewer_app_fixture.dart';

const _here = 'Move all agents here';

/// The button that says [label], of whichever kind.
Finder _button(String label) => find.ancestor(
  of: find.text(label),
  matching: find.byWidgetPredicate((widget) => widget is ButtonStyleButton),
);

void main() {
  setUpAll(
    () => PackageInfo.setMockInitialValues(
      appName: 'Harness',
      packageName: 'ai.autonomous.harness',
      version: '1.2.3',
      buildNumber: '456',
      buildSignature: '',
    ),
  );

  /// Mac Studio: System default with [running] agents on it, and Work, with none. [names]: whether its Harness names
  /// them; an older one doesn't.
  FakeAccounts studio({
    int running = 3,
    bool names = true,
    DateTime? limitedUntil,
    DateTime? sessionSpentUntil,
    String engine = 'claude',
  }) => FakeAccounts({
    engine: [
      {
        ...accountJson('system', name: 'Own'),
        if (names) 'agents': [for (var i = 1; i <= running; i++) 'a$i'],
      },
      {
        ...accountJson(
          'work',
          number: 1,
          name: 'Work',
          limitedUntil: limitedUntil,
          usage: [
            if (sessionSpentUntil != null)
              windowJson(
                100,
                at: DateTime.now(),
                resetsAt: sessionSpentUntil,
                window: 'five_hour',
              ),
          ],
        ),
        if (names) 'agents': <String>[],
      },
    ],
  });

  Future<ViewerRig> phone(WidgetTester tester, FakeAccounts accounts) async {
    setPhone(tester, largePhone);
    return (await tester.runAsync(() async {
      final rig = viewerApp();
      rig.api.onMachines = () async => [remoteMachine('m', name: 'Mac Studio')];
      accounts.serve(rig.conn('m'));
      await rig.app.bootstrap();
      await settle();
      rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
      await settle();
      return rig;
    }))!;
  }

  Future<void> openAccounts(WidgetTester tester, AppNotifier app) async {
    await tester.pumpWidget(
      phoneApp(Scaffold(body: SettingsPage(notifier: app))),
    );
    await frames(tester);
    await tapInView(tester, find.text('Accounts'));
    await frames(tester);
  }

  Future<void> close(WidgetTester tester, ViewerRig rig) async {
    await tester.pumpWidget(const SizedBox());
    rig.app.dispose();
    await tester.pump(const Duration(minutes: 1));
  }

  /// Work's sheet, then [action] in it.
  Future<void> sheet(WidgetTester tester, String action) async {
    await tapInView(tester, find.text('Work'));
    await frames(tester);
    await tester.tap(find.text(action));
    await frames(tester);
  }

  Future<void> press(WidgetTester tester, String button) async {
    await tester.tap(_button(button).last);
    await frames(tester);
  }

  List<Json> updates(ViewerRig rig) => [
    for (final each in rig.conn('m').payloadsOf('accounts_update'))
      {...each}..remove('moveId'),
  ];

  const move = {'engine': 'claude', 'action': 'move', 'id': 'work'};

  testWidgets(
    'Move all agents here, two of them working: When idle or Now; then Moving · 3 left with Stop under Work',
    (tester) async {
      final rig = await phone(tester, studio());
      rig.app.stateOf('m')!.processingAgentIds.addAll(['a1', 'a3']);
      await openAccounts(tester, rig.app);
      await sheet(tester, _here);
      expect(find.text('Move 3 agents to Work?'), findsOneWidget);
      expect(
        find.text(
          '2 are working. Background commands stop; each agent is told to start them again.',
        ),
        findsOneWidget,
      );
      await press(tester, 'Cancel');
      expect(updates(rig), isEmpty);

      await sheet(tester, _here);
      await press(tester, 'Now');
      expect(updates(rig), [
        {...move, 'now': true, 'stopsWork': true},
      ]);
      expect(find.text('Moving · 3 left'), findsOneWidget);
      await press(tester, 'Stop');
      expect(updates(rig).last, {'engine': 'claude', 'action': 'stop'});
      expect(find.text('0 moved · 0 stayed'), findsOneWidget);
      await close(tester, rig);
    },
  );

  testWidgets('with none working: Move; new agents start where they did', (
    tester,
  ) async {
    final accounts = studio();
    final rig = await phone(tester, accounts);
    await openAccounts(tester, rig.app);
    await sheet(tester, _here);
    expect(_button('Now'), findsNothing);
    await press(tester, 'Move');
    expect(updates(rig), [move]);
    expect(accounts.newAgents['claude'], isNull);
    await close(tester, rig);
  });

  testWidgets('Use asks first, and Move all moves them too', (tester) async {
    final rig = await phone(tester, studio());
    await openAccounts(tester, rig.app);
    await sheet(tester, 'Use on Mac Studio');
    expect(find.text('Use Work on Mac Studio'), findsOneWidget);
    expect(
      find.text(
        "3 agents are running on other accounts. Moving them keeps their conversations, but uses some of Work's quota.",
      ),
      findsOneWidget,
    );
    await press(tester, 'Move all');
    expect(updates(rig), [
      {'engine': 'claude', 'action': 'use', 'id': 'work'},
      move,
    ]);
    await close(tester, rig);
  });

  testWidgets('Use, New only: Use as before', (tester) async {
    final rig = await phone(tester, studio());
    await openAccounts(tester, rig.app);
    await sheet(tester, 'Use on Mac Studio');
    await press(tester, 'New only');
    expect(updates(rig), [
      {'engine': 'claude', 'action': 'use', 'id': 'work'},
    ]);
    await close(tester, rig);
  });

  testWidgets('what it came to: each one that stayed, and why', (tester) async {
    final accounts = studio()
      ..moving = {
        'claude': {
          'moveId': 'g',
          'to': 'work',
          'left': 0,
          'moved': ['a2'],
          'stayed': [
            {'agentId': 'a1', 'why': 'draft'},
          ],
        },
      };
    final rig = await phone(tester, accounts);
    await openAccounts(tester, rig.app);
    expect(find.text('1 moved · 1 stayed'), findsOneWidget);
    expect(find.textContaining('Unsent text'), findsOneWidget);
    await close(tester, rig);
  });

  // Codex agents move as Claude Code's, to a Codex account (#5900): each that stayed, as its line says it.
  testWidgets(
    'a Codex Move all: each Codex agent that stayed, in Codex\'s words',
    (tester) async {
      final accounts = studio(engine: 'codex')
        ..moving = {
          'codex': {
            'moveId': 'g',
            'to': 'work',
            'left': 0,
            'moved': <String>[],
            'stayed': [
              {'agentId': 'a1', 'why': 'lab_refused', 'from': 'system'},
              {'agentId': 'a2', 'why': 'lab_refused'},
              {'agentId': 'a3', 'why': 'not_ready'},
            ],
          },
        };
      final rig = await phone(tester, accounts);
      await openAccounts(tester, rig.app);
      expect(find.text('0 moved · 3 stayed'), findsOneWidget);
      expect(
        find.textContaining(
          "Codex can't continue this conversation on Work. Still on System default.",
        ),
        findsOneWidget,
      );
      expect(
        find.textContaining(
          RegExp(r"Codex can't continue this conversation on Work$"),
        ),
        findsOneWidget,
      );
      expect(find.textContaining('Not ready just now'), findsOneWidget);
      await close(tester, rig);
    },
  );

  // A Harness that doesn't say its Codex agents switch (0.7.85) would copy each conversation (#5982): no Move all there,
  // and Use moves nothing.
  testWidgets(
    'a Codex Move all only where its computer says Codex agents switch',
    (tester) async {
      for (final says in [true, false]) {
        final accounts = studio(engine: 'codex')..switchesAgents = says;
        final rig = await phone(tester, accounts);
        await openAccounts(tester, rig.app);
        await tapInView(tester, find.text('Work'));
        await frames(tester);
        expect(find.text(_here), says ? findsOneWidget : findsNothing);
        await tester.tap(find.text('Use on Mac Studio'));
        await frames(tester);
        if (says) await press(tester, 'Move all');
        expect(updates(rig), [
          {'engine': 'codex', 'action': 'use', 'id': 'work'},
          if (says) {...move, 'engine': 'codex'},
        ], reason: '$says');
        await close(tester, rig);
      }
    },
  );

  // At its limit by an agent that stopped there, or by its 5-hour window spent before any did (#6267). Only the stop dims
  // it: a reading is no refusal, and one who pays for more goes on past it.
  for (final (why, recorded) in [
    ('an agent stopped', true),
    ('its 5-hour window spent', false),
  ]) {
    testWidgets(
      'at its limit ($why), Move all agents here ${recorded ? 'is dimmed' : 'still moves them'}, with its reset',
      (tester) async {
        final until = DateTime.now().add(const Duration(hours: 3));
        final rig = await phone(
          tester,
          studio(
            limitedUntil: recorded ? until : null,
            sessionSpentUntil: recorded ? null : until,
          ),
        );
        await openAccounts(tester, rig.app);
        await tapInView(tester, find.text('Work'));
        await frames(tester);
        // Its reset, on the sheet's row, either way.
        expect(find.textContaining('Limited · resets in'), findsWidgets);
        await tester.tap(find.text(_here));
        await frames(tester);
        expect(
          find.text('Move 3 agents to Work?'),
          recorded ? findsNothing : findsOneWidget,
        );
        await close(tester, rig);
      },
    );
  }

  testWidgets(
    'with none to move, or an older Harness: no Move all, and Use asks nothing',
    (tester) async {
      for (final accounts in [studio(running: 0), studio(names: false)]) {
        final rig = await phone(tester, accounts);
        await openAccounts(tester, rig.app);
        await tapInView(tester, find.text('Work'));
        await frames(tester);
        expect(find.text(_here), findsNothing);
        await tester.tap(find.text('Use on Mac Studio'));
        await frames(tester);
        expect(find.text('Use Work on Mac Studio'), findsNothing);
        expect(updates(rig), [
          {'engine': 'claude', 'action': 'use', 'id': 'work'},
        ]);
        await close(tester, rig);
      }
    },
  );
}
