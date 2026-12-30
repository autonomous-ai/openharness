import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/browser/browser_availability.dart';
import 'package:harness/browser/browser_panel.dart';
import 'package:harness/browser/browser_settings.dart';
import 'package:harness/browser/browser_setup_dialog.dart';
import 'package:harness/browser/browser_stream.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/logging/log_stream.dart';
import 'package:harness/logging/log_stream_sinks.dart';
import 'package:harness/measurement/product_measurement.dart';
import 'package:harness/shared/theme/app_icons.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/shared/widgets/command_row.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/widgets/desktop_chrome.dart';
import 'package:harness/widgets/web_pane_panel.dart';
import 'package:harness/ws/ws_conn.dart';

import '../support/fake_browser_view.dart';

const _id = '0f8fad5b-d9cb-469f-a165-70867728950e';

/// Counts what the panel measures, instead of reporting it.
class _Measure extends ProductMeasurement {
  _Measure()
    : super(surface: 'desktop', automatic: false, sendSetup: (_) async => {});
  int opened = 0;
  @override
  void agentBrowserOpened() => opened++;
}

/// Faye's machine, Ken Mac, as the panel asks it: the requests it was sent, and each stream it opened with the frames
/// that stream sent.
class _App extends AppNotifier {
  _App()
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
        productMeasurement: _Measure(),
      ) {
    const machine = Machine(
      machineId: 'm',
      authMode: MachineAuthMode.remote,
      name: 'Ken Mac',
    );
    machines = [machine];
    machineStates['m'] = MachineState(machine)
      ..nodeOnline = true
      ..connectionStatus = ConnectionStatus.connected
      ..agentLoadStatus = AgentLoadStatus.loaded;
  }

  final asked = <String>[];

  /// What the machine answers the next Start with, when it does not take it.
  Object? startRefused;

  /// Holds the Start's answer until it completes.
  Completer<void>? startHeld;

  /// What the machine answers the next Stop with, when it does not take it.
  Object? stopRefused;

  /// Holds the Stop's answer until it completes.
  Completer<void>? stopHeld;

  /// Each size Chrome's window was asked to take.
  final windows = <(int, int)>[];

  /// The outcome of each next window ask: true sets the size asked; with none left, the ask fails.
  final windowSets = <bool>[];

  /// Holds each window ask made while it is set, until it completes.
  Completer<void>? windowHeld;
  final streams = <({BrowserStream stream, List<(String, Map)> frames})>[];
  var availability = const BrowserAvailability(BrowserAvailability.needsSetup);

  _Measure get measure => productMeasurement as _Measure;

  void browser(AgentBrowser? browser) {
    stateOf('m')!.agents = [
      Agent(id: 'a1', name: 'Faye', engine: 'claude', browser: browser),
    ];
    notifyListeners();
  }

  /// The machine's answer to the last open: the stream, or [error].
  void answer({String? error}) {
    final last = streams.last;
    last.stream.handleFrame('agent_browser_open_result', {
      'requestId': last.frames.first.$2['requestId'],
      if (error != null) 'error': error else 'streamId': _id,
    });
  }

  @override
  BrowserStream browserStream(String machineId, String agentId) {
    final frames = <(String, Map)>[];
    final stream = BrowserStream(
      machineId: machineId,
      agentId: agentId,
      send: (type, payload) async {
        frames.add((type, Map.of(payload)));
        return true;
      },
      sendBinary: (_) async => true,
    );
    streams.add((stream: stream, frames: frames));
    return stream;
  }

  @override
  Future<BrowserAvailability> agentBrowserAvailable(String machineId) async =>
      availability;

  @override
  Future<void> agentBrowserSetup(String machineId) async => asked.add('setup');

  @override
  Future<void> agentBrowserRetry(String machineId, String agentId) async =>
      asked.add('retry $agentId');

  @override
  Future<void> agentBrowserStart(String machineId, String agentId) async {
    asked.add('start $agentId');
    if (startHeld case final held?) await held.future;
    if (startRefused case final refused?) throw refused;
  }

  @override
  Future<void> agentBrowserStop(String machineId, String agentId) async {
    asked.add('stop $agentId');
    if (stopHeld case final held?) await held.future;
    if (stopRefused case final refused?) throw refused;
  }

  @override
  Future<({int width, int height})?> agentBrowserWindow(
    String machineId,
    String agentId,
    int width,
    int height,
  ) async {
    windows.add((width, height));
    if (windowHeld case final held?) await held.future;
    final set = windowSets.isNotEmpty && windowSets.removeAt(0);
    return set ? (width: width, height: height) : null;
  }

  @override
  Future<BrowserSettings> agentBrowserSettings(
    String machineId,
    String agentId,
  ) async => const BrowserSettings(languages: 'vi-VN, en-US');
}

void main() {
  Finder key(String k) => find.byKey(ValueKey(k));

  late _App app;
  late List<FakeBrowserView> views;
  var closed = 0;
  setUp(() {
    WebPanePanel.webviewAvailableForTest = true;
    app = _App();
    views = [];
    closed = 0;
  });
  tearDown(() {
    WebPanePanel.webviewAvailableForTest = null;
    app.dispose();
  });

  Future<void> show(
    WidgetTester tester,
    AgentBrowser? browser, {
    bool thisComputer = true,
    bool visible = true,
    Size size = const Size(480, 600),
    TerminalPane? pane,
  }) async {
    app.browser(browser);
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.light),
        home: Scaffold(
          body: SizedBox(
            width: size.width,
            height: size.height,
            child: BrowserPanel(
              app: app,
              machineId: 'm',
              agentId: 'a1',
              thisComputer: thisComputer,
              visible: visible,
              pane: pane,
              onClose: () => closed++,
              newView: () {
                final view = FakeBrowserView(ready: true);
                views.add(view);
                return view;
              },
            ),
          ),
        ),
      ),
    );
    await tester.pump();
    await tester.pump();
  }

  const ready = AgentBrowser(state: 'ready');

  /// A ready browser with its stream open and its screen showing.
  Future<void> showOpen(
    WidgetTester tester, {
    Size size = const Size(480, 600),
    TerminalPane? pane,
  }) async {
    await show(tester, ready, size: size, pane: pane);
    app.answer();
    await tester.pump();
    await tester.pump();
    expect(key('browser-screen'), findsOneWidget);
  }

  /// The machine closes the open stream with [reason].
  Future<void> closeWith(WidgetTester tester, String reason) async {
    app.streams.last.stream.handleFrame('agent_browser_close', {
      'streamId': _id,
      'reason': reason,
    });
    await tester.pump();
    await tester.pump();
  }

  testWidgets('setup shows the four progress lines, with the current step '
      'spinning and earlier ones ticked', (tester) async {
    await show(
      tester,
      const AgentBrowser(state: 'setup', step: 'starting_podman'),
    );
    for (final line in [
      'Podman installed',
      'Starting Podman…',
      'Building browser',
      'Starting browser',
    ]) {
      expect(find.text(line), findsOneWidget);
    }
    expect(find.byIcon(AppIcons.circleCheck), findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsOneWidget);
    expect(find.byIcon(AppIcons.circle), findsNWidgets(2));
    app.browser(const AgentBrowser(state: 'setup', step: 'building'));
    await tester.pump();
    expect(find.byIcon(AppIcons.circleCheck), findsNWidgets(2));
    expect(app.streams, isEmpty);
  });

  testWidgets('starting shows "Starting browser…"', (tester) async {
    await show(tester, const AgentBrowser(state: 'starting'));
    expect(find.text('Starting browser…'), findsOneWidget);
    expect(app.streams, isEmpty);
  });

  testWidgets('each failed state shows its copy and its button from the '
      'table', (tester) async {
    const copy = {
      'podman_manual': 'Install Podman, then retry',
      'podman_old': 'Update Podman, then retry',
      'podman_memory': 'Give Podman 4 GB of memory, then retry',
      'state_unreadable': 'Browser data can\'t be read',
      'podman_down': 'Podman is not running',
      'image_failed': 'Browser image failed to build',
      'browser_stopped': 'Browser stopped',
      'profile_unwritable': 'Browser can\'t save its login',
      'proxy_failed': 'Proxy is not reachable',
      'browser_limit': 'Too many browsers on this machine',
      'device_failed': 'Device settings didn\'t apply',
    };
    for (final MapEntry(key: error, value: line) in copy.entries) {
      app.asked.clear();
      // Read as the agent frame carries it, so a state the model drops shows up here as "Browser stopped".
      await show(
        tester,
        AgentBrowser.fromJson({'state': 'failed', 'error': error})!,
      );
      expect(find.text(line), findsOneWidget, reason: error);
      if (error == 'state_unreadable') {
        expect(find.text('Retry'), findsNothing);
        continue;
      }
      await tester.tap(find.text('Retry'));
      await tester.pump();
      expect(app.asked, ['retry a1'], reason: error);
    }
  });

  testWidgets('needs_setup shows Install on this computer, which opens the '
      'setup dialog', (tester) async {
    const needsSetup = AgentBrowser(state: 'failed', error: 'needs_setup');
    await show(tester, needsSetup);
    expect(find.text('Browser isn\'t set up'), findsOneWidget);
    await tester.tap(find.text('Install'));
    await tester.pump();
    await tester.pump();
    expect(find.text('Set up Browser'), findsOneWidget);
    await tester.tap(
      find.descendant(
        of: find.byType(BrowserSetupPrompt),
        matching: find.widgetWithText(FilledButton, 'Install'),
      ),
    );
    await tester.pump();
    await tester.pump();
    expect(app.asked, ['setup']);
  });

  testWidgets('needs_setup on another computer shows its fix and no '
      'Install', (tester) async {
    await show(
      tester,
      const AgentBrowser(
        state: 'failed',
        error: 'needs_setup',
        cause: 'no_machine',
        platform: 'darwin',
      ),
      thisComputer: false,
    );
    expect(find.text('Podman has no machine'), findsOneWidget);
    expect(
      find.widgetWithText(
        SelectableText,
        'podman machine init --memory 4096 && podman machine start',
      ),
      findsOneWidget,
    );
    expect(find.text('or ask the agent to do it'), findsOneWidget);
    expect(find.byType(FilledButton), findsNothing);
    expect(find.text('Set up Browser on Ken Mac first'), findsNothing);
  });

  // An older daemon says no platform, or no cause: from another computer, the panel says where to set it up.
  testWidgets('needs_setup with no fix on another computer says to set up '
      'Browser there', (tester) async {
    for (final browser in const [
      AgentBrowser(state: 'failed', error: 'needs_setup'),
      AgentBrowser(state: 'failed', error: 'needs_setup', cause: 'no_podman'),
      AgentBrowser(state: 'failed', error: 'needs_setup', platform: 'darwin'),
    ]) {
      final reason = '${browser.cause} ${browser.platform}';
      await show(tester, browser, thisComputer: false);
      expect(
        find.text('Set up Browser on Ken Mac first'),
        findsOneWidget,
        reason: reason,
      );
      expect(find.text('Browser isn\'t set up'), findsNothing, reason: reason);
      expect(find.byType(FilledButton), findsNothing, reason: reason);
      // On its own computer, Install sets it up.
      await show(tester, browser);
      expect(
        find.text('Browser isn\'t set up'),
        findsOneWidget,
        reason: reason,
      );
      expect(find.text('Install'), findsOneWidget, reason: reason);
    }
  });

  /// Each failed state with a fix, on each platform: its line, its commands and its button, as the agent's CLI
  /// gives the same fix.
  const fixes = <(String, String?, String, String, List<String>, String)>[
    (
      'podman_memory',
      null,
      'darwin',
      'Podman needs 3 GB of memory, 4 GB advised. Stopping its machine stops '
          'what runs in it.',
      [
        'podman machine stop && podman machine set --memory 4096 && podman '
            'machine start',
      ],
      'Retry',
    ),
    (
      'podman_memory',
      null,
      'linux',
      'Ken Mac has less than 3 GB for Podman; the browser can\'t run on it.',
      [],
      'Retry',
    ),
    (
      'needs_setup',
      'no_podman',
      'darwin',
      'Podman isn\'t installed',
      [
        'brew install podman && podman machine init --memory 4096 && podman '
            'machine start',
      ],
      'Install',
    ),
    (
      'needs_setup',
      'no_podman',
      'linux',
      'Podman isn\'t installed. Install it with your package manager. If it '
          'gives no 4.6 or newer, get one from podman.io.',
      ['sudo apt install podman', 'sudo dnf install podman'],
      'Install',
    ),
    (
      'needs_setup',
      'no_machine',
      'darwin',
      'Podman has no machine',
      ['podman machine init --memory 4096 && podman machine start'],
      'Install',
    ),
    (
      'needs_setup',
      'wont_start',
      'darwin',
      'Podman\'s machine won\'t start',
      ['podman machine start'],
      'Install',
    ),
    (
      'podman_manual',
      null,
      'darwin',
      'Install Podman yourself',
      ['brew install podman'],
      'Retry',
    ),
    (
      'podman_manual',
      null,
      'linux',
      'Install Podman yourself with your package manager. If it gives no 4.6 '
          'or newer, get one from podman.io.',
      ['sudo apt install podman', 'sudo dnf install podman'],
      'Retry',
    ),
    (
      'podman_install_failed',
      null,
      'darwin',
      'Install Podman yourself',
      ['brew install podman'],
      'Retry',
    ),
    (
      'podman_install_failed',
      null,
      'linux',
      'Install Podman yourself with your package manager. If it gives no 4.6 '
          'or newer, get one from podman.io.',
      ['sudo apt install podman', 'sudo dnf install podman'],
      'Retry',
    ),
    (
      'podman_old',
      null,
      'darwin',
      'Podman is older than 4.6. Upgrade it with Homebrew, or if Homebrew '
          'didn\'t install it, install the newer one from podman.io.',
      ['brew upgrade podman'],
      'Retry',
    ),
    (
      'podman_old',
      null,
      'linux',
      'Podman is older than 4.6. Update it with your package manager. If it '
          'gives no 4.6 or newer, get one from podman.io.',
      ['sudo apt install podman', 'sudo dnf install podman'],
      'Retry',
    ),
    (
      'podman_down',
      null,
      'darwin',
      'Podman\'s machine runs but isn\'t answering. Restarting it stops what '
          'runs on it.',
      ['podman machine stop && podman machine start'],
      'Retry',
    ),
    (
      'podman_down',
      null,
      'linux',
      'Podman isn\'t answering',
      ['podman info'],
      'Retry',
    ),
    (
      'browser_limit',
      null,
      'darwin',
      'Too many browsers on Ken Mac. Stop one, then retry.',
      [],
      'Retry',
    ),
    (
      'browser_limit',
      null,
      'linux',
      'Too many browsers on Ken Mac. Stop one, then retry.',
      [],
      'Retry',
    ),
  ];

  testWidgets('each failure shows its fix: line, selectable commands, "or ask '
      'the agent to do it" unless a command needs sudo, button', (
    tester,
  ) async {
    for (final (error, cause, platform, line, commands, button) in fixes) {
      final reason = '$error $cause $platform';
      app.asked.clear();
      // Read as the agent frame carries it.
      await show(
        tester,
        AgentBrowser.fromJson({
          'state': 'failed',
          'error': error,
          'cause': ?cause,
          'platform': platform,
        })!,
      );
      expect(find.text(line), findsOneWidget, reason: reason);
      expect(
        find.byType(SelectableText),
        findsNWidgets(commands.length),
        reason: reason,
      );
      for (final command in commands) {
        final selectable = find.widgetWithText(SelectableText, command);
        expect(selectable, findsOneWidget, reason: reason);
        expect(
          tester.widget<SelectableText>(selectable).style?.fontFamily,
          grid.AppType.monoFamily,
          reason: reason,
        );
      }
      // "or" between two commands, and the agent offered only when there is a command it can run: an
      // agent can't give sudo a password (Linux's install commands), so those go to the person alone.
      expect(
        find.text('or'),
        commands.length > 1 ? findsOneWidget : findsNothing,
        reason: reason,
      );
      final agentCanRun =
          commands.isNotEmpty && !commands.any((c) => c.startsWith('sudo '));
      expect(
        find.text('or ask the agent to do it'),
        agentCanRun ? findsOneWidget : findsNothing,
        reason: reason,
      );
      // The button comes last, under the fix.
      final pressed = find.widgetWithText(FilledButton, button);
      expect(pressed, findsOneWidget, reason: reason);
      if (agentCanRun) {
        expect(
          tester.getRect(pressed).top,
          greaterThan(
            tester.getRect(find.text('or ask the agent to do it')).bottom,
          ),
          reason: reason,
        );
      }
      await tester.tap(pressed);
      await tester.pump();
      await tester.pump();
      if (button == 'Install') {
        expect(find.text('Set up Browser'), findsOneWidget, reason: reason);
        await tester.tap(find.text('Cancel'));
        await tester.pump();
        await tester.pump();
      } else {
        expect(app.asked, [
          error == 'podman_install_failed' ? 'setup' : 'retry a1',
        ], reason: reason);
      }
      await tester.pumpWidget(const SizedBox());
    }
  });

  // The CLI's vectors (cli/src/agentClient/__fixtures__/browser-fix-vectors.json): the person's Browser tile and the
  // agent's line give the same commands for the same failure.
  testWidgets('each failure shows the shared fix vectors\' commands', (
    tester,
  ) async {
    final vectors = jsonDecode(
      File('../cli/src/agentClient/__fixtures__/browser-fix-vectors.json')
          .readAsStringSync(),
    ) as Map<String, dynamic>;
    for (final vector in (vectors['fixes'] as List).cast<Map>()) {
      final reason = '$vector';
      await show(
        tester,
        AgentBrowser.fromJson({
          'state': 'failed',
          'error': vector['state'],
          'cause': ?vector['cause'],
          'machine': ?vector['machine'],
          'platform': vector['platform'],
        })!,
      );
      expect(
        [
          for (final row in tester.widgetList<CommandRow>(
            find.byType(CommandRow),
          ))
            row.command,
        ],
        vector['commands'],
        reason: reason,
      );
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('the command names the machine the browser runs on', (
    tester,
  ) async {
    await show(
      tester,
      AgentBrowser.fromJson({
        'state': 'failed',
        'error': 'podman_memory',
        'machine': 'harness',
        'platform': 'darwin',
      })!,
    );
    expect(
      find.widgetWithText(
        SelectableText,
        'podman machine stop harness && podman machine set --memory 4096 '
        'harness && podman machine start harness',
      ),
      findsOneWidget,
    );
    await show(
      tester,
      const AgentBrowser(
        state: 'failed',
        error: 'podman_down',
        machine: 'harness',
        platform: 'darwin',
      ),
    );
    expect(
      find.widgetWithText(
        SelectableText,
        'podman machine stop harness && podman machine start harness',
      ),
      findsOneWidget,
    );
  });

  // Pasted on the person's laptop, a Mac Studio's fix would stop the laptop's own Podman.
  testWidgets('on another computer the commands say which computer they are '
      'for', (tester) async {
    const command =
        'podman machine stop harness && podman machine set --memory 4096 '
        'harness && podman machine start harness';
    const memory = AgentBrowser(
      state: 'failed',
      error: 'podman_memory',
      machine: 'harness',
      platform: 'darwin',
    );
    await show(tester, memory, thisComputer: false);
    final on = find.text('On Ken Mac');
    expect(on, findsOneWidget);
    expect(
      tester.widget<Text>(on).style?.fontSize,
      DesktopChrome.metadata().fontSize,
    );
    expect(
      tester.widget<Text>(on).style?.color,
      DesktopChrome.metadata().color,
    );
    final commandRect = tester.getRect(
      find.widgetWithText(SelectableText, command),
    );
    expect(tester.getRect(on).bottom, lessThanOrEqualTo(commandRect.top));
    expect(
      tester
          .getRect(
            find.text(
              'Podman needs 3 GB of memory, 4 GB advised. '
              'Stopping its machine stops what runs in it.',
            ),
          )
          .bottom,
      lessThanOrEqualTo(tester.getRect(on).top),
    );
    // On its own computer, and with no command, nothing to say.
    await show(tester, memory);
    expect(on, findsNothing);
    await show(
      tester,
      const AgentBrowser(
        state: 'failed',
        error: 'podman_memory',
        platform: 'linux',
      ),
      thisComputer: false,
    );
    expect(on, findsNothing);
  });

  // Copying is the person's real action: the command goes to the clipboard whole, and the row says it went.
  testWidgets('tapping a command copies it, and its icon becomes a check for '
      'a moment', (tester) async {
    final copied = <String>[];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, (call) async {
          if (call.method == 'Clipboard.setData') {
            copied.add((call.arguments as Map)['text'] as String);
          }
          return null;
        });
    addTearDown(
      () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, null),
    );
    await show(
      tester,
      const AgentBrowser(
        state: 'failed',
        error: 'podman_down',
        machine: 'harness',
        platform: 'darwin',
      ),
    );
    final row = find.byType(CommandRow);
    expect(row, findsOneWidget);
    Finder icon(IconData data) =>
        find.descendant(of: row, matching: find.byIcon(data));
    expect(icon(AppIcons.copy), findsOneWidget);
    await tester.tap(icon(AppIcons.copy));
    await tester.pump();
    await tester.pump();
    expect(copied, [tester.widget<CommandRow>(row).command]);
    expect(copied.single, contains('podman machine start harness'));
    expect(icon(AppIcons.check), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 1400));
    expect(icon(AppIcons.copy), findsOneWidget);
  });

  testWidgets('Linux podman_memory shows no command and no "or ask the '
      'agent"', (tester) async {
    await show(
      tester,
      const AgentBrowser(
        state: 'failed',
        error: 'podman_memory',
        machine: 'harness',
        platform: 'linux',
      ),
    );
    expect(
      find.text(
        'Ken Mac has less than 3 GB for Podman; the browser can\'t run on it.',
      ),
      findsOneWidget,
    );
    expect(find.byType(SelectableText), findsNothing);
    expect(find.text('or ask the agent to do it'), findsNothing);
    expect(find.text('Retry'), findsOneWidget);
  });

  testWidgets('a failed browser with no platform shows today\'s line and no '
      'command', (tester) async {
    for (final (browser, line) in [
      (
        const AgentBrowser(
          state: 'failed',
          error: 'podman_memory',
          machine: 'harness',
        ),
        'Give Podman 4 GB of memory, then retry',
      ),
      (
        const AgentBrowser(
          state: 'failed',
          error: 'needs_setup',
          cause: 'no_podman',
        ),
        'Browser isn\'t set up',
      ),
    ]) {
      await show(tester, browser);
      expect(find.text(line), findsOneWidget, reason: browser.error);
      expect(find.byType(SelectableText), findsNothing, reason: browser.error);
      expect(
        find.text('or ask the agent to do it'),
        findsNothing,
        reason: browser.error,
      );
    }
  });

  testWidgets('podman_install_failed shows Retry on this computer only, and '
      'Retry calls agentBrowserSetup', (tester) async {
    const failed = AgentBrowser(
      state: 'failed',
      error: 'podman_install_failed',
    );
    await show(tester, failed);
    expect(find.text('Podman didn\'t install'), findsOneWidget);
    await tester.tap(find.text('Retry'));
    await tester.pump();
    expect(app.asked, ['setup']);
    await show(tester, failed, thisComputer: false);
    expect(find.text('Podman didn\'t install'), findsOneWidget);
    expect(find.text('Retry'), findsNothing);
  });

  testWidgets('offline shows "Reconnect this machine to open its browser"', (
    tester,
  ) async {
    app.stateOf('m')!.nodeOnline = false;
    await show(tester, ready);
    expect(
      find.text('Reconnect this machine to open its browser'),
      findsOneWidget,
    );
    expect(app.streams, isEmpty);
  });

  testWidgets('no webview shows "This computer can\'t show the browser"', (
    tester,
  ) async {
    WebPanePanel.webviewAvailableForTest = false;
    await show(tester, ready);
    expect(find.text('This computer can\'t show the browser'), findsOneWidget);
    expect(app.streams, isEmpty);
  });

  testWidgets('ready opens a BrowserStream and closes it when the panel '
      'closes', (tester) async {
    await show(tester, ready);
    expect(app.streams.single.frames.single.$1, 'agent_browser_open');
    expect(app.streams.single.frames.single.$2['agentId'], 'a1');
    app.answer();
    await tester.pump();
    expect(key('browser-screen'), findsOneWidget);
    expect(views.single.posted.last, {'t': 'open'});
    await tester.pumpWidget(const SizedBox());
    expect(app.streams.single.frames.last.$1, 'agent_browser_close');
    expect(await app.streams.single.stream.closed, 'closed');
  });

  // #6414: focusing the tile puts Flutter's focus on its page, where nothing types, as a press on the page does.
  testWidgets('the screen holds its tile\'s focus on the page, where nothing '
      'types', (tester) async {
    final pane = TerminalPane(
      id: 1,
      machineId: 'm',
      kind: PaneKind.browser,
      ownerAgentId: 'a1',
    );
    await showOpen(tester, pane: pane);

    expect(pane.focusViewerInput?.call(), isTrue);
    await tester.pump();
    final holder = FocusManager.instance.primaryFocus!;
    expect(
      holder.context!.findAncestorWidgetOfExactType<BrowserPanel>(),
      isNotNull,
    );
    expect(tester.testTextInput.hasAnyClients, isFalse);

    await tester.pumpWidget(const SizedBox());
    expect(pane.focusViewerInput, isNull);
  });

  testWidgets('a tile out of sight ends its stream, and opens another back '
      'in sight', (tester) async {
    await showOpen(tester);
    await show(tester, ready, visible: false);
    expect(app.streams.single.frames.last.$1, 'agent_browser_close');
    expect(key('browser-screen'), findsNothing);
    await show(tester, ready);
    expect(app.streams, hasLength(2));
    app.answer();
    await tester.pump();
    await tester.pump();
    expect(key('browser-screen'), findsOneWidget);
  });

  testWidgets('opening a stream reports agent_browser_opened once, with no '
      'other field', (tester) async {
    await show(tester, ready);
    expect(app.measure.opened, 0);
    app.answer();
    await tester.pump();
    expect(app.measure.opened, 1);
    await tester.pump();
    expect(app.measure.opened, 1);
  });

  testWidgets('a stream closed with reason rate or backlog shows "Browser is '
      'slow here"; Retry reconnects', (tester) async {
    for (final reason in ['rate', 'backlog']) {
      await showOpen(tester);
      final before = app.streams.length;
      await closeWith(tester, reason);
      expect(find.text('Browser is slow here'), findsOneWidget, reason: reason);
      expect(app.streams, hasLength(before));
      await tester.tap(find.text('Retry'));
      await tester.pump();
      await tester.pump();
      expect(app.streams, hasLength(before + 1));
      app.answer();
      await tester.pump();
      expect(key('browser-screen'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('a stream closed with reason route reconnects by itself once, '
      'with no message; a reconnect that loses its route too shows "Browser '
      'lost its connection" with Retry', (tester) async {
    await showOpen(tester);
    await closeWith(tester, 'route');
    expect(app.streams, hasLength(2));
    expect(find.text('Browser lost its connection'), findsNothing);
    // The reconnect's open loses its route before the machine answers.
    app.streams.last.stream.connectionLost();
    await tester.pump();
    await tester.pump();
    expect(app.streams, hasLength(2));
    expect(find.text('Browser lost its connection'), findsOneWidget);
    await tester.tap(find.text('Retry'));
    await tester.pump();
    await tester.pump();
    expect(app.streams, hasLength(3));
  });

  testWidgets('a reconnect that reaches a working stream resets the route '
      'count: the next route close reconnects again', (tester) async {
    await showOpen(tester);
    for (var drop = 1; drop <= 3; drop++) {
      await closeWith(tester, 'route');
      expect(find.text('Browser lost its connection'), findsNothing);
      expect(app.streams, hasLength(drop + 1));
      app.answer();
      await tester.pump();
      await tester.pump();
      expect(key('browser-screen'), findsOneWidget);
    }
  });

  testWidgets('an open refused with VIEWER_LIMIT shows "Browser is open in '
      'too many places", and NOT_OWNER shows "Only its owner can open this '
      'browser"', (tester) async {
    for (final (code, line) in [
      ('VIEWER_LIMIT', 'Browser is open in too many places'),
      ('NOT_OWNER', 'Only its owner can open this browser'),
    ]) {
      await show(tester, ready);
      app.answer(error: code);
      await tester.pump();
      await tester.pump();
      expect(find.text(line), findsOneWidget, reason: code);
      expect(find.text('Retry'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('a close with reason agent, and an open refused with NOT_READY, '
      'show the agent frame\'s browser state', (tester) async {
    await showOpen(tester);
    await closeWith(tester, 'agent');
    // The frame still says ready: the browser is on its way back.
    expect(find.text('Starting browser…'), findsOneWidget);
    expect(app.streams, hasLength(1));
    app.browser(const AgentBrowser(state: 'failed', error: 'browser_stopped'));
    await tester.pump();
    expect(find.text('Browser stopped'), findsOneWidget);
    app.browser(ready);
    await tester.pump();
    await tester.pump();
    expect(app.streams, hasLength(2));
    app.answer(error: 'NOT_READY');
    await tester.pump();
    await tester.pump();
    expect(find.text('Starting browser…'), findsOneWidget);
    app.browser(const AgentBrowser(state: 'starting'));
    await tester.pump();
    app.browser(ready);
    await tester.pump();
    await tester.pump();
    expect(app.streams, hasLength(3));
  });

  testWidgets('a close with reason agent while the frame stays ready times '
      'out to "Browser stopped" with Retry, which reconnects', (tester) async {
    await showOpen(tester);
    await closeWith(tester, 'agent');
    expect(find.text('Starting browser…'), findsOneWidget);
    await tester.pump(BrowserStream.openTimeout);
    await tester.pump();
    expect(find.text('Starting browser…'), findsNothing);
    expect(find.text('Browser stopped'), findsOneWidget);
    expect(app.streams, hasLength(1));
    await tester.tap(find.text('Retry'));
    await tester.pump();
    await tester.pump();
    expect(app.streams, hasLength(2));
    app.answer();
    await tester.pump();
    expect(key('browser-screen'), findsOneWidget);
  });

  testWidgets('Start shows "Starting browser…" at once, then each step, then '
      'the screen', (tester) async {
    app.startHeld = Completer<void>();
    await show(tester, null);
    await tester.tap(key('swarm-browser-start'));
    await tester.pump();
    expect(app.asked, ['start a1']);
    expect(find.text('Starting browser…'), findsOneWidget);
    expect(key('swarm-browser-start'), findsNothing);
    app.browser(const AgentBrowser(state: 'setup', step: 'building'));
    await tester.pump();
    expect(find.text('Building browser'), findsOneWidget);
    app.browser(const AgentBrowser(state: 'starting'));
    await tester.pump();
    expect(find.text('Starting browser…'), findsOneWidget);
    // The machine answers the Start after its frame: the browser stays as it says.
    app.startHeld!.complete();
    await tester.pump();
    app.browser(ready);
    await tester.pump();
    app.answer();
    await tester.pump();
    await tester.pump();
    expect(key('browser-screen'), findsOneWidget);
  });

  testWidgets('a Start the machine refuses says why, in its own line', (
    tester,
  ) async {
    for (final (code, line) in [
      ('NOT_RUNNING', 'Faye isn\'t running'),
      ('SERVICE_UNAVAILABLE', 'Browser didn\'t answer. Try again.'),
      ('NOT_ALLOWED', 'Browser isn\'t available for this agent'),
      ('UNSUPPORTED', 'Update Harness on Ken Mac first'),
      ('SOMETHING_NEW', 'Browser isn\'t available on Ken Mac right now'),
    ]) {
      app.startRefused = WsRequestFailure(
        responseType: 'agent_browser_start_result',
        code: code,
      );
      await show(tester, null);
      await tester.tap(key('swarm-browser-start'));
      await tester.pump();
      await tester.pump();
      expect(find.text(line), findsOneWidget, reason: code);
      expect(find.text('Starting browser…'), findsNothing, reason: code);
      expect(key('swarm-browser-start'), findsOneWidget, reason: code);
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('NOT_RUNNING names the agent as the app shows it', (
    tester,
  ) async {
    app.startRefused = const WsRequestFailure(
      responseType: 'agent_browser_start_result',
      code: 'NOT_RUNNING',
    );
    for (final (title, line) in [
      ('Fix login', 'Fix login isn\'t running'),
      (null, 'Agent isn\'t running'),
    ]) {
      await show(tester, null);
      app.stateOf('m')!.agents = [
        Agent(id: 'a1', name: 'harness-3', title: title, engine: 'claude'),
      ];
      app.notifyListeners();
      await tester.pump();
      await tester.tap(key('swarm-browser-start'));
      await tester.pump();
      await tester.pump();
      expect(find.text(line), findsOneWidget, reason: title);
      expect(find.text('harness-3 isn\'t running'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    }
  });

  // The agent starts its own browser with `harness browser` after the person's Start was refused.
  testWidgets('a refused Start\'s line goes when the browser comes on', (
    tester,
  ) async {
    app.startRefused = const WsRequestFailure(
      responseType: 'agent_browser_start_result',
      code: 'NOT_RUNNING',
    );
    await show(tester, null);
    await tester.tap(key('swarm-browser-start'));
    await tester.pump();
    await tester.pump();
    expect(find.text('Faye isn\'t running'), findsOneWidget);
    app.browser(const AgentBrowser(state: 'starting'));
    await tester.pump();
    expect(find.text('Starting browser…'), findsOneWidget);
    expect(find.text('Faye isn\'t running'), findsNothing);
    app.browser(ready);
    await tester.pump();
    app.answer();
    await tester.pump();
    await tester.pump();
    expect(key('browser-screen'), findsOneWidget);
    expect(find.text('Faye isn\'t running'), findsNothing);
  });

  testWidgets('a Start taken with no frame after it goes back to off, and '
      'says so in the log', (tester) async {
    final previousLog = appLog;
    final stream = LogStream();
    appLog = StreamAppLog(stream);
    addTearDown(() => appLog = previousLog);
    await show(tester, null);
    await tester.tap(key('swarm-browser-start'));
    await tester.pump();
    await tester.pump();
    expect(find.text('Starting browser…'), findsOneWidget);
    await tester.pump(BrowserStream.openTimeout);
    await tester.pump();
    expect(find.text('Starting browser…'), findsNothing);
    expect(find.text('A sandboxed Chrome the agent drives'), findsOneWidget);
    expect(key('swarm-browser-start'), findsOneWidget);
    expect(
      stream.entries.where(
        (e) =>
            e.category == 'browser' &&
            e.message == 'browser on m did not start',
      ),
      hasLength(1),
    );
  });

  // anh Dee, 2026-11-12: Stop showed "Starting browser…" while the browser was being stopped.
  testWidgets('Stop shows "Stopping browser…" from the press until the '
      'machine says the browser is off, never "Starting browser…"', (
    tester,
  ) async {
    await showOpen(tester);
    await tester.tap(find.byTooltip('Stop'));
    await tester.pump();
    expect(app.asked, ['stop a1']);
    expect(find.text('Stopping browser…'), findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsOneWidget);
    expect(key('browser-screen'), findsNothing);
    // The machine ends the stream; an older one may say starting before off.
    await closeWith(tester, 'agent');
    expect(find.text('Stopping browser…'), findsOneWidget);
    app.browser(const AgentBrowser(state: 'starting'));
    await tester.pump();
    expect(find.text('Stopping browser…'), findsOneWidget);
    expect(find.text('Starting browser…'), findsNothing);
    expect(find.text('Browser stopped'), findsNothing);
    expect(app.streams, hasLength(1));
    app.browser(null);
    await tester.pump();
    expect(find.text('Stopping browser…'), findsNothing);
    expect(find.text('A sandboxed Chrome the agent drives'), findsOneWidget);
    // The next Start is a start again.
    app.browser(const AgentBrowser(state: 'starting'));
    await tester.pump();
    expect(find.text('Starting browser…'), findsOneWidget);
  });

  testWidgets('a Stop the machine does not take goes back to the screen, '
      'with why', (tester) async {
    app.stopRefused = const WsRequestFailure(
      responseType: 'agent_browser_stop_result',
      code: 'UNSUPPORTED',
    );
    await showOpen(tester);
    await tester.tap(find.byTooltip('Stop'));
    await tester.pump();
    await tester.pump();
    expect(find.text('Stopping browser…'), findsNothing);
    expect(app.streams, hasLength(2));
    app.answer();
    await tester.pump();
    await tester.pump();
    expect(key('browser-screen'), findsOneWidget);
    expect(find.text('Update Harness on Ken Mac first'), findsOneWidget);
  });

  testWidgets('a refused request is logged by its code', (tester) async {
    final previousLog = appLog;
    final stream = LogStream();
    appLog = StreamAppLog(stream);
    addTearDown(() => appLog = previousLog);
    app.stopRefused = const WsRequestFailure(
      responseType: 'agent_browser_stop_result',
      code: 'NOT_OWNER',
      detail: 'zebra-orchard is busy',
    );
    await showOpen(tester);
    await tester.tap(find.byTooltip('Stop'));
    await tester.pump();
    await tester.pump();
    app.answer();
    await tester.pump();
    await tester.pump();

    final line = stream.entries.singleWhere(
      (e) => e.category == 'browser' && e.message.startsWith('request to'),
    );
    expect(line.message, 'request to m failed');
    expect(line.error, 'agent_browser_stop_result: NOT_OWNER');
    for (final e in stream.entries) {
      expect('${e.message} ${e.error}', isNot(contains('zebra-orchard')));
    }
    expect(find.text('Only its owner can open this browser'), findsOneWidget);
  });

  // Review, 2026-11-12: CLI 0.6.40 with its browser in its own process never sent the agent's frame again after a
  // Stop, and the panel said Stopping for good.
  testWidgets('a Stop the machine takes while it still says the browser is '
      'on goes back to what it says, never Stopping for good', (tester) async {
    await showOpen(tester);
    await tester.tap(find.byTooltip('Stop'));
    await tester.pump();
    await tester.pump();
    expect(find.text('Stopping browser…'), findsOneWidget);
    await tester.pump(BrowserStream.openTimeout);
    await tester.pump();
    expect(find.text('Stopping browser…'), findsNothing);
    expect(app.streams, hasLength(2));
    app.answer();
    await tester.pump();
    await tester.pump();
    expect(key('browser-screen'), findsOneWidget);
  });

  // Review, 2026-11-12: the first Stop's wait ended the Stopping a second Stop still waited on the machine for.
  testWidgets('a second Stop still being sent keeps "Stopping browser…" past '
      'the first Stop\'s wait', (tester) async {
    await showOpen(tester);
    await tester.tap(find.byTooltip('Stop'));
    await tester.pump();
    await tester.pump();
    await tester.pump(const Duration(seconds: 15));
    app.stopHeld = Completer<void>();
    await tester.tap(find.byTooltip('Stop'));
    await tester.pump();
    await tester.pump(const Duration(seconds: 10));
    expect(find.text('Stopping browser…'), findsOneWidget);
    app.stopHeld!.complete();
    await tester.pump();
    app.browser(null);
    await tester.pump();
    expect(find.text('A sandboxed Chrome the agent drives'), findsOneWidget);
  });

  testWidgets('Paste sends the clipboard\'s text to the browser, and the gear '
      'opens Browser settings, whose back returns to the screen', (
    tester,
  ) async {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, (call) async {
          if (call.method == 'Clipboard.getData') return {'text': 'Xin chào'};
          return null;
        });
    addTearDown(
      () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, null),
    );
    await showOpen(tester);
    await tester.tap(key('swarm-browser-paste'));
    await tester.pump();
    await tester.pump();
    expect(views.last.posted.last, {'t': 'paste', 'text': 'Xin chào'});

    await tester.tap(key('swarm-browser-settings'));
    await tester.pump();
    await tester.pump();
    expect(find.text('Browser settings'), findsOneWidget);
    expect(key('browser-screen'), findsNothing);
    await tester.tap(key('browser-settings-back'));
    await tester.pump();
    await tester.pump();
    app.answer();
    await tester.pump();
    expect(key('browser-screen'), findsOneWidget);
  });

  testWidgets('off shows the line and Start, and the gear opens the '
      'settings', (tester) async {
    await show(tester, null);
    expect(find.text('A sandboxed Chrome the agent drives'), findsOneWidget);
    expect(key('swarm-browser-stop'), findsNothing);
    expect(
      tester
          .widget<IconButton>(
            find.descendant(
              of: key('swarm-browser-paste'),
              matching: find.byType(IconButton),
            ),
          )
          .onPressed,
      isNull,
    );
    await tester.tap(key('swarm-browser-start'));
    await tester.pump();
    expect(app.asked, ['start a1']);
    expect(app.streams, isEmpty);

    await tester.tap(key('swarm-browser-settings'));
    await tester.pump();
    await tester.pump();
    expect(find.text('Browser settings'), findsOneWidget);
    await tester.tap(key('browser-settings-back'));
    await tester.pump();
    // The Start it took is still on its way.
    expect(find.text('Starting browser…'), findsOneWidget);
  });

  testWidgets('Stop is an icon in the header in every state but off', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    for (final browser in [
      const AgentBrowser(state: 'setup', step: 'installing'),
      const AgentBrowser(state: 'starting'),
      ready,
      const AgentBrowser(state: 'failed', error: 'podman_down'),
      const AgentBrowser(state: 'failed', error: 'needs_setup'),
    ]) {
      app.asked.clear();
      await show(tester, browser);
      expect(key('swarm-browser-stop'), findsOneWidget, reason: browser.state);
      // An icon as the gear is, named by its tooltip to a screen reader too, with no word in the header.
      expect(find.byTooltip('Stop'), findsOneWidget);
      expect(
        tester.getSemantics(
          find.descendant(
            of: key('swarm-browser-stop'),
            matching: find.byType(IconButton),
          ),
        ),
        containsSemantics(tooltip: 'Stop', isButton: true),
      );
      expect(find.text('Stop'), findsNothing);
      expect(
        tester.getSize(key('swarm-browser-stop')),
        tester.getSize(key('swarm-browser-settings')),
      );
      // Before the gear.
      expect(
        tester.getRect(key('swarm-browser-stop')).right,
        lessThanOrEqualTo(tester.getRect(key('swarm-browser-settings')).left),
      );
      await tester.tap(find.byTooltip('Stop'));
      await tester.pump();
      expect(app.asked, ['stop a1'], reason: browser.state);
      await tester.pumpWidget(const SizedBox());
    }
    await show(tester, null);
    expect(key('swarm-browser-stop'), findsNothing);
    semantics.dispose();
  });

  testWidgets('the panel closes from its ×', (tester) async {
    await show(tester, const AgentBrowser(state: 'starting'));
    expect(find.text('Browser'), findsOneWidget);
    await tester.tap(key('swarm-browser-close'));
    expect(closed, 1);
  });

  group('window fit', () {
    Iterable<Map<String, Object?>> windowPosts() =>
        views.single.posted.where((m) => m['t'] == 'window');

    testWidgets('a fit that failed is asked again with no resize, and the '
        'view gets the window', (tester) async {
      app.windowSets.addAll([false, true]);
      await showOpen(tester);
      final asked = app.windows.single;
      expect(windowPosts(), isEmpty);
      await tester.pump(
        BrowserPanel.windowRetries.first - const Duration(milliseconds: 1),
      );
      expect(app.windows, [asked]);
      await tester.pump(const Duration(milliseconds: 1));
      await tester.pump();
      expect(app.windows, [asked, asked]);
      expect(views.single.posted.last, {
        't': 'window',
        'width': asked.$1,
        'height': asked.$2,
      });
      await tester.pump(const Duration(minutes: 1));
      expect(app.windows, hasLength(2));
    });

    testWidgets('a fit that keeps failing is asked four times, then waits for '
        'the next size, and says so once', (tester) async {
      final previousLog = appLog;
      final stream = LogStream();
      appLog = StreamAppLog(stream);
      addTearDown(() => appLog = previousLog);
      expect(BrowserPanel.windowRetries, const [
        Duration(seconds: 2),
        Duration(seconds: 4),
        Duration(seconds: 8),
      ]);
      await showOpen(tester);
      for (final delay in BrowserPanel.windowRetries) {
        await tester.pump(delay);
        await tester.pump();
      }
      expect(app.windows, hasLength(4));
      expect(app.windows.toSet(), hasLength(1));
      await tester.pump(const Duration(minutes: 5));
      expect(app.windows, hasLength(4));
      expect(
        stream.entries.where(
          (e) =>
              e.category == 'browser' &&
              e.message == 'window not set after 4 tries',
        ),
        hasLength(1),
      );
      expect(windowPosts(), isEmpty);
    });

    testWidgets('a new size ends the old size\'s retries and is asked once it '
        'settles', (tester) async {
      await showOpen(tester);
      final first = app.windows.single;
      await show(tester, ready, size: const Size(640, 600));
      await tester.pump(BrowserPanel.windowSettle);
      await tester.pump();
      final second = app.windows.last;
      expect(second, isNot(first));
      await tester.pump(
        BrowserPanel.windowRetries.first - const Duration(milliseconds: 1),
      );
      expect(app.windows, [first, second]);
      await tester.pump(const Duration(milliseconds: 1));
      await tester.pump();
      expect(app.windows, [first, second, second]);
    });

    testWidgets('a failure that arrives after a resize starts no retry for '
        'the old size, and the new size is asked then', (tester) async {
      final held = app.windowHeld = Completer();
      await showOpen(tester);
      final old = app.windows.single;
      await show(tester, ready, size: const Size(640, 600));
      await tester.pump(BrowserPanel.windowSettle);
      await tester.pump();
      expect(app.windows, [old]);
      held.complete();
      await tester.pump();
      await tester.pump();
      final resized = app.windows.last;
      expect(resized, isNot(old));
      expect(app.windows, [old, resized]);
      await tester.pump(BrowserPanel.windowRetries.first);
      await tester.pump();
      expect(app.windows, [old, resized, resized]);
    });

    testWidgets('a size whose ask failed while the tile was another size is '
        'asked again when the tile goes back to it', (tester) async {
      final held = app.windowHeld = Completer();
      await showOpen(tester);
      final old = app.windows.single;
      await show(tester, ready, size: const Size(640, 600));
      held.complete();
      await tester.pump();
      await tester.pump();
      await show(tester, ready);
      await tester.pump(BrowserPanel.windowSettle);
      await tester.pump();
      expect(app.windows, [old, old]);
    });

    testWidgets('one window ask at a time: a size that settles while one is '
        'out is asked after its answer, and the view ends at that size', (
      tester,
    ) async {
      final first = app.windowHeld = Completer();
      app.windowSets.addAll([true, true]);
      await showOpen(tester);
      final old = app.windows.single;
      final later = app.windowHeld = Completer();
      await show(tester, ready, size: const Size(640, 600));
      await tester.pump(BrowserPanel.windowSettle);
      await tester.pump();
      // A busy machine can answer a later ask first.
      later.complete();
      await tester.pump();
      first.complete();
      await tester.pump();
      await tester.pump();
      final resized = app.windows.last;
      expect(resized, isNot(old));
      expect(app.windows, [old, resized]);
      expect(windowPosts().last, {
        't': 'window',
        'width': resized.$1,
        'height': resized.$2,
      });
    });

    testWidgets('a stream that ends while a retry waits asks nothing more, '
        'and the next stream starts afresh', (tester) async {
      await showOpen(tester);
      await show(tester, ready, visible: false);
      await tester.pump(const Duration(minutes: 1));
      expect(app.windows, hasLength(1));
      await show(tester, ready);
      app.answer();
      await tester.pump();
      await tester.pump();
      expect(app.windows, hasLength(2));
      for (final delay in BrowserPanel.windowRetries) {
        await tester.pump(delay);
        await tester.pump();
      }
      expect(app.windows, hasLength(5));
    });
  });

  group('browserWindowFor', () {
    const screen = AgentBrowser.defaultScreen;

    test('a panel narrower than 1024 asks for 1024 wide at its shape', () {
      expect(browserWindowFor((480, 553), screen), (width: 1024, height: 1180));
    });

    test('a panel 1024 wide or more asks for its own size', () {
      expect(browserWindowFor((1200, 753), screen), (width: 1200, height: 753));
    });

    test('the height is capped at the screen', () {
      expect(browserWindowFor((480, 553), (width: 1366, height: 768)), (
        width: 1024,
        height: 768,
      ));
    });

    test('a screen narrower than 1024 is the floor', () {
      expect(browserWindowFor((480, 553), (width: 800, height: 600)), (
        width: 800,
        height: 600,
      ));
    });

    test('a panel laid out at zero width or height asks for nothing', () {
      expect(browserWindowFor((0, 553), screen), isNull);
      expect(browserWindowFor((480, 0), screen), isNull);
      expect(browserWindowFor((1200, 0), screen), isNull);
    });
  });

  /// The browser screen's laid-out size, as the panel rounds it.
  (int, int) screenArea(WidgetTester tester) {
    final size = tester.getSize(key('browser-screen'));
    return (size.width.round(), size.height.round());
  }

  testWidgets('a panel narrower than 1024 points asks for a 1024-wide window '
      'at its shape, and the page is told that window', (tester) async {
    app.windowSets.add(true);
    await showOpen(tester);
    await tester.pump();
    final (width, height) = screenArea(tester);
    expect(width, lessThan(1024));
    final window = (1024, (height * 1024 / width).round());
    expect(app.windows, [window]);
    expect(views.last.posted.last, {
      't': 'window',
      'width': window.$1,
      'height': window.$2,
    });
  });

  testWidgets('a narrow panel asks for no more than its browser\'s screen', (
    tester,
  ) async {
    await show(
      tester,
      const AgentBrowser(state: 'ready', screen: (width: 1366, height: 768)),
    );
    app.answer();
    await tester.pump();
    await tester.pump();
    await tester.pump();
    expect(screenArea(tester).$1, lessThan(1024));
    expect(app.windows, [(1024, 768)]);
  });

  testWidgets('a panel 1024 points wide or more asks for its own size, as '
      'today', (tester) async {
    tester.view.physicalSize = const Size(1600, 1000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await showOpen(tester, size: const Size(1200, 800));
    await tester.pump();
    final area = screenArea(tester);
    expect(area.$1, greaterThanOrEqualTo(1024));
    expect(app.windows, [area]);
  });

  testWidgets('a panel resized twice within the settle asks once', (
    tester,
  ) async {
    app.windowSets.addAll([true, true]);
    await showOpen(tester);
    await tester.pump();
    expect(app.windows, hasLength(1));
    await show(tester, ready, size: const Size(500, 600));
    await tester.pump(const Duration(milliseconds: 100));
    await show(tester, ready, size: const Size(520, 600));
    await tester.pump(const Duration(milliseconds: 100));
    expect(app.windows, hasLength(1));
    await tester.pump(BrowserPanel.windowSettle);
    final area = screenArea(tester);
    final window = browserWindowFor(area, AgentBrowser.defaultScreen)!;
    expect(app.windows, [app.windows.first, (window.width, window.height)]);
  });

  testWidgets('a screen area laid out at no height asks nothing, and the next '
      'size is asked', (tester) async {
    app.windowSets.addAll([true, true]);
    await showOpen(tester);
    expect(app.windows, hasLength(1));
    final (_, height) = screenArea(tester);
    await show(tester, ready, size: Size(480, 600.0 - height));
    expect(screenArea(tester).$2, 0);
    await tester.pump(BrowserPanel.windowSettle);
    await tester.pump();
    expect(app.windows, hasLength(1));
    await show(tester, ready, size: const Size(520, 600));
    await tester.pump(BrowserPanel.windowSettle);
    await tester.pump();
    final window = browserWindowFor(
      screenArea(tester),
      AgentBrowser.defaultScreen,
    )!;
    expect(app.windows, [app.windows.first, (window.width, window.height)]);
  });
}
