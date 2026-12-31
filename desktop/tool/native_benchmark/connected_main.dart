// A signed-out local workspace in an isolated Release application. The product
// never shows one: it puts its required sign-in page in front (lib/app_shell.dart),
// and this fixture skips that page, so the measured screen exists only here.
// All terminal I/O, discovery, daemon supervision, UI and local background
// services run normally. Installer/auth/update acquisition is substituted.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:ui' show FramePhase, FrameTiming;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/auth/cli_login.dart';
import 'package:harness/bootstrap/environment_provisioner.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/connected_semantics.dart';
import 'package:harness/core/crash_log.dart';
import 'package:harness/core/desktop_window.dart';
import 'package:harness/core/startup.dart';
import 'package:harness/core/test_run.dart';
import 'package:harness/desktop_workspace.dart';
import 'package:harness/logging/install.dart';
import 'package:harness/logging/log_writer.dart';
import 'package:harness/shortcuts/app_keymap.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/pane_layout_store.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/update/desktop_updater.dart';
import 'package:harness/ws/local_cli_discovery.dart';
import 'package:xterm/xterm.dart';

import 'core_driver.dart';
import 'flutter_driver.dart';

const _host = MethodChannel('harness/connected_resource_fixture');

// Every list an interaction operation takes or returns holds at most this many.
const _maxEntries = 4096;

int _wallMicros() => DateTime.now().microsecondsSinceEpoch;

/// A frame as the runner reads it. The first three columns are the resource
/// scenario's; the frame number and raster wall time join a frame to the pane
/// changes and keys the interaction scenario recorded before it.
List<int> frameRecord(FrameTiming timing) => [
  timing.buildDuration.inMicroseconds,
  timing.rasterDuration.inMicroseconds,
  timing.totalSpan.inMicroseconds,
  timing.frameNumber,
  timing.timestampInMicroseconds(FramePhase.rasterFinishWallTime),
];

/// The host's scroll steps (ConnectedInput.swift) as Flutter's macOS embedder
/// hands them to the framework, for the screen-free drive. A fling's began step
/// only starts the pan-zoom gesture and each changed step adds its delta to the
/// pan. The embedder drops momentum steps (the framework flings on its own), so
/// they remain only as the window's end. A wheel notch of 3 lines is 3 x 40
/// points, inverted, as the embedder scales a line. Each event carries its step
/// time, which the framework's fling velocity reads.
({List<(int, PointerEvent)> steps, int endMs}) flutterScrollSteps({
  required bool trackpad,
  required bool up,
  required Offset at,
  int viewId = 0,
}) {
  // Apart from the ids the embedder gives real pointers.
  const pointer = 1 << 30;
  final sign = up ? 1.0 : -1.0;
  Duration time(int ms) => Duration(milliseconds: ms);
  if (!trackpad) {
    final steps = [
      for (var notch = 0; notch < 40; notch++)
        (
          notch * 50,
          PointerScrollEvent(
            viewId: viewId,
            timeStamp: time(notch * 50),
            kind: PointerDeviceKind.mouse,
            device: pointer,
            position: at,
            scrollDelta: Offset(0, -3 * 40 * sign),
          ),
        ),
    ];
    return (steps: steps, endMs: steps.last.$1);
  }
  final steps = <(int, PointerEvent)>[
    (
      0,
      PointerPanZoomStartEvent(
        viewId: viewId,
        timeStamp: time(0),
        device: pointer,
        pointer: pointer,
        position: at,
      ),
    ),
  ];
  for (var frame = 1; frame < 30; frame++) {
    final ms = (frame * 1000 / 120).round();
    steps.add((
      ms,
      PointerPanZoomUpdateEvent(
        viewId: viewId,
        timeStamp: time(ms),
        device: pointer,
        pointer: pointer,
        position: at,
        pan: Offset(0, 20 * frame * sign),
        panDelta: Offset(0, 20 * sign),
      ),
    ));
  }
  steps.add((
    250,
    PointerPanZoomEndEvent(
      viewId: viewId,
      timeStamp: time(250),
      device: pointer,
      pointer: pointer,
      position: at,
    ),
  ));
  return (steps: steps, endMs: 2000);
}

/// Waits until [micros] after [clock] started. Drives pace every step from
/// their start, so a late step never delays the rest.
Future<void> _at(Stopwatch clock, int micros) async {
  final wait = micros - clock.elapsedMicroseconds;
  if (wait > 0) await Future<void>.delayed(Duration(microseconds: wait));
}

/// What the interaction scenario watches: when each pane's terminal changed,
/// with the number of the frame begun before it, and when the framework handled
/// each typed key. Lists keep their first [_maxEntries]; later entries are
/// counted as dropped, so the runner sees a loss instead of a gap.
class PaneWatch {
  PaneWatch(List<TerminalSession> sessions) {
    for (final (index, session) in sessions.indexed) {
      final changes = _changes[index] = [];
      var terminal = session.terminal;
      void changed() => _record(changes, [
        _wallMicros(),
        WidgetsBinding.instance.platformDispatcher.frameData.frameNumber,
      ]);
      // A keyframe replaces the session's terminal with a complete screen.
      void replaced() {
        if (identical(terminal, session.terminal)) return;
        terminal.removeListener(changed);
        terminal = session.terminal..addListener(changed);
        changed();
      }

      terminal.addListener(changed);
      session.addListener(replaced);
      _unhook.add(() {
        terminal.removeListener(changed);
        session.removeListener(replaced);
      });
    }
    HardwareKeyboard.instance.addHandler(_key);
    _unhook.add(() => HardwareKeyboard.instance.removeHandler(_key));
  }

  final _changes = <int, List<List<int>>>{};
  final _keys = <int>[];
  final _unhook = <VoidCallback>[];
  var _dropped = 0;

  void _record<T>(List<T> list, T entry) {
    if (list.length < _maxEntries) {
      list.add(entry);
    } else {
      _dropped++;
    }
  }

  bool _key(KeyEvent event) {
    if (event is KeyDownEvent && event.character != null) {
      _record(_keys, _wallMicros());
    }
    return false;
  }

  Map<String, Object> take() {
    final taken = <String, Object>{
      'keysHandledWallUs': List.of(_keys),
      'paneChanges': {
        for (final MapEntry(:key, :value) in _changes.entries)
          '$key': List.of(value),
      },
      'dropped': _dropped,
    };
    _keys.clear();
    for (final changes in _changes.values) {
      changes.clear();
    }
    _dropped = 0;
    return taken;
  }

  void stop() {
    for (final unhook in _unhook) {
      unhook();
    }
  }
}

TerminalSession _visibleSession(AppNotifier app, String agentId) => app.panes
    .map((pane) => pane.session)
    .whereType<TerminalSession>()
    .firstWhere(
      (session) => session.agentId == agentId,
      orElse: () => throw StateError('No visible pane for that agent'),
    );

Element _terminalElement(TerminalSession session) {
  final element = benchmarkFind(
    (widget) =>
        widget is TerminalView && identical(widget.terminal, session.terminal),
  );
  if (element == null) throw StateError('The pane has no terminal view');
  return element;
}

/// The pane's terminal view in logical window points from the top-left.
Rect _paneRect(TerminalSession session) {
  final box = _terminalElement(session).renderObject;
  if (box is! RenderBox || !box.hasSize) {
    throw StateError('The pane has no laid-out terminal view');
  }
  return box.localToGlobal(Offset.zero) & box.size;
}

/// Focuses the pane and waits, a frame at a time, for its terminal to take
/// keyboard focus: both drives type into whatever has it.
Future<void> _focus(AppNotifier app, TerminalSession session) async {
  final pane = app.panes.firstWhere((pane) => identical(pane.session, session));
  app.focusPane(pane.id);
  for (var frame = 0; frame < 30; frame++) {
    final view = _terminalElement(session).widget as TerminalView;
    if (view.focusNode?.hasFocus == true) return;
    await benchmarkFrame();
  }
  throw StateError('The pane did not take keyboard focus');
}

/// Types [command]'s text into its pane at its rate in keys per second, each
/// key at its own deadline from the start. Returns each key's post (native:
/// the host queued it; flutter: the text-input update) in wall microseconds.
Future<List<int>> _type(AppNotifier app, Map<String, dynamic> command) async {
  final drive = command['drive'];
  final text = command['text'] as String;
  final rate = command['rate'] as num;
  if (drive != 'native' && drive != 'flutter') {
    throw StateError('Unknown drive');
  }
  if (text.isEmpty || text.length > _maxEntries || rate <= 0 || rate > 1000) {
    throw StateError('Type takes 1-$_maxEntries keys at 1-1000 a second');
  }
  final session = _visibleSession(app, command['agentId'] as String);
  await _focus(app, session);
  final posted = <int>[];
  final clock = Stopwatch()..start();
  for (var index = 0; index < text.length; index++) {
    await _at(clock, index * 1000000 ~/ rate);
    final key = text[index];
    if (drive == 'native') {
      final reply = await _host.invokeMapMethod<String, dynamic>('key', {
        'character': key,
      });
      posted.add(reply!['queuedWallMicros'] as int);
    } else {
      posted.add(_wallMicros());
      benchmarkInsert(key);
    }
  }
  return posted;
}

/// One fling or wheel run over the pane's centre. Returns the window the steps
/// spanned and whether the pane's scroll offset moved, so a run whose events
/// never reached the terminal fails by name.
Future<Map<String, Object>> _scroll(
  AppNotifier app,
  Map<String, dynamic> command,
) async {
  final drive = command['drive'];
  final kind = command['kind'];
  final up = command['up'] as bool;
  if (drive != 'native' && drive != 'flutter') {
    throw StateError('Unknown drive');
  }
  if (kind != 'trackpad' && kind != 'wheel') {
    throw StateError('Unknown scroll kind');
  }
  final session = _visibleSession(app, command['agentId'] as String);
  final element = _terminalElement(session);
  final controller = (element.widget as TerminalView).scrollController;
  if (controller == null || !controller.hasClients) {
    throw StateError('The pane has no scroll position');
  }
  final before = controller.offset;
  final centre = _paneRect(session).center;
  final List<int> window;
  if (drive == 'native') {
    final reply = await _host.invokeMapMethod<String, dynamic>('scroll', {
      'kind': kind,
      'up': up,
      'x': centre.dx,
      'y': centre.dy,
    });
    window = (reply!['postedWallMicros'] as List).cast<int>();
  } else {
    final run = flutterScrollSteps(
      trackpad: kind == 'trackpad',
      up: up,
      at: centre,
      viewId: View.of(element).viewId,
    );
    final clock = Stopwatch()..start();
    final start = _wallMicros();
    for (final (atMs, event) in run.steps) {
      await _at(clock, atMs * 1000);
      GestureBinding.instance.handlePointerEvent(event);
    }
    await _at(clock, run.endMs * 1000);
    window = [start, _wallMicros()];
  }
  return {'windowWallUs': window, 'offsetMoved': controller.offset != before};
}

/// Frame records since the runner last took them. Bounded, newest kept, so a
/// run that never asks cannot grow it without limit; the frames it evicts are
/// counted, so a run that outran it fails by name instead of joining early
/// keys to a later frame.
class FrameLog {
  FrameLog({this.max = 20000});

  final int max;
  final _frames = <List<int>>[];
  var _dropped = 0;

  void add(List<List<int>> records) {
    _frames.addAll(records);
    final excess = _frames.length - max;
    if (excess > 0) {
      _frames.removeRange(0, excess);
      _dropped += excess;
    }
  }

  Map<String, Object> take() {
    final taken = {'frames': List.of(_frames), 'framesDropped': _dropped};
    _frames.clear();
    _dropped = 0;
    return taken;
  }
}

// Observe the framework's visibility decision independently of AppKit. A native
// hidden window alone does not prove that Flutter has stopped drawing frames.
class _ResourceBinding extends HarnessWidgetsBinding {
  int drawnFrames = 0;
  final lifecycleChanges = <Map<String, Object>>[];
  final frames = FrameLog();

  @override
  void initInstances() {
    super.initInstances();
    addTimingsCallback(_recordTimings);
  }

  void _recordTimings(List<FrameTiming> timings) =>
      frames.add([for (final timing in timings) frameRecord(timing)]);

  @override
  void handleAppLifecycleStateChanged(AppLifecycleState state) {
    super.handleAppLifecycleStateChanged(state);
    lifecycleChanges.add({
      'state': state.name,
      'at': DateTime.now().toUtc().toIso8601String(),
    });
    if (lifecycleChanges.length > 32) lifecycleChanges.removeAt(0);
  }

  @override
  void drawFrame() {
    drawnFrames++;
    super.drawFrame();
  }

  Map<String, Object?> get snapshot => {
    'lifecycle': lifecycleState?.name,
    'framesEnabled': framesEnabled,
    'drawnFrames': drawnFrames,
    'lifecycleChanges': lifecycleChanges,
  };
}

class _PreparedEnvironment extends EnvironmentProvisioner {
  @override
  Future<EnvironmentReadiness> ensureReady({
    required void Function(EnvironmentReadiness value) onProgress,
    EnvironmentReadiness? resumeFrom,
    bool install = true,
    EnvironmentSetupMode? mode,
  }) async {
    if (install) throw StateError('The fixture never installs software');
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

/// The fixture's notifier. The Desktop puts its required sign-in page in front
/// of every signed-out workspace (#1276), and this fixture is signed out by
/// design, so its panes would never draw a frame. Only this entry skips the
/// page; the product's [AppNotifier] and its sign-in rule are unchanged.
class ConnectedFixtureApp extends AppNotifier {
  ConnectedFixtureApp({
    required super.config,
    required super.authSession,
    super.configStore,
    super.localCliDiscovery,
    super.environmentProvisioner,
    super.cliLogin,
    super.desktopUpdater,
    super.paneLayoutStore,
  });

  @override
  bool get signInStepShowing => false;
}

class _SignedOut extends CliLogin {
  @override
  Future<CliAuthStatus> checkStatus() async =>
      const CliAuthStatus(loggedIn: false);
}

class _NoUpdateAcquisition extends DesktopUpdater {
  @override
  Future<DesktopUpdateCheck> check({String? currentVersion}) async =>
      const DesktopUpdateCheck.disabled();
}

Future<void> _until(bool Function() done, String operation) async {
  final deadline = DateTime.now().add(const Duration(seconds: 30));
  while (!done()) {
    if (DateTime.now().isAfter(deadline)) {
      throw StateError('$operation did not complete');
    }
    await Future<void>.delayed(const Duration(milliseconds: 50));
  }
}

int _perTab(Map<String, String> env) =>
    int.parse(env['HARNESS_CONNECTED_PER_TAB'] ?? '4');

/// Each tab's size, the visible tab first: HARNESS_CONNECTED_TABS ("12,3,2"),
/// or the [terminals] cut into tabs of HARNESS_CONNECTED_PER_TAB (default 4).
List<int> fixtureTabSizes(Map<String, String> env, int terminals) {
  final listed = env['HARNESS_CONNECTED_TABS'];
  final List<int> sizes;
  if (listed != null) {
    sizes = [for (final size in listed.split(',')) int.parse(size)];
  } else {
    final perTab = _perTab(env);
    if (perTab < 1 || perTab > 48) {
      throw StateError('The connected fixture takes 1-48 panes per tab');
    }
    sizes = [
      for (var start = 0; start < terminals; start += perTab)
        perTab < terminals - start ? perTab : terminals - start,
    ];
  }
  if (sizes.any((size) => size < 1 || size > 48) ||
      sizes.fold(0, (sum, size) => sum + size) != terminals) {
    throw StateError(
      'The connected fixture takes tabs of 1-48 panes adding up to its '
      '$terminals terminals',
    );
  }
  return sizes;
}

/// The tabs as app-ready.json reports them. perTab is the value the fixture
/// read, not its first tab, which fewer terminals than that cut short: the
/// runner compares it with the per-tab value it asked for.
Map<String, Object> fixtureTabsReady(Map<String, String> env, List<int> tabs) =>
    {
      if (!env.containsKey('HARNESS_CONNECTED_TABS')) 'perTab': _perTab(env),
      'tabs': tabs,
    };

/// The visible tab's layout, by its id (HARNESS_CONNECTED_LAYOUT), or null
/// for the shape the product picks.
PanePreset? fixtureLayout(Map<String, String> env) {
  final id = env['HARNESS_CONNECTED_LAYOUT'];
  if (id == null) return null;
  return PanePreset.byId(id) ??
      (throw StateError('The connected fixture has no layout named $id'));
}

/// Puts the agents into one tab per size, in order, and returns the first
/// tab's id.
Future<String> fillFixtureTabs(
  AppNotifier app,
  String machine,
  List<String> agentIds,
  List<int> sizes,
) async {
  final first = app.activeSwarmId;
  var next = 0;
  for (final (tab, size) in sizes.indexed) {
    if (tab != 0) app.newSwarm();
    app.renameSwarm(app.activeSwarmId, 'Resource fixture ${tab + 1}');
    for (final id in agentIds.sublist(next, next + size)) {
      await app.addAgentToSwarm(machine, id);
    }
    next += size;
  }
  return first;
}

/// Shows the first tab in [layout], chosen as the layout picker chooses it.
void showFixtureTab(AppNotifier app, String first, PanePreset? layout) {
  app.selectSwarm(first);
  if (layout != null) app.setPreset(app.panes.length, layout);
}

String _tail(TerminalSession session) {
  final lines = session.terminal.buffer.lines;
  return [
    for (
      var index = (lines.length - 50).clamp(0, lines.length);
      index < lines.length;
      index++
    )
      lines[index].getText(),
  ].join('\n');
}

Future<void> main() async {
  final binding = _ResourceBinding();
  final root = Platform.environment['HARNESS_CONNECTED_ROOT']!;
  if (kUnderTest || Platform.environment['HOME'] != '$root/home') {
    throw StateError(
      'The connected fixture must use its private, non-test home',
    );
  }
  final manifest = jsonDecode(
    await File('$root/stack.json').readAsString(),
  ) as Map<String, dynamic>;
  if (manifest['ready'] != true || manifest['root'] != root) {
    throw StateError('The connected fixture has no matching ready stack');
  }
  final machine = manifest['machineId'] as String;
  final agents = (manifest['agents'] as List).cast<Map<String, dynamic>>();
  final tabs = fixtureTabSizes(Platform.environment, agents.length);
  final layout = fixtureLayout(Platform.environment);
  final config = AppConfig(
    apiBaseUrl: 'http://127.0.0.1:1',
    localCliBaseUrl: 'http://127.0.0.1:${manifest['port']}',
  );
  final discovery = LocalCliDiscovery(
    config: config,
    spawnCommand: () async =>
        throw StateError('Fixture daemon unexpectedly disappeared'),
    stopCommand: () async =>
        throw StateError('Only the fixture launcher owns its daemon'),
  );
  installFileLogs();
  CrashLog.install();
  await logWriter.start();
  final keymap = AppKeymap(store: AppKeymap.fileStore());
  await Future.wait([loadPersistedSettings(), keymap.start()]);
  final app = ConnectedFixtureApp(
    config: config,
    authSession: AuthSession(),
    localCliDiscovery: discovery,
    environmentProvisioner: _PreparedEnvironment(),
    cliLogin: _SignedOut(),
    desktopUpdater: _NoUpdateAcquisition(),
    paneLayoutStore: PaneLayoutStore(),
  );
  await configureDesktopWindow();
  runApp(
    ProviderScope(
      overrides: [appStateProvider.overrideWithValue(app)],
      child: HarnessApp(
        keymap: keymap,
        authenticatedScreen: authenticatedWorkspace,
        frame: appFrame,
      ),
    ),
  );
  await _host.invokeMethod<void>('ready');
  try {
    await app.bootstrap();
    await _until(
      () => app.machineStates[machine]?.agents.length == agents.length,
      'Private agent discovery',
    );
    if (app.machineStates.length != 1 || app.signedIn) {
      throw StateError('The fixture crossed its signed-out local boundary');
    }
    final first = await fillFixtureTabs(app, machine, [
      for (final agent in agents) agent['id'] as String,
    ], tabs);
    await _until(
      () =>
          app.allPanes
              .where(
                (pane) =>
                    pane.session?.status == TerminalSessionStatus.controlling,
              )
              .length ==
          agents.length,
      'Private terminal attachments',
    );
    showFixtureTab(app, first, layout);
    await WidgetsBinding.instance.endOfFrame;
    final server = await ServerSocket.bind(
      InternetAddress('$root/app-control.sock', type: InternetAddressType.unix),
      0,
    );
    await File('$root/app-ready.json').writeAsString(
      jsonEncode({
        'ready': true,
        'pid': pid,
        'terminals': agents.length,
        ...fixtureTabsReady(Platform.environment, tabs),
        // What the visible tab shows, read back after the run's layout went in.
        'layout': app.presetFor(app.panes.length)?.id,
        'sourceRevision': const String.fromEnvironment(
          'CONNECTED_SOURCE_REVISION',
        ),
        'testMode': kUnderTest,
        'boundary':
            'Signed-out Release desktop, local daemon, real tmux terminals. '
            'No cloud accounts, model inference, installer or update acquisition.',
      }),
    );
    PaneWatch? watch;
    server.listen((socket) {
      socket
          .cast<List<int>>()
          .transform(utf8.decoder)
          .transform(const LineSplitter())
          .listen((line) async {
            try {
              final command = jsonDecode(line) as Map<String, dynamic>;
              final operation = command['operation'];
              final reply = <String, Object?>{};
              if (operation == 'hide' || operation == 'show') {
                await _host.invokeMethod<void>(operation as String);
              } else if (operation == 'input') {
                final agent = command['agentId'] as String;
                final session = app.allPanes
                    .map((pane) => pane.session)
                    .whereType<TerminalSession>()
                    .singleWhere((item) => item.agentId == agent);
                session.terminal.textInput(command['text'] as String);
              } else if (operation == 'geometry') {
                final rect = _paneRect(
                  _visibleSession(app, command['agentId'] as String),
                );
                reply.addAll({
                  'left': rect.left,
                  'top': rect.top,
                  'width': rect.width,
                  'height': rect.height,
                });
              } else if (operation == 'watch') {
                final ids = (command['agentIds'] as List).cast<String>();
                if (ids.isEmpty || ids.length > 48) {
                  throw StateError('Watch takes 1-48 panes');
                }
                final sessions = [
                  for (final id in ids) _visibleSession(app, id),
                ];
                watch?.stop();
                watch = PaneWatch(sessions);
              } else if (operation == 'take') {
                final watching = watch;
                if (watching == null) throw StateError('Nothing is watched');
                reply.addAll(watching.take());
              } else if (operation == 'type') {
                reply['postedWallUs'] = await _type(app, command);
              } else if (operation == 'scroll') {
                reply.addAll(await _scroll(app, command));
              } else if (operation != 'status' && operation != 'finish') {
                throw StateError('Unknown fixture operation');
              }
              socket.writeln(
                jsonEncode({
                  ...reply,
                  'success': true,
                  'pid': pid,
                  'native': await _host.invokeMapMethod<String, dynamic>(
                    'captureState',
                  ),
                  'framework': binding.snapshot,
                  if (operation == 'status' && command['frames'] == true)
                    ...binding.frames.take(),
                  'panes': [
                    for (final pane in app.allPanes)
                      {
                        'agentId': pane.session?.agentId,
                        'status': pane.session?.status.name,
                        'rows': pane.session?.terminal.buffer.lines.length,
                        if (command['includeText'] == true &&
                            pane.session != null)
                          'tail': _tail(pane.session!),
                      },
                  ],
                }),
              );
              await socket.flush();
              await socket.close();
              if (operation == 'finish') {
                app.dispose();
                await _host.invokeMethod<void>('finish');
              }
            } catch (error, stack) {
              socket.writeln(
                jsonEncode({
                  'success': false,
                  'error': '$error',
                  'stack': '$stack',
                }),
              );
              await socket.close();
            }
          });
    });
  } catch (error, stack) {
    await File('$root/app-failed.json').writeAsString(
      jsonEncode({
        'success': false,
        'pid': pid,
        'error': '$error',
        'stack': '$stack',
      }),
    );
    app.dispose();
    await _host.invokeMethod<void>('finish');
  }
}
