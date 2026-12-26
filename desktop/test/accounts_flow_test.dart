/// The accounts (#5661) from one end to the other, through the window as a person uses it: an account added to another
/// computer and signed in from the browser here, then on this computer one added, named, moved, used for new agents,
/// gone, and removed; one of another computer used for the new agents there; an agent at its limit switched to another
/// account from its pane; and another from its model chip, with new agents' account set from Models. The computers answer
/// as their accounts service (cli/src/services/accounts.ts) and sign-in (cli/src/lib/engineSignIn.ts) do, and keep what
/// they are told.
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/account_lines.dart';
import 'package:harness/accounts/account_sign_in.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/core/open_in_browser.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/settings/sections/accounts/accounts_section.dart';
import 'package:harness/settings/sections/usage_panels.dart' show UsageBar;
import 'package:harness/shared/theme/app_icons.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/app_state.dart';
import 'package:harness/state/new_harness.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/usage/models_menu_controller.dart';
import 'package:harness/usage/usage_account_key.dart';
import 'package:harness/widgets/new_harness_form.dart';
import 'package:harness/widgets/notification_inbox.dart';
import 'package:harness/widgets/pane_note.dart';
import 'package:harness/ws/local_cli_discovery.dart';
import 'package:harness/ws/ws_conn.dart';

import 'notification_inbox_test.dart' show entryWords;
import 'support/capture.dart';
import 'swarm_interactions_test.dart' show chord;

typedef _Json = Map<String, dynamic>;

const _state = 'the-state';
const _oneTimeCode = 'ABCD-12345';

_Json _account(
  String id, {
  int? number,
  String? name,
  double? used,
  List<_Json>? usage,
}) => {
  'id': id,
  'key': id,
  'number': number,
  'name': name,
  'email': '$id@example.invalid',
  'state': 'in',
  'usage':
      usage ??
      [
        if (used != null)
          {
            'window': 'seven_day',
            'usedPercent': used,
            'at': DateTime.now().millisecondsSinceEpoch,
          },
      ],
};

/// A folder nobody has signed in to yet.
_Json _empty(String id) => {
  'id': id,
  'key': null,
  'number': null,
  'name': null,
  'email': null,
  'state': 'out',
  'usage': const <Object?>[],
};

class _Computer extends WsConn {
  _Computer(String id, {required this.claude, this.port = 0})
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: id,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  List<_Json> claude;
  List<_Json> codex = [_account('codex-default')];

  /// Claude Code's accounts that only other computers have: a sign-in here is to the first.
  final notHere = <_Json>[];

  /// What its agents are offered at a limit.
  final choices = <_Json>[];

  /// Where its logins wait for the page to return to.
  final int port;
  late final inUse = {
    for (final engine in ['claude', 'codex'])
      engine: '${of(engine).first['id']}',
  };

  /// The starts it was asked for.
  final started = <_Json>[];

  /// What its agents' panes asked for.
  final switches = <_Json>[];

  /// The folders it made for an account.
  int added = 0;

  /// Holds its word on where a new agent starts, when set.
  Completer<void>? thinking;

  /// Holds its whole list, when set: that one waits for the engines.
  Completer<void>? reading;

  /// Every page its logins answered, and what one was handed.
  final pages = <Uri>[];
  String? handed;

  /// Every redirect handed to its logins, in order.
  final handings = <String>[];

  /// The line to it is down: its sign-in's requests never arrive.
  bool down = false;

  /// The login is done: its page was finished.
  bool finished = false;

  String get redirect => 'http://localhost:$port/callback';

  List<_Json> of(String engine) => engine == 'claude' ? claude : codex;
  void _keep(String engine, List<_Json> accounts) =>
      engine == 'claude' ? claude = accounts : codex = accounts;

  void change(String id, _Json now) {
    for (final engine in ['claude', 'codex']) {
      _keep(engine, [
        for (final each in of(engine))
          if (each['id'] == id) {...each, ...now} else each,
      ]);
    }
  }

  @override
  bool get isReady => true;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<_Json> request(
    String type, {
    _Json payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    final engine = '${payload['engine']}';
    switch (type) {
      case 'route_decide':
        return {
          'decided': 'new',
          'project': '$machineId\n/made/up/project',
          'agent': 'claude',
          'via': 'jev',
        };
      case 'accounts_list' when payload['newAgents'] == true:
        await thinking?.future;
        return {
          'engines': [
            for (final MapEntry(key: engine, value: id) in inUse.entries)
              {
                'engine': engine,
                'newAgents': id,
                ...switch (of(engine).firstWhere((each) => each['id'] == id)) {
                  {
                    'state': 'missing',
                    'name': final name,
                    'number': final number,
                  } =>
                    {'missing': true, 'name': name, 'number': number},
                  _ => {
                    'newAgentsHome': id == of(engine).first['id']
                        ? null
                        : _home(id),
                  },
                },
              },
          ],
        };
      case 'accounts_list' when payload.containsKey('agentId'):
        return {'agentId': payload['agentId'], 'account': claude.first['id']};
      case 'accounts_add':
        added++;
        // It is listed once somebody has signed in there.
        return {'account': _empty('new-$engine')};
      case 'accounts_update':
        final id = '${payload['id']}';
        switch (payload['action']) {
          case 'use':
            inUse[engine] = id;
          case 'rename':
            change(id, {'name': payload['name']});
          case 'order':
            final ids = [...payload['ids'] as List];
            _keep(engine, [
              of(engine).first,
              for (final id in ids)
                of(engine).firstWhere((each) => each['id'] == id),
            ]);
        }
      case 'accounts_remove':
        for (final engine in ['claude', 'codex']) {
          if (inUse[engine] == payload['id']) {
            inUse[engine] = '${of(engine).first['id']}';
          }
          _keep(engine, [
            for (final each in of(engine))
              if (each['id'] != payload['id']) each,
          ]);
        }
        return {'ok': true};
      case 'accounts_choices':
        return {'choices': choices};
      case 'accounts_switch':
        switches.add({...payload});
        return const {'ok': true};
      case 'engine_sign_in':
        if (down) throw const SocketException('the line is down');
        return _signIn(payload);
      case 'engines_probe':
        return {
          'engines': [
            for (final engine in ['claude', 'codex'])
              {'engine': engine, 'installed': true},
          ],
        };
      case 'dsh_list':
        return {'dsh': const <Object?>[]};
      case 'agent_create':
        started.add({...payload});
        return {
          'creationId': payload['creationId'],
          'state': 'created',
          'agent': {
            'id': 'agent-${started.length}',
            'name': 'Agent ${started.length}',
            'engine': engine,
            'project': {'cwd': '/made/up/project'},
          },
        };
    }
    if (!type.startsWith('accounts_')) return const {};
    // A list that is held says what was known as it was asked for.
    final known = [...notHere];
    if (type == 'accounts_list') await reading?.future;
    return {
      'engines': [
        for (final MapEntry(key: engine, value: id) in inUse.entries)
          {
            'engine': engine,
            'newAgents': id,
            'accounts': [
              for (final each in of(engine))
                {...each, 'inUse': each['id'] == id},
            ],
            'notHere': engine == 'claude' ? known : const <Object?>[],
          },
      ],
    };
  }

  /// The engine's own login: it hands out its page once, waits, and is done once that page was finished.
  _Json _signIn(_Json payload) {
    if (payload['cancel'] == true) return const {'state': 'cancelled'};
    final id = '${payload['account']}';
    if (payload['start'] == true) finished = false;
    if (payload['callback'] case final String redirect) {
      handed = redirect;
      handings.add(redirect);
      finished = redirect == '${this.redirect}?code=the-code&state=$_state';
      if (!finished) return const {'error': 'SIGN_IN_FAILED'};
    }
    if (finished) {
      final engine = id.endsWith('codex') ? 'codex' : 'claude';
      if (of(engine).every((each) => each['id'] != id)) {
        _keep(engine, [...of(engine), _empty(id)]);
      }
      change(id, _account(id, number: 2, used: 12));
      if (notHere.isNotEmpty) change(id, notHere.removeAt(0));
      return const {'state': 'done'};
    }
    if (payload['device'] == true || payload['start'] != true) {
      if (payload['device'] != true) return const {'state': 'waiting'};
      return const {
        'state': 'page',
        'url': 'https://auth.openai.com/codex/device',
        'userCode': _oneTimeCode,
      };
    }
    // The engines' own clients: this computer opens no other's page.
    final (at, client, redirect) = id.endsWith('codex')
        ? (
            'https://auth.openai.com/oauth/authorize',
            'app_EMoamEEZ73f0CkXaXp7hrann',
            'http://localhost:$_codexPort/auth/callback',
          )
        : (
            'https://claude.com/cai/oauth/authorize',
            '9d1c250a-e61b-44d9-88ed-5944d1962f5e',
            this.redirect,
          );
    final page = Uri.parse(at).replace(
      queryParameters: {
        'client_id': client,
        'state': _state,
        'redirect_uri': redirect,
      },
    );
    pages.add(page);
    return {
      'state': 'page',
      'url': '$page',
      'codeUrl': 'https://claude.ai/oauth/authorize?z-made-up_page_that_ends_on_a_code-0123456789',
    };
  }
}

/// Where Codex's page always returns.
const _codexPort = 1455;

String _home(String id) => '/made/up/folders/$id';

class _Rows extends ModelsMenuController {
  @override
  Future<void> refresh() async {}
}

const _menu = [
  'Stop and wait for limit to reset',
  'Wait here, then continue automatically at 3:45pm',
  'Upgrade your plan',
];

/// The window, with this computer and another.
class _Window {
  _Window(this.tester, this.computers) {
    final opensInBox = newHarnessOpensInBox;
    newHarnessOpensInBox = true;
    addTearDown(() => newHarnessOpensInBox = opensInBox);
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      connectionForTest: (id) =>
          computers.firstWhere((each) => each.machineId == id),
    )..hasNavigationRail = false;
    addTearDown(app.dispose);
    addTearDown(rows.dispose);
    for (final computer in computers) {
      final machine = Machine(
        machineId: computer.machineId,
        name: computer.machineId,
        authMode: MachineAuthMode.remote,
        status: 'online',
      );
      app.machines.add(machine);
      app.machineStates[computer.machineId] = MachineState(machine)
        ..nodeOnline = true
        ..localOnly = computer == computers.first
        ..agentLoadStatus = AgentLoadStatus.loaded
        ..connectionStatus = ConnectionStatus.connected;
    }
    app.gitProjectReaderForTest = (_, _) async => {'isGit': false};
    final browser = browserOpener;
    browserOpener = (page) async {
      opened.add(page);
      return true;
    };
    addTearDown(() => browserOpener = browser);
  }

  final WidgetTester tester;
  final List<_Computer> computers;
  final rows = _Rows();
  final opened = <Uri>[];
  late final AppNotifier app;

  /// What the status bar that AppKit draws was last told of the subscriptions.
  String? nativeUsage;

  /// [native]: in the window as it is on a Mac, where AppKit draws the tabs and the status bar.
  Future<void> show({bool native = false}) async {
    const channel = MethodChannel('harness/swarm_tabs');
    final messenger = tester.binding.defaultBinaryMessenger
      ..setMockMethodCallHandler(channel, (call) async {
        if (call.method == 'update') {
          final usage = (call.arguments as Map)['subscriptionUsage'];
          nativeUsage = usage is Map ? '${usage['detail']}' : null;
        }
        return null;
      });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    tester.view
      ..devicePixelRatio = 1
      ..physicalSize = const Size(1280, 900);
    addTearDown(tester.view.reset);
    addTearDown(() => tester.pumpWidget(const SizedBox()));
    await app.agentPreference.remember('claude');
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        home: SwarmScreen(notifier: app, nativeTabs: native, modelsMenu: rows),
      ),
    );
    await settle();
  }

  /// Not `pumpAndSettle`: an open sign-in looks every 2 s, and a field's caret blinks.
  Future<void> settle() async {
    for (var i = 0; i < 12; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
  }

  Future<void> tap(Finder what) async {
    await tester.ensureVisible(what);
    await tester.pump();
    await tester.tap(what);
    await settle();
  }

  /// Turns the real event loop, which the ports and the browser are on, until [met].
  Future<void> until(bool Function() met, String what) async {
    final since = Stopwatch()..start();
    while (!met()) {
      if (since.elapsed > const Duration(seconds: 20)) fail('Never: $what');
      await tester.runAsync(() => Future<void>(() {}));
      await tester.pump();
    }
  }

  Future<void> openAccounts() async {
    await chord(tester, LogicalKeyboardKey.comma);
    await settle();
    await tap(find.text('Accounts').first);
    expect(find.byType(AccountsSection), findsOneWidget);
  }

  /// A pane with the agent `a1` of [computer] in it.
  void openAgent(_Computer computer) {
    final session =
        TerminalSession(
            machineId: computer.machineId,
            agentId: 'a1',
            agentName: 'Fix the login',
            engineId: 'claude',
            send: (_, _) async => true,
            sendBinary: (_) async => true,
          )
          ..status = TerminalSessionStatus.controlling
          ..streamId = 'a-stream';
    app.adoptSessionForTest(session);
  }

  /// [computer] sends `a1`'s frame, with what it says of its account.
  Future<void> frame(_Computer computer, [_Json? account]) async {
    await app.handleEventForTest(computer.machineId, {
      'type': 'agent_synced',
      'payload': {
        'agent': {
          'id': 'a1',
          'name': 'Fix the login',
          'engine': 'claude',
          'terminal': {'available': true},
          'accountState': ?account,
        },
      },
    });
    await settle();
  }

  /// Claude Code's own menu at a usage limit is in `a1`'s pane on [computer], or is there no more.
  Future<void> menu(
    _Computer computer, {
    required bool open,
    bool settles = true,
  }) async {
    await app.handleEventForTest(computer.machineId, {
      'type': open ? 'commander_question' : 'commander_question_close',
      'agentId': 'a1',
      'payload': {
        'requestId': 'menu',
        if (open)
          'questions': [
            {'q': 'What do you want to do?', 'options': _menu},
          ],
      },
    });
    if (settles) await settle();
  }

  /// `a1`'s turn on [computer] is over, and the recap of it has come: about 1.5 s later, and called finished as well
  /// where a limit refused that turn. [limit]: what is told of its account between the two.
  Future<void> turn(_Computer computer, String id, {_Json? limit}) async {
    Future<void> tell(String type, _Json payload) => app.handleEventForTest(
      computer.machineId,
      {'type': type, 'agentId': 'a1', 'payload': payload},
    );
    await tell('turn_started', const {});
    await tell('turn_ended', const {});
    if (limit != null) await frame(computer, limit);
    await tell('turn_summary', {
      'summary': 'made up',
      'notification': {'id': id, 'kind': 'done'},
    });
    await settle();
  }

  final needsYou = find.byKey(const ValueKey('notification:studio/a1'));

  /// What the bell's list says of each agent in it.
  Future<List<String>> notifications() async {
    await tap(find.byKey(const ValueKey('workspace-notifications-button')));
    final said = [
      for (final row in tester.widgetList<Semantics>(
        find.descendant(
          of: find.byType(NotificationInbox),
          matching: find.byWidgetPredicate(
            (each) =>
                each is Semantics &&
                (each.properties.label ?? '').startsWith('Fix the login, '),
          ),
        ),
      ))
        row.properties.label!,
    ];
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await settle();
    return said;
  }

  /// Whether the bell's list has `a1`, with [saying] under its name.
  Future<bool> isInNeedsYou([String saying = '']) async {
    await tap(find.byKey(const ValueKey('workspace-notifications-button')));
    final found =
        needsYou.evaluate().isNotEmpty &&
        entryWords(tester, needsYou).contains(saying);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await settle();
    return found;
  }

  Future<void> leaveSettings() =>
      tap(find.byKey(const Key('settings-back-button')));

  Finder row(String id) => find.byKey(ValueKey('account:$id'));
  Finder inRow(String id, String text) =>
      find.descendant(of: row(id), matching: find.textContaining(text));

  /// [engine]'s own `Add account` on [computer], which begins its sign-in.
  Future<void> add(String engine, {required String on}) async {
    await tap(
      find
          .descendant(
            of: find.byKey(ValueKey('accounts-of:$on')),
            matching: find.text('Add account'),
          )
          .at(engine == 'claude' ? 0 : 1),
    );
  }

  Future<void> choose(String id, String name, String item) async {
    await tap(
      find.descendant(of: row(id), matching: find.byTooltip('More for $name')),
    );
    await tap(find.text(item));
  }

  /// Has new agents on the other computer start on [id], on the Accounts page.
  Future<void> useElsewhere(String id, String name) async {
    await openAccounts();
    if (row(id).evaluate().isEmpty) {
      await tap(find.byKey(const ValueKey('accounts-other-machines')));
    }
    await choose(id, name, 'Use');
    expect(inRow(id, 'Active'), findsOneWidget);
    await leaveSettings();
  }

  /// Drags [id] by its handle over [to].
  Future<void> drag(String id, {required String over}) async {
    final drag = await tester.startGesture(
      tester.getCenter(
        find.descendant(
          of: row(id),
          matching: find.byIcon(AppIcons.gripVertical),
        ),
      ),
      kind: PointerDeviceKind.mouse,
    );
    await tester.pump(kPressTimeout);
    final way = tester.getCenter(row(over)) - tester.getCenter(row(id));
    for (var i = 0; i < 10; i++) {
      await drag.moveBy(Offset(0, way.dy * 1.2 / 10));
      await tester.pump(const Duration(milliseconds: 20));
    }
    await drag.up();
    await settle();
  }

  Finder get strip =>
      find.byKey(const ValueKey('workspace-subscription:claude'));

  /// The strip says [text] of the account in use: first, before the others' figures.
  Finder onStrip(String text) => find.descendant(
    of: strip,
    matching: find.byWidgetPredicate(
      (widget) =>
          widget is Text &&
          RegExp('^${RegExp.escape(text)}( · | \\+|\$)')
              .hasMatch(widget.data ?? widget.textSpan?.toPlainText() ?? ''),
    ),
  );

  Future<void> useFromTheBar(String name) async {
    await tap(strip);
    await tap(find.text('Use $name on this machine'));
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await settle();
    expect(find.byKey(const ValueKey('accounts-menu')), findsNothing);
  }

  /// A new agent in a tab of its own, where the status bar stays in reach.
  Future<void> newAgent(String task, {String? on}) async {
    await chord(tester, LogicalKeyboardKey.keyT);
    await settle();
    if (on != null) {
      await tap(find.byKey(const ValueKey('new-harness-field-machine')));
      await tap(find.byKey(ValueKey('new-harness-machine-option-$on')));
    }
    // A folder of their own: a new one would be made in this computer's home.
    tester
        .widget<NewHarnessForm>(find.byType(NewHarnessForm))
        .controller
        .setFolder('/made/up/project');
    await settle();
    await tester.enterText(
      find.byKey(const ValueKey('new-harness-task')),
      task,
    );
    await startAgain();
  }

  /// A task said to the window alone, which makes a new agent for it: typed at ⌘B, or spoken into a dial.
  Future<void> task(String task, {bool spoken = false}) async {
    if (spoken) {
      // The window comes forward first.
      const windows = MethodChannel('window_manager');
      final messenger = tester.binding.defaultBinaryMessenger
        ..setMockMethodCallHandler(windows, (_) async => false);
      addTearDown(() => messenger.setMockMethodCallHandler(windows, null));
      await app.handleEventForTest(computers.first.machineId, {
        'type': 'voice_route_request',
        'payload': {'voiceId': 'a-voice', 'text': task},
      });
    } else {
      await chord(tester, LogicalKeyboardKey.keyB);
      await settle();
      await tester.enterText(palette, task);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    }
    await settle();
  }

  final palette = find.byWidgetPredicate(
    (each) => each is TextField && each.decoration?.hintText == "What's up?",
  );

  Finder get box => find.byType(NewHarnessForm);

  /// What New Harness has to be told.
  String get boxTask => tester
      .widget<TextField>(find.byKey(const ValueKey('new-harness-task')))
      .controller!
      .text;

  Future<void> startAgain() =>
      tap(find.byKey(const ValueKey('new-harness-field-start')));
}

/// A port nobody has.
Future<int> _freePort() async {
  final held = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
  final port = held.port;
  await held.close();
  return port;
}

/// The person finished [page] in their browser, which follows its redirect to this computer: what it then shows.
Future<String> _finish(Uri page) async {
  final back = Uri.parse(page.queryParameters['redirect_uri']!).replace(
    queryParameters: {
      'code': 'the-code',
      'state': page.queryParameters['state']!,
    },
  );
  final socket = await Socket.connect(back.host, back.port);
  socket.write(
    'GET ${back.path}?${back.query} HTTP/1.1\r\nHost: ${back.authority}\r\n\r\n',
  );
  final shown = await utf8.decodeStream(socket);
  socket.destroy();
  return shown;
}

void main() {
  testWidgets(
    'an account is added to another computer, and signed in from the browser here',
    (tester) async {
      final port = (await tester.runAsync(_freePort))!;
      final book = _Computer(
        'book',
        claude: [_account('book-default', used: 40)],
        port: port,
      );
      final window = _Window(tester, [
        _Computer('studio', claude: [_account('default', used: 73)]),
        book,
      ]);
      await window.show();
      await window.openAccounts();
      expect(window.inRow('default', '73%'), findsOneWidget);
      await window.tap(find.byKey(const ValueKey('accounts-other-machines')));
      expect(window.inRow('book-default', '40%'), findsOneWidget);

      // Claude Code: its page returns to this computer, at the port it names.
      await window.add('claude', on: 'book');
      await window.until(
        () => window.opened.isNotEmpty,
        'Claude\'s page opens',
      );
      expect(window.opened, [book.pages.single]);
      expect(find.text('Add Claude Code account · book'), findsOneWidget);
      String? shown;
      await tester.runAsync(() async {
        unawaited(_finish(window.opened.single).then((page) => shown = page));
      });
      await window.until(
        () =>
            shown != null &&
            window.inRow('new-claude', '12%').evaluate().isNotEmpty,
        'the browser is answered, and the row is signed in',
      );
      expect(shown, contains('Signed in.'));
      expect(book.handed, startsWith(book.redirect));
      await window.settle();
      expect(find.text('Add Claude Code account · book'), findsNothing);
      expect(
        window.inRow('new-claude', 'new-claude@example.invalid'),
        findsOneWidget,
      );
      expect(window.row('new-claude'), findsOneWidget);

      // Codex: something here has that port, so its page could not return. It is finished by its one-time code.
      final taken = await tester.runAsync<ServerSocket?>(() async {
        try {
          return await ServerSocket.bind(
            InternetAddress.loopbackIPv4,
            _codexPort,
          );
        } on SocketException {
          return null; // Taken already, by another program here.
        }
      });
      await window.add('codex', on: 'book');
      await window.until(
        () => find.text(_oneTimeCode).evaluate().isNotEmpty,
        'the one-time code is shown',
      );
      await window.settle();
      // Nothing opened yet: the person is shown the code first.
      expect(window.opened, hasLength(1));
      await window.tap(find.text('Open page'));
      expect('${window.opened.last}', 'https://auth.openai.com/codex/device');
      // Entered on that page.
      book.finished = true;
      await tester.pump(AccountSignIn.lookEvery);
      await window.settle();
      expect(find.text(_oneTimeCode), findsNothing);
      expect(
        window.inRow('new-codex', 'new-codex@example.invalid'),
        findsOneWidget,
      );
      await tester.runAsync(() async => taken?.close());
    },
  );

  testWidgets(
    'a page that came back with the line down reaches the other computer once the line is back, its panel closed (#5943)',
    (tester) async {
      final port = (await tester.runAsync(_freePort))!;
      final book = _Computer(
        'book',
        claude: [_account('book-default', used: 40)],
        port: port,
      );
      final window = _Window(tester, [
        _Computer('studio', claude: [_account('default', used: 73)]),
        book,
      ]);
      await window.show();
      await window.openAccounts();
      await window.tap(find.byKey(const ValueKey('accounts-other-machines')));
      await window.add('claude', on: 'book');
      await window.until(
        () => window.opened.isNotEmpty,
        'Claude\'s page opens',
      );

      // The line drops, and the browser brings the page back here.
      book.down = true;
      String? shown;
      await tester.runAsync(() async {
        unawaited(_finish(window.opened.single).then((page) => shown = page));
      });
      await window.until(
        () => shown != null && find.text('Finishing…').evaluate().isNotEmpty,
        'the browser is answered, and the panel finishes',
      );
      expect(shown, contains('Signed in.'));
      expect(book.handings, isEmpty);

      // The person closes the panel, and the line comes back.
      await window.tap(find.text('Close'));
      expect(find.text('Add Claude Code account · book'), findsNothing);
      book.down = false;
      await tester.pump(AccountSignIn.lookEvery);
      await window.settle();
      await tester.pump(AccountSignIn.lookEvery);
      await window.settle();

      expect(book.handings, ['${book.redirect}?code=the-code&state=$_state']);
      expect(
        window.inRow('new-claude', 'new-claude@example.invalid'),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'an account is added here, named, moved, used for new agents, and removed',
    (tester) async {
      final studio = _Computer(
        'studio',
        claude: [
          _account('default', used: 73),
          _account('work', number: 1, name: 'Work', used: 4),
        ],
        port: 1,
      );
      final window = _Window(tester, [studio]);
      await window.show();
      await window.openAccounts();

      await window.add('claude', on: 'studio');
      // The login is on this computer and waits on its own port.
      expect(window.opened, [studio.pages.single]);
      expect(find.text('Use the account you want to add.'), findsOneWidget);
      studio.finished = true;
      await tester.pump(AccountSignIn.lookEvery);
      await window.settle();
      expect(window.inRow('new-claude', '12%'), findsOneWidget);

      await window.choose('new-claude', 'Account 2', 'Rename');
      await tester.enterText(
        find.byKey(const Key('account-rename-input')),
        'Lab',
      );
      await window.tap(find.text('Save'));
      expect(window.inRow('new-claude', 'Lab'), findsOneWidget);

      await window.drag('new-claude', over: 'work');
      expect(
        tester.getTopLeft(window.row('new-claude')).dy,
        lessThan(tester.getTopLeft(window.row('work')).dy),
      );
      expect(studio.claude.map((each) => each['id']), [
        'default',
        'new-claude',
        'work',
      ]);

      // From the status bar, new agents start on it.
      await window.leaveSettings();
      expect(window.onStrip('73%'), findsOneWidget);
      await window.useFromTheBar('Lab');
      expect(window.onStrip('12%'), findsOneWidget);
      await window.newAgent('First');
      expect(
        studio.started.single,
        containsPair('claudeHome', _home('new-claude')),
      );

      // Its folder is deleted: the next one is held, and nothing is started elsewhere.
      studio.change('new-claude', {'state': 'missing'});
      await window.newAgent('Second');
      final held = find.text(startGoneLine('Lab', 2));
      expect(held, findsOneWidget);
      expect(studio.started, hasLength(1));
      expect(window.onStrip('—'), findsOneWidget);
      expect(
        find.byTooltip("Claude Code\n${folderGoneLine('Lab', 2)}"),
        findsOneWidget,
      );

      // Another is picked, and what was typed starts on it.
      await window.useFromTheBar('Work');
      expect(window.onStrip('4%'), findsOneWidget);
      await window.startAgain();
      expect(studio.started, hasLength(2));
      expect(studio.started.last, containsPair('claudeHome', _home('work')));
      expect(studio.started.last, containsPair('prompt', 'Second'));

      await window.openAccounts();
      expect(window.inRow('new-claude', 'Folder not found'), findsOneWidget);
      await window.choose('new-claude', 'Lab', 'Remove…');
      await window.tap(find.widgetWithText(FilledButton, 'Remove'));
      expect(window.row('new-claude'), findsNothing);
      expect(studio.claude.map((each) => each['id']), ['default', 'work']);
    },
  );

  testWidgets(
    'an account of another computer is signed in to here from the status bar',
    (tester) async {
      final studio = _Computer(
        'studio',
        claude: [_account('default', used: 73)],
        port: 1,
      )..notHere.add({'key': 'team', 'number': 3, 'name': 'Team'});
      final window = _Window(tester, [studio]);
      await window.show();
      await window.tap(window.strip);
      final line = tester.getCenter(find.text('Sign in to Team on studio'));
      // A double click: the second comes once the menu has gone.
      await tester.tapAt(line);
      await tester.pump(const Duration(milliseconds: 50));
      await tester.tapAt(line);
      await window.settle();

      expect(find.byKey(const ValueKey('accounts-menu')), findsNothing);
      expect(find.byType(AccountsSection), findsOneWidget);
      expect(find.text('Sign in to Team · studio'), findsOneWidget);
      expect(find.text('Use Team.'), findsOneWidget);
      expect(studio.added, 1);
      expect(window.opened, [studio.pages.single]);

      studio.finished = true;
      await tester.pump(AccountSignIn.lookEvery);
      await window.settle();
      expect(find.text('Sign in to Team · studio'), findsNothing);
      expect(window.inRow('new-claude', 'Team'), findsOneWidget);
      expect(window.inRow('new-claude', '12%'), findsOneWidget);
      expect(find.text('Sign in to Team on studio'), findsNothing);

      // It was asked for once: the page opened again begins nothing.
      await window.tap(find.text('Usage'));
      await window.tap(find.text('Accounts').first);
      expect(find.byType(AccountsSection), findsOneWidget);
      await window.leaveSettings();
      await window.openAccounts();
      expect(studio.added, 1);
      expect(window.opened, hasLength(1));
      await window.leaveSettings();
      await window.useFromTheBar('Team');
      expect(window.onStrip('12%'), findsOneWidget);
    },
  );

  testWidgets(
    'new agents on another computer start on the account used there, and wait while its folder is gone',
    (tester) async {
      final studio = _Computer(
        'studio',
        claude: [_account('default', used: 73)],
      );
      final book = _Computer(
        'book',
        claude: [
          _account('book-default', used: 40),
          _account('work', number: 1, name: 'Work', used: 4),
          _account('lab', number: 2, name: 'Lab', used: 12),
        ],
      );
      final window = _Window(tester, [studio, book]);
      await window.show();

      await window.useElsewhere('work', 'Work');
      await window.newAgent('First', on: 'book');
      expect(book.started.single, containsPair('claudeHome', _home('work')));

      // Its folder is deleted: the next one is held, and nothing is started elsewhere.
      book.change('work', {'state': 'missing'});
      await window.newAgent('Second', on: 'book');
      expect(find.text(startGoneLine('Work', 1)), findsOneWidget);
      expect(book.started, hasLength(1));

      // Another is picked there, and what was typed starts on it.
      await window.useElsewhere('lab', 'Lab');
      await window.startAgain();
      expect(book.started, hasLength(2));
      expect(book.started.last, containsPair('claudeHome', _home('lab')));
      expect(book.started.last, containsPair('prompt', 'Second'));

      // This computer's own are as they were.
      expect(studio.started, isEmpty);
      expect(studio.inUse['claude'], 'default');
      expect(window.onStrip('73%'), findsOneWidget);
    },
  );

  testWidgets(
    'an agent at its limit goes on with another account, from its pane',
    (tester) async {
      final studio = _Computer(
        'studio',
        claude: [
          _account('default', used: 100),
          {..._empty('work'), 'key': 'work', 'number': 1, 'name': 'Work'},
        ],
      );
      final window = _Window(tester, [studio]);
      window.openAgent(studio);
      await window.frame(studio);
      await window.show();
      expect(find.byType(PaneNote), findsNothing);

      // Nobody is signed in to the other account yet.
      const choice = {
        'show': 'choice',
        'stop': 'a-stop',
        'from': 'default',
        'to': 'work',
      };
      await window.frame(studio, {...choice, 'why': 'signed_out'});
      expect(
        find.text('System default hit its limit · Sign in to Work on studio'),
        findsOneWidget,
      );
      expect(await window.isInNeedsYou(), isTrue);
      await window.tap(
        find.descendant(
          of: find.byType(PaneNote),
          matching: find.text('Sign in'),
        ),
      );
      expect(find.byType(AccountsSection), findsOneWidget);
      expect(window.row('work'), findsOneWidget);
      await window.leaveSettings();

      studio.change('work', {'state': 'in'});
      await window.frame(studio, choice);
      expect(find.text('System default hit its limit'), findsOneWidget);
      await window.tap(find.text('Switch to Work'));
      expect(studio.switches, [
        {'agentId': 'a1', 'stop': 'a-stop', 'action': 'switch', 'to': 'work'},
      ]);

      await window.frame(studio, {...choice, 'show': 'moving'}..remove('to'));
      expect(find.text('Switching to Work…'), findsOneWidget);
      expect(await window.isInNeedsYou(), isFalse);
      // It went through: its line goes, which asks nothing more (#5852). An older Harness's word for that is no line either.
      await window.frame(studio);
      expect(find.byType(PaneNote), findsNothing);
      await window.frame(studio, {...choice, 'show': 'moved'});
      expect(find.byType(PaneNote), findsNothing);
      // One that may not have gone on keeps its line until the agent's next turn.
      await window.frame(studio, {...choice, 'show': 'moved', 'why': 'unsure'});
      expect(
        find.text('Switched to Work. Check that it went on.'),
        findsOneWidget,
      );
      await window.frame(studio);
      expect(find.byType(PaneNote), findsNothing);
      expect(studio.switches, hasLength(1));
    },
  );

  testWidgets(
    'an agent at its limit with no other account calls its person once, and goes on where one is added',
    (tester) async {
      final studio = _Computer(
        'studio',
        claude: [_account('default', used: 100)],
      );
      final window = _Window(tester, [studio]);
      final alerts = <String>{};
      window.app.agentUnread.addListener(() {
        alerts.addAll([?window.app.agentUnread.readTokenFor('studio', 'a1')]);
      });
      window.openAgent(studio);
      await window.frame(studio);
      await window.show();

      const alone = {'show': 'choice', 'stop': 'a-stop', 'from': 'default'};
      await window.frame(studio, alone);
      expect(find.text('Claude Code hit its limit'), findsOneWidget);
      expect(find.text('System default hit its limit'), findsNothing);
      expect(find.textContaining('Switch'), findsNothing);
      expect(
        await window.isInNeedsYou('Claude Code hit its limit · studio'),
        isTrue,
      );

      // The person adds one while it shows: it is the same limit, with a way on. And the other way round.
      studio.claude.add(_account('work', number: 1, name: 'Work'));
      await window.frame(studio, {...alone, 'to': 'work'});
      expect(find.text('System default hit its limit'), findsOneWidget);
      expect(find.text('Switch to Work'), findsOneWidget);
      expect(
        await window.isInNeedsYou('System default hit its limit · studio'),
        isTrue,
      );
      await window.frame(studio, alone);
      expect(find.text('Claude Code hit its limit'), findsOneWidget);
      expect(find.text('Switch to Work'), findsNothing);
      expect(alerts, hasLength(1));

      // Claude Code's own menu is open for a while.
      await window.menu(studio, open: true);
      expect(find.text('Wait'), findsOneWidget);
      expect(find.text('Not now'), findsNothing);
      await window.menu(studio, open: false);
      expect(find.text('Wait'), findsNothing);
      expect(alerts, hasLength(1));

      await window.tap(find.text('Not now'));
      expect(studio.switches, [
        {'agentId': 'a1', 'stop': 'a-stop', 'action': 'dismiss'},
      ]);
      await window.frame(studio);
      expect(find.byType(PaneNote), findsNothing);
      expect(await window.isInNeedsYou(), isFalse);
      expect(alerts, hasLength(1));
    },
  );

  for (final (what, other, hasMenu, button, after) in [
    (
      'switched to another account',
      true,
      false,
      'Switch to Work',
      const [
        {'show': 'moving', 'stop': 'a-stop', 'from': 'default'},
        {'show': 'moved', 'stop': 'a-stop', 'from': 'default', 'to': 'work'},
      ],
    ),
    ('left to wait with one account', false, true, 'Wait', const <_Json>[]),
    ('dismissed with one account', false, false, 'Not now', const <_Json>[]),
  ]) {
    testWidgets(
      'an agent at its limit is no finished one, and its next turn is: $what',
      (tester) async {
        final studio = _Computer(
          'studio',
          claude: [
            _account('default', used: 100),
            if (other) _account('work', number: 1, name: 'Work'),
          ],
        );
        final window = _Window(tester, [studio]);
        window.openAgent(studio);
        await window.frame(studio);
        await window.show();

        await window.turn(
          studio,
          'refused',
          limit: {
            'show': 'choice',
            'stop': 'a-stop',
            'from': 'default',
            if (other) 'to': 'work',
          },
        );
        final name = other ? 'System default' : 'Claude Code';
        expect(await window.notifications(), [
          'Fix the login, Needs you, $name hit its limit · studio',
        ]);

        if (hasMenu) await window.menu(studio, open: true);
        await window.tap(find.text(button));
        expect(studio.switches, hasLength(1));
        if (hasMenu) await window.menu(studio, open: false);
        for (final state in after) {
          await window.frame(studio, state);
          expect(await window.notifications(), isEmpty);
        }
        await window.frame(studio);
        expect(await window.notifications(), isEmpty);

        await window.turn(studio, 'done');
        expect(await window.notifications(), ['Fix the login, Done, studio']);
      },
    );
  }

  group('a press on the limit line, its pane just added to the tab,', () {
    const choice = {
      'show': 'choice',
      'stop': 'a-stop',
      'from': 'default',
      'to': 'work',
    };
    final none = {...choice, 'show': 'none', 'to': 'default'};

    /// Presses [label] on the first frame that draws it, has [next] come, and lets go: before that is drawn, or after.
    /// [menu]: whether Claude Code's own menu is open in the pane, at the press and then.
    Future<List<_Json>> press(
      WidgetTester tester,
      String label, {
      required _Json on,
      required _Json next,
      required bool drawn,
      (bool, bool) menuOpen = (false, false),
    }) async {
      final studio = _Computer(
        'studio',
        claude: [
          _account('default', used: 100),
          _account('work', number: 1, name: 'Work'),
        ],
      );
      final window = _Window(tester, [studio]);
      Future<void> says(_Json state) =>
          window.app.handleEventForTest('studio', {
            'type': 'agent_synced',
            'payload': {
              'agent': {
                'id': 'a1',
                'name': 'Fix the login',
                'engine': 'claude',
                'terminal': {'available': true},
                'accountState': state,
              },
            },
          });
      await window.show();
      window.openAgent(studio);
      await says(on);
      if (menuOpen.$1) await window.menu(studio, open: true, settles: false);
      await tester.pump();
      final press = await tester.startGesture(
        tester.getCenter(find.text(label)),
        kind: PointerDeviceKind.mouse,
      );
      await says(next);
      if (menuOpen.$1 != menuOpen.$2) {
        await window.menu(studio, open: menuOpen.$2, settles: false);
      }
      if (drawn) await tester.pump();
      await press.up();
      await window.settle();
      return studio.switches;
    }

    testWidgets('does what its button said, whatever took its place', (
      tester,
    ) async {
      expect(
        await press(tester, 'Not now', on: none, next: choice, drawn: true),
        [
          {'agentId': 'a1', 'stop': 'a-stop', 'action': 'dismiss'},
        ],
      );
    });

    for (final drawn in [false, true]) {
      final when = drawn ? 'and is drawn before' : 'just before';
      testWidgets(
        "leaves Claude Code's menu that opens $when the release as it is",
        (tester) async {
          expect(
            await press(
              tester,
              'Not now',
              on: choice,
              next: choice,
              drawn: drawn,
              menuOpen: (false, true),
            ),
            [
              {'agentId': 'a1', 'stop': 'a-stop', 'action': 'dismiss'},
            ],
          );
        },
      );

      testWidgets(
        'still waits by the rows it saw where that menu closes $when the release',
        (tester) async {
          expect(
            await press(
              tester,
              'Wait',
              on: choice,
              next: choice,
              drawn: drawn,
              menuOpen: (true, false),
            ),
            [
              {
                'agentId': 'a1',
                'stop': 'a-stop',
                'action': 'wait',
                'menu': _menu,
              },
            ],
          );
        },
      );
    }

    testWidgets('does nothing once its button is gone', (tester) async {
      expect(
        await press(
          tester,
          'Switch to Work',
          on: choice,
          next: none,
          drawn: true,
        ),
        isEmpty,
      );
    });

    for (final (commands, drawn) in [
      (0, false),
      (0, true),
      (1, false),
      (1, true),
    ]) {
      testWidgets(
        'is taken as the line only counts anew, for the $commands commands it said${drawn ? ', also with the new count on it at the release' : ''}',
        (tester) async {
          expect(
            await press(
              tester,
              'Switch to Work',
              on: {...choice, 'commands': commands},
              next: {...choice, 'commands': 2},
              drawn: drawn,
            ),
            // Not that all of them may end, which it did not say.
            [
              {
                'agentId': 'a1',
                'stop': 'a-stop',
                'action': 'switch',
                'to': 'work',
                if (commands > 0) 'mayEnd': commands,
              },
            ],
          );
        },
      );
    }
  });

  for (final same in [false, true]) {
    testWidgets(
      'at a limit, the account of another computer is signed in to from the pane${same ? ', or found on the page where two have its name' : ''}',
      (tester) async {
        const state = {
          'show': 'choice',
          'stop': 'a-stop',
          'why': 'signed_out',
          'from': 'default',
        };
        final studio =
            _Computer(
                'studio',
                claude: [_account('default', used: 100)],
                port: 1,
              )
              ..notHere.addAll([
                {'key': 'lab', 'number': 2, 'name': 'Lab'},
                {'key': 'team', 'number': 3, 'name': 'Team'},
                if (same) {'key': 'other', 'number': 4, 'name': 'Team'},
              ])
              ..choices.add({
                'agentId': 'a1',
                'state': state,
                'from': 'System default',
                'to': 'Team',
                'codex': false,
              });
        final window = _Window(tester, [studio]);
        window.openAgent(studio);
        await window.frame(studio, state);
        await window.show();
        expect(
          find.text('System default hit its limit · Sign in to Team on studio'),
          findsOneWidget,
        );
        await window.tap(
          find.descendant(
            of: find.byType(PaneNote),
            matching: find.text('Sign in'),
          ),
        );
        expect(find.byType(AccountsSection), findsOneWidget);
        expect(
          find.text('Sign in to Team · studio'),
          same ? findsNothing : findsOneWidget,
        );
        expect(studio.added, same ? 0 : 1);
      },
    );
  }

  group(
    'at a limit, `Sign in` to an account its computer was not told of yet',
    () {
      const team = {'key': 'team', 'number': 3, 'name': 'Team'};
      final panel = find.text('Sign in to Team · studio');

      /// The window, its list read before the other computer told of Team, and an agent at its limit that is offered it.
      Future<(_Window, _Computer)> atItsLimit(WidgetTester tester) async {
        const state = {
          'show': 'choice',
          'stop': 'a-stop',
          'why': 'signed_out',
          'from': 'default',
        };
        final studio =
            _Computer(
                'studio',
                claude: [_account('default', used: 100)],
                port: 1,
              )
              ..choices.add({
                'agentId': 'a1',
                'state': state,
                'from': 'System default',
                'to': 'Team',
                'codex': false,
              });
        final window = _Window(tester, [studio]);
        window.openAgent(studio);
        await window.frame(studio, state);
        await window.show();
        expect(window.app.accounts.of('studio'), isNotEmpty);
        return (window, studio);
      }

      Future<void> signIn(_Window window) => window.tap(
        find.descendant(
          of: find.byType(PaneNote),
          matching: find.text('Sign in'),
        ),
      );

      testWidgets('begins there, as that list is read again', (tester) async {
        final (window, studio) = await atItsLimit(tester);
        studio.notHere.add(team);
        await signIn(window);
        expect(find.byType(AccountsSection), findsOneWidget);
        expect(panel, findsOneWidget);
        expect(studio.added, 1);
      });

      testWidgets('opens the page at once, and begins as the list comes', (
        tester,
      ) async {
        final (window, studio) = await atItsLimit(tester);
        // One from before it was told is still on its way.
        final reading = studio.reading = Completer();
        unawaited(window.app.accounts.refresh('studio'));
        studio.notHere.add(team);
        await signIn(window);
        expect(find.byType(AccountsSection), findsOneWidget);
        expect(panel, findsNothing);

        reading.complete();
        await window.settle();
        expect(panel, findsOneWidget);
        expect(studio.added, 1);
      });

      testWidgets('waits while the list comes without it, and begins once', (
        tester,
      ) async {
        final (window, studio) = await atItsLimit(tester);
        await signIn(window);
        expect(find.byType(AccountsSection), findsOneWidget);
        expect(panel, findsNothing);
        expect(studio.added, 0);

        studio.notHere.add(team);
        unawaited(window.app.accounts.refresh('studio'));
        await window.settle();
        expect(panel, findsOneWidget);

        await window.tap(find.text('Cancel'));
        unawaited(window.app.accounts.refresh('studio'));
        await window.settle();
        expect(find.byType(AccountsSection), findsOneWidget);
        expect(panel, findsNothing);
        expect(studio.added, 1);

        // Asked for again from the pane, it is in a new folder: the computer takes the one that was left away.
        await window.leaveSettings();
        await signIn(window);
        expect(panel, findsOneWidget);
        expect(studio.added, 2);
      });

      for (final (what, act) in <(String, Future<void> Function(_Window))>[
        (
          'went to another page and back',
          (window) async {
            await window.tap(find.text('Notifications').first);
            await window.tap(find.text('Accounts').first);
          },
        ),
        // Its page is there still, fading.
        (
          'closed Settings',
          (window) => window.tester.sendKeyEvent(LogicalKeyboardKey.escape),
        ),
        (
          'pressed something else',
          (window) async {
            await window.tap(find.byTooltip('Refresh System default').first);
          },
        ),
        (
          'typed in the search',
          (window) async {
            await window.tester.sendKeyEvent(LogicalKeyboardKey.keyU);
            await window.settle();
          },
        ),
        (
          'went on past the limit',
          (window) => window.frame(window.computers[0]),
        ),
      ]) {
        testWidgets('begins nothing once the person $what', (tester) async {
          final (window, studio) = await atItsLimit(tester);
          await signIn(window);
          await act(window);
          studio.notHere.add(team);
          unawaited(window.app.accounts.refresh('studio'));
          await window.settle();
          expect(panel, findsNothing);
          expect(studio.added, 0);
        });
      }
    },
  );

  testWidgets(
    'a pane goes on with another account from its model chip, and new agents from Models',
    (tester) async {
      final own = accountId('claude', 'default');
      final studio = _Computer(
        'studio',
        claude: [
          _account(own, used: 73),
          _account('work', number: 1, name: 'Work', used: 4),
        ],
      );
      final window = _Window(tester, [studio]);
      window.app.machineStates['studio']!.localEndpoint = LocalCliEndpoint(
        computerId: 'studio',
        wsUri: Uri.parse('ws://fixture.invalid'),
        protocolVersion: 1,
        terminalProtocolVersion: 3,
      );
      window.openAgent(studio);
      await window.frame(studio);
      await window.show();
      final row = find.byKey(const ValueKey('model:account:claude:work'));
      Finder button(String label) => find.descendant(
        of: find.byKey(const ValueKey('swarm-search-resource-actions')),
        matching: find.text(label),
      );

      await window.tap(
        find.byKey(const ValueKey(('pane-model', 'studio', 'a1'))),
      );
      expect(find.text('pane: Fix the login · Claude Code'), findsOneWidget);
      expect(
        find.descendant(
          of: find.byKey(ValueKey('model:account:claude:$own')),
          matching: find.text('●'),
        ),
        findsOneWidget,
      );
      await window.tap(row);
      await window.tap(button('Switch this pane'));
      expect(row, findsNothing);
      expect(studio.switches, [
        {'agentId': 'a1', 'to': 'work'},
      ]);
      final move = {'from': own, 'to': 'work'};
      await window.frame(studio, {...move, 'show': 'waiting'});
      expect(find.text('Switches to Work when this turn ends'), findsOneWidget);
      await window.frame(studio, {...move, 'show': 'moving'});
      expect(find.text('Switching to Work…'), findsOneWidget);
      // It went through, and its line goes (#5852).
      await window.frame(studio);
      expect(find.byType(PaneNote), findsNothing);
      await window.frame(studio, {...move, 'show': 'moved'});
      expect(find.byType(PaneNote), findsNothing);

      // New agents still start where they did: that is for Models alone, which leaves the pane as it is.
      expect(window.onStrip('73%'), findsOneWidget);
      await chord(tester, LogicalKeyboardKey.keyP);
      await window.settle();
      await window.tap(find.byKey(const ValueKey('search-category-Models')));
      expect(find.text('New agents · studio'), findsOneWidget);
      await window.tap(row);
      await window.tap(button('Use'));
      for (var i = 0; i < 2 && row.evaluate().isNotEmpty; i++) {
        await tester.sendKeyEvent(LogicalKeyboardKey.escape);
        await window.settle();
      }
      expect(window.onStrip('4%'), findsOneWidget);
      expect(studio.switches, hasLength(1));
      await window.newAgent('Try the other one');
      expect(studio.started.single['claudeHome'], _home('work'));
    },
  );

  for (final native in [false, true]) {
    testWidgets(
      'a start that is held for a gone folder has the ${native ? 'Mac\'s ' : ''}status bar and the page say so, before the list is read',
      (tester) async {
        final studio = _Computer(
          'studio',
          claude: [
            _account('default', used: 73),
            _account('work', number: 1, name: 'Work', used: 61),
          ],
        )..inUse['claude'] = 'work';
        final window = _Window(tester, [studio]);
        await window.show(native: native);
        void barSays(String figure, String detail) => native
            ? expect(window.nativeUsage, startsWith('Claude Code\n$detail'))
            : expect(window.onStrip(figure), findsOneWidget);
        barSays('61%', 'Work — 61% used');

        studio
          ..change('work', {'state': 'missing'})
          ..reading = Completer();
        await window.newAgent('First');
        expect(find.text(startGoneLine('Work', 1)), findsOneWidget);
        barSays('—', folderGoneLine('Work', 1));
        await window.openAccounts();
        expect(window.inRow('work', 'Folder not found'), findsOneWidget);

        studio.reading!.complete();
        await window.settle();
        expect(window.inRow('work', 'Folder not found'), findsOneWidget);
        await window.leaveSettings();
        barSays('—', folderGoneLine('Work', 1));
      },
    );
  }

  for (final spoken in [false, true]) {
    final how = spoken ? 'spoken into a dial' : 'typed at ⌘B';

    /// Two accounts, the one in use gone, and a project with an agent in it.
    Future<(_Window, _Computer)> gone(WidgetTester tester) async {
      final studio = _Computer(
        'studio',
        claude: [
          _account('default', used: 73),
          _account('work', number: 1, name: 'Work', used: 4),
        ],
      )..inUse['claude'] = 'work';
      studio.change('work', {'state': 'missing'});
      final window = _Window(tester, [studio]);
      window.app.stateOf('studio')!
        ..agents = const [
          Agent(
            id: 'a0',
            name: 'Before',
            engine: 'claude',
            terminalAvailable: true,
          ),
        ]
        ..localProjects = const {
          'a0': AgentProject(name: 'project', cwd: '/made/up/project'),
        };
      await window.app.addAgentToSwarm('studio', 'a0');
      await window.show();
      return (window, studio);
    }

    testWidgets(
      'a task $how whose start is held is in New Harness with its line, and starts from there',
      (tester) async {
        final (window, studio) = await gone(tester);
        await window.task('Plot signups by week', spoken: spoken);
        expect(studio.started, isEmpty);
        expect(window.box, findsOneWidget);
        expect(window.boxTask, 'Plot signups by week');
        expect(find.text(startGoneLine('Work', 1)), findsOneWidget);

        studio.change('work', {'state': 'in'});
        await window.startAgain();
        expect(
          studio.started.single,
          containsPair('claudeHome', _home('work')),
        );
        expect(
          studio.started.single,
          containsPair('prompt', 'Plot signups by week'),
        );
        expect(studio.started.single, containsPair('cwd', '/made/up/project'));
      },
    );

    testWidgets(
      'a task $how that is held waits for what the person has open meanwhile',
      (tester) async {
        final (window, studio) = await gone(tester);
        studio.thinking = Completer();
        await window.task('Plot signups by week', spoken: spoken);
        expect(window.box, findsNothing);
        // A New Harness of their own, with words in it.
        await chord(tester, LogicalKeyboardKey.keyN);
        await window.settle();
        await tester.enterText(
          find.byKey(const ValueKey('new-harness-task')),
          'Something else',
        );
        studio.thinking!.complete();
        await window.settle();
        expect(window.boxTask, 'Something else');
        expect(find.text(startGoneLine('Work', 1)), findsOneWidget);
        await tester.sendKeyEvent(LogicalKeyboardKey.escape);
        await window.settle();
        expect(window.boxTask, 'Plot signups by week');

        // Closed, it is over.
        await tester.sendKeyEvent(LogicalKeyboardKey.escape);
        await window.settle();
        expect(window.box, findsNothing);

        // Nor over a dialog.
        studio.thinking = Completer();
        await window.task('Count them too', spoken: spoken);
        await chord(tester, LogicalKeyboardKey.keyB);
        await window.settle();
        studio.thinking!.complete();
        await window.settle();
        expect(window.palette, findsOneWidget);
        expect(window.box, findsNothing);
        await tester.sendKeyEvent(LogicalKeyboardKey.escape);
        await window.settle();
        expect(window.boxTask, 'Count them too');
        expect(studio.started, isEmpty);
      },
    );
  }

  // An account's one figure is its week, however full its 5-hour window is (#6267). Set HARNESS_USAGE_CAPTURE_DIR to a
  // folder to write what it draws.
  testWidgets(
    "an account's figure is its week, on the status bar and in Settings ▸ Accounts",
    (tester) async {
      final pictures = Platform.environment['HARNESS_USAGE_CAPTURE_DIR'];
      if (pictures != null) {
        await tester.runAsync(() => loadCaptureFonts(pictures));
      }
      final now = DateTime.now();
      int at(Duration later) => now.add(later).millisecondsSinceEpoch;
      final studio = _Computer(
        'studio',
        claude: [
          _account(
            'default',
            usage: [
              {
                'window': 'five_hour',
                'usedPercent': 90,
                'resetsAt': at(const Duration(minutes: 21, seconds: 30)),
                'at': at(Duration.zero),
              },
              {
                'window': 'seven_day',
                'usedPercent': 8,
                'resetsAt': at(const Duration(days: 3, hours: 9, minutes: 30)),
                'at': at(Duration.zero),
              },
            ],
          ),
        ],
      );
      final window = _Window(tester, [studio]);
      await window.show();
      expect(window.onStrip('8%'), findsOneWidget);
      expect(window.onStrip('90%'), findsNothing);
      // Its tooltip heads with the same week, as what is used.
      expect(
        find.byWidgetPredicate(
          (widget) =>
              widget is Tooltip &&
              (widget.message ?? '').startsWith(
                'Claude Code\nSystem default\n8% used · resets in 3d 9h',
              ),
        ),
        findsOneWidget,
      );
      await captureWindow(tester, pictures, 'desktop-status-bar');

      await window.openAccounts();
      expect(
        window.inRow('default', '8% used · resets in 3d 9h'),
        findsOneWidget,
      );
      expect(window.inRow('default', '90%'), findsNothing);
      await captureWindow(tester, pictures, 'desktop-settings-accounts');
    },
  );

  // A spent 5-hour window stops the account though its week is low (#6267), before any agent has stopped at it: the status
  // bar says Limited in place of the figure, and Settings ▸ Accounts says when it resets in red, over the week's bar. Set
  // HARNESS_USAGE_CAPTURE_DIR to a folder to write what it draws.
  testWidgets(
    'a spent 5-hour window says Limited on the status bar and in Settings ▸ Accounts',
    (tester) async {
      final pictures = Platform.environment['HARNESS_USAGE_CAPTURE_DIR'];
      if (pictures != null) {
        await tester.runAsync(() => loadCaptureFonts(pictures));
      }
      final now = DateTime.now();
      int at(Duration later) => now.add(later).millisecondsSinceEpoch;
      const resets = Duration(minutes: 21, seconds: 30);
      final studio = _Computer(
        'studio',
        claude: [
          _account(
            'default',
            usage: [
              {
                'window': 'five_hour',
                'usedPercent': 100,
                'resetsAt': at(resets),
                'at': at(Duration.zero),
              },
              {
                'window': 'seven_day',
                'usedPercent': 8,
                'resetsAt': at(const Duration(days: 3, hours: 9, minutes: 30)),
                'at': at(Duration.zero),
              },
            ],
          ),
        ],
      );
      final window = _Window(tester, [studio]);
      await window.show();
      expect(window.onStrip('Limited'), findsOneWidget);
      expect(window.onStrip('8%'), findsNothing);
      // Its tooltip stays as it is.
      expect(
        find.byWidgetPredicate(
          (widget) =>
              widget is Tooltip &&
              (widget.message ?? '').startsWith(
                'Claude Code\nSystem default\nLimited · resets in 21m',
              ),
        ),
        findsOneWidget,
      );
      await captureWindow(tester, pictures, 'desktop-status-bar-limited');

      await window.openAccounts();
      final line = window.inRow('default', 'Limited · resets in 21m');
      expect(line, findsOneWidget);
      expect(
        tester.widget<Text>(line).style?.color,
        grid.AppPalette.usageCritical,
      );
      expect(
        find.descendant(
          of: window.row('default'),
          matching: find.byWidgetPredicate(
            (widget) => widget is UsageBar && widget.share == .08,
          ),
        ),
        findsOneWidget,
      );
      await captureWindow(
        tester,
        pictures,
        'desktop-settings-accounts-limited',
      );
    },
  );
}
