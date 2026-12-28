import 'dart:async';

import 'package:flutter/widgets.dart';

/// Scrolls its child into view when it first appears: on a short window it
/// would otherwise land below the fold. A new [key] is a new appearance.
class RevealOnShow extends StatefulWidget {
  const RevealOnShow({super.key, required this.child});

  final Widget child;

  @override
  State<RevealOnShow> createState() => _RevealOnShowState();
}

class _RevealOnShowState extends State<RevealOnShow> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(Scrollable.ensureVisible(context, alignment: 1));
    });
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
