/// The phone's account actions for review (#5897): each new state, in both phone themes, at an iPhone's 390 × 844. Set
/// ACCOUNTS_ACTIONS_SHOTS to a folder to write them. Fakes only: the computers, the in-app browser and the clipboard.
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/accounts/account_sign_in.dart';
import 'package:harness_mobile/accounts/redirect_catcher.dart';
import 'package:harness_mobile/accounts/sign_in_sheet.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/chat/engine_sign_in.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/connectors_page.dart';
import 'package:harness_mobile/phone/settings_page.dart';
import 'package:harness_mobile/phone/settings_row.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/color_palette.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/ws/ws_conn.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../account_fixture.dart'
    show AccountFrames, agentFrame, choiceState, namedChoice;
import '../accounts_list_fixture.dart';
import '../viewer_app_fixture.dart';
import '../voice_fakes.dart';
import 'edge_fixture.dart' hide settle;

final shots = Platform.environment['ACCOUNTS_ACTIONS_SHOTS'];

/// iPhone 14: the size every state is drawn at.
const Phone _iPhone = (
  size: Size(390, 844),
  top: 47,
  bottom: 34,
  keyboard: 336,
);

const _client = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';

/// Claude's page, returning to a port on the phone, with a code to paste as its other way.
const _claudePage =
    'https://claude.com/cai/oauth/authorize?client_id=$_client'
    '&redirect_uri=http%3A%2F%2Flocalhost%3A4567%2Fcallback&state=the-state';
const _claudeCodePage =
    'https://claude.ai/oauth/authorize?z-made-up_page_that_ends_on_a_code-0123456789';
const _redirect =
    'http://localhost:4567/callback?code=made-up-code&state=the-state';
const _codexPage =
    'https://auth.openai.com/oauth/authorize?client_id=app_EMoamEEZ73f0CkXaXp7hrann'
    '&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=the-state';

const Json _starting = {'ok': true, 'state': 'starting'};
const Json _checking = {'ok': true, 'state': 'checking'};
const Json _claude = {
  'ok': true,
  'state': 'page',
  'url': _claudePage,
  'codeUrl': _claudeCodePage,
};
const Json _codex = {
  'ok': true,
  'state': 'page',
  'url': _codexPage,
  'codeUrl': null,
};
const Json _device = {
  'ok': true,
  'state': 'page',
  'url': 'https://auth.openai.com/codex/device',
  'codeUrl': null,
  'userCode': 'ABCD-12345',
};

const _launcher = MethodChannel('plugins.flutter.io/url_launcher');

final _boundary = GlobalKey();

/// [home] as the phone mounts it, in [brightness], inside the boundary each picture is taken of.
Widget _framed(Widget home, Brightness brightness, {double textScale = 1}) =>
    RepaintBoundary(
      key: _boundary,
      child: phoneApp(home, brightness: brightness, textScale: textScale),
    );

/// Writes what is on the screen now as `accounts-<name>-<brightness>.png`.
Future<void> _shot(
  WidgetTester tester,
  String name,
  Brightness brightness,
) async {
  await frames(tester);
  await tester.runAsync(() async {
    final image =
        await (_boundary.currentContext!.findRenderObject()!
                as RenderRepaintBoundary)
            .toImage(pixelRatio: 3);
    final png = await image.toByteData(format: ui.ImageByteFormat.png);
    await Directory(shots!).create(recursive: true);
    await File('$shots/accounts-$name-${brightness.name}.png')
        .writeAsBytes(png!.buffer.asUint8List());
    image.dispose();
  });
}

/// The phone's theme in [brightness], put back when the test ends.
void _theme(Brightness brightness) {
  final before = (AppTheme.palette.value, AppTheme.brightness.value);
  AppTheme.palette.value = brightness == Brightness.light
      ? HarnessPalette.paper
      : HarnessPalette.graphite;
  AppTheme.brightness.value = brightness;
  addTearDown(() {
    AppTheme.palette.value = before.$1;
    AppTheme.brightness.value = before.$2;
  });
}

Future<void> _tap(WidgetTester tester, Finder finder) async {
  await tapInView(tester, finder);
  await frames(tester);
}

/// The phone's port, catching what the test hands it.
class _Port implements RedirectCatcher {
  final _caught = Completer<String>();

  void catches(String redirect) => _caught.complete(redirect);

  @override
  Future<String> get caught => _caught.future;

  @override
  Future<void> close() async {}
}

/// One account's sign-in in its sheet, over a page, answered by [computer]; System default's with [systemDefault].
class _Sheet {
  _Sheet(
    this.computer, {
    String engine = 'claude',
    bool portTaken = false,
    this.systemDefault = false,
  }) {
    signIn = AccountSignIn(
      engine: engine,
      accountId: systemDefault ? null : 'account-b',
      ask: (payload) async => computer(payload),
      listen: (page) async => portTaken ? null : port = _Port(),
      open: (page) async => true,
      closeBrowser: () async {},
      copy: (text) async {},
    );
  }

  Json Function(Json payload) computer;
  final bool systemDefault;
  late final AccountSignIn signIn;
  _Port? port;

  Future<void> show(WidgetTester tester, Brightness brightness) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pumpWidget(
      _framed(
        Builder(
          builder: (context) => Scaffold(
            body: Center(
              child: TextButton(
                onPressed: () => unawaited(
                  showSignInSheet(
                    context,
                    signIn: signIn,
                    machineName: 'Mac Studio',
                    accountName: systemDefault ? 'System default' : 'Work',
                  ),
                ),
                child: const Text('Open'),
              ),
            ),
          ),
        ),
        brightness,
      ),
    );
    await tester.tap(find.text('Open'));
    await frames(tester);
  }
}

/// One computer, `studio`, answering the Connectors page: Wiki is not connected, and its sign-in page names no state.
class _ConnectorsApp extends AppNotifier {
  _ConnectorsApp()
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
      ) {
    machines = [studio];
    machineStates['studio'] = MachineState(studio)..nodeOnline = true;
  }

  static const studio = Machine(
    machineId: 'studio',
    authMode: MachineAuthMode.remote,
    name: 'studio',
  );

  @override
  Future<Json> connectors(
    String machineId,
    Json payload, {
    Duration timeout = const Duration(seconds: 30),
  }) async => switch (payload['action']) {
    'list' => {
      'shared': true,
      'connections': [
        {
          'connector': 'tracker',
          'name': 'Tracker',
          'description': 'Issues',
          'auth': 'dcr',
          'state': 'connected',
        },
        {
          'connector': 'wiki',
          'name': 'Wiki',
          'description': 'Pages',
          'auth': 'dcr',
          'state': 'not_connected',
        },
      ],
    },
    'elsewhere' => {'error': 'CONNECTORS_FAILED', 'detail': 'Unknown action.'},
    'connect' => {
      'flow': 'f1',
      'authorize_url':
          'https://wiki.example.invalid/authorize?response_type=code'
          '&redirect_uri=http%3A%2F%2F127.0.0.1%3A4568%2Fcallback',
    },
    _ => {},
  };
}

void main() {
  setUpAll(() async {
    PackageInfo.setMockInitialValues(
      appName: 'Harness',
      packageName: 'ai.autonomous.harness',
      version: '1.2.3',
      buildNumber: '456',
      buildSignature: '',
    );
    if (shots == null || !Platform.isMacOS) return;
    final sf = ByteData.sublistView(
      await File('/System/Library/Fonts/SFNS.ttf').readAsBytes(),
    );
    for (final family in ['.AppleSystemUIFont', 'Roboto']) {
      await (FontLoader(family)..addFont(Future.value(sf))).load();
    }
    final mono = ByteData.sublistView(
      await File('/System/Library/Fonts/SFNSMono.ttf').readAsBytes(),
    );
    for (final family in ['.AppleSystemUIFontMonospaced', 'monospace']) {
      await (FontLoader(family)..addFont(Future.value(mono))).load();
    }
    final manifest =
        jsonDecode(await rootBundle.loadString('FontManifest.json')) as List;
    for (final entry in manifest.cast<Map<String, dynamic>>()) {
      final loader = FontLoader(entry['family'] as String);
      for (final font in (entry['fonts'] as List).cast<Map>()) {
        loader.addFont(rootBundle.load(font['asset'] as String));
      }
      await loader.load();
    }
  });

  setUp(() {
    resetKeyboardSession();
    chatViewStore.storageForTest = MemoryKeyValueStore();
    // The in-app browser opens nothing.
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
          _launcher,
          (call) async => call.method == 'launch' ? true : null,
        );
  });
  tearDown(
    () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(_launcher, null),
  );

  /// Mac Studio: Claude Code's System default, Work, Account 3 (signed out), Side and Team on another computer only;
  /// Codex's System default and Cx.
  FakeAccounts studio({String side = 'Side'}) =>
      FakeAccounts(
          {
            'claude': [
              accountJson('system', name: 'Own'),
              accountJson('work', number: 1, name: 'Work'),
              accountJson('side', number: 2, name: side),
              accountJson('third', number: 3, state: 'out'),
            ],
            'codex': [
              accountJson('codex-system', state: 'apiKey'),
              accountJson('cx', number: 1, name: 'Cx'),
            ],
          },
          newAgents: {'claude': 'work', 'codex': 'codex-system'},
        )
        ..notHere['claude'] = [
          {
            'key': 'team',
            'number': 4,
            'name': 'Team',
            'computers': ['n'],
          },
        ];

  Future<ViewerRig> phone(WidgetTester tester, FakeAccounts accounts) async {
    setPhone(tester, _iPhone);
    return (await tester.runAsync(() async {
      final rig = viewerApp();
      rig.api.onMachines = () async => [remoteMachine('m', name: 'Mac Studio')];
      rig.conn('m').answers['agents_list'] = (_) => {
        'agents': [agentJson('a1', name: 'Fix the login')],
      };
      accounts.serve(rig.conn('m'));
      await rig.app.bootstrap();
      await settle();
      rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
      await settle();
      return rig;
    }))!;
  }

  Future<void> openAccounts(
    WidgetTester tester,
    AppNotifier app,
    Brightness brightness, {
    double textScale = 1,
  }) async {
    await tester.pumpWidget(
      _framed(
        Scaffold(body: SettingsPage(notifier: app)),
        brightness,
        textScale: textScale,
      ),
    );
    await frames(tester);
    await _tap(tester, find.text('Accounts'));
  }

  Future<void> close(WidgetTester tester, AppNotifier app) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 3));
    app.dispose();
    await tester.pump(const Duration(minutes: 1));
  }

  Finder row(String title) => find.descendant(
    of: find.byKey(const ValueKey('accounts-m')),
    matching: find.text(title),
  );
  Finder addAccount() => find.descendant(
    of: find.byKey(const ValueKey('accounts-m-claude')),
    matching: find.text('Add account'),
  );

  for (final brightness in Brightness.values) {
    testWidgets('the Accounts page and its questions, ${brightness.name}', (
      tester,
    ) async {
      _theme(brightness);
      final service = studio();
      final rig = await phone(tester, service);
      final removing = Completer<Json>();
      rig.conn('m').answers['accounts_remove'] = (_) => removing.future;
      final adding = Completer<Json>();
      rig.conn('m').answers['accounts_add'] = (_) => adding.future;
      await openAccounts(tester, rig.app, brightness);
      await tester.ensureVisible(
        find.widgetWithText(SettingsRow, 'Sign in to Team on Mac Studio'),
      );
      await _shot(tester, 'page', brightness);

      await _tap(tester, row('Work'));
      await _shot(tester, 'row-sheet', brightness);
      await tester.binding.handlePopRoute();
      await frames(tester);

      await _tap(tester, row('Cx'));
      await _tap(tester, find.text('Sign in again'));
      await _shot(tester, 'sign-in-again-question', brightness);
      await _tap(tester, find.text('Cancel'));

      await _tap(tester, row('Side'));
      await _tap(tester, find.text('Remove…'));
      await _shot(tester, 'remove-question', brightness);
      await _tap(tester, find.widgetWithText(FilledButton, 'Remove'));
      await _shot(tester, 'removing', brightness);
      removing.completeError(
        const WsRequestFailure(
          responseType: 'result',
          code: 'IN_USE',
          payload: {
            'agents': ['a1'],
          },
        ),
      );
      await frames(tester);
      await _shot(tester, 'remove-in-use', brightness);
      await _tap(tester, find.text('Cancel'));

      await _tap(tester, addAccount());
      await _shot(tester, 'adding', brightness);
      adding.completeError(refusal('TOO_MANY'));
      await frames(tester);
      await _shot(tester, 'add-refused', brightness);
      await close(tester, rig.app);
    }, skip: shots == null);

    testWidgets('the remove question at the largest text, ${brightness.name}', (
      tester,
    ) async {
      _theme(brightness);
      final name = longName.substring(0, 64);
      final rig = await phone(tester, studio(side: name));
      await openAccounts(
        tester,
        rig.app,
        brightness,
        textScale: textScales.last,
      );
      await _tap(tester, row(name));
      await _tap(tester, find.text('Remove…'));
      await _shot(tester, 'remove-question-largest', brightness);
      await close(tester, rig.app);
    }, skip: shots == null);

    // Not only for pictures: what overflows here fails without them too.
    testWidgets("an engine's heading with Moving 3 agents and Add account, "
        '${brightness.name}', (tester) async {
      _theme(brightness);
      final rig = await phone(tester, studio()..left = {'claude': 3});
      for (final (phone, scale, name) in [
        (_iPhone, 1.0, 'moving-heading'),
        (smallPhone, textScales.last, 'moving-heading-largest'),
      ]) {
        final errors = await collectErrors(() async {
          setPhone(tester, phone);
          await openAccounts(tester, rig.app, brightness, textScale: scale);
          // The whole heading in view, the engine's name over the rest at a large text size.
          await tester.ensureVisible(
            find.byKey(const ValueKey('accounts-m-claude')),
          );
          await frames(tester);
        });
        expect(errors, isEmpty, reason: name);
        for (final text in ['Claude Code', 'Moving 3 agents', 'Add account']) {
          final drawn = find.descendant(
            of: find.byKey(const ValueKey('accounts-m-claude')),
            matching: find.text(text),
          );
          expect(drawn, findsOneWidget, reason: '$name: $text');
          expect(
            tester.getRect(drawn).right,
            lessThanOrEqualTo(phone.size.width),
            reason: '$name: $text',
          );
        }
        Rect drawn(Finder finder) => tester.getRect(
          find.descendant(
            of: find.byKey(const ValueKey('accounts-m-claude')),
            matching: finder,
          ),
        );
        final engine = drawn(find.text('Claude Code'));
        final moving = drawn(find.text('Moving 3 agents'));
        // Wrapped under the name, what was at its end starts where the name does.
        if (moving.top >= engine.bottom) {
          expect(moving.left, engine.left, reason: name);
          expect(
            drawn(find.widgetWithText(OutlinedButton, 'Add account')).left,
            engine.left,
            reason: name,
          );
        }
        if (shots != null) await _shot(tester, name, brightness);
        await tester.pumpWidget(const SizedBox());
        await frames(tester);
      }
      await close(tester, rig.app);
    });

    testWidgets('the sign-in sheet, ${brightness.name}', (tester) async {
      _theme(brightness);
      setPhone(tester, _iPhone);

      await _Sheet((_) => _starting).show(tester, brightness);
      await _shot(tester, 'sheet-opening', brightness);

      final browser = _Sheet((_) => _claude);
      await browser.show(tester, brightness);
      await _shot(tester, 'sheet-browser', brightness);
      await _tap(tester, find.text('Copy link'));
      FocusManager.instance.primaryFocus?.unfocus();
      await _shot(tester, 'sheet-code', brightness);
      browser.computer = (_) => _checking;
      browser.port!.catches(_redirect);
      await _shot(tester, 'sheet-finishing', brightness);

      await _Sheet(
        (payload) => payload['device'] == true ? _device : _codex,
        engine: 'codex',
        portTaken: true,
      ).show(tester, brightness);
      await _shot(tester, 'sheet-device', brightness);

      await _Sheet((_) => const {'error': 'SIGN_IN_EXPIRED'})
          .show(tester, brightness);
      await _shot(tester, 'sheet-failed', brightness);

      await _Sheet(
        (_) => _codex,
        engine: 'codex',
        portTaken: true,
        systemDefault: true,
      ).show(tester, brightness);
      await _shot(tester, 'sheet-not-caught', brightness);
      await unmount(tester);
    }, skip: shots == null);

    testWidgets("the limit card's Sign in, ${brightness.name}", (tester) async {
      _theme(brightness);
      setPhone(tester, _iPhone);
      final conn = EdgeConn(
        const {
          'engines_probe': {
            'engines': [
              {'engine': 'claude', 'installed': true, 'signedIn': true},
            ],
          },
        },
        (type, payload) => switch (type) {
          'accounts_choices' => namedChoice(),
          'agents_list' => {
            'agents': [agentFrame('b', 'claude', null)],
          },
          _ => null,
        },
      )..handshaken = true;
      final app = edgeApp(conn: conn, agents: [edgeAgent('b')]);
      await liveTerminal(app, 'b');
      await app.accountFrame({...choiceState, 'why': 'signed_out'});
      await tester.pumpWidget(
        _framed(
          TerminalPage(
            notifier: app,
            machineId: 'm',
            agentId: 'b',
            voice: edgeVoice().voice,
          ),
          brightness,
        ),
      );
      await _shot(tester, 'limit-card', brightness);
      await close(tester, app);
    }, skip: shots == null);

    testWidgets("the chat's sign-in, ${brightness.name}", (tester) async {
      _theme(brightness);
      setPhone(tester, _iPhone);
      final app = edgeApp(
        conn: EdgeConn(const {}, (type, payload) {
          if (type == 'engine_sign_in') return _starting;
          return null;
        }),
      );
      await tester.pumpWidget(
        _framed(
          Scaffold(
            body: EngineSignInPanel(
              notifier: app,
              machineId: 'm',
              agentId: 'a',
              engine: 'claude',
              engineName: 'Claude Code',
              machineName: 'studio',
              folder: '/code/web',
              setup: false,
              checking: false,
            ),
          ),
          brightness,
        ),
      );
      await _shot(tester, 'chat-panel', brightness);
      await _tap(tester, find.text('Sign in'));
      await _shot(tester, 'chat-sheet', brightness);
      await close(tester, app);
    }, skip: shots == null);

    testWidgets("the Connectors page's line, ${brightness.name}", (
      tester,
    ) async {
      _theme(brightness);
      setPhone(tester, _iPhone);
      final app = _ConnectorsApp();
      await tester.pumpWidget(
        _framed(ConnectorsPage(notifier: app), brightness),
      );
      await frames(tester);
      await _tap(tester, find.text('Wiki'));
      await _shot(tester, 'connectors-not-here', brightness);
      await close(tester, app);
    }, skip: shots == null);
  }
}
