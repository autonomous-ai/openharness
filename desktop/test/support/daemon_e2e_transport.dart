import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/ws/local_daemon_transport.dart';
import 'package:harness/ws/trusted_pipe.dart';

/// The transport an end-to-end test hands [WsConn.localTransport]: the daemon's
/// Unix socket (its pipe on Windows), never its loopback port.
///
/// The daemon answers a credential-less client on its port with a cut-down
/// status and refuses the rest (audit H1, #4997), so a test that fell back to
/// TCP would only wait out its deadline. With no socket to dial, the test
/// fails at once with the reason instead.
///
/// [port] is the daemon's configured PORT, which names its pipe on Windows.
/// [socketPath] is ignored on Windows; elsewhere, null means no socket can
/// exist for that daemon, and the test fails with [noSocket]. [environment]
/// says whose data folder holds the Windows pipe record. [isWindows] is for
/// tests, [Platform.isWindows] by default.
LocalDaemonTransport e2eDaemonTransport({
  required int port,
  required String? socketPath,
  required String noSocket,
  Map<String, String>? environment,
  bool? isWindows,
}) {
  if (isWindows ?? Platform.isWindows) {
    return LocalDaemonTransport(
      trustedPipe: TrustedPipe.forPort(port, environment: environment),
    );
  }
  if (socketPath == null) fail(noSocket);
  if (FileSystemEntity.typeSync(socketPath, followLinks: false) !=
      FileSystemEntityType.unixDomainSock) {
    fail('No daemon socket at $socketPath');
  }
  // A candidate makes portAllowed false: WsConn dials only the socket.
  return LocalDaemonTransport(candidate: () => socketPath);
}
