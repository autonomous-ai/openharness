/// What stands in the chat's box while its agent moves to another account by Now (#6398): the line under Now says that
/// unsent text is lost, which is the text in the agent's terminal, never what is in the box.
library;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/phone/settings_page.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../account_fixture.dart' show choiceState, namedChoice;
import '../accounts_list_fixture.dart';
import '../phone_edge/edge_fixture.dart';
import '../viewer_app_fixture.dart' show agentJson;
import '../voice_fakes.dart' show MemoryKeyValueStore;
import 'chat_attached_phone.dart';

const _draft = 'First line\nsecond line, still being typed\n\nlast line';

/// In the middle of the second line.
const _caret = 23;

const _oldHome = '/Users/ada/.claude', _newHome = '/Users/ada/.claude-work';

typedef _Step = (String, Future<void> Function(AttachPhone phone));

/// The agent's row as its computer sends it, [show]ing where its switch is, with its launch and its account's home.
Future<void> _row(
  AttachPhone phone,
  String? show, {
  String launch = 'ready',
  String home = _oldHome,
  Json more = const {},
  bool stopped = false,
}) => phone.hears('agent_synced', {
  'agent': agentJson(
    'a',
    sessionId: 'session-a',
    terminal: !stopped,
    status: stopped ? 'stopped' : 'active',
    extra: {
      'launch': {'state': launch},
      'claudeHome': home,
      if (show != null) 'accountState': {...choiceState, 'show': show, ...more},
    },
  ),
});

final _Step _moving = ('moving', (phone) => _row(phone, 'moving'));

/// A row sent while no engine runs says it: the core sends none of its own then, but any service may.
final _Step _starting = (
  'starting',
  (phone) => _row(phone, 'moving', launch: 'starting'),
);

final _moved = <_Step>[
  (
    'another process, on the other account',
    (phone) => _row(phone, 'moving', home: _newHome),
  ),
  (
    'moved',
    (phone) =>
        _row(phone, 'moved', home: _newHome, more: const {'stoppedTurn': true}),
  ),
  (
    'working: it is told to go on',
    (phone) => phone.hears('turn_started', {'userMessage': 'Continue.'}),
  ),
  ('done', (phone) => phone.hears('turn_ended', const {})),
  ('settled', (phone) => _row(phone, null, home: _newHome)),
];

final _back = <_Step>[
  ('the old account, tried again', (phone) => _row(phone, 'moving')),
  (
    'back on the old account',
    (phone) =>
        _row(phone, 'refused', more: const {'why': 'failed', 'back': true}),
  ),
];

final _none = <_Step>[
  (
    'neither engine started',
    (phone) =>
        _row(phone, 'refused', stopped: true, more: const {'why': 'failed'}),
  ),
  (
    'it is started again',
    (phone) async {
      // The stop let go of its terminal: the page gets a new one.
      phone.app.panes.remove(phone.app.paneOfAgent('m', 'a'));
      await _row(phone, null);
      await phone.openTerminal('a');
      await frames(phone.tester);
    },
  ),
];

final _ways = <String, List<_Step>>{
  'moved': [_moving, _starting, ..._moved],
  'moved, with no row between the two engines': [_moving, ..._moved],
  'back on the old account': [_moving, _starting, ..._back],
};

final _box = find.descendant(
  of: find.byType(TextField),
  matching: find.byType(EditableText),
);

TextEditingValue _value(WidgetTester tester) =>
    tester.widget<EditableText>(_box).controller.value;

Future<AttachPhone> _open(WidgetTester tester) async {
  final phone = AttachPhone(tester);
  phone.conn.answers['accounts_choices'] = namedChoice(agentId: 'a');
  await phone.open();
  return phone;
}

Future<void> _pressNow(AttachPhone phone) async {
  await _row(phone, 'waiting');
  await phone.tester.tap(find.text('Now'));
  await frames(phone.tester);
  expect(phone.conn.payloads['accounts_switch'], hasLength(1));
}

/// In Settings, away from the chat, and back.
Future<void> _moveAllNow(AttachPhone phone) async {
  final tester = phone.tester;
  final accounts = FakeAccounts({
    'claude': [
      {
        ...accountJson('system', name: 'Own'),
        'agents': ['a', 'b'],
      },
      {...accountJson('work', number: 1, name: 'Work'), 'agents': <String>[]},
    ],
  });
  phone.conn.answers['accounts_list'] = accounts.list;
  phone.conn.answers['accounts_update'] = accounts.list;
  phone.app.stateOf('m')!.processingAgentIds.add('a');
  await tester.pumpWidget(
    phoneApp(Scaffold(body: SettingsPage(notifier: phone.app))),
  );
  await frames(tester);
  await tapInView(tester, find.text('Accounts'));
  await frames(tester);
  await tapInView(tester, find.text('Work'));
  await frames(tester);
  await tester.tap(find.text('Move all agents here'));
  await frames(tester);
  await tester.tap(find.text('Now'));
  await frames(tester);
  expect(
    phone.conn.payloads['accounts_update']!.single,
    allOf(containsPair('action', 'move'), containsPair('now', true)),
  );
  await tester.pumpWidget(const SizedBox());
}

void main() {
  setUp(() {
    chatViewStore.storageForTest = MemoryKeyValueStore();
    PackageInfo.setMockInitialValues(
      appName: 'Harness',
      packageName: 'ai.autonomous.harness',
      version: '1.2.3',
      buildNumber: '456',
      buildSignature: '',
    );
  });

  void untouched(AttachPhone phone, String at) {
    expect(_value(phone.tester).text, _draft, reason: at);
    expect(
      _value(phone.tester).selection,
      const TextSelection.collapsed(offset: _caret),
      reason: at,
    );
    expect(phone.messages, isEmpty, reason: at);
  }

  Future<void> sendsOnce(AttachPhone phone) async {
    await phone.tapSend();
    await phone.tester.pump(const Duration(seconds: 1));
    expect(phone.sentTexts, [_draft]);
    expect(phone.messages.single['agentId'], 'a');
    expect(phone.boxText, isEmpty);
  }

  for (final MapEntry(key: name, value: steps) in {
    ..._ways,
    'neither engine started': [_moving, _starting, ..._none],
  }.entries) {
    testWidgets('Now, $name: the words and the cursor stay, and go once', (
      tester,
    ) async {
      final phone = await _open(tester);
      await phone.typeAt(_draft, _caret);
      await _pressNow(phone);
      untouched(phone, 'Now');
      for (final (at, step) in steps) {
        await step(phone);
        untouched(phone, at);
      }
      await sendsOnce(phone);
      await phone.close();
    });

    testWidgets('Now, $name: another chat is opened at each step, and this one '
        'again', (tester) async {
      final phone = await _open(tester);
      await phone.typeAt(_draft, _caret);
      await _pressNow(phone);
      for (final (at, step) in steps) {
        await phone.show('b');
        expect(phone.boxText, isEmpty, reason: at);
        await step(phone);
        await phone.show('a');
        untouched(phone, at);
      }
      await sendsOnce(phone);
      await phone.close();
    });

    testWidgets('Move all · Now, $name: the words and the cursor stay, and go '
        'once', (tester) async {
      final phone = await _open(tester);
      await phone.typeAt(_draft, _caret);
      await _moveAllNow(phone);
      // The first of it is heard in Settings.
      await steps.first.$2(phone);
      await phone.show('a');
      untouched(phone, steps.first.$1);
      for (final (at, step) in steps.skip(1)) {
        await step(phone);
        untouched(phone, at);
      }
      await sendsOnce(phone);
      await phone.close();
    });
  }
}
