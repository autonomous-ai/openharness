/// Which account a new agent starts on (#5661): the one in use on its computer, unless a Codex account was picked for it.
/// That computer says which and where at each start, and one that doesn't is held: never on System default in silence.
library;

import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import 'viewer_app_fixture.dart';

typedef _Json = Map<String, dynamic>;

const _home = '/made/up/accounts';
const _goneLine = "Work's folder is gone. Choose another account.";
const _unreadLine = "Couldn't read the accounts on Machine m. Try again.";

/// What a computer answers of the accounts new agents start on.
_Json _inUse({
  Object? claude = '$_home/claude',
  Object? codex = '$_home/codex',
}) => {
  'engines': [
    {'engine': 'claude', 'newAgents': 'a', 'newAgentsHome': claude},
    {'engine': 'codex', 'newAgents': 'b', 'newAgentsHome': codex},
  ],
};

const _gone = <String, dynamic>{
  'engines': [
    {
      'engine': 'claude',
      'newAgents': 'a',
      'missing': true,
      'name': 'Work',
      'number': 1,
    },
    {'engine': 'codex', 'newAgents': 'b', 'newAgentsHome': null},
  ],
};

_Json _made(_Json payload) => {
  'creationId': payload['creationId'],
  'state': 'created',
  'agent': agentJson('made', terminal: false),
};

void main() {
  late ViewerRig rig;
  ScriptedConn conn() => rig.conn('m');

  /// What it was asked to start an agent, in order.
  List<String> asks() => [
    for (final type in conn().asked)
      if (type.startsWith('accounts_') || type.startsWith('agent_create')) type,
  ];
  _Json created() => conn().payloadsOf('agent_create').single;

  Future<String?> create(
    String engine, {
    String? codexHome,
    GridModel? model,
    AgentCreationAttempt? attempt,
  }) => rig.app.createAgent(
    'm',
    engine: engine,
    folder: '/work',
    codexHome: codexHome,
    model: model,
    attempt: attempt,
  );

  Future<void> signIn() async {
    rig = await signedInWith({'m': []});
    conn().answers
      ..['accounts_list'] = ((_) => _inUse())
      ..['agent_create'] = _made;
    conn().requests.clear();
  }

  group('a new agent', () {
    setUp(signIn);
    tearDown(() => rig.app.dispose());

    for (final (engine, field) in [
      ('claude', 'claudeHome'),
      ('codex', 'codexHome'),
    ]) {
      test('of $engine starts in the folder of the account in use', () async {
        expect(await create(engine), isNull);
        expect(asks(), ['accounts_list', 'agent_create']);
        expect(conn().payloadsOf('accounts_list').single, {'newAgents': true});
        expect(created(), containsPair(field, '$_home/$engine'));
        expect(created()['engine'], engine);

        // The next one asks again: another may have been picked since, on any computer.
        conn().requests.clear();
        conn().answers['accounts_list'] = (_) =>
            _inUse(claude: null, codex: null);
        expect(await create(engine), isNull);
        expect(asks(), ['accounts_list', 'agent_create']);
        expect(created().keys, isNot(contains(field)));
      });
    }

    test('keeps the Codex account that was picked by hand', () async {
      conn().answers['engines_probe'] = (_) => {
        'engines': [
          {'engine': 'codex', 'installed': true, 'supportsCodexHome': true},
        ],
      };
      await rig.app.probeEngines('m');
      expect(await create('codex', codexHome: '/made/up/mine'), isNull);
      expect(asks(), ['agent_create']);
      expect(created(), containsPair('codexHome', '/made/up/mine'));
    });

    test('of another engine, or on a model of its own, asks nobody', () async {
      for (final engine in ['terminal', 'opencode']) {
        conn().requests.clear();
        expect(await create(engine), isNull);
        expect(asks(), ['agent_create']);
      }
      conn().requests.clear();
      await create(
        'codex',
        model: const GridModel(id: 'x', node: '', grid: 'g'),
      );
      expect(conn().payloadsOf('accounts_list'), isEmpty);
    });

    test("on another person's computer asks nobody", () async {
      rig.app.dispose();
      rig = viewerApp();
      rig.api.onMachines = () async => [
        const Machine(
          machineId: 'm',
          authMode: MachineAuthMode.remote,
          name: 'Machine m',
          status: 'online',
          shared: true,
        ),
      ];
      conn().answers
        ..['agents_list'] = ((_) => {'agents': <Object>[]})
        ..['agent_create'] = _made;
      await rig.app.bootstrap();
      await settle();
      rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
      expect(await create('claude'), isNull);
      expect(asks(), ['agent_create']);
      expect(created().keys, isNot(contains('claudeHome')));
    });

    test('whose account lost its folder is not made, and is once another is '
        'picked', () async {
      conn().answers['accounts_list'] = (_) => _gone;
      final attempt = AgentCreationAttempt();
      expect(await create('claude', attempt: attempt), _goneLine);
      expect(attempt.awaitingConfirmation, isFalse);
      // That is an answer: it is asked once.
      expect(asks(), ['accounts_list']);
      // The other engine's is there.
      expect(await create('codex'), isNull);

      conn().requests.clear();
      conn().answers['accounts_list'] = (_) => _inUse();
      expect(await create('claude', attempt: attempt), isNull);
      expect(created(), containsPair('claudeHome', '$_home/claude'));
    });

    test('on a Harness from before accounts starts as it did', () async {
      for (final (code, times) in [('UNSUPPORTED', 1), ('E2EE_REQUIRED', 2)]) {
        conn().requests.clear();
        conn().answers['accounts_list'] = (_) => throw refusal(code);
        expect(await create('claude'), isNull);
        expect(asks(), [
          for (var i = 0; i < times; i++) 'accounts_list',
          'agent_create',
        ]);
        expect(created().keys, isNot(contains('claudeHome')));
      }
    });

    test('whose reply is lost is asked about, on the account it was sent with: '
        'never asked for again', () async {
      conn().answers['agent_create'] = (_) =>
          throw const WsRequestTimeout('agent_create');
      final attempt = AgentCreationAttempt();
      expect(await create('claude', attempt: attempt), isNotNull);
      expect(attempt.awaitingConfirmation, isTrue);

      conn().answers['accounts_list'] = (_) => _inUse(claude: '/made/up/other');
      conn().answers['agent_create_status'] = _made;
      expect(await create('claude', attempt: attempt), isNull);
      expect(asks(), ['accounts_list', 'agent_create', 'agent_create_status']);
      expect(
        conn().payloadsOf('agent_create_status').single['creationId'],
        created()['creationId'],
      );
      expect(created(), containsPair('claudeHome', '$_home/claude'));
    });

    test('pressed twice while its account is read is one agent', () async {
      final answer = Completer<_Json>();
      conn().answers['accounts_list'] = (_) => answer.future;
      final attempt = AgentCreationAttempt();
      final first = create('claude', attempt: attempt);
      final second = create('claude', attempt: attempt);
      answer.complete(_inUse());
      expect(await first, isNull);
      expect(await second, isNull);
      expect(asks(), ['accounts_list', 'agent_create']);
    });

    test(
      'whose computer went from the account meanwhile is not made',
      () async {
        final answer = Completer<_Json>();
        conn().answers['accounts_list'] = (_) => answer.future;
        final making = create('claude');
        await settle();
        rig.api.onMachines = () async => [];
        await rig.app.refreshMachines();
        await settle();
        answer.complete(_inUse());
        expect(await making, isNotNull);
        expect(conn().payloadsOf('agent_create'), isEmpty);
      },
    );

    test("refused for its account's folder says so, and can be asked for "
        'again', () async {
      conn().answers['agent_create'] = (_) =>
          throw refusal('INVALID_CLAUDE_HOME', detail: 'That folder is gone.');
      final attempt = AgentCreationAttempt();
      expect(
        await create('claude', attempt: attempt),
        'Create harness failed: That folder is gone.',
      );
      expect(attempt.awaitingConfirmation, isFalse);
    });
  });

  group(
    'a new agent is held, after a few tries in 10 s, where its computer',
    () {
      for (final (what, answer) in <(String, FutureOr<_Json> Function(_Json))>[
        ('is off', (_) => throw refusal('SERVICE_UNAVAILABLE')),
        ("can't read them", (_) => throw refusal('INTERNAL')),
        ('dropped the line', (_) => throw StateError('gone')),
        ('never answers', (_) => Completer<_Json>().future),
        ('says nothing', (_) => {}),
        ('says something odd', (_) => {'engines': 'odd'}),
        ('says a folder that is none', (_) => _inUse(claude: 7)),
        (
          'says no folder',
          (_) => {
            'engines': [
              {'engine': 'claude', 'newAgents': 'a'},
            ],
          },
        ),
      ]) {
        test(what, () {
          fakeAsync((time) {
            unawaited(signIn());
            time.elapse(const Duration(seconds: 1));
            conn().answers['accounts_list'] = answer;
            Object? outcome = 'waiting';
            unawaited(create('claude').then((error) => outcome = error));
            time.elapse(const Duration(milliseconds: 900));
            expect(outcome, 'waiting');
            time.elapse(const Duration(seconds: 10));
            expect(outcome, _unreadLine);
            expect(
              conn().payloadsOf('accounts_list').length,
              inInclusiveRange(1, 4),
            );
            expect(conn().payloadsOf('agent_create'), isEmpty);

            // No more of them come later.
            conn().requests.clear();
            time.elapse(const Duration(minutes: 1));
            expect(conn().payloadsOf('accounts_list'), isEmpty);
            rig.app.dispose();
            time.elapse(const Duration(minutes: 1));
          });
        });
      }

      test('and starts as soon as a later try is answered', () {
        fakeAsync((time) {
          unawaited(signIn());
          time.elapse(const Duration(seconds: 1));
          var tries = 0;
          conn().answers['accounts_list'] = (_) =>
              ++tries < 3 ? throw refusal('SERVICE_UNAVAILABLE') : _inUse();
          Object? outcome = 'waiting';
          unawaited(create('claude').then((error) => outcome = error));
          time.elapse(const Duration(seconds: 5));
          expect(outcome, isNull);
          expect(created(), containsPair('claudeHome', '$_home/claude'));
          rig.app.dispose();
          time.elapse(const Duration(minutes: 1));
        });
      });
    },
  );
}
