// Chat UI's Sign in while an agent's engine is signed out on its computer (Pixel, 2026-11-26): System default signed in
// on the checked sheet every account's sign-in uses (#5897), and the harness started again once it is. Fakes only: the
// computer, the in-app browser and the clipboard are the test's own.

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/accounts/sign_in_sheet.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/chat/engine_sign_in.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/shared/theme/appearance_prefs_store.dart';
import 'package:harness_mobile/shared/theme/color_palette.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_look.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import '../phone_edge/edge_fixture.dart';
import '../voice_fakes.dart';
import 'chat_fixture.dart';

const _client = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';

/// Claude's page that ends on a code, which returns to no port on the phone: nothing is listened on.
const _codePage =
    'https://claude.com/cai/oauth/authorize?client_id=$_client'
    '&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=the-state';
const _page = <String, dynamic>{
  'ok': true,
  'state': 'page',
  'url': _codePage,
  'codeUrl': _codePage,
};
const _starting = <String, dynamic>{'ok': true, 'state': 'starting'};
const _checking = <String, dynamic>{'ok': true, 'state': 'checking'};
const _done = <String, dynamic>{'ok': true, 'state': 'done'};

const _signedOut = "Claude Code isn't signed in on studio.";
const _title = 'Sign in to System default · studio';

/// One computer, `studio`, with a Claude agent in `/code/web` whose engine is signed out until [signedIn].
class _Rig {
  _Rig() {
    conn = EdgeConn(const {}, (type, payload) {
      switch (type) {
        case 'engine_sign_in':
          return computer(payload);
        case 'engines_probe':
          return {
            'engines': [
              {'engine': 'claude', 'installed': true, 'signedIn': signedIn},
            ],
          };
      }
      return null;
    });
    app = edgeApp(conn: conn);
  }

  late final EdgeConn conn;
  late final AppNotifier app;
  bool signedIn = false;

  /// What the computer answers each `engine_sign_in`.
  Map<String, dynamic> Function(Map<String, dynamic> payload) computer = (_) =>
      _starting;

  List<Map<String, dynamic>> get asked => conn.payloads['engine_sign_in'] ?? [];
  int count(String type) => conn.requests.where((each) => each == type).length;

  Future<void> showPage(WidgetTester tester) async {
    setPhone(tester, largePhone);
    await tester.pumpWidget(
      phoneApp(
        TerminalPage(
          notifier: app,
          machineId: 'm',
          agentId: 'a',
          voice: edgeVoice().voice,
        ),
      ),
    );
    await frames(tester);
    expect(find.text(_signedOut), findsOneWidget);
  }

  Future<void> showPanel(
    WidgetTester tester, {
    bool setup = false,
    bool checking = false,
  }) async {
    setPhone(tester, largePhone);
    await tester.pumpWidget(
      phoneApp(
        Scaffold(
          body: EngineSignInPanel(
            notifier: app,
            machineId: 'm',
            agentId: 'a',
            engine: 'claude',
            engineName: 'Claude Code',
            machineName: 'studio',
            folder: '/code/web',
            setup: setup,
            checking: checking,
          ),
        ),
      ),
    );
    await frames(tester);
  }

  /// From Sign in to the sheet's code field, with the code pasted and sent.
  Future<void> sendCode(WidgetTester tester) async {
    await _tap(tester, find.text('Sign in'));
    expect(find.text(_title), findsOneWidget);
    await tester.enterText(
      find.descendant(
        of: find.byType(SignInSheet),
        matching: find.byType(TextField),
      ),
      'made-up-code',
    );
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await frames(tester);
  }

  Future<void> end(WidgetTester tester) async {
    await unmount(tester);
    app.dispose();
    await tester.pump(const Duration(seconds: 30));
  }
}

Future<void> _tap(WidgetTester tester, Finder finder) async {
  await tester.tap(finder);
  await frames(tester);
}

void main() {
  const launcher = MethodChannel('plugins.flutter.io/url_launcher');
  late List<MethodCall> browser, clipboard;
  int launches() => browser.where((each) => each.method == 'launch').length;

  setUp(() async {
    chatViewStore.storageForTest = MemoryKeyValueStore();
    await chatViewStore.setChatByDefault(true);
    browser = [];
    clipboard = [];
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(launcher, (call) async {
      browser.add(call);
      return call.method == 'launch' ? true : null;
    });
    messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') clipboard.add(call);
      return null;
    });
  });
  tearDown(() async {
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger
      ..setMockMethodCallHandler(launcher, null)
      ..setMockMethodCallHandler(SystemChannels.platform, null);
    await chatViewStore.setChatByDefault(false);
  });

  testWidgets(
    'Sign in opens the checked sheet, which signs System default in by its engine and folder',
    (tester) async {
      final rig = _Rig();
      await rig.showPage(tester);
      await _tap(tester, find.text('Sign in'));
      expect(find.text(_title), findsOneWidget);
      expect(find.text('Opening the sign-in page…'), findsOneWidget);
      expect(rig.asked.first, {
        'operationId': rig.asked.first['operationId'],
        'engine': 'claude',
        'folder': '/code/web',
        'start': true,
      });
      for (final payload in rig.asked) {
        expect(payload.containsKey('account'), isFalse);
        expect(payload['engine'], 'claude');
        expect(payload['folder'], '/code/web');
      }

      await _tap(tester, find.text('Cancel'));
      expect(find.text(_title), findsNothing);
      expect(rig.asked.last, containsPair('cancel', true));
      expect(rig.asked.last, containsPair('left', true));
      expect(find.text('Sign in'), findsOneWidget);
      await rig.end(tester);
    },
  );

  testWidgets("in a light app its button that waits is a light palette's", (
    tester,
  ) async {
    Future<Color?> waiting(AppearancePrefs prefs) async {
      final rig = _Rig();
      setPhone(tester, largePhone);
      await tester.pumpWidget(
        lookApp(
          lookStore(prefs),
          TerminalLook(
            child: TerminalPage(
              notifier: rig.app,
              machineId: 'm',
              agentId: 'a',
              voice: edgeVoice().voice,
            ),
          ),
        ),
      );
      await frames(tester);
      await _tap(tester, find.text('Sign in'));
      final words = tester.widget<RichText>(
        find.descendant(
          of: find.text('Signing in…'),
          matching: find.byType(RichText),
        ),
      );
      await _tap(tester, find.text('Cancel'));
      await rig.end(tester);
      return words.text.style?.color;
    }

    expect(
      await waiting(themeLight),
      await waiting(const AppearancePrefs(palette: HarnessPalette.paper)),
    );
  });

  testWidgets("a page that is not Claude's is not opened", (tester) async {
    final rig = _Rig()
      ..computer = (_) => {
        ..._page,
        'url': _codePage.replaceFirst('https:', 'http:'),
        'codeUrl': _codePage.replaceFirst('https:', 'http:'),
      };
    await rig.showPage(tester);
    await _tap(tester, find.text('Sign in'));
    expect(
      find.text("That sign-in page isn't Claude's. Try again."),
      findsOneWidget,
    );
    expect(launches(), 0);
    await _tap(tester, find.text('Close'));

    // The page the chat used to open as it came, which names no client: one a newer Harness may know.
    rig.computer = (_) => {
      ..._page,
      'url': 'https://claude.com/cai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A57823%2Fcallback&state=s',
      'codeUrl': 'https://claude.com/cai/oauth/authorize?redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback',
    };
    await _tap(tester, find.text('Sign in'));
    expect(find.text('Update Harness on this phone.'), findsOneWidget);
    expect(launches(), 0);
    await _tap(tester, find.text('Close'));
    await rig.end(tester);
  });

  testWidgets('nothing is put on the clipboard as the page opens', (
    tester,
  ) async {
    final rig = _Rig()..computer = (_) => _page;
    await rig.showPage(tester);
    await _tap(tester, find.text('Sign in'));
    expect(launches(), 1);
    expect(browser.single.arguments, containsPair('url', _codePage));
    expect(
      find.bySemanticsLabel('Paste the code from the page'),
      findsOneWidget,
    );
    expect(clipboard, isEmpty);
    await _tap(tester, find.text('Cancel'));
    await rig.end(tester);
  });

  testWidgets(
    'once signed in, the engines are read again and the harness starts again',
    (tester) async {
      final rig = _Rig();
      await rig.showPage(tester);
      rig.computer = (payload) {
        if (payload['code'] != 'made-up-code') return _page;
        rig.signedIn = true;
        return _done;
      };
      final probes = rig.count('engines_probe');
      await rig.sendCode(tester);
      await frames(tester);

      expect(find.text(_title), findsNothing);
      expect(rig.count('engines_probe'), greaterThan(probes));
      expect(rig.count('agent_restart'), 1);
      expect(find.text(_signedOut), findsNothing);
      await rig.end(tester);
    },
  );

  testWidgets(
    'a sign-in closed while finishing starts the harness again once done, and offers Sign in meanwhile',
    (tester) async {
      final rig = _Rig();
      await rig.showPage(tester);
      rig.computer = (payload) =>
          payload['code'] == 'made-up-code' ? _checking : _page;
      await rig.sendCode(tester);
      expect(find.text('Finishing…'), findsOneWidget);

      await _tap(tester, find.text('Close'));
      expect(find.text(_title), findsNothing);
      // Left to the computer: no cancel.
      expect(rig.asked.where((each) => each['cancel'] == true), isEmpty);
      expect(find.text('Sign in'), findsOneWidget);
      expect(rig.count('agent_restart'), 0);

      rig.computer = (payload) {
        rig.signedIn = true;
        return _done;
      };
      await tester.pump(const Duration(seconds: 2));
      await frames(tester);
      expect(rig.count('agent_restart'), 1);
      expect(find.text(_signedOut), findsNothing);
      await rig.end(tester);
    },
  );

  // A sign-in its computer left is looked at no more, and never tells it is over (AccountsController.machineGone).
  testWidgets(
    'a sign-in let go as its computer leaves holds nothing: Sign in starts another',
    (tester) async {
      final rig = _Rig();
      await rig.showPage(tester);
      rig.computer = (payload) =>
          payload['code'] == 'made-up-code' ? _checking : _page;
      await rig.sendCode(tester);
      await _tap(tester, find.text('Close'));

      rig.app.accounts.machineGone('m');
      final asked = rig.asked.length;
      await tester.pump(const Duration(seconds: 10));
      expect(rig.asked.length, asked);
      expect(rig.count('agent_restart'), 0);

      rig.computer = (_) => _starting;
      await _tap(tester, find.text('Sign in'));
      expect(find.text(_title), findsOneWidget);
      expect(rig.asked.last, containsPair('start', true));
      await _tap(tester, find.text('Cancel'));
      await rig.end(tester);
    },
  );

  // MSI, 2026-11-26: signed in from the phone, the app gone before it started the harness again, which waited on
  // Claude Code's theme screen while the chat took words it dropped.
  testWidgets(
    'Continue finishes the setup, then starts the harness again; a refusal says why',
    (tester) async {
      final rig = _Rig()..signedIn = true;
      // The computer's own words say `this computer`, which reads as the phone here.
      rig.computer = (_) => throw const WsRequestFailure(
        responseType: 'engine_sign_in_result',
        code: 'FIRST_RUN_UNRECORDED',
        detail: 'Could not finish the setup on this computer.',
        payload: {
          'error': 'FIRST_RUN_UNRECORDED',
          'detail': 'Could not finish the setup on this computer.',
        },
      );
      await rig.showPanel(tester, setup: true);
      expect(
        find.text('Claude Code needs to finish its setup on studio.'),
        findsOneWidget,
      );
      await _tap(tester, find.text('Continue'));
      // With the harness's folder, which the computer trusts where Harness made it.
      expect(rig.asked.single, {
        'engine': 'claude',
        'folder': '/code/web',
        'firstRun': true,
      });
      expect(
        find.text("Couldn't finish the setup on studio. Try again."),
        findsOneWidget,
      );
      expect(find.textContaining('this computer'), findsNothing);
      expect(rig.count('agent_restart'), 0);

      // No sign-in was under way: none ended.
      rig.computer = (_) => throw const WsRequestFailure(
        responseType: 'engine_sign_in_result',
        code: 'SERVICE_UNAVAILABLE',
        payload: {'error': 'SERVICE_UNAVAILABLE'},
      );
      await _tap(tester, find.text('Continue'));
      expect(
        find.text("Couldn't finish the setup on studio. Try again."),
        findsOneWidget,
      );

      rig.computer = (_) => throw const WsRequestFailure(
        responseType: 'unknown_result',
        code: 'UNKNOWN_TYPE',
        payload: {'error': 'UNKNOWN_TYPE'},
      );
      await _tap(tester, find.text('Continue'));
      expect(find.text('Update Harness on studio.'), findsOneWidget);

      rig.computer = (_) => _done;
      await _tap(tester, find.text('Continue'));
      expect(find.text('Update Harness on studio.'), findsNothing);
      expect(rig.count('engines_probe'), greaterThan(0));
      expect(rig.count('agent_restart'), 1);
      await rig.end(tester);
    },
  );

  // Pixel, 2026-11-26: a new harness on a new computer showed Continue for ten seconds, then Sign in, while the
  // computer was still being asked.
  testWidgets(
    'offers neither Sign in nor Continue while the computer is still asked',
    (tester) async {
      final rig = _Rig();
      await rig.showPanel(tester, setup: true, checking: true);
      expect(find.text('Checking Claude Code on studio…'), findsOneWidget);
      expect(find.byType(FilledButton), findsNothing);
      await rig.end(tester);
    },
  );
}
