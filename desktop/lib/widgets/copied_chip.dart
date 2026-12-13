import 'package:flutter/material.dart';

import '../shared/theme/app_icons.dart';
import '../shared/theme/app_theme.dart' as grid;

/// "Copied", by the pointer for a moment after a mouse selection in a terminal
/// pane goes to the clipboard (#5118). A tooltip's surface, since it is one in
/// all but trigger: the menu fill, hairline rim, radius and lift.
class CopiedChip extends StatelessWidget {
  const CopiedChip({super.key});

  /// Centered just above [point], kept inside the box it fills; it takes no
  /// pointer, so the next click lands on the terminal under it.
  static Widget above(Offset point) => IgnorePointer(
    child: CustomSingleChildLayout(
      delegate: _AbovePoint(point),
      child: const CopiedChip(),
    ),
  );

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final tooltip = TooltipTheme.of(context);
    final style = tooltip.textStyle;
    return DecoratedBox(
      decoration: tooltip.decoration ?? const BoxDecoration(),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          spacing: 6,
          children: [
            Icon(AppIcons.check, size: 16, color: style?.color),
            Text('Copied', style: style),
          ],
        ),
      ),
    );
  }
}

class _AbovePoint extends SingleChildLayoutDelegate {
  const _AbovePoint(this.point);

  final Offset point;

  /// Clear of the I-beam, so the chip never sits on the text just selected.
  static const _gap = 8.0;

  @override
  BoxConstraints getConstraintsForChild(BoxConstraints constraints) =>
      constraints.loosen();

  @override
  Offset getPositionForChild(Size size, Size childSize) => Offset(
    (point.dx - childSize.width / 2).clamp(
      0,
      (size.width - childSize.width).clamp(0, double.infinity),
    ),
    (point.dy - _gap - childSize.height).clamp(
      0,
      (size.height - childSize.height).clamp(0, double.infinity),
    ),
  );

  @override
  bool shouldRelayout(_AbovePoint oldDelegate) => oldDelegate.point != point;
}
