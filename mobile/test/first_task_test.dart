// What a machine accepts as a first task, as the phone knows it: the engines that take one and how
// long it may be. Both are the CLI's to decide, so both are read back from its source here — the
// desktop's `test/first_task_test.dart`, for the phone's copy. Hermes takes a first task there and
// was missing here, so New dropped its task without a word.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/first_task.dart';
import 'package:harness_mobile/core/project_folder.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/widgets/engine_identity.dart';

void main() {
  final source = File('../cli/src/lib/engineLaunch.ts').readAsStringSync();

  test('the engines that take a first task are the CLI\'s', () {
    final table = RegExp(
      r'export const FIRST_PROMPT_ARGS[^=]*=\s*\{(.*?)\n\}',
      dotAll: true,
    ).firstMatch(source);
    expect(
      table,
      isNotNull,
      reason: 'FIRST_PROMPT_ARGS moved or changed shape',
    );
    // An entry's value, as the CLI writes it: `null` (no first task), an argument list (`[`), `'typed'` (the task is
    // typed into the session once it opens), or an engine contract's field (`OPENCLAW_LAUNCH.firstPrompt`), read from
    // that engine's contract.ts. Any other shape fails here, so a new one is read on purpose, never guessed. The
    // desktop's test reads them the same way.
    bool takes(String engine, String value) {
      if (value == 'null') return false;
      if (value.startsWith('[') || value == "'typed'") return true;
      final field = RegExp(r'^([A-Z_]+)\.firstPrompt$').firstMatch(value);
      expect(field, isNotNull, reason: '$engine: $value is a new shape');
      final declared =
          RegExp(
            'export const ${field!.group(1)} = \\{.*?\\n\\s*firstPrompt:\\s*([^,\\n]+),',
            dotAll: true,
          ).firstMatch(
            File('../cli/src/engines/$engine/contract.ts').readAsStringSync(),
          );
      expect(declared, isNotNull, reason: '$engine: ${field.group(1)} moved');
      return takes(engine, declared!.group(1)!.trim());
    }

    final entries = {
      for (final m in RegExp(
        r'^\s*([a-z]+):\s*([^,\n]+),',
        multiLine: true,
      ).allMatches(table!.group(1)!))
        m.group(1)!: takes(m.group(1)!, m.group(2)!.trim()),
    };
    // Engines whose launch moved into an engine contract (cli/src/engines/<id>/launch.ts) are
    // spread into the table from there; read them where they are declared.
    if (table.group(1)!.contains("...launchField('firstPromptArgs')")) {
      final launches = RegExp(
        r'export const engineLaunches = \{([^}]*)\}',
      ).firstMatch(File('../cli/src/engines/launches.ts').readAsStringSync());
      expect(
        launches,
        isNotNull,
        reason: 'engineLaunches moved or changed shape',
      );
      for (final id in launches!.group(1)!.split(',').map((s) => s.trim())) {
        if (id.isEmpty) continue;
        final contract = RegExp(r'firstPromptArgs:\s*([^,\n]+),').firstMatch(
          File('../cli/src/engines/$id/launch.ts').readAsStringSync(),
        );
        expect(contract, isNotNull, reason: '$id has no firstPromptArgs');
        entries.putIfAbsent(id, () => takes(id, contract!.group(1)!.trim()));
      }
    }
    expect(entries, isNotEmpty);
    expect({
      for (final e in entries.entries)
        if (e.value) e.key,
    }, kFirstTaskEngines);
    expect(takesFirstTask('hermes'), isTrue);
    // The CLI's omp takes one too (the desktop's list has it): New dropped its task here.
    expect(takesFirstTask('omp'), isTrue);
    // Every engine the phone offers is in the CLI's table, one way or the other.
    for (final engine in allEngines) {
      expect(entries.keys, contains(engine.id), reason: engine.id);
      expect(takesFirstTask(engine.id), entries[engine.id], reason: engine.id);
    }
  });

  // Desktop's setup makes the folder, and the phone knows it by its name alone.
  test("the setup's task and its folder's name are the desktop's", () {
    final arrival = File('../desktop/lib/state/first_arrival.dart')
        .readAsStringSync();
    expect(arrival, contains('starterTask = "$setupTask";'));
    expect(arrival, contains('task: starterTask,'));

    // The rule that turns a task into a folder's name, the same on both sides but for its comments.
    final desktop = File('../desktop/lib/core/project_folder.dart')
        .readAsStringSync();
    final phone = File('lib/core/project_folder.dart').readAsStringSync();
    for (final rule in [
      RegExp(r'const _taskNameWords = \d+;'),
      RegExp(r'String\? taskProjectTitle\(.*?\n\}', dotAll: true),
      RegExp(r'String\? taskProjectSlug\(.*?\n\}', dotAll: true),
    ]) {
      final theirs = rule.firstMatch(desktop)?.group(0);
      expect(theirs, isNotNull, reason: '${rule.pattern} moved');
      expect(rule.firstMatch(phone)?.group(0), theirs);
    }
    // The folder has that name before any other, a taken one is numbered from 2, and it is made
    // under `harnesses`.
    expect(
      desktop,
      matches(RegExp(r"name \?\?\s+taskProjectSlug\(task \?\? ''\) \?\?")),
    );
    expect(desktop, contains(r"'$base-${suffix + 1}'"));
    expect(desktop, contains(r"'$base-2'"));
    expect(desktop, contains("p.join(home!, 'harnesses')"));

    final folder = '/home/me/harnesses/${taskProjectSlug(setupTask)}';
    expect(folder, endsWith('/make-a-small-web-page-that'));
    expect(isSetupFolder(folder), isTrue);
    expect(isSetupFolder('$folder-2'), isTrue);
    expect(isSetupFolder('$folder-1'), isFalse);
  });

  test('the longest first task is the CLI\'s', () {
    final limit = RegExp(r'export const MAX_FIRST_PROMPT_CHARS = (\d+)')
        .firstMatch(source);
    expect(limit, isNotNull);
    expect(kFirstTaskMaxLength, int.parse(limit!.group(1)!));
  });

  test('one over the limit is refused in the desktop\'s words, counted after '
      'trimming', () {
    expect(firstTaskLengthError('x' * kFirstTaskMaxLength), isNull);
    // Space around it is not the task, and not counted — the machine trims before it counts.
    expect(firstTaskLengthError('  ${'x' * kFirstTaskMaxLength}\n\n'), isNull);
    expect(firstTaskLengthError(''), isNull);
    expect(
      firstTaskLengthError('x' * (kFirstTaskMaxLength + 1)),
      'A first message can be 2000 characters; this is 2001.',
    );
  });

  // The keys that empty the prompt for a first task are the app's own, not a person's draft: a computer that reads the
  // marks lets the task go in with them (#6217). An older one gets them as typing, as before.
  for (final marks in [true, false]) {
    test(
      "the first task's clear keys are the app's${marks ? '' : ': an older computer'}",
      () async {
        final keys = <TerminalBinaryFrame>[];
        final messages = <Map<String, dynamic>>[];
        final session =
            TerminalSession(
                machineId: 'm',
                agentId: 'a',
                agentName: 'a',
                engineId: 'claude',
                send: (type, payload) async {
                  if (type == 'message') messages.add(payload);
                  return true;
                },
                sendBinary: (frame) async {
                  keys.add(frame);
                  return true;
                },
                marksPutsAvailable: () => marks,
              )
              ..status = TerminalSessionStatus.controlling
              ..streamId = 'stream';
        addTearDown(session.dispose);
        session.terminal.write('❯ Explain this project to me');

        expect(await session.sendFirstTask('make a page'), isTrue);

        expect(
          {for (final frame in keys) frame.kind},
          {marks ? TerminalBinaryKind.appInput : TerminalBinaryKind.input},
        );
        expect(
          utf8.decode([for (final frame in keys) ...frame.bytes]),
          matches(RegExp('^\x0b+\x15+\$')),
        );
        expect(messages.single['content'], 'make a page');
        expect(messages.single['marksPuts'], marks ? isTrue : isNull);
      },
    );
  }
}
