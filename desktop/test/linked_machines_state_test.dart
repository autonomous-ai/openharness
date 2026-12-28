import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/auth/cli_link.dart';
import 'package:harness/core/config.dart';
import 'package:harness/state/app_state.dart';

import 'support/password_cli.dart';

/// The links this computer made, behind "Links from this computer": they stay
/// when this computer's own remote password left Tim (#6349).
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late PasswordCli cli;
  late AppNotifier app;
  setUp(() {
    cli = PasswordCli();
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      cliLink: cli,
    );
  });
  tearDown(() => app.dispose());

  test(
    'linked machine refresh joins its request and keeps known rows on failure',
    () async {
      final machine = LinkedMachine(
        machineId: 'build',
        fingerprint: 'fixture',
        linkedAt: '2026-09-19 12:00',
      );
      cli.links = CliLinkListResult(machines: [machine]);
      await app.refreshLinkedMachines();
      cli.listReply = Completer<CliLinkListResult>();
      final first = app.refreshLinkedMachines();
      final second = app.refreshLinkedMachines();
      expect(identical(first, second), isTrue);
      expect(cli.lists, 2);
      cli.listReply!.complete(
        const CliLinkListResult(error: 'Cannot load links'),
      );
      await first;
      expect(app.linkedMachines, [machine]);
      expect(app.linkedMachinesError, 'Cannot load links');
      expect(app.linkedMachinesLoading, isFalse);
      cli.listReply = null;
      cli.listFailure = StateError('fixture');
      await app.refreshLinkedMachines();
      expect(app.linkedMachines, [machine]);
      expect(
        app.linkedMachinesError,
        'Could not load linked machines. Try again.',
      );
      expect(app.linkedMachinesLoading, isFalse);
    },
  );

  test('unlink joins its request and does not restore removed rows on refresh failure', () async {
    final machine = LinkedMachine(
      machineId: 'build',
      fingerprint: 'fixture',
      linkedAt: '2026-09-19 12:00',
    );
    cli.links = CliLinkListResult(machines: [machine]);
    await app.refreshLinkedMachines();
    cli.unlinkReply = Completer<String?>();
    final first = app.unlinkMachine('build');
    final second = app.unlinkMachine('build');
    expect(identical(first, second), isTrue);
    expect(app.unlinkingMachine('build'), isTrue);
    cli.listFailure = StateError('fixture');
    cli.unlinkReply!.complete(null);
    expect(await first, isNull);
    expect(app.unlinkingMachine('build'), isFalse);
    expect(cli.unlinks, ['build']);
    expect(app.linkedMachines, isEmpty);
    expect(app.linkedMachinesError, isNotNull);
  });
}
