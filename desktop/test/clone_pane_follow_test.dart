// The Desktop's follow of one clone tile (#5664, the plan's wire contract):
// the create, the watch with its last revision, the status at the end, and
// the 10 s back-off that keeps a bad answer from looping at network speed.
import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/clone_pane.dart';
import 'package:harness/state/clone_pane_follow.dart';
import 'package:harness/ws/ws_conn.dart';

typedef _Asked = ({
  String type,
  Map<String, dynamic> payload,
  Duration timeout,
  Completer<Map<String, dynamic>> answer,
});

/// A machine that answers only when the test says.
class _Machine {
  final asked = <_Asked>[];

  /// The statuses asked while the create was still out, apart from [asked].
  final early = <_Asked>[];
  bool _creating = false;

  Future<Map<String, dynamic>> request(
    String type,
    Map<String, dynamic> payload,
    Duration timeout,
  ) {
    final answer = Completer<Map<String, dynamic>>();
    (type == 'agent_create_status' && _creating ? early : asked).add((
      type: type,
      payload: payload,
      timeout: timeout,
      answer: answer,
    ));
    if (type != 'agent_create') return answer.future;
    _creating = true;
    return answer.future.whenComplete(() => _creating = false);
  }

  _Asked get last => asked.last;
  List<String> get types => [for (final a in asked) a.type];
}

WsRequestFailure _refused(String code) =>
    WsRequestFailure(responseType: 'x_result', code: code);

ClonePane _clone() => ClonePane(
  machineId: 'm',
  creationId: 'creation-1',
  repository: 'owner/big-repo',
  repositoryUrl: 'https://github.com/owner/big-repo.git',
  choices: const {
    'engine': 'codex',
    'projectSource': 'remote',
    'repositoryUrl': 'https://github.com/owner/big-repo.git',
  },
);

Map<String, dynamic> _watch(int revision, String? phase, {int? percent}) => {
  'revision': revision,
  'clone': phase == null
      ? null
      : {'repository': 'owner/big-repo', 'phase': phase, 'percent': ?percent},
};

void main() {
  late _Machine machine;
  late List<Map<String, dynamic>> created;
  var cancelled = 0, held = 0;

  ClonePaneFollow follow() {
    machine = _Machine();
    created = [];
    cancelled = held = 0;
    return ClonePaneFollow(
      clone: _clone(),
      request: machine.request,
      onCreated: created.add,
      onCancelled: () => cancelled++,
      onHeld: () => held++,
    );
  }

  test('sends the create with its choices and creation id', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      expect(machine.last.type, 'agent_create');
      expect(machine.last.payload, {
        'engine': 'codex',
        'projectSource': 'remote',
        'repositoryUrl': 'https://github.com/owner/big-repo.git',
        'creationId': 'creation-1',
      });
      f.dispose();
    });
  });

  test('asks whether the machine has the start while the create is out; '
      'missing is asked again, at the short gaps, then every 10 s', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      expect(machine.early.single.payload, {'creationId': 'creation-1'});
      var asked = 1;
      for (final gap in const [500, 1000, 2000, 4000, 10000]) {
        machine.early.last.answer.complete({'state': 'missing'});
        async.elapse(Duration(milliseconds: gap - 1));
        expect(machine.early, hasLength(asked), reason: 'not before $gap ms');
        async.elapse(const Duration(milliseconds: 1));
        expect(machine.early, hasLength(++asked));
        expect(f.failure, isNull);
      }
      f.dispose();
      expect(async.pendingTimers, isEmpty);
    });
  });

  test('missing from a status asked before the create answered ends '
      'nothing', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'pending'});
      async.flushMicrotasks();
      machine.early.single.answer.complete({'state': 'missing'});
      async.flushMicrotasks();
      expect(f.failure, isNull);
      expect(f.following, isTrue);
      f.dispose();
    });
  });

  test('a create that never reached the machine: missing once it is over '
      'says so', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      machine.last.answer.completeError(TimeoutException('create'));
      async.flushMicrotasks();
      machine.last.answer.complete(_watch(0, null));
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'missing'});
      async.flushMicrotasks();
      expect(f.failure?.code, 'missing');
      f.dispose();
    });
  });

  // A clone seen running is not its start held: the desk waits for that word.
  test('neither the create nor the first status answered: the status is asked '
      'beside the watch, at the gaps, until the machine holds the start', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      final dropped = Exception('WS disconnected');
      machine.last.answer.completeError(dropped);
      machine.early.single.answer.completeError(dropped);
      async.flushMicrotasks();
      List<_Asked> asked(String type) => [
        for (final request in machine.asked)
          if (request.type == type) request,
      ];
      var percent = 0;
      void clones() {
        final watch = asked('project_clone_watch').last;
        expect(watch.answer.isCompleted, isFalse, reason: 'one at a time');
        percent++;
        watch.answer.complete(_watch(percent, 'receiving', percent: percent));
        async.flushMicrotasks();
      }

      clones();
      var statuses = 0;
      for (final gap in const [500, 1000, 2000, 4000, 10000, 10000]) {
        async.elapse(Duration(milliseconds: gap - 1));
        clones();
        expect(asked('agent_create_status'), hasLength(statuses));
        async.elapse(const Duration(milliseconds: 1));
        expect(asked('agent_create_status'), hasLength(++statuses));
        // None beside one that is still out.
        async.elapse(const Duration(seconds: 9));
        clones();
        expect(asked('agent_create_status'), hasLength(statuses));
        expect(held, 0);
        if (statuses == 6) break;
        asked('agent_create_status').last.answer.completeError(dropped);
        async.flushMicrotasks();
      }
      asked('agent_create_status').last.answer.complete({'state': 'pending'});
      async.flushMicrotasks();
      expect(held, 1);
      for (var i = 0; i < 6; i++) {
        async.elapse(const Duration(seconds: 10));
        clones();
      }
      expect(asked('agent_create_status'), hasLength(statuses));
      expect(f.progress?.percent, percent);

      // Its end is asked about from the first gap again.
      asked('project_clone_watch').last.answer
          .complete(_watch(percent + 1, 'done'));
      async.flushMicrotasks();
      asked('agent_create_status').last.answer.complete({'state': 'pending'});
      async.elapse(const Duration(milliseconds: 500));
      expect(asked('agent_create_status'), hasLength(statuses + 2));
      f.dispose();
      expect(async.pendingTimers, isEmpty);
    });
  });

  test('missing from a status asked before a create that is never answered is '
      'asked again', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      machine.last.answer.completeError(TimeoutException('create'));
      async.flushMicrotasks();
      machine.last.answer.complete(_watch(1, 'receiving', percent: 1));
      async.flushMicrotasks();
      machine.early.single.answer.complete({'state': 'missing'});
      async.elapse(const Duration(milliseconds: 500));
      expect(f.failure, isNull);
      expect(machine.last.type, 'agent_create_status');
      machine.last.answer.complete({'state': 'pending'});
      async.flushMicrotasks();
      expect(held, 1);
      f.dispose();
    });
  });

  test('watches with the last revision and repaints on each answer', () {
    fakeAsync((async) {
      final f = follow()..start();
      var paints = 0;
      f.addListener(() => paints++);
      async.flushMicrotasks();
      machine.last.answer.complete({
        'creationId': 'creation-1',
        'state': 'pending',
      });
      async.flushMicrotasks();
      expect(machine.last.type, 'project_clone_watch');
      expect(machine.last.payload, {
        'repositoryUrl': 'https://github.com/owner/big-repo.git',
      });
      expect(machine.last.timeout, const Duration(seconds: 30));

      machine.last.answer.complete(_watch(4, 'receiving', percent: 10));
      async.flushMicrotasks();
      expect(f.progress?.percent, 10);
      expect(paints, 1);
      expect(machine.last.payload['after'], 4);

      machine.last.answer.complete(_watch(5, 'receiving', percent: 48));
      async.flushMicrotasks();
      expect(f.progress?.percent, 48);
      expect(paints, 2);
      expect(machine.last.payload['after'], 5);

      // Held 20 s with nothing new: the same revision, no repaint.
      machine.last.answer.complete(_watch(5, 'receiving', percent: 48));
      async.flushMicrotasks();
      expect(paints, 2);
      expect(machine.last.type, 'project_clone_watch');
      f.dispose();
    });
  });

  test('an older CLI: no numbers, no Cancel, status every 10 s', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'pending'});
      async.flushMicrotasks();
      machine.last.answer.completeError(_refused('UNSUPPORTED'));
      async.flushMicrotasks();
      expect(f.supportsCancel, isFalse);
      final before = machine.asked.length;
      async.elapse(const Duration(seconds: 9));
      expect(machine.asked.length, before);
      async.elapse(const Duration(seconds: 1));
      expect(machine.last.type, 'agent_create_status');
      expect(machine.last.payload, {'creationId': 'creation-1'});
      machine.last.answer.complete({'state': 'pending'});
      async.flushMicrotasks();
      async.elapse(const Duration(seconds: 10));
      expect(machine.types.where((t) => t == 'agent_create_status').length, 2);
      expect(machine.types.where((t) => t == 'project_clone_watch').length, 1);
      f.dispose();
    });
  });

  test('a guest\'s start is followed by its status alone', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'pending'});
      async.flushMicrotasks();
      machine.last.answer.completeError(_refused('OWNER_REQUIRED'));
      async.flushMicrotasks();
      expect(f.supportsCancel, isFalse);
      f.dispose();
    });
  });

  for (final (name, bad) in <(String, Object)>[
    ('a malformed answer', <String, dynamic>{'clone': null}),
    ('TOO_MANY_WATCHES', _refused('TOO_MANY_WATCHES')),
    ('SERVICE_UNAVAILABLE', _refused('SERVICE_UNAVAILABLE')),
    ('a timeout', TimeoutException('watch')),
  ]) {
    test('$name waits 10 s before the next watch', () {
      fakeAsync((async) {
        final f = follow()..start();
        async.flushMicrotasks();
        machine.last.answer.complete({'state': 'pending'});
        async.flushMicrotasks();
        machine.last.answer.complete(_watch(2, 'receiving', percent: 30));
        async.flushMicrotasks();
        if (bad is Map<String, dynamic>) {
          machine.last.answer.complete(bad);
        } else {
          machine.last.answer.completeError(bad);
        }
        async.flushMicrotasks();
        final before = machine.asked.length;
        async.elapse(const Duration(seconds: 9));
        expect(machine.asked.length, before, reason: 'nothing within 9 s');
        // The last numbers stay.
        expect(f.progress?.percent, 30);
        async.elapse(const Duration(seconds: 1));
        expect(machine.asked.length, before + 1);
        expect(machine.last.type, 'project_clone_watch');
        expect(machine.last.payload['after'], 2);
        f.dispose();
      });
    });
  }

  for (final end in ['done', 'failed', 'cancelled', null]) {
    test('the end (${end ?? 'clone: null'}) asks agent_create_status once', () {
      fakeAsync((async) {
        final f = follow()..start();
        async.flushMicrotasks();
        machine.last.answer.complete({'state': 'pending'});
        async.flushMicrotasks();
        machine.last.answer.complete(_watch(7, end));
        async.flushMicrotasks();
        expect(machine.last.type, 'agent_create_status');
        expect(
          machine.types.where((t) => t == 'agent_create_status').length,
          1,
        );
        f.dispose();
      });
    });
  }

  test('pending while the clone runs goes back to watching', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'pending'});
      async.flushMicrotasks();
      machine.last.answer.complete(_watch(3, 'receiving', percent: 5));
      async.flushMicrotasks();
      expect(machine.last.type, 'project_clone_watch');
      expect(machine.last.payload['after'], 3);
      f.dispose();
    });
  });

  // #5664 review I2: the agent starts a moment after the clone's end, so the
  // status asked at `done` reads `pending`; a watch of a clone that cannot
  // change again was held its full 20 s before the tile filled.
  for (final end in ['done', 'failed', 'cancelled', null]) {
    test('pending after the end (${end ?? 'clone: null'}) asks the status '
        'again within a second, backing off, and never watches again', () {
      fakeAsync((async) {
        final f = follow()..start();
        async.flushMicrotasks();
        machine.last.answer.complete({'state': 'pending'});
        async.flushMicrotasks();
        // The clone was seen, so a later `clone: null` is its end.
        machine.last.answer.complete(_watch(2, 'receiving', percent: 90));
        async.flushMicrotasks();
        machine.last.answer.complete(_watch(end == null ? 0 : 3, end));
        async.flushMicrotasks();
        expect(machine.last.type, 'agent_create_status');
        final watches = machine.types.where((t) => t == 'project_clone_watch');
        final watched = watches.length;
        for (final gap in const [500, 1000, 2000, 4000, 10000, 10000]) {
          machine.last.answer.complete({
            'creationId': 'creation-1',
            'state': 'pending',
          });
          async.flushMicrotasks();
          final before = machine.asked.length;
          async.elapse(Duration(milliseconds: gap - 1));
          expect(machine.asked.length, before, reason: 'not before $gap ms');
          async.elapse(const Duration(milliseconds: 1));
          expect(machine.asked.length, before + 1);
          expect(machine.last.type, 'agent_create_status');
        }
        expect(
          machine.types.where((t) => t == 'project_clone_watch').length,
          watched,
        );
        machine.last.answer.complete({
          'creationId': 'creation-1',
          'state': 'created',
          'agent': {'id': 'a1', 'engine': 'codex'},
        });
        async.flushMicrotasks();
        expect(created, hasLength(1));
        f.dispose();
      });
    });
  }

  test('created hands the answer over and ends the follow', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'pending'});
      async.flushMicrotasks();
      machine.last.answer.complete(_watch(3, 'done'));
      async.flushMicrotasks();
      final answer = {
        'creationId': 'creation-1',
        'state': 'created',
        'agent': {'id': 'a1', 'engine': 'codex'},
      };
      machine.last.answer.complete(answer);
      async.flushMicrotasks();
      expect(created, [answer]);
      final before = machine.asked.length;
      async.elapse(const Duration(minutes: 1));
      expect(machine.asked.length, before);
      f.dispose();
    });
  });

  test('a failure keeps its code, its words and a refusal of access', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      machine.last.answer.complete({
        'creationId': 'creation-1',
        'state': 'failed',
        'failure': {
          'code': 'CLONE_FAILED',
          'detail': 'Could not access this repository.',
          'access': 'denied',
        },
      });
      async.flushMicrotasks();
      expect(f.failure?.code, 'CLONE_FAILED');
      expect(f.failure?.detail, 'Could not access this repository.');
      expect(f.failure?.accessDenied, isTrue);
      expect(machine.asked, hasLength(1));
      f.dispose();
    });
  });

  test('Cancel sends one cancel, then asks the status; cancelled ends it', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'pending'});
      async.flushMicrotasks();
      unawaited(f.cancel());
      unawaited(f.cancel());
      async.flushMicrotasks();
      expect(
        machine.types.where((t) => t == 'project_clone_cancel'),
        hasLength(1),
      );
      expect(f.cancelling, isTrue);
      machine.last.answer.complete({'cancelled': true});
      async.flushMicrotasks();
      expect(machine.last.type, 'agent_create_status');
      machine.last.answer.complete({
        'state': 'failed',
        'failure': {'code': 'CLONE_CANCELLED'},
      });
      async.flushMicrotasks();
      expect(cancelled, 1);
      expect(f.failure, isNull);
      f.dispose();
    });
  });

  // #5664 review I4: a Cancel that found no clone yet (the create still held
  // before its clone was admitted) left Cancel and × dead for the rest of
  // the clone.
  test('a Cancel that found no clone can be pressed again', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'pending'});
      async.flushMicrotasks();
      unawaited(f.cancel());
      async.flushMicrotasks();
      machine.last.answer.complete({'cancelled': false});
      async.flushMicrotasks();
      expect(f.cancelling, isFalse);
      unawaited(f.cancel());
      async.flushMicrotasks();
      expect(
        machine.types.where((t) => t == 'project_clone_cancel'),
        hasLength(2),
      );
      expect(f.cancelling, isTrue);
      f.dispose();
    });
  });

  // #5664 review M3: the machine's Cancel is the kill, then git's close
  // waited up to 10 s, then the run's end up to 10 s more; a 10 s wait here
  // gave up first and offered Cancel again while it went on.
  test('a Cancel waits 30 s for the machine to answer', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'pending'});
      async.flushMicrotasks();
      unawaited(f.cancel());
      async.flushMicrotasks();
      expect(machine.last.type, 'project_clone_cancel');
      expect(machine.last.timeout, const Duration(seconds: 30));
      f.dispose();
    });
  });

  // #5664 review M7: a failed status with no failure was asked again every
  // 10 s forever.
  test('a failed status with no failure is a failure', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'failed'});
      async.flushMicrotasks();
      expect(f.failure?.code, 'CLONE_FAILED');
      final before = machine.asked.length;
      async.elapse(const Duration(minutes: 1));
      expect(machine.asked.length, before);
      f.dispose();
    });
  });

  test('a create refused before any receipt is that failure', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      machine.last.answer.completeError(_refused('INVALID_REPOSITORY'));
      async.flushMicrotasks();
      expect(f.failure?.code, 'INVALID_REPOSITORY');
      f.dispose();
    });
  });

  test('a status the machine has no record of says so', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'pending'});
      async.flushMicrotasks();
      machine.last.answer.complete(_watch(0, null));
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'missing'});
      async.flushMicrotasks();
      expect(f.failure?.code, 'missing');
      f.dispose();
    });
  });

  // A core that restarts mid-clone answers `unconfirmed` for good (cli
  // agentCreationReceipt.ts): asked again every 10 s, the tile waited for ever.
  for (final end in ['done', 'failed', null]) {
    test('unconfirmed while the clone runs is watched on; at its end '
        '(${end ?? 'clone: null'}) the start is lost, and nothing more is '
        'asked', () {
      fakeAsync((async) {
        final f = follow()..resume();
        async.flushMicrotasks();
        expect(machine.last.type, 'agent_create_status');
        machine.last.answer.complete({'state': 'unconfirmed'});
        async.flushMicrotasks();
        expect(machine.last.type, 'project_clone_watch');
        machine.last.answer.complete(_watch(2, 'receiving', percent: 90));
        async.flushMicrotasks();
        expect(f.failure, isNull);
        expect(f.progress?.percent, 90);
        expect(f.stoppable, isTrue, reason: 'its Cancel still works');
        expect(machine.last.type, 'project_clone_watch');
        machine.last.answer.complete(_watch(end == null ? 0 : 3, end));
        async.flushMicrotasks();
        expect(machine.last.type, 'agent_create_status');
        machine.last.answer.complete({'state': 'unconfirmed'});
        async.flushMicrotasks();
        expect(f.failure?.code, 'unconfirmed');
        expect(f.following, isFalse);
        final before = machine.asked.length;
        async.elapse(const Duration(minutes: 5));
        expect(machine.asked.length, before);
        expect(cancelled, 0);
        f.dispose();
      });
    });
  }

  test('unconfirmed with no clone there is lost at once', () {
    fakeAsync((async) {
      final f = follow()..resume();
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'unconfirmed'});
      async.flushMicrotasks();
      machine.last.answer.complete(_watch(0, null));
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'unconfirmed'});
      async.flushMicrotasks();
      expect(f.failure?.code, 'unconfirmed');
      expect(machine.asked, hasLength(3));
      async.elapse(const Duration(minutes: 5));
      expect(machine.asked, hasLength(3));
      f.dispose();
    });
  });

  test('unconfirmed on a machine whose clone cannot be watched is lost', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'pending'});
      async.flushMicrotasks();
      machine.last.answer.completeError(_refused('UNSUPPORTED'));
      async.elapse(const Duration(seconds: 10));
      machine.last.answer.complete({'state': 'unconfirmed'});
      async.flushMicrotasks();
      expect(f.failure?.code, 'unconfirmed');
      f.dispose();
    });
  });

  test('a lost start whose clone is cancelled ends cancelled', () {
    fakeAsync((async) {
      final f = follow()..resume();
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'unconfirmed'});
      async.flushMicrotasks();
      machine.last.answer.complete(_watch(2, 'cancelled'));
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'unconfirmed'});
      async.flushMicrotasks();
      expect(cancelled, 1);
      expect(f.failure, isNull);
      f.dispose();
    });
  });

  for (final (name, error) in <(String, Object)>[
    ('a timeout', TimeoutException('status')),
    ('an error', _refused('CREATION_STORAGE_FAILED')),
  ]) {
    test('$name of the status changes nothing', () {
      fakeAsync((async) {
        // A start made elsewhere is the desk's already.
        final f = follow()
          ..clone.onDesk = CloneOnDesk.held
          ..resume();
        async.flushMicrotasks();
        machine.last.answer.completeError(error);
        async.flushMicrotasks();
        expect(f.failure, isNull);
        expect(cancelled, 0);
        expect(f.following, isTrue);
        async.elapse(const Duration(seconds: 10));
        expect(machine.asked, hasLength(2));
        f.dispose();
      });
    });
  }

  test('dispose ends every timer and request', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      machine.last.answer.complete({'state': 'pending'});
      async.flushMicrotasks();
      machine.last.answer.complete({'revision': 'x'});
      async.flushMicrotasks();
      expect(async.pendingTimers, isNotEmpty);
      f.dispose();
      expect(async.pendingTimers, isEmpty);
      final before = machine.asked.length;
      async.elapse(const Duration(minutes: 1));
      expect(machine.asked.length, before);
    });
  });

  test('an answer after dispose changes nothing', () {
    fakeAsync((async) {
      final f = follow()..start();
      async.flushMicrotasks();
      final create = machine.last.answer;
      f.dispose();
      create.complete({
        'state': 'created',
        'agent': {'id': 'a1'},
      });
      async.flushMicrotasks();
      expect(created, isEmpty);
      expect(machine.asked, hasLength(1));
    });
  });
}
