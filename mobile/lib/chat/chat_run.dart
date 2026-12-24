import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import 'package:harness_mobile/shared/theme/app_space.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/app_type.dart';

import 'chat_place.dart';
import 'chat_transcript.dart';
import 'tool_input.dart';

/// A run's row, and a command alone, as high as it is drawn. A touch reaches over the gaps above and below it too: a
/// row of the list is hit only inside its own box, so they are in it, and its neighbours leave them out.
const double runRowHeight = 32, runRowReach = 6;

/// Under a finger's 44: the lines read as one list, and a wrong tap only opens the neighbour.
const double runLineHeight = 36;

/// What a tool does, in the order it is said: what changes files comes first.
enum _Does { edit, run, read, search, other }

_Does _doing(String? tool) => switch (tool) {
  'Edit' || 'Write' || 'MultiEdit' || 'NotebookEdit' => _Does.edit,
  _ when patchTools.contains(tool) => _Does.edit,
  // `Shell`: Cursor's.
  'Bash' || 'Shell' => _Does.run,
  'Read' => _Does.read,
  'Grep' || 'Glob' || 'LS' || 'WebSearch' => _Does.search,
  _ => _Does.other,
};

/// What [tools] did: "Edited 2 files, ran 9 commands".
String whatWasDone(List<ChatItem> tools) {
  final words = [
    for (final does in _Does.values)
      if (tools.where((tool) => _doing(tool.tool) == does) case final these
          when these.isNotEmpty)
        switch (does) {
          _Does.edit => 'edited ${_files(these)}',
          _Does.run => 'ran ${_count(these.length, 'command')}',
          _Does.read => 'read ${_files(these)}',
          _Does.search => 'searched',
          _Does.other => 'used ${_count(these.length, 'tool')}',
        },
  ].join(', ');
  return words[0].toUpperCase() + words.substring(1);
}

/// Each file once. A tool that names none is one; how many a patch changed that came cut is not known.
String _files(Iterable<ChatItem> tools) {
  final named = <String>{};
  var others = 0;
  for (final tool in tools) {
    final files = tool.input?.files;
    if (files == null) return 'files';
    files.isEmpty ? others++ : named.addAll(files);
  }
  return _count(named.length + others, 'file');
}

String _count(int count, String what) => '$count $what${count == 1 ? '' : 's'}';

/// What the agent did between two messages, in one line that opens.
class ChatRunRow extends StatelessWidget {
  const ChatRunRow({
    super.key,
    required this.run,
    required this.atWork,
    required this.onTap,
  });

  final ChatRun run;

  /// The agent works, and this is the newest thing in the chat: it says the step, and not yet what was done.
  final bool atWork;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final ink = AppPalette.textSecondary, style = AppType.caption(color: ink);
    final step = run.tools.last;
    final failed = run.tools.where((tool) => tool.toolError).length;
    return _FoldButton(
      open: run.open,
      onTap: onTap,
      child: _Line(
        height: runRowHeight + 2 * runRowReach,
        mark: atWork
            ? _toolMark(step, ink)
            : Icon(LucideIcons.squareTerminal, size: _markSize, color: ink),
        children: [
          Flexible(
            child: atWork
                ? _ToolWords(step, name: ink, ink: ink)
                : Text(
                    whatWasDone(run.tools),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: style,
                  ),
          ),
          // Never cut, and never red: whether the turn itself ended badly is not told.
          if (!atWork && failed > 0)
            Padding(
              padding: const EdgeInsets.only(left: AppSpace.xs),
              child: Text('· $failed failed', maxLines: 1, style: style),
            ),
          const SizedBox(width: AppSpace.xs),
          _Mark(
            Icon(
              run.open
                  ? LucideIcons.chevronDown300
                  : LucideIcons.chevronRight300,
              size: _markSize,
              color: ink,
            ),
          ),
        ],
      ),
    );
  }
}

/// One tool the agent ran, on one line: [alone], or in its open run. Opened, it shows all it was given.
class ChatToolLine extends StatelessWidget {
  const ChatToolLine({
    super.key,
    required this.item,
    required this.alone,
    this.under = 0,
    required this.onTap,
  });

  final ChatItem item;
  final bool alone;

  /// The room to what comes next.
  final double under;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final given = item.input?.given ?? '';
    final open = item.open && given.isNotEmpty;
    final ink = item.toolError
        ? Theme.of(context).colorScheme.error
        : AppPalette.textSecondary;
    final line = _Line(
      height: alone ? runRowHeight + 2 * runRowReach : runLineHeight,
      mark: _toolMark(item, ink),
      children: [
        Flexible(
          child: _ToolWords(
            item,
            name: AppPalette.textPrimary,
            ink: ink,
            whole: open,
          ),
        ),
      ],
    );
    return Padding(
      padding: EdgeInsets.only(bottom: under),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (given.isEmpty)
            line
          else
            _FoldButton(open: open, onTap: onTap, child: line),
          if (open)
            Padding(
              padding: EdgeInsets.only(
                left: _markSize + AppSpace.s,
                // More room than over it: it belongs to its own line, not to what comes next.
                bottom: AppSpace.s + (alone ? runRowReach : 0),
              ),
              child: SelectableText(
                given,
                style: AppType.monoMeta(color: AppPalette.textSecondary),
              ),
            ),
        ],
      ),
    );
  }
}

const double _markSize = 14;

/// A line of words at the usual text size. One in the code type is as high, so the two stand level.
const double _lineHeight = 16;

Widget _toolMark(ChatItem tool, Color color) => tool.toolDone || tool.toolOver
    ? Icon(
        // Its end not heard, it is not said to have gone well.
        !tool.toolDone
            ? LucideIcons.dot
            : tool.toolError
            ? LucideIcons.x
            : LucideIcons.check,
        size: _markSize,
        color: color,
      )
    : CircularProgressIndicator(
        strokeWidth: 1.6,
        // Else half of the stroke lies outside, and it is larger than the other marks.
        strokeAlign: CircularProgressIndicator.strokeAlignInside,
        color: AppPalette.textSecondary,
      );

/// What the agent says of a tool, else its name and what it was given: cut at the line's end, or [whole].
class _ToolWords extends StatelessWidget {
  const _ToolWords(
    this.tool, {
    required this.name,
    required this.ink,
    this.whole = false,
  });

  final ChatItem tool;
  final Color name;
  final Color ink;
  final bool whole;

  @override
  Widget build(BuildContext context) {
    Text words(String text, TextStyle style) => Text(
      text,
      maxLines: whole ? null : 1,
      overflow: whole ? null : TextOverflow.ellipsis,
      style: style,
    );
    if (tool.input?.says case final says?) {
      return words(says, AppType.caption(color: ink));
    }
    final called = words(
      tool.tool ?? 'Tool',
      AppType.caption(color: name, fontWeight: FontWeight.w600),
    );
    if (tool.text.isEmpty) return called;
    return Row(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        // A long name, as a tool of an MCP server has, leaves room for what it was given.
        ConstrainedBox(
          constraints: BoxConstraints(
            maxWidth: MediaQuery.sizeOf(context).width / 2,
          ),
          child: called,
        ),
        const SizedBox(width: AppSpace.s),
        Flexible(
          child: words(
            tool.text,
            AppType.monoMeta(
              color: ink,
              height: _lineHeight / AppType.monoMetaSize,
            ),
          ),
        ),
      ],
    );
  }
}

/// A mark and what stands beside it, [height] high, or higher as the text is larger. Its first line of words stays where
/// it is as they wrap.
class _Line extends StatelessWidget {
  const _Line({
    required this.height,
    required this.mark,
    required this.children,
  });

  final double height;
  final Widget mark;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => Container(
    constraints: BoxConstraints(minHeight: height),
    padding: EdgeInsets.symmetric(vertical: (height - _lineHeight) / 2),
    child: DefaultTextStyle.merge(
      style: const TextStyle(height: _lineHeight / AppType.captionSize),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _Mark(mark),
          const SizedBox(width: AppSpace.s),
          ...children,
        ],
      ),
    ),
  );
}

/// A mark, level with the first line of the words beside it at any text size.
class _Mark extends StatelessWidget {
  const _Mark(this.mark);

  final Widget mark;

  @override
  Widget build(BuildContext context) => SizedBox(
    height:
        MediaQuery.textScalerOf(context).scale(AppType.captionSize) *
        _lineHeight /
        AppType.captionSize,
    child: Center(
      child: SizedBox.square(dimension: _markSize, child: mark),
    ),
  );
}

/// All of [child] folds and opens, and stays where it is on the glass.
class _FoldButton extends StatelessWidget {
  const _FoldButton({
    required this.open,
    required this.onTap,
    required this.child,
  });

  final bool open;
  final VoidCallback onTap;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    void tap() {
      ChatPlace.hold(context);
      onTap();
    }

    return Semantics(
      container: true,
      button: true,
      expanded: open,
      onTap: tap,
      child: RawGestureDetector(
        behavior: HitTestBehavior.opaque,
        excludeFromSemantics: true,
        gestures: {
          _Tap: GestureRecognizerFactoryWithHandlers<_Tap>(
            _Tap.new,
            (recognizer) => recognizer.onTap = tap,
          ),
        },
        child: child,
      ),
    );
  }
}

/// A tap that is no long press. One heard as such, beside a plain tap, would keep a finger that rests here first from
/// moving the chat.
class _Tap extends TapGestureRecognizer {
  @override
  Duration get deadline => kLongPressTimeout;

  @override
  void didExceedDeadline() => resolve(GestureDisposition.rejected);
}
