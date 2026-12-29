import 'dart:async';
import 'dart:math' as math;

import 'package:harness/shared/theme/app_icons.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../shared/theme/app_theme.dart' as grid;
import '../state/app_state.dart';
import '../state/harness_activity.dart';
import '../state/notification_inbox.dart';
import 'desktop_chrome.dart';
import 'pane_menu.dart';

/// The bell's inbox, a titlebar dropdown ([showPaneMenu]): an overlay with no
/// veil, so a click outside closes it and lands where it was aimed, and it
/// never holds the titlebar.
Future<void> showNotificationInbox(
  BuildContext context, {
  required AppNotifier app,
  required Future<bool> Function(InboxNotification) onOpen,
  double topInset = 0,
  void Function(void Function() close)? onOpened,
  bool Function(Offset position)? ownsPointer,
}) {
  // A harness the list opened keeps the keyboard it was given; only a list
  // closed without a result gives it back to whoever had it.
  var restoreFocus = true;
  return showPaneMenu<void>(
    context: context,
    position: RelativeRect.fromLTRB(0, topInset + 16, 16, 0),
    minWidth: NotificationInbox.width,
    maxWidth: NotificationInbox.width,
    focusFirst: false,
    onOpen: onOpened == null ? null : (_, close) => onOpened(close),
    ownsPointer: ownsPointer,
    shouldRestoreFocus: () => restoreFocus,
    body: (close) => NotificationInbox(
      app: app,
      onOpen: (row) async {
        final opened = await onOpen(row);
        if (opened) restoreFocus = false;
        return opened;
      },
      onClose: () => close(null),
    ),
  );
}

/// The existing unread notifications in a quiet, live list beside the bell.
class NotificationInbox extends StatefulWidget {
  const NotificationInbox({
    super.key,
    required this.app,
    required this.onOpen,
    required this.onClose,
  });

  final AppNotifier app;
  final Future<bool> Function(InboxNotification) onOpen;
  final VoidCallback onClose;

  static const width = 440.0;

  @override
  State<NotificationInbox> createState() => _NotificationInboxState();
}

class _NotificationInboxState extends State<NotificationInbox> {
  final _scroll = ScrollController();
  final _focus = FocusNode(debugLabel: 'Notifications');
  List<InboxNotification> _rows = [];

  /// Each row's read token as it was last drawn ([_markRead]).
  Map<String, String?> _shown = {};
  String? _selected, _opening, _error;

  @override
  void initState() {
    super.initState();
    _refresh();
    widget.app.addListener(_changed);
    widget.app.agentUnread.addListener(_changed);
    // An account's name can come after its agent's frame.
    widget.app.accounts.addListener(_changed);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _focus.requestFocus();
    });
  }

  void _refresh() {
    final next = {for (final row in notificationInbox(widget.app)) row.id: row};
    // Keep the list under the pointer still. New notifications append while
    // the popup is open; selection follows identity rather than an index.
    _rows = [for (final row in _rows) ?next.remove(row.id), ...next.values];
    if (!_rows.any((row) => row.id == _selected)) _selected = null;
    // A failure belongs to the rows it was shown under: once they are all
    // gone, a new one does not arrive under it.
    if (_rows.isEmpty) _error = null;
  }

  void _changed() {
    if (mounted) setState(_refresh);
  }

  /// Reads every row as it was shown, as the menu bar's Mark all read did
  /// before the Desktop had none (#5341): a newer result, or a new row, that
  /// arrived since stays unread, and a pending question stays pending
  /// ([AppNotifier.readAgentNotification]).
  void _markRead() {
    final shown = _shown;
    for (final row in [..._rows]) {
      // A row not drawn yet is not read: its token being null would read it
      // unchecked (a question's drawn token is null too, so the key decides).
      if (!shown.containsKey(row.id)) continue;
      widget.app.readAgentNotification(
        row.machineId,
        row.agentId,
        readToken: shown[row.id],
      );
    }
  }

  void _move(int delta) {
    if (_rows.isEmpty || _opening != null) return;
    final current = _rows.indexWhere((row) => row.id == _selected);
    final index = current < 0
        ? (delta > 0 ? 0 : _rows.length - 1)
        : (current + delta).clamp(0, _rows.length - 1);
    setState(() => _selected = _rows[index].id);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_scroll.hasClients) return;
      final extent = _rowExtent;
      final top = 8 + index * extent;
      final bottom = top + extent;
      final viewport = _scroll.position.viewportDimension;
      final offset = top < _scroll.offset
          ? top
          : bottom > _scroll.offset + viewport
          ? bottom - viewport
          : _scroll.offset;
      _scroll.jumpTo(offset.clamp(0.0, _scroll.position.maxScrollExtent));
    });
  }

  Future<void> _open(InboxNotification row) async {
    if (_opening != null) return;
    final current = notificationInbox(widget.app)
        .where((item) => item.id == row.id)
        .firstOrNull;
    if (current == null || current.unavailable != null) return;
    setState(() {
      _opening = row.id;
      _error = null;
    });
    try {
      final opened = await widget.onOpen(current);
      if (!mounted) return;
      if (opened) {
        widget.onClose();
      } else {
        setState(() => _error = 'Could not open this harness. Try again.');
      }
    } catch (_) {
      if (mounted) {
        setState(() => _error = 'Could not open this harness. Try again.');
      }
    } finally {
      if (mounted) setState(() => _opening = null);
    }
  }

  @override
  void dispose() {
    widget.app.removeListener(_changed);
    widget.app.agentUnread.removeListener(_changed);
    widget.app.accounts.removeListener(_changed);
    _scroll.dispose();
    _focus.dispose();
    super.dispose();
  }

  double _lineHeight(TextStyle? style) => _lineSize('Ag', style).height;

  Size _lineSize(String text, TextStyle? style) {
    final painter = TextPainter(
      text: TextSpan(text: text, style: style),
      textDirection: Directionality.of(context),
      textScaler: MediaQuery.textScalerOf(context),
      maxLines: 1,
    )..layout();
    final size = Size(
      painter.width.ceilToDouble(),
      painter.height.ceilToDouble(),
    );
    painter.dispose();
    return size;
  }

  double get _rowExtent =>
      _lineHeight(DesktopChrome.control(medium: true)) +
      _lineHeight(DesktopChrome.metadata()) +
      28;

  Color _statusColor(HarnessActivity activity) => switch (activity) {
    HarnessActivity.needsInput ||
    HarnessActivity.starting => grid.AppPalette.warn,
    HarnessActivity.failed => Theme.of(context).colorScheme.error,
    HarnessActivity.done => grid.AppPalette.online,
    _ => DesktopChrome.muted,
  };

  KeyEventResult _onKey(FocusNode node, KeyEvent event) {
    if (!node.hasPrimaryFocus ||
        event is! KeyDownEvent ||
        HardwareKeyboard.instance.isMetaPressed ||
        HardwareKeyboard.instance.isControlPressed ||
        HardwareKeyboard.instance.isAltPressed) {
      return KeyEventResult.ignored;
    }
    if (event.logicalKey == LogicalKeyboardKey.arrowDown ||
        event.logicalKey == LogicalKeyboardKey.arrowUp) {
      _move(event.logicalKey == LogicalKeyboardKey.arrowDown ? 1 : -1);
      return KeyEventResult.handled;
    }
    if (event.logicalKey == LogicalKeyboardKey.enter ||
        event.logicalKey == LogicalKeyboardKey.numpadEnter) {
      final row = _rows.where((row) => row.id == _selected).firstOrNull;
      if (row != null) unawaited(_open(row));
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    // What the person sees: Mark read reads these, not a result that arrived
    // before the next frame.
    _shown = {
      for (final row in _rows)
        row.id: widget.app.agentUnread.readTokenFor(row.machineId, row.agentId),
    };
    // The pane menu's surface draws the one rim; Escape is its too.
    return DesktopChrome(
      child: SizedBox(
        key: const ValueKey('notification-inbox'),
        width: NotificationInbox.width,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxHeight: 520),
          child: Semantics(
            scopesRoute: true,
            namesRoute: true,
            explicitChildNodes: true,
            label: 'Notifications',
            child: Focus(
              focusNode: _focus,
              autofocus: true,
              onKeyEvent: _onKey,
              child: ListenableBuilder(
                listenable: _focus,
                builder: (context, _) => Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _header(),
                    // An empty list shows nothing: the heading and its close.
                    if (_rows.isNotEmpty) ...[
                      Divider(height: 1, color: DesktopChrome.rim),
                      Flexible(
                        child: ListView.builder(
                          controller: _scroll,
                          shrinkWrap: true,
                          itemCount: _rows.length,
                          padding: const EdgeInsets.all(8),
                          itemExtent: _rowExtent,
                          itemBuilder: (context, index) =>
                              _notificationRow(_rows[index]),
                        ),
                      ),
                      if (_error != null)
                        Padding(
                          padding: const EdgeInsets.fromLTRB(20, 4, 20, 16),
                          child: Semantics(
                            liveRegion: true,
                            child: Text(
                              _error!,
                              style: DesktopChrome.control(
                                color: Theme.of(context).colorScheme.error,
                              ),
                            ),
                          ),
                        ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _header() => Padding(
    padding: const EdgeInsets.fromLTRB(20, 12, 12, 12),
    child: Row(
      children: [
        Expanded(
          child: Semantics(
            header: true,
            label: 'Notifications, ${_rows.isEmpty ? 'none' : _rows.length}',
            excludeSemantics: true,
            child: Row(
              children: [
                Flexible(
                  child: Text(
                    'Notifications',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: DesktopChrome.heading(),
                  ),
                ),
                if (_rows.isNotEmpty) ...[
                  const SizedBox(width: 8),
                  Text('${_rows.length}', style: DesktopChrome.metadata()),
                ],
              ],
            ),
          ),
        ),
        if (_rows.isNotEmpty) ...[
          const SizedBox(width: 8),
          DesktopPill(
            key: const ValueKey('notification-inbox-mark-read'),
            label: 'Mark read',
            quiet: true,
            compact: true,
            onPressed: _markRead,
          ),
        ],
        const SizedBox(width: 12),
        IconButton(
          key: const ValueKey('notification-inbox-close'),
          tooltip: 'Close notifications',
          onPressed: widget.onClose,
          icon: const Icon(AppIcons.close, size: 18),
          constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
          padding: const EdgeInsets.all(6),
        ),
      ],
    ),
  );

  /// How many whole lines an entry's tooltip has room for in a third of the
  /// window's height, where it fits above or below its entry.
  int get _tooltipLines {
    final theme = TooltipTheme.of(context);
    final height =
        MediaQuery.sizeOf(context).height / 3 -
        (theme.padding?.vertical ?? 0) -
        2; // Its rim.
    return math.max(2, height ~/ _lineHeight(theme.textStyle));
  }

  /// An entry's [name], cut where it is long, then its [place], which has all
  /// that the name leaves, and up to two thirds of the line from a long one.
  Widget _nameAndPlace(Text name, Text place) => LayoutBuilder(
    builder: (context, line) {
      final placeWidth = _lineSize(
        place.data!,
        DefaultTextStyle.of(context).style.merge(place.style),
      ).width;
      // Two sizes on one baseline stand a little taller than the name alone,
      // and every entry is as tall as one with its name alone here.
      return SizedBox(
        height: _lineHeight(name.style),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.baseline,
          textBaseline: TextBaseline.alphabetic,
          children: [
            ConstrainedBox(
              constraints: BoxConstraints(
                maxWidth: math.max(
                  line.maxWidth - placeWidth,
                  line.maxWidth / 3,
                ),
              ),
              child: name,
            ),
            Flexible(child: place),
          ],
        ),
      );
    },
  );

  Widget _notificationRow(InboxNotification row) {
    final opening = row.id == _opening;
    final activity = opening
        ? HarnessActivity.starting
        : switch (row.unavailable) {
            null => row.activity,
            'Starting' || 'Waiting' => HarnessActivity.starting,
            'Start failed' => HarnessActivity.failed,
            _ => HarnessActivity.offline,
          };
    final statusLabel = opening
        ? 'Opening…'
        : row.unavailable == null
        ? row.label
        : '${row.label} · ${row.unavailable}';
    final onTap = row.unavailable == null && _opening == null
        ? () => unawaited(_open(row))
        : null;
    final selected = row.id == _selected;
    final focused = selected && _focus.hasPrimaryFocus;
    final need = row.need;
    final name = Text(
      row.title,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      // No gap between the `…` of a long name and its place.
      textWidthBasis: TextWidthBasis.longestLine,
      style: DesktopChrome.control(
        medium: true,
        color: row.unavailable == null
            ? DesktopChrome.foreground
            : DesktopChrome.muted,
      ),
    );
    Text quiet(String words) => Text(
      words,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: DesktopChrome.metadata(),
    );
    return Semantics(
      label: '${row.title}, $statusLabel, ${row.line}',
      button: true,
      excludeSemantics: true,
      enabled: onTap != null,
      onTap: onTap,
      selected: selected,
      focused: focused,
      child: MouseRegion(
        cursor: onTap != null
            ? SystemMouseCursors.click
            : SystemMouseCursors.basic,
        onEnter: (_) {
          if (_opening == null) setState(() => _selected = row.id);
        },
        child: Material(
          color: selected ? DesktopChrome.selection : Colors.transparent,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(8),
            side: BorderSide(
              width: 1.5,
              color: focused ? DesktopChrome.accent : Colors.transparent,
            ),
          ),
          child: InkWell(
            key: ValueKey('notification:${row.id}'),
            canRequestFocus: false,
            onTap: onTap,
            borderRadius: BorderRadius.circular(8),
            hoverColor: DesktopChrome.foreground.withValues(alpha: .05),
            highlightColor: DesktopChrome.foreground.withValues(alpha: .10),
            splashFactory: NoSplash.splashFactory,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
              child: Row(
                children: [
                  Expanded(
                    child: Tooltip(
                      // Where it is comes before a need, which can be long.
                      richMessage: WidgetSpan(
                        child: Text(
                          [row.title, row.detail, ?row.need].join('\n'),
                          maxLines: _tooltipLines,
                          overflow: TextOverflow.ellipsis,
                          // The tooltip scales what a span holds.
                          textScaler: TextScaler.noScaling,
                        ),
                      ),
                      ignorePointer: true,
                      child: Column(
                        mainAxisAlignment: MainAxisAlignment.center,
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          if (need == null)
                            name
                          else
                            _nameAndPlace(name, quiet(' · ${row.detail}')),
                          const SizedBox(height: 4),
                          quiet(need ?? row.detail),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Tooltip(
                    message: statusLabel,
                    child: SizedBox(
                      width: math.max(
                        20,
                        MediaQuery.textScalerOf(context).scale(16),
                      ),
                      child: Text(
                        activity.mark,
                        textAlign: TextAlign.center,
                        maxLines: 1,
                        style:
                            DesktopChrome.text(
                              size: 16,
                              medium: true,
                              color: _statusColor(activity),
                            ).copyWith(
                              fontFamilyFallback: [
                                ...?DesktopChrome.text().fontFamilyFallback,
                                'Apple Symbols',
                                'DejaVu Sans',
                              ],
                            ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
