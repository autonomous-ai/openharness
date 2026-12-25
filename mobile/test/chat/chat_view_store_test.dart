import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';

import '../voice_fakes.dart';

void main() {
  // The sample holds the store while it is open (#6230): what is chosen there must neither reach
  // the state file nor outlast the sample.
  test('choices made while held are not saved, and the release puts back the ones before', () async {
    final storage = MemoryKeyValueStore();
    final store = ChatViewStore(storage: storage);
    await store.setChatByDefault(true);
    expect(storage.values, {'chat_ui_default': 'chat', 'chat_ui_agents': '{}'});

    final release = store.holdUnsaved();
    await store.setChatByDefault(false);
    await store.setShowsChat('m', 'a', true);

    expect(store.chatByDefault, isFalse);
    expect(store.showsChat('m', 'a'), isTrue);
    expect(storage.values, {
      'chat_ui_default': 'chat',
      'chat_ui_agents': '{}',
    }, reason: 'nothing chosen while held is written');

    var told = 0;
    store.addListener(() => told++);
    release();

    expect(store.chatByDefault, isTrue);
    expect(storage.values, {'chat_ui_default': 'chat', 'chat_ui_agents': '{}'});
    expect(told, 1);

    // Saving again after the release writes the real choices only: the held override is gone.
    await store.setShowsChat('m', 'b', false);
    expect(jsonDecode(storage.values['chat_ui_agents']!), {'m\u0000b': false});
  });

  test('the release puts back the per-agent choices held over', () async {
    final storage = MemoryKeyValueStore();
    final store = ChatViewStore(storage: storage);
    await store.setChatByDefault(true);
    await store.setShowsChat('m', 'r', false);
    final saved = Map.of(storage.values);

    final release = store.holdUnsaved();
    // Settings ▸ Chat UI clears every agent's own choice.
    await store.setChatByDefault(false);
    expect(store.showsChat('m', 'r'), isFalse);
    await store.setShowsChat('m', 'r', true);
    release();

    expect(store.showsChat('m', 'r'), isFalse);
    expect(store.showsChat('m', 'other'), isTrue);
    expect(storage.values, saved);
  });

  test('after the release, choices are saved again', () async {
    final storage = MemoryKeyValueStore();
    final store = ChatViewStore(storage: storage);
    store.holdUnsaved()();
    await store.setShowsChat('m', 'a', true);
    expect(jsonDecode(storage.values['chat_ui_agents']!), {'m\u0000a': true});
  });
}
