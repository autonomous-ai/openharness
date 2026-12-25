import 'dart:io';
import 'dart:math' show max;

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import 'package:harness_mobile/shared/theme/app_space.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/app_type.dart';
import 'package:harness_mobile/state/box_attachments.dart';
import 'package:harness_mobile/state/sent_message_words.dart';

/// A small picture's side, and the least a finger is given.
const _side = 56.0, _target = 44.0;

/// The pictures and files over the words of a message box: pictures side by side, files by their name (#6162). No higher
/// than a row of pictures and three files; the rest scrolls, and so does all of it where the box has less room.
class ChatAttached extends StatelessWidget {
  const ChatAttached({
    super.key,
    required this.items,
    this.onTap,
    this.onRemove,
  });

  final List<BoxAttachment> items;

  /// Opens a picture, or tries again what was not sent.
  final ValueChanged<BoxAttachment>? onTap;
  final ValueChanged<BoxAttachment>? onRemove;

  @override
  Widget build(BuildContext context) {
    final pictures = _of(Attached.picture), files = _of(Attached.file);
    final fileHeight = max(
      _target,
      MediaQuery.textScalerOf(context).scale(AppType.captionSize) * 2,
    );
    return SingleChildScrollView(
      primary: false,
      // Its end is in sight: the file picked last, and what is said under them.
      reverse: true,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (pictures.isNotEmpty)
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              // The one picked last is in sight.
              reverse: true,
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  for (final (i, item) in pictures.indexed)
                    Padding(
                      padding: EdgeInsets.only(left: i == 0 ? 0 : AppSpace.s),
                      child: _picture(context, item),
                    ),
                ],
              ),
            ),
          if (files.isNotEmpty)
            ConstrainedBox(
              constraints: BoxConstraints(maxHeight: 3 * fileHeight),
              child: SingleChildScrollView(
                primary: false,
                reverse: true,
                child: Column(
                  children: [
                    for (final item in files)
                      SizedBox(height: fileHeight, child: _file(context, item)),
                  ],
                ),
              ),
            ),
          for (final what in Attached.values)
            if (items.any(
              (item) =>
                  item.what == what && item.state == AttachedState.unknown,
            ))
              Padding(
                padding: const EdgeInsets.only(top: AppSpace.xs),
                child: Text(
                  attachedLeft(what),
                  style: AppType.caption(color: AppPalette.textSecondary),
                ),
              ),
        ],
      ),
    );
  }

  List<BoxAttachment> _of(Attached what) => [
    for (final item in items)
      if (item.what == what) item,
  ];

  Widget _picture(BuildContext context, BoxAttachment item) {
    final side = (2 * _side * MediaQuery.devicePixelRatioOf(context)).round();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            _tappable(
              item,
              name: 'Picture',
              child: SizedBox.square(
                dimension: _side,
                child: Stack(
                  fit: StackFit.expand,
                  children: [
                    Opacity(
                      opacity: item.state == AttachedState.there ? 1 : 0.4,
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(10),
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
                            errorBuilder: (_, _, _) => Icon(
                              LucideIcons.image300,
                              size: 18,
                              color: AppPalette.textFaint,
                            ),
                          ),
                        ),
                      ),
                    ),
                    if (item.state == AttachedState.onItsWay)
                      Center(
                        child: SmallSpinner(color: AppPalette.textPrimary),
                      ),
                  ],
                ),
              ),
            ),
            if (item.state == AttachedState.notSent) _cross(item, _side),
          ],
        ),
        if (item.state == AttachedState.notSent) _notSentIn(context),
      ],
    );
  }

  Widget _file(BuildContext context, BoxAttachment item) => Row(
    children: [
      Expanded(
        child: _tappable(
          item,
          name: item.name,
          child: Row(
            children: [
              Icon(
                LucideIcons.paperclip300,
                size: 14,
                color: AppPalette.textFaint,
              ),
              const SizedBox(width: AppSpace.s),
              Flexible(
                child: Text(
                  item.name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppType.caption(
                    color: item.state == AttachedState.there
                        ? AppPalette.textPrimary
                        : AppPalette.textSecondary,
                  ),
                ),
              ),
              if (item.state == AttachedState.onItsWay) ...[
                const SizedBox(width: AppSpace.s),
                SmallSpinner(color: AppPalette.textSecondary),
              ],
              if (item.state == AttachedState.notSent) ...[
                const SizedBox(width: AppSpace.s),
                _notSentIn(context),
              ],
            ],
          ),
        ),
      ),
      if (item.state == AttachedState.notSent) _cross(item, _target),
    ],
  );

  /// [child] as [item] itself: what it is and where it is, read aloud in one.
  Widget _tappable(
    BoxAttachment item, {
    required String name,
    required Widget child,
  }) {
    // There is no page to show a file on.
    final taps =
        item.what == Attached.picture || item.state == AttachedState.notSent;
    final onTap = !taps || this.onTap == null ? null : () => this.onTap!(item);
    return Semantics(
      container: true,
      button: onTap != null,
      label: switch (item.state) {
        AttachedState.onItsWay => '$name. On its way',
        AttachedState.there => name,
        AttachedState.notSent => '$name. Not sent, try again',
        AttachedState.unknown => "$name. May still be in the agent's prompt",
      },
      excludeSemantics: true,
      onTap: onTap,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: child,
      ),
    );
  }

  /// Beside what it takes off, not on it: a near miss neither opens it nor tries again.
  Widget _cross(BoxAttachment item, double height) {
    final onTap = onRemove == null ? null : () => onRemove!(item);
    return Semantics(
      container: true,
      button: true,
      label: 'Remove',
      excludeSemantics: true,
      onTap: onTap,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: SizedBox(
          width: _target,
          height: height,
          child: Icon(
            LucideIcons.x300,
            size: 14,
            color: AppPalette.textSecondary,
          ),
        ),
      ),
    );
  }

  /// Said by what it stands under too, so it is read aloud there alone.
  Widget _notSentIn(BuildContext context) => ExcludeSemantics(
    child: Text(
      'Not sent',
      maxLines: 1,
      style: AppType.caption(color: Theme.of(context).colorScheme.error),
    ),
  );
}

/// The app's small spinner.
class SmallSpinner extends StatelessWidget {
  const SmallSpinner({super.key, required this.color});

  final Color color;

  @override
  Widget build(BuildContext context) => SizedBox.square(
    dimension: 14,
    child: CircularProgressIndicator(
      strokeWidth: 1.6,
      // Else half of the stroke is outside, and cut off at the end of a file's row.
      strokeAlign: CircularProgressIndicator.strokeAlignInside,
      color: color,
    ),
  );
}
