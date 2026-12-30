import 'dart:async';

import 'package:flutter_test/flutter_test.dart';

import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/local_key_value_store.dart';
import 'package:harness_mobile/e2ee/bytes.dart';
import 'package:harness_mobile/e2ee/keys.dart';
import 'package:harness_mobile/viewer/direct_auth.dart';
import 'package:harness_mobile/viewer/device_log_sync.dart';
import 'package:harness_mobile/viewer/direct_auth_api.dart';
import 'package:harness_mobile/viewer/direct_link.dart';
import 'package:harness_mobile/viewer/email_code_api.dart';
import 'package:harness_mobile/viewer/viewer_key_store.dart';

import '../e2ee/machine_session.dart' show machineId;
import '../voice_fakes.dart' show MemoryKeyValueStore;
import 'fake_http.dart';
import 'fake_relay_socket.dart';
import 'pairing_machines.dart';
import 'roster_swap_socket.dart';

/// A state file that refuses to be written — full, or locked by another process.
class _ReadOnlyStore implements LocalKeyValueStore {
  final values = <String, String>{};
  bool failReads = false;

  @override
  Future<String?> read(String key) async {
    if (failReads) throw StateError('state.json is locked');
    return values[key];
  }

  @override
  Future<void> write(String key, String value) async =>
      throw StateError('disk full');

  @override
  Future<void> delete(String key) async => values.remove(key);
}

/// The account's list at its limit, with [on] on it.
class _FullList extends Fake implements ViewerDeviceLog {
  _FullList({this.on});

  final String? on;

  @override
  Future<bool> hasRoom(String machineId) async => machineId == on;
}

/// The account's list as it is when its file cannot be read.
class _LockedList extends Fake implements ViewerDeviceLog {
  @override
  Future<bool> ownsLog() async => true;

  @override
  Future<Map<String, Object?>?> gossip() async =>
      throw StateError('state.json is locked');
}

const _config = AppConfig(apiBaseUrl: 'https://h.invalid');

/// A key store that says when a link asked for its turn.
class _Keys extends ViewerKeyStore {
  _Keys({super.storage});

  final pinAsked = Completer<void>();

  @override
  Future<bool> pin(
    String machineId,
    List<int> pub, {
    String label = '',
    bool Function()? still,
  }) {
    final turn = super.pin(machineId, pub, label: label, still: still);
    if (!pinAsked.isCompleted) pinAsked.complete();
    return turn;
  }
}

void main() {
  late E2eeIdentity machineIdentity;

  setUpAll(() async {
    machineIdentity = await E2eeIdentity.generate();
  });

  /// A phone signed in with a token it can use as it is.
  Future<DirectAuth> signedIn({bool signedIn = true}) async {
    final auth = DirectAuth(
      session: AuthSession(storage: MemoryKeyValueStore()),
      api: DirectAuthApi(config: _config, dio: FakeHttp({}).dio()),
      emailCodes: EmailCodeApi(config: _config, dio: FakeHttp({}).dio()),
    );
    if (signedIn) await auth.signIn(const IssuedTokens(token: 'tok'));
    return auth;
  }

  Future<(DirectLink, FakeRelaySocket, _Keys)> linkClient({
    LocalKeyValueStore? storage,
    bool signedIn_ = true,
  }) async {
    final socket = FakeRelaySocket();
    final keys = _Keys(storage: storage ?? MemoryKeyValueStore());
    final link = DirectLink(
      keys: keys,
      auth: await signedIn(signedIn: signedIn_),
      config: _config,
      socket: socket.factory,
    );
    return (link, socket, keys);
  }

  test('the account\'s list full: one more is refused before anything is dialled, one on it is not', () async {
    final (link, socket, keys) = await linkClient();
    CodeMachine(socket, machineIdentity, 'K7QM4XPT');
    link.deviceLog = _FullList();

    final refused = await link.connectWithCode(
      'machine-1',
      'K7QM4XPT',
      label: 'phone',
    );
    expect(refused.error, tooManyDevices);
    expect(socket.protocols, isNull);
    expect(await keys.peer('machine-1'), isNull);

    link.deviceLog = _FullList(on: 'machine-1');
    final result = await link.connectWithCode(
      'machine-1',
      'K7QM4XPT',
      label: 'phone',
    );
    expect(result.error, isNull);
    expect((await keys.peer('machine-1'))!.pub, machineIdentity.pub);
  });

  test('a swap with the list unreadable: no answer, not a throw', () async {
    final (link, socket, _) = await linkClient();
    link.deviceLog = _LockedList();
    final outcome = await link.syncGroup('machine-1', label: 'phone');
    expect(outcome.done, isFalse);
    expect(socket.protocols, isNull);
  });

  for (final another in [false, true]) {
    test(
      'a swap answered under ${another ? 'another sign-in: nothing is taken' : 'the same sign-in: taken'}',
      () async {
        final keys = ViewerKeyStore(storage: MemoryKeyValueStore());
        await keys.pin(machineId, machineIdentity.pub);
        final other = await E2eeIdentity.generate();
        var signIn = 1;
        final link = DirectLink(
          keys: keys,
          auth: await signedIn(),
          config: _config,
          socket: rosterSwapSocket(machineIdentity, (_) {
            if (another) signIn++;
            return {
              'members': [
                {
                  'pub': b64e(other.pub),
                  'kind': 'machine',
                  'machineId': 'b' * 32,
                  'label': 'b',
                  'at': 5,
                },
              ],
              'removed': <Object?>[],
            };
          }).factory,
        )..signIn = () => signIn;
        final outcome = await link.syncGroup(machineId, label: 'phone');
        expect(outcome.done, !another);
        expect(await keys.peer('b' * 32), another ? isNull : isNotNull);
      },
    );
  }

  group('by the Add Phone code', () {
    test('pins the machine it paired with, and lists it', () async {
      final (link, socket, keys) = await linkClient();
      final machine = CodeMachine(socket, machineIdentity, 'K7QM-4XPT');
      final result = await link.connectWithCode(
        'machine-1',
        'k7qm4xpt',
        label: 'iPhone',
      );
      expect(result.error, isNull);
      expect(result.fingerprint, fingerprint(machineIdentity.pub));
      expect(machine.pinned, (await keys.identity()).pub);
      expect((await keys.peer('machine-1'))!.pub, machineIdentity.pub);
      expect(socket.protocols, ['tok']);
      final listed = (await link.list()).machines.single;
      expect(listed.machineId, 'machine-1');
      expect(listed.fingerprint, fingerprint(machineIdentity.pub));
      expect(listed.linkedAt, matches(RegExp(r'^\d{4}-\d\d-\d\d \d\d:\d\d$')));
    });

    for (final (moment, waits) in [
      ('as it is answered', false),
      ('while the link waits to be kept', true),
    ]) {
      test('signed in again $moment: not linked', () async {
        final (link, socket, keys) = await linkClient();
        var signIn = 1;
        link.signIn = () => signIn;
        CodeMachine(socket, machineIdentity, 'K7QM4XPT');
        final turn = Completer<void>();
        if (waits) {
          // Another change of the links, before it in the queue.
          unawaited(
            keys.adopt(
              'machine-2',
              machineIdentity.pub,
              unless: () async {
                await turn.future;
                return true;
              },
            ),
          );
        }
        final answer = socket.onFrame!;
        socket.onFrame = (frame) {
          if (!waits && frame['type'] == 'e2e_pake') signIn++;
          answer(frame);
        };
        final linking = link.connectWithCode(
          'machine-1',
          'K7QM4XPT',
          label: 'phone',
        );
        if (waits) {
          await keys.pinAsked.future;
          signIn++;
          turn.complete();
        }
        final result = await linking;
        expect(result.linkedMachineId, isNull);
        expect(
          result.error,
          'Couldn’t pair with the computer. Open Add Phone… on it again and '
          'scan the new code.',
        );
        expect(await keys.peers(), isEmpty);
      });
    }

    test('each failure reads as a sentence, never a bare code', () async {
      for (final (code, expected) in [
        (
          'CODE_MISMATCH',
          'That code didn’t match. Scan the new one on Studio Mac.',
        ),
        ('TIMEOUT', 'Keep “Add Phone” open on Studio Mac, then scan again.'),
        (
          'PAIRING_BUSY',
          'Studio Mac is pairing with something else. Try again.',
        ),
        (
          'EXPIRED',
          'Couldn’t pair with Studio Mac. Open Add Phone… on it again and '
              'scan the new code.',
        ),
      ]) {
        final (link, socket, keys) = await linkClient();
        socket.onFrame = (frame) {
          if (frame['type'] == 'machine_select') {
            socket.emit('connected', {'machineId': 'machine-1'});
          } else if (frame['type'] == 'e2e_pair_intent') {
            socket.emit('e2e_pair_intent_result', {
              'requestId': (frame['payload'] as Map)['requestId'],
              'error': code,
            });
          }
        };
        final result = await link.connectWithCode(
          'machine-1',
          'x',
          label: 'iPhone',
          displayName: 'Studio Mac',
        );
        expect(result.error, expected);
        expect(await keys.peers(), isEmpty);
      }
    });

    test('with no name, it is "the computer"', () async {
      final (link, socket, _) = await linkClient();
      socket.onFrame = (frame) {
        if (frame['type'] == 'machine_select') {
          socket.emit('machine_select_error', {
            'machineId': 'machine-1',
            'error': 'CODE_MISMATCH',
          });
        }
      };
      final result = await link.connectWithCode('machine-1', 'x', label: 'i');
      expect(
        result.error,
        'That code didn’t match. Scan the new one on the computer.',
      );
    });

    test('signed out: said, and nothing dialled', () async {
      final (link, socket, _) = await linkClient(signedIn_: false);
      final result = await link.connectWithCode('machine-1', 'x', label: 'i');
      expect(result.error, 'Not signed in.');
      expect(socket.dialled, isNull);
    });
  });

  // ⚠️ A link client answers with a result, never an exception: the page of the computer awaits it with
  // its button disabled and no catch, so a throw here left it spinning for good — and the
  // QR's pairing screen on "Pairing…" with no way on.
  group('a state file that will not cooperate', () {
    test('an identity that cannot be read is an error, not a throw', () async {
      final storage = _ReadOnlyStore()..failReads = true;
      final (link, socket, _) = await linkClient(storage: storage);
      final byCode = await link.connectWithCode('machine-1', 'x', label: 'i');
      expect(byCode.error, isNotNull);
      expect(socket.dialled, isNull);
    });

    test('a pin that cannot be saved is an error, not a throw', () async {
      final storage = _ReadOnlyStore();
      final (link, socket, _) = await linkClient(storage: storage);
      // The identity has to exist to pair at all; the pin is what cannot be written.
      storage.values['viewer_e2ee_identity_seed'] =
          'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';
      CodeMachine(socket, machineIdentity, 'K7QM');
      final result = await link.connectWithCode(
        'machine-1',
        'K7QM',
        label: 'i',
      );
      expect(result.error, isNotNull);
      expect(result.linkedMachineId, isNull);
    });
  });

  test('unlinking a machine that was never linked says so', () async {
    final (link, _, keys) = await linkClient();
    expect(await link.unlink('ghost'), 'ghost is not linked.');
    await keys.pin('m', machineIdentity.pub);
    expect(await link.unlink('m'), isNull);
    expect((await link.list()).machines, isEmpty);
  });
}
