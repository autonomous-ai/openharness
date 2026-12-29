import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:markdown/markdown.dart' as md;

import 'package:harness_mobile/shared/theme/app_icon_size.dart';
import 'package:harness_mobile/shared/theme/app_space.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/app_type.dart';
import 'package:harness_mobile/shared/widgets/touch_target.dart';

import 'chat_place.dart';
import 'chat_transcript.dart';

/// The code blocks of an answer, for `pre` in its Markdown: each a frame that says its language, wraps and copies.
///
/// Markdown puts the block's ground and corner around what is built here, so the frame draws none.
class ChatCode extends MarkdownElementBuilder {
  ChatCode(this.item, {required this.onPressed});

  final ChatItem item;

  /// A button of a block was pressed, before that does its own thing.
  final VoidCallback onPressed;

  /// For the same Markdown: it tells where a reading of the text begins.
  late final md.BlockSyntax order = _Order(() => _blocks = 0);

  /// The blocks built of this reading. Its number is what tells a block from another in the same words.
  int _blocks = 0;

  /// A footnote's way back stands in its last block, after the code when that is code: it is not the code's, and
  /// Markdown can't build it in a block that is built here.
  @override
  void visitElementBefore(md.Element element) =>
      element.children!.removeRange(1, element.children!.length);

  @override
  Widget visitElementAfterWithContext(
    BuildContext context,
    md.Element element,
    TextStyle? preferredStyle,
    TextStyle? parentStyle,
  ) {
    final code = element.children!.single as md.Element;
    return _CodeFrame(
      item: item,
      number: _blocks++,
      language: code.attributes['class']?.substring('language-'.length),
      // The break before the closing fence is not the code's.
      code: code.textContent.replaceFirst(RegExp(r'\n$'), ''),
      onPressed: onPressed,
    );
  }
}

/// Matches nothing. Asked of the lines of a text, it hears that they are another document's: Markdown may read an
/// answer twice in a frame with the same builders, as when the look and the words change together.
class _Order extends md.BlockSyntax {
  _Order(this.onBegin);

  final VoidCallback onBegin;
  md.Document? _document;

  @override
  RegExp get pattern => RegExp(r'(?!)');

  @override
  bool canParse(md.BlockParser parser) {
    if (!identical(parser.document, _document)) {
      _document = parser.document;
      onBegin();
    }
    return false;
  }

  @override
  md.Node? parse(md.BlockParser parser) => null;
}

/// It has a state of its own: Markdown doesn't build its blocks again when only [ChatItem.wrapped] changed.
class _CodeFrame extends StatefulWidget {
  const _CodeFrame({
    required this.item,
    required this.number,
    required this.language,
    required this.code,
    required this.onPressed,
  });

  final ChatItem item;
  final int number;
  final String? language;
  final String code;
  final VoidCallback onPressed;

  @override
  State<_CodeFrame> createState() => _CodeFrameState();
}

class _CodeFrameState extends State<_CodeFrame> {
  final _scroll = ScrollController();

  /// Runs while Copy is a check mark.
  Timer? _copied;

  bool get _wrapped => widget.item.wrapped.contains(widget.number);

  @override
  void dispose() {
    _copied?.cancel();
    _scroll.dispose();
    super.dispose();
  }

  void _wrap() {
    widget.onPressed();
    ChatPlace.hold(context);
    final wrapped = widget.item.wrapped;
    setState(() {
      if (!wrapped.remove(widget.number)) wrapped.add(widget.number);
    });
  }

  Future<void> _copy() async {
    widget.onPressed();
    await Clipboard.setData(ClipboardData(text: widget.code));
    if (!mounted) return;
    _copied?.cancel();
    setState(() {
      _copied = Timer(
        const Duration(seconds: 2),
        () => setState(() => _copied = null),
      );
    });
    unawaited(
      SemanticsService.sendAnnouncement(
        View.of(context),
        'Copied',
        Directionality.of(context),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    // As high as the words of the answer.
    final style = AppType.mono(color: AppPalette.textPrimary, height: 1.45);
    final code = SelectableText(
      widget.code,
      style: style,
      // A line with letters of another font, as a drawn box has, is no higher.
      strutStyle: StrutStyle.fromTextStyle(style, forceStrutHeight: true),
    );
    // None over it: the head is as high as a finger needs, and that is room enough.
    const padding = EdgeInsets.fromLTRB(AppSpace.m, 0, AppSpace.m, AppSpace.m);
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            const SizedBox(width: AppSpace.m),
            Expanded(
              child: Text(
                widget.language ?? 'Code',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: AppType.caption(color: AppPalette.textSecondary),
              ),
            ),
            _Button(
              label: 'Wrap',
              icon: LucideIcons.textWrap,
              on: _wrapped,
              onTap: _wrap,
            ),
            _Button(
              label: 'Copy',
              icon: _copied == null ? LucideIcons.copy : LucideIcons.check,
              onTap: () => unawaited(_copy()),
            ),
          ],
        ),
        if (_wrapped)
          Padding(padding: padding, child: code)
        else
          Scrollbar(
            controller: _scroll,
            child: SingleChildScrollView(
              controller: _scroll,
              scrollDirection: Axis.horizontal,
              padding: padding,
              child: code,
            ),
          ),
      ],
    );
  }
}

/// With no tooltip: its long press would keep a finger that rests here first from moving the chat.
class _Button extends StatelessWidget {
  const _Button({
    required this.label,
    required this.icon,
    this.on,
    required this.onTap,
  });

  final String label;
  final IconData icon;

  /// Whether what it switches is on; null for one that switches nothing.
  final bool? on;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Semantics(
    container: true,
    button: true,
    label: label,
    toggled: on,
    // Over the block's ground, which would hide the press.
    child: Material(
      type: MaterialType.transparency,
      child: InkResponse(
        onTap: onTap,
        radius: minTouchTarget / 2,
        child: SizedBox.square(
          dimension: minTouchTarget,
          child: Icon(
            icon,
            size: AppIconSize.besideText,
            // On short code nothing else shows that a tap switched it.
            color: on == true
                ? AppPalette.textPrimary
                : AppPalette.textSecondary,
          ),
        ),
      ),
    ),
  );
}
