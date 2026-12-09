import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/auth/cli_login.dart';
import 'package:harness/bootstrap/environment_provisioner.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/local_key_value_store.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/settings/config_store.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/widgets/sign_in_step.dart';

import '../tool/native_benchmark/connected_main.dart';

/// The connected benchmark's own notifier, kept off the daemon a unit test
/// must not reach. The product keeps its required sign-in page for this same
/// signed-out launch: `boot_flow_widget_test.dart`, "ready pre-flight is
/// visible while auth resolves, then opens login".
class _Fixture extends ConnectedFixtureApp {
  _Fixture()
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: ConfigStore(storage: _Memory()),
        cliLogin: _SignedOut(),
        environmentProvisioner: _Ready(),
      );

  @override
  Future<void> ensureCliDaemonReady() async {}

  @override
  Future<bool> refreshMachines() async => true;
}

class _SignedOut extends CliLogin {
  @override
  Future<CliAuthStatus> checkStatus() async =>
      const CliAuthStatus(loggedIn: false);
}

class _Ready extends EnvironmentProvisioner {
  _Ready() : super(isMacOS: true);

  @override
  Future<EnvironmentReadiness> ensureReady({
    required void Function(EnvironmentReadiness value) onProgress,
    EnvironmentReadiness? resumeFrom,
    bool install = true,
    EnvironmentSetupMode? mode,
  }) async {
    final ready = EnvironmentReadiness(
      steps: {
        for (final step in EnvironmentStep.values)
          step: EnvironmentStepStatus.ready,
      },
      phase: EnvironmentSetupPhase.ready,
    );
    onProgress(ready);
    return ready;
  }
}

class _Memory implements LocalKeyValueStore {
  final _values = <String, String>{};

  @override
  Future<String?> read(String key) async => _values[key];

  @override
  Future<void> write(String key, String value) async => _values[key] = value;

  @override
  Future<void> delete(String key) async => _values.remove(key);
}

void main() {
  testWidgets(
    'the connected benchmark opens its signed-out workspace, not the sign-in page',
    (tester) async {
      final app = _Fixture();
      await tester.pumpWidget(
        ProviderScope(
          overrides: [appStateProvider.overrideWithValue(app)],
          child: HarnessApp(
            authenticatedScreen: (app) => SwarmScreen(notifier: app),
          ),
        ),
      );

      await app.bootstrap();
      await tester.pump();

      expect(app.status, AppStatus.authenticated);
      expect(app.signedIn, isFalse);
      expect(find.byType(SignInStep), findsNothing);
      expect(find.byType(SwarmScreen), findsOneWidget);
      app.dispose();
    },
  );
}
