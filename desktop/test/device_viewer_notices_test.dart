// A viewer build (web) keeps the account's device key log itself: what is new is what
// that log kept as pending (so it survives a restart), and "It's mine" is written back to it.
import 'dart:async';

import 'package:flutter/widgets.dart' show AppLifecycleState;
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/auth/cli_login.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/pane_layout_store.dart';
import 'package:harness/e2ee/bytes.dart';
import 'package:harness/e2ee/keys.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/viewer/device_ack.dart';
import 'package:harness/viewer/device_log.dart';
import 'package:harness/viewer/device_log_sync.dart';
import 'package:harness/viewer/direct_auth_api.dart' show IssuedTokens;
import 'package:harness/viewer/viewer_key_store.dart';
import 'package:harness/viewer/viewer_services.dart';

import 'swarm_state_test.dart' show MemoryStore;

const _acct = 'acct-1';

/// A key-value store that tells the test when the app reads it (the boot's pane restore).
class _HookedStore extends MemoryStore {
  Future<void> Function()? onRead;

  @override
  Future<String?> read(String key) async {
    final hook = onRead;
    onRead = null;
    await hook?.call();
    return super.read(key);
  }
}

/// A backend that keeps the log honestly.
class _Backend {
  _Backend([this.acct = _acct]) : state = DevLogState.empty(acct);

  final String acct;
  final entries = <DevLogEntry>[];
  DevLogState state;

  Future<void> add(
    E2eeIdentity who,
    String kind,
    String machineId,
    String label,
  ) async {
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
          at: 1000,
        ),
        who,
      ),
    );
  }

  Future<void> removeBy(String target, E2eeIdentity by) async {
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
          at: 2000,
        ),
        by,
      ),
    );
  }

  Future<void> _push(DevLogEntry e) async {
    state = (await applyDevLogEntries(state, [e.toJson()])).state;
    entries.add(e);
  }

  DeviceLogFetched fetch(int since) => (
    acct: acct,
    head: state.head,
    entries: [
      for (final e in entries)
        if (e.seq > since) e.toJson(),
    ],
  );

  /// Every append is refused with this code while set.
  String? refuse;

  Future<DeviceLogAppendAnswer> append(DevLogEntry entry) async {
    if (refuse case final code?) return (head: null, error: code);
    if (entry.seq != state.head.seq + 1 || entry.prev != state.head.hash) {
      return (head: state.head, error: 'STALE_HEAD');
    }
    await _push(entry);
    return (head: state.head, error: null);
  }
}

class _Api extends ApiClient {
  _Api(this.backend) : super(config: AppConfig.dev, session: AuthSession());

  final _Backend backend;

  /// The backend cannot be reached.
  bool offline = false;

  /// When set, the last-seen request waits on it (the backend can delay it as long as it likes).
  Completer<void>? seenGate;

  /// The `self` every read of the log named.
  final selves = <String?>[];

  @override
  Future<DeviceLogFetched?> deviceKeys(int since, {String? self}) async {
    selves.add(self);
    return offline ? null : backend.fetch(since);
  }

  @override
  Future<DeviceLogAppendAnswer?> appendDeviceKey(DevLogEntry entry) =>
      backend.append(entry);

  /// The acknowledgements the backend keeps ("It's mine" said on a device), as it serves them.
  final acks = <Object?>[];

  /// What this app shared.
  final posted = <DevAck>[];

  @override
  Future<List<Object?>?> deviceAcks(int since) async =>
      offline ? null : [...acks];

  @override
  Future<bool> postDeviceAck(DevAck ack) async {
    if (offline) return false;
    posted.add(ack);
    acks.add(ack.toJson());
    return true;
  }

  @override
  Future<Map<String, int>> deviceKeysSeen() async {
    await seenGate?.future;
    return const {};
  }

  /// How many times the account's devices were read.
  int deviceReads = 0;

  @override
  Future<Map<String, dynamic>?> daemonDevices() async {
    deviceReads++;
    throw StateError('a viewer build has no daemon');
  }

  /// The sign-in has ended: the backend refuses it.
  bool ended = false;

  /// Who `/api/auth/me` says is signed in (null: no profile).
  String? user;

  @override
  Future<Map<String, dynamic>?> me() async {
    if (ended) throw ApiException('Unauthorized', status: 401);
    final id = user;
    return id == null
        ? null
        : {
            'user': {'id': id, 'email': '$id@example.com'},
          };
  }

  /// How many times the machine list was read.
  int machineReads = 0;

  @override
  Future<List<Machine>> machines() async {
    machineReads++;
    return const [];
  }
}

/// A viewer that is already signed in when it opens.
class _SignedIn extends CliLogin {
  @override
  Future<CliAuthStatus> checkStatus() async =>
      const CliAuthStatus(loggedIn: true);

  @override
  Future<void> logout() async {}
}

void main() {
  late _Backend backend;
  late ViewerKeyStore keys;
  late MemoryStore stored;
  late E2eeIdentity box2, phone, intruder;

  AppNotifier start() {
    final app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(storage: MemoryStore()),
      configStore: null,
      viewer: ViewerServices(
        config: AppConfig.dev,
        session: AuthSession(storage: MemoryStore()),
        keys: keys,
      ),
    );
    app.api = _Api(backend);
    // Signed in: the boot's announcements are only taken from a signed-in app.
    app.status = AppStatus.authenticated;
    return app;
  }

  ViewerDeviceLog logOf(AppNotifier app) => app.viewer!.links.deviceLog!;

  /// The devices still new on [app]'s list.
  Future<List<String>> fresh(AppNotifier app) async => [
    for (final d in (await app.loadDevices())!.devices)
      if (d.pending) d.label,
  ];

  /// Lets the listeners the log fired (`onChanged` → the pending sync) finish.
  Future<void> settle() async {
    for (var i = 0; i < 20; i++) {
      await Future<void>.delayed(Duration.zero);
    }
  }

  setUp(() async {
    backend = _Backend();
    // Whatever this app persists — its key, the log's copy — lives here, across "restarts".
    keys = ViewerKeyStore(storage: stored = MemoryStore());
    box2 = await E2eeIdentity.fromSeed(List.filled(32, 2));
    phone = await E2eeIdentity.fromSeed(List.filled(32, 3));
    intruder = await E2eeIdentity.fromSeed(List.filled(32, 4));
  });

  test('opening signed in registers with the log and brings back what is still pending — nothing else asked', () async {
    await backend.add(box2, 'machine', 'b' * 32, 'box2');
    Future<AppNotifier> open() async {
      final app = AppNotifier(
        config: AppConfig.dev,
        authSession: AuthSession(storage: MemoryStore()),
        configStore: null,
        cliLogin: _SignedIn(),
        viewer: ViewerServices(
          config: AppConfig.dev,
          session: AuthSession(storage: MemoryStore()),
          keys: keys,
        ),
      );
      app.api = _Api(backend);
      addTearDown(app.dispose);
      await app.bootstrap();
      await settle();
      expect(app.status, AppStatus.authenticated);
      return app;
    }

    final first = await open();
    final me = b64e((await keys.identity()).pub);
    expect(
      backend.state.active[me]?.kind,
      'viewer',
      reason: 'the boot itself put this app into the log',
    );
    expect(await fresh(first), isEmpty);
    await backend.add(phone, 'viewer', '', 'Phone');
    await logOf(first).refresh();
    await settle();
    expect(await fresh(first), ['Phone']);

    // A restart: it is new again from the boot alone, before the log reads anything new.
    final again = await open();
    expect(await fresh(again), ['Phone']);
  });

  Future<AppNotifier> openAs(
    _Backend on,
    String user, {
    bool byHand = false,
    bool sharesOnly = false,
    bool ended = false,
  }) async {
    final app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(storage: MemoryStore()),
      configStore: null,
      cliLogin: _SignedIn(),
      sharesOnly: sharesOnly,
      viewer: ViewerServices(
        config: AppConfig.dev,
        session: AuthSession(storage: MemoryStore()),
        keys: keys,
      ),
    );
    app.api = _Api(on)
      ..user = user
      ..ended = ended;
    // A sign-in by hand is what the boot reads as fresh; a restored session never is.
    if (byHand) {
      await app.viewer!.auth.signIn(const IssuedTokens(token: 'token'));
    }
    addTearDown(app.dispose);
    await app.bootstrap();
    await settle();
    return app;
  }

  for (final byHand in [false, true]) {
    test('a build for shared links knows who is signed in and nothing else of the account '
        '(${byHand ? 'signed in by hand' : 'already signed in'})', () async {
      await backend.add(box2, 'machine', 'b' * 32, 'box2');
      final app = await openAs(
        backend,
        'alice',
        byHand: byHand,
        sharesOnly: true,
      );
      final api = app.api as _Api;
      Future<void> untouched(String when) async {
        await settle();
        expect(app.status, AppStatus.authenticated, reason: when);
        expect(app.currentUser?.email, 'alice@example.com', reason: when);
        expect(backend.entries, hasLength(1), reason: when);
        expect(api.selves, isEmpty, reason: when);
        expect(api.machineReads, 0, reason: when);
        expect(api.deviceReads, 0, reason: when);
        expect(stored.values, isEmpty, reason: when);
      }

      await untouched('open');
      app.appLifecycleChanged(AppLifecycleState.hidden);
      app.appLifecycleChanged(AppLifecycleState.resumed);
      await untouched('away and back');
      await app.refreshMachines();
      await app.retryMachines();
      await untouched('a refresh asked for');
      expect(app.panes, isEmpty);
    });
  }

  test('a build for shared links whose sign-in has ended is signed out, so a link offers the sign-in again', () async {
    final app = await openAs(backend, 'alice', sharesOnly: true, ended: true);
    expect(app.status, AppStatus.unauthenticated);
    expect(app.currentUser, isNull);
  });

  test('every read of the log names this app\'s key; too many devices is said until a register lands', () async {
    await backend.add(box2, 'machine', 'b' * 32, 'box2');
    backend.refuse = 'TOO_MANY';
    final app = await openAs(backend, 'user-a');
    final me = b64e((await keys.identity()).pub);
    final api = app.api as _Api;
    expect(api.selves, isNotEmpty);
    expect(api.selves.toSet(), {me});
    expect(app.deviceListTooMany, isTrue);
    expect((await logOf(app).list()).registerError, 'TOO_MANY');

    backend.refuse = null;
    await logOf(app).register();
    await settle();
    expect(backend.state.active[me], isNotNull);
    expect(app.deviceListTooMany, isFalse);
  });

  test('with no machine to hear pushes from, the machine list is read again on its own and on coming back to the tab', () async {
    final app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(storage: MemoryStore()),
      configStore: null,
      cliLogin: _SignedIn(),
      viewer: ViewerServices(
        config: AppConfig.dev,
        session: AuthSession(storage: MemoryStore()),
        keys: keys,
      ),
    )..deafMachineListPaceForTest = const [Duration(milliseconds: 40)];
    final api = _Api(backend)..user = 'user-a';
    app.api = api;
    addTearDown(app.dispose);
    await app.bootstrap();
    await settle();
    final afterBoot = api.machineReads;
    expect(afterBoot, greaterThan(0));

    // Nothing connected: no `machines_changed` can reach this tab, so the list is asked for again.
    await Future<void>.delayed(const Duration(milliseconds: 130));
    await settle();
    expect(api.machineReads, greaterThan(afterBoot));

    // Behind other tabs: not asked for at all.
    app.appLifecycleChanged(AppLifecycleState.hidden);
    final hidden = api.machineReads;
    await Future<void>.delayed(const Duration(milliseconds: 130));
    await settle();
    expect(api.machineReads, hidden);

    // Back to the tab (the person was signing in their computer): asked for at once.
    final beforeResume = api.machineReads;
    app.deafMachineListPaceForTest = const [Duration(hours: 1)];
    app.appLifecycleChanged(AppLifecycleState.resumed);
    await settle();
    expect(api.machineReads, greaterThan(beforeResume));
  });

  test(
    'signing in by hand as another account starts that account\'s list over',
    () async {
      // Account A: this browser joined its log.
      await backend.add(box2, 'machine', 'b' * 32, 'box2');
      await openAs(backend, backend.acct, byHand: true);
      final me = b64e((await keys.identity()).pub);
      expect(backend.state.active[me]?.kind, 'viewer');

      // Signed in as B in the same browser, by hand: B's log is another account's, and this sign-in is
      // new — a new list, not a backend that lies. A fresh sign-in's profile names the same account
      // as its signed log; restored-session profile mismatches are exercised below.
      final other = _Backend('acct-2');
      await other.add(phone, 'viewer', '', 'Phone');
      final b = await openAs(other, other.acct, byHand: true);
      final listing = await logOf(b).list();
      expect(
        listing.frozen,
        isNull,
        reason: 'a new local sign-in is a new list, not a backend that lies',
      );
      expect(
        other.state.active[me]?.kind,
        'viewer',
        reason: 'this browser joined B\'s log',
      );
      expect(listing.members.map((m) => m.member.label), contains('Phone'));
    },
  );

  test('a restored session whose /me id differs does not reset the list', () async {
    await backend.add(box2, 'machine', 'b' * 32, 'box2');
    await openAs(backend, backend.acct, byHand: true);
    await backend.add(phone, 'viewer', '', 'Phone');
    final first = await openAs(backend, 'user-a');
    expect(await fresh(first), ['Phone']);

    // The backend now says another person is signed in (the profile is the backend's word): the log
    // is the same account's, so nothing is reset — the marks and the list stay.
    final again = await openAs(backend, 'user-evil');
    expect((await logOf(again).list()).frozen, isNull);
    expect(await fresh(again), ['Phone']);

    // And a restored session on another ACCOUNT's log is frozen, not started over.
    final other = _Backend('acct-2');
    await other.add(intruder, 'viewer', '', 'Chrome');
    final lied = await openAs(other, 'user-b');
    expect((await logOf(lied).list()).frozen, isNotNull);
    expect(
      other.state.active.keys,
      isNot(contains(b64e((await keys.identity()).pub))),
      reason: 'it did not join',
    );
    expect(await fresh(lied), [
      'Phone',
    ], reason: 'the marks are still the old account\'s');
  });

  test('"It’s mine" is shared with the account; one another trusted device shared ends New here, and says where', () async {
    final app = start();
    addTearDown(app.dispose);
    final api = app.api as _Api;
    final tablet = await E2eeIdentity.fromSeed(List.filled(32, 6));
    await backend.add(box2, 'machine', 'b' * 32, 'box2');
    await logOf(app).register();
    await backend.add(phone, 'viewer', '', 'Phone');
    await backend.add(intruder, 'viewer', '', 'Chrome');
    await backend.add(tablet, 'viewer', '', 'Tablet');
    await logOf(app).refresh();
    await settle();
    expect(await fresh(app), ['Phone', 'Chrome', 'Tablet']);

    // "It's mine" here: marked here, and shared for the account's other devices.
    app.dismissNewDevice(b64e(phone.pub));
    await settle();
    expect(api.posted.map((a) => a.pub), [b64e(phone.pub)]);
    expect(api.posted.single.signer, b64e((await keys.identity()).pub));

    // box2 (on the account before this app) confirmed the tablet; the log is read again (the push).
    api.acks.add(
      (await signDevAck(
        DevAck(
          v: 1,
          acct: _acct,
          pub: b64e(tablet.pub),
          addSeq: backend.state.active[b64e(tablet.pub)]!.seq,
          signer: b64e(box2.pub),
          at: 9000,
        ),
        box2,
      )).toJson(),
    );
    await logOf(app).refresh();
    await settle();
    expect(await fresh(app), ['Chrome']);
    final devices = (await app.loadDevices())!;
    expect(
      devices.devices.firstWhere((d) => d.pub == b64e(tablet.pub)).confirmedOn,
      'box2',
    );
    expect(
      devices.devices.firstWhere((d) => d.pub == b64e(phone.pub)).confirmedOn,
      isNull,
    );
  });

  test(
    'the baseline panel is shown until Got it, which the log keeps',
    () async {
      await backend.add(box2, 'machine', 'b' * 32, 'box2');
      final app = start();
      addTearDown(app.dispose);
      await logOf(app).register();
      final before = (await app.loadDevices())!;
      expect(before.baselineSeen, isFalse);
      expect(before.baseline.map((d) => d.label), ['box2']);
      expect(before.historyAvailable, isTrue);

      await app.seeDeviceBaseline();
      final again = start();
      addTearDown(again.dispose);
      expect((await again.loadDevices())!.baselineSeen, isTrue);
    },
  );

  test('the History dialog reads this app’s own log', () async {
    await backend.add(box2, 'machine', 'b' * 32, 'box2');
    final app = start();
    addTearDown(app.dispose);
    await logOf(app).register();
    final history = (await app.loadDeviceHistory())!;
    expect(history.complete, isTrue);
    // Newest first: this app's own add, then the computer that was already there.
    expect(history.rows.map((r) => (r.op, r.thisDevice)), [
      ('added', true),
      ('added', false),
    ]);
  });

  test(
    'a head that moved while reviewing is "changed"; an unreadable log is null',
    () async {
      final app = start();
      addTearDown(app.dispose);
      await logOf(app).register();
      final preview = (await app.rebaselineDevices(confirm: false))!;
      expect(preview.logChanged, isFalse);

      await backend.add(intruder, 'viewer', '', 'Chrome');
      final moved = (await app.rebaselineDevices(
        confirm: true,
        head: preview.head,
      ))!;
      expect(moved.logChanged, isTrue);

      (app.api as _Api).offline = true;
      expect(
        await app.rebaselineDevices(confirm: true, head: preview.head),
        isNull,
      );
    },
  );

  test('the sign-in is known to the log before the boot reads anything else (a pane restore reads it first)', () async {
    // Account A: this browser joined its log by hand.
    await backend.add(box2, 'machine', 'b' * 32, 'box2');
    await openAs(backend, backend.acct, byHand: true);
    final me = b64e((await keys.identity()).pub);
    // A's sign-in is long past: only a sign-in made just now may start another account's list.
    const old = 'a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0@1000';
    await keys.writeSignInEpoch(old);
    await keys.writeDeviceLog({
      ...Map<String, dynamic>.from((await keys.deviceLog())! as Map),
      'owner': old,
    });

    // Signing in as B by hand: whatever reads the log first — here the boot's own pane restore — must
    // already be under the new sign-in, or A's list would be frozen as a lie before B's is joined.
    final other = _Backend('acct-2');
    await other.add(phone, 'viewer', '', 'Phone');
    final store = _HookedStore();
    final app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(storage: MemoryStore()),
      configStore: null,
      cliLogin: _SignedIn(),
      paneLayoutStore: PaneLayoutStore(storage: store),
      viewer: ViewerServices(
        config: AppConfig.dev,
        session: AuthSession(storage: MemoryStore()),
        keys: keys,
      ),
    );
    app.api = _Api(other)..user = 'user-b';
    addTearDown(app.dispose);
    store.onRead = () => logOf(app).refresh();
    await app.viewer!.auth.signIn(const IssuedTokens(token: 'token'));
    await app.bootstrap();
    await settle();
    final listing = await logOf(app).list();
    expect(listing.frozen, isNull);
    expect(
      other.state.active[me]?.kind,
      'viewer',
      reason: 'this browser joined B\'s log',
    );
    // A's list was put aside as it was — not frozen as a lie, which coming back to A would have to be
    // trusted again from.
    final kept = (await keys.deviceLogArchive())[_acct]! as Map;
    expect(kept['frozen'], isNull);
  });

  // A web app signed in first, then `harness login` on a computer: the machine is new to this app's
  // copy of the log (or this app to the machine's), and the refusal says nothing more than "early".
  // It is settled — this app joins the log, reads it, dials again — before a password is asked for.
  group('a machine that refuses this app for want of trust', () {
    final mid = 'b' * 32;

    AppNotifier withMachine() {
      final app = start();
      addTearDown(app.dispose);
      const name = 'box2';
      final machine = Machine(
        machineId: mid,
        authMode: MachineAuthMode.remote,
        name: name,
      );
      app.machines = [machine];
      app.machineStates[mid] = MachineState(machine)..nodeOnline = true;
      return app;
    }

    Future<void> until(bool Function() done) async {
      for (var i = 0; i < 500 && !done(); i++) {
        await Future<void>.delayed(const Duration(milliseconds: 10));
      }
    }

    test(
      'the log names it: pinned and dialled again, no password asked',
      () async {
        final app = withMachine();
        await backend.add(box2, 'machine', mid, 'box2');
        expect(
          await keys.peer(mid),
          isNull,
          reason: 'this app has not read the log since',
        );
        final redialled = <String>[];
        app.onRedialForTest = redialled.add;

        app.localFailureForTest(mid, 4404, 'NO_PEER_LINK');
        expect(
          app.stateOf(mid)!.needsLink,
          isFalse,
          reason: 'still connecting while it is settled',
        );
        await until(() => redialled.isNotEmpty);

        expect(redialled, [mid]);
        expect(app.stateOf(mid)!.needsLink, isFalse);
        expect(await keys.peer(mid), isNotNull);
        final me = b64e((await keys.identity()).pub);
        expect(
          backend.state.active[me]?.kind,
          'viewer',
          reason: 'this app joined the log on the way',
        );
      },
    );

    test('denied once, then let in: never asks for a password', () async {
      final app = withMachine()
        ..trustDeniedWait = const Duration(milliseconds: 10);
      await keys.pin(mid, box2.pub, label: 'box2');
      final redialled = <String>[];
      app.onRedialForTest = redialled.add;

      app.localFailureForTest(mid, 4404, 'E2E_DENIED');
      await until(() => redialled.isNotEmpty);
      await settle();

      expect(redialled, [mid]);
      expect(app.stateOf(mid)!.needsLink, isFalse);
      expect(
        app.stateOf(mid)!.agentLoadStatus,
        isNot(AgentLoadStatus.needsLink),
      );
    });

    test('still refused after the grace: the password it is', () async {
      final app = withMachine()
        ..trustSettleRound = const Duration(milliseconds: 20);
      var redials = 0;
      // Each dial again is refused again: nothing names this machine.
      app.onRedialForTest = (id) {
        redials++;
        scheduleMicrotask(
          () => app.localFailureForTest(id, 4404, 'NO_PEER_LINK'),
        );
      };

      app.localFailureForTest(mid, 4404, 'NO_PEER_LINK');
      await until(() => app.stateOf(mid)!.needsLink);

      expect(app.stateOf(mid)!.needsLink, isTrue);
      expect(app.stateOf(mid)!.agentLoadStatus, AgentLoadStatus.needsLink);
      expect(redials, 2, reason: 'two rounds, then the password');
    });

    test('a frozen log settles nothing: the password at once, and the list asks for a review', () async {
      final app = withMachine();
      await backend.add(box2, 'machine', 'c' * 32, 'box3');
      await logOf(app).refresh();
      final file = Map<String, Object?>.from(await keys.deviceLog() as Map);
      file['frozen'] = {
        'reason': 'fork',
        'at': 1,
        'lastGoodHead': backend.state.head.toJson(),
      };
      await keys.writeDeviceLog(file);
      final redialled = <String>[];
      app.onRedialForTest = redialled.add;

      app.localFailureForTest(mid, 4404, 'NO_PEER_LINK');
      await until(
        () => app.stateOf(mid)!.needsLink && app.deviceListNeedsReview,
      );

      expect(app.stateOf(mid)!.needsLink, isTrue);
      expect(app.deviceListNeedsReview, isTrue);
      expect(redialled, isEmpty);
    });
  });
}
