// The window learning that an agent is blocked. Everything here is the
// bookkeeping around two frames — `commander_question` and its close — which is
// what decides whether a row can lie: a question that outlives its dialog, a
// wait clock that resets itself, a stale close wiping a live question.
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart' show AppLifecycleState;
import 'package:flutter_test/flutter_test.dart';

import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/notification_inbox.dart';
import 'package:harness/ws/ws_conn.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/core/local_key_value_store.dart';
import 'package:harness/notify/agent_alerts.dart';
import 'package:harness/notify/alert_sounds.dart';
import 'package:harness/state/pending_question.dart';

import 'support/cli_dialog_lines.dart';

/// A key/value store that lives in memory. Tests must never touch the real one.
class _Memory implements LocalKeyValueStore {
  final values = <String, String?>{};

  @override
  Future<String?> read(String key) async => values[key];

  @override
  Future<void> write(String key, String value) async => values[key] = value;

  @override
  Future<void> delete(String key) async => values.remove(key);
}

/// A connection that answers nothing and dials nowhere.
///
/// `focusPane` announces the new focus to the machine, and without this the notifier builds a real
/// `WsConn` that never connects — the test then hangs rather than failing, which is how this was
/// found.
class _Silent extends WsConn {
  _Silent()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm1',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async => true;

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async => const {};
}

const _machine = Machine(
  machineId: 'm1',
  authMode: MachineAuthMode.remote,
  name: 'MacBook-Pro.local',
);

AppNotifier notifierWithMachine() {
  final notifier = AppNotifier(
    config: AppConfig.dev,
    authSession: AuthSession(),
    configStore: null,
  );
  notifier.machineStates[_machine.machineId] = MachineState(_machine);
  return notifier;
}

Map<String, dynamic> asked({
  String agentId = 'a1',
  String requestId = 'q_1',
  String prompt = 'Which colour theme do you want?',
  List<String> options = const ['Blue', 'Red'],
  bool multi = false,
}) => {
  'type': 'commander_question',
  'agentId': agentId,
  'dbSessionId': 's1',
  'payload': {
    'requestId': requestId,
    'questions': [
      {'key': prompt, 'q': prompt, 'options': options, 'multi': multi},
    ],
  },
};

Map<String, dynamic> closed({
  String agentId = 'a1',
  String requestId = 'q_1',
}) => {
  'type': 'commander_question_close',
  'agentId': agentId,
  'dbSessionId': 's1',
  'payload': {'requestId': requestId},
};

void main() {
  // The alert group installs a mock method-call handler, which needs the binding up.
  TestWidgetsFlutterBinding.ensureInitialized();

  group('shaping', () {
    test('reads the prompt, its options and its answer key', () {
      final question = PendingQuestion.fromPayload(
        machineId: 'm1',
        agentId: 'a1',
        payload: asked()['payload'] as Map<String, dynamic>,
        now: DateTime(2026),
      )!;
      expect(question.prompt, 'Which colour theme do you want?');
      expect(question.options, ['Blue', 'Red']);
      // The daemon keys the answer by the question's own text for a
      // pane-derived dialog; kept so a client that answers has the key.
      expect(question.answerKey, 'Which colour theme do you want?');
    });

    test('a dialog payload is a wait with no words (#5479)', () {
      PendingQuestion? shape(Map<String, dynamic> payload) =>
          PendingQuestion.fromPayload(
            machineId: 'm1',
            agentId: 'a1',
            payload: payload,
            now: DateTime(2026),
          );
      final dialog = shape({
        'requestId': 'd_1',
        'questions': <dynamic>[],
        'dialog': 'account',
      })!;
      expect(dialog.dialog, 'account');
      expect(dialog.prompt, '');
      expect(dialog.answerKey, '');
      expect(dialog.options, isEmpty);
      expect(dialog.multi, isFalse);
      // A reconnect's re-announce keeps the clock and the kind.
      expect(dialog.withSince(DateTime(2027)).dialog, 'account');
      // Codex's server screens: a line holding an apostrophe (#5623).
      expect(
        shape({
          'requestId': 'd_1',
          'questions': <dynamic>[],
          'dialog': 'daemon',
          'line': "Fix Codex's server?",
        })!.line,
        "Fix Codex's server?",
      );
      // A question is not a dialog.
      expect(shape(asked()['payload'] as Map<String, dynamic>)!.dialog, isNull);
      for (final payload in <Map<String, dynamic>>[
        {'requestId': 'd_1', 'questions': <dynamic>[]},
        {'requestId': 'd_1', 'questions': <dynamic>[], 'dialog': ''},
        {'requestId': 'd_1', 'questions': <dynamic>[], 'dialog': 'Not a code'},
        {'questions': <dynamic>[], 'dialog': 'account'},
      ]) {
        expect(shape(payload), isNull, reason: '$payload');
      }
    });

    PendingQuestion dialogOf(Map<String, dynamic> payload) =>
        PendingQuestion.fromPayload(
          machineId: 'm1',
          agentId: 'a1',
          payload: payload,
          now: DateTime(2026),
        )!;

    // The daemon sends each kind with its line from the CLI's one table
    // (cli/src/lib/dialogLines.ts), so the window draws a kind it has never
    // heard of without a release of its own.
    test('each kind shows the line its daemon sent (#5694)', () {
      final lines = cliDialogLines();
      expect(lines, hasLength(20));
      lines.forEach((kind, line) {
        final dialog = dialogOf({
          'requestId': 'd_$kind',
          'questions': <dynamic>[],
          'dialog': kind,
          'line': line,
        });
        expect(dialog.dialog, kind);
        expect(dialog.line, line);
        // A reconnect's re-announce keeps the line with the clock.
        expect(dialog.withSince(DateTime(2027)).line, line);
      });
    });

    test('a daemon from before #5694 sends no line: Needs you', () {
      for (final kind in cliDialogLines().keys) {
        expect(
          dialogOf({
            'requestId': 'd_$kind',
            'questions': <dynamic>[],
            'dialog': kind,
          }).line,
          'Needs you',
          reason: kind,
        );
      }
    });

    test('the line sent wins, for a kind this window knows or not', () {
      expect(
        dialogOf({
          'requestId': 'd_1',
          'questions': <dynamic>[],
          'dialog': 'trust',
          'line': 'Trust it?',
        }).line,
        'Trust it?',
      );
      expect(
        dialogOf({
          'requestId': 'd_1',
          'questions': <dynamic>[],
          'dialog': 'later',
          'line': 'Do the new thing?',
        }).line,
        'Do the new thing?',
      );
    });

    test('a line is kept only as 1 to 80 characters of a string, trimmed', () {
      String lineOf(Object? line) => dialogOf({
        'requestId': 'd_1',
        'questions': <dynamic>[],
        'dialog': 'sign_in',
        'line': line,
      }).line;
      expect(lineOf('  Sign in  '), 'Sign in');
      expect(lineOf('x' * 80), 'x' * 80);
      // Counted by code point, as on the phone: 80 emoji are 160 UTF-16 units
      // and still fit.
      expect(lineOf('😀' * 80), '😀' * 80);
      for (final line in <Object?>[
        '',
        '   ',
        'x' * 81,
        42,
        null,
        ['Sign in'],
      ]) {
        expect(lineOf(line), 'Needs you', reason: '$line');
      }
    });

    test(
      'a wait\'s line is its words, a dialog\'s line, or Needs you (#5479)',
      () {
        PendingQuestion shape(Map<String, dynamic> payload) =>
            PendingQuestion.fromPayload(
              machineId: 'm1',
              agentId: 'a1',
              payload: payload,
              now: DateTime(2026),
            )!;
        expect(
          shape(asked()['payload'] as Map<String, dynamic>).line,
          'Which colour theme do you want?',
        );
        expect(
          shape({
            'requestId': 'd_1',
            'questions': <dynamic>[],
            'dialog': 'trust',
            'line': 'Trust this folder?',
          }).line,
          'Trust this folder?',
        );
        expect(
          shape({
            'requestId': 'd_1',
            'questions': <dynamic>[],
            'dialog': 'bypass',
            'line': 'Allow bypass mode?',
          }).line,
          'Allow bypass mode?',
        );
        // A kind a newer daemon knows and this window does not: never blank.
        expect(
          shape({
            'requestId': 'd_1',
            'questions': <dynamic>[],
            'dialog': 'later',
          }).line,
          'Needs you',
        );
      },
    );

    test('refuses a payload with nothing to draw', () {
      for (final payload in <Map<String, dynamic>>[
        {'questions': <dynamic>[]},
        {'requestId': 'q', 'questions': <dynamic>[]},
        {
          'requestId': 'q',
          'questions': [
            {'q': '   ', 'options': []},
          ],
        },
      ]) {
        expect(
          PendingQuestion.fromPayload(
            machineId: 'm1',
            agentId: 'a1',
            payload: payload,
            now: DateTime(2026),
          ),
          isNull,
        );
      }
    });
  });

  group('the window following a dialog', () {
    test(
      'a question makes its agent blocked, and the close clears it',
      () async {
        final n = notifierWithMachine();
        await n.handleMachineEventForTest('m1', asked());
        expect(n.questionFor('m1', 'a1')!.agentId, 'a1');
        expect(n.questionFor('m1', 'a1')!.prompt, contains('colour theme'));

        await n.handleMachineEventForTest('m1', closed());
        expect(n.questionFor('m1', 'a1'), isNull);
      },
    );

    test('a re-announce of the same question keeps the original clock', () async {
      // The daemon re-announces an open question on reconnect and on attaching
      // to a turn that was already mid-dialog. If that reset the clock, an
      // agent blocked for ten minutes would read as new after every hiccup.
      final n = notifierWithMachine();
      await n.handleMachineEventForTest('m1', asked());
      final first = n.questionFor('m1', 'a1')!.since;
      await Future<void>.delayed(const Duration(milliseconds: 5));
      await n.handleMachineEventForTest('m1', asked());
      expect(n.questionFor('m1', 'a1')!.since, first);
    });

    test(
      'the next page of a dialog replaces it, and starts its own clock',
      () async {
        final n = notifierWithMachine();
        await n.handleMachineEventForTest('m1', asked());
        final first = n.questionFor('m1', 'a1')!.since;
        await Future<void>.delayed(const Duration(milliseconds: 5));
        await n.handleMachineEventForTest(
          'm1',
          asked(
            requestId: 'q_2',
            prompt: 'Which font?',
            options: ['Mono', 'Sans'],
          ),
        );
        final now = n.questionFor('m1', 'a1')!;
        expect(now.prompt, 'Which font?');
        expect(now.since.isAfter(first), isTrue);
      },
    );

    test('a close for a question that already moved on is ignored', () async {
      // Ordering on the wire is not guaranteed, and the close for page one can
      // arrive after page two is already up. Wiping the live one would leave an
      // agent blocked with nothing anywhere saying so.
      final n = notifierWithMachine();
      await n.handleMachineEventForTest('m1', asked());
      await n.handleMachineEventForTest(
        'm1',
        asked(requestId: 'q_2', prompt: 'Which font?'),
      );
      await n.handleMachineEventForTest('m1', closed(requestId: 'q_1'));
      expect(n.questionFor('m1', 'a1')!.prompt, 'Which font?');
    });

    test('only the shared question-close event clears a pending question', () async {
      // A raw end can precede the actionable dialog being answered. Match the
      // device and wait for the daemon's authoritative request-specific close.
      final n = notifierWithMachine();
      await n.handleMachineEventForTest('m1', asked());
      await n.handleMachineEventForTest('m1', {
        'type': 'turn_ended',
        'agentId': 'a1',
        'payload': <String, dynamic>{},
      });
      expect(n.questionFor('m1', 'a1'), isNotNull);
      await n.handleMachineEventForTest('m1', closed());
      expect(n.questionFor('m1', 'a1'), isNull);
    });

    test('deleting the agent takes its question with it', () async {
      final n = notifierWithMachine();
      await n.handleMachineEventForTest('m1', asked());
      await n.handleMachineEventForTest('m1', {
        'type': 'agent_deleted',
        'agentId': 'a1',
        'payload': <String, dynamic>{},
      });
      expect(n.questionFor('m1', 'a1'), isNull);
    });
  });

  // ── the sound the window makes ────────────────────────────────────────────────────────────────
  //
  // Two moments are worth interrupting someone over: an agent finished, and an agent stopped to
  // ask. Everything else in this file is about what the window DRAWS; this is about what it plays.

  group('alert sounds', () {
    late List<String> played;
    const channel = MethodChannel('harness/swarm_tabs');

    setUp(() {
      played = [];
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
            if (call.method == 'playAlert') {
              played.add((call.arguments as Map)['sound'] as String);
            }
            return null;
          });
    });

    tearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, null);
    });

    /// A clock the test drives, so the rate limiter cannot be mistaken for the thing under test.
    /// Feeding repeats "instantly" made the re-announcement test pass with the guard REMOVED —
    /// the gap was swallowing them, not the guard.
    late DateTime clock;

    /// Never the default storage. `AlertSoundStore()` with no argument writes to the real
    /// preferences file on this machine, and the "switch off" test below turned the feature off
    /// for the developer running it — a test that silently changes the app you are building.
    AlertSoundStore store({bool on = true}) {
      final made = AlertSoundStore(storage: _Memory());
      // Switched ON explicitly: silence is the default now, so a wiring test that forgot this
      // would pass by making no sound for the wrong reason.
      if (on) made.value = true;
      return made;
    }

    AppNotifier wired() {
      clock = DateTime(2026, 9, 23, 12);
      final notifier = AppNotifier(
        config: AppConfig.dev,
        authSession: AuthSession(),
        alerts: AlertSounds(store: store(), channel: channel, now: () => clock),
        // Injected, and switched on. Left to the default this would read the app's own global
        // store — the real file-backed one — so the banner assertions would pass or fail on a
        // preference belonging to whoever ran the suite, and silently stop testing anything the
        // day that default flipped. Which it has.
        agentAlerts: AgentAlerts(
          store: ScreenAlertStore(storage: _Memory())..value = true,
        ),
      );
      notifier.machines = [_machine];
      notifier.machineStates['m1'] = MachineState(_machine);
      return notifier;
    }

    test('an agent that stops to ask is heard', () async {
      final app = wired();
      addTearDown(app.dispose);
      await app.handleMachineEventForTest('m1', asked());
      await Future<void>.delayed(Duration.zero);
      expect(played, [AlertKind.needsYou.sound]);
    });

    test(
      'the daemon re-announcing the SAME question is not heard again',
      () async {
        // Every reconnect re-sends every open question, and attaching to a turn that is already
        // mid-dialog does too. A window that beeped at those would sound an alarm whenever the
        // network hiccuped — for a question the person has been looking at for ten minutes.
        final app = wired();
        addTearDown(app.dispose);
        await app.handleMachineEventForTest('m1', asked());
        // Well past the rate limiter, so silence here is the guard's doing and nothing else.
        clock = clock.add(const Duration(minutes: 5));
        await app.handleMachineEventForTest('m1', asked());
        clock = clock.add(const Duration(minutes: 5));
        await app.handleMachineEventForTest('m1', asked());
        await Future<void>.delayed(Duration.zero);
        expect(played, [AlertKind.needsYou.sound]);
      },
    );

    test('a DIFFERENT question from the same agent is heard', () async {
      final app = wired();
      addTearDown(app.dispose);
      await app.handleMachineEventForTest('m1', asked(requestId: 'q_1'));
      clock = clock.add(const Duration(minutes: 5));
      await app.handleMachineEventForTest(
        'm1',
        asked(requestId: 'q_2', prompt: 'Overwrite the file?'),
      );
      await Future<void>.delayed(Duration.zero);
      // Two questions, two answers owed, and far enough apart that the gap is not the reason.
      expect(played, [AlertKind.needsYou.sound, AlertKind.needsYou.sound]);
    });

    test('a finished turn is heard, with its own sound', () async {
      final app = wired();
      addTearDown(app.dispose);
      await app.handleMachineEventForTest('m1', {
        'type': 'turn_summary',
        'agentId': 'a1',
        'payload': {
          'agentId': 'a1',
          'notification': {'id': 'result-a1', 'kind': 'done'},
        },
      });
      await Future<void>.delayed(Duration.zero);
      expect(played, [AlertKind.done.sound]);
    });

    test(
      'a finished turn also raises a banner, named after the agent',
      () async {
        final app = wired();
        addTearDown(app.dispose);
        app.machineStates['m1']!.agents = [
          const Agent(id: 'a1', name: 'Respond to greeting', engine: 'codex'),
        ];
        await app.handleMachineEventForTest('m1', {
          'type': 'turn_summary',
          'agentId': 'a1',
          'payload': {
            'agentId': 'a1',
            'notification': {'id': 'result-a1', 'kind': 'done'},
          },
        });
        final raised = app.agentAlerts.alerts;
        expect(raised, hasLength(1));
        // The agent's own NAME. A banner naming a uuid tells nobody which pane to look at.
        expect(raised.single.title, 'Respond to greeting');
        expect(raised.single.kind, AlertKind.done);
        expect(raised.single.agentId, 'a1');
      },
    );

    test(
      'a question raises a banner too, and a re-announced one does not',
      () async {
        final app = wired();
        addTearDown(app.dispose);
        await app.handleMachineEventForTest('m1', asked());
        clock = clock.add(const Duration(minutes: 5));
        await app.handleMachineEventForTest('m1', asked());
        expect(app.agentAlerts.alerts, hasLength(1));
        expect(app.agentAlerts.alerts.single.kind, AlertKind.needsYou);
      },
    );

    // #5766: the frames as the daemon sends them for a turn that its usage limit refused. Its recap calls it finished,
    // but where the engine's own menu is open by then.
    for (final hasMenu in [false, true]) {
      test(
        'an agent at its usage limit is not heard as finished, ${hasMenu ? 'with' : 'without'} its menu',
        () async {
          final app = wired();
          addTearDown(app.dispose);
          Future<void> limit(Map<String, dynamic>? state) =>
              app.handleMachineEventForTest('m1', {
                'type': 'agent_synced',
                'payload': {
                  'agent': {
                    'id': 'a1',
                    'name': 'Respond to greeting',
                    'engine': 'claude',
                    'terminal': {'available': true},
                    'accountState': ?state,
                  },
                },
              });
          await limit({'show': 'choice', 'stop': 'a-stop', 'from': 'default'});
          if (hasMenu) {
            await app.handleMachineEventForTest(
              'm1',
              asked(prompt: 'What do you want to do?'),
            );
          }
          // Well past the rate limiter, as above.
          clock = clock.add(const Duration(minutes: 5));
          await app.handleMachineEventForTest('m1', {
            'type': 'turn_summary',
            'agentId': 'a1',
            'payload': {
              'summary': 'made up',
              'notification': hasMenu ? null : {'id': 'r', 'kind': 'done'},
            },
          });
          await Future<void>.delayed(Duration.zero);
          expect(app.agentAlerts.alerts.single.sentence, 'Waiting on you');
          expect(app.agentUnread.kindFor('m1', 'a1'), AlertKind.needsYou);
          expect(played, [AlertKind.needsYou.sound]);

          // Its answer leaves nothing behind: the refused turn is no good news.
          if (hasMenu) await app.handleMachineEventForTest('m1', closed());
          await limit(null);
          expect(app.agentUnread.count, 0);
          expect(notificationInbox(app), isEmpty);
          expect(app.agentAlerts.alerts, isEmpty);
        },
      );
    }

    test('both moments mark the harness unread, whatever the switches say', () async {
      // The mark is not an interruption — it sits still until somebody goes looking — so it is
      // deliberately outside the banner and sound switches. Somebody who turned the noisy halves
      // off still wants the window to say which agent moved while they were away.
      final app = AppNotifier(
        config: AppConfig.dev,
        authSession: AuthSession(),
        alerts: AlertSounds(store: store(on: false), channel: channel),
        agentAlerts: AgentAlerts(store: ScreenAlertStore(storage: _Memory())),
      );
      addTearDown(app.dispose);
      app.machines = [_machine];
      app.machineStates['m1'] = MachineState(_machine);

      await app.handleMachineEventForTest('m1', {
        'type': 'turn_summary',
        'agentId': 'a1',
        'payload': {
          'agentId': 'a1',
          'notification': {'id': 'result-a1', 'kind': 'done'},
        },
      });
      expect(app.agentUnread.kindFor('m1', 'a1'), AlertKind.done);
      expect(app.agentAlerts.alerts, isEmpty, reason: 'banners were off');

      await app.handleMachineEventForTest('m1', asked());
      expect(app.agentUnread.kindFor('m1', 'a1'), AlertKind.needsYou);

      // Going to a BLOCKED harness is not answering it, so the mark stays: the
      // badge counts what is still waiting on a person (owner, 2026-09-24).
      app.markAgentSeen('m1', 'a1');
      expect(app.agentUnread.count, 1);

      // Answering is what makes it read, wherever that happened.
      await app.handleMachineEventForTest('m1', {
        'type': 'commander_question_close',
        'agentId': 'a1',
        'payload': {'requestId': asked()['payload']['requestId']},
      });
      expect(app.agentUnread.count, 0);
    });

    test('a deleted harness stops being counted', () async {
      final app = wired();
      addTearDown(app.dispose);
      await app.handleMachineEventForTest('m1', asked());
      expect(app.agentUnread.count, 1);
      await app.handleMachineEventForTest('m1', {
        'type': 'agent_deleted',
        'payload': {'agentId': 'a1'},
      });
      expect(app.agentUnread.count, 0);
    });

    test('nothing is heard while the switch is off', () async {
      final off = store(on: false);
      final app = AppNotifier(
        config: AppConfig.dev,
        authSession: AuthSession(),
        alerts: AlertSounds(store: off, channel: channel),
      );
      addTearDown(app.dispose);
      app.machines = [_machine];
      app.machineStates['m1'] = MachineState(_machine);
      await app.handleMachineEventForTest('m1', asked());
      await app.handleMachineEventForTest('m1', {
        'type': 'turn_summary',
        'agentId': 'a1',
        'payload': {
          'agentId': 'a1',
          'notification': {'id': 'result-a1', 'kind': 'done'},
        },
      });
      await Future<void>.delayed(Duration.zero);
      expect(played, isEmpty);
    });
  });

  // ── the harness you are already looking at ────────────────────────────────────────────────────
  //
  // A sound, a banner and a count are three ways of saying "look over here". All three are noise
  // about the pane already in front of you.

  // ── what the person can see ──────────────────────────────────────────────────────────────────
  //
  // A tab of three harnesses is three terminals on screen at once. A turn finishing in any of them
  // is visible the moment it happens, so none of them earns a sound, a banner or a count. The
  // harnesses on OTHER tabs are the ones nobody can see, and those are what a notification is for.

  group('the visible tab', () {
    late List<String> played;
    const channel = MethodChannel('harness/swarm_tabs');

    setUp(() {
      played = [];
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
            if (call.method == 'playAlert') {
              played.add((call.arguments as Map)['sound'] as String);
            }
            return null;
          });
    });

    tearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, null);
    });

    TerminalSession session(String machineId, String agentId) =>
        TerminalSession(
          machineId: machineId,
          agentId: agentId,
          agentName: agentId,
          engineId: 'codex',
          send: (_, _) async => true,
          sendBinary: (_) async => true,
        );

    /// The scenario, built with REAL tabs: A, B, C on tab X; D, E on tab Y; tab X in front.
    ///
    /// A stub connection is what lets tabs be built and switched without dialling a machine —
    /// without one, announcing the new focus hangs the test rather than failing it.
    ({AppNotifier app, String x, String y}) fiveHarnesses({
      AppLifecycleState state = AppLifecycleState.resumed,
    }) {
      final app = AppNotifier(
        config: AppConfig.dev,
        authSession: AuthSession(),
        alerts: AlertSounds(
          store: AlertSoundStore(storage: _Memory())..value = true,
          channel: channel,
        ),
        agentAlerts: AgentAlerts(
          store: ScreenAlertStore(storage: _Memory())..value = true,
        ),
        connectionForTest: (_) => _Silent(),
      )..lifecycle = () => state;
      app.machines = [_machine];
      app.machineStates['m1'] = MachineState(_machine)
        ..agents = [
          for (final id in ['A', 'B', 'C', 'D', 'E'])
            Agent(id: id, name: id, engine: 'codex'),
        ];
      final x = app.activeSwarmId;
      for (final id in ['A', 'B', 'C']) {
        app.adoptSessionForTest(session('m1', id));
      }
      app.newSwarm(newTabPage: true);
      final y = app.activeSwarmId;
      for (final id in ['D', 'E']) {
        app.adoptSessionForTest(session('m1', id));
      }
      app.selectSwarm(x, attachPending: false);
      return (app: app, x: x, y: y);
    }

    var resultSequence = 0;
    Future<void> finish(
      AppNotifier a,
      String agentId, {
      String machineId = 'm1',
    }) => a.handleMachineEventForTest(machineId, {
      'type': 'turn_summary',
      'agentId': agentId,
      'payload': {
        'agentId': agentId,
        'notification': {'id': 'result-${resultSequence++}', 'kind': 'done'},
      },
    });

    test('harnesses on the tab in front of you finish silently; one on another tab does not', () async {
      final t = fiveHarnesses();
      addTearDown(t.app.dispose);
      expect(t.app.activeSwarmId, t.x);

      await finish(t.app, 'A');
      await finish(t.app, 'B');
      await Future<void>.delayed(Duration.zero);
      // A and B are on screen: nothing to count, show or hear — and that is true of B as much as
      // of whichever pane holds the cursor.
      expect(t.app.agentUnread.count, 0);
      expect(t.app.agentAlerts.alerts, isEmpty);
      expect(played, isEmpty);

      await finish(t.app, 'D');
      await Future<void>.delayed(Duration.zero);
      // D is on tab Y, which nobody can see.
      expect(t.app.agentUnread.count, 1);
      expect(t.app.agentUnread.kindFor('m1', 'D'), AlertKind.done);
      expect(t.app.agentAlerts.alerts.single.agentId, 'D');
      expect(played, [AlertKind.done.sound]);
    });

    test('a question counts wherever it is — the visible tab included', () async {
      // The opposite of a finished turn, and deliberately. News about a pane in
      // front of you is noise; a question is a JOB, owed until it is answered,
      // and being looked at is not an answer (owner, 2026-09-24).
      //
      // Skipping it here was also self-defeating: a question asks the window to
      // bring its agent forward, so "already on screen" was true by the time
      // anyone could ask — the mark was never raised at all, and looking away
      // afterwards left nothing behind.
      final t = fiveHarnesses();
      addTearDown(t.app.dispose);
      await t.app.handleMachineEventForTest('m1', asked(agentId: 'C'));
      expect(t.app.agentUnread.kindFor('m1', 'C'), AlertKind.needsYou);

      await t.app.handleMachineEventForTest(
        'm1',
        asked(agentId: 'E', requestId: 'q_e'),
      );
      expect(t.app.agentUnread.kindFor('m1', 'E'), AlertKind.needsYou);
      expect(t.app.agentUnread.count, 2);
    });

    test(
      'switching to the tab clears what FINISHED on it, not what is waiting',
      () async {
        final t = fiveHarnesses();
        addTearDown(t.app.dispose);
        await finish(t.app, 'D');
        await t.app.handleMachineEventForTest(
          'm1',
          asked(agentId: 'E', requestId: 'q_e'),
        );
        expect(t.app.agentUnread.count, 2);

        // Tab Y comes to the front. D and E are both on screen now — with no pane clicked, no row,
        // no banner — and that is the whole of what D was owed: it finished, and it has been seen.
        //
        // E has not. A question is a job, not news: it is still waiting on a person however many
        // times its tab came to the front, and it goes when it is ANSWERED (owner, 2026-09-24).
        t.app.selectSwarm(t.y, attachPending: false);
        expect(t.app.agentUnread.count, 1);
        expect(t.app.agentUnread.kindFor('m1', 'D'), isNull);
        expect(t.app.agentUnread.kindFor('m1', 'E'), AlertKind.needsYou);
      },
    );

    test('switching away does not clear the tab being left', () async {
      final t = fiveHarnesses();
      addTearDown(t.app.dispose);
      await finish(t.app, 'D');
      // Going to Y and straight back to X: only Y's marks were seen.
      t.app.selectSwarm(t.y, attachPending: false);
      t.app.selectSwarm(t.x, attachPending: false);
      await finish(t.app, 'E');
      expect(t.app.agentUnread.kindFor('m1', 'E'), AlertKind.done);
      expect(t.app.agentUnread.kindFor('m1', 'D'), isNull);
    });

    test('with the window behind another app, even the front tab is not being watched', () async {
      // Every pane keeps its place on the tab while the app sits behind a browser, and treating
      // that as being watched would swallow exactly the news this feature exists for.
      final t = fiveHarnesses(state: AppLifecycleState.inactive);
      addTearDown(t.app.dispose);
      await finish(t.app, 'A');
      expect(t.app.agentUnread.kindFor('m1', 'A'), AlertKind.done);
    });

    test(
      'coming back to the window clears the marks on the tab in front of you',
      () async {
        var state = AppLifecycleState.inactive;
        final t = fiveHarnesses();
        addTearDown(t.app.dispose);
        t.app.lifecycle = () => state;
        await finish(
          t.app,
          'A',
        ); // on the front tab, but nobody is looking at the window
        await finish(t.app, 'D'); // on the other tab
        expect(t.app.agentUnread.count, 2);

        // The screen's lifecycle listener calls this on resume.
        state = AppLifecycleState.resumed;
        t.app.seeWatchedAgents();
        expect(
          t.app.agentUnread.kindFor('m1', 'A'),
          isNull,
          reason: 'A is on screen again',
        );
        expect(
          t.app.agentUnread.kindFor('m1', 'D'),
          AlertKind.done,
          reason: 'D still is not',
        );
      },
    );

    test('the same agent id on another machine is not on this tab', () async {
      // Visibility is the machine AND the agent. Matching on the id alone would silence a harness
      // on a different computer that happens to share an id with one on screen.
      final t = fiveHarnesses();
      addTearDown(t.app.dispose);
      const other = Machine(
        machineId: 'm2',
        authMode: MachineAuthMode.remote,
        name: 'other',
      );
      t.app.machines = [_machine, other];
      t.app.machineStates['m2'] = MachineState(other)
        ..agents = [const Agent(id: 'A', name: 'A', engine: 'codex')];
      await finish(t.app, 'A', machineId: 'm2');
      expect(t.app.agentUnread.kindFor('m2', 'A'), AlertKind.done);
    });

    test('the visible set is the whole front tab, not the focused pane', () {
      final t = fiveHarnesses();
      addTearDown(t.app.dispose);
      expect(t.app.visibleOnTabForTest().map((w) => w.agentId).toSet(), {
        'A',
        'B',
        'C',
      });
    });
  });
}
