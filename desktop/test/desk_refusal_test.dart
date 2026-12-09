// A desk write the backend refuses for good (400, 413) is dropped, logged by
// its status and count, the desk read again and what queued behind it sent,
// and the person hears of it at most once a minute (#4966, Task D2). Every
// write fits the route's 200 ops and its body bound. A refused op is left out
// of later writes until a read undoes it on screen (Task D3). A refused seed's
// tabs stay on screen, outside the desk for the session (Task D4).
import 'dart:async';
import 'dart:convert';

import 'package:clock/clock.dart';
import 'package:dio/dio.dart';
import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/auth/cli_login.dart';
import 'package:harness/core/config.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/logging/log_stream.dart';
import 'package:harness/logging/log_stream_sinks.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/desk_sync.dart';
import 'package:harness/state/swarm.dart';

import 'support/desk_api.dart';
import 'swarm_state_test.dart' show createApp;

/// The desk holds `d1`, named `Hardware` by hand, with agent `b0`.
DeskApi _desk() => DeskApi()
  ..doc = const DeskDoc(
    revision: 1,
    tabs: [
      DeskTab(
        id: 'd1',
        name: 'Hardware',
        nameIsCustom: true,
        panes: [DeskPaneRef(machineId: 'm', agentId: 'b0')],
      ),
    ],
  );

/// A window joined to [api]'s desk.
Future<AppNotifier> _joined(DeskApi api, [AppNotifier? window]) async {
  final app = (window ?? createApp())..api = api;
  addTearDown(app.dispose);
  await app.deskStartForTest();
  return app;
}

/// Sends [appLog] to a fresh [LogStream] for one test.
LogStream _captureLog() {
  final previous = appLog;
  final stream = LogStream();
  appLog = StreamAppLog(stream);
  addTearDown(() => appLog = previous);
  return stream;
}

/// The desk's warnings, oldest first.
List<String> _deskWarnings(LogStream log) => [
  for (final e in log.entries.reversed)
    if (e.category == 'desk' && e.level == AppLogLevel.warn) e.message,
];

/// How many times [app] said a tab change did not sync.
int Function() _countNotices(AppNotifier app) {
  var said = 0;
  final listening = app.deskWriteRefusals.listen((_) => said++);
  addTearDown(listening.cancel);
  return () => said;
}

String _nameOf(AppNotifier app, String id) =>
    app.swarms.firstWhere((s) => s.id == id).name;

/// Every op the writes from [from] on carried, in order.
List<Map<String, dynamic>> _opsFrom(DeskApi api, int from) =>
    api.batches.skip(from).expand((write) => write).toList();

/// A window not yet joined to [api]'s desk, whose own tabs are 25 named by
/// hand, `Work 0`…`Work 24`, each holding agent `a<i>`: more than a seed may
/// carry (the backend takes 24), so its first write is refused.
Future<(AppNotifier, List<Swarm>)> _working(DeskApi api) async {
  final app = createApp()..api = api;
  addTearDown(app.dispose);
  final work = <Swarm>[];
  for (var i = 0; i < 25; i++) {
    app.newSwarm(name: 'Work $i');
    await app.addAgentToSwarm('m', 'a$i');
    work.add(app.activeSwarm);
  }
  return (app, work);
}

/// The ids of the tabs the `seed` ops among [ops] carry.
Set<String> _seededIds(Iterable<Map<String, dynamic>> ops) => {
  for (final op in ops)
    if (op['op'] == 'seed')
      for (final tab in op['tabs'] as List) (tab as Map)['id'] as String,
};

/// `Work <i>` on screen under [ids]`[i]`, its name and its agent as before.
void _expectOnScreen(AppNotifier app, List<String> ids) {
  for (var i = 0; i < ids.length; i++) {
    final tab = app.swarms.where((s) => s.id == ids[i]).singleOrNull;
    expect(tab?.name, 'Work $i', reason: 'Work $i');
    expect(tab?.panes.map((p) => p.agentId), ['a$i'], reason: 'Work $i');
  }
}

/// Signing out without the real CLI.
class _SignOut extends CliLogin {
  @override
  Future<void> logout() async {}
}

void main() {
  for (final status in [400, 413]) {
    test(
      'a write refused with $status is dropped, logged by count, read again, and the next edit is sent',
      () async {
        final log = _captureLog();
        final api = _desk();
        final app = await _joined(api);
        api.refusals.add(status);
        final reads = api.reads;
        app.renameSwarm('d1', 'Secret plan');
        await pumpEventQueue();
        expect(app.deskSyncForTest.pending, isEmpty);
        expect(api.reads, reads + 1);
        expect(_nameOf(app, 'd1'), 'Hardware');
        expect(_deskWarnings(log), ['write refused ($status, 1 ops), dropped']);
        for (final e in log.entries.where((e) => e.category == 'desk')) {
          for (final content in ['Secret plan', 'd1']) {
            expect(e.message, isNot(contains(content)));
            expect(e.error ?? '', isNot(contains(content)));
          }
        }

        app.renameSwarm('d1', 'Lab');
        await pumpEventQueue();
        expect(api.tab('d1')!.name, 'Lab');
      },
    );
  }

  test(
    'an edit made while a refused write is out is sent after the read',
    () async {
      final api = _desk();
      final app = await _joined(api);
      final sent = api.batches.length;
      api.writeGate = Completer<void>();
      api.refusals.add(400);
      app.renameSwarm('d1', 'Secret plan');
      await pumpEventQueue();
      app.newSwarm(name: 'Notes');
      final notes = app.deskSyncForTest.pending.skip(1).toList();
      expect(notes, isNotEmpty);
      api.writeGate!.complete();
      await pumpEventQueue();
      expect(api.doc.tabs.map((t) => t.name), contains('Notes'));
      expect(api.tab('d1')!.name, 'Hardware');
      expect(api.batches[sent].single['name'], 'Secret plan');
      expect(_opsFrom(api, sent + 1), notes);
    },
  );

  test('409, 503 and a lost connection keep the write and retry it', () async {
    final log = _captureLog();
    final api = _desk();
    final app = await _joined(api);
    final said = _countNotices(app);
    final failures = <String, void Function()>{
      '409': () => api.refusals.add(409),
      '503': () => api.refusals.add(503),
      'a lost connection': () => api.failWith = DioException(
        requestOptions: RequestOptions(),
        type: DioExceptionType.connectionError,
      ),
    };
    for (final MapEntry(key: failure, value: fail) in failures.entries) {
      fail();
      final reads = api.reads;
      app.renameSwarm('d1', 'After $failure');
      await pumpEventQueue();
      expect(app.deskSyncForTest.pending.map((op) => op['name']), [
        'After $failure',
      ], reason: failure);
      expect(api.reads, reads, reason: failure);
      expect(said(), 0, reason: failure);
      expect(
        _deskWarnings(log).last,
        startsWith('write failed (1 ops, retry in 5s)'),
        reason: failure,
      );

      api.failWith = null;
      await app.deskFlushForTest();
      expect(api.tab('d1')!.name, 'After $failure', reason: failure);
      expect(app.deskSyncForTest.pending, isEmpty, reason: failure);
    }
  });

  test('a refusal stops the retry an earlier failure armed', () {
    fakeAsync((async) {
      final api = _desk();
      final app = createApp()..api = api;
      unawaited(app.deskStartForTest());
      async.flushMicrotasks();
      final sent = api.batches.length;
      api.refusals.addAll([503, 400]);
      app.renameSwarm('d1', 'Secret plan');
      async.flushMicrotasks();
      // The 503 kept the rename and armed a retry.
      expect(app.deskSyncForTest.pending, hasLength(1));
      unawaited(app.deskFlushForTest());
      async.flushMicrotasks();
      expect(api.batches.length, sent + 2);
      // The next failure starts its backoff over.
      expect(app.deskSyncForTest.failures, 0);
      async.elapse(const Duration(seconds: 70));
      expect(
        _opsFrom(api, sent + 2).where((op) => op['name'] == 'Secret plan'),
        isEmpty,
      );
      app.dispose();
      async.flushMicrotasks();
    });
  });

  test('250 queued edits go as a write of 200, then one of 50', () async {
    final api = _desk();
    final app = await _joined(api);
    final sent = api.batches.length;
    api.writeGate = Completer<void>();
    app.renameSwarm('d1', 'First');
    await pumpEventQueue();
    for (var i = 0; i < 250; i++) {
      app.renameSwarm('d1', 'n$i');
    }
    api.writeGate!.complete();
    await pumpEventQueue();
    final writes = api.batches.skip(sent).toList();
    expect(writes.map((write) => write.length), [1, 200, 50]);
    expect(
      [for (final op in writes.skip(1).expand((write) => write)) op['name']],
      [for (var i = 0; i < 250; i++) 'n$i'],
    );
  });

  test('a queue past the body bound goes in writes within it', () async {
    final api = _desk();
    final app = await _joined(api);
    app.deskWriteMaxBytesForTest = 600;
    final sent = api.batches.length;
    api.writeGate = Completer<void>();
    app.renameSwarm('d1', 'First');
    await pumpEventQueue();
    final names = [
      for (var i = 0; i < 12; i++) '${'$i'.padLeft(2, '0')}${'x' * 58}',
    ];
    for (final name in names) {
      app.renameSwarm('d1', name);
    }
    api.writeGate!.complete();
    await pumpEventQueue();
    final writes = api.batches.skip(sent).toList();
    for (final write in writes) {
      expect(
        utf8.encode(jsonEncode({'ops': write})).length,
        lessThanOrEqualTo(600),
      );
    }
    expect(writes.length, greaterThanOrEqualTo(3));
    expect([
      for (final op in writes.skip(1).expand((write) => write)) op['name'],
    ], names);
  });

  test('two refusals within a minute say so once; one after a minute says so again', () async {
    var now = DateTime(2026, 12, 9, 10);
    await withClock(Clock(() => now), () async {
      final api = _desk();
      final app = await _joined(api);
      final said = _countNotices(app);
      api.refusals.addAll([400, 400]);
      app.renameSwarm('d1', 'One');
      await pumpEventQueue();
      app.renameSwarm('d1', 'Two');
      await pumpEventQueue();
      expect(api.refusals, isEmpty);
      expect(said(), 1);

      now = now.add(const Duration(seconds: 61));
      api.refusals.add(400);
      app.renameSwarm('d1', 'Three');
      await pumpEventQueue();
      expect(said(), 2);
    });
  });

  test('a clock set back does not keep the line quiet', () async {
    var now = DateTime(2026, 12, 9, 10);
    await withClock(Clock(() => now), () async {
      final api = _desk();
      final app = await _joined(api);
      final said = _countNotices(app);
      api.refusals.add(400);
      app.renameSwarm('d1', 'One');
      await pumpEventQueue();
      expect(said(), 1);

      // The computer's clock goes back an hour, set by hand or corrected.
      now = now.subtract(const Duration(hours: 1));
      api.refusals.add(400);
      app.renameSwarm('d1', 'Two');
      await pumpEventQueue();
      expect(said(), 2);
    });
  });

  test('a refused rename the read cannot undo is never sent again; a different one is', () async {
    final api = DeskApi()
      ..doc = const DeskDoc(
        revision: 1,
        tabs: [
          DeskTab(
            id: 'd1',
            name: 'Tab',
            panes: [DeskPaneRef(machineId: 'm', agentId: 'b0')],
          ),
        ],
      );
    final app = await _joined(api);
    api.refusals.add(400);
    app.renameSwarm('d1', 'Mine');
    await pumpEventQueue();
    // The desk's name is derived, so the read leaves the person's on screen,
    // and every apply diffs it again.
    expect(_nameOf(app, 'd1'), 'Mine');
    await app.deskFetchForTest();
    await pumpEventQueue();
    await app.deskFetchForTest();
    await pumpEventQueue();
    expect(
      api.batches.where((write) => write.any((op) => op['name'] == 'Mine')),
      hasLength(1),
    );
    expect(app.deskSyncForTest.pending, isEmpty);

    app.renameSwarm('d1', 'Ours');
    await pumpEventQueue();
    expect(api.tab('d1')!.name, 'Ours');
  });

  test('a refused rename the read cannot undo is not sent again when a read answers while a write is out', () async {
    final api = DeskApi()
      ..doc = const DeskDoc(
        revision: 1,
        tabs: [
          DeskTab(
            id: 'd1',
            name: 'Tab',
            panes: [DeskPaneRef(machineId: 'm', agentId: 'b0')],
          ),
          DeskTab(
            id: 'd2',
            name: 'Notes',
            nameIsCustom: true,
            panes: [DeskPaneRef(machineId: 'm', agentId: 'b1')],
          ),
        ],
      );
    final app = await _joined(api);
    api.refusals.add(400);
    app.renameSwarm('d1', 'Mine');
    await pumpEventQueue();
    expect(_nameOf(app, 'd1'), 'Mine');

    // A desk_changed from another window is read while this window's next
    // write is out: its apply queues the rename again behind that write.
    api.writeGate = Completer<void>();
    app.renameSwarm('d2', 'Lab');
    await pumpEventQueue();
    await app.deskFetchForTest();
    api.writeGate!.complete();
    await pumpEventQueue();
    await app.deskFetchForTest();
    await pumpEventQueue();

    expect(
      api.batches.where((write) => write.any((op) => op['name'] == 'Mine')),
      hasLength(1),
    );
    expect(api.tab('d2')!.name, 'Lab');
    expect(app.deskSyncForTest.pending, isEmpty);
  });

  test('a tab closed in a refused write, reopened by the read and closed again is sent', () async {
    final api = DeskApi()
      ..doc = const DeskDoc(
        revision: 1,
        tabs: [
          DeskTab(
            id: 'd1',
            name: 'Hardware',
            nameIsCustom: true,
            panes: [DeskPaneRef(machineId: 'm', agentId: 'b0')],
          ),
          DeskTab(
            id: 'd2',
            name: 'Notes',
            nameIsCustom: true,
            panes: [DeskPaneRef(machineId: 'm', agentId: 'b1')],
          ),
        ],
      );
    final app = await _joined(api);
    api.refusals.add(400);
    await app.closeSwarm('d2');
    await pumpEventQueue();
    // The read put it back.
    expect(app.swarms.map((s) => s.id), contains('d2'));

    final sent = api.batches.length;
    await app.closeSwarm('d2');
    await pumpEventQueue();
    expect(_opsFrom(api, sent), [
      {'op': 'tab.close', 'id': 'd2'},
    ]);
    expect(api.tab('d2'), isNull);
  });

  // The read forgets what it undid on screen, so a person repeating an undone
  // change is tried again (the leader's decision B, 2026-12-10).
  test('the 51st refused op forgets the first, with one log line; a change the read undid is sent again', () async {
    final log = _captureLog();
    final api = _desk();
    final app = await _joined(api);
    api.writeGate = Completer<void>();
    api.refusals.addAll([400, 400]);
    app.renameSwarm('d1', 'hold');
    await pumpEventQueue();
    for (var i = 0; i < 51; i++) {
      app.renameSwarm('d1', 'n$i');
    }
    api.writeGate!.complete();
    await pumpEventQueue();
    expect(api.refusals, isEmpty);
    expect(app.deskSyncForTest.pending, isEmpty);
    expect(
      _deskWarnings(log)
          .where((line) => line == 'refused ops full (50), oldest forgotten'),
      hasLength(1),
    );
    expect(_nameOf(app, 'd1'), 'Hardware');

    final sent = api.batches.length;
    app.renameSwarm('d1', 'hold');
    await pumpEventQueue();
    expect(api.tab('d1')!.name, 'hold');
    app.renameSwarm('d1', 'n1');
    await pumpEventQueue();
    expect(api.tab('d1')!.name, 'n1');
    expect([for (final op in _opsFrom(api, sent)) op['name']], ['hold', 'n1']);
  });

  test(
    'a refusal that answers after sign-out does nothing for the next account',
    () async {
      final log = _captureLog();
      final api = _desk();
      final app = await _joined(
        api,
        AppNotifier(
          config: AppConfig.dev,
          authSession: AuthSession(),
          configStore: null,
          cliLogin: _SignOut(),
        ),
      );
      final said = _countNotices(app);
      api.writeGate = Completer<void>();
      api.refusals.add(400);
      app.renameSwarm('d1', 'Secret plan');
      await pumpEventQueue();
      final reads = api.reads;
      await app.logout();
      api.writeGate!.complete();
      await pumpEventQueue();
      expect(
        _deskWarnings(log).where((line) => line.startsWith('write refused')),
        isEmpty,
      );
      expect(said(), 0);
      expect(api.reads, reads);
    },
  );

  test('a refused seed of 25 tabs keeps each on screen with its name and panes, and sends nothing about them', () async {
    final log = _captureLog();
    final api = _desk()..refusals.add(400);
    final (app, work) = await _working(api);
    final said = _countNotices(app);
    await app.deskStartForTest();
    final ids = [for (final tab in work) tab.id];
    expect(_seededIds(api.batches.first), containsAll(ids));
    expect(api.refusals, isEmpty);
    _expectOnScreen(app, ids);
    expect(app.swarms.map((s) => s.id), contains('d1'));
    expect(
      _deskWarnings(log).where((line) => line.startsWith('write refused')),
      [startsWith('write refused (400, ')],
    );
    expect(said(), 1);

    await app.deskFetchForTest();
    _expectOnScreen(app, ids);

    app.renameSwarm(ids[3], 'Renamed');
    await app.addAgentToSwarm('m', 'c4', swarmId: ids[4]);
    await app.closeSwarm(ids[5]);
    await pumpEventQueue();
    expect(
      _opsFrom(
        api,
        1,
      ).where((op) => ids.contains(op['id']) || ids.contains(op['tabId'])),
      isEmpty,
    );

    app.renameSwarm('d1', 'Lab');
    await pumpEventQueue();
    expect(api.tab('d1')!.name, 'Lab');
  });

  // When the read after the refusal fails, `_desk.synced` still lists the
  // seeded tabs as the next edit is diffed.
  for (final read in ['answers', 'fails']) {
    test(
      'an edit to a seeded tab made while the seed is out is never sent, the read after the refusal $read',
      () async {
        final api = _desk()
          ..refusals.add(400)
          ..writeGate = Completer<void>();
        final (app, work) = await _working(api);
        final joining = app.deskStartForTest();
        await pumpEventQueue();
        expect(_seededIds(api.batches.single), contains(work[1].id));
        final edited = work[1].id;
        app.renameSwarm(edited, 'Edited');
        // The write that is out has already been taken: only the read fails.
        if (read == 'fails') {
          api.failWith = DioException(
            requestOptions: RequestOptions(),
            type: DioExceptionType.connectionError,
          );
        }
        api.writeGate!.complete();
        await joining;
        api.failWith = null;
        app.renameSwarm('d1', 'Lab');
        await pumpEventQueue();
        expect(api.tab('d1')!.name, 'Lab');
        expect(
          _opsFrom(
            api,
            1,
          ).where((op) => op['id'] == edited || op['tabId'] == edited),
          isEmpty,
        );
        expect(
          api.batches.expand((write) => write).map((op) => op['op']),
          isNot(contains('tab.close')),
        );
      },
    );
  }

  test(
    'a seed refused again at the next sign-in keeps its tabs the same way',
    () async {
      var now = DateTime(2026, 12, 9, 10);
      await withClock(Clock(() => now), () async {
        final log = _captureLog();
        final api = _desk()..refusals.add(400);
        final (app, work) = await _working(api);
        final said = _countNotices(app);
        await app.deskStartForTest();
        final ids = [for (final tab in work) tab.id];

        // What sign-out does to the desk (`_clearAccountWorkspace`).
        app.deskSyncForTest.reset();
        now = now.add(const Duration(minutes: 2));
        api.refusals.add(400);
        final sent = api.batches.length;
        await app.deskStartForTest();
        expect(
          _seededIds(api.batches.skip(sent).expand((write) => write)),
          containsAll(ids),
        );
        expect(api.refusals, isEmpty);
        _expectOnScreen(app, ids);
        expect(
          _deskWarnings(log).where((line) => line.startsWith('write refused')),
          hasLength(2),
        );
        expect(said(), 2);
      });
    },
  );
}
