// One device in full (a row of the History, or its Review):
// its facts, its whole key code, how to compare it, and what can be done about it.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/widgets/account_device_detail.dart';
import 'package:harness/shared/widgets/fingerprint_text.dart';
import 'package:harness/state/account_devices.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/theme/app_theme.dart' show AppColors;

import 'support/devices_app.dart';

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
  }) async {
    if (device != null) app.devices = AccountDevices(devices: [device]);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () =>
                  unawaited(showAccountDeviceDetail(context, app, pub: pub)),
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
      'a computer set up again, ${waits ? 'waiting for its link: says so, no It’s mine' : 'in: It’s mine'}',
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
        expect(
          find.text('Build box was set up again. Link it again to open it.'),
          waits ? findsOneWidget : findsNothing,
        );
        expect(
          find.byKey(const Key('device-detail-mine')),
          waits ? findsNothing : findsOneWidget,
        );
        expect(find.byKey(const Key('device-detail-remove')), findsOneWidget);
      },
    );
  }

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
      // Whose it was, for its record in Machines.
      expect(app.computersAsked, {'abcdef0123456789': 'p1'});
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
    expect(
      find.text('Couldn’t remove iPad (UNAVAILABLE). Try again.'),
      findsOneWidget,
    );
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
