import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';

import 'package:harness_mobile/logging/app_log.dart';

import 'chat_transcript.dart';

/// What reads an answer in a test, in Markdown's place: one made to fail. Asked inside an assert, so the app people have
/// never does.
@visibleForTesting
MarkdownBody Function(MarkdownBody answer)? answerReaderInTest;

/// One answer in Markdown, or in its plain words once that fails, so that the messages around it stay where they are:
/// what Flutter puts in the place of something that failed is 100,000 points high in a list.
///
/// It fails in two ways, each caught where it shows: as the words are read, in [_GuardedElement], and later, as a part
/// of the answer is built or laid out, in [_RenderGuarded].
class ChatGuard extends StatefulWidget {
  const ChatGuard({
    super.key,
    required this.item,
    required this.style,
    required this.padding,
    required this.child,
  });

  final ChatItem item;

  /// The body's, which the plain words are in.
  final TextStyle style;
  final EdgeInsets padding;
  final MarkdownBody child;

  @override
  State<ChatGuard> createState() => _ChatGuardState();
}

class _ChatGuardState extends State<ChatGuard> {
  /// Found once the answer is laid out: the next frame shows the plain words.
  void _failed() => setState(() => _turnPlain(widget.item));

  @override
  Widget build(BuildContext context) {
    final item = widget.item;
    final words = SelectableText(item.text.trim(), style: widget.style);
    var answer = widget.child;
    assert(() {
      answer = answerReaderInTest?.call(answer) ?? answer;
      return true;
    }());
    return Padding(
      padding: widget.padding,
      child: _Guarded(
        item: item,
        words: words,
        onFailed: _failed,
        // Words that could not be read are not read again until others come.
        child: item.plain || item.unread == item.text ? words : answer,
      ),
    );
  }
}

/// A part of [item] was not built or not laid out.
void _turnPlain(ChatItem item) {
  // Flutter has told the error itself, and does not hand it on. Another page with this chat may have found it first,
  // and asks only for itself.
  if (!item.plain && item.unread == null) _tell('a part of it was not drawn');
  item.plain = true;
}

/// The first time an answer fails, so one line each. Never the error's own words: they can quote the answer.
void _tell(String why) => appLog.warn('chat', 'an answer is shown plain: $why');

/// Holds the answer as Markdown reads it and Flutter draws it, for its element and its render object to see it fail.
class _Guarded extends SingleChildRenderObjectWidget {
  const _Guarded({
    required this.item,
    required this.words,
    required this.onFailed,
    required super.child,
  });

  final ChatItem item;
  final Widget words;
  final VoidCallback onFailed;

  @override
  SingleChildRenderObjectElement createElement() => _GuardedElement(this);

  @override
  RenderObject createRenderObject(BuildContext context) =>
      _RenderGuarded(onFailed, (context as _GuardedElement).showWords);

  @override
  void updateRenderObject(BuildContext context, _RenderGuarded renderObject) =>
      renderObject.onFailed = onFailed;
}

/// Markdown reads the words as its state begins or is updated, and what it throws there comes out here, before Flutter
/// puts its error in: the plain words go in, in the same frame.
class _GuardedElement extends SingleChildRenderObjectElement {
  _GuardedElement(_Guarded super.widget);

  static final _place = RegExp(r'\((package:[^:)]+)');

  @override
  Element? updateChild(Element? child, Widget? newWidget, Object? newSlot) {
    try {
      return super.updateChild(child, newWidget, newSlot);
    } catch (error, stack) {
      final _Guarded(:item, :words) = widget as _Guarded;
      if (item.unread == null) {
        final place = _place.firstMatch('$stack')?[1] ?? 'an unknown place';
        _tell('${error.runtimeType} at $place');
      }
      item.unread = item.text;
      // One of another kind is let go of before the new one is made.
      if (child != null && Widget.canUpdate(child.widget, newWidget!)) {
        deactivateChild(child);
      }
      return super.updateChild(null, words, newSlot);
    }
  }

  /// Puts the plain words in the answer's place while it is laid out.
  void showWords() {
    final _Guarded(:item, :words, :onFailed) = widget as _Guarded;
    _turnPlain(item);
    owner!.buildScope(
      this,
      () => update(
        _Guarded(item: item, words: words, onFailed: onFailed, child: words),
      ),
    );
  }
}

/// Looks at the answer as it is laid out: Flutter has put an error's box in the place of a part that could not be
/// built, and left one that could not be laid out without a size.
class _RenderGuarded extends RenderProxyBox {
  _RenderGuarded(this.onFailed, this.showWords);

  VoidCallback onFailed;
  final VoidCallback showWords;

  bool _mayFail = false;

  /// Asked once the frame is laid out: what is new in a part of a set size, as a button's other icon, is laid out after
  /// the answer is, and has no size until then.
  bool get _failed => _mayFail = _mayFail && _holdsError(child!);

  /// In the frame it fails in, the answer keeps the room it had. One that comes in that frame has none, and other rows
  /// would stand there: all of it is laid out just now, so it has failed for sure, and is plain at once.
  @override
  void performLayout() {
    child!.layout(constraints, parentUsesSize: true);
    // Looked through each time: an answer's size says nothing of a part that failed in a frame of its own, or while
    // another part grew.
    _mayFail = _holdsError(child!);
    if (_mayFail && !hasSize) {
      invokeLayoutCallback<BoxConstraints>((_) => showWords());
      child!.layout(constraints, parentUsesSize: true);
      _mayFail = false;
    }
    size = _mayFail ? constraints.constrain(size) : child!.size;
    if (!_mayFail) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!attached) return;
      _failed ? onFailed() : markNeedsLayout();
    });
  }

  static bool _holdsError(RenderObject part) {
    if (part is RenderErrorBox || part is RenderBox && !part.hasSize) {
      return true;
    }
    var holds = false;
    part.visitChildren((each) => holds = holds || _holdsError(each));
    return holds;
  }

  // What failed has no place to be drawn, touched or read in.
  @override
  void paint(PaintingContext context, Offset offset) {
    if (!_failed) super.paint(context, offset);
  }

  @override
  bool hitTestChildren(BoxHitTestResult result, {required Offset position}) =>
      !_failed && super.hitTestChildren(result, position: position);

  @override
  void visitChildrenForSemantics(RenderObjectVisitor visitor) {
    if (!_failed) super.visitChildrenForSemantics(visitor);
  }
}
