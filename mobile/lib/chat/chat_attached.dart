import 'dart:async';
import 'dart:io';
import 'dart:math' show max, min;

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import 'package:harness_mobile/shared/theme/app_space.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/app_type.dart';
import 'package:harness_mobile/shared/widgets/touch_target.dart';
import 'package:harness_mobile/state/box_attachments.dart';
import 'package:harness_mobile/state/sent_message_words.dart';

/// A small picture's side, and the height of a file's card.
const _side = 56.0;

/// How far a cross's touch area reaches in over the corner of its picture, which keeps [minTouchTarget] beside it. The
/// rest of the area is outside, and the row leaves the room for it.
const _corner = _side - minTouchTarget;

/// The cross as it is drawn, and a clip or an arrow on a file's card.
const _crossSize = 20.0, _iconSize = 18.0;

/// The most a file's name is given of a line.
const _nameWidth = 118.0;

/// One of the row: as it is drawn, which is not as it is while a finger scrolls the row. [again]: sent once more, or there
/// by that: it keeps the room of its cross and its words, or the next one's cross would slide under a finger.
typedef _Shown = ({
  BoxAttachment item,
  AttachedState state,
  bool again,
  GlobalKey key,
});

/// The pictures and files over the words of a message box, in one row that scrolls sideways, and under it what is said
/// of those nobody can say of (#6162).
class ChatAttached extends StatefulWidget {
  const ChatAttached({
    super.key,
    required this.items,
    this.onTap,
    this.onRemove,
    this.clearAbove = 0,
  });

  final List<BoxAttachment> items;

  /// Opens a picture, or tries again what was not sent.
  final ValueChanged<BoxAttachment>? onTap;
  final ValueChanged<BoxAttachment>? onRemove;

  /// The height that what is said leaves free, of the height there is: it scrolls in the rest.
  final double clearAbove;

  @override
  State<ChatAttached> createState() => _ChatAttachedState();
}

class _ChatAttachedState extends State<ChatAttached> {
  final _scroll = ScrollController();
  List<_Shown> _shown = const [];

  /// A finger is on the row.
  bool _down = false;

  /// [_down], or the row still runs on from a finger that scrolled it.
  bool _finger = false;

  List<_Shown> _now(List<_Shown> before) => [
    for (final item in widget.items)
      if (before.where((one) => one.item == item).firstOrNull case final was)
        (
          item: item,
          state: item.state,
          again:
              was != null &&
              !item.state.failed &&
              (was.again || was.state.failed),
          key: was?.key ?? GlobalKey(),
        ),
  ];

  /// This chat is the one in front: those beside it are mounted too, and a page may open over it.
  bool _front = false;

  /// It isn't, for a page over it, as that of a picture opened to be looked at: back from that, the row is where it was.
  bool _covered = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final front = TickerMode.valuesOf(context).enabled;
    final onTop = ModalRoute.isCurrentOf(context) ?? true;
    if (_shown.isEmpty || front && !_front && !_covered) _follow(opened: true);
    if (front != _front) _covered = !front && !onTop;
    _front = front;
  }

  @override
  void didUpdateWidget(ChatAttached old) {
    super.didUpdateWidget(old);
    if (!_finger) _follow();
  }

  @override
  void dispose() {
    _doubleTap?.cancel();
    _scroll.dispose();
    super.dispose();
  }

  /// For half a second after a tap: how far along the row each one began before it, and whether it had its cross.
  Map<BoxAttachment, (double, bool)>? _before;
  Timer? _doubleTap;

  Map<BoxAttachment, (double, bool)> _places() => {
    for (final one in _shown)
      one.item: (
        (one.key.currentContext!.findRenderObject()! as RenderBox)
            .localToGlobal(Offset.zero)
            .dx,
        one.state.failed,
      ),
  };

  /// [act], unless a tap just before moved [item] or made it another thing to press: then the finger was meant for what
  /// stood there, as that of a double tap is.
  void _onTap(BoxAttachment item, VoidCallback act) {
    final now = _places();
    if (_before case final before? when before[item] != now[item]) return;
    _before = now;
    _doubleTap?.cancel();
    _doubleTap = Timer(const Duration(milliseconds: 500), () => _before = null);
    act();
  }

  /// Draws [ChatAttached.items] as they are, and brings the last one that came or failed into view. Once nothing is on its
  /// way any more, and in a chat [opened] or come back to, that is one not sent: Send goes without it, so the person must
  /// have seen it.
  void _follow({bool opened = false}) {
    final before = _shown;
    _shown = _now(before);
    bool goes(_Shown one) => one.state == AttachedState.onItsWay;
    bool isNotSent(_Shown one) => one.state == AttachedState.notSent;
    final news = _shown.where((one) {
      final was = before.where((old) => old.item == one.item).firstOrNull;
      return was == null || one.state.failed && one.state != was.state;
    });
    final ended = (opened || before.any(goes)) && !_shown.any(goes);
    final left = ended
        ? news.where(isNotSent).lastOrNull ?? _shown.where(isNotSent).lastOrNull
        : null;
    final seen = left ?? news.lastOrNull;
    if (seen != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _reveal(seen.key));
    }
  }

  void _reveal(GlobalKey key) {
    final slot = key.currentContext?.findRenderObject();
    if (!mounted || slot == null) return;
    // At most one of them moves anything. The row's own position alone: the pages of agents scroll sideways too.
    for (final policy in const [
      ScrollPositionAlignmentPolicy.keepVisibleAtEnd,
      ScrollPositionAlignmentPolicy.keepVisibleAtStart,
    ]) {
      unawaited(
        _scroll.position.ensureVisible(
          slot,
          duration: MediaQuery.disableAnimationsOf(context)
              ? Duration.zero
              : AppMotion.fold,
          curve: AppMotion.curve,
          alignmentPolicy: policy,
        ),
      );
    }
  }

  void _onDown(PointerDownEvent _) => _down = _finger = true;

  void _onUp(PointerEvent _) {
    _down = false;
    // Its message went under the finger, and the row with it.
    if (!mounted) return;
    // One that scrolled has let go once the row stands still ([_onScroll]).
    if (!_scroll.position.isScrollingNotifier.value) _letGo();
  }

  bool _onScroll(ScrollNotification scroll) {
    if (scroll is ScrollEndNotification && _finger && !_down) _letGo();
    return true;
  }

  void _letGo() {
    _finger = false;
    // The row's scrolling may end in the middle of a layout.
    scheduleMicrotask(() {
      if (mounted && !_finger) setState(_follow);
    });
  }

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, room) => Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        // On a phone on its side there may be no room for all of its height: it scrolls from its foot, `Not sent`.
        ConstrainedBox(
          constraints: BoxConstraints(maxHeight: room.maxHeight),
          child: SingleChildScrollView(
            primary: false,
            reverse: true,
            child: _row(context),
          ),
        ),
        if (_shown.any((one) => one.state == AttachedState.unknown))
          Flexible(child: _left(context)),
      ],
    ),
  );

  Widget _row(BuildContext context) => Listener(
    onPointerDown: _onDown,
    onPointerUp: _onUp,
    onPointerCancel: _onUp,
    child: NotificationListener<ScrollNotification>(
      onNotification: _onScroll,
      child: SingleChildScrollView(
        controller: _scroll,
        scrollDirection: Axis.horizontal,
        // Opened at its end, where the one picked last is.
        reverse: true,
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [for (final one in _shown) _slot(context, one)],
        ),
      ),
    ),
  );

  /// What is said of those nobody can say of: a line of it at the least, and it scrolls where there is no more room.
  Widget _left(BuildContext context) {
    final line =
        AppSpace.xs +
        MediaQuery.textScalerOf(context).scale(AppType.captionSize * 1.4);
    return ConstraintsTransformBox(
      constraintsTransform: (room) => room.copyWith(
        maxHeight: min(
          room.maxHeight,
          max(line, room.maxHeight - widget.clearAbove),
        ),
      ),
      child: SingleChildScrollView(
        primary: false,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            for (final what in Attached.values)
              if (_shown.any(
                (one) =>
                    one.item.what == what && one.state == AttachedState.unknown,
              ))
                Padding(
                  padding: const EdgeInsets.only(top: AppSpace.xs),
                  child: Semantics(
                    liveRegion: true,
                    child: Text(
                      attachedLeft(what),
                      style: AppType.caption(color: AppPalette.textSecondary),
                    ),
                  ),
                ),
          ],
        ),
      ),
    );
  }

  /// A picture or a file with its cross and its words, and the room up to the next one.
  Widget _slot(BuildContext context, _Shown one) {
    final _Shown(:item, :state, :again, :key) = one;
    return Column(
      key: key,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Stack(
          children: [
            Padding(
              padding: EdgeInsets.only(
                top: _corner,
                right: state.failed || again
                    ? minTouchTarget - _corner
                    : AppSpace.s,
              ),
              child: item.what == Attached.picture
                  ? _picture(context, item, state)
                  : _file(item, state),
            ),
            if (state.failed || state == AttachedState.kept)
              Positioned(top: 0, right: 0, child: _cross(item)),
          ],
        ),
        // Said by what it stands under too, so it is read aloud there alone.
        if (state == AttachedState.notSent || again)
          Visibility.maintain(
            visible: !again,
            child: ExcludeSemantics(
              child: Text(
                'Not sent',
                style: AppType.caption(
                  color: Theme.of(context).colorScheme.error,
                ),
              ),
            ),
          ),
      ],
    );
  }

  Widget _picture(
    BuildContext context,
    BoxAttachment item,
    AttachedState state,
  ) {
    final side = (2 * _side * MediaQuery.devicePixelRatioOf(context)).round();
    return _tappable(
      item,
      state,
      name: 'Picture',
      child: SizedBox.square(
        dimension: _side,
        child: Stack(
          fit: StackFit.expand,
          children: [
            Opacity(
              opacity: state.whole ? 1 : 0.4,
              child: ClipRRect(
                borderRadius: BorderRadius.circular(AppControl.radius),
                child: ColoredBox(
                  color: AppSurface.recess,
                  child: Image(
                    // Small in memory too: the picker's own copy may be a whole photo.
                    image: ResizeImage(
                      FileImage(File(item.path)),
                      width: side,
                      height: side,
                      policy: ResizeImagePolicy.fit,
                    ),
                    fit: BoxFit.cover,
                    excludeFromSemantics: true,
                    errorBuilder: (_, _, _) => Icon(
                      LucideIcons.image300,
                      size: _iconSize,
                      color: AppPalette.textFaint,
                    ),
                  ),
                ),
              ),
            ),
            Center(child: _sign(item, state)),
          ],
        ),
      ),
    );
  }

  Widget _file(BoxAttachment item, AttachedState state) => _tappable(
    item,
    state,
    name: item.name,
    child: Container(
      height: _side,
      constraints: const BoxConstraints(minWidth: _side),
      padding: const EdgeInsets.symmetric(horizontal: AppSpace.s),
      decoration: BoxDecoration(
        color: AppSurface.recess,
        borderRadius: BorderRadius.circular(AppControl.radius),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          SizedBox.square(
            dimension: _iconSize,
            child: Center(
              child:
                  _sign(item, state) ??
                  Icon(
                    LucideIcons.paperclip300,
                    size: _iconSize,
                    color: AppPalette.textSecondary,
                  ),
            ),
          ),
          const SizedBox(width: AppSpace.s),
          ExcludeSemantics(
            child: _FileName(
              item.name,
              color: state.whole
                  ? AppPalette.textPrimary
                  : AppPalette.textSecondary,
            ),
          ),
        ],
      ),
    ),
  );

  /// The spinner of one on its way, and in its place the arrow of one that was not sent.
  Widget? _sign(BoxAttachment item, AttachedState state) => switch (state) {
    AttachedState.onItsWay => SmallSpinner(color: AppPalette.textPrimary),
    AttachedState.notSent => Semantics(
      container: true,
      button: true,
      label: 'Try again',
      onTap: _tapOn(item),
      child: Icon(
        LucideIcons.rotateCcw,
        size: _iconSize,
        color: AppPalette.textPrimary,
      ),
    ),
    AttachedState.there || AttachedState.unknown || AttachedState.kept => null,
  };

  VoidCallback? _tapOn(BoxAttachment item) => switch (widget.onTap) {
    null => null,
    final onTap => () => onTap(item),
  };

  /// [child] as [item] itself: what it is and where it is, read aloud in one.
  Widget _tappable(
    BoxAttachment item,
    AttachedState state, {
    required String name,
    required Widget child,
  }) {
    // There is no page to show a file on.
    final taps =
        item.what == Attached.picture || state == AttachedState.notSent;
    final onTap = taps ? _tapOn(item) : null;
    return Semantics(
      container: true,
      // Told as it comes. Of one nobody can say of, the line under the row is.
      liveRegion: state == AttachedState.notSent,
      // Its arrow is the button of one that was not sent.
      button: onTap != null && state != AttachedState.notSent,
      label: switch (state) {
        AttachedState.onItsWay => '$name. On its way',
        AttachedState.there || AttachedState.kept => name,
        AttachedState.notSent => '$name. Not sent, try again',
        AttachedState.unknown => "$name. May still be in the agent's prompt",
      },
      onTap: onTap,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        excludeFromSemantics: true,
        onTapUp: onTap == null ? null : (_) => _onTap(item, onTap),
        child: child,
      ),
    );
  }

  /// On the corner, with its touch area reaching out from there. The face is that of the chat's ↓.
  Widget _cross(BoxAttachment item) {
    final onTap = widget.onRemove == null ? null : () => widget.onRemove!(item);
    return Semantics(
      container: true,
      button: true,
      label: 'Remove',
      excludeSemantics: true,
      onTap: onTap,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTapUp: onTap == null ? null : (_) => _onTap(item, onTap),
        child: SizedBox.square(
          dimension: minTouchTarget,
          child: Align(
            alignment: Alignment.topLeft,
            child: Padding(
              padding: const EdgeInsets.only(top: AppSpace.xs),
              child: SizedBox.square(
                dimension: _crossSize,
                child: Material(
                  color: AppPalette.cardBg,
                  shape: CircleBorder(
                    side: BorderSide(color: AppPalette.divider),
                  ),
                  child: Icon(
                    LucideIcons.x,
                    size: 12,
                    color: AppPalette.textPrimary,
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// A file's [name] on up to two lines. One too long for them is cut in its middle, so that its ending shows.
class _FileName extends StatefulWidget {
  const _FileName(this.name, {required this.color});

  final String name;
  final Color color;

  @override
  State<_FileName> createState() => _FileNameState();
}

class _FileNameState extends State<_FileName> {
  /// What the name was last measured for, and what came of it: the message box is built again at each letter typed.
  (String, TextStyle, TextScaler)? _for;
  late String _cut;
  late int _lines;

  @override
  Widget build(BuildContext context) {
    final scaler = MediaQuery.textScalerOf(context);
    var style = DefaultTextStyle.of(context).style.merge(AppType.caption());
    if (MediaQuery.boldTextOf(context)) {
      style = style.copyWith(fontWeight: FontWeight.bold);
    }
    final measured = (widget.name, style, scaler);
    if (measured != _for) {
      _for = measured;
      _measure(style, scaler);
    }
    return ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: _nameWidth),
      child: Text(
        _cut,
        maxLines: _lines,
        overflow: TextOverflow.ellipsis,
        textWidthBasis: TextWidthBasis.longestLine,
        style: AppType.caption(color: widget.color),
      ),
    );
  }

  void _measure(TextStyle style, TextScaler scaler) {
    final painter = TextPainter(
      text: TextSpan(text: widget.name, style: style),
      textDirection: Directionality.of(context),
      textScaler: scaler,
    );
    // At text larger than the app has, two lines are higher than the card.
    _lines = painter.preferredLineHeight * 2 > _side ? 1 : 2;
    painter.maxLines = _lines;
    bool fits(String text) {
      painter
        ..text = TextSpan(text: text, style: style)
        ..layout(maxWidth: _nameWidth);
      return !painter.didExceedMaxLines;
    }

    // By whole letters, never through an emoji.
    final letters = widget.name.characters;
    String keep(int count) =>
        '${letters.take(count ~/ 2)}…${letters.takeLast(count - count ~/ 2)}';
    if (fits(widget.name)) {
      _cut = widget.name;
    } else {
      var fit = 0, tooMany = letters.length;
      while (tooMany - fit > 1) {
        final count = (fit + tooMany) ~/ 2;
        fits(keep(count)) ? fit = count : tooMany = count;
      }
      _cut = keep(fit);
    }
    painter.dispose();
  }
}

/// The app's small spinner.
class SmallSpinner extends StatelessWidget {
  const SmallSpinner({super.key, required this.color});

  final Color color;

  @override
  Widget build(BuildContext context) => SizedBox.square(
    dimension: 14,
    child: CircularProgressIndicator(strokeWidth: 1.6, color: color),
  );
}
