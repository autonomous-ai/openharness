import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/harness_file_store.dart';
import 'package:harness_mobile/core/last_opened_agent.dart';

import 'voice_fakes.dart';

/// The record survives the app: written through the state file a phone really uses, read back by a
/// fresh process.
void main() {
  late Directory dir;
  setUp(() => dir = Directory.systemTemp.createTempSync('last-agent-'));
  tearDown(() => dir.deleteSync(recursive: true));

  /// What a relaunch has: a new store and a new record over the same file.
  LastOpenedAgent launch() => LastOpenedAgent(HarnessFileStore(directory: dir));

  /// [LastOpenedAgent.remember] does not wait for its write; a relaunch comes
  /// long after it has landed. A second, not 200ms: under a full parallel run the
  /// write queued behind other tests' disk work and a shorter wait read it early.
  Future<void> settle() => Future<void>.delayed(const Duration(seconds: 1));

  test('the last agent remembered is the one the next launch reads', () async {
    final first = launch();
    first.remember((machineId: 'm', agentId: 'a'));
    first.remember((machineId: 'm', agentId: 'c'));
    await settle();

    expect(await launch().read(), (machineId: 'm', agentId: 'c'));
  });

  test(
    'a prefetched read serves the launch, then reads the disk again',
    () async {
      launch().remember((machineId: 'm', agentId: 'a'));
      await settle();

      final second = launch()..prefetch();
      expect(await second.read(), (machineId: 'm', agentId: 'a'));
      second.remember((machineId: 'm', agentId: 'b'));
      await settle();
      // Not the prefetch again: that read belonged to the launch.
      expect(await second.read(), (machineId: 'm', agentId: 'b'));
    },
  );

  test(
    'the tab kept is read by the next launch, and All leaves nothing to read',
    () async {
      final store = MemoryKeyValueStore();
      final record = LastOpenedAgent(store)..rememberTab('t2');
      await pumpEventQueue();

      expect(store.values['phone_last_tab_v1'], 't2');
      expect(await LastOpenedAgent(store).readTab(), 't2');

      // All is no tab: a stale id left behind would put the next launch back in it.
      record.rememberTab(null);
      await pumpEventQueue();

      expect(store.values.containsKey('phone_last_tab_v1'), isFalse);
      expect(await LastOpenedAgent(store).readTab(), isNull);
    },
  );
}
