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
/// It fails in two ways, each caught where it shows: as the words are read, in [_Read], and later, as a part of the
/// answer is built or laid out, in [_Drawn].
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
  /// Found as the answer is laid out, when nothing can be asked to build: the next frame shows the plain words.
  void _failed() {
    final item = widget.item;
    if (item.plain) return;
    // Flutter has told the error itself, and does not hand it on.
    if (item.unread == null) _tell('a part of it was not drawn');
    item.plain = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) setState(() {});
    });
  }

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
      child: item.plain
          ? words
          : _Drawn(
              onFailed: _failed,
              child: _Read(item: item, words: words, child: answer),
            ),
    );
  }
}

/// The first time an answer fails, so one line each. Never the error's own words: they can quote the answer.
void _tell(String why) => appLog.warn('chat', 'an answer is shown plain: $why');

/// Reads the answer. Markdown reads the words as its state begins or is updated, and what it throws there comes out of
/// the element over it, where Flutter would put its error: here the plain [words] go in, in the same frame.
class _Read extends StatelessWidget {
  const _Read({required this.item, required this.words, required this.child});

  final ChatItem item;
  final Widget words;
  final Widget child;

  /// Words that could not be read are not read again until others come.
  @override
  Widget build(BuildContext context) =>
      item.unread == item.text ? words : child;

  @override
  StatelessElement createElement() => _ReadElement(this);
}

class _ReadElement extends StatelessElement {
  _ReadElement(_Read super.widget);

  static final _place = RegExp(r'\((package:[^:)]+)');

  @override
  Element? updateChild(Element? child, Widget? newWidget, Object? newSlot) {
    try {
      return super.updateChild(child, newWidget, newSlot);
    } catch (error, stack) {
      final _Read(:item, :words) = widget as _Read;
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
}

/// Looks at the answer as it is laid out: Flutter has put an error's box in the place of a part that could not be
/// built, and left one that could not be laid out without a size.
class _Drawn extends SingleChildRenderObjectWidget {
  const _Drawn({required this.onFailed, required super.child});

  final VoidCallback onFailed;

  @override
  RenderObject createRenderObject(BuildContext context) =>
      _RenderDrawn(onFailed);

  @override
  void updateRenderObject(BuildContext context, _RenderDrawn renderObject) =>
      renderObject.onFailed = onFailed;
}

class _RenderDrawn extends RenderProxyBox {
  _RenderDrawn(this.onFailed);

  VoidCallback onFailed;

  /// The height of an error's box that nothing bounds ([RenderErrorBox]).
  static const _errorHeight = 100000.0;

  bool _failed = false;

  /// In the frame it fails in, the answer keeps the room it had.
  @override
  void performLayout() {
    final child = this.child!, had = hasSize ? size : null;
    child.layout(constraints, parentUsesSize: true);
    // An answer is looked through only when its size says that something may be wrong. One with a part that could not
    // be laid out keeps the size it had.
    _failed =
        !child.hasSize ||
        (child.size == had || child.size.height >= _errorHeight) &&
            _holdsError(child);
    size = _failed ? constraints.constrain(had ?? Size.zero) : child.size;
    if (_failed) onFailed();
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
