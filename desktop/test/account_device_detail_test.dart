// One device in full (a row of the History, or its Review):
// its facts, its whole key code, how to compare it, and what can be done about it.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/api/api_client.dart' show ApiException;
import 'package:harness/core/models.dart';
import 'package:harness/widgets/account_device_detail.dart';
import 'package:harness/shared/widgets/fingerprint_text.dart';
import 'package:harness/state/account_devices.dart';
import 'package:harness/state/app_state.dart' show MachineState;
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/theme/app_theme.dart' show AppColors;

import 'support/devices_app.dart';
import 'support/machine_api.dart';

const fp = fakeFingerprint;

void main() {
  late FakeDevicesApp app;

  setUp(() => app = FakeDevicesApp());
  tearDown(() => app.dispose());

  /// Opens the detail of [pub] from a button, [device] on the account's list.
  Future<void> open(
    WidgetTester tester, {
    required String pub,
    AccountDevice? device,
    String machineId = '',
  }) async {
    if (device != null) app.devices = AccountDevices(devices: [device]);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => unawaited(
                showAccountDeviceDetail(
                  context,
                  app,
                  pub: pub,
                  machineId: machineId,
                ),
              ),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pump();
    await tester.pump();
  }

  testWidgets('a device that is new offers It’s mine', (tester) async {
    await open(tester, pub: 'p1', device: fakeDevice('p1', pending: true));
    await tester.tap(find.byKey(const Key('device-detail-mine')));
    await tester.pump();
    expect(app.dismissCalls, [('p1', false)]);
    expect(find.text(fp), findsNothing);
  });

  for (final waits in [true, false]) {
    testWidgets(
      'a computer set up again, ${waits ? 'held back: says so, no It’s mine' : 'in: It’s mine'}',
      (tester) async {
        await open(
          tester,
          pub: 'p1',
          device: AccountDevice.fromDaemon({
            'pub': 'p1',
            'label': 'Build box',
            'kind': 'machine',
            'machineId': 'abcdef0123456789',
            'addedAt': 1,
            'fingerprint': fp,
            'self': false,
            'pending': true,
            'waits': waits,
          }),
        );
        for (final line in [
          'Build box needs a new sign-in',
          'Its access was removed by a device you haven’t confirmed. Check your devices, then remove Build box and sign in on it again.',
        ]) {
          expect(find.text(line), waits ? findsOneWidget : findsNothing);
        }
        expect(
          find.byKey(const Key('device-detail-mine')),
          waits ? findsNothing : findsOneWidget,
        );
        expect(find.byKey(const Key('device-detail-remove')), findsOneWidget);
      },
    );
  }

  testWidgets(
    'a computer with a name of its own goes by that; let in while its page is open, the page follows',
    (tester) async {
      const id = 'abcdef0123456789';
      AccountDevice listed({required bool waits}) => AccountDevice.fromDaemon({
        'pub': 'p1',
        'label': 'build-box.local',
        'kind': 'machine',
        'machineId': id,
        'addedAt': 1,
        'fingerprint': fp,
        'self': false,
        'pending': true,
        'waits': waits,
      })!;
      app.machineStates[id] = MachineState(
        const Machine(
          machineId: id,
          name: 'Build box',
          authMode: MachineAuthMode.remote,
        ),
      );
      app.localFailureForTest(id, 4404, 'MACHINE_SET_UP_AGAIN');
      await open(tester, pub: 'p1', device: listed(waits: true));
      expect(find.text('Build box'), findsOneWidget);
      expect(find.text('Build box needs a new sign-in'), findsOneWidget);
      // By the name Machines has for it, never by what the key calls itself.
      expect(
        find.textContaining('then remove Build box in Machines and sign in'),
        findsOneWidget,
      );
      expect(find.textContaining('build-box.local'), findsNothing);

      app.devices = AccountDevices(devices: [listed(waits: false)]);
      app.connectionStatusForTest(id, ConnectionStatus.connected);
      await tester.pump();
      await tester.pump();
      expect(find.text('Build box needs a new sign-in'), findsNothing);
      expect(find.byKey(const Key('device-detail-mine')), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
      app.dispose();
      app = FakeDevicesApp();
    },
  );

  /// What the dialog on top offers, left to right.
  List<String> buttons(WidgetTester tester) => [
    for (final button in tester.widgetList<ButtonStyleButton>(
      find.descendant(
        of: find.byType(AlertDialog),
        matching: find.byWidgetPredicate((w) => w is ButtonStyleButton),
      ),
    ))
      if (button.child case final Text text when text.data != 'Copy')
        text.data!,
  ];

  testWidgets(
    'a computer that can’t be opened: the words and buttons of its page; once its key is gone, after a failed delete too',
    (tester) async {
      const id = 'abcdef0123456789';
      final edits = MachineApi()
        ..deleteFailure = ApiException('Harness answered 500', status: 500);
      app.api = edits;
      app.machineStates[id] = MachineState(
        const Machine(
          machineId: id,
          name: 'M2',
          authMode: MachineAuthMode.remote,
        ),
      );
      app.localFailureForTest(id, 4404, 'MACHINE_SET_UP_AGAIN');
      await open(
        tester,
        pub: 'p1',
        device: AccountDevice.fromDaemon({
          'pub': 'p1',
          'label': 'm2.local',
          'kind': 'machine',
          'machineId': id,
          'addedAt': 1,
          'fingerprint': fp,
          'self': false,
          'waits': true,
        }),
      );
      expect(find.text('M2 needs a new sign-in'), findsOneWidget);
      expect(buttons(tester), ['Close', 'Your devices', 'Remove']);
      await tester.tap(find.byKey(const Key('device-detail-remove')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('account-device-confirm')));
      await tester.pumpAndSettle();
      expect(app.removed, ['p1']);
      expect(edits.deletes, isEmpty);
      expect(find.byType(AlertDialog), findsNothing);
      // Its key is off the list, its record is not.
      app.localFailureForTest(id, 4404, 'MACHINE_REMOVED');
      await open(tester, pub: 'p1', machineId: id);
      for (var press = 0; press < 2; press++) {
        await tester.tap(find.byKey(const Key('device-detail-remove')));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const Key('machine-remove-confirm')));
        await tester.pumpAndSettle();
        expect(edits.deletes, hasLength(press + 1));
        expect(find.byKey(const Key('machine-remove')), findsNothing);
        expect(find.text('M2'), findsOneWidget);
        expect(
          find.text(
            'M2 was removed from your account. Sign in to Harness on it again, or remove it here.',
          ),
          findsOneWidget,
        );
        expect(find.text('Couldn’t remove M2. Try again.'), findsOneWidget);
        expect(find.textContaining('no longer on your account'), findsNothing);
        expect(find.textContaining('haven’t confirmed'), findsNothing);
        expect(buttons(tester), ['Close', 'Remove']);
      }
      edits.deleteFailure = null;
      await tester.tap(find.byKey(const Key('device-detail-remove')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('machine-remove-confirm')));
      await tester.pumpAndSettle();
      expect(app.stateOf(id), isNull);
      expect(find.byType(AlertDialog), findsNothing);
      await tester.pumpWidget(const SizedBox());
      app.dispose();
      app = FakeDevicesApp();
    },
  );

  testWidgets(
    'Your devices goes to Machines; a computer that refuses is tried again',
    (tester) async {
      const id = 'abcdef0123456789';
      app.machineStates[id] = MachineState(
        const Machine(
          machineId: id,
          name: 'M2',
          authMode: MachineAuthMode.remote,
        ),
      );
      app.localFailureForTest(id, 4404, 'E2E_DENIED');
      final device = fakeDevice('p1', label: 'M2', kind: 'machine');
      await open(tester, pub: 'p1', device: device);
      expect(
        find.text(
          'M2 doesn’t let this computer in. Look on M2: it says what to do.',
        ),
        findsOneWidget,
      );
      expect(buttons(tester), ['Close', 'Try again', 'Remove']);
      app.localFailureForTest(id, 4404, 'MACHINE_SET_UP_AGAIN');
      await tester.pump();
      expect(buttons(tester), ['Close', 'Your devices', 'Remove']);
      await tester.tap(find.text('Your devices'));
      await tester.pumpAndSettle();
      expect(find.byType(AlertDialog), findsNothing);
      await tester.pumpWidget(const SizedBox());
      app.dispose();
      app = FakeDevicesApp();
    },
  );

  testWidgets('a list that cannot be read does not stay at Loading', (
    tester,
  ) async {
    app.loadError = StateError('daemon down');
    await open(tester, pub: 'p1');
    expect(find.text('Loading…'), findsNothing);
  });

  testWidgets('one that leaves while its page is open says so', (tester) async {
    await open(tester, pub: 'p1', device: fakeDevice('p1', pending: true));
    app.devices = AccountDevices(devices: [fakeDevice('other')]);
    app.devicesRevision++;
    app.notifyListeners();
    await tester.pump();
    await tester.pump();
    expect(find.byKey(const Key('device-detail-gone')), findsOneWidget);
    expect(find.byKey(const Key('device-detail-mine')), findsNothing);
  });

  testWidgets('a device that is not new offers no It’s mine', (tester) async {
    await open(tester, pub: 'p1', device: fakeDevice('p1'));
    expect(find.byKey(const Key('device-detail-mine')), findsNothing);
    expect(find.byKey(const Key('device-detail-confirmed')), findsNothing);
  });

  testWidgets('a device another of the person’s devices confirmed says where', (
    tester,
  ) async {
    AccountDevice confirmedOn(String on) => AccountDevice(
      pub: 'p1',
      label: 'iPad',
      kind: 'viewer',
      machineId: '',
      addedAt: DateTime(2026, 9, 1),
      fingerprint: fp,
      self: false,
      confirmedOn: on,
    );
    await open(tester, pub: 'p1', device: confirmedOn('studio-mac'));
    expect(find.text('Confirmed'), findsOneWidget);
    expect(find.text('on studio-mac'), findsOneWidget);
    expect(find.byKey(const Key('device-detail-mine')), findsNothing);
    await tester.tap(find.byKey(const Key('device-detail-close')));
    await tester.pumpAndSettle();
    await open(tester, pub: 'p1', device: confirmedOn(''));
    expect(find.text('on another device'), findsOneWidget);
  });

  testWidgets(
    'an app: kind, added, last active, the code and how to check it on the app',
    (tester) async {
      final seen = DateTime.now().subtract(const Duration(days: 2, hours: 1));
      await open(
        tester,
        pub: 'p1',
        device: fakeDevice(
          'p1',
          seen: seen,
          added: DateTime(2026, 9, 1, 9, 30),
        ),
      );
      expect(find.text('iPad'), findsOneWidget);
      expect(find.text('Kind'), findsOneWidget);
      expect(find.text('App'), findsOneWidget);
      expect(find.text('1 Sep 2026, 09:30'), findsOneWidget);
      expect(find.text('2 days ago'), findsOneWidget);
      expect(find.text('Machine'), findsNothing);
      expect(find.text(fp), findsOneWidget);
      expect(find.byKey(const Key('device-detail-copy')), findsOneWidget);
      expect(
        find.text(fingerprintHowToCompare(computer: false)),
        findsOneWidget,
      );
      expect(find.byKey(const Key('device-detail-remove')), findsOneWidget);
      expect(find.byKey(const Key('device-detail-mine')), findsNothing);
    },
  );

  testWidgets(
    'a computer: its machine, no last active when unknown, the CLI route',
    (tester) async {
      await open(
        tester,
        pub: 'box',
        device: fakeDevice('box', label: 'box9', kind: 'machine'),
      );
      expect(find.text('Computer'), findsOneWidget);
      expect(find.text('abcdef01'), findsOneWidget);
      expect(find.text('Last active'), findsNothing);
      expect(
        find.text(fingerprintHowToCompare(computer: true)),
        findsOneWidget,
      );
    },
  );

  testWidgets('this device: no Remove, only Close', (tester) async {
    await open(tester, pub: 'me', device: fakeDevice('me', self: true));
    expect(find.byKey(const Key('device-detail-remove')), findsNothing);
    await tester.tap(find.byKey(const Key('device-detail-close')));
    await tester.pump();
    expect(find.text(fp), findsNothing);
  });

  testWidgets(
    'It’s mine on a suspended device, whose Suspended text is shown, lifts the suspension',
    (tester) async {
      await open(
        tester,
        pub: 'sus',
        device: fakeDevice('sus', suspended: true, pending: true),
      );
      expect(find.byKey(const Key('device-detail-suspended')), findsOneWidget);
      await tester.tap(find.byKey(const Key('device-detail-mine')));
      await tester.pump();
      expect(app.dismissCalls, [('sus', true)]);
    },
  );

  testWidgets('Remove asks first; a no leaves the device alone', (
    tester,
  ) async {
    await open(tester, pub: 'p1', device: fakeDevice('p1'));
    await tester.tap(find.byKey(const Key('device-detail-remove')));
    await tester.pump();
    expect(find.text('Remove iPad?'), findsOneWidget);
    expect(find.text(removeDeviceDetail), findsOneWidget);
    await tester.tap(find.text('Cancel'));
    await tester.pump();
    expect(app.removed, isEmpty);
    expect(find.text(fp), findsOneWidget);
  });

  for (final record in [true, false]) {
    testWidgets(
      'Remove on a computer ${record ? 'with' : 'without'} a machine record: its key goes alone, never by Return',
      (tester) async {
        final edits = MachineApi();
        app.api = edits;
        final device = fakeDevice('p1', label: 'M2', kind: 'machine');
        if (record) {
          app.machineStates[device.machineId] = MachineState(
            Machine(
              machineId: device.machineId,
              name: 'M2',
              authMode: MachineAuthMode.remote,
            ),
          );
        }
        await open(tester, pub: 'p1', device: device);
        await tester.tap(find.byKey(const Key('device-detail-remove')));
        await tester.pumpAndSettle();
        expect(find.text('Remove this key?'), findsOneWidget);
        expect(
          find.text(
            'Only this key goes. If M2 still uses it, M2 is signed out.'
            '${record ? ' To remove the whole computer, use Machines.' : ''}',
          ),
          findsOneWidget,
        );
        expect(find.byKey(const Key('machine-remove-confirm')), findsNothing);
        final confirm = find.byKey(const Key('account-device-confirm'));
        Focus.of(
          tester.element(
            find.descendant(of: confirm, matching: find.text('Remove')),
          ),
        ).requestFocus();
        await tester.pump();
        await tester.sendKeyEvent(LogicalKeyboardKey.enter);
        await tester.sendKeyEvent(LogicalKeyboardKey.numpadEnter);
        await tester.pumpAndSettle();
        expect(app.removed, isEmpty);
        expect(confirm, findsOneWidget);
        await tester.tap(confirm);
        await tester.pumpAndSettle();
        expect(app.removed, ['p1']);
        expect(edits.deletes, isEmpty);
        expect(app.stateOf(device.machineId), record ? isNotNull : isNull);
        expect(find.byKey(const Key('device-detail-remove')), findsNothing);
      },
    );
  }

  /// A computer called Book on the account's list by the key [pub], with its machine record.
  AccountDevice book(String pub, {bool otherKey = false, bool waits = false}) {
    final device = AccountDevice.fromDaemon({
      'pub': pub,
      'label': 'Book',
      'kind': 'machine',
      'machineId': 'abcdef0123456789',
      'addedAt': 1,
      'fingerprint': fp,
      'self': false,
      'otherKey': otherKey,
      'waits': waits,
    })!;
    app.machineStates[device.machineId] = MachineState(
      Machine(
        machineId: device.machineId,
        name: 'Book',
        authMode: MachineAuthMode.remote,
      ),
    );
    return device;
  }

  for (final (what, held) in [
    ('answers with another key', true),
    ('is off, and why it can’t be opened is not known', false),
  ]) {
    testWidgets(
      'a computer set up again, its earlier key still on the list, $what: that key goes alone and the computer stays',
      (tester) async {
        final edits = MachineApi();
        app.api = edits;
        final device = book('old');
        final machine = app.stateOf(device.machineId)!;
        if (held) {
          machine
            ..needsLink = true
            ..linkAsk = LinkAsk.otherCode;
        } else {
          machine.nodeOnline = false;
        }
        await open(tester, pub: 'old', device: device);
        await tester.tap(find.byKey(const Key('device-detail-remove')));
        await tester.pumpAndSettle();
        expect(find.text('Remove this key?'), findsOneWidget);
        expect(find.textContaining('It leaves your tabs'), findsNothing);
        await tester.tap(find.byKey(const Key('account-device-confirm')));
        await tester.pumpAndSettle();
        expect(app.removed, ['old']);
        expect(edits.deletes, isEmpty);
        expect(app.stateOf(device.machineId), same(machine));
        expect(machine.removedHere, isFalse);
      },
    );
  }

  for (final (what, otherKey, way) in [
    (
      'taken out by a device not confirmed',
      false,
      'remove Book in Machines and sign in on it again.',
    ),
    ('another key in its place', true, 'remove that key.'),
  ]) {
    testWidgets(
      'a computer held back, $what: its key’s page names the way that lets it in, and takes that key alone',
      (tester) async {
        final edits = MachineApi();
        app.api = edits;
        await open(
          tester,
          pub: 'p1',
          device: book('p1', waits: true, otherKey: otherKey),
        );
        expect(
          find.textContaining('Check your devices, then $way'),
          findsOneWidget,
        );
        await tester.tap(find.byKey(const Key('device-detail-remove')));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const Key('account-device-confirm')));
        await tester.pumpAndSettle();
        expect(app.removed, ['p1']);
        expect(edits.deletes, isEmpty);
      },
    );
  }

  testWidgets(
    'an older key of a computer goes alone, and the question says so',
    (tester) async {
      final edits = MachineApi();
      app.api = edits;
      await open(tester, pub: 'old', device: book('old', otherKey: true));
      await tester.tap(find.byKey(const Key('device-detail-remove')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('machine-remove-confirm')), findsNothing);
      expect(find.text('Remove this key?'), findsOneWidget);
      expect(
        find.text(
          'Only this key goes. If Book still uses it, Book is signed out. '
          'To remove the whole computer, use Machines.',
        ),
        findsOneWidget,
      );
      expect(find.textContaining('It leaves your tabs'), findsNothing);
      await tester.tap(find.byKey(const Key('account-device-confirm')));
      await tester.pumpAndSettle();
      expect(app.removed, ['old']);
      expect(edits.deletes, isEmpty);
      expect(app.stateOf('abcdef0123456789'), isNotNull);
      expect(find.byKey(const Key('device-detail-remove')), findsNothing);
    },
  );

  testWidgets(
    'an older key whose removal nobody answered: its computer is not taken for removed',
    (tester) async {
      app
        ..api = MachineApi()
        ..removeError = 'UNCONFIRMED';
      await open(tester, pub: 'old', device: book('old', otherKey: true));
      await tester.tap(find.byKey(const Key('device-detail-remove')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('account-device-confirm')));
      await tester.pumpAndSettle();
      expect(app.removed, ['old']);
      expect(
        find.text('Asked to remove Book. Not confirmed yet.'),
        findsOneWidget,
      );
      expect(app.computersAsked, isEmpty);
    },
  );

  testWidgets(
    'a key that is gone, its computer waiting with another: no Remove on its page',
    (tester) async {
      app.api = MachineApi();
      book('old');
      app.devices = AccountDevices(devices: [book('new', waits: true)]);
      await open(tester, pub: 'old', machineId: 'abcdef0123456789');
      expect(find.text('Book needs a new sign-in'), findsOneWidget);
      expect(find.byKey(const Key('device-detail-remove')), findsNothing);
    },
  );

  for (final (what, now) in [
    ('another key for it', 'new'),
    ('that key, on a list not read before', 'old'),
  ]) {
    testWidgets(
      'the record a gone key left, and by now the list has $what: Remove takes nothing and says so',
      (tester) async {
        final edits = MachineApi();
        app.api = edits;
        book('old');
        app.stateOf('abcdef0123456789')!
          ..needsLink = true
          ..linkAsk = LinkAsk.removed;
        app.devices = const AccountDevices(devices: []);
        await open(tester, pub: 'old', machineId: 'abcdef0123456789');
        await tester.tap(find.byKey(const Key('device-detail-remove')));
        await tester.pumpAndSettle();
        expect(find.text(removeComputerQuestion('Book').text), findsOneWidget);
        app.devices = AccountDevices(devices: [book(now)]);
        await tester.tap(find.byKey(const Key('machine-remove-confirm')));
        await tester.pumpAndSettle();
        expect(app.removed, isEmpty);
        expect(edits.deletes, isEmpty);
        expect(
          find.text('Book is on your account. Nothing was removed.'),
          findsOneWidget,
        );
      },
    );
  }

  testWidgets(
    'the key that holds this computer’s place goes alone: its record stays',
    (tester) async {
      final edits = MachineApi();
      app.api = edits;
      final device = fakeDevice('p1', label: 'M2', kind: 'machine');
      // By its own daemon's word, before the account's list of machines says so.
      app
        ..machineStates[device.machineId] = MachineState(
          Machine(
            machineId: device.machineId,
            name: 'M2',
            authMode: MachineAuthMode.remote,
          ),
        )
        ..ownDaemonMachineIdForTest(device.machineId);
      await open(tester, pub: 'p1', device: device);
      await tester.tap(find.byKey(const Key('device-detail-remove')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('machine-remove-confirm')), findsNothing);
      await tester.tap(find.byKey(const Key('account-device-confirm')));
      await tester.pumpAndSettle();
      expect(app.removed, ['p1']);
      expect(edits.deletes, isEmpty);
    },
  );

  testWidgets('Remove on a device: the keyboard starts on Cancel', (
    tester,
  ) async {
    await open(tester, pub: 'p1', device: fakeDevice('p1'));
    await tester.tap(find.byKey(const Key('device-detail-remove')));
    await tester.pumpAndSettle();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('account-device-confirm')), findsNothing);
    expect(find.byKey(const Key('device-detail-remove')), findsOneWidget);
    expect(app.removed, isEmpty);
  });

  testWidgets('Remove, confirmed, takes the device out and closes', (
    tester,
  ) async {
    await open(tester, pub: 'p1', device: fakeDevice('p1'));
    await tester.tap(find.byKey(const Key('device-detail-remove')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('account-device-confirm')));
    await tester.pump();
    await tester.pump();
    expect(app.removed, ['p1']);
    expect(find.text(fp), findsNothing);
    expect(find.text('Remove iPad?'), findsNothing);
  });

  testWidgets(
    'a removal nobody answered is not confirmed yet, until the list settles it',
    (tester) async {
      app.removeError = 'UNCONFIRMED';
      await open(
        tester,
        pub: 'p1',
        device: fakeDevice('p1', kind: 'machine'),
      );
      await tester.tap(find.byKey(const Key('device-detail-remove')));
      await tester.pump();
      await tester.tap(find.byKey(const Key('account-device-confirm')));
      await tester.pump();
      await tester.pump();
      final said = find.text('Asked to remove iPad. Not confirmed yet.');
      expect(said, findsOneWidget);
      // The key alone was asked for: its computer is not taken for removed.
      expect(app.computersAsked, isEmpty);
      // Not a failure: amber.
      expect(tester.widget<Text>(said).style?.color, grid.AppPalette.warn);
      expect(find.textContaining('Try again'), findsNothing);
      final again = tester.widget<FilledButton>(
        find.byKey(const Key('device-detail-remove')),
      );
      expect(again.onPressed, isNotNull);
      // Off a list that is no proof: still not told as gone.
      final listed = app.devices;
      app.devices = const AccountDevices(devices: [], frozenReason: 'fork');
      app.devicesRevision++;
      app.notifyListeners();
      await tester.pump();
      await tester.pump();
      expect(said, findsOneWidget);
      expect(tester.widget<Text>(said).style?.color, grid.AppPalette.warn);
      expect(find.textContaining('no longer on your account'), findsNothing);
      app.devices = listed;
      app.removalsAsked.clear();
      app.devicesRevision++;
      app.notifyListeners();
      await tester.pump();
      await tester.pump();
      expect(said, findsNothing);
    },
  );

  testWidgets('a removal that fails says why and stays open to try again', (
    tester,
  ) async {
    app.removeError = 'UNAVAILABLE';
    await open(tester, pub: 'p1', device: fakeDevice('p1'));
    await tester.tap(find.byKey(const Key('device-detail-remove')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('account-device-confirm')));
    await tester.pump();
    await tester.pump();
    expect(app.removed, ['p1']);
    expect(find.text('Couldn’t remove iPad. Try again.'), findsOneWidget);
    expect(find.text(fp), findsOneWidget);
    expect(find.text('Remove'), findsOneWidget);
    // A failure, not a state to review again: red.
    expect(
      tester
          .widget<Text>(find.byKey(const Key('device-detail-error')))
          .style
          ?.color,
      AppColors.danger,
    );
  });

  testWidgets('a device no longer on the account says so, with only Close', (
    tester,
  ) async {
    app.devices = AccountDevices(devices: [fakeDevice('other')]);
    await open(tester, pub: 'gone');
    await tester.pump();
    expect(
      find.text('This device is no longer on your account.'),
      findsOneWidget,
    );
    expect(find.byKey(const Key('device-detail-remove')), findsNothing);
    expect(find.byKey(const Key('device-detail-mine')), findsNothing);
    expect(find.byKey(const Key('device-detail-close')), findsOneWidget);
    expect(find.byType(FingerprintText), findsNothing);
  });
}
