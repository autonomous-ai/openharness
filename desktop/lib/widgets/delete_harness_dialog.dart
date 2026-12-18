import 'dart:async';

import 'package:flutter/material.dart';

import '../shortcuts/app_keymap.dart';
import '../state/app_state.dart';
import '../shared/theme/app_theme.dart' as grid;
import 'desktop_chrome.dart';
import 'desktop_prompt_surface.dart';
import 'engine_identity.dart' show isTerminalEngine;
import 'box_chrome.dart' show BoxAnnouncer;
import 'close_children_dialog.dart';
import 'terminal_prompt.dart';

/// Delete Harness: a harness gone for good, with its saved conversation when
/// the daemon can prove that safe ([AppNotifier.purgeAgent]); a conversation it
/// keeps leaves the dialog open on `Deleted.` and why. Stop keeps the
/// conversation to reopen; this is how a harness leaves Open Harness. Running
/// or stopped alike. A running harness that started others warns first
/// (#5704); this prompt still follows, as it erases the conversation. [hold]
/// holds the screen for the prompts only, once the count is in.
Future<void> confirmDeleteHarness(
  BuildContext context,
  AppNotifier notifier,
  String machineId,
  String agentId,
  String name, {
  AppKeymap? keymap,
  PromptHold? hold,
}) async {
  final agent = notifier
      .stateOf(machineId)
      ?.agents
      .where((agent) => agent.id == agentId)
      .firstOrNull;
  final warning = agent == null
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
      builder: (_) => _DeleteHarnessPrompt(
        notifier: notifier,
        machineId: machineId,
        agentId: agentId,
        name: name,
        notKept: warned.notKept,
      ),
    );
  }

  await (hold == null ? prompts() : hold(prompts));
}

class _DeleteHarnessPrompt extends StatefulWidget {
  const _DeleteHarnessPrompt({
    required this.notifier,
    required this.machineId,
    required this.agentId,
    required this.name,
    required this.notKept,
  });
  final AppNotifier notifier;
  final String machineId, agentId, name;

  /// The other computers that did not keep its harnesses, said after the
  /// delete beside what it kept.
  final List<String> notKept;
  @override
  State<_DeleteHarnessPrompt> createState() => _DeleteHarnessPromptState();
}

class _DeleteHarnessPromptState extends State<_DeleteHarnessPrompt> {
  final _cancel = FocusNode(debugLabel: 'Cancel delete');
  final _promptFocus = FocusNode(debugLabel: 'Pending delete');
  final _body = ScrollController();
  final _announcer = BoxAnnouncer();
  bool _deleting = false;
  String? _error;
  // Set once deleted with something kept, here or as harnesses another
  // computer did not keep: the dialog stays to say what.
  String? _kept;

  @override
  void initState() {
    super.initState();
    _focusCancel();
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

  Future<void> _delete() async {
    if (_deleting) return;
    _promptFocus.requestFocus();
    setState(() {
      _deleting = true;
      _error = null;
    });
    PurgeOutcome outcome;
    try {
      outcome = await widget.notifier.purgeAgent(
        widget.machineId,
        widget.agentId,
      );
    } catch (_) {
      outcome = (error: 'Could not delete the harness. Try again.', kept: []);
    }
    if (!mounted) return;
    final error = outcome.error;
    final said = [...outcome.kept, ...widget.notKept];
    if (error == null && said.isEmpty) {
      Navigator.pop(context);
      return;
    }
    final kept = error == null ? 'Deleted. ${said.join(' ')}' : null;
    setState(() {
      _deleting = false;
      _error = error;
      _kept = kept;
    });
    _announcer.row(context, error ?? kept);
    _focusCancel();
  }

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final danger = Theme.of(context).colorScheme.error;
    final done = _kept != null;
    final terminal = isTerminalEngine(
      widget.notifier
          .stateOf(widget.machineId)
          ?.agents
          .where((agent) => agent.id == widget.agentId)
          .firstOrNull
          ?.engine,
    );
    final closeLabel = _deleting || done ? 'Close' : 'Cancel';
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
              Text('Delete Harness', style: DesktopChrome.heading()),
              const SizedBox(height: DesktopChrome.groupGap),
              Text(
                widget.name,
                style: DesktopChrome.text(size: 14, medium: true),
              ),
              if (widget.notifier.stateOf(widget.machineId)?.machine.displayName
                  case final machine?) ...[
                const SizedBox(height: 4),
                Text(machine, style: DesktopChrome.metadata()),
              ],
              const SizedBox(height: DesktopChrome.groupGap),
              // Only a stopped terminal gets here, and it keeps no
              // conversation: neither line about one is true for it.
              if (terminal)
                Text(
                  'Delete this terminal? It cannot be opened again. Project files are kept.',
                  style: DesktopChrome.text(size: 13),
                )
              else ...[
                Text(
                  'Delete this harness and its saved conversation? It stops if '
                  'running, and it cannot be opened again. Project files are kept, '
                  'and so is a conversation Harness cannot safely erase.',
                  style: DesktopChrome.text(size: 13),
                ),
                const SizedBox(height: 8),
                Text(
                  'To keep the conversation to reopen later, use Stop Harness instead.',
                  style: DesktopChrome.text(
                    size: 13,
                    color: DesktopChrome.muted,
                  ),
                ),
              ],
            ],
          ),
        ),
        footer: _error != null || _deleting || done
            ? Semantics(
                liveRegion: true,
                child: DesktopPromptMessage(
                  _error ?? _kept ?? 'Deleting…',
                  color: _error == null ? DesktopChrome.muted : danger,
                ),
              )
            : null,
        actions: [
          Tooltip(
            message:
                '$closeLabel · ${terminalPromptHint(context, 'picker.cancel', 'esc')}',
            child: TextButton(
              focusNode: _deleting ? null : _cancel,
              onPressed: _close,
              child: Text(closeLabel),
            ),
          ),
          if (!_deleting && !done)
            Tooltip(
              message:
                  'Delete · ${terminalPromptHint(context, 'picker.accept', 'enter')}',
              child: FilledButton(
                key: const Key('agent-delete-confirm'),
                onPressed: () => unawaited(_delete()),
                style: grid.dangerButtonStyle(),
                child: const Text('Delete'),
              ),
            ),
        ],
      ),
    );
  }
}
