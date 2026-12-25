import 'package:flutter/widgets.dart';

/// A page over what stands at its foot. Each of the foot is laid out first, from the top one down, and is told the height
/// there is; the page has what they leave.
///
/// A [Column] tells nobody but an [Expanded] how much there is, so a message box with pictures in it ran out under the
/// keyboard of a small phone.
class OverFoot extends StatelessWidget {
  const OverFoot({super.key, required this.children});

  /// The page, then its foot.
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => CustomMultiChildLayout(
    delegate: _OverFootLayout(children.length),
    children: [
      for (final (i, child) in children.indexed)
        // From the last one up: it is the same one still when another comes to stand over it.
        LayoutId(id: i == 0 ? 0 : children.length - i, child: child),
    ],
  );
}

class _OverFootLayout extends MultiChildLayoutDelegate {
  _OverFootLayout(this.count);

  final int count;

  @override
  void performLayout(Size size) {
    var left = size.height;
    final heights = <int, double>{};
    for (var id = count - 1; id > 0; id--) {
      final laid = layoutChild(
        id,
        BoxConstraints(
          minWidth: size.width,
          maxWidth: size.width,
          maxHeight: left,
        ),
      );
      left -= heights[id] = laid.height;
    }
    layoutChild(0, BoxConstraints.tight(Size(size.width, left)));
    positionChild(0, Offset.zero);
    for (final MapEntry(key: id, value: height) in heights.entries) {
      positionChild(id, Offset(0, left));
      left += height;
    }
  }

  @override
  bool shouldRelayout(_OverFootLayout old) => old.count != count;
}
