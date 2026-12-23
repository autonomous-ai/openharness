import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/last_opened_agent.dart';
import 'package:harness_mobile/notify/system_notices.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import 'agent_pager_fixture.dart';

typedef Json = Map<String, dynamic>;

/// What an agent's frame says of its account at a limit, with another one to go to.
const choiceState = <String, dynamic>{
  'show': 'choice',
  'stop': 'stop-1',
  'from': 'id-from',
  'to': 'id-to',
};

/// The rows of Claude Code's own menu at its limit, as the daemon tells it (cli/src/cable/limitMenu.ts).
const limitMenuRows = [
  'Stop and wait for limit to reset',
  'Wait here, then continue automatically at 3:45pm',
  'Upgrade your plan',
];

/// A computer with accounts: what it is asked of them, and what it answers.
class AccountsConn extends PagerConn {
  final asked = <(String, Json)>[];

  /// The names it gives, or its refusal as an `error`.
  Json choices = const {'choices': <Object>[]};

  /// Answers a tap, or throws its refusal.
  FutureOr<Json> Function(Json payload) onSwitch = (_) => const {'ok': true};

  List<Json> sent(String type) => [
    for (final (asked, payload) in asked)
      if (asked == type) payload,
  ];

  @override
  Future<Json> request(
    String type, {
    Json payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    asked.add((type, payload));
    return switch (type) {
      'accounts_choices' when choices['error'] != null => throw refusal(
        type,
        choices,
      ),
      'accounts_choices' => choices,
      'accounts_switch' => await onSwitch(payload),
      _ => const {},
    };
  }
}

WsRequestFailure refusal(String type, Json answer) => WsRequestFailure(
  responseType: '${type}_result',
  code: '${answer['error']}',
);

/// `accounts_choices` of one agent at [choiceState].
Json namedChoice({
  String agentId = 'b',
  String stop = 'stop-1',
  String? from = 'Personal',
  String? to = 'Work',
  bool codex = false,
}) => {
  'choices': [
    {
      'agentId': agentId,
      'state': {...choiceState, 'stop': stop},
      'from': from,
      'to': to,
      'codex': codex,
    },
  ],
};

/// [id] as its computer tells it, with [state] of its account.
Json agentFrame(String id, String engine, Json? state) => {
  'id': id,
  'name': id,
  'engine': engine,
  'terminal': {'available': true},
  'accountState': ?state,
};

extension AccountFrames on AppNotifier {
  /// The frame of [id] comes, with what its computer says of its account.
  Future<void> accountFrame(
    Json? state, {
    String id = 'b',
    String engine = 'claude',
  }) => handleEventForTest('m', {
    'type': 'agent_synced',
    'payload': {'agent': agentFrame(id, engine, state)},
  });

  Future<void> frameOf(
    String type, [
    Json payload = const {},
    String id = 'b',
  ]) => handleEventForTest('m', {
    'type': type,
    'agentId': id,
    'payload': payload,
  });

  /// Claude Code's own menu at its limit opens in the pane of [id], with [rows].
  Future<void> limitMenu({
    String requestId = 'menu',
    String id = 'b',
    List<String> rows = limitMenuRows,
  }) => question(
    requestId,
    id: id,
    prompt: 'What do you want to do?',
    options: rows,
  );

  Future<void> question(
    String requestId, {
    String id = 'b',
    String prompt = 'Which database?',
    List<String> options = const ['Postgres', 'SQLite'],
  }) => frameOf('commander_question', {
    'requestId': requestId,
    'questions': [
      {'key': prompt, 'q': prompt, 'options': options},
    ],
  }, id);

  Future<void> questionClosed(String requestId) =>
      frameOf('commander_question_close', {'requestId': requestId});
}

/// What reaches the OS notification centre, and what is taken from it.
class RecordingNotices extends SilentSystemNotices {
  final shown = <AgentNoticeMessage>[];
  final up = <AgentRef>{};

  /// Those that make a sound.
  List<AgentNoticeMessage> get rung => [
    for (final each in shown)
      if (!each.quiet) each,
  ];

  @override
  Future<void> show(AgentNoticeMessage message) async {
    shown.add(message);
    up.add(message.agent);
  }

  @override
  Future<void> cancel(AgentRef agent) async => up.remove(agent);
}

/// The phone is put away for this test.
void putAway(TestWidgetsFlutterBinding binding) {
  for (final state in [
    AppLifecycleState.resumed,
    AppLifecycleState.inactive,
    AppLifecycleState.hidden,
  ]) {
    binding.handleAppLifecycleStateChanged(state);
  }
  addTearDown(() {
    binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
  });
}
