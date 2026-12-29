import 'package:flutter/material.dart';

import '../core/runtime_platform.dart';
import 'transient_menus.dart';

/// Detaches the native web view that Linux and Windows draw above the Flutter
/// window (GTK's overlay, WebView2's window) while Flutter draws there, and
/// while a [TickerMode] mutes it (a pane culled out of view, #5612), where
/// Flutter draws nothing of it. The controller stays with its owner,
/// retaining the loaded page until the widget returns.
class NativeWebViewHost extends StatelessWidget {
  const NativeWebViewHost({
    super.key,
    required this.child,
    this.visible = true,
  });

  final Widget child;
  final bool visible;

  @override
  Widget build(BuildContext context) {
    if (!RuntimePlatform.isLinux && !RuntimePlatform.isWindows) return child;
    final routeCovered = ModalRoute.isCurrentOf(context) == false;
    final muted = !TickerMode.valuesOf(context).enabled;
    return ValueListenableBuilder<bool>(
      valueListenable: transientMenusVisible,
      builder: (_, menuVisible, child) =>
          !visible || muted || routeCovered || menuVisible
          ? const SizedBox.shrink()
          : child!,
      child: child,
    );
  }
}

/// Reserves Flutter's foreground while a workspace overlay is present.
/// A hidden overlay releases its reservation without losing its own state.
class NativeWebViewCover extends StatefulWidget {
  const NativeWebViewCover({
    super.key,
    required this.child,
    this.active = true,
  });

  final Widget child;
  final bool active;

  @override
  State<NativeWebViewCover> createState() => _NativeWebViewCoverState();
}

class _NativeWebViewCoverState extends State<NativeWebViewCover> {
  VoidCallback? _release;

  void _sync() {
    if (widget.active) {
      _release ??= registerTransientMenu();
    } else {
      _release?.call();
      _release = null;
    }
  }

  @override
  void initState() {
    super.initState();
    _sync();
  }

  @override
  void didUpdateWidget(NativeWebViewCover oldWidget) {
    super.didUpdateWidget(oldWidget);
    _sync();
  }

  @override
  void dispose() {
    _release?.call();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
