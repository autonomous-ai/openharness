// A tile whose machine is not linked is not a dead end.
//
// It used to say "<machine> is not linked to this computer yet." and stop
// there: the only way on was to know that ⌘M opens the Machines panel, find
// the row and press Connect. The way in belongs where the person is looking,
// so the tile asks for the machine's remote password itself — the same card
// the panel opens, which closes on its own the moment the link lands.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/auth/cli_link.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/widgets/device_list_review.dart';
import 'package:harness/widgets/link_machine_screen.dart';
import 'package:harness/widgets/machine_picker_form.dart';
import 'package:harness/widgets/pane_grid.dart';

import 'swarm_screen_test.dart' show terminal;

class _Link implements CliLink {
  _Link(this.onConnect);
  final Future<CliLinkConnectResult> Function(String machineId, String password)
  onConnect;
  final asked = <String>[];

  @override
  Future<CliLinkConnectResult> connect(
    String machineId,
    String password, {
    void Function(String stage)? onProgress,
    String? displayName,
  }) {
    asked.add(password);
    return onConnect(machineId, password);
  }

  @override
  Future<RemotePasswordSetResult> setRemotePassword(String password) async =>
      const RemotePasswordSetResult();

  @override
  Future<RemotePasswordStatus> remotePasswordStatus() async =>
      const RemotePasswordStatus(hasPassword: false);

  @override
  Future<String?> clearRemotePassword() async => null;

  @override
  Future<CliLinkListResult> list() async => const CliLinkListResult();

  @override
  Future<String?> unlink(String machineId) async => null;
}

void main() {
  late _Link link;
  late AppNotifier app;

  AppNotifier appWith({bool local = false}) {
    final built = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      cliLink: link,
    )..hasNavigationRail = false;
    const machine = Machine(
      machineId: 'remote-1',
      authMode: MachineAuthMode.remote,
      name: 'build-box',
    );
    built.machines = [machine];
    built.machineStates['remote-1'] = MachineState(machine)
      ..localOnly = local
      ..nodeOnline = true
      ..needsLink = true
      ..agentLoadStatus = AgentLoadStatus.needsLink
      ..agents = [const Agent(id: 'a0', name: 'A0', terminalAvailable: true)];
    return built;
  }

  setUp(() {
    link = _Link(
      (machineId, _) async => CliLinkConnectResult(linkedMachineId: machineId),
    );
  });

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

  testWidgets('the tile says how, and its button asks for the password', (
    tester,
  ) async {
    app = appWith();
    placeEmptyPane();
    await pump(tester);

    expect(
      find.textContaining('is not linked to this computer yet'),
      findsOneWidget,
    );
    expect(
      find.textContaining('remote password'),
      findsWidgets,
      reason: 'the sentence says what the button will ask for',
    );

    await tester.tap(find.text('Link…'));
    await tester.pumpAndSettle();
    expect(
      find.byKey(const Key('remote-password-connect-field')),
      findsOneWidget,
    );
    await finish(tester);
  });

  testWidgets('the password links the machine and the card closes itself', (
    tester,
  ) async {
    app = appWith();
    placeEmptyPane();
    await pump(tester);
    await tester.tap(find.text('Link…'));
    await tester.pumpAndSettle();

    await tester.enterText(
      find.byKey(const Key('remote-password-connect-field')),
      'correct horse battery staple',
    );
    await tester.tap(find.text('Link machine'));
    await tester.pumpAndSettle();

    expect(link.asked, ['correct horse battery staple']);
    expect(app.stateOf('remote-1')!.needsLink, isFalse);
    expect(
      find.byKey(const Key('remote-password-connect-field')),
      findsNothing,
      reason: 'the card is done the moment the link lands',
    );
    await finish(tester);
  });

  testWidgets('a tile still showing its last screen gets the same way out', (
    tester,
  ) async {
    app = appWith();
    final session = terminal('a0', <TerminalBinaryFrame>[]);
    app.adoptSessionForTest(session);
    app.panes.single.machineId = 'remote-1';
    await pump(tester);

    // The header's own button, over the retained output — the detail sits in
    // its tooltip, so the label is what is on screen.
    expect(
      find.byKey(const Key('remote-password-connect-field')),
      findsNothing,
      reason: 'nothing asked yet',
    );
    await tester.tap(find.text('Link required'));
    await tester.pumpAndSettle();
    expect(
      find.byKey(const Key('remote-password-connect-field')),
      findsOneWidget,
    );
    await finish(tester);
  });

  for (final (reason, line, action) in [
    ('MACHINE_REMOVED', 'build-box was removed from your account.', 'Link…'),
    (
      'MACHINE_SET_UP_AGAIN',
      'build-box was set up again. Link it again to open it.',
      'Link…',
    ),
    (
      'TOO_MANY',
      'Your account has too many devices. Remove ones you no longer use.',
      'Machines',
    ),
  ]) {
    Future<void> press(WidgetTester tester) async {
      await tester.tap(find.text(action));
      await tester.pumpAndSettle();
      final field = find.byKey(const Key('remote-password-connect-field'));
      if (action == 'Machines') {
        expect(app.machinesRequest, (phones: false));
        expect(field, findsNothing);
      } else {
        expect(field, findsOneWidget);
        expect(
          find.descendant(
            of: find.byType(LinkMachineScreen),
            matching: find.text(line),
          ),
          findsOneWidget,
          reason: 'the link window says it too',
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
      expect(find.textContaining('is not linked'), findsNothing);
      await press(tester);
      await finish(tester);
    });

    testWidgets(
      '$reason while a harness is open: its tile stays, says it, and offers $action',
      (tester) async {
        app = appWith()..stateOf('remote-1')!.needsLink = false;
        final session = terminal('a0', <TerminalBinaryFrame>[]);
        app.adoptSessionForTest(session);
        app.panes.single.machineId = 'remote-1';
        await pump(tester);
        expect(find.text(line), findsNothing);

        app.localFailureForTest('remote-1', 4404, reason);
        await tester.pump();
        expect(app.panes.single.session, same(session));
        expect(
          find.text(
            action == 'Machines' ? 'Remove ones you no longer use.' : line,
          ),
          findsOneWidget,
        );
        expect(
          find.text(
            action == 'Machines' ? 'Too many devices' : 'Link required',
          ),
          findsWidgets,
        );
        await press(tester);
        await finish(tester);
      },
    );

    testWidgets('$reason, then only that it needs a link: as before', (
      tester,
    ) async {
      app = appWith()
        ..localFailureForTest('remote-1', 4404, reason)
        ..localFailureForTest('remote-1', 4404, 'NO_PEER_LINK');
      placeEmptyPane();
      await pump(tester);

      expect(find.text(line), findsNothing);
      expect(find.textContaining('is not linked'), findsOneWidget);
      expect(find.text('Link…'), findsOneWidget);
      await finish(tester);
    });
  }

  testWidgets(
    'no room for a machine: its link window offers Machines alone, and the password once there is room',
    (tester) async {
      app = appWith()..localFailureForTest('remote-1', 4404, 'NO_PEER_LINK');
      placeEmptyPane();
      await pump(tester);
      await tester.tap(find.text('Link…'));
      await tester.pumpAndSettle();
      final field = find.byKey(const Key('remote-password-connect-field'));
      Finder inWindow(String text) => find.descendant(
        of: find.byType(LinkMachineScreen),
        matching: find.text(text),
      );
      expect(field, findsOneWidget);

      app.localFailureForTest('remote-1', 4404, 'TOO_MANY');
      await tester.pumpAndSettle();
      expect(
        inWindow(
          'Your account has too many devices. Remove ones you no longer use.',
        ),
        findsOneWidget,
      );
      expect(field, findsNothing);
      expect(find.textContaining('remote password'), findsNothing);
      expect(inWindow('Link machine'), findsNothing);
      expect(inWindow('Close'), findsOneWidget);

      app.localFailureForTest('remote-1', 4404, 'NO_PEER_LINK');
      await tester.pumpAndSettle();
      expect(tester.widget<TextField>(field).focusNode!.hasFocus, isTrue);
      expect(inWindow('Machines'), findsNothing);

      app.localFailureForTest('remote-1', 4404, 'TOO_MANY');
      await tester.pumpAndSettle();
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(app.machinesRequest, (phones: false));
      expect(find.byType(LinkMachineScreen), findsNothing);
      await finish(tester);
    },
  );

  for (final form in [false, true]) {
    testWidgets(
      'refused for lack of room, ${form ? 'in Machines' : 'in the link window'}: said once, and not anymore once there is room',
      (tester) async {
        const line =
            'Your account has too many devices. Remove ones you no longer use.';
        link = _Link((_, _) async => const CliLinkConnectResult(error: line));
        app = appWith()..localFailureForTest('remote-1', 4404, 'NO_PEER_LINK');
        if (form) {
          await tester.pumpWidget(
            MaterialApp(
              home: Scaffold(
                body: MachinePickerForm(
                  app: app,
                  kind: MachinePickerFormKind.connect,
                  machineId: 'remote-1',
                  onClose: (_) {},
                  onFocusChanged: (_) {},
                ),
              ),
            ),
          );
        } else {
          placeEmptyPane();
          await pump(tester);
          await tester.tap(find.text('Link…'));
        }
        await tester.pumpAndSettle();
        final surface = find.byType(
          form ? MachinePickerForm : LinkMachineScreen,
        );
        Finder said(String text) =>
            find.descendant(of: surface, matching: find.textContaining(text));
        final field = find.byKey(const Key('remote-password-connect-field'));
        await tester.enterText(field, 'correct horse battery staple');
        await tester.tap(find.text(form ? 'Connect' : 'Link machine'));
        await tester.pumpAndSettle();
        expect(link.asked, hasLength(1));

        app.localFailureForTest('remote-1', 4404, 'TOO_MANY');
        await tester.pumpAndSettle();
        expect(field, findsNothing);
        expect(said(line), findsOneWidget);
        final semantics = tester.ensureSemantics();
        expect(
          tester.getSemantics(said(line)),
          isSemantics(isLiveRegion: true),
        );
        semantics.dispose();

        app.localFailureForTest('remote-1', 4404, 'NO_PEER_LINK');
        await tester.pumpAndSettle();
        expect(field, findsOneWidget);
        expect(said(line), findsNothing);
        await finish(tester);
      },
    );

    testWidgets(
      'the field goes while a word is being composed, ${form ? 'in Machines' : 'in the link window'}: the keys still answer',
      (tester) async {
        app = appWith()..localFailureForTest('remote-1', 4404, 'NO_PEER_LINK');
        var closed = false;
        final surface = form
            ? MachinePickerForm(
                app: app,
                kind: MachinePickerFormKind.connect,
                machineId: 'remote-1',
                onClose: (_) => closed = true,
                onFocusChanged: (_) {},
              )
            : LinkMachineScreen(
                notifier: app,
                machineState: app.stateOf('remote-1')!,
                onClose: () => closed = true,
              );
        await tester.pumpWidget(MaterialApp(home: Scaffold(body: surface)));
        await tester.pumpAndSettle();
        final field = find.byKey(const Key('remote-password-connect-field'));
        await tester.showKeyboard(field);
        tester.testTextInput.updateEditingValue(
          const TextEditingValue(
            text: 'vie',
            selection: TextSelection.collapsed(offset: 3),
            composing: TextRange(start: 0, end: 3),
          ),
        );
        await tester.pump();
        app.localFailureForTest('remote-1', 4404, 'TOO_MANY');
        await tester.pumpAndSettle();
        expect(field, findsNothing);
        await tester.sendKeyEvent(LogicalKeyboardKey.escape);
        await tester.pumpAndSettle();
        expect(closed, isTrue);
        await finish(tester);
      },
    );
  }

  testWidgets('removed, then linked again: it is not said anymore', (
    tester,
  ) async {
    app = appWith()..localFailureForTest('remote-1', 4404, 'MACHINE_REMOVED');
    placeEmptyPane();
    await pump(tester);
    await tester.tap(find.text('Link…'));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const Key('remote-password-connect-field')),
      'correct horse battery staple',
    );
    await tester.tap(find.text('Link machine'));
    await tester.pumpAndSettle();
    expect(app.stateOf('remote-1')!.needsLink, isFalse);
    expect(app.stateOf('remote-1')!.linkAskLine, isNull);

    // Wherever its password is asked for next, as in Machines.
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: DeviceListReviewLine(
            notifier: app,
            machine: app.stateOf('remote-1'),
          ),
        ),
      ),
    );
    expect(find.byType(Text), findsNothing);
    await finish(tester);
  });

  testWidgets('a linked machine says nothing about linking', (tester) async {
    app = appWith();
    app.stateOf('remote-1')!
      ..needsLink = false
      ..agentLoadStatus = AgentLoadStatus.loaded
      ..terminalCapabilityAvailable = true;
    placeEmptyPane();
    await pump(tester);

    expect(find.text('Link…'), findsNothing);
    await finish(tester);
  });

  // A browser whose copy of the device log is frozen pins no machine from it until the list is
  // reviewed: the password is one way in, the review the other, and the tile offers both.
  testWidgets('a frozen device list is offered beside the password', (
    tester,
  ) async {
    app = appWith()..deviceListNeedsReviewForTest = true;
    placeEmptyPane();
    await pump(tester);

    expect(find.text('Your device list needs a review.'), findsOneWidget);
    expect(find.byKey(const Key('device-list-review')), findsOneWidget);
    expect(find.text('Link…'), findsOneWidget, reason: 'the password stays');
    // The review is in Machines now, where the account's devices are listed.
    await tester.tap(find.byKey(const Key('device-list-review')));
    await tester.pump();
    expect(app.machinesRequest, (phones: false));
    await finish(tester);
  });

  testWidgets('…and on a tile still showing its last screen', (tester) async {
    app = appWith()..deviceListNeedsReviewForTest = true;
    final session = terminal('a0', <TerminalBinaryFrame>[]);
    app.adoptSessionForTest(session);
    app.panes.single.machineId = 'remote-1';
    await pump(tester);

    expect(
      find.textContaining('Your device list needs a review.'),
      findsOneWidget,
    );
    expect(find.text('Machines'), findsOneWidget);
    expect(find.text('Link…'), findsOneWidget, reason: 'the password stays');
    await finish(tester);
  });

  testWidgets('too many devices on the account is said on the tile too', (
    tester,
  ) async {
    app = appWith()..deviceListTooManyForTest = true;
    final session = terminal('a0', <TerminalBinaryFrame>[]);
    app.adoptSessionForTest(session);
    app.panes.single.machineId = 'remote-1';
    await pump(tester);

    expect(
      find.textContaining('your account has too many devices'),
      findsOneWidget,
    );
    expect(find.textContaining('needs a review'), findsNothing);
    expect(find.text('Machines'), findsOneWidget);
    await finish(tester);
  });

  testWidgets('a list that needs no review says nothing about it', (
    tester,
  ) async {
    app = appWith();
    placeEmptyPane();
    await pump(tester);

    expect(find.textContaining('device list'), findsNothing);
    await finish(tester);
  });
}
