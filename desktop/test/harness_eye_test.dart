// Harness Eye M3 (#5158): the Eye's card and page on the Devices tab, read from `dial_status.eye`
// (docs/plans/2026-12-11-eye-host-design.md). The page only reads: State and Activity, never a picture.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/devices/devices_controller.dart';
import 'package:harness/devices/devices_screen.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/app_state.dart';
import 'package:harness/state/dial_status.dart';

import 'devices_controller_test.dart' show deviceStatus;
import 'swarm_state_test.dart' show MemoryStore, createApp;

final _start = DateTime(2026, 12, 14, 9, 30);

Map<String, Object?> _entry(
  int i, {
  String kind = 'look',
  int? secs,
  String outcome = 'sent',
}) => {
  'at': _start.add(Duration(seconds: i)).millisecondsSinceEpoch,
  'agent': 'Builder$i',
  'lab': 'Anthropic',
  'kind': kind,
  'secs': ?secs,
  'outcome': outcome,
};

Map<String, Object?> _eye({
  bool plugged = true,
  bool on = true,
  String lens = 'clear',
  bool aimed = true,
  List<Map<String, Object?>> activity = const [],
}) => {
  'id': 'eye',
  'state': {'plugged': plugged, 'on': on, 'lens': lens, 'aimed': aimed},
  'activity': activity,
};

String _clock(int i) {
  final at = _start.add(Duration(seconds: i));
  String two(int n) => n.toString().padLeft(2, '0');
  return '${two(at.hour)}:${two(at.minute)}:${two(at.second)}';
}

/// The local frame the devices process sends: a dial (when [dial]) and the Eye (when [eye]).
DialStatus _frame({bool dial = true, Map<String, Object?>? eye}) => DialStatus(
  attached: dial,
  devices: [if (dial) deviceStatus('port')],
  eye: HarnessEye.fromJson(eye),
);

void main() {
  group('HarnessEye.fromJson', () {
    test('reads state and activity, oldest first, and nothing else', () {
      final eye = HarnessEye.fromJson({
        ..._eye(
          lens: 'unknown',
          activity: [
            {..._entry(0), 'path': '/tmp/eye/look.jpg', 'bytes': 'AAAA'},
            _entry(1, kind: 'listen', secs: 5, outcome: 'fail-off'),
          ],
        ),
        'image': 'AAAA',
      })!;
      expect(eye.id, 'eye');
      expect(eye.plugged && eye.on && eye.aimed, isTrue);
      expect(eye.lens, EyeLens.unknown);
      expect(eye.activity.map((a) => a.agent), ['Builder0', 'Builder1']);
      expect(eye.activity.last.kind, EyeKind.listen);
      expect(eye.activity.last.secs, 5);
      expect(eye.activity.last.outcome, 'fail-off');
      expect(eye.activity.first.at, _start);
    });

    test('keeps the newest 20 and drops an entry it cannot read', () {
      final eye = HarnessEye.fromJson(
        _eye(
          activity: [
            for (var i = 0; i < 25; i++) _entry(i),
            {'at': 'soon', 'agent': 'x', 'kind': 'look', 'outcome': 'sent'},
            {..._entry(30), 'kind': 'stare'},
          ],
        ),
      )!;
      expect(eye.activity, hasLength(20));
      expect(eye.activity.first.agent, 'Builder5');
      expect(eye.activity.last.agent, 'Builder24');
    });

    test('refuses a frame without its id or state', () {
      expect(HarnessEye.fromJson(null), isNull);
      expect(HarnessEye.fromJson({'state': _eye()['state']}), isNull);
      expect(HarnessEye.fromJson({'id': 'eye', 'activity': []}), isNull);
    });
  });

  group('dial_status.eye', () {
    Future<void> event(AppNotifier app, Map<String, Object?> payload) => app
        .handleEventForTest('m', {'type': 'dial_status', 'payload': payload});

    test('reaches this computer\'s window', () async {
      final app = createApp();
      addTearDown(app.dispose);
      app.machineStates['m']!.localOnly = true;
      await event(app, {'attached': false, 'eye': _eye()});
      expect(app.dial.status.eye?.plugged, isTrue);
      await event(app, {'attached': false});
      expect(app.dial.status.eye, isNull);
    });

    test('from another computer shows no Eye', () async {
      final app = createApp();
      addTearDown(app.dispose);
      await event(app, {'attached': false, 'eye': _eye()});
      expect(app.dial.status.eye, isNull);
    });

    test('a lost connection drops the Eye', () {
      final dial = DialState()..apply(_frame(eye: _eye()));
      dial.disconnect();
      expect(dial.status.eye, isNull);
    });
  });

  group('Devices', () {
    Future<DialState> pump(
      WidgetTester tester,
      DialStatus frame, {
      Brightness brightness = Brightness.light,
    }) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1280, 940);
      addTearDown(tester.view.reset);
      grid.AppTheme.brightness.value = brightness;
      final dial = DialState();
      final controller = DevicesController(
        dial: dial,
        accountId: 'eye',
        storage: MemoryStore(),
        sendSettings: (_, _) async => true,
      );
      addTearDown(controller.dispose);
      await controller.load();
      dial.apply(frame);
      await tester.pumpWidget(
        MaterialApp(
          theme: grid.buildAppTheme(brightness: brightness),
          home: Scaffold(
            body: grid.BrightnessScope(
              child: DevicesScreen(controller: controller, dial: dial),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      return dial;
    }

    Finder eyeCard() => find.byKey(const ValueKey('device-card-eye'));

    testWidgets('the card opens a page with State and Activity, newest first', (
      tester,
    ) async {
      await pump(
        tester,
        _frame(
          eye: _eye(
            lens: 'unknown',
            aimed: false,
            activity: [
              _entry(1, outcome: 'fail-dark'),
              _entry(2, kind: 'listen', secs: 5),
              _entry(3, kind: 'listen', outcome: 'timeout'),
            ],
          ),
        ),
      );
      expect(eyeCard(), findsOneWidget);
      expect(
        find.descendant(of: eyeCard(), matching: find.text('Harness Eye')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: eyeCard(), matching: find.text('SenseCAP Watcher')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: eyeCard(), matching: find.text('USB')),
        findsOneWidget,
      );
      expect(find.text('2 devices'), findsOneWidget);
      // The dial is shown first; nothing of the Eye's page yet.
      expect(find.byKey(const ValueKey('eye-page')), findsNothing);

      await tester.tap(eyeCard());
      await tester.pumpAndSettle();
      final page = find.byKey(const ValueKey('eye-page'));
      expect(page, findsOneWidget);
      expect(
        find.text('SenseCAP Watcher · This computer · USB'),
        findsOneWidget,
      );
      expect(find.text('Edit details'), findsNothing);
      Finder inPage(String text) =>
          find.descendant(of: page, matching: find.text(text));
      for (final text in [
        'State',
        'Lens',
        'Not checked',
        'Aimed',
        'No',
        'Eye',
        'On',
        'Activity',
        'Builder3 listened',
        'Builder2 listened 5 s',
        'Builder1 looked',
        'No turn',
        'Sent',
        'Too dark',
        _clock(1),
      ]) {
        expect(inPage(text), findsOneWidget, reason: text);
      }
      expect(inPage('Anthropic'), findsNWidgets(3));
      final rows = [
        for (final who in [
          'Builder3 listened',
          'Builder2 listened 5 s',
          'Builder1 looked',
        ])
          tester.getTopLeft(inPage(who)).dy,
      ];
      expect(rows, orderedEquals([...rows]..sort()));

      // Back to the dial.
      await tester.tap(find.byType(DeviceCard));
      await tester.pumpAndSettle();
      expect(page, findsNothing);
    });

    testWidgets('no entries: no Activity section; covered, off', (
      tester,
    ) async {
      await pump(tester, _frame(eye: _eye(lens: 'covered', on: false)));
      await tester.tap(eyeCard());
      await tester.pumpAndSettle();
      final page = find.byKey(const ValueKey('eye-page'));
      expect(
        find.descendant(of: page, matching: find.text('Covered')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: page, matching: find.text('Off')),
        findsOneWidget,
      );
      expect(find.text('Activity'), findsNothing);
    });

    testWidgets('20 entries show 20 rows; a path or bytes show nowhere', (
      tester,
    ) async {
      await pump(
        tester,
        _frame(
          eye: {
            ..._eye(
              activity: [
                for (var i = 0; i < 20; i++)
                  {..._entry(i), 'path': '/private/eye-$i.jpg'},
              ],
            ),
            'image': 'iVBORw0KGgo',
          },
        ),
      );
      await tester.tap(eyeCard());
      await tester.pumpAndSettle();
      final page = find.byKey(const ValueKey('eye-page'));
      expect(
        find.descendant(
          of: page,
          matching: find.byKey(const ValueKey('eye-activity-row')),
        ),
        findsNWidgets(20),
      );
      expect(find.textContaining('/private/eye-'), findsNothing);
      expect(find.textContaining('iVBOR'), findsNothing);
      expect(
        find.descendant(of: page, matching: find.byType(Image)),
        findsNothing,
      );
    });

    testWidgets('unplugged or never seen: no card; the Eye alone is a device', (
      tester,
    ) async {
      final dial = await pump(tester, _frame(eye: _eye(plugged: false)));
      expect(eyeCard(), findsNothing);
      expect(find.text('1 device'), findsOneWidget);

      dial.apply(_frame());
      await tester.pumpAndSettle();
      expect(eyeCard(), findsNothing);
    });

    testWidgets('the Eye alone, on a computer with no dial, is its card and '
        'page, not the welcome', (tester) async {
      final dial = await pump(tester, _frame(dial: false, eye: _eye()));
      expect(find.text('Add your first device'), findsNothing);
      expect(find.text('1 device'), findsOneWidget);
      expect(eyeCard(), findsOneWidget);
      expect(find.byKey(const ValueKey('eye-page')), findsOneWidget);

      // Unplugged while its page is open: the page goes with it.
      dial.apply(_frame(dial: false, eye: _eye(plugged: false)));
      await tester.pumpAndSettle();
      expect(eyeCard(), findsNothing);
      expect(find.byKey(const ValueKey('eye-page')), findsNothing);
      expect(find.text('Add your first device'), findsOneWidget);
    });
  });
}
