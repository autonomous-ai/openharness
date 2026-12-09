// The desktop's own zoo client against a real harnessd in the daemons sandbox (daemons/e2e/sandbox.mjs).
//
// It lives here, beside the sandbox: copy it into a desktop build that has #5009's
// test/support/daemon_e2e_transport.dart and point it at the sandbox's harnessd (never the one serving your
// harnesses). It reaches harnessd over that daemon's socket, never its port: on the port, a client without the
// daemon's credential gets a cut-down status and 401s (#4996).
//
//   cp daemons/e2e/desktop_zoo_e2e_test.dart <desktop build>/desktop/test/
//   HARNESS_DAEMONS_E2E_PORT=<sandbox harnessd port> HARNESS_DAEMONS_E2E_SOCKET=<the sandbox harnessd's socket> \
//   HARNESS_DAEMONS_E2E_EXPECT=on|off flutter test test/desktop_zoo_e2e_test.dart
//
// `on`: harnessd answers with the account's zoo, and the window shows it. `off` (the server's switch off,
// harnessd's kill switch, or a harnessd from before daemons): harnessd answers that daemons are off, and
// nothing daemon-related is drawn — no daemon, no egg, no first-egg hint. A zoo read that fails (nothing
// reached harnessd, or it answered an error) fails either at once, with its reason: that is not off.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/local_key_value_store.dart';
import 'package:harness/daemons/zoo_controller.dart';

import 'support/daemon_e2e_transport.dart';

/// The zoo reads, keeping the first one that failed: the controller only logs it and asks again later.
class _Reads implements ZooTransport {
  _Reads(this.inner);
  final ZooTransport inner;
  Object? failure;
  @override
  Future<Map<String, dynamic>?> fetch() async {
    try {
      return await inner.fetch();
    } catch (error) {
      failure ??= error;
      rethrow;
    }
  }

  @override
  Future<Map<String, dynamic>?> apply(List<Map<String, dynamic>> ops) =>
      inner.apply(ops);
}

class _Memory implements LocalKeyValueStore {
  final values = <String, String>{};
  @override
  Future<String?> read(String key) async => values[key];
  @override
  Future<void> write(String key, String value) async => values[key] = value;
  @override
  Future<void> delete(String key) async => values.remove(key);
}

void main() {
  final port = Platform.environment['HARNESS_DAEMONS_E2E_PORT'];
  final expected = Platform.environment['HARNESS_DAEMONS_E2E_EXPECT'];
  if (port == null || (expected != 'on' && expected != 'off')) {
    test(
      'the zoo client against a real harnessd',
      () {},
      skip: 'Set HARNESS_DAEMONS_E2E_PORT and HARNESS_DAEMONS_E2E_EXPECT=on|off.',
    );
    return;
  }

  test('the zoo client against a real harnessd: daemons $expected', () async {
    final store = _Memory();
    final api = ApiClient(
      config: AppConfig(
        apiBaseUrl: 'http://127.0.0.1:9',
        localCliBaseUrl: 'http://127.0.0.1:$port',
      ),
      session: AuthSession(storage: store),
      // Built here, not in main, so a missing socket fails this test with its reason instead of the load.
      // ApiClient's adapter dials only the socket discovery chose (useSocket); no discovery runs here, so
      // choose it, or every read fails before it reaches harnessd.
      localTransport: e2eDaemonTransport(
        port: int.parse(port),
        socketPath: Platform.environment['HARNESS_DAEMONS_E2E_SOCKET'],
        noSocket:
            'Set HARNESS_DAEMONS_E2E_SOCKET to the sandbox harnessd\'s socket (sandbox.mjs status prints it).',
      )..useSocket(),
    );
    final zoo = ZooController(storage: store);
    addTearDown(zoo.dispose);
    final reads = _Reads(ApiZooTransport(api));
    zoo.bind('account:e2e', remote: reads);
    final deadline = DateTime.now().add(const Duration(seconds: 20));
    while (zoo.daemons == DaemonsSwitch.unknown &&
        reads.failure == null &&
        DateTime.now().isBefore(deadline)) {
      await Future<void>.delayed(const Duration(milliseconds: 50));
    }
    if (zoo.daemons == DaemonsSwitch.unknown) {
      fail(
        'The zoo read failed, so harnessd never said on or off: '
        '${reads.failure ?? 'no answer within 20 s'}',
      );
    }
    // Long enough for a retry or a guest fallback to land, too.
    await Future<void>.delayed(const Duration(seconds: 2));
    final drawn =
        zoo.loaded &&
        (zoo.zoo.daemons.isNotEmpty ||
            zoo.zoo.eggs.isNotEmpty ||
            zoo.needsHint);
    // ignore: avoid_print
    print(
      'zoo: loaded=${zoo.loaded} source=${zoo.source.name} '
      'daemons=${zoo.zoo.daemons.length} eggs=${zoo.zoo.eggs.length} '
      'hint=${zoo.needsHint} drawn=$drawn',
    );
    if (expected == 'on') {
      expect(zoo.source, ZooSource.account);
    } else {
      // Off only from harnessd's answer (a 404 or 401), never from a read that keeps failing.
      expect(
        zoo.daemons,
        DaemonsSwitch.off,
        reason: 'off: harnessd answered that daemons are off',
      );
      expect(
        drawn,
        isFalse,
        reason: 'off: no daemon, egg or first-egg hint is drawn',
      );
    }
  });
}
