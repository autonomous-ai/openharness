import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/shortcuts/keymap_native.dart';
import 'package:harness/shortcuts/keymap.dart';
import 'package:harness/shortcuts/keymap_commands.dart';

import 'keymap_host_test.dart' show MemoryKeymap;

void main() {
  test(
    'the removed creature shortcut is unbound on every desktop platform',
    () {
      addTearDown(() => debugDefaultTargetPlatformOverride = null);
      for (final platform in [
        TargetPlatform.macOS,
        TargetPlatform.linux,
        TargetPlatform.windows,
      ]) {
        debugDefaultTargetPlatformOverride = platform;
        final map = MemoryKeymap();
        final chord = platform == TargetPlatform.macOS
            ? 'cmd+alt+shift+d'
            : 'ctrl+alt+shift+d';
        for (final context in [
          KeymapContext.workspace,
          KeymapContext.terminal,
          KeymapContext.picker,
        ]) {
          expect(
            map.current.match(context, [KeyStroke.parse(chord)]).command,
            isNull,
          );
        }
        expect(harnessCommandById, isNot(contains('app.daemon_preview')));
        expect(
          jsonEncode(nativeKeymapSnapshot(map)),
          isNot(contains('app.daemon_preview')),
        );
        expect(
          map.current.match(KeymapContext.workspace, [
            KeyStroke.parse('cmd+ctrl+alt+shift+d'),
          ]).command,
          isNull,
        );
        map.dispose();
      }
    },
  );
  test('the daemon\'s keys reach native only while daemons are on', () {
    final keymap = MemoryKeymap();
    addTearDown(keymap.dispose);
    addTearDown(() => daemonCommandsActive.value = false);
    expect(daemonCommandsActive.value, isFalse);
    final off = jsonEncode(nativeKeymapSnapshot(keymap));
    expect(off, isNot(contains('"app.daemon"')));
    expect(off, isNot(contains('"app.daemon_talk"')));
    expect(off, isNot(contains('"app.daemon_preview"')));
    expect(off, isNot(contains('alt+cmd+t')));
    daemonCommandsActive.value = true;
    final on = jsonEncode(nativeKeymapSnapshot(keymap));
    expect(on, contains('app.daemon_talk'));
    expect(on, contains('alt+cmd+t'));
  });

  test(
    'native payload carries resolved contexts, unbinding and actual hints',
    () async {
      debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
      addTearDown(() => debugDefaultTargetPlatformOverride = null);
      final keymap = MemoryKeymap();
      addTearDown(keymap.dispose);
      final defaults = nativeKeymapSnapshot(keymap);
      for (final context in ['workspace', 'terminal']) {
        final rows = ((defaults['contexts'] as Map)[context] as List)
            .cast<Map>();
        expect(
          rows.singleWhere(
            (row) => (row['keys'] as List).join(' ') == 'cmd+o',
          )['command'],
          'agent.open',
        );
      }
      keymap.apply('''{"bindings":[
      {"keys":"cmd+t","command":null},
      {"keys":"cmd+o","command":"swarm.new"},
      {"keys":"cmd+k","command":null},
      {"keys":"cmd+k cmd+n","command":"swarm.new"},
      {"keys":"cmd+left","command":null,"when":"terminal"},
      {"keys":"cmd+i","command":null},
      {"keys":"cmd+y","command":"models.list"},
      {"keys":"down","command":null,"when":"picker"},
      {"keys":"ctrl+j","command":"picker.previous","when":"picker"}
    ]}''');
      final changed = nativeKeymapSnapshot(keymap);
      final contexts = changed['contexts']! as Map;
      for (final context in KeymapContext.values) {
        final rows = (contexts[context.name] as List).cast<Map>();
        // The daemon's commands exist only while daemons are on (off here).
        final bindings = keymap.current
            .bindingsFor(context)
            .where((b) => harnessCommandActive(b.command!))
            .toList();
        expect(rows.length, bindings.length);
        for (final binding in bindings) {
          final row = rows.singleWhere(
            (row) => (row['keys'] as List).join(' ') == binding.sequence,
          );
          expect(row['command'], binding.command);
          expect(row['hint'], describeKeyBinding(binding));
          expect(
            row['repeatable'],
            harnessCommandById[binding.command]!.repeatable,
          );
          expect(
            row['menuAction'],
            harnessCommandById[binding.command]!.nativeAction,
          );
        }
        expect(
          rows.any((row) => (row['keys'] as List).join(' ') == 'cmd+t'),
          isFalse,
        );
      }
      expect(
        (contexts['terminal'] as List).any(
          (row) => (row['keys'] as List).join(' ') == 'cmd+left',
        ),
        isFalse,
      );
      expect(
        (contexts['workspace'] as List).any(
          (row) => (row['keys'] as List).join(' ') == 'cmd+left',
        ),
        isTrue,
      );
      final fixture = Platform.environment['HARNESS_KEYMAP_FIXTURE_PATH'];
      if (fixture != null) {
        await File(
          fixture,
        ).writeAsString(jsonEncode({'defaults': defaults, 'changed': changed}));
      }
    },
  );

  // macos/RunnerTests read the app's default keymap from this file, as AppKit gets it: it must not drift.
  test('the macOS runner tests\' keymap is the app\'s default', () async {
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
    addTearDown(() => debugDefaultTargetPlatformOverride = null);
    final keymap = MemoryKeymap();
    addTearDown(keymap.dispose);
    final file = File('macos/RunnerTests/keymap_defaults.json');
    expect(
      jsonDecode(await file.readAsString()),
      jsonDecode(jsonEncode(nativeKeymapSnapshot(keymap))),
      reason:
          'write nativeKeymapSnapshot of the default keymap on macOS to '
          '${file.path}',
    );
  });

  test('a snapshot that names its input hands AppKit those keys alone, and '
      'keeps every binding for the menu rows', () {
    addTearDown(() => debugDefaultTargetPlatformOverride = null);
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
    final map = MemoryKeymap();
    final whole = nativeKeymapSnapshot(map);
    expect(whole, isNot(contains('input')));
    final signedOut = nativeKeymapSnapshot(
      map,
      inputOnly: const {'swarm.close'},
    );
    expect(signedOut['input'], ['cmd+w']);
    expect(signedOut['contexts'], whole['contexts']);
  });

  // #6414: what a web page holding the keyboard hands to Harness first on Linux and Windows.
  group('page keys', () {
    MemoryKeymap keymapOn(TargetPlatform platform) {
      debugDefaultTargetPlatformOverride = platform;
      addTearDown(() => debugDefaultTargetPlatformOverride = null);
      final keymap = MemoryKeymap();
      addTearDown(keymap.dispose);
      return keymap;
    }

    // The Ctrl keys a terminal in a page needs, as in the Browser.
    const terminalKeys = [
      'ctrl+c',
      'ctrl+d',
      'ctrl+r',
      'ctrl+l',
      'ctrl+z',
      'ctrl+a',
    ];

    test('Linux\'s defaults, exactly: a new binding shows up here', () {
      final keys = pageKeysSnapshot(keymapOn(TargetPlatform.linux));
      expect(keys['ahead'], [
        for (var digit = 1; digit <= 9; digit++) 'alt+$digit',
        'alt+bracketleft',
        'alt+bracketright',
        'alt+comma',
        'alt+down',
        'alt+h',
        'alt+i',
        'alt+j',
        'alt+k',
        'alt+l',
        'alt+left',
        'alt+m',
        'alt+n',
        'alt+o',
        'alt+r',
        'alt+right',
        'alt+shift+b',
        'alt+shift+bracketleft',
        'alt+shift+bracketright',
        'alt+shift+d',
        'alt+shift+down',
        'alt+shift+e',
        'alt+shift+enter',
        'alt+shift+i',
        'alt+shift+l',
        'alt+shift+left',
        'alt+shift+m',
        'alt+shift+n',
        'alt+shift+o',
        'alt+shift+p',
        'alt+shift+r',
        'alt+shift+right',
        'alt+shift+s',
        'alt+shift+t',
        'alt+shift+up',
        'alt+shift+w',
        'alt+shift+x',
        'alt+shift+y',
        'alt+slash',
        'alt+up',
        'alt+w',
        'alt+z',
        'ctrl+alt+f',
        'ctrl+alt+s',
        'ctrl+shift+p',
        'ctrl+shift+tab',
        'ctrl+tab',
      ]);
      expect(keys['prefixes'], isEmpty);
      for (final key in terminalKeys) {
        expect(keys['ahead'], isNot(contains(key)));
      }
    });

    test('Windows\'s defaults, exactly: its Ctrl aliases stay the page\'s, '
        'as they stay a terminal\'s', () {
      final keys = pageKeysSnapshot(keymapOn(TargetPlatform.windows));
      expect(keys['ahead'], [
        'alt+down',
        'alt+left',
        'alt+right',
        'alt+shift+d',
        'alt+shift+down',
        'alt+shift+f',
        'alt+shift+i',
        'alt+shift+l',
        'alt+shift+left',
        'alt+shift+m',
        'alt+shift+n',
        'alt+shift+o',
        'alt+shift+p',
        'alt+shift+r',
        'alt+shift+right',
        'alt+shift+s',
        'alt+shift+t',
        'alt+shift+up',
        'alt+shift+w',
        'alt+up',
        for (var digit = 1; digit <= 9; digit++) 'ctrl+$digit',
        'ctrl+comma',
        'ctrl+pagedown',
        'ctrl+pageup',
        'ctrl+shift+b',
        'ctrl+shift+bracketleft',
        'ctrl+shift+bracketright',
        'ctrl+shift+d',
        'ctrl+shift+e',
        'ctrl+shift+h',
        'ctrl+shift+i',
        'ctrl+shift+j',
        'ctrl+shift+k',
        'ctrl+shift+l',
        'ctrl+shift+m',
        'ctrl+shift+n',
        'ctrl+shift+o',
        'ctrl+shift+p',
        'ctrl+shift+r',
        'ctrl+shift+slash',
        'ctrl+shift+t',
        'ctrl+shift+tab',
        'ctrl+shift+w',
        'ctrl+shift+y',
        'ctrl+tab',
      ]);
      for (final key in terminalKeys) {
        expect(keys['ahead'], isNot(contains(key)));
      }
    });

    // The runner names a Russian З by the key under it (page_keys_test.cc).
    test('a person\'s Ctrl+P is Harness\'s', () {
      final keymap = keymapOn(TargetPlatform.linux)
        ..apply('{"bindings": [{"keys": "ctrl+p", "command": "pane.zoom"}]}');
      expect(pageKeysSnapshot(keymap)['ahead'], contains('ctrl+p'));
    });

    test('a page keeps its edit keys, a field\'s Ctrl moves and a lone find, '
        'even bound; Ctrl+arrows bound to leave the pane or the tab are '
        'Harness\'s', () {
      final keymap = keymapOn(TargetPlatform.linux)
        ..apply('''{"bindings": [
          {"keys": "ctrl+c", "command": "pane.zoom"},
          {"keys": "ctrl+v", "command": "agent.new"},
          {"keys": "ctrl+shift+z", "command": "agent.open"},
          {"keys": "ctrl+left", "command": "pane.focus_left"},
          {"keys": "ctrl+right", "command": "navigation.forward"},
          {"keys": "ctrl+up", "command": "swarm.previous"},
          {"keys": "ctrl+down", "command": "swarm.select_2"},
          {"keys": "ctrl+home", "command": "pane.last"},
          {"keys": "ctrl+end", "command": "pane.move_right"},
          {"keys": "ctrl+shift+down", "command": "agent.clone"},
          {"keys": "ctrl+shift+up", "command": "terminal.new"},
          {"keys": "ctrl+shift+home", "command": "shared_tab.leave"},
          {"keys": "ctrl+shift+backspace", "command": "pane.close"},
          {"keys": "ctrl+f", "command": "terminal.find"},
          {"keys": "ctrl+alt+left", "command": "pane.move_left"}
        ]}''');
      final ahead = pageKeysSnapshot(keymap)['ahead']!;
      for (final key in [
        'ctrl+c',
        'ctrl+v',
        'ctrl+shift+z',
        'ctrl+end',
        'ctrl+shift+home',
        'ctrl+shift+backspace',
        'ctrl+f',
      ]) {
        expect(ahead, isNot(contains(key)));
      }
      // Nobody is stuck in a page: a key that leaves it is Harness's.
      for (final key in [
        'ctrl+left',
        'ctrl+right',
        'ctrl+up',
        'ctrl+down',
        'ctrl+home',
        'ctrl+shift+down',
        'ctrl+shift+up',
      ]) {
        expect(ahead, contains(key));
      }
      expect(ahead, contains('ctrl+alt+left'), reason: 'no field move');
      expect(ahead, contains('alt+left'), reason: 'a way out of every page');
    });

    test('a sequence\'s first stroke starts it from a page; an unbound one and '
        'a plain one are not Harness\'s', () {
      final keymap = keymapOn(TargetPlatform.linux)
        ..apply('''{"bindings": [
          {"keys": "ctrl+alt+k l", "command": "pane.zoom"},
          {"keys": "g g", "command": "agent.new"},
          {"keys": "alt+z", "command": null}
        ]}''');
      final keys = pageKeysSnapshot(keymap);
      expect(keys['ahead'], contains('ctrl+alt+k'));
      expect(keys['prefixes'], ['ctrl+alt+k']);
      expect(keys['ahead'], isNot(contains('g')));
      expect(keys['ahead'], isNot(contains('alt+z')));
    });

    test('the daemon\'s keys are Harness\'s only while daemons are on', () {
      final keymap = keymapOn(TargetPlatform.linux);
      addTearDown(() => daemonCommandsActive.value = false);
      expect(pageKeysSnapshot(keymap)['ahead'], isNot(contains('alt+shift+a')));
      daemonCommandsActive.value = true;
      expect(pageKeysSnapshot(keymap)['ahead'], contains('alt+shift+a'));
    });
  });
}
