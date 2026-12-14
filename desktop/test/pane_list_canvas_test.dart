// The List layout drawn in the pane area (#5144): the column at the left and
// only the selected row's pane on the right, the others mounted offstage at
// the size they are shown at, in the same canvas as the grid.
import 'dart:convert';
import 'dart:io' show Platform;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show SemanticsNode;
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/app_state.dart';
import 'package:harness/state/pane_list.dart';
import 'package:harness/state/pane_list_widths.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_font_store.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/pane_grid.dart';
import 'package:harness/widgets/pane_list.dart';
import 'package:xterm/xterm.dart';

import 'keymap_host_test.dart' show key;
import 'swarm_screen_test.dart' show terminal;
import 'swarm_state_test.dart' show MemoryStore, createApp;

Finder _keyed(String prefix, {bool offstage = false}) => find.byWidgetPredicate(
  (w) =>
      w.key is ValueKey<String> &&
      (w.key as ValueKey<String>).value.startsWith(prefix),
  skipOffstage: !offstage,
);

Finder _frame(TerminalPane pane, {bool offstage = false}) =>
    find.byKey(ValueKey('pane-frame:${pane.id}'), skipOffstage: !offstage);

Finder _row(TerminalPane pane) =>
    find.byKey(ValueKey('pane-list-row:${pane.id}'));

Finder _view(TerminalPane pane) => find.byWidgetPredicate(
  (w) => w is TerminalView && w.terminal == pane.session!.terminal,
  skipOffstage: false,
);

/// A List tab of [count] harnesses `a0`…, each typing into [input].
AppNotifier _listApp(int count, {List<List<TerminalBinaryFrame>>? input}) {
  final app = createApp();
  app.machineStates['m']!.nodeOnline = true;
  for (var i = 0; i < count; i++) {
    app.adoptSessionForTest(terminal('a$i', input?[i] ?? []));
  }
  app.setPreset(count, PanePreset.list);
  return app;
}

/// Harness [id]'s session, each `terminal_resize` it sends written into
/// [resizes] as `<agent> <cols>x<rows>`.
TerminalSession _sizedSession(String id, List<String> resizes) =>
    TerminalSession(
        machineId: 'm',
        agentId: id,
        agentName: 'Session $id',
        engineId: 'codex',
        send: (type, payload) async {
          if (type == 'terminal_resize') {
            resizes.add('$id ${payload['cols']}x${payload['rows']}');
          }
          return true;
        },
        sendBinary: (_) async => true,
      )
      ..status = TerminalSessionStatus.controlling
      ..streamId = 'stream-$id';

/// A tab of [count] harnesses `a0`… in the grid, their resizes written into
/// [resizes].
AppNotifier _sizedApp(int count, List<String> resizes, {MemoryStore? store}) {
  final app = createApp(store: store);
  app.machineStates['m']!.nodeOnline = true;
  for (var i = 0; i < count; i++) {
    app.adoptSessionForTest(_sizedSession('a$i', resizes));
  }
  return app;
}

/// The same tab in List.
AppNotifier _sizedListApp(
  int count,
  List<String> resizes, {
  MemoryStore? store,
}) =>
    _sizedApp(count, resizes, store: store)..setPreset(count, PanePreset.list);

/// A store that counts the List widths written to it.
class _CountingStore extends MemoryStore {
  int widthWrites = 0;
  @override
  Future<void> write(String key, String value) {
    if (key == PaneListWidths.storageKey) widthWrites++;
    return super.write(key, value);
  }
}

/// The agents of [resizes] whose id starts with [prefix].
List<String> _resized(List<String> resizes, String prefix) => [
  for (final resize in resizes)
    if (resize.startsWith(prefix)) resize.split(' ').first,
];

/// Opens a tab of [count] harnesses `b0`… in front of the tab shown.
Future<void> _openTabInFront(
  WidgetTester tester,
  AppNotifier app,
  List<String> resizes, {
  int count = 1,
}) async {
  app.newSwarm(newTabPage: true);
  for (var i = 0; i < count; i++) {
    app.adoptSessionForTest(_sizedSession('b$i', resizes));
  }
  app.notifyListeners();
  await _settle(tester);
}

/// The frame, then past the 50 ms a session coalesces its resizes in.
Future<void> _settle(WidgetTester tester) async {
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 100));
}

/// A click on row [row] shows its pane and sends no `terminal_resize`.
Future<void> _expectSwitchResizesNothing(
  WidgetTester tester,
  AppNotifier app,
  List<String> resizes, {
  int row = 7,
}) async {
  final next = app.panes[row];
  expect(app.paneListSelected, isNot(next));
  resizes.clear();
  await tester.tap(_row(next));
  await _settle(tester);
  expect(_frame(next), findsOneWidget);
  expect(resizes, isEmpty);
}

/// Every harness's terminal has the size of the shown one.
void _expectShownSize(AppNotifier app) {
  final shown = app.paneListSelected!.session!;
  for (final pane in app.panes) {
    expect(
      (pane.session!.cols, pane.session!.rows),
      (shown.cols, shown.rows),
      reason: pane.agentId,
    );
  }
}

Future<void> _mount(
  WidgetTester tester,
  AppNotifier app, {
  Size size = const Size(1600, 1400),
  bool solo = false,
}) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = size;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    MaterialApp(
      theme: grid.buildAppTheme(brightness: Brightness.dark),
      // On a sheet, as the workspace draws it: a Finder's controls ink it.
      home: Material(
        child: PaneGrid(notifier: app, swarmMode: true, soloFocused: solo),
      ),
    ),
  );
  await tester.pump();
}

Future<void> _unmount(WidgetTester tester, AppNotifier app) async {
  await tester.pumpWidget(const SizedBox());
  app.dispose();
}

/// The pane area.
Rect _area(WidgetTester tester) => tester.getRect(find.byType(PaneGrid));

/// Where List draws the selected row's pane: right of the column.
Rect _right(WidgetTester tester) {
  final area = _area(tester);
  return Rect.fromLTRB(
    area.left + kPaneListWidth + kPaneGap,
    area.top,
    area.right,
    area.bottom,
  );
}

/// What Browser does not run on: Windows Desktop offers none (spec § Desktop).
final _windows = Platform.isWindows ? 'Browser does not run on Windows' : null;

/// [agentId]'s frame, as its machine sends it: its browser starting, on a
/// [screen] when given.
Future<void> _browserFrame(
  AppNotifier app,
  String agentId, {
  ({int width, int height})? screen,
  String? viewerUrl,
}) => app.handleEventForTest('m', {
  'type': 'agent_synced',
  'payload': {
    'agent': {
      'id': agentId,
      'name': 'Agent $agentId',
      'engine': 'codex',
      'status': 'active',
      'viewerUrl': ?viewerUrl,
      'terminal': {
        'available': true,
        'runtimes': [
          {'backend': 'tmux', 'paneId': '%1'},
        ],
      },
      'browser': {
        'state': 'starting',
        if (screen != null)
          'screen': {'width': screen.width, 'height': screen.height},
      },
    },
  },
});

/// [owner]'s Browser opened beside it, as its header's button opens it, and
/// its browser starting on [screen]; its harness's viewer at [viewerUrl].
Future<TerminalPane> _openBrowser(
  WidgetTester tester,
  AppNotifier app,
  TerminalPane owner, {
  ({int width, int height})? screen,
  String? viewerUrl,
}) async {
  await app.toggleBrowserPane('m', owner.agentId!);
  await _browserFrame(
    app,
    owner.agentId!,
    screen: screen,
    viewerUrl: viewerUrl,
  );
  await _settle(tester);
  return app.panes.singleWhere(
    (pane) => pane.isBrowser && pane.viewsAgent('m', owner.agentId!),
  );
}

/// The Browser on screen: its panel's area under its header's rule, where
/// Chrome's screen is drawn.
Rect _screenArea(WidgetTester tester) {
  final panel = find.byKey(const ValueKey('swarm-browser-panel'));
  final rule = tester.getRect(
    find.descendant(of: panel, matching: find.byType(Divider)).first,
  );
  final rect = tester.getRect(panel);
  return Rect.fromLTRB(rect.left, rule.bottom, rect.right, rect.bottom);
}

/// [area] has the shape of a [screen], within a point.
void _expectShape(Rect area, ({int width, int height}) screen) => expect(
  area.width,
  moreOrLessEquals(area.height * screen.width / screen.height, epsilon: 1),
);

/// A window wide enough that the agent keeps its 40 columns beside a 70%
/// block, and tall enough that a portrait Browser is wider than its minimum.
const _wide = Size(2400, 1400);

const _portrait = (width: 1080, height: 1920);
const _landscape = (width: 1920, height: 1080);

/// The List's divider, beside the shown group's viewers.
final _divider = _keyed('pane-list-divider:');

/// A mouse pressed on the List's divider.
Future<TestGesture> _pressDivider(WidgetTester tester) async {
  final gesture = await tester.startGesture(
    tester.getCenter(_divider),
    kind: PointerDeviceKind.mouse,
  );
  await tester.pump();
  return gesture;
}

/// The List's divider dragged by [dx] and let go.
Future<void> _dragDivider(WidgetTester tester, double dx) async {
  final gesture = await _pressDivider(tester);
  await gesture.moveBy(Offset(dx, 0));
  await _settle(tester);
  await gesture.up();
  await _settle(tester);
}

/// [agent]'s viewers' block as drawn, as a fraction of the right side.
double _block(WidgetTester tester, TerminalPane agent) {
  final right = _right(tester);
  return (right.width - tester.getRect(_frame(agent)).width) /
      (right.width + kPaneGap);
}

void _expectRect(Rect actual, Rect expected) {
  expect(actual.left, moreOrLessEquals(expected.left));
  expect(actual.top, moreOrLessEquals(expected.top));
  expect(actual.right, moreOrLessEquals(expected.right));
  expect(actual.bottom, moreOrLessEquals(expected.bottom));
}

void main() {
  testWidgets(
    'List draws one terminal and its column; the rest stay mounted offstage',
    (tester) async {
      final app = _listApp(20);
      await _mount(tester, app);
      final shown = app.paneListSelected!;

      expect(_keyed('pane-list-row:'), findsNWidgets(20));
      expect(_keyed('pane-frame:'), findsOneWidget);
      expect(_frame(shown), findsOneWidget);
      expect(_keyed('pane-frame:', offstage: true), findsNWidgets(20));
      expect(find.byType(TerminalView, skipOffstage: false), findsNWidgets(20));

      final area = _area(tester);
      _expectRect(
        tester.getRect(find.byKey(const ValueKey('pane-list'))),
        Rect.fromLTWH(area.left, area.top, kPaneListWidth, area.height),
      );
      _expectRect(tester.getRect(_frame(shown)), _right(tester));
      expect(tester.takeException(), isNull);
      await _unmount(tester, app);
    },
  );

  testWidgets('a hidden pane is laid out at the size it gets when selected', (
    tester,
  ) async {
    final app = _listApp(20);
    await _mount(tester, app);
    final size = _right(tester).size;
    for (final pane in app.panes) {
      final frame = tester.getSize(_frame(pane, offstage: true));
      expect(frame.width, moreOrLessEquals(size.width), reason: pane.agentId);
      expect(frame.height, moreOrLessEquals(size.height));
    }

    // A switch resizes no frame and remounts no terminal.
    final sizes = {
      for (final pane in app.panes)
        pane.id: tester.getSize(_frame(pane, offstage: true)),
    };
    final views = {
      for (final pane in app.panes) pane.id: tester.state(_view(pane)),
    };
    await tester.tap(_row(app.panes[7]));
    await tester.pump();
    expect(_frame(app.panes[7]), findsOneWidget);
    expect(_keyed('pane-frame:'), findsOneWidget);
    for (final pane in app.panes) {
      expect(tester.getSize(_frame(pane, offstage: true)), sizes[pane.id]);
      expect(tester.state(_view(pane)), same(views[pane.id]));
    }
    await _unmount(tester, app);
  });

  testWidgets(
    'a hidden terminal shows its latest output in the frame after its row is selected',
    (tester) async {
      final app = _listApp(4);
      app.focusPane(app.panes[0].id);
      await _mount(tester, app);
      final hidden = app.panes[3];
      expect(_frame(hidden), findsNothing);

      hidden.session!.terminal.write(
        List.generate(80, (i) => 'line $i while hidden\r\n').join(),
      );
      expect(
        hidden.session!.terminal.buffer.getText(),
        contains('line 79 while hidden'),
      );

      await tester.tap(_row(hidden));
      await tester.pump();
      expect(_frame(hidden), findsOneWidget);
      expect(_frame(app.panes[0]), findsNothing);
      final view = tester.widget<TerminalView>(_view(hidden));
      expect(
        view.scrollController!.offset,
        view.scrollController!.position.maxScrollExtent,
      );
      await _unmount(tester, app);
    },
  );

  testWidgets('a window resize in List resizes the hidden panes too', (
    tester,
  ) async {
    final app = _listApp(6);
    await _mount(tester, app);
    tester.view.physicalSize = const Size(1200, 800);
    await tester.pump();
    expect(_right(tester).size, Size(1200 - kPaneListWidth - kPaneGap, 800));
    for (final pane in app.panes) {
      final frame = tester.getSize(_frame(pane, offstage: true));
      expect(frame.width, moreOrLessEquals(1200 - kPaneListWidth - kPaneGap));
      expect(frame.height, 800);
    }
    await _unmount(tester, app);
  });

  testWidgets('a row switch sends no terminal_resize', (tester) async {
    final resizes = <String>[];
    final app = _sizedListApp(20, resizes);
    await _mount(tester, app);
    await _settle(tester);

    await _expectSwitchResizesNothing(tester, app, resizes);
    _expectShownSize(app);
    await _unmount(tester, app);
  });

  testWidgets('after a window resize a row switch sends no terminal_resize', (
    tester,
  ) async {
    final resizes = <String>[];
    final app = _sizedListApp(20, resizes);
    await _mount(tester, app);
    await _settle(tester);
    final shown = app.paneListSelected!.session!;
    final before = (shown.cols, shown.rows);

    tester.view.physicalSize = const Size(1200, 800);
    await _settle(tester);
    expect((shown.cols, shown.rows), isNot(before));
    await _expectSwitchResizesNothing(tester, app, resizes);
    _expectShownSize(app);
    await _unmount(tester, app);
  });

  testWidgets(
    'after a terminal font change a row switch sends no terminal_resize',
    (tester) async {
      final font = terminalFontStore.value;
      addTearDown(() => terminalFontStore.value = font);
      final resizes = <String>[];
      final app = _sizedListApp(20, resizes);
      await _mount(tester, app);
      await _settle(tester);
      final shown = app.paneListSelected!.session!;
      final before = (shown.cols, shown.rows);

      terminalFontStore.value = font.copyWith(fontSize: font.fontSize + 4);
      await _settle(tester);
      expect((shown.cols, shown.rows), isNot(before));
      await _expectSwitchResizesNothing(tester, app, resizes);
      _expectShownSize(app);
      await _unmount(tester, app);
    },
  );

  testWidgets(
    'in a window shorter than a tile a hidden pane waits at the height it is shown at',
    (tester) async {
      final resizes = <String>[];
      final app = _sizedListApp(3, resizes);
      await _mount(tester, app, size: const Size(1200, 200));
      await _settle(tester);
      // The shown pane is drawn as tall as the area, its tile scrolling
      // under it. Its pty keeps the floor of 12 rows whatever its height;
      // the pane itself is laid out again only if a switch changes it.
      void expectShownHeight() {
        final shown = tester.getSize(_frame(app.paneListSelected!));
        expect(shown.height, 200);
        for (final pane in app.panes) {
          expect(
            tester.getSize(_frame(pane, offstage: true)),
            shown,
            reason: pane.agentId,
          );
        }
      }

      expectShownHeight();
      await _expectSwitchResizesNothing(tester, app, resizes, row: 0);
      expectShownHeight();
      await _unmount(tester, app);
    },
  );

  testWidgets('under a window padding a row switch sends no terminal_resize', (
    tester,
  ) async {
    final resizes = <String>[];
    final app = _sizedListApp(20, resizes);
    // The terminal's renderer leaves the window's padding out of its rows.
    tester.view.padding = const FakeViewPadding(top: 40, bottom: 24);
    await _mount(tester, app);
    await _settle(tester);

    await _expectSwitchResizesNothing(tester, app, resizes);
    _expectShownSize(app);
    await _unmount(tester, app);
  });

  testWidgets(
    'a hidden pane resized in List keeps its size through a reconnect',
    (tester) async {
      final resizes = <String>[];
      final app = _sizedListApp(4, resizes);
      final pane = app.panes[1];
      app.focusPane(pane.id);
      await _mount(tester, app);
      await _settle(tester);
      // Measured while shown, then hidden and resized with the window.
      await tester.tap(_row(app.panes[2]));
      await _settle(tester);
      tester.view.physicalSize = const Size(1200, 800);
      await _settle(tester);
      final session = pane.session!;
      final size = (session.cols, session.rows);
      resizes.clear();

      // A reconnect's keyframe carries the size the pty has.
      await session.handleBinary(
        TerminalBinaryFrame(
          kind: TerminalBinaryKind.keyframe,
          streamId: session.streamId!,
          seq: 0,
          bytes: utf8.encode('after the reconnect'),
          compressed: false,
          cols: session.cols,
          rows: session.rows,
        ),
      );
      await _settle(tester);
      expect(resizes, isEmpty);
      expect((session.cols, session.rows), size);

      await tester.tap(_row(pane));
      await _settle(tester);
      expect(_frame(pane), findsOneWidget);
      expect(resizes, isEmpty);
      await _unmount(tester, app);
    },
  );

  testWidgets(
    'a font change resizes no terminal of a grid tab behind; showing it resizes each once',
    (tester) async {
      final font = terminalFontStore.value;
      addTearDown(() => terminalFontStore.value = font);
      final resizes = <String>[];
      final app = _sizedApp(4, resizes);
      final behind = app.activeSwarmId;
      await _mount(tester, app, size: const Size(1600, 1000));
      await _settle(tester);
      await _openTabInFront(tester, app, resizes);
      // The tab behind keeps the size it was last drawn at.
      tester.view.physicalSize = const Size(1200, 800);
      await _settle(tester);
      resizes.clear();

      terminalFontStore.value = font.copyWith(fontSize: font.fontSize + 4);
      await _settle(tester);
      expect(_resized(resizes, 'a'), isEmpty);

      app.selectSwarm(behind);
      await _settle(tester);
      expect(_resized(resizes, 'a')..sort(), ['a0', 'a1', 'a2', 'a3']);
      await _unmount(tester, app);
    },
  );

  testWidgets('a font change resizes no terminal a zoom hides', (tester) async {
    final font = terminalFontStore.value;
    addTearDown(() => terminalFontStore.value = font);
    final resizes = <String>[];
    final app = _sizedApp(6, resizes);
    await _mount(tester, app);
    await _settle(tester);
    app.focusPane(app.panes[2].id);
    app.toggleZoomPane();
    await _settle(tester);
    resizes.clear();

    terminalFontStore.value = font.copyWith(fontSize: font.fontSize + 4);
    await _settle(tester);
    expect(_resized(resizes, 'a'), ['a2']);
    await _unmount(tester, app);
  });

  testWidgets(
    'a List tab behind takes a font change when shown, and a row switch then sends no terminal_resize',
    (tester) async {
      final font = terminalFontStore.value;
      addTearDown(() => terminalFontStore.value = font);
      final resizes = <String>[];
      final app = _sizedListApp(10, resizes);
      final behind = app.activeSwarmId;
      await _mount(tester, app);
      await _settle(tester);
      // As many panes in front: showing the List tab again changes no pane
      // count, so nothing but its being shown asks its rows to measure.
      await _openTabInFront(tester, app, resizes, count: 10);
      resizes.clear();

      terminalFontStore.value = font.copyWith(fontSize: font.fontSize + 4);
      await _settle(tester);
      expect(_resized(resizes, 'a'), isEmpty);

      app.selectSwarm(behind);
      await _settle(tester);
      _expectShownSize(app);
      await _expectSwitchResizesNothing(tester, app, resizes);
      await _unmount(tester, app);
    },
  );

  testWidgets(
    'a row with a viewer draws the agent on the left and the viewer on the '
    'right at 70%, and the viewer has no row',
    (tester) async {
      final app = _listApp(3);
      final owner = app.panes[1];
      final viewer = TerminalPane(
        id: 100,
        machineId: 'm',
        kind: PaneKind.web,
        ownerAgentId: owner.agentId,
        url: 'http://fixture.invalid/viewer',
      );
      app.panes.insert(1, viewer);
      app.focusPane(owner.id);
      await _mount(tester, app, size: _wide);

      expect(_keyed('pane-list-row:'), findsNWidgets(3));
      expect(_row(viewer), findsNothing);
      expect(_keyed('pane-frame:'), findsNWidgets(2));
      final right = _right(tester);
      final split = right.left + .3 * (right.width + kPaneGap);
      final terminal = tester.getRect(_frame(owner));
      final shown = tester.getRect(_frame(viewer));
      expect(terminal.left, right.left);
      expect(terminal.right, moreOrLessEquals(split - kPaneGap));
      expect(shown.left, moreOrLessEquals(split));
      expect(shown.right, right.right);
      expect(shown.height, right.height);

      // Another row selected: the viewer and its terminal wait offstage at
      // the sizes they are shown at.
      await tester.tap(_row(app.panes.last));
      await tester.pump();
      expect(_keyed('pane-frame:'), findsOneWidget);
      expect(tester.getSize(_frame(viewer, offstage: true)), shown.size);
      expect(tester.getSize(_frame(owner, offstage: true)), terminal.size);
      await _unmount(tester, app);
    },
  );

  testWidgets('a Browser is drawn right of its agent at its screen\'s shape', (
    tester,
  ) async {
    final app = _listApp(3);
    final owner = app.panes[0];
    app.focusPane(owner.id);
    await _mount(tester, app, size: _wide);
    final browser = await _openBrowser(tester, app, owner);

    final right = _right(tester);
    final agent = tester.getRect(_frame(owner));
    final tile = tester.getRect(_frame(browser));
    expect(agent.left, right.left);
    expect(tile.left, moreOrLessEquals(agent.right + kPaneGap));
    expect(tile.right, right.right);
    _expectShape(_screenArea(tester), _portrait);

    await _browserFrame(app, 'a0', screen: (width: 1200, height: 1920));
    await _settle(tester);
    _expectShape(_screenArea(tester), (width: 1200, height: 1920));
    expect(tester.takeException(), isNull);
    await _unmount(tester, app);
  }, skip: _windows != null);

  testWidgets(
    'a landscape Browser stops at 70%, and the agent keeps its minimum',
    (tester) async {
      final resizes = <String>[];
      final app = _sizedListApp(3, resizes);
      final owner = app.panes[0];
      app.focusPane(owner.id);
      await _mount(tester, app, size: const Size(2400, 1000));
      final browser = await _openBrowser(
        tester,
        app,
        owner,
        screen: _landscape,
      );

      var right = _right(tester);
      final split = right.left + .3 * (right.width + kPaneGap);
      expect(
        tester.getRect(_frame(owner)).right,
        moreOrLessEquals(split - kPaneGap),
      );
      expect(tester.getRect(_frame(browser)).left, moreOrLessEquals(split));

      // At 30% the agent would fall below its 40 columns: it keeps them.
      tester.view.physicalSize = const Size(1400, 1000);
      await _settle(tester);
      right = _right(tester);
      expect(owner.session!.cols, 40);
      expect(
        tester.getRect(_frame(owner)).width,
        greaterThan(.3 * (right.width + kPaneGap) - kPaneGap),
      );
      expect(tester.getRect(_frame(browser)).right, right.right);
      expect(tester.takeException(), isNull);
      await _unmount(tester, app);
    },
    skip: _windows != null,
  );

  testWidgets('a new screen moves the default, and a stored width stays', (
    tester,
  ) async {
    final app = _listApp(3);
    final owner = app.panes[0];
    app.focusPane(owner.id);
    await _mount(tester, app, size: _wide);
    final browser = await _openBrowser(tester, app, owner);
    final portrait = tester.getRect(_frame(browser)).width;
    await _browserFrame(app, 'a0', screen: _landscape);
    await _settle(tester);
    expect(tester.getRect(_frame(browser)).width, greaterThan(portrait + 1));

    // Dragged once: a new screen no longer moves it.
    app.paneListWidths.set('m', 'a0', .5);
    await _browserFrame(app, 'a0', screen: _portrait);
    await _settle(tester);
    final stored = tester.getRect(_frame(browser)).width;
    final right = _right(tester);
    expect(stored, moreOrLessEquals(.5 * (right.width + kPaneGap) - kPaneGap));
    await _browserFrame(app, 'a0', screen: _landscape);
    await _settle(tester);
    expect(tester.getRect(_frame(browser)).width, stored);
    await _unmount(tester, app);
  }, skip: _windows != null);

  testWidgets('a stored width is drawn clamped and kept as stored', (
    tester,
  ) async {
    final resizes = <String>[];
    final app = _sizedListApp(3, resizes);
    final owner = app.panes[0];
    app.focusPane(owner.id);
    app.paneListWidths.set('m', 'a0', .95);
    await _mount(tester, app, size: const Size(2400, 1000));
    final browser = await _openBrowser(tester, app, owner);
    expect(owner.session!.cols, 40, reason: 'the agent at its minimum');
    final minimum = tester.getRect(_frame(owner)).width;

    tester.view.physicalSize = const Size(1600, 1000);
    await _settle(tester);
    expect(owner.session!.cols, 40);
    expect(tester.getRect(_frame(owner)).width, moreOrLessEquals(minimum));
    expect(tester.getRect(_frame(browser)).right, _right(tester).right);
    expect(app.paneListWidths.of('m', 'a0'), .95);
    await _unmount(tester, app);
  }, skip: _windows != null);

  testWidgets('a row switch with a Browser group sends no terminal_resize', (
    tester,
  ) async {
    final resizes = <String>[];
    final app = _sizedListApp(20, resizes);
    final (first, next) = (app.panes[0], app.panes[7]);
    app.focusPane(first.id);
    await _mount(tester, app);
    // The shown row's Browser and the next row's, each on its own screen.
    await _openBrowser(tester, app, first);
    await _openBrowser(tester, app, next, screen: _landscape);
    await _settle(tester);

    await _expectSwitchResizesNothing(
      tester,
      app,
      resizes,
      row: app.panes.indexOf(next),
    );
    await _expectSwitchResizesNothing(
      tester,
      app,
      resizes,
      row: app.panes.indexOf(first),
    );
    await _unmount(tester, app);
  }, skip: _windows != null);

  testWidgets(
    'List draws its divider only beside a shown group that can resize',
    (tester) async {
      final app = _listApp(3);
      final (owner, other) = (app.panes[0], app.panes[1]);
      // Other's only viewer is a Finder showing its files: as wide as they
      // are, so nothing to drag.
      final finder = TerminalPane(
        id: 100,
        machineId: 'm',
        kind: PaneKind.finder,
        finderRoot: '/work/repo',
        ownerAgentId: other.agentId,
      );
      app.panes.add(finder);
      app.focusPane(owner.id);
      await _mount(tester, app, size: _wide);
      expect(_divider, findsNothing, reason: 'a row with no viewers');

      final browser = await _openBrowser(tester, app, owner);
      expect(
        find.byKey(ValueKey('pane-list-divider:${owner.id}')),
        findsOneWidget,
      );
      // On the agent's side of the Browser's edge, never over its webview.
      final divider = tester.getRect(_divider);
      final tile = tester.getRect(_frame(browser));
      expect(divider.right, moreOrLessEquals(tile.left));
      expect(
        divider.left,
        lessThanOrEqualTo(tester.getRect(_frame(owner)).right),
      );
      expect(divider.width, greaterThanOrEqualTo(kPaneGap));
      expect(divider.height, moreOrLessEquals(tile.height));
      expect(_keyed('resize:'), findsNothing);

      app.toggleZoomPane();
      await _settle(tester);
      expect(_divider, findsNothing, reason: 'zoomed');
      app.toggleZoomPane();
      await _settle(tester);
      expect(_divider, findsOneWidget);

      app.focusPane(other.id);
      await _settle(tester);
      expect(_frame(finder), findsOneWidget);
      expect(finder.fixedWidth, isNotNull);
      expect(_divider, findsNothing, reason: 'a pinned Finder');

      app.focusPane(owner.id);
      await _mount(tester, app, size: _wide, solo: true);
      expect(_frame(owner), findsOneWidget);
      expect(_divider, findsNothing, reason: 'solo');
      expect(tester.takeException(), isNull);
      await _unmount(tester, app);
    },
    skip: _windows != null,
  );

  testWidgets(
    'a drag reflows the agent live and writes the width once, at its end',
    (tester) async {
      final store = _CountingStore();
      final resizes = <String>[];
      final app = _sizedListApp(3, resizes, store: store);
      final owner = app.panes[0];
      app.focusPane(owner.id);
      await _mount(tester, app, size: _wide);
      await _openBrowser(tester, app, owner);
      await _settle(tester);

      final gesture = await _pressDivider(tester);
      var width = tester.getRect(_frame(owner)).width;
      var cols = owner.session!.cols;
      for (var i = 0; i < 10; i++) {
        resizes.clear();
        await gesture.moveBy(const Offset(-20, 0));
        await _settle(tester);
        final now = tester.getRect(_frame(owner)).width;
        expect(now, moreOrLessEquals(width - 20), reason: 'step $i');
        expect(_resized(resizes, 'a0'), isNotEmpty, reason: 'step $i');
        expect(owner.session!.cols, lessThan(cols), reason: 'step $i');
        (width, cols) = (now, owner.session!.cols);
      }
      expect(store.widthWrites, 0);
      expect(app.paneListWidths.of('m', 'a0'), isNull);

      await gesture.up();
      await _settle(tester);
      expect(store.widthWrites, 1);
      expect(
        app.paneListWidths.of('m', 'a0'),
        moreOrLessEquals(_block(tester, owner)),
      );
      expect(tester.getRect(_frame(owner)).width, moreOrLessEquals(width));
      await _unmount(tester, app);
    },
    skip: _windows != null,
  );

  testWidgets('a drag stops at both minimums', (tester) async {
    final resizes = <String>[];
    final app = _sizedListApp(3, resizes);
    final owner = app.panes[0];
    app.focusPane(owner.id);
    await _mount(tester, app, size: _wide);
    // Beside the Browser, the harness's viewer: a viewer with no width of
    // its own, as a Finder with a file open is.
    final browser = await _openBrowser(
      tester,
      app,
      owner,
      viewerUrl: 'http://fixture.invalid/viewer',
    );
    final viewer = app.panes.singleWhere((pane) => pane.isWeb);
    double width(TerminalPane pane) => tester.getRect(_frame(pane)).width;
    final shape = width(browser);
    final rest = width(viewer);

    // A little to the right: the other viewer gives way first.
    await _dragDivider(tester, 100);
    expect(width(browser), moreOrLessEquals(shape));
    expect(width(viewer), moreOrLessEquals(rest - 100));

    // Far left: the agent keeps its 40 columns.
    await _dragDivider(tester, -3000);
    expect(owner.session!.cols, 40);
    final minimum = width(owner);
    expect(width(browser), moreOrLessEquals(shape));

    // Far right: each viewer at that minimum, the Browser last.
    await _dragDivider(tester, 3000);
    expect(width(viewer), moreOrLessEquals(minimum));
    expect(width(browser), moreOrLessEquals(minimum));
    expect(tester.getRect(_frame(viewer)).right, _right(tester).right);
    expect(tester.takeException(), isNull);
    await _unmount(tester, app);
  }, skip: _windows != null);

  testWidgets('a screen reader hears the steps List takes', (tester) async {
    final app = _sizedListApp(3, []);
    final owner = app.panes[0];
    app.focusPane(owner.id);
    await _mount(tester, app, size: _wide);
    // Two viewers: their block's minimum is two minimum tiles.
    await _openBrowser(
      tester,
      app,
      owner,
      viewerUrl: 'http://fixture.invalid/viewer',
    );
    final semantics = tester.ensureSemantics();
    final divider = find.semantics.byLabel('Resize pane columns');
    SemanticsNode node() =>
        tester.getSemantics(find.bySemanticsLabel('Resize pane columns'));

    // Far right: the block at its minimum, so nothing more to give.
    await _dragDivider(tester, 3000);
    expect(node().increasedValue, node().value);
    final decreased = node().decreasedValue;
    tester.semantics.decrease(divider);
    await _settle(tester);
    expect(node().value, decreased);

    // Far left: the agent at its 40 columns.
    await _dragDivider(tester, -3000);
    expect(node().decreasedValue, node().value);
    final increased = node().increasedValue;
    tester.semantics.increase(divider);
    await _settle(tester);
    expect(node().value, increased);
    semantics.dispose();
    await _unmount(tester, app);
  }, skip: _windows != null);

  testWidgets(
    'Escape, a drag back to where it began, and a row switch mid-drag write '
    'nothing',
    (tester) async {
      final store = _CountingStore();
      final resizes = <String>[];
      final app = _sizedListApp(3, resizes, store: store);
      final (first, second) = (app.panes[0], app.panes[1]);
      app.focusPane(first.id);
      await _mount(tester, app, size: _wide);
      await _openBrowser(tester, app, first);
      final secondBrowser = await _openBrowser(tester, app, second);
      app.focusPane(first.id);
      await _settle(tester);
      double width() => tester.getRect(_frame(first)).width;
      final drawn = width();
      // Hidden, it waits at the size it is shown at.
      final secondTile = tester.getSize(_frame(secondBrowser, offstage: true));

      // Escape mid-drag: back to the width drawn before.
      var gesture = await _pressDivider(tester);
      await gesture.moveBy(const Offset(-100, 0));
      await _settle(tester);
      expect(width(), moreOrLessEquals(drawn - 100));
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await _settle(tester);
      expect(width(), moreOrLessEquals(drawn));
      await gesture.moveBy(const Offset(-50, 0));
      await gesture.up();
      await _settle(tester);
      expect(width(), moreOrLessEquals(drawn));

      // Out and back to where it began.
      gesture = await _pressDivider(tester);
      await gesture.moveBy(const Offset(-100, 0));
      await _settle(tester);
      await gesture.moveBy(const Offset(100, 0));
      await _settle(tester);
      await gesture.up();
      await _settle(tester);
      expect(width(), moreOrLessEquals(drawn));

      // Another row shown before the release.
      gesture = await _pressDivider(tester);
      await gesture.moveBy(const Offset(-100, 0));
      await _settle(tester);
      app.focusPane(second.id);
      await _settle(tester);
      await gesture.up();
      await _settle(tester);
      expect(tester.getSize(_frame(secondBrowser)), secondTile);
      app.focusPane(first.id);
      await _settle(tester);
      expect(width(), moreOrLessEquals(drawn));
      expect(app.paneListWidths.of('m', 'a0'), isNull);
      expect(app.paneListWidths.of('m', 'a1'), isNull);
      expect(store.widthWrites, 0);

      // A stored width a smaller window clamps: out and back keeps it.
      app.paneListWidths.set('m', 'a0', .95);
      tester.view.physicalSize = const Size(2400, 1000);
      await _settle(tester);
      expect(first.session!.cols, 40);
      store.widthWrites = 0;
      gesture = await _pressDivider(tester);
      await gesture.moveBy(const Offset(100, 0));
      await _settle(tester);
      await gesture.moveBy(const Offset(-100, 0));
      await _settle(tester);
      await gesture.up();
      await _settle(tester);
      expect(store.widthWrites, 0);
      expect(app.paneListWidths.of('m', 'a0'), .95);
      expect(tester.takeException(), isNull);
      await _unmount(tester, app);
    },
    skip: _windows != null,
  );

  testWidgets(
    'a drag whose divider goes while its row stays shown ends there and '
    'writes nothing',
    (tester) async {
      final store = _CountingStore();
      final resizes = <String>[];
      final app = _sizedListApp(3, resizes, store: store);
      final (owner, other) = (app.panes[0], app.panes[1]);
      app.focusPane(owner.id);
      await _mount(tester, app, size: _wide);
      var browser = await _openBrowser(tester, app, owner);
      double width() => tester.getRect(_frame(browser)).width;
      final drawn = width();

      // The row's last viewer closed mid-drag.
      var gesture = await _pressDivider(tester);
      await gesture.moveBy(const Offset(-100, 0));
      await _settle(tester);
      expect(width(), moreOrLessEquals(drawn + 100));
      await app.toggleBrowserPane('m', 'a0');
      await _settle(tester);
      expect(_divider, findsNothing);
      await gesture.up();
      await _settle(tester);
      browser = await _openBrowser(tester, app, owner);
      expect(width(), moreOrLessEquals(drawn));
      // Its row hidden, the agent is laid out at the width it was drawn at.
      resizes.clear();
      await tester.tap(_row(other));
      await _settle(tester);
      expect(_resized(resizes, 'a0'), isEmpty);
      app.focusPane(owner.id);
      await _settle(tester);

      // The window narrowed below both minimums mid-drag.
      gesture = await _pressDivider(tester);
      await gesture.moveBy(const Offset(-100, 0));
      await _settle(tester);
      tester.view.physicalSize = const Size(900, 1400);
      await _settle(tester);
      expect(_divider, findsNothing);
      await gesture.moveBy(const Offset(-50, 0));
      await gesture.up();
      await _settle(tester);
      tester.view.physicalSize = _wide;
      await _settle(tester);
      expect(width(), moreOrLessEquals(drawn));
      expect(app.paneListWidths.of('m', 'a0'), isNull);
      expect(store.widthWrites, 0);
      expect(tester.takeException(), isNull);
      await _unmount(tester, app);
    },
    skip: _windows != null,
  );

  testWidgets(
    'one row draws its pane full; zoom draws the zoomed pane full; both come back to List',
    (tester) async {
      final app = _listApp(2);
      final second = app.panes[1];
      await app.closePane(second.id);
      expect(app.activeSwarm.inList, isTrue);
      await _mount(tester, app);
      final area = _area(tester);
      expect(find.byKey(const ValueKey('pane-list')), findsNothing);
      _expectRect(tester.getRect(_frame(app.panes.single)), area);

      // A second harness brings List back.
      app.adoptSessionForTest(terminal('a5', []));
      app.notifyListeners();
      await tester.pump();
      expect(find.byKey(const ValueKey('pane-list')), findsOneWidget);
      expect(_keyed('pane-frame:'), findsOneWidget);

      final zoomed = app.panes.first;
      app.focusPane(zoomed.id);
      app.toggleZoomPane();
      await tester.pump();
      expect(find.byKey(const ValueKey('pane-list')), findsNothing);
      expect(_keyed('pane-frame:'), findsOneWidget);
      _expectRect(tester.getRect(_frame(zoomed)), area);

      app.toggleZoomPane();
      await tester.pump();
      expect(find.byKey(const ValueKey('pane-list')), findsOneWidget);
      _expectRect(tester.getRect(_frame(zoomed)), _right(tester));
      await _unmount(tester, app);
    },
  );

  testWidgets('List writes no grid arrangement and draws no dividers', (
    tester,
  ) async {
    final app = createApp();
    app.machineStates['m']!.nodeOnline = true;
    for (var i = 0; i < 6; i++) {
      app.adoptSessionForTest(terminal('a$i', []));
    }
    await _mount(tester, app);
    expect(app.activeSwarm.arranged, isNotNull);
    expect(app.gridColumns, isNotNull);
    expect(_keyed('resize:'), findsWidgets);

    app.gridColumns = null;
    app.setPreset(6, PanePreset.list);
    await tester.pump();
    expect(find.byKey(const ValueKey('pane-list')), findsOneWidget);
    expect(app.activeSwarm.arranged, isNull);
    expect(app.activeSwarm.arrangedKey, isNull);
    expect(app.gridColumns, isNull);
    expect(_keyed('resize:'), findsNothing);
    await _unmount(tester, app);
  });

  testWidgets(
    'in a window narrower than a tile the column scrolls to its row, the area stays',
    (tester) async {
      final app = _listApp(20);
      app.focusPane(app.panes[0].id);
      await _mount(tester, app, size: const Size(500, 300));
      final area = tester.widget<SingleChildScrollView>(
        find.ancestor(
          of: find.byKey(const ValueKey('pane-list')),
          matching: find.byWidgetPredicate(
            (w) =>
                w is SingleChildScrollView &&
                w.scrollDirection == Axis.horizontal,
          ),
        ),
      );
      final sideways = area.controller!;
      expect(sideways.position.maxScrollExtent, greaterThan(0));
      // Scrolled right to read the shown pane, the column out of view.
      sideways.jumpTo(sideways.position.maxScrollExtent);
      await tester.pump();

      for (var i = 1; i < 20; i++) {
        app.focusPaneVertically(1);
        await tester.pump();
        await tester.pump();
        // The pane's start, as a focus shows it; never back to the column.
        expect(
          sideways.offset,
          greaterThanOrEqualTo(kPaneListWidth),
          reason: 'next to row $i',
        );
      }
      await _unmount(tester, app);
    },
  );

  testWidgets('after a switch the keys go to the shown terminal', (
    tester,
  ) async {
    final input = List.generate(4, (_) => <TerminalBinaryFrame>[]);
    final app = _listApp(4, input: input);
    app.focusPane(app.panes[0].id);
    await _mount(tester, app);

    await tester.tap(_row(app.panes[2]));
    await tester.pump();
    await tester.pump();
    final shown = tester.widget<TerminalView>(_view(app.panes[2]));
    expect(shown.focusNode!.hasFocus, isTrue);
    for (final pane in app.panes) {
      if (pane == app.panes[2]) continue;
      final view = tester.widget<TerminalView>(_view(pane));
      expect(view.focusNode!.canRequestFocus, isFalse, reason: pane.agentId);
    }

    await key(tester, LogicalKeyboardKey.arrowLeft);
    await tester.pump(const Duration(milliseconds: 20));
    expect(input[2].single.bytes, [27, 91, 68]);
    expect(input[0], isEmpty);
    expect(input[1], isEmpty);
    expect(input[3], isEmpty);
    await tester.pump(const Duration(milliseconds: 350));
    await _unmount(tester, app);
  });

  testWidgets(
    'compact web keeps its one-pane view, and records the default grid',
    (tester) async {
      final app = createApp();
      app.machineStates['m']!.nodeOnline = true;
      for (var i = 0; i < 9; i++) {
        app.adoptSessionForTest(terminal('a$i', []));
      }
      await _mount(tester, app, size: const Size(900, 700), solo: true);
      final key = app.activeSwarm.arrangedKey;
      final tiles = app.activeSwarm.arranged!.tiles;
      expect(key, startsWith('9:auto:'));

      app.setPreset(9, PanePreset.list);
      await tester.pump();
      expect(find.byKey(const ValueKey('pane-list')), findsNothing);
      expect(_keyed('pane-frame:'), findsOneWidget);
      _expectRect(tester.getRect(_frame(app.focusedPane!)), _area(tester));
      expect(app.activeSwarm.arrangedKey, key);
      expect(app.activeSwarm.arranged!.tiles, tiles);
      expect(paneListShownIn(app.activeSwarm), isTrue);
      await _unmount(tester, app);
    },
  );
}
