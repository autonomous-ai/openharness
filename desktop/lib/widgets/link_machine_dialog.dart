import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../auth/cli_link.dart';
import '../shared/widgets/app_dialog.dart';
import '../shortcuts/app_keymap.dart';
import '../shortcuts/keymap.dart';
import '../shortcuts/keymap_commands.dart' show describeKeyBinding;
import '../state/app_state.dart';
import '../shared/theme/app_theme.dart' as grid;
import 'desktop_chrome.dart';
import 'desktop_prompt_surface.dart';

import 'box_chrome.dart';

/// The machines this computer linked to, each with its Unlink.
Future<void> showLinkMachineDialog(BuildContext context, AppNotifier notifier) {
  final keymap = KeymapTheme.of(context, listen: false);
  return showAppDialog<void>(
    context: context,
    transitionDuration: Duration.zero,
    veilBlur: 0,
    builder: (_) {
      final dialog = _LinkMachineDialog(notifier: notifier);
      return keymap == null
          ? dialog
          : KeymapProvider(keymap: keymap, child: dialog);
    },
  );
}

enum _Page { links, unlink }

class _LinkMachineDialog extends StatefulWidget {
  const _LinkMachineDialog({required this.notifier});
  final AppNotifier notifier;
  @override
  State<_LinkMachineDialog> createState() => _LinkMachineDialogState();
}

class _LinkMachineDialogState extends State<_LinkMachineDialog> {
  AppNotifier get app => widget.notifier;
  final _actionFocus = FocusNode(debugLabel: 'Links prompt action');
  final _announcer = BoxAnnouncer();
  _Page _page = _Page.links;
  LinkedMachine? _unlinkTarget;
  bool _busy = false;
  String? _message;
  bool _error = false;

  bool get _mac => Theme.of(context).platform == TargetPlatform.macOS;

  @override
  void initState() {
    super.initState();
    // After the first frame: the refresh notifies the app, which must not happen mid-build.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) unawaited(app.refreshLinkedMachines());
    });
    _focus();
  }

  @override
  void dispose() {
    _actionFocus.dispose();
    super.dispose();
  }

  void _focus() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || ModalRoute.of(context)?.isCurrent == false) return;
      _actionFocus.requestFocus();
    });
  }

  void _say(String? message, {bool error = false}) {
    setState(() {
      _message = message;
      _error = error;
    });
    _announcer.row(context, message);
  }

  void _askUnlink(LinkedMachine machine) {
    setState(() {
      _page = _Page.unlink;
      _unlinkTarget = machine;
      _message = null;
    });
    _focus();
  }

  Future<void> _unlink() async {
    final machine = _unlinkTarget;
    if (_busy || machine == null) return;
    setState(() {
      _busy = true;
      _message = null;
    });
    final error = await app.unlinkMachine(machine.machineId);
    if (!mounted) return;
    setState(() {
      _busy = false;
      if (error == null) _page = _Page.links;
    });
    final refreshError = app.linkedMachinesError;
    _say(
      error ??
          '${_name(machine)} unlinked.${refreshError == null ? '' : ' $refreshError'}',
      error: error != null || refreshError != null,
    );
    _focus();
  }

  String _name(LinkedMachine machine) =>
      app.stateOf(machine.machineId)?.machine.displayName ?? machine.machineId;

  void _back() {
    if (_busy || _page == _Page.links) {
      Navigator.of(context).pop();
      return;
    }
    setState(() {
      _message = null;
      _page = _Page.links;
    });
    _focus();
  }

  void _accept() {
    if (FocusManager.instance.primaryFocus?.context case final target?) {
      Actions.maybeInvoke(target, const ActivateIntent());
    }
  }

  void _refresh() {
    if (_busy || _page != _Page.links || app.linkedMachinesLoading) return;
    _say(null);
    unawaited(app.refreshLinkedMachines());
  }

  String _hint(String command, String fallback) {
    final map = KeymapTheme.of(context);
    if (map == null) return fallback;
    final bindings = map
        .bindings(command, context: KeymapContext.picker)
        .toList();
    final binding =
        bindings.where((b) => b.custom).firstOrNull ??
        (command == 'picker.refresh' && !_mac
            ? bindings
                  .where((b) => b.keys.length == 1 && b.keys.first.control)
                  .firstOrNull
            : null) ??
        bindings.firstOrNull;
    return binding == null ? 'click' : describeKeyBinding(binding);
  }

  Widget _keys(Widget child) {
    if (KeymapTheme.of(context) == null) return child;
    return KeymapRegion(
      contextKind: KeymapContext.picker,
      actions: {
        'picker.accept': _accept,
        'picker.add_here': _accept,
        'picker.cancel': _back,
        'picker.refresh': _refresh,
        'picker.next': () => FocusManager.instance.primaryFocus?.nextFocus(),
        'picker.previous': () =>
            FocusManager.instance.primaryFocus?.previousFocus(),
        'picker.complete': () =>
            FocusManager.instance.primaryFocus?.nextFocus(),
        'picker.complete_back': () =>
            FocusManager.instance.primaryFocus?.previousFocus(),
      },
      child: Actions(
        actions: {
          DismissIntent: CallbackAction<DismissIntent>(onInvoke: (_) => null),
        },
        child: child,
      ),
    );
  }

  KeyEventResult _key(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent && event is! KeyRepeatEvent) {
      return KeyEventResult.ignored;
    }
    final keyboard = HardwareKeyboard.instance;
    if (KeymapTheme.of(context, listen: false) != null) {
      return KeyEventResult.ignored;
    }
    if (keyboard.isAltPressed || keyboard.isShiftPressed) {
      return KeyEventResult.ignored;
    }
    if (keyboard.isMetaPressed || keyboard.isControlPressed) {
      if (event.logicalKey == LogicalKeyboardKey.keyR &&
          (_mac ? keyboard.isMetaPressed : keyboard.isControlPressed)) {
        _refresh();
        return KeyEventResult.handled;
      }
      if (keyboard.isControlPressed &&
          event.logicalKey == LogicalKeyboardKey.keyC) {
        _back();
        return KeyEventResult.handled;
      }
      return KeyEventResult.ignored;
    }
    if (event.logicalKey == LogicalKeyboardKey.escape) {
      _back();
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  Widget _button(
    String label,
    VoidCallback? action, {
    Key? key,
    bool first = false,
    bool danger = false,
  }) {
    if (danger) {
      return FilledButton(
        key: key,
        focusNode: first ? _actionFocus : null,
        onPressed: action,
        style: danger ? grid.dangerButtonStyle() : null,
        child: Text(label),
      );
    }
    return TextButton(
      key: key,
      focusNode: first ? _actionFocus : null,
      onPressed: action,
      child: Text(label),
    );
  }

  List<Widget> _linksBody() => [
    Text(
      'Machines this computer can connect to.',
      style: DesktopChrome.text(color: DesktopChrome.muted),
    ),
    const SizedBox(height: 8),
    Align(
      alignment: Alignment.centerLeft,
      child: _button('Refresh links', _refresh, first: true),
    ),
    if (app.linkedMachinesLoading && app.linkedMachines.isEmpty)
      Text('Loading linked machines…', style: DesktopChrome.metadata())
    else if (app.linkedMachines.isEmpty && app.linkedMachinesError == null)
      Text('No machines linked yet.', style: DesktopChrome.metadata()),
    for (final machine in app.linkedMachines)
      Padding(
        padding: const EdgeInsets.only(top: 12, bottom: 4),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(_name(machine), style: DesktopChrome.text()),
            SelectableText(
              machine.fingerprint,
              style: grid.AppType.mono(color: DesktopChrome.muted),
            ),
            Text('Linked ${machine.linkedAt}', style: DesktopChrome.metadata()),
            _button(
              app.unlinkingMachine(machine.machineId)
                  ? 'Unlinking…'
                  : 'Unlink…',
              app.unlinkingMachine(machine.machineId)
                  ? null
                  : () => _askUnlink(machine),
              key: ValueKey('unlink-${machine.machineId}'),
            ),
          ],
        ),
      ),
  ];

  List<Widget> _confirmationBody() => [
    Text(
      'Remove this computer’s saved link to ${_name(_unlinkTarget!)}? A new connection will need that machine’s password.',
      style: DesktopChrome.text(color: DesktopChrome.muted),
    ),
  ];

  List<Widget> _dialogActions() {
    if (_busy) {
      return [TextButton(onPressed: _back, child: const Text('Close'))];
    }
    if (_page == _Page.unlink) {
      return [
        _button('Cancel', _back, first: true),
        _button(
          'Unlink',
          () => unawaited(_unlink()),
          danger: true,
          key: const Key('remote-password-unlink-confirm-button'),
        ),
      ];
    }
    final close = _page == _Page.links;
    return [
      Tooltip(
        message:
            '${close ? 'Close' : 'Back'} · ${_hint('picker.cancel', 'esc')}',
        child: TextButton(
          onPressed: _back,
          child: Text(close ? 'Close' : 'Back'),
        ),
      ),
    ];
  }

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    return ListenableBuilder(
      listenable: app,
      builder: (context, _) {
        final message = _busy
            ? 'Unlinking machine…'
            : _message ??
                  (_page == _Page.links ? app.linkedMachinesError : null);
        final isError =
            !_busy &&
            (_error || _page == _Page.links && app.linkedMachinesError != null);
        return _keys(
          Focus(
            skipTraversal: true,
            autofocus: true,
            onKeyEvent: _key,
            child: DesktopPromptSurface(
              width: 480,
              body: DesktopPromptScrollBody(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Semantics(
                      header: true,
                      child: Text(switch (_page) {
                        _Page.links => 'Links from this computer',
                        _Page.unlink => 'Unlink machine',
                      }, style: DesktopChrome.heading()),
                    ),
                    const SizedBox(height: 16),
                    ...switch (_page) {
                      _Page.links => _linksBody(),
                      _Page.unlink => _confirmationBody(),
                    },
                  ],
                ),
              ),
              footer: message == null
                  ? null
                  : Semantics(
                      liveRegion: true,
                      child: SelectableText(
                        message,
                        minLines: 1,
                        maxLines: 3,
                        style: DesktopChrome.control(
                          color: isError
                              ? Theme.of(context).colorScheme.error
                              : DesktopChrome.muted,
                        ),
                      ),
                    ),
              actions: _dialogActions(),
            ),
          ),
        );
      },
    );
  }
}
