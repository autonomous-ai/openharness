import 'dart:async';

import 'package:xterm/xterm.dart';

import '../logging/app_log.dart';
import '../terminal/terminal_session.dart';
import 'app_state.dart';
import 'harness_attachments.dart';

// The desktop's `state/attached_task_delivery.dart`, carried to the phone: the same waits, the same
// readiness read off the screen, the same words. Keep the two in step.

/// How long a new harness has to open its terminal and start its engine. An observed Codex update
/// waits for completion or pane closure instead: the person may leave its confirmation open for
/// longer than this deadline.
const kAttachedTaskOpenTimeout = Duration(minutes: 2);

/// A beat after the engine reports ready, for its input to be drawn.
const kAttachedTaskSettle = Duration(milliseconds: 800);

/// Codex can be alive in its updater before it opens a conversation. An empty chat may not have a
/// session id yet either. Read only the visible terminal, looking for its composer and footer
/// together, not a menu's selected row or an old prompt in scrollback.
enum _CodexStartup { waiting, updating, ready }

_CodexStartup _codexStartup(Terminal terminal) {
  final buffer = terminal.buffer;
  final lines = [
    for (var row = buffer.scrollBack; row < buffer.height; row++)
      buffer.lines[row].getText(),
  ];
  final prompt = lines.lastIndexWhere(
    (line) => RegExp(r'^\s*›').hasMatch(line),
  );
  if (prompt >= 0 &&
      lines
          .skip(prompt + 1)
          .any(
            (line) =>
                RegExp(r'\? for shortcuts|\d+% context left').hasMatch(line),
          )) {
    return _CodexStartup.ready;
  }
  if (RegExp(
    r'Update available!|Updating Codex via|Update ran successfully! Please restart Codex\.',
  ).hasMatch(lines.join('\n'))) {
    return _CodexStartup.updating;
  }
  return _CodexStartup.waiting;
}

/// Can [machineId] take files into a harness's prompt? Both halves are the machine's: a file
/// written there and its path pasted, then a space pasted.
bool canAttachFiles(AppNotifier app, String machineId) {
  final machine = app.stateOf(machineId);
  return machine != null &&
      machine.terminalPasteFileAvailable &&
      machine.terminalPasteRawAvailable;
}

/// The engine [agentId]'s task is meant for, taken before the wait for its terminal: it can end in that wait, and its pane
/// is a terminal then. Empty where its row doesn't say, or is a terminal's already: a task is never for one.
String _meantFor(AppNotifier app, String machineId, String agentId) {
  final engine = app
      .stateOf(machineId)
      ?.agents
      .where((agent) => agent.id == agentId)
      .firstOrNull
      ?.engine;
  return engine == null || engine == 'terminal' ? '' : engine;
}

/// Hands a new harness its files, then its first message.
///
/// A first message given at creation reaches the engine as a launch argument, before any file
/// could: files only travel into a live terminal, which writes each on the harness's machine and
/// pastes its path into the prompt. So a task with files is created without one, and sent here
/// once the prompt holds the paths — as a composer message, which the machine submits and retries
/// Enter for. Returns what went wrong, or null.
Future<String?> deliverAttachedTask(
  AppNotifier app, {
  required String machineId,
  required String agentId,
  required List<HarnessAttachment> files,
  required String task,
}) async {
  appLog.info('attach', 'waiting on $agentId for ${files.length} file(s)');
  final engine = _meantFor(app, machineId, agentId);
  final session = await _readySession(app, machineId, agentId);
  if (session == null) {
    appLog.warn('attach', '$agentId never took input');
    // The harness opened, but a guest drives it and the files never take from one: say so, not
    // a failure to open that would send the person looking for a fault.
    final heldByGuest = app
        .panesFor(machineId)
        .any(
          (pane) =>
              pane.agentId == agentId && pane.session?.heldByGuest == true,
        );
    return heldByGuest
        ? 'A guest controls the harness. Attach the files in its pane.'
        : 'The harness did not open in time. Attach the files in its pane.';
  }
  for (final file in files) {
    // Both the app's own puts, not a person's draft: the task goes in with them (#6217).
    if (await session.pasteFile(file.name, file.bytes, app: true) !=
            UploadEnd.pasted ||
        !await session.appPaste(' ')) {
      appLog.warn('attach', '${file.name} did not reach $agentId');
      return 'Could not attach ${file.name}. Attach it in the pane.';
    }
  }
  appLog.info('attach', '${files.length} file(s) in $agentId; sending task');
  if (task.trim().isEmpty) return null;
  return await session.sendComposerText(task, engine: engine)
      ? null
      : 'The files are attached, but the task was not sent.';
}

/// The harness's terminal once its engine is up and the pane takes input.
Future<TerminalSession?> _readySession(
  AppNotifier app,
  String machineId,
  String agentId,
) async {
  var claimed = false;
  TerminalSession? watchedSession;
  Terminal? watchedTerminal;
  Timer? timeout;
  late void Function() check;
  TerminalSession? ready() {
    final agent = app
        .stateOf(machineId)
        ?.agents
        .where((agent) => agent.id == agentId)
        .firstOrNull;
    if (agent?.launchState != 'ready') return null;
    final session = app
        .panesFor(machineId)
        .where((pane) => pane.agentId == agentId)
        .map((pane) => pane.session)
        .nonNulls
        .firstOrNull;
    if (session == null) return null;
    // Output and replacement keyframes need not change the agent inventory. Watch both so the
    // queued task wakes up when the new composer is drawn.
    if (!identical(watchedSession, session)) {
      watchedSession?.removeListener(check);
      watchedSession = session..addListener(check);
    }
    if (!identical(watchedTerminal, session.terminal)) {
      watchedTerminal?.removeListener(check);
      watchedTerminal = session.terminal..addListener(check);
    }
    if (session.acceptsInput) {
      if (agent?.engine == 'codex') {
        final startup = _codexStartup(session.terminal);
        if (startup == _CodexStartup.updating) timeout?.cancel();
        if (startup != _CodexStartup.ready) return null;
      }
      return session;
    }
    // A pane can open as a watcher, and another window on the account (a desktop) may hold the
    // terminal or take it from the phone. Pressing Start with files is this person asking to type
    // here: take it, once, as the person arriving on the page would, not as Take control does. A
    // holder it can name is taken at once; one nobody named may be a guest, so it is asked first
    // (#5358). Without moving focus: the person may be on another agent by now.
    //
    // Never from a guest of a write-shared harness: only Take control on the page takes from one
    // (#5035). The files wait for the guest to let go; at the timeout the person is told a guest
    // holds it.
    if (!claimed &&
        !session.heldByGuest &&
        (session.watching ||
            session.status == TerminalSessionStatus.takenOver)) {
      claimed = true;
      appLog.info('attach', 'taking control of $agentId to hand it its files');
      // A takeover can notify synchronously. Check again after the take returns so that
      // notification cannot be cancelled by this call's null.
      unawaited(app.takeControlOf(machineId, agentId).then((_) => check()));
    }
    return null;
  }

  final found = Completer<TerminalSession?>();
  TerminalSession? candidate;
  Timer? settle;
  check = () {
    if (found.isCompleted) return;
    if (watchedSession != null &&
        !app.panesFor(machineId).any((pane) => pane.agentId == agentId)) {
      found.complete(null);
      return;
    }
    final session = ready();
    if (identical(candidate, session)) return;
    settle?.cancel();
    candidate = session;
    if (session == null) return;
    settle = Timer(kAttachedTaskSettle, () {
      if (found.isCompleted) return;
      if (identical(ready(), session)) {
        found.complete(session);
      } else {
        candidate = null;
        check();
      }
    });
  };

  timeout = Timer(kAttachedTaskOpenTimeout, () {
    if (!found.isCompleted) found.complete(null);
  });
  app.addListener(check);
  check();
  try {
    return await found.future;
  } finally {
    timeout.cancel();
    settle?.cancel();
    watchedSession?.removeListener(check);
    watchedTerminal?.removeListener(check);
    app.removeListener(check);
  }
}
