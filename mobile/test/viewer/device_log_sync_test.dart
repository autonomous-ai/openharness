import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/local_key_value_store.dart';
import 'package:harness_mobile/e2ee/bytes.dart';
import 'package:harness_mobile/e2ee/keys.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/viewer/device_ack.dart';
import 'package:harness_mobile/viewer/device_history.dart';
import 'package:harness_mobile/viewer/device_log.dart';
import 'package:harness_mobile/viewer/device_log_sync.dart';
import 'package:harness_mobile/viewer/group_sync.dart';
import 'package:harness_mobile/viewer/viewer_key_store.dart';

import '../e2ee/machine_session.dart' as ms;
import 'roster_swap_socket.dart';

/// The viewer's half of the device key log (`lib/viewer/device_log_sync.dart`), against a backend
/// that keeps the log honestly — or is told to lie.

class _Memory implements LocalKeyValueStore {
  final values = <String, String>{};
  @override
  Future<String?> read(String key) async => values[key];
  @override
  Future<void> write(String key, String value) async => values[key] = value;
  @override
  Future<void> delete(String key) async => values.remove(key);
}

/// A store whose next write of the device log can be held mid-way, to interleave two changes of it.
class _GatedMemory extends _Memory {
  Completer<void>? _hold;
  Completer<void>? _holding;

  /// Hold the next device-log write; the returned future completes once a write is being held.
  Future<void> holdNextLogWrite(Completer<void> release) {
    _hold = release;
    return (_holding = Completer<void>()).future;
  }

  @override
  Future<void> write(String key, String value) async {
    final hold = _hold;
    if (key == 'viewer_e2ee_devlog' && hold != null) {
      _hold = null;
      _holding!.complete();
      await hold.future;
    }
    await super.write(key, value);
  }
}

/// A store whose writes of one key wait while [hold] is set.
class _HeldWrites extends _Memory {
  _HeldWrites(this.key);

  final String key;
  Completer<void>? hold;

  @override
  Future<void> write(String key, String value) async {
    if (key == this.key) await hold?.future;
    await super.write(key, value);
  }
}

/// A store whose writes all fail after [left] more, once set.
class _FailsAfter extends _Memory {
  int? left;

  @override
  Future<void> write(String key, String value) async {
    if (left case final n?) {
      if (n <= 0) throw StateError('stopped');
      left = n - 1;
    }
    await super.write(key, value);
  }
}

/// A store that takes one thing at a time, where [beside] starts before the [at]th.
class _Beside extends _Memory {
  void Function()? beside;
  int at = 0;
  Future<void> _last = Future.value();

  Future<T> _next<T>(Future<T> Function() op) {
    if (beside case final starts? when at-- == 0) {
      beside = null;
      starts();
    }
    final done = _last.then((_) => Future.delayed(Duration.zero, op));
    _last = done.then<void>((_) {}, onError: (Object _) {});
    return done;
  }

  @override
  Future<String?> read(String key) => _next(() => super.read(key));
  @override
  Future<void> write(String key, String value) =>
      _next(() => super.write(key, value));
  @override
  Future<void> delete(String key) => _next(() => super.delete(key));
}

/// A store where [meanwhile] happens, once, as the trust group is read for the [at]th time since it was set.
class _Meanwhile extends _Memory {
  Future<void> Function()? meanwhile;
  int at = 1;

  @override
  Future<String?> read(String key) async {
    final value = await super.read(key);
    if (key == 'viewer_e2ee_group' && meanwhile != null && --at == 0) {
      final happens = meanwhile!;
      meanwhile = null;
      await happens();
    }
    return value;
  }
}

/// A store whose device log cannot be read once [broken] is set.
class _NoLog extends _Memory {
  bool broken = false;

  @override
  Future<String?> read(String key) async {
    if (broken && key == 'viewer_e2ee_devlog') throw StateError('unreadable');
    return super.read(key);
  }
}

/// A store whose sign-in id cannot be read once [broken] is set.
class _NoSignIn extends _Memory {
  bool broken = false;

  @override
  Future<String?> read(String key) async {
    if (broken && key == 'viewer_e2ee_sign_in') throw StateError('unreadable');
    return super.read(key);
  }
}

/// A store whose writes of the kept logs of other accounts fail after [allowed] more, once set.
class _FailingArchive extends _Memory {
  int? allowed;

  @override
  Future<void> write(String key, String value) async {
    final left = allowed;
    if (key == 'viewer_e2ee_devlog_archive' && left != null) {
      if (left <= 0) throw StateError('disk full');
      allowed = left - 1;
    }
    await super.write(key, value);
  }
}

/// A store whose next write of the sign-in id waits for [hold], then fails.
class _LostSignIn extends _Memory {
  Completer<void>? hold;

  @override
  Future<void> write(String key, String value) async {
    final h = hold;
    if (key == 'viewer_e2ee_sign_in' && h != null) {
      hold = null;
      await h.future;
      throw StateError('disk full');
    }
    await super.write(key, value);
  }
}

/// Lets whatever is runnable run (crypto included), for at most [ms].
Future<void> _settle(Future<void> f, [int ms = 300]) =>
    Future.any([f, Future<void>.delayed(Duration(milliseconds: ms))]);

/// [state] with devices up to the most a list holds.
Future<DevLogState> _filled(DevLogState state) async {
  for (var i = 0; state.active.length < devLogMaxActive; i++) {
    final pub = b64e([200, i, ...List.filled(30, 7)]);
    state.active[pub] = DevLogMember(
      pub: pub,
      kind: 'viewer',
      machineId: '',
      label: 'device $i',
      addedAt: 1000,
      seq: 1,
    );
  }
  return state;
}

const _acct = 'acct-1';
final _mid2 = 'b' * 32, _mid3 = 'c' * 32, _mid4 = 'd' * 32;

class _Log implements AppLog {
  final lines = <String>[];

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) => lines.add('${level.name} $category $message $error');
}

class _Backend {
  _Backend([this.acct = _acct]) : state = DevLogState.empty(acct);

  /// The account this backend serves.
  final String acct;
  final entries = <DevLogEntry>[];
  DevLogState state;
  List<DevLogEntry>? lie;
  final fetched = <int>[];
  bool offline = false;

  /// The most entries one read answers with.
  int page = 500;

  /// Hold the next fetch until this completes; [fetchHeld] completes once it is being held.
  Completer<void>? holdFetch;
  Completer<void>? fetchHeld;

  Future<void> add(
    E2eeIdentity who,
    String kind,
    String machineId,
    String label,
  ) async {
    final pub = b64e(who.pub);
    final e = await signDevLogEntry(
      nextDevLogEntry(
        state,
        op: 'add',
        pub: pub,
        kind: kind,
        machineId: machineId,
        label: label,
        signer: pub,
        at: 1000,
      ),
      who,
    );
    await _push(e);
  }

  Future<void> removeBy(
    String target,
    E2eeIdentity by, {
    int at = 2000,
    String? label,
    String? machineId,
  }) async {
    final t = state.active[target]!;
    final e = await signDevLogEntry(
      nextDevLogEntry(
        state,
        op: 'remove',
        pub: t.pub,
        kind: t.kind,
        machineId: machineId ?? t.machineId,
        label: label ?? t.label,
        signer: b64e(by.pub),
        at: at,
      ),
      by,
    );
    await _push(e);
  }

  Future<void> _push(DevLogEntry e) async {
    state = (await applyDevLogEntries(state, [e.toJson()])).state;
    entries.add(e);
  }

  Future<DeviceLogFetched?> fetch(int since) async {
    fetched.add(since);
    final hold = holdFetch;
    if (hold != null) {
      holdFetch = null;
      fetchHeld?.complete();
      await hold.future;
    }
    if (offline) return null;
    final log = lie ?? entries;
    final head = log.isEmpty
        ? DevLogState.empty(acct).head
        : (await applyDevLogEntries(DevLogState.empty(acct), [
            for (final e in log) e.toJson(),
          ])).state.head;
    return (
      acct: acct,
      head: head,
      entries: [
        for (final e in log)
          if (e.seq > since && e.seq <= since + page) e.toJson(),
      ],
    );
  }

  /// Every append is refused with this code while set.
  String? refuse;

  /// The one key whose removal is refused.
  String? refusePub;

  /// No append is answered while set: it is taken all the same, or [late] keeps it, to be taken by [land].
  ({bool taken})? silent;
  DevLogEntry? late;

  Future<void> land() async {
    final entry = late!;
    late = null;
    if (entry.prev == state.head.hash) await _push(entry);
  }

  /// What happens, once, while an append waits for its answer.
  Future<void> Function()? meanwhile;

  /// The keys whose removal was asked for, one for each time.
  final removalsAsked = <String>[];

  Future<DeviceLogAppendAnswer?> append(DevLogEntry entry) async {
    if (entry.op == 'remove') removalsAsked.add(entry.pub);
    final silent = this.silent;
    if (meanwhile case final happens?) {
      meanwhile = null;
      await happens();
    }
    if (refuse case final code?) return (head: null, error: code);
    if (entry.pub == refusePub) return (head: null, error: 'FORBIDDEN');
    if (silent case (:final taken)) {
      taken ? await _push(entry) : late = entry;
      return null;
    }
    if (entry.seq != state.head.seq + 1 || entry.prev != state.head.hash) {
      return (head: state.head, error: 'STALE_HEAD');
    }
    try {
      await _push(entry);
    } on DevLogError catch (e) {
      return (head: null, error: e.code);
    }
    return (head: state.head, error: null);
  }
}

void main() {
  late _Backend backend;
  late ViewerKeyStore keys;
  late List<DevLogMember> announced;
  late int signedOut;
  late int now;
  late _Memory memory;
  late E2eeIdentity box2, box3;

  ViewerDeviceLog makeLog({
    Duration confirmWait = const Duration(seconds: 5),
    void Function()? onChanged,
    List<Object?>? acks,
    Future<void> Function()? asked,
    List<DevAck>? posted,
  }) => ViewerDeviceLog(
    onChanged: onChanged,
    fetchAcks: acks == null
        ? null
        : (_) async {
            await asked?.call();
            return acks;
          },
    postAck: posted == null
        ? null
        : (ack) async {
            posted.add(ack);
            return true;
          },
    confirmWait: confirmWait,
    keys: keys,
    fetch: backend.fetch,
    append: backend.append,
    label: () => 'my-phone',
    onAnnounce: (m, {required back}) => announced.add(m),
    onSignedOut: () async => signedOut++,
    now: () => now,
    sleep: (_) async {},
  );

  /// Who took each device out whose removal is red ({pub: signer}), as the file on disk has it.
  Future<Map<Object?, Object?>> red() async => {
    for (final d
        in (await keys.deviceLog() as Map)['removedByNew'] as List? ?? const [])
      if (d case {'pub': final pub, 'removedBy': final signer}) pub: signer,
  };

  setUp(() async {
    backend = _Backend();
    keys = ViewerKeyStore(storage: memory = _Memory());
    announced = [];
    signedOut = 0;
    now = 5000;
    box2 = await E2eeIdentity.fromSeed(List.filled(32, 2));
    box3 = await E2eeIdentity.fromSeed(List.filled(32, 3));
  });

  group('a removal nobody answered for:', () {
    late ViewerDeviceLog log;
    late String gone;

    setUp(() async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      await backend.add(box3, 'machine', _mid3, 'box3');
      gone = b64e(box2.pub);
      log = makeLog();
      await log.register();
    });

    /// box2's row: null when it is off the list, else whether its removal waits to be confirmed.
    Future<bool?> waits() async => (await log.list()).members
        .where((r) => r.member.pub == gone)
        .firstOrNull
        ?.unconfirmed;

    test('taken: done, and a second one finds it gone', () async {
      backend.silent = (taken: true);
      expect(await log.remove(gone), isNull);
      expect(await waits(), isNull);
      expect(await log.remove(gone), isNull);
    });

    test('late: not confirmed until the list says so', () async {
      expect(await waits(), isFalse);
      backend.silent = (taken: false);
      expect(await log.remove(gone), 'UNCONFIRMED');
      expect(await waits(), isTrue);
      await log.refresh();
      expect(await waits(), isTrue, reason: 'the list is as it was');
      await backend.land();
      await log.refresh();
      expect(await waits(), isNull);
      expect(await log.remove(gone), isNull);
    });

    test('late, and landed before a second one: done', () async {
      backend.silent = (taken: false);
      expect(await log.remove(gone), 'UNCONFIRMED');
      await backend.land();
      backend.silent = null;
      expect(await log.remove(gone), isNull);
      expect(await waits(), isNull);
    });

    test('never made: a second one is', () async {
      backend.silent = (taken: false);
      expect(await log.remove(gone), 'UNCONFIRMED');
      backend.silent = null;
      expect(await log.remove(gone), isNull);
      expect(backend.state.active, isNot(contains(gone)));
    });

    for (final refused in [false, true]) {
      test(
        'never made, and the list went on: asked again by itself, ${refused ? 'and refused, not confirmed still' : 'and done'}',
        () async {
          var told = 0;
          log = makeLog(onChanged: () => told++);
          backend.silent = (taken: false);
          expect(await log.remove(gone), 'UNCONFIRMED');
          final asked = Completer<void>();
          backend
            ..silent = null
            ..meanwhile = (() => asked.future)
            ..refuse = refused ? 'FORBIDDEN' : null;
          await backend.removeBy(b64e(box3.pub), box3);
          told = 0;
          await log.refresh();
          expect(told, 1);
          expect(await waits(), isTrue, reason: 'it is being asked again');
          asked.complete();
          await _settle(Completer<void>().future);
          expect(await waits(), refused ? isTrue : isNull);
          expect(told, refused ? 1 : 2);
        },
      );
    }

    test('a second one refused: not confirmed still', () async {
      backend.silent = (taken: false);
      expect(await log.remove(gone), 'UNCONFIRMED');
      backend
        ..silent = null
        ..refuse = 'FORBIDDEN';
      expect(await log.remove(gone), 'NOT_TAKEN');
      expect(await waits(), isTrue);
    });

    test(
      'the list cannot be read: not confirmed, though it was taken',
      () async {
        backend
          ..silent = (taken: true)
          ..offline = true;
        expect(await log.remove(gone), 'UNCONFIRMED');
        expect(await waits(), isTrue);
        backend.offline = false;
        await log.refresh();
        expect(await waits(), isNull);
      },
    );

    test(
      'a read that never ends is waited for no longer than its time',
      () async {
        log = makeLog(confirmWait: const Duration(milliseconds: 50));
        backend
          ..silent = (taken: true)
          ..holdFetch = Completer<void>();
        expect(
          await log.remove(gone).timeout(const Duration(seconds: 4)),
          'UNCONFIRMED',
        );
      },
    );

    test('a read begun before the removal does not settle it: the list is read after', () async {
      final hold = backend.holdFetch = Completer<void>();
      final held = backend.fetchHeld = Completer<void>();
      final before = log.refresh();
      await held.future;
      backend.silent = (taken: true);
      final reads = backend.fetched.length;
      final removing = log.remove(gone);
      await _settle(Completer<void>().future, 50);
      hold.complete();
      await before;
      expect(await removing, isNull);
      expect(backend.fetched.length, greaterThan(reads));
    });

    test('a key the list never had is not one it removed', () async {
      expect(await log.remove(b64e(List.filled(32, 60))), 'NOT_IN_LOG');
    });

    test('taken while the list was frozen: not confirmed, nor by a file no longer marked frozen', () async {
      Future<Map<String, Object?>> file() async =>
          Map<String, Object?>.from(await keys.deviceLog() as Map);
      await keys.writeDeviceLog({
        ...await file(),
        'frozen': {
          'reason': 'invalid',
          'at': 1,
          'lastGoodHead': backend.state.head.toJson(),
        },
      });
      backend.silent = (taken: true);
      expect(await log.remove(gone), 'UNCONFIRMED');
      expect((await log.list()).off, isNot(contains(gone)));
      await keys.writeDeviceLog((await file())..remove('frozen'));
      expect((await log.list()).frozen, isNull);
      expect(await waits(), isNull);
      expect((await log.list()).off, isNot(contains(gone)));
      expect(await log.remove(gone), 'NOT_TAKEN');
    });

    test(
      'the list of the sign-in before, not read again yet: not confirmed',
      () async {
        expect(await log.remove(gone), isNull);
        expect((await log.list()).off, contains(gone));
        log.beginSignIn(fresh: true);
        expect(await log.remove(gone), 'NOT_TAKEN');
        expect((await log.list()).off, isNot(contains(gone)));
      },
    );

    test('a list waiting for its review never says done', () async {
      backend.lie = [...backend.entries]..removeLast();
      await log.refresh();
      expect((await log.list()).frozen, isNotNull);
      backend
        ..lie = null
        ..silent = (taken: true);
      expect(await log.remove(gone), 'UNCONFIRMED');
      expect(await log.remove(gone), 'NOT_TAKEN');
    });

    test(
      'signing out does not read the list again, and leaves no word of it',
      () async {
        backend.silent = (taken: false);
        final reads = backend.fetched.length;
        await log.leave();
        expect(backend.fetched.length, reads);
        expect((await log.list()).members.where((r) => r.unconfirmed), isEmpty);
      },
    );

    test(
      'never made, and the list went on while it waited: asked again by itself',
      () async {
        backend
          ..silent = (taken: false)
          ..meanwhile = () async {
            await backend.removeBy(b64e(box3.pub), box3);
            backend.silent = null;
          };
        expect(await log.remove(gone), 'UNCONFIRMED');
        expect(await waits(), isTrue, reason: 'it is being asked again');
        await _settle(Completer<void>().future);
        expect(await waits(), isNull);
        expect(backend.state.active, isNot(contains(gone)));
      },
    );

    test('linked again while it waited: not asked again', () async {
      backend
        ..silent = (taken: false)
        ..meanwhile = () async {
          await keys.pin(_mid2, box2.pub);
          await backend.removeBy(b64e(box3.pub), box3);
          backend.silent = null;
        };
      expect(await log.remove(gone), 'UNCONFIRMED');
      await _settle(Completer<void>().future);
      expect(await waits(), isFalse);
      expect(backend.state.active, contains(gone));
      expect(b64e((await keys.peer(_mid2))!.pub), gone);
    });

    test(
      'this app’s own file cannot be read meanwhile: not confirmed',
      () async {
        final disk = _NoLog();
        keys = ViewerKeyStore(storage: disk);
        log = makeLog();
        await log.register();
        backend
          ..silent = (taken: false)
          ..meanwhile = () async => disk.broken = true;
        expect(await log.remove(gone), 'UNCONFIRMED');
      },
    );

    test(
      'another account signed in meanwhile: its list says nothing of this one',
      () async {
        final mine = keys;
        keys = ViewerKeyStore(storage: _Memory());
        final served = backend;
        backend = _Backend('acct-2');
        await makeLog().register();
        final theirs = await keys.deviceLog();
        (keys, backend) = (mine, served);
        backend
          ..offline = true
          ..refuse = 'STALE_HEAD'
          ..meanwhile = () =>
              mine.writeDeviceLog(theirs! as Map<String, Object?>);
        expect(await log.remove(gone), 'UNAVAILABLE');
      },
    );
  });

  group('removed here, its key on the list still:', () {
    late ViewerDeviceLog log;
    late E2eeIdentity viewer, third;
    late List<Object?> acks;
    late List<Map<String, dynamic>> sent;
    late int told;

    setUp(() async {
      viewer = await E2eeIdentity.fromSeed(List.filled(32, 4));
      third = await E2eeIdentity.fromSeed(List.filled(32, 6));
      acks = [];
      sent = [];
      told = 0;
      await backend.add(box2, 'machine', _mid2, 'box2');
      await backend.add(box3, 'machine', _mid3, 'box3');
      await backend.add(viewer, 'viewer', '', 'other');
      log = makeLog(acks: acks, onChanged: () => told++);
      await log.register();
    });

    Future<DeviceLogRow> row(E2eeIdentity of) async => (await log.list())
        .members
        .firstWhere((r) => r.member.pub == b64e(of.pub));

    /// Removed here, and the account's list does not take it off.
    Future<void> refused(E2eeIdentity who) async {
      backend.refuse = 'FORBIDDEN';
      expect(await log.remove(b64e(who.pub)), 'NOT_TAKEN');
      backend.removalsAsked.clear();
      told = 0;
    }

    /// Its removal as kept here.
    Future<Map<Object?, Object?>?> kept(E2eeIdentity who) async =>
        ((await keys.groupRoster() as Map)['removed'] as List)
            .cast<Map<Object?, Object?>>()
            .where((t) => t['pub'] == b64e(who.pub))
            .firstOrNull;

    GroupMember entry(E2eeIdentity who, int at, {String? machineId}) =>
        GroupMember(
          pub: b64e(who.pub),
          kind: machineId == null ? 'viewer' : 'machine',
          label: 'told',
          at: at,
          machineId: machineId,
        );

    /// box3 tells this phone of [members] and [removed].
    Future<void> swap({
      List<GroupMember> members = const [],
      List<Map<String, Object?>> removed = const [],
    }) async {
      final socket = rosterSwapSocket(
        box3,
        (_) => {
          'members': [for (final m in members) m.toJson()],
          'removed': removed,
        },
        onRequest: sent.add,
        machineId: _mid3,
      );
      await syncTrustGroup(
        machineId: _mid3,
        keys: keys,
        accessToken: 't',
        wsBaseUrl: 'wss://relay.test',
        autonomousEnv: 'prod',
        label: 'my-phone',
        socket: socket.factory,
        suspended: log.suspendedPubs,
        removed: log.removedPubs,
        named: log.namedPubs,
        listed: log.listed,
      );
    }

    /// "It's mine" for [of], said on [by].
    Future<Object?> mine(E2eeIdentity of, E2eeIdentity by) async {
      final m = backend.state.active[b64e(of.pub)]!;
      return (await signDevAck(
        DevAck(
          v: 1,
          acct: _acct,
          pub: m.pub,
          addSeq: m.seq,
          signer: b64e(by.pub),
          at: 1000,
        ),
        by,
      )).toJson();
    }

    /// Something on the list changed: what a removal kept here waits for.
    Future<void> listGoesOn() async {
      await backend.add(
        await E2eeIdentity.fromSeed(List.filled(32, 50 + told % 7)),
        'viewer',
        '',
        'tablet',
      );
      await log.refresh();
      await _settle(Completer<void>().future, 100);
    }

    /// Whether the viewer's word lets box2's key go, for the next one.
    Future<bool> itsWordCounts() async {
      await backend.removeBy(b64e(box2.pub), viewer);
      await backend.add(third, 'machine', _mid2, 'box2');
      await log.refresh();
      return !(await row(third)).waits;
    }

    final ahead = DateTime.now().millisecondsSinceEpoch + 60000;
    for (final (how, tell) in [
      ('as linked later', () => swap(members: [entry(viewer, 9000)])),
      ('as linked in an hour', () => swap(members: [entry(viewer, ahead)])),
      (
        'beside the removal of another',
        () => swap(
          removed: [
            {'pub': b64e(viewer.pub), 'at': 5000, 'again': 9000},
          ],
        ),
      ),
    ]) {
      group('told of again $how', () {
        setUp(() async {
          await refused(viewer);
          await tell();
        });

        test('it is new, and its removal waits for the person', () async {
          expect((await row(viewer)).pending, isTrue);
          expect((await row(viewer)).waits, isFalse);
          await listGoesOn();
          expect(backend.removalsAsked, isEmpty);
          expect(await itsWordCounts(), isFalse);
        });

        test(
          'it says so once, however often it is told, and over a restart',
          () async {
            await log.list();
            expect(told, 1);
            await tell();
            await swap(members: [entry(viewer, ahead + 5)]);
            await log.list();
            expect(told, 1);
            log = makeLog(onChanged: () => told++);
            expect((await row(viewer)).pending, isTrue);
            await listGoesOn();
            expect(backend.removalsAsked, isEmpty);
          },
        );

        test('nothing but the person’s word for it answers', () async {
          expect((await row(viewer)).pending, isTrue);
          await log.dismiss();
          await log.dismiss(pubs: [b64e(viewer.pub), b64e(box2.pub)]);
          await log.dismiss(pubs: [b64e(viewer.pub)]);
          acks.add(await mine(viewer, box2));
          await log.refresh();
          expect((await row(viewer)).pending, isTrue);
          expect((await row(viewer)).confirmed, isNull);
          expect(await itsWordCounts(), isFalse);
        });

        test('it can’t say of another that it is theirs', () async {
          final tablet = await E2eeIdentity.fromSeed(List.filled(32, 7));
          await backend.add(tablet, 'viewer', '', 'tablet');
          acks.add(await mine(tablet, viewer));
          await log.refresh();
          expect((await row(tablet)).pending, isTrue);
        });

        test('“It’s mine”: it is back, and told of as linked since', () async {
          final was = (await kept(viewer))!['at'] as int;
          await log.dismiss(pubs: [b64e(viewer.pub)], confirm: true);
          expect((await row(viewer)).pending, isFalse);
          await listGoesOn();
          expect(backend.removalsAsked, isEmpty);
          await swap();
          final out = (sent.last['members'] as List).cast<Map>().firstWhere(
            (m) => m['pub'] == b64e(viewer.pub),
          );
          expect(out['at'], greaterThan(was));
          expect((await row(viewer)).pending, isFalse);
          expect(await itsWordCounts(), isTrue);
        });

        test('“It’s mine”, then removed: a removal like the first', () async {
          await log.dismiss(pubs: [b64e(viewer.pub)], confirm: true);
          await refused(viewer);
          expect((await row(viewer)).pending, isFalse);
          final at = (await kept(viewer))!['at'] as int;
          await swap(members: [entry(viewer, at + 1)]);
          expect((await row(viewer)).pending, isTrue);
        });

        test('removed again: asked again, and done', () async {
          expect((await row(viewer)).pending, isTrue);
          backend.refuse = null;
          expect(await log.remove(b64e(viewer.pub)), isNull);
          expect(backend.state.active, isNot(contains(b64e(viewer.pub))));
        });

        test(
          'removed again: no later word asks the person a second time',
          () async {
            expect((await row(viewer)).pending, isTrue);
            await refused(viewer);
            final tomb = (await kept(viewer))!;
            expect(tomb['again'], isNull);
            await log.dismiss();
            for (final at in [9000, ahead, ahead + 1000]) {
              await swap(
                members: [entry(viewer, at)],
                removed: [
                  {'pub': b64e(viewer.pub), 'at': 5000, 'again': at + 1},
                ],
              );
            }
            expect((await row(viewer)).pending, isFalse);
            log = makeLog(onChanged: () => told++);
            expect((await row(viewer)).pending, isFalse);
            await listGoesOn();
            expect(backend.removalsAsked, contains(b64e(viewer.pub)));
            expect(await itsWordCounts(), isFalse);
          },
        );

        test(
          'the others hear of the removal with the newer word beside it',
          () async {
            await swap();
            final out = (sent.last['removed'] as List).cast<Map>().single;
            final tomb = (await kept(viewer))!;
            expect(out, {
              'pub': b64e(viewer.pub),
              'at': tomb['at'],
              'again': tomb['again'],
            });
            expect(out['again'], greaterThan(out['at'] as int));
            // One from before `again` goes by the entry, and does not ask for the removal by itself.
            final entries = (sent.last['members'] as List).cast<Map>();
            expect(entries.first, {
              'pub': b64e(viewer.pub),
              'kind': 'viewer',
              'label': 'other',
              'at': tomb['again'],
            });
            await refused(viewer);
            await swap();
            final after = (sent.last['removed'] as List).cast<Map>().single;
            expect(after.keys, unorderedEquals(['pub', 'at']));
            expect(after['at'], greaterThan(out['again'] as int));
          },
        );
      });
    }

    test('the newest word stays, whichever is told first', () async {
      await refused(viewer);
      final pub = b64e(viewer.pub);
      for (final (word, beside) in [(9000, 8000), (9500, 9900)]) {
        await swap(
          members: [entry(viewer, word)],
          removed: [
            {'pub': pub, 'at': 5000, 'again': beside},
          ],
        );
        expect((await kept(viewer))!['again'], word > beside ? word : beside);
      }
      await swap(members: [entry(viewer, 6000)]);
      expect((await kept(viewer))!['again'], 9900);
    });

    for (final (what, removed) in [
      ('not newer', {'at': 9000, 'again': 5000}),
      (
        'further off than a removal’s own time may be',
        {'at': 5000, 'again': 1 << 52},
      ),
      ('no time', {'at': 5000, 'again': 'soon'}),
      ('none', {'at': 9000}),
    ]) {
      test('a word beside a removal that is $what changes nothing', () async {
        await refused(viewer);
        final before = await kept(viewer);
        await swap(
          removed: [
            {'pub': b64e(viewer.pub), ...removed},
          ],
        );
        expect(await kept(viewer), before);
        expect((await row(viewer)).pending, isFalse);
        await listGoesOn();
        expect(backend.removalsAsked, contains(b64e(viewer.pub)));
      });
    }

    test(
      'of one not removed here, a word beside a removal changes nothing',
      () async {
        await swap(
          removed: [
            {'pub': b64e(viewer.pub), 'at': 8000, 'again': 9000},
          ],
        );
        expect((await row(viewer)).pending, isFalse);
        expect(await kept(viewer), isNull);
        expect(await itsWordCounts(), isTrue);
      },
    );

    group('a computer', () {
      setUp(() async {
        await refused(box2);
        expect(await keys.peer(_mid2), isNull);
        await swap(members: [entry(box2, 9000, machineId: _mid2)]);
      });

      test(
        'told of again waits for its link, and its removal for the person',
        () async {
          expect(await keys.peer(_mid2), isNull);
          expect((await row(box2)).pending, isTrue);
          expect((await row(box2)).waits, isTrue);
          expect(await log.linkAsk(_mid2), LinkAsk.notLinked);
          await log.dismiss(pubs: [b64e(box2.pub)], confirm: true);
          expect((await row(box2)).waits, isTrue);
          await listGoesOn();
          expect(backend.removalsAsked, isEmpty);
          expect(await keys.peer(_mid2), isNull);
        },
      );

      test(
        'linked by the person is back, and told of as linked since',
        () async {
          final at = (await kept(box2))!['at'] as int;
          await keys.pin(_mid2, box2.pub);
          expect((await row(box2)).waits, isFalse);
          await log.dismiss(pubs: [b64e(box2.pub)], confirm: true);
          expect((await row(box2)).pending, isFalse);
          await swap();
          final out = (sent.last['members'] as List).cast<Map>().firstWhere(
            (m) => m['pub'] == b64e(box2.pub),
          );
          expect(out['at'], greaterThan(at));
          await listGoesOn();
          expect(backend.removalsAsked, isEmpty);
          expect((await keys.peer(_mid2))!.pub, box2.pub);
        },
      );

      test('removed again is asked for again', () async {
        backend.refuse = null;
        expect(await log.remove(b64e(box2.pub)), isNull);
        expect(backend.state.active, isNot(contains(b64e(box2.pub))));
        // Signed in on it again: its new key comes in with no scan.
        await backend.add(third, 'machine', _mid2, 'box2');
        await log.refresh();
        expect((await row(third)).waits, isFalse);
        expect((await keys.peer(_mid2))!.pub, third.pub);
      });
    });

    // The same cases as the computer's (trustGroup.ts `mergeRoster`).
    group('one in the group here is told of as removed:', () {
      Map<String, Object?> removal(int at) => {'pub': b64e(box2.pub), 'at': at};

      Future<void> stays() async {
        expect((await keys.peer(_mid2))!.pub, box2.pub);
        expect((await row(box2)).pending, isFalse);
        expect((await row(box2)).waits, isFalse);
        await listGoesOn();
        expect(backend.removalsAsked, isEmpty);
      }

      test(
        'linked by the person before this build, and an older removal',
        () async {
          await keys.pin(_mid2, box2.pub);
          await swap(removed: [removal(50)]);
          await stays();
        },
      );

      test(
        'linked by the person after a removal here, and any word since',
        () async {
          await refused(box2);
          final at = (await kept(box2))!['at'] as int;
          await keys.pin(_mid2, box2.pub);
          await swap(
            members: [entry(box2, ahead, machineId: _mid2)],
            removed: [
              {...removal(at + 1), 'again': ahead + 1},
            ],
          );
          await stays();
        },
      );

      test('an older removal and a newer link together', () async {
        await swap(
          members: [entry(box2, 9000, machineId: _mid2)],
          removed: [removal(8000)],
        );
        await stays();
      });

      test(
        'back here before this build, with its removal still kept',
        () async {
          await keys.writeGroupRoster(
            GroupRoster(
              [entry(box2, 100, machineId: _mid2)],
              [GroupTombstone(b64e(box2.pub), 50)],
            ).toJson(),
          );
          await swap(removed: [removal(60)]);
          await stays();
          // One that is over is told to nobody: they would ask about a device that is back.
          expect(sent.single['removed'], isEmpty);
        },
      );
    });

    test('a removal is newer than the entry it takes out, whenever that says it is from', () async {
      await swap(members: [entry(third, ahead)]);
      await backend.add(third, 'viewer', '', 'third');
      await log.refresh();
      await refused(third);
      expect((await kept(third))!['at'], greaterThan(ahead));
      expect(
        GroupRoster.parse(await keys.groupRoster()).members.map((m) => m.pub),
        isNot(contains(b64e(third.pub))),
      );
    });

    for (final (what, during) in [
      ('while the list is read', () => listGoesOn()),
      ('while a computer is asked', () => swap(members: [entry(third, 9000)])),
    ]) {
      test('a removal made $what stays', () async {
        for (var at = 1; at <= 12; at++) {
          backend = _Backend();
          final disk = _Meanwhile();
          keys = ViewerKeyStore(storage: disk);
          for (final (who, kind, id, name) in [
            (box2, 'machine', _mid2, 'box2'),
            (box3, 'machine', _mid3, 'box3'),
            (viewer, 'viewer', '', 'other'),
          ]) {
            await backend.add(who, kind, id, name);
          }
          log = makeLog();
          await log.register();
          backend.refuse = 'FORBIDDEN';
          Future<String?>? removing;
          disk
            ..at = at
            ..meanwhile = () =>
                _settle(removing = log.remove(b64e(box2.pub)), 60);
          await during();
          if (removing == null) break;
          await removing;
          expect(await kept(box2), isNotNull, reason: 'at read $at');
          expect(await keys.peer(_mid2), isNull, reason: 'at read $at');
        }
      });
    }

    test('gone from the list and back by a review, it is new', () async {
      final entries = [...backend.entries];
      final state = backend.state;
      expect(await log.remove(b64e(viewer.pub)), isNull);
      backend
        ..entries.replaceRange(0, backend.entries.length, entries)
        ..state = state;
      await log.refresh();
      expect((await log.list()).frozen, isNotNull);
      await log.rebaseline(confirm: true);
      expect((await row(viewer)).pending, isTrue);
    });

    test(
      'a removal made before this phone’s clock was set back stays',
      () async {
        now = DateTime.now().millisecondsSinceEpoch + 3 * 24 * 3600 * 1000;
        await refused(viewer);
        now = DateTime.now().millisecondsSinceEpoch;
        await listGoesOn();
        expect(await kept(viewer), isNotNull);
        expect(await itsWordCounts(), isFalse);
      },
    );

    test(
      'kept by the build before this one, it is asked for as it was',
      () async {
        await refused(viewer);
        await swap(members: [entry(viewer, 9000)]);
        expect((await row(viewer)).pending, isTrue);
        // That build reads a removal's key and time, and writes those back.
        final roster = Map<String, Object>.from(
          await keys.groupRoster() as Map,
        );
        await keys.writeGroupRoster({
          ...roster,
          'removed': [
            for (final t in (roster['removed'] as List).cast<Map>())
              {'pub': t['pub'], 'at': t['at']},
          ],
        });
        await listGoesOn();
        expect(backend.removalsAsked, contains(b64e(viewer.pub)));
      },
    );

    test(
      '“It’s mine” of a new one whose removal was refused: it is back',
      () async {
        final tablet = await E2eeIdentity.fromSeed(List.filled(32, 7));
        await backend.add(tablet, 'viewer', '', 'tablet');
        await log.refresh();
        expect((await row(tablet)).pending, isTrue);
        await refused(tablet);
        await log.dismiss(pubs: [b64e(tablet.pub)], confirm: true);
        expect((await row(tablet)).pending, isFalse);
        await listGoesOn();
        expect(backend.removalsAsked, isEmpty);
      },
    );

    test(
      'removed before the clock was set back, and “It’s mine”: it is back',
      () async {
        now = DateTime.now().millisecondsSinceEpoch + 3 * 24 * 3600 * 1000;
        await refused(viewer);
        await swap(members: [entry(viewer, 9000)]);
        now = DateTime.now().millisecondsSinceEpoch;
        final group = Map<String, Object>.from(await keys.groupRoster() as Map);
        final tomb = (group['removed'] as List).single as Map;
        tomb['again'] = (tomb['at'] as int) + 1;
        await keys.writeGroupRoster(group);
        expect((await row(viewer)).pending, isTrue);
        await log.dismiss(pubs: [b64e(viewer.pub)], confirm: true);
        expect((await row(viewer)).pending, isFalse);
        await listGoesOn();
        expect(backend.removalsAsked, isEmpty);
        await swap();
        expect(
          (sent.last['members'] as List).cast<Map>().map((m) => m['pub']),
          contains(b64e(viewer.pub)),
        );
      },
    );

    test(
      'removed before the clock was set back, and linked: it is back',
      () async {
        now = DateTime.now().millisecondsSinceEpoch + 3 * 24 * 3600 * 1000;
        await refused(box2);
        now = DateTime.now().millisecondsSinceEpoch;
        await keys.pin(_mid2, box2.pub);
        await listGoesOn();
        expect(backend.removalsAsked, isEmpty);
        await swap();
        final pubs = {
          for (final what in ['members', 'removed'])
            what: (sent.last[what] as List).cast<Map>().map((m) => m['pub']),
        };
        expect(pubs['removed'], isNot(contains(b64e(box2.pub))));
        expect(pubs['members'], contains(b64e(box2.pub)));
      },
    );

    test(
      'back by a word the build before this one took, found as it is: known',
      () async {
        final old = _Memory();
        keys = ViewerKeyStore(storage: old);
        old.values['viewer_e2ee_group'] = jsonEncode({
          'members': [entry(viewer, 9000).toJson()],
          'removed': [
            {'pub': b64e(viewer.pub), 'at': 5000},
          ],
        });
        log = makeLog();
        await log.register();
        expect((await row(viewer)).pending, isFalse);
        await listGoesOn();
        log = makeLog();
        expect((await row(viewer)).pending, isFalse);
        expect(backend.removalsAsked, isEmpty);
        expect(await itsWordCounts(), isTrue);
      },
    );

    test('back by a word such a build took after this one: new', () async {
      await refused(viewer);
      final disk = _Memory()..values.addAll(memory.values);
      final roster = await keys.groupRoster() as Map;
      disk.values['viewer_e2ee_group'] = jsonEncode({
        'members': [...roster['members'] as List, entry(viewer, 9000).toJson()],
        'removed': [
          {'pub': b64e(viewer.pub), 'at': 5000},
        ],
      });
      keys = ViewerKeyStore(storage: disk);
      log = makeLog();
      expect((await row(viewer)).pending, isTrue);
      await listGoesOn();
      expect(backend.removalsAsked, isEmpty);
      expect(await itsWordCounts(), isFalse);
      // The person's word for it holds from then on.
      await log.dismiss(pubs: [b64e(viewer.pub)], confirm: true);
      log = makeLog();
      expect((await row(viewer)).pending, isFalse);
    });

    test(
      'a new computer whose removal was refused waits for its link',
      () async {
        final box4 = await E2eeIdentity.fromSeed(List.filled(32, 7));
        await backend.add(box4, 'machine', _mid4, 'box4');
        await log.refresh();
        expect((await row(box4)).pending, isTrue);
        expect((await row(box4)).waits, isFalse);
        await refused(box4);
        expect((await row(box4)).waits, isTrue);
        expect((await row(box4)).removed, isTrue);
        await log.dismiss(pubs: [b64e(box4.pub)], confirm: true);
        expect((await row(box4)).pending, isTrue);
        await keys.pin(_mid4, box4.pub);
        expect((await row(box4)).waits, isFalse);
        await listGoesOn();
        expect(backend.removalsAsked, isEmpty);
      },
    );

    test(
      'asked again by itself, a removal keeps its time: a word since is heard',
      () async {
        await refused(viewer);
        now = 10000;
        await listGoesOn();
        expect(backend.removalsAsked, contains(b64e(viewer.pub)));
        expect((await kept(viewer))!['at'], 5000);
        await swap(members: [entry(viewer, 9000)]);
        expect((await row(viewer)).pending, isTrue);
      },
    );

    test('a computer set up again by a device not confirmed, removed and told of again: it says who still', () async {
      await backend.removeBy(b64e(box2.pub), box3);
      await backend.add(third, 'machine', _mid2, 'box2');
      final stranger = await E2eeIdentity.fromSeed(List.filled(32, 7));
      await backend.add(stranger, 'viewer', '', 'stranger');
      await log.refresh();
      await backend.removeBy(b64e(third.pub), stranger);
      final fourth = await E2eeIdentity.fromSeed(List.filled(32, 8));
      await backend.add(fourth, 'machine', _mid2, 'box2');
      await log.refresh();
      expect((await row(fourth)).heldBy, 'stranger');
      await refused(fourth);
      await swap(members: [entry(fourth, 9000, machineId: _mid2)]);
      expect((await row(fourth)).waits, isTrue);
      expect((await row(fourth)).removed, isFalse);
      expect((await row(fourth)).heldBy, 'stranger');
    });

    test(
      'the app closed while it is asked for: it says so, and asks again',
      () async {
        backend.meanwhile = () => Completer<void>().future;
        log.remove(b64e(box2.pub)).ignore();
        await _settle(Completer<void>().future, 100);
        log = makeLog();
        expect((await row(box2)).unconfirmed, isTrue);
        await log.refresh();
        await _settle(Completer<void>().future, 100);
        expect(backend.state.active, isNot(contains(b64e(box2.pub))));
      },
    );

    test('its computer linked by the person while it is asked again: the link stays', () async {
      backend.silent = (taken: false);
      expect(await log.remove(b64e(box2.pub)), 'UNCONFIRMED');
      backend
        ..silent = null
        ..meanwhile = () async {
          await keys.pin(_mid2, box2.pub);
          await backend.removeBy(b64e(viewer.pub), viewer);
        };
      await log.refresh();
      await _settle(Completer<void>().future, 100);
      expect(backend.state.active, contains(b64e(box2.pub)));
      expect((await keys.peer(_mid2))!.pub, box2.pub);
    });

    test('cut short at any write: never both removed and linked', () async {
      for (var writes = 0; writes < 8; writes++) {
        final disk = _FailsAfter()..values.addAll(memory.values);
        keys = ViewerKeyStore(storage: disk);
        backend.refuse = 'FORBIDDEN';
        log = makeLog();
        disk.left = writes;
        try {
          await log.remove(b64e(box2.pub));
        } on StateError catch (_) {}
        keys = ViewerKeyStore(storage: _Memory()..values.addAll(disk.values));
        if (await kept(box2) != null)
          expect(await keys.peer(_mid2), isNull, reason: 'after $writes');
      }
    });

    test(
      'many asked for while nobody answered: one after another, once each',
      () async {
        final many = [
          for (var i = 0; i < 8; i++)
            await E2eeIdentity.fromSeed(List.filled(32, 100 + i)),
        ];
        for (final one in many) {
          await backend.add(one, 'viewer', '', 'many');
        }
        await log.refresh();
        backend.silent = (taken: false);
        for (final one in many) {
          expect(await log.remove(b64e(one.pub)), 'UNCONFIRMED');
        }
        backend.removalsAsked.clear();
        log = makeLog();
        await log.refresh();
        await _settle(Completer<void>().future, 100);
        expect(backend.removalsAsked, hasLength(1));
        backend
          ..silent = null
          ..removalsAsked.clear();
        await log.refresh();
        await _settle(Completer<void>().future, 600);
        expect(backend.removalsAsked, hasLength(many.length));
        for (final one in many) {
          expect(backend.state.active, isNot(contains(b64e(one.pub))));
        }
      },
    );

    for (final code in ['RATE_LIMITED', 'HTTP_503', 'STALE_HEAD']) {
      test('pressed, and not taken ($code): asked for, not failed', () async {
        backend.refuse = code;
        expect(
          await log.remove(b64e(viewer.pub)),
          code == 'RATE_LIMITED' ? 'UNCONFIRMED' : 'NOT_TAKEN',
        );
        expect((await row(viewer)).unconfirmed, isTrue);
      });
    }

    test(
      '"It\'s mine" cut short at any write: never both seen and asked to go',
      () async {
        final tablet = await E2eeIdentity.fromSeed(List.filled(32, 7));
        await backend.add(tablet, 'viewer', '', 'tablet');
        await log.refresh();
        await refused(tablet);
        final before = {...memory.values};
        for (var writes = 0; writes < 6; writes++) {
          final disk = _FailsAfter()..values.addAll(before);
          keys = ViewerKeyStore(storage: disk);
          log = makeLog();
          disk.left = writes;
          try {
            await log.dismiss(pubs: [b64e(tablet.pub)], confirm: true);
          } on StateError catch (_) {}
          keys = ViewerKeyStore(storage: _Memory()..values.addAll(disk.values));
          log = makeLog();
          if (!(await row(tablet)).pending)
            expect(await kept(tablet), isNull, reason: 'after $writes');
        }
      },
    );

    test(
      'pressed at any moment of a read that names it: never linked still',
      () async {
        await backend.add(box2, 'machine', _mid2, 'box2, renamed');
        final before = {...memory.values};
        var ran = 0;
        for (var at = 0; ; at++) {
          final disk = _Beside()..values.addAll(before);
          keys = ViewerKeyStore(storage: disk);
          log = makeLog();
          backend.refuse = 'FORBIDDEN';
          Future<String?>? removing;
          disk
            ..at = at
            ..beside = () => removing = log.remove(b64e(box2.pub));
          await log.refresh();
          if (removing == null) break;
          ran++;
          await removing;
          await log.refresh();
          expect(await keys.peer(_mid2), isNull, reason: 'at $at');
          expect(await kept(box2), isNotNull, reason: 'at $at');
        }
        expect(ran, greaterThan(10));
      },
    );

    test(
      'said to be done, and on the list still: not confirmed, and asked again',
      () async {
        log = ViewerDeviceLog(
          keys: keys,
          fetch: backend.fetch,
          append: (_) async => (head: null, error: null),
          label: () => 'my-phone',
        );
        await log.remove(b64e(box2.pub));
        expect((await row(box2)).unconfirmed, isTrue);
        log = makeLog();
        await log.refresh();
        await _settle(Completer<void>().future, 100);
        expect(backend.state.active, isNot(contains(b64e(box2.pub))));
      },
    );

    test('a new computer whose removal was refused, said to be theirs elsewhere: it is new still', () async {
      final box4 = await E2eeIdentity.fromSeed(List.filled(32, 7));
      await backend.add(box4, 'machine', _mid4, 'box4');
      await log.refresh();
      await refused(box4);
      log = makeLog(acks: [await mine(box4, box3)]);
      await log.refresh();
      expect((await row(box4)).pending, isTrue);
    });

    test('linked again before the clock was set back, its removal kept beside: it stays', () async {
      final at = DateTime.now().millisecondsSinceEpoch + 3 * 24 * 3600 * 1000;
      final group = await keys.groupRoster() as Map;
      memory.values
        ..remove('viewer_e2ee_group_marked')
        ..['viewer_e2ee_group'] = jsonEncode({
          'members': [
            for (final m in group['members'] as List)
              if ((m as Map)['pub'] != b64e(viewer.pub)) m,
            entry(viewer, at).toJson(),
          ],
          'removed': [
            {'pub': b64e(viewer.pub), 'at': at - 1000},
          ],
        });
      log = makeLog();
      await listGoesOn();
      expect(backend.removalsAsked, isEmpty);
      expect(await itsWordCounts(), isTrue);
    });

    group('and nobody answered:', () {
      setUp(() async {
        backend.silent = (taken: false);
        expect(await log.remove(b64e(viewer.pub)), 'UNCONFIRMED');
        backend.removalsAsked.clear();
      });

      Future<void> read() async {
        await log.refresh();
        await _settle(Completer<void>().future, 100);
      }

      test('it says so after a restart, and asks once more', () async {
        log = makeLog();
        expect((await row(viewer)).unconfirmed, isTrue);
        for (var i = 0; i < 3; i++) {
          await read();
        }
        expect(backend.removalsAsked, [b64e(viewer.pub)]);
        expect((await row(viewer)).unconfirmed, isTrue);
        log = makeLog();
        backend.silent = null;
        await read();
        expect(backend.state.active, isNot(contains(b64e(viewer.pub))));
      });

      test('and once more when the network is back', () async {
        await read();
        backend.removalsAsked.clear();
        backend.offline = true;
        await read();
        expect(backend.removalsAsked, isEmpty);
        backend.offline = false;
        for (var i = 0; i < 3; i++) {
          await read();
        }
        expect(backend.removalsAsked, [b64e(viewer.pub)]);
      });

      for (final busy in [false, true]) {
        test(
          'the list goes on while it is asked again${busy ? ', and the answer is none' : ''}: once more on that list${busy ? ', and as it goes on' : ''}',
          () async {
            backend.meanwhile = () async {
              backend
                ..silent = null
                ..refuse = busy ? 'RATE_LIMITED' : null;
              await backend.add(
                await E2eeIdentity.fromSeed(List.filled(32, 60)),
                'viewer',
                '',
                'tablet',
              );
            };
            log = makeLog();
            await log.refresh();
            await _settle(Completer<void>().future, 300);
            if (busy) {
              expect((await row(viewer)).unconfirmed, isTrue);
              backend.refuse = null;
              await listGoesOn();
            }
            expect(backend.state.active, isNot(contains(b64e(viewer.pub))));
          },
        );
      }

      for (final code in ['RATE_LIMITED', 'HTTP_503', 'STALE_HEAD']) {
        test(
          'an answer that is none ($code): it goes on, after a restart too',
          () async {
            backend
              ..silent = null
              ..refuse = code;
            log = makeLog();
            await read();
            expect((await row(viewer)).unconfirmed, isTrue);
            backend.refuse = null;
            log = makeLog();
            await read();
            expect(backend.state.active, isNot(contains(b64e(viewer.pub))));
          },
        );
      }

      test('said to be theirs while it is asked again: it stays', () async {
        backend
          ..silent = null
          ..meanwhile = () async {
            await log.dismiss(pubs: [b64e(viewer.pub)], confirm: true);
            await backend.removeBy(b64e(box2.pub), box2);
          };
        await read();
        expect(backend.state.active, contains(b64e(viewer.pub)));
        expect((await row(viewer)).unconfirmed, isFalse);
        expect(await kept(viewer), isNull);
      });

      test('off a list that waits for its review, and on the reviewed one: it goes on', () async {
        final entries = [...backend.entries], state = backend.state;
        await keys.writeDeviceLog({
          ...(await keys.deviceLog() as Map).cast<String, Object?>(),
          'frozen': {
            'reason': 'invalid',
            'at': 1,
            'lastGoodHead': backend.state.head.toJson(),
          },
        });
        await backend.removeBy(b64e(viewer.pub), viewer);
        await log.refresh();
        backend
          ..entries.replaceRange(0, backend.entries.length, entries)
          ..state = state
          ..silent = null;
        await log.rebaseline(confirm: true);
        await _settle(Completer<void>().future, 100);
        expect(backend.state.active, isNot(contains(b64e(viewer.pub))));
      });

      test('refused then: not confirmed still, and asked again as the list goes on', () async {
        backend
          ..silent = null
          ..refuse = 'FORBIDDEN';
        log = makeLog();
        await read();
        await read();
        expect(backend.removalsAsked, [b64e(viewer.pub)]);
        expect((await row(viewer)).unconfirmed, isTrue);
        log = makeLog();
        expect((await row(viewer)).unconfirmed, isTrue);
        backend.refuse = null;
        await listGoesOn();
        expect(backend.state.active, isNot(contains(b64e(viewer.pub))));
      });

      test('one refused holds up no other', () async {
        for (final one in [box2, box3]) {
          now += 1000;
          expect(await log.remove(b64e(one.pub)), 'UNCONFIRMED');
        }
        backend
          ..silent = null
          ..refusePub = b64e(box3.pub);
        log = makeLog();
        await read();
        expect(backend.state.active, contains(b64e(box3.pub)));
        for (final one in [viewer, box2]) {
          expect(backend.state.active, isNot(contains(b64e(one.pub))));
        }
      });

      test('told of again, it is new and no longer asked for', () async {
        await swap(members: [entry(viewer, 9000)]);
        log = makeLog();
        await read();
        expect(backend.removalsAsked, isEmpty);
        expect((await row(viewer)).unconfirmed, isFalse);
        expect((await row(viewer)).pending, isTrue);
      });
    });
  });

  test('a refusal to register is kept for the listing until a register lands; no answer is no refusal', () async {
    var reachable = false;
    final log = ViewerDeviceLog(
      keys: keys,
      fetch: backend.fetch,
      append: (e) async => reachable ? backend.append(e) : null,
      label: () => 'my-phone',
      now: () => 5000,
      sleep: (_) async {},
    );
    await log.register();
    expect((await log.list()).registerError, isNull);
    reachable = true;
    backend.refuse = 'TOO_MANY';
    await log.register();
    expect((await log.list()).registerError, 'TOO_MANY');
    // Nothing of it is written down.
    expect((await keys.deviceLog())! as Map, isNot(contains('registerError')));
    backend.refuse = null;
    await log.register();
    final me = b64e((await keys.identity()).pub);
    expect(backend.state.active[me], isNotNull);
    expect((await log.list()).registerError, isNull);
  });

  test('registers this app and pins every machine already in the log, announcing none', () async {
    await backend.add(box2, 'machine', _mid2, 'box2');
    final log = makeLog();
    await log.register();
    final me = b64e((await keys.identity()).pub);
    expect(backend.state.active[me]?.kind, 'viewer');
    expect(backend.state.active[me]?.label, 'my-phone');
    expect(b64e((await keys.peer(_mid2))!.pub), b64e(box2.pub));
    expect(announced, isEmpty);
  });

  test('a machine added later is pinned and announced once', () async {
    final log = makeLog();
    await log.register();
    await backend.add(box3, 'machine', _mid3, 'box3');
    await log.refresh();
    await log.refresh();
    expect(await keys.peer(_mid3), isNotNull);
    expect(announced.map((m) => m.label), ['box3']);
    // …and the trust group this app swaps with machines names it, for machines that predate the log.
    final roster = GroupRoster.parse(await keys.groupRoster());
    expect(roster.members.map((m) => m.pub), contains(b64e(box3.pub)));
  });

  test('the account\'s log names a computer: it is on the list and linked, at the limit too', () async {
    final again = await E2eeIdentity.fromSeed(List.filled(32, 4));
    await backend.add(box2, 'machine', _mid2, 'box2');
    final log = makeLog();
    await log.register();
    Future<Set<String>> members() async => {
      for (final m in GroupRoster.parse(await keys.groupRoster()).members)
        m.pub,
    };
    await keys.writeGroupRoster(fullRoster().toJson());
    expect(await log.hasRoom(_mid3), isTrue);

    await backend.add(box3, 'machine', _mid3, 'box3');
    await log.refresh();
    expect(b64e((await keys.peer(_mid3))!.pub), b64e(box3.pub));
    expect(await members(), hasLength(lessThanOrEqualTo(256)));
    expect(await members(), contains(b64e(box3.pub)));

    // Taken out, then back, at the limit each time.
    await backend.removeBy(b64e(box2.pub), box2);
    await log.refresh();
    await keys.writeGroupRoster(fullRoster().toJson());
    await backend.add(again, 'machine', _mid2, 'box2');
    await log.refresh();
    expect(b64e((await keys.peer(_mid2))!.pub), b64e(again.pub));
    expect(await members(), contains(b64e(again.pub)));
  });

  test('the list full of linked computers: one the log names is not linked, and there is no room', () async {
    final log = makeLog();
    await log.register();
    final linked = fullRoster().members;
    for (final (i, m) in linked.indexed) {
      await keys.pin(i.toRadixString(16).padLeft(32, '0'), b64d(m.pub));
    }
    await keys.writeGroupRoster(fullRoster().toJson());
    await backend.add(box3, 'machine', _mid3, 'box3');
    await log.refresh();
    expect(await keys.peer(_mid3), isNull);
    expect(
      GroupRoster.parse(await keys.groupRoster()).members
          .map((m) => m.pub)
          .toSet(),
      linked.map((m) => m.pub).toSet(),
    );
    expect(await log.hasRoom(_mid3), isFalse);
    await keys.unlink(0.toRadixString(16).padLeft(32, '0'));
    expect(await log.hasRoom(_mid3), isTrue);
  });

  test('the list full of computers a swap linked: one the log names is linked, and there is room', () async {
    final log = makeLog();
    await log.register();
    final others = fullRoster().members;
    String idOf(int i) => i.toRadixString(16).padLeft(32, '0');
    // The first was linked by the person.
    await keys.pin(idOf(0), b64d(others[0].pub));
    for (final (i, m) in others.indexed.skip(1)) {
      await keys.adopt(idOf(i), b64d(m.pub));
    }
    await keys.writeGroupRoster(fullRoster().toJson());
    expect(await log.hasRoom(_mid3), isTrue);
    await backend.add(box3, 'machine', _mid3, 'box3');
    await log.refresh();
    expect(b64e((await keys.peer(_mid3))!.pub), b64e(box3.pub));
    final there = GroupRoster.parse(await keys.groupRoster()).members
        .map((m) => m.pub)
        .toSet();
    expect(there, hasLength(256));
    expect(there, contains(others[0].pub));
    // The one that went from the list is linked all the same.
    expect(await keys.peers(), hasLength(257));
  });

  test('the list full of ones the log names: the person\'s own link has room, till all are the person\'s', () async {
    await backend.add(box2, 'machine', _mid2, 'box2');
    final log = makeLog();
    await log.register();
    final file = Map<String, Object?>.from(await keys.deviceLog() as Map);
    final state = await _filled(backend.state);
    state.active.remove(state.active.values.last.pub);
    file['state'] = state.toJson();
    await keys.writeDeviceLog(file);
    for (var i = 0; i < 255; i++) {
      await keys.pin(i.toRadixString(16).padLeft(32, '0'), [
        i,
        ...List.filled(31, 9),
      ]);
    }
    expect(await log.hasRoom(_mid3), isTrue);
    await keys.adopt('d' * 32, box3.pub);
    await keys.pin('e' * 32, List.filled(32, 8));
    expect(await log.hasRoom(_mid3), isFalse);
    expect(await log.hasRoom('d' * 32), isFalse);
    expect(await log.hasRoom('e' * 32), isTrue);
  });

  test('the list full of linked computers: one removed has no more room than any other', () async {
    final log = makeLog();
    await backend.add(box3, 'machine', _mid3, 'box3');
    await backend.add(box2, 'machine', _mid2, 'box2');
    await log.register();
    await backend.removeBy(b64e(box2.pub), box3);
    await log.refresh();
    expect(await log.hasRoom(_mid2), isTrue);
    for (final (i, m) in fullRoster().members.indexed) {
      await keys.pin(i.toRadixString(16).padLeft(32, '0'), b64d(m.pub));
    }
    expect(await log.hasRoom(_mid2), isFalse);
    expect(await log.hasRoom(0.toRadixString(16).padLeft(32, '0')), isTrue);
  });

  test('the account\'s own list full: no room for one more, one on it has its place', () async {
    await backend.add(box2, 'machine', _mid2, 'box2');
    final log = makeLog();
    await log.register();
    // As the backend lets it in: 256 devices, this one among them.
    final file = Map<String, Object?>.from(await keys.deviceLog() as Map);
    final state = await _filled(backend.state);
    file['state'] = state.toJson();
    await keys.writeDeviceLog(file);
    expect(await log.hasRoom(_mid2), isTrue);
    expect(await log.hasRoom(_mid3), isFalse);
    await keys.pin(_mid3, box3.pub);
    expect(await log.hasRoom(_mid3), isTrue);
    // Unlinked, it is one more for the log again; one the log names is not.
    await keys.unlink(_mid3);
    expect(await log.hasRoom(_mid3), isFalse);
    await keys.unlink(_mid2);
    expect(await log.hasRoom(_mid2), isTrue);

    final one = state.active.values.last;
    state.active.remove(one.pub);
    file['state'] = state.toJson();
    await keys.writeDeviceLog(file);
    expect(await log.hasRoom('d' * 32), isTrue);
  });

  test('a machine this app had already linked is not news', () async {
    await keys.pin(_mid3, box3.pub, label: 'box3');
    final log = makeLog();
    await log.register();
    await backend.add(box3, 'machine', _mid3, 'box3');
    await log.refresh();
    expect(announced, isEmpty);
  });

  test('a removed machine is unpinned', () async {
    await backend.add(box2, 'machine', _mid2, 'box2');
    final log = makeLog();
    await log.register();
    expect(await log.remove(b64e(box2.pub)), isNull);
    expect(await keys.peer(_mid2), isNull);
    expect(backend.state.active[b64e(box2.pub)], isNull);
  });

  test('a computer unlinked here: not linked, by the key it had, on the list or never on it', () async {
    // No list read yet.
    await keys.pin(_mid3, box3.pub);
    final log = makeLog();
    expect(await log.linkAsk(_mid3), isNull);
    await keys.unlink(_mid3);
    expect(await log.linkAsk(_mid3), LinkAsk.notLinked);

    await backend.add(box2, 'machine', _mid2, 'box2');
    await log.register();
    expect(await log.linkAsk(_mid3), LinkAsk.notLinked);
    expect(await log.linkAsk(_mid2), isNull);
    await keys.unlink(_mid2);
    expect(await log.linkAsk(_mid2), LinkAsk.notLinked);

    await keys.pin(_mid2, box2.pub);
    expect(await log.linkAsk(_mid2), isNull);

    // Another key than the list's: held back.
    await keys.pin(_mid2, box3.pub);
    await keys.unlink(_mid2);
    expect(await log.linkAsk(_mid2), LinkAsk.setUpAgain);
    expect(await log.linkAsk('d' * 32), isNull);
  });

  group('a computer unlinked here', () {
    late ViewerDeviceLog log;

    Future<GroupMember?> inGroup() async =>
        GroupRoster.parse(await keys.groupRoster()).members
            .where((m) => m.pub == b64e(box2.pub))
            .firstOrNull;

    /// Its name on the list.
    Future<String> listed() async => (await log.list()).members
        .firstWhere((r) => r.member.pub == b64e(box2.pub))
        .member
        .label;

    Future<void> expectNotLinked() async {
      expect(await keys.peer(_mid2), isNull);
      expect(await log.linkAsk(_mid2), LinkAsk.notLinked);
      expect(await inGroup(), isNull);
    }

    setUp(() async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      log = makeLog();
      await log.register();
    });

    /// Unlinked, and in no group of this app's yet: whatever puts it in one from here on is the list.
    Future<void> unlink() async {
      await keys.unlink(_mid2);
      await keys.writeGroupRoster(GroupRoster.empty.toJson());
    }

    test('renamed on the list: still not linked; a scan links it', () async {
      await unlink();
      await backend.add(box2, 'machine', _mid2, 'renamed');
      await log.refresh();
      expect(await listed(), 'renamed');
      await expectNotLinked();

      await keys.pin(_mid2, box2.pub);
      expect(await log.linkAsk(_mid2), isNull);
      await backend.add(box2, 'machine', _mid2, 'renamed again');
      await log.refresh();
      expect((await keys.peer(_mid2))!.pub, box2.pub);
      expect(await listed(), 'renamed again');
    });

    test('one that is linked keeps its link and gets its new name', () async {
      await backend.add(box2, 'machine', _mid2, 'renamed');
      await log.refresh();
      expect((await keys.peer(_mid2))!.pub, box2.pub);
      expect(await listed(), 'renamed');
      expect(await inGroup(), isNotNull);
    });

    test('the list read anew from its start: still not linked', () async {
      await unlink();
      await keys.writeDeviceLog({});
      log = makeLog();
      await log.refresh();
      expect((await log.list()).members, hasLength(2));
      await expectNotLinked();
    });

    test('the list looked over and trusted again: still not linked', () async {
      await unlink();
      await log.rebaseline(confirm: true);
      await expectNotLinked();
    });
  });

  group('a computer set up again', () {
    late E2eeIdentity again, viewer;
    late ViewerDeviceLog log;

    Future<String?> pinned() async {
      final peer = await keys.peer(_mid2);
      return peer == null ? null : b64e(peer.pub);
    }

    setUp(() async {
      again = await E2eeIdentity.fromSeed(List.filled(32, 4));
      viewer = await E2eeIdentity.fromSeed(List.filled(32, 5));
      await backend.add(box2, 'machine', _mid2, 'box2');
      await backend.add(box3, 'machine', _mid3, 'box3');
      log = makeLog();
      await log.register();
    });

    Future<void> joinsAsNew() async {
      expect(await pinned(), b64e(again.pub));
      expect((await log.list()).pending, [b64e(again.pub)]);
      expect(announced.map((m) => m.pub), [b64e(again.pub)]);
      expect(await log.linkAsk(_mid2), isNull);
      // Only the one key: a further one is asked about.
      final third = await E2eeIdentity.fromSeed(List.filled(32, 6));
      expect(await keys.adopt(_mid2, third.pub), isFalse);
      expect(await keys.adopt(_mid2, third.pub, fromLog: true), isFalse);
    }

    for (final (who, onePage) in [
      ('a known device', true),
      ('a known device', false),
      ('itself', true),
      ('itself', false),
    ]) {
      test(
        'removed by $who${onePage ? ', read at once' : ''}: joins as new',
        () async {
          await backend.removeBy(b64e(box2.pub), who == 'itself' ? box2 : box3);
          if (!onePage) await log.refresh();
          await backend.add(again, 'machine', _mid2, 'box2');
          await log.refresh();
          await joinsAsNew();
        },
      );
    }

    test('removed here: joins as new', () async {
      expect(await log.remove(b64e(box2.pub)), isNull);
      await backend.add(again, 'machine', _mid2, 'box2');
      await log.refresh();
      await joinsAsNew();
    });

    for (final onePage in [true, false]) {
      test(
        'removed by a new device${onePage ? ', read at once' : ''}: a link is asked, over a restart too',
        () async {
          await backend.add(viewer, 'viewer', '', 'other');
          await backend.removeBy(b64e(box2.pub), viewer);
          if (!onePage) await log.refresh();
          await backend.add(again, 'machine', _mid2, 'box2');
          await log.refresh();
          expect(await pinned(), isNull);
          expect(await log.linkAsk(_mid2), LinkAsk.setUpAgain);
          final roster = GroupRoster.parse(await keys.groupRoster());
          expect(
            roster.members.map((m) => m.pub),
            isNot(contains(b64e(again.pub))),
          );
          // Known now, or read again: still the person's to link.
          await log.dismiss(pub: b64e(viewer.pub), confirm: true);
          await log.dismiss(pub: b64e(again.pub), confirm: true);
          log = makeLog();
          await log.refresh();
          expect(await log.linkAsk(_mid2), LinkAsk.setUpAgain);
          expect(await pinned(), isNull);
          await keys.pin(_mid2, again.pub);
          expect(await log.linkAsk(_mid2), isNull);
        },
      );
    }

    group('with a record of its keys that cannot be read', () {
      late E2eeIdentity box4;
      late _Log said;

      setUp(() async {
        box4 = await E2eeIdentity.fromSeed(List.filled(32, 7));
        final before = appLog;
        appLog = said = _Log();
        addTearDown(() => appLog = before);
        await backend.add(viewer, 'viewer', '', 'other');
        await backend.removeBy(b64e(box2.pub), viewer);
        await backend.add(again, 'machine', _mid2, 'box2');
        await log.refresh();
        expect(await pinned(), isNull);
      });

      Future<void> put(Map<String, Object?> over) async =>
          keys.writeTrust({...await keys.trustSnapshot(), ...over});

      /// The computers that wait for their link; each is new as well.
      Future<Set<String>> waiting() async {
        final list = await log.list();
        final out = {
          for (final r in list.members)
            if (r.waits) r.member.label,
        };
        for (final r in list.members) {
          if (r.waits) expect(r.pending, isTrue, reason: r.member.label);
        }
        return out;
      }

      for (final damaged in [
        '',
        '{',
        '[]',
        '7',
        '{"$_mid2":{"pub":7,"letGo":false}}',
      ]) {
        test(
          'former keys "$damaged": nothing is taken, and the next good list mends it',
          () async {
            await put({'former': damaged});
            log = makeLog();
            expect(await waiting(), {'box2'});
            await log.dismiss();
            expect(await waiting(), {'box2'});
            expect(await keys.adopt(_mid2, again.pub, fromLog: true), isFalse);
            // Another one comes in the same read.
            await backend.add(box4, 'machine', _mid4, 'box4');
            await log.refresh();
            expect(await waiting(), {'box2', 'box4'});
            expect(await keys.peer(_mid4), isNull);
            expect(await log.linkAsk(_mid2), LinkAsk.setUpAgain);
            expect((await keys.peer(_mid3))!.pub, box3.pub);
            expect((await keys.machineKeys()).unread, isFalse);
            expect(said.lines, hasLength(1));
            expect(said.lines.single, isNot(contains('box')));

            // Mended: a restart finds the same, a link lets one in, and one added from here on comes in.
            log = makeLog();
            await keys.pin(_mid2, again.pub);
            final box5 = await E2eeIdentity.fromSeed(List.filled(32, 8));
            await backend.add(box5, 'machine', '5' * 32, 'box5');
            await log.refresh();
            expect(await waiting(), {'box4'});
            expect((await keys.peer('5' * 32))!.pub, box5.pub);
            expect(said.lines, hasLength(1));
          },
        );
      }

      for (final offline in [true, false])
        test(
          'it is not mended by a list ${offline ? 'that did not come' : 'that is refused'}',
          () async {
            await put({'former': '{'});
            backend.offline = offline;
            if (!offline) backend.lie = [...backend.entries]..removeLast();
            await log.refresh();
            expect((await keys.machineKeys()).unread, isTrue);
            expect(await waiting(), {'box2'});
          },
        );

      test('links and removals made meanwhile stay, the others wait', () async {
        await put({'former': '{'});
        await keys.pin(_mid2, again.pub);
        await keys.unlink(_mid3);
        expect((await keys.machineKeys()).unread, isTrue);
        await log.refresh();
        expect(await waiting(), {'box3'});
        expect(await pinned(), b64e(again.pub));
      });

      for (final linkedFirst in [false, true]) {
        test(
          'the links themselves: every computer waits${linkedFirst ? ', but one linked meanwhile' : ''}',
          () async {
            await put({'peers': '{'});
            log = makeLog();
            expect(await waiting(), {'box2', 'box3'});
            if (linkedFirst) await keys.pin(_mid2, again.pub);
            await log.refresh();
            expect(await waiting(), {if (!linkedFirst) 'box2', 'box3'});
            expect((await keys.machineKeys()).unread, isFalse);
            await keys.pin(_mid3, box3.pub);
            await log.refresh();
            expect(await waiting(), {if (!linkedFirst) 'box2'});
          },
        );
      }

      test('one link of them: that computer waits, the others stay', () async {
        await keys.pin(_mid2, again.pub);
        final peers =
            jsonDecode((await keys.trustSnapshot())['peers'] as String) as List;
        for (final p in peers.cast<Map>()) {
          if (p['machineId'] == _mid3) p['pub'] = '?';
        }
        await put({'peers': jsonEncode(peers)});
        log = makeLog();
        expect(await waiting(), {'box3'});
        await log.refresh();
        expect(await waiting(), {'box3'});
        expect(await pinned(), b64e(again.pub));
        expect((await keys.machineKeys()).unread, isFalse);
      });

      for (final (what, damage) in [
        ('another of them', 'former'),
        ('a link', 'peers'),
      ]) {
        test(
          'one off the list then is known by its own row still, $what being damaged',
          () async {
            await backend.add(box4, 'machine', _mid4, 'box4');
            await log.refresh();
            await backend.removeBy(b64e(box4.pub), viewer);
            await log.refresh();
            final kept = jsonDecode(
              (await keys.trustSnapshot())[damage] as String,
            );
            if (kept is Map) kept['x'] = {'pub': 7, 'letGo': false};
            if (kept is List) (kept.first as Map)['pub'] = '?';
            await put({damage: jsonEncode(kept)});
            log = makeLog();
            await log.refresh();
            expect((await keys.machineKeys()).unread, isFalse);
            final back = await E2eeIdentity.fromSeed(List.filled(32, 9));
            await backend.add(back, 'machine', _mid4, 'box4');
            await log.refresh();
            expect(await waiting(), contains('box4'));
            expect(await keys.peer(_mid4), isNull);
          },
        );
      }

      test(
        'one let go before its last link was lost is not let go by that',
        () async {
          final box5 = await E2eeIdentity.fromSeed(List.filled(32, 8));
          final box6 = await E2eeIdentity.fromSeed(List.filled(32, 9));
          await backend.add(box4, 'machine', _mid4, 'box4');
          await log.refresh();
          // Out by its own word, and back: linked, its row says the one before was let go.
          await backend.removeBy(b64e(box4.pub), box4);
          await backend.add(box5, 'machine', _mid4, 'box4');
          await log.refresh();
          expect((await keys.peer(_mid4))!.pub, box5.pub);
          await backend.removeBy(b64e(box5.pub), viewer);
          await put({'peers': '{'});
          await log.refresh();
          await backend.add(box6, 'machine', _mid4, 'box4');
          await log.refresh();
          expect(await waiting(), contains('box4'));
        },
      );

      test(
        'a record that is not there is not one that cannot be read: none waits',
        () async {
          await keys.pin(_mid2, again.pub);
          await put({'former': null});
          log = makeLog();
          await backend.add(box4, 'machine', _mid4, 'box4');
          await log.refresh();
          expect(await waiting(), isEmpty);
          expect((await keys.peer(_mid4))!.pub, box4.pub);
          // A fresh phone, with neither.
          keys = ViewerKeyStore(storage: _Memory());
          log = makeLog();
          await log.register();
          expect(await waiting(), isEmpty);
          expect((await keys.peer(_mid4))!.pub, box4.pub);
          expect(said.lines, isEmpty);
        },
      );
    });

    group('while it waits for its link', () {
      late List<DevAck> posted;
      late List<Object?> acks;

      setUp(() async {
        posted = [];
        acks = [];
        log = makeLog(acks: acks, posted: posted);
        await backend.add(viewer, 'viewer', '', 'other');
        await backend.removeBy(b64e(box2.pub), viewer);
        await backend.add(again, 'machine', _mid2, 'box2');
        await log.refresh();
        expect(await pinned(), isNull);
      });

      Future<DeviceLogRow> row([E2eeIdentity? of]) async => (await log.list())
          .members
          .firstWhere((r) => r.member.pub == b64e((of ?? again).pub));

      /// Marked as seen by a version from before.
      Future<void> seenBefore() async {
        final file = Map<String, Object?>.from(await keys.deviceLog() as Map);
        file['pending'] = [b64e(viewer.pub)];
        await keys.writeDeviceLog(file);
      }

      test(
        'it is new and says that it waits, and no other device does',
        () async {
          expect((await row()).pending, isTrue);
          expect((await row()).waits, isTrue);
          expect((await row(viewer)).waits, isFalse);
          expect((await row(box3)).waits, isFalse);
          await keys.pin(_mid2, again.pub);
          expect((await row()).pending, isTrue);
          expect((await row()).waits, isFalse);
        },
      );

      // The one not known here of the two a removal names; none when neither is, or it cannot be told.
      for (final (what, byKnown, told, name) in [
        ('a new device', false, null, 'other'),
        (
          'a known device, told by a new one',
          true,
          () => 'told:${b64e(viewer.pub)}',
          'other',
        ),
        (
          'a known device, told by one the list does not hold',
          true,
          () => 'told:${b64e(List.filled(32, 7))}',
          null,
        ),
        (
          'a known device, told by it cannot say whom',
          true,
          () => 'told:x',
          null,
        ),
      ]) {
        test('says who took it out: $what', () async {
          // Back in with the key it has, then out once more.
          await keys.pin(_mid2, again.pub);
          await log.refresh();
          expect((await row()).heldBy, isNull);
          await backend.removeBy(
            b64e(again.pub),
            byKnown ? box3 : viewer,
            label: told?.call(),
          );
          final third = await E2eeIdentity.fromSeed(List.filled(32, 6));
          await backend.add(third, 'machine', _mid2, 'box2');
          await log.refresh();
          expect((await row(third)).waits, isTrue);
          expect((await row(third)).heldBy, name);
          expect((await row(viewer)).heldBy, isNull);
          await keys.pin(_mid2, third.pub);
          expect((await row(third)).heldBy, isNull);
        });
      }

      test('says that who took it out is known, once the person confirmed that device; it waits all the same', () async {
        expect((await row()).heldByKnown, isFalse);
        expect(await log.dismiss(pub: b64e(viewer.pub), confirm: true), isTrue);
        expect((await row()).heldByKnown, isTrue);
        expect((await row()).heldBy, isNull);
        expect((await row()).waits, isTrue);
        expect((await row(viewer)).heldByKnown, isFalse);
        // Off the list, it is nobody's word any more.
        await backend.removeBy(b64e(viewer.pub), viewer);
        await log.refresh();
        expect((await row()).heldByKnown, isFalse);
      });

      test('both devices of a removal told by another are confirmed, or none is known', () async {
        await keys.pin(_mid2, again.pub);
        await log.refresh();
        await backend.removeBy(
          b64e(again.pub),
          box3,
          label: 'told:${b64e(viewer.pub)}',
        );
        final third = await E2eeIdentity.fromSeed(List.filled(32, 6));
        await backend.add(third, 'machine', _mid2, 'box2');
        await log.refresh();
        expect((await row(third)).heldByKnown, isFalse);
        await log.dismiss(pub: b64e(viewer.pub), confirm: true);
        expect((await row(third)).heldByKnown, isTrue);
        expect((await row(third)).waits, isTrue);
      });

      test('one told of by the computer itself: known once the device that made it is', () async {
        await keys.pin(_mid2, again.pub);
        await log.refresh();
        await backend.removeBy(
          b64e(again.pub),
          viewer,
          label: 'told:${b64e(again.pub)}',
        );
        final third = await E2eeIdentity.fromSeed(List.filled(32, 6));
        await backend.add(third, 'machine', _mid2, 'box2');
        await log.refresh();
        expect((await row(third)).waits, isTrue);
        expect((await row(third)).heldByKnown, isFalse);
        await log.dismiss(pub: b64e(viewer.pub), confirm: true);
        expect((await row(third)).heldByKnown, isTrue);
      });

      test('one removed here since, on the list still, is not known', () async {
        await log.dismiss(pub: b64e(viewer.pub), confirm: true);
        expect((await row()).heldByKnown, isTrue);
        backend.refuse = 'FORBIDDEN';
        expect(await log.remove(b64e(viewer.pub)), 'NOT_TAKEN');
        await log.refresh();
        expect(backend.state.active, contains(b64e(viewer.pub)));
        expect((await row()).waits, isTrue);
        expect((await row()).heldByKnown, isFalse);
      });

      test(
        'nor is one there before the first read, till that list is seen',
        () async {
          keys = ViewerKeyStore(storage: _Memory());
          await keys.pin(_mid2, box2.pub);
          log = makeLog();
          await log.register();
          expect((await row()).waits, isTrue);
          expect((await log.list()).baselineSeen, isFalse);
          expect((await row()).heldByKnown, isFalse);
          await log.seeBaseline();
          expect((await row()).heldByKnown, isTrue);
        },
      );

      test('a later key of it taken out by a new device: not known', () async {
        await log.dismiss(pub: b64e(viewer.pub), confirm: true);
        final stranger = await E2eeIdentity.fromSeed(List.filled(32, 10));
        await backend.add(stranger, 'viewer', '', 'stranger');
        await backend.removeBy(b64e(again.pub), stranger);
        final third = await E2eeIdentity.fromSeed(List.filled(32, 6));
        await backend.add(third, 'machine', _mid2, 'box2');
        await log.refresh();
        expect((await row(third)).waits, isTrue);
        expect((await row(third)).heldByKnown, isFalse);
        await log.dismiss(pub: b64e(stranger.pub), confirm: true);
        expect((await row(third)).heldByKnown, isTrue);
      });

      test('a device known here is not said to have taken it out, once it is gone itself', () async {
        await keys.pin(_mid2, again.pub);
        await log.refresh();
        await backend.removeBy(
          b64e(again.pub),
          box3,
          label: 'told:${b64e(viewer.pub)}',
        );
        final third = await E2eeIdentity.fromSeed(List.filled(32, 6));
        await backend.add(third, 'machine', _mid2, 'box2');
        await log.refresh();
        expect((await row(third)).heldBy, 'other');
        for (final gone in [box3, viewer]) {
          await backend.removeBy(b64e(gone.pub), gone);
          await log.refresh();
          expect((await row(third)).waits, isTrue);
          expect((await row(third)).heldBy, 'other');
        }
      });

      test(
        'a name one of the devices known here has as well says nothing',
        () async {
          await keys.pin(_mid2, again.pub);
          await backend.add(viewer, 'viewer', '', 'B\u200box3\u2800 ');
          await log.refresh();
          await backend.removeBy(b64e(again.pub), viewer);
          final third = await E2eeIdentity.fromSeed(List.filled(32, 6));
          await backend.add(third, 'machine', _mid2, 'box2');
          await log.refresh();
          expect((await row(third)).waits, isTrue);
          expect((await row(third)).heldBy, isNull);
        },
      );

      for (final (how, before, after) in [
        (
          'as many come and go in one read',
          () async {},
          () async {
            backend.page = 1000;
            now = 6000;
            for (var i = 0; i < 300; i++) {
              final one = await E2eeIdentity.fromSeed(
                List.filled(32, 20)
                  ..[0] = i & 255
                  ..[1] = 100 + (i >> 8),
              );
              await backend.add(one, 'viewer', '', 'v$i');
              await backend.removeBy(b64e(one.pub), one);
            }
            await log.refresh();
          },
        ),
        (
          'where as many as are kept came later',
          () async {
            final roster = GroupRoster.parse(await keys.groupRoster());
            await keys.writeGroupRoster(
              GroupRoster(roster.members, [
                for (var i = 0; i < 256; i++)
                  GroupTombstone(
                    b64e(
                      List.filled(32, 9)
                        ..[0] = i
                        ..[1] = 1,
                    ),
                    6000 + i,
                  ),
              ]).toJson(),
            );
          },
          () async {},
        ),
        (
          'where a new device comes in after',
          () async {
            now = 6000;
            for (var i = 0; i < 256; i++) {
              final one = await E2eeIdentity.fromSeed(
                List.filled(32, 21)
                  ..[0] = i
                  ..[1] = 90,
              );
              await backend.add(one, 'viewer', '', 'v$i');
              await backend.removeBy(b64e(one.pub), one);
            }
            await log.refresh();
            now = 5000;
          },
          () async {
            await backend.add(
              await E2eeIdentity.fromSeed(List.filled(32, 22)),
              'viewer',
              '',
              'tablet',
            );
            await log.refresh();
          },
        ),
      ]) {
        test(
          'a removal stays as long as the list names its key: $how',
          () async {
            await keys.pin(_mid2, again.pub);
            await log.refresh();
            await log.dismiss(pub: b64e(viewer.pub), confirm: true);
            await before();
            backend.refuse = 'FORBIDDEN';
            expect(await log.remove(b64e(viewer.pub)), 'NOT_TAKEN');
            await after();
            final removed = GroupRoster.parse(await keys.groupRoster()).removed;
            expect(removed.map((t) => t.pub), contains(b64e(viewer.pub)));
            expect(removed, hasLength(257));

            // Its word lets no other key in for a computer linked here.
            await backend.removeBy(b64e(again.pub), viewer);
            final third = await E2eeIdentity.fromSeed(List.filled(32, 6));
            await backend.add(third, 'machine', _mid2, 'box2');
            await log.refresh();
            expect((await row(third)).waits, isTrue);
            expect(await keys.peer(_mid2), isNull);
          },
        );
      }

      test('and one not removed here lets the next key in', () async {
        await keys.pin(_mid2, again.pub);
        await log.refresh();
        await log.dismiss(pub: b64e(viewer.pub), confirm: true);
        await backend.removeBy(b64e(again.pub), viewer);
        final third = await E2eeIdentity.fromSeed(List.filled(32, 6));
        await backend.add(third, 'machine', _mid2, 'box2');
        await log.refresh();
        expect((await row(third)).waits, isFalse);
        expect((await keys.peer(_mid2))!.pub, third.pub);
      });

      for (final (how, seen) in [
        ('named', () => log.dismiss(pub: b64e(again.pub), confirm: true)),
        (
          'named on its page',
          () => log.dismiss(pubs: [b64e(again.pub)], confirm: true),
        ),
        (
          'on a list that was looked at',
          () => log.dismiss(pubs: [b64e(again.pub), b64e(viewer.pub)]),
        ),
        ('with every one', () => log.dismiss()),
      ]) {
        test('marked as seen $how, stays new, and nothing is shared', () async {
          expect(await seen(), isFalse);
          expect((await row()).pending, isTrue);
          expect((await row()).waits, isTrue);
          expect(posted, isEmpty);
        });
      }

      test('comes in as new, and is seen by the person\'s word then', () async {
        await log.dismiss(pub: b64e(again.pub), confirm: true);
        await keys.pin(_mid2, again.pub);
        await log.refresh();
        expect((await row()).pending, isTrue);
        expect(await log.dismiss(pub: b64e(again.pub), confirm: true), isTrue);
        expect((await row()).pending, isFalse);
        expect(posted.map((a) => a.pub), [b64e(again.pub)]);
      });

      test('is new again when it was marked as seen before, and stays so as it comes in', () async {
        await seenBefore();
        announced.clear();
        await log.refresh();
        await keys.pin(_mid2, again.pub);
        expect((await row()).pending, isTrue);
        expect((await row()).waits, isFalse);
        expect(announced, isEmpty);
      });

      test('is not seen by another device\'s word until it is in', () async {
        acks.add(
          (await signDevAck(
            DevAck(
              v: devAckVersion,
              acct: backend.state.acct,
              pub: b64e(again.pub),
              addSeq: backend.state.active[b64e(again.pub)]!.seq,
              signer: b64e(box3.pub),
              at: 7000,
            ),
            box3,
          )).toJson(),
        );
        await log.refresh();
        expect((await row()).pending, isTrue);
        expect((await row()).confirmed, isNull);
        await keys.pin(_mid2, again.pub);
        await log.refresh();
        expect((await row()).pending, isFalse);
        expect((await row()).confirmed?.by, b64e(box3.pub));
      });

      test('one that the person linked with another key than the list\'s waits too, and says so', () async {
        expect((await row()).otherKey, isFalse);
        final third = await E2eeIdentity.fromSeed(List.filled(32, 6));
        await keys.pin(_mid2, third.pub);
        expect((await row()).waits, isTrue);
        expect((await row()).otherKey, isTrue);
        expect(await log.dismiss(pub: b64e(again.pub), confirm: true), isFalse);
        expect((await row()).pending, isTrue);
        expect(posted, isEmpty);
      });

      test('its word on other devices waits with it', () async {
        await seenBefore();
        acks.add(
          (await signDevAck(
            DevAck(
              v: devAckVersion,
              acct: backend.state.acct,
              pub: b64e(viewer.pub),
              addSeq: backend.state.active[b64e(viewer.pub)]!.seq,
              signer: b64e(again.pub),
              at: 7000,
            ),
            again,
          )).toJson(),
        );
        // Not marked as new yet as the word is read, too.
        log = makeLog(acks: acks, asked: seenBefore);
        await log.refresh();
        expect((await row(viewer)).pending, isTrue);
        expect((await row(viewer)).confirmed, isNull);
      });

      test('suspended as well, is suspended first: the person\'s word lifts that, and it waits as new', () async {
        final file = Map<String, Object?>.from(await keys.deviceLog() as Map);
        file['suspended'] = [b64e(again.pub)];
        await keys.writeDeviceLog(file);
        expect((await row()).suspended, isTrue);
        expect((await row()).waits, isFalse);
        expect(await log.dismiss(pub: b64e(again.pub), confirm: true), isFalse);
        expect((await row()).suspended, isFalse);
        expect((await row()).pending, isTrue);
        expect((await row()).waits, isTrue);
        expect(posted, isEmpty);
      });
    });

    /// The list waits for a review from here on.
    Future<void> freeze() async {
      backend.lie = [...backend.entries]..removeLast();
      await log.refresh();
      expect((await log.list()).frozen, isNotNull);
      backend.lie = null;
    }

    for (final (how, told) in [
      ('at once', false),
      ('one by one', false),
      ('in a review', false),
      ('at once', true),
    ]) {
      test(
        '${told ? 'told' : 'removed'} by a device taken out on this phone, the list not having that yet, read $how: a link is asked',
        () async {
          await backend.add(viewer, 'machine', 'e' * 32, 'box5');
          await log.refresh();
          await log.dismiss(pub: b64e(viewer.pub), confirm: true);
          backend.refuse = 'UNAVAILABLE';
          expect(await log.remove(b64e(viewer.pub)), 'NOT_TAKEN');
          if (how == 'in a review') await freeze();
          await backend.removeBy(
            b64e(box2.pub),
            told ? box3 : viewer,
            label: told ? 'told:${b64e(viewer.pub)}' : null,
          );
          if (how == 'one by one') await log.refresh();
          await backend.add(again, 'machine', _mid2, 'box2');
          // Asked again at each read: it stays refused while the list is written here.
          backend.refuse = null;
          how == 'in a review'
              ? await log.rebaseline(confirm: true)
              : await log.refresh();
          expect(await pinned(), isNull);
          expect(await log.linkAsk(_mid2), LinkAsk.setUpAgain);
        },
      );
    }

    // The removal names the device it came from, after the one that signed it.
    for (final (what, signer, teller, joins) in [
      ('a known device', 'box3', 'known', true),
      ('the computer itself', 'box3', 'box2', true),
      ('a new device', 'box3', 'new', false),
      ('one the list does not hold', 'box3', 'none', false),
      ('one that cannot be read', 'box3', '', false),
      ('a known device to a new one', 'new', 'known', false),
      ('a known device to this app', 'here', 'known', true),
      ('a new device to this app', 'here', 'new', false),
      ('a device the list suspended', 'box3', 'suspended', false),
    ]) {
      for (final how in ['at once', 'one by one', 'in a review']) {
        // A review lifts it.
        if (teller == 'suspended' && how == 'in a review') continue;
        test(
          'told by $what, read $how: ${joins ? 'joins as new' : 'a link is asked'}',
          () async {
            final known = await E2eeIdentity.fromSeed(List.filled(32, 7));
            backend = _Backend();
            keys = ViewerKeyStore(storage: _Memory());
            for (final (box, mid, name) in [
              (box2, _mid2, 'box2'),
              (box3, _mid3, 'box3'),
              (known, 'e' * 32, 'box5'),
            ]) {
              await backend.add(box, 'machine', mid, name);
            }
            log = makeLog();
            await log.register();
            await backend.add(viewer, 'viewer', '', 'other');
            await log.refresh();
            if (teller == 'suspended') {
              final file = Map<String, Object?>.from(
                await keys.deviceLog() as Map,
              );
              file['suspended'] = [b64e(known.pub)];
              await keys.writeDeviceLog(file);
            }
            if (how == 'in a review') await freeze();
            final by = switch (signer) {
              'new' => viewer,
              'here' => await keys.identity(),
              _ => box3,
            };
            final told = switch (teller) {
              'known' || 'suspended' => b64e(known.pub),
              'box2' => b64e(box2.pub),
              'new' => b64e(viewer.pub),
              'none' => b64e(List.filled(32, 9)),
              _ => '',
            };
            await backend.removeBy(b64e(box2.pub), by, label: 'told:$told');
            if (how == 'one by one') await log.refresh();
            await backend.add(again, 'machine', _mid2, 'box2');
            how == 'in a review'
                ? await log.rebaseline(confirm: true)
                : await log.refresh();
            expect(await pinned(), joins ? b64e(again.pub) : isNull);
            expect(
              await log.linkAsk(_mid2),
              joins ? isNull : LinkAsk.setUpAgain,
            );
          },
        );
      }
    }

    test(
      'told by a device while the list waits for a review: a link is asked',
      () async {
        await freeze();
        await backend.removeBy(
          b64e(box2.pub),
          box3,
          label: 'told:${b64e(box2.pub)}',
        );
        await log.refresh();
        expect(await pinned(), isNull);
        await backend.add(again, 'machine', _mid2, 'box2');
        await log.rebaseline(confirm: true);
        expect(await pinned(), isNull);
        expect(await log.linkAsk(_mid2), LinkAsk.setUpAgain);
      },
    );

    for (final (what, known, joins) in [
      ('one linked before', true, true),
      ('one not known here', false, false),
    ]) {
      test(
        'linked before the list is first read, its removal told by $what: ${joins ? 'joins as new' : 'a link is asked'}',
        () async {
          backend = _Backend();
          keys = ViewerKeyStore(storage: _Memory());
          await keys.pin(_mid2, box2.pub);
          await keys.pin(_mid3, box3.pub);
          if (known) await keys.pin('e' * 32, viewer.pub);
          await backend.add(box2, 'machine', _mid2, 'box2');
          await backend.add(box3, 'machine', _mid3, 'box3');
          await backend.add(viewer, 'machine', 'e' * 32, 'box5');
          await backend.removeBy(
            b64e(box2.pub),
            box3,
            label: 'told:${b64e(viewer.pub)}',
          );
          await backend.add(again, 'machine', _mid2, 'box2');
          log = makeLog();
          await log.register();
          expect(await pinned(), joins ? b64e(again.pub) : isNull);
        },
      );
    }

    test('linked by the person while the list is first read, then removed by a device not known here: a link is asked', () async {
      backend = _Backend();
      keys = ViewerKeyStore(storage: _Memory());
      await backend.add(box3, 'machine', _mid3, 'box3');
      log = makeLog();
      await log.register();
      final file = Map<String, Object?>.from(await keys.deviceLog() as Map);
      await keys.writeDeviceLog({...file, 'joining': true});
      await keys.pin(_mid2, box2.pub);
      await backend.add(box2, 'machine', _mid2, 'box2');
      await backend.removeBy(b64e(box2.pub), box3);
      await backend.add(again, 'machine', _mid2, 'box2');
      await makeLog().refresh();
      expect(await pinned(), isNull);
      expect(await makeLog().linkAsk(_mid2), LinkAsk.setUpAgain);
    });

    for (final how in [
      'read',
      'here',
      'while the list waits for a review',
      'in a review',
    ]) {
      test(
        'added again under another id with its key: linked there, and no more once it is removed, $how',
        () async {
          final mid5 = 'e' * 32;
          expect(await keys.adopt(mid5, box2.pub), isTrue);
          if (how.contains('review')) await freeze();
          if (how == 'here') {
            expect(await log.remove(b64e(box2.pub)), isNull);
          } else {
            await backend.removeBy(b64e(box2.pub), box3);
            how == 'in a review'
                ? await log.rebaseline(confirm: true)
                : await log.refresh();
          }
          expect(await pinned(), isNull);
          expect(await keys.peer(mid5), isNull);
          // Nor does a swap bring it back.
          expect(await keys.adopt(mid5, box2.pub), isFalse);
          expect(await keys.adopt('f' * 32, box2.pub), isFalse);
        },
      );
    }

    test('a link holds against the key the log still has', () async {
      await keys.pin(_mid2, again.pub);
      final next = (await log.rebaseline(confirm: true))!;
      expect(next.head, backend.state.head);
      expect(await pinned(), b64e(again.pub));
      expect(await log.linkAsk(_mid2), isNull);
    });

    test(
      'taken by the log with no removal of the known key: a link is asked',
      () async {
        final third = await E2eeIdentity.fromSeed(List.filled(32, 6));
        await keys.pin(
          'd' * 32,
          viewer.pub,
        ); // by its password, never in the log
        await backend.add(third, 'machine', 'd' * 32, 'box4');
        await log.refresh();
        expect(b64e((await keys.peer('d' * 32))!.pub), b64e(viewer.pub));
      },
    );

    for (final how in ['at once', 'one by one', 'in a review']) {
      for (final byNew in [true, false]) {
        test(
          'set up twice, the second time taken out by a ${byNew ? 'new' : 'known'} device, read $how',
          () async {
            final third = await E2eeIdentity.fromSeed(List.filled(32, 6));
            Future<void> read() async {
              if (how == 'one by one') await log.refresh();
            }

            await backend.add(viewer, 'viewer', '', 'other');
            await log.refresh();
            if (how == 'in a review') await freeze();
            await backend.removeBy(b64e(box2.pub), box3);
            await read();
            await backend.add(again, 'machine', _mid2, 'box2');
            await read();
            await backend.removeBy(b64e(again.pub), byNew ? viewer : box3);
            await read();
            await backend.add(third, 'machine', _mid2, 'box2');
            how == 'in a review'
                ? await log.rebaseline(confirm: true)
                : await log.refresh();
            expect(await pinned(), byNew ? isNull : b64e(third.pub));
            expect(
              await log.linkAsk(_mid2),
              byNew ? LinkAsk.setUpAgain : isNull,
            );
            expect((await log.list()).pending, contains(b64e(third.pub)));
          },
        );
      }
    }

    test('removed by a new device while the list waits for a review: a link is asked, that device gone since too', () async {
      await backend.add(viewer, 'viewer', '', 'other');
      await log.refresh();
      await freeze();
      await backend.removeBy(b64e(box2.pub), viewer);
      await backend.removeBy(b64e(viewer.pub), box3);
      await log.refresh();
      await log.seeRemoval(b64e(box2.pub));
      await backend.add(again, 'machine', _mid2, 'box2');
      await log.rebaseline(confirm: true);
      expect(await pinned(), isNull);
      expect(await log.linkAsk(_mid2), LinkAsk.setUpAgain);
    });

    test('removed by a device the list suspended, or by itself suspended: a link is asked', () async {
      for (final review in [false, true]) {
        for (final by in [box3, box2]) {
          backend = _Backend();
          keys = ViewerKeyStore(storage: _Memory());
          await backend.add(box2, 'machine', _mid2, 'box2');
          await backend.add(box3, 'machine', _mid3, 'box3');
          log = makeLog();
          await log.register();
          final file = Map<String, Object?>.from(await keys.deviceLog() as Map);
          file['suspended'] = [b64e(by.pub)];
          await keys.writeDeviceLog(file);
          if (review) await freeze();
          await backend.removeBy(b64e(box2.pub), by);
          await backend.add(again, 'machine', _mid2, 'box2');
          review ? await log.rebaseline(confirm: true) : await log.refresh();
          expect(await pinned(), isNull);
          expect(await log.linkAsk(_mid2), LinkAsk.setUpAgain);
        }
      }
    });

    test('a reviewed list with another key for it and no word of the old one: a link is asked', () async {
      final other = _Backend();
      await other.add(box3, 'machine', _mid3, 'box3');
      await other.add(again, 'machine', _mid2, 'box2');
      backend
        ..state = other.state
        ..entries.replaceRange(0, backend.entries.length, other.entries);
      await log.refresh();
      expect((await log.list()).frozen, isNotNull);
      await log.rebaseline(confirm: true);
      expect(await pinned(), isNull);
      expect(await log.linkAsk(_mid2), LinkAsk.setUpAgain);
    });

    test('linked by its password, unlinked, then in the list under another key: a link is asked', () async {
      final mid4 = 'd' * 32;
      await keys.pin(mid4, viewer.pub);
      await keys.unlink(mid4);
      await backend.add(again, 'machine', mid4, 'box4');
      await log.refresh();
      expect(await keys.peer(mid4), isNull);
      expect(await log.linkAsk(mid4), LinkAsk.setUpAgain);
    });

    // Every write of the three it takes, failing in turn.
    for (var after = 0; after < 5; after++) {
      test(
        'the app stopped after $after writes of taking it in: the next read finishes it',
        () async {
          final disk = _FailsAfter();
          keys = ViewerKeyStore(storage: disk);
          log = makeLog();
          await log.register();
          await backend.removeBy(b64e(box2.pub), box3);
          await backend.add(again, 'machine', _mid2, 'box2');
          disk.left = after;
          try {
            await log.refresh();
          } on StateError {
            // the app stopped here
          }
          disk.left = null;
          keys = ViewerKeyStore(storage: disk);
          log = makeLog();
          await log.refresh();
          expect(await pinned(), b64e(again.pub));
        },
      );
    }

    for (final by in ['itself', 'a known device']) {
      test(
        'taken out by a new device that left by $by: a reviewed list asks for a link',
        () async {
          await backend.add(viewer, 'viewer', '', 'other');
          await log.refresh();
          final (state, entries) = (backend.state, [...backend.entries]);
          await freeze();
          await backend.removeBy(
            b64e(viewer.pub),
            by == 'itself' ? viewer : box3,
          );
          await log.refresh();
          expect((await log.list()).pending, isEmpty);
          // The list as it is reviewed.
          backend
            ..state = state
            ..entries.replaceRange(0, backend.entries.length, entries);
          await backend.removeBy(b64e(box2.pub), viewer);
          await backend.removeBy(b64e(viewer.pub), viewer);
          await backend.add(again, 'machine', _mid2, 'box2');
          await log.rebaseline(confirm: true);
          expect(await pinned(), isNull);
          expect(await log.linkAsk(_mid2), LinkAsk.setUpAgain);
        },
      );
    }

    for (var after = 0; after < 6; after++) {
      test(
        'the app stopped after $after writes of a review that takes it out: it is trusted no more, or still under review',
        () async {
          final disk = _FailsAfter();
          keys = ViewerKeyStore(storage: disk);
          log = makeLog();
          await log.register();
          await freeze();
          await backend.removeBy(b64e(box2.pub), box3);
          disk.left = after;
          try {
            await log.rebaseline(confirm: true);
          } on StateError {
            // the app stopped here
          }
          disk.left = null;
          keys = ViewerKeyStore(storage: disk);
          log = makeLog();
          await log.refresh();
          if ((await log.list()).frozen == null) {
            expect(await pinned(), isNull);
          }
          await log.rebaseline(confirm: true);
          expect(await pinned(), isNull);
        },
      );
    }

    test(
      'a removal here that never landed, then linked again: the link stays',
      () async {
        backend.refuse = 'UNAVAILABLE';
        expect(await log.remove(b64e(box2.pub)), 'NOT_TAKEN');
        expect(await pinned(), isNull);
        await keys.pin(_mid2, box2.pub);
        backend.refuse = null;
        await backend.add(viewer, 'viewer', '', 'other');
        await log.refresh();
        await _settle(Completer<void>().future);
        expect(await pinned(), b64e(box2.pub));
        expect(backend.state.active, contains(b64e(box2.pub)));
      },
    );

    test('new when it left, back by a review and said to be mine: known, however the list is read', () async {
      await backend.add(viewer, 'viewer', '', 'other');
      await log.refresh();
      final (state, entries) = (backend.state, [...backend.entries]);
      await freeze();
      await backend.removeBy(b64e(viewer.pub), box3);
      await log.refresh();
      backend
        ..state = state
        ..entries.replaceRange(0, backend.entries.length, entries);
      await log.rebaseline(confirm: true);
      expect((await log.list()).pending, [b64e(viewer.pub)]);
      await log.dismiss(pub: b64e(viewer.pub), confirm: true);

      await freeze();
      await backend.removeBy(b64e(box2.pub), viewer);
      await backend.add(again, 'machine', _mid2, 'box2');
      await log.rebaseline(confirm: true);
      expect(await pinned(), b64e(again.pub));
      expect(await red(), isEmpty);
    });

    test('unlinked here: no read of the list links it again', () async {
      await keys.unlink(_mid2);
      await log.refresh();
      expect(await pinned(), isNull);
    });

    for (final byNew in [true, false]) {
      test(
        'while the list waits for a review, removed by a ${byNew ? 'new' : 'known'} device',
        () async {
          if (byNew) {
            await backend.add(viewer, 'viewer', '', 'other');
            await log.refresh();
          }
          final short = [...backend.entries]..removeLast();
          backend.lie = short;
          await log.refresh();
          expect((await log.list()).frozen, isNotNull);
          backend.lie = null;
          await backend.removeBy(b64e(box2.pub), byNew ? viewer : box3);
          await backend.add(again, 'machine', _mid2, 'box2');
          await log.refresh();
          expect(await pinned(), isNull);
          if (byNew) await log.dismiss(pub: b64e(viewer.pub), confirm: true);
          await log.rebaseline(confirm: true);
          expect(await pinned(), byNew ? isNull : b64e(again.pub));
          expect((await log.list()).pending, contains(b64e(again.pub)));
          expect(await log.linkAsk(_mid2), byNew ? LinkAsk.setUpAgain : isNull);
        },
      );
    }
  });

  test('a computer linked before the list is first read: set up again since by a device not known here, a link is asked', () async {
    final again = await E2eeIdentity.fromSeed(List.filled(32, 4));
    await keys.pin(_mid2, box2.pub);
    await backend.add(box2, 'machine', _mid2, 'box2');
    await backend.add(box3, 'machine', _mid3, 'box3');
    await backend.removeBy(b64e(box2.pub), box3);
    await backend.add(again, 'machine', _mid2, 'box2');
    final log = makeLog();
    await log.register();
    expect(await keys.peer(_mid2), isNull);
    expect(await log.linkAsk(_mid2), LinkAsk.setUpAgain);
  });

  for (final page in [1, 2, 3, 500]) {
    test(
      'an account read for the first time, $page at a time: what it was before is nothing known here',
      () async {
        final again = await E2eeIdentity.fromSeed(List.filled(32, 4));
        await backend.add(box3, 'machine', _mid3, 'box3');
        await backend.add(box2, 'machine', _mid2, 'box2');
        await backend.removeBy(b64e(box2.pub), box3);
        await backend.add(again, 'machine', _mid2, 'box2');
        backend.page = page;
        final log = makeLog();
        await log.register();
        expect(b64e((await keys.peer(_mid2))!.pub), b64e(again.pub));
        expect(await log.linkAsk(_mid2), isNull);
      },
    );
  }

  for (final (id, page) in [
    (_mid2, 1),
    (_mid2, 500),
    (_mid3, 1),
    (_mid3, 500),
  ]) {
    test(
      'a computer unlinked before the list is first read, removed under ${id == _mid2 ? 'its' : 'another'} id, $page at a time: a link is asked',
      () async {
        final again = await E2eeIdentity.fromSeed(List.filled(32, 4));
        await keys.pin(_mid2, box2.pub);
        await keys.unlink(_mid2);
        await backend.add(box3, 'machine', _mid3, 'box3');
        await backend.add(box2, 'machine', _mid2, 'box2');
        await backend.removeBy(b64e(box2.pub), box3, machineId: id);
        await backend.add(again, 'machine', _mid2, 'box2');
        backend.page = page;
        final log = makeLog();
        await log.register();
        expect(await keys.peer(_mid2), isNull);
        expect(await log.linkAsk(_mid2), LinkAsk.setUpAgain);
      },
    );
  }

  test('…and by itself: it joins as new', () async {
    final again = await E2eeIdentity.fromSeed(List.filled(32, 4));
    await keys.pin(_mid2, box2.pub);
    await backend.add(box2, 'machine', _mid2, 'box2');
    await backend.removeBy(b64e(box2.pub), box2);
    await backend.add(again, 'machine', _mid2, 'box2');
    final log = makeLog();
    await log.register();
    expect(b64e((await keys.peer(_mid2))!.pub), b64e(again.pub));
    expect((await log.list()).pending, [b64e(again.pub)]);
  });

  test('its own key removed signs it out', () async {
    await backend.add(box2, 'machine', _mid2, 'box2');
    final log = makeLog();
    await log.register();
    await backend.removeBy(b64e((await keys.identity()).pub), box2);
    await log.refresh();
    expect(signedOut, 1);
  });

  test('signing in again after a removal comes back under a new key, without signing out', () async {
    await backend.add(box2, 'machine', _mid2, 'box2');
    final log = makeLog();
    await log.register();
    final old = b64e((await keys.identity()).pub);
    await backend.removeBy(old, box2);
    // Signed out by the removal before reading the log (a revoked session answers 401 first)…
    await log.register(freshSignIn: true);
    final now = b64e((await keys.identity()).pub);
    expect(now, isNot(old));
    expect(backend.state.active[now]?.kind, 'viewer');
    expect(signedOut, 0);
  });

  test('opening under a removed key still signs out', () async {
    await backend.add(box2, 'machine', _mid2, 'box2');
    final log = makeLog();
    await log.register();
    await backend.removeBy(b64e((await keys.identity()).pub), box2);
    await log.register();
    expect(signedOut, 1);
  });

  test('freezes on a rewritten log and pins nothing more from it', () async {
    await backend.add(box2, 'machine', _mid2, 'box2');
    final log = makeLog();
    await log.register();
    final forged = _Backend();
    await forged.add(box2, 'machine', _mid2, 'box2');
    await forged.add(box3, 'machine', _mid3, 'evil');
    await forged.add(
      await E2eeIdentity.fromSeed(List.filled(32, 9)),
      'viewer',
      '',
      'x',
    );
    backend.lie = forged.entries;
    await log.refresh();
    expect((await log.list()).frozen?.reason, 'fork');
    expect(await keys.peer(_mid3), isNull);
  });

  test(
    'freezes on a rollback, and trusting again shows the change first',
    () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final log = makeLog();
      await log.register();
      backend.lie = backend.entries.sublist(0, 1);
      await log.refresh();
      expect((await log.list()).frozen?.reason, 'rollback');
      backend.lie = null;
      await backend.add(box3, 'machine', _mid3, 'box3');
      final preview = await log.rebaseline(confirm: false);
      expect(preview!.added.map((m) => m.label), ['box3']);
      expect((await log.list()).frozen, isNotNull);
      await log.rebaseline(confirm: true);
      expect((await log.list()).frozen, isNull);
      expect(await keys.peer(_mid3), isNotNull);
    },
  );

  test('a machine answering with a different entry at a verified position freezes it', () async {
    await backend.add(box2, 'machine', _mid2, 'box2');
    final log = makeLog();
    await log.register();
    final other = _Backend();
    await other.add(box3, 'machine', _mid3, 'box3');
    await other.add(box2, 'machine', _mid2, 'box2');
    await log.heard(b64e(box2.pub), {
      'head': other.state.head.toJson(),
      'frozen': false,
    });
    expect((await log.list()).frozen?.reason, 'fork');
  });

  group('ensureRegistered', () {
    test(
      'a boot that could not register is made good once the backend answers',
      () async {
        await backend.add(box2, 'machine', _mid2, 'box2');
        final log = makeLog();
        backend.offline = true;
        await log.register();
        final me = b64e((await keys.identity()).pub);
        expect(
          backend.state.active[me],
          isNull,
          reason: 'no log to read, nothing appended',
        );

        backend.offline = false;
        expect(await log.ensureRegistered(), DeviceLogRegistration.registered);
        expect(backend.state.active[me]?.kind, 'viewer');
        expect(
          await keys.peer(_mid2),
          isNotNull,
          reason: 'the read that came with it pinned the machine',
        );
      },
    );

    test('already in the log: reads it and appends nothing', () async {
      final log = makeLog();
      await log.register();
      final entries = backend.entries.length;
      await backend.add(box2, 'machine', _mid2, 'box2');
      expect(await log.ensureRegistered(), DeviceLogRegistration.active);
      expect(backend.entries.length, entries + 1);
      expect(await keys.peer(_mid2), isNotNull);
    });

    test('a frozen log is left as it is', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      await backend.add(box3, 'machine', _mid3, 'box3');
      final log = makeLog();
      await log.refresh();
      backend.lie = backend.entries.sublist(0, 1);
      await log.refresh();
      expect((await log.list()).frozen, isNotNull);
      final entries = backend.entries.length;
      expect(await log.ensureRegistered(), DeviceLogRegistration.frozen);
      expect(backend.entries.length, entries);
    });
  });

  test('says which machines report a frozen log', () async {
    await backend.add(box2, 'machine', _mid2, 'box2');
    final log = makeLog();
    await log.register();
    await log.heard(b64e(box2.pub), {
      'head': backend.state.head.toJson(),
      'frozen': true,
    });
    expect((await log.list()).frozenPeers, ['box2']);
  });

  test('a removal the trust group made before the log is written into it, without hanging the read', () async {
    await backend.add(box2, 'machine', _mid2, 'box2');
    await keys.writeGroupRoster(
      GroupRoster(const [], [GroupTombstone(b64e(box2.pub), 900)]).toJson(),
    );
    final log = makeLog();
    await log.register().timeout(const Duration(seconds: 5));
    for (
      var i = 0;
      i < 50 && backend.state.active[b64e(box2.pub)] != null;
      i++
    ) {
      await Future<void>.delayed(const Duration(milliseconds: 20));
    }
    expect(backend.state.removed, contains(b64e(box2.pub)));
    expect(await keys.peer(_mid2), isNull);
    // …and the log is still readable afterwards.
    await log.refresh().timeout(const Duration(seconds: 5));
  });

  group('a removal reaches this app from the log alone', () {
    late E2eeIdentity tablet, signer, stranger;
    late ViewerDeviceLog log;

    // box3 was on the account before this app; box2 came after it, and nobody has looked at it.
    setUp(() async {
      tablet = await E2eeIdentity.fromSeed(List.filled(32, 9));
      signer = await E2eeIdentity.fromSeed(List.filled(32, 11));
      stranger = await E2eeIdentity.fromSeed(List.filled(32, 12));
      await backend.add(signer, 'machine', 'e' * 32, 'signer');
      await backend.add(box3, 'machine', _mid3, 'box3');
      await backend.add(tablet, 'machine', 'd' * 32, 'tablet');
      log = makeLog();
      await log.register();
      await backend.add(box2, 'machine', _mid2, 'box2');
      await log.refresh();
    });

    /// [teller] swaps rosters with this app and says [removed] is gone; [tail] is what its own log has
    /// that this app's does not.
    Future<void> tell(
      E2eeIdentity teller,
      E2eeIdentity removed, {
      List<DevLogEntry> tail = const [],
      List<GroupMember> members = const [],
    }) async {
      await keys.pin(ms.machineId, teller.pub);
      final socket = rosterSwapSocket(
        teller,
        (_) => {
          'members': [for (final m in members) m.toJson()],
          'removed': [
            {
              'pub': b64e(removed.pub),
              'at': DateTime.now().millisecondsSinceEpoch,
            },
          ],
          'devlog': {
            'acct': _acct,
            'head': backend.state.head.toJson(),
            'frozen': false,
            if (tail.isNotEmpty) 'tail': [for (final e in tail) e.toJson()],
          },
        },
      );
      await syncTrustGroup(
        machineId: ms.machineId,
        keys: keys,
        accessToken: 't',
        wsBaseUrl: 'wss://relay.test',
        autonomousEnv: 'prod',
        label: 'my-phone',
        socket: socket.factory,
        devlog: await log.gossip(),
        onDevlog: log.heard,
        suspended: log.suspendedPubs,
        removed: log.removedPubs,
      );
    }

    Future<List<String>> removals(ViewerDeviceLog log) async => [
      for (final r in (await log.history()).rows)
        if (r.op == 'removed') historySentence(r),
    ];

    for (final known in [true, false]) {
      test(
        'told by ${known ? 'a known computer' : 'a new one, also once it is known'}: '
        'nothing is taken out, also after a restart',
        () async {
          await tell(known ? box3 : box2, tablet);
          Future<void> read(ViewerDeviceLog log, String label) async {
            // A new name has the log's keys put in the trust group again.
            await backend.add(box3, 'machine', _mid3, label);
            await log.refresh();
            await pumpEventQueue(times: 200);
            await log.refresh();
            expect(backend.state.active, contains(b64e(tablet.pub)));
            expect(b64e((await keys.peer('d' * 32))!.pub), b64e(tablet.pub));
            expect(await removals(log), isEmpty);
          }

          await read(log, 'one');
          await log.dismiss(pub: b64e(box2.pub));
          await read(log, 'two');
          await read(makeLog(), 'three');
        },
      );

      test(
        'signed by ${known ? 'a known computer' : 'a new one'} while this list is frozen: out in that '
        'swap too',
        () async {
          final all = backend.entries;
          backend.lie = [...all.take(all.length - 1)];
          await log.refresh();
          expect((await log.list()).frozen, isNotNull);
          await backend.removeBy(b64e(tablet.pub), known ? box3 : box2);
          await tell(known ? box3 : box2, tablet, tail: [all.last]);
          expect(await keys.peer('d' * 32), isNull);
          expect((await log.history()).red, hasLength(known ? 0 : 1));
          expect((await log.list()).frozen, isNotNull);
        },
      );

      test(
        'signed by ${known ? 'a known computer' : 'a new one'}: out in the swap that brings it, '
        'also while the backend holds it back',
        () async {
          backend.lie = [...backend.entries];
          final by = known ? box3 : box2;
          await backend.removeBy(b64e(tablet.pub), by);
          // Its roster can still name the key, by a clock ahead of this app's.
          final still = GroupMember(
            pub: b64e(tablet.pub),
            kind: 'machine',
            label: 'tablet',
            at: DateTime.now().millisecondsSinceEpoch + 3600000,
            machineId: 'd' * 32,
          );
          await tell(
            by,
            tablet,
            tail: [backend.entries.last],
            members: [still],
          );
          Future<void> gone() async {
            expect(await keys.peer('d' * 32), isNull);
            final roster = GroupRoster.parse(await keys.groupRoster());
            expect(
              roster.members.map((m) => m.pub),
              isNot(contains(b64e(tablet.pub))),
            );
          }

          await gone();
          await tell(box3, tablet, members: [still]);
          await gone();
          expect(await removals(log), [
            'tablet removed by ${known ? 'box3' : 'box2'}',
          ]);
          expect((await log.history()).red, hasLength(known ? 0 : 1));
          expect(await removals(makeLog()), hasLength(1));
        },
      );
    }

    /// An entry by [signer] that takes the tablet out, next in [log].
    Future<DevLogEntry> removal(DevLogState log, E2eeIdentity signer) async =>
        signDevLogEntry(
          nextDevLogEntry(
            log,
            op: 'remove',
            pub: b64e(tablet.pub),
            kind: 'machine',
            machineId: 'd' * 32,
            label: 'tablet',
            signer: b64e(signer.pub),
            at: 3000,
          ),
          signer,
        );

    /// The list is reviewed: the tablet is trusted again, and this app takes nothing out itself.
    Future<void> reviewed() async {
      final before = backend.entries.length;
      expect(await log.rebaseline(confirm: true), isNotNull);
      await pumpEventQueue(times: 400);
      expect(b64e((await keys.peer('d' * 32))!.pub), b64e(tablet.pub));
      expect(backend.entries, hasLength(before));
    }

    for (final (what, continues) in [
      ('another past', false),
      ('another account', false),
      ('a list the backend does not have', true),
    ]) {
      test(
        'a removal from $what, handed over by a computer: '
        '${continues ? 'out until' : 'still here, also after'} the list is reviewed',
        () async {
          final DevLogEntry entry;
          if (what == 'another account') {
            final other = _Backend('other');
            await other.add(box3, 'machine', _mid3, 'box3');
            await other.add(tablet, 'machine', 'd' * 32, 'tablet');
            for (
              var n = 0;
              other.state.head.seq < backend.state.head.seq;
              n++
            ) {
              await other.add(box3, 'machine', _mid3, 'name $n');
            }
            entry = await removal(other.state, box3);
          } else {
            final past = (await applyDevLogEntries(DevLogState.empty(_acct), [
              for (final e in backend.entries) e.toJson(),
            ])).state;
            if (!continues) {
              past.head = DevLogHead(past.head.seq, b64e(List.filled(32, 7)));
            }
            entry = await removal(past, box2);
          }
          await log.heard(b64e(box3.pub), {
            'acct': _acct,
            'head': DevLogHead(entry.seq, devLogHash(entry)).toJson(),
            'frozen': false,
            'tail': [entry.toJson()],
          });
          await pumpEventQueue(times: 200);
          expect((await log.list()).frozen, isNotNull);
          expect(await keys.peer('d' * 32), continues ? isNull : isNotNull);
          await reviewed();
        },
      );
    }

    test('another account’s removal served while this list is frozen counts for nothing', () async {
      final other = _Backend('other');
      await other.add(box3, 'machine', _mid3, 'box3');
      await other.add(tablet, 'machine', 'd' * 32, 'tablet');
      final entry = await removal(other.state, box3);
      backend.lie = [...backend.entries.take(1)];
      await log.refresh();
      expect((await log.list()).frozen, isNotNull);
      final served = ViewerDeviceLog(
        keys: keys,
        fetch: (_) async => (
          acct: _acct,
          head: backend.state.head,
          entries: <Object?>[entry.toJson()],
        ),
        append: backend.append,
        label: () => 'my-phone',
        now: () => 5000,
        sleep: (_) async {},
      );
      await served.refresh();
      expect(await keys.peer('d' * 32), isNotNull);
    });

    test('the person’s own Remove that has not landed is asked again after a review', () async {
      backend.refuse = 'BUSY';
      expect(await log.remove(b64e(tablet.pub)), 'NOT_TAKEN');
      backend.refuse = null;
      expect(await log.rebaseline(confirm: true), isNotNull);
      await pumpEventQueue(times: 400);
      expect(backend.state.active, isNot(contains(b64e(tablet.pub))));
      expect(await keys.peer('d' * 32), isNull);
    });

    // Another computer signs, and names the one that told it.
    for (final (what, label, isRed, sentence) in [
      ('a known one', () => 'told:${b64e(box3.pub)}', false, 'box3'),
      ('a new one', () => 'told:${b64e(box2.pub)}', true, 'box2'),
      (
        'one the list does not hold',
        () => 'told:${b64e(stranger.pub)}',
        true,
        null,
      ),
      ('one that cannot be read', () => 'told:', true, 'an unknown device'),
    ]) {
      for (final frozen in [false, true]) {
        // The name a frozen list has for the tablet may be an old one: whom the label means is not certain.
        final red = isRed || frozen;
        test('told by $what${frozen ? ', while this list is frozen' : ''}: '
            '${red ? 'red until Got it, also after a restart' : 'said, and no flag'}', () async {
          final all = backend.entries;
          if (frozen) {
            backend.lie = [...all.take(all.length - 1)];
            await log.refresh();
          }
          await backend.removeBy(b64e(tablet.pub), signer, label: label());
          if (frozen) {
            await tell(signer, tablet, tail: [all.last]);
          } else {
            await log.refresh();
          }
          for (final l in [log, makeLog()]) {
            final history = await l.history();
            final row = history.rows.firstWhere((r) => r.op == 'removed');
            expect(
              historySentence(row),
              startsWith(
                'tablet removed by signer, told by '
                '${frozen ? 'an unknown device' : sentence ?? fingerprint(stranger.pub)}',
              ),
            );
            expect(history.red, red ? {row} : isEmpty);
          }
          await makeLog().seeRemoval(b64e(tablet.pub));
          expect((await makeLog().history()).red, isEmpty);
        });
      }
    }

    test('told by a new one, read only in a review of the list: red', () async {
      backend.lie = [...backend.entries.take(backend.entries.length - 1)];
      await log.refresh();
      expect((await log.list()).frozen, isNotNull);
      backend.lie = null;
      await backend.removeBy(
        b64e(tablet.pub),
        signer,
        label: 'told:${b64e(box2.pub)}',
      );
      expect(await log.rebaseline(confirm: true), isNotNull);
      final history = await log.history();
      expect(history.red.map(historySentence), [
        'tablet removed by signer, told by box2',
      ]);
    });

    test(
      'a removal from before this app joined is not red, whoever told of it',
      () async {
        await backend.removeBy(b64e(tablet.pub), signer, label: 'told:');
        keys = ViewerKeyStore(storage: _Memory());
        final late = makeLog();
        await late.register();
        final history = await late.history();
        expect(history.red, isEmpty);
        expect(
          history.rows.map(historySentence),
          contains('tablet removed by signer, told by an unknown device'),
        );
      },
    );

    test(
      'a removal by a new one is red also while the first read is open',
      () async {
        final file = Map<String, Object?>.from(
          (await keys.deviceLog())! as Map,
        );
        await keys.writeDeviceLog({...file, 'joining': true});
        await backend.removeBy(b64e(tablet.pub), box2);
        final again = makeLog();
        await again.refresh();
        expect((await again.history()).red, hasLength(1));
      },
    );

    test(
      'a removed device whose own name reads like a teller has none',
      () async {
        final name = 'told:${b64e(box2.pub)}';
        await backend.add(tablet, 'machine', 'd' * 32, name);
        await backend.removeBy(b64e(tablet.pub), signer);
        await log.refresh();
        final history = await log.history();
        expect(historySentence(history.rows.first), '$name removed by signer');
        expect(history.red, isEmpty);
      },
    );
  });

  group('what is new, and what stays visible', () {
    test('a key the pins and roster held before the log read that adds it is still announced and pending', () async {
      final log = makeLog();
      await log.register();
      await keys.pin(
        _mid3,
        box3.pub,
        label: 'box3',
      ); // the trust group got there first
      await backend.add(box3, 'machine', _mid3, 'box3');
      await log.refresh();
      await log.refresh();
      expect(announced.map((m) => m.label), ['box3']);
      final listing = await log.list();
      expect(listing.pending, [b64e(box3.pub)]);
      expect(
        listing.members
            .firstWhere((r) => r.member.pub == b64e(box3.pub))
            .pending,
        isTrue,
      );
    });

    test('a first read announces nothing and reports the baseline; an empty log announces the first later device', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      await backend.add(box3, 'machine', _mid3, 'box3');
      final log = makeLog();
      await log.refresh();
      expect(announced, isEmpty);
      final listing = await log.list();
      expect(listing.baselineSeen, isFalse);
      expect(listing.joinedSeq, 2);
      expect(listing.pending, isEmpty);

      backend = _Backend();
      keys = ViewerKeyStore(storage: _Memory());
      final empty = makeLog();
      await empty.refresh();
      await backend.add(box2, 'machine', _mid2, 'box2');
      await empty.refresh();
      expect(announced.map((m) => m.label), ['box2']);
    });

    test('pending survives a new instance on the same store; dismiss and seeBaseline persist', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final log = makeLog();
      await log.register();
      await backend.add(box3, 'machine', _mid3, 'box3');
      final other = await E2eeIdentity.fromSeed(List.filled(32, 9));
      await backend.add(other, 'viewer', '', 'tablet');
      await log.refresh();
      final again = makeLog();
      expect((await again.list()).pending, [b64e(box3.pub), b64e(other.pub)]);
      await again.dismiss(pub: b64e(box3.pub));
      expect((await makeLog().list()).pending, [b64e(other.pub)]);
      expect((await again.list()).baselineSeen, isFalse);
      await again.seeBaseline();
      expect((await makeLog().list()).baselineSeen, isTrue);
      await again.dismiss();
      expect((await makeLog().list()).pending, isEmpty);
    });

    test('a file from before the joined point migrates: nothing up to notifiedUpTo is announced again', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      await backend.add(box3, 'machine', _mid3, 'box3');
      final log = makeLog();
      await log.register();
      final stripped =
          Map<String, Object?>.from((await keys.deviceLog())! as Map)
            ..remove('joinedSeq')
            ..remove('preLog')
            ..remove('pending')
            ..remove('announced')
            ..remove('baselineSeen');
      await keys.writeDeviceLog(stripped);
      await backend.add(
        await E2eeIdentity.fromSeed(List.filled(32, 9)),
        'viewer',
        '',
        'late',
      );
      await log.refresh();
      expect(announced.map((m) => m.label), ['late']);
      final listing = await log.list();
      expect(listing.joinedSeq, 3);
      expect(listing.baselineSeen, isTrue);
    });

    test('a write path keeps the marks (accept, freeze, dismiss)', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final log = makeLog();
      await log.register();
      await backend.add(box3, 'machine', _mid3, 'box3');
      await log.refresh();
      await log.dismiss(pub: 'nobody');
      backend.lie = backend.entries.sublist(0, 1);
      await log.refresh();
      final file = (await keys.deviceLog())! as Map;
      expect(file['joinedSeq'], 1);
      expect(file['pending'], [b64e(box3.pub)]);
      expect(file['baselineSeen'], isFalse);
      expect(file['frozen'], isNotNull);
    });
  });

  group('a removal by a new device', () {
    late E2eeIdentity tablet;
    setUp(() async {
      tablet = await E2eeIdentity.fromSeed(List.filled(32, 9));
      await backend.add(
        box3,
        'machine',
        _mid3,
        'box3',
      ); // on the account before this app joined
    });

    Future<ViewerDeviceLog> joined() async {
      final log = makeLog();
      await log.register();
      await backend.add(box2, 'machine', _mid2, 'box2');
      await log.refresh();
      return log;
    }

    test(
      'none of one this app signed, a sign-out, or one by a device looked at',
      () async {
        final log = await joined();
        await log.dismiss();
        await backend.add(tablet, 'viewer', '', 'tablet');
        await log.refresh();
        // New here, it signs itself out.
        await backend.removeBy(b64e(tablet.pub), tablet);
        await backend.removeBy(b64e(box3.pub), box2);
        await log.refresh();
        expect(await log.remove(b64e(box2.pub)), isNull);
        expect(await red(), isEmpty);
        expect((await log.history()).red, isEmpty);
      },
    );

    // This app's clock says 5000.
    for (final (name, at) in [
      ('long before now', 1),
      ('now', 5000),
      ('far ahead of now', 9007199254740991),
    ]) {
      test('by a signer nobody looked at is red, its time $name', () async {
        final log = await joined();
        await backend.removeBy(b64e(box3.pub), box2, at: at);
        await log.refresh();
        expect(await red(), {b64e(box3.pub): b64e(box2.pub)});
        final history = await log.history();
        expect(history.red.single, same(history.rows.first));
        expect(history.rows.first.op, 'removed');
      });
    }

    test(
      'one the signer made and signed out after, all in one read, is red',
      () async {
        final log = makeLog();
        await log.register();
        await backend.add(box2, 'machine', _mid2, 'box2');
        await backend.removeBy(b64e(box3.pub), box2);
        await backend.removeBy(b64e(box2.pub), box2);
        await log.refresh();
        expect(await red(), {b64e(box3.pub): b64e(box2.pub)});
      },
    );

    test('with an entry before it missing, it is red once the list can be read past it, never lost', () async {
      DevLogEntry? missing;
      final log = ViewerDeviceLog(
        keys: keys,
        fetch: (since) async {
          final got = (await backend.fetch(since))!;
          return (
            acct: got.acct,
            head: got.head,
            entries: [
              for (final e in got.entries)
                if (DevLogEntry.parse(e)!.seq != missing?.seq) e,
            ],
          );
        },
        append: backend.append,
        label: () => 'my-phone',
        now: () => 5000,
        sleep: (_) async {},
      );
      await log.register();
      await backend.add(box2, 'machine', _mid2, 'box2');
      await log.refresh();
      await backend.add(tablet, 'viewer', '', 'tablet');
      missing = backend.entries.last;
      await backend.removeBy(b64e(box3.pub), box2, at: 6000);
      await log.refresh();
      await log.refresh();
      expect((await log.list()).frozen, isNotNull);
      expect(await red(), {b64e(box3.pub): b64e(box2.pub)});
    });

    test(
      'kept in the file until seen itself, also when its signer was looked at',
      () async {
        final log = await joined();
        await backend.removeBy(b64e(box3.pub), box2);
        await log.refresh();
        await log.dismiss(pub: b64e(box2.pub));
        expect((await makeLog().history()).red, hasLength(1));
        await log.seeRemoval(b64e(box3.pub));
        expect((await makeLog().history()).red, isEmpty);
        expect(await red(), isEmpty);
      },
    );

    test('at most 32 are kept, the oldest first out', () async {
      final all = [
        for (var i = 0; i < 34; i++)
          await E2eeIdentity.fromSeed(List.filled(32, 60 + i)),
      ];
      for (final (i, id) in all.indexed) {
        await backend.add(id, 'viewer', '', 'phone $i');
      }
      final log = await joined();
      for (final id in all) {
        await backend.removeBy(b64e(id.pub), box2);
      }
      await log.refresh();
      expect((await red()).keys, [for (final id in all.skip(2)) b64e(id.pub)]);
    });

    /// The backend serves another log from here on, and this app reviews it.
    Future<void> review(ViewerDeviceLog log) async {
      await log.refresh();
      final preview = await log.rebaseline(confirm: false);
      await log.rebaseline(confirm: true, expectedHead: preview!.head);
      expect((await log.list()).frozen, isNull);
    }

    test('one first read in a review of a frozen list is red, once', () async {
      final log = await joined();
      final honest = [...backend.entries];
      backend.lie = honest.sublist(0, 2);
      await log.refresh();
      expect((await log.list()).frozen, isNotNull);
      backend.lie = null;
      await backend.add(tablet, 'viewer', '', 'tablet');
      await backend.removeBy(b64e(box3.pub), tablet);
      final preview = await log.rebaseline(confirm: false);
      await log.rebaseline(confirm: true, expectedHead: preview!.head);
      expect((await log.list()).frozen, isNull);
      expect(await red(), {b64e(box3.pub): b64e(tablet.pub)});
      await log.seeRemoval(b64e(box3.pub));
      await review(log);
      expect(await red(), isEmpty);
    });

    for (final (name, place) in [
      ('the first', (int own) => 1),
      ('its own', (int own) => own),
    ]) {
      test(
        'one read while frozen is red whatever place it gives itself: $name',
        () async {
          Object? extra;
          final log = ViewerDeviceLog(
            keys: keys,
            fetch: (since) async => extra == null
                ? backend.fetch(since)
                : (
                    acct: _acct,
                    head: const DevLogHead(1, 'x'),
                    entries: [extra],
                  ),
            append: backend.append,
            label: () => 'my-phone',
            now: () => 5000,
            sleep: (_) async {},
          );
          await log.register();
          await backend.add(box2, 'machine', _mid2, 'box2');
          await backend.add(tablet, 'viewer', '', 'tablet');
          await log.refresh();
          final target = backend.state.active[b64e(tablet.pub)]!;
          final loose = await signDevLogEntry(
            DevLogEntry(
              v: 1,
              acct: _acct,
              seq: place(backend.state.active[b64e(box2.pub)]!.seq),
              prev: devLogHash(backend.entries.first),
              op: 'remove',
              pub: target.pub,
              kind: target.kind,
              machineId: target.machineId,
              label: target.label,
              signer: b64e(box2.pub),
              at: 2000,
            ),
            box2,
          );
          extra = loose.toJson();
          await log.refresh();
          expect((await log.list()).frozen, isNotNull);
          await log.refresh();
          extra = null;
          final history = await log.history();
          expect(history.red.map((r) => (r.op, r.pub)), [
            ('removed', target.pub),
          ]);
          expect(history.rows, contains(same(history.red.single)));

          // Put back by the reviewed list, it is new. It was taken out, and did not leave.
          await log.rebaseline(confirm: true);
          expect((await log.list()).pending, contains(target.pub));
          final back = await log.history();
          expect(back.red.single.pending, isFalse);
          expect(
            back.rows
                .where((r) => r.pub == target.pub && !back.red.contains(r))
                .map((r) => r.op),
            ['added'],
          );
        },
      );
    }

    test('one closed while frozen is not told again by the review', () async {
      Object? extra;
      final log = ViewerDeviceLog(
        keys: keys,
        fetch: (since) async => extra == null
            ? backend.fetch(since)
            : (acct: _acct, head: const DevLogHead(1, 'x'), entries: [extra]),
        append: backend.append,
        label: () => 'my-phone',
        now: () => 5000,
        sleep: (_) async {},
      );
      await log.register();
      await backend.add(box2, 'machine', _mid2, 'box2');
      await log.refresh();
      await backend.removeBy(b64e(box3.pub), box2);
      extra = backend.entries.last.toJson();
      await log.refresh();
      expect((await log.list()).frozen, isNotNull);
      await log.refresh();
      expect(await red(), {b64e(box3.pub): b64e(box2.pub)});
      await log.seeRemoval(b64e(box3.pub));
      extra = null;
      await log.rebaseline(confirm: true);
      expect((await log.list()).frozen, isNull);
      expect(await red(), isEmpty);
    });

    test('a review that has the devices in another order: one looked at stays known', () async {
      final log = await joined();
      await log.dismiss(pubs: [b64e(box2.pub)], confirm: true);
      final me = await keys.identity();
      final other = _Backend();
      await other.add(box2, 'machine', _mid2, 'box2');
      await other.add(box3, 'machine', _mid3, 'box3');
      await other.add(me, 'viewer', '', 'my-phone');
      await other.removeBy(b64e(box3.pub), box2);
      await other.removeBy(b64e(box2.pub), box2);
      backend = other;
      final again = makeLog();
      await again.refresh();
      expect((await again.list()).frozen, isNotNull);
      await again.rebaseline(confirm: true);
      expect((await again.list()).frozen, isNull);
      expect(await red(), isEmpty);
      expect((await again.list()).departed, isEmpty);
    });

    test('one the history that can be read does not have is a row of its own, until it is seen', () async {
      final log = await joined();
      await backend.removeBy(b64e(box3.pub), box2, at: 6000);
      for (var i = 0; i < 70; i++) {
        await backend.add(box2, 'machine', _mid2, 'name $i');
      }
      await log.refresh();
      backend.offline = true;
      final offline = makeLog();
      var history = await offline.history();
      expect(history.complete, isFalse);
      expect(history.red.single, same(history.rows.first));
      expect(historySentence(history.rows.first), 'box3 removed by box2');
      expect(history.rows.first.at, 6000);
      await offline.seeRemoval(b64e(box3.pub));
      history = await offline.history();
      expect(history.red, isEmpty);
      expect(history.rows.where((r) => r.op == 'removed'), isEmpty);
    });

    test('of the file of a build before, those red when they were told are taken over', () async {
      final log = await joined();
      await backend.removeBy(b64e(box3.pub), box2);
      await log.refresh();
      Map<String, Object?> was(
        String pub, {
        bool isNew = true,
        bool self = false,
      }) => {
        'pub': pub,
        'label': 'x',
        'kind': 'viewer',
        'fingerprint': '',
        'signer': b64e(box2.pub),
        'signerLabel': 'box2',
        'signerFingerprint': '',
        'signerPending': isNew,
        'selfRemoved': self,
        'at': 1,
      };
      await keys.writeDeviceLog({
        ...await keys.deviceLog() as Map<String, Object?>
          ..remove('removedByNew'),
        'removed': [
          was(b64e(box3.pub)),
          was('known', isNew: false),
          was('own', self: true),
          'junk',
        ],
        'removedOver': 3,
      });
      expect((await makeLog().history()).red, hasLength(1));
      await makeLog().seeRemoval('nobody');
      expect(await red(), {b64e(box3.pub): b64e(box2.pub)});
      expect(await keys.deviceLog() as Map, isNot(contains('removed')));
    });

    test('one from before this app joined is not kept', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      await backend.removeBy(b64e(box3.pub), box2);
      final log = makeLog();
      await log.register();
      expect(await red(), isEmpty);
    });

    test('a removal applied while frozen still says so, and is kept for the history', () async {
      final log = await joined();
      backend.lie = backend.entries.sublist(0, 2);
      await log.refresh();
      backend.lie = null;
      await backend.removeBy(b64e(box3.pub), box2);
      await log.refresh();
      expect(await red(), {b64e(box3.pub): b64e(box2.pub)});
      expect(((await keys.deviceLog())! as Map)['looseRemoved'], hasLength(1));
      expect(
        (await log.history()).rows
            .firstWhere((r) => r.op == 'removed')
            .whileFrozen,
        isTrue,
      );
    });
  });

  group('a fork', () {
    test('suspends the new keys at or after the split, unpins them and keeps the rest', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final log = makeLog();
      await log.register();
      await backend.add(box3, 'machine', _mid3, 'box3');
      await log.refresh();
      final other = _Backend();
      await other.add(box2, 'machine', _mid2, 'box2');
      await other.add(
        await E2eeIdentity.fromSeed(List.filled(32, 9)),
        'viewer',
        '',
        'evil',
      );
      await other.add(box3, 'machine', _mid3, 'box3');
      Map<String, Object?> hashes(DevLogState s) => {
        'head': s.head.toJson(),
        'hashes': [
          for (var i = 0; i < s.hashes.length; i++)
            {'seq': i + 1, 'hash': s.hashes[i]},
        ],
      };
      await log.heard(b64e(box2.pub), hashes(other.state));
      expect((await log.list()).frozen?.reason, 'fork');
      expect(await log.suspendedPubs(), {b64e(box3.pub)});
      expect(await keys.peer(_mid3), isNull);
      expect(await keys.peer(_mid2), isNotNull);
      expect(
        (await log.list()).members
            .firstWhere((r) => r.member.pub == b64e(box3.pub))
            .suspended,
        isTrue,
      );
      await log.rebaseline(confirm: true);
      expect(await log.suspendedPubs(), isEmpty);
      expect(await keys.peer(_mid3), isNotNull);
    });

    Map<String, Object?> gossipOf(DevLogState s) => {
      'head': s.head.toJson(),
      'hashes': [
        for (var i = 0; i < s.hashes.length; i++)
          {'seq': i + 1, 'hash': s.hashes[i]},
      ],
    };

    Future<(ViewerDeviceLog, _Backend)> forkedSetup() async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final log = makeLog();
      await log.register(); // box2 (1), this app (2)
      await backend.add(box3, 'machine', _mid3, 'box3'); // 3: new since joining
      await log.refresh();
      final other = _Backend();
      await other.add(box2, 'machine', _mid2, 'box2');
      await other.add(
        await E2eeIdentity.fromSeed(List.filled(32, 9)),
        'viewer',
        '',
        'evil',
      );
      await other.add(box3, 'machine', _mid3, 'box3');
      return (log, other);
    }

    test(
      'a suspended key is unpinned under every computer it is linked as',
      () async {
        final (log, other) = await forkedSetup();
        await keys.pin('other-id', box3.pub);
        await log.heard(b64e(box2.pub), gossipOf(other.state));
        expect(await log.suspendedPubs(), {b64e(box3.pub)});
        expect([for (final p in await keys.peers()) p.machineId], [_mid2]);
        await log.rebaseline(confirm: true);
        expect(await keys.peer(_mid3), isNotNull);
      },
    );

    test('a log already frozen on a fork still learns the split from a machine that is ahead', () async {
      final (log, other) = await forkedSetup();
      backend.lie = other.entries; // same length, a different entry at 2
      await log.refresh();
      expect((await log.list()).frozen?.reason, 'fork');
      expect(await log.suspendedPubs(), isEmpty);
      await other.add(
        await E2eeIdentity.fromSeed(List.filled(32, 7)),
        'viewer',
        '',
        'later',
      );
      await log.heard(b64e(box2.pub), gossipOf(other.state));
      expect(await log.suspendedPubs(), {b64e(box3.pub)});
      expect(await keys.peer(_mid3), isNull);
    });

    test(
      'a removal signed by a suspended key does not count while frozen',
      () async {
        final (log, other) = await forkedSetup();
        await log.heard(b64e(box2.pub), gossipOf(other.state));
        expect(await log.suspendedPubs(), {b64e(box3.pub)});
        await backend.removeBy(
          b64e(box2.pub),
          box3,
        ); // the suspended key tries to take out a trusted machine
        await log.refresh();
        expect(await red(), isEmpty);
        expect(
          (await log.list()).members.map((r) => r.member.pub),
          contains(b64e(box2.pub)),
        );
        expect(await keys.peer(_mid2), isNotNull);
        expect(((await keys.deviceLog())! as Map)['looseRemoved'], isNull);
      },
    );

    test('without hashes nothing is suspended', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final log = makeLog();
      await log.register();
      await backend.add(box3, 'machine', _mid3, 'box3');
      await log.refresh();
      final other = _Backend();
      await other.add(box3, 'machine', _mid3, 'box3');
      await other.add(box2, 'machine', _mid2, 'box2');
      await other.add(
        await E2eeIdentity.fromSeed(List.filled(32, 9)),
        'viewer',
        '',
        'x',
      );
      await log.heard(b64e(box2.pub), {'head': other.state.head.toJson()});
      expect(await log.suspendedPubs(), isEmpty);
    });

    test('devLogDivergence finds the first differing position the one before confirms', () async {
      final log = _Backend();
      await log.add(box2, 'machine', _mid2, 'box2');
      await log.add(box3, 'machine', _mid3, 'box3');
      final mine = log.state;
      Map<String, Object?> theirs(List<String> h) => {
        'head': {'seq': h.length, 'hash': h.last},
        'hashes': [
          for (var i = 0; i < h.length; i++) {'seq': i + 1, 'hash': h[i]},
        ],
      };
      expect(devLogDivergence(mine, theirs([mine.hashes[0], 'x'])), 2);
      expect(devLogDivergence(mine, theirs(['x', 'y'])), 1);
      expect(devLogDivergence(mine, theirs(mine.hashes)), isNull);
      expect(devLogDivergence(mine, null), isNull);
      expect(devLogDivergence(mine, {'head': mine.head.toJson()}), isNull);
    });

    test('gossip carries the newest hashes', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final log = makeLog();
      await log.register();
      final g = (await log.gossip())!;
      expect((g['hashes']! as List).length, 2);
      expect((g['hashes']! as List).last, {
        'seq': 2,
        'hash': backend.state.head.hash,
      });
      expect(g['acct'], _acct);
    });

    test('a machine gossiping another account\'s log is not heard: no freeze, no tail', () async {
      final (log, other) = await forkedSetup();
      await log.heard(b64e(box2.pub), {
        ...gossipOf(other.state),
        'acct': 'acct-2',
        'frozen': true,
      });
      expect((await log.list()).frozen, isNull);
      expect((await log.list()).frozenPeers, isEmpty);
      // The same gossip saying no account is judged as before.
      await log.heard(b64e(box2.pub), gossipOf(other.state));
      expect((await log.list()).frozen?.reason, 'fork');
    });
  });

  group('history', () {
    test('lists every entry newest first, caches, fetches only what is missing, and falls back offline', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final log = makeLog();
      await log.register();
      await backend.add(box3, 'machine', _mid3, 'box3');
      await backend.removeBy(b64e(box3.pub), box2);
      final h = await log.history();
      expect(h.complete, isTrue);
      expect(
        [for (final r in h.rows) '${r.seq}:${r.op}'],
        ['4:removed', '3:added', '2:added', '1:added'],
      );
      expect(h.rows.first.by?.label, 'box2');
      expect(h.rows.first.active, isFalse);
      expect(h.rows[2].thisDevice, isTrue);
      backend.fetched.clear();
      await backend.add(
        await E2eeIdentity.fromSeed(List.filled(32, 9)),
        'viewer',
        '',
        'late',
      );
      await log.history();
      expect(backend.fetched, [4, 4]);
      backend.offline = true;
      final fresh = makeLog();
      final off = await fresh.history();
      expect(off.complete, isFalse);
      expect([for (final r in off.rows) r.seq], [5, 4, 3, 2, 1]);
    });

    test('freezes when the backend serves a different entry at a verified position', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final log = makeLog();
      await log.register();
      final forged = _Backend();
      await forged.add(box2, 'machine', _mid2, 'box2');
      await forged.add(box3, 'machine', _mid3, 'not-me');
      final fresh = ViewerDeviceLog(
        keys: keys,
        fetch: (since) async {
          // The head is the real one; the entry served at position 2 is not what this app verified.
          final real = (await backend.fetch(since))!;
          return (
            acct: real.acct,
            head: real.head,
            entries: since < 2
                ? [backend.entries[0].toJson(), forged.entries[1].toJson()]
                : real.entries,
          );
        },
        append: backend.append,
        label: () => 'my-phone',
        now: () => 5000,
        sleep: (_) async {},
      );
      final h = await fresh.history();
      expect(h.complete, isFalse);
      expect((await fresh.list()).frozen?.reason, 'fork');
    });
  });

  group('changes to the file never cross', () {
    late _GatedMemory store;
    late E2eeIdentity tablet;
    setUp(() async {
      store = _GatedMemory();
      keys = ViewerKeyStore(storage: store);
      tablet = await E2eeIdentity.fromSeed(List.filled(32, 9));
      await backend.add(box2, 'machine', _mid2, 'box2');
      final log = makeLog();
      await log.register();
      await backend.add(box3, 'machine', _mid3, 'box3');
      await log.refresh();
      expect(announced.map((m) => m.label), ['box3']);
    });

    Future<void> expectSettled(ViewerDeviceLog log) async {
      final listing = await log.list();
      expect(listing.pending, [
        b64e(tablet.pub),
      ], reason: 'box3 dismissed, tablet still new');
      expect(((await keys.deviceLog())! as Map)['state']['head']['seq'], 4);
      // Nothing was rolled back, so nothing is read — or announced — a second time.
      await log.refresh();
      expect(announced.map((m) => m.label), ['box3', 'tablet']);
      expect((await log.list()).frozen, isNull);
    }

    test('a dismissal that read the file before an accept wrote it does not roll the head back', () async {
      final log = makeLog();
      await backend.add(tablet, 'viewer', '', 'tablet');
      final release = Completer<void>();
      final held = store.holdNextLogWrite(release);
      final dismissed = log.dismiss(pub: b64e(box3.pub));
      await held; // the dismissal has read the file and is writing it
      final refreshed = log.refresh();
      await _settle(refreshed);
      release.complete();
      await Future.wait([dismissed, refreshed]);
      await expectSettled(log);
    });

    test('an accept that read the file before a dismissal wrote it does not undo the dismissal', () async {
      final log = makeLog();
      await backend.add(tablet, 'viewer', '', 'tablet');
      final release = Completer<void>();
      final held = store.holdNextLogWrite(release);
      final refreshed = log.refresh();
      await held; // the accept of tablet is writing the file
      final dismissed = log.dismiss(pub: b64e(box3.pub));
      await _settle(dismissed);
      release.complete();
      await Future.wait([dismissed, refreshed]);
      await expectSettled(log);
    });

    test(
      'seeing the baseline while a peer hands over its tail keeps both',
      () async {
        final log = makeLog();
        final before = backend.state.head;
        await backend.add(tablet, 'viewer', '', 'tablet');
        final release = Completer<void>();
        final held = store.holdNextLogWrite(release);
        final seen = log.seeBaseline();
        await held;
        final heard = log.heard(b64e(box2.pub), {
          'head': backend.state.head.toJson(),
          'frozen': false,
          'tail': [
            for (final e in backend.entries)
              if (e.seq > before.seq) e.toJson(),
          ],
        });
        await _settle(heard);
        release.complete();
        await Future.wait([seen, heard]);
        final file = (await keys.deviceLog())! as Map;
        expect(file['baselineSeen'], isTrue);
        expect(file['state']['head']['seq'], 4);
        expect(announced.map((m) => m.label), ['box3', 'tablet']);
      },
    );

    test('a page that arrives after a peer moved the log is read again, not taken for a fork', () async {
      final log = makeLog();
      await backend.add(tablet, 'viewer', '', 'tablet');
      final viaPeer = backend.entries[3]; // tablet, seq 4
      final other = await E2eeIdentity.fromSeed(List.filled(32, 7));
      await backend.add(other, 'viewer', '', 'laptop'); // seq 5
      backend
        ..holdFetch = Completer<void>()
        ..fetchHeld = Completer<void>();
      final release = backend.holdFetch!;
      final refreshed = log.refresh(); // asks for everything after seq 3
      await backend.fetchHeld!.future;
      final head4 = (await applyDevLogEntries(DevLogState.empty(_acct), [
        for (final e in backend.entries.take(4)) e.toJson(),
      ])).state.head;
      await log.heard(b64e(box2.pub), {
        'head': head4.toJson(),
        'frozen': false,
        'tail': [viaPeer.toJson()],
      });
      release.complete();
      await refreshed;
      final listing = await log.list();
      expect(listing.frozen, isNull);
      expect(((await keys.deviceLog())! as Map)['state']['head']['seq'], 5);
      expect(announced.map((m) => m.label), ['box3', 'tablet', 'laptop']);
    });
  });

  group('the joined point, reviews, history and dismissals', () {
    late E2eeIdentity evil;
    setUp(() async => evil = await E2eeIdentity.fromSeed(List.filled(32, 9)));

    ViewerDeviceLog logWith(DeviceLogFetch f) => ViewerDeviceLog(
      keys: keys,
      fetch: f,
      append: backend.append,
      label: () => 'my-phone',
      onAnnounce: (m, {required back}) => announced.add(m),
      onSignedOut: () async => signedOut++,
      now: () => 5000,
      sleep: (_) async {},
    );

    Map<String, Object?> gossipOf(DevLogState s) => {
      'head': s.head.toJson(),
      'hashes': [
        for (var i = 0; i < s.hashes.length; i++)
          {'seq': i + 1, 'hash': s.hashes[i]},
      ],
    };

    test(
      'the joined point is the VERIFIED head, never the one the backend claims',
      () async {
        await backend.add(box2, 'machine', _mid2, 'box2');
        await backend.add(box3, 'machine', _mid3, 'box3');
        var first = true;
        final log = logWith((since) async {
          final got = await backend.fetch(since);
          if (got == null || !first) return got;
          first = false;
          return (
            acct: got.acct,
            head: DevLogHead(1000, 'x' * 64),
            entries: got.entries,
          );
        });
        await log.refresh();
        final listing = await log.list();
        expect(listing.frozen, isNull);
        expect(listing.joinedSeq, 2);
        // A key forged below the claimed 1000 is still new.
        await backend.add(evil, 'viewer', '', 'evil');
        await log.refresh();
        expect(announced.map((m) => m.label), ['evil']);
        expect((await log.list()).pending, [b64e(evil.pub)]);
      },
    );

    /// The backend's answers one entry at a time: a log of n entries is n pages.
    Future<DeviceLogFetched?> onePerPage(int since) async {
      final got = await backend.fetch(since);
      return got == null
          ? null
          : (
              acct: got.acct,
              head: got.head,
              entries: got.entries.take(1).toList(),
            );
    }

    Future<void> addViewers(int n) async {
      for (var i = 0; i < n; i++) {
        await backend.add(
          await E2eeIdentity.fromSeed(List.filled(32, 100 + i)),
          'viewer',
          '',
          'app $i',
        );
      }
    }

    test('a first read longer than the usual page cap is all joined: none of it is news', () async {
      await addViewers(25);
      final log = logWith(onePerPage);
      await log.refresh();
      await log.refresh();
      expect(announced, isEmpty);
      expect((await log.list()).joinedSeq, 25);
      // Past the join, the usual cap (and news) again.
      await backend.add(evil, 'viewer', '', 'evil');
      await log.refresh();
      expect(announced.map((m) => m.label), ['evil']);
    });

    test('a review reads a list longer than the usual page cap', () async {
      await addViewers(25);
      final preview = await logWith(onePerPage).rebaseline(confirm: false);
      expect(preview, isNotNull);
      expect(preview!.head, backend.state.head);
      expect(preview.added, hasLength(25));
    });

    test('a head that is not a position is not read at all', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final log = logWith((since) async {
        final got = await backend.fetch(since);
        return got == null
            ? null
            : (acct: got.acct, head: DevLogHead(-1, 'h'), entries: got.entries);
      });
      await log.refresh();
      final listing = await log.list();
      expect(listing.members, isEmpty);
      // Not read at all — judged against it, a fresh file would read as rolled back and freeze.
      expect(listing.frozen, isNull);
    });

    group('rebaseline(confirm)', () {
      late ViewerDeviceLog log;
      setUp(() async {
        await backend.add(box2, 'machine', _mid2, 'box2');
        log = makeLog();
        await log.register();
        backend.lie = backend.entries.sublist(0, 1);
        await log.refresh(); // frozen (rolled back)
        backend.lie = null;
      });

      test('a key the preview did not show is pending and announced', () async {
        final preview = await log.rebaseline(confirm: false);
        expect(preview, isNotNull);
        await backend.add(
          evil,
          'viewer',
          '',
          'evil',
        ); // between preview and confirm
        expect(await log.rebaseline(confirm: true), isNotNull);
        expect((await log.list()).pending, [b64e(evil.pub)]);
        expect(announced.map((m) => m.label), ['evil']);
      });

      test(
        'refuses when the backend head is no longer the one previewed',
        () async {
          final preview = (await log.rebaseline(confirm: false))!;
          await backend.add(evil, 'viewer', '', 'evil');
          expect(
            (await log.rebaseline(
              confirm: true,
              expectedHead: preview.head,
            ))!.logChanged,
            isTrue,
          );
          expect((await log.list()).frozen, isNotNull);
          expect(announced, isEmpty);
          final again = (await log.rebaseline(confirm: false))!;
          expect(
            (await log.rebaseline(
              confirm: true,
              expectedHead: again.head,
            ))!.logChanged,
            isFalse,
          );
          expect((await log.list()).frozen, isNull);
        },
      );
    });

    group('a fork does not cost the user the devices they reviewed', () {
      late ViewerDeviceLog log;
      late _Backend other;
      setUp(() async {
        await backend.add(box2, 'machine', _mid2, 'box2');
        log = makeLog();
        await log.register(); // box2 (1), this app (2)
        await backend.add(
          box3,
          'machine',
          _mid3,
          'box3',
        ); // 3: new since joining
        await log.refresh();
        other = _Backend();
        await other.add(box2, 'machine', _mid2, 'box2');
        await other.add(evil, 'viewer', '', 'evil');
        await other.add(box3, 'machine', _mid3, 'box3');
      });

      test('O2: a key already marked as seen is not suspended', () async {
        await log.dismiss(pubs: [b64e(box3.pub)]);
        await log.heard(b64e(box2.pub), gossipOf(other.state));
        expect((await log.list()).frozen?.reason, 'fork');
        expect(await log.suspendedPubs(), isEmpty);
      });

      test('O2: a key let in by a review is not suspended', () async {
        backend.lie = backend.entries.sublist(0, 1);
        await log.refresh();
        backend.lie = null;
        await log.rebaseline(confirm: true);
        expect((await log.list()).pending, contains(b64e(box3.pub)));
        await log.heard(b64e(box2.pub), gossipOf(other.state));
        expect(await log.suspendedPubs(), isEmpty);
      });

      test('O2: a key that is new here is still suspended', () async {
        await log.heard(b64e(box2.pub), gossipOf(other.state));
        expect(await log.suspendedPubs(), {b64e(box3.pub)});
      });

      test('"It\'s mine" on a suspended key lifts its suspension; a list that was merely viewed does not', () async {
        await log.heard(b64e(box2.pub), gossipOf(other.state));
        await log.dismiss(pubs: [b64e(box3.pub)]);
        expect(await log.suspendedPubs(), {b64e(box3.pub)});
        expect((await log.list()).pending, [b64e(box3.pub)]); // still flagged
        expect(await keys.peer(_mid3), isNull);
        await log.dismiss(pub: b64e(box3.pub));
        expect(await log.suspendedPubs(), isEmpty);
        expect((await log.list()).pending, isEmpty);
        expect(await keys.peer(_mid3), isNotNull);
      });
    });

    test(
      'two history() calls at once share one walk and freeze nothing',
      () async {
        await backend.add(box2, 'machine', _mid2, 'box2');
        final log = makeLog();
        await log.register();
        await backend.add(box3, 'machine', _mid3, 'box3');
        await backend.add(evil, 'viewer', '', 'evil');
        await log.refresh();
        // Each page takes a moment, so the two walks really are in flight together.
        final fresh = logWith((since) async {
          await Future<void>.delayed(const Duration(milliseconds: 5));
          return backend.fetch(since);
        });
        final both = await Future.wait([fresh.history(), fresh.history()]);
        expect((await fresh.list()).frozen, isNull);
        expect(both[0].complete, isTrue);
        expect([for (final r in both[1].rows) r.seq], [4, 3, 2, 1]);
      },
    );

    test('dismiss with a list clears only what it names', () async {
      final log = makeLog();
      await log.register();
      await backend.add(box2, 'machine', _mid2, 'box2');
      await log.refresh();
      await backend.add(box3, 'machine', _mid3, 'box3');
      await log.refresh();
      await log.dismiss(pubs: [b64e(box2.pub)]);
      expect((await log.list()).pending, [b64e(box3.pub)]);
    });

    test('keys trusted at joining whose entry came after the joined point are in the baseline', () async {
      await keys.pin(_mid2, box2.pub, label: 'box2'); // trusted before the log
      await backend.add(box3, 'machine', _mid3, 'box3');
      final log = makeLog();
      await log.refresh();
      await backend.add(box2, 'machine', _mid2, 'box2'); // seq 2 > joinedSeq 1
      await log.refresh();
      final listing = await log.list();
      expect(listing.baseline.toSet(), {b64e(box2.pub), b64e(box3.pub)});
      expect(listing.pending, isEmpty);
    });

    test('a removal is described by the label and kind the key had, not the remove entry\'s own', () async {
      await backend.add(box3, 'machine', _mid3, 'box3');
      final log = makeLog();
      await log.register();
      await backend.add(box2, 'machine', _mid2, 'box2');
      await log.refresh();
      await log.dismiss();
      final lie = await signDevLogEntry(
        nextDevLogEntry(
          backend.state,
          op: 'remove',
          pub: b64e(box2.pub),
          kind: 'viewer',
          machineId: '',
          label: 'Totally Fine',
          signer: b64e(box3.pub),
          at: 2000,
        ),
        box3,
      );
      await backend._push(lie);
      await log.refresh();
      final h = await log.history();
      expect(h.rows.first.label, 'box2');
      expect(h.rows.first.kind, 'machine');
    });
  });

  group('a backend that moves the list under a running read', () {
    late E2eeIdentity evil;
    setUp(() async => evil = await E2eeIdentity.fromSeed(List.filled(32, 9)));

    ViewerDeviceLog logWith(DeviceLogFetch f) => ViewerDeviceLog(
      keys: keys,
      fetch: f,
      append: backend.append,
      label: () => 'my-phone',
      onAnnounce: (m, {required back}) => announced.add(m),
      onSignedOut: () async => signedOut++,
      now: () => 5000,
      sleep: (_) async {},
    );

    Future<void> editFile(void Function(Map<String, Object?> file) edit) async {
      final file = Map<String, Object?>.from(await keys.deviceLog() as Map);
      edit(file);
      await keys.writeDeviceLog(file);
    }

    test(
      'a backend that flips the account id and back keeps a fork\'s marks',
      () async {
        await backend.add(box2, 'machine', _mid2, 'box2');
        var wrong = false;
        final log = logWith((since) async {
          if (wrong)
            return (
              acct: 'x',
              head: DevLogState.empty('x').head,
              entries: <Object?>[],
            );
          return backend.fetch(since);
        });
        await log.register();
        await backend.add(box3, 'machine', _mid3, 'box3');
        await log.refresh();
        await editFile((f) => f['suspended'] = [b64e(box3.pub)]);
        expect((await log.list()).pending, [b64e(box3.pub)]);
        wrong = true;
        await log.refresh();
        expect((await log.list()).frozen?.reason, 'invalid');
        wrong = false;
        await log.refresh(); // the real log again
        final listing = await log.list();
        expect(listing.frozen?.reason, 'invalid');
        expect(listing.suspended, [b64e(box3.pub)]);
        expect(listing.pending, [b64e(box3.pub)]);
        expect(
          listing.members
              .firstWhere((r) => r.member.pub == b64e(box3.pub))
              .suspended,
          isTrue,
        );
      },
    );

    test(
      'rebaseline: unreadable is null, a moved list is logChanged',
      () async {
        await backend.add(box2, 'machine', _mid2, 'box2');
        final log = makeLog();
        await log.register();
        backend.offline = true;
        expect(await log.rebaseline(confirm: false), isNull);
        backend.offline = false;
        final preview = (await log.rebaseline(confirm: false))!;
        expect(preview.logChanged, isFalse);
        await backend.add(evil, 'viewer', '', 'evil');
        final moved = await log.rebaseline(
          confirm: true,
          expectedHead: preview.head,
        );
        expect(moved!.logChanged, isTrue);
        expect(moved.added, isEmpty);
      },
    );

    test(
      'a rebaseline during the history walk does not freeze the fresh log',
      () async {
        await backend.add(box2, 'machine', _mid2, 'box2');
        await backend.add(box3, 'machine', _mid3, 'box3');
        var armed = false;
        final alt = _Backend();
        await alt.add(evil, 'viewer', '', 'evil');
        await alt.add(box2, 'machine', _mid2, 'box2');
        final log = logWith((since) async {
          if (armed && since == 0) {
            // The person confirms a review while this page is on its way: the file, and what the backend
            // serves, are another list now.
            armed = false;
            await editFile((f) => f['state'] = alt.state.toJson());
            backend.lie = alt.entries;
          }
          return backend.fetch(since);
        });
        await log.register();
        armed = true;
        final h = await log.history();
        expect((await log.list()).frozen, isNull);
        expect(h.complete, isFalse);
      },
    );

    test('a peer tail that arrives while the first read is still open announces nothing', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      await backend.add(box3, 'machine', _mid3, 'box3');
      await backend.add(evil, 'viewer', '', 'evil');
      late ViewerDeviceLog log;
      var calls = 0;
      log = logWith((since) async {
        calls++;
        final got = await backend.fetch(since);
        // The first read comes in one entry at a time; between its pages a peer hands over the rest.
        if (calls == 1)
          return (
            acct: got!.acct,
            head: got.head,
            entries: got.entries.sublist(0, 1),
          );
        if (calls == 2) {
          await log.heard(b64e(box2.pub), {
            'head': backend.state.head.toJson(),
            'frozen': false,
            'tail': [for (final e in backend.entries.skip(1)) e.toJson()],
          });
        }
        return got;
      });
      await log.refresh();
      expect(announced, isEmpty);
      expect((await log.list()).joinedSeq, 3);
      expect((await keys.deviceLog() as Map).containsKey('joining'), isFalse);
      await backend.add(
        await E2eeIdentity.fromSeed(List.filled(32, 7)),
        'viewer',
        '',
        'later',
      );
      await log.refresh();
      expect(announced.map((m) => m.label), ['later']);
    });
  });

  group('signing in again, and to other accounts', () {
    late E2eeIdentity evil, phone;
    setUp(() async {
      evil = await E2eeIdentity.fromSeed(List.filled(32, 9));
      phone = await E2eeIdentity.fromSeed(List.filled(32, 7));
    });

    /// A log whose backend is whichever [at] says now — another account's, after a sign-in.
    ViewerDeviceLog at(_Backend Function() at, {DeviceLogFetch? fetch}) =>
        ViewerDeviceLog(
          keys: keys,
          fetch: fetch ?? (since) => at().fetch(since),
          append: (e) => at().append(e),
          label: () => 'my-phone',
          onAnnounce: (m, {required back}) => announced.add(m),
          onSignedOut: () async => signedOut++,
          now: () => 5000,
          sleep: (_) async {},
        );

    Future<Map<Object?, Object?>> file() async => await keys.deviceLog() as Map;

    /// A fork suspended box3, still pending, and the list is frozen on it.
    Future<void> forked(ViewerDeviceLog log) async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      await log.register(freshSignIn: true);
      await backend.add(box3, 'machine', _mid3, 'box3');
      await log.refresh();
      final f = Map<String, Object?>.from(await file());
      f['suspended'] = [b64e(box3.pub)];
      f['frozen'] = {
        'reason': 'fork',
        'at': 1,
        'lastGoodHead': backend.state.head.toJson(),
      };
      await keys.writeDeviceLog(f);
      await keys.unlink(_mid3); // as the suspension does
    }

    Future<Set<String>> rosterPubs() async => {
      for (final m in GroupRoster.parse(await keys.groupRoster()).members)
        m.pub,
    };

    test('signing in again by hand to the same account keeps the list and every mark on it', () async {
      var current = backend;
      final log = at(() => current);
      await forked(log);
      final owner = (await file())['owner'];
      await log.register(freshSignIn: true);
      final listing = await log.list();
      expect((await file())['owner'], isNot(owner));
      expect(listing.frozen?.reason, 'fork');
      expect(listing.suspended, [b64e(box3.pub)]);
      expect(listing.pending, [b64e(box3.pub)]);
      expect(listing.joinedSeq, 1);
      // That sign-in is the file's now: the backend saying another account freezes, never starts over.
      final f = Map<String, Object?>.from(await file())..['frozen'] = null;
      await keys.writeDeviceLog(f);
      current = _Backend('x');
      await log.refresh();
      expect((await log.list()).frozen?.reason, 'invalid');
      expect((await log.list()).suspended, [b64e(box3.pub)]);
    });

    test('a sign-in the backend forced, onto a made-up account and back, gives the first account its marks back', () async {
      var current = backend;
      final log = at(() => current);
      await forked(log);
      final fake = _Backend('x');
      await fake.add(box3, 'machine', _mid3, 'box3');
      await fake.add(evil, 'viewer', '', 'evil');
      current = fake;
      await log.register(freshSignIn: true);
      expect(((await file())['state'] as Map)['acct'], 'x');
      expect(await rosterPubs(), contains(b64e(evil.pub)));
      expect(await keys.peer(_mid3), isNull);
      expect(await log.suspendedPubs(), contains(b64e(box3.pub)));
      current = backend;
      await log.register(freshSignIn: true);
      final listing = await log.list();
      expect(((await file())['state'] as Map)['acct'], _acct);
      expect(listing.frozen?.reason, 'fork');
      expect(listing.suspended, [b64e(box3.pub)]);
      expect(listing.pending, [b64e(box3.pub)]);
      expect(listing.joinedSeq, 1);
    });

    test('a sign-in by hand to another account starts it fresh, and switching back restores the first', () async {
      var current = backend;
      final log = at(() => current);
      await backend.add(box2, 'machine', _mid2, 'box2');
      await log.register(freshSignIn: true);
      await backend.add(box3, 'machine', _mid3, 'box3');
      await log.refresh();
      expect((await log.list()).pending, [b64e(box3.pub)]);
      final other = _Backend('acct-2');
      await other.add(phone, 'viewer', '', 'theirs');
      current = other;
      await log.register(freshSignIn: true);
      var listing = await log.list();
      expect(((await file())['state'] as Map)['acct'], 'acct-2');
      expect(listing.pending, isEmpty);
      expect(listing.baselineSeen, isFalse);
      current = backend;
      await log.register(freshSignIn: true);
      listing = await log.list();
      expect(((await file())['state'] as Map)['acct'], _acct);
      expect(listing.pending, [b64e(box3.pub)]);
      expect(announced.map((m) => m.label), ['box3']);
    });

    test('only the newest few other accounts are kept', () async {
      var current = backend;
      final log = at(() => current);
      await backend.add(box2, 'machine', _mid2, 'box2');
      await log.register(freshSignIn: true);
      for (var i = 0; i < 5; i++) {
        current = _Backend('acct-b$i');
        await log.register(freshSignIn: true);
      }
      expect((await keys.deviceLogArchive()).keys, [
        'acct-b0',
        'acct-b1',
        'acct-b2',
        'acct-b3',
      ]);
    });

    test('the oldest kept account is not the one dropped when it is the one being come back to', () async {
      var current = backend;
      final log = at(() => current);
      await backend.add(box2, 'machine', _mid2, 'box2');
      await log.register(freshSignIn: true);
      for (var i = 0; i < 4; i++) {
        current = _Backend('acct-b$i');
        await log.register(freshSignIn: true);
      }
      // Four kept, the first account the oldest of them: back to it, it is restored, not started over.
      expect((await keys.deviceLogArchive()).keys.first, _acct);
      current = backend;
      await log.register(freshSignIn: true);
      expect(((await file())['state'] as Map)['acct'], _acct);
      expect(
        await keys.peer(_mid2),
        isNotNull,
        reason: 'what it trusted comes back with it',
      );
      expect((await keys.deviceLogArchive()).keys, [
        'acct-b0',
        'acct-b1',
        'acct-b2',
        'acct-b3',
      ]);
    });

    group('what this app trusts is the account\'s', () {
      final linked = 'p' * 32;

      /// Signed in by hand to the first account (box2 on its log, and a machine linked by password),
      /// then to acct-2 (evil's machine on its log).
      Future<ViewerDeviceLog> switched() async {
        var current = backend;
        final log = at(() => current);
        await keys.pin(linked, box3.pub, label: 'linked');
        await backend.add(box2, 'machine', _mid2, 'box2');
        await log.register(freshSignIn: true);
        expect(
          await keys.peer(linked),
          isNotNull,
          reason: 'the first read keeps what was pinned before',
        );
        expect((await file())['preLog'], contains(b64e(box3.pub)));
        final other = _Backend('acct-2');
        await other.add(evil, 'machine', _mid3, 'evil');
        current = other;
        await log.register(freshSignIn: true);
        expect(((await file())['state'] as Map)['acct'], 'acct-2');
        current = backend;
        return log;
      }

      test(
        'the account left is not trusted under another, nor known to it',
        () async {
          await switched();
          expect(await keys.peer(_mid2), isNull);
          expect(await keys.peer(linked), isNull);
          expect(b64e((await keys.peer(_mid3))!.pub), b64e(evil.pub));
          expect(await rosterPubs(), isNot(contains(b64e(box2.pub))));
          expect((await file())['preLog'], isEmpty);
        },
      );

      test(
        'and comes back with it, without what the other account trusted',
        () async {
          final log = await switched();
          await log.register(freshSignIn: true);
          expect(((await file())['state'] as Map)['acct'], _acct);
          expect(await keys.peer(_mid2), isNotNull);
          expect(await keys.peer(linked), isNotNull);
          expect(await keys.peer(_mid3), isNull);
          expect(await rosterPubs(), isNot(contains(b64e(evil.pub))));
          expect(
            (await keys.deviceLogArchive())['acct-2'],
            containsPair('trust', isNotNull),
          );
        },
      );

      test(
        'a list kept before trust was: what its log names comes back',
        () async {
          final log = await switched();
          final all = await keys.deviceLogArchive();
          all[_acct] = {...(all[_acct] as Map).cast<String, Object?>()}
            ..remove('trust');
          await keys.writeDeviceLogArchive(all);
          await log.register(freshSignIn: true);
          expect(await keys.peer(_mid2), isNotNull);
          expect(await keys.peer(linked), isNull);
          expect(await keys.peer(_mid3), isNull);
        },
      );
    });

    test('a session from before sign-in ids takes the list over but never starts it over', () async {
      var current = backend;
      final log = at(() => current);
      await forked(log);
      await keys.writeSignInEpoch('');
      final restarted = at(() => current);
      current = _Backend('x');
      await restarted.refresh();
      final listing = await restarted.list();
      expect(listing.frozen?.reason, 'fork');
      expect(listing.suspended, [b64e(box3.pub)]);
      expect(((await file())['state'] as Map)['acct'], _acct);
      expect(await keys.signInEpoch(), startsWith('adopted:'));
      current = backend;
      await restarted.refresh();
      expect((await file())['owner'], await keys.signInEpoch());
    });

    // #6200: an unseen removal is the account's: none under another, and back with it.
    test('a removal not yet seen stays with its account', () async {
      var current = backend;
      final log = at(() => current);
      await backend.add(box2, 'machine', _mid2, 'box2');
      await backend.add(box3, 'machine', _mid3, 'box3');
      await log.register(freshSignIn: true);
      final added = await E2eeIdentity.fromSeed(List.filled(32, 9));
      await backend.add(added, 'viewer', '', 'tablet');
      await backend.removeBy(b64e(box2.pub), added);
      await log.refresh();
      expect((await red()).keys, [b64e(box2.pub)]);
      final other = _Backend('acct-2');
      await other.add(phone, 'viewer', '', 'theirs');
      current = other;
      await log.register(freshSignIn: true);
      expect(((await file())['state'] as Map)['acct'], 'acct-2');
      expect(await red(), isEmpty);
      current = backend;
      await log.register(freshSignIn: true);
      expect((await red()).keys, [b64e(box2.pub)]);
    });

    test('a file from before it recorded its sign-in starts over for a sign-in by hand to another account', () async {
      var current = backend;
      final log = at(() => current);
      await backend.add(box2, 'machine', _mid2, 'box2');
      await log.register();
      final f = Map<String, Object?>.from(await file())
        ..remove('owner')
        ..['pending'] = ['x'];
      await keys.writeDeviceLog(f);
      current = _Backend('acct-2');
      await log.register(freshSignIn: true);
      expect(((await file())['state'] as Map)['acct'], 'acct-2');
      expect((await log.list()).pending, isEmpty);
      expect((await keys.deviceLogArchive()).keys, [_acct]);
    });

    test('no sign-in id at hand (the store cannot be read) never starts the list over', () async {
      final store = _NoSignIn();
      keys = ViewerKeyStore(storage: store);
      var current = backend;
      final log = at(() => current);
      await forked(log);
      store.broken = true;
      final restarted = at(() => current);
      current = _Backend('x');
      await restarted.refresh();
      final listing = await restarted.list();
      expect(((await file())['state'] as Map)['acct'], _acct);
      expect(listing.suspended, [b64e(box3.pub)]);
      expect(listing.pending, [b64e(box3.pub)]);
      expect(listing.joinedSeq, 1);
      expect(await keys.deviceLogArchive(), isEmpty);
    });

    test(
      'a kept list is restored only for the account it is the list of',
      () async {
        var current = backend;
        final log = at(() => current);
        await backend.add(box2, 'machine', _mid2, 'box2');
        await log.register(freshSignIn: true);
        // A kept file filed under another account's id (a damaged archive) whose fork suspended evil.
        final kept = Map<String, Object?>.from(await file())
          ..['suspended'] = [b64e(evil.pub)]
          ..['pending'] = <String>[];
        await keys.writeDeviceLogArchive({'acct-2': kept});
        expect(await log.suspendedPubs(), contains(b64e(evil.pub)));
        current = _Backend('acct-2');
        await log.register(freshSignIn: true);
        expect(((await file())['state'] as Map)['acct'], 'acct-2');
        expect((await log.list()).frozen, isNull);
      },
    );

    test(
      'a read on its way when the person signs in judges by that sign-in',
      () async {
        final store = _HeldWrites('viewer_e2ee_sign_in');
        keys = ViewerKeyStore(storage: store);
        var current = backend;
        final log = at(() => current);
        await backend.add(box2, 'machine', _mid2, 'box2');
        await log.register(freshSignIn: true);
        final other = _Backend('acct-2');
        current = other;
        other.holdFetch = Completer<void>();
        other.fetchHeld = Completer<void>();
        final release = other.holdFetch!;
        final reading = log.refresh();
        await other.fetchHeld!.future;
        // The new sign-in is not on disk yet when that read lands.
        final saved = store.hold = Completer<void>();
        final signingIn = log.register(freshSignIn: true);
        release.complete();
        await reading;
        saved.complete();
        await signingIn;
        expect((await log.list()).frozen, isNull);
        expect(((await file())['state'] as Map)['acct'], 'acct-2');
        // The account left is kept as it was — not frozen by a read judged by the old sign-in.
        expect(
          ((await keys.deviceLogArchive())[_acct] as Map)['frozen'],
          isNull,
        );
      },
    );

    test('removed by a new key, signed in again to the same account: the key is still new', () async {
      final log = at(() => backend);
      await backend.add(box2, 'machine', _mid2, 'box2');
      await log.register(freshSignIn: true);
      await backend.add(evil, 'viewer', '', 'evil');
      await log.refresh();
      expect((await log.list()).pending, [b64e(evil.pub)]);
      final me = await keys.identity();
      await backend.removeBy(b64e(me.pub), evil);
      await log.refresh();
      expect(signedOut, 1);
      await keys.forgetIdentity(); // what the app does on being signed out
      await log.register(freshSignIn: true);
      final listing = await log.list();
      expect(listing.pending, [b64e(evil.pub)]);
      expect(listing.joinedSeq, 1);
      expect(
        backend.state.active[b64e((await keys.identity()).pub)],
        isNotNull,
      );
    });

    test('a first read the backend cuts short ends the joining: what it held back is news', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      await backend.add(box3, 'machine', _mid3, 'box3');
      await backend.add(evil, 'viewer', '', 'evil');
      var calls = 0;
      final log = at(
        () => backend,
        fetch: (since) async {
          calls++;
          final got = await backend.fetch(since);
          if (calls == 1)
            return (
              acct: got!.acct,
              head: got.head,
              entries: got.entries.sublist(0, 1),
            );
          if (calls == 2) return null; // the link drops
          return got;
        },
      );
      await log.refresh();
      expect((await file()).containsKey('joining'), isFalse);
      await log.heard(b64e(box2.pub), {
        'head': backend.state.head.toJson(),
        'frozen': false,
        'tail': [for (final e in backend.entries.skip(1)) e.toJson()],
      });
      expect(announced.map((m) => m.label), ['box3', 'evil']);
      final listing = await log.list();
      expect(listing.joinedSeq, 1);
      expect(listing.pending, [b64e(box3.pub), b64e(evil.pub)]);
    });

    test(
      '"Got it" on the already-on-your-account list ends the joining',
      () async {
        await backend.add(box2, 'machine', _mid2, 'box2');
        await backend.add(evil, 'viewer', '', 'evil');
        late ViewerDeviceLog log;
        var calls = 0;
        log = at(
          () => backend,
          fetch: (since) async {
            calls++;
            final got = await backend.fetch(since);
            if (calls == 1)
              return (
                acct: got!.acct,
                head: got.head,
                entries: got.entries.sublist(0, 1),
              );
            if (calls == 2) await log.seeBaseline();
            return got;
          },
        );
        await log.refresh();
        expect(announced.map((m) => m.label), ['evil']);
        final listing = await log.list();
        expect(listing.pending, [b64e(evil.pub)]);
        expect(listing.baselineSeen, isTrue);
      },
    );

    test('a key taken into an acknowledged already-on-your-account list shows that list again', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      await backend.add(evil, 'viewer', '', 'evil');
      var calls = 0;
      final log = at(
        () => backend,
        fetch: (since) async {
          calls++;
          final got = await backend.fetch(since);
          if (calls == 1)
            return (
              acct: got!.acct,
              head: got.head,
              entries: got.entries.sublist(0, 1),
            );
          if (calls == 2) {
            // Acknowledged by a client that did not end the joining.
            await keys.writeDeviceLog(
              Map<String, Object?>.from(await file())..['baselineSeen'] = true,
            );
          }
          return got;
        },
      );
      await log.refresh();
      expect(announced, isEmpty);
      final listing = await log.list();
      expect(listing.baselineSeen, isFalse);
      expect(listing.baseline, contains(b64e(evil.pub)));
    });
  });

  group('departed keys, and lists kept across sign-ins', () {
    late E2eeIdentity evil, phone;
    setUp(() async {
      evil = await E2eeIdentity.fromSeed(List.filled(32, 9));
      phone = await E2eeIdentity.fromSeed(List.filled(32, 7));
    });

    /// A log whose backend is whichever [at] says now — another account's, after a sign-in.
    ViewerDeviceLog at(_Backend Function() at, {int now = 5000}) =>
        ViewerDeviceLog(
          keys: keys,
          fetch: (since) => at().fetch(since),
          append: (e) => at().append(e),
          label: () => 'my-phone',
          onAnnounce: (m, {required back}) => announced.add(m),
          onSignedOut: () async => signedOut++,
          now: () => now,
          sleep: (_) async {},
        );

    Future<Map<Object?, Object?>> file() async => await keys.deviceLog() as Map;

    group('a new key that leaves before anyone looked stays flagged', () {
      late ViewerDeviceLog log;
      setUp(() async {
        await backend.add(box2, 'machine', _mid2, 'box2');
        log = makeLog();
        await log.register(); // box2 (1), this app (2)
        await backend.add(evil, 'viewer', '', 'evil'); // 3: new, pending
        await log.refresh();
      });
      Future<List<String>> departed(ViewerDeviceLog l) async => [
        for (final d in (await l.list()).departed) d.pub,
      ];

      test('removed by itself: survives a new instance, keeps its history rows new, goes on dismiss', () async {
        await backend.removeBy(b64e(evil.pub), evil);
        await log.refresh();
        final listing = await log.list();
        expect(listing.pending, isEmpty);
        final d = listing.departed.single;
        expect(
          [
            d.pub,
            d.label,
            d.kind,
            d.addedAt,
            d.removedAt,
            d.removedBy,
            d.selfRemoved,
          ],
          [b64e(evil.pub), 'evil', 'viewer', 1000, 2000, b64e(evil.pub), true],
        );
        expect(d.fingerprint, fingerprint(evil.pub));
        final again = makeLog();
        expect(await departed(again), [b64e(evil.pub)]);
        final rows = (await again.history()).rows.where(
          (r) => r.pub == b64e(evil.pub),
        );
        expect(
          [for (final r in rows) (r.op, r.pending)],
          [('signedOut', true), ('added', true)],
        );
        await again.dismiss(pub: b64e(evil.pub));
        expect(await departed(again), isEmpty);
        expect((await again.history()).rows.any((r) => r.pending), isFalse);
      });

      test('removed by another key: says by whom', () async {
        await backend.removeBy(b64e(evil.pub), box2);
        await log.refresh();
        final d = (await log.list()).departed.single;
        expect(
          [d.removedBy, d.removedByLabel, d.selfRemoved],
          [b64e(box2.pub), 'box2', false],
        );
      });

      test(
        'added and removed within one page: announced, and departed',
        () async {
          await backend.add(phone, 'viewer', '', 'phone');
          await backend.removeBy(b64e(phone.pub), phone);
          await log.refresh();
          expect(announced.map((m) => m.label), contains('phone'));
          expect(await departed(log), [b64e(phone.pub)]);
        },
      );

      test('removed while the list is frozen: departed too', () async {
        final f = Map<String, Object?>.from(await file());
        f['frozen'] = {
          'reason': 'fork',
          'at': 1,
          'lastGoodHead': backend.state.head.toJson(),
        };
        await keys.writeDeviceLog(f);
        await backend.removeBy(b64e(evil.pub), box2);
        await log.refresh();
        expect((await file())['looseRemoved'], hasLength(1));
        expect(await departed(log), [b64e(evil.pub)]);
      });

      test('taken out by this app on its own: flagged as any other', () async {
        final group = mergeGroupRoster(
          GroupRoster.parse(await keys.groupRoster()),
          GroupRoster(const [], [GroupTombstone(b64e(evil.pub), 5000)]),
          b64e((await keys.identity()).pub),
          named: const {},
        );
        await keys.writeGroupRoster(group.roster.toJson());
        await backend.add(box2, 'machine', _mid2, 'renamed');
        await log.refresh();
        await pumpEventQueue(times: 200);
        await log.refresh();
        expect(backend.state.active[b64e(evil.pub)], isNull);
        expect(await departed(log), [b64e(evil.pub)]);
      });

      test('a key already marked as seen is not departed', () async {
        await log.dismiss(pub: b64e(evil.pub));
        await backend.removeBy(b64e(evil.pub), evil);
        await log.refresh();
        expect(await departed(log), isEmpty);
      });

      test('clears for its own pub, a list naming it, or every one — never for another key', () async {
        await backend.removeBy(b64e(evil.pub), evil);
        await log.refresh();
        await log.seeBaseline();
        await log.dismiss(pubs: [b64e(box2.pub)]);
        await log.dismiss(pub: b64e(box2.pub));
        expect(await departed(log), [b64e(evil.pub)]);
        await log.dismiss(pubs: [b64e(evil.pub)]);
        expect(await departed(log), isEmpty);
        final f = Map<String, Object?>.from(await file())
          ..['departed'] = [
            {
              'pub': 'k',
              'label': 'x',
              'kind': 'viewer',
              'machineId': '',
              'fingerprint': 'F',
              'addedAt': 1,
              'removedAt': 2,
              'removedBy': 'k',
              'removedByLabel': '',
              'selfRemoved': true,
            },
            {'pub': 'junk', 'kind': 'evil'},
            {
              'pub': 'odd',
              'label': 'x',
              'kind': 'evil',
              'machineId': '',
              'fingerprint': 'F',
              'addedAt': 1,
              'removedAt': 2,
              'removedBy': 'odd',
              'removedByLabel': '',
              'selfRemoved': true,
            },
          ];
        await keys.writeDeviceLog(f);
        expect(await departed(log), ['k']);
        await log.dismiss();
        expect(await departed(log), isEmpty);
      });

      test('kept up to the cap, the oldest going first', () async {
        for (var i = 40; i < 40 + 33; i++) {
          final k = await E2eeIdentity.fromSeed(List.filled(32, i));
          await backend.add(k, 'viewer', '', 'k$i');
          await backend.removeBy(b64e(k.pub), k);
        }
        await log.refresh();
        final d = (await log.list()).departed;
        expect(d, hasLength(32));
        expect(d.first.label, 'k41');
        expect(d.last.label, 'k72');
      });
    });

    group(
      'a sign-in by hand starts the list over only shortly after it was made',
      () {
        const now = 30 * 60 * 1000;

        /// Signed in on [backend] (box3 new there), then the sign-in [epoch] (not yet the list's), whose
        /// first read — at [now] — is of another account.
        Future<void> later(String epoch, {String? acct}) async {
          var current = backend;
          final log = at(() => current);
          await backend.add(box2, 'machine', _mid2, 'box2');
          await log.register(freshSignIn: true);
          expect(
            await keys.signInEpoch(),
            matches(RegExp(r'^[0-9a-f]{32}@5000$')),
          );
          await backend.add(box3, 'machine', _mid3, 'box3');
          await log.refresh();
          await keys.writeSignInEpoch(epoch);
          if (acct != null) await keys.writeSignInAcct(epoch, acct);
          final restarted = at(() => current, now: now);
          current = _Backend('acct-2');
          await restarted.refresh();
        }

        test('one made over 10 minutes ago, with no read of its account yet, only freezes', () async {
          await later('${'f' * 32}@${now - 11 * 60 * 1000}');
          expect(((await file())['state'] as Map)['acct'], _acct);
          expect((await file())['frozen'], containsPair('reason', 'invalid'));
          expect((await file())['pending'], [b64e(box3.pub)]);
          expect(await keys.deviceLogArchive(), isEmpty);
        });

        test('one with no time recorded only freezes', () async {
          await later('f' * 32);
          expect(((await file())['state'] as Map)['acct'], _acct);
          expect((await file())['frozen'], containsPair('reason', 'invalid'));
        });

        test(
          'one made long ago to the very account read starts it over',
          () async {
            await later('${'f' * 32}@${now - 11 * 60 * 1000}', acct: 'acct-2');
            expect(((await file())['state'] as Map)['acct'], 'acct-2');
            expect((await file())['frozen'], isNull);
            expect((await keys.deviceLogArchive()).keys, [_acct]);
          },
        );

        test(
          'one made long ago to another account than the one read only freezes',
          () async {
            await later('${'f' * 32}@${now - 11 * 60 * 1000}', acct: 'acct-3');
            expect(((await file())['state'] as Map)['acct'], _acct);
            expect((await file())['frozen'], containsPair('reason', 'invalid'));
          },
        );

        test('one made just now starts it over', () async {
          await later('${'f' * 32}@${now - 9 * 60 * 1000}');
          expect(((await file())['state'] as Map)['acct'], 'acct-2');
          expect((await keys.deviceLogArchive()).keys, [_acct]);
        });

        test(
          'one made just now to another account than the one read only freezes',
          () async {
            // The profile named this sign-in's account: a different one minutes later is the backend's word
            // against it, which the window must not let through.
            await later('${'f' * 32}@${now - 60 * 1000}', acct: 'acct-3');
            expect(((await file())['state'] as Map)['acct'], _acct);
            expect((await file())['frozen'], containsPair('reason', 'invalid'));
          },
        );
      },
    );

    test('a restore that fails half way has the kept list live first: its marks are never lost', () async {
      final store = _FailingArchive();
      keys = ViewerKeyStore(storage: store);
      var current = backend;
      final log = at(() => current);
      await backend.add(box2, 'machine', _mid2, 'box2');
      await log.register(freshSignIn: true);
      await backend.add(box3, 'machine', _mid3, 'box3');
      await log.refresh();
      current = _Backend('acct-2');
      await log.register(freshSignIn: true);
      store.allowed = 1; // the list left is kept; taking the restored one out of the archive fails
      current = backend;
      await log.register(freshSignIn: true);
      expect(((await file())['state'] as Map)['acct'], _acct);
      expect((await file())['pending'], [b64e(box3.pub)]);
      expect((await keys.deviceLogArchive()).keys, contains(_acct));
    });

    test('gossip waits for the new sign-in\'s first read', () async {
      final log = at(() => backend);
      await backend.add(box2, 'machine', _mid2, 'box2');
      await log.register(freshSignIn: true);
      final other = _Backend();
      await other.add(evil, 'viewer', '', 'evil');
      await other.add(
        phone,
        'viewer',
        '',
        'phone',
      ); // another entry at the same position: a fork
      final hashes = [
        for (var i = 0; i < other.state.hashes.length; i++)
          {'seq': i + 1, 'hash': other.state.hashes[i]},
      ];
      log.beginSignIn(fresh: true);
      expect(await log.gossip(), isNull);
      await log.heard(b64e(box2.pub), {
        'head': other.state.head.toJson(),
        'frozen': false,
        'hashes': hashes,
      });
      expect((await file())['frozen'], isNull);
      await log.register(); // same account: the list is this sign-in's now
      expect(await log.gossip(), isNotNull);
      await log.heard(b64e(box2.pub), {
        'head': other.state.head.toJson(),
        'frozen': false,
        'hashes': hashes,
      });
      expect((await file())['frozen'], containsPair('reason', 'fork'));
    });

    group('beginSignIn', () {
      test('the account of a sign-in by hand is kept beside it, once, and goes with the next one', () async {
        final log = at(() => backend);
        Future<String?> acct() async =>
            keys.signInAcct((await keys.signInEpoch()) ?? '');
        await log.register();
        log.beginSignIn(fresh: false);
        await log.signedInAs(_acct); // a stored session: nothing
        expect(await acct(), isNull);
        log.beginSignIn(fresh: true);
        await log.signedInAs(_acct);
        expect(await acct(), _acct);
        await log.signedInAs('acct-2');
        expect(await acct(), _acct);
        log.beginSignIn(fresh: true);
        await log.register();
        expect(await acct(), isNull);
      });

      test('the log is owned once the new sign-in read it (or before there is one)', () async {
        var current = backend;
        final log = at(() => current);
        expect(await log.ownsLog(), isTrue);
        await log.register(freshSignIn: true);
        expect(await log.ownsLog(), isTrue);
        current = _Backend('acct-2');
        log.beginSignIn(fresh: true);
        expect(await log.ownsLog(), isFalse, reason: 'still the account left');
        await log.register();
        expect(await log.ownsLog(), isTrue);
      });

      test('a read before register already judges by the new sign-in, and register mints nothing more', () async {
        var current = backend;
        final log = at(() => current);
        await backend.add(box2, 'machine', _mid2, 'box2');
        await log.register(freshSignIn: true);
        final before = await keys.signInEpoch();
        current = _Backend('acct-2');
        log.beginSignIn(fresh: true);
        await log.refresh();
        expect(((await file())['state'] as Map)['acct'], 'acct-2');
        expect((await file())['frozen'], isNull);
        final minted = await keys.signInEpoch();
        expect(minted, isNot(before));
        await log.register();
        expect(await keys.signInEpoch(), minted);
        expect((await file())['owner'], minted);
      });

      test(
        'a read asked under the last sign-in is not the next one’s list',
        () async {
          final last = backend;
          var current = last;
          final log = at(() => current);
          await last.add(box2, 'machine', _mid2, 'box2');
          log.beginSignIn(fresh: true);
          await log.signedInAs(_acct);
          await log.register();
          final hold = last.holdFetch = Completer<void>();
          last.fetchHeld = Completer<void>();
          final asked = log.refresh();
          await last.fetchHeld!.future;
          current = _Backend('acct-2');
          await current.add(box3, 'machine', _mid3, 'box3');
          log.beginSignIn(fresh: true);
          final named = log.signedInAs('acct-2');
          final registered = log.register();
          hold.complete();
          await asked;
          await named;
          await registered;
          expect(((await file())['state'] as Map)['acct'], 'acct-2');
          expect((await file())['frozen'], isNull);
          expect(
            current.state.active,
            contains(b64e((await keys.identity()).pub)),
          );
        },
      );

      test(
        'a Review asked for under the last sign-in changes nothing',
        () async {
          final log = at(() => backend);
          await log.register(freshSignIn: true);
          final hold = backend.holdFetch = Completer<void>();
          backend.fetchHeld = Completer<void>();
          final reviewed = log.rebaseline(confirm: true);
          await backend.fetchHeld!.future;
          log.beginSignIn(fresh: true);
          final before = await file();
          hold.complete();
          expect(await reviewed, isNull);
          expect(await file(), before);
          expect(await log.ownsLog(), isFalse);
        },
      );

      test('a sign-in id that could not be kept is not judged by: no read starts the list over on it', () async {
        final store = _LostSignIn();
        keys = ViewerKeyStore(storage: store);
        var current = backend;
        final log = at(() => current);
        await backend.add(box2, 'machine', _mid2, 'box2');
        await log.register(freshSignIn: true);
        current = _Backend('acct-2');
        final saving = store.hold = Completer<void>();
        final registering = log.register(freshSignIn: true);
        await _settle(Future<void>.delayed(const Duration(milliseconds: 50)));
        saving.complete();
        await registering;
        expect(((await file())['state'] as Map)['acct'], _acct);
        expect(await keys.deviceLogArchive(), isEmpty);
      });

      test('a stored session mints nothing', () async {
        final log = makeLog();
        await log.register();
        final before = await keys.signInEpoch();
        log.beginSignIn(fresh: false);
        await log.register();
        expect(await keys.signInEpoch(), before);
      });

      test(
        'this app\'s old key removed, read before register: no sign-out',
        () async {
          final log = at(() => backend);
          await backend.add(box2, 'machine', _mid2, 'box2');
          await log.register(freshSignIn: true);
          final me = await keys.identity();
          await backend.removeBy(b64e(me.pub), box2);
          log.beginSignIn(fresh: true);
          await log.refresh();
          expect(signedOut, 0);
          await log.register();
          expect(signedOut, 0);
          expect(
            backend.state.active[b64e((await keys.identity()).pub)],
            isNotNull,
          );
        },
      );
    });

    group('a suspension kept in another account\'s list shows, and lifts, in this one', () {
      /// On [backend] a fork suspended the machine evil; then signed in by hand to acct-2, whose log
      /// has evil.
      Future<ViewerDeviceLog> moved() async {
        var current = backend;
        final log = at(() => current);
        await backend.add(box2, 'machine', _mid2, 'box2');
        await log.register(freshSignIn: true);
        await backend.add(evil, 'machine', _mid3, 'evil');
        await log.refresh();
        final f = Map<String, Object?>.from(await file())
          ..['suspended'] = [b64e(evil.pub)];
        await keys.writeDeviceLog(f);
        await keys.unlink(_mid3); // as the suspension does
        final b = _Backend('acct-2');
        await b.add(phone, 'viewer', '', 'phone');
        await b.add(evil, 'machine', _mid3, 'evil');
        current = b;
        await log.register(freshSignIn: true);
        return log;
      }

      test('is suspended and new in the list, never trusted', () async {
        final log = await moved();
        final row = (await log.list()).members.firstWhere(
          (r) => r.member.pub == b64e(evil.pub),
        );
        expect([row.suspended, row.pending], [true, true]);
        expect(await keys.peer(_mid3), isNull);
      });

      test('"It\'s mine" lifts it here and in the kept list', () async {
        final log = await moved();
        await log.dismiss(pub: b64e(evil.pub));
        expect(await log.suspendedPubs(), isNot(contains(b64e(evil.pub))));
        expect(b64e((await keys.peer(_mid3))!.pub), b64e(evil.pub));
        // What the kept account trusted stays kept with it.
        expect(
          (await keys.deviceLogArchive())[_acct],
          containsPair('trust', isNotNull),
        );
      });

      test('a review does not lift it (it never showed it as suspended): only "It\'s mine" does', () async {
        final log = await moved();
        final r = await log.rebaseline(confirm: true);
        expect(r, isNotNull);
        expect(await log.suspendedPubs(), contains(b64e(evil.pub)));
        expect(((await keys.deviceLogArchive())[_acct] as Map)['suspended'], [
          b64e(evil.pub),
        ]);
        final row = (await log.list()).members.firstWhere(
          (r) => r.member.pub == b64e(evil.pub),
        );
        expect([row.suspended, row.pending], [true, true]);
        expect(await keys.peer(_mid3), isNull);
      });
    });

    test(
      'a kept list restored is suspended where another kept list says so',
      () async {
        var current = backend;
        final log = at(() => current);
        await backend.add(box2, 'machine', _mid2, 'box2');
        await log.register(freshSignIn: true);
        await backend.add(phone, 'viewer', '', 'phone');
        await log.refresh();
        await log.dismiss(pub: b64e(phone.pub));
        final b = _Backend('acct-2');
        await b.add(phone, 'viewer', '', 'phone');
        current = b;
        await log.register(freshSignIn: true);
        // A fork in acct-2 suspended phone; then back to the first account, where phone is on the list.
        final f = Map<String, Object?>.from(await file())
          ..['suspended'] = [b64e(phone.pub)];
        await keys.writeDeviceLog(f);
        current = backend;
        await log.register(freshSignIn: true);
        expect(((await file())['state'] as Map)['acct'], _acct);
        final row = (await log.list()).members.firstWhere(
          (r) => r.member.pub == b64e(phone.pub),
        );
        expect([row.suspended, row.pending], [true, true]);
      },
    );

    test('a review of another account\'s list after a sign-in keeps the one it leaves', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      await makeLog().register();
      final f = Map<String, Object?>.from(await file());
      f['state'] = {
        ...(f['state'] as Map).cast<String, Object?>(),
        'acct': 'old',
      };
      f['suspended'] = ['k'];
      await keys.writeDeviceLog(f);
      await keys.writeSignInEpoch(
        'f' * 32,
      ); // signed in again, long ago: the list is not its yet
      await keys.pin('p' * 32, box3.pub); // linked under the old account
      final log = makeLog();
      final r = await log.rebaseline(confirm: true);
      expect(r!.otherAccount, isFalse);
      expect(((await file())['state'] as Map)['acct'], _acct);
      expect((await file())['owner'], 'f' * 32);
      expect((await keys.deviceLogArchive()).keys, ['old']);
      // What the old account trusted went with it; the reviewed list is trusted.
      expect(await keys.peer('p' * 32), isNull);
      expect(await keys.peer(_mid2), isNotNull);
      expect(
        ((await keys.deviceLogArchive())['old'] as Map)['trust'],
        isNotNull,
      );
    });

    group(
      'another account\'s list under the sign-in the live list belongs to',
      () {
        /// Signed in to the first account, a new key K pending; the backend then serves an empty
        /// "acct-2" under the same sign-in.
        Future<ViewerDeviceLog> switched([_Memory? store]) async {
          if (store != null) keys = ViewerKeyStore(storage: store);
          var current = backend;
          final log = at(() => current);
          await backend.add(box2, 'machine', _mid2, 'box2');
          await log.register(freshSignIn: true);
          await backend.add(evil, 'viewer', '', 'K');
          await log.refresh();
          expect((await file())['pending'], [b64e(evil.pub)]);
          current = _Backend('acct-2');
          await log.refresh();
          expect(((await file())['state'] as Map)['acct'], _acct);
          expect((await file())['frozen'], containsPair('reason', 'invalid'));
          announced.clear();
          return log;
        }

        test(
          'refuses the preview and the confirm (otherAccount), writing nothing',
          () async {
            final store = _Memory();
            final log = await switched(store);
            final before = Map.of(store.values);
            final preview = await log.rebaseline(confirm: false);
            expect(
              [
                preview!.otherAccount,
                preview.logChanged,
                preview.added,
                preview.removed,
              ],
              [true, false, isEmpty, isEmpty],
            );
            expect((await log.rebaseline(confirm: true))!.otherAccount, isTrue);
            expect(
              (await log.rebaseline(
                confirm: true,
                expectedHead: _Backend('acct-2').state.head,
              ))!.otherAccount,
              isTrue,
            );
            // Said before logChanged: a confirm on another head is still about another account.
            final stale = (await log.rebaseline(
              confirm: true,
              expectedHead: const DevLogHead(99, 'x'),
            ))!;
            expect([stale.otherAccount, stale.logChanged], [true, false]);
            expect(
              store.values,
              before,
            ); // nothing written: the list, its marks, trust
            expect(await keys.deviceLogArchive(), isEmpty);
            expect(announced, isEmpty);
            expect((await log.list()).pending, [b64e(evil.pub)]);
          },
        );

        test('a sign-in by hand made since goes ahead', () async {
          await switched();
          await keys.writeSignInEpoch('f' * 32);
          final log = at(() => _Backend('acct-2'));
          final r = await log.rebaseline(confirm: true);
          expect(r!.otherAccount, isFalse);
          expect(((await file())['state'] as Map)['acct'], 'acct-2');
          expect((await keys.deviceLogArchive()).keys, [_acct]);
        });

        test('a list stamped by a sign-in, then this app taken over by an adopted one: neither goes ahead', () async {
          final store = _Memory();
          await switched(store);
          expect((await file())['owner'], isNotNull);
          await keys.writeSignInEpoch(
            'adopted:x',
          ); // a session taken over (an older version refreshed the token)
          final log = at(() => _Backend('acct-2'));
          final before = Map.of(store.values);
          expect((await log.rebaseline(confirm: false))!.otherAccount, isTrue);
          expect((await log.rebaseline(confirm: true))!.otherAccount, isTrue);
          expect(store.values, before);
          expect(await keys.deviceLogArchive(), isEmpty);
          expect((await log.list()).pending, [b64e(evil.pub)]);
        });

        /// A list no sign-in stamped yet (written before sign-in ids existed, or by an older version after
        /// a downgrade) on the first account with K pending, under [epoch] (made long ago); the backend
        /// then serves an empty "acct-2".
        Future<ViewerDeviceLog> unstamped(_Memory store, String epoch) async {
          keys = ViewerKeyStore(storage: store);
          await keys.writeSignInEpoch(epoch);
          var current = backend;
          final log = at(() => current);
          await backend.add(box2, 'machine', _mid2, 'box2');
          await log.register();
          await backend.add(evil, 'viewer', '', 'K');
          await log.refresh();
          await keys.writeDeviceLog(
            Map<String, Object?>.from(await file())..remove('owner'),
          );
          current = _Backend('acct-2');
          await log.refresh();
          expect(((await file())['state'] as Map)['acct'], _acct);
          expect((await file())['frozen'], containsPair('reason', 'invalid'));
          expect((await file())['pending'], [b64e(evil.pub)]);
          expect((await file()).containsKey('owner'), isFalse);
          announced.clear();
          return log;
        }

        test('an unstamped list under an adopted sign-in (the session it was written under) refuses too', () async {
          final store = _Memory();
          final log = await unstamped(store, 'adopted:a');
          final before = Map.of(store.values);
          expect((await log.rebaseline(confirm: false))!.otherAccount, isTrue);
          expect((await log.rebaseline(confirm: true))!.otherAccount, isTrue);
          expect(store.values, before);
          expect(await keys.deviceLogArchive(), isEmpty);
        });

        test('an unstamped list under a sign-in by hand is that sign-in moving accounts: the review goes ahead', () async {
          final log = await unstamped(_Memory(), 'f' * 32);
          final r = await log.rebaseline(confirm: true);
          expect(r!.otherAccount, isFalse);
          expect(((await file())['state'] as Map)['acct'], 'acct-2');
          expect((await file())['owner'], 'f' * 32);
          expect((await keys.deviceLogArchive()).keys, [_acct]);
        });
      },
    );
  });

  group('a review (rebaseline)', () {
    late E2eeIdentity evil, phone, k5, k6, k7;
    setUp(() async {
      evil = await E2eeIdentity.fromSeed(List.filled(32, 9));
      phone = await E2eeIdentity.fromSeed(List.filled(32, 7));
      k5 = await E2eeIdentity.fromSeed(List.filled(32, 15));
      k6 = await E2eeIdentity.fromSeed(List.filled(32, 16));
      k7 = await E2eeIdentity.fromSeed(List.filled(32, 17));
    });

    ViewerDeviceLog at(_Backend Function() at) => ViewerDeviceLog(
      keys: keys,
      fetch: (since) => at().fetch(since),
      append: (e) => at().append(e),
      label: () => 'my-phone',
      onAnnounce: (m, {required back}) => announced.add(m),
      onSignedOut: () async => signedOut++,
      now: () => 5000,
      sleep: (_) async {},
    );

    Future<Map<Object?, Object?>> file() async => await keys.deviceLog() as Map;
    List<String> pubs(Object? list) => [
      for (final d in (list as List? ?? const [])) (d as Map)['pub'] as String,
    ];

    test('after the list froze on another account, a key added below the old joined point is news', () async {
      var current = backend;
      final log = at(() => current);
      await backend.add(box2, 'machine', _mid2, 'box2');
      await backend.add(box3, 'machine', _mid3, 'box3');
      await backend.add(phone, 'viewer', '', 'phone');
      await backend.add(k5, 'viewer', '', 'k5');
      await log.refresh();
      expect((await file())['joinedSeq'], 4);
      final b = _Backend('acct-2');
      await b.add(k7, 'viewer', '', 'k7');
      // Signed in again by hand long ago: the backend held the new account's list back past the window.
      await keys.writeSignInEpoch('f' * 32);
      final signedIn = at(() => current);
      current = b;
      await signedIn.refresh();
      expect((await file())['frozen'], containsPair('reason', 'invalid'));
      await signedIn.rebaseline(confirm: true); // "Trust again"
      expect(((await file())['state'] as Map)['acct'], 'acct-2');
      expect((await file())['joinedSeq'], 0);
      announced.clear();
      await b.add(
        evil,
        'viewer',
        '',
        'evil',
      ); // seq 2: below the old account's joined point
      await signedIn.refresh();
      expect(announced.map((m) => m.label), ['evil']);
      final listing = await signedIn.list();
      expect(listing.pending, contains(b64e(evil.pub)));
      expect(listing.baseline, isNot(contains(b64e(evil.pub))));
    });

    test(
      'after a rollback 4 → 1 it was reviewed on, a key added at 2 is news',
      () async {
        var current = backend;
        final log = at(() => current);
        await backend.add(box2, 'machine', _mid2, 'box2');
        await backend.add(box3, 'machine', _mid3, 'box3');
        await backend.add(phone, 'viewer', '', 'phone');
        await backend.add(k5, 'viewer', '', 'k5');
        await log.refresh();
        expect((await file())['joinedSeq'], 4);
        backend.lie = backend.entries.sublist(0, 1);
        await log.refresh();
        expect((await file())['frozen'], containsPair('reason', 'rollback'));
        final preview = await log.rebaseline(confirm: false);
        expect(preview!.added, isEmpty);
        await log.rebaseline(confirm: true, expectedHead: preview.head);
        expect((await file())['frozen'], isNull);
        expect((await file())['joinedSeq'], 1);
        final rolled = _Backend();
        await rolled.add(box2, 'machine', _mid2, 'box2'); // the same entry 1
        await rolled.add(evil, 'viewer', '', 'evil');
        current = rolled;
        await log.refresh();
        expect(announced.map((m) => m.label), ['evil']);
        expect((await file())['pending'], [b64e(evil.pub)]);
      },
    );

    group('back to an account this app kept the list of', () {
      /// The first account: phone new and pending, evil suspended by a fork, k7 joined and left before
      /// anyone looked; then signed in by hand to acct-2; then the backend serves the first account
      /// again with no sign-in (frozen: a review does not switch accounts — see [back]).
      Future<ViewerDeviceLog> away() async {
        var current = backend;
        final log = at(() => current);
        await backend.add(box2, 'machine', _mid2, 'box2');
        await log.register(freshSignIn: true);
        await backend.add(phone, 'viewer', '', 'phone');
        await backend.add(evil, 'machine', _mid3, 'evil');
        await backend.add(k7, 'viewer', '', 'k7');
        await backend.removeBy(b64e(k7.pub), box2);
        await log.refresh();
        final f = Map<String, Object?>.from(await file())
          ..['suspended'] = [b64e(evil.pub)];
        await keys.writeDeviceLog(f);
        await keys.unlink(_mid3); // as the suspension does
        final b = _Backend('acct-2');
        await b.add(k5, 'viewer', '', 'k5');
        current = b;
        await log.register(freshSignIn: true);
        expect(((await file())['state'] as Map)['acct'], 'acct-2');
        current = backend; // no sign-in: the backend says the first account
        await log.refresh();
        expect(((await file())['state'] as Map)['acct'], 'acct-2');
        expect((await file())['frozen'], containsPair('reason', 'invalid'));
        announced.clear();
        return log;
      }

      /// …then signed in again by hand (long ago: the list froze rather than started over) — the only
      /// way back to the first account.
      Future<ViewerDeviceLog> back() async {
        await away();
        await keys.writeSignInEpoch('e' * 32);
        final log = at(() => backend);
        await log.refresh();
        expect(((await file())['state'] as Map)['acct'], 'acct-2');
        expect((await file())['frozen'], containsPair('reason', 'invalid'));
        return log;
      }

      test('without a sign-in, neither the preview nor "Trust again" goes back to it', () async {
        final log = await away();
        final before = '${await keys.deviceLog()}';
        expect((await log.rebaseline(confirm: false))!.otherAccount, isTrue);
        expect((await log.rebaseline(confirm: true))!.otherAccount, isTrue);
        expect('${await keys.deviceLog()}', before);
        expect((await keys.deviceLogArchive()).keys, [_acct]);
        expect(announced, isEmpty);
        expect(await keys.peer(_mid3), isNull);
      });

      Future<void> wentOn(ViewerDeviceLog log) async {
        final f = await file();
        expect((f['state'] as Map)['acct'], _acct);
        expect(f['frozen'], isNull);
        expect(f['pending'], containsAll([b64e(phone.pub), b64e(evil.pub)]));
        expect(f['suspended'], [b64e(evil.pub)]);
        expect(pubs(f['departed']), [b64e(k7.pub)]);
        expect(announced, isEmpty);
        expect(await keys.peer(_mid3), isNull);
        final row = (await log.list()).members.firstWhere(
          (r) => r.member.pub == b64e(evil.pub),
        );
        expect([row.suspended, row.pending], [true, true]);
        expect((await keys.deviceLogArchive()).keys, isNot(contains(_acct)));
      }

      test('the preview compares against the kept list, not the account being left', () async {
        final log = await back();
        final preview = await log.rebaseline(confirm: false);
        expect(preview!.added, isEmpty);
        expect(preview.removed, isEmpty);
      });

      test('"Trust again" goes on from its marks: pending, departed, suspended, nothing re-announced', () async {
        final log = await back();
        await log.rebaseline(confirm: true);
        await wentOn(log);
        expect((await file())['owner'], 'e' * 32);
        expect((await keys.deviceLogArchive()).keys, ['acct-2']);
      });

      test(
        '…even when keeping the account left pushes it out of the archive',
        () async {
          final log = await back();
          final live = Map<String, Object?>.from(await file());
          final all = await keys.deviceLogArchive();
          for (final acct in ['x1', 'x2', 'x3']) {
            all[acct] = {
              ...live,
              'state': {
                ...(live['state'] as Map).cast<String, Object?>(),
                'acct': acct,
              },
            };
          }
          await keys.writeDeviceLogArchive(all);
          await log.rebaseline(confirm: true);
          await wentOn(log);
        },
      );
    });

    group('what the reviewed list took out', () {
      late ViewerDeviceLog log;
      setUp(() async {
        await backend.add(box2, 'machine', _mid2, 'box2');
        await backend.add(k5, 'viewer', '', 'k5');
        log = makeLog();
        await log.register(); // this app: 3
        await backend.add(phone, 'viewer', '', 'phone'); // 4: new, pending
        await log.refresh();
        expect((await file())['pending'], [b64e(phone.pub)]);
      });

      Future<void> freeze(int keep) async {
        backend.lie = backend.entries.sublist(0, keep);
        await log.refresh();
        expect((await file())['frozen'], containsPair('reason', 'rollback'));
        backend.lie = null;
      }

      test('a pending key the reviewed list does not have stays flagged as departed', () async {
        backend.lie = backend.entries.sublist(0, 3);
        await log.refresh();
        await log.rebaseline(confirm: true);
        expect((await file())['pending'], isEmpty);
        final d = (await log.list()).departed.single;
        expect(
          [d.pub, d.label, d.removedBy, d.selfRemoved],
          [b64e(phone.pub), 'phone', '', false],
        );
        // The list has no row of it: it is one of its own, until its Got it.
        final row = (await log.history()).rows.first;
        expect(historySentence(row), 'phone removed');
        expect((row.pending, row.active), (true, false));
        await log.dismiss(pubs: [b64e(phone.pub)]);
        expect(
          (await log.history()).rows.map((r) => r.pub),
          isNot(contains(b64e(phone.pub))),
        );
      });

      test(
        'a pending key removed while frozen is departed, with who removed it',
        () async {
          await freeze(3);
          await backend.removeBy(b64e(phone.pub), box2);
          await log.rebaseline(confirm: true);
          final d = (await log.list()).departed.single;
          expect(
            [d.pub, d.removedBy, d.removedByLabel],
            [b64e(phone.pub), b64e(box2.pub), 'box2'],
          );
        },
      );

      test('a key added and removed while frozen is departed; a reviewed-out key nobody flagged is not', () async {
        await freeze(3);
        await backend.add(evil, 'viewer', '', 'evil');
        await backend.removeBy(b64e(evil.pub), box2);
        await backend.removeBy(
          b64e(k5.pub),
          box2,
        ); // known since joining: not new
        await log.rebaseline(confirm: true);
        final d = (await log.list()).departed;
        expect([for (final x in d) x.pub], [b64e(evil.pub)]);
        expect([d.single.label, d.single.removedBy], ['evil', b64e(box2.pub)]);
      });

      test('a key that joined and left before the freeze, and was looked at, is not flagged again', () async {
        await backend.add(k6, 'viewer', '', 'k6');
        await backend.removeBy(b64e(k6.pub), box2);
        await log.refresh();
        expect(
          [for (final d in (await log.list()).departed) d.pub],
          [b64e(k6.pub)],
        );
        await log.dismiss(pub: b64e(k6.pub));
        await freeze(5);
        await log.rebaseline(confirm: true);
        expect((await log.list()).departed, isEmpty);
      });
    });

    test('a sign-in by hand that never registers expects this app\'s removal for one read only', () async {
      final log = at(() => backend);
      await backend.add(box2, 'machine', _mid2, 'box2');
      await log.register(freshSignIn: true);
      log.beginSignIn(fresh: true);
      await log.refresh(); // the read it was waiting for: nothing removed
      final me = await keys.identity();
      await backend.removeBy(b64e(me.pub), box2);
      await log.refresh();
      expect(signedOut, 1);
    });
  });

  test('forgetting the identity mints a new one', () async {
    final before = b64e((await keys.identity()).pub);
    await keys.forgetIdentity();
    expect(b64e((await keys.identity()).pub), isNot(before));
  });
}
