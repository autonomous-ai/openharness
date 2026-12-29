/// History and Cmd-P name a Claude Code or Codex agent's account as the account list does, never by an email (#5901), and
/// only when it is an added one: System default, and an account that was removed, go unnamed (#6156).
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/app_state.dart';
import 'package:harness/state/swarm.dart';
import 'package:harness/state/swarm_navigation.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/usage/usage_account_key.dart';
import 'package:harness/ws/local_cli_discovery.dart';
import 'package:harness/ws/ws_conn.dart';

import 'swarm_interactions_test.dart' show chord;

typedef _Json = Map<String, dynamic>;

const _channel = MethodChannel('harness/swarm_tabs');

/// The folder of [name]'s account; System default has none.
String _folder(String name) => '/made/up/$name';

_Json _account(
  String folder, {
  String engine = 'claude',
  int? number,
  String? name,
}) => {
  'id': accountId(engine, folder == 'default' ? folder : _folder(folder)),
  'key': '$engine-$folder',
  'number': number,
  'name': name,
  'email': '$folder@example.invalid',
  'state': 'in',
};

/// A computer's accounts service and its agents.
class _Computer extends WsConn {
  _Computer(String id, this.claude, [this.codex = const []])
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: id,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  final List<_Json> claude, codex;
  final agents = <String, _Json>{};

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
    if (type == 'agents_list') return {'agents': agents.values.toList()};
    if (type == 'terminal_capabilities') {
      return {
        'protocolVersion': TerminalSession.protocolVersion,
        'backend': 'tmux',
        'available': true,
      };
    }
    if (type != 'accounts_list' || payload.containsKey('agentId')) {
      return const {};
    }
    return {
      'engines': [
        for (final (engine, accounts) in [('claude', claude), ('codex', codex)])
          if (accounts.isNotEmpty)
            {
              'engine': engine,
              'newAgents': accounts.first['id'],
              'accounts': [
                for (final each in accounts)
                  {...each, 'inUse': each == accounts.first},
              ],
            },
      ],
    };
  }
}

class _Window {
  _Window(this.tester, this.computers) {
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      connectionForTest: (id) =>
          computers.firstWhere((each) => each.machineId == id),
    )..hasNavigationRail = false;
    addTearDown(app.dispose);
    for (final computer in computers) {
      final machine = Machine(
        machineId: computer.machineId,
        name: computer.machineId == 'studio' ? 'MacStudio' : 'MacBook',
        authMode: MachineAuthMode.remote,
        status: 'online',
      );
      app.machines.add(machine);
      app.machineStates[computer.machineId] = MachineState(machine)
        ..nodeOnline = true
        ..localEndpoint = computer == computers.first
            ? LocalCliEndpoint(
                computerId: computer.machineId,
                wsUri: Uri.parse('ws://fixture.invalid'),
                protocolVersion: 1,
                terminalProtocolVersion: 3,
              )
            : null
        ..agentLoadStatus = AgentLoadStatus.loaded
        ..connectionStatus = ConnectionStatus.connected;
    }
  }

  final WidgetTester tester;
  final List<_Computer> computers;
  late final AppNotifier app;

  /// A pane with the agent [id] of [on] in it, in the folder of [account] (none for System default). [gridModel]: the
  /// model it runs on that is no account's.
  Future<void> openAgent(
    _Computer on,
    String id, {
    String? account,
    String engine = 'claude',
    String? gridModel,
  }) async {
    final pane = app.adoptSessionForTest(
      TerminalSession(
          machineId: on.machineId,
          agentId: id,
          agentName: 'Builder $id',
          engineId: engine,
          send: (_, _) async => true,
          sendBinary: (_) async => true,
        )
        ..status = TerminalSessionStatus.controlling
        ..streamId = 'stream-$id',
    );
    final agent = on.agents[id] = {
      'id': id,
      'name': 'Builder $id',
      'engine': engine,
      'terminal': {'available': true},
      if (account != null) '${engine}Home': _folder(account),
      if (gridModel != null) 'grid': {'model': gridModel},
    };
    await app.handleEventForTest(on.machineId, {
      'type': 'agent_synced',
      'payload': {'agent': agent},
    });
    app.focusPane(pane.id);
    await settle();
  }

  Future<void> show() async {
    tester.view
      ..devicePixelRatio = 1
      ..physicalSize = const Size(1280, 900);
    addTearDown(tester.view.reset);
    addTearDown(() => tester.pumpWidget(const SizedBox()));
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(_channel, (_) async => true);
    addTearDown(() => messenger.setMockMethodCallHandler(_channel, null));
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        home: SwarmScreen(notifier: app, nativeTabs: true),
      ),
    );
    // As the app reads them when a computer connects.
    unawaited(app.accounts.refreshAll());
    await settle();
  }

  Future<void> settle() async {
    for (var i = 0; i < 12; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
  }

  /// Opens History as the Mac's menu does: its answer comes once History closes.
  Future<void> openHistory() async {
    unawaited(
      tester.binding.defaultBinaryMessenger.handlePlatformMessage(
        _channel.name,
        const StandardMethodCodec().encodeMethodCall(
          const MethodCall('showHistory'),
        ),
        (_) {},
      ),
    );
    await settle();
  }

  Future<void> closeHistory() async {
    await tester.tap(find.byTooltip('Close'));
    await settle();
  }

  /// Opens Cmd-P by its keys.
  Future<void> openPicker() async {
    await chord(tester, LogicalKeyboardKey.keyP);
    await settle();
  }

  /// Types [query] in the search that is open.
  Future<void> search(String query) async {
    await tester.enterText(find.byType(TextField).last, query);
    await settle();
  }

  /// The row of the agent [id] on [on], in History or Cmd-P.
  Finder line(_Computer on, String id) => find.byKey(
    ValueKey('swarm-search-line:${agentDestinationId(on.machineId, id)}'),
  );

  /// The Recently closed row of the agent [id].
  Finder closedLine(String id) {
    final entry = app.closedHistory.whereType<ClosedAgent>().singleWhere(
      (each) => each.agentId == id,
    );
    return find.byKey(ValueKey('swarm-search-line:${entry.historyId}'));
  }

  String row(_Computer on, String id) => _words(line(on, id));

  String closedRow(String id) => _words(closedLine(id));

  String _words(Finder line) {
    expect(line, findsOneWidget);
    return [
      for (final text in tester.widgetList<RichText>(
        find.descendant(of: line, matching: find.byType(RichText)),
      ))
        text.text.toPlainText(),
    ].join('\n');
  }

  /// What a screen reader says of [line].
  String said(Finder line) {
    final labels = <String>[];
    bool visit(SemanticsNode node) {
      labels.add(node.label);
      node.visitChildren(visit);
      return true;
    }

    visit(tester.getSemantics(line));
    return labels.join('\n');
  }

  /// Closes the pane of the agent [id], as its close button does.
  Future<void> closeAgent(String id) async {
    await app.closePane(app.panes.singleWhere((each) => each.agentId == id).id);
    await settle();
  }
}

void main() {
  testWidgets(
    'History names an agent\'s account only when it is an added one',
    (tester) async {
      final semantics = tester.ensureSemantics();
      final studio = _Computer('studio', [
        _account('default', name: 'Personal'),
        _account('work', number: 1, name: 'Work'),
        _account('mail', number: 2, name: 'me@example.invalid'),
      ]);
      final book = _Computer('book', [_account('default')]);
      final window = _Window(tester, [studio, book]);
      await window.show();
      await window.openAgent(studio, 'work', account: 'work');
      await window.openAgent(studio, 'own');
      await window.openAgent(studio, 'mail', account: 'mail');
      await window.openAgent(book, 'alone');

      await window.openHistory();
      expect(window.row(studio, 'work'), endsWith('MacStudio · Work'));
      expect(
        window.said(window.line(studio, 'work')),
        contains('MacStudio · Work'),
      );
      // On System default: nothing after its computer, and no dot left.
      expect(window.row(studio, 'own'), endsWith('MacStudio'));
      final own = window.said(window.line(studio, 'own'));
      expect(own, contains('MacStudio'));
      expect(own, isNot(contains('System default')));
      expect(own, isNot(contains('MacStudio ·')));
      // Never the email its name is.
      expect(window.row(studio, 'mail'), endsWith('MacStudio · Account 2'));
      expect(window.row(studio, 'mail'), isNot(contains('@')));
      // One account of that engine there: no account at all.
      expect(window.row(book, 'alone'), endsWith('MacBook'));
      expect(window.row(book, 'alone'), isNot(contains('System default')));

      // Searching the account's name finds the row.
      await window.search('Work');
      expect(window.row(studio, 'work'), endsWith('MacStudio · Work'));
      expect(window.line(studio, 'own'), findsNothing);
      // No row names System default, so its name finds none.
      await window.search('System default');
      expect(window.line(studio, 'own'), findsNothing);
      expect(window.line(studio, 'work'), findsNothing);
      await window.closeHistory();

      // Work is removed: its agent goes back to System default (#5895).
      studio.claude.removeAt(1);
      await window.app.accounts.refresh('studio');
      await window.settle();
      await window.openHistory();
      expect(window.row(studio, 'work'), endsWith('MacStudio'));
      expect(tester.takeException(), isNull);
      semantics.dispose();
    },
  );

  testWidgets('Cmd-P names an agent\'s account only when it is an added one', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    final studio = _Computer('studio', [
      _account('default', name: 'Personal'),
      _account('work', number: 1, name: 'Work'),
    ]);
    final window = _Window(tester, [studio]);
    await window.show();
    await window.openAgent(studio, 'work', account: 'work');
    await window.openAgent(studio, 'own');
    await window.openAgent(studio, 'removed', account: 'gone');

    await window.openPicker();
    expect(window.row(studio, 'work'), contains('MacStudio · Work'));
    expect(
      window.said(window.line(studio, 'work')),
      contains('MacStudio · Work'),
    );
    // On System default, or on an account that was removed: nothing after its computer, and no dot left.
    for (final id in ['own', 'removed']) {
      for (final words in [
        window.row(studio, id),
        window.said(window.line(studio, id)),
      ]) {
        expect(words, contains('MacStudio'), reason: id);
        expect(words, isNot(contains('MacStudio ·')), reason: id);
        expect(words, isNot(contains('System default')), reason: id);
      }
    }

    // Searching an added account's name finds its agents, System default's none.
    await window.search('Work');
    expect(window.line(studio, 'work'), findsOneWidget);
    expect(window.line(studio, 'own'), findsNothing);
    await window.search('System default');
    for (final id in ['work', 'own', 'removed']) {
      expect(window.line(studio, id), findsNothing, reason: id);
    }
    expect(tester.takeException(), isNull);
    semantics.dispose();
  });

  testWidgets(
    'A Codex agent is named by its own folder, one on a grid model by none',
    (tester) async {
      final studio = _Computer(
        'studio',
        [_account('default'), _account('work', number: 1, name: 'Work')],
        [
          _account('default', engine: 'codex'),
          _account('team', engine: 'codex', number: 1, name: 'Team'),
        ],
      );
      final window = _Window(tester, [studio]);
      await window.show();
      await window.openAgent(studio, 'codex', account: 'team', engine: 'codex');
      await window.openAgent(
        studio,
        'grid',
        account: 'work',
        gridModel: 'Qwen',
      );

      await window.openHistory();
      expect(window.row(studio, 'codex'), endsWith('MacStudio · Team'));
      // It runs on no account, as the footer says none (WorkspacePaneAccount).
      expect(window.row(studio, 'grid'), endsWith('MacStudio'));
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets('An open History names an account by its new name', (
    tester,
  ) async {
    final studio = _Computer('studio', [
      _account('default'),
      _account('work', number: 1, name: 'Work'),
    ]);
    final window = _Window(tester, [studio]);
    await window.show();
    await window.openAgent(studio, 'work', account: 'work');
    await window.openHistory();
    expect(window.row(studio, 'work'), endsWith('MacStudio · Work'));

    // Renamed, on another computer say, while History is open.
    studio.claude[1] = _account('work', number: 1, name: 'Client');
    await window.app.accounts.refresh('studio');
    await window.settle();
    expect(window.row(studio, 'work'), endsWith('MacStudio · Client'));
    expect(tester.takeException(), isNull);
  });

  testWidgets(
    'A Recently closed agent names an added account while its computer knows it',
    (tester) async {
      final semantics = tester.ensureSemantics();
      final studio = _Computer('studio', [
        _account('default'),
        _account('work', number: 1, name: 'Work'),
      ]);
      final window = _Window(tester, [studio]);
      await window.show();
      await window.openAgent(studio, 'work', account: 'work');
      await window.openAgent(studio, 'gone', account: 'work');
      await window.openAgent(studio, 'own');
      await window.openAgent(studio, 'stays');
      await window.closeAgent('work');
      await window.closeAgent('gone');
      await window.closeAgent('own');
      // Deleted on its computer: nothing tells its account any more.
      studio.agents.remove('gone');
      await window.app.handleEventForTest('studio', {
        'type': 'agent_deleted',
        'payload': {'agentId': 'gone'},
      });
      await window.settle();

      await window.openHistory();
      expect(
        window.closedRow('work'),
        endsWith('MacStudio · New Tab · Work · Recently closed'),
      );
      expect(
        window.said(window.closedLine('work')),
        contains('Work · Recently closed'),
      );
      // Not known, or System default: no account, and one dot between what is left.
      for (final id in ['gone', 'own']) {
        expect(
          window.closedRow(id),
          endsWith('MacStudio · New Tab · Recently closed'),
          reason: id,
        );
        expect(
          window.said(window.closedLine(id)),
          contains('MacStudio · New Tab · Recently closed'),
          reason: id,
        );
      }

      // Searching the account's name finds the row; System default's finds none.
      await window.search('Work');
      expect(window.closedRow('work'), contains('Work · Recently closed'));
      await window.search('System default');
      expect(window.closedLine('own'), findsNothing);
      expect(tester.takeException(), isNull);
      semantics.dispose();
    },
  );
}
