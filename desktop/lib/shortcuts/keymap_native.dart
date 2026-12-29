import 'app_keymap.dart';
import 'keymap.dart';
import 'keymap_commands.dart';

/// Resolved bindings cross to AppKit only when configuration changes. Native
/// input never reads the file or waits for a Dart reply to decide ownership.
///
/// AppKit hands Flutter every binding's first key, unless [inputOnly] names
/// the commands whose keys alone it hands over (`input`): before a workspace,
/// only Close Tab's, for Settings. The menu rows still take their keys from
/// every binding.
Map<String, Object> nativeKeymapSnapshot(
  AppKeymap keymap, {
  Set<String>? inputOnly,
}) => {
  'version': 1,
  if (inputOnly != null)
    'input': {
      for (final context in KeymapContext.values)
        for (final binding in keymap.current.bindingsFor(context))
          if (!binding.outsideTerminal &&
              binding.keys.length == 1 &&
              inputOnly.contains(binding.command))
            binding.keys.single.toString(),
    }.toList(),
  'contexts': {
    for (final context in KeymapContext.values)
      context.name: [
        for (final binding in keymap.current.bindingsFor(context))
          if (!binding.outsideTerminal &&
              binding.command != null &&
              harnessCommandActive(binding.command!))
            {
              'keys': binding.keys.map((key) => key.toString()).toList(),
              'command': binding.command!,
              'hint': describeKeyBinding(binding),
              'repeatable':
                  harnessCommandById[binding.command]?.repeatable == true,
              if (harnessCommandById[binding.command]?.nativeAction
                  case final String action)
                'menuAction': action,
            },
      ],
  },
};

/// A page's own edit keys: copy, cut, paste, select all, undo, redo.
final _pageEditKeys = {
  KeyStroke('c', control: true),
  KeyStroke('x', control: true),
  KeyStroke('v', control: true),
  KeyStroke('a', control: true),
  KeyStroke('z', control: true),
  KeyStroke('y', control: true),
  KeyStroke('z', control: true, shift: true),
};

/// The keys a field moves its caret or deletes by with Ctrl, Shift or not.
const _fieldMoveKeys = {
  'left',
  'right',
  'up',
  'down',
  'home',
  'end',
  'backspace',
  'delete',
};

/// Whether a page keeps [stroke], the first of a binding to [command] (null
/// for a sequence's). A field's Ctrl move is Harness's only to leave the page:
/// when the two clash, browser habit decides, and nobody is stuck in a page.
bool _pageKeeps(KeyStroke stroke, String? command) =>
    _pageEditKeys.contains(stroke) ||
    (stroke.control &&
        !stroke.alt &&
        !stroke.command &&
        _fieldMoveKeys.contains(stroke.key) &&
        harnessCommandById[command]?.leavesPane != true);

/// The strokes a web page holding the computer's keyboard hands to Harness
/// first on Linux and Windows (#6414), for a runner that never reads the
/// keymap: `ahead`, the first strokes of the workspace's bindings with Ctrl,
/// Alt or Super, and `prefixes`, those of them that start a sequence.
///
/// A page keeps what a person in its field expects there: its edit keys, a
/// field's Ctrl moves (unless bound to a command that leaves the pane or the
/// tab, [HarnessCommand.leavesPane]) and a lone
/// find. It keeps the Ctrl aliases too: they
/// stand aside for a terminal, and a page may be one. Alt with an arrow is
/// Harness's: the pane keys, and a way out of every page.
Map<String, List<String>> pageKeysSnapshot(AppKeymap keymap) {
  final ahead = <String>{};
  final prefixes = <String>{};
  for (final binding in keymap.current.bindingsFor(KeymapContext.workspace)) {
    final first = binding.keys.first;
    final command = binding.command;
    if (command == null ||
        binding.outsideTerminal ||
        !(first.control || first.alt || first.command) ||
        _pageKeeps(first, binding.keys.length > 1 ? null : command)) {
      continue;
    }
    if (binding.keys.length > 1) {
      prefixes.add(first.toString());
    } else if (!harnessCommandActive(command) ||
        command.startsWith('terminal.find')) {
      continue;
    }
    ahead.add(first.toString());
  }
  return {
    'ahead': ahead.toList()..sort(),
    'prefixes': prefixes.toList()..sort(),
  };
}
