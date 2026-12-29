import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show RenderParagraph;
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/auth/cli_link.dart';
import 'package:harness_mobile/auth/peer_link_client.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/tty_controls.dart';
import 'package:harness_mobile/phone/welcome/connect_code.dart';
import 'package:harness_mobile/phone/welcome/scan_to_connect.dart';
import 'package:harness_mobile/phone/welcome/unlock_computer.dart';
import 'package:harness_mobile/shared/theme/appearance_prefs_store.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/viewer/device_log_sync.dart' show LinkAsk;
import 'package:harness_mobile/viewer/direct_link.dart' show tooManyDevices;

/// Pairs by code and answers [result]; records what it was asked.
class _Links implements PeerLinkClient {
  _Links(this.result);

  final CliLinkConnectResult result;
  final codes = <(String, String)>[];

  @override
  Future<CliLinkConnectResult> connectWithCode(
    String machineId,
    String code, {
    required String label,
    String? displayName,
  }) async {
    codes.add((machineId, code));
    return result;
  }

  @override
  Future<CliLinkConnectResult> connect(
    String machineId,
    String password, {
    void Function(String stage)? onProgress,
    String? displayName,
    String? label,
  }) async => result;

  @override
  Future<CliLinkListResult> list() async =>
      const CliLinkListResult(machines: []);

  @override
  Future<String?> unlink(String machineId) async => null;
}

/// A link by password that is still being made: it says each stage when told to, and never ends.
class _Linking extends _Links {
  _Linking() : super(const CliLinkConnectResult());

  late void Function(String stage) say;

  @override
  Future<CliLinkConnectResult> connect(
    String machineId,
    String password, {
    void Function(String stage)? onProgress,
    String? displayName,
    String? label,
  }) {
    say = onProgress!;
    return Completer<CliLinkConnectResult>().future;
  }
}

/// A locked computer is unlocked the way the first one was added: scan the QR its Add Phone
/// shows. The password is still there, second, for a computer with no desktop app.
void main() {
  const studio = Machine(
    machineId: 'studio',
    authMode: MachineAuthMode.remote,
    name: 'studio',
  );

  Future<(AppNotifier, List<bool>)> pump(
    WidgetTester tester,
    _Links links,
  ) async {
    final app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      peerLinks: links,
    );
    addTearDown(app.dispose);
    app.machines = [studio];
    final state = app.machineStates['studio'] = MachineState(studio)
      ..nodeOnline = true
      ..needsLink = true;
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
    await tester.tap(find.byKey(const ValueKey('unlock-scan')));
    await tester.pumpAndSettle();
    final page = tester.widget<ScanToConnectPage>(
      find.byType(ScanToConnectPage),
    );
    expect(page.fallbackLabel, 'Use its password instead');
    page.onCode(ConnectCode.parse(link)!);
    await tester.pumpAndSettle();
  }

  for (final (ask, words) in [
    (LinkAsk.removed, 'studio was removed from your account.'),
    (LinkAsk.setUpAgain, 'studio was set up again. Link it again to open it.'),
    (
      LinkAsk.refused,
      'studio doesn’t know this phone. If it was set up again, link it again.',
    ),
  ]) {
    testWidgets('$ask: says so over both ways in, and Scan links it', (
      tester,
    ) async {
      final links = _Links(
        const CliLinkConnectResult(linkedMachineId: 'studio'),
      );
      final (app, unlocked) = await pump(tester, links);
      expect(find.text(words), findsNothing);
      app.stateOf('studio')!.linkAsk = ask;
      app.notifyListeners();
      await tester.pump();
      expect(find.text(words), findsOneWidget);
      expect(find.text('Scan its code'), findsOneWidget);
      expect(find.text('or enter its phone password'), findsOneWidget);
      await scan(
        tester,
        ConnectCode.link('a@b.co', machineId: 'studio', pairCode: 'K7QM4XPT'),
      );
      expect(links.codes, [('studio', 'K7QM4XPT')]);
      expect(unlocked, [true]);
    });
  }

  testWidgets('scanning the computer\'s own code pairs it, no password', (
    tester,
  ) async {
    final links = _Links(const CliLinkConnectResult(linkedMachineId: 'studio'));
    final (_, unlocked) = await pump(tester, links);
    expect(find.text('Scan its code'), findsOneWidget);
    expect(find.text('or enter its phone password'), findsOneWidget);

    await scan(
      tester,
      ConnectCode.link('a@b.co', machineId: 'studio', pairCode: 'K7QM4XPT'),
    );
    expect(links.codes, [('studio', 'K7QM4XPT')]);
    expect(unlocked, [true]);
  });

  testWidgets('another computer\'s code is refused, and says whose it is', (
    tester,
  ) async {
    final links = _Links(const CliLinkConnectResult(linkedMachineId: 'mini'));
    final (_, unlocked) = await pump(tester, links);
    await scan(
      tester,
      ConnectCode.link('a@b.co', machineId: 'mini', pairCode: 'K7QM4XPT'),
    );
    expect(links.codes, isEmpty);
    expect(unlocked, isEmpty);
    expect(find.textContaining('for another computer'), findsOneWidget);
  });

  testWidgets('a code with nothing to pair with is refused', (tester) async {
    final links = _Links(const CliLinkConnectResult(linkedMachineId: 'studio'));
    final (_, unlocked) = await pump(tester, links);
    await scan(tester, ConnectCode.link('a@b.co'));
    expect(links.codes, isEmpty);
    expect(unlocked, isEmpty);
    // Says what to scan instead: the computer's own Add Phone code.
    expect(
      find.textContaining('That’s not the Add Phone code.'),
      findsOneWidget,
    );
  });

  testWidgets(
    'a pairing that fails says why, and the password is still there',
    (tester) async {
      final links = _Links(
        const CliLinkConnectResult(error: 'That code didn’t match.'),
      );
      final (_, unlocked) = await pump(tester, links);
      await scan(
        tester,
        ConnectCode.link('a@b.co', machineId: 'studio', pairCode: 'K7QM4XPT'),
      );
      expect(unlocked, isEmpty);
      expect(find.textContaining('didn’t match'), findsOneWidget);
      expect(
        find.byKey(const Key('remote-password-connect-field')),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'a frozen device list says so beside the password, with the way to review it',
    (tester) async {
      final (app, _) = await pump(tester, _Links(const CliLinkConnectResult()));
      expect(find.text('Your device list needs a review.'), findsNothing);

      app.deviceListNeedsReviewForTest = true;
      await tester.pump();
      expect(find.text('Your device list needs a review.'), findsOneWidget);
      expect(find.byKey(const ValueKey('device-list-review')), findsOneWidget);
      expect(
        find.byKey(const Key('remote-password-connect-field')),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'every button is whole at the largest text on the narrowest phone, while it unlocks too',
    (tester) async {
      tester.view
        ..physicalSize = const Size(320, 1600)
        ..devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue =
          AppearancePrefs.uiSizeMax / AppearancePrefs.uiSizeDefault;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearAllTestValues);
      final links = _Linking();
      final (app, _) = await pump(tester, links);
      app.deviceListTooManyForTest = true;
      await tester.pump();

      void expectWhole(String words) {
        final label = tester.renderObject<RenderParagraph>(find.text(words));
        expect(
          label.size.width,
          greaterThanOrEqualTo(label.getMaxIntrinsicWidth(double.infinity)),
          reason: words,
        );
        final box = tester.getRect(find.text(words));
        expect((box.left >= 0, box.right <= 320), (true, true), reason: words);
      }

      for (final words in [
        'Your devices',
        'Scan its code',
        'Show',
        'Unlock',
        'Copy',
      ]) {
        expectWhole(words);
      }
      await tester.enterText(find.byType(TextField), 'secret');
      await tester.tap(find.text('Unlock'));
      await tester.pump();
      expectWhole('Unlocking…');
      for (final (stage, words) in [
        ('connecting', 'Reaching the computer…'),
        ('deriving_key', 'Checking the password…'),
        ('exchanging', 'Making a secure link…'),
        ('verifying', 'Almost there…'),
      ]) {
        links.say(stage);
        await tester.pump();
        expectWhole(words);
      }
    },
  );

  group('no room on the account for one more', () {
    const list = ValueKey('device-list-review');

    /// Its reason and Your devices, and no way to link.
    void expectOnlyTheList(WidgetTester tester) {
      expect(find.text(tooManyDevices), findsOneWidget);
      expect(find.byType(TtyPrimaryButton), findsOneWidget);
      expect(
        tester.widget<TtyPrimaryButton>(find.byKey(list)).label,
        'Your devices',
      );
      expect(find.byType(Text), findsNWidgets(3));
      expect(find.byType(TextField), findsNothing);
      expect(find.byType(Icon), findsNothing);
    }

    void expectWaysToLink() {
      expect(find.byKey(list), findsNothing);
      expect(find.textContaining(tooManyDevices), findsNothing);
      expect(find.text('Scan its code'), findsOneWidget);
      expect(find.text('or enter its phone password'), findsOneWidget);
      expect(find.byType(TextField), findsOneWidget);
    }

    testWidgets(
      'only the reason and the list; the ways to link are back with the room',
      (tester) async {
        final (app, _) = await pump(
          tester,
          _Links(const CliLinkConnectResult(linkedMachineId: 'studio')),
        );
        expectWaysToLink();
        app.stateOf('studio')!.linkAsk = LinkAsk.noRoom;
        app.notifyListeners();
        await tester.pump();
        expectOnlyTheList(tester);
        app.stateOf('studio')!.linkAsk = null;
        app.notifyListeners();
        await tester.pump();
        expectWaysToLink();
      },
    );

    for (final way in ['code', 'password']) {
      testWidgets('said by the link, by its $way: the same page', (
        tester,
      ) async {
        final (app, unlocked) = await pump(
          tester,
          _Links(const CliLinkConnectResult(error: tooManyDevices)),
        );
        app.stateOf('studio')!.linkAsk = LinkAsk.setUpAgain;
        app.notifyListeners();
        await tester.pump();
        if (way == 'code') {
          await scan(
            tester,
            ConnectCode.link(
              'a@b.co',
              machineId: 'studio',
              pairCode: 'K7QM4XPT',
            ),
          );
        } else {
          await tester.enterText(find.byType(TextField), 'secret');
          await tester.ensureVisible(find.text('Unlock'));
          await tester.tap(find.text('Unlock'));
          await tester.pumpAndSettle();
        }
        expect(unlocked, isEmpty);
        expectOnlyTheList(tester);
        app.stateOf('studio')!.linkAsk = null;
        app.notifyListeners();
        await tester.pump();
        expectWaysToLink();
      });
    }

    for (final alone in [true, false]) {
      testWidgets(
        'at the largest text, ${alone ? 'on its own' : 'beside the ways to link'}: the button is whole',
        (tester) async {
          tester.view
            ..physicalSize = const Size(390, 844)
            ..devicePixelRatio = 1;
          tester.platformDispatcher.textScaleFactorTestValue = 3.1;
          addTearDown(tester.view.reset);
          addTearDown(tester.platformDispatcher.clearAllTestValues);
          final (app, _) = await pump(
            tester,
            _Links(const CliLinkConnectResult(linkedMachineId: 'studio')),
          );
          if (alone) app.stateOf('studio')!.linkAsk = LinkAsk.noRoom;
          app.deviceListTooManyForTest = true;
          await tester.pump();
          await tester.scrollUntilVisible(find.byKey(list), 100);
          expect(tester.takeException(), isNull);
          final label = tester.renderObject<RenderParagraph>(
            find.text('Your devices'),
          );
          expect(
            label.size.width,
            greaterThanOrEqualTo(label.getMaxIntrinsicWidth(double.infinity)),
          );
          final box = tester.getRect(find.text('Your devices'));
          expect((box.left >= 0, box.right <= 390), (true, true));
        },
      );
    }
  });

  testWidgets(
    'too many devices on the account says so beside the password, with the way to the list',
    (tester) async {
      final (app, _) = await pump(tester, _Links(const CliLinkConnectResult()));
      expect(find.textContaining('too many devices'), findsNothing);

      app.deviceListTooManyForTest = true;
      await tester.pump();
      expect(
        find.text(
          'This device couldn’t join: your account has too many devices. Remove ones you no longer use.',
        ),
        findsOneWidget,
      );
      expect(find.textContaining('needs a review'), findsNothing);
      expect(find.byKey(const ValueKey('device-list-review')), findsOneWidget);
    },
  );
}
