// A tile whose machine can't be opened is not a dead end.
//
// It says why in one line, where the person is looking, and its button goes on: to the machine's page, which
// says what to do, or to the account's devices when it is this computer's own place on that list. The page
// closes on its own the moment the machine can be opened.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/account_devices.dart' show LinkStep;
import 'package:harness/state/app_state.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/widgets/link_machine_screen.dart';
import 'package:harness/widgets/pane_grid.dart';

import 'support/password_cli.dart';
import 'swarm_screen_test.dart' show terminal;

const _cantReach =
    'Can’t reach build-box yet. Check that it is signed in to your account.';

void main() {
  late AppNotifier app;

  AppNotifier appWith() {
    final built = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      cliLink: PasswordCli(),
    )..hasNavigationRail = false;
    const machine = Machine(
      machineId: 'remote-1',
      authMode: MachineAuthMode.remote,
      name: 'build-box',
    );
    built.machines = [machine];
    built.machineStates['remote-1'] = MachineState(machine)
      ..nodeOnline = true
      ..needsLink = true
      ..agentLoadStatus = AgentLoadStatus.needsLink
      ..agents = [const Agent(id: 'a0', name: 'A0', terminalAvailable: true)];
    return built;
  }

  Future<void> pump(WidgetTester tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1100, 760);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ListenableBuilder(
            listenable: app,
            builder: (_, _) => PaneGrid(notifier: app, swarmMode: false),
          ),
        ),
      ),
    );
    await tester.pump();
  }

  Future<void> finish(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  }

  /// A tile on the unlinked machine, with nothing attached to it.
  void placeEmptyPane() {
    app.activeSwarm.panes.add(
      TerminalPane(id: 1, machineId: 'remote-1', agentId: 'a0'),
    );
  }

  /// A tile that still shows its last screen.
  void placeOpenPane() {
    app.adoptSessionForTest(terminal('a0', <TerminalBinaryFrame>[]));
    app.panes.single.machineId = 'remote-1';
  }

  final page = find.byType(LinkMachineScreen);
  Finder onPage(String text) =>
      find.descendant(of: page, matching: find.text(text));

  testWidgets('the tile says why, and its button opens the machine’s page', (
    tester,
  ) async {
    app = appWith();
    placeEmptyPane();
    await pump(tester);

    expect(find.text(_cantReach), findsOneWidget);
    expect(find.textContaining('password'), findsNothing);
    await tester.tap(find.text('Details'));
    await tester.pumpAndSettle();
    expect(onPage(_cantReach), findsOneWidget);
    expect(onPage('Try again'), findsOneWidget);
    expect(find.byType(TextField), findsNothing);

    // Let in from the other side: the page has nothing left to say.
    app.stateOf('remote-1')!.needsLink = false;
    app.notifyListeners();
    await tester.pumpAndSettle();
    expect(page, findsNothing);
    await finish(tester);
  });

  testWidgets('a tile still showing its last screen gets the same way out', (
    tester,
  ) async {
    app = appWith();
    placeOpenPane();
    await pump(tester);

    // The header's own button, over the retained output — the detail sits in
    // its tooltip, so the label is what is on screen.
    expect(page, findsNothing);
    await tester.tap(find.text('Not connected'));
    await tester.pumpAndSettle();
    expect(onPage(_cantReach), findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(page, findsNothing);
    await finish(tester);
  });

  testWidgets('off as well: a tile says that after why', (tester) async {
    const line = 'build-box needs a new sign-in';
    AppNotifier asked() => appWith()
      ..localFailureForTest('remote-1', 4404, 'MACHINE_SET_UP_AGAIN')
      ..stateOf('remote-1')!.nodeOnline = false;
    app = asked();
    placeEmptyPane();
    await pump(tester);
    expect(find.text('$line\nOffline'), findsOneWidget);
    await finish(tester);

    app = asked();
    placeOpenPane();
    await pump(tester);
    expect(find.text('Not connected · Offline'), findsWidgets);
    expect(find.text(line), findsOneWidget);
    expect(find.text('Details'), findsOneWidget);
    await finish(tester);
  });

  for (final open in [false, true]) {
    testWidgets(
      'only off, ${open ? 'still showing its last screen' : 'empty'}: its state, once, and no button',
      (tester) async {
        app = appWith()..stateOf('remote-1')!.nodeOnline = false;
        open ? placeOpenPane() : placeEmptyPane();
        await pump(tester);
        expect(find.text('Not connected · Offline'), findsOneWidget);
        expect(find.textContaining('Can’t reach'), findsNothing);
        for (final message in tester.widgetList<Tooltip>(
          find.byType(Tooltip),
        )) {
          expect(message.message ?? '', isNot(contains('Can’t reach')));
        }
        expect(find.text('Details'), findsNothing);
        expect(find.text('Try again'), findsNothing);
        await finish(tester);
      },
    );

    testWidgets(
      'off, with a list to review, ${open ? 'still showing its last screen' : 'empty'}: that, with the way there',
      (tester) async {
        app = appWith()
          ..stateOf('remote-1')!.nodeOnline = false
          ..deviceListNeedsReviewForTest = true;
        open ? placeOpenPane() : placeEmptyPane();
        await pump(tester);
        expect(
          find.textContaining('Your device list needs a review.'),
          findsOneWidget,
        );
        // Its page and its row in Machines take their words from here.
        final words = app.whyNotOpened('remote-1', device: null)!;
        expect(words.line, 'Your device list needs a review.');
        expect(words.steps, [LinkStep.devices]);
        await tester.tap(find.text('Your devices'));
        await tester.pump();
        expect(app.machinesRequest, (phones: false));
        await finish(tester);
      },
    );
  }

  for (final (reason, label, line, action) in [
    (
      'MACHINE_REMOVED',
      'Not connected',
      'build-box was removed from your account.',
      'Details',
    ),
    (
      'MACHINE_SET_UP_AGAIN',
      'Not connected',
      'build-box needs a new sign-in',
      'Details',
    ),
    (
      'E2EE_WELCOME_INVALID',
      'Not connected',
      'build-box answers with another code. Look on build-box: it says what to do.',
      'Details',
    ),
    (
      'E2E_DENIED',
      'Not connected',
      'build-box doesn’t let this computer in. Look on build-box: it says what to do.',
      'Details',
    ),
    (
      'TOO_MANY',
      'Too many devices',
      'Your account has too many devices. Remove ones you no longer use.',
      'Your devices',
    ),
  ]) {
    Future<void> press(WidgetTester tester) async {
      await tester.tap(find.text(action));
      await tester.pumpAndSettle();
      if (action == 'Your devices') {
        expect(app.machinesRequest, (phones: false));
        expect(page, findsNothing);
      } else {
        expect(
          find.descendant(of: page, matching: find.textContaining(line)),
          findsOneWidget,
          reason: 'its page says it too',
        );
      }
    }

    testWidgets('$reason: an empty tile says it, and offers $action', (
      tester,
    ) async {
      app = appWith()..localFailureForTest('remote-1', 4404, reason);
      placeEmptyPane();
      await pump(tester);

      expect(find.text(line), findsOneWidget);
      expect(find.text(_cantReach), findsNothing);
      await press(tester);
      await finish(tester);
    });

    testWidgets(
      '$reason while a harness is open: its tile stays, says it, and offers $action',
      (tester) async {
        app = appWith()..stateOf('remote-1')!.needsLink = false;
        placeOpenPane();
        final session = app.panes.single.session;
        await pump(tester);
        expect(find.text(line), findsNothing);

        app.localFailureForTest('remote-1', 4404, reason);
        await tester.pump();
        expect(app.panes.single.session, same(session));
        expect(
          find.text(
            reason == 'TOO_MANY' ? 'Remove ones you no longer use.' : line,
          ),
          findsOneWidget,
        );
        expect(find.text(label), findsWidgets);
        await press(tester);
        await finish(tester);
      },
    );

    testWidgets('$reason, then no reason: only that it can’t be reached', (
      tester,
    ) async {
      app = appWith()
        ..localFailureForTest('remote-1', 4404, reason)
        ..localFailureForTest('remote-1', 4404, 'NO_PEER_LINK');
      placeEmptyPane();
      await pump(tester);

      expect(find.text(line), findsNothing);
      expect(find.text(_cantReach), findsOneWidget);
      expect(find.text('Details'), findsOneWidget);
      await finish(tester);
    });
  }

  testWidgets('a linked machine says nothing about linking', (tester) async {
    app = appWith();
    app.stateOf('remote-1')!
      ..needsLink = false
      ..agentLoadStatus = AgentLoadStatus.loaded
      ..terminalCapabilityAvailable = true;
    placeEmptyPane();
    await pump(tester);

    expect(find.text('Details'), findsNothing);
    expect(find.text(_cantReach), findsNothing);
    await finish(tester);
  });

  // This app's own copy of the device log is frozen until its list is reviewed, or found no room: it is let
  // in nowhere new until then, so the tile sends the person to that list and to nothing else.
  for (final open in [false, true]) {
    final tile = open ? 'one still showing its last screen' : 'an empty tile';
    for (final (name, line, prepare)
        in <(String, String, void Function(AppNotifier))>[
          (
            'to review',
            'Your device list needs a review.',
            (app) => app.deviceListNeedsReviewForTest = true,
          ),
          (
            'full',
            'This device couldn’t join: your account has too many devices. Remove ones you no longer use.',
            (app) => app.deviceListTooManyForTest = true,
          ),
        ]) {
      testWidgets('a list $name, on $tile: said, with the way there', (
        tester,
      ) async {
        app = appWith();
        prepare(app);
        open ? placeOpenPane() : placeEmptyPane();
        await pump(tester);

        expect(find.textContaining(line), findsOneWidget);
        expect(find.text('Details'), findsNothing);
        await tester.tap(find.text('Your devices'));
        await tester.pump();
        expect(app.machinesRequest, (phones: false));
        await finish(tester);
      });
    }
  }
}
