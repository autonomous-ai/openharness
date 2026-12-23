/// Settings ▸ Agents ▸ Accounts (#5661), what a person does there: adds an account, signs in to it, renames and removes
/// it. Each on this computer and on another, over a machine that answers as the accounts service
/// (cli/src/services/accounts.ts, cli/src/accounts/folders.ts) and the sign-in (cli/src/services/engineProbe.ts) do.
/// `HARNESS_ACCOUNTS_CAPTURE_DIR` writes what it draws.
library;

import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/account_sign_in.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/core/open_in_browser.dart';
import 'package:harness/settings/sections/accounts/account_row.dart';
import 'package:harness/settings/sections/accounts/sign_in_panel.dart';
import 'package:harness/settings/settings_body.dart';
import 'package:harness/settings/settings_section.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/app_state.dart';
import 'package:harness/ws/ws_conn.dart';

import 'support/capture.dart';
import 'support/real_home_guard.dart';

typedef _Json = Map<String, dynamic>;

const _computer = 'Mac Studio';
const _starting = <String, dynamic>{'state': 'starting'};
const _done = <String, dynamic>{'state': 'done'};

/// Every port here is taken ([_NoPort]): on another computer Claude's goes on by its code and Codex's by a one-time one.
const _claudePage = <String, dynamic>{
  'state': 'page',
  'url':
      'https://claude.com/cai/oauth/authorize?client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e'
      '&redirect_uri=http%3A%2F%2Flocalhost%3A4567%2Fcallback&state=the-state',
  'codeUrl': 'https://claude.ai/oauth/authorize?z-made-up_page_that_ends_on_a_code-0123456789',
};
const _codexPage = <String, dynamic>{
  'state': 'page',
  'url':
      'https://auth.openai.com/oauth/authorize?client_id=app_EMoamEEZ73f0CkXaXp7hrann'
      '&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=the-state',
};
const _checking = <String, dynamic>{'state': 'checking'};

/// No port of this computer is opened by a test. A [RealHomeGuard], so the real home stays guarded.
final class _NoPort extends RealHomeGuard {
  @override
  Future<ServerSocket> serverSocketBind(
    dynamic address,
    int port, {
    int backlog = 0,
    bool v6Only = false,
    bool shared = false,
  }) async => throw const SocketException('taken', osError: OSError('', 48));
}

const _devicePage = <String, dynamic>{
  'state': 'page',
  'url': 'https://auth.openai.com/codex/device',
  'userCode': 'ABCD-12345',
};

final _captureDir = Platform.environment['HARNESS_ACCOUNTS_CAPTURE_DIR'];

_Json _account(
  String id, {
  String? key,
  int? number,
  String? name,
  String state = 'in',
  double? used,
  bool made = true,
}) => {
  'id': id,
  'key': key,
  'number': number,
  'name': name,
  'made': made,
  'email': state == 'in' ? '$id@example.invalid' : null,
  'organization': null,
  'plan': state == 'in' ? 'max' : null,
  'state': state,
  'inUse': number == null,
  'limitedUntil': null,
  'usage': [
    if (used != null)
      {
        'window': 'five_hour',
        'usedPercent': used,
        'at': DateTime.now().millisecondsSinceEpoch,
      },
  ],
};

_Json _default([String state = 'in']) =>
    _account('default', key: 'd', state: state, made: false);
_Json _work({String state = 'in', String? name = 'Work', bool made = true}) =>
    _account(
      'work',
      key: 'w',
      number: 1,
      name: name,
      state: state,
      used: 61,
      made: made,
    );

/// The computer's accounts service and its sign-in.
class _Service {
  _Service({List<_Json>? claude, this.codex = const []})
    : claude = claude ?? [_default(), _work()];

  List<_Json> claude, codex;
  List<_Json> offered = [], notHere = [];
  final asked = <_Json>[];
  final limits = <String, Duration>{};

  /// The refusal of each request, and the answer to one held until it completes.
  final refuse = <String, _Json>{};

  /// What a removal that went says besides `ok`.
  _Json? removed;
  final hold = <String, Completer<void>>{};

  /// Requests that nothing answers.
  final silent = <String>{};

  _Json Function(_Json payload) signIn = (_) => _starting;
  int _added = 0;

  List<_Json> of(String type) => [
    for (final each in asked)
      if (each['type'] == type) each,
  ];
  List<_Json> get signIns => of('engine_sign_in');
  int get cancels => signIns.where((each) => each['cancel'] == true).length;

  Future<_Json> answer(String type, _Json payload, Duration limit) async {
    asked.add({'type': type, ...payload});
    limits[type] = limit;
    await hold[type]?.future;
    if (silent.contains(type)) throw TimeoutException(type);
    if (refuse[type] case final refusal?) _refuse(type, refusal);
    switch (type) {
      case 'engine_sign_in':
        final answer = payload['cancel'] == true
            ? const {'state': 'cancelled'}
            : signIn(payload);
        if (answer['error'] != null) _refuse(type, answer);
        return answer;
      case 'accounts_add':
        final account = _account(
          'new${++_added}',
          state: payload['path'] == null ? 'out' : 'in',
          number: payload['path'] == null ? null : 7,
        );
        // It is listed once somebody has signed in there.
        if (payload['path'] == null) return {'account': account};
        if (payload['engine'] == 'codex') {
          codex = [...codex, account];
        } else {
          claude = [...claude, account];
        }
        return {'account': account};
      case 'accounts_remove':
        claude = [
          for (final each in claude)
            if (each['id'] != payload['id']) each,
        ];
        return {'ok': true, ...?removed};
      case 'accounts_update' when payload['action'] == 'order':
        claude = [
          claude.first,
          for (final id in payload['ids'] as List)
            claude.firstWhere((each) => each['id'] == id),
        ];
      case 'accounts_update' when payload['action'] == 'pause':
        claude = [
          for (final each in claude)
            each['id'] == payload['id']
                ? {
                    for (final MapEntry(:key, :value) in each.entries)
                      if (key != 'paused') key: value,
                    if (payload['paused'] == true) 'paused': true,
                  }
                : each,
        ];
      case 'accounts_update' when payload['action'] == 'use':
        claude = [
          for (final each in claude)
            {...each, 'inUse': each['id'] == payload['id']},
        ];
      case 'accounts_update':
        claude = [
          for (final each in claude)
            {...each, if (each['id'] == payload['id']) 'name': payload['name']},
        ];
    }
    return {
      'engines': [
        {
          'engine': 'claude',
          'accounts': claude,
          'offered': offered,
          'notHere': notHere,
        },
        if (codex.isNotEmpty) {'engine': 'codex', 'accounts': codex},
      ],
    };
  }

  /// As the connection has it: the whole answer is the failure's payload.
  Never _refuse(String type, _Json refusal) => throw WsRequestFailure(
    responseType: '${type}_result',
    code: refusal['error'] as String,
    detail: refusal['detail'] as String?,
    payload: refusal,
  );
}

class _Daemon extends WsConn {
  _Daemon(String id, this.service)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: id,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  final _Service service;

  @override
  bool get isReady => true;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<_Json> request(
    String type, {
    _Json payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) => service.answer(type, payload, timeout);
}

/// Settings on its Accounts page, over the workspace, with one computer.
class _Desk {
  _Desk(this.tester, this.service, {required this.here, MachineShare? share}) {
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      connectionForTest: (id) => _Daemon(id, service),
    );
    addTearDown(app.dispose);
    final machine = Machine(
      machineId: 'computer-b',
      name: _computer,
      authMode: MachineAuthMode.remote,
      status: 'online',
      machineShare: share,
    );
    app.machines.add(machine);
    state = MachineState(machine)
      ..nodeOnline = true
      ..localOnly = here
      ..connectionStatus = ConnectionStatus.connected
      ..agents = const [
        Agent(id: 'a1', name: 'Fix the login', engine: 'claude'),
      ];
    app.machineStates['computer-b'] = state;
    final browser = browserOpener;
    browserOpener = (page) async {
      opened.add(page);
      return true;
    };
    addTearDown(() => browserOpener = browser);
  }

  final WidgetTester tester;
  final _Service service;
  final bool here;
  final opened = <Uri>[];
  late final AppNotifier app;
  late final MachineState state;

  Future<void> show({
    Size size = const Size(1000, 800),
    Brightness brightness = Brightness.dark,
    double text = 1,
  }) async {
    final before = grid.AppTheme.brightness.value;
    grid.AppTheme.brightness.value = brightness;
    addTearDown(() => grid.AppTheme.brightness.value = before);
    tester.view
      ..devicePixelRatio = 1
      ..physicalSize = size;
    addTearDown(tester.view.reset);
    // Whatever a test leaves open closes with it, its timers too.
    addTearDown(() => tester.pumpWidget(const SizedBox()));
    final navigator = GlobalKey<NavigatorState>();
    await tester.pumpWidget(
      MaterialApp(
        debugShowCheckedModeBanner: false,
        navigatorKey: navigator,
        theme: grid.buildAppTheme(brightness: brightness),
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context)
              .copyWith(textScaler: TextScaler.linear(text)),
          child: grid.BrightnessScope(child: child!),
        ),
        home: const Scaffold(),
      ),
    );
    unawaited(
      navigator.currentState!.push(
        PageRouteBuilder<void>(
          transitionDuration: Duration.zero,
          reverseTransitionDuration: Duration.zero,
          pageBuilder: (_, _, _) => Scaffold(
            body: SettingsBody(
              section: SettingsSection.accounts,
              notifier: app,
            ),
          ),
        ),
      ),
    );
    await settle();
    leave = () => navigator.currentState!.popUntil((route) => route.isFirst);
  }

  /// Leaves Settings and everything over it, as a notice that opens the workspace does.
  late void Function() leave;

  /// Not `pumpAndSettle`: an open sign-in looks every 2 s, and a field's caret blinks.
  Future<void> settle() async {
    for (var i = 0; i < 6; i++) {
      await tester.pump(const Duration(milliseconds: 20));
    }
  }

  Future<void> tap(Finder what) async {
    await tester.ensureVisible(what);
    await tester.pump();
    await tester.tap(what);
    await settle();
  }

  Future<void> key(LogicalKeyboardKey key) async {
    await tester.sendKeyEvent(key);
    await settle();
  }

  Finder row(String id) => find.byKey(ValueKey('account:$id'));

  /// The ids of the rows there are, in their order.
  List<String> get rows => [
    for (final row in tester.widgetList<AccountRow>(find.byType(AccountRow)))
      row.account.id,
  ];
  Finder within(String id, Finder what) =>
      find.descendant(of: row(id), matching: what);
  void has(String id, String text) => expect(
    within(id, find.textContaining(text)),
    findsOneWidget,
    reason: text,
  );

  /// Opens the ⋯ of [id].
  Future<void> menu(String id, String name) =>
      tap(within(id, find.byTooltip('More for $name')));

  Future<void> choose(String id, String name, String item) async {
    await menu(id, name);
    await tap(find.text(item));
  }

  Future<void> add() => tap(find.text('Add account').first);

  Finder inMenu(String item) => find
      .descendant(
        of: find.byWidgetPredicate(
          (each) => '${each.runtimeType}' == 'AppMenuItem',
        ),
        matching: find.text(item),
      )
      .first;

  Finder get panel => find.byType(SignInPanel);
  Finder button(String label) => find.ancestor(
    of: find.text(label),
    matching: find.byWidgetPredicate((each) => each is ButtonStyleButton),
  );
  bool enabled(String label) =>
      tester.widget<ButtonStyleButton>(button(label)).enabled;

  /// The computer goes off, as the app hears it.
  Future<void> goOff() async {
    state
      ..nodeOnline = false
      ..connectionStatus = ConnectionStatus.disconnected;
    app.accounts.machineGone('computer-b');
    app.notifyListeners();
    await settle();
  }
}

void main() {
  setUpAll(() => loadCaptureFonts(_captureDir));
  setUp(() {
    // Put back, not cleared: the guard flutter_test_config installed is the one before it.
    final before = IOOverrides.current;
    IOOverrides.global = _NoPort();
    addTearDown(() => IOOverrides.global = before);
  });

  /// [body] on this computer, and on another.
  void both(
    String what,
    Future<void> Function(WidgetTester tester, bool here) body,
  ) {
    for (final here in [true, false]) {
      testWidgets(
        '$what, ${here ? 'here' : 'on another computer'}',
        (tester) => body(tester, here),
      );
    }
  }

  group('Add account', () {
    both('is a sign-in alone: no menu, and no folder to choose', (
      tester,
      here,
    ) async {
      // An older Harness still names the folders it found.
      final service = _Service()
        ..offered = [
          {'path': '/made/up/.claude-lab', 'label': 'lab'},
        ]
        ..signIn = ((_) => _claudePage);
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      await desk.add();
      expect(desk.panel, findsOneWidget);
      expect(find.textContaining('folder'), findsNothing);
      expect(find.text('lab'), findsNothing);
      expect(service.of('accounts_add').single, {
        'type': 'accounts_add',
        'engine': 'claude',
        'creationId': isNotEmpty,
      });
    });

    both('signs in to one new account, however often it is pressed', (
      tester,
      here,
    ) async {
      final service = _Service()..hold['accounts_add'] = Completer();
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      final button = find.text('Add account').first;
      await tester.tap(button);
      await tester.tap(button, warnIfMissed: false);
      await desk.settle();
      expect(service.of('accounts_add'), hasLength(1));
      expect(desk.enabled('Adding…'), isFalse);
      expect(desk.panel, findsNothing);

      service
        ..signIn = ((_) => _claudePage)
        ..hold.remove('accounts_add')!.complete();
      await desk.settle();
      expect(desk.panel, findsOneWidget);
      expect(find.text('Add Claude Code account · $_computer'), findsOneWidget);
      expect(service.of('accounts_add').single['creationId'], isNotEmpty);
      expect(service.signIns.first['account'], 'new1');
      expect(service.signIns.first['start'], isTrue);
      expect(service.signIns.first, isNot(contains('engine')));
      expect(service.limits['engine_sign_in'], const Duration(seconds: 40));
      expect(desk.opened, hasLength(1));
      expect(
        find.text(
          here
              ? 'Use the account you want to add.'
              : 'Paste the code from the page',
        ),
        findsOneWidget,
      );

      // Signed in: that account is read afresh.
      service
        ..claude = [
          _default(),
          _work(),
          _account('new1', key: 'n', number: 2, used: 12),
        ]
        ..signIn = (_) => _done;
      service.asked.clear();
      await tester.pump(AccountSignIn.lookEvery);
      await desk.settle();
      expect(desk.panel, findsNothing);
      expect(service.of('accounts_list').last['refresh'], 'new1');
      desk
        ..has('new1', 'Account 2')
        ..has('new1', 'new1@example.invalid')
        ..has('new1', '12% used');
      expect(service.cancels, 0);
      expect(desk.enabled('Add account'), isTrue);
    });

    both('one that is there already says whose it is', (tester, here) async {
      final service = _Service()..signIn = (_) => _done;
      final desk = _Desk(tester, service, here: here);
      service.hold['engine_sign_in'] = Completer();
      await desk.show();
      await desk.add();
      service
        ..claude = [
          _default(),
          _work(),
          {..._account('new1', key: 'w', number: 1), 'sameAs': 'work'},
        ]
        ..hold.remove('engine_sign_in')!.complete();
      await desk.settle();
      desk.has('new1', 'Same account as Work');
    });

    both('cancelled, it leaves no row', (tester, here) async {
      final service = _Service()..signIn = (_) => _claudePage;
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      final rows = desk.rows;
      await desk.add();
      await desk.tap(find.text('Cancel'));
      expect(desk.panel, findsNothing);
      expect(desk.rows, rows);
      expect(service.signIns.where((each) => each['left'] == true), [
        containsPair('account', 'new1'),
      ]);
      // Nor once the list is read again.
      unawaited(desk.app.accounts.refresh('computer-b'));
      await desk.settle();
      expect(desk.rows, rows);

      // The next is another one, and has a row once somebody is signed in.
      await desk.add();
      expect(service.signIns.last['account'], 'new2');
      service
        ..claude = [...service.claude, _account('new2', key: 'n', number: 2)]
        ..signIn = (_) => _done;
      await tester.pump(AccountSignIn.lookEvery);
      await desk.settle();
      expect(desk.rows, [...rows, 'new2']);
    });

    both('closed after it failed, it leaves no row, and its computer is told', (
      tester,
      here,
    ) async {
      final service = _Service()
        ..signIn = (_) => const {'error': 'SIGN_IN_FAILED'};
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      final rows = desk.rows;
      await desk.add();
      expect(service.cancels, 0);
      await desk.tap(find.text('Close'));
      expect(desk.rows, rows);
      expect(service.cancels, 1);
      expect(service.signIns.last, containsPair('left', true));
    });

    for (final (code, line) in const [
      ('TOO_MANY', 'Claude Code has 32 accounts already.'),
      ('FAILED', "Couldn't add the account. Try again."),
    ]) {
      both('$code says its line, until the next try', (tester, here) async {
        final service = _Service()
          ..signIn = ((_) => _claudePage)
          ..refuse['accounts_add'] = {'error': code};
        final desk = _Desk(tester, service, here: here);
        await desk.show();
        final button = tester.getRect(find.text('Add account')).right;
        await desk.add();
        expect(find.text(line), findsOneWidget);
        // Beside the button that was pressed, which has not moved.
        expect(tester.getRect(find.text('Add account')).right, button);
        expect(
          tester.getTopLeft(find.text(line)).dy,
          lessThan(tester.getTopLeft(desk.row('default')).dy),
        );
        await desk.add();
        expect(find.text(line), findsOneWidget);
        expect(desk.panel, findsNothing);
        service.refuse.clear();
        await desk.add();
        expect(find.text(line), findsNothing);
        expect(desk.panel, findsOneWidget);
      });
    }
  });

  group('Sign in', () {
    both('on a row that is signed out names the account', (tester, here) async {
      final service = _Service(
        claude: [
          _default(),
          _work(state: 'out'),
        ],
      )..signIn = (_) => _claudePage;
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      final button = desk.within('work', find.text('Sign in'));
      await tester.tap(button);
      await tester.tap(button, warnIfMissed: false);
      await desk.settle();
      expect(desk.panel, findsOneWidget);
      expect(find.text('Sign in to Work · $_computer'), findsOneWidget);
      expect(find.text('Use the account you want to add.'), findsNothing);
      if (here) expect(find.text('Use Work.'), findsOneWidget);
      expect(service.of('accounts_add'), isEmpty);
      expect(service.signIns.where((each) => each['start'] == true).length, 1);
    });

    both('again asks first where Codex would sign the account out', (
      tester,
      here,
    ) async {
      const warning = 'This signs Team out until you finish.';
      final service =
          _Service(
              codex: [
                _default(),
                _account('team', key: 't', number: 1, name: 'Team'),
                _account(
                  'gone',
                  key: 'g',
                  number: 2,
                  name: 'Gone',
                  state: 'out',
                ),
              ],
            )
            ..signIn = (payload) =>
                payload['device'] == true ? _devicePage : _codexPage;
      final desk = _Desk(tester, service, here: here);
      await desk.show(size: const Size(1000, 1200));

      await desk.choose('team', 'Team', 'Sign in again');
      expect(find.text(warning), findsOneWidget);
      expect(service.signIns, isEmpty);
      await desk.tap(find.text('Cancel'));
      expect(find.text(warning), findsNothing);
      expect(service.signIns, isEmpty);

      await desk.choose('team', 'Team', 'Sign in again');
      await desk.tap(find.widgetWithText(FilledButton, 'Sign in'));
      expect(find.text('Sign in to Team · $_computer'), findsOneWidget);
      expect(service.signIns.first['account'], 'team');
      // Left there, it is signed out now, and its row says so.
      service.codex[1] = {...service.codex[1], 'state': 'out'};
      await desk.tap(find.text('Cancel'));
      expect(service.of('accounts_list').last['refresh'], 'team');
      desk.has('team', 'Sign in to see usage');

      // One that is signed out already loses nothing, nor does one of Claude Code's.
      await desk.choose('gone', 'Gone', 'Sign in again');
      expect(find.text('Sign in to Gone · $_computer'), findsOneWidget);
      await desk.tap(find.text('Cancel'));
      service.signIn = (_) => _claudePage;
      await desk.choose('work', 'Work', 'Sign in again');
      expect(find.text('Sign in to Work · $_computer'), findsOneWidget);
    });

    both('closed while it is finishing, its row shows what came of it', (
      tester,
      here,
    ) async {
      for (final leaves in [false, true]) {
        final service = _Service(
          claude: [
            _default(),
            _work(state: 'out'),
          ],
        )..signIn = (_) => _claudePage;
        final desk = _Desk(tester, service, here: here);
        await desk.show();
        await desk.tap(desk.within('work', find.text('Sign in')));
        service.signIn = (_) => _checking;
        await tester.pump(AccountSignIn.lookEvery);
        await desk.settle();
        expect(find.text('Finishing…'), findsOneWidget);
        final lists = service.of('accounts_list').length;
        if (leaves) {
          desk.leave();
          await desk.settle();
        } else {
          await desk.tap(find.text('Close'));
          desk.has('work', 'Sign in to see usage');
        }
        expect(desk.panel, findsNothing);
        await tester.pump(AccountSignIn.lookEvery * 5);
        expect(service.of('accounts_list'), hasLength(lists));

        service
          ..signIn = ((_) => _done)
          ..claude = [_default(), _work()];
        await tester.pump(AccountSignIn.lookEvery);
        await desk.settle();
        expect(service.cancels, 0);
        expect(service.of('accounts_list'), hasLength(lists + 1));
        expect(service.of('accounts_list').last['refresh'], 'work');
        if (!leaves) desk.has('work', '61% used');
        final asked = service.asked.length;
        await tester.pump(AccountSignIn.lasts);
        expect(service.asked, hasLength(asked));
        await tester.pumpWidget(const SizedBox());
      }
    });

    both('closed while it is finishing on a computer that goes ends there', (
      tester,
      here,
    ) async {
      final service = _Service(claude: [_default(), _work()])
        ..signIn = (_) => _checking;
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      await desk.choose('work', 'Work', 'Sign in again');
      await desk.tap(find.text('Close'));
      await desk.goOff();
      final asked = service.asked.length;
      await tester.pump(AccountSignIn.lasts);
      expect(service.asked, hasLength(asked));
    });

    both('to an account removed meanwhile says so, and the list is read', (
      tester,
      here,
    ) async {
      final service = _Service()
        ..signIn = (_) => const {'error': 'ACCOUNT_NOT_FOUND'};
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      await desk.choose('work', 'Work', 'Sign in again');
      expect(find.text('That account was removed.'), findsOneWidget);
      expect(find.text('Try again'), findsNothing);
      service.claude = [_default()];
      await desk.tap(find.text('Close'));
      expect(desk.row('work'), findsNothing);
    });

    both("whose folder or shell can't be read says so, and is tried again", (
      tester,
      here,
    ) async {
      final service = _Service();
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      for (final (code, line) in [
        ('NOT_ANSWERING', "Couldn't reach Work's folder. Try again."),
        (
          'SHELL_NOT_READ',
          here
              ? "Couldn't read your shell's setup. Try again."
              : "Couldn't read your shell's setup on $_computer. Try again.",
        ),
      ]) {
        service.signIn = (_) => {
          'error': code,
          'detail': 'What the computer itself calls it.',
        };
        await desk.choose('work', 'Work', 'Sign in again');
        expect(find.text(line), findsOneWidget);
        service.signIn = (_) => _starting;
        await desk.tap(find.text('Try again'));
        expect(find.text(line), findsNothing);
        expect(find.text('Opening the sign-in page…'), findsOneWidget);
        await desk.tap(find.text('Cancel'));
      }
      // One just added has no name yet.
      service.signIn = (_) => const {'error': 'NOT_ANSWERING'};
      await desk.add();
      expect(
        find.text("Couldn't reach that folder. Try again."),
        findsOneWidget,
      );
    });

    both('to an account of another computer adds it here once', (
      tester,
      here,
    ) async {
      final service = _Service()
        ..notHere = [
          {'key': 't', 'number': 4, 'name': 'Team', 'computers': <String>[]},
        ]
        ..signIn = ((_) => _claudePage)
        ..hold['accounts_add'] = Completer();
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      final signIn = find.descendant(
        of: find.byKey(const ValueKey('account-elsewhere:t')),
        matching: find.text('Sign in'),
      );
      await tester.tap(signIn);
      await tester.tap(signIn, warnIfMissed: false);
      await desk.settle();
      await tester.tap(signIn, warnIfMissed: false);
      service.hold.remove('accounts_add')!.complete();
      await desk.settle();
      expect(service.of('accounts_add'), hasLength(1));
      expect(desk.panel, findsOneWidget);
      expect(find.text('Sign in to Team · $_computer'), findsOneWidget);
      expect(service.signIns.first['account'], 'new1');

      // Left and pressed again, it is another folder: its computer takes the first one away.
      await desk.tap(find.text('Cancel'));
      await desk.tap(signIn);
      expect(service.of('accounts_add'), hasLength(2));
      expect(service.signIns.last['account'], 'new2');
    });

    testWidgets('that could not be added says so under its row', (
      tester,
    ) async {
      final service = _Service()
        ..notHere = [
          {'key': 't', 'number': 4, 'name': 'Team', 'computers': <String>[]},
        ]
        ..refuse['accounts_add'] = {'error': 'TOO_MANY'};
      final desk = _Desk(tester, service, here: true);
      await desk.show();
      final row = find.byKey(const ValueKey('account-elsewhere:t'));
      await desk.tap(find.descendant(of: row, matching: find.text('Sign in')));
      final line = find.text('Claude Code has 32 accounts already.');
      expect(line, findsOneWidget);
      expect(
        tester.getTopLeft(line).dy,
        greaterThan(tester.getTopLeft(row).dy),
      );
      expect(desk.panel, findsNothing);
    });

    both('refused says why, and one with no answer is asked again', (
      tester,
      here,
    ) async {
      final service = _Service(
        claude: [
          _default(),
          _work(state: 'out'),
        ],
      )..signIn = (_) => const {'error': 'INVALID_REQUEST'};
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      await desk.tap(desk.within('work', find.text('Sign in')));
      expect(find.text('Update Harness on $_computer.'), findsOneWidget);
      service.signIn = (_) => const {
        'error': 'SIGN_IN_FAILED',
        'detail': 'Claude did not take it. Try again.',
      };
      await desk.tap(find.text('Try again'));
      expect(find.text('Claude did not take it. Try again.'), findsOneWidget);

      service.silent.add('engine_sign_in');
      await desk.tap(find.text('Try again'));
      expect(find.text('Opening the sign-in page…'), findsOneWidget);
      service
        ..silent.clear()
        ..signIn = (_) => _claudePage;
      await tester.pump(AccountSignIn.lookEvery);
      await desk.settle();
      expect(find.text('Waiting for $_computer…'), findsOneWidget);

      service.silent.add('engine_sign_in');
      await desk.tap(find.text('Cancel'));
      await desk.tap(desk.within('work', find.text('Sign in')));
      await tester.pump(AccountSignIn.opensWithin);
      await desk.settle();
      expect(find.text("$_computer isn't reachable."), findsOneWidget);
    });
  });

  group('⋯', () {
    both('has what can be done, and System default in use has none', (
      tester,
      here,
    ) async {
      final service = _Service(
        claude: [
          // Nobody ever signed in to it, so it has no key to pause either.
          _account('default', state: 'out'),
          _work(),
          _account('gone', number: 2, name: 'Gone', state: 'missing'),
        ],
      );
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      expect(
        desk.within('default', find.byTooltip('More for System default')),
        findsNothing,
      );
      // The computer signs no System default in.
      expect(desk.within('default', find.text('Sign in')), findsNothing);
      await desk.menu('work', 'Work');
      for (final item in [
        'Use',
        'Rename',
        'Pause',
        'Sign in again',
        'Remove…',
      ]) {
        expect(find.text(item), findsOneWidget, reason: item);
      }
      expect(
        tester.widget<Text>(find.text('Remove…')).style!.color,
        grid.buildAppTheme(brightness: Brightness.dark).colorScheme.error,
      );
      await desk.key(LogicalKeyboardKey.escape);
      expect(find.text('Remove…'), findsNothing);
      // There is no folder to sign in to.
      await desk.menu('gone', 'Gone');
      expect(find.text('Rename'), findsOneWidget);
      expect(find.text('Sign in again'), findsNothing);
    });

    both(
      'Use is first, for new agents from the press on, and System default has it and Pause alone',
      (tester, here) async {
        final service = _Service()..hold['accounts_update'] = Completer<void>();
        final desk = _Desk(tester, service, here: here);
        await desk.show();
        desk.has('default', 'Active');
        await desk.menu('work', 'Work');
        expect(
          tester.getTopLeft(find.text('Use')).dy,
          lessThan(tester.getTopLeft(find.text('Rename')).dy),
        );
        await desk.tap(find.text('Use'));
        // Before its computer has answered.
        desk.has('work', 'Active');
        expect(desk.within('default', find.text('Active')), findsNothing);
        service.hold.remove('accounts_update')!.complete();
        await desk.settle();
        desk.has('work', 'Active');
        expect(service.of('accounts_update').single, {
          'type': 'accounts_update',
          'engine': 'claude',
          'action': 'use',
          'id': 'work',
        });
        await desk.menu('work', 'Work');
        expect(find.text('Use'), findsNothing);
        await desk.key(LogicalKeyboardKey.escape);

        await desk.menu('default', 'System default');
        expect(find.text('Use'), findsOneWidget);
        for (final item in ['Rename', 'Sign in again', 'Remove…']) {
          expect(find.text(item), findsNothing, reason: item);
        }
        expect(find.text('Pause'), findsOneWidget);
        await desk.tap(find.text('Use'));
        desk.has('default', 'Active');
        expect(
          service.of('accounts_update').last,
          containsPair('id', 'default'),
        );
        // In use, it can still be paused.
        await desk.menu('default', 'System default');
        expect(find.text('Use'), findsNothing);
        expect(find.text('Pause'), findsOneWidget);
      },
    );

    both(
      'System default signed out with a last key: Use and Pause, and Pause alone in use',
      (tester, here) async {
        Future<void> menu({required bool inUse}) async {
          final service = _Service(
            claude: [
              {..._default('out'), 'inUse': inUse},
              {..._work(), 'inUse': !inUse},
            ],
          );
          final desk = _Desk(tester, service, here: here);
          await desk.show();
          await desk.menu('default', 'System default');
          for (final item in ['Use', 'Pause']) {
            expect(
              find.text(item),
              item == 'Use' && inUse ? findsNothing : findsOneWidget,
              reason: '$item, in use: $inUse',
            );
          }
          for (final item in ['Rename', 'Sign in again', 'Remove…']) {
            expect(find.text(item), findsNothing, reason: item);
          }
          await desk.key(LogicalKeyboardKey.escape);
        }

        await menu(inUse: false);
        await menu(inUse: true);
      },
    );

    both(
      'Pause and Resume from the menu: the row says Paused, and then does not',
      (tester, here) async {
        final service = _Service()..hold['accounts_update'] = Completer<void>();
        final desk = _Desk(tester, service, here: here);
        await desk.show();
        expect(
          desk.within('work', find.textContaining('Paused')),
          findsNothing,
        );
        await desk.menu('work', 'Work');
        expect(find.text('Resume'), findsNothing);
        expect(
          tester.getTopLeft(find.text('Pause')).dy,
          greaterThan(tester.getTopLeft(find.text('Rename')).dy),
        );
        await desk.tap(find.text('Pause'));
        // Before its computer has answered.
        desk.has('work', 'Paused');
        service.hold.remove('accounts_update')!.complete();
        await desk.settle();
        expect(service.of('accounts_update').single, {
          'type': 'accounts_update',
          'engine': 'claude',
          'action': 'pause',
          'id': 'work',
          'paused': true,
        });
        desk.has('work', 'Paused');
        // First under its name, before who it is.
        desk.has('work', 'Paused · work@example.invalid');

        await desk.menu('work', 'Work');
        expect(find.text('Pause'), findsNothing);
        await desk.tap(find.text('Resume'));
        expect(service.of('accounts_update').last, {
          'type': 'accounts_update',
          'engine': 'claude',
          'action': 'pause',
          'id': 'work',
          'paused': false,
        });
        expect(
          desk.within('work', find.textContaining('Paused')),
          findsNothing,
        );

        // System default, signed in and in use: Pause, and nothing it has none of.
        await desk.menu('default', 'System default');
        for (final item in ['Use', 'Rename', 'Sign in again', 'Remove…']) {
          expect(find.text(item), findsNothing, reason: item);
        }
        await desk.tap(find.text('Pause'));
        desk.has('default', 'Paused');
        expect(service.of('accounts_update').last, {
          'type': 'accounts_update',
          'engine': 'claude',
          'action': 'pause',
          'id': 'default',
          'paused': true,
        });
      },
    );

    both("a refused Pause goes back, and says why under the engine's rows", (
      tester,
      here,
    ) async {
      final held = Completer<void>();
      final service = _Service()
        ..hold['accounts_update'] = held
        ..refuse['accounts_update'] = {'error': 'INVALID'};
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      const line = "Couldn't save that. Try again.";
      await desk.choose('work', 'Work', 'Pause');
      desk.has('work', 'Paused');
      held.complete();
      await desk.settle();
      expect(desk.within('work', find.textContaining('Paused')), findsNothing);
      expect(find.text(line), findsOneWidget);
      expect(
        tester.getTopLeft(find.text(line)).dy,
        greaterThan(tester.getBottomLeft(desk.row('work')).dy - 1),
      );
    });

    both('Use that is refused goes back and says why under the rows', (
      tester,
      here,
    ) async {
      final held = Completer<void>();
      final service = _Service()
        ..hold['accounts_update'] = held
        ..refuse['accounts_update'] = {'error': 'INTERNAL'};
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      const line = "Couldn't save that. Try again.";
      await desk.choose('work', 'Work', 'Use');
      desk.has('work', 'Active');
      held.complete();
      await desk.settle();
      desk.has('default', 'Active');
      expect(desk.within('work', find.text('Active')), findsNothing);
      expect(find.text(line), findsOneWidget);
      expect(
        tester.getTopLeft(find.text(line)).dy,
        greaterThan(tester.getBottomLeft(desk.row('work')).dy - 1),
      );
      service.refuse.clear();
      await desk.choose('work', 'Work', 'Use');
      desk.has('work', 'Active');
      expect(find.text(line), findsNothing);
    });

    both('Use is there for one that could be used alone', (tester, here) async {
      final service = _Service(
        claude: [
          _default('out'),
          _work(),
          _account('off', number: 2, name: 'Off', state: 'out'),
          _account('gone', number: 3, name: 'Gone', state: 'missing'),
          _account('api', number: 4, name: 'Api', state: 'apiKey'),
          _account('far', number: 5, name: 'Far', state: 'unknown'),
        ],
      );
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      for (final (id, name, use) in const [
        ('off', 'Off', false),
        ('gone', 'Gone', false),
        ('api', 'Api', true),
        ('far', 'Far', true),
      ]) {
        await desk.menu(id, name);
        expect(find.text('Rename'), findsOneWidget);
        expect(find.text('Use'), use ? findsOneWidget : findsNothing);
        await desk.key(LogicalKeyboardKey.escape);
      }
      await desk.choose('work', 'Work', 'Use');
      desk.has('work', 'Active');
      // The way out of one that is gone, also while nobody is signed in to it.
      await desk.choose('default', 'System default', 'Use');
      desk.has('default', 'Active');
      expect(service.of('accounts_update').last, containsPair('id', 'default'));
    });

    both('Rename takes a name, an email too, and none', (tester, here) async {
      final service = _Service();
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      const field = Key('account-rename-input');
      Future<void> rename(String name, String now) async {
        await desk.choose('work', now, 'Rename');
        await tester.enterText(find.byKey(field), name);
        await desk.tap(find.text('Save'));
      }

      await desk.choose('work', 'Work', 'Rename');
      expect(find.text('Rename Account'), findsOneWidget);
      expect(
        tester.widget<TextField>(find.byKey(field)).controller!.text,
        'Work',
      );
      // As it was: nothing to keep.
      await desk.tap(find.text('Save'));
      expect(find.byKey(field), findsNothing);
      expect(service.of('accounts_update'), isEmpty);

      await rename('  Office\t ', 'Work');
      expect(service.of('accounts_update').single, {
        'type': 'accounts_update',
        'engine': 'claude',
        'action': 'rename',
        'id': 'work',
        'name': 'Office',
      });
      desk.has('work', 'Office');

      await rename('me@example.invalid', 'Office');
      desk.has('work', 'me@example.invalid · Account 1');

      await rename('   ', 'Account 1');
      await desk.choose('work', 'Account 1', 'Rename');
      expect(find.text('Account 1 · $_computer'), findsOneWidget);
      await desk.key(LogicalKeyboardKey.escape);
      expect(service.of('accounts_update').last, containsPair('name', null));
      expect(desk.within('work', find.text('Account 1')), findsOneWidget);
    });

    testWidgets('Rename holds 64 characters as the computer counts them', (
      tester,
    ) async {
      final service = _Service();
      final desk = _Desk(tester, service, here: true);
      await desk.show();
      await desk.choose('work', 'Work', 'Rename');
      final field = find.byKey(const Key('account-rename-input'));
      await tester.enterText(field, 'n' * 70);
      await tester.pump();
      expect(tester.widget<TextField>(field).controller!.text, 'n' * 64);
      // Eleven of these are 77 there.
      await tester.enterText(field, '👨‍👩‍👧‍👦' * 11);
      await desk.tap(find.text('Save'));
      expect(find.text('Use at most 64 characters.'), findsOneWidget);
      expect(service.of('accounts_update'), isEmpty);
    });

    both('Rename that is refused says so in its dialog', (tester, here) async {
      final service = _Service()
        ..refuse['accounts_update'] = {'error': 'NOT_FOUND'};
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      await desk.choose('work', 'Work', 'Rename');
      await tester.enterText(
        find.byKey(const Key('account-rename-input')),
        'Office',
      );
      await desk.tap(find.text('Save'));
      expect(find.text('That account was removed.'), findsOneWidget);
      expect(find.text('Rename Account'), findsOneWidget);
    });

    // Its running agents move to System default, and their background commands stop as with Move all (#5895).
    both(
      'Remove… of an account agents run on says their background commands stop',
      (tester, here) async {
        const stop =
            'Background commands stop; each agent is told to start them again.';
        final service = _Service(
          claude: [
            _default(),
            {
              ..._work(),
              'agents': ['a1'],
            },
            _account('spare', key: 's', number: 2, name: 'Spare'),
          ],
        );
        final desk = _Desk(tester, service, here: here);
        await desk.show();
        await desk.choose('work', 'Work', 'Remove…');
        expect(find.textContaining(stop), findsOneWidget);
        await desk.tap(find.text('Cancel'));
        await desk.choose('spare', 'Spare', 'Remove…');
        expect(find.text('Remove Spare?'), findsOneWidget);
        expect(find.textContaining(stop), findsNothing);
      },
    );

    both('Remove… asks, removes, and says what stood in the way', (
      tester,
      here,
    ) async {
      const said =
          'Its folder and sign-in are deleted. Its conversations stay.';
      final service = _Service();
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      await desk.choose('work', 'Work', 'Remove…');
      expect(find.text('Remove Work?'), findsOneWidget);
      expect(find.text(said), findsOneWidget);
      // Enter on a dialog that just opened removes nothing.
      await desk.key(LogicalKeyboardKey.enter);
      expect(find.text('Remove Work?'), findsNothing);
      expect(service.of('accounts_remove'), isEmpty);

      await desk.choose('work', 'Work', 'Remove…');
      final remove = desk.button('Remove');
      expect(
        tester
            .widget<ButtonStyleButton>(remove)
            .style!
            .backgroundColor!
            .resolve({}),
        grid.dangerButtonStyle().backgroundColor!.resolve({}),
      );
      for (final (refusal, line) in <(_Json, String)>[
        (
          {
            'error': 'IN_USE',
            'agents': ['a1', 'a2', 'a3'],
          },
          'Work is in use by 3 agents.',
        ),
        (
          {'error': 'SIGN_OUT_FAILED'},
          'Work is still signed in, so it stays. Try again.',
        ),
        (
          {'error': 'FOLDER_NOT_REMOVED'},
          "Couldn't delete Work's folder. Close any program using it, then try again.",
        ),
        // Its agents go to System default first (#5895): one that can't now holds it, by name.
        (
          {
            'error': 'AGENT_STAYS',
            'agents': [
              {'agentId': 'a1', 'why': 'working'},
            ],
          },
          'Work is in use by 1 agent.',
        ),
      ]) {
        service.refuse['accounts_remove'] = refusal;
        await desk.tap(remove);
        expect(find.text(line), findsOneWidget);
        expect(desk.row('work'), findsOneWidget);
      }

      service
        ..refuse.clear()
        ..asked.clear()
        ..hold['accounts_remove'] = Completer();
      await tester.tap(remove);
      await tester.tap(remove, warnIfMissed: false);
      await desk.settle();
      expect(find.text('Removing…'), findsOneWidget);
      expect(remove, findsNothing);
      // Its agents go to System default first: the core waits up to 5 minutes for it (cli/src/core/api.ts LONG_ANSWERS).
      expect(
        service.limits['accounts_remove'],
        const Duration(minutes: 5, seconds: 10),
      );
      service.hold.remove('accounts_remove')!.complete();
      await desk.settle();
      expect(service.of('accounts_remove').single['id'], 'work');
      expect(find.text('Remove Work?'), findsNothing);
      expect(desk.row('work'), findsNothing);
    });

    // A folder the person linked is neither signed out nor deleted: only Harness's links in it go (cli/src/accounts/).
    both('Remove… of a folder the person linked says its files stay', (
      tester,
      here,
    ) async {
      final service = _Service(claude: [_default(), _work(made: false)]);
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      await desk.choose('work', 'Work', 'Remove…');
      expect(find.text('Remove Work?'), findsOneWidget);
      expect(find.text('Its files stay.'), findsOneWidget);
      expect(
        find.text(
          'Its folder and sign-in are deleted. Its conversations stay.',
        ),
        findsNothing,
      );
      await desk.tap(desk.button('Remove'));
      expect(service.of('accounts_remove').single['id'], 'work');
      expect(find.text('Remove Work?'), findsNothing);
      expect(desk.row('work'), findsNothing);
    });
  });

  // Its agents go to System default first (#5895): those that can't now are each named, with a Switch there, as the
  // pane's own; the person presses Remove again once they are off it.
  for (final here in [true, false]) {
    testWidgets(
      'Remove held by agents: each has a Switch to System default, then Remove goes, ${here ? 'here' : 'elsewhere'}',
      (tester) async {
        final service = _Service();
        final desk = _Desk(tester, service, here: here);
        await desk.show();
        await desk.choose('work', 'Work', 'Remove…');
        service.refuse['accounts_remove'] = {
          'error': 'AGENT_STAYS',
          'agents': [
            {'agentId': 'a1', 'why': 'working'},
            {'agentId': 'a2', 'why': 'commands', 'commands': 2},
            {'agentId': 'a3', 'why': 'signed_out'},
          ],
        };
        await desk.tap(desk.button('Remove'));
        expect(find.text('Work is in use by 3 agents.'), findsOneWidget);
        expect(
          find.text("Fix the login is working. Try when it's done."),
          findsOneWidget,
        );
        expect(
          find.text('An agent has 2 background commands running.'),
          findsOneWidget,
        );
        expect(find.text('System default is signed out.'), findsOneWidget);
        // System default can't take one while it is signed out.
        expect(desk.button('Switch'), findsNWidgets(2));
        expect(service.of('accounts_switch'), isEmpty);

        await desk.tap(desk.button('Switch').first);
        expect(service.of('accounts_switch'), [
          {'type': 'accounts_switch', 'agentId': 'a1', 'to': 'default'},
        ]);
        expect(find.text('Switching…'), findsOneWidget);
        expect(desk.button('Switch'), findsOneWidget);

        // Its background commands are never ended for it: refused, its row says what holds it, as Remove did.
        service.refuse['accounts_switch'] = {
          'error': 'REFUSED',
          'why': 'commands',
          'commands': 2,
        };
        await desk.tap(desk.button('Switch'));
        expect(
          find.text('An agent has 2 background commands running.'),
          findsOneWidget,
        );
        expect(find.textContaining('will stop'), findsNothing);

        service.refuse.clear();
        await desk.tap(desk.button('Remove'));
        expect(service.of('accounts_remove'), hasLength(2));
        expect(find.text('Remove Work?'), findsNothing);
        expect(desk.row('work'), findsNothing);
      },
    );
  }

  // Harness 0.7.85 takes a tap on a Codex agent and copies its conversation, with no writer's lock looked at and no way back
  // (#5982): to a computer whose list doesn't say its agents switch, a Switch asks nothing and says to update it.
  testWidgets(
    'Remove of a Codex account held by an agent, on a Harness that doesn\'t say it switches: Switch says to update it',
    (tester) async {
      final service = _Service(
        codex: [
          _account('cx-default', key: 'cd', made: false),
          _account('cx-work', key: 'cw', number: 1, name: 'Lab'),
        ],
      );
      final desk = _Desk(tester, service, here: true);
      await desk.show();
      await desk.choose('cx-work', 'Lab', 'Remove…');
      service.refuse['accounts_remove'] = {
        'error': 'AGENT_STAYS',
        'agents': [
          {'agentId': 'a1', 'why': 'working'},
        ],
      };
      await desk.tap(desk.button('Remove'));
      await desk.tap(desk.button('Switch'));
      expect(find.text('Update Harness on $_computer.'), findsOneWidget);
      expect(service.of('accounts_switch'), isEmpty);
    },
  );

  // Stopped agents never hold an account (#5895): one whose conversation couldn't go to System default stays in its
  // folder, and the page says so under the engine's accounts until the next removal.
  testWidgets(
    'Remove with a conversation left in its folder: removed, and the page says it stays',
    (tester) async {
      final service = _Service();
      final desk = _Desk(tester, service, here: true);
      await desk.show();
      service.removed = {
        'stays': [
          {'agentId': 'a1', 'why': 'other_copy'},
        ],
      };
      await desk.choose('work', 'Work', 'Remove…');
      await desk.tap(desk.button('Remove'));
      expect(find.text('Remove Work?'), findsNothing);
      expect(desk.row('work'), findsNothing);
      expect(
        find.text("1 conversation stays in Work's folder."),
        findsOneWidget,
      );
    },
  );

  testWidgets('a machine shared by someone else has none of it', (
    tester,
  ) async {
    final service = _Service();
    final desk = _Desk(
      tester,
      service,
      here: false,
      share: const MachineShare(
        ownerName: 'Grace',
        ownerEmail: 'grace@example.invalid',
        via: 'email',
        added: true,
      ),
    );
    await desk.show();
    expect(find.text('Add account'), findsNothing);
    expect(service.asked, isEmpty);
  });

  group('left in the middle', () {
    both('of an add, no panel opens and nothing is signed in', (
      tester,
      here,
    ) async {
      final service = _Service()..hold['accounts_add'] = Completer();
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      await desk.add();
      desk.leave();
      await desk.settle();
      service.hold.remove('accounts_add')!.complete();
      await desk.settle();
      expect(desk.panel, findsNothing);
      expect(service.signIns, isEmpty);
      expect(service.of('accounts_add'), hasLength(1));
      expect(tester.takeException(), isNull);
    });

    both('of a sign-in, it is cancelled once and asked nothing more', (
      tester,
      here,
    ) async {
      final service = _Service()..signIn = (_) => _claudePage;
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      await desk.add();
      desk.leave();
      await desk.settle();
      expect(desk.panel, findsNothing);
      expect(service.cancels, 1);
      final asked = service.signIns.length;
      await tester.pump(AccountSignIn.lasts);
      expect(service.signIns, hasLength(asked));
      expect(tester.takeException(), isNull);
    });

    both('of a remove and of a rename, they go on by themselves', (
      tester,
      here,
    ) async {
      final service = _Service()
        ..hold['accounts_remove'] = Completer()
        ..hold['accounts_update'] = Completer();
      final desk = _Desk(tester, service, here: here);
      await desk.show();
      await desk.choose('work', 'Work', 'Rename');
      await tester.enterText(
        find.byKey(const Key('account-rename-input')),
        'Office',
      );
      await desk.tap(find.text('Save'));
      await desk.key(LogicalKeyboardKey.escape);
      await desk.choose('work', 'Office', 'Remove…');
      await desk.tap(desk.button('Remove'));
      desk.leave();
      await desk.settle();
      service.hold.remove('accounts_remove')!.complete();
      service.hold.remove('accounts_update')!.complete();
      await desk.settle();
      expect(service.of('accounts_remove'), hasLength(1));
      expect(service.of('accounts_update'), hasLength(1));
      expect(tester.takeException(), isNull);
    });
  });

  testWidgets('a computer that goes off under each of them', (tester) async {
    final service = _Service()..signIn = (_) => _claudePage;
    final desk = _Desk(tester, service, here: false);
    await desk.show();
    await desk.choose('work', 'Work', 'Remove…');
    await desk.goOff();
    await desk.tap(desk.button('Remove'));
    expect(
      find.descendant(
        of: find.byType(Dialog),
        matching: find.textContaining("$_computer isn't reachable."),
      ),
      findsOneWidget,
    );
    expect(service.of('accounts_remove'), isEmpty);
    await desk.tap(find.text('Cancel'));
    expect(find.text('Add account'), findsNothing);
    expect(find.text("$_computer isn't reachable."), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('an account moves by its menu as by its handle, by keys too', (
    tester,
  ) async {
    final service = _Service(
      claude: [
        _default(),
        for (final (i, id) in ['a', 'b', 'c'].indexed)
          _account(id, key: id, number: i + 1),
      ],
    );
    final desk = _Desk(tester, service, here: true);
    await desk.show();
    Future<void> offers(int number, List<String> moves) async {
      await desk.menu('abc'[number - 1], 'Account $number');
      for (final move in ['Move up', 'Move down']) {
        expect(
          find.text(move),
          moves.contains(move) ? findsOneWidget : findsNothing,
          reason: 'Account $number, $move',
        );
      }
      await desk.key(LogicalKeyboardKey.escape);
    }

    // Each only where it can move.
    await offers(1, ['Move down']);
    await offers(2, ['Move up', 'Move down']);
    await offers(3, ['Move up']);
    await desk.choose('a', 'Account 1', 'Move down');
    expect(service.of('accounts_update').single['ids'], ['b', 'a', 'c']);

    FocusNode focused() => FocusManager.instance.primaryFocus!;
    FocusNode more() => Focus.of(
      tester.element(
        desk.within(
          'a',
          find.descendant(
            of: find.byTooltip('More for Account 1'),
            matching: find.byType(Icon),
          ),
        ),
      ),
    );
    more().requestFocus();
    await desk.settle();
    for (final (downs, ids) in [
      // Use, Rename, Pause, Sign in again, Move up, Move down.
      (5, ['b', 'c', 'a']),
      (4, ['b', 'a', 'c']),
      (4, ['a', 'b', 'c']),
    ]) {
      await desk.key(LogicalKeyboardKey.enter);
      for (var i = 0; i < downs; i++) {
        await desk.key(LogicalKeyboardKey.arrowDown);
      }
      await desk.key(LogicalKeyboardKey.enter);
      await desk.settle();
      expect(service.of('accounts_update').last['ids'], ids);
      expect(focused(), more());
      expect(
        tester.getTopLeft(desk.row('a')).dy,
        lessThan(tester.getTopLeft(desk.row(ids.last)).dy + 1),
      );
    }

    // Not among the rows of a search, whose places are not the list's.
    await tester.enterText(
      find.byKey(const ValueKey('accounts-search:claude')),
      'account',
    );
    await desk.settle();
    await offers(2, []);

    // Nor one alone.
    service.claude = [_default(), service.claude.last];
    await tester.enterText(
      find.byKey(const ValueKey('accounts-search:claude')),
      '',
    );
    unawaited(desk.app.accounts.refreshAll());
    await desk.settle();
    await offers(3, []);
  });

  testWidgets('by keys alone, focus comes back to where it was', (
    tester,
  ) async {
    final service = _Service()..signIn = (_) => _claudePage;
    final desk = _Desk(tester, service, here: true);
    await desk.show();
    FocusNode focused() => FocusManager.instance.primaryFocus!;
    Future<void> focus(Finder what) async {
      Focus.of(tester.element(what)).requestFocus();
      await desk.settle();
    }

    final more = desk.within(
      'work',
      find.descendant(
        of: find.byTooltip('More for Work'),
        matching: find.byType(Icon),
      ),
    );
    await focus(more);
    final control = focused();
    Future<void> choose(int item) async {
      await desk.key(LogicalKeyboardKey.enter);
      expect(find.text('Remove…'), findsOneWidget);
      for (var i = 0; i < item; i++) {
        await desk.key(LogicalKeyboardKey.arrowDown);
      }
      await desk.key(LogicalKeyboardKey.enter);
      expect(find.text('Remove…'), findsNothing);
    }

    await desk.key(LogicalKeyboardKey.enter);
    await desk.key(LogicalKeyboardKey.escape);
    expect(find.text('Remove…'), findsNothing);
    expect(focused(), control);
    // It is the first while it can be chosen.
    await choose(0);
    desk.has('work', 'Active');
    expect(focused(), control);
    await choose(0);
    expect(find.text('Rename Account'), findsOneWidget);
    await desk.key(LogicalKeyboardKey.escape);
    expect(focused(), control);
    // Rename, Pause, Sign in again.
    await choose(2);
    expect(desk.panel, findsOneWidget);
    await desk.key(LogicalKeyboardKey.escape);
    expect(desk.panel, findsNothing);
    expect(focused(), control);
    await choose(3);
    expect(find.text('Remove Work?'), findsOneWidget);
    await desk.key(LogicalKeyboardKey.escape);
    expect(focused(), control);

    // The button that can't be pressed while it adds has it back too.
    await focus(find.text('Add account'));
    await desk.key(LogicalKeyboardKey.enter);
    await desk.key(LogicalKeyboardKey.enter);
    expect(desk.panel, findsOneWidget);
    await desk.key(LogicalKeyboardKey.escape);
    expect(Focus.of(tester.element(find.text('Add account'))), focused());
  });

  testWidgets('every control has a name', (tester) async {
    final semantics = tester.ensureSemantics();
    final desk = _Desk(tester, _Service(), here: true);
    await desk.show();
    await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
    await desk.menu('work', 'Work');
    await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
    // Not the guideline in a dialog: the app's own veil is a target with no name.
    void named(List<String> names) {
      for (final name in names) {
        expect(find.bySemanticsLabel(name), findsWidgets, reason: name);
      }
    }

    named(['Rename', 'Pause', 'Sign in again', 'Remove…']);
    await desk.tap(find.text('Rename'));
    named(['Account name', 'Cancel', 'Save']);
    await desk.key(LogicalKeyboardKey.escape);
    await desk.choose('work', 'Work', 'Remove…');
    named(['Remove Work?', 'Cancel', 'Remove']);
    semantics.dispose();
  });

  for (final (size, text) in const [
    (Size(555, 560), 2.0),
    (Size(360, 700), 2.0),
    (Size(360, 700), 1.0),
  ]) {
    testWidgets('lays out at $size with ${text}x text', (tester) async {
      final name = 'n' * 64;
      final service =
          _Service(
              claude: [
                _default(),
                _work(name: name),
              ],
            )
            ..refuse['accounts_add'] = {'error': 'TOO_MANY'}
            ..refuse['accounts_remove'] = {'error': 'SIGN_OUT_FAILED'};
      for (final here in [true, false]) {
        final desk = _Desk(tester, service, here: here);
        await desk.show(size: size, text: text);
        await desk.add();
        expect(
          find.text('Claude Code has 32 accounts already.'),
          findsOneWidget,
        );
        await desk.choose('work', name, 'Rename');
        await desk.key(LogicalKeyboardKey.escape);
        await desk.choose('work', name, 'Remove…');
        await desk.tap(desk.button('Remove'));
        expect(find.textContaining('is still signed in'), findsOneWidget);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox());
      }
    });
  }

  for (final brightness in Brightness.values) {
    testWidgets('as it looks, ${brightness.name}', (tester) async {
      final service = _Service();
      Future<void> capture(String name) => captureWindow(
        tester,
        _captureDir,
        'accounts-$name-${brightness.name}',
      );
      final desk = _Desk(tester, service, here: true);
      await desk.show(brightness: brightness, size: const Size(900, 560));
      await desk.menu('work', 'Work');
      await capture('menu');
      await desk.tap(find.text('Rename'));
      await capture('rename');
      await desk.key(LogicalKeyboardKey.escape);
      await desk.choose('work', 'Work', 'Remove…');
      await capture('remove');
      service.refuse['accounts_remove'] = {
        'error': 'IN_USE',
        'agents': ['a1', 'a2', 'a3'],
      };
      await desk.tap(desk.button('Remove'));
      await capture('remove-in-use');
      service.refuse['accounts_remove'] = {
        'error': 'AGENT_STAYS',
        'agents': [
          {'agentId': 'a1', 'why': 'working'},
        ],
      };
      await desk.tap(desk.button('Remove'));
      await capture('remove-agent-stays');
      await desk.tap(find.text('Cancel'));
      service.refuse['accounts_add'] = {'error': 'TOO_MANY'};
      await desk.add();
      await capture('add-refused');
      await tester.pumpWidget(const SizedBox());

      final other = _Desk(tester, service, here: false);
      await other.show(brightness: brightness, size: const Size(900, 560));
      await other.add();
      await capture('add-other-computer');
    });
  }
}
