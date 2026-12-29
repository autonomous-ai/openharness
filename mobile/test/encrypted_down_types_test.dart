import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/e2ee/envelope.dart';

/// The phone seals exactly the frames the machine insists on.
///
/// ⚠️ **Read from the CLI's source, not copied into this test.** A type the CLI requires sealed and
/// the phone does not fails nowhere on the phone — the frame leaves in the clear and the machine
/// answers E2EE_REQUIRED, which is how `agent_resume` and `git_project_info` both shipped broken.
/// Only a test that reads the CLI's lists notices the day they grow.
///
/// The CLI's rule is `encryptDownFrame` (`cli/src/lib/e2ee/applicationFrames.ts`): the shared core's
/// `ENCRYPTED_DOWN_TYPES` plus the harness-only extensions declared beside it. Both halves are read.
void main() {
  String cli(String path) {
    final file = File(path);
    if (!file.existsSync()) {
      throw StateError(
        '${file.path} missing — run from mobile/ in the monorepo',
      );
    }
    return file.readAsStringSync();
  }

  /// Quoted names in a declared set/array literal, including typed declarations,
  /// and the names of the constants it lists (`CHAT_READ`), declared in the same
  /// file. A spread (`...SHELL_REQUESTS`) is another list, read on its own.
  /// Comments also quote frame names, so exclude them from the contract.
  Set<String> namesIn(String source, String name) {
    final code = source
        .split('\n')
        .map((line) => line.split('//').first)
        .join('\n');
    final declaration = RegExp(
      r'\b' +
          RegExp.escape(name) +
          r'(?:\s*:[^=]+)?\s*=\s*(?:new Set(?:<[^>]+>)?\(\s*)?\[([\s\S]*?)\]',
    ).firstMatch(code);
    if (declaration == null) throw StateError('could not find $name literal');
    final listed = declaration[1]!;
    final constants = RegExp(r'(?<![\w$.])[A-Za-z_$][\w$]*')
        .allMatches(listed.replaceAll(RegExp(r"'[^']*'"), "''"));
    return {
      for (final match in RegExp(r"'([a-z0-9_]+)'").allMatches(listed))
        match[1]!,
      for (final constant in constants)
        // One this test cannot read fails here, rather than leave its frame out of the contract.
        RegExp(
              r'\bconst\s+' +
                  RegExp.escape(constant[0]!) +
                  r"(?:\s*:[^=]+)?\s*=\s*'([a-z0-9_]+)'",
            ).firstMatch(code)?[1] ??
            (throw StateError(
              '$name lists ${constant[0]}, which is no frame name declared beside it',
            )),
    };
  }

  /// Pair-brain frames the phone sends that a CLI may not list in
  /// `PAIR_REQUESTS` yet: the individual-art request, which the harnessd side
  /// adds (daemons/README.md, "Individual art"). Tolerated only while missing
  /// there; once the CLI lists it, it is checked like any other.
  const awaitingCli = {'pair_plate_get'};

  late Set<String> core,
      machineRequests,
      pairRequests,
      shareRequests,
      unwrapped;
  setUpAll(() {
    core = namesIn(cli('../cli/src/lib/e2ee/core.ts'), 'ENCRYPTED_DOWN_TYPES');
    final frames = cli('../cli/src/lib/e2ee/applicationFrames.ts');
    final relay = cli('../cli/src/lib/relayFrames.ts');
    machineRequests = {
      ...namesIn(frames, 'MACHINE_REQUESTS'),
      ...namesIn(cli('../cli/src/lib/shellProtocol.ts'), 'SHELL_REQUESTS'),
      ...namesIn(relay, 'ROUTE_COMMAND_TYPES'),
      ...namesIn(
        cli('../cli/src/messages/wire.ts'),
        'AGENT_MESSAGES_REQUEST_TYPES',
      ),
    };
    pairRequests = namesIn(relay, 'PAIR_REQUESTS');
    shareRequests = namesIn(
      cli('../cli/src/sharing/protocol.ts'),
      'SHARE_REQUEST_TYPES',
    );
    unwrapped = {
      ...pairRequests,
      ...core,
      ...machineRequests,
      ...namesIn(frames, 'FLEET_REQUESTS'),
      ...shareRequests,
      ...namesIn(cli('../cli/src/lib/viewerFrames.ts'), 'VIEWER_DOWN_TYPES'),
    };
  });

  test('every frame the shared core requires sealed is sealed', () {
    expect(core, isNotEmpty);
    expect(core.difference(encryptedDownTypes), isEmpty);
  });

  test('nothing is sealed that the machine would not open', () {
    expect(
      encryptedDownTypes.difference(unwrapped).difference(awaitingCli),
      isEmpty,
    );
  });

  // Read and sent through a shared window (`sharing/shared_window.dart`): the owner's transcript asked
  // for, and the guest's words.
  test(
    'a shared agent\'s chat is asked sealed, by the names the CLI gives it',
    () {
      const chat = {'observer_chat_read', 'observer_chat_send'};
      expect(shareRequests, containsAll(chat));
      expect(encryptedDownTypes, containsAll(chat));
    },
  );

  test('a pair frame the phone sends is sealed', () {
    expect(pairRequests, isNotEmpty);
    for (final type in awaitingCli) {
      expect(encryptedDownTypes, contains(type));
      expect(type, startsWith('pair_'));
    }
  });

  test('a machine request the phone sends is sealed', () {
    // Any quoted use outside the list itself counts as sending it.
    final sent = <String>{};
    for (final file in Directory('lib').listSync(recursive: true)) {
      if (file is! File || !file.path.endsWith('.dart')) continue;
      if (file.path.endsWith('e2ee/envelope.dart')) continue;
      final source = file.readAsStringSync();
      for (final type in machineRequests) {
        if (source.contains("'$type'")) sent.add(type);
      }
    }
    expect(sent.difference(encryptedDownTypes), isEmpty);
  });

  test('a clone is watched and cancelled sealed', () {
    // Listed before the phone's progress screen sends them (#5664), so its
    // first send is not refused E2EE_REQUIRED.
    const clone = {'project_clone_watch', 'project_clone_cancel'};
    expect(machineRequests, containsAll(clone));
    expect(encryptedDownTypes, containsAll(clone));
  });
}
