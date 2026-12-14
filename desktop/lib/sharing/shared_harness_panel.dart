import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:harness/terminal/terminal_text.dart';

import '../core/models.dart';
import '../logging/app_log.dart';
import '../measurement/hub_usage.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../state/app_state.dart';
import '../state/terminal_pane.dart';
import '../widgets/visible_tick.dart';
import '../terminal/terminal_binary.dart';
import '../terminal/terminal_session.dart';
import '../widgets/terminal_panel.dart';
import '../ws/ws_conn.dart';
import '../viewer/observer_relay_codec.dart';
import '../agent_messages/shared_tab_placement.dart' show plainSharedText;
import 'harness_comments.dart';
import 'shared_harness_bar.dart';
import 'shared_terminal_watch.dart';
import 'shared_viewer_view.dart';

/// The line a shared pane shows when its share closes. The close reason came
/// from the owner's daemon or the backend, so it is read only as a relay code
/// and never shown (#5366).
String sharedHarnessEndText(String reason) =>
    reason == 'ACCESS_REMOVED' ? 'Access removed' : 'Sharing ended';

class SharedHarnessPanel extends StatefulWidget {
  const SharedHarnessPanel({
    super.key,
    required this.notifier,
    required this.pane,
    required this.grant,
    required this.hasAccess,
    required this.visible,
    required this.onClose,
    this.hiddenAtShownSize = false,
    this.link = false,
    this.linkEnvironment,
    this.onSignIn,
    this.onUsage,
    this.fileDrop,
  });
  final AppNotifier notifier;
  final TerminalPane pane;
  final SharedHarness grant;
  final bool hasAccess, visible;

  /// The terminal's [TerminalPanel.hiddenAtShownSize].
  final bool hiddenAtShownSize;
  final VoidCallback? onClose;
  final bool link;
  final String? linkEnvironment;
  final VoidCallback? onSignIn;

  /// A shared link's clicks, for its page to count; the workspace's own shared panes pass none.
  final ValueChanged<SharedAction>? onUsage;

  /// The workspace's file drop around a write pane's output, delivering to
  /// [session] as an owner's pane does (#5035), and taking a drop only while
  /// the output is [onScreen]: narrower than Comments beside it, Comments
  /// take its place and the output is kept offstage, still under them, and
  /// the drop package delivers by position. From the grid, which this panel
  /// does not import: a shared link's page draws it too, and passes none.
  final Widget Function(TerminalSession session, bool onScreen, Widget child)?
  fileDrop;

  @override
  State<SharedHarnessPanel> createState() => _SharedHarnessPanelState();
}

class _SharedHarnessPanelState extends State<SharedHarnessPanel>
    with WidgetsBindingObserver, VisibleTick<SharedHarnessPanel> {
  late WsConn _connection;
  late TerminalSession _terminal;
  late SharedTerminalWatch _watch;
  ConnectionStatus _status = ConnectionStatus.connecting;
  String? _failure;
  String _viewerMessage = 'Waiting for the live viewer…';
  Uint8List? _image;
  bool _viewerSelected = false, _ended = false;

  /// The person picked Terminal or Viewer themselves. Until they do, the first
  /// live frame brings the viewer forward on a narrow pane — a shared Blender
  /// or Marp harness was shared for what it shows, and a "Viewer" tab nobody
  /// noticed left the person looking at a terminal they cannot type into
  /// (owner, 2026-09-18: "chỉ thấy màn hình terminal").
  bool _viewerChosen = false;

  /// Counted once per panel: the harness drew a live viewer, not only a terminal.
  bool _viewerShown = false;
  String _lastViewerState = '';
  int _generation = 0;

  /// The guest's daemon relays this pane read only though the grant says
  /// write: it is older (`connected.readOnly`), or the owner removed write
  /// (`WRITE_REMOVED`). Read until the grant's permission changes.
  bool _relayRead = false;

  /// The running connection drives the owner's terminal (#5035).
  bool _writing = false;

  /// A write grant on this computer's own daemon. A viewer build's direct
  /// relay stays read only.
  bool get _canWrite =>
      widget.grant.permission == 'write' &&
      widget.notifier.viewer == null &&
      !_relayRead;
  bool _commentsSelected = false, _commentsOpened = false;
  final _commentUpdates = ValueNotifier<int>(0);

  /// Terminal and viewer share the pane side by side from this width.
  static const _splitWidth = 880.0;

  /// Comments sit beside the output from this width, and replace it below.
  static const _commentsBesideWidth = 1000.0;

  /// Most harnesses never produce a viewer; theirs stays out of the layout
  /// until the owner machine says one is coming.
  bool get _hasViewer =>
      _image != null ||
      (_lastViewerState.isNotEmpty && _lastViewerState != 'waiting');

  @override
  void initState() {
    super.initState();
    _start();
  }

  void _start() {
    final generation = ++_generation;
    final viewer = widget.notifier.viewer;
    final base = Uri.parse(widget.notifier.config.localCliBaseUrl);
    // Windows: the port this user's daemon recorded (LocalDaemonTransport.tcpBase).
    final uri =
        (viewer == null
                ? widget.notifier.localDaemonTransport.tcpBase(base)
                : base)
            .replace(scheme: 'ws', path: '/api/local-ws');
    final write = _writing = _canWrite;
    _terminal = TerminalSession(
      machineId: widget.pane.machineId,
      agentId: widget.grant.agentId,
      agentName: widget.grant.name,
      engineId: widget.grant.engine,
      readOnly: !write,
      // A shared pane never takes the owner's terminal by itself: it watches
      // whoever holds it until the person here presses Take control or clicks
      // in it (#5082).
      takeover: false,
      send: (type, payload) => _connection.sendTerminalFrame(type, payload),
      sendBinary: write
          ? (frame) async {
              final bytes = encodeTerminalLocal(frame);
              return bytes != null &&
                  await _connection.sendTerminalBinary(bytes);
            }
          : (_) async => false,
      onOpenStalled: () => _connection.forceReconnect(),
      resyncTimeout: const Duration(seconds: 15),
    );
    // Whoever takes it, the guest keeps seeing what they do.
    if (write) _terminal.keepWatchingAfterTakeover = (_) => true;
    _watch = SharedTerminalWatch(
      _terminal,
      canRetry: () =>
          generation == _generation &&
          !_ended &&
          _status == ConnectionStatus.connected,
      onChanged: () {
        if (mounted && generation == _generation) setState(() {});
      },
    )..seen = onScreen;
    _lastViewerState = '';
    _connection = WsConn(
      wsBaseUrl: widget.notifier.config.wsBaseUrl,
      autonomousEnv:
          widget.linkEnvironment ?? widget.notifier.config.autonomousEnv,
      machineId: widget.pane.machineId,
      observerShareId: widget.grant.id,
      observerLink: widget.link,
      transportKind: viewer == null
          ? WsTransportKind.localPlaintext
          : WsTransportKind.cloudE2ee,
      localWsUri: uri,
      localTransport: viewer == null
          ? widget.notifier.localDaemonTransport
          : null,
      allowLocalTcpFixture: widget.notifier.allowLocalTcpFixtureForTest,
      accessTokenProvider: (force, failedToken) async => viewer == null
          ? ''
          : widget.link && !await viewer.auth.hasSession()
          ? ''
          : viewer.auth.accessToken(force: force, failedToken: failedToken),
      relayCodecs: viewer == null
          ? null
          : (_) async {
              final owner = widget.grant.ownerPublicKey;
              if (owner == null || owner.isEmpty) return null;
              return ObserverRelayCodec.create(
                machineId: widget.pane.machineId,
                shareId: widget.grant.id,
                ownerPublicKey: owner,
              );
            },
      onAuthFailure: (reason) {
        if (generation == _generation) _end(reason);
      },
      onLocalFailure: (code, reason) {
        if (generation == _generation) _end(sharedHarnessEndText(reason));
      },
      onEvent: (frame) async {
        if (generation != _generation) return;
        final type = frame['type'] as String,
            payload = Map<String, dynamic>.from(frame['payload'] as Map);
        if (type == 'observer_viewer') {
          _onViewerFrame(payload);
        } else if (type == 'observer_comments') {
          _commentUpdates.value++;
        } else if (type == 'observer_share_changed') {
          _shareChanged();
        } else if (write &&
            type == 'terminal_closed' &&
            payload['code'] == 'WRITE_REMOVED') {
          _readOnlyRestart();
        } else {
          await _terminal.handleFrame(type, payload);
        }
      },
      onStatus: (status) {
        if (!mounted || _ended || generation != _generation) return;
        if (write &&
            status == ConnectionStatus.connected &&
            _connection.localReadOnly == true) {
          _readOnlyRestart();
          return;
        }
        setState(() {
          _status = status;
          _failure = null;
        });
        if (status == ConnectionStatus.connected) {
          // A reconnect is no gesture: a Take control whose open the link
          // lost does not take the owner's terminal now.
          _terminal.takeover = false;
          unawaited(_terminal.reopen());
          unawaited(
            _connection.sendTerminalFrame('observer_viewer', {
              'agentId': widget.grant.agentId,
            }),
          );
        } else {
          _terminal.transportLost('Waiting for the owner to reconnect.');
        }
      },
    );
    _connection.onBinaryFrame = (bytes) async {
      if (generation != _generation) return;
      final frame = decodeTerminalLocal(bytes);
      if (frame != null && !_ended) await _terminal.handleBinary(frame);
    };
    if (widget.hasAccess) {
      unawaited(_connection.connect());
    } else {
      _ended = true;
      _failure = 'Sharing ended';
    }
  }

  void _onViewerFrame(Map<String, dynamic> payload) {
    if (!mounted || _ended) {
      appLog.warn(
        'share',
        'pane ${widget.pane.id} dropped viewer frame ${payload['state']} (mounted=$mounted ended=$_ended)',
      );
      return;
    }
    Uint8List? next;
    try {
      if (payload['data'] is String) {
        next = base64Decode(payload['data'] as String);
      }
    } on FormatException catch (error) {
      appLog.warn(
        'share',
        'pane ${widget.pane.id} viewer frame did not decode: $error',
      );
      return;
    }
    // On change only: live frames come 2–3 a second, and a line per frame
    // would bury the one that matters — the first, and every refusal.
    final state = '${payload['state']}';
    if (state != _lastViewerState) {
      _lastViewerState = state;
      appLog.debug(
        'share',
        'pane ${widget.pane.id} viewer $state bytes=${next?.length ?? 0}'
            '${payload['message'] != null ? ' · ${payload['message']}' : ''}',
      );
    }
    if (next != null && _image == null && !_viewerShown) {
      _viewerShown = true;
      widget.onUsage?.call(SharedAction.viewerShown);
    }
    setState(() {
      if (next != null) {
        if (_image == null && !_viewerChosen) _viewerSelected = true;
        _image = next;
      }
      _viewerMessage =
          payload['message'] as String? ??
          (payload['state'] == 'live' ? 'Live viewer' : 'Opening the viewer…');
    });
  }

  void _end(String reason) {
    if (!mounted || _ended) return;
    setState(() {
      _ended = true;
      _failure = reason;
      _image = null;
    });
    _terminal.transportLost(reason);
    unawaited(_connection.close());
  }

  // A stopped terminal is asked for again only while the pane can be seen.
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _watch.seen = onScreen;
  }

  @override
  void onScreenChanged(bool onScreen) => _watch.seen = onScreen;

  @override
  void didUpdateWidget(SharedHarnessPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!widget.hasAccess && !_ended) {
      _end('Sharing ended');
    } else if (widget.hasAccess &&
        (!oldWidget.hasAccess ||
            widget.grant.id != oldWidget.grant.id ||
            widget.grant.ownerPublicKey != oldWidget.grant.ownerPublicKey)) {
      _relayRead = false;
      _image = null;
      _restart();
    } else if (widget.grant.permission != oldWidget.grant.permission) {
      _relayRead = false;
      // Write the relay already removed is read here already.
      if (widget.hasAccess && _canWrite != _writing) _restart();
    }
  }

  /// A fresh connection and terminal for the grant as it stands now.
  void _restart() {
    _closeSession();
    _ended = false;
    _failure = null;
    _status = ConnectionStatus.connecting;
    _start();
  }

  /// The guest's daemon read this share again on the owner's word, and it is
  /// Can control now (#5035). The shares are read at once, and a pane the
  /// daemon answered read under a grant that still says write reopens as
  /// write now: the shares may say nothing new.
  void _shareChanged() {
    if (!mounted) return;
    _relayRead = false;
    widget.notifier.sharedHarnessChanged();
    if (_canWrite != _writing) setState(_restart);
  }

  /// The guest's daemon or the owner answered this write pane read only:
  /// today's read pane, on a fresh connection, once.
  void _readOnlyRestart() {
    if (!mounted) return;
    _relayRead = true;
    setState(_restart);
  }

  @override
  void dispose() {
    _closeSession();
    _commentUpdates.dispose();
    super.dispose();
  }

  void _closeSession() {
    unawaited(_connection.close());
    _watch.dispose();
    _terminal.dispose();
  }

  void _retry() {
    widget.onUsage?.call(SharedAction.retry);
    setState(_restart);
  }

  void _toggleComments() {
    if (!_commentsSelected) widget.onUsage?.call(SharedAction.commentsOpen);
    setState(() {
      _commentsSelected = !_commentsSelected;
      _commentsOpened = true;
    });
  }

  void _selectViewer(bool viewer) => setState(() {
    _viewerChosen = true;
    _viewerSelected = viewer;
  });

  String? get _detail {
    // The owner's name is another account's string: plain, one line.
    final owner = widget.pane.sharedOwnerName;
    final parts = [
      widget.grant.engine,
      if (owner != null) plainSharedText(owner),
    ].whereType<String>().where((part) => part.isNotEmpty);
    return parts.isEmpty ? null : parts.join(' · ');
  }

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    TerminalFontScope.watch(context);
    final status = SharedPaneStatus.of(
      ended: _ended,
      connected: _status == ConnectionStatus.connected,
      terminalStopped: _watch.stopped,
    );
    // The bar already says "Sharing ended"; the notice repeats nothing.
    final failure = _failure == status.label ? null : _failure;
    final notice = failure ?? status.notice;
    return LayoutBuilder(
      builder: (context, size) {
        final commentsBeside = size.maxWidth >= _commentsBesideWidth;
        final commentsWidth = commentsBeside
            ? 360.0.clamp(280.0, size.maxWidth * .45)
            : size.maxWidth;
        final besideComments = _commentsSelected && commentsBeside;
        final outputShown = !_commentsSelected || commentsBeside;
        final outputWidth =
            size.maxWidth - (besideComments ? commentsWidth : 0);
        final split = _hasViewer && outputWidth >= _splitWidth;
        return Column(
          children: [
            SharedHarnessBar(
              name: widget.grant.name,
              detail: _detail,
              status: status,
              commentsSelected: _commentsSelected,
              onToggleComments: _toggleComments,
              onClose: widget.onClose,
              viewerSelected: _hasViewer && !split ? _viewerSelected : null,
              onSelectViewer: _selectViewer,
              onRetry: _ended && widget.hasAccess ? _retry : null,
              onRemove: _ended && !widget.hasAccess ? widget.onClose : null,
              viewOnly: !_writing,
            ),
            if (notice != null) SharedHarnessNotice(notice),
            Expanded(
              child: Stack(
                children: [
                  Positioned.fill(
                    right: besideComments ? commentsWidth : 0,
                    // Muted as well as hidden: Offstage mutes nothing, and a
                    // band hidden under Comments is not one the window's
                    // corner makes way for.
                    child: Offstage(
                      offstage: !outputShown,
                      child: TickerMode(
                        enabled: outputShown,
                        child: _output(split, outputShown),
                      ),
                    ),
                  ),
                  if (_commentsOpened)
                    Positioned(
                      top: 0,
                      bottom: 0,
                      right: 0,
                      width: commentsWidth,
                      child: Offstage(
                        offstage: !_commentsSelected,
                        child: _comments(),
                      ),
                    ),
                ],
              ),
            ),
          ],
        );
      },
    );
  }

  Widget _output(bool split, bool onScreen) {
    final output = _terminalAndViewer(split);
    final drop = widget.fileDrop;
    return _writing && drop != null
        ? drop(_terminal, onScreen, output)
        : output;
  }

  Widget _terminalAndViewer(bool split) => LayoutBuilder(
    builder: (context, constraints) {
      final terminal = TerminalPanel(
        notifier: widget.notifier,
        session: _terminal,
        focused: widget.notifier.isPaneFocused(widget.pane.id),
        visible: widget.visible,
        hiddenAtShownSize: widget.hiddenAtShownSize,
        showHeader: false,
        readOnly: !_writing,
        sharedGuest: _writing,
        viewportSize: constraints.biggest,
      );
      if (!_hasViewer) return terminal;
      final viewer = SharedViewerView(
        name: widget.grant.name,
        image: _image,
        message: _viewerMessage,
        ended: _ended,
      );
      if (!split) {
        // The terminal behind the viewer is muted too, as under Comments.
        return IndexedStack(
          index: _viewerSelected ? 1 : 0,
          children: [
            TickerMode(enabled: !_viewerSelected, child: terminal),
            viewer,
          ],
        );
      }
      return Row(
        children: [
          Expanded(flex: 5, child: terminal),
          VerticalDivider(width: 1, color: grid.AppPalette.divider),
          Expanded(flex: 4, child: viewer),
        ],
      );
    },
  );

  Widget _comments() => DecoratedBox(
    decoration: BoxDecoration(
      color: grid.AppPalette.windowBg,
      border: Border(left: BorderSide(color: grid.AppPalette.divider)),
    ),
    child: HarnessComments(
      updates: _commentUpdates,
      onSignIn: widget.onSignIn,
      manage: (action, payload) async {
        final answer = await _connection.request(
          'observer_$action',
          payload: {'agentId': widget.grant.agentId, ...payload},
        );
        if (action == 'comment_post') {
          widget.onUsage?.call(SharedAction.commentPost);
        }
        return answer;
      },
    ),
  );
}
