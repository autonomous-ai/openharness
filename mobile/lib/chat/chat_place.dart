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

  /// Called in a tap on [tapped], before what it changes in its row: that row's top edge stays where it is on the glass
  /// as the change is laid out, or its bottom edge for [foot], at the chat's end too. The chat is not on its way to the
  /// end any more, and follows again once a reader is there.
  static void hold(BuildContext tapped, {bool foot = false}) {
    var row = tapped.findRenderObject();
    while (row != null && row.parent is! _RenderChatRows) {
      row = row.parent;
    }
    if (row?.parent case final _RenderChatRows rows) {
      rows.holdTapped(row! as RenderBox, foot: foot);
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

  /// The way to the end that [toEnd] set off on; then the rest there.
  ScrollActivity? _toEnd;

  /// Opened at the end, or sent there by [toEnd], and nothing else has moved the chat since.
  bool get goesToEnd => activity == _toEnd;

  /// [toEnd] was asked since the rows were last laid out.
  bool setsOff = false;

  /// At the end, or on the way there, as the frame's layout began: nothing is held.
  bool follows = true;

  void toEnd() {
    setsOff = true;
    // No further than a screen is seen to go by; [ChatRows] leaves out the rows between.
    if (pixels > viewportDimension) jumpTo(viewportDimension);
    if (MediaQuery.disableAnimationsOf(context.storageContext)) {
      jumpTo(0);
    } else {
      animateTo(0, duration: AppMotion.fold, curve: AppMotion.curve);
    }
    _toEnd = activity;
  }

  /// A tap changes a row in the frame being made ([ChatPlace.hold]): it is held at the end too.
  bool _tapped = false;

  void tapped() {
    goIdle();
    _toEnd = null;
    _tapped = true;
    WidgetsBinding.instance.addPostFrameCallback((_) => _tapped = false);
  }

  /// The way is over before the layout that shows the end: rows that came on it are still to be left out there.
  @override
  void goIdle() {
    final arrives = goesToEnd && pixels == 0;
    super.goIdle();
    if (arrives) _toEnd = activity;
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
    follows = !_tapped && (ChatPlace.atEnd(pixels) || goesToEnd);
    if (hasViewportDimension && !follows && !_keyboardMoves) {
      correctPixels(pixels + this.viewportDimension - viewportDimension);
    }
    return super.applyViewportDimension(viewportDimension);
  }

  /// What went at the foot can leave the held lines lower than the end lets them stand, once all of it is counted: the
  /// end wins. So does the chat's beginning, where a tapped row has too little under it to give way.
  @override
  bool correctForNewDimensions(
    ScrollMetrics oldPosition,
    ScrollMetrics newPosition,
  ) {
    if (!follows && pixels < 0) {
      correctPixels(0);
      return false;
    }
    if (_tapped && pixels > newPosition.maxScrollExtent) {
      correctPixels(newPosition.maxScrollExtent);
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

/// A chat's rows in a [ChatPlace]'s list, newest first: 0 is the foot (the typing dots, the turn's status, the
/// messages that wait), and the conversation's rows are 1 to [rows], each with a key of its own.
///
/// The list lays out from its end, so a row that comes there, or grows, would push every line over it. While a reader is
/// up, the rows are laid out from the top edge of the topmost one on the screen instead, in the same frame. As a tap
/// changes a row, they are laid out from that one.
class ChatRows extends SliverList {
  const ChatRows({
    super.key,
    required super.delegate,
    required this.rows,
    required this.isOpenRun,
    required this.overText,
  });

  final int rows;

  /// The row at this index is that of an open run of tools, which stand under it as rows of their own.
  final bool Function(int index) isOpenRun;

  /// How much of the row at this index stands over the text read in it: less for a command once it is a line of a run.
  final double Function(int index) overText;

  @override
  RenderSliverList createRenderObject(BuildContext context) => _RenderChatRows(
    childManager: context as SliverMultiBoxAdaptorElement,
    position: Scrollable.of(context).position as _ChatPosition,
    rows: rows,
    isOpenRun: isOpenRun,
    overText: overText,
  );

  @override
  void updateRenderObject(
    BuildContext context,
    covariant RenderSliverList renderObject,
  ) => (renderObject as _RenderChatRows)
    ..position = Scrollable.of(context).position as _ChatPosition
    ..rows = rows
    ..isOpenRun = isOpenRun
    ..overText = overText;
}

/// Where a row stands: its top edge, or its bottom one for [foot], and its index then, which goes up as rows come under
/// it. [over]: how much of it stood over its text ([ChatRows.overText]).
typedef _Place = ({RenderBox row, double edge, bool foot, int at, double over});

class _RenderChatRows extends RenderSliverList {
  _RenderChatRows({
    required super.childManager,
    required this.position,
    required this.rows,
    required this.isOpenRun,
    required this.overText,
  });

  _ChatPosition position;
  int rows;
  bool Function(int index) isOpenRun;
  double Function(int index) overText;

  /// The rows on the screen as they were last laid out, the topmost first. The first still there is held: the oldest
  /// rows are let go of as new ones come.
  List<_Place> _onScreen = const [];

  /// The foot's height while it stood alone on the screen; else 0.
  double _footAlone = 0;

  /// [row] is the one held in the frame being made.
  void holdTapped(RenderBox row, {required bool foot}) {
    position.tapped();
    _onScreen = [
      (
        row: row,
        edge: foot ? childScrollOffset(row)! : _topOf(row),
        foot: foot,
        at: indexOf(row),
        over: overText(indexOf(row)),
      ),
      ..._onScreen,
    ];
  }

  /// Rows that came are not built yet, and no place is kept for them: the end is further than the offsets say.
  bool _endIsFurther = false;

  @override
  void performLayout() {
    final first = firstChild, begun = first == null || indexOf(first) == 0;
    if (position.goesToEnd) {
      if (position.setsOff && !begun) _beginAgain();
    } else if ((!position.follows || !begun) && _hold()) {
      return;
    }
    super.performLayout();
    // Rows that came, or grew, on the way there: the end is not where it was.
    if (position.goesToEnd && geometry!.scrollOffsetCorrection != null) {
      _beginAgain();
      super.performLayout();
    }
    position.setsOff = false;
    final correction = geometry!.scrollOffsetCorrection;
    if (correction != null) {
      _onScreen = [
        for (final (:row, :edge, :foot, :at, :over) in _onScreen)
          (row: row, edge: edge + correction, foot: foot, at: at, over: over),
      ];
      return;
    }
    final bottom = constraints.scrollOffset;
    final top = bottom + constraints.remainingPaintExtent;
    _onScreen = [
      for (var row = lastChild; row != null; row = childBefore(row))
        if (indexOf(row) case final index when index > 0 && index <= rows)
          if (childScrollOffset(row)! < top && _topOf(row) > bottom)
            (
              row: row,
              edge: _topOf(row),
              foot: false,
              at: index,
              over: overText(index),
            ),
    ];
    _footAlone = _onScreen.isEmpty && indexOf(firstChild!) == 0
        ? paintExtentOf(firstChild!)
        : 0;
    // Older tools that join an open run come between its row and the lines being read: one of those is held.
    if (_onScreen.length > 1 && isOpenRun(_onScreen.first.at)) {
      _onScreen.add(_onScreen.removeAt(0));
    }
  }

  double _topOf(RenderBox row) => childScrollOffset(row)! + paintExtentOf(row);

  void _place(RenderBox row, double offset) =>
      (row.parentData! as SliverMultiBoxAdaptorParentData).layoutOffset =
          offset;

  /// The list begins again at the end, and none of the rows between is laid out.
  void _beginAgain() {
    _endIsFurther = false;
    collectGarbage(childCount, 0);
  }

  /// Puts the held row's edge back where it was, and the rows under it one under the other. True when the scroll offset
  /// has to follow, and the list is laid out again with it.
  bool _hold() {
    var there = _onScreen.where(
      (each) => each.row.parent == this && !_keptAlive(each.row),
    );
    if (_onScreen
        case [
          (row: final tapped, :final edge, :final foot, at: final was, over: _),
          ...,
        ]
        when position._tapped && tapped.parent != this) {
      // A command folded as another tool joins it: the row of their run is a new one, in its place. Any other tells how
      // many rows came under it.
      final other = there.firstOrNull;
      final at = was + (other == null ? 0 : indexOf(other.row) - other.at);
      var row = firstChild;
      while (row != null && indexOf(row) != at) {
        row = childAfter(row);
      }
      if (row != null && at <= rows) {
        there = [
          (row: row, edge: edge, foot: foot, at: at, over: overText(at)),
        ];
      }
    }
    final box = constraints.asBoxConstraints();
    if (there.isEmpty) {
      final place = constraints.scrollOffset;
      if (_footAlone <= place) return false;
      firstChild!.layout(box, parentUsesSize: true);
      if (paintExtentOf(firstChild!) > place) return false;
      // The foot ends under the screen now: a long message that waited was read there, and the agent has it. It is the
      // newest row, at the end.
      geometry = SliverGeometry(
        scrollOffsetCorrection: -place - constraints.precedingScrollExtent,
      );
      return true;
    }
    // As other tools join a command alone, their run's row comes over it: the command is held, before the lines over it.
    final held = position._tapped
        ? there.first
        : there.firstWhere(
            (each) => each.over != overText(indexOf(each.row)),
            orElse: () => there.first,
          );
    final (:row, :foot, :at, over: was, edge: before) = held;
    final over = overText(indexOf(row));
    // A tap is on the line over the text, whose own words stand in the middle of it.
    final edge = before - (was - over) / (position._tapped ? 2 : 1);
    row.layout(box, parentUsesSize: true);
    var offset = foot ? edge : edge - paintExtentOf(row);
    _place(row, offset);
    final top = _topOf(row);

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

    final under = indexOf(first), now = indexOf(row);
    final screen = constraints.viewportMainAxisExtent;
    _endIsFurther = under > 0 && (_endIsFurther || now != at || offset < 0);
    // The foot is where the list begins, and nothing is before it. Until it is built, the end is kept a screen away or
    // more, by the height of the rows built: nobody gets there before the rows do.
    final off = under == 0
        ? offset
        : _endIsFurther && offset < screen
        ? offset - math.max(screen, under * (top - offset) / (now - under + 1))
        : 0.0;
    if (off.abs() < precisionErrorTolerance) {
      _onScreen = [
        (row: row, edge: edge, foot: foot, at: now, over: over),
        ..._onScreen,
      ];
      return false;
    }
    for (RenderBox? each = first; each != null; each = childAfter(each)) {
      _place(each, childScrollOffset(each)! - off);
      if (each == row) break;
    }
    _onScreen = [(row: row, edge: edge - off, foot: foot, at: now, over: over)];
    geometry = SliverGeometry(scrollOffsetCorrection: -off);
    return true;
  }

  /// A row only kept alive, for the words selected in it, has no place to show: a rising keyboard asks for it. Nor have
  /// the words a folded message leaves out: Select all asks for the last of them.
  @override
  void showOnScreen({
    RenderObject? descendant,
    Rect? rect,
    Duration duration = Duration.zero,
    Curve curve = Curves.ease,
  }) {
    var row = descendant;
    while (row != null && row.parent != this) {
      row = row.parent;
    }
    if (row is RenderBox && _keptAlive(row)) return;
    if (rect != null &&
        descendant is RenderEditable &&
        descendant.maxScrollExtent > 0) {
      return;
    }
    super.showOnScreen(
      descendant: descendant,
      rect: rect,
      duration: duration,
      curve: curve,
    );
  }

  bool _keptAlive(RenderBox row) =>
      (row.parentData! as SliverMultiBoxAdaptorParentData).keptAlive;
}
