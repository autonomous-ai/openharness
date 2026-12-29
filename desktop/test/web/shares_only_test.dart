// The browser build opens shared links only: any other address it is served at says the link is incomplete,
// signed in or not, and never the workspace, the viewer or a sign-in that leads nowhere.
@TestOn('browser')
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/screens/login_screen.dart';
import 'package:harness/sharing/shared_agent_page.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/viewer/viewer_page.dart';
import 'package:web/web.dart' as web;

import '../swarm_state_test.dart' show MemoryStore;

const _id = '11111111-1111-4111-8111-111111111111';

void main() {
  Future<AppNotifier> open(
    WidgetTester tester,
    String path,
    AppStatus status, {
    bool sharesOnly = true,
  }) async {
    final previous = web.window.location.href;
    web.window.history.replaceState(null, '', path);
    addTearDown(() => web.window.history.replaceState(null, '', previous));
    final app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(storage: MemoryStore()),
      configStore: null,
      sharesOnly: sharesOnly,
    )..status = status;
    await tester.pumpWidget(
      ProviderScope(
        overrides: [appStateProvider.overrideWithValue(app)],
        child: HarnessApp(authenticatedScreen: (_) => const Text('Workspace')),
      ),
    );
    await tester.pump();
    addTearDown(app.dispose);
    return app;
  }

  for (final status in [AppStatus.authenticated, AppStatus.unauthenticated]) {
    for (final path in [
      '/',
      '/s/x',
      '/S/$_id',
      '/callback',
      '/auth/callback',
      '/harness-web/releases/1.4.9-3818bf8a6311/index.html',
      '/?viewer=1&machine=render&agent=chair',
    ]) {
      testWidgets('$path opens nothing (${status.name})', (tester) async {
        await open(tester, path, status);
        expect(find.text('This shared link is incomplete'), findsOneWidget);
        expect(find.text('Workspace'), findsNothing);
        expect(find.byType(ViewerPage), findsNothing);
        expect(find.byType(LoginScreen), findsNothing);
        await tester.pumpWidget(const SizedBox.shrink());
      });
    }
  }

  testWidgets('a sign-in being completed is waited for, then its link opens', (
    tester,
  ) async {
    final app = await open(
      tester,
      '/auth/callback?code=c&state=s',
      AppStatus.bootstrapping,
    );
    expect(find.text('This shared link is incomplete'), findsNothing);
    web.window.history.replaceState(null, '', '/s/$_id#key=k');
    app.status = AppStatus.authenticated;
    app.notifyListeners();
    await tester.pump();
    final page = tester.widget<SharedAgentPage>(find.byType(SharedAgentPage));
    expect(page.location.id, _id);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  test('the browser build is one', () {
    final container = ProviderContainer();
    addTearDown(container.dispose);
    expect(container.read(appStateProvider).sharesOnly, isTrue);
  });

  testWidgets('without it the workspace opens as before', (tester) async {
    await open(tester, '/', AppStatus.authenticated, sharesOnly: false);
    expect(find.text('Workspace'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
