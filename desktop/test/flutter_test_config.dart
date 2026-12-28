import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/agent_messages/update_harness.dart';

import 'support/test_home.dart';
import 'support/windows_test_stack.dart'
    if (dart.library.js_interop) 'support/windows_test_stack_web.dart';

/// Runs before every test file under `test/`.
///
/// A `testWidgets` that never finishes waits the binding's own default — ten minutes — and ignores
/// `flutter test --timeout` (measured): a handful of hung tests turned a five-minute suite into
/// forty to sixty. Two minutes is far above anything that passes here; a test that really needs
/// longer (the e2e suites) says so with its own `timeout:`, which still wins.
///
/// ⚠️ Setting it means creating the test binding for EVERY file, and the binding installs
/// flutter_test's `HttpClient` mock — every request answers 400 — process-wide. Files that are not
/// widget tests never used to get it, and theirs talk to real loopback servers (the daemon's status,
/// the updater's manifest, the API client): over a hundred of them failed. [_LoopbackOnly] replaces
/// the mock with what it was for: no request leaves the machine, and loopback works as it did.
///
/// Never the person's home either (#5923): [useTestHome] gives each test file a home of its own and
/// fails a test that reaches the real one.
Future<void> testExecutable(FutureOr<void> Function() testMain) async {
  takeWholeStack();
  final binding = TestWidgetsFlutterBinding.ensureInitialized();
  if (binding is AutomatedTestWidgetsFlutterBinding) {
    binding.defaultTestTimeout = const Timeout(Duration(minutes: 2));
  }
  HttpOverrides.global = _LoopbackOnly();
  // Never the developer's daemon (18473) or the real `harness update`.
  daemonVersionReader = (_, _) async => null;
  harnessUpdateRunner = (_) async => false;
  // A browser has no home folder.
  if (!kIsWeb) useTestHome();
  await testMain();
}

class _LoopbackOnly extends HttpOverrides {
  @override
  HttpClient createHttpClient(SecurityContext? context) {
    final client = super.createHttpClient(context);
    // A test that needs its own connection (the daemon's Unix socket) sets its own factory, which
    // replaces this one — so only plain host connections are checked here.
    client.connectionFactory = (uri, proxyHost, proxyPort) {
      final host = proxyHost ?? uri.host;
      final port = proxyPort ?? uri.port;
      if (!_isLoopback(host)) {
        throw SocketException(
          'Network is disabled in tests ($host). Use a loopback server or inject a transport.',
        );
      }
      return uri.isScheme('https') || uri.isScheme('wss')
          ? SecureSocket.startConnect(host, port, context: context)
          : Socket.startConnect(host, port);
    };
    return client;
  }
}

bool _isLoopback(String host) {
  if (host == 'localhost') return true;
  final address = InternetAddress.tryParse(host);
  return address != null && address.isLoopback;
}
