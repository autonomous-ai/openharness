import 'dart:math' as math;

import 'package:flutter/cupertino.dart';
import 'package:flutter/foundation.dart' show clampDouble;
import 'package:flutter/material.dart';

import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/app_type.dart';

/// The selection menu of a teammate's message (#6168): the system's own bar, as it is, with one quiet line over it,
/// whose the message is. Neither iOS's edit menu nor Android's holds a line that is no button, so the line is the
/// chat's own, laid out with the bar's anchors.
///
/// It is the only place left to read a cut name, so the line takes more rows before it cuts anything, and the line and
/// the bar stay on the screen: under its top, over the keyboard, inside its width.
class WhoseMenu extends StatefulWidget {
  const WhoseMenu({super.key, required this.line, required this.editable});

  /// Whose it is, in its head's own words: `Builder03-c484 · Claude Code · MacbookPro`.
  final String line;
  final EditableTextState editable;

  @override
  State<WhoseMenu> createState() => _WhoseMenuState();
}

class _WhoseMenuState extends State<WhoseMenu> {
  final _menu = GlobalKey();
  final _bar = GlobalKey();
  final _line = GlobalKey();

  /// How tall the bar and the line are drawn, measured after a frame: both grow with the text's size. Until then
  /// nothing shows.
  double? _barHeight;
  Size? _lineSize;

  /// iOS's arrow, 7 points. Its first button's box holds the room for it over and under the bar's drawn ground.
  double _arrow = 0;

  /// Where the bar was asked to stand, over the words or under them, and how far from that the system drew it, by
  /// where: the line goes by what is drawn, not by the system's insides.
  ({bool over, double top})? _asked;
  final _drawnOff = <bool, double>{};

  /// The room between the line and the bar.
  static const _apart = 4.0;

  /// From the screen's edges, as the bar keeps (CupertinoTextSelectionToolbar.kToolbarScreenPadding).
  static const _edge = CupertinoTextSelectionToolbar.kToolbarScreenPadding;

  /// The most rows the line takes before it cuts its end.
  static const _rows = 3;

  /// The bar's own ground as Flutter draws iOS's (cupertino/text_selection_toolbar.dart), with its radius of 8 and its
  /// shadow in light.
  static const _iosGround = CupertinoDynamicColor.withBrightness(
    color: Color(0xFFF6F6F6),
    darkColor: Color(0xFF222222),
  );

  void _measure(Duration _) {
    if (!mounted) return;
    final menu = _menu.currentContext?.findRenderObject();
    final button = _bar.currentContext?.findRenderObject();
    final line = _line.currentContext?.size;
    if (menu is! RenderBox || button is! RenderBox || !button.hasSize) return;
    final asked = _asked!;
    final height = button.size.height - 2 * _arrow;
    final off =
        button.localToGlobal(Offset(0, _arrow), ancestor: menu).dy -
        (asked.top - (_drawnOff[asked.over] ?? 0));
    if (height == _barHeight &&
        line == _lineSize &&
        (off - (_drawnOff[asked.over] ?? 0)).abs() < 0.5) {
      return;
    }
    setState(() {
      _barHeight = height;
      _lineSize = line;
      _drawnOff[asked.over] = off;
    });
  }

  @override
  Widget build(BuildContext context) {
    WidgetsBinding.instance.addPostFrameCallback(_measure);
    final media = MediaQuery.of(context);
    final ios = Theme.of(context).platform == TargetPlatform.iOS;
    final anchors = widget.editable.contextMenuAnchors;
    final buttons = AdaptiveTextSelectionToolbar.getAdaptiveButtons(
      context,
      widget.editable.contextMenuButtonItems,
    ).toList();
    // Its first button stands as tall as the bar, with the arrow's room ([_arrow]).
    if (buttons.isNotEmpty) {
      buttons[0] = KeyedSubtree(key: _bar, child: buttons[0]);
    }

    // The bar's arrow on iOS, and how far each bar keeps from the words above and under them.
    final arrow = _arrow = ios ? 7.0 : 0.0;
    const over = 8.0;
    final under = ios ? 8.0 : TextSelectionToolbar.kToolbarContentDistanceBelow;

    final top = media.padding.top + _edge;
    final bottom =
        media.size.height -
        math.max(media.viewInsets.bottom, media.padding.bottom) -
        _edge;
    final left = media.padding.left + _edge;
    final right = media.size.width - media.padding.right - _edge;
    final bar = _barHeight ?? 0, line = _lineSize ?? Size.zero;
    final group = line.height + _apart + arrow + bar;

    // Over the words where the line and the bar fit there, else under them; never past the screen's top or foot.
    final selected = anchors.primaryAnchor;
    final end = anchors.secondaryAnchor ?? selected;
    final overTop = selected.dy - over - bar - arrow - _apart - line.height;
    final isOver = overTop >= top;
    final lineTop = clampDouble(
      isOver ? overTop : end.dy + under,
      top,
      math.max(top, bottom - group),
    );
    final atOver = isOver && lineTop == overTop;
    // The bar's ground: over the words its arrow is under it; under them, between it and the line.
    final barTop = lineTop + line.height + _apart + (atOver ? 0 : arrow);
    _asked = (over: atOver, top: barTop);
    final asked = barTop - (_drawnOff[atOver] ?? 0);
    final x = isOver ? selected.dx : end.dx;

    final words = Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      child: Text(
        widget.line,
        maxLines: _rows,
        overflow: TextOverflow.ellipsis,
        style: AppType.caption(color: AppPalette.textSecondary),
      ),
    );
    // On the bar's own ground, with its corners and shadow.
    final said = ios
        ? DecoratedBox(
            key: _line,
            decoration: BoxDecoration(
              color: _iosGround.resolveFrom(context),
              borderRadius: BorderRadius.circular(8),
              boxShadow: [
                if (CupertinoTheme.brightnessOf(context) == Brightness.light)
                  BoxShadow(
                    color: CupertinoColors.black.withValues(alpha: 0.2),
                    blurRadius: 15,
                  ),
              ],
            ),
            child: DefaultTextStyle.merge(
              style: const TextStyle(decoration: TextDecoration.none),
              child: words,
            ),
          )
        : Material(
            key: _line,
            color: Theme.of(context).colorScheme.surface,
            elevation: 1,
            borderRadius: BorderRadius.circular(16),
            child: words,
          );

    return Opacity(
      opacity: _barHeight == null || _lineSize == null ? 0 : 1,
      child: Stack(
        key: _menu,
        children: [
          // First, so a screen reader hears it before the bar's buttons.
          Positioned(
            top: lineTop,
            left: clampDouble(
              x - line.width / 2,
              left,
              math.max(left, right - line.width),
            ),
            child: ConstrainedBox(
              constraints: BoxConstraints(maxWidth: math.max(0, right - left)),
              child: said,
            ),
          ),
          AdaptiveTextSelectionToolbar(
            // Over its anchor where it stands over the words, its arrow at them; else under the line.
            anchors: atOver
                ? TextSelectionToolbarAnchors(
                    primaryAnchor: Offset(x, asked + bar + arrow + over),
                  )
                : TextSelectionToolbarAnchors(
                    primaryAnchor: Offset(x, 0),
                    secondaryAnchor: Offset(x, asked - under - arrow),
                  ),
            children: buttons,
          ),
        ],
      ),
    );
  }
}
