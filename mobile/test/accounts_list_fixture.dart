import 'dart:async';

import 'viewer_app_fixture.dart';

typedef Json = Map<String, dynamic>;

/// A reading of one window, as a computer lists it.
Json windowJson(
  double used, {
  required DateTime at,
  DateTime? resetsAt,
  String window = 'five_hour',
  String? model,
}) => {
  'window': window,
  'model': ?model,
  'usedPercent': used,
  'resetsAt': ?resetsAt?.millisecondsSinceEpoch,
  'at': at.millisecondsSinceEpoch,
};

/// One account, as a computer lists it. [key]: whose it is, the same on every computer.
Json accountJson(
  String id, {
  String? key,
  int? number,
  String? name,
  String state = 'in',
  DateTime? limitedUntil,
  List<Json> usage = const [],
  bool usageUnavailable = false,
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
};

/// A computer's accounts service: it keeps the changes it is asked for, and lists them.
class FakeAccounts {
  FakeAccounts(this.engines, {this.newAgents = const {}});

  final Map<String, List<Json>> engines;
  Map<String, String> newAgents;

  /// Each engine's agents still to move to another account, as `left` says it; any value, as a computer may send.
  Map<String, Object?> left = const {};

  /// Each engine's Move all, as `moving` says it (#5820).
  Map<String, Json> moving = {};

  /// Each `accounts_list {left: true}` waits for it while set: a count still on its way.
  Completer<void>? leftGate;

  /// In place of its own answer to each, or thrown.
  Object? onList, onUpdate;

  Json get list => {
    'engines': [
      for (final MapEntry(key: engine, value: accounts) in engines.entries)
        {
          'engine': engine,
          'accounts': [
            for (final each in accounts) {...each},
          ],
          'newAgents': newAgents[engine] ?? accounts.firstOrNull?['id'],
          if (left.containsKey(engine)) 'left': left[engine],
          'moving': ?moving[engine],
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

  static Json _orElse(Object? said, Json Function() own) => switch (said) {
    null => own(),
    final Json answer => answer,
    _ => throw said,
  };

  void serve(ScriptedConn conn) {
    conn.answers['accounts_list'] = answerList;
    conn.answers['accounts_update'] = answerUpdate;
  }
}
