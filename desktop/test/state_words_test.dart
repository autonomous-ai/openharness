import 'dart:convert';
import 'dart:io';
import 'dart:ui';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/notify/agent_alerts.dart';
import 'package:harness/notify/alert_sounds.dart';
import 'package:harness/state/harness_activity.dart';
import 'package:harness/state/notification_inbox.dart';
import 'package:harness/terminal/terminal_theme.dart';
import 'package:harness/widgets/harness_activity_mark.dart';

// An agent's state has one word on every platform (#6169). The list is the phone's too
// (cli/src/lib/__fixtures__/state-words.json, docs/naming-system.md), so the two apps can't drift apart again.
final Map<String, dynamic> _list = jsonDecode(
  File('../cli/src/lib/__fixtures__/state-words.json').readAsStringSync(),
) as Map<String, dynamic>;

String _word(String state) =>
    (_list['states'] as List).cast<Map<String, dynamic>>().firstWhere(
          (row) => row['state'] == state,
        )['desktop']
        as String;

AgentAlert _banner(AlertKind kind) => AgentAlert(
  machineId: 'm',
  agentId: 'a',
  title: 'api',
  kind: kind,
  at: DateTime(2026),
);

InboxNotification _row(AlertKind kind) => InboxNotification(
  machineId: 'm',
  agentId: 'a',
  title: 'api',
  detail: 'Tab 1',
  kind: kind,
  unavailable: null,
);

void main() {
  test("an agent's state is said in the list's word", () {
    expect(HarnessActivity.done.label, _list['unread']);
    expect(HarnessActivity.done.label.split(' · ').first, _word('done'));
    expect(HarnessActivity.needsInput.label, _word('needs_you'));
    expect(HarnessActivity.working.label, _word('working'));
    expect(HarnessActivity.background.label, _word('background'));
    expect(HarnessActivity.idle.label, _word('idle'));
    expect(HarnessActivity.failed.label, _word('failed'));
    expect(HarnessActivity.paused.label, _word('stopped'));
    expect(HarnessActivity.offline.label, _word('offline'));
  });

  test('the banner and the inbox say the same words', () {
    expect(_banner(AlertKind.done).sentence, _word('done'));
    expect(_banner(AlertKind.needsYou).sentence, _word('needs_you'));
    expect(_banner(AlertKind.failed).sentence, _word('failed'));
    expect(_row(AlertKind.done).label, _word('done'));
    expect(_row(AlertKind.needsYou).label, _word('needs_you'));
    expect(_row(AlertKind.failed).label, _word('failed'));
  });

  // On a light ground the ramp's yellow is a brown too near the name's black (#6171).
  test('Needs you has an ink of its own on a light ground', () {
    final own = _list['needsYouOnLight'] as String;
    String hex(Color color) =>
        '#${(color.toARGB32() & 0xffffff).toRadixString(16).padLeft(6, '0')}';
    const needs = HarnessActivity.needsInput;
    expect(hex(activityColor(needs, lightTerminalTheme)), own);
    expect(activityColor(needs, darkTerminalTheme), darkTerminalTheme.yellow);
    // The ramp's own yellow is as it was, and so is a state that only shares it.
    expect(
      activityColor(HarnessActivity.starting, lightTerminalTheme),
      lightTerminalTheme.yellow,
    );
  });

  // A state's place is a string that is the word and nothing else. "Finished" inside a sentence (an install that
  // finished, a file that finished uploading) is no state and stays.
  test('no old word stands as a state anywhere in the app', () {
    final old = ((_list['old'] as Map)['desktop'] as List).cast<String>();
    // No longer maintained, and not changed for this: the web app, the Swarm's screen and its orchestrator.
    bool left(String path) =>
        path.contains('/lib/web/') ||
        path.endsWith('/swarm_screen.dart') ||
        path.contains('/lib/orchestrator/');
    final found = <String>[];
    final sources = [
      ...Directory('lib')
          .listSync(recursive: true)
          .whereType<File>()
          .where((file) => file.path.endsWith('.dart')),
      File('macos/Runner/SwarmTitlebar.swift'),
      // The native checks say the title bar's words back to it.
      ...Directory('tool')
          .listSync()
          .whereType<File>()
          .where((file) => file.path.endsWith('.swift')),
    ];
    for (final file in sources) {
      final path = file.path.replaceAll(r'\', '/');
      if (left('/$path')) continue;
      final lines = file.readAsLinesSync();
      for (var i = 0; i < lines.length; i++) {
        for (final word in old) {
          if (lines[i].contains("'$word'") || lines[i].contains('"$word"')) {
            found.add('$path:${i + 1}: $word');
          }
        }
      }
    }
    expect(found, isEmpty);
  });
}
