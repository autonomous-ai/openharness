import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/api/api_client.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/e2ee/bytes.dart';
import 'package:harness_mobile/e2ee/keys.dart';
import 'package:harness_mobile/phone/device_detail_page.dart';
import 'package:harness_mobile/phone/phone_status.dart';
import 'package:harness_mobile/phone/welcome/unlock_computer.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/viewer/device_log.dart';
import 'package:harness_mobile/viewer/device_log_sync.dart';
import 'package:harness_mobile/viewer/viewer_services.dart';

import '../viewer_app_fixture.dart';
import '../voice_fakes.dart' show MemoryKeyValueStore;

/// Settings ▸ Computers ▸ Remove takes the computer off the account the way desktop does
/// (`MachineDevices.removeComputer`): its key out of the account's device log first — out of Your
/// devices, trusted by no device any more — and only then its machine record. Against a real
/// [ViewerDeviceLog] and an honest backend.

const _acct = 'acct-1';
final _mid = 'b' * 32;

/// The account's device log and machine records, as the backend keeps them.
class _Backend {
  final entries = <DevLogEntry>[];
  DevLogState state = DevLogState.empty(_acct);

  /// The account it answers for.
  String acct = _acct;

  /// What reached the backend from the phone, in order: each removal appended to the log, and each
  /// machine record it was asked to delete.
  final events = <String>[];

  /// No log to read at all: a backend from before the log, or one that cannot be reached.
  bool unreadable = false;

  /// Every append is refused with this code while set.
  String? refuseWith;

  /// Every append goes unanswered while set (the network dropped it).
  bool appendsLost = false;

  /// Every append is taken and its answer lost while set.
  bool answersLost = false;

  /// Held: an append of a removal waits on it.
  Completer<void>? removeGate;

  /// Held: a removal is taken, and its answer waits on it.
  Completer<void>? answerGate;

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

  Future<DeviceLogFetched?> fetch(int since) async => unreadable
      ? null
      : (
          acct: acct,
          head: state.head,
          entries: [
            for (final e in entries)
              if (e.seq > since) e.toJson(),
          ],
        );

  Future<DeviceLogAppendAnswer?> append(DevLogEntry entry) async {
    if (entry.op == 'remove') await removeGate?.future;
    if (appendsLost) return null;
    if (refuseWith case final code?) return (head: null, error: code);
    if (entry.seq != state.head.seq + 1 || entry.prev != state.head.hash) {
      return (head: state.head, error: 'STALE_HEAD');
    }
    await _push(entry);
    if (entry.op == 'remove') events.add('remove ${entry.pub}');
    if (entry.op == 'remove') await answerGate?.future;
    if (answersLost) return null;
    return (head: state.head, error: null);
  }
}

class _Api extends FakeApi {
  _Api(this.backend);

  final _Backend backend;

  @override
  Future<DeviceLogFetched?> deviceKeys(int since, {String? self}) =>
      backend.fetch(since);

  @override
  Future<DeviceLogAppendAnswer?> appendDeviceKey(DevLogEntry entry) =>
      backend.append(entry);

  @override
  Future<void> deleteMachine({required String machineId}) {
    // Asked, whatever it answers: a record the phone must not touch is one it never asks about.
    backend.events.add('delete $machineId');
    return super.deleteMachine(machineId: machineId);
  }
}

void main() {
  late _Backend backend;
  late _Api api;
  late E2eeIdentity box, ipad;
  late String boxPub;

  setUp(() async {
    backend = _Backend();
    box = await E2eeIdentity.fromSeed(List.filled(32, 2));
    ipad = await E2eeIdentity.fromSeed(List.filled(32, 3));
    boxPub = b64e(box.pub);
  });

  /// The phone opening, signed in, on an account with one computer ("Studio", [_mid]); it registers
  /// with the device log on its own. Nothing that reached the backend while it did is in
  /// [_Backend.events].
  Future<AppNotifier> launch({
    String status = 'online',
    ViewerServices? viewer,
  }) async {
    final session = AuthSession(storage: MemoryKeyValueStore());
    final app = AppNotifier(
      config: AppConfig.dev,
      authSession: session,
      configStore: null,
      cliLogin: FakeSignIn(),
      peerLinks: FakeLinks(),
      viewer: viewer ?? FakeViewer(session),
      connectionForTest: (_) => ScriptedConn(),
    );
    addTearDown(app.dispose);
    api = _Api(backend)
      ..onMachines = () async => [
        remoteMachine(_mid, name: 'Studio', status: status),
      ];
    app.api = api;
    await app.bootstrap();
    await settle();
    expect(app.status, AppStatus.authenticated);
    expect(app.stateOf(_mid), isNotNull);
    backend.events.clear();
    return app;
  }

  Future<List<String>> listed(AppNotifier app) async => [
    for (final r in (await app.deviceListing()).members) r.member.pub,
  ];

  /// The phone's list as it was read last, waiting for a review from here on.
  Future<void> freeze(AppNotifier app) async {
    final keys = app.viewer.keys;
    final file = Map<String, Object?>.from(await keys.deviceLog() as Map);
    await keys.writeDeviceLog({
      ...file,
      'frozen': {
        'reason': 'invalid',
        'at': 1,
        'lastGoodHead': backend.state.head.toJson(),
      },
    });
  }

  test('joined after the list was frozen: nothing is asked for or deleted, and it says why', () async {
    final app = await launch();
    await freeze(app);
    await backend.add(box, 'machine', _mid, 'Studio');
    expect(
      await app.deleteMachine(_mid),
      'Your device list needs a review. Nothing was removed.',
    );
    expect(await listed(app), isNot(contains(boxPub)));
    expect(backend.events, isEmpty);
    expect(app.stateOf(_mid), isNotNull);
    expect(app.machineRemovalAsked(_mid), isFalse);
  });

  test('a frozen list that has its key: signed out, then deleted', () async {
    await backend.add(box, 'machine', _mid, 'Studio');
    final app = await launch();
    await freeze(app);
    expect(await app.deleteMachine(_mid), isNull);
    expect(backend.events, ['remove $boxPub', 'delete $_mid']);
  });

  test('a list still another account\'s: nothing on it is removed', () async {
    await backend.add(box, 'machine', _mid, 'Studio');
    final app = await launch();
    // Signed in again since, and the account now answering is not the list's.
    final keys = app.viewer.keys;
    final file = Map<String, Object?>.from(await keys.deviceLog() as Map);
    await keys.writeDeviceLog({...file, 'owner': 'the sign-in before'});
    backend.acct = 'acct-2';
    expect(
      await app.deleteMachine(_mid),
      'Couldn’t read your devices. Nothing was removed.',
    );
    expect(await listed(app), contains(boxPub));
    expect(backend.events, isEmpty);
    expect(app.stateOf(_mid), isNotNull);
  });

  test(
    'its record gone while its key was being removed: none is asked to go',
    () async {
      await backend.add(box, 'machine', _mid, 'Studio');
      final app = await launch();
      final gate = backend.answerGate = Completer<void>();
      final removing = app.deleteMachine(_mid);
      await settle();
      expect(backend.events, ['remove $boxPub']);
      api.onMachines = () async => [];
      await app.refreshMachines();
      await settle();
      expect(app.stateOf(_mid), isNull);
      gate.complete();
      expect(await removing, isNull);
      expect(backend.events, ['remove $boxPub']);
    },
  );

  test(
    'signs its key out of Your devices first, then deletes the record',
    () async {
      await backend.add(box, 'machine', _mid, 'Studio');
      final app = await launch();
      final phonePub = b64e((await app.viewer.keys.identity()).pub);
      expect(backend.state.active.containsKey(phonePub), isTrue);
      expect(await listed(app), contains(boxPub));
      final revision = app.devicesRevision;

      expect(await app.deleteMachine(_mid), isNull);

      expect(backend.events, ['remove $boxPub', 'delete $_mid']);
      expect(
        backend.state.active.containsKey(boxPub),
        isFalse,
        reason: 'the account\'s other devices stop trusting it',
      );
      expect(await listed(app), isNot(contains(boxPub)));
      expect(await app.viewer.keys.peer(_mid), isNull);
      expect(app.devicesRevision, greaterThan(revision));
      expect(app.stateOf(_mid), isNull);
      expect(app.machines, isEmpty);
      expect(app.machineRemoving(_mid), isFalse);
    },
  );

  test('a computer that joined since the log was last read is still signed out', () async {
    final app = await launch();
    // Joined after the phone last read the log: only a read now finds its key.
    await backend.add(box, 'machine', _mid, 'Studio');
    expect(await listed(app), isNot(contains(boxPub)));

    expect(await app.deleteMachine(_mid), isNull);
    await settle();

    expect(backend.events, ['remove $boxPub', 'delete $_mid']);
    expect(backend.state.active.containsKey(boxPub), isFalse);
    expect(
      app.newDevices.map((d) => d.pub),
      isNot(contains(boxPub)),
      reason: 'a device just removed is no new device',
    );
  });

  group('its key removed while it is off,', () {
    late AppNotifier app;
    MachineState machine() => app.stateOf(_mid)!;
    PhoneMachineStatus status() => phoneMachineStatusOf(machine());
    Future<void> until(bool Function() done) async {
      for (var i = 0; i < 200 && !done(); i++) {
        await Future<void>.delayed(const Duration(milliseconds: 5));
      }
      expect(done(), isTrue);
    }

    Future<void> signedInAgain(int seed) async {
      final again = await E2eeIdentity.fromSeed(List.filled(32, seed));
      await backend.add(again, 'machine', _mid, 'Studio');
      await app.deviceLog!.refresh();
      await until(() => !machine().needsLink);
      expect(status(), PhoneMachineStatus.offline);
    }

    setUp(() async {
      await backend.add(box, 'machine', _mid, 'Studio');
      app = await launch(status: 'offline');
      expect(status(), PhoneMachineStatus.offline);
    });

    test(
      'it is offline until the list has it, and once it has a new key',
      () async {
        backend.appendsLost = true;
        expect(await app.removeDevice(boxPub, machineId: _mid), 'UNCONFIRMED');
        expect(status(), PhoneMachineStatus.offline);

        backend.appendsLost = false;
        expect(await app.removeDevice(boxPub, machineId: _mid), isNull);
        await until(() => machine().linkAsk == LinkAsk.removed);
        expect(status(), PhoneMachineStatus.needsPassword);

        await signedInAgain(4);
      },
    );

    test('signed in again, and its line fails before it is up: no longer said to be removed', () async {
      expect(await app.removeDevice(boxPub, machineId: _mid), isNull);
      await until(() => machine().linkAsk == LinkAsk.removed);
      app.trustSettleRound = const Duration(seconds: 5);
      final again = await E2eeIdentity.fromSeed(List.filled(32, 4));
      await backend.add(again, 'machine', _mid, 'Studio');
      // Dialled before this phone read of its new key: refused, and the list is read for it.
      app.localFailureForTest(_mid, 4404, 'NO_PEER_LINK');
      await until(() => !machine().needsLink);
      expect(status(), PhoneMachineStatus.offline);
    });

    test('taken off by another device before this phone read of it: said once it reads so', () async {
      final next = await E2eeIdentity.fromSeed(List.filled(32, 4));
      expect(await app.removeDevice(boxPub, machineId: _mid), isNull);
      await until(() => machine().linkAsk == LinkAsk.removed);
      await backend.add(next, 'machine', _mid, 'Studio');
      await app.deviceLog!.refresh();
      await until(() => !machine().needsLink);
      // One read that brings it, and one that takes it, with nothing of it kept in memory.
      await backend.removeBy(b64e(next.pub), next);
      await app.deviceLog!.refresh();
      await until(() => machine().linkAsk == LinkAsk.removed);
      expect(status(), PhoneMachineStatus.needsPassword);
    });

    test(
      'linked by the person since: asked nothing, and not dialled',
      () async {
        expect(await app.removeDevice(boxPub, machineId: _mid), isNull);
        final viewer = app.viewer;
        await viewer.keys.pin(_mid, box.pub);
        app.handleAppPaused();
        app = await launch(status: 'offline', viewer: viewer);
        final dialled = <String>[];
        app.onRedialForTest = dialled.add;
        await settle();
        expect(machine().needsLink, isFalse);
        expect(status(), PhoneMachineStatus.offline);
        expect(dialled, isEmpty);
      },
    );

    test('the app opened again says so, by itself', () async {
      expect(await app.removeDevice(boxPub, machineId: _mid), isNull);
      app.handleAppPaused();
      app = await launch(status: 'offline', viewer: app.viewer);
      await until(() => machine().linkAsk == LinkAsk.removed);
      expect(status(), PhoneMachineStatus.needsPassword);

      await signedInAgain(4);
    });

    test(
      'its next key, asked to go and not confirmed, is not said to be gone',
      () async {
        expect(await app.removeDevice(boxPub, machineId: _mid), isNull);
        await until(() => machine().linkAsk == LinkAsk.removed);
        await signedInAgain(4);
        final next = backend.state.active.values
            .singleWhere((m) => m.machineId == _mid)
            .pub;
        backend.appendsLost = true;
        expect(await app.removeDevice(next, machineId: _mid), 'UNCONFIRMED');
        expect(machine().linkAsk, isNull);
        expect(status(), PhoneMachineStatus.offline);
      },
    );
  });

  test('a computer the list never had a key of is not removed', () async {
    final app = await launch(status: 'offline')
      ..trustSettleRound = const Duration(milliseconds: 1);
    final machine = app.stateOf(_mid)!..nodeOnline = false;
    for (final unreadable in [false, true]) {
      backend.unreadable = unreadable;
      machine.needsLink = false;
      for (var i = 0; i < 3; i++) {
        app.localFailureForTest(_mid, 4404, 'NO_PEER_LINK');
        await settle();
      }
      expect(machine.needsLink, isTrue);
      expect(machine.linkAsk, isNot(LinkAsk.removed));
      expect(phoneMachineStatusOf(machine), PhoneMachineStatus.offline);
    }
    app.handleAppPaused();
  });

  test(
    'a sign-out not confirmed stops before the record, and says so',
    () async {
      await backend.add(box, 'machine', _mid, 'Studio');
      final app = await launch();

      backend.refuseWith = 'FORBIDDEN';
      expect(
        await app.deleteMachine(_mid),
        'Asked to remove Studio. Not confirmed yet.',
      );
      backend
        ..refuseWith = null
        ..appendsLost = true;
      expect(
        await app.deleteMachine(_mid),
        'Asked to remove Studio. Not confirmed yet.',
      );
      expect(app.machineRemovalAsked(_mid), isTrue);

      expect(backend.events, isEmpty, reason: 'no record is deleted');
      expect(api.deleted, isEmpty);
      expect(backend.state.active.containsKey(boxPub), isTrue);
      expect(app.stateOf(_mid), isNotNull);
      expect(app.machineRemoving(_mid), isFalse);

      // Once the backend takes it, the next press does the whole of it.
      backend.appendsLost = false;
      expect(await app.deleteMachine(_mid), isNull);
      expect(backend.events, ['remove $boxPub', 'delete $_mid']);
      expect(app.stateOf(_mid), isNull);
      expect(app.machineRemovalAsked(_mid), isFalse);
    },
  );

  test('signed out while it waited: no word of it is kept', () async {
    await backend.add(box, 'machine', _mid, 'Studio');
    final app = await launch();
    final gate = backend.removeGate = Completer<void>();
    backend.appendsLost = true;
    final removing = app.deleteMachine(_mid);
    await settle();
    backend.removeGate = null;
    await app.logout();
    gate.complete();
    expect(await removing, isNull);
    expect(app.machineRemovalAsked(_mid), isFalse);
    expect(api.deleted, isEmpty);
  });

  test('a sign-out taken without an answer goes on to the record', () async {
    await backend.add(box, 'machine', _mid, 'Studio');
    final app = await launch();
    backend.answersLost = true;
    expect(await app.deleteMachine(_mid), isNull);
    expect(backend.events, ['remove $boxPub', 'delete $_mid']);
    expect(app.stateOf(_mid), isNull);
  });

  group('asked to go and nobody answered, the app opened again', () {
    late AppNotifier app;

    setUp(() async {
      await backend.add(box, 'machine', _mid, 'Studio');
      app = await launch();
      backend.appendsLost = true;
      expect(
        await app.deleteMachine(_mid),
        'Asked to remove Studio. Not confirmed yet.',
      );
      app.handleAppPaused();
    });

    Future<void> until(bool Function() done) async {
      for (var i = 0; i < 200 && !done(); i++) {
        await Future<void>.delayed(const Duration(milliseconds: 5));
      }
      expect(done(), isTrue);
    }

    test('says it is not confirmed still', () async {
      app = await launch(viewer: app.viewer);
      await until(() => app.machineRemovalAsked(_mid));
      final row = (await app.deviceListing()).members.singleWhere(
        (r) => r.member.pub == boxPub,
      );
      expect(row.unconfirmed, isTrue);
      expect(api.deleted, isEmpty);
    });

    test('asks once more, and says so when it is done', () async {
      backend.appendsLost = false;
      app = await launch(viewer: app.viewer);
      await until(() => !backend.state.active.containsKey(boxPub));
      await until(() => !app.machineRemovalAsked(_mid));
    });
  });

  test('taken while the list was frozen: no word of it, and the record stays, on a second press too', () async {
    await backend.add(box, 'machine', _mid, 'Studio');
    final app = await launch();
    final said = <String>[];
    app.onMachineRemoved = said.add;
    await freeze(app);
    backend.answersLost = true;
    const asked = 'Asked to remove Studio. Not confirmed yet.';
    expect(await app.deleteMachine(_mid), asked);
    expect(await listed(app), isNot(contains(boxPub)));
    expect(said, isEmpty);
    expect(app.machineRemovalAsked(_mid), isTrue);
    expect(await app.deleteMachine(_mid), asked);
    expect(api.deleted, isEmpty);
    expect(app.stateOf(_mid), isNotNull);
  });

  test('a record that fails after the sign-out says so, and the next press deletes only the record', () async {
    await backend.add(box, 'machine', _mid, 'Studio');
    final app = await launch();

    api.deleteFailure = ApiException('Request failed (500)', status: 500);
    expect(await app.deleteMachine(_mid), 'Couldn’t remove Studio. Try again.');
    expect(backend.events, ['remove $boxPub', 'delete $_mid']);
    expect(backend.state.active.containsKey(boxPub), isFalse);
    expect(app.stateOf(_mid), isNotNull, reason: 'its record is still there');

    api.deleteFailure = null;
    backend.events.clear();
    expect(await app.deleteMachine(_mid), isNull);
    expect(backend.events, ['delete $_mid']);
    expect(api.deleted, [_mid]);
    expect(app.stateOf(_mid), isNull);
  });

  test('a computer with no key in the log loses its record alone', () async {
    final app = await launch();
    final logLength = backend.entries.length;

    expect(await app.deleteMachine(_mid), isNull);

    expect(backend.events, ['delete $_mid']);
    expect(backend.entries, hasLength(logLength));
    expect(app.stateOf(_mid), isNull);
  });

  test(
    'a computer already signed out from another device loses its record alone',
    () async {
      await backend.add(ipad, 'viewer', '', 'iPad');
      await backend.add(box, 'machine', _mid, 'Studio');
      final app = await launch();
      expect(await listed(app), contains(boxPub));
      // Signed out on the iPad; this phone has not read the log since.
      await backend.removeBy(boxPub, ipad);

      expect(await app.deleteMachine(_mid), isNull);

      expect(backend.events, ['delete $_mid']);
      expect(app.stateOf(_mid), isNull);
    },
  );

  test(
    'a list that cannot be read: nothing is removed, and it says so',
    () async {
      await backend.add(box, 'machine', _mid, 'Studio');
      backend.unreadable = true;
      final app = await launch();
      const unread = 'Couldn’t read your devices. Nothing was removed.';
      expect(await app.deleteMachine(_mid), unread);
      expect(backend.events, isEmpty);
      expect(app.stateOf(_mid), isNotNull);

      // Read again, it goes, its key first.
      backend.unreadable = false;
      await app.deviceLog!.ensureRegistered();
      expect(await app.deleteMachine(_mid), isNull);
      expect(backend.events, ['remove $boxPub', 'delete $_mid']);

      // One read before and not now is not read either.
      api.onMachines = () async => [remoteMachine(_mid, name: 'Studio')];
      await backend.add(ipad, 'machine', _mid, 'Studio');
      await app.refreshMachines();
      await settle();
      backend.events.clear();
      backend.unreadable = true;
      expect(await app.deleteMachine(_mid), unread);
      expect(backend.events, isEmpty);
    },
  );

  testWidgets('from the page of one held back: its key, then its record', (
    tester,
  ) async {
    late AppNotifier app;
    await tester.runAsync(() async {
      await backend.add(box, 'machine', _mid, 'Studio');
      app = await launch();
    });
    final machine = app.stateOf(_mid)!
      ..needsLink = true
      ..linkAsk = LinkAsk.setUpAgain;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: UnlockComputer(notifier: app, machineState: machine),
        ),
      ),
    );
    Future<void> ask() async {
      await tester.tap(find.byKey(const ValueKey('unlock-remove')));
      await tester.pumpAndSettle();
    }

    await ask();
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    await tester.runAsync(settle);
    expect(backend.events, isEmpty);

    // Nobody answers the first: it says it runs, then that it was asked and not confirmed.
    const asked = 'Asked to remove Studio. Not confirmed yet.';
    final page = find.byType(UnlockComputer);
    Finder onPage(String text) =>
        find.descendant(of: page, matching: find.text(text));
    final gate = backend.removeGate = Completer<void>();
    backend.appendsLost = true;
    await ask();
    await tester.tap(find.widgetWithText(FilledButton, 'Remove'));
    await tester.pumpAndSettle();
    expect(onPage('Removing…'), findsOneWidget);
    expect(onPage(asked), findsNothing);
    gate.complete();
    backend.removeGate = null;
    for (var i = 0; i < 200 && onPage(asked).evaluate().isEmpty; i++) {
      await tester.runAsync(settle);
      await tester.pump(const Duration(milliseconds: 50));
    }
    expect(onPage(asked), findsOneWidget);
    expect(onPage('Removing…'), findsNothing);
    expect(backend.events, isEmpty);
    // The same words in the snack bar go first: it lies over the button.
    ScaffoldMessenger.of(tester.element(page)).clearSnackBars();
    await tester.pumpAndSettle();
    backend.appendsLost = false;

    await ask();
    await tester.tap(find.widgetWithText(FilledButton, 'Remove'));
    for (var i = 0; i < 200 && app.stateOf(_mid) != null; i++) {
      await tester.runAsync(settle);
      await tester.pump(const Duration(milliseconds: 50));
    }
    expect(backend.events, ['remove $boxPub', 'delete $_mid']);
    expect(app.stateOf(_mid), isNull);
    // With no computer left the account is asked again by itself, until the app is away.
    app.handleAppPaused();
  });

  group('its key removed and its record not,', () {
    late AppNotifier app;
    late E2eeIdentity again;

    Future<void> until(bool Function() done) async {
      for (var i = 0; i < 200 && !done(); i++) {
        await Future<void>.delayed(const Duration(milliseconds: 5));
      }
      expect(done(), isTrue);
    }

    /// Linked, then removed with its record's delete failing: its page says it was removed.
    Future<MachineState> halfRemoved() async {
      await backend.add(box, 'machine', _mid, 'Studio');
      app = await launch()
        ..trustSettleRound = const Duration(milliseconds: 1)
        ..trustDeniedWait = const Duration(milliseconds: 1);
      again = await E2eeIdentity.fromSeed(List.filled(32, 4));
      app.onRedialForTest = (id) => scheduleMicrotask(
        () => app.localFailureForTest(id, 4404, 'E2E_DENIED'),
      );
      api.deleteFailure = ApiException('Request failed (500)', status: 500);
      expect(
        await app.deleteMachine(_mid),
        'Couldn’t remove Studio. Try again.',
      );
      final machine = app.stateOf(_mid)!;
      expect(machine.needsLink, isTrue);
      expect(machine.linkAsk, LinkAsk.removed);
      return machine;
    }

    test(
      'then signed in again with a new key: no longer said to be removed',
      () async {
        final machine = await halfRemoved();
        await backend.add(again, 'machine', _mid, 'Studio');
        await app.deviceLog!.refresh();
        app.localFailureForTest(_mid, 4404, 'E2E_DENIED');
        await until(
          () => machine.needsLink && machine.linkAsk != LinkAsk.removed,
        );
        await settle();
        expect(machine.linkAsk, LinkAsk.refused);
      },
    );

    test(
      'then linked by its code and unlinked here: not linked, not removed',
      () async {
        final machine = await halfRemoved();
        await app.viewer.keys.pin(_mid, again.pub);
        app.connectionStatusForTest(_mid, ConnectionStatus.connected);
        expect(machine.needsLink, isFalse);
        // The fake link's own part of an unlink.
        await app.viewer.keys.unlink(_mid);
        expect(await app.unlinkMachine(_mid), isNull);
        expect(machine.linkAsk, LinkAsk.notLinked);
      },
    );
  });

  for (final otherKey in [false, true]) {
    testWidgets(
      'held back ${otherKey ? 'by another key' : 'by a new device'}, its key removed and its record not: the page says it was removed, and Remove stays till it is',
      (tester) async {
        late AppNotifier app;
        Future<void> until(bool Function() done) async {
          for (var i = 0; i < 100 && !done(); i++) {
            await tester.runAsync(settle);
            await tester.pump(const Duration(milliseconds: 50));
          }
          expect(done(), isTrue);
        }

        await tester.runAsync(() async {
          await backend.add(box, 'machine', _mid, 'Studio');
          app = await launch()
            ..trustSettleRound = const Duration(milliseconds: 1);
          final again = await E2eeIdentity.fromSeed(List.filled(32, 4));
          if (otherKey) {
            await app.viewer.keys.pin(_mid, again.pub);
          } else {
            await backend.add(ipad, 'viewer', '', 'Phone');
            await backend.removeBy(boxPub, ipad);
            await backend.add(again, 'machine', _mid, 'Studio');
          }
          await app.deviceLog!.refresh();
          await app.deviceListing();
          app.onRedialForTest = (id) => scheduleMicrotask(
            () => app.localFailureForTest(id, 4404, 'NO_PEER_LINK'),
          );
          await settle();
          app.localFailureForTest(_mid, 4404, 'NO_PEER_LINK');
        });
        final machine = app.stateOf(_mid)!;
        await until(() => machine.linkAsk == LinkAsk.setUpAgain);
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: UnlockComputer(notifier: app, machineState: machine),
            ),
          ),
        );
        expect(find.text('Studio needs a new sign-in'), findsOneWidget);

        final button = find.byKey(const ValueKey('unlock-remove'));
        Future<void> press() async {
          await tester.tap(button);
          await tester.pumpAndSettle();
          expect(find.text('Remove Studio?'), findsOneWidget);
          await tester.tap(find.widgetWithText(FilledButton, 'Remove'));
          await tester.pumpAndSettle();
        }

        backend.events.clear();
        api.deleteFailure = ApiException('Request failed (500)', status: 500);
        // Never as opened meanwhile: that would have its page go.
        final locked = <bool>{};
        void look() => locked.add(machine.needsLink);
        app.addListener(look);
        const said = 'Couldn’t remove Studio. Try again.';
        for (var pressed = 0; pressed < 2; pressed++) {
          await press();
          await until(() => find.text(said).evaluate().isNotEmpty);
          await until(
            () => find
                .text(
                  'Studio was removed from your account. Sign in to Harness on it again, or remove it here.',
                )
                .evaluate()
                .isNotEmpty,
          );
          expect(button, findsOneWidget);
          expect(find.byKey(const ValueKey('unlock-scan')), findsNothing);
          ScaffoldMessenger.of(tester.element(button)).clearSnackBars();
          await tester.pumpAndSettle();
        }
        app.removeListener(look);
        expect(locked, {true});

        // The list changes, and it is refused again: still what its page says.
        machine.linkAsk = null;
        await tester.runAsync(
          () async => backend.add(
            await E2eeIdentity.fromSeed(List.filled(32, 5)),
            'viewer',
            '',
            'Tablet',
          ),
        );
        var read = false;
        unawaited(app.deviceLog!.refresh().whenComplete(() => read = true));
        await until(() => read);
        app.localFailureForTest(_mid, 4404, 'NO_PEER_LINK');
        await until(
          () => machine.needsLink && machine.linkAsk == LinkAsk.removed,
        );

        expect(backend.events, hasLength(3));
        expect(backend.events.first, startsWith('remove '));
        expect(backend.events.skip(1), ['delete $_mid', 'delete $_mid']);

        api.deleteFailure = null;
        await press();
        await until(() => app.stateOf(_mid) == null);
        expect(backend.events, hasLength(4));
        app.handleAppPaused();
      },
    );
  }

  test('a computer on the list with no machine record here: its key goes, and what record there is', () async {
    await backend.add(box, 'machine', _mid, 'Studio');
    final app = await launch();
    api.onMachines = () async => [];
    await app.refreshMachines();
    await settle();
    expect(app.stateOf(_mid), isNull);
    api.deleteFailure = ApiException('Machine not found', status: 404);
    expect(await app.deleteMachine(_mid), isNull);
    expect(backend.events, ['remove $boxPub', 'delete $_mid']);
  });

  group(
    'Your devices: a computer set up again, its earlier key still on the list',
    () {
      late AppNotifier app;
      late E2eeIdentity again;

      Future<void> until(WidgetTester tester, bool Function() done) async {
        for (var i = 0; i < 100 && !done(); i++) {
          await tester.runAsync(settle);
          await tester.pump(const Duration(milliseconds: 50));
        }
        expect(done(), isTrue);
      }

      /// The page of the key on the list, opened, and [meanwhile] done while it is up.
      Future<void> removeListed(
        WidgetTester tester, {
        Future<void> Function()? meanwhile,
      }) async {
        final row = (await tester.runAsync(app.deviceListing))!.members
            .singleWhere((r) => r.member.pub == boxPub);
        await tester.pumpWidget(
          MaterialApp(
            home: Builder(
              builder: (context) => TextButton(
                onPressed: () => Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => DeviceDetailPage(notifier: app, row: row),
                  ),
                ),
                child: const Text('Open'),
              ),
            ),
          ),
        );
        await tester.tap(find.text('Open'));
        await tester.pumpAndSettle();
        if (meanwhile != null) await tester.runAsync(meanwhile);
        await tester.tap(find.byKey(const Key('device-detail-remove')));
        final yes = find.widgetWithText(FilledButton, 'Remove');
        await until(tester, () => yes.evaluate().isNotEmpty);
        await tester.pumpAndSettle();
        for (final line in [
          'Remove this key?',
          'Only this key goes. If Studio still uses it, Studio is signed out. '
              'To remove the whole computer, use Settings ▸ Computers.',
        ]) {
          expect(find.text(line), findsOneWidget);
        }
        await tester.tap(yes);
        await tester.pump();
        await until(tester, () => find.text('Removing…').evaluate().isEmpty);
        await tester.pumpAndSettle();
        expect(find.byType(DeviceDetailPage), findsNothing);
      }

      Future<void> open(WidgetTester tester) => tester.runAsync(() async {
        again = await E2eeIdentity.fromSeed(List.filled(32, 4));
        await backend.add(box, 'machine', _mid, 'Studio');
        app = await launch();
      });

      for (final (how, linked) in [
        ('linked here with its new key', true),
        ('linked here with the one on the list', false),
      ]) {
        testWidgets('$how: that key goes alone, and its new one comes in', (
          tester,
        ) async {
          await open(tester);
          if (linked) {
            await tester.runAsync(() => app.viewer.keys.pin(_mid, again.pub));
          }
          app.connectionStatusForTest(_mid, ConnectionStatus.connected);

          await removeListed(tester);

          expect(backend.events, ['remove $boxPub']);
          expect(app.stateOf(_mid), isNotNull);
          expect(app.machineRemovalAsked(_mid), isFalse);

          // Its place is free: its own key comes on the list, with no link asked for.
          await tester.runAsync(
            () => backend.add(again, 'machine', _mid, 'Studio'),
          );
          DeviceLogRow? now;
          unawaited(
            app.deviceLog!
                .refresh()
                .then((_) => app.deviceListing())
                .then(
                  (listing) => now = listing.members.singleWhere(
                    (r) => r.member.machineId == _mid,
                  ),
                ),
          );
          await until(tester, () => now != null);
          expect(now!.member.pub, b64e(again.pub));
          expect(now!.waits, isFalse);
          final peer = await tester.runAsync(() => app.viewer.keys.peer(_mid));
          expect(peer!.pub, again.pub);
          if (linked) expect(app.stateOf(_mid)!.needsLink, isFalse);
          app.handleAppPaused();
        });
      }

      testWidgets(
        'replaced on the list while the page was up: nothing more goes',
        (tester) async {
          await open(tester);
          await removeListed(
            tester,
            meanwhile: () async {
              await backend.add(ipad, 'viewer', '', 'iPad');
              await backend.removeBy(boxPub, ipad);
              await backend.add(again, 'machine', _mid, 'Studio');
              backend.events.clear();
              await app.deviceLog!.refresh();
            },
          );
          expect(backend.events, isEmpty);
          expect(app.stateOf(_mid), isNotNull);
          expect(backend.state.active, contains(b64e(again.pub)));
          app.handleAppPaused();
        },
      );
    },
  );

  test('a second press joins the first: one sign-out, one delete', () async {
    await backend.add(box, 'machine', _mid, 'Studio');
    final app = await launch();
    final gate = backend.removeGate = Completer<void>();

    final first = app.deleteMachine(_mid);
    final second = app.deleteMachine(_mid);
    await settle();
    expect(second, same(first));
    expect(app.machineRemoving(_mid), isTrue);

    gate.complete();
    expect(await first, isNull);
    expect(await second, isNull);
    expect(backend.events, ['remove $boxPub', 'delete $_mid']);
    expect(app.machineRemoving(_mid), isFalse);
  });
}
