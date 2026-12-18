import 'dart:async';

import 'package:flutter/material.dart';

import '../core/models.dart';
import '../shortcuts/app_keymap.dart';
import '../state/app_state.dart';
import '../shared/theme/app_theme.dart' as grid;
import 'desktop_chrome.dart';
import 'desktop_prompt_surface.dart';
import 'box_chrome.dart' show BoxAnnouncer;
import 'close_children_dialog.dart';
import 'engine_identity.dart';
import 'terminal_prompt.dart';

/// Explicit Stop ends the running process across its views.
/// Requests remain with the model if this prompt is dismissed.
/// A harness that started others warns first (#5704); its choice stands for
/// Stop's confirmation, so the prompt then opens already stopping. [hold]
/// holds the screen for the prompts only, once the count is in.
Future<void> confirmDeleteAgent(
  BuildContext context,
  AppNotifier notifier,
  String machineId,
  String agentId,
  String name, {
  String? engine,
  AppKeymap? keymap,
  PromptHold? hold,
}) async {
  final agent = notifier
      .stateOf(machineId)
      ?.agents
      .where((agent) => agent.id == agentId)
      .firstOrNull;
  // A stop already under way was warned about when it started.
  final warning =
      agent == null || notifier.pendingAgentStop(machineId, agentId) != null
      ? null
      : await askChildrenWarning(notifier, [(machineId, agent)]);
  if (!context.mounted) return;
  Future<void> prompts() async {
    final warned = warning == null
        ? const CloseChildrenResult(CloseChildren.none)
        : await showChildrenWarning(
            context,
            notifier,
            warning,
            keymap: keymap,
          );
    if (warned.choice == CloseChildren.cancel || !context.mounted) return;
    await showTerminalPrompt<void>(
      context,
      keymap: keymap,
      builder: (_) => _StopAgentPrompt(
        notifier: notifier,
        machineId: machineId,
        agentId: agentId,
        name: name,
        terminal: isTerminalEngine(engine),
        confirmed: warned.choice != CloseChildren.none,
        notKept: warned.notKept,
      ),
    );
  }

  await (hold == null ? prompts() : hold(prompts));
}

class _StopAgentPrompt extends StatefulWidget {
  const _StopAgentPrompt({
    required this.notifier,
    required this.machineId,
    required this.agentId,
    required this.name,
    required this.terminal,
    required this.confirmed,
    required this.notKept,
  });
  final AppNotifier notifier;
  final String machineId, agentId, name;
  final bool terminal;

  /// The warning's choice stood for this prompt's Stop.
  final bool confirmed;

  /// The other computers that did not keep its harnesses, said after the stop.
  final List<String> notKept;
  @override
  State<_StopAgentPrompt> createState() => _StopAgentPromptState();
}

class _StopAgentPromptState extends State<_StopAgentPrompt> {
  Agent? get _agent => widget.notifier
      .stateOf(widget.machineId)
      ?.agents
      .where((agent) => agent.id == widget.agentId)
      .firstOrNull;
  AgentCloud? get _cloud => _agent?.cloud;
  String? get _engine => _agent?.engine;

  final _cancel = FocusNode(debugLabel: 'Cancel stop');
  final _promptFocus = FocusNode(debugLabel: 'Pending stop');
  final _body = ScrollController();
  final _announcer = BoxAnnouncer();
  late final Future<String?> Function() _requestStop;
  bool _stopping = false;
  String? _error;
  // Set once stopped with harnesses another computer did not keep: the
  // dialog stays to say which.
  String? _notKept;

  @override
  void initState() {
    super.initState();
    _requestStop = widget.notifier.prepareAgentStop(
      widget.machineId,
      widget.agentId,
    );
    final pending = widget.notifier.pendingAgentStop(
      widget.machineId,
      widget.agentId,
    );
    if (pending != null || widget.confirmed) {
      _stopping = true;
      unawaited(_finish(pending ?? _requestStop()));
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _stopping) _promptFocus.requestFocus();
      });
    } else {
      _focusCancel();
    }
  }

  void _focusCancel() => WidgetsBinding.instance.addPostFrameCallback((_) {
    if (mounted && ModalRoute.of(context)?.isCurrent != false) {
      _cancel.requestFocus();
    }
  });

  @override
  void dispose() {
    _cancel.dispose();
    _promptFocus.dispose();
    _body.dispose();
    super.dispose();
  }

  void _close() => Navigator.pop(context);

  void _page(int direction) {
    if (!_body.hasClients) return;
    final position = _body.position;
    _body.jumpTo(
      (position.pixels + direction * position.viewportDimension * .8).clamp(
        position.minScrollExtent,
        position.maxScrollExtent,
      ),
    );
  }

  void _stop() {
    if (_stopping) return;
    // The Stop button is removed while pending; keep Escape and custom keys
    // in the prompt instead of letting focus fall back to the terminal.
    _promptFocus.requestFocus();
    setState(() {
      _stopping = true;
      _error = null;
    });
    unawaited(_finish(_requestStop()));
  }

  Future<void> _finish(Future<String?> request) async {
    String? error;
    try {
      error = await request;
    } catch (_) {
      error = 'Could not stop the harness. Try again.';
    }
    if (!mounted) return;
    if (error == null && widget.notKept.isEmpty) {
      Navigator.pop(context);
      return;
    }
    final notKept = error == null ? widget.notKept.join(' ') : null;
    setState(() {
      _stopping = false;
      _error = error;
      _notKept = notKept;
    });
    _announcer.row(context, error ?? notKept);
    _focusCancel();
  }

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final danger = Theme.of(context).colorScheme.error;
    final done = _notKept != null;
    final closeLabel = _stopping || done ? 'Close' : 'Cancel';
    return TerminalPromptKeys(
      focusNode: _promptFocus,
      cancel: _close,
      pageDown: () => _page(1),
      pageUp: () => _page(-1),
      child: DesktopPromptSurface(
        body: DesktopPromptScrollBody(
          controller: _body,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                widget.terminal ? 'Stop Terminal' : 'Stop Harness',
                style: DesktopChrome.heading(),
              ),
              const SizedBox(height: DesktopChrome.groupGap),
              Text(
                widget.name,
                style: DesktopChrome.text(size: 14, medium: true),
              ),
              if (_cloud?.place ??
                      widget.notifier
                          .stateOf(widget.machineId)
                          ?.machine
                          .displayName
                  case final machine?) ...[
                const SizedBox(height: 4),
                Text(machine, style: DesktopChrome.metadata()),
              ],
              const SizedBox(height: DesktopChrome.groupGap),
              Text(
                widget.terminal
                    ? 'End this shell and anything running in it? Files are kept.'
                    // A cloud agent stops where its maker lets it: Devin Cloud
                    // and Cursor Cloud sleep; Fo keeps working on its own.
                    : _cloud != null
                    ? (_engine == 'fo'
                          ? 'Stop following this harness here? Fo keeps working on its own, and its conversation is kept.'
                          : 'Stop this harness? Its session goes to sleep and stops spending; its conversation is kept, and a message wakes it.')
                    : 'Stop this harness? Project files and saved conversation history are kept.',
                style: DesktopChrome.text(size: 13),
              ),
              const SizedBox(height: 8),
              Text(
                'Its panes close across tabs. Switching tabs keeps it running.',
                style: DesktopChrome.text(size: 13, color: DesktopChrome.muted),
              ),
              if (_stopping) ...[
                const SizedBox(height: 12),
                Text(
                  'Stopping continues if you close this dialog.',
                  style: DesktopChrome.text(
                    size: 13,
                    color: DesktopChrome.muted,
                  ),
                ),
              ],
            ],
          ),
        ),
        footer: _error != null || _stopping || done
            ? Semantics(
                liveRegion: true,
                child: DesktopPromptMessage(
                  _error ?? _notKept ?? 'Stopping…',
                  color: _error == null ? DesktopChrome.muted : danger,
                ),
              )
            : null,
        actions: [
          Tooltip(
            message:
                '$closeLabel · ${terminalPromptHint(context, 'picker.cancel', 'esc')}',
            child: TextButton(
              focusNode: _stopping ? null : _cancel,
              onPressed: _close,
              child: Text(closeLabel),
            ),
          ),
          if (!_stopping && !done)
            Tooltip(
              message:
                  'Stop · ${terminalPromptHint(context, 'picker.accept', 'enter')}',
              child: FilledButton(
                key: const Key('agent-stop-confirm'),
                onPressed: _stop,
                style: grid.dangerButtonStyle(),
                child: const Text('Stop'),
              ),
            ),
        ],
      ),
    );
  }
}
