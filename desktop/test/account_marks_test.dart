/// The & menu marks the account an agent runs on, and reads each account's usage, by the ids its daemon makes (#5962).
library;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/home_dir.dart';
import 'package:harness/terminal/terminal_binary.dart';

import 'agent_change_test.dart' show ProfileConnection, fixture;
import 'swarm_screen_test.dart' show mount, terminal;

/// A daemon whose rows carry its own ids. It answers a usage read of an id no row has as the daemon does, and has no
/// Codex reading, so the current Codex row says so.
class _Daemon extends ProfileConnection {
  final asked = <Object?>[];

  Iterable<Object?> get _ids => [
    for (final row in [...claudeRows, ...?codexRows]) row['id'],
  ];

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type == 'usage_read') {
      final profile = payload['profile'] as Map?;
      asked.add(profile?['id']);
      if (!_ids.contains(profile?['id'])) return {'error': 'PROFILE_UNKNOWN'};
      if (profile!['engine'] == 'codex') return {'providers': <Object>[]};
    }
    return super.request(type, payload: payload, timeout: timeout);
  }
}

/// The row titled [title], by what it says to a screen reader: its title, then its detail.
Finder _row(String title, [String detail = '']) => find.bySemanticsLabel(
  RegExp('^${RegExp.escape(title)}\n${RegExp.escape(detail)}'),
);

/// Opens the & menu from the agent's pane on [connection]'s computer, as a person does, waits for its account rows,
/// and checks them.
Future<void> _menu(
  WidgetTester tester,
  _Daemon connection,
  Future<void> Function(_Daemon connection) check, {
  String? codexHome,
}) async {
  final semantics = tester.ensureSemantics();
  final app = fixture(connection, codexHome: codexHome);
  app.stateOf('m')!.localOnly = true;
  try {
    app.adoptSessionForTest(terminal('a0', <TerminalBinaryFrame>[]));
    await mount(tester, app);
    await tester.tap(find.byKey(const ValueKey('pane-agent-control')));
    for (var i = 0; i < 40 && _row('Codex · A').evaluate().isEmpty; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
    expect(_row('Codex · A'), findsOneWidget);
    await check(connection);
  } finally {
    await tester.pumpWidget(const SizedBox());
    app.dispose();
    semantics.dispose();
  }
}

void main() {
  group('ids as the daemon makes them on macOS and Linux', () {
    _Daemon daemon() => _Daemon()
      ..claudeRows = [
        {
          'id': '94f419e212902b56',
          'path': '/home/me',
          'label': 'Default',
          'default': true,
        },
        {
          'id': '05835171fd043574',
          'path': '/home/me/.claude-work',
          'label': 'Work',
          'default': false,
        },
      ]
      ..codexRows = [
        {
          'id': '23e25eed06d3e1ee',
          'path': '${homeDir()}/.codex',
          'label': 'Default',
          'default': true,
        },
        {
          'id': '797d17df460c5c61',
          'path': '/home/me/.codex-a',
          'label': 'A',
          'default': false,
        },
        {
          'id': 'b660403fe02650c4',
          'path': '/home/me/.codex-b',
          'label': 'B',
          'default': false,
        },
      ];

    testWidgets(
      'the & menu marks a Codex agent\'s own account and shows System default\'s usage',
      (tester) => _menu(tester, daemon(), codexHome: '/home/me/.codex-a', (
        connection,
      ) async {
        expect(_row('Codex · A', 'Current agent'), findsOneWidget);
        expect(_row('Codex · System default', 'Current agent'), findsNothing);
        expect(_row('Codex · B', 'Current agent'), findsNothing);
        expect(_row('Claude · System default', '88% used'), findsOneWidget);
        expect(connection.asked, isNotEmpty);
        expect(connection.asked, everyElement(isIn(connection._ids)));
      }),
    );

    testWidgets(
      'a Codex agent on System default with no folder is marked',
      (tester) => _menu(tester, daemon(), (_) async {
        expect(_row('Codex · System default', 'Current agent'), findsOneWidget);
        expect(_row('Codex · A', 'Current agent'), findsNothing);
      }),
    );

    testWidgets(
      'a Codex agent on System default that reports System default\'s folder is marked',
      (tester) => _menu(tester, daemon(), codexHome: '${homeDir()}/.codex', (
        _,
      ) async {
        expect(_row('Codex · System default', 'Current agent'), findsOneWidget);
        expect(_row('Codex · A', 'Current agent'), findsNothing);
      }),
    );
  });

  // A non-default account's mark with these ids is not tested: an older Windows daemon keeps today's effect until it
  // updates (the spec's "Mixed versions").
  group('ids as Windows made them before (with a machine id)', () {
    _Daemon daemon({String? codexDefault}) => _Daemon()
      ..claudeRows = [
        {
          'id': '71dc90339553114c',
          'path': '/home/me',
          'label': 'Default',
          'default': true,
        },
        {
          'id': '5629f1d572da7cc4',
          'path': '/home/me/.claude-work',
          'label': 'Work',
          'default': false,
        },
      ]
      ..codexRows = [
        {
          'id': '07f54db4cdffbb30',
          'path': codexDefault ?? '${homeDir()}/.codex',
          'label': 'Default',
          'default': true,
        },
        {
          'id': 'c2c341dfa9711f1f',
          'path': '/home/me/.codex-a',
          'label': 'A',
          'default': false,
        },
      ];

    testWidgets(
      'System default\'s usage is read with its row\'s id',
      (tester) => _menu(tester, daemon(), codexHome: '/home/me/.codex-a', (
        connection,
      ) async {
        expect(_row('Claude · System default', '88% used'), findsOneWidget);
        expect(connection.asked, isNotEmpty);
        expect(connection.asked, everyElement(isIn(connection._ids)));
      }),
    );

    testWidgets(
      'a Codex agent on System default with no folder is marked',
      (tester) => _menu(tester, daemon(), (_) async {
        expect(_row('Codex · System default', 'Current agent'), findsOneWidget);
        expect(_row('Codex · A', 'Current agent'), findsNothing);
      }),
    );

    testWidgets(
      'a Codex agent on System default that reports System default\'s folder is marked',
      (tester) => _menu(tester, daemon(), codexHome: '${homeDir()}/.codex', (
        _,
      ) async {
        expect(_row('Codex · System default', 'Current agent'), findsOneWidget);
        expect(_row('Codex · A', 'Current agent'), findsNothing);
      }),
    );

    testWidgets(
      'a Codex agent on System default whose folder is written as Windows writes it is marked',
      (tester) => _menu(
        tester,
        daemon(codexDefault: r'C:\Users\me\.codex'),
        codexHome: r'C:\Users\me\.codex',
        (_) async {
          expect(
            _row('Codex · System default', 'Current agent'),
            findsOneWidget,
          );
          expect(_row('Codex · A', 'Current agent'), findsNothing);
        },
      ),
    );
  });
}
