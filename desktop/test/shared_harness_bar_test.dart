import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/sharing/shared_harness_bar.dart';

void main() {
  Future<void> pump(WidgetTester tester, {bool? viewOnly}) =>
      tester.pumpWidget(
        MaterialApp(
          theme: grid.buildAppTheme(brightness: Brightness.dark),
          home: Scaffold(
            body: viewOnly == null
                ? SharedHarnessBar(
                    name: 'Climate dashboard',
                    status: SharedPaneStatus.live,
                    commentsSelected: false,
                    onToggleComments: () {},
                    onClose: () {},
                  )
                : SharedHarnessBar(
                    name: 'Climate dashboard',
                    status: SharedPaneStatus.live,
                    commentsSelected: false,
                    onToggleComments: () {},
                    onClose: () {},
                    viewOnly: viewOnly,
                  ),
          ),
        ),
      );

  testWidgets('says View only for a read share', (tester) async {
    await pump(tester);
    expect(find.text('View only'), findsOneWidget);
    await pump(tester, viewOnly: true);
    expect(find.text('View only'), findsOneWidget);
  });

  testWidgets('names no permission for a write share', (tester) async {
    await pump(tester, viewOnly: false);
    expect(find.text('View only'), findsNothing);
    expect(find.text('Live'), findsOneWidget);
  });
}
