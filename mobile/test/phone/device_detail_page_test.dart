import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/core/relative_time.dart';
import 'package:harness_mobile/phone/device_detail_page.dart';
import 'package:harness_mobile/phone/fingerprint_text.dart';
import 'package:harness_mobile/phone/tty.dart';
import 'package:harness_mobile/viewer/device_log_sync.dart';

import 'devices_fixture.dart';

/// One device in full on the phone: what it is, its whole key code to compare, and what to do.
void main() {
  late List<String?> clipboard;

  setUp(() {
    clipboard = [];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, (call) async {
          if (call.method == 'Clipboard.setData') {
            clipboard.add((call.arguments as Map)['text'] as String?);
          }
          return null;
        });
  });

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, null);
  });

  final addedAt = DateTime(2026, 9, 3, 9, 7);

  DeviceLogRow computer({bool self = false}) => row(
    member(
      pubOf(1),
      label: 'mbp',
      kind: 'machine',
      machineId: 'abcdef1234567890',
      addedAt: addedAt.millisecondsSinceEpoch,
    ),
    self: self,
  );

  DeviceLogRow app({bool pending = false}) => row(
    member(pubOf(2), label: 'iPad', addedAt: addedAt.millisecondsSinceEpoch),
    pending: pending,
  );

  /// The detail pushed over a page with an "Opened" marker, so a pop is something to see.
  Future<void> pump(
    WidgetTester tester,
    DevicesApp notifier,
    DeviceLogRow row, {
    int? lastSeen,
  }) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              onPressed: () => Navigator.of(context).push(
                MaterialPageRoute<void>(
                  builder: (_) => DeviceDetailPage(
                    notifier: notifier,
                    row: row,
                    lastSeen: lastSeen,
                  ),
                ),
              ),
              child: const Text('Open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();
  }

  for (final (waits, otherKey, listed, name) in [
    (true, false, true, 'set up again: what it waits for, and no It’s mine'),
    (true, false, false, 'set up again, not in Settings: no way there'),
    (true, true, true, 'linked with another key: says so, and no It’s mine'),
    (false, false, true, 'that came in: new, with It’s mine'),
  ]) {
    testWidgets('a computer $name', (tester) async {
      final notifier = DevicesApp();
      addTearDown(notifier.dispose);
      final was = computer();
      if (listed) {
        notifier.machines = [
          Machine(
            machineId: was.member.machineId,
            authMode: MachineAuthMode.remote,
            name: 'Old Mac',
          ),
        ];
      }
      await pump(
        tester,
        notifier,
        DeviceLogRow(
          was.member,
          fingerprint: was.fingerprint,
          self: false,
          pending: true,
          waits: waits,
          otherKey: otherKey,
          heldBy: waits ? 'Phone' : null,
        ),
      );
      // Settings has its own name for it.
      final check =
          'Check your devices, then remove ${listed ? 'Old Mac in Settings ▸ Computers' : 'mbp'} and sign in on it again.';
      expect(
        find.text('mbp needs a new sign-in'),
        waits && !otherKey ? findsOneWidget : findsNothing,
      );
      expect(
        find.text(
          'Its access was removed by Phone, a device you haven’t confirmed. $check',
        ),
        waits && !otherKey ? findsOneWidget : findsNothing,
      );
      expect(
        find.text('mbp is linked here with another key.'),
        otherKey ? findsOneWidget : findsNothing,
      );
      expect(
        find.text('If this is its old key, or one you don’t know, remove it.'),
        otherKey ? findsOneWidget : findsNothing,
      );
      expect(
        find.byKey(const Key('device-detail-mine')),
        waits ? findsNothing : findsOneWidget,
      );
      expect(find.byKey(const Key('device-detail-remove')), findsOneWidget);
    });
  }

  testWidgets('a computer with no name is this computer, never this device', (
    tester,
  ) async {
    final notifier = DevicesApp();
    addTearDown(notifier.dispose);
    await pump(
      tester,
      notifier,
      DeviceLogRow(
        member(
          pubOf(1),
          label: '',
          kind: 'machine',
          machineId: 'abcdef12',
          addedAt: 1000,
        ),
        fingerprint: fpOf(pubOf(1)),
        self: false,
        pending: true,
        waits: true,
        otherKey: true,
      ),
    );
    expect(
      find.text('This computer is linked here with another key.'),
      findsOneWidget,
    );
  });

  testWidgets('a computer set up again, who took its old key out confirmed '
      'since: the one step', (tester) async {
    final notifier = DevicesApp();
    addTearDown(notifier.dispose);
    final was = computer();
    await pump(
      tester,
      notifier,
      DeviceLogRow(
        was.member,
        fingerprint: was.fingerprint,
        self: false,
        pending: true,
        waits: true,
        heldByKnown: true,
      ),
    );
    expect(
      find.text(
        'Its old key was removed, and another holds its place. Open mbp’s page and scan its code.',
      ),
      findsOneWidget,
    );
    expect(find.textContaining('haven’t confirmed'), findsNothing);
  });

  testWidgets(
    'a computer removed here and told of again: to scan its code, or remove it',
    (tester) async {
      final notifier = DevicesApp();
      addTearDown(notifier.dispose);
      final was = computer();
      await pump(
        tester,
        notifier,
        DeviceLogRow(
          was.member,
          fingerprint: was.fingerprint,
          self: false,
          pending: true,
          waits: true,
          removed: true,
        ),
      );
      expect(find.text('mbp isn’t linked to this phone.'), findsOneWidget);
      expect(find.text('Open mbp’s page and scan its code.'), findsOneWidget);
      expect(find.textContaining('needs a new sign-in'), findsNothing);
      expect(find.textContaining('haven’t confirmed'), findsNothing);
      expect(find.text('It’s mine'), findsNothing);
      expect(find.text('Remove this key'), findsOneWidget);
    },
  );

  testWidgets('a computer: its facts, its whole key code, and how to check it '
      'there', (tester) async {
    final notifier = DevicesApp();
    addTearDown(notifier.dispose);
    final r = computer();
    final seen = DateTime.now().subtract(const Duration(days: 2));
    await pump(tester, notifier, r, lastSeen: seen.millisecondsSinceEpoch);

    expect(find.text('mbp'), findsOneWidget);
    expect(find.text('Computer'), findsOneWidget);
    expect(find.text(fullDateTime(addedAt)), findsOneWidget);
    expect(find.text('3 Sep 2026, 09:07'), findsOneWidget);
    expect(find.text('Last active'), findsOneWidget);
    expect(find.text('2 days ago'), findsOneWidget);
    expect(find.text('Machine'), findsOneWidget);
    expect(find.text('abcdef12'), findsOneWidget);
    expect(find.text(r.fingerprint), findsOneWidget);
    expect(
      find.text(
        'This device’s own key code. Open Your devices on that computer — the code under '
        '“This device” must match — or run harness status on it.',
      ),
      findsOneWidget,
    );
    expect(find.byKey(const Key('device-detail-mine')), findsNothing);
    expect(find.byKey(const Key('device-detail-remove')), findsOneWidget);
  });

  testWidgets('a device another of the person’s devices confirmed says where, '
      'and offers no It’s mine', (tester) async {
    final notifier = DevicesApp();
    addTearDown(notifier.dispose);
    final r = app();
    final confirmed = DeviceLogRow(
      r.member,
      fingerprint: r.fingerprint,
      self: false,
      confirmed: const DeviceLogConfirmed(by: 'k', label: 'studio-mac', at: 1),
    );
    await pump(tester, notifier, confirmed);
    expect(find.byKey(const Key('device-detail-confirmed')), findsOneWidget);
    expect(find.text('on studio-mac'), findsOneWidget);
  });

  testWidgets('a device nobody confirmed elsewhere says nothing of it', (
    tester,
  ) async {
    final notifier = DevicesApp();
    addTearDown(notifier.dispose);
    await pump(tester, notifier, app());
    expect(find.byKey(const Key('device-detail-confirmed')), findsNothing);
  });

  testWidgets('an app: no machine row, no last active when never seen, and the '
      'app wording', (tester) async {
    final notifier = DevicesApp();
    addTearDown(notifier.dispose);
    await pump(tester, notifier, app());

    expect(find.text('App'), findsOneWidget);
    expect(find.text('Added'), findsOneWidget);
    expect(find.text('Last active'), findsNothing);
    expect(find.text('Machine'), findsNothing);
    expect(
      find.text(
        'This device’s own key code. Open Your devices on that device — the code under '
        '“This device” must match.',
      ),
      findsOneWidget,
    );
  });

  testWidgets('Copy puts the exact key code on the clipboard and says Copied '
      'for two seconds; a reader hears it letter by letter', (tester) async {
    final notifier = DevicesApp();
    addTearDown(notifier.dispose);
    final r = app();
    await pump(tester, notifier, r);

    final handle = tester.ensureSemantics();
    expect(find.bySemanticsLabel(fingerprintSpoken(r.fingerprint)), findsOne);
    final groups = r.fingerprint.split('·');
    expect(
      fingerprintSpoken(r.fingerprint),
      'Key code ${groups.map((g) => g.split('').join(' ')).join(', ')}',
    );
    handle.dispose();

    await tester.tap(find.byKey(const Key('device-detail-copy')));
    await tester.pump();
    expect(clipboard, [r.fingerprint]);
    expect(r.fingerprint, contains('·'));
    expect(find.text('Copied'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 1900));
    expect(find.text('Copied'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 200));
    expect(find.text('Copied'), findsNothing);
    expect(find.text('Copy'), findsOneWidget);
  });

  test('fingerprintSpoken spells each group', () {
    expect(
      fingerprintSpoken('E2FB·0DF5·5FD8·E6C7'),
      'Key code E 2 F B, 0 D F 5, 5 F D 8, E 6 C 7',
    );
  });

  testWidgets('It’s mine settles the device and closes', (tester) async {
    final notifier = DevicesApp();
    addTearDown(notifier.dispose);
    final r = app(pending: true);
    await pump(tester, notifier, r);

    await tester.tap(find.byKey(const Key('device-detail-mine')));
    await tester.pumpAndSettle();

    // Nothing on this page said the key was suspended: "mine" vouches for nothing it did not show.
    expect(notifier.dismissed, [(pub: r.member.pub, liftSuspension: false)]);
    expect(find.byType(DeviceDetailPage), findsNothing);
    expect(notifier.removed, isEmpty);
  });

  testWidgets('It’s mine lifts a fork suspension only when the page shows it', (
    tester,
  ) async {
    final notifier = DevicesApp();
    addTearDown(notifier.dispose);
    final r = DeviceLogRow(
      app().member,
      fingerprint: app().fingerprint,
      self: false,
      pending: true,
      suspended: true,
    );
    await pump(tester, notifier, r);
    expect(find.textContaining('Not trusted here'), findsOneWidget);

    await tester.tap(find.byKey(const Key('device-detail-mine')));
    await tester.pumpAndSettle();

    expect(notifier.dismissed, [(pub: r.member.pub, liftSuspension: true)]);
  });

  testWidgets('Remove asks first; backing out removes nothing', (tester) async {
    final notifier = DevicesApp();
    addTearDown(notifier.dispose);
    await pump(tester, notifier, app());

    await tester.tap(find.byKey(const Key('device-detail-remove')));
    await tester.pumpAndSettle();
    expect(find.text('Remove iPad?'), findsOneWidget);
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();

    expect(notifier.removed, isEmpty);
    expect(find.byType(DeviceDetailPage), findsOneWidget);
  });

  for (final otherKey in [false, true]) {
    testWidgets(
      'a computer${otherKey ? ' linked with another key' : ''}: Remove asks for the key, takes it alone, and says so when it can’t',
      (tester) async {
        final notifier = DevicesApp();
        addTearDown(notifier.dispose);
        final was = computer();
        final r = DeviceLogRow(
          was.member,
          fingerprint: was.fingerprint,
          self: false,
          waits: otherKey,
          otherKey: otherKey,
        );
        notifier.rows = [r];
        await pump(tester, notifier, r);
        Future<void> remove() async {
          await tester.tap(find.byKey(const Key('device-detail-remove')));
          await tester.pumpAndSettle();
          expect(find.text('Remove this key?'), findsOneWidget);
          expect(
            find.text(
              'Only this key goes. If mbp still uses it, mbp is signed out.',
            ),
            findsOneWidget,
          );
          await tester.tap(find.widgetWithText(FilledButton, 'Remove'));
          await tester.pumpAndSettle();
        }

        notifier.removeError = 'UNAVAILABLE';
        await remove();
        expect(
          find.text('Couldn’t remove this key. Try again.'),
          findsOneWidget,
        );
        notifier.removeError = 'UNCONFIRMED';
        await remove();
        expect(
          find.text('Asked to remove this key. Not confirmed yet.'),
          findsOneWidget,
        );
        notifier.removeError = null;
        await remove();
        expect(notifier.removed, [r.member.pub, r.member.pub, r.member.pub]);
        // Linked with another key, the computer itself isn't going.
        expect(notifier.removedOf.toSet(), {
          otherKey ? '' : r.member.machineId,
        });
        expect(notifier.deleted, isEmpty);
        expect(find.byType(DeviceDetailPage), findsNothing);
      },
    );
  }

  testWidgets('new only now: “It’s mine” does not come up where Remove was', (
    tester,
  ) async {
    final notifier = DevicesApp();
    final m = member(pubOf(5), kind: 'viewer', label: 'iPad', addedAt: 1000);
    await pump(tester, notifier..rows = [row(m)], row(m));
    final remove = find.byKey(const Key('device-detail-remove'));
    final before = tester.getRect(remove);
    notifier
      ..rows = [row(m, pending: true)]
      ..devicesRevision += 1
      ..poke();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('device-detail-mine')), findsNothing);
    expect(tester.getRect(remove), before);
  });

  testWidgets(
    'its wait for a link over: “It’s mine” does not come up where Remove was',
    (tester) async {
      final notifier = DevicesApp();
      final m = member(
        pubOf(5),
        kind: 'machine',
        machineId: 'mid',
        label: 'mbp',
        addedAt: 1000,
      );
      final waiting = row(m, pending: true, waits: true);
      await pump(tester, notifier..rows = [waiting], waiting);
      notifier
        ..rows = [row(m, pending: true)]
        ..devicesRevision += 1
        ..poke();
      await tester.pumpAndSettle();
      expect(find.text('mbp needs a new sign-in'), findsNothing);
      expect(find.byKey(const Key('device-detail-mine')), findsNothing);
    },
  );

  testWidgets('two reads of the list, the older back last: the newer stands', (
    tester,
  ) async {
    final notifier = DevicesApp();
    final m = member(
      pubOf(5),
      kind: 'machine',
      machineId: 'mid',
      label: 'mbp',
      addedAt: 1000,
    );
    final fresh = row(m, pending: true);
    await pump(tester, notifier..rows = [fresh], fresh);
    final older = Completer<void>();
    notifier
      ..listingGate = older
      ..rows = [row(m, pending: true, waits: true)]
      ..devicesRevision += 1
      ..poke();
    await tester.pumpAndSettle();
    notifier
      ..listingGate = null
      ..rows = [fresh]
      ..devicesRevision += 1
      ..poke();
    await tester.pumpAndSettle();
    older.complete();
    await tester.pumpAndSettle();
    expect(find.text('mbp needs a new sign-in'), findsNothing);
    expect(find.byKey(const Key('device-detail-mine')), findsOneWidget);
  });

  testWidgets(
    'the list goes on under an open page: it says what the list says, or what it said',
    (tester) async {
      final notifier = DevicesApp();
      final m = member(
        pubOf(5),
        kind: 'machine',
        machineId: 'mid',
        label: 'mbp',
        addedAt: 1000,
      );
      await pump(
        tester,
        notifier..rows = [row(m, pending: true)],
        row(m, pending: true),
      );
      final mine = find.byKey(const Key('device-detail-mine'));
      expect(mine, findsOneWidget);
      Future<void> goesOn() async {
        notifier
          ..devicesRevision += 1
          ..poke();
        await tester.pumpAndSettle();
      }

      notifier
        ..rows = [row(m, pending: true, waits: true)]
        ..listingFailures = 1;
      await goesOn();
      expect(mine, findsOneWidget);
      await goesOn();
      expect(mine, findsNothing);
      expect(find.text('mbp needs a new sign-in'), findsOneWidget);
      notifier.rows = [];
      await goesOn();
      expect(find.byType(DeviceDetailPage), findsOneWidget);
    },
  );

  testWidgets('confirming Remove removes that device and closes', (
    tester,
  ) async {
    final notifier = DevicesApp();
    addTearDown(notifier.dispose);
    final r = app();
    await pump(tester, notifier, r);

    await tester.tap(find.byKey(const Key('device-detail-remove')));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Remove'));
    await tester.pumpAndSettle();

    expect(notifier.removed, [r.member.pub]);
    expect(find.byType(DeviceDetailPage), findsNothing);
  });

  testWidgets('while a removal is in flight the row says Removing… and takes '
      'no second tap', (tester) async {
    final notifier = DevicesApp()..removeGate = Completer<void>();
    addTearDown(notifier.dispose);
    final r = app(pending: true);
    await pump(tester, notifier, r);

    await tester.tap(find.byKey(const Key('device-detail-remove')));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Remove'));
    await tester.pumpAndSettle();
    expect(find.text('Removing…'), findsOneWidget);
    await tester.tap(find.byKey(const Key('device-detail-remove')));
    await tester.tap(find.byKey(const Key('device-detail-mine')));
    await tester.pumpAndSettle();
    expect(find.text('Remove iPad?'), findsNothing);
    expect(notifier.removed, [r.member.pub]);

    notifier.removeGate!.complete();
    await tester.pumpAndSettle();
    expect(find.byType(DeviceDetailPage), findsNothing);
  });

  for (final proven in [true, false]) {
    testWidgets(
      'a removal not confirmed yet, and the device off the list: ${proven ? 'closes' : 'stays while that is not proven'}',
      (tester) async {
        final notifier = DevicesApp();
        addTearDown(notifier.dispose);
        final r = app();
        notifier
          ..rows = [r]
          ..removeError = 'UNCONFIRMED';
        await pump(tester, notifier, r);
        await tester.tap(find.byKey(const Key('device-detail-remove')));
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(FilledButton, 'Remove'));
        await tester.pumpAndSettle();
        const asked = 'Asked to remove iPad. Not confirmed yet.';
        expect(find.text(asked), findsOneWidget);
        notifier
          ..rows = []
          ..off = {if (proven) r.member.pub}
          ..devicesRevision += 1
          ..poke();
        await tester.pumpAndSettle();
        expect(find.text(asked), proven ? findsNothing : findsOneWidget);
      },
    );
  }

  testWidgets('a Remove that fails stays open and says so', (tester) async {
    final notifier = DevicesApp()..removeError = 'UNAVAILABLE';
    addTearDown(notifier.dispose);
    await pump(tester, notifier, app());

    await tester.tap(find.byKey(const Key('device-detail-remove')));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Remove'));
    await tester.pumpAndSettle();

    expect(find.byType(DeviceDetailPage), findsOneWidget);
    expect(find.text('Couldn’t remove iPad. Try again.'), findsOneWidget);
    expect(find.text('Remove this device'), findsOneWidget);
    // A failure is red (only advice — another account, a list that moved — is amber).
    final message = find.text('Couldn’t remove iPad. Try again.');
    expect(
      tester.widget<Text>(message).style!.color,
      Tty.of(tester.element(message)).red,
    );
  });

  testWidgets('this phone itself has no Remove and no It’s mine', (
    tester,
  ) async {
    final notifier = DevicesApp();
    addTearDown(notifier.dispose);
    await pump(tester, notifier, computer(self: true));

    expect(find.byKey(const Key('device-detail-remove')), findsNothing);
    expect(find.byKey(const Key('device-detail-mine')), findsNothing);
  });
}
