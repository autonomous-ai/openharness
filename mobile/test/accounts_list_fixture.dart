import 'dart:async';
import 'dart:math';

import 'viewer_app_fixture.dart';

typedef Json = Map<String, dynamic>;

/// A reading of one window, as a computer lists it: the week, an account's one figure, unless [window] says another.
Json windowJson(
  double used, {
  required DateTime at,
  DateTime? resetsAt,
  String window = 'seven_day',
  String? model,
}) => {
  'window': window,
  'model': ?model,
  'usedPercent': used,
  'resetsAt': ?resetsAt?.millisecondsSinceEpoch,
  'at': at.millisecondsSinceEpoch,
};

/// One account, as a computer lists it. [key]: whose it is, the same on every computer. [paused]: left out when not.
Json accountJson(
  String id, {
  String? key,
  int? number,
  String? name,
  String state = 'in',
  DateTime? limitedUntil,
  List<Json> usage = const [],
  bool usageUnavailable = false,
  bool? made,
  bool paused = false,
}) => {
  'id': id,
  'key': key ?? 'key-$id',
  'number': number,
  'name': name,
  'state': state,
  'email': '$id@example.invalid',
  'organization': 'Example',
  'plan': 'max',
  'limitedUntil': ?limitedUntil?.millisecondsSinceEpoch,
  'usage': usage,
  if (usageUnavailable) 'usageUnavailable': true,
  'made': ?made,
  if (paused) 'paused': true,
};

/// A computer's accounts service: it keeps the changes it is asked for, and lists them.
class FakeAccounts {
  FakeAccounts(this.engines, {this.newAgents = const {}});

  final Map<String, List<Json>> engines;
  Map<String, String> newAgents;

  /// By engine: the accounts signed in on other computers only, as `notHere` lists them.
  final notHere = <String, List<Json>>{};

  /// Each engine's agents still to move to another account, as `left` says it; any value, as a computer may send.
  Map<String, Object?> left = const {};

  /// Each engine's Move all, as `moving` says it (#5820).
  Map<String, Json> moving = {};

  /// Whether it says each engine's agents switch to another account (#5982): a Harness from before, such as 0.7.85, doesn't.
  bool switchesAgents = true;

  /// Each `accounts_list {left: true}` waits for it while set: a count still on its way.
  Completer<void>? leftGate;

  /// In place of its own answer to each, or thrown.
  Object? onList, onUpdate;

  /// In place of an add's own answer, or thrown.
  Object? onAdd;

  /// In place of a removal's own answer, or thrown.
  Object? onRemove;

  /// What `engine_sign_in` answers, in turn; the last again once they run out. A cancel takes no turn.
  List<Json> signIns = [];

  /// The folders made, by creation id: one per id, however often it is asked.
  final made = <String, String>{};

  /// The engine of each folder made, by its id.
  final _engineOf = <String, String>{};

  Json get list => {
    'engines': [
      for (final MapEntry(key: engine, value: accounts) in engines.entries)
        {
          'engine': engine,
          'accounts': [
            for (final each in accounts) {...each},
          ],
          'newAgents': newAgents[engine] ?? accounts.firstOrNull?['id'],
          'notHere': notHere[engine] ?? const <Json>[],
          if (left.containsKey(engine)) 'left': left[engine],
          'moving': ?moving[engine],
          if (switchesAgents) 'switchesAgents': true,
        },
    ],
  };

  /// What `accounts_list {left: true}` answers: the counts alone, from memory (cli/src/services/accounts.ts).
  Json get counts => {
    'engines': [
      for (final engine in engines.keys)
        {
          'engine': engine,
          if (left.containsKey(engine)) 'left': left[engine],
          'moving': ?moving[engine],
        },
    ],
  };

  Future<Json> answerList(Json payload) async {
    if (payload['left'] == true) {
      await leftGate?.future;
      return counts;
    }
    return _orElse(onList, () => list);
  }

  Json answerUpdate(Json payload) => _orElse(onUpdate, () {
    final engine = payload['engine'] as String, accounts = engines[engine]!;
    switch (payload['action']) {
      case 'use':
        newAgents = {...newAgents, engine: payload['id'] as String};
      case 'rename':
        accounts.firstWhere((each) => each['id'] == payload['id'])['name'] =
            payload['name'];
      case 'move':
        final count = [
          for (final each in accounts)
            if (each['id'] != payload['id']) ...?(each['agents'] as List?),
        ].length;
        moving = {
          ...moving,
          engine: {
            'moveId': payload['moveId'],
            'to': payload['id'],
            'left': count,
            'moved': <String>[],
            'stayed': <Object?>[],
          },
        };
      case 'stop':
        if (moving[engine] case final batch?) {
          moving = {
            ...moving,
            engine: {...batch, 'left': 0},
          };
        }
      case 'pause':
        final account = accounts.firstWhere(
          (each) => each['id'] == payload['id'],
        );
        if (payload['paused'] == true) {
          account['paused'] = true;
        } else {
          account.remove('paused');
        }
      case 'order':
        final ids = payload['ids'] as List;
        engines[engine] = [
          accounts.first,
          for (final id in ids) accounts.firstWhere((each) => each['id'] == id),
        ];
      default:
        throw refusal('INVALID');
    }
    return list;
  });

  Json answerAdd(Json payload) => _orElse(onAdd, () {
    final engine = payload['engine'] as String;
    final id = made.putIfAbsent(
      payload['creationId'] as String,
      () => 'added-${made.length + 1}',
    );
    _engineOf[id] = engine;
    return {
      'ok': true,
      'account': {'id': id},
    };
  });

  /// Takes the account out of its engine's list; one that is in none is refused, as a computer does.
  Json answerRemove(Json payload) => _orElse(onRemove, () {
    for (final accounts in engines.values) {
      final before = accounts.length;
      accounts.removeWhere((each) => each['id'] == payload['id']);
      if (accounts.length < before) return {'ok': true};
    }
    throw refusal('NOT_FOUND');
  });

  /// Once one is done, a folder that was made is listed, signed in: a computer lists none before.
  Json answerSignIn(Json payload) {
    if (payload['cancel'] == true) return {'ok': true};
    final answer = signIns.length > 1
        ? signIns.removeAt(0)
        : signIns.firstOrNull ?? {'ok': true, 'state': 'starting'};
    final id = payload['account'];
    final engine = _engineOf[id];
    if (answer['state'] == 'done' && engine != null) {
      final accounts = engines.putIfAbsent(engine, () => []);
      if (!accounts.any((each) => each['id'] == id)) {
        final numbers = accounts.map((each) => each['number']).whereType<int>();
        accounts.add(
          accountJson(id as String, number: numbers.fold(0, max) + 1),
        );
      }
    }
    return answer;
  }

  static Json _orElse(Object? said, Json Function() own) => switch (said) {
    null => own(),
    final Json answer => answer,
    _ => throw said,
  };

  void serve(ScriptedConn conn) {
    conn.answers['accounts_list'] = answerList;
    conn.answers['accounts_update'] = answerUpdate;
    conn.answers['accounts_add'] = answerAdd;
    conn.answers['accounts_remove'] = answerRemove;
    conn.answers['engine_sign_in'] = answerSignIn;
  }
}
