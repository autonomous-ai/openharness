import 'package:flutter/foundation.dart';
import 'package:path/path.dart' as p;

import 'runtime_platform.dart';

/// True inside `flutter test`, which sets `FLUTTER_TEST` for every test process.
///
/// Widget tests here mount real screens and drive real controllers, so anything
/// that would reach outside the process on construction has to ask first. Two
/// separate reasons, and a thing that polls has both:
///
/// * **It must not act.** A test must not open a socket, shell out, or read a
///   real `~/.harness` — the run would depend on the machine it happens to be
///   on, and on whoever is signed in there.
/// * **It must not tick.** `pumpAndSettle` waits for the frame queue to go
///   quiet, and a `Timer.periodic` never lets it, so one background poll times
///   out every test that mounts the widget holding it.
///
/// One definition rather than a `FLUTTER_TEST` literal at each site: the two
/// call sites are asking the same question, and a second copy is a second thing
/// to get wrong.
final bool kUnderTest =
    const bool.fromEnvironment('HARNESS_TEST') ||
    (!kIsWeb && RuntimePlatform.environment.containsKey('FLUTTER_TEST'));

/// The variables, besides the home's own, that name a folder of the person's:
/// one a home folder is found by, or one Harness, its CLI or an agent is
/// pointed at. Any may lie off the home: an `XDG_DATA_HOME` elsewhere holds
/// Harness's sign-in and keys on Linux. A test moves each into a home of its own
/// (`test/support/test_home.dart`), and under test nothing reaches the real
/// ones (#5923).
const personalFolderVariables = [
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
  'XDG_RUNTIME_DIR',
  'CODEX_HOME',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_PROJECTS_DIR',
  'APPDATA',
  'LOCALAPPDATA',
  'ADAPTER_DATA_DIR',
  'ADAPTER_RUNTIME_DIR',
  'ADAPTER_CLI_DIR',
  'HARNESS_AUTH_DIR',
  'HARNESS_BIN_DIR',
  'HARNESS_DESKTOP_INSTALL_ROOT',
  'HARNESS_FLASHER_CACHE',
  'HARNESS_SKILLS_DIR',
  'TMUX_PASTE_DIR',
  'CURSOR_HOME',
  'HERMES_HOME',
  'GROK_HOME',
  'COMMANDCODE_HOME',
  'PI_HOME',
  'OPENCLAW_HOME',
  'OPENCLAW_STATE_DIR',
  'AGY_HOME',
  'AGY_CONFIG_DIR',
  'COPILOT_HOME',
  'OPENCODE_DATA_DIR',
  'OPENCODE_PLUGIN_DIR',
  'KILO_DATA_DIR',
  'KILO_PLUGIN_DIR',
  'DEVIN_HOME',
  'MUSE_HOME',
  'MUSE_CONFIG_DIR',
  'AMP_PLUGIN_DIR',
  'AMP_SESSIONS_DIR',
  'AMP_STATE_DIR',
  'CURSOR_CONFIG_DIR',
  'CURSOR_DATA_DIR',
  'HARNESS_LOGS_DIR',
  'HARNESS_PTY_DIR',
  'HARNESS_DEVICES_DIR',
  'HARNESS_HOOK_ROUTES_DIR',
  'HARNESS_AGENT_MESSAGES_DIR',
  'HARNESS_CONNECTIONS_DIR',
  'HARNESS_APPLICATIONS_DIR',
  'DSH_DIR',
  'PI_CODING_AGENT_DIR',
  'PI_CODING_AGENT_SESSION_DIR',
  'OPENCODE_CONFIG_DIR',
  'HARNESS_DESKTOP_PROGRAMS_DIR',
];

/// The variables that name a file of the person's, one Harness, its CLI, an
/// agent or git is pointed at: a credential, a store, a socket, a config. As
/// with [personalFolderVariables], a test moves each into its own home, and
/// under test nothing makes the real one (#5923).
const personalFileVariables = [
  'GIT_CONFIG_GLOBAL',
  'HARNESS_ENV_FILE',
  'DOTENV_CONFIG_PATH',
  'ADAPTER_COMPUTER_ID_FILE',
  'HARNESS_DEVICE_DUMP',
  'DEVIN_CONFIG_PATH',
  'ORI_CREDENTIALS_PATH',
  'OPENCODE_CONFIG',
  'OPENCODE_DB',
  'KILO_DB',
  'HC_SOCKET',
  'HARNESSD_BUNDLE',
  'HARNESSD_CORE_SCRIPT',
  'HARNESSD_TEST_HOSTNAME_FILE',
];

/// The person's folders [environment] names: the home (`HOME`, `USERPROFILE`)
/// and each of [personalFolderVariables], absolute and normalized.
List<String> personalFolders(Map<String, String> environment) => [
  for (final name in ['HOME', 'USERPROFILE', ...personalFolderVariables])
    if (environment[name] case final folder?
        when folder.isNotEmpty && p.isAbsolute(folder))
      p.normalize(folder),
];

/// The person's files [environment] names by [personalFileVariables], absolute
/// and normalized.
List<String> personalFiles(Map<String, String> environment) => [
  for (final name in personalFileVariables)
    if (environment[name] case final file?
        when file.isNotEmpty && p.isAbsolute(file))
      p.normalize(file),
];
