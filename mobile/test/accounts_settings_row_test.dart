/// Settings ▸ Accounts in Usage's place (#6278): one row, whose value is the account closest to its end, read as Settings
/// opens from the person's own computers, and tapped as a person does.
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/settings_page.dart';
import 'package:harness_mobile/phone/settings_row.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'accounts_list_fixture.dart';
import 'phone_edge/edge_fixture.dart' hide settle;
import 'support/real_fonts.dart';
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
  final inThreeDays = now.add(const Duration(days: 3, hours: 9, minutes: 50));

  /// Claude Code accounts of one computer, each `(id, key, week used, read at)`; none of them Limited.
  FakeAccounts weeks(List<(String, String, double?, DateTime)> accounts) =>
      FakeAccounts({
        'claude': [
          for (final (i, (id, key, used, at)) in accounts.indexed)
            accountJson(
              id,
              key: key,
              number: i == 0 ? null : i,
              name: id,
              usage: [
                if (used != null)
                  windowJson(used, at: at, resetsAt: inThreeDays),
              ],
            ),
        ],
      });

  /// Work at 61% of its week, and Side, whose 5-hour window is spent.
  FakeAccounts studio() => FakeAccounts({
    'claude': [
      accountJson('system', name: 'Own'),
      accountJson(
        'work',
        number: 1,
        name: 'Work',
        usage: [windowJson(61, at: justNow, resetsAt: inThreeHours)],
      ),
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
          windowJson(8, at: justNow, resetsAt: inThreeDays),
        ],
      ),
    ],
  });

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
      (second ?? weeks([('l-system', 'key-l', null, justNow)])).serve(
        rig.conn('n'),
      );
      await rig.app.bootstrap();
      await settle();
      for (final id in ['m', 'n', for (final each in more) each.machineId]) {
        rig.app.connectionStatusForTest(id, ConnectionStatus.connected);
      }
      await settle();
      return rig;
    }))!;
  }

  Future<void> openSettings(
    WidgetTester tester,
    AppNotifier app, {
    double scale = 1,
  }) async {
    await tester.pumpWidget(
      phoneApp(
        textScale: scale,
        Scaffold(body: SettingsPage(notifier: app)),
      ),
    );
    await frames(tester);
  }

  Future<void> close(WidgetTester tester, ViewerRig rig) async {
    await tester.pumpWidget(const SizedBox());
    rig.app.dispose();
    await tester.pump(const Duration(minutes: 1));
  }

  Finder accountsRow() => find.ancestor(
    of: find.text('Accounts'),
    matching: find.byType(SettingsRow),
  );

  /// What the Accounts row says at its right.
  String? value(WidgetTester tester) =>
      tester.widget<SettingsRow>(accountsRow()).value;

  /// Where each row of Settings is.
  List<Rect> places(WidgetTester tester) => [
    for (final row in find.byType(SettingsRow).evaluate())
      tester.getRect(find.byWidget(row.widget)),
  ];

  List<Json> lists(ViewerRig rig, String machineId) =>
      rig.conn(machineId).payloadsOf('accounts_list');

  testWidgets('one Accounts row, in Usage’s place: it stands at once, and its '
      'value fills in as the lists come, moving no row', (tester) async {
    final service = studio(), gate = Completer<void>();
    final rig = await phone(tester, first: service);
    rig.conn('m').answers['accounts_list'] = (payload) async {
      await gate.future;
      return service.answerList(payload);
    };
    await openSettings(tester, rig.app);
    expect(find.text('Usage'), findsNothing);
    expect(accountsRow(), findsOneWidget);
    expect(value(tester), isNull, reason: 'nothing read yet');
    expect((lists(rig, 'm').length, lists(rig, 'n').length), (1, 1));
    final before = places(tester);

    gate.complete();
    await frames(tester);
    // Side is Limited: it comes before Work's fuller week.
    expect(value(tester), 'Limited · resets in 3h 11m');
    expect(places(tester), before);
    await close(tester, rig);
  });

  // Set HARNESS_PHONE_PICTURES to a folder to write what a person sees on the way: Settings, Accounts, an account's sheet.
  testWidgets('from Settings to an account: the row, the page with one account '
      'Limited, and its sheet', (tester) async {
    await loadPictureFonts(tester);
    final rig = await phone(tester);
    await openSettings(tester, rig.app);
    expect(value(tester), 'Limited · resets in 3h 11m');
    await takePicture(tester, 'phone-settings-accounts');

    await tapInView(tester, find.text('Accounts'));
    await frames(tester);
    // Side's row says it, as the Settings row under the page does.
    expect(find.text('Side'), findsOneWidget);
    expect(find.text('Limited · resets in 3h 11m'), findsNWidgets(2));
    await takePicture(tester, 'phone-accounts-limited');

    await tapInView(tester, find.text('Side'));
    await frames(tester);
    expect(find.text('5-hour limit'), findsOneWidget);
    await takePicture(tester, 'phone-account-sheet-limited');
    await close(tester, rig);
  });

  testWidgets('opened again inside the minute, Settings asks nothing again', (
    tester,
  ) async {
    final rig = await phone(tester);
    await openSettings(tester, rig.app);
    expect(value(tester), 'Limited · resets in 3h 11m');
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 20));

    await openSettings(tester, rig.app);
    expect(value(tester), 'Limited · resets in 3h 11m');
    expect((lists(rig, 'm').length, lists(rig, 'n').length), (1, 1));
    await close(tester, rig);
  });

  testWidgets('a read that fails keeps the value it had', (tester) async {
    final rig = await phone(tester);
    await openSettings(tester, rig.app);
    expect(value(tester), 'Limited · resets in 3h 11m');

    rig.conn('m').answers['accounts_list'] = (_) => throw refusal('INTERNAL');
    rig.app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
    rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
    await frames(tester);
    expect(lists(rig, 'm'), hasLength(2));
    expect(value(tester), 'Limited · resets in 3h 11m');
    await close(tester, rig);
  });

  testWidgets('a value it kept is not said once its reset has passed', (
    tester,
  ) async {
    var at = DateTime.now();
    final rig = await phone(
      tester,
      first: FakeAccounts({
        'claude': [
          accountJson(
            'system',
            usage: [
              windowJson(
                100,
                at: justNow,
                resetsAt: inThreeHours,
                window: 'five_hour',
              ),
            ],
          ),
        ],
      }),
    );
    rig.app.syncClock = () => at;
    await openSettings(tester, rig.app);
    expect(value(tester), 'Limited · resets in 3h 11m');

    // Its list is read again with nothing to say, and then its 5-hour window starts over.
    rig.conn('m').answers['accounts_list'] = (_) => throw refusal('INTERNAL');
    rig.app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
    rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
    await frames(tester);
    expect(value(tester), 'Limited · resets in 3h 11m');
    at = inThreeHours.add(const Duration(minutes: 1));
    await openSettings(tester, rig.app);
    expect(value(tester), isNull);
    await close(tester, rig);
  });

  testWidgets('after a sign-out, nothing of that account is said', (
    tester,
  ) async {
    final rig = await phone(tester);
    await openSettings(tester, rig.app);
    expect(value(tester), 'Limited · resets in 3h 11m');

    await tester.runAsync(rig.app.logout);
    await frames(tester);
    expect(value(tester), isNull);
    await close(tester, rig);
  });

  testWidgets('with nobody Limited, the fullest week; with nothing read, or '
      'only a usage nobody could read, nothing — never 0%', (tester) async {
    var rig = await phone(
      tester,
      first: weeks([
        ('system', 'key-a', 26, justNow),
        ('work', 'key-b', 61, justNow),
      ]),
      second: weeks([('l-system', 'key-c', 12, justNow)]),
    );
    await openSettings(tester, rig.app);
    expect(value(tester), '61% used');
    await close(tester, rig);

    rig = await phone(
      tester,
      first: FakeAccounts({
        'claude': [
          accountJson('system', name: 'Own'),
          accountJson('work', number: 1, usageUnavailable: true),
        ],
      }),
    );
    await openSettings(tester, rig.app);
    expect(lists(rig, 'm'), hasLength(1));
    expect(value(tester), isNull);
    expect(find.textContaining('0% used'), findsNothing);
    await close(tester, rig);
  });

  testWidgets('one account on two computers is one figure, the newest, in the '
      'row and on the page', (tester) async {
    final rig = await phone(
      tester,
      // The older reading is the fuller: the newest counts, not the fullest.
      first: weeks([
        ('system', 'key-own', null, justNow),
        ('work', 'key-work', 70, now.subtract(const Duration(hours: 2))),
      ]),
      second: weeks([
        ('l-system', 'key-other', null, justNow),
        ('l-work', 'key-work', 20, justNow),
      ]),
    );
    await openSettings(tester, rig.app);
    expect(value(tester), '20% used');

    await tapInView(tester, find.text('Accounts'));
    await frames(tester);
    expect(find.text('20% used · resets in 3d 9h'), findsNWidgets(2));
    expect(find.textContaining('70% used'), findsNothing);
    await close(tester, rig);
  });

  testWidgets('a computer shared with this person never enters the value', (
    tester,
  ) async {
    final rig = await phone(
      tester,
      first: weeks([('system', 'key-a', 26, justNow)]),
      more: [
        const Machine(
          machineId: 'theirs',
          authMode: MachineAuthMode.remote,
          name: 'Grace’s Mac',
          status: 'online',
          shared: true,
        ),
      ],
    );
    weeks([('g-system', 'key-g', 99, justNow)]).serve(rig.conn('theirs'));
    rig.conn('theirs').answers['usage_read'] = (_) => {
      'providers': [
        {
          'provider': 'claude',
          'outcome': 'answered',
          'httpStatus': 200,
          'body': {
            'seven_day': {'utilization': 100, 'resets_at': null},
          },
        },
      ],
    };
    await openSettings(tester, rig.app);
    expect(value(tester), '26% used');
    expect(lists(rig, 'theirs'), isEmpty);
    expect(rig.conn('theirs').payloadsOf('usage_read'), isEmpty);
    await close(tester, rig);
  });

  testWidgets('the row holds at the largest text, light and dark, on a small '
      'phone', (tester) async {
    final rig = await phone(tester);
    await expectNoLayoutErrors(tester, (scale, brightness) async {
      await tester.pumpWidget(
        phoneApp(
          textScale: scale,
          brightness: brightness,
          Scaffold(body: SettingsPage(notifier: rig.app)),
        ),
      );
      await frames(tester);
      expect(value(tester), 'Limited · resets in 3h 11m');
    }, sizes: {'SE': smallPhone});
    await close(tester, rig);
  });

  // The reset is what a person looks for in the value: it takes all the width the title leaves, the title whole first.
  testWidgets(
    'on a 390-point phone the value is whole; at the largest text the '
    'title stays whole and the value ends in an ellipsis',
    (tester) async {
      await tester.runAsync(loadRealFonts);
      final rig = await phone(tester);
      setPhone(tester, (
        size: const Size(390, 844),
        top: 47,
        bottom: 34,
        keyboard: 336,
      ));
      RenderParagraph paragraph(String text) => tester.renderObject(
        find.descendant(of: accountsRow(), matching: find.text(text)),
      );
      for (final (scale, valueWhole) in [(1.0, true), (2.0, false)]) {
        await openSettings(tester, rig.app, scale: scale);
        expect(value(tester), 'Limited · resets in 3h 11m');
        expect(
          paragraph('Accounts').didExceedMaxLines,
          isFalse,
          reason: '×$scale',
        );
        expect(
          paragraph('Limited · resets in 3h 11m').didExceedMaxLines,
          !valueWhole,
          reason: '×$scale',
        );
        await takePicture(tester, 'phone-settings-accounts-390-x$scale');
      }
      await close(tester, rig);
    },
  );

  group('a computer whose Harness is from before accounts', () {
    /// What its `usage_read` answers: Claude at [used] of its week, [session] of its 5-hour window when given, and Codex
    /// signed out.
    Json usage(double used, {double? session}) => {
      'providers': [
        {
          'provider': 'claude',
          'outcome': 'answered',
          'httpStatus': 200,
          'body': {
            'five_hour': ?switch (session) {
              final session? => {
                'utilization': session,
                'resets_at': now
                    .add(const Duration(hours: 2, minutes: 5, seconds: 50))
                    .toIso8601String(),
              },
              null => null,
            },
            'seven_day': {
              'utilization': used,
              'resets_at': inThreeDays.toIso8601String(),
            },
          },
        },
        {'provider': 'codex', 'outcome': 'signedOut'},
      ],
    };

    /// `Mac Studio` with an account at 26% of its week, and `Old Mac`, which answers [answer] (thrown when it is no map).
    Future<ViewerRig> older(WidgetTester tester, Object answer) async {
      final rig = await phone(
        tester,
        first: weeks([('system', 'key-a', 26, justNow)]),
        more: [remoteMachine('old', name: 'Old Mac')],
      );
      rig.conn('old').answers['usage_read'] = (_) => switch (answer) {
        final Json json => json,
        _ => throw answer,
      };
      return rig;
    }

    int reads(ViewerRig rig, String machineId) =>
        rig.conn(machineId).payloadsOf('usage_read').length;

    Finder on(String machineId, Finder finder) => find.descendant(
      of: find.byKey(ValueKey('accounts-$machineId')),
      matching: finder,
    );

    Future<void> openAccounts(WidgetTester tester) async {
      await tapInView(tester, find.text('Accounts'));
      await frames(tester);
    }

    testWidgets('is read for its usage: the row and its lines say it, with no '
        'switch, Sign out or sheet', (tester) async {
      await loadPictureFonts(tester);
      final rig = await older(tester, usage(40));
      await openSettings(tester, rig.app);
      expect(value(tester), '40% used');
      expect((reads(rig, 'old'), reads(rig, 'm')), (1, 0));

      await openAccounts(tester);
      await tester.ensureVisible(on('old', find.text('Old Mac')));
      await frames(tester);
      await takePicture(tester, 'phone-accounts-older-harness');
      expect(
        on('old', find.text('Claude Code: 40% used · resets in 3d 9h')),
        findsOneWidget,
      );
      expect(on('old', find.text('Codex: Not signed in')), findsOneWidget);
      expect(on('old', find.byType(SettingsRow)), findsNothing);
      expect(on('old', find.text('Sign out')), findsNothing);
      await tester.tap(
        on('old', find.text('Claude Code: 40% used · resets in 3d 9h')),
      );
      await frames(tester);
      expect(find.byType(BottomSheet), findsNothing);
      expect(reads(rig, 'old'), 1, reason: 'Accounts over Settings asks again');
      await close(tester, rig);
    });

    testWidgets('a pull on Accounts reads it again', (tester) async {
      var at = DateTime.now();
      final rig = await older(tester, usage(40));
      rig.app.syncClock = () => at;
      await openSettings(tester, rig.app);
      await openAccounts(tester);
      expect(reads(rig, 'old'), 1);

      rig.conn('old').answers['usage_read'] = (_) => usage(55);
      at = at.add(const Duration(minutes: 1));
      await tester.fling(find.text('Mac Studio'), const Offset(0, 400), 1000);
      await frames(tester, count: 12);
      expect(reads(rig, 'old'), 2);
      await tester.ensureVisible(on('old', find.text('Old Mac')));
      await frames(tester);
      expect(
        on('old', find.text('Claude Code: 55% used · resets in 3d 9h')),
        findsOneWidget,
      );
      await close(tester, rig);
    });

    testWidgets('a spent 5-hour window there says Limited', (tester) async {
      final rig = await older(tester, usage(40, session: 100));
      await openSettings(tester, rig.app);
      expect(value(tester), 'Limited · resets in 2h 5m');
      await close(tester, rig);
    });

    testWidgets(
      'one that does not answer says so, and one that could not reach '
      'its lab says why',
      (tester) async {
        var rig = await older(tester, refusal('TIMEOUT'));
        await openSettings(tester, rig.app);
        expect(value(tester), '26% used');
        await openAccounts(tester);
        await tester.ensureVisible(on('old', find.text('Old Mac')));
        await frames(tester);
        expect(on('old', find.text('No answer')), findsOneWidget);
        await close(tester, rig);

        rig = await older(tester, {
          'providers': [
            {'provider': 'claude', 'outcome': 'unreachable'},
          ],
        });
        await openSettings(tester, rig.app);
        await openAccounts(tester);
        await tester.ensureVisible(on('old', find.text('Old Mac')));
        await frames(tester);
        expect(
          on('old', find.text('Claude Code: Could not reach Claude')),
          findsOneWidget,
        );
        await close(tester, rig);
      },
    );

    testWidgets('gone offline, it leaves the value it gave', (tester) async {
      final rig = await older(tester, usage(40));
      await openSettings(tester, rig.app);
      expect(value(tester), '40% used');
      await push(rig, 'old', 'node_status', {'online': false});
      await frames(tester);
      expect(value(tester), '40% used');
      await close(tester, rig);
    });

    testWidgets('after a sign-out, nothing it said stays', (tester) async {
      final rig = await older(tester, usage(40));
      await openSettings(tester, rig.app);
      expect(value(tester), '40% used');
      await tester.runAsync(rig.app.logout);
      await frames(tester);
      expect(value(tester), isNull);
      await close(tester, rig);
    });

    testWidgets('signed out with Settings open, by hand or from elsewhere, '
        'and in again as another account: that account’s computer is read as '
        'Settings first opens, and nothing of the last one is said', (
      tester,
    ) async {
      for (final signOut in <Future<void> Function(AppNotifier)>[
        (app) => app.logout(),
        (app) async => app.authFailureForTest('Signed out.'),
      ]) {
        final rig = await older(tester, usage(40));
        await openSettings(tester, rig.app);
        expect(value(tester), '40% used');

        await tester.runAsync(() => signOut(rig.app));
        await frames(tester);
        expect(value(tester), isNull);
        await tester.pumpWidget(const SizedBox());
        await frames(tester);

        // The next account's one computer runs a Harness from before accounts too.
        rig.api.onMachines = () async => [
          remoteMachine('next', name: 'Next Mac'),
        ];
        rig.conn('next').answers['usage_read'] = (_) => usage(70);
        await tester.runAsync(() async {
          await rig.app.signInWithCode(email: 'next@example.com', code: '1');
          await settle();
          rig.app.connectionStatusForTest('next', ConnectionStatus.connected);
          await settle();
        });
        await openSettings(tester, rig.app);
        expect(value(tester), '70% used');
        expect((reads(rig, 'next'), reads(rig, 'old')), (1, 1));

        await openAccounts(tester);
        expect(find.textContaining('40% used'), findsNothing);
        expect(find.text('Old Mac'), findsNothing);
        await close(tester, rig);
      }
    });

    testWidgets('it is asked nothing in a pocket, or with Settings closed; its '
        'turn ending asks it again, once a minute at most', (tester) async {
      final rig = await older(tester, usage(40));
      rig.app.syncClock = tester.binding.clock.now;
      await openSettings(tester, rig.app);
      expect(reads(rig, 'old'), 1);

      Future<void> turnEnds() async {
        await rig.app.handleEventForTest('old', {
          'type': 'turn_ended',
          'payload': {'agentId': 'a'},
        });
        await tester.pump();
      }

      await turnEnds();
      await tester.pump(const Duration(minutes: 1));
      expect(reads(rig, 'old'), 2, reason: 'at the end of its minute');

      for (final state in const [
        AppLifecycleState.inactive,
        AppLifecycleState.hidden,
        AppLifecycleState.paused,
      ]) {
        tester.binding.handleAppLifecycleStateChanged(state);
      }
      await turnEnds();
      await tester.pump(const Duration(minutes: 3));
      expect(reads(rig, 'old'), 2, reason: 'nothing from a pocket');
      for (final state in const [
        AppLifecycleState.hidden,
        AppLifecycleState.inactive,
        AppLifecycleState.resumed,
      ]) {
        tester.binding.handleAppLifecycleStateChanged(state);
      }
      await tester.pump(const Duration(minutes: 1));
      expect(reads(rig, 'old'), 3, reason: 'back in front');

      for (var minute = 0; minute < 30; minute++) {
        await tester.pump(const Duration(minutes: 1));
      }
      expect(reads(rig, 'old'), 3, reason: 'nothing on a clock');

      await tester.pumpWidget(const SizedBox());
      await frames(tester);
      await turnEnds();
      await tester.pump(const Duration(minutes: 2));
      expect(reads(rig, 'old'), 3, reason: 'Settings is closed');
      await close(tester, rig);
    });
  });
}
