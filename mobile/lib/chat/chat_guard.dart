import 'package:flutter/material.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';

import 'chat_transcript.dart';

/// What reads an answer in a test, in Markdown's place: one made to fail. Asked inside an assert, so the app people have
/// never does.
@visibleForTesting
MarkdownBody Function(MarkdownBody answer)? answerReaderInTest;

/// One answer in Markdown.
class ChatGuard extends StatelessWidget {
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
  Widget build(BuildContext context) {
    var answer = child;
    assert(() {
      answer = answerReaderInTest?.call(child) ?? child;
      return true;
    }());
    return Padding(padding: padding, child: answer);
  }
}
