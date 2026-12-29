import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/pane_arrangement.dart';
import 'package:harness/widgets/pane_resize_handle.dart';

final _arrangement = PaneArrangement(const [
  Rect.fromLTRB(0, 0, .7, 1),
  Rect.fromLTRB(.7, 0, 1, 1),
]);

Future<void> _pump(
  WidgetTester tester, {
  required List<(PaneArrangement, bool)> changes,
  VoidCallback? onReset,
}) => tester.pumpWidget(
  MaterialApp(
    home: Center(
      child: SizedBox(
        width: 8,
        height: 200,
        child: PaneResizeHandle(
          arrangement: _arrangement,
          divider: _arrangement.dividers.single,
          extent: const Size(800, 200),
          minimum: const Size(.1, .1),
          onChanged: (arrangement, persist) =>
              changes.add((arrangement, persist)),
          onLeave: () {},
          onReset: onReset,
        ),
      ),
    ),
  ),
);

Future<void> _doubleClick(WidgetTester tester) async {
  final handle = find.byType(PaneResizeHandle);
  await tester.tap(handle);
  await tester.pump(const Duration(milliseconds: 50));
  await tester.tap(handle);
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('with onReset, a double-click resets, and the tooltip and hint '
      'say so', (tester) async {
    final changes = <(PaneArrangement, bool)>[];
    var resets = 0;
    await _pump(tester, changes: changes, onReset: () => resets++);

    expect(
      tester.widget<Tooltip>(find.byType(Tooltip)).message,
      'Drag to resize panes · Double-click to reset',
    );
    expect(
      tester.getSemantics(find.bySemanticsLabel('Resize pane columns')).hint,
      'Arrow keys resize. Double-click resets. Escape returns to the pane.',
    );

    await _doubleClick(tester);
    expect(resets, 1);
    expect(changes, isEmpty);
  });

  testWidgets('without onReset, a double-click balances, as the grid\'s '
      'dividers do', (tester) async {
    final changes = <(PaneArrangement, bool)>[];
    await _pump(tester, changes: changes);

    expect(
      tester.widget<Tooltip>(find.byType(Tooltip)).message,
      'Drag to resize panes · Double-click to balance',
    );

    await _doubleClick(tester);
    final balanced = _arrangement.resize(
      _arrangement.dividers.single,
      _arrangement.balancedPosition(_arrangement.dividers.single),
      minimum: const Size(.1, .1),
    );
    expect(changes, hasLength(1));
    expect(changes.single.$1.tiles, balanced.tiles);
    expect(changes.single.$2, isTrue);
  });
}
