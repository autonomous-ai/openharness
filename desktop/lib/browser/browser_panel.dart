import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/models.dart';
import '../core/runtime_platform.dart';
import '../logging/app_log.dart';
import '../shared/theme/app_icons.dart';
import '../shared/theme/app_pane_icon.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../shared/theme/workspace_bar_style.dart';
import '../shared/widgets/app_icon_button.dart';
import '../shared/widgets/command_row.dart';
import '../state/app_state.dart';
import '../state/terminal_pane.dart';
import '../theme/app_theme.dart' show AppColors;
import '../widgets/agent_drag.dart'
    show PaneCarry, PaneDragHandle, PaneHeaderButton;
import '../widgets/desktop_chrome.dart';
import '../widgets/native_webview_host.dart';
import '../widgets/web_pane_panel.dart';
import '../ws/ws_conn.dart';
import 'browser_bridge.dart';
import 'browser_settings_page.dart';
import 'browser_setup_dialog.dart';
import 'browser_stream.dart';
import 'browser_view.dart';

/// An agent's Browser icon, in its terminal pane's header before ×: selected while its tile is open, and marked with
/// the connection dot's green while the agent's browser is [running].
class BrowserButton extends StatelessWidget {
  const BrowserButton({
    super.key,
    required this.open,
    this.running = false,
    required this.onPressed,
  });

  /// What the header gives it: an [AppIconButton]'s target.
  static const width = 32.0;

  final bool open, running;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) => Semantics(
    key: const ValueKey('swarm-browser-button'),
    container: true,
    button: true,
    selected: open,
    label: running ? 'Browser, running' : 'Browser',
    onTap: onPressed,
    excludeSemantics: true,
    child: Stack(
      children: [
        AppIconButton(
          icon: AppIcons.globe,
          size: AppIcons.inlineSize,
          tooltip: 'Browser',
          selected: open,
          onPressed: onPressed,
        ),
        if (running)
          // At the glyph's top right: the 16-point glyph sits 8 points in from the 32-point target's edges.
          Positioned(
            top: 6,
            right: 6,
            child: IgnorePointer(
              child: Container(
                width: 6,
                height: 6,
                decoration: BoxDecoration(
                  color: grid.AppPalette.online,
                  shape: BoxShape.circle,
                ),
              ),
            ),
          ),
      ],
    ),
  );
}

/// What a failed browser says (`browser.error`), in the agent frame's words, when [_fix] has no fix for it.
const _failed = {
  'needs_setup': 'Browser isn\'t set up',
  'podman_install_failed': 'Podman didn\'t install',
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

/// A failed browser's fix, for its person: the line, and the commands that do it, the same the agent's CLI prints.
typedef _Fix = ({String line, List<String> commands});

/// Linux's install, which the person runs in their own terminal: nothing here asks for a password. Ubuntu 22.04's and
/// Debian 12's package managers give a Podman older than 4.6, so every line that gives these says where a newer one is.
const _linuxInstall = ['sudo apt install podman', 'sudo dnf install podman'];
const _newerPodman = 'If it gives no 4.6 or newer, get one from podman.io.';

/// The fix for [browser] on its own computer, which [computer] names, or null with none: a state only the person's
/// Retry answers, or a frame with no platform (an older daemon), whose commands the panel can't pick.
_Fix? _fix(AgentBrowser browser, String computer) {
  final mac = switch (browser.platform) {
    'darwin' => true,
    'linux' => false,
    _ => null,
  };
  if (mac == null) return null;
  // Every machine command names the machine the browser runs on, so the person's other machine is never changed.
  final m = switch (browser.machine) {
    final machine? => ' $machine',
    null => '',
  };
  return switch ((browser.error, browser.cause)) {
    ('podman_memory', _) when mac => (
      line:
          'Podman needs 3 GB of memory, 4 GB advised. Stopping its machine '
          'stops what runs in it.',
      commands: [
        'podman machine stop$m && podman machine set --memory 4096$m && '
            'podman machine start$m',
      ],
    ),
    ('podman_memory', _) => (
      line:
          '$computer has less than 3 GB for Podman; the browser can\'t run on '
          'it.',
      commands: const [],
    ),
    ('needs_setup', 'no_podman') when mac => (
      line: 'Podman isn\'t installed',
      commands: const [
        'brew install podman && podman machine init --memory 4096 && podman '
            'machine start',
      ],
    ),
    ('needs_setup', 'no_podman') => (
      line:
          'Podman isn\'t installed. Install it with your package manager. '
          '$_newerPodman',
      commands: _linuxInstall,
    ),
    // A machine is macOS's alone: Linux runs Podman on the computer itself.
    ('needs_setup', 'no_machine') when mac => (
      line: 'Podman has no machine',
      commands: [
        'podman machine init --memory 4096$m && podman machine start$m',
      ],
    ),
    ('needs_setup', 'wont_start') when mac => (
      line: 'Podman\'s machine won\'t start',
      commands: ['podman machine start$m'],
    ),
    ('podman_manual' || 'podman_install_failed', _) when mac => (
      line: 'Install Podman yourself',
      commands: const ['brew install podman'],
    ),
    ('podman_manual' || 'podman_install_failed', _) => (
      line: 'Install Podman yourself with your package manager. $_newerPodman',
      commands: _linuxInstall,
    ),
    // Homebrew upgrades only its own: Podman's pkg installer puts it in /opt/podman.
    ('podman_old', _) when mac => (
      line:
          'Podman is older than 4.6. Upgrade it with Homebrew, or if Homebrew '
          'didn\'t install it, install the newer one from podman.io.',
      commands: const ['brew upgrade podman'],
    ),
    ('podman_old', _) => (
      line:
          'Podman is older than 4.6. Update it with your package manager. '
          '$_newerPodman',
      commands: _linuxInstall,
    ),
    // A machine that runs while its Podman fails: `machine start` on it fails ("VM already running or starting").
    ('podman_down', _) when mac => (
      line:
          'Podman\'s machine runs but isn\'t answering. Restarting it stops what '
          'runs on it.',
      commands: ['podman machine stop$m && podman machine start$m'],
    ),
    ('podman_down', _) => (
      line: 'Podman isn\'t answering',
      commands: const ['podman info'],
    ),
    ('browser_limit', _) => (
      line: 'Too many browsers on $computer. Stop one, then retry.',
      commands: const [],
    ),
    _ => null,
  };
}

/// The setup steps, in order, and the line each one has.
const _steps = ['installing', 'starting_podman', 'building'];
const _stepLines = [
  'Podman installed',
  'Starting Podman…',
  'Building browser',
  'Starting browser',
];

/// What only the panel knows, after a stream it had ended: its line, and whether Retry opens another.
typedef _Failure = ({String line, bool retry});

/// Chrome's outer window is at least this wide, or the screen's width when that is less; a page in it reads a little
/// less (`innerWidth` 1016) for the window's frame. Its height follows the panel's shape, at most the screen's. The
/// agent browses at a desktop width, so no site switches to its phone layout (#5308). A narrower tile draws the window
/// scaled down to fit (viewer.js fitWindow).
const kBrowserWindowMinWidth = 1024;

/// The window [_BrowserPanelState._fitWindow] asks for a screen area of [area] logical pixels on [screen]: the area
/// itself from [kBrowserWindowMinWidth] up (the machine caps it at the screen), else that width at the area's shape,
/// capped at the screen. Null for an area laid out at no width or height (parked, mid-relayout): no window fits it,
/// and the machine would refuse the ask.
({int width, int height})? browserWindowFor(
  (int, int) area,
  ({int width, int height}) screen,
) {
  final (width, height) = area;
  if (width < 1 || height < 1) return null;
  final floor = math.min(kBrowserWindowMinWidth, screen.width);
  if (width >= floor) return (width: width, height: height);
  return (
    width: floor,
    height: math.min(screen.height, (height * floor / width).round()),
  );
}

/// An agent's own Chrome, in a tile beside its terminal (Mockups 3 and 4): off, a line and Start; while it is set up
/// or starts, its progress; when it failed, why and what to press; when ready, its screen through noVNC, which the
/// person uses as the agent does. Stop is in its header whenever the browser is on.
class BrowserPanel extends StatefulWidget {
  const BrowserPanel({
    super.key,
    required this.app,
    required this.machineId,
    required this.agentId,
    required this.thisComputer,
    this.onClose,
    this.visible = true,
    this.compactHeader = false,
    this.paneDrag,
    this.pane,
    @visibleForTesting this.newView,
  });

  final AppNotifier app;

  /// The tile it is drawn in: its page holds the tile's focus. Null outside the panes (the gallery).
  final TerminalPane? pane;
  final String machineId, agentId;

  /// The agent runs on this computer: setup can be started only here.
  final bool thisComputer;
  final VoidCallback? onClose;

  /// In sight: not in a tab behind another, nor beside a zoomed pane. Only a tile in sight streams the screen, so
  /// one parked out of sight costs its machine nothing and no window draws a webview over another tab.
  final bool visible;

  /// The workspace's pane header height (38) rather than a lone pane's (46).
  final bool compactHeader;

  /// The header carries the tile to another, as a terminal's does; null when it is alone in its tab.
  final PaneDragHandle? paneDrag;

  /// The page for each stream; a test gives its own.
  final BrowserView Function()? newView;

  /// How long the panel's size holds still before Chrome's window is asked to take it: a drag sends one request.
  static const windowSettle = Duration(milliseconds: 300);

  /// The waits before a window fit that failed is asked again at the same size: 4 tries in all, ending within about
  /// 15 s when each fails fast. After them, the next settled size asks again.
  static const windowRetries = [
    Duration(seconds: 2),
    Duration(seconds: 4),
    Duration(seconds: 8),
  ];

  @override
  State<BrowserPanel> createState() => _BrowserPanelState();
}

class _BrowserPanelState extends State<BrowserPanel> {
  BrowserView? _view;
  BrowserBridge? _bridge;
  bool _open = false;
  _Failure? _failure;

  /// The agent frame's browser when the machine said it is not ready: no stream opens until the frame changes, or
  /// until [_waitEnds] says the browser stopped.
  AgentBrowser? _waiting;
  Timer? _waitEnds;
  int _routeLosses = 0;
  bool _settings = false;

  /// Its person pressed Start, and the machine has not yet said the browser is on: the panel says Starting at once,
  /// not off for the seconds until the frame carries it. A Start taken with no frame by [_startEnds] goes back to off.
  bool _starting = false;
  Timer? _startEnds;

  /// Its person pressed Stop, and the machine has not yet said the browser is off: its stream closing and any state
  /// it says meanwhile are the stop's, never a start. A machine that took the Stop and still says on when [_stopEnds]
  /// fires is shown as it says.
  bool _stopping = false;
  Timer? _stopEnds;

  /// A request the machine did not take, in one line.
  String? _refused;

  /// The last frame said the browser is on: a browser that comes on ends what a refused request said.
  bool _on = false;

  /// The fix command just copied, whose row shows a check until [_copiedEnds].
  String? _copied;
  Timer? _copiedEnds;

  /// The screen area's size, in logical pixels, rounded; the last area Chrome's window was fitted to; and the wait for
  /// the size to hold still.
  (int, int)? _screen, _asked;
  Timer? _settle;

  /// A window ask is out. One at a time, so the answers come in order and Chrome's last size is the last one asked.
  bool _fitting = false;

  /// The fits of [_screen] that failed in a row, and the wait before it is asked again.
  int _windowFailures = 0;
  Timer? _windowRetry;

  AppNotifier get _app => widget.app;
  MachineState? get _machine => _app.stateOf(widget.machineId);
  String get _machineName => _machine?.machine.displayName ?? widget.machineId;

  Agent? get _agent =>
      _machine?.agents.where((a) => a.id == widget.agentId).firstOrNull;

  /// The agent as the app shows it: an automatic name (`harness-3`) gives way to its title; with none, `Agent`.
  String get _agentName => switch (_agent?.displayName) {
    final name? when name != kUntitledPane => name,
    _ => 'Agent',
  };

  AgentBrowser? get _browser => _agent?.browser;

  bool get _online {
    final machine = _machine;
    return machine != null &&
        machine.nodeOnline != false &&
        machine.connectionStatus == ConnectionStatus.connected;
  }

  @override
  void initState() {
    super.initState();
    _app.addListener(_sync);
    WidgetsBinding.instance.addPostFrameCallback((_) => _sync());
  }

  @override
  void didUpdateWidget(BrowserPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    // Out of sight the stream ends; back in sight it opens again.
    if (oldWidget.visible != widget.visible) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _sync());
    }
  }

  @override
  void dispose() {
    _app.removeListener(_sync);
    _waitEnds?.cancel();
    _startEnds?.cancel();
    _stopEnds?.cancel();
    _copiedEnds?.cancel();
    _end();
    super.dispose();
  }

  /// Opens a stream when the browser is ready and nothing holds it back, and ends one that should no longer be open.
  void _sync() {
    if (!mounted) return;
    final browser = _browser;
    // Off forgets what the stream it had said: a later Start begins clean.
    if (browser == null) {
      _failure = null;
      _routeLosses = 0;
      _stopping = false;
      _stopEnds?.cancel();
    } else {
      // The machine said the browser is on: from here the panel shows what it says.
      _starting = false;
      _startEnds?.cancel();
      // A refused Start's line is stale once the browser is on, whoever started it (the agent, with harness browser).
      if (!_on) _refused = null;
    }
    _on = browser != null;
    if (_waiting != null && browser != _waiting) _waiting = null;
    if (_waiting == null) _waitEnds?.cancel();
    final wanted =
        WebPanePanel.webviewAvailable &&
        widget.visible &&
        _online &&
        browser?.state == 'ready' &&
        _failure == null &&
        _waiting == null &&
        !_stopping &&
        !_settings;
    if (wanted && _bridge == null) unawaited(_connect());
    if (!wanted && _bridge != null) _end();
    setState(() {});
  }

  Future<void> _connect() async {
    final view = (widget.newView ?? BrowserView.new)();
    final stream = _app.browserStream(widget.machineId, widget.agentId);
    final bridge = BrowserBridge(view, stream, mac: RuntimePlatform.isMacOS);
    _view = view;
    _bridge = bridge;
    _open = false;
    try {
      await bridge.start();
    } on BrowserStreamError catch (error) {
      if (!mounted || _bridge != bridge) return;
      _end();
      _refusedOpen(error.code);
      return;
    }
    if (!mounted || _bridge != bridge) return;
    // A working stream: the next route loss is the first in a row again.
    _routeLosses = 0;
    _app.productMeasurement.agentBrowserOpened();
    unawaited(stream.closed.then((reason) => _closed(bridge, reason)));
    setState(() => _open = true);
    // A new page knows no window yet.
    unawaited(_fitWindow());
  }

  /// Ends the open stream, if any, without a word: what to show comes from whoever ended it. Chrome's window keeps
  /// its last size.
  void _end() {
    unawaited(_bridge?.close());
    _bridge = null;
    _view = null;
    _open = false;
    _settle?.cancel();
    _asked = null;
    _fitting = false;
    _windowRetry?.cancel();
    _windowFailures = 0;
  }

  /// The screen area was laid out at [size]: once it holds still, Chrome's window is asked to take it.
  void _screenSized(Size size) {
    final screen = (size.width.round(), size.height.round());
    if (screen == _screen) return;
    _screen = screen;
    // A new size ends the old one's retries; its own settle asks.
    _windowRetry?.cancel();
    _windowFailures = 0;
    if (!_open) return;
    _settle?.cancel();
    _settle = Timer(BrowserPanel.windowSettle, () => unawaited(_fitWindow()));
  }

  /// Asks the machine to size Chrome's window to the screen area, at least [kBrowserWindowMinWidth] wide, and tells
  /// the page the size it set. A machine that cannot leaves the page scaling the whole screen: the same size is asked
  /// again after each of [BrowserPanel.windowRetries], and after that at the next settled size. A size that settles
  /// while an ask is out is asked after its answer.
  Future<void> _fitWindow() async {
    final bridge = _bridge;
    final screen = _screen;
    if (!_open ||
        bridge == null ||
        screen == null ||
        screen == _asked ||
        _fitting) {
      return;
    }
    final window = browserWindowFor(
      screen,
      _browser?.screen ?? AgentBrowser.defaultScreen,
    );
    if (window == null) return;
    _asked = screen;
    _fitting = true;
    final set = await _app.agentBrowserWindow(
      widget.machineId,
      widget.agentId,
      window.width,
      window.height,
    );
    if (!mounted || _bridge != bridge) return;
    _fitting = false;
    if (set != null) {
      _windowFailures = 0;
      bridge.window(set.width, set.height);
    } else {
      _asked = null;
    }
    if (_screen != screen) {
      // The tile changed size meanwhile: asked now, or by its settle still to come.
      if (!(_settle?.isActive ?? false)) unawaited(_fitWindow());
      return;
    }
    if (set != null) return;
    if (_windowFailures == BrowserPanel.windowRetries.length) {
      appLog.warn(
        'browser',
        'window not set after ${_windowFailures + 1} tries',
      );
      _windowFailures = 0;
      return;
    }
    _windowRetry = Timer(
      BrowserPanel.windowRetries[_windowFailures++],
      () => unawaited(_fitWindow()),
    );
  }

  void _refusedOpen(String code) {
    switch (code) {
      case 'VIEWER_LIMIT':
        _failure = (line: 'Browser is open in too many places', retry: false);
      case 'NOT_OWNER':
        _failure = (line: 'Only its owner can open this browser', retry: false);
      case 'NOT_READY' || 'NO_BROWSER':
        _wait();
      case BrowserStreamError.page:
        _failure = (
          line: 'This computer can\'t show the browser',
          retry: false,
        );
      default:
        return _lostRoute();
    }
    _sync();
  }

  void _closed(BrowserBridge bridge, String? reason) {
    if (!mounted || _bridge != bridge) return;
    _end();
    if (reason == 'route') return _lostRoute();
    _routeLosses = 0;
    switch (reason) {
      case 'rate' || 'backlog':
        _failure = (line: 'Browser is slow here', retry: true);
      case 'agent':
        _wait();
      default:
        // noVNC closed its own side.
        _failure = (line: 'Browser lost its connection', retry: true);
    }
    _sync();
  }

  /// Waits for the agent frame's browser to change. A frame that stays ready while no stream opens (the exec alone
  /// failed) is a stopped browser, with Retry.
  void _wait() {
    _waiting = _browser;
    _waitEnds?.cancel();
    _waitEnds = Timer(BrowserStream.openTimeout, () {
      if (!mounted || _waiting == null) return;
      appLog.warn(
        'browser',
        'browser on ${widget.machineId} did not come back',
      );
      _waiting = null;
      _failure = (line: _failed['browser_stopped']!, retry: true);
      _sync();
    });
  }

  /// The stream's route went away: the next stream takes whatever route there is now, once; twice in a row says so.
  void _lostRoute() {
    if (++_routeLosses > 1) {
      _failure = (line: 'Browser lost its connection', retry: true);
    }
    _sync();
  }

  void _retryStream() {
    _failure = null;
    _routeLosses = 0;
    _sync();
  }

  /// Sends [request] to the agent's machine, and says so in one line when it was not taken: whether it was.
  Future<bool> _ask(Future<void> Function() request) async {
    setState(() => _refused = null);
    try {
      await request();
      return true;
    } catch (error) {
      appLog.warn(
        'browser',
        'request to ${widget.machineId} failed',
        error: error,
      );
      if (!mounted) return false;
      setState(
        () => _refused = switch (error) {
          StateError(:final message) => message,
          WsRequestFailure(code: 'NOT_RUNNING') => '$_agentName isn\'t running',
          WsRequestFailure(code: 'SERVICE_UNAVAILABLE') =>
            'Browser didn\'t answer. Try again.',
          WsRequestFailure(code: 'NOT_ALLOWED') =>
            'Browser isn\'t available for this agent',
          WsRequestFailure(code: 'UNSUPPORTED') =>
            'Update Harness on $_machineName first',
          WsRequestFailure(code: 'NOT_ON_WINDOWS') =>
            'Browser doesn\'t run on Windows yet',
          WsRequestFailure(code: 'NOT_OWNER') =>
            'Only its owner can open this browser',
          _ => 'Browser isn\'t available on $_machineName right now',
        },
      );
      return false;
    }
  }

  Future<void> _start() async {
    _startEnds?.cancel();
    _starting = true;
    _sync();
    final taken = await _ask(
      () => _app.agentBrowserStart(widget.machineId, widget.agentId),
    );
    // The machine said on already.
    if (!mounted || !_starting) return;
    if (!taken) {
      // Refused, the browser is still off.
      _starting = false;
      return _sync();
    }
    // Taken, the mark holds until the machine says on, for as long as Stopping waits for off.
    _startEnds = Timer(BrowserStream.openTimeout, () {
      if (!mounted || !_starting) return;
      appLog.warn('browser', 'browser on ${widget.machineId} did not start');
      _starting = false;
      _sync();
    });
  }

  Future<void> _stop() async {
    // An earlier Stop's wait must not end the Stopping this one still waits on the machine for.
    _stopEnds?.cancel();
    _stopping = true;
    _sync();
    final taken = await _ask(
      () => _app.agentBrowserStop(widget.machineId, widget.agentId),
    );
    // The machine said off already.
    if (!mounted || !_stopping) return;
    if (!taken) {
      // Refused, the browser is as it was.
      _stopping = false;
      return _sync();
    }
    // Taken, the mark holds until the machine says off, for as long as an open waits for it. CLI 0.6.40 with its
    // browser in its own process never sent the agent's frame again, and the panel said Stopping for good.
    _stopEnds = Timer(BrowserStream.openTimeout, () {
      if (!mounted || !_stopping) return;
      appLog.warn('browser', 'browser on ${widget.machineId} did not stop');
      _stopping = false;
      _sync();
    });
  }

  Future<void> _install() async {
    final availability = await _app.agentBrowserAvailable(widget.machineId);
    if (!mounted) return;
    final install = await showBrowserSetupDialog(
      context,
      ownMachine: availability.ownMachine,
    );
    if (install) await _ask(() => _app.agentBrowserSetup(widget.machineId));
  }

  /// Puts a fix's [command] on the clipboard, and marks its row copied for a moment.
  Future<void> _copy(String command) async {
    await Clipboard.setData(ClipboardData(text: command));
    if (!mounted) return;
    _copiedEnds?.cancel();
    setState(() => _copied = command);
    _copiedEnds = Timer(const Duration(milliseconds: 1400), () {
      if (mounted) setState(() => _copied = null);
    });
  }

  Future<void> _paste() async {
    final text = (await Clipboard.getData(Clipboard.kTextPlain))?.text;
    if (text != null && text.isNotEmpty) _bridge?.paste(text);
  }

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    return ColoredBox(
      key: const ValueKey('swarm-browser-panel'),
      color: grid.AppPalette.windowBg,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          PaneCarry(
            handle: widget.paneDrag,
            label: 'Browser',
            child: MediaQuery.withNoTextScaling(child: _header()),
          ),
          // Under the header, as under every tile's: in line with its terminal's.
          Divider(height: 1, color: AppColors.border),
          Expanded(child: _body()),
        ],
      ),
    );
  }

  /// A pane's header, as a viewer tile's: its name, then Stop while the browser is on, the gear, Paste and the pane's
  /// ×, which only hides the tile.
  Widget _header() => Container(
    height: widget.compactHeader ? 38 : 46,
    padding: const EdgeInsets.only(
      left: 14,
      right: grid.AppDesktop.paneCloseInset,
    ),
    child: Row(
      spacing: 4,
      children: [
        Expanded(
          child: Text(
            'Browser',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: workspaceBarTextStyle(color: AppColors.text),
          ),
        ),
        if (_browser != null)
          // Not a bare square: that is an unticked box in its settings and Maximize in the window's bar.
          AppIconButton(
            key: const ValueKey('swarm-browser-stop'),
            icon: AppIcons.circleStop,
            tooltip: 'Stop',
            onPressed: _stop,
          ),
        AppIconButton(
          key: const ValueKey('swarm-browser-settings'),
          icon: AppIcons.settings,
          tooltip: 'Browser settings',
          selected: _settings,
          onPressed: () {
            _settings = !_settings;
            _sync();
          },
        ),
        AppIconButton(
          key: const ValueKey('swarm-browser-paste'),
          icon: AppIcons.clipboardPaste,
          tooltip: 'Paste',
          onPressed: _open && !_settings ? _paste : null,
        ),
        PaneHeaderButton(
          key: const ValueKey('swarm-browser-close'),
          label: 'Close Browser',
          command: 'pane.close',
          icon: AppPaneSymbol.close,
          iconSize: AppIcons.closeSize,
          onPressed: widget.onClose,
        ),
      ],
    ),
  );

  Widget _body() {
    if (!_online) return _line('Reconnect this machine to open its browser');
    if (_settings) {
      return BrowserSettingsPage(
        app: _app,
        machineId: widget.machineId,
        agentId: widget.agentId,
        onBack: () {
          _settings = false;
          _sync();
        },
      );
    }
    if (_stopping && _browser != null) {
      return _progressLine('Stopping browser…');
    }
    if (_failure case final failure?) {
      return _line(
        failure.line,
        action: failure.retry ? ('Retry', _retryStream) : null,
      );
    }
    final browser = _browser;
    if (_starting && browser == null) {
      return _progressLine('Starting browser…');
    }
    if (browser == null) {
      return _line(
        'A sandboxed Chrome the agent drives',
        action: ('Start', _start),
        actionKey: const ValueKey('swarm-browser-start'),
      );
    }
    final view = _view;
    return switch (browser.state) {
      'setup' => _progress(browser.step),
      'failed' => _failedLine(browser),
      // Setup and its failures are words; only the screen needs a webview.
      'ready' when !WebPanePanel.webviewAvailable => _line(
        'This computer can\'t show the browser',
      ),
      'ready' when view != null && _waiting == null => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(
            child: LayoutBuilder(
              builder: (context, constraints) {
                _screenSized(constraints.biggest);
                return Stack(
                  fit: StackFit.expand,
                  children: [
                    NativeWebViewHost(
                      visible: widget.visible,
                      pane: widget.pane,
                      child: view.build(context),
                    ),
                    if (!_open) _progressLine('Starting browser…'),
                  ],
                );
              },
            ),
          ),
          // A Stop the machine did not take, under the screen.
          if (_refused case final refused?)
            Padding(
              padding: const EdgeInsets.all(DesktopChrome.controlGap),
              child: _refusedLine(refused),
            ),
        ],
      ),
      _ => _progressLine('Starting browser…'),
    };
  }

  /// A failed browser: its fix when it has one, then the button that answers it.
  Widget _failedLine(AgentBrowser browser) {
    final error = browser.error;
    final fix = _fix(browser, _machineName);
    final retry = (
      'Retry',
      () =>
          _ask(() => _app.agentBrowserRetry(widget.machineId, widget.agentId)),
    );
    // With no fix to show, a computer that is not this one says where its setup runs, as there is no Install here.
    if (fix == null && error == 'needs_setup' && !widget.thisComputer) {
      return _line('Set up Browser on $_machineName first');
    }
    return _line(
      // A failure this build has no words for reads as the browser stopping, which Retry answers too.
      fix?.line ?? _failed[error] ?? _failed['browser_stopped']!,
      commands: fix?.commands ?? const [],
      // Pasted on the wrong computer, a fix changes that one's Podman: commands for another say whose they are.
      commandsFor: widget.thisComputer ? null : _machineName,
      action: switch (error) {
        // Setup runs only on the computer it sets up.
        'needs_setup' => widget.thisComputer ? ('Install', _install) : null,
        'podman_install_failed' =>
          widget.thisComputer
              ? (
                  'Retry',
                  () => _ask(() => _app.agentBrowserSetup(widget.machineId)),
                )
              : null,
        'state_unreadable' => null,
        _ => retry,
      },
    );
  }

  /// A browser on its way up or down: a small spinner over [line].
  Widget _progressLine(String line) => Center(
    child: Column(
      mainAxisSize: MainAxisSize.min,
      spacing: DesktopChrome.controlGap,
      children: [
        const SizedBox.square(
          dimension: grid.AppControl.iconSize,
          child: CircularProgressIndicator(strokeWidth: 1.5),
        ),
        Text(line, style: DesktopChrome.control()),
        if (_refused case final refused?) _refusedLine(refused),
      ],
    ),
  );

  /// One centred line, with the [commands] that fix what it says (under `On <computer>` when they are for
  /// [commandsFor], another computer) and an action under it. A tile too short for them scrolls.
  Widget _line(
    String line, {
    List<String> commands = const [],
    String? commandsFor,
    (String, VoidCallback)? action,
    Key? actionKey,
  }) => Center(
    child: SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        spacing: DesktopChrome.controlGap,
        children: [
          Text(
            line,
            textAlign: TextAlign.center,
            style: DesktopChrome.control(),
          ),
          if (commands.isNotEmpty && commandsFor != null)
            Text(
              'On $commandsFor',
              textAlign: TextAlign.center,
              style: DesktopChrome.metadata(),
            ),
          for (final (i, command) in commands.indexed) ...[
            if (i > 0) Text('or', style: DesktopChrome.metadata()),
            CommandRow(
              command: command,
              copied: _copied == command,
              onCopy: () => unawaited(_copy(command)),
            ),
          ],
          // An agent can't give sudo a password, so a fix that needs one is the person's alone.
          if (commands.isNotEmpty &&
              !commands.any((command) => command.startsWith('sudo ')))
            Text('or ask the agent to do it', style: DesktopChrome.metadata()),
          if (action case (final label, final onPressed))
            FilledButton(
              key: actionKey,
              onPressed: onPressed,
              child: Text(label),
            ),
          if (_refused case final refused?) _refusedLine(refused),
        ],
      ),
    ),
  );

  /// A request the machine did not take, in one 12 grey line.
  Widget _refusedLine(String refused) => Text(
    refused,
    textAlign: TextAlign.center,
    style: DesktopChrome.metadata(),
  );

  /// The four setup lines: earlier steps ticked, the current one turning, the rest still to come.
  Widget _progress(String? step) {
    final current = _steps.indexOf(step ?? '');
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (var i = 0; i < _stepLines.length; i++)
            Padding(
              padding: const EdgeInsets.symmetric(
                vertical: grid.AppDesktop.listRowGap,
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                spacing: DesktopChrome.controlGap,
                children: [
                  if (i < current)
                    Icon(
                      AppIcons.circleCheck,
                      size: grid.AppControl.iconSize,
                      semanticLabel: 'Done',
                    )
                  else if (i == current)
                    const SizedBox.square(
                      dimension: grid.AppControl.iconSize,
                      child: CircularProgressIndicator(strokeWidth: 1.5),
                    )
                  else
                    Icon(
                      AppIcons.circle,
                      size: grid.AppControl.iconSize,
                      color: DesktopChrome.muted,
                    ),
                  Text(
                    _stepLines[i],
                    style: DesktopChrome.control(
                      color: i <= current ? null : DesktopChrome.muted,
                    ),
                  ),
                ],
              ),
            ),
          if (_refused case final refused?) _refusedLine(refused),
        ],
      ),
    );
  }
}
