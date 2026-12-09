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
// reached harnessd, or it answered an error) or an answer the window does not take fails either at once, with
// its reason: that is not off.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/local_key_value_store.dart';
import 'package:harness/daemons/zoo_controller.dart';

import 'support/daemon_e2e_transport.dart';

/// The zoo reads: whether harnessd answered (and with what), and the first read that failed, which the
/// controller only logs before asking again later.
class _Reads implements ZooTransport {
  _Reads(this.inner);
  final ZooTransport inner;
  bool answered = false;
  Map<String, dynamic>? answer;
  Object? failure;
  @override
  Future<Map<String, dynamic>?> fetch() async {
    try {
      final result = await inner.fetch();
      answered = true;
      answer = result;
      return result;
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
            'zoo: set HARNESS_DAEMONS_E2E_SOCKET to the sandbox harnessd\'s socket (sandbox.mjs status prints it).',
      )..useSocket(),
    );
    final zoo = ZooController(storage: store);
    addTearDown(zoo.dispose);
    final reads = _Reads(ApiZooTransport(api));
    zoo.bind('account:e2e', remote: reads);
    final deadline = DateTime.now().add(const Duration(seconds: 20));
    while (zoo.daemons == DaemonsSwitch.unknown &&
        !reads.answered &&
        reads.failure == null &&
        DateTime.now().isBefore(deadline)) {
      await Future<void>.delayed(const Duration(milliseconds: 50));
    }
    // The controller takes the answer in a few more async steps; once it has, nothing changes the switch.
    await pumpEventQueue();
    // Every failure worded here starts with `zoo: `: daemons.e2e.test.mjs's desktopCheck reports the first
    // such line.
    if (zoo.daemons == DaemonsSwitch.unknown) {
      final answer = reads.answer;
      fail(
        answer != null
            ? 'zoo: harnessd answered, but not with a zoo the window takes '
                  '(keys: ${answer.keys.join(', ')})'
            : 'zoo: the read failed, so harnessd never said on or off: '
                  '${reads.failure ?? 'no answer within 20 s'}',
      );
    }
    final drawn =
        zoo.loaded &&
        (zoo.zoo.daemons.isNotEmpty ||
            zoo.zoo.eggs.isNotEmpty ||
            zoo.needsHint);
    // ignore: avoid_print
    print(
      'zoo: switch=${zoo.daemons.name} loaded=${zoo.loaded} source=${zoo.source.name} '
      'daemons=${zoo.zoo.daemons.length} eggs=${zoo.zoo.eggs.length} '
      'hint=${zoo.needsHint} drawn=$drawn',
    );
    if (expected == 'on') {
      expect(
        zoo.source,
        ZooSource.account,
        reason: 'zoo: on: harnessd answered with the account\'s zoo',
      );
    } else {
      // Off only from harnessd's answer (a 404 or 401), never from a read that keeps failing.
      expect(
        zoo.daemons,
        DaemonsSwitch.off,
        reason: 'zoo: off: harnessd answered that daemons are off',
      );
      expect(
        drawn,
        isFalse,
        reason: 'zoo: off: no daemon, egg or first-egg hint is drawn',
      );
    }
  });
}
