/// Tim and a Harness.app from before the rename open at once (#5407): Tim
/// opened beside Harness took over its daemon and every agent's terminal
/// ended; open side by side, the two restarted the daemon under each other
/// 39 times in 3.5 minutes. Now Tim steps back while Harness is open, says
/// so, and goes on once Harness has quit.
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/core/other_copies.dart';
import 'package:harness/state/app_state.dart';

import 'boot_flow_widget_test.dart' show makeNotifier;

const line = 'Quit Harness to finish moving to Tim.';
const harness = OpenCopy('/Applications/Harness.app', 501);

/// This Mac's other copies, as macOS would report them.
class FakeCopies extends OtherCopies {
  FakeCopies(List<OpenCopy> open)
    : super(list: () async => const [], quit: (_) async {}) {
    update(open);
  }

  final quitAsked = <String>[];

  @override
  Future<void> refresh() async {}

  @override
  Future<void> quitLegacy() async {
    quitAsked.addAll([
      for (final copy in open)
        if (copy.legacy) copy.bundle,
    ]);
  }
}

void main() {
  Future<bool Function()> mount(WidgetTester tester, FakeCopies copies) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1280, 800);
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final app = makeNotifier(AppStatus.authenticated);
    addTearDown(app.dispose);
    var created = false;
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          appStateProvider.overrideWith((ref) {
            created = true;
            return app;
          }),
        ],
        child: HarnessApp(
          deferFirstScreen: false,
          otherCopies: copies,
          authenticatedScreen: (_) => const _Workspace(),
        ),
      ),
    );
    return () => created;
  }

  testWidgets('Tim waits for an open Harness, asks it to quit, then opens', (
    tester,
  ) async {
    final copies = FakeCopies([harness]);
    final created = await mount(tester, copies);

    expect(find.text(line), findsOneWidget);
    expect(created(), isFalse, reason: 'no app state while Harness is open');
    expect(find.byType(RootShell), findsNothing);

    await tester.tap(find.widgetWithText(FilledButton, 'Quit Harness'));
    await tester.pump();
    expect(copies.quitAsked, [harness.bundle]);
    // Asked is not quit: Harness may ask the person first.
    expect(created(), isFalse);
    expect(find.text(line), findsOneWidget);

    copies.update(const []);
    await tester.pump(); // Hears it.
    await tester.pump(); // Builds the app.
    expect(created(), isTrue);
    expect(find.text('Workspace 0'), findsOneWidget);
    expect(find.text(line), findsNothing);
  });

  testWidgets('Harness opened while Tim runs: Tim steps back until it quits', (
    tester,
  ) async {
    final copies = FakeCopies(const []);
    await mount(tester, copies);
    expect(find.text(line), findsNothing);
    await tester.tap(find.byKey(const Key('workspace-count')));
    await tester.pump();
    expect(find.text('Workspace 1'), findsOneWidget);

    copies.update(const [harness]);
    await tester.pump();
    expect(find.text(line), findsOneWidget);
    expect(
      find.text('Workspace 1'),
      findsNothing,
      reason: 'the workspace is hidden',
    );
    expect(
      find.text('Workspace 1', skipOffstage: false),
      findsOneWidget,
      reason: 'and kept, not built again',
    );

    await tester.tap(find.widgetWithText(FilledButton, 'Quit Harness'));
    await tester.pump();
    expect(copies.quitAsked, [harness.bundle]);

    copies.update(const []);
    await tester.pump();
    expect(find.text(line), findsNothing);
    expect(find.text('Workspace 1'), findsOneWidget);
  });

  testWidgets('another Tim open is not a reason to step back', (tester) async {
    final copies = FakeCopies(const [OpenCopy('/Volumes/Tim/Tim.app', 502)]);
    await mount(tester, copies);
    expect(find.text(line), findsNothing);
    expect(find.text('Workspace 0'), findsOneWidget);
  });
}

/// A workspace with a state of its own, to tell kept from built again.
class _Workspace extends StatefulWidget {
  const _Workspace();

  @override
  State<_Workspace> createState() => _WorkspaceState();
}

class _WorkspaceState extends State<_Workspace> {
  var _count = 0;

  @override
  Widget build(BuildContext context) => Scaffold(
    body: Center(
      child: TextButton(
        key: const Key('workspace-count'),
        onPressed: () => setState(() => _count++),
        child: Text('Workspace $_count'),
      ),
    ),
  );
}
