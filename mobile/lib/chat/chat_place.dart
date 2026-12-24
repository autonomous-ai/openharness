import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

import 'package:harness_mobile/shared/theme/app_space.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';

/// The place somebody reads in a chat: a list from its end, 0, up to what was said first.
///
/// At its end the chat follows what is said. Away from it the lines being read stand still on the glass, whatever comes
/// or goes over or under them: [ChatRows] holds them as rows change, and the scroll position as the room does.
class ChatPlace extends ScrollController {
  /// Within the list's own margin of its end, a reader is at the end.
  static bool atEnd(double pixels) => pixels <= AppSpace.l;

  /// Goes to the end, and follows from there.
  void toEnd() {
    for (final position in positions) {
      (position as _ChatPosition).toEnd();
    }
  }

  @override
  ScrollPosition createScrollPosition(
    ScrollPhysics physics,
    ScrollContext context,
    ScrollPosition? oldPosition,
  ) => _ChatPosition(
    physics: physics,
    context: context,
    oldPosition: oldPosition,
  );
}

class _ChatPosition extends ScrollPositionWithSingleContext
    with WidgetsBindingObserver {
  _ChatPosition({
    required super.physics,
    required super.context,
    super.oldPosition,
  }) {
    _inset = _readInset();
    WidgetsBinding.instance.addObserver(this);
  }

  /// The way to the end that [toEnd] set off on.
  ScrollActivity? _toEnd;

  /// At the end, or on the way there, as the frame's layout began: nothing is held.
  bool follows = true;

  void toEnd() {
    // No further than a screen is seen to go by; [ChatRows] leaves out the rows between.
    if (pixels > viewportDimension) jumpTo(viewportDimension);
    if (MediaQuery.disableAnimationsOf(context.storageContext)) {
      jumpTo(0);
      return;
    }
    animateTo(0, duration: AppMotion.fold, curve: AppMotion.curve);
    _toEnd = activity;
  }

  /// The keyboard's inset, read as the terminal's page reads it: MediaQuery's is always zero here.
  late double _inset;
  double _readInset() => View.of(context.storageContext).viewInsets.bottom;

  /// The keyboard moves the room in the frame being made. Told by the inset and not by the room's height: the home
  /// indicator's room goes with the keyboard too, so for some of its steps the height does not change.
  bool _keyboardMoves = false;

  @override
  void didChangeMetrics() {
    final inset = _readInset();
    if (inset == _inset) return;
    _inset = inset;
    _keyboardMoves = true;
    WidgetsBinding.instance.addPostFrameCallback((_) => _keyboardMoves = false);
  }

  /// The room's height is counted from its foot, where the list begins: what changes it there moves every line, unless
  /// the position moves as far. The keyboard is meant to move them: the last line over the message box stays the last.
  @override
  bool applyViewportDimension(double viewportDimension) {
    follows = ChatPlace.atEnd(pixels) || activity == _toEnd;
    if (hasViewportDimension && !follows && !_keyboardMoves) {
      correctPixels(pixels + this.viewportDimension - viewportDimension);
    }
    return super.applyViewportDimension(viewportDimension);
  }

  /// What went at the foot can leave the held lines lower than the end lets them stand, once all of it is counted: the
  /// end wins.
  @override
  bool correctForNewDimensions(
    ScrollMetrics oldPosition,
    ScrollMetrics newPosition,
  ) {
    if (!follows && pixels < 0) {
      correctPixels(0);
      return false;
    }
    return super.correctForNewDimensions(oldPosition, newPosition);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }
}

/// A chat's rows in a [ChatPlace]'s list, newest first: 0 is the foot (the typing dots, the turn's status), and the
/// conversation's rows are 1 to [rows], each with a key of its own.
///
/// The list lays out from its end, so a row that comes there, or grows, would push every line over it. While a reader is
/// up, the rows are laid out from the top edge of the topmost one on the screen instead, in the same frame.
class ChatRows extends SliverList {
  const ChatRows({super.key, required super.delegate, required this.rows});

  final int rows;

  @override
  RenderSliverList createRenderObject(BuildContext context) => _RenderChatRows(
    childManager: context as SliverMultiBoxAdaptorElement,
    position: Scrollable.of(context).position as _ChatPosition,
    rows: rows,
  );

  @override
  void updateRenderObject(
    BuildContext context,
    covariant RenderSliverList renderObject,
  ) => (renderObject as _RenderChatRows)
    ..position = Scrollable.of(context).position as _ChatPosition
    ..rows = rows;
}

class _RenderChatRows extends RenderSliverList {
  _RenderChatRows({
    required super.childManager,
    required this.position,
    required this.rows,
  });

  _ChatPosition position;
  int rows;

  /// The rows on the screen as they were last laid out, the topmost first, each with the place of its top edge. The
  /// first still there is held: the oldest rows are let go of as new ones come.
  List<(RenderBox, double)> _onScreen = const [];

  @override
  void performLayout() {
    if (position.follows) {
      _leaveOutRowsBetween();
    } else if (_hold()) {
      return;
    }
    super.performLayout();
    final correction = geometry!.scrollOffsetCorrection;
    if (correction != null) {
      _onScreen = [for (final (row, top) in _onScreen) (row, top + correction)];
      return;
    }
    final bottom = constraints.scrollOffset;
    final top = bottom + constraints.remainingPaintExtent;
    _onScreen = [
      for (var row = lastChild; row != null; row = childBefore(row))
        if (indexOf(row) case final index when index > 0 && index <= rows)
          if (childScrollOffset(row)! < top && _topOf(row) > bottom)
            (row, _topOf(row)),
    ];
  }

  double _topOf(RenderBox row) => childScrollOffset(row)! + paintExtentOf(row);

  void _place(RenderBox row, double offset) =>
      (row.parentData! as SliverMultiBoxAdaptorParentData).layoutOffset =
          offset;

  /// Sent to the end from far up, the list would lay out every row on its way there: it begins again at the end.
  void _leaveOutRowsBetween() {
    final first = firstChild;
    if (first == null) return;
    final end =
        constraints.scrollOffset +
        constraints.cacheOrigin +
        constraints.remainingCacheExtent;
    if ((childScrollOffset(first) ?? double.infinity) > end) {
      collectGarbage(childCount, 0);
    }
  }

  /// Puts the held row's top edge back where it was, and the rows under it one under the other. True when the scroll
  /// offset has to follow, and the list is laid out again with it.
  bool _hold() {
    final held = _onScreen
        .where((each) => each.$1.parent == this && !_keptAlive(each.$1))
        .firstOrNull;
    if (held == null) return false;
    final (row, top) = held;
    final box = constraints.asBoxConstraints();
    row.layout(box, parentUsesSize: true);
    var offset = top - paintExtentOf(row);
    _place(row, offset);

    var first = row;
    for (
      var next = childBefore(first);
      next != null && indexOf(next) == indexOf(first) - 1;
      next = childBefore(next)
    ) {
      next.layout(box, parentUsesSize: true);
      offset -= paintExtentOf(next);
      _place(next, offset);
      first = next;
    }
    // Those under a row not built yet.
    var apart = 0;
    for (var each = firstChild; each != first; each = childAfter(each!)) {
      apart++;
    }
    collectGarbage(apart, 0);
    // The rows not built yet, as far as the list builds ahead: left to the list, each would be a layout of its own, and
    // it gives up after ten.
    final ahead =
        constraints.scrollOffset - RenderAbstractViewport.defaultCacheExtent;
    while (indexOf(first) > 0 && offset > ahead) {
      first = insertAndLayoutLeadingChild(box, parentUsesSize: true)!;
      offset -= paintExtentOf(first);
      _place(first, offset);
    }

    // The foot is where the list begins, and nothing is before it.
    final off = indexOf(first) == 0 ? offset : math.min(offset, 0.0);
    if (off.abs() < precisionErrorTolerance) return false;
    for (RenderBox? each = first; each != null; each = childAfter(each)) {
      _place(each, childScrollOffset(each)! - off);
      if (each == row) break;
    }
    _onScreen = [(row, top - off)];
    geometry = SliverGeometry(scrollOffsetCorrection: -off);
    return true;
  }

  bool _keptAlive(RenderBox row) =>
      (row.parentData! as SliverMultiBoxAdaptorParentData).keptAlive;
}
