import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/local_key_value_store.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/e2ee/bytes.dart';
import 'package:harness_mobile/e2ee/keys.dart';
import 'package:harness_mobile/phone/agent_home.dart';
import 'package:harness_mobile/phone/device_detail_page.dart';
import 'package:harness_mobile/phone/devices_page.dart';
import 'package:harness_mobile/phone/machines_tab.dart';
import 'package:harness_mobile/phone/phone_shell.dart';
import 'package:harness_mobile/phone/phone_shell_scope.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/tty.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_input_scope.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/pane_layout_store.dart';
import 'package:harness_mobile/state/sent_message_words.dart' show Attached;
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/viewer/device_ack.dart';
import 'package:harness_mobile/viewer/device_log.dart';
import 'package:harness_mobile/viewer/device_log_sync.dart';
import 'package:harness_mobile/viewer/direct_auth_api.dart';
import 'package:harness_mobile/viewer/group_sync.dart';
import 'package:harness_mobile/viewer/viewer_key_store.dart';
import 'package:xterm/xterm.dart';

import '../agent_pager_fixture.dart' show goLive;
import '../viewer_app_fixture.dart';
import '../voice_fakes.dart';

/// What is new on the account is the log's persisted `pending`, not a list in memory: it is there after a
/// restart, until It's mine or Remove. Against a real [ViewerDeviceLog] and an honest backend, and, on
/// screen, clicked through as a person does.

const _acct = 'acct-1';
final _mid2 = 'b' * 32, _mid3 = 'c' * 32;

class _Backend {
  _Backend([this.acct = _acct]) : state = DevLogState.empty(acct);

  final entries = <DevLogEntry>[];
  DevLogState state;

  /// The account id the backend claims.
  String acct;

  Future<void> add(
    E2eeIdentity who,
    String kind,
    String machineId,
    String label, {
    int at = 1000,
  }) async {
    final pub = b64e(who.pub);
    await _push(
      await signDevLogEntry(
        nextDevLogEntry(
          state,
          op: 'add',
          pub: pub,
          kind: kind,
          machineId: machineId,
          label: label,
          signer: pub,
          at: at,
        ),
        who,
      ),
    );
  }

  Future<void> removeBy(String target, E2eeIdentity by, {int at = 2000}) async {
    final t = state.active[target]!;
    await _push(
      await signDevLogEntry(
        nextDevLogEntry(
          state,
          op: 'remove',
          pub: t.pub,
          kind: t.kind,
          machineId: t.machineId,
          label: t.label,
          signer: b64e(by.pub),
          at: at,
        ),
        by,
      ),
    );
  }

  Future<void> _push(DevLogEntry e) async {
    state = (await applyDevLogEntries(state, [e.toJson()])).state;
    entries.add(e);
  }

  /// Held: a read of the log waits on it (answering with what the backend held when it was asked).
  Completer<void>? fetchGate;

  Future<DeviceLogFetched?> fetch(int since) async {
    final gate = fetchGate;
    final snapshot = _snapshot(since);
    if (gate != null) await gate.future;
    return snapshot;
  }

  DeviceLogFetched _snapshot(int since) => (
    acct: acct,
    head: state.head,
    entries: [
      for (final e in entries)
        if (e.seq > since) e.toJson(),
    ],
  );

  /// Every append is refused while set: this phone never gets into the log.
  bool refuseAppends = false;

  /// Every append is answered as made, and is not, while set.
  bool dropAppends = false;
  String refuseWith = 'FORBIDDEN';

  /// Called as an append comes in.
  void Function()? onAppend;

  /// What a removal of these keys is refused with.
  final refusePubs = <String, String>{};

  /// No append is answered while set: it is taken all the same, or [late] keeps it, to be taken by [land].
  ({bool taken})? silent;
  DevLogEntry? late;

  Future<void> land() async => _push(late!);

  Future<DeviceLogAppendAnswer?> append(DevLogEntry entry) async {
    onAppend?.call();
    if (silent case (:final taken)) {
      taken ? await _push(entry) : late = entry;
      return null;
    }
    if (dropAppends) return (head: state.head, error: null);
    if (refuseAppends) return (head: null, error: refuseWith);
    if (refusePubs[entry.pub] case final code? when entry.op == 'remove') {
      return (head: null, error: code);
    }
    if (entry.seq != state.head.seq + 1 || entry.prev != state.head.hash) {
      return (head: state.head, error: 'STALE_HEAD');
    }
    await _push(entry);
    return (head: state.head, error: null);
  }
}

class _Api extends FakeApi {
  _Api(this.backend);

  final _Backend backend;

  /// The `self` every read of the log named.
  final selves = <String?>[];

  @override
  Future<DeviceLogFetched?> deviceKeys(int since, {String? self}) {
    selves.add(self);
    return backend.fetch(since);
  }

  @override
  Future<DeviceLogAppendAnswer?> appendDeviceKey(DevLogEntry entry) =>
      backend.append(entry);

  /// The acknowledgements the backend keeps ("It's mine" said on a device), as it serves them.
  final acks = <Object?>[];

  /// What this phone shared.
  final posted = <DevAck>[];

  /// When each app was last seen, by key.
  final seen = <String, int>{};

  @override
  Future<Map<String, int>> deviceKeysSeen() async => {...seen};

  @override
  Future<List<Object?>?> deviceAcks(int since) async => [...acks];

  @override
  Future<bool> postDeviceAck(DevAck ack) async {
    posted.add(ack);
    acks.add(ack.toJson());
    return true;
  }
}

/// The phone's own storage, kept across "restarts". [holdDevLogRead] parks one read of the device log
/// file (after [skip] others) until the test lets it go — answering with what the file held when it
/// was asked, as a slow disk would.
class _Disk implements LocalKeyValueStore {
  final values = <String, String>{};
  Completer<void>? _hold;
  Completer<void>? held;
  var _skip = 0;

  /// Writes of the device log file fail while set.
  bool failDevLogWrites = false;

  /// Reads of the device log file fail while set.
  bool failDevLogReads = false;

  /// Reads of the links fail while set.
  bool failLinkReads = false;

  /// The next read of the links waits for it.
  Completer<void>? holdLinkRead;

  void holdDevLogRead({int skip = 0}) {
    _skip = skip;
    _hold = Completer<void>();
    held = Completer<void>();
  }

  void release() => _hold?.complete();

  @override
  Future<String?> read(String key) async {
    if (failDevLogReads && key == 'viewer_e2ee_devlog') {
      throw StateError('unreadable');
    }
    final value = values[key];
    if (key == 'viewer_e2ee_devlog' && _hold != null && !held!.isCompleted) {
      if (_skip > 0) {
        _skip--;
        return value;
      }
      final hold = _hold!;
      held!.complete();
      await hold.future;
      _hold = null;
    }
    return value;
  }

  @override
  Future<void> write(String key, String value) async {
    if (failDevLogWrites && key == 'viewer_e2ee_devlog') {
      throw StateError('disk full');
    }
    values[key] = value;
  }

  @override
  Future<void> delete(String key) async => values.remove(key);
}

/// The phone's key store, on [_disk].
class _Keys extends ViewerKeyStore {
  _Keys(this._disk) : super(storage: _disk);

  final _Disk _disk;

  @override
  Future<List<MachinePeer>> peers() async {
    if (_disk.failLinkReads) throw StateError('unreadable');
    final hold = _disk.holdLinkRead;
    _disk.holdLinkRead = null;
    await hold?.future;
    return super.peers();
  }
}

/// A viewer whose key store — the phone's disk — outlives one launch.
class _Viewer extends FakeViewer {
  _Viewer(super.session, this._keys);

  final ViewerKeyStore _keys;

  @override
  ViewerKeyStore get keys => _keys;
}

/// A computer's line, which counts how often the app ended it.
class _Line extends ScriptedConn {
  int ended = 0;

  @override
  Future<void> close() async => ended++;
}

/// The pane layout's disk read, parked: the boot waits on it while the app is still `bootstrapping`.
class _GatedLayout extends PaneLayoutStore {
  _GatedLayout(this._gate) : super(storage: MemoryKeyValueStore());

  final Completer<void> _gate;

  @override
  Future<Map<String, dynamic>?> loadSwarms() async {
    await _gate.future;
    return null;
  }
}

void main() {
  late _Backend backend;
  late _Disk disk;
  late E2eeIdentity box2, box3;
  final apps = <AppNotifier>[];

  /// Each computer's line, by its id.
  final lines = <String, _Line>{};
  late Future<void> lastBoot;

  /// The phone opening, signed in, on [disk]: it registers with the log on its own.
  ///
  /// [profileId] is what the backend's `/me` says; [fresh] makes it a sign-in by hand just done (not
  /// a stored session). With a gate held, the boot is left running: the future is [lastBoot].
  Future<AppNotifier> launch({
    Completer<void>? profileGate,
    Completer<void>? machinesGate,
    Completer<void>? layoutGate,
    String? profileId,
    bool fresh = false,
    GroupSync? groupSync,
  }) async {
    final session = AuthSession(storage: MemoryKeyValueStore());
    final app = AppNotifier(
      config: AppConfig.dev,
      authSession: session,
      configStore: null,
      cliLogin: FakeSignIn(),
      peerLinks: FakeLinks(),
      viewer: _Viewer(session, _Keys(disk)),
      connectionForTest: (id) => lines[id] ??= _Line(),
      paneLayoutStore: layoutGate == null ? null : _GatedLayout(layoutGate),
      groupSync: groupSync,
    );
    final api = _Api(backend);
    app.api = api;
    if (profileId != null) {
      api.profile = {
        'user': {'id': profileId, 'email': 'pat@example.com', 'name': 'Pat'},
      };
    }
    if (profileGate != null) {
      api.onProfile = () async {
        await profileGate.future;
        return api.profile;
      };
    }
    if (machinesGate != null) {
      api.onMachines = () async {
        await machinesGate.future;
        return const [];
      };
    }
    if (fresh) await app.viewer.auth.signIn(const IssuedTokens(token: 'tok'));
    apps.add(app);
    lastBoot = app.bootstrap();
    final held =
        profileGate != null || machinesGate != null || layoutGate != null;
    if (!held) await lastBoot;
    await settle();
    // Not `expect`: [during] has a frame drawn meanwhile.
    if (!held && app.status != AppStatus.authenticated) {
      fail('not signed in: ${app.status}');
    }
    return app;
  }

  List<String> pubs(List<DevLogMember> ms) => [for (final m in ms) m.pub];

  setUp(() async {
    backend = _Backend();
    disk = _Disk();
    chatViewStore.storageForTest = MemoryKeyValueStore();
    box2 = await E2eeIdentity.fromSeed(List.filled(32, 2));
    box3 = await E2eeIdentity.fromSeed(List.filled(32, 3));
  });

  tearDown(() {
    for (final app in apps) {
      app.dispose();
    }
    apps.clear();
  });

  test(
    'a device that joins later is new, and still is after a restart',
    () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final first = await launch();
      // What was there when this phone joined is not news.
      expect(first.newDevices, isEmpty);

      await backend.add(box3, 'machine', _mid3, 'box3');
      await first.deviceLog!.refresh();
      await settle();
      expect(pubs(first.newDevices), [b64e(box3.pub)]);

      first.dispose();
      apps.remove(first);
      final second = await launch();
      expect(pubs(second.newDevices), [b64e(box3.pub)]);
    },
  );

  test(
    'a device that joined while the app was closed is new at the next opening',
    () async {
      final first = await launch();
      first.dispose();
      apps.remove(first);

      await backend.add(box3, 'machine', _mid3, 'box3');
      final second = await launch();
      expect(pubs(second.newDevices), [b64e(box3.pub)]);
    },
  );

  test('every read of the log names this phone\'s key; too many devices is said until a register lands', () async {
    await backend.add(box2, 'machine', _mid2, 'box2');
    backend
      ..refuseAppends = true
      ..refuseWith = 'TOO_MANY';
    final app = await launch();
    final me = b64e((await app.viewer.keys.identity()).pub);
    final api = app.api as _Api;
    expect(api.selves, isNotEmpty);
    expect(api.selves.toSet(), {me});
    expect(app.deviceListTooMany, isTrue);

    backend.refuseAppends = false;
    await app.deviceLog!.register();
    await settle();
    expect(backend.state.active[me], isNotNull);
    expect(app.deviceListTooMany, isFalse);
  });

  test('the computer the onboarding waited for is not new, whichever is heard first', () async {
    final app = await launch();
    await backend.add(box2, 'machine', _mid2, 'box2');
    await app.deviceLog!.refresh();
    app.welcomeMachine(_mid2);
    await settle();
    expect(app.newDevices, isEmpty);
    expect((await app.deviceLog!.list()).pending, isEmpty);

    app.welcomeMachine(_mid3);
    await backend.add(box3, 'machine', _mid3, 'box3');
    await app.deviceLog!.refresh();
    await settle();
    expect(app.newDevices, isEmpty);
    expect((await app.deviceLog!.list()).pending, isEmpty);
    // Seen on this phone alone: the person said it of neither.
    expect((app.api as _Api).posted, isEmpty);
  });

  test('signed in to another account, its first read not back yet: nothing of the last one is new', () async {
    final first = await launch();
    await backend.add(box2, 'machine', _mid2, 'box2');
    await first.deviceLog!.refresh();
    await settle();
    expect(first.newDevices, isNotEmpty);
    first.dispose();
    apps.remove(first);
    backend = _Backend('acct-2')..fetchGate = Completer<void>();
    final second = await launch(fresh: true);
    expect(second.newDevices, isEmpty);
    backend.fetchGate!.complete();
  });

  test('a list that froze before the new sign-in had read it still asks for a review', () async {
    final first = await launch();
    await backend.add(box2, 'machine', _mid2, 'box2');
    await first.deviceLog!.refresh();
    await settle();
    first.dispose();
    apps.remove(first);
    backend = _Backend('acct-2');
    await ViewerKeyStore(storage: disk).writeSignInEpoch('abc@1');
    final second = await launch();
    expect((await second.deviceLog!.list()).frozen, isNotNull);
    expect(second.deviceListNeedsReview, isTrue);
  });

  test(
    'a removal the backend only says it made: the device is still new',
    () async {
      final app = await launch();
      await backend.add(box2, 'machine', _mid2, 'box2');
      await app.deviceLog!.refresh();
      await settle();
      backend.dropAppends = true;
      expect(await app.removeDevice(b64e(box2.pub)), isNull);
      await settle();
      expect(pubs(app.newDevices), [b64e(box2.pub)]);
    },
  );

  test('"It’s mine" on one device holds across a restart', () async {
    final first = await launch();
    await backend.add(box2, 'machine', _mid2, 'box2');
    await backend.add(box3, 'machine', _mid3, 'box3');
    await first.deviceLog!.refresh();
    await settle();
    expect(pubs(first.newDevices), [b64e(box2.pub), b64e(box3.pub)]);

    first.dismissNewDevice(b64e(box2.pub));
    await settle();
    expect(pubs(first.newDevices), [b64e(box3.pub)]);

    first.dispose();
    apps.remove(first);
    final second = await launch();
    expect(pubs(second.newDevices), [b64e(box3.pub)]);
  });

  test('"It’s mine" is shared with the account; one another trusted device shared is new here no more', () async {
    final older = await E2eeIdentity.fromSeed(List.filled(32, 4));
    // On the account before this phone: a device it trusts to vouch.
    await backend.add(older, 'machine', 'd' * 32, 'older');
    final app = await launch();
    final api = app.api as _Api;
    await backend.add(box2, 'machine', _mid2, 'box2');
    await backend.add(box3, 'machine', _mid3, 'box3');
    await app.deviceLog!.refresh();
    await settle();
    expect(pubs(app.newDevices), [b64e(box2.pub), b64e(box3.pub)]);

    app.dismissNewDevice(b64e(box2.pub));
    await settle();
    expect(api.posted.map((a) => a.pub), [b64e(box2.pub)]);

    api.acks.add(
      (await signDevAck(
        DevAck(
          v: 1,
          acct: _acct,
          pub: b64e(box3.pub),
          addSeq: backend.state.active[b64e(box3.pub)]!.seq,
          signer: b64e(older.pub),
          at: 9000,
        ),
        older,
      )).toJson(),
    );
    await app.deviceLog!.refresh();
    await settle();
    expect(app.newDevices, isEmpty);
    final row = (await app.deviceListing()).members.firstWhere(
      (r) => r.member.pub == b64e(box3.pub),
    );
    expect(row.confirmed?.label, 'older');
    expect(api.posted, hasLength(1));
  });

  test('signing out drops the account’s new devices with it', () async {
    final app = await launch();
    await backend.add(box2, 'machine', _mid2, 'box2');
    await backend.add(box3, 'machine', _mid3, 'box3');
    await app.deviceLog!.refresh();
    await settle();
    expect(app.newDevices, isNotEmpty);

    await app.logout();
    await settle();
    expect(app.newDevices, isEmpty);
  });

  test(
    'a session lost at runtime drops the new devices and a read in flight',
    () async {
      final app = await launch();
      await backend.add(box2, 'machine', _mid2, 'box2');
      await app.deviceLog!.refresh();
      await settle();
      expect(app.newDevices, isNotEmpty);

      disk.holdDevLogRead();
      unawaited(app.deviceLog!.dismiss(pub: 'nobody'));
      await disk.held!.future;
      app.authFailureForTest('gone');
      expect(app.newDevices, isEmpty);
      disk.release();
      await settle();
      expect(app.newDevices, isEmpty);
    },
  );

  group('a fork suspended a new key', () {
    Future<AppNotifier> forked() async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final app = await launch();
      await backend.add(box3, 'machine', _mid3, 'box3');
      await app.deviceLog!.refresh();
      await settle();
      final other = _Backend();
      await other.add(box2, 'machine', _mid2, 'box2');
      await other.add(
        await E2eeIdentity.fromSeed(List.filled(32, 9)),
        'viewer',
        '',
        'evil',
      );
      await other.add(box3, 'machine', _mid3, 'box3');
      await app.deviceLog!.heard(b64e(box2.pub), {
        'head': other.state.head.toJson(),
        'hashes': [
          for (var i = 0; i < other.state.hashes.length; i++)
            {'seq': i + 1, 'hash': other.state.hashes[i]},
        ],
      });
      await settle();
      expect(await app.deviceLog!.suspendedPubs(), {b64e(box3.pub)});
      return app;
    }

    test('"Mine" where no suspension was shown does not lift it', () async {
      final app = await forked();
      app.dismissNewDevice(b64e(box3.pub));
      await settle();
      expect(await app.deviceLog!.suspendedPubs(), {b64e(box3.pub)});
    });

    test('the detail page\'s "Mine" does', () async {
      final app = await forked();
      app.dismissNewDevice(b64e(box3.pub), liftSuspension: true);
      await settle();
      expect(await app.deviceLog!.suspendedPubs(), isEmpty);
    });
  });

  test('a read of the account that signed out says nothing is new', () async {
    final app = await launch();
    await app.logout();
    await settle();
    await backend.add(box3, 'machine', _mid3, 'box3');
    await app.deviceLog!.refresh();
    await settle();
    expect(app.newDevices, isEmpty);
  });

  test(
    'a read in flight when the session is lost says nothing is new',
    () async {
      final app = await launch();
      await backend.add(box3, 'machine', _mid3, 'box3');
      backend.fetchGate = Completer<void>();
      unawaited(app.deviceLog!.refresh());
      await settle();
      app.authFailureForTest('gone');
      backend.fetchGate!.complete();
      await settle();
      expect(app.newDevices, isEmpty);
    },
  );

  group('while the app is still starting up', () {
    test(
      'a new device read before `authenticated` is new once it is',
      () async {
        await backend.add(box2, 'machine', _mid2, 'box2');
        final layout = Completer<void>();
        final app = await launch(layoutGate: layout);
        expect(app.status, AppStatus.bootstrapping);
        // The first read (a connection coming up) joins the log; the next one finds a new key.
        await app.deviceLog!.refresh();
        await backend.add(box3, 'machine', _mid3, 'box3');
        await app.deviceLog!.refresh();
        await settle();
        expect(app.newDevices, isEmpty);

        layout.complete();
        await lastBoot;
        await settle();
        expect(app.status, AppStatus.authenticated);
        expect(pubs(app.newDevices), [b64e(box3.pub)]);
      },
    );

    test('a key dismissed while it starts up is not new once it is up, without waiting for the next read', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final layout = Completer<void>();
      final app = await launch(layoutGate: layout);
      await app.deviceLog!.refresh();
      await backend.add(box3, 'machine', _mid3, 'box3');
      await app.deviceLog!.refresh();
      await settle();
      // By another instance over the same file, so this app is not told.
      await ViewerDeviceLog(
        keys: app.viewer.keys,
        fetch: (since) => backend.fetch(since),
        append: (e) => backend.append(e),
        label: () => 'other tab',
      ).dismiss(pubs: [b64e(box3.pub)]);
      // The log's own read after register is stuck behind the backend: only the read at the end of the start can say it.
      backend.fetchGate = Completer<void>();
      layout.complete();
      await lastBoot;
      await settle();
      expect(app.status, AppStatus.authenticated);
      expect(app.newDevices, isEmpty);
      backend.fetchGate!.complete();
    });

    test('signed out meanwhile: nothing is new', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final layout = Completer<void>();
      final app = await launch(layoutGate: layout);
      await app.deviceLog!.refresh();
      await backend.add(box3, 'machine', _mid3, 'box3');
      await app.deviceLog!.refresh();
      await settle();
      app.authFailureForTest('gone');
      layout.complete();
      await lastBoot;
      await settle();
      expect(app.status, AppStatus.unauthenticated);
      expect(app.newDevices, isEmpty);
    });

    test('a hand sign-in under a key the log removed is spent, not a sign-out (the id is begun once, not overwritten by register)', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final first = await launch();
      final phone = b64e((await first.viewer.keys.identity()).pub);
      expect(
        (await first.deviceLog!.list()).members.map((r) => r.member.pub),
        contains(phone),
      );
      first.dispose();
      apps.remove(first);
      await backend.removeBy(phone, box2);

      final second = await launch(fresh: true);
      expect(second.status, AppStatus.authenticated);
      final now = await second.viewer.keys.identity();
      expect(b64e(now.pub), isNot(phone));
      expect(
        (await second.deviceLog!.list()).members.map((r) => r.member.pub),
        contains(b64e(now.pub)),
      );
    });

    test('a hand sign-in\'s id is minted before the boot can read the log: a read while the pane layout loads is judged by it', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final first = await launch();
      expect((await first.deviceLog!.list()).frozen, isNull);
      first.dispose();
      apps.remove(first);

      // Another account signs in by hand on this phone. A read that lands before the boot reaches
      // `register` (a connection, the machine list) must already be that sign-in's.
      backend = _Backend('acct-2');
      await backend.add(box3, 'machine', _mid3, 'box3');
      final layout = Completer<void>();
      final second = await launch(layoutGate: layout, fresh: true);
      expect(second.status, AppStatus.bootstrapping);
      await second.deviceLog!.refresh();
      expect((await second.deviceLog!.list()).frozen?.reason, isNull);
      layout.complete();
      await lastBoot;
      await settle();
      expect((await second.deviceLog!.list()).frozen, isNull);
    });
  });

  group('the local sign-in', () {
    Map<String, dynamic> file() =>
        jsonDecode(disk.values['viewer_e2ee_devlog']!) as Map<String, dynamic>;

    test('the log registers the moment the app is authenticated, before the machine list and the profile', () async {
      final profile = Completer<void>(), machines = Completer<void>();
      await launch(profileGate: profile, machinesGate: machines);
      // Neither the machine list nor the profile has answered.
      expect(disk.values['viewer_e2ee_devlog'], isNotNull);
      expect(file()['owner'], isNotNull);
      profile.complete();
      machines.complete();
      await lastBoot;
    });

    test(
      'a stored session is adopted by the log (never a reason to start over)',
      () async {
        await launch();
        expect(file()['owner'], startsWith('adopted:'));
      },
    );

    test('a sign-in by hand keeps the profile\'s account beside its id; a stored session does not', () async {
      final first = await launch(fresh: true, profileId: _acct);
      expect(jsonDecode(disk.values['viewer_e2ee_sign_in_acct']!), {
        'epoch': disk.values['viewer_e2ee_sign_in'],
        'acct': _acct,
      });
      first.dispose();
      apps.remove(first);
      disk.values.remove('viewer_e2ee_sign_in_acct');
      await launch(profileId: _acct);
      expect(disk.values['viewer_e2ee_sign_in_acct'], isNull);
    });

    test(
      'a sign-in by hand mints the log\'s own id, not the profile\'s',
      () async {
        await launch(fresh: true, profileId: 'u1');
        expect(file()['owner'], isNot(startsWith('adopted:')));
        expect(file()['owner'], isNot('u1'));
      },
    );

    test(
      'a restored session whose profile id differs does not reset the list',
      () async {
        await backend.add(box2, 'machine', _mid2, 'box2');
        final first = await launch(profileId: 'u1');
        await backend.add(box3, 'machine', _mid3, 'box3');
        await first.deviceLog!.refresh();
        await settle();
        expect(pubs(first.newDevices), [b64e(box3.pub)]);
        final joined = file()['joinedSeq'];
        first.dispose();
        apps.remove(first);

        // The backend answers /me with another id for the same stored session: it says nothing about
        // who signed in here.
        final second = await launch(profileId: 'u2');
        expect(pubs(second.newDevices), [b64e(box3.pub)]);
        expect(file()['joinedSeq'], joined);
        final listing = await second.deviceLog!.list();
        expect(listing.frozen, isNull);
        expect(listing.pending, [b64e(box3.pub)]);
      },
    );

    test('a backend that says the account changed freezes the log; it does not start over', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final app = await launch();
      expect((await app.deviceLog!.list()).frozen, isNull);
      backend.acct = 'acct-2';
      await app.deviceLog!.refresh();
      await settle();
      final listing = await app.deviceLog!.list();
      expect(listing.frozen?.reason, 'invalid');
      expect(
        listing.members.map((r) => r.member.pub),
        contains(b64e(box2.pub)),
      );
    });
  });

  // A phone signed in first, then `harness login` on a computer: the machine is new to this phone's
  // copy of the log (or the phone to the machine's), and the refusal says nothing more than "early".
  // It is settled — the phone joins the log, reads it, dials again — before a password is asked for.
  group('a machine that refuses this phone for want of trust', () {
    Future<AppNotifier> withMachine() async {
      final app = await launch();
      (app.api as _Api).onMachines = () async => [remoteMachine(_mid2)];
      await app.refreshMachines();
      await settle();
      return app;
    }

    Future<void> until(bool Function() done) async {
      for (var i = 0; i < 500 && !done(); i++) {
        await Future<void>.delayed(const Duration(milliseconds: 10));
      }
    }

    /// The phone's own key store, whose pins it holds in memory.
    ViewerKeyStore keysOf(AppNotifier app) => app.viewer.keys;

    group('a scan is the person’s word for the key it proved:', () {
      Future<bool> isNew(AppNotifier app, E2eeIdentity key) async =>
          (await app.deviceListing()).members
              .firstWhere((r) => r.member.pub == b64e(key.pub))
              .pending;

      test(
        'scanned before this phone has read the list, it is not new after',
        () async {
          final app = await withMachine();
          await keysOf(app).pin(_mid2, box2.pub, label: 'box2');
          expect(await app.connectWithCode(_mid2, 'K7QM4XPT'), isNull);
          await settle();
          await backend.add(box2, 'machine', _mid2, 'box2');
          await app.deviceLog!.refresh();
          await settle();
          expect(await isNew(app, box2), isFalse);
        },
      );

      test('the links unreadable just then: linked all the same', () async {
        final app = await withMachine();
        disk.failLinkReads = true;
        expect(await app.connectWithCode(_mid2, 'K7QM4XPT'), isNull);
        await settle();
      });

      test('another key it has by then stays new', () async {
        final app = await withMachine();
        await backend.add(box2, 'machine', _mid2, 'box2');
        await app.deviceLog!.refresh();
        await settle();
        expect(await isNew(app, box2), isTrue);
        expect((await keysOf(app).peer(_mid2))!.byPerson, isFalse);
        expect(await app.connectWithCode(_mid2, 'K7QM4XPT'), isNull);
        await settle();
        expect(await isNew(app, box2), isTrue);
      });
    });

    group('every other computer is told at once, and one that can’t hear it at its next session:', () {
      late AppNotifier app;
      late List<String> told;
      late Set<String> silent, broken;
      final late = <String, Completer<void>>{};
      final mid4 = 'd' * 32;

      setUp(() async {
        told = [];
        late.clear();
        silent = {};
        broken = {};
        app = await launch(
          groupSync: (id, {required label}) async {
            told.add(id);
            if (late[id] case final gate?) {
              await gate.future;
              return GroupSyncOutcome(pinned: [_mid2]);
            }
            if (broken.contains(id)) throw StateError('locked');
            return silent.contains(id)
                ? GroupSyncOutcome.none
                : const GroupSyncOutcome();
          },
        );
        (app.api as _Api).onMachines = () async => [
          for (final id in [_mid2, _mid3, mid4]) remoteMachine(id),
        ];
        await app.refreshMachines();
        await settle();
        await backend.add(box3, 'machine', _mid3, 'box3');
        final other = await E2eeIdentity.fromSeed(List.filled(32, 5));
        await backend.add(other, 'machine', mid4, 'box4');
        await keysOf(app).pin(_mid3, box3.pub);
        await keysOf(app).pin(mid4, other.pub);
        // Each compared notes a moment ago.
        for (final id in [_mid3, mid4]) {
          app.connectionStatusForTest(id, ConnectionStatus.connected);
          await until(() => told.contains(id));
        }
        await settle();
        app.connectionStatusForTest(mid4, ConnectionStatus.disconnected);
        app.stateOf(mid4)!.nodeOnline = false;
        silent = {_mid3};
        told.clear();
      });

      Future<void> signInAgain({bool out = false}) async {
        if (!out) await app.logout();
        await app.viewer.auth.signIn(const IssuedTokens(token: 'tok'));
        await app.bootstrap();
        await app.refreshMachines();
        await settle();
        expect(app.machineStates, hasLength(3));
      }

      Future<void> atNextSession() async {
        await settle();
        silent = {};
        told.clear();
        app.connectionStatusForTest(_mid3, ConnectionStatus.disconnected);
        for (final id in [_mid3, mid4]) {
          app.connectionStatusForTest(id, ConnectionStatus.connected);
        }
        await settle();
        expect(told, unorderedEquals([_mid3, mid4]));
        told.clear();
        app.connectionStatusForTest(_mid3, ConnectionStatus.disconnected);
        app.connectionStatusForTest(_mid3, ConnectionStatus.connected);
        await settle();
        expect(told, isEmpty);
      }

      test(
        'of a computer linked by a scan, one that fails before the others',
        () async {
          app.connectionStatusForTest(mid4, ConnectionStatus.connected);
          await settle();
          silent = {_mid2};
          broken = {_mid3};
          told.clear();
          await keysOf(app).pin(_mid2, box2.pub, label: 'box2');
          expect(await app.connectWithCode(_mid2, 'K7QM4XPT'), isNull);
          await until(() => told.length > 2);
          expect(told, [_mid2, _mid3, mid4]);
          await settle();
          silent = {};
          broken = {};
          told.clear();
          for (final id in [_mid2, _mid3, mid4]) {
            app.connectionStatusForTest(id, ConnectionStatus.disconnected);
            app.connectionStatusForTest(id, ConnectionStatus.connected);
          }
          await settle();
          expect(told, [_mid2, _mid3]);
        },
      );

      test('of a computer linked by a scan', () async {
        await keysOf(app).pin(_mid2, box2.pub, label: 'box2');
        expect(await app.connectWithCode(_mid2, 'K7QM4XPT'), isNull);
        await until(() => told.length > 1);
        expect(told, [_mid2, _mid3]);
        await atNextSession();
      });

      for (final again in [false, true]) {
        test(
          'what an answer brought${again ? ', but not once signed in again since' : ''}',
          () async {
            final gate = late[_mid2] = Completer<void>();
            app.connectionStatusForTest(_mid2, ConnectionStatus.connected);
            await until(() => told.isNotEmpty);
            expect(told, [_mid2]);
            told.clear();
            late.clear();
            if (again) {
              await signInAgain();
            }
            gate.complete();
            await settle();
            expect(told, again ? isEmpty : [_mid3]);
          },
        );
      }

      test(
        'signed out as one is asked, then in again: its next session asks',
        () async {
          disk.holdDevLogRead();
          app.connectionStatusForTest(_mid2, ConnectionStatus.connected);
          await disk.held!.future;
          await app.logout();
          disk.release();
          await settle();
          await signInAgain(out: true);
          told.clear();
          app.connectionStatusForTest(_mid2, ConnectionStatus.connected);
          await settle();
          expect(told, contains(_mid2));
        },
      );

      test('signed in again before the others are told: none is', () async {
        await keysOf(app).pin(_mid2, box2.pub, label: 'box2');
        final gate = late[_mid2] = Completer<void>();
        expect(await app.connectWithCode(_mid2, 'K7QM4XPT'), isNull);
        await until(() => told.isNotEmpty);
        await settle();
        final hold = disk.holdLinkRead = Completer<void>();
        gate.complete();
        await until(() => disk.holdLinkRead == null);
        late.clear();
        await signInAgain();
        told.clear();
        hold.complete();
        await settle();
        expect(told, isEmpty);
      });

      test(
        'signed in again while one is told: the ones after it are not',
        () async {
          app.stateOf(mid4)!.nodeOnline = true;
          await keysOf(app).pin(_mid2, box2.pub, label: 'box2');
          final gate = late[_mid3] = Completer<void>();
          expect(await app.connectWithCode(_mid2, 'K7QM4XPT'), isNull);
          await until(() => told.length > 1);
          expect(told, [_mid2, _mid3]);
          late.clear();
          await signInAgain();
          told.clear();
          gate.complete();
          await settle();
          expect(told, isEmpty);
        },
      );

      test('of an app removed here that is the person’s after all', () async {
        final tablet = await E2eeIdentity.fromSeed(List.filled(32, 6));
        final pub = b64e(tablet.pub);
        await backend.add(tablet, 'viewer', '', 'Tablet');
        await app.deviceLog!.refresh();
        await settle();
        final at = DateTime.now().millisecondsSinceEpoch;
        await changeRoster(
          keysOf(app),
          (stored) => GroupRoster(
            [
              for (final m in stored.members)
                if (m.pub != pub) m,
            ],
            [GroupTombstone(pub, at - 2, again: at - 1)],
          ),
        );
        await app.deviceLog!.refresh();
        await settle();
        told.clear();
        app.dismissNewDevice(pub);
        await until(() => told.isNotEmpty);
        expect(told, [_mid3]);
        expect(
          (await readRoster(keysOf(app))).members.map((m) => m.pub),
          contains(pub),
        );
        await atNextSession();
      });
    });

    test(
      'the log names it: pinned and dialled again, no password asked',
      () async {
        final app = await withMachine();
        final keys = keysOf(app);
        await backend.add(box2, 'machine', _mid2, 'box2');
        expect(
          await keys.peer(_mid2),
          isNull,
          reason: 'the phone has not read the log since',
        );
        final redialled = <String>[];
        app.onRedialForTest = redialled.add;

        app.localFailureForTest(_mid2, 4404, 'NO_PEER_LINK');
        expect(
          app.stateOf(_mid2)!.needsLink,
          isFalse,
          reason: 'still connecting while it is settled',
        );
        app.connectionStatusForTest(_mid2, ConnectionStatus.disconnected);
        expect(
          app.stateOf(_mid2)!.connectionStatus,
          ConnectionStatus.connecting,
        );
        await until(() => redialled.isNotEmpty);

        expect(redialled, [_mid2]);
        expect(app.stateOf(_mid2)!.needsLink, isFalse);
        expect(await keys.peer(_mid2), isNotNull);
      },
    );

    test(
      'a key that lands while it is settled ends the wait at once',
      () async {
        final app = await withMachine()
          ..trustSettleRound = const Duration(seconds: 30);
        final redialled = <String>[];
        app.onRedialForTest = redialled.add;
        app.localFailureForTest(_mid2, 4404, 'NO_PEER_LINK');
        await settle();
        await backend.add(box2, 'machine', _mid2, 'box2');
        await app.deviceLog!.refresh(); // a `device_keys_changed`
        await until(() => redialled.isNotEmpty);
        expect(redialled, [_mid2]);
        expect(app.stateOf(_mid2)!.needsLink, isFalse);
      },
    );

    test('denied once, then let in: never asks for a password', () async {
      final app = await withMachine()
        ..trustDeniedWait = const Duration(milliseconds: 10);
      await keysOf(app).pin(_mid2, box2.pub, label: 'box2');
      final redialled = <String>[];
      app.onRedialForTest = redialled.add;

      app.localFailureForTest(_mid2, 4404, 'E2E_DENIED');
      await until(() => redialled.isNotEmpty);
      await settle();

      expect(redialled, [_mid2]);
      expect(app.stateOf(_mid2)!.needsLink, isFalse);
      expect(
        app.stateOf(_mid2)!.agentLoadStatus,
        isNot(AgentLoadStatus.needsLink),
      );
    });

    test('still refused after the grace: the password it is', () async {
      final app = await withMachine()
        ..trustSettleRound = const Duration(milliseconds: 20);
      var redials = 0;
      // Each dial again is refused again: nothing names this machine.
      app.onRedialForTest = (id) {
        redials++;
        scheduleMicrotask(
          () => app.localFailureForTest(id, 4404, 'NO_PEER_LINK'),
        );
      };

      app.localFailureForTest(_mid2, 4404, 'NO_PEER_LINK');
      await until(() => app.stateOf(_mid2)!.needsLink);

      expect(app.stateOf(_mid2)!.needsLink, isTrue);
      expect(app.stateOf(_mid2)!.agentLoadStatus, AgentLoadStatus.needsLink);
      expect(redials, 2, reason: 'two rounds, then the password');
      expect(app.deviceListNeedsReview, isFalse);
    });

    /// box2 was taken out by a device still new here.
    Future<void> takenOut(AppNotifier app) async {
      final other = await E2eeIdentity.fromSeed(List.filled(32, 8));
      await backend.add(box2, 'machine', _mid2, 'box2');
      await app.deviceLog!.refresh();
      await backend.add(other, 'viewer', '', 'other');
      await backend.removeBy(b64e(box2.pub), other);
    }

    test(
      'set up again: its page asks for a link at once, over a restart too',
      () async {
        final again = await E2eeIdentity.fromSeed(List.filled(32, 9));
        var app = await withMachine();
        await takenOut(app);
        await backend.add(again, 'machine', _mid2, 'box2');
        final redialled = <String>[];
        for (var opened = 0; opened < 2; opened++) {
          if (opened > 0) {
            app.dispose();
            apps.remove(app);
            app = await withMachine();
          }
          app.onRedialForTest = redialled.add;
          app.localFailureForTest(_mid2, 4404, 'NO_PEER_LINK');
          await until(() => app.stateOf(_mid2)!.linkAsk != null);
          final machine = app.stateOf(_mid2)!;
          expect(machine.linkAsk, LinkAsk.setUpAgain);
          expect(machine.needsLink, isTrue);
          expect(machine.awaitingKey, isFalse);
          expect(redialled, isEmpty);
          expect(await keysOf(app).peer(_mid2), isNull);
        }
        app.connectionStatusForTest(_mid2, ConnectionStatus.connected);
        expect(app.stateOf(_mid2)!.linkAsk, isNull);
      },
    );

    test('taken out, then set up again: its page says each in turn', () async {
      final again = await E2eeIdentity.fromSeed(List.filled(32, 9));
      final app = await withMachine()
        ..trustSettleRound = const Duration(milliseconds: 20);
      await takenOut(app);
      await app.deviceLog!.refresh();
      app.onRedialForTest = (id) => scheduleMicrotask(
        () => app.localFailureForTest(id, 4404, 'NO_PEER_LINK'),
      );
      app.localFailureForTest(_mid2, 4404, 'NO_PEER_LINK');
      await until(() => app.stateOf(_mid2)!.linkAsk != null);
      expect(app.stateOf(_mid2)!.linkAsk, LinkAsk.removed);
      app.onRedialForTest = null;
      await backend.add(again, 'machine', _mid2, 'box2');
      await app.deviceLog!.refresh();
      await until(() => app.stateOf(_mid2)!.linkAsk == LinkAsk.setUpAgain);
      expect(app.stateOf(_mid2)!.linkAsk, LinkAsk.setUpAgain);
      expect(app.stateOf(_mid2)!.awaitingKey, isFalse);
    });

    test('the list unreadable once while a refusal is settled: the link is asked all the same', () async {
      final app = await withMachine()
        ..trustSettleRound = const Duration(milliseconds: 20);
      app.onRedialForTest = (id) => scheduleMicrotask(
        () => app.localFailureForTest(id, 4404, 'NO_PEER_LINK'),
      );
      disk.failDevLogReads = true;
      app.localFailureForTest(_mid2, 4404, 'NO_PEER_LINK');
      await until(() => app.stateOf(_mid2)!.needsLink);
      disk.failDevLogReads = false;
      expect(app.stateOf(_mid2)!.needsLink, isTrue);
    });

    test(
      'no room for it on the account: its page says so, till there is',
      () async {
        final app = await withMachine()
          ..trustSettleRound = const Duration(milliseconds: 20);
        // The account holds all the devices it can, and this computer is not among them.
        Future<void> hold(int devices) async {
          final file = Map<String, Object?>.from(
            await keysOf(app).deviceLog() as Map,
          );
          final state = DevLogState.fromJson(file['state'])!;
          state.active.removeWhere((_, m) => m.label.startsWith('device '));
          for (var i = 0; state.active.length < devices; i++) {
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
          file['state'] = state.toJson();
          await keysOf(app).writeDeviceLog(file);
        }

        await app.deviceLog!.refresh();
        await hold(256);
        app.localFailureForTest(_mid2, 4404, 'NO_PEER_LINK');
        await until(() => app.stateOf(_mid2)!.linkAsk != null);
        expect(app.stateOf(_mid2)!.linkAsk, LinkAsk.noRoom);
        expect(app.stateOf(_mid2)!.awaitingKey, isFalse);

        await hold(200);
        await backend.add(box3, 'machine', _mid3, 'box3');
        await app.deviceLog!.refresh();
        await until(() => app.stateOf(_mid2)!.linkAsk == null);
        expect(app.stateOf(_mid2)!.linkAsk, isNull);
      },
    );

    test('every place taken by the person\'s own links: its page says so, till one is unlinked', () async {
      final app = await withMachine()
        ..trustSettleRound = const Duration(milliseconds: 20);
      await app.deviceLog!.refresh();
      String idOf(int i) => i.toRadixString(16).padLeft(32, '0');
      for (var i = 0; i < 256; i++) {
        await keysOf(app).pin(idOf(i), [201, i, ...List.filled(30, 7)]);
      }
      app.localFailureForTest(_mid2, 4404, 'NO_PEER_LINK');
      await until(() => app.stateOf(_mid2)!.linkAsk != null);
      expect(app.stateOf(_mid2)!.linkAsk, LinkAsk.noRoom);

      // The fake link's own part of an unlink.
      await keysOf(app).unlink(idOf(0));
      expect(await app.unlinkMachine(idOf(0)), isNull);
      await until(() => app.stateOf(_mid2)!.linkAsk == null);
      expect(app.stateOf(_mid2)!.linkAsk, isNull);
    });

    test('no key held, refused as untrusted: nothing says it doesn\'t know this phone', () async {
      final app = await withMachine()
        ..trustSettleRound = const Duration(milliseconds: 20);
      app.onRedialForTest = (id) => scheduleMicrotask(
        () => app.localFailureForTest(id, 4404, 'NO_PEER_LINK'),
      );
      await keysOf(app).pin(_mid2, box2.pub, label: 'box2');
      app.localFailureForTest(_mid2, 4404, 'NO_PEER_LINK');
      await until(() => app.stateOf(_mid2)!.needsLink);
      await settle();
      expect(app.stateOf(_mid2)!.linkAsk, isNull);
    });

    test('its last key taken out by a new device, then set up again: held back, and by whom', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final app = await withMachine()
        ..trustSettleRound = const Duration(milliseconds: 20);
      await backend.add(box3, 'viewer', '', 'Phone');
      await backend.removeBy(b64e(box2.pub), box3);
      final again = await E2eeIdentity.fromSeed(List.filled(32, 4));
      await backend.add(again, 'machine', _mid2, 'box2');
      await app.deviceLog!.refresh();
      app.localFailureForTest(_mid2, 4404, 'NO_PEER_LINK');
      final machine = app.stateOf(_mid2)!;
      await until(() => machine.waitingRow != null);
      expect(machine.linkAsk, LinkAsk.setUpAgain);
      expect(machine.waitingRow!.heldBy, 'Phone');
      expect(machine.waitingRow!.otherKey, isFalse);

      app.connectionStatusForTest(_mid2, ConnectionStatus.connected);
      expect(machine.waitingRow, isNull);
    });

    test('held back by a new device: It\'s mine on that one says so and opens nothing, its scanned code does', () async {
      await backend.add(box2, 'machine', _mid2, 'box2');
      final app = await withMachine()
        ..trustSettleRound = const Duration(milliseconds: 20);
      await backend.add(box3, 'viewer', '', 'Phone');
      await backend.removeBy(b64e(box2.pub), box3);
      final again = await E2eeIdentity.fromSeed(List.filled(32, 4));
      await backend.add(again, 'machine', _mid2, 'box2');
      await app.deviceLog!.refresh();
      app.localFailureForTest(_mid2, 4404, 'NO_PEER_LINK');
      final machine = app.stateOf(_mid2)!;
      await until(() => machine.waitingRow != null);
      expect(machine.waitingRow!.heldByKnown, isFalse);

      app.dismissNewDevice(b64e(box3.pub));
      await until(() => machine.waitingRow?.heldByKnown ?? false);
      expect(machine.waitingRow!.heldByKnown, isTrue);
      expect(machine.linkAsk, LinkAsk.setUpAgain);
      expect(machine.needsLink, isTrue);

      // What a scan leaves on the phone: the key the computer proved.
      await keysOf(app).pin(_mid2, again.pub, label: 'box2');
      expect(await app.connectWithCode(_mid2, 'K7QM4XPT'), isNull);
      expect(machine.needsLink, isFalse);
      await app.deviceLog!.refresh();
      final row = (await app.deviceListing()).members.firstWhere(
        (r) => r.member.pub == b64e(again.pub),
      );
      expect(row.waits, isFalse);
    });

    test(
      'linked with another key than the list\'s, and refused: held back',
      () async {
        await backend.add(box2, 'machine', _mid2, 'box2');
        final app = await withMachine();
        await keysOf(app).pin(_mid2, box3.pub);
        app.onRedialForTest = (id) => scheduleMicrotask(
          () => app.localFailureForTest(id, 4404, 'E2EE_WELCOME_INVALID'),
        );
        // The list marks it as new once it waits, which has it dialled again.
        await app.deviceListing();
        await settle();
        app.localFailureForTest(_mid2, 4404, 'E2EE_WELCOME_INVALID');
        final machine = app.stateOf(_mid2)!;
        await until(() => machine.linkAsk != null);
        expect(machine.linkAsk, LinkAsk.setUpAgain);
        expect(machine.waitingRow!.otherKey, isTrue);
      },
    );

    group('Try again:', () {
      Future<AppNotifier> refused() async {
        final app = await withMachine()
          ..trustSettleRound = const Duration(milliseconds: 20)
          ..trustDeniedWait = const Duration(milliseconds: 10);
        await keysOf(app).pin(_mid2, box2.pub, label: 'box2');
        app.onRedialForTest = (id) => scheduleMicrotask(
          () => app.localFailureForTest(id, 4404, 'E2E_DENIED'),
        );
        app.localFailureForTest(_mid2, 4404, 'E2E_DENIED');
        await until(() => app.stateOf(_mid2)!.linkAsk != null);
        return app;
      }

      test(
        'refused again: over then, and its page never left or changed',
        () async {
          final app = await refused();
          final machine = app.stateOf(_mid2)!;
          var dials = 0;
          final said = <(bool, LinkAsk?)>{};
          app.onRedialForTest = (id) {
            dials++;
            scheduleMicrotask(
              () => app.localFailureForTest(id, 4404, 'E2E_DENIED'),
            );
          };
          app.addListener(() => said.add((machine.needsLink, machine.linkAsk)));
          await app.retryLink(_mid2);
          await settle();
          expect(dials, greaterThan(0));
          expect(said, {(true, LinkAsk.refused)});
        },
      );

      test('let in: over then', () async {
        final app = await refused();
        app.onRedialForTest = (id) => scheduleMicrotask(
          () => app.connectionStatusForTest(id, ConnectionStatus.connected),
        );
        await app.retryLink(_mid2);
        expect(app.stateOf(_mid2)!.needsLink, isFalse);
      });

      test('signed out meanwhile: over then', () async {
        final app = await refused();
        app.onRedialForTest = (_) {};
        final retry = app.retryLink(_mid2);
        await settle();
        await app.logout();
        await retry;
      });

      test('the list is read before the dial, and a refusal is settled from the first round again', () async {
        // No key held for it: a change to the list alone does not have it dialled.
        final app = await withMachine()
          ..trustSettleRound = const Duration(milliseconds: 20);
        Future<DeviceLogListing>? listing;
        var dials = 0;
        app.onRedialForTest = (id) {
          dials++;
          listing = app.deviceListing();
          scheduleMicrotask(
            () => app.localFailureForTest(id, 4404, 'NO_PEER_LINK'),
          );
        };
        app.localFailureForTest(_mid2, 4404, 'NO_PEER_LINK');
        await until(() => app.stateOf(_mid2)!.needsLink);
        await settle();
        await backend.add(box3, 'viewer', '', 'Phone');
        dials = 0;
        app.onRedialForTest = (id) {
          dials++;
          // Only the first dial's: a round reads the list too.
          if (dials == 1) listing = app.deviceListing();
          scheduleMicrotask(
            () => app.localFailureForTest(id, 4404, 'NO_PEER_LINK'),
          );
        };
        await app.retryLink(_mid2);
        expect(
          (await listing!).members.map((r) => r.member.pub),
          contains(b64e(box3.pub)),
        );
        // Its own dial, then one for each round.
        expect(dials, 3);
      });
    });

    group('unlinked on this phone:', () {
      /// box2 linked, then unlinked here; refused from then on for want of a link.
      Future<AppNotifier> unlinked({bool listed = true}) async {
        if (listed) await backend.add(box2, 'machine', _mid2, 'box2');
        final app = await withMachine()
          ..trustSettleRound = const Duration(milliseconds: 20);
        if (!listed) await keysOf(app).pin(_mid2, box2.pub);
        expect(await keysOf(app).peer(_mid2), isNotNull);
        app.onRedialForTest = (id) => scheduleMicrotask(
          () => app.localFailureForTest(id, 4404, 'NO_PEER_LINK'),
        );
        // The fake link's own part of an unlink.
        await keysOf(app).unlink(_mid2);
        expect(await app.unlinkMachine(_mid2), isNull);
        return app;
      }

      for (final listed in [true, false]) {
        test(
          '${listed ? 'on the list' : 'linked by code, not on the list'}: its page says so at once, and trying again links nothing',
          () async {
            final app = await unlinked(listed: listed);
            final machine = app.stateOf(_mid2)!;
            expect(machine.linkAsk, LinkAsk.notLinked);
            await app.retryLink(_mid2);
            await settle();
            expect(await keysOf(app).peer(_mid2), isNull);
            expect(machine.needsLink, isTrue);
            expect(machine.linkAsk, LinkAsk.notLinked);
            expect(machine.awaitingKey, isFalse);
          },
        );
      }

      test('then taken out of the account: that is what it says', () async {
        await backend.add(box3, 'machine', _mid3, 'box3');
        final app = await unlinked();
        await backend.removeBy(b64e(box2.pub), box3);
        await app.deviceLog!.refresh();
        await until(() => app.stateOf(_mid2)!.linkAsk == LinkAsk.removed);
        expect(app.stateOf(_mid2)!.linkAsk, LinkAsk.removed);
      });

      test(
        'no room on the account to link it again: that comes first',
        () async {
          final app = await withMachine();
          await keysOf(app).pin(_mid2, box2.pub);
          await app.deviceLog!.refresh();
          for (var i = 0; i < 256; i++) {
            await keysOf(app).pin(i.toRadixString(16).padLeft(32, '0'), [
              201,
              i,
              ...List.filled(30, 7),
            ]);
          }
          await keysOf(app).unlink(_mid2);
          expect(await app.unlinkMachine(_mid2), isNull);
          expect(app.stateOf(_mid2)!.linkAsk, LinkAsk.noRoom);
        },
      );
    });

    for (final (reason, ask) in [
      ('E2E_DENIED', LinkAsk.refused),
      ('E2EE_WELCOME_INVALID', LinkAsk.otherCode),
    ]) {
      test('refused with its key held ($reason): its page says so', () async {
        final app = await withMachine()
          ..trustSettleRound = const Duration(milliseconds: 20)
          ..trustDeniedWait = const Duration(milliseconds: 10);
        await keysOf(app).pin(_mid2, box2.pub, label: 'box2');
        app.onRedialForTest = (id) =>
            scheduleMicrotask(() => app.localFailureForTest(id, 4404, reason));
        app.localFailureForTest(_mid2, 4404, reason);
        await until(() => app.stateOf(_mid2)!.linkAsk != null);
        expect(app.stateOf(_mid2)!.linkAsk, ask);
      });
    }

    test('a frozen log settles nothing: the password at once, and the list asks for a review', () async {
      backend.refuseAppends =
          true; // this phone is not in it, and cannot get in while it is frozen
      final app = await withMachine();
      final keys = keysOf(app);
      final file = Map<String, Object?>.from(await keys.deviceLog() as Map);
      file['frozen'] = {
        'reason': 'fork',
        'at': 1,
        'lastGoodHead': backend.state.head.toJson(),
      };
      await keys.writeDeviceLog(file);
      final redialled = <String>[];
      app.onRedialForTest = redialled.add;

      app.localFailureForTest(_mid2, 4404, 'NO_PEER_LINK');
      await until(
        () => app.stateOf(_mid2)!.needsLink && app.deviceListNeedsReview,
      );

      expect(app.stateOf(_mid2)!.needsLink, isTrue);
      expect(app.deviceListNeedsReview, isTrue);
      expect(redialled, isEmpty);

      await app.logout();
      expect(
        app.deviceListNeedsReview,
        isFalse,
        reason: 'the next sign-in may be another account',
      );
    });
  });

  group('a phone that hears no machine', () {
    test('reads the machine list again on its own, and on coming back, until a machine connects', () async {
      final app = await launch();
      final api = app.api as _Api;
      api.onMachines = () async => [remoteMachine(_mid2)];
      app.handleAppPaused();
      app.deafMachineListInterval = const Duration(milliseconds: 40);

      // Back in front (the person was signing in their computer): asked at once, then now and then.
      var before = api.machineFetches;
      app.handleAppResumed();
      await settle();
      expect(api.machineFetches, greaterThan(before));
      before = api.machineFetches;
      await Future<void>.delayed(const Duration(milliseconds: 130));
      await settle();
      expect(api.machineFetches, greaterThan(before));

      // In a pocket: not asked at all.
      app.handleAppPaused();
      await settle();
      before = api.machineFetches;
      await Future<void>.delayed(const Duration(milliseconds: 130));
      expect(api.machineFetches, before);

      // A machine connected: its pushes say what changes.
      app.handleAppResumed();
      await settle();
      app.connectionStatusForTest(_mid2, ConnectionStatus.connected);
      await settle();
      before = api.machineFetches;
      await Future<void>.delayed(const Duration(milliseconds: 130));
      await settle();
      expect(api.machineFetches, before);
    });

    test('a `machines_changed` push reads the list again', () async {
      final app = await launch();
      final api = app.api as _Api;
      api.onMachines = () async => [remoteMachine(_mid2)];
      await app.refreshMachines();
      await settle();
      final before = api.machineFetches;
      await app.handleMachineEventForTest(_mid2, {
        'type': 'machines_changed',
        'payload': {'reason': 'created'},
      });
      await settle();
      expect(api.machineFetches, before + 1);
    });
  });

  // #6276: nothing about the account's devices is said over the app. Your devices and its History have it.
  group('on screen', () {
    /// What the app has under way lands, then is drawn: a tap's own steps run in the test's time, the
    /// log's in real time, so each gets its turn.
    Future<void> turn(WidgetTester tester) async {
      for (var i = 0; i < 12; i++) {
        await tester.runAsync(settle);
        await tester.pump(const Duration(milliseconds: 50));
      }
    }

    /// [work] done in real time while the app's own steps go on: it may wait for one of them.
    Future<T> during<T>(WidgetTester tester, Future<T> Function() work) async {
      Future<T>? done;
      var ended = false;
      await tester.runAsync(() async {
        done = work().whenComplete(() => ended = true);
      });
      for (var i = 0; i < 40 && !ended; i++) {
        await turn(tester);
      }
      expect(ended, isTrue, reason: 'the work ends');
      return done!;
    }

    /// The app opened on this phone, anew when [from] is the one that was open.
    Future<AppNotifier> open(
      WidgetTester tester, {
      AppNotifier? from,
      VoiceInputController Function()? voice,
    }) async {
      await tester.pumpWidget(const SizedBox());
      final app = await during(tester, () async {
        if (from != null) {
          from.dispose();
          apps.remove(from);
        }
        return launch();
      });
      await tester.pumpWidget(
        MaterialApp(
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(context)
                .copyWith(padding: const EdgeInsets.only(top: 50)),
            child: child!,
          ),
          home: voice == null
              ? PhoneShell(notifier: app)
              : VoiceInputScope(
                  create: voice,
                  child: PhoneShell(notifier: app),
                ),
        ),
      );
      await turn(tester);
      return app;
    }

    /// The agent whose page is on screen.
    String onScreen(WidgetTester tester) => tester
        .widgetList<TerminalPage>(find.byType(TerminalPage))
        .singleWhere((page) => page.isActive)
        .agentId;

    /// The backend does [steps], and the app reads the list.
    Future<void> then(
      WidgetTester tester,
      AppNotifier app,
      Future<void> Function() steps,
    ) async {
      await during(tester, () async {
        await steps();
        await app.deviceLog!.refresh();
      });
      await turn(tester);
    }

    Future<void> tap(WidgetTester tester, Finder what) async {
      await tester.ensureVisible(what);
      await tester.pump();
      await tester.tap(what);
      await turn(tester);
    }

    /// Remove, and its question's yes: done once the page has gone, the list read before and after.
    Future<void> removeOpen(WidgetTester tester) async {
      await tap(tester, find.byKey(const Key('device-detail-remove')));
      await tap(tester, find.widgetWithText(FilledButton, 'Remove'));
      final page = find.byType(DeviceDetailPage);
      for (var i = 0; i < 40 && page.evaluate().isNotEmpty; i++) {
        await turn(tester);
      }
      expect(page, findsNothing);
    }

    /// No word of any device over the home screen, which has the whole of the screen.
    void expectQuiet(WidgetTester tester) {
      for (final word in [
        'box2',
        'box3',
        'evil',
        'evice',
        'Review',
        'Got it',
      ]) {
        expect(find.textContaining(word), findsNothing, reason: word);
      }
      expect(
        MediaQuery.paddingOf(tester.element(find.byType(AgentHome))).top,
        50,
      );
    }

    /// Settings ▸ Your devices, over the home screen.
    Future<void> openDevices(WidgetTester tester, AppNotifier app) async {
      unawaited(
        Navigator.of(tester.element(find.byType(AgentHome))).push(
          MaterialPageRoute<void>(builder: (_) => DevicesPage(notifier: app)),
        ),
      );
      await turn(tester);
    }

    Future<void> openHistory(WidgetTester tester, AppNotifier app) async {
      await openDevices(tester, app);
      final row = find.byKey(const Key('account-devices-history'));
      await tester.scrollUntilVisible(
        row,
        100,
        scrollable: find
            .descendant(
              of: find.byType(DevicesPage),
              matching: find.byType(Scrollable),
            )
            .first,
      );
      await tap(tester, row);
      expect(find.text('Device history'), findsOneWidget);
    }

    /// The History's row that says [sentence], and [text] in it.
    Finder inRow(String sentence, String text) => find.descendant(
      of: find
          .ancestor(of: find.text(sentence), matching: find.byType(InkWell))
          .first,
      matching: find.text(text),
    );
    List<String> marks(String sentence) => [
      for (final text in const [
        'Removed by a new device',
        'Left before you looked',
        'Review',
        'Got it',
      ])
        if (inRow(sentence, text).evaluate().isNotEmpty) text,
    ];

    void expectNoMarks(String a, String b) =>
        expect([...marks(a), ...marks(b)], isEmpty);

    Finder rowOf(E2eeIdentity id) =>
        find.byKey(ValueKey('account-device-${b64e(id.pub)}'));
    bool isNew(E2eeIdentity id) => find
        .descendant(of: rowOf(id), matching: find.text('New'))
        .evaluate()
        .isNotEmpty;

    testWidgets(
      'a new device: nothing over the app; New on its row over visits and a restart, until It’s mine',
      (tester) async {
        final first = await open(tester);
        await then(tester, first, () async {
          await backend.add(box2, 'machine', _mid2, 'box2');
          await backend.add(box3, 'machine', _mid3, 'box3');
        });
        expectQuiet(tester);
        await openDevices(tester, first);
        expect((isNew(box2), isNew(box3)), (true, true));

        final second = await open(tester, from: first);
        expectQuiet(tester);
        await openDevices(tester, second);
        expect((isNew(box2), isNew(box3)), (true, true));
        await tap(tester, rowOf(box2));
        await tap(tester, find.byKey(const Key('device-detail-mine')));
        expect((isNew(box2), isNew(box3)), (false, true));

        final third = await open(tester, from: second);
        await openDevices(tester, third);
        expect((isNew(box2), isNew(box3)), (false, true));
      },
    );

    /// What went to each agent's terminal.
    final sent = <(String, String, Map<String, dynamic>)>[];

    TerminalSession terminalOf(String machineId, String agentId) {
      final session = TerminalSession(
        machineId: machineId,
        agentId: agentId,
        agentName: agentId,
        engineId: 'claude',
        send: (type, payload) async {
          sent.add((agentId, type, payload));
          return true;
        },
        sendBinary: (_) async {
          sent.add((agentId, 'bytes', const {}));
          return true;
        },
      )..status = TerminalSessionStatus.controlling;
      session.streamId = 's';
      return session;
    }

    /// Two computers, each with an agent, and box2's open on the screen as [chat] or its terminal.
    Future<(AppNotifier, Map<String, _Line>, TerminalSession)> withAgents(
      WidgetTester tester, {
      required bool chat,
      VoiceInputController Function()? voice,
    }) async {
      const microphone = MethodChannel('com.llfbandit.record/messages');
      final messenger = tester.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(microphone, (_) async => null);
      addTearDown(() => messenger.setMockMethodCallHandler(microphone, null));
      await during(tester, () async {
        await backend.add(box2, 'machine', _mid2, 'box2');
        await backend.add(box3, 'machine', _mid3, 'box3');
      });
      lines.clear();
      sent.clear();
      final app = await open(tester, voice: voice);
      await chatViewStore.setShowsChat(_mid2, 'a2', chat);
      final all = [
        remoteMachine(_mid2, name: 'box2'),
        remoteMachine(_mid3, name: 'box3'),
      ];
      (app.api as _Api).onMachines = () async => all;
      app.machines = all;
      late TerminalSession shown;
      for (final (machine, agent) in [(all[0], 'a2'), (all[1], 'a3')]) {
        app.machineStates[machine.machineId] = MachineState(machine)
          ..nodeOnline = true
          ..connectionStatus = ConnectionStatus.connected
          ..agentLoadStatus = AgentLoadStatus.loaded
          ..agents = [Agent.fromJson(agentJson(agent, sessionId: 's-$agent'))];
        final session = terminalOf(machine.machineId, agent);
        app.adoptSessionForTest(session);
        if (agent == 'a2') shown = session;
      }
      app.notifyListeners();
      tester
          .widget<PhoneShellScope>(find.byType(PhoneShellScope))
          .onOpenAgent(_mid2, 'a2');
      await turn(tester);
      expect(onScreen(tester), 'a2');
      return (app, lines, shown);
    }

    const removed = 'box2 was removed from your account.';

    for (final chat in [true, false]) {
      final face = chat ? 'chat' : 'terminal';
      for (final (how, by) in [
        ('by a known device', () => box3),
        ('by itself', () => box2),
      ]) {
        testWidgets(
          'a computer removed $how: its open $face closes at once, and says so',
          (tester) async {
            final (app, lines, session) = await withAgents(tester, chat: chat);
            await then(
              tester,
              app,
              () => backend.removeBy(b64e(box2.pub), by()),
            );
            expect(lines[_mid2]!.ended, 1);
            expect(lines[_mid3]!.ended, 0);
            expect(session.acceptsInput, isFalse);
            expect(app.stateOf(_mid2)!.linkAsk, LinkAsk.removed);
            expect(onScreen(tester), 'a3');
            expect(find.text(removed), findsOneWidget);
            await tester.pumpWidget(const SizedBox());
            await tester.pump(const Duration(seconds: 5));
          },
        );
      }

      for (final reached in [true, false]) {
        testWidgets(
          'a computer removed here${reached ? '' : ', the account out of reach'}: its open $face closes at once',
          (tester) async {
            final (app, lines, _) = await withAgents(tester, chat: chat);
            backend
              ..refuseAppends = !reached
              ..refuseWith = 'UNAVAILABLE';
            final error = await during(
              tester,
              () => app.removeDevice(b64e(box2.pub)),
            );
            await turn(tester);
            expect(error, reached ? isNull : 'NOT_TAKEN');
            expect(lines[_mid2]!.ended, 1);
            expect(onScreen(tester), 'a3');
            expect(find.text(removed), reached ? findsOneWidget : findsNothing);
            expect(
              app.stateOf(_mid2)!.linkAsk,
              reached ? LinkAsk.removed : isNull,
            );
            await tester.pumpWidget(const SizedBox());
            await tester.pump(const Duration(seconds: 5));
          },
        );
      }
    }

    group('a computer removed as its agent is written to: the next agent gets none of it,', () {
      final box = find.descendant(
        of: find.byType(ChatComposer),
        matching: find.byType(TextField),
      );

      /// box3's agent is on screen: no keyboard, nothing in its box, and nothing sent to it.
      Future<void> expectNoneOfIt(WidgetTester tester, AppNotifier app) async {
        await turn(tester);
        await tester.pump(const Duration(seconds: 2));
        expect(onScreen(tester), 'a3');
        expect(tester.testTextInput.isVisible, isFalse);
        expect(
          FocusManager.instance.primaryFocus?.context?.widget,
          isNot(isA<EditableText>()),
        );
        final words = box.hitTestable();
        if (words.evaluate().isNotEmpty) {
          expect(tester.widget<TextField>(words).controller!.text, isEmpty);
        }
        expect(app.sentMessages.attachments(_mid3, 'a3').items, isEmpty);
        expect(find.textContaining('for box2'), findsNothing);
        expect([
          for (final (agent, type, _) in sent)
            if (agent == 'a3' &&
                (type == 'message' ||
                    type == 'bytes' ||
                    type.contains('input') ||
                    type.contains('upload')))
              type,
        ], isEmpty);
        await tester.pumpWidget(const SizedBox());
        await tester.pump(const Duration(seconds: 40));
      }

      Future<void> live(WidgetTester tester, TerminalSession session) async {
        await during(tester, () => goLive(session));
        session
          ..status = TerminalSessionStatus.controlling
          ..notifyListeners();
        await turn(tester);
      }

      /// box2 is removed, and box3's agent, now in front, has a terminal that takes what is typed.
      Future<void> remove(WidgetTester tester, AppNotifier app) async {
        await then(tester, app, () => backend.removeBy(b64e(box2.pub), box3));
        expect(onScreen(tester), 'a3');
        expect(tester.testTextInput.isVisible, isFalse);
        if (app.paneOfAgent(_mid3, 'a3') case final pane?) {
          await during(tester, () => app.closePane(pane.id));
        }
        final next = terminalOf(_mid3, 'a3');
        app.adoptSessionForTest(next);
        await live(tester, next);
        expect(app.paneOfAgent(_mid3, 'a3')?.session, same(next));
        expect(next.acceptsMessages, isTrue);
      }

      testWidgets('words in the message box', (tester) async {
        final (app, _, _) = await withAgents(tester, chat: true);
        await tester.showKeyboard(box.hitTestable());
        tester.testTextInput.enterText('for box2');
        await turn(tester);
        expect(tester.testTextInput.isVisible, isTrue);
        expect(find.text('for box2'), findsOneWidget);
        await remove(tester, app);
        await expectNoneOfIt(tester, app);
      });

      testWidgets('keys in the terminal', (tester) async {
        final (app, _, session) = await withAgents(tester, chat: false);
        await live(tester, session);
        // A tap on the prompt, at the foot of a page that is full.
        session.terminal.write('${'\r\n' * 60}prompt> ');
        await turn(tester);
        await tester.tapAt(
          tester.getBottomLeft(find.byType(TerminalView)) +
              const Offset(100, -10),
        );
        await turn(tester);
        expect(tester.testTextInput.isVisible, isTrue);
        tester.testTextInput.enterText('for box2');
        await turn(tester);
        expect(
          sent.where(
            (s) => s.$1 == 'a2' && (s.$2 == 'bytes' || s.$2.contains('input')),
          ),
          isNotEmpty,
        );
        await remove(tester, app);
        await expectNoneOfIt(tester, app);
      });

      testWidgets('a picture on its way, and the Send that waits for it', (
        tester,
      ) async {
        final (app, _, _) = await withAgents(tester, chat: true);
        final pasted = Completer<UploadEnd>();
        app.sentMessages.attach(
          _mid2,
          'a2',
          Attached.picture,
          path: '/none/photo.png',
          name: 'photo.png',
          paste: () => pasted.future,
        );
        await tester.showKeyboard(box.hitTestable());
        tester.testTextInput.enterText('for box2');
        await turn(tester);
        await tester.tap(find.byTooltip('Send').hitTestable());
        await turn(tester);
        await remove(tester, app);
        pasted.complete(UploadEnd.pasted);
        await turn(tester);
        expect([
          for (final s in sent)
            if (s.$2 == 'message') s,
        ], isEmpty);
        await expectNoneOfIt(tester, app);
      });

      for (final heard in [false, true]) {
        testWidgets(
          heard
              ? 'words spoken, and not heard yet'
              : 'words still being spoken',
          (tester) async {
            final mic = FakeVoiceRecorder();
            final stt = FakeTranscriber()..pending = Completer<String>();
            final pending = stt.pending!;
            final language = ValueNotifier('en');
            addTearDown(language.dispose);
            final (app, _, session) = await withAgents(
              tester,
              chat: false,
              voice: () => VoiceInputController(
                transcriber: stt.call,
                recorder: mic,
                language: language,
              ),
            );
            await live(tester, session);
            final button = find.byKey(const ValueKey('voice-mic'));
            await tester.tap(button.hitTestable());
            await turn(tester);
            expect(mic.recording, isTrue);
            mic.speak(800);
            if (heard) {
              await tester.tap(button.hitTestable());
              await turn(tester);
              expect(stt.calls, hasLength(1));
            }
            await remove(tester, app);
            expect(mic.recording, isFalse);
            if (heard) pending.complete('for box2');
            await turn(tester);
            expect(stt.calls, hasLength(heard ? 1 : 0));
            expect([
              for (final s in sent)
                if (s.$2 == 'message') s,
            ], isEmpty);
            await expectNoneOfIt(tester, app);
          },
        );
      }
    });

    group('a removal nobody answered for:', () {
      const asked = 'Asked to remove this key. Not confirmed yet.';
      const waits = 'Removal not confirmed yet';

      /// box2's page in Your devices, its Remove pressed, and nobody answering for it.
      Future<AppNotifier> removeBox2(
        WidgetTester tester, {
        required bool taken,
      }) async {
        final app = await open(tester);
        await then(tester, app, () async {
          await backend.add(box2, 'machine', _mid2, 'box2');
          await backend.add(box3, 'machine', _mid3, 'box3');
        });
        await openDevices(tester, app);
        await tap(tester, rowOf(box2));
        backend.silent = (taken: taken);
        await tap(tester, find.byKey(const Key('device-detail-remove')));
        await tap(tester, find.widgetWithText(FilledButton, 'Remove'));
        // The list is read again, then the page answers.
        await turn(tester);
        await turn(tester);
        return app;
      }

      Finder rowWaits() => find.descendant(
        of: rowOf(box2),
        matching: find.textContaining(waits),
      );

      testWidgets(
        'its file unreadable: Remove ends its wait and says so, and works after',
        (tester) async {
          final app = await open(tester);
          await then(tester, app, () async {
            await backend.add(box2, 'machine', _mid2, 'box2');
          });
          await openDevices(tester, app);
          await tap(tester, rowOf(box2));
          disk.failDevLogReads = true;
          await tap(tester, find.byKey(const Key('device-detail-remove')));
          await tap(tester, find.widgetWithText(FilledButton, 'Remove'));
          await turn(tester);
          expect(find.text('Removing…'), findsNothing);
          expect(
            find.text('Couldn’t remove this key. Try again.'),
            findsOneWidget,
          );
          disk.failDevLogReads = false;
          await removeOpen(tester);
          expect(rowOf(box2), findsNothing);
        },
      );

      testWidgets(
        'noted, then its file unreadable: its row says it waits once it is read',
        (tester) async {
          final app = await open(tester);
          await then(tester, app, () async {
            await backend.add(box2, 'machine', _mid2, 'box2');
          });
          await openDevices(tester, app);
          await tap(tester, rowOf(box2));
          backend
            ..refuseAppends = true
            ..refuseWith = 'STALE_HEAD'
            ..onAppend = () {
              disk.failDevLogReads = true;
              backend.onAppend = null;
            };
          await tap(tester, find.byKey(const Key('device-detail-remove')));
          await tap(tester, find.widgetWithText(FilledButton, 'Remove'));
          for (
            var i = 0;
            i < 20 && find.text('Removing…').evaluate().isNotEmpty;
            i++
          ) {
            await tester.pump(const Duration(seconds: 1));
            await turn(tester);
          }
          expect(find.text('Removing…'), findsNothing);
          expect(
            find.text('Couldn’t remove this key. Try again.'),
            findsOneWidget,
          );
          disk.failDevLogReads = false;
          Navigator.of(tester.element(find.byType(DeviceDetailPage))).pop();
          await then(
            tester,
            app,
            () => backend.add(box3, 'machine', _mid3, 'box3'),
          );
          expect(rowWaits(), findsOneWidget);
        },
      );

      testWidgets('taken: the page closes and the row is gone', (tester) async {
        await removeBox2(tester, taken: true);
        expect(find.byType(DeviceDetailPage), findsNothing);
        expect(rowOf(box2), findsNothing);
      });

      testWidgets(
        'late: the page says it is asked for, the row too, until the list has it',
        (tester) async {
          final app = await removeBox2(tester, taken: false);
          final line = find.text(asked);
          expect(line, findsOneWidget);
          expect(
            tester.widget<Text>(line).style!.color,
            Tty.of(tester.element(line)).yellow,
          );
          expect(find.textContaining('Try again'), findsNothing);
          expect(find.text('Remove this key'), findsOneWidget);

          Navigator.of(tester.element(line)).pop();
          await turn(tester);
          expect(rowWaits(), findsOneWidget);
          // Its row and page in Computers say so too.
          expect(app.machineRemovalAsked(_mid2), isTrue);
          // Opened again, it still says so.
          await tap(tester, rowOf(box2));
          expect(line, findsOneWidget);
          await then(tester, app, backend.land);
          await turn(tester);
          expect(find.byType(DeviceDetailPage), findsNothing);
          expect(rowOf(box2), findsNothing);
        },
      );

      testWidgets(
        'never made, and refused when asked again: it says so still, and Remove works',
        (tester) async {
          final app = await removeBox2(tester, taken: false);
          expect(find.text(asked), findsOneWidget);
          backend
            ..silent = null
            ..refuseAppends = true;
          await then(tester, app, () => backend.removeBy(b64e(box3.pub), box3));
          await turn(tester);
          expect(find.text(asked), findsOneWidget);
          backend.refuseAppends = false;
          await removeOpen(tester);
          expect(rowOf(box2), findsNothing);
          expect(backend.state.active, isNot(contains(b64e(box2.pub))));
        },
      );

      group('unused apps, removed at once,', () {
        /// Three of them, added one after another, and Remove pressed for all.
        Future<List<String>> removeUnused(
          WidgetTester tester,
          Map<int, String> refused,
        ) async {
          final app = await open(tester);
          final olds = <String>[];
          await then(tester, app, () async {
            for (final i in [0, 1, 2]) {
              final old = await E2eeIdentity.fromSeed(List.filled(32, 40 + i));
              olds.add(b64e(old.pub));
              await backend.add(old, 'viewer', '', 'Old browser $i');
              (app.api as _Api).seen[olds.last] = 1000;
            }
          });
          for (final MapEntry(key: i, value: code) in refused.entries) {
            backend.refusePubs[olds[i]] = code;
          }
          await openDevices(tester, app);
          await tap(tester, find.byKey(const Key('account-devices-unused')));
          await tap(tester, find.widgetWithText(FilledButton, 'Remove'));
          for (var i = 0; i < 6; i++) {
            await turn(tester);
          }
          return [
            for (final pub in olds)
              if (backend.state.active.containsKey(pub)) pub,
          ];
        }

        testWidgets('the first refused: the others are gone', (tester) async {
          expect(await removeUnused(tester, {0: 'FORBIDDEN'}), hasLength(1));
          expect(
            find.text('Asked to remove Old browser 0. Not confirmed yet.'),
            findsOneWidget,
          );
        });

        testWidgets('two refused: how many wait is said', (tester) async {
          expect(
            await removeUnused(tester, {0: 'FORBIDDEN', 1: 'HTTP_503'}),
            hasLength(2),
          );
          expect(
            find.text('Asked to remove 2 of them. Not confirmed yet.'),
            findsOneWidget,
          );
          // A refused one looks up to five seconds whether the list has it all the same: its timer runs out here.
          await tester.pumpWidget(const SizedBox());
          await tester.pump(const Duration(seconds: 5));
        });

        testWidgets('a busy server is asked for no more', (tester) async {
          expect(await removeUnused(tester, {0: 'RATE_LIMITED'}), hasLength(3));
          expect(
            find.text('Asked to remove Old browser 0. Not confirmed yet.'),
            findsOneWidget,
          );
        });
      });

      testWidgets(
        'a computer in Computers: its row says so, and once the list has it the app says it was removed',
        (tester) async {
          final (app, lines, _) = await withAgents(tester, chat: false);
          backend.silent = (taken: false);
          expect(
            await during(tester, () => app.deleteMachine(_mid2)),
            'Asked to remove box2. Not confirmed yet.',
          );
          await turn(tester);
          expect(lines[_mid2]!.ended, 1);
          expect(find.text(removed), findsNothing);
          unawaited(
            Navigator.of(tester.element(find.byType(PhoneShellScope))).push(
              MaterialPageRoute<void>(
                builder: (_) => MachinesTab(notifier: app),
              ),
            ),
          );
          await turn(tester);
          expect(find.text('removal not confirmed yet'), findsOneWidget);
          await then(tester, app, backend.land);
          expect(find.text('removal not confirmed yet'), findsNothing);
          expect(find.text(removed), findsOneWidget);
          expect(app.stateOf(_mid2)!.linkAsk, LinkAsk.removed);
          await tester.pumpWidget(const SizedBox());
          await tester.pump(const Duration(seconds: 5));
        },
      );
    });

    testWidgets(
      'a computer set up again and removed here, refused: its page and the open one say it is not linked; scanned, it is new no more',
      (tester) async {
        final app = await open(tester);
        final keys = app.viewer.keys;
        await then(
          tester,
          app,
          () => backend.add(box2, 'machine', _mid2, 'Desk'),
        );
        (app.api as _Api).onMachines = () async => [remoteMachine(_mid2)];
        await during(tester, () async {
          await app.refreshMachines();
          await keys.pin(_mid2, box2.pub, label: 'Desk');
          await keys.unlink(_mid2);
          await app.removeDevice(b64e(box2.pub));
        });
        final again = await E2eeIdentity.fromSeed(List.filled(32, 4));
        await then(
          tester,
          app,
          () => backend.add(again, 'machine', _mid2, 'Desk'),
        );
        await openDevices(tester, app);
        await tap(tester, rowOf(again));
        final mine = find.byKey(const Key('device-detail-mine'));
        expect(mine, findsOneWidget);
        backend.refuseAppends = true;
        await tap(tester, find.byKey(const Key('device-detail-remove')));
        await tap(tester, find.widgetWithText(FilledButton, 'Remove'));
        await turn(tester);
        await turn(tester);
        expect(mine, findsNothing);
        expect(find.text('Desk isn’t linked to this phone.'), findsOneWidget);
        expect(find.byKey(const Key('device-detail-remove')), findsOneWidget);

        app.localFailureForTest(_mid2, 4404, 'NO_PEER_LINK');
        await turn(tester);
        final machine = app.stateOf(_mid2)!;
        expect(machine.needsLink, isTrue);
        expect(machine.linkAsk, LinkAsk.notLinked);

        // What a scan leaves on the phone: the key the computer proved.
        await during(tester, () async {
          await keys.pin(_mid2, again.pub, label: 'Desk');
          expect(await app.connectWithCode(_mid2, 'K7QM4XPT'), isNull);
        });
        await turn(tester);
        final row = (await during(
          tester,
          app.deviceListing,
        )).members.firstWhere((r) => r.member.pub == b64e(again.pub));
        expect(
          (row.pending, row.waits, row.unconfirmed),
          (false, false, false),
        );
        await tester.pumpWidget(const SizedBox());
        await tester.pump(const Duration(seconds: 40));
      },
    );

    testWidgets(
      'a computer removed here, another device a moment before: it says so',
      (tester) async {
        final (app, lines, _) = await withAgents(tester, chat: false);
        await during(tester, () => backend.removeBy(b64e(box2.pub), box3));
        final error = await during(
          tester,
          () => app.removeDevice(b64e(box2.pub)),
        );
        await turn(tester);
        expect(error, isNull);
        expect(lines[_mid2]!.ended, 1);
        expect(onScreen(tester), 'a3');
        expect(find.text(removed), findsOneWidget);
        await tester.pumpWidget(const SizedBox());
        await tester.pump(const Duration(seconds: 5));
      },
    );

    testWidgets(
      'a computer removed while the list waits for a review: its page closes too',
      (tester) async {
        final (app, lines, _) = await withAgents(tester, chat: false);
        await during(tester, () async {
          final keys = app.viewer.keys;
          final file = Map<String, Object?>.from(await keys.deviceLog() as Map);
          file['frozen'] = {
            'reason': 'fork',
            'at': 1,
            'lastGoodHead': backend.state.head.toJson(),
          };
          await keys.writeDeviceLog(file);
        });
        await then(tester, app, () => backend.removeBy(b64e(box2.pub), box3));
        expect(lines[_mid2]!.ended, 1);
        expect(onScreen(tester), 'a3');
        expect(find.text(removed), findsOneWidget);
        await tester.pumpWidget(const SizedBox());
        await tester.pump(const Duration(seconds: 5));
      },
    );

    testWidgets('removed, then signed in again: it opens by itself, as new', (
      tester,
    ) async {
      final again = await during(
        tester,
        () => E2eeIdentity.fromSeed(List.filled(32, 9)),
      );
      final (app, lines, _) = await withAgents(tester, chat: false);
      await then(tester, app, () => backend.removeBy(b64e(box2.pub), box3));
      await then(
        tester,
        app,
        () => backend.add(again, 'machine', _mid2, 'box2'),
      );
      expect(app.stateOf(_mid2)!.needsLink, isFalse);
      expect(pubs(app.newDevices), [b64e(again.pub)]);
      expect(lines[_mid2]!.ended, 1);
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 5));
    });

    testWidgets('linked again by hand: the old key\'s removal closes nothing', (
      tester,
    ) async {
      final again = await during(
        tester,
        () => E2eeIdentity.fromSeed(List.filled(32, 9)),
      );
      final (app, lines, _) = await withAgents(tester, chat: false);
      await during(tester, () => app.viewer.keys.pin(_mid2, again.pub));
      await then(tester, app, () => backend.removeBy(b64e(box2.pub), box3));
      expect(lines[_mid2]!.ended, 0);
      expect(onScreen(tester), 'a2');
      expect(find.text(removed), findsNothing);
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 5));
    });

    testWidgets('an It’s mine that cannot be saved: it is still New', (
      tester,
    ) async {
      final app = await open(tester);
      await then(
        tester,
        app,
        () => backend.add(box2, 'machine', _mid2, 'box2'),
      );
      await openDevices(tester, app);
      await tap(tester, rowOf(box2));
      disk.failDevLogWrites = true;
      await tap(tester, find.byKey(const Key('device-detail-mine')));
      expect(tester.takeException(), isNull);
      expect(isNew(box2), isTrue);
    });

    testWidgets(
      'removed by a new device: nothing over the app; red in the History over a restart, also once that device is known, until its Got it; Review opens that device',
      (tester) async {
        await tester.runAsync(
          () => backend.add(box2, 'machine', _mid2, 'box2'),
        );
        final first = await open(tester);
        await then(tester, first, () async {
          await backend.add(box3, 'machine', _mid3, 'box3');
          await first.deviceLog!.refresh();
          await backend.removeBy(b64e(box2.pub), box3);
        });
        expectQuiet(tester);
        const removal = 'box2 removed by box3';
        const all = ['Removed by a new device', 'Review', 'Got it'];
        await openHistory(tester, first);
        expect(marks(removal), all);
        final flag = inRow(removal, 'Removed by a new device');
        expect(
          tester.widget<Text>(flag).style!.color,
          Tty.of(tester.element(flag)).red,
        );
        await tap(tester, inRow(removal, 'Review'));
        expect(find.text(fingerprint(box3.pub)), findsOneWidget);
        await tap(tester, find.byKey(const Key('device-detail-mine')));
        expect(marks(removal), all);

        final second = await open(tester, from: first);
        expectQuiet(tester);
        await openHistory(tester, second);
        expect(marks(removal), all);
        await tap(tester, inRow(removal, 'Got it'));
        expect(marks(removal), isEmpty);
        final third = await open(tester, from: second);
        await openHistory(tester, third);
        expect(marks(removal), isEmpty);
      },
    );

    testWidgets(
      'removed by a known device, or signed out: only a row of the History',
      (tester) async {
        final evil = (await tester.runAsync(
          () => E2eeIdentity.fromSeed(List.filled(32, 9)),
        ))!;
        await tester.runAsync(() async {
          await backend.add(box2, 'machine', _mid2, 'box2');
          await backend.add(box3, 'machine', _mid3, 'box3');
          await backend.add(evil, 'viewer', '', 'evil');
        });
        final app = await open(tester);
        await then(tester, app, () async {
          await backend.removeBy(b64e(box2.pub), box3);
          await backend.removeBy(b64e(evil.pub), evil);
        });
        expectQuiet(tester);
        await openHistory(tester, app);
        expect(marks('box2 removed by box3'), isEmpty);
        expect(marks('evil signed out'), isEmpty);
      },
    );

    testWidgets(
      'a new one removed here: it did not leave before anyone looked',
      (tester) async {
        final app = await open(tester);
        await then(
          tester,
          app,
          () => backend.add(box3, 'machine', _mid3, 'box3'),
        );
        await openDevices(tester, app);
        await tap(tester, rowOf(box3));
        await removeOpen(tester);
        expect(backend.state.active[b64e(box3.pub)], isNull);
        await tap(tester, find.byKey(const Key('account-devices-history')));
        expectNoMarks("box3 removed by Pat's phone", 'box3 added');
      },
    );

    testWidgets(
      'joined and left before anyone looked: nothing over the app; flagged on both rows over a restart, until Got it; an It’s mine on its open page is not that',
      (tester) async {
        final first = await open(tester);
        await then(
          tester,
          first,
          () => backend.add(box3, 'machine', _mid3, 'box3'),
        );
        await openDevices(tester, first);
        await tap(tester, rowOf(box3));
        await then(tester, first, () => backend.removeBy(b64e(box3.pub), box3));
        await tap(tester, find.byKey(const Key('device-detail-mine')));

        final second = await open(tester, from: first);
        expectQuiet(tester);
        await openHistory(tester, second);
        const left = 'box3 signed out', joined = 'box3 added';
        expect(marks(left), ['Left before you looked', 'Got it']);
        expect(marks(joined), ['Left before you looked']);
        await tap(tester, inRow(left, 'Got it'));
        expectNoMarks(left, joined);
        final third = await open(tester, from: second);
        await openHistory(tester, third);
        expectNoMarks(left, joined);
      },
    );

    testWidgets(
      'both at once: both flags, one Got it for both, gone at once while the backend is slow',
      (tester) async {
        final app = await open(tester);
        await then(tester, app, () async {
          await backend.add(box2, 'machine', _mid2, 'box2');
          await backend.add(box3, 'machine', _mid3, 'box3');
          await app.deviceLog!.refresh();
          await backend.removeBy(b64e(box2.pub), box3);
        });
        await openHistory(tester, app);
        const removal = 'box2 removed by box3';
        expect(marks(removal), [
          'Removed by a new device',
          'Left before you looked',
          'Review',
          'Got it',
        ]);
        backend.fetchGate = Completer<void>();
        await tester.ensureVisible(inRow(removal, 'Got it'));
        await tester.pump();
        await tester.tap(inRow(removal, 'Got it'));
        await tester.pump();
        expectNoMarks(removal, 'box2 added');
        backend.fetchGate!.complete();
        backend.fetchGate = null;
        await turn(tester);
        expectNoMarks(removal, 'box2 added');
        final again = await open(tester, from: app);
        await openHistory(tester, again);
        expectNoMarks(removal, 'box2 added');
      },
    );

    testWidgets(
      'a frozen list: nothing over the app; the page says it and Review settles it',
      (tester) async {
        await tester.runAsync(
          () => backend.add(box2, 'machine', _mid2, 'box2'),
        );
        final first = await open(tester);
        // The backend serves another history from here on.
        final other = _Backend();
        await during(tester, () async {
          await other.add(box3, 'machine', _mid3, 'box3');
          await other.add(box2, 'machine', _mid2, 'box2');
          final me = await first.viewer.keys.identity();
          await other.add(me, 'viewer', '', 'phone');
        });
        final mine = [...backend.entries];
        backend.entries
          ..clear()
          ..addAll(other.entries);
        backend.state = other.state;
        await then(tester, first, () async {
          await backend.add(
            await E2eeIdentity.fromSeed(List.filled(32, 9)),
            'viewer',
            '',
            'evil',
          );
        });
        expect(mine, isNot(backend.entries));
        expect(first.deviceListNeedsReview, isTrue);
        expectQuiet(tester);
        await openDevices(tester, first);
        await tap(tester, find.text('The device list froze'));
        await tap(tester, find.text('Trust again').last);
        final froze = find.text('The device list froze');
        for (var i = 0; i < 40 && froze.evaluate().isNotEmpty; i++) {
          await turn(tester);
        }
        expect(froze, findsNothing);
        expect(first.deviceListNeedsReview, isFalse);
        expect((isNew(box3), rowOf(box2).evaluate().length), (true, 1));
      },
    );

    testWidgets(
      'a time no calendar has: the pages are drawn, with their marks',
      (tester) async {
        final app = await open(tester);
        await then(tester, app, () async {
          await backend.add(box2, 'machine', _mid2, 'box2');
          await backend.add(
            box3,
            'machine',
            _mid3,
            'box3',
            at: 9007199254740991,
          );
          await app.deviceLog!.refresh();
          await backend.removeBy(b64e(box2.pub), box3, at: 9007199254740991);
        });
        await openDevices(tester, app);
        expect(isNew(box3), isTrue);
        await tap(tester, rowOf(box3));
        expect(find.text(fingerprint(box3.pub)), findsOneWidget);
        expect(find.byKey(const Key('device-detail-remove')), findsOneWidget);
        Navigator.of(tester.element(find.byType(DeviceDetailPage))).pop();
        await turn(tester);
        await tap(tester, find.byKey(const Key('account-devices-history')));
        expect(marks('box2 removed by box3'), [
          'Removed by a new device',
          'Left before you looked',
          'Review',
          'Got it',
        ]);
        expect(tester.takeException(), isNull);
      },
    );

    testWidgets(
      'this phone removed by another device: signed out, with its words',
      (tester) async {
        await tester.runAsync(
          () => backend.add(box2, 'machine', _mid2, 'box2'),
        );
        final app = await open(tester);
        await then(tester, app, () async {
          final me = await app.viewer.keys.identity();
          await backend.removeBy(b64e(me.pub), box2);
        });
        expect(app.status, AppStatus.unauthenticated);
        expect(app.signedOutReason, contains('removed'));
      },
    );
  });
}
