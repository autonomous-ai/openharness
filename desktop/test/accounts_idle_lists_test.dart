/// An idle Desktop asks its computers for their accounts' plain list at most once a minute, counted from the ask, and not
/// at all on a steady line (#5999): each plain list makes the daemon look at every engine's sign-in.
library;

import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/accounts_controller.dart';

const _unreachable = <String, dynamic>{'error': 'UNREACHABLE'};

Map<String, dynamic> _list() => {
  'engines': [
    {
      'engine': 'codex',
      'accounts': [
        {
          'id': 'default',
          'key': null,
          'number': null,
          'name': null,
          'email': null,
          'organization': null,
          'plan': null,
          'state': 'unknown',
          'inUse': true,
          'limitedUntil': null,
          'usage': const [],
        },
      ],
      'newAgents': 'default',
      'notHere': const [],
    },
  ],
};

/// This computer's daemon, whose list takes [answerAfter] as a Codex sign-in that gives no answer does, and an idle
/// Desktop that listens to its accounts, in sight and in front.
class _Idle {
  _Idle(this.async) {
    controller = AccountsController(
      computers: () => [(id: 'here', name: 'here', here: true, online: online)],
      ask: _ask,
      foreground: foreground,
      inSight: inSight,
    )..addListener(() {});
  }

  final FakeAsync async;
  late final AccountsController controller;
  final foreground = ValueNotifier(true), inSight = ValueNotifier(true);
  bool online = true;
  Duration answerAfter = const Duration(seconds: 5);
  Map<String, dynamic> reply = _list();

  /// When each plain list was asked for.
  final plain = <Duration>[];
  final _waiting = <Completer<Map<String, dynamic>>>[];

  Future<Map<String, dynamic>> _ask(
    String machine,
    String type,
    Map<String, dynamic> payload,
  ) {
    if (type == 'accounts_list' && payload.isEmpty) plain.add(async.elapsed);
    final answer = Completer<Map<String, dynamic>>(), reply = this.reply;
    _waiting.add(answer);
    Timer(answerAfter, () {
      if (!answer.isCompleted) answer.complete(reply);
      _waiting.remove(answer);
    });
    return answer.future;
  }

  /// The line drops: what was asked over it is answered by nobody.
  void lineDrops() {
    for (final answer in [..._waiting]) {
      if (!answer.isCompleted) answer.complete(_unreachable);
    }
    _waiting.clear();
  }

  void goes() {
    online = false;
    controller.machineGone('here');
    lineDrops();
  }

  void connects() {
    online = true;
    controller.machineConnected('here');
  }

  /// [tick] every [period] for ten minutes.
  void tenMinutes(Duration period, void Function() tick) {
    final end = async.elapsed + const Duration(minutes: 10);
    while (async.elapsed + period <= end) {
      async.elapse(period);
      tick();
    }
    async.elapse(end - async.elapsed);
  }

  /// The seconds between plain lists.
  List<int> get gaps => [
    for (var i = 1; i < plain.length; i++) (plain[i] - plain[i - 1]).inSeconds,
  ];
}

void main() {
  const connectEvery = AccountsController.connectEvery;
  final atMostOncePerMinute = everyElement(
    greaterThanOrEqualTo(connectEvery.inSeconds),
  );

  void idle(String name, void Function(_Idle idle) body) {
    test(name, () {
      fakeAsync((async) {
        final idle = _Idle(async);
        body(idle);
        idle.controller.dispose();
      });
    });
  }

  idle('a steady line is read once, as it connects', (idle) {
    idle.connects();
    idle.tenMinutes(const Duration(seconds: 30), () {});
    expect(idle.plain, [Duration.zero]);
  });

  idle(
    'a line that drops before each list is answered is read once a minute, counted from the ask',
    (idle) {
      idle.connects();
      idle.tenMinutes(const Duration(seconds: 35), () {
        idle.connects();
        idle.async.elapse(const Duration(seconds: 4));
        idle.goes();
      });
      expect(idle.gaps, atMostOncePerMinute);
      expect(idle.plain.length, lessThanOrEqualTo(11));
    },
  );

  idle(
    'a line that comes and goes faster than its list is answered is read once a minute',
    (idle) {
      idle.answerAfter = const Duration(seconds: 35);
      idle.connects();
      idle.tenMinutes(const Duration(seconds: 30), () {
        idle.goes();
        idle.async.elapse(const Duration(seconds: 1));
        idle.connects();
      });
      expect(idle.gaps, atMostOncePerMinute);
      expect(idle.plain.length, lessThanOrEqualTo(11));
    },
  );

  idle('a line that reconnects without going never asks twice at once', (idle) {
    idle.connects();
    idle.tenMinutes(const Duration(seconds: 30), () {
      idle.lineDrops();
      idle.connects();
    });
    expect(idle.gaps, atMostOncePerMinute);
    expect(idle.plain.length, lessThanOrEqualTo(11));
  });

  idle('a list that fails is not read again each time the app comes in front', (
    idle,
  ) {
    idle
      ..reply = _unreachable
      ..answerAfter = Duration.zero;
    idle.connects();
    idle.tenMinutes(const Duration(seconds: 30), () {
      idle.foreground.value = false;
      idle.foreground.value = true;
    });
    expect(idle.gaps, atMostOncePerMinute);
    expect(idle.plain.length, lessThanOrEqualTo(11));
  });

  idle(
    'back in front on a computer that cannot list accounts starts no minute: its update is read as it reconnects',
    (idle) {
      idle.reply = {'error': 'UNSUPPORTED'};
      idle.connects();
      idle.async.elapse(const Duration(minutes: 5));
      idle.foreground.value = false;
      idle.foreground.value = true;
      idle.async.elapse(const Duration(seconds: 20));
      idle.reply = _list();
      idle.connects();
      idle.async.elapse(const Duration(minutes: 2));
      expect(idle.plain, [
        Duration.zero,
        const Duration(minutes: 5, seconds: 20),
      ]);
    },
  );
}
