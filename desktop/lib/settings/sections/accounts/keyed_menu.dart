import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../../shared/widgets/app_menu.dart';

/// An [AppDropdown] that a key opens on its first row: the arrows go on from there, and not past the menu to what is
/// under it. A click lights no row.
class KeyedMenu extends StatefulWidget {
  const KeyedMenu({
    super.key,
    required this.rows,
    required this.button,
    this.width = AppDropdown.defaultWidth,
  });

  /// The first of them takes the focus node.
  final List<Widget> Function(FocusNode first) rows;

  /// The control, which opens and closes the menu.
  final Widget Function(VoidCallback toggle) button;
  final double width;

  @override
  State<KeyedMenu> createState() => _KeyedMenuState();
}

class _KeyedMenuState extends State<KeyedMenu> {
  final _menu = MenuController();
  final _first = FocusNode(debugLabel: 'First menu row');

  @override
  void dispose() {
    _first.dispose();
    super.dispose();
  }

  void _toggle() {
    if (_menu.isOpen) return _menu.close();
    final byKey = HardwareKeyboard.instance.logicalKeysPressed.isNotEmpty;
    _menu.open();
    if (!byKey) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      // A long menu opens on its search.
      final rows = widget.rows(_first).whereType<AppMenuItem>().length;
      if (mounted && _menu.isOpen && rows <= AppDropdown.defaultSearchAfter) {
        _first.requestFocus();
      }
    });
  }

  @override
  Widget build(BuildContext context) => AppDropdown(
    controller: _menu,
    width: widget.width,
    children: widget.rows(_first),
    child: widget.button(_toggle),
  );
}
