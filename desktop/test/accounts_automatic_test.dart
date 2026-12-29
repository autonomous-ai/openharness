/// Settings ▸ Agents ▸ Accounts: `Switch accounts automatically` and how many agents are still to move (#5661, part 5),
/// clicked through as a person does, over a computer that answers as the accounts service does and an account whose
/// experiments answer as the backend's do (backend/src/routes/experimentalSettings.ts).
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/settings/experimental_features.dart';
import 'package:harness/settings/sections/accounts/accounts_section.dart';
import 'package:harness/settings/sections/experimental_section.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/app_state.dart';
import 'package:harness/ws/ws_conn.dart';

typedef _Json = Map<String, dynamic>;

const _title = 'Switch accounts automatically';
const _line =
    'At a usage limit, agents move to the account whose limit resets soonest, and carry on.';

/// What a switch does to an agent's background commands (#5926).
const _restarts =
    'A switch restarts the agent: its background commands stop, and it is told to start them again.';
const _warning =
    'The labs may treat this as avoiding their limits and lock the account.';

/// The account's experiments, as GET and PATCH /api/experimental-settings answer.
class _Experiments implements ExperimentalSettingsTransport {
  /// Whether this backend has the experiment at all.
  bool knows = true;
  bool on = false;
  int revision = 0;
  final writes = <(String, String, bool)>[];

  /// Holds every write until it completes.
  Completer<void>? hold;

  /// What a write is refused with.
  Object? refuse;

  @override
  Future<_Json> read() async => {
    'accountId': 'u1',
    'revision': revision,
    'features': {'agent_messages': false, if (knows) 'switch_accounts': on},
    'available': {'agent_messages': true, if (knows) 'switch_accounts': true},
  };

  @override
  Future<_Json> write(
    String account,
    ExperimentalFeature feature,
    bool enabled,
  ) async {
    writes.add((account, feature.id, enabled));
    await hold?.future;
    if (refuse case final refused?) throw refused;
    on = enabled;
    revision++;
    return read();
  }
}

/// This computer's accounts service: Claude Code's System default and Work, and [left] agents still to move.
class _Daemon extends WsConn {
  _Daemon(String id, this.left)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: id,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  Object? left;

  /// The counts asked for alone, `accounts_list {left: true}`.
  int leftAsked = 0;

  /// Holds every answer to a count until it completes.
  Completer<void>? hold;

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
    if (type == 'accounts_list' && payload['left'] == true) {
      leftAsked++;
      await hold?.future;
      // Answered from memory: the count alone, of every engine.
      return {
        'engines': [
          {'engine': 'claude', 'left': left},
          {'engine': 'codex', 'left': 0},
        ],
      };
    }
    return {
      'engines': [
        {
          'engine': 'claude',
          'newAgents': 'default',
          'left': ?left,
          'accounts': [
            for (final id in ['default', 'work'])
              {
                'id': id,
                'key': id,
                'email': '$id@example.invalid',
                'state': 'in',
                'inUse': id == 'default',
                'usage': const <Object?>[],
              },
          ],
        },
      ],
    };
  }
}

class _Fixture {
  _Fixture(this.tester, {Object? left}) {
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      connectionForTest: (id) => _daemon ??= _Daemon(id, left),
      experimentalSettingsTransport: experiments,
    );
    addTearDown(app.dispose);
    final machine = Machine(
      machineId: 'm',
      name: 'Mac Studio',
      authMode: MachineAuthMode.remote,
      status: 'online',
    );
    app.machines.add(machine);
    app.machineStates['m'] = MachineState(machine)
      ..nodeOnline = true
      ..localOnly = true
      ..connectionStatus = ConnectionStatus.connected;
  }

  final WidgetTester tester;
  final experiments = _Experiments();
  late final AppNotifier app;
  _Daemon? _daemon;

  /// The one computer's daemon, however many times it is connected to.
  _Daemon get daemon => _daemon!;

  /// An agent of this computer's whose account is [show], from System default to Work.
  /// [id]'s frame, with its account's row [show]n, or none: a switch that went through is sent as no row (#5852).
  Future<void> agent(String id, String? show) async {
    await app.handleEventForTest('m', {
      'type': 'agent_synced',
      'payload': {
        'agent': {
          'id': id,
          'name': id,
          'engine': 'claude',
          'terminal': {'available': true},
          if (show != null)
            'accountState': {'show': show, 'from': 'default', 'to': 'work'},
        },
      },
    });
    await tester.pumpAndSettle();
  }

  Future<void> show([Widget? page]) async {
    app.currentUser = const CurrentUserProfile(
      id: 'u1',
      email: 'ada@example.invalid',
    );
    tester.view
      ..devicePixelRatio = 1
      ..physicalSize = const Size(1100, 900);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        builder: (context, child) => grid.BrightnessScope(child: child!),
        home: Scaffold(body: page ?? AccountsSection(notifier: app)),
      ),
    );
    await tester.pumpAndSettle();
  }

  Finder get toggle => find.byKey(const ValueKey('switch-accounts'));
  Finder get control =>
      find.descendant(of: toggle, matching: find.byType(Switch));
  bool get shownOn => tester.widget<Switch>(control).value;
}

void main() {
  testWidgets('it is off at first, marked Beta, with its lines', (
    tester,
  ) async {
    final f = _Fixture(tester);
    await f.show();
    expect(f.toggle, findsOneWidget);
    for (final words in [_title, 'Beta', _line, _restarts, _warning]) {
      expect(
        find.descendant(of: f.toggle, matching: find.text(words)),
        findsOneWidget,
        reason: words,
      );
    }
    expect(f.shownOn, isFalse);
    // It is the page's first thing, above this computer's accounts.
    expect(
      tester.getTopLeft(f.toggle).dy,
      lessThan(tester.getTopLeft(find.text('This machine')).dy),
    );
    expect(f.experiments.writes, isEmpty, reason: 'opening only reads');
  });

  testWidgets('a click turns it on for the account', (tester) async {
    final f = _Fixture(tester);
    await f.show();
    await tester.tap(f.control);
    await tester.pumpAndSettle();
    expect(f.experiments.writes, [('u1', 'switch_accounts', true)]);
    expect(f.shownOn, isTrue);
    await tester.tap(f.control);
    await tester.pumpAndSettle();
    expect(f.experiments.writes.last, ('u1', 'switch_accounts', false));
    expect(f.shownOn, isFalse);
  });

  testWidgets('a refused write turns it back, with the reason', (tester) async {
    final f = _Fixture(tester);
    await f.show();
    f.experiments
      ..hold = Completer<void>()
      ..refuse = ApiException('Refused', status: 502);
    await tester.tap(f.control);
    await tester.pump();
    // On at once, while the account is asked.
    expect(f.shownOn, isTrue);
    f.experiments.hold!.complete();
    await tester.pumpAndSettle();
    expect(f.shownOn, isFalse);
    expect(
      find.descendant(
        of: f.toggle,
        matching: find.text(
          'Couldn’t confirm the change. Refresh to check your saved setting.',
        ),
      ),
      findsOneWidget,
    );
    // Refresh reads it again, and the line goes once the read is good.
    f.experiments.refuse = null;
    await tester.tap(
      find.descendant(of: f.toggle, matching: find.text('Refresh')),
    );
    await tester.pumpAndSettle();
    expect(
      find.descendant(of: f.toggle, matching: find.textContaining('Couldn’t')),
      findsNothing,
    );
    expect(f.shownOn, isFalse);
  });

  testWidgets('it is not in Settings ▸ Experimental', (tester) async {
    final f = _Fixture(tester);
    await f.show(Builder(builder: (_) => const SizedBox()));
    final store = f.app.experimentalFeatures;
    final feature = ExperimentalFeature.values.firstWhere(
      (each) => each.id == 'switch_accounts',
    );
    expect(store.isAvailable(feature), isTrue);
    await f.show(ExperimentalSection(store: store));
    expect(find.text('Agent Messages'), findsOneWidget);
    expect(find.text(_title), findsNothing);
  });

  testWidgets('a backend without it: no toggle', (tester) async {
    final f = _Fixture(tester)..experiments.knows = false;
    await f.show();
    expect(find.text('This machine'), findsOneWidget);
    expect(f.toggle, findsNothing);
    expect(find.text(_title), findsNothing);
  });

  testWidgets('Moving 3 agents, on the engine\'s row while agents move', (
    tester,
  ) async {
    final f = _Fixture(tester, left: 3);
    await f.show();
    expect(
      find.descendant(
        of: find.byKey(const ValueKey('accounts:m:claude')),
        matching: find.text('Moving 3 agents'),
      ),
      findsOneWidget,
    );
  });

  testWidgets(
    'the count follows the agents as they move, while the page is open',
    (tester) async {
      final f = _Fixture(tester, left: 2);
      await f.show();
      expect(find.text('Moving 2 agents'), findsOneWidget);
      expect(f.daemon.leftAsked, 0, reason: 'the list said it');
      await f.agent('a1', 'moving');
      expect(f.daemon.leftAsked, 1);
      expect(find.text('Moving 2 agents'), findsOneWidget);
      // Its switch went through: its row goes.
      f.daemon.left = 1;
      await f.agent('a1', null);
      expect(f.daemon.leftAsked, 2);
      expect(find.text('Moving 1 agent'), findsOneWidget);
      expect(find.text('Moving 2 agents'), findsNothing);
      await f.agent('a2', 'moving');
      f.daemon.left = 0;
      await f.agent('a2', null);
      expect(f.daemon.leftAsked, 4);
      expect(find.textContaining('Moving'), findsNothing);
      // The same state again is no change.
      await f.agent('a2', null);
      expect(f.daemon.leftAsked, 4);
    },
  );

  testWidgets(
    'one count asked at a time, and one more for what changed meanwhile',
    (tester) async {
      final f = _Fixture(tester, left: 3);
      await f.show();
      f.daemon.hold = Completer<void>();
      await f.agent('a1', 'moving');
      expect(f.daemon.leftAsked, 1);
      for (final (agent, show) in [
        ('a1', null),
        ('a2', 'moving'),
        ('a2', null),
      ]) {
        await f.agent(agent, show);
      }
      expect(f.daemon.leftAsked, 1, reason: 'one at a time');
      f.daemon.left = 1;
      f.daemon.hold!.complete();
      await tester.pumpAndSettle();
      expect(f.daemon.leftAsked, 2, reason: 'one more, never a queue');
      expect(find.text('Moving 1 agent'), findsOneWidget);
    },
  );

  testWidgets('with the page closed, a change asks nothing', (tester) async {
    final f = _Fixture(tester, left: 2);
    await f.show();
    expect(find.text('Moving 2 agents'), findsOneWidget);
    await f.show(const SizedBox());
    expect(find.text('Moving 2 agents'), findsNothing);
    await f.agent('a1', 'moving');
    await f.agent('a1', null);
    expect(f.daemon.leftAsked, 0);
  });

  for (final left in [0, null, 'three', -2]) {
    testWidgets('$left left: no count', (tester) async {
      final f = _Fixture(tester, left: left);
      await f.show();
      expect(find.text('Claude Code'), findsOneWidget);
      expect(find.textContaining('Moving'), findsNothing);
    });
  }
}
