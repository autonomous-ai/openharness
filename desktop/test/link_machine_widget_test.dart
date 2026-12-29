// The page of a computer that can't be opened: why, and what to do, for each reason, clicked through as a
// person does. No computer's password is asked for on it.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/account_devices.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/widgets/link_machine_screen.dart';

import 'keymap_host_test.dart' show key;
import 'support/devices_app.dart';

const _m2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const _here = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

class _App extends FakeDevicesApp {
  /// Every write, in the order it was made.
  final calls = <String>[];
  Completer<bool>? dialing;

  _App() {
    for (final (id, name) in [(_here, 'MacBook'), (_m2, 'M2')]) {
      final machine = Machine(
        machineId: id,
        name: name,
        authMode: MachineAuthMode.remote,
      );
      machines = [...machines, machine];
      machineStates[id] = MachineState(machine)..localOnly = id == _here;
    }
  }

  @override
  Future<String?> removeDevice(String pub, {String machineId = ''}) async {
    calls.add('key $pub');
    final error = await super.removeDevice(pub, machineId: machineId);
    if (error == null) onKeyRemoved?.call();
    return error;
  }

  void Function()? onKeyRemoved;

  /// Why a machine record can't be deleted.
  String? recordError;

  @override
  Future<String?> deleteMachine(String machineId) async {
    calls.add('record $machineId');
    if (recordError case final error?) return error;
    machineStates.remove(machineId);
    notifyListeners();
    return null;
  }

  @override
  Future<bool> connectTrusted(
    String machineId, {
    Duration timeout = const Duration(seconds: 12),
  }) {
    calls.add('dial $machineId');
    return (dialing = Completer<bool>()).future;
  }
}

/// The account's list as this computer's daemon sends it, M2 on it with [fields].
AccountDevices _list([Map<String, Object?>? fields]) =>
    AccountDevices.fromDaemon({
      'members': [
        if (fields != null)
          {
            'pub': 'm2-key',
            'label': 'M2',
            'kind': 'machine',
            'machineId': _m2,
            'addedAt': 1,
            'fingerprint': fakeFingerprint,
            'self': false,
            ...fields,
          },
      ],
      'pending': <String>[],
    })!;

void main() {
  late _App app;

  setUp(() => app = _App()..devices = _list());

  Future<void> open(WidgetTester tester, String reason) async {
    app.localFailureForTest(_m2, 4404, reason);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => showLinkMachineScreenDialog(context, app, _m2),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
  }

  Future<void> finish(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  }

  final page = find.byType(LinkMachineScreen);

  /// What [surface] says, and its buttons, top to bottom and left to right.
  List<String> read(WidgetTester tester, Finder surface) => [
    for (final text in tester.widgetList<Text>(
      find.descendant(of: surface, matching: find.byType(Text)),
    ))
      text.data!,
  ];

  /// The button the keyboard is on.
  String? focused(WidgetTester tester) {
    for (final button in tester.widgetList<ButtonStyleButton>(
      find.byWidgetPredicate((w) => w is ButtonStyleButton),
    )) {
      if (button.focusNode?.hasFocus == true) {
        return (button.child! as Text).data;
      }
    }
    return null;
  }

  const waiting =
      'Its access was removed by a device you haven’t confirmed. '
      'Check your devices, then remove M2 and sign in on it again.';
  const waitingPage = [
    'M2 needs a new sign-in',
    waiting,
    'Your devices',
    'Remove',
    'Close',
  ];
  const elsePage = [
    'M2',
    'Can’t reach M2 yet. Check that it is signed in to your account.',
    'Try again',
    'Close',
  ];
  for (final (name, reason, fields, said) in [
    (
      'held back, by a device with a name',
      'MACHINE_SET_UP_AGAIN',
      {'waits': true, 'heldBy': 'Phone'},
      [
        'M2 needs a new sign-in',
        'Its access was removed by Phone, a device you haven’t confirmed. '
            'Check your devices, then remove M2 and sign in on it again.',
        ...waitingPage.skip(2),
      ],
    ),
    (
      'held back, by one with none',
      'MACHINE_SET_UP_AGAIN',
      {'waits': true},
      waitingPage,
    ),
    (
      'held back, on an older daemon’s list',
      'MACHINE_SET_UP_AGAIN',
      <String, Object?>{},
      waitingPage,
    ),
    (
      'held back, by its row alone',
      'NO_PEER_LINK',
      {'waits': true},
      waitingPage,
    ),
    (
      'held back, another key in its place',
      'MACHINE_SET_UP_AGAIN',
      {'waits': true, 'otherKey': true, 'heldBy': 'Phone'},
      [
        'M2 needs a new sign-in',
        'Another key holds M2’s place on your account. '
            'Check your devices, then remove M2 and sign in on it again.',
        ...waitingPage.skip(2),
      ],
    ),
    for (final reason in ['NO_PEER_LINK', 'E2E_DENIED', 'MACHINE_REMOVED'])
      (
        'another key in its place, whatever Tim was told ($reason)',
        reason,
        {'otherKey': true},
        [
          'M2 needs a new sign-in',
          'Another key holds M2’s place on your account. '
              'Check your devices, then remove M2 and sign in on it again.',
          ...waitingPage.skip(2),
        ],
      ),
    (
      'no room on the account, and another key in its place',
      'TOO_MANY',
      {'waits': true, 'otherKey': true},
      [
        'M2',
        'Your account has too many devices. Remove ones you no longer use.',
        'Your devices',
        'Close',
      ],
    ),
    (
      'removed',
      'MACHINE_REMOVED',
      null,
      [
        'M2',
        'M2 was removed from your account. Remove it here, then sign in to Harness on it again.',
        'Remove',
        'Close',
      ],
    ),
    (
      'removed, and its key is on the list again',
      'MACHINE_REMOVED',
      {'waits': false},
      [
        'M2',
        'Can’t reach M2 yet. Check that it is signed in to your account.',
        'Try again',
        'Close',
      ],
    ),
    (
      'answers with another key',
      'E2EE_WELCOME_INVALID',
      {'waits': false},
      [
        'M2',
        'M2 answers with another code. Look on M2: it says what to do.',
        'In Tim on M2: Machines. Without Tim, run there: harness devices list',
        'Try again',
        'Close',
      ],
    ),
    (
      'refuses this computer',
      'E2E_DENIED',
      {'waits': false},
      [
        'M2',
        'M2 doesn’t let this computer in. Look on M2: it says what to do.',
        'In Tim on M2: Machines, MacBook. Without Tim, run there: harness devices list',
        'Nothing there? Try again in a minute.',
        'Try again',
        'Close',
      ],
    ),
    (
      'no room on the account',
      'TOO_MANY',
      null,
      [
        'M2',
        'Your account has too many devices. Remove ones you no longer use.',
        'Your devices',
        'Close',
      ],
    ),
    ('anything else', 'NO_PEER_LINK', null, elsePage),
    ('a reason not known here', 'SOMETHING_NEW', {'waits': false}, elsePage),
  ]) {
    testWidgets('$name: says so, and what to do', (tester) async {
      app.devices = _list(fields);
      await open(tester, reason);
      expect(read(tester, page), said);
      expect(find.byType(TextField), findsNothing);
      final buttons = said.where(
        const ['Your devices', 'Try again', 'Remove', 'Close'].contains,
      );
      // Never on a Remove by itself.
      expect(focused(tester), buttons.firstWhere((b) => b != 'Remove'));
      await key(tester, LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(page, findsNothing);
      expect(app.isLinkPromptDismissed(_m2), isTrue);
      expect(app.calls, isEmpty);
      await finish(tester);
    });
  }

  testWidgets('a list to review comes before a refusal', (tester) async {
    app.deviceListNeedsReviewForTest = true;
    await open(tester, 'E2E_DENIED');
    expect(read(tester, page), [
      'M2',
      'Your device list needs a review.',
      'Your devices',
      'Close',
    ]);
    await finish(tester);
  });

  testWidgets('removed comes before a list to review or a full one', (
    tester,
  ) async {
    app
      ..deviceListNeedsReviewForTest = true
      ..deviceListTooManyForTest = true;
    await open(tester, 'MACHINE_REMOVED');
    expect(read(tester, page)[1], startsWith('M2 was removed'));
    await finish(tester);
  });

  testWidgets('one shared with this account: only that it can’t be reached', (
    tester,
  ) async {
    const shared = Machine(
      machineId: _m2,
      name: 'M2',
      authMode: MachineAuthMode.remote,
      machineShare: MachineShare(
        ownerName: 'Ann',
        ownerEmail: 'ann@example.test',
        via: 'email',
        added: true,
      ),
    );
    app.machineStates[_m2] = MachineState(shared);
    for (final reason in ['NO_PEER_LINK', 'MACHINE_REMOVED', 'E2E_DENIED']) {
      await open(tester, reason);
      expect(read(tester, page), ['M2', 'Can’t reach M2 yet.', 'Close']);
      await key(tester, LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
    }
    // This account's own list is still the person's to mend.
    await open(tester, 'TOO_MANY');
    expect(find.text('Your devices'), findsOneWidget);
    await finish(tester);
  });

  test('a computer’s own name is one short plain line too', () {
    const tricky = 'M\u202e2\n\u3164\u115f\u1160\uffa0\u2800**x**';
    final question = removeComputerQuestion(tricky);
    expect(question.title, 'Remove M2 **x**?');
    expect(question.text, contains('Harness on M2 **x** itself'));
    for (final ask in [null, ...LinkAsk.values]) {
      final words = linkWords(tricky, ask, here: 'He\u200bre\n');
      for (final line in [?words.title, words.text, ...words.more]) {
        expect(
          line,
          isNot(
            matches(RegExp('[\n\u200b\u202e\u3164\u115f\u1160\uffa0\u2800]')),
          ),
        );
      }
      if (ask != LinkAsk.tooMany) {
        expect('${words.title} ${words.text}', contains('M2 **x**'));
      }
    }
    expect(
      linkWords(tricky, LinkAsk.refused, here: 'He\u200bre\n').more.first,
      contains('Machines, Here.'),
    );
    // Nothing of it left.
    expect(removeComputerQuestion('\u3164').title, 'Remove Unnamed computer?');
    expect(
      linkWords(
        'M2',
        LinkAsk.setUpAgain,
        device: _list({'heldBy': '\u3164\u115f\u1160\uffa0\u2800'})
            .devices
            .single,
      ).text,
      startsWith('Its access was removed by a device you haven’t confirmed.'),
    );
  });

  testWidgets('the name of who removed it is one short plain line', (
    tester,
  ) async {
    app.devices = _list({
      'waits': true,
      'heldBy': 'Pho\u202ene\n\n **bold** ${'x' * 60}',
    });
    await open(tester, 'MACHINE_SET_UP_AGAIN');
    expect(
      read(tester, page)[1],
      startsWith(
        'Its access was removed by Phone **bold** ${'x' * 25}…, a device',
      ),
    );
    await finish(tester);
  });

  testWidgets('Your devices opens Machines', (tester) async {
    await open(tester, 'MACHINE_SET_UP_AGAIN');
    await key(tester, LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(app.machinesRequest, (phones: false));
    expect(page, findsNothing);
    await finish(tester);
  });

  testWidgets('Try again dials once, says so, and closes once it is in', (
    tester,
  ) async {
    await open(tester, 'E2E_DENIED');
    await tester.tap(find.text('Try again'));
    await tester.tap(find.text('Try again'));
    await tester.pump();
    expect(app.calls, ['dial $_m2']);
    expect(find.text('Connecting…'), findsOneWidget);
    app.dialing!.complete(false);
    await tester.pumpAndSettle();
    expect(find.text('Connecting…'), findsNothing);
    expect(focused(tester), 'Try again');

    await key(tester, LogicalKeyboardKey.enter);
    expect(app.calls, hasLength(2));
    app.stateOf(_m2)!.needsLink = false;
    app.notifyListeners();
    app.dialing!.complete(true);
    await tester.pumpAndSettle();
    expect(page, findsNothing);
    await finish(tester);
  });

  testWidgets(
    'why it can’t be opened changes: so do its words and its button',
    (tester) async {
      await open(tester, 'NO_PEER_LINK');
      app.localFailureForTest(_m2, 4404, 'TOO_MANY');
      await tester.pumpAndSettle();
      expect(find.text('Try again'), findsNothing);
      expect(focused(tester), 'Your devices');
      app.localFailureForTest(_m2, 4404, 'MACHINE_REMOVED');
      await tester.pumpAndSettle();
      expect(focused(tester), 'Close');
      await finish(tester);
    },
  );

  group('Remove', () {
    final confirm = find.byKey(const Key('machine-remove-confirm'));
    final question = find.byKey(const Key('machine-remove'));

    Future<void> ask(WidgetTester tester) async {
      await tester.tap(
        find.descendant(of: page, matching: find.text('Remove')),
      );
      await tester.pumpAndSettle();
    }

    testWidgets('asks once; Cancel, Return and Escape remove nothing', (
      tester,
    ) async {
      app.devices = _list({'waits': true});
      await open(tester, 'MACHINE_SET_UP_AGAIN');
      for (final leave in [
        () => tester.tap(find.text('Cancel')),
        () => key(tester, LogicalKeyboardKey.enter),
        () => key(tester, LogicalKeyboardKey.numpadEnter),
        () => key(tester, LogicalKeyboardKey.escape),
      ]) {
        await ask(tester);
        expect(read(tester, question), [
          'Remove M2?',
          'It leaves your tabs and shares. To use it again, sign in to Harness '
              'on M2 itself. When it’s back, compare its code.',
          'Cancel',
          'Remove',
        ]);
        expect(focused(tester), 'Cancel');
        await leave();
        await tester.pumpAndSettle();
        expect(question, findsNothing);
        expect(page, findsOneWidget);
      }
      expect(app.calls, isEmpty);
      await finish(tester);
    });

    testWidgets('Return on Remove itself does nothing; Space presses it', (
      tester,
    ) async {
      app.devices = _list({'waits': true});
      await open(tester, 'MACHINE_SET_UP_AGAIN');
      await key(tester, LogicalKeyboardKey.tab);
      await key(tester, LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(question, findsNothing);
      expect(page, findsOneWidget);
      await key(tester, LogicalKeyboardKey.space);
      await tester.pumpAndSettle();
      expect(question, findsOneWidget);
      await key(tester, LogicalKeyboardKey.tab);
      await key(tester, LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(question, findsOneWidget);
      expect(app.calls, isEmpty);
      await key(tester, LogicalKeyboardKey.space);
      await tester.pumpAndSettle();
      expect(app.calls, ['key m2-key', 'record $_m2']);
      await finish(tester);
    });

    testWidgets('takes its key first, then its record, and both pages go', (
      tester,
    ) async {
      app.devices = _list({'waits': true});
      await open(tester, 'MACHINE_SET_UP_AGAIN');
      await ask(tester);
      await tester.tap(confirm);
      await tester.pumpAndSettle();
      expect(app.calls, ['key m2-key', 'record $_m2']);
      expect(question, findsNothing);
      expect(page, findsNothing);
      expect(find.text('open').hitTestable(), findsOneWidget);
      await finish(tester);
    });

    testWidgets('waits for the account’s list', (tester) async {
      final gate = Completer<void>();
      app
        ..devices = _list({'waits': true})
        ..loadGate = gate;
      await open(tester, 'MACHINE_SET_UP_AGAIN');
      await ask(tester);
      await tester.tap(confirm);
      await tester.pump();
      expect(find.text('Removing…'), findsOneWidget);
      expect(app.calls, isEmpty);
      gate.complete();
      await tester.pumpAndSettle();
      expect(app.calls, ['key m2-key', 'record $_m2']);
      await finish(tester);
    });

    testWidgets('removes nothing when that list can’t be read, and says so', (
      tester,
    ) async {
      app.loadError = StateError('no list');
      await open(tester, 'MACHINE_SET_UP_AGAIN');
      await ask(tester);
      await tester.tap(confirm);
      await tester.pumpAndSettle();
      expect(app.calls, isEmpty);
      expect(
        find.text('Couldn’t read your devices. Nothing was removed.'),
        findsOneWidget,
      );
      expect(focused(tester), 'Cancel');
      await finish(tester);
    });

    testWidgets('not confirmed yet: said, its record kept', (tester) async {
      app
        ..devices = _list({'waits': true})
        ..removeError = AppNotifier.removalUnconfirmed;
      await open(tester, 'MACHINE_SET_UP_AGAIN');
      await ask(tester);
      await tester.tap(confirm);
      await tester.pumpAndSettle();
      final said = find.text('Asked to remove M2. Not confirmed yet.');
      expect(app.calls, ['key m2-key']);
      expect(question, findsNothing);
      expect(find.descendant(of: page, matching: said), findsOneWidget);
      await finish(tester);
    });

    /// M2 lets this computer in while its question is open.
    Future<void> letIn(WidgetTester tester) async {
      app.stateOf(_m2)!.needsLink = false;
      app.notifyListeners();
      await tester.pumpAndSettle();
    }

    testWidgets('the page stays while its question is open, then goes', (
      tester,
    ) async {
      app.devices = _list({'waits': true});
      await open(tester, 'MACHINE_SET_UP_AGAIN');
      await ask(tester);
      await letIn(tester);
      expect(question, findsOneWidget);
      expect(page, findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(question, findsNothing);
      expect(page, findsNothing);
      expect(app.calls, isEmpty);
      await finish(tester);
    });

    testWidgets('let in meanwhile, and not confirmed: the page still says it', (
      tester,
    ) async {
      app
        ..devices = _list({'waits': true})
        ..removeError = AppNotifier.removalUnconfirmed;
      await open(tester, 'MACHINE_SET_UP_AGAIN');
      await ask(tester);
      await letIn(tester);
      await tester.tap(confirm);
      await tester.pumpAndSettle();
      expect(question, findsNothing);
      // Nothing of why it couldn't be opened: it can.
      expect(read(tester, page), [
        'M2',
        'Asked to remove M2. Not confirmed yet.',
        'Close',
      ]);
      await tester.tap(find.text('Close'));
      await tester.pumpAndSettle();
      expect(page, findsNothing);
      await finish(tester);
    });

    testWidgets('it failed, then let in: the page goes, and that with it', (
      tester,
    ) async {
      app
        ..devices = _list({'waits': true})
        ..removeError = 'NOT_ACTIVE';
      await open(tester, 'MACHINE_SET_UP_AGAIN');
      await ask(tester);
      await tester.tap(confirm);
      await tester.pumpAndSettle();
      expect(read(tester, page), contains('Couldn’t remove M2. Try again.'));
      await letIn(tester);
      expect(page, findsNothing);
      await finish(tester);
    });

    testWidgets(
      'its record can’t be deleted: said, with Remove still there, until it is',
      (tester) async {
        app
          ..devices = _list({'waits': true})
          ..recordError = 'busy';
        await open(tester, 'MACHINE_SET_UP_AGAIN');
        for (var press = 0; press < 2; press++) {
          await ask(tester);
          await tester.tap(confirm);
          await tester.pumpAndSettle();
          expect(question, findsNothing);
          // Its own removal: nobody else is blamed for it, though the computer has not said more yet.
          expect(read(tester, page), [
            'M2',
            'M2 was removed from your account. Remove it here, then sign in to Harness on it again.',
            'Couldn’t remove M2. Try again.',
            'Remove',
            'Close',
          ]);
        }
        expect(app.calls, ['key m2-key', 'record $_m2', 'record $_m2']);
        app.recordError = null;
        await ask(tester);
        await tester.tap(confirm);
        await tester.pumpAndSettle();
        expect(app.calls.last, 'record $_m2');
        expect(app.stateOf(_m2), isNull);
        expect(question, findsNothing);
        expect(page, findsNothing);
        await finish(tester);
      },
    );
  });
}
