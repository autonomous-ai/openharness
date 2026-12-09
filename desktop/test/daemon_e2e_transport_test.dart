import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

import 'support/daemon_e2e_transport.dart';

Matcher _failsWith(String message) => throwsA(
  isA<TestFailure>().having((f) => f.message, 'message', message),
);

void main() {
  late Directory dir;

  // Under /tmp, short: a socket's path must fit `sockaddr_un` (104 bytes).
  setUp(() => dir = Directory('/tmp').createTempSync('e2e-'));
  tearDown(() => dir.deleteSync(recursive: true));

  test(
    'a missing socket path fails at once with its reason',
    () {
      expect(
        () => e2eDaemonTransport(
          port: 1,
          socketPath: null,
          noSocket: 'why',
          isWindows: false,
        ),
        _failsWith('why'),
      );
    },
    skip: Platform.isWindows,
  );

  test(
    'nothing at the path fails at once naming it',
    () {
      final path = '${dir.path}/daemon-1.sock';
      expect(
        () => e2eDaemonTransport(
          port: 1,
          socketPath: path,
          noSocket: 'why',
          isWindows: false,
        ),
        _failsWith('No daemon socket at $path'),
      );
    },
    skip: Platform.isWindows,
  );

  test(
    'a file that is not a socket fails at once',
    () {
      final path = '${dir.path}/daemon-1.sock';
      File(path).writeAsStringSync('');
      expect(
        () => e2eDaemonTransport(
          port: 1,
          socketPath: path,
          noSocket: 'why',
          isWindows: false,
        ),
        _failsWith('No daemon socket at $path'),
      );
    },
    skip: Platform.isWindows,
  );

  test(
    'a socket is dialled, never the port',
    () async {
      final path = '${dir.path}/daemon-1.sock';
      final server = await ServerSocket.bind(
        InternetAddress(path, type: InternetAddressType.unix),
        0,
      );
      addTearDown(server.close);
      final transport = e2eDaemonTransport(
        port: 1,
        socketPath: path,
        noSocket: 'why',
        isWindows: false,
      );
      expect(transport.candidate, path);
      expect(transport.portAllowed, isFalse);
      expect(transport.socketPresent, isTrue);
    },
    skip: Platform.isWindows,
  );

  test('Windows takes the daemon\'s pipe', () {
    final transport = e2eDaemonTransport(
      port: 1,
      socketPath: null,
      noSocket: 'why',
      isWindows: true,
    );
    expect(transport.trustedPipe, isNotNull);
  });
}
