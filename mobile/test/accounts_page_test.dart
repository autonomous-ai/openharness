/// Settings ▸ Accounts as a person uses it (#5661): whose computers it has, what each account says, and what a tap does.
library;

import 'package:collection/collection.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/demo/sample_mode.dart';
import 'package:harness_mobile/phone/accounts_page.dart';
import 'package:harness_mobile/phone/settings_page.dart';
import 'package:harness_mobile/phone/settings_row.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'accounts_list_fixture.dart';
import 'phone_edge/edge_fixture.dart' hide settle;
import 'support/window_picture.dart';
import 'viewer_app_fixture.dart';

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

  final now = DateTime.now();
  final justNow = now.subtract(const Duration(minutes: 1));
  final inThreeHours = now.add(
    const Duration(hours: 3, minutes: 11, seconds: 50),
  );

  /// Two computers of one person: both have Work, and only the first the other two.
  FakeAccounts studio() => FakeAccounts(
    {
      'claude': [
        accountJson('system', name: 'Own'),
        accountJson(
          'work',
          number: 1,
          name: 'Work',
          usage: [windowJson(61, at: justNow, resetsAt: inThreeHours)],
        ),
        // Its 5-hour window is spent, before any agent stopped at it (#6267).
        accountJson(
          'side',
          number: 2,
          name: 'Side',
          usage: [
            windowJson(
              100,
              at: justNow,
              resetsAt: inThreeHours,
              window: 'five_hour',
            ),
            windowJson(
              8,
              at: justNow,
              resetsAt: now.add(const Duration(days: 3)),
            ),
          ],
        ),
        accountJson('third', number: 3, state: 'out'),
      ],
      // An API key is nobody's account.
      'codex': [
        {...accountJson('codex-system', state: 'apiKey'), 'key': null},
      ],
    },
    newAgents: {'claude': 'work', 'codex': 'codex-system'},
  );

  FakeAccounts laptop() => FakeAccounts(
    {
      'claude': [
        accountJson('l-system', key: 'key-other', state: 'out'),
        accountJson(
          'l-work',
          key: 'key-work',
          number: 1,
          name: 'Work',
          usage: [
            windowJson(
              84,
              at: now.subtract(const Duration(hours: 2, minutes: 1)),
            ),
          ],
        ),
        accountJson('l-gone', number: 2, name: 'Gone', state: 'missing'),
      ],
    },
    newAgents: {'claude': 'l-system'},
  );

  /// A phone with `Mac Studio` and `Laptop` connected, and whatever [more] there is on the account.
  Future<ViewerRig> phone(
    WidgetTester tester, {
    FakeAccounts? first,
    FakeAccounts? second,
    List<Machine> more = const [],
  }) async {
    setPhone(tester, largePhone);
    return (await tester.runAsync(() async {
      final rig = viewerApp();
      rig.api.onMachines = () async => [
        remoteMachine('m', name: 'Mac Studio'),
        remoteMachine('n', name: 'Laptop'),
        ...more,
      ];
      (first ?? studio()).serve(rig.conn('m'));
      (second ?? laptop()).serve(rig.conn('n'));
      await rig.app.bootstrap();
      await settle();
      for (final id in ['m', 'n']) {
        rig.app.connectionStatusForTest(id, ConnectionStatus.connected);
      }
      await settle();
      return rig;
    }))!;
  }

  Future<void> openSettings(WidgetTester tester, AppNotifier app) async {
    await tester.pumpWidget(
      phoneApp(Scaffold(body: SettingsPage(notifier: app))),
    );
    await frames(tester);
  }

  Future<void> openAccounts(WidgetTester tester, AppNotifier app) async {
    await openSettings(tester, app);
    await tapInView(tester, find.text('Accounts'));
    await frames(tester);
  }

  Future<void> close(WidgetTester tester, ViewerRig rig) async {
    await tester.pumpWidget(const SizedBox());
    rig.app.dispose();
    await tester.pump(const Duration(minutes: 1));
  }

  Finder on(String machineId, Finder finder) => find.descendant(
    of: find.byKey(ValueKey('accounts-$machineId')),
    matching: finder,
  );

  /// The rows of [machineId], each as `title | detail | value`.
  List<String> rows(WidgetTester tester, String machineId) => [
    for (final row in tester.widgetList<SettingsRow>(
      on(machineId, find.byType(SettingsRow)),
    ))
      [row.title, ?row.detail, ?row.value].join(' | '),
  ];

  Finder row(String machineId, String title) => on(machineId, find.text(title));

  List<Json> lists(ViewerRig rig, String machineId) =>
      rig.conn(machineId).payloadsOf('accounts_list');

  /// Whatever a request set off has come, its answer among them.
  Future<void> tapAndWait(WidgetTester tester, Finder finder) async {
    // As a person scrolls to a row below the screen's edge: the automatic switch and each engine's Add account make
    // the page taller than the screen.
    await tester.ensureVisible(finder);
    await tester.tap(finder);
    await frames(tester);
  }

  testWidgets('Settings ▸ Accounts has each computer’s accounts, with what is '
      'used of them', (tester) async {
    final rig = await phone(
      tester,
      more: [
        remoteMachine('old', name: 'Old Mac'),
        remoteMachine('off', name: 'Office Mac', status: 'offline'),
        remoteMachine('bad', name: 'Mini'),
        const Machine(
          machineId: 'theirs',
          authMode: MachineAuthMode.remote,
          name: 'Grace’s Mac',
          status: 'online',
          shared: true,
        ),
        const Machine(
          machineId: 'team',
          authMode: MachineAuthMode.remote,
          name: 'Team box',
          status: 'online',
          sessionKind: 'team',
        ),
      ],
    );
    rig.conn('bad').answers['accounts_list'] = (_) => throw refusal('INTERNAL');
    await tester.runAsync(() async {
      for (final id in ['old', 'bad', 'team']) {
        rig.app.connectionStatusForTest(id, ConnectionStatus.connected);
      }
      await settle();
    });
    await openSettings(tester, rig.app);
    expect(lists(rig, 'm'), [isEmpty], reason: 'read as Settings opens');

    await tapInView(tester, find.text('Accounts'));
    await frames(tester);
    expect(lists(rig, 'm'), hasLength(1), reason: 'not again inside a minute');
    expect(find.text('Mac Studio'), findsOneWidget);
    expect(on('m', find.text('Claude Code')), findsOneWidget);
    expect(on('m', find.text('Codex')), findsOneWidget);
    expect(rows(tester, 'm'), [
      'System default · Own',
      'Work | 61% used · resets in 3h 11m | Active',
      'Side | Limited · resets in 3h 11m',
      'Account 3 | Sign in to see usage',
      'System default | Uses an API key | Active',
    ]);
    await tester.drag(
      find.text('Mac Studio'),
      const Offset(0, -1200),
      warnIfMissed: false,
    );
    await frames(tester);
    expect(on('n', find.text('Codex')), findsNothing);
    expect(rows(tester, 'n'), [
      'System default | Sign in to see usage | Active',
      // Read two hours ago there, and a minute ago on Mac Studio.
      'Work | 61% used · resets in 3h 11m',
      'Gone | Folder not found',
    ]);
    expect(on('old', find.text('Update Harness on Old Mac.')), findsOneWidget);
    expect(on('off', find.text('Offline')), findsOneWidget);
    expect(
      on('bad', find.text("Couldn't read the accounts on Mini.")),
      findsOneWidget,
    );
    // Nobody else's, and no email of anybody's.
    expect(find.text('Grace’s Mac'), findsNothing);
    expect(find.text('Team box'), findsNothing);
    expect(find.textContaining('@', findRichText: true), findsNothing);
    expect(rig.conn('team').payloadsOf('accounts_list'), isEmpty);
    await close(tester, rig);
  });

  testWidgets('an account its computer read and was told nothing of says '
      'Usage unavailable; one not read yet says nothing (#5819)', (
    tester,
  ) async {
    final rig = await phone(
      tester,
      first: FakeAccounts(
        {
          'claude': [
            accountJson('system', name: 'Own'),
            accountJson(
              'fresh',
              number: 1,
              name: 'Work',
              usageUnavailable: true,
            ),
            accountJson('later', number: 2, name: 'Side'),
          ],
        },
        newAgents: {'claude': 'fresh'},
      ),
    );
    await openSettings(tester, rig.app);
    await tapInView(tester, find.text('Accounts'));
    await frames(tester);
    expect(rows(tester, 'm'), [
      'System default · Own',
      'Work | Usage unavailable | Active',
      'Side',
    ]);
    await close(tester, rig);
  });

  // An account's one figure is its week, however full its 5-hour window is (#6267). Set HARNESS_PHONE_PICTURES to a
  // folder to write what it draws.
  testWidgets('an account says what is used of its week', (tester) async {
    await loadPictureFonts(tester);
    final rig = await phone(
      tester,
      first: FakeAccounts(
        {
          'claude': [
            accountJson('system', name: 'Own'),
            accountJson(
              'work',
              number: 1,
              name: 'Work',
              usage: [
                windowJson(
                  90,
                  at: justNow,
                  resetsAt: now.add(const Duration(minutes: 21, seconds: 50)),
                  window: 'five_hour',
                ),
                windowJson(
                  8,
                  at: justNow,
                  resetsAt: now.add(
                    const Duration(days: 3, hours: 9, minutes: 50),
                  ),
                ),
              ],
            ),
          ],
        },
        newAgents: {'claude': 'work'},
      ),
    );
    await openAccounts(tester, rig.app);
    expect(rows(tester, 'm'), [
      'System default · Own',
      'Work | 8% used · resets in 3d 9h | Active',
    ]);
    await takePicture(tester, 'phone-accounts');
    await close(tester, rig);
  });

  // An old reading says when its week starts over as a fresh one does: an hour count beside it read as nothing (#6267).
  testWidgets('an old reading says its reset, not how old it is', (
    tester,
  ) async {
    await loadPictureFonts(tester);
    final week = now.add(const Duration(days: 3, hours: 9, minutes: 50));
    final rig = await phone(
      tester,
      first: FakeAccounts(
        {
          'claude': [
            accountJson(
              'system',
              name: 'Own',
              usage: [
                windowJson(
                  4,
                  at: now.subtract(const Duration(hours: 14)),
                  resetsAt: week,
                ),
              ],
            ),
            accountJson(
              'work',
              number: 1,
              name: 'Work',
              usage: [
                windowJson(
                  1,
                  at: now.subtract(const Duration(hours: 2)),
                  resetsAt: week,
                ),
              ],
            ),
          ],
        },
        newAgents: {'claude': 'work'},
      ),
    );
    await openAccounts(tester, rig.app);
    expect(rows(tester, 'm'), [
      'System default · Own | 4% used · resets in 3d 9h',
      'Work | 1% used · resets in 3d 9h | Active',
    ]);
    await takePicture(tester, 'phone-accounts-old');
    await close(tester, rig);
  });

  testWidgets('the row is there with nobody’s own computer, whose page says '
      'to link one, and in the sample', (tester) async {
    setPhone(tester, largePhone);
    final rig = viewerApp();
    rig.api.onMachines = () async => [
      const Machine(
        machineId: 'theirs',
        authMode: MachineAuthMode.remote,
        name: 'Grace’s Mac',
        status: 'online',
        shared: true,
      ),
    ];
    await tester.runAsync(() async {
      await rig.app.bootstrap();
      await settle();
    });
    await openSettings(tester, rig.app);
    expect(find.text('Usage'), findsNothing);
    await tapInView(tester, find.text('Accounts'));
    await frames(tester);
    expect(find.text('Link a computer to see its accounts.'), findsOneWidget);
    expect(find.text('Grace’s Mac'), findsNothing);
    await close(tester, rig);

    final own = await phone(tester);
    await tester.pumpWidget(
      phoneApp(
        SampleMode(
          session: FakeSample(own.app),
          child: Scaffold(body: SettingsPage(notifier: own.app)),
        ),
      ),
    );
    await frames(tester);
    expect(find.text('Usage'), findsNothing);
    expect(find.text('Accounts'), findsOneWidget);
    await close(tester, own);
  });

  testWidgets('a tap on an account: Use is for its own computer', (
    tester,
  ) async {
    final rig = await phone(tester);
    await openAccounts(tester, rig.app);
    await tapAndWait(tester, row('m', 'Side'));
    expect(find.text('Claude Code · Mac Studio'), findsOneWidget);
    expect(find.text('Move up'), findsOneWidget);
    expect(find.text('Move down'), findsOneWidget);
    await tapAndWait(tester, find.text('Use on Mac Studio'));

    expect(rig.conn('m').payloadsOf('accounts_update').single, {
      'engine': 'claude',
      'action': 'use',
      'id': 'side',
    });
    expect(rows(tester, 'm')[1], 'Work | 61% used · resets in 3h 11m');
    expect(rows(tester, 'm')[2], 'Side | Limited · resets in 3h 11m | Active');
    expect(
      rows(tester, 'n')[0],
      'System default | Sign in to see usage | Active',
    );
    expect(rig.conn('n').payloadsOf('accounts_update'), isEmpty);
    await close(tester, rig);
  });

  testWidgets('only what can be done is offered', (tester) async {
    final rig = await phone(tester);
    await openAccounts(tester, rig.app);

    Future<List<String>> offered(String machineId, String title) async {
      // A person scrolls to it first: the page can be taller than the screen.
      await tester.ensureVisible(row(machineId, title));
      await frames(tester);
      await tapAndWait(tester, row(machineId, title));
      final labels = [
        for (final label in [
          'Use on Mac Studio',
          'Use on Laptop',
          'Rename',
          'Pause',
          'Resume',
          'Sign in again',
          'Move up',
          'Move down',
          'Remove…',
        ])
          if (find.text(label).evaluate().isNotEmpty) label,
      ];
      if (labels.isNotEmpty) {
        await tester.tapAt(const Offset(20, 80));
        await frames(tester);
      }
      return labels;
    }

    expect(await offered('m', 'System default · Own'), [
      'Use on Mac Studio',
      'Pause',
    ]);
    // The active one, and the first.
    expect(await offered('m', 'Work'), [
      'Rename',
      'Pause',
      'Sign in again',
      'Move down',
      'Remove…',
    ]);
    // Signed out, and the last.
    expect(await offered('m', 'Account 3'), [
      'Rename',
      'Pause',
      'Sign in again',
      'Move up',
      'Remove…',
    ]);
    // Nothing can be done with it: it is nobody's account.
    expect(await offered('m', 'System default'), isEmpty);
    expect(find.byType(BottomSheet), findsNothing);
    // Signed out, but whose it was is known.
    expect(await offered('n', 'System default'), ['Pause']);
    // Its folder is gone: there is nowhere to sign in.
    expect(await offered('n', 'Gone'), [
      'Rename',
      'Pause',
      'Move up',
      'Remove…',
    ]);
    await close(tester, rig);
  });

  testWidgets('a paused account says Paused, and its sheet offers Resume; a '
      'tap on Pause sends it', (tester) async {
    final service = studio();
    service.engines['claude']![2]['paused'] = true;
    final rig = await phone(tester, first: service);
    await openAccounts(tester, rig.app);
    expect(rows(tester, 'm').sublist(1, 3), [
      'Work | 61% used · resets in 3h 11m | Active',
      'Side | Paused · Limited · resets in 3h 11m',
    ]);

    /// The labels of the open sheet, top to bottom.
    List<String> sheet() {
      final labels = [
        for (final label in [
          'Use on Mac Studio',
          'Rename',
          'Pause',
          'Resume',
          'Sign in again',
          'Move up',
          'Move down',
          'Remove…',
        ])
          if (find.text(label).evaluate().isNotEmpty) label,
      ];
      return labels.sortedBy<num>(
        (label) => tester.getTopLeft(find.text(label)).dy,
      );
    }

    await tapAndWait(tester, row('m', 'Side'));
    expect(sheet(), [
      'Use on Mac Studio',
      'Rename',
      'Resume',
      'Sign in again',
      'Move up',
      'Move down',
      'Remove…',
    ]);
    await tapAndWait(tester, find.text('Resume'));
    expect(rig.conn('m').payloadsOf('accounts_update').single, {
      'engine': 'claude',
      'action': 'pause',
      'id': 'side',
      'paused': false,
    });
    expect(rows(tester, 'm')[2], 'Side | Limited · resets in 3h 11m');

    // One account on two computers: paused on both, asked of one.
    await tapAndWait(tester, row('m', 'Work'));
    expect(sheet(), [
      'Rename',
      'Pause',
      'Sign in again',
      'Move down',
      'Remove…',
    ]);
    await tapAndWait(tester, find.text('Pause'));
    expect(rig.conn('m').payloadsOf('accounts_update').last, {
      'engine': 'claude',
      'action': 'pause',
      'id': 'work',
      'paused': true,
    });
    expect(
      rows(tester, 'm')[1],
      'Work | Paused · 61% used · resets in 3h 11m | Active',
    );
    expect(rows(tester, 'n')[1], 'Work | Paused · 61% used · resets in 3h 11m');
    expect(rig.conn('n').payloadsOf('accounts_update'), isEmpty);

    // System default's, signed in, too.
    await tapAndWait(tester, row('m', 'System default · Own'));
    expect(sheet(), ['Use on Mac Studio', 'Pause']);
    await tapAndWait(tester, find.text('Pause'));
    expect(
      rig.conn('m').payloadsOf('accounts_update').last,
      containsPair('id', 'system'),
    );
    expect(rows(tester, 'm').first, 'System default · Own | Paused');
    await close(tester, rig);
  });

  testWidgets('a name is one for an account, on every computer that has it', (
    tester,
  ) async {
    final rig = await phone(tester);
    await openAccounts(tester, rig.app);

    Future<void> rename(String title, String name) async {
      await tapAndWait(tester, row('m', title));
      await tapAndWait(tester, find.text('Rename'));
      await tester.enterText(find.byType(TextField), name);
      await tapAndWait(tester, find.text('Save'));
    }

    await rename('Work', ' Team\tone ');
    expect(rig.conn('m').payloadsOf('accounts_update').single, {
      'engine': 'claude',
      'action': 'rename',
      'id': 'work',
      'name': 'Team one',
    });
    expect(find.byType(AlertDialog), findsNothing);
    expect(row('m', 'Team one'), findsOneWidget);
    expect(row('n', 'Team one'), findsOneWidget);

    // The same again asks for nothing.
    await rename('Team one', 'Team one');
    expect(rig.conn('m').payloadsOf('accounts_update'), hasLength(1));

    // One too long stays in the dialog; none goes back to its number.
    await rename('Team one', 'x' * 65);
    expect(find.text('Use at most 64 characters.'), findsOneWidget);
    expect(rig.conn('m').payloadsOf('accounts_update'), hasLength(1));
    await tester.enterText(find.byType(TextField), '  ');
    await frames(tester);
    expect(find.text('Use at most 64 characters.'), findsNothing);
    expect(find.text('Account 1'), findsOneWidget);
    await tapAndWait(tester, find.text('Save'));
    expect(
      rig.conn('m').payloadsOf('accounts_update').last,
      containsPair('name', null),
    );
    expect(row('m', 'Account 1'), findsOneWidget);
    expect(row('n', 'Account 1'), findsOneWidget);
    await close(tester, rig);
  });

  testWidgets('Move up and Move down change the order', (tester) async {
    final rig = await phone(tester);
    await openAccounts(tester, rig.app);
    List<String> order() => [
      for (final each in rows(tester, 'm').take(4)) each.split(' | ').first,
    ];
    await tapAndWait(tester, row('m', 'Side'));
    await tapAndWait(tester, find.text('Move up'));
    expect(order(), ['System default · Own', 'Side', 'Work', 'Account 3']);
    expect(rig.conn('m').payloadsOf('accounts_update').single, {
      'engine': 'claude',
      'action': 'order',
      'ids': ['side', 'work', 'third'],
    });
    await tapAndWait(tester, row('m', 'Work'));
    await tapAndWait(tester, find.text('Move down'));
    expect(order(), ['System default · Own', 'Side', 'Account 3', 'Work']);
    await close(tester, rig);
  });

  testWidgets('a change that failed says so, and the list is the computer’s '
      'again', (tester) async {
    final service = studio()..onUpdate = refusal('INTERNAL');
    final rig = await phone(tester, first: service);
    await openAccounts(tester, rig.app);
    await tapAndWait(tester, row('m', 'Side'));
    await tapAndWait(tester, find.text('Use on Mac Studio'));
    const line = "Couldn't change it on Mac Studio. Try again.";
    expect(on('m', find.text(line)), findsOneWidget);
    expect(rows(tester, 'm')[1], endsWith('| Active'));

    service.onUpdate = null;
    await tapAndWait(tester, row('m', 'Side'));
    await tapAndWait(tester, find.text('Use on Mac Studio'));
    expect(find.text(line), findsNothing);
    expect(rows(tester, 'm')[2], endsWith('| Active'));
    await close(tester, rig);
  });

  // An older Harness takes no `pause` action: a try again would be refused again, as the Desktop says (#5904).
  testWidgets('a Pause on a computer that knows none says to update it', (
    tester,
  ) async {
    final service = studio()..onUpdate = refusal('INVALID_REQUEST');
    final rig = await phone(tester, first: service);
    await openAccounts(tester, rig.app);
    await tapAndWait(tester, row('m', 'Work'));
    await tapAndWait(tester, find.text('Pause'));
    expect(on('m', find.text('Update Harness on Mac Studio.')), findsOneWidget);
    expect(
      find.text("Couldn't change it on Mac Studio. Try again."),
      findsNothing,
    );
    expect(rows(tester, 'm')[1], isNot(contains('Paused')));
    await close(tester, rig);
  });

  testWidgets('it is read as it opens, by a pull and as a computer comes back: '
      'not in a pocket, on a timer or once closed', (tester) async {
    final service = studio();
    final rig = await phone(tester, first: service);
    // The lists' minute runs on the test's clock, which each pump moves.
    rig.app.syncClock = tester.binding.clock.now;
    await openAccounts(tester, rig.app);
    expect(lists(rig, 'm'), [isEmpty]);

    await tester.fling(find.text('Mac Studio'), const Offset(0, 400), 1000);
    await frames(tester, count: 12);
    expect((lists(rig, 'm').length, lists(rig, 'n').length), (2, 2));
    expect(lists(rig, 'm').last, isEmpty);

    await tester.pump(const Duration(hours: 1));
    expect(lists(rig, 'm'), hasLength(2));

    Future<void> lineComesBack() async {
      rig.app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
      await frames(tester);
      expect(row('m', 'Work'), findsOneWidget, reason: 'it stays meanwhile');
      rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
      await frames(tester);
    }

    service.newAgents = {...service.newAgents, 'claude': 'side'};
    await lineComesBack();
    expect((lists(rig, 'm').length, lists(rig, 'n').length), (3, 2));
    expect(rows(tester, 'm')[2], endsWith('| Active'));

    for (final state in [
      AppLifecycleState.inactive,
      AppLifecycleState.hidden,
      AppLifecycleState.paused,
    ]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    rig.app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
    rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
    await tester.pump(const Duration(minutes: 5));
    expect(lists(rig, 'm'), hasLength(3));
    Future<void> backInFront() async {
      for (final state in [
        AppLifecycleState.hidden,
        AppLifecycleState.inactive,
        AppLifecycleState.resumed,
      ]) {
        tester.binding.handleAppLifecycleStateChanged(state);
      }
      await frames(tester);
    }

    await backInFront();
    // Each list is older than a minute: each is read again, once.
    expect((lists(rig, 'm').length, lists(rig, 'n').length), (4, 3));

    for (final state in [
      AppLifecycleState.inactive,
      AppLifecycleState.hidden,
      AppLifecycleState.paused,
    ]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    await tester.pump(const Duration(seconds: 20));
    await backInFront();
    // Each list was read inside the last minute: nothing is asked again for it.
    expect((lists(rig, 'm').length, lists(rig, 'n').length), (4, 3));

    // Settings, under it, still wants its computers.
    await tester.tap(find.byTooltip('Back'));
    await frames(tester, count: 8);
    expect(find.text('Mac Studio'), findsNothing);
    await tester.pumpWidget(const SizedBox());
    await frames(tester);
    rig.app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
    rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
    await tester.pump(const Duration(minutes: 5));
    expect(lists(rig, 'm'), hasLength(4));
    await close(tester, rig);
  });

  testWidgets('a computer that went off and came back on the same line is read '
      'again, once', (tester) async {
    final rig = await phone(tester);
    // `m` ran a Harness from before accounts, and is updated while it is off.
    rig.conn('m').answers['accounts_list'] = (_) =>
        throw refusal('UNSUPPORTED');
    await openAccounts(tester, rig.app);
    expect(on('m', find.text('Update Harness on Mac Studio.')), findsOneWidget);
    Future<void> goes({required bool online}) async {
      await push(rig, 'm', 'node_status', {'online': online});
      await frames(tester);
    }

    await goes(online: false);
    // As the account has it too.
    rig.api.onMachines = () async => [
      remoteMachine('m', name: 'Mac Studio', status: 'offline'),
      remoteMachine('n', name: 'Laptop'),
    ];
    await tester.runAsync(rig.app.refreshMachines);
    await frames(tester);
    expect(on('m', find.text('Offline')), findsOneWidget);
    studio().serve(rig.conn('m'));
    await goes(online: true);
    expect(row('m', 'Work'), findsOneWidget);
    // Settings, the page as it opened (no list came, so the minute counts for none), and the line back on.
    expect((lists(rig, 'm').length, lists(rig, 'n').length), (3, 1));
    // It says so again: nothing new.
    await goes(online: true);
    expect(lists(rig, 'm'), hasLength(3));

    // Off, and then the line went as well: the new line is one reading.
    await goes(online: false);
    rig.app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
    rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
    await frames(tester);
    expect(lists(rig, 'm'), hasLength(4));
    await close(tester, rig);
  });

  testWidgets('opened at a computer, it follows it until the lists it can '
      'read are read, also with another computer offline', (tester) async {
    final first = studio();
    final rig = await phone(
      tester,
      first: first,
      more: [remoteMachine('off', name: 'Office Mac', status: 'offline')],
    );
    setPhone(tester, smallPhone);
    await tester.pumpWidget(
      phoneApp(
        AccountsPage(
          notifier: rig.app,
          opensOn: (machineId: 'n', accountId: null),
        ),
      ),
    );
    await frames(tester);
    expect(on('off', find.text('Offline')), findsOneWidget);
    final page = tester.state<ScrollableState>(find.byType(Scrollable).first);
    final at = page.position.pixels;
    expect(at, greaterThan(0), reason: 'Laptop is brought into view');

    // Mac Studio, over Laptop, grows once every list is read.
    first.engines['claude']!.add(
      accountJson('fourth', number: 4, name: 'Four'),
    );
    await tester.runAsync(() => rig.app.accounts.refresh());
    await frames(tester);
    expect(row('m', 'Four'), findsOneWidget);
    expect(page.position.pixels, at);
    await close(tester, rig);
  });

  testWidgets('opened at an account, that account is brought into view', (
    tester,
  ) async {
    final rig = await phone(
      tester,
      second: FakeAccounts({
        'claude': [
          accountJson('l-system', key: 'key-other'),
          for (var i = 1; i <= 12; i++)
            accountJson('l-$i', number: i, name: 'Spare $i'),
        ],
      }),
    );
    setPhone(tester, smallPhone);
    await tester.pumpWidget(
      phoneApp(
        AccountsPage(
          notifier: rig.app,
          opensOn: (machineId: 'n', accountId: 'l-12'),
        ),
      ),
    );
    await frames(tester);
    final screen = tester.getRect(find.byType(AccountsPage));
    final at = tester.getRect(row('n', 'Spare 12'));
    expect(
      at.top >= screen.top && at.bottom <= screen.bottom,
      isTrue,
      reason: '$at on $screen',
    );
    await close(tester, rig);
  });

  testWidgets('a screen reader hears each computer, engine and account on its '
      'own', (tester) async {
    final semantics = tester.ensureSemantics();
    final rig = await phone(tester);
    await openAccounts(tester, rig.app);
    ({String label, bool isHeader}) heard(Finder finder) {
      final data = tester.getSemantics(finder).getSemanticsData();
      return (label: data.label, isHeader: data.flagsCollection.isHeader);
    }

    expect(heard(find.text('Mac Studio')), (
      label: 'Mac Studio',
      isHeader: true,
    ));
    for (final engine in ['Claude Code', 'Codex']) {
      expect(heard(on('m', find.text(engine))), (
        label: engine,
        isHeader: false,
      ));
    }
    expect(heard(row('m', 'Work')), (
      label: 'Work\n61% used · resets in 3h 11m\nActive',
      isHeader: false,
    ));
    // Nothing can be done with this one.
    expect(heard(row('m', 'System default')), (
      label: 'System default\nUses an API key\nActive',
      isHeader: false,
    ));
    semantics.dispose();
    await close(tester, rig);
  });

  group("an account's sheet says its limits first (#6278)", () {
    final inTwoDays = now.add(const Duration(days: 2, hours: 4, minutes: 50));

    /// Mac Studio with `Work`, read as [usage] says, and new agents on System default.
    FakeAccounts studioWith(List<Json> usage) => FakeAccounts(
      {
        'claude': [
          accountJson('system', name: 'Own'),
          accountJson('work', number: 1, name: 'Work', usage: usage),
        ],
      },
      newAgents: {'claude': 'system'},
    );

    /// The labels of the open sheet and its details, top to bottom, each with its value when it has one.
    List<String> sheet(WidgetTester tester) {
      final lines = [
        for (final label in [
          '5-hour limit',
          'Week',
          'Fable week',
          'Use on Mac Studio',
          'Rename',
          'Pause',
          'Sign in again',
          'Remove…',
        ])
          if (find.text(label).evaluate().isNotEmpty) label,
      ];
      return lines.sortedBy<num>(
        (label) => tester.getTopLeft(find.text(label)).dy,
      );
    }

    /// What stands at the end of [label]'s line, or null for nothing.
    String? valueOf(WidgetTester tester, String label) {
      final line = tester.getRect(find.text(label));
      for (final text in tester.widgetList<Text>(
        find.descendant(
          of: find.byType(BottomSheet),
          matching: find.byType(Text),
        ),
      )) {
        final at = tester.getRect(find.byWidget(text));
        if (text.data != label &&
            (at.center.dy - line.center.dy).abs() < 2 &&
            at.left > line.left) {
          return text.data;
        }
      }
      return null;
    }

    /// A Laptop that has no account of Mac Studio's: its readings stay out of theirs.
    FakeAccounts apart() => FakeAccounts({
      'claude': [accountJson('l-system', key: 'key-other', state: 'out')],
    });

    testWidgets('its 5-hour limit, its week and each model’s week, over what '
        'can be done', (tester) async {
      await loadPictureFonts(tester);
      final rig = await phone(
        tester,
        first: studioWith([
          windowJson(
            100,
            at: justNow,
            resetsAt: inThreeHours,
            window: 'five_hour',
          ),
          windowJson(26, at: justNow, resetsAt: inTwoDays),
          windowJson(
            40,
            at: justNow,
            resetsAt: inTwoDays,
            window: 'model',
            model: 'Fable',
          ),
        ]),
      );
      await openAccounts(tester, rig.app);
      await tapAndWait(tester, row('m', 'Work'));
      expect(sheet(tester), [
        '5-hour limit',
        'Week',
        'Fable week',
        'Use on Mac Studio',
        'Rename',
        'Pause',
        'Sign in again',
        'Remove…',
      ]);
      expect(valueOf(tester, '5-hour limit'), 'Limited · resets in 3h 11m');
      expect(valueOf(tester, 'Week'), '26% used · resets in 2d 4h');
      expect(valueOf(tester, 'Fable week'), '40% used · resets in 2d 4h');
      await takePicture(tester, 'phone-account-sheet');

      // A line is no button.
      await tester.tap(find.text('Week'));
      await frames(tester);
      expect(find.text('Use on Mac Studio'), findsOneWidget);
      expect(rig.conn('m').payloadsOf('accounts_update'), isEmpty);
      await close(tester, rig);
    });

    testWidgets('read late, it fills the values in, and no row moves', (
      tester,
    ) async {
      final service = studioWith(const []);
      final rig = await phone(tester, first: service, second: apart());
      await openAccounts(tester, rig.app);
      await tapAndWait(tester, row('m', 'Work'));
      expect(sheet(tester).take(2), ['5-hour limit', 'Week']);
      expect(valueOf(tester, '5-hour limit'), isNull);
      expect(valueOf(tester, 'Week'), isNull);
      // Where each row starts: a label's own width may round differently once its value is beside it (real fonts).
      final before = {
        for (final label in sheet(tester))
          label: tester.getTopLeft(find.text(label)),
      };

      service.engines['claude']![1]['usage'] = [
        windowJson(40, at: now, resetsAt: inThreeHours, window: 'five_hour'),
        windowJson(20, at: now, resetsAt: inTwoDays),
        windowJson(
          10,
          at: now,
          resetsAt: inTwoDays,
          window: 'model',
          model: 'Fable',
        ),
      ];
      await tester.runAsync(() => rig.app.accounts.refresh());
      await frames(tester);
      expect(valueOf(tester, '5-hour limit'), '40% used · resets in 3h 11m');
      expect(valueOf(tester, 'Week'), '20% used · resets in 2d 4h');
      expect(find.text('Fable week'), findsNothing, reason: 'next time');
      expect({
        for (final label in sheet(tester))
          label: tester.getTopLeft(find.text(label)),
      }, before);
      // Where Remove… stood as it opened: still Remove… there.
      await tester.tapAt(before['Remove…']! + const Offset(8, 8));
      await frames(tester);
      expect(find.text('Remove Work?'), findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await frames(tester);

      await tapAndWait(tester, row('m', 'Work'));
      expect(valueOf(tester, 'Fable week'), '10% used · resets in 2d 4h');
      await close(tester, rig);
    });

    testWidgets('with no 5-hour limit known as it opens, no line for one', (
      tester,
    ) async {
      final service = studioWith([
        windowJson(26, at: justNow, resetsAt: inTwoDays),
      ]);
      final rig = await phone(tester, first: service, second: apart());
      await openAccounts(tester, rig.app);
      await tapAndWait(tester, row('m', 'Work'));
      expect(sheet(tester).take(2), ['Week', 'Use on Mac Studio']);
      expect(find.text('5-hour limit'), findsNothing);
      await close(tester, rig);
    });

    testWidgets('read with nothing as it opened, then with no 5-hour window: '
        'its line stands, empty', (tester) async {
      final later = studioWith(const []);
      final rig = await phone(tester, first: later, second: apart());
      await openAccounts(tester, rig.app);
      await tapAndWait(tester, row('m', 'Work'));
      later.engines['claude']![1]['usage'] = [
        windowJson(26, at: now, resetsAt: inTwoDays),
      ];
      await tester.runAsync(() => rig.app.accounts.refresh());
      await frames(tester);
      expect(find.text('5-hour limit'), findsOneWidget);
      expect(valueOf(tester, '5-hour limit'), isNull);
      expect(find.textContaining('0% used'), findsNothing);
      expect(valueOf(tester, 'Week'), '26% used · resets in 2d 4h');
      await close(tester, rig);
    });

    testWidgets('a row with nothing to do opens its details alone', (
      tester,
    ) async {
      final rig = await phone(
        tester,
        first: FakeAccounts({
          'claude': [
            {
              ...accountJson(
                'system',
                usage: [windowJson(26, at: justNow, resetsAt: inTwoDays)],
              ),
              'key': null,
            },
          ],
        }),
      );
      await openAccounts(tester, rig.app);
      await tapAndWait(tester, row('m', 'System default'));
      // Its reading has no 5-hour window: no line for one.
      expect(sheet(tester), ['Week']);
      expect(valueOf(tester, 'Week'), '26% used · resets in 2d 4h');
      await close(tester, rig);
    });

    testWidgets('it holds at the largest text on a small phone, light and '
        'dark', (tester) async {
      final rig = await phone(
        tester,
        first: studioWith([
          windowJson(
            100,
            at: justNow,
            resetsAt: inThreeHours,
            window: 'five_hour',
          ),
          windowJson(26, at: justNow, resetsAt: inTwoDays),
          windowJson(
            40,
            at: justNow,
            resetsAt: inTwoDays,
            window: 'model',
            model: longName,
          ),
        ]),
      );
      await expectNoLayoutErrors(tester, (scale, brightness) async {
        await tester.pumpWidget(
          phoneApp(
            textScale: scale,
            brightness: brightness,
            AccountsPage(notifier: rig.app),
          ),
        );
        await frames(tester);
        await tapInView(tester, row('m', 'Work'));
        await frames(tester);
        expect(find.text('Week'), findsOneWidget);
      }, sizes: {'SE': smallPhone});
      await close(tester, rig);
    });
  });

  testWidgets('the page holds at the largest text and with names nobody '
      'designs for', (tester) async {
    final rig = await phone(
      tester,
      first: FakeAccounts({
        'claude': [
          accountJson('system', name: longName),
          accountJson('a', number: 1, name: longName),
          accountJson('b', number: 2, name: rtlName),
        ],
      }),
    );
    for (final screen in phones.values) {
      setPhone(tester, screen);
      for (final scale in textScales) {
        final errors = await collectErrors(() async {
          await tester.pumpWidget(
            phoneApp(
              textScale: scale,
              Scaffold(body: SettingsPage(notifier: rig.app)),
            ),
          );
          await frames(tester);
          await tapInView(tester, find.text('Accounts'));
          await frames(tester);
          await tapInView(tester, row('m', rtlName));
          await frames(tester);
        });
        expect(errors, isEmpty, reason: '$screen at $scale');
        await tester.pumpWidget(const SizedBox());
        await frames(tester);
      }
    }
    await close(tester, rig);
  });
}
