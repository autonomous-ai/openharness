// Machines in the smallest windows, in the faces it is drawn in: why a computer can't be opened is read
// beside its buttons, without scrolling, and New in its row, also under this computer's own notices.
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/account_devices.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/widgets/desktop_chrome.dart';
import 'package:harness/widgets/swarm_resource_preview.dart';

import 'box_render_preview_test.dart' show loadPreviewFonts;
import 'support/devices_app.dart';
import 'support/resource_picker.dart';
import 'support/workspace_tools.dart';

const _here = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const _m2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

void main() {
  setUpAll(loadPreviewFonts);

  for (final (name, ask, waits, line, todo, button) in [
    (
      'held back',
      LinkAsk.setUpAgain,
      true,
      'M2 needs a new sign-in',
      'Its access was removed by Phone, a device you haven’t confirmed. Check your devices, then remove M2 and sign in on it again.',
      'Remove',
    ),
    (
      'removed',
      LinkAsk.removed,
      false,
      'M2 was removed from your account. Remove it here, then sign in to Harness on it again.',
      'M2 was removed from your account. Remove it here, then sign in to Harness on it again.',
      'Remove',
    ),
    (
      'refuses this computer',
      LinkAsk.refused,
      false,
      'M2 doesn’t let this computer in. Look on M2: it says what to do.',
      'In Tim on M2: Machines, MacBook. Without Tim, run there: harness devices list',
      'Try again',
    ),
  ]) {
    for (final size in const [Size(800, 600), Size(880, 560)]) {
      for (final notices in [false, true]) {
        testWidgets(
          '$name, ${size.width.round()}x${size.height.round()}${notices ? ', two notices up' : ''}: said beside its buttons, New in its row',
          (tester) async {
            tester.view.devicePixelRatio = 1;
            tester.view.physicalSize = size;
            addTearDown(tester.view.reset);
            final listed = ask != LinkAsk.removed;
            final app = FakeDevicesApp()
              ..devices = AccountDevices.fromDaemon({
                'members': [
                  if (listed)
                    {
                      'pub': 'm2-key',
                      'label': 'M2',
                      'kind': 'machine',
                      'machineId': _m2,
                      'addedAt': 1,
                      'fingerprint': fakeFingerprint,
                      'self': false,
                      'pending': true,
                      'waits': waits,
                      'heldBy': 'Phone',
                    },
                ],
                'pending': [if (listed) 'm2-key'],
                if (notices) ...{
                  'conflict': {
                    'pub': 'old',
                    'label': 'MacBook',
                    'fingerprint': fakeFingerprint,
                    'addedAt': 5,
                    'afterJoin': true,
                  },
                  'registerError': 'TOO_MANY',
                },
              });
            addTearDown(app.dispose);
            for (final (id, label) in [(_here, 'MacBook'), (_m2, 'M2')]) {
              final machine = Machine(
                machineId: id,
                name: label,
                authMode: MachineAuthMode.remote,
              );
              app.machines = [...app.machines, machine];
              app.machineStates[id] = MachineState(machine)
                ..localOnly = id == _here
                ..nodeOnline = id == _here || ask != LinkAsk.refused
                ..agentLoadStatus = AgentLoadStatus.loaded;
            }
            app.stateOf(_m2)!
              ..needsLink = true
              ..linkAsk = ask;
            await tester.pumpWidget(
              MaterialApp(
                theme: grid.buildAppTheme(brightness: Brightness.light),
                home: SwarmScreen(notifier: app, nativeTabs: false),
              ),
            );
            await tester.pumpAndSettle();
            await openWorkspaceManagement(tester, 'machines');
            await tester.pumpAndSettle();
            await selectResource(tester, 'machine:$_m2');
            await tester.pumpAndSettle();
            expect(tester.takeException(), isNull);
            for (final notice in [
              'account-devices-conflict',
              'account-devices-refused',
            ]) {
              expect(
                find.byKey(Key(notice)),
                notices ? findsOneWidget : findsNothing,
              );
            }

            void seen(Finder text) {
              expect(text, findsOneWidget);
              final view = tester.getRect(
                find
                    .ancestor(of: text, matching: find.byType(Scrollable))
                    .first,
              );
              final at = tester.getRect(text);
              expect(at.top, greaterThanOrEqualTo(view.top));
              expect(at.bottom, lessThanOrEqualTo(view.bottom));
            }

            seen(find.text(line));
            // What to do as well, not only what is wrong. Lower and with both notices up, there is no
            // room for the longest words: they scroll.
            if (!listed || !notices || size.height >= 600) {
              seen(find.text(todo));
            }
            // One that is off as well says so too, and one that is new.
            seen(
              find.text(
                [
                  if (!listed) 'Removed',
                  if (ask == LinkAsk.refused) 'Offline',
                  if (listed) 'New',
                ].join(' · '),
              ),
            );
            // Nothing twice.
            for (final said in ['removed', 'sign in', 'Look on M2']) {
              final lines = find.descendant(
                of: find.byType(SwarmResourcePreview),
                matching: find.textContaining(said),
              );
              expect(
                lines.evaluate().length,
                lessThanOrEqualTo(1),
                reason: said,
              );
            }
            expect(
              find.widgetWithText(DesktopPill, button).hitTestable(),
              findsOneWidget,
            );
            if (listed) {
              final row = find.textContaining('Not connected');
              seen(row);
              final drawn = tester.renderObject<RenderParagraph>(
                find.descendant(of: row, matching: find.byType(RichText)),
              );
              final text = drawn.text.toPlainText();
              final at = text.indexOf('New');
              expect(at, isNonNegative);
              final boxes = drawn.getBoxesForSelection(
                TextSelection(baseOffset: at, extentOffset: at + 3),
              );
              // Behind the ellipsis nothing is drawn.
              expect(boxes, isNotEmpty, reason: text);
              final wide = boxes.last.right - boxes.first.left;
              expect(wide, greaterThan(10), reason: text);
              expect(
                boxes.last.right,
                lessThanOrEqualTo(drawn.size.width),
                reason: text,
              );
            }
            await tester.pumpWidget(const SizedBox());
          },
        );
      }
    }
  }
}
