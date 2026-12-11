import 'dart:typed_data';
import 'dart:ui' show FrameTiming;

import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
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
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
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

/// The fixture as it fills its tabs, with each agent placed in the active tab
/// at once: the attachment itself is the daemon's, which a unit test must not
/// reach.
class _Desk extends _Fixture {
  var _nextPane = 0;

  @override
  Future<void> addAgentToSwarm(
    String machineId,
    String agentId, {
    String? swarmId,
    AttachIntent intent = AttachIntent.person,
  }) async {
    panes.add(
      TerminalPane(id: _nextPane++, machineId: machineId, agentId: agentId),
    );
  }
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

const _streamId = '00112233-4455-6677-8899-aabbccddeeff';

/// A controlling session whose daemon answered with [_streamId].
Future<TerminalSession> _openSession() async {
  final opens = <Map<String, dynamic>>[];
  final session = TerminalSession(
    machineId: 'm',
    agentId: 'a',
    agentName: 'a',
    engineId: 'claude',
    send: (type, payload) async {
      if (type == 'terminal_open') opens.add(payload);
      return true;
    },
    sendBinary: (_) async => true,
  );
  await session.open(initialCols: 80, initialRows: 24);
  await session.handleFrame('terminal_ready', {
    'requestId': opens.single['requestId'],
    'protocolVersion': 3,
    'streamId': _streamId,
    'agentId': 'a',
  });
  return session;
}

/// A keyframe replaces the session's terminal with a complete screen.
TerminalBinaryFrame _keyframe(int seq) => TerminalBinaryFrame(
  kind: TerminalBinaryKind.keyframe,
  streamId: _streamId,
  seq: seq,
  bytes: Uint8List.fromList('screen'.codeUnits),
  compressed: false,
  cols: 80,
  rows: 24,
);

void _typeKey() {
  HardwareKeyboard.instance.handleKeyEvent(
    const KeyDownEvent(
      physicalKey: PhysicalKeyboardKey.keyA,
      logicalKey: LogicalKeyboardKey.keyA,
      character: 'a',
      timeStamp: Duration.zero,
    ),
  );
  HardwareKeyboard.instance.handleKeyEvent(
    const KeyUpEvent(
      physicalKey: PhysicalKeyboardKey.keyA,
      logicalKey: LogicalKeyboardKey.keyA,
      timeStamp: Duration.zero,
    ),
  );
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

  test(
    'the fixture\'s frame records carry the frame number and raster wall time',
    () {
      final timing = FrameTiming(
        vsyncStart: 100,
        buildStart: 200,
        buildFinish: 700,
        rasterStart: 800,
        rasterFinish: 1500,
        rasterFinishWallTime: 1000,
        frameNumber: 42,
      );

      expect(frameRecord(timing), [500, 700, 1400, 42, 1000]);
    },
  );

  test('the screen-free scroll drive sends the host steps as the macOS embedder does', () {
    const at = Offset(10, 20);
    final fling = flutterScrollSteps(trackpad: true, up: true, at: at);
    final events = [for (final (_, event) in fling.steps) event];
    expect(events.first, isA<PointerPanZoomStartEvent>());
    expect(fling.steps.first.$1, 0);
    expect(events.last, isA<PointerPanZoomEndEvent>());
    expect(fling.steps.last.$1, 250);
    // The began step only starts the gesture; each changed step adds 20 points.
    final updates = events.whereType<PointerPanZoomUpdateEvent>().toList();
    expect(updates, hasLength(29));
    expect(updates.last.pan, const Offset(0, 580));
    expect(updates.last.panDelta, const Offset(0, 20));
    // The framework's fling velocity reads the step times.
    expect(updates.last.timeStamp, const Duration(milliseconds: 242));
    expect(
      events.every(
        (event) =>
            event.position == at && event.pointer == events.first.pointer,
      ),
      isTrue,
    );
    // The embedder drops momentum steps, so the window still ends with them.
    expect(fling.endMs, 2000);
    final down = flutterScrollSteps(trackpad: true, up: false, at: at);
    expect(
      down.steps
          .map((step) => step.$2)
          .whereType<PointerPanZoomUpdateEvent>()
          .last
          .pan,
      const Offset(0, -580),
    );

    final wheel = flutterScrollSteps(trackpad: false, up: true, at: at);
    expect(wheel.steps, hasLength(40));
    expect(wheel.steps[1].$1, 50);
    expect(wheel.endMs, 1950);
    final notch = wheel.steps.first.$2 as PointerScrollEvent;
    // 3 lines of 40 points; up is toward older lines, a negative delta.
    expect(notch.scrollDelta, const Offset(0, -120));
    expect(notch.kind, PointerDeviceKind.mouse);
    expect(notch.position, at);
    expect(wheel.steps.last.$2.timeStamp, const Duration(milliseconds: 1950));
  });
  test(
    'the fixture reads the tab sizes, or cuts its terminals by panes per tab',
    () {
      expect(
        fixtureTabSizes({'HARNESS_CONNECTED_TABS': '12,3,2,2,1,3,1'}, 24),
        [12, 3, 2, 2, 1, 3, 1],
      );
      expect(fixtureTabSizes({'HARNESS_CONNECTED_PER_TAB': '4'}, 10), [
        4,
        4,
        2,
      ]);
      expect(fixtureTabSizes({}, 10), [4, 4, 2]);
      expect(fixtureTabSizes({'HARNESS_CONNECTED_PER_TAB': '9'}, 9), [9]);
      for (final wrong in [
        {'HARNESS_CONNECTED_TABS': '12,3'}, // 15, not the 24 terminals
        {'HARNESS_CONNECTED_TABS': '24,0'},
        {'HARNESS_CONNECTED_TABS': '24,x'},
        {'HARNESS_CONNECTED_PER_TAB': '49'},
      ]) {
        expect(
          () => fixtureTabSizes(wrong, 24),
          throwsA(anything),
          reason: '$wrong',
        );
      }
      expect(fixtureLayout({}), isNull);
      expect(
        fixtureLayout({'HARNESS_CONNECTED_LAYOUT': 'mainAndGrid'}),
        PanePreset.mainAndGrid,
      );
      expect(
        () => fixtureLayout({'HARNESS_CONNECTED_LAYOUT': 'mainAndGird'}),
        throwsA(
          isA<StateError>().having(
            (error) => error.message,
            'message',
            contains('mainAndGird'),
          ),
        ),
      );
    },
  );

  test(
    'the fixture fills a tab of each size and shows the first in its layout',
    () async {
      final app = _Desk();
      const sizes = [12, 3, 2, 2, 1, 3, 1];
      final ids = [for (var index = 0; index < 24; index++) 'a$index'];

      final first = await fillFixtureTabs(app, 'm', ids, sizes);
      showFixtureTab(app, first, PanePreset.mainAndGrid);

      expect([for (final tab in app.swarms) tab.panes.length], sizes);
      expect([
        for (final tab in app.swarms)
          for (final pane in tab.panes) pane.agentId,
      ], ids);
      expect(app.activeSwarmId, first);
      expect(app.panes.map((pane) => pane.agentId), ids.take(12));
      expect(app.presetFor(12), PanePreset.mainAndGrid);
      // The other tabs keep their own default shapes.
      expect(app.swarms[1].presets, isEmpty);
      app.dispose();
    },
  );

  test('without a layout the visible tab keeps the shipped default', () async {
    final app = _Desk();
    final first = await fillFixtureTabs(app, 'm', ['a0', 'a1', 'a2'], [3]);
    showFixtureTab(app, first, null);
    expect(app.presetFor(3), PanePreset.defaultFor(3));
    expect(app.activeSwarm.presets, isEmpty);
    app.dispose();
  });

  test('the ready file reports the panes per tab the fixture read, not its first tab', () {
    for (final terminals in [1, 3, 8]) {
      final env = {'HARNESS_CONNECTED_PER_TAB': '4'};
      expect(
        fixtureTabsReady(env, fixtureTabSizes(env, terminals))['perTab'],
        4,
        reason: '$terminals terminals',
      );
    }
    expect(fixtureTabsReady({}, fixtureTabSizes({}, 1)), {
      'perTab': 4,
      'tabs': [1],
    });
    final listed = {'HARNESS_CONNECTED_TABS': '2,1'};
    expect(fixtureTabsReady(listed, fixtureTabSizes(listed, 3)), {
      'tabs': [2, 1],
    });
  });

  test(
    'the frame log keeps the newest frames and counts the ones it drops',
    () {
      final log = FrameLog(max: 3);
      log.add([
        for (var frame = 0; frame < 5; frame++) [frame],
      ]);
      expect(log.take(), {
        'frames': [
          [2],
          [3],
          [4],
        ],
        'framesDropped': 2,
      });
      // A take starts the count again.
      log.add([
        [5],
      ]);
      expect(log.take(), {
        'frames': [
          [5],
        ],
        'framesDropped': 0,
      });
    },
  );

  group('the pane watch', () {
    TestWidgetsFlutterBinding.ensureInitialized();

    test('follows a pane onto the terminal a keyframe puts in', () async {
      final session = await _openSession();
      await session.handleBinary(_keyframe(0));
      final watch = PaneWatch([session]);
      final first = session.terminal;

      await session.handleBinary(_keyframe(1));
      expect(identical(session.terminal, first), isFalse);
      // The replacement itself is a change.
      expect((watch.take()['paneChanges'] as Map)['0'], hasLength(1));

      session.terminal.write('more');
      first.write('stale');
      expect((watch.take()['paneChanges'] as Map)['0'], hasLength(1));
      watch.stop();
      session.dispose();
    });

    test(
      'keeps its first 4096 entries and counts the rest as dropped',
      () async {
        final session = await _openSession();
        final watch = PaneWatch([session]);
        for (var write = 0; write < 4100; write++) {
          session.terminal.write('x');
        }
        final taken = watch.take();
        expect((taken['paneChanges'] as Map)['0'], hasLength(4096));
        expect(taken['dropped'], 4);
        expect(watch.take()['dropped'], 0);
        watch.stop();
        session.dispose();
      },
    );

    test('records typed keys until it stops, then hears nothing', () async {
      final session = await _openSession();
      await session.handleBinary(_keyframe(0));
      final watch = PaneWatch([session]);
      _typeKey();
      expect(watch.take()['keysHandledWallUs'], hasLength(1));

      watch.stop();
      _typeKey();
      session.terminal.write('after');
      await session.handleBinary(_keyframe(1));
      session.terminal.write('after');
      final taken = watch.take();
      expect(taken['keysHandledWallUs'], isEmpty);
      expect((taken['paneChanges'] as Map)['0'], isEmpty);
      session.dispose();
    });
  });
}
