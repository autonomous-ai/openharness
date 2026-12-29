import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show RenderParagraph;
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/auth/cli_link.dart';

import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/devices_page.dart';
import 'package:harness_mobile/phone/tty_controls.dart';
import 'package:harness_mobile/phone/welcome/connect_code.dart';
import 'package:harness_mobile/phone/welcome/scan_to_connect.dart';
import 'package:harness_mobile/phone/welcome/unlock_computer.dart';
import 'package:harness_mobile/shared/theme/appearance_prefs_store.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/viewer/device_log_sync.dart';
import 'package:harness_mobile/viewer/direct_link.dart' show tooManyDevices;

import 'phone/devices_fixture.dart' show fpOf, member, pubOf;
import 'viewer_app_fixture.dart' show FakeLinks;

/// An app that records what the page asks of it.
class _App extends AppNotifier {
  _App(FakeLinks links)
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
        peerLinks: links,
      );

  final deleted = <String>[];
  final retried = <String>[];

  /// What a removal answers, once [removeGate] lets it.
  String? removeError;
  Completer<void>? removeGate;
  Completer<void>? retryGate;

  @override
  Future<String?> deleteMachine(String machineId, {String? key}) async {
    deleted.add(machineId);
    await removeGate?.future;
    return removeError;
  }

  @override
  Future<void> retryLink(String machineId) async {
    retried.add(machineId);
    await retryGate?.future;
  }
}

/// A computer that can't be opened: its page says why, and what to do.
void main() {
  const studio = Machine(
    machineId: 'studio',
    authMode: MachineAuthMode.remote,
    name: 'studio',
  );
  const linked = CliLinkConnectResult(linkedMachineId: 'studio');
  const scanButton = ValueKey('unlock-scan');
  const list = ValueKey('device-list-review');
  const remove = ValueKey('unlock-remove');
  const retry = ValueKey('unlock-retry');
  final code = ConnectCode.link(
    'a@b.co',
    machineId: 'studio',
    pairCode: 'K7QM4XPT',
  );

  DeviceLogRow waiting({
    String? heldBy,
    bool otherKey = false,
    bool heldByKnown = false,
  }) => DeviceLogRow(
    member(
      pubOf(9),
      label: 'studio',
      kind: 'machine',
      machineId: 'studio',
      addedAt: 1000,
    ),
    fingerprint: fpOf(pubOf(9)),
    self: false,
    pending: true,
    waits: true,
    otherKey: otherKey,
    heldBy: heldBy,
    heldByKnown: heldByKnown,
  );

  Future<(_App, List<bool>)> pump(
    WidgetTester tester, {
    FakeLinks? links,
    LinkAsk? ask,
    DeviceLogRow? row,
    Machine machine = studio,
  }) async {
    final app = _App(links ?? (FakeLinks()..codeResult = linked));
    addTearDown(app.dispose);
    app.machines = [machine];
    final state = app.machineStates['studio'] = MachineState(machine)
      ..nodeOnline = true
      ..needsLink = true
      ..linkAsk = ask
      ..waitingRow = row;
    final unlocked = <bool>[];
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: UnlockComputer(
            notifier: app,
            machineState: state,
            scanCamera: const SizedBox(),
            onUnlocked: () => unlocked.add(true),
          ),
        ),
      ),
    );
    return (app, unlocked);
  }

  Future<void> scan(WidgetTester tester, String link) async {
    await tester.tap(find.byKey(scanButton));
    await tester.pumpAndSettle();
    final page = tester.widget<ScanToConnectPage>(
      find.byType(ScanToConnectPage),
    );
    expect(page.fallbackLabel, 'Not now');
    page.onCode(ConnectCode.parse(link)!);
    await tester.pumpAndSettle();
  }

  /// Everything the page says, top to bottom, the buttons included.
  List<String> words(WidgetTester tester) => [
    for (final text in tester.widgetList<Text>(find.byType(Text)))
      text.data ?? text.textSpan!.toPlainText(),
  ];

  group('what the page says, and its buttons:', () {
    const check =
        'Check your devices, then scan studio’s code, or remove studio and sign in on it again.';
    final longName = 'A phone with a name that goes on and on and on' * 2;
    for (final (what, ask, row, said) in [
      (
        'held back by a device with a name',
        LinkAsk.setUpAgain,
        waiting(heldBy: 'Phone'),
        [
          'studio needs a new sign-in',
          'Its access was removed by Phone, a device you haven’t confirmed. $check',
          'Scan its code',
          'Your devices',
          'Remove',
        ],
      ),
      (
        'held back, by whom cannot be told',
        LinkAsk.setUpAgain,
        waiting(),
        [
          'studio needs a new sign-in',
          'Its access was removed by a device you haven’t confirmed. $check',
          'Scan its code',
          'Your devices',
          'Remove',
        ],
      ),
      (
        'held back by a device confirmed since',
        LinkAsk.setUpAgain,
        waiting(heldByKnown: true),
        [
          'studio needs a new sign-in',
          'Its old key was removed, and another holds its place. Scan studio’s code to open it.',
          'Scan its code',
          'Your devices',
          'Remove',
        ],
      ),
      (
        'held back, its row not read',
        LinkAsk.setUpAgain,
        null,
        [
          'studio needs a new sign-in',
          'Its access was removed by a device you haven’t confirmed. $check',
          'Scan its code',
          'Your devices',
          'Remove',
        ],
      ),
      (
        'another key in its place',
        LinkAsk.setUpAgain,
        waiting(heldBy: 'Phone', otherKey: true),
        [
          'studio needs a new sign-in',
          'Another key holds studio’s place on your account. $check',
          'Scan its code',
          'Your devices',
          'Remove',
        ],
      ),
      (
        'held back by a name made to break the line',
        LinkAsk.setUpAgain,
        waiting(heldBy: ' Pho\nne\u202e \u2066**x**\u0007 '),
        [
          'studio needs a new sign-in',
          'Its access was removed by Pho ne **x**, a device you haven’t confirmed. $check',
          'Scan its code',
          'Your devices',
          'Remove',
        ],
      ),
      (
        'held back by a very long name',
        LinkAsk.setUpAgain,
        waiting(heldBy: longName),
        [
          'studio needs a new sign-in',
          'Its access was removed by ${longName.substring(0, 39)}…, a device you haven’t confirmed. $check',
          'Scan its code',
          'Your devices',
          'Remove',
        ],
      ),
      (
        'removed',
        LinkAsk.removed,
        null,
        [
          'studio',
          'studio was removed from your account. Remove it here, then sign in to Harness on it again.',
          'Remove',
        ],
      ),
      (
        'answers with another key',
        LinkAsk.otherCode,
        null,
        [
          'studio',
          'studio answers with another code. Look on studio: it says what to do.',
          'In Tim on studio: Machines. Without Tim, run there: harness devices list',
          'Try again',
        ],
      ),
      (
        'refuses this phone',
        LinkAsk.refused,
        null,
        [
          'studio',
          'studio doesn’t know this phone yet. Check that both are signed in to the same account.',
          'Scan its code',
          'Try again',
        ],
      ),
      (
        'no room for it',
        LinkAsk.noRoom,
        null,
        ['studio', tooManyDevices, 'Your devices'],
      ),
      (
        'held back by a name nothing of shows',
        LinkAsk.setUpAgain,
        waiting(heldBy: '\u3164\u115f \u1160\uffa0'),
        [
          'studio needs a new sign-in',
          'Its access was removed by a device you haven’t confirmed. $check',
          'Scan its code',
          'Your devices',
          'Remove',
        ],
      ),
      (
        'unlinked on this phone',
        LinkAsk.notLinked,
        null,
        [
          'studio',
          'studio isn’t linked to this phone. Scan its code to link it again.',
          'Scan its code',
        ],
      ),
      (
        'nothing known',
        null,
        null,
        [
          'studio',
          'Can’t reach studio yet. Check that it is signed in to your account.',
          'Try again',
        ],
      ),
    ]) {
      testWidgets(what, (tester) async {
        await pump(tester, ask: ask, row: row);
        expect(words(tester), said);
        expect(find.byType(TextField), findsNothing);
        // The first button is the filled one, and the only one.
        final primary = find.byType(TtyPrimaryButton);
        if (ask == LinkAsk.removed) {
          expect(primary, findsNothing);
          expect(find.byKey(remove), findsOneWidget);
        } else {
          final first = said.skip(2).firstWhere((w) => !w.startsWith('In Tim'));
          expect(tester.widget<TtyPrimaryButton>(primary).label, first);
        }
      });
    }

    for (final (name, start, inside) in [
      ('stu\ndio\u202e\u3164 ', 'stu dio', 'stu dio'),
      ('\uffa0\u3164', 'This computer', 'this computer'),
      ('s\u2800t\u180eu\u{e0000}d\u{e0041}i\u{e007f}o', 'studio', 'studio'),
      ('\u2800\u180e\u{e0001}', 'This computer', 'this computer'),
    ]) {
      testWidgets('the computer\'s own name, cleaned: $start', (tester) async {
        final (app, _) = await pump(
          tester,
          ask: LinkAsk.setUpAgain,
          machine: Machine(
            machineId: 'studio',
            authMode: MachineAuthMode.remote,
            name: name,
          ),
        );
        expect(words(tester).take(2), [
          '$start needs a new sign-in',
          'Its access was removed by a device you haven’t confirmed. '
              'Check your devices, then scan $inside’s code, or remove $inside and sign in on it again.',
        ]);
        await tester.tap(find.byKey(remove));
        await tester.pumpAndSettle();
        expect(find.text('Remove $inside?'), findsOneWidget);
        expect(
          find.text(
            'It leaves your tabs and shares. To use it again, sign in to Harness on $inside itself. '
            'When it’s back, compare its code.',
          ),
          findsOneWidget,
        );
        await tester.tap(find.text('Cancel'));
        await tester.pumpAndSettle();

        for (final (ask, said) in [
          (LinkAsk.notLinked, '$start isn’t linked to this phone.'),
          (LinkAsk.removed, '$start was removed from your account.'),
        ]) {
          app.stateOf('studio')!.linkAsk = ask;
          app.notifyListeners();
          await tester.pump();
          expect(words(tester).first, start);
          expect(words(tester)[1], startsWith(said));
        }
      });
    }

    for (final (review, text) in [
      (true, 'Your device list needs a review.'),
      (
        false,
        'This device couldn’t join: your account has too many devices. Remove ones you no longer use.',
      ),
    ]) {
      testWidgets(review ? 'a list to review' : 'an account that is full', (
        tester,
      ) async {
        final (app, _) = await pump(tester, ask: LinkAsk.refused);
        expect(find.text(text), findsNothing);
        review
            ? app.deviceListNeedsReviewForTest = true
            : app.deviceListTooManyForTest = true;
        await tester.pump();
        expect(words(tester), ['studio', text, 'Your devices']);
        // Held back or removed says more than the list does.
        app.stateOf('studio')!.linkAsk = LinkAsk.removed;
        app.notifyListeners();
        await tester.pump();
        expect(find.text(text), findsNothing);
        await tester.tap(find.byType(UnlockComputer));
      });
    }
    testWidgets(
      'unlinked on this phone: said before a list to review, after a full account',
      (tester) async {
        const text =
            'studio isn’t linked to this phone. Scan its code to link it again.';
        final (app, _) = await pump(tester, ask: LinkAsk.notLinked);
        app.deviceListNeedsReviewForTest = true;
        await tester.pump();
        expect(words(tester), ['studio', text, 'Scan its code']);
        app.deviceListTooManyForTest = true;
        await tester.pump();
        expect(find.text(text), findsNothing);
        expect(find.textContaining('too many devices'), findsOneWidget);
        expect(words(tester).last, 'Your devices');
      },
    );
  });

  for (final ask in [LinkAsk.setUpAgain, LinkAsk.refused, LinkAsk.notLinked]) {
    testWidgets('$ask: scanning the computer\'s own code pairs it', (
      tester,
    ) async {
      final links = FakeLinks()..codeResult = linked;
      final (_, unlocked) = await pump(tester, links: links, ask: ask);
      await scan(tester, code);
      expect(
        [for (final (id, code, _) in links.codes) (id, code)],
        [('studio', 'K7QM4XPT')],
      );
      expect(unlocked, [true]);
    });
  }

  testWidgets('another computer\'s code is refused, and says whose it is', (
    tester,
  ) async {
    final links = FakeLinks()..codeResult = linked;
    final (_, unlocked) = await pump(
      tester,
      links: links,
      ask: LinkAsk.refused,
    );
    await scan(
      tester,
      ConnectCode.link('a@b.co', machineId: 'mini', pairCode: 'K7QM4XPT'),
    );
    expect(links.codes, isEmpty);
    expect(unlocked, isEmpty);
    expect(find.textContaining('for another computer'), findsOneWidget);
  });

  testWidgets('a code with nothing to pair with is refused', (tester) async {
    final links = FakeLinks()..codeResult = linked;
    final (_, unlocked) = await pump(
      tester,
      links: links,
      ask: LinkAsk.refused,
    );
    await scan(tester, ConnectCode.link('a@b.co'));
    expect(links.codes, isEmpty);
    expect(unlocked, isEmpty);
    // Says what to scan instead: the computer's own Add Phone code.
    expect(
      find.textContaining('That’s not the Add Phone code.'),
      findsOneWidget,
    );
  });

  testWidgets('a pairing that fails says why, and can be scanned again', (
    tester,
  ) async {
    final (_, unlocked) = await pump(
      tester,
      links: FakeLinks()
        ..codeResult = const CliLinkConnectResult(
          error: 'That code didn’t match.',
        ),
      ask: LinkAsk.refused,
    );
    await scan(tester, code);
    expect(unlocked, isEmpty);
    expect(find.textContaining('didn’t match'), findsOneWidget);
    expect(find.byKey(scanButton), findsOneWidget);
  });

  testWidgets('no room, said by the scan: only the reason and the list', (
    tester,
  ) async {
    final (app, unlocked) = await pump(
      tester,
      links: FakeLinks()
        ..codeResult = const CliLinkConnectResult(error: tooManyDevices),
      ask: LinkAsk.setUpAgain,
    );
    await scan(tester, code);
    expect(unlocked, isEmpty);
    expect(words(tester), ['studio', tooManyDevices, 'Your devices']);
    app.stateOf('studio')!.linkAsk = LinkAsk.setUpAgain;
    app.notifyListeners();
    await tester.pump();
    expect(find.byKey(scanButton), findsOneWidget);
  });

  testWidgets('Your devices opens the list', (tester) async {
    await pump(tester, ask: LinkAsk.setUpAgain);
    await tester.tap(find.byKey(list));
    await tester.pumpAndSettle();
    expect(find.byType(DevicesPage), findsOneWidget);
  });

  testWidgets('Try again asks once, and says it is trying', (tester) async {
    final (app, _) = await pump(tester, ask: LinkAsk.refused);
    app.retryGate = Completer<void>();
    await tester.tap(find.byKey(retry));
    await tester.pump();
    expect(find.text('Trying…'), findsOneWidget);
    await tester.tap(find.byKey(retry));
    await tester.pump();
    expect(app.retried, ['studio']);
    app.retryGate!.complete();
    await tester.pump();
    await tester.pump();
    expect(find.text('Try again'), findsOneWidget);
  });

  group('Remove', () {
    Future<_App> asked(WidgetTester tester) async {
      final (app, _) = await pump(tester, ask: LinkAsk.setUpAgain);
      await tester.tap(find.byKey(remove));
      await tester.pumpAndSettle();
      expect(find.text('Remove studio?'), findsOneWidget);
      expect(
        find.text(
          'It leaves your tabs and shares. To use it again, sign in to Harness on studio itself. '
          'When it’s back, compare its code.',
        ),
        findsOneWidget,
      );
      expect(app.deleted, isEmpty);
      return app;
    }

    testWidgets('asks once, then removes; busy meanwhile', (tester) async {
      final app = await asked(tester);
      app.removeGate = Completer<void>();
      await tester.tap(find.widgetWithText(FilledButton, 'Remove'));
      await tester.pumpAndSettle();
      expect(app.deleted, ['studio']);
      expect(find.byType(Dialog), findsNothing);
      app.removeGate!.complete();
      await tester.pumpAndSettle();
      expect(app.deleted, ['studio']);
    });

    testWidgets('Return presses nothing, Escape and Cancel remove nothing', (
      tester,
    ) async {
      final app = await asked(tester);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(app.deleted, isEmpty);
      expect(find.text('Remove studio?'), findsOneWidget);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.text('Remove studio?'), findsNothing);
      await tester.tap(find.byKey(remove));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(find.text('Remove studio?'), findsNothing);
      expect(app.deleted, isEmpty);
    });

    testWidgets('one that fails says why', (tester) async {
      final app = await asked(tester);
      app.removeError = 'Couldn’t read your devices. Nothing was removed.';
      await tester.tap(find.widgetWithText(FilledButton, 'Remove'));
      await tester.pumpAndSettle();
      expect(find.text(app.removeError!), findsOneWidget);
      expect(find.byKey(remove), findsOneWidget);
    });
  });

  for (final (size, scale) in [
    (
      const Size(320, 568),
      AppearancePrefs.uiSizeMax / AppearancePrefs.uiSizeDefault,
    ),
    (const Size(390, 844), 3.1),
  ]) {
    for (final ask in [...LinkAsk.values, null]) {
      testWidgets('$ask, large text on ${size.width}: every button is whole', (
        tester,
      ) async {
        tester.view
          ..physicalSize = size
          ..devicePixelRatio = 1;
        tester.platformDispatcher.textScaleFactorTestValue = scale;
        addTearDown(tester.view.reset);
        addTearDown(tester.platformDispatcher.clearAllTestValues);
        await pump(tester, ask: ask);
        for (final key in [scanButton, retry, list, remove]) {
          final button = find.byKey(key, skipOffstage: false);
          if (button.evaluate().isEmpty) continue;
          await tester.ensureVisible(button);
          await tester.pump();
          final words = find.descendant(
            of: button,
            matching: find.byType(RichText),
          );
          final label = tester.renderObject<RenderParagraph>(words);
          expect(
            label.size.width,
            greaterThanOrEqualTo(label.getMaxIntrinsicWidth(double.infinity)),
            reason: '$key',
          );
          final box = tester.getRect(words);
          expect(
            (box.left >= 0, box.right <= size.width),
            (true, true),
            reason: '$key',
          );
        }
        expect(tester.takeException(), isNull);
      });
    }
  }
}
