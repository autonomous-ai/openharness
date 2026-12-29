import 'dart:async';

import 'package:xterm/xterm.dart';

import '../logging/app_log.dart';
import '../terminal/terminal_session.dart';
import 'app_state.dart';
import 'harness_attachments.dart';

/// How long a new harness has to open its terminal and start its engine.
/// A Codex update can wait for confirmation longer than this deadline. Once
/// the update finishes, give the launcher a fresh deadline to restart Codex.
const kAttachedTaskOpenTimeout = Duration(minutes: 2);

/// A beat after the engine reports ready, for its input to be drawn.
const kAttachedTaskSettle = Duration(milliseconds: 800);

/// Codex can be alive in its updater before it opens a conversation. An empty
/// chat may not have a session ID yet either. Read only the visible terminal,
/// looking for its composer as the last thing drawn, not a menu's selected row
/// or an old prompt in scrollback.
enum _CodexStartup { waiting, updating, restarting, ready }

/// Codex's composer markers match the CLI reader (engines/codex/composer.ts).
/// A numbered menu choice can also start with either marker.
final _codexComposer = RegExp(r'^\s*[›»](?:\s|$)');
final _codexMenuRow = RegExp(r'^\s*[›»>]?\s*\d+\.\s');

/// Under the composer Codex draws only its footer, at most a few rows. More
/// is some other screen below a prompt left in the conversation.
const _codexFooterRows = 3;

/// Codex updating itself: its update question, or the updater running. Not
/// the "✨ Update available!" box a ready Codex 0.154 draws above its chat —
/// read as an update, it cancelled the open timeout and the files waited
/// forever.
final _codexUpdating = RegExp(
  r'^\s*[›>]?\s*1\. Update now|Updating Codex via',
  multiLine: true,
);

_CodexStartup _codexStartup(Terminal terminal) {
  final buffer = terminal.buffer;
  final lines = [
    for (var row = buffer.scrollBack; row < buffer.height; row++)
      buffer.lines[row].getText(),
  ];
  if (_codexComposerIsLast(lines)) return _CodexStartup.ready;
  // Match the updater and launch wrapper's notices across terminal rows.
  // A narrow pane can wrap either one, and keyframes keep physical rows.
  final notices = lines.join();
  if (notices.contains('Update ran successfully! Please restart Codex.') ||
      notices.contains('harness: Codex updated. Continuing startup…')) {
    return _CodexStartup.restarting;
  }
  if (_codexUpdating.hasMatch(lines.join('\n'))) return _CodexStartup.updating;
  return _CodexStartup.waiting;
}

/// The composer with only a footer under it. Its footer's words are not
/// relied on: Codex 0.154 replaced `? for shortcuts` and `% context left`
/// with a status line (`gpt-5.5 default · ~/project`), and a harness given a
/// picture never received it or its task (2026-10-18).
bool _codexComposerIsLast(List<String> lines) {
  final composer = lines.lastIndexWhere(
    (line) => _codexComposer.hasMatch(line) && !_codexMenuRow.hasMatch(line),
  );
  if (composer < 0) return false;
  final footer = lines
      .skip(composer + 1)
      .where((line) => line.trim().isNotEmpty);
  return footer.length <= _codexFooterRows &&
      !footer.any(_codexMenuRow.hasMatch);
}

/// Can [machineId] take files into a harness's prompt? Both halves are the
/// daemon's: a file written there and its path pasted, then a space pasted.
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
/// A first message given at creation reaches the engine as a launch argument,
/// before any file could: files only travel into a live terminal, which writes
/// each on the harness's machine and pastes its path into the prompt. So a task
/// with files is created without one, and sent here once the prompt holds the
/// paths — as a composer message, which the machine submits and retries Enter
/// for. Returns what went wrong, or null.
Future<String?> deliverAttachedTask(
  AppNotifier app, {
  required String machineId,
  required String agentId,
  required List<HarnessAttachment> files,
  required String task,
  TerminalSession? terminal,
  bool Function()? stillWanted,
}) async {
  appLog.info('attach', 'waiting on $agentId for ${files.length} file(s)');
  final engine = _meantFor(app, machineId, agentId);
  final readiness = await _readySession(
    app,
    machineId,
    agentId,
    terminal: terminal,
    stillWanted: stillWanted,
  );
  final session = readiness?.session;
  if (session == null) {
    appLog.warn('attach', '$agentId never took input');
    return readiness?.problem ??
        (_guestHolds(app, machineId, agentId, terminal)
            ? 'A guest controls the harness. Attach the files in its pane.'
            : 'The harness did not open in time. Attach the files in its pane.');
  }
  for (final (index, file) in files.indexed) {
    if (stillWanted != null && !stillWanted()) {
      return 'Attachment delivery stopped.';
    }
    // Both the app's own puts, not a person's draft: the task goes in with them (#6217).
    if (!await session.pasteFile(
          file.name,
          await file.readBytes(),
          app: true,
        ) ||
        !await session.appPaste(' ')) {
      // A file's name is the person's content: the log names its place.
      appLog.warn(
        'attach',
        'file ${index + 1} of ${files.length} did not reach $agentId',
      );
      return 'Could not attach ${file.name}. Attach it in the pane.';
    }
  }
  appLog.info('attach', '${files.length} file(s) in $agentId; sending task');
  if (task.trim().isEmpty) return null;
  if (stillWanted != null && !stillWanted()) {
    return 'The files are attached, but the task was not sent.';
  }
  return await session.sendComposerText(task, engine: engine)
      ? null
      : 'The files are attached, but the task was not sent.';
}

/// Hands [files], then [task], to the agent a New Harness started, detached
/// from its form, which may already be gone: [report] is told of a problem.
void handOverFiles(
  AppNotifier app, {
  required String machineId,
  required String agentId,
  required List<HarnessAttachment> files,
  required String task,
  required void Function(String message)? report,
}) {
  if (files.isEmpty) return;
  unawaited(
    deliverAttachedTask(
      app,
      machineId: machineId,
      agentId: agentId,
      files: files,
      task: task,
    ).then((problem) {
      if (problem != null) report?.call(problem);
    }),
  );
}

/// What a form says of files for a machine that cannot take them.
String cannotAttachFiles(String machine) =>
    'Update Harness CLI on $machine to attach files, or remove them.';

/// What is said when a start named no agent to hand the files to.
const kStartedWithoutFiles =
    'The harness started without its files. Attach them in its pane.';

/// A guest of a write-shared harness drives [agentId]'s terminal, which the
/// wait never takes from them: its end says so, not a failure to open that
/// would send the person looking for a fault.
bool _guestHolds(
  AppNotifier app,
  String machineId,
  String agentId, [
  TerminalSession? terminal,
]) =>
    terminal?.heldByGuest == true ||
    app
        .panesFor(machineId)
        .any(
          (pane) =>
              pane.agentId == agentId && pane.session?.heldByGuest == true,
        );

/// The input-ready terminal or a reason that waiting cannot proceed.
Future<({TerminalSession? session, String? problem})?> _readySession(
  AppNotifier app,
  String machineId,
  String agentId, {
  TerminalSession? terminal,
  bool Function()? stillWanted,
}) async {
  var claimed = false;
  var awaitingRestart = false;
  TerminalSession? watchedSession;
  Terminal? watchedTerminal;
  Timer? timeout;
  final found = Completer<({TerminalSession? session, String? problem})?>();
  Timer openDeadline({String? problem}) => Timer(kAttachedTaskOpenTimeout, () {
    if (!found.isCompleted) {
      found.complete(
        problem == null ? null : (session: null, problem: problem),
      );
    }
  });
  late void Function() check;
  TerminalSession? ready() {
    final agent = app
        .stateOf(machineId)
        ?.agents
        .where((agent) => agent.id == agentId)
        .firstOrNull;
    if (agent?.launchState != 'ready') return null;
    final session =
        terminal ??
        app
            .panesFor(machineId)
            .where((pane) => pane.agentId == agentId)
            .map((pane) => pane.session)
            .nonNulls
            .firstOrNull;
    if (session == null) return null;
    // Output and replacement keyframes need not change the agent inventory.
    // Watch both so the queued task wakes up when the new composer is drawn.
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
        switch (_codexStartup(session.terminal)) {
          case _CodexStartup.waiting:
            return null;
          case _CodexStartup.updating:
            if (!awaitingRestart) timeout?.cancel();
            return null;
          case _CodexStartup.restarting:
            if (!awaitingRestart) {
              awaitingRestart = true;
              timeout?.cancel();
              timeout = openDeadline(problem: 'Restart Codex, then try again.');
            }
            return null;
          case _CodexStartup.ready:
            break;
        }
      }
      return session;
    }
    // A pane that arrives over the desk opens as a watcher, and another window
    // on the account (the Mac's own app) may hold the terminal or take it from
    // this one. Pressing New Harness with files is this person asking to type
    // here: take it, once, as a pick would, without moving focus. A holder it
    // can name is taken at once; one nobody named may be a guest, so it is
    // asked first, and the answer decides (#5358).
    //
    // Never from a guest of a write-shared harness: only Take control on the
    // page takes from one (#5035). The wait's end says a guest holds it.
    final pane = app.allPanes
        .where((pane) => identical(pane.session, session))
        .firstOrNull;
    if (!claimed &&
        pane != null &&
        !session.heldByGuest &&
        (session.watching ||
            session.status == TerminalSessionStatus.takenOver)) {
      claimed = true;
      appLog.info('attach', 'taking control of $agentId to hand it its files');
      unawaited(
        app.takeControlOf(pane).then((sent) {
          // A local takeover can notify synchronously: check again after the
          // take returns so that notification cannot be cancelled by this
          // call's null. A take that sent nothing (its machine cannot open the
          // pane yet) is not spent: the next change asks again.
          if (sent) {
            check();
          } else {
            claimed = false;
          }
        }),
      );
    }
    return null;
  }

  TerminalSession? candidate;
  Timer? settle;
  check = () {
    if (found.isCompleted) return;
    if (stillWanted != null && !stillWanted() || terminal?.closedHere == true) {
      found.complete(null);
      return;
    }
    if (terminal == null &&
        watchedSession != null &&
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
        found.complete((session: session, problem: null));
      } else {
        candidate = null;
        check();
      }
    });
  };

  timeout = openDeadline();
  app.addListener(check);
  check();
  try {
    return await found.future;
  } finally {
    timeout?.cancel();
    settle?.cancel();
    watchedSession?.removeListener(check);
    watchedTerminal?.removeListener(check);
    app.removeListener(check);
  }
}

/// Sends [task] into an existing harness through its pane, as a person typing it would: once its engine
/// takes input, as a composer message the machine submits and retries Enter for. ⌘B's router decides
/// where (docs/design/2026-10-09-auto-router.md); this is the app's own door, the same on every machine.
/// Returns what went wrong, or null. [stillWanted], when given, is asked once the pane takes input, the
/// moment before the words are typed: the wait for it can be seconds, and a send the person walked away
/// from in that time must not land.
Future<String?> deliverTask(
  AppNotifier app, {
  required String machineId,
  required String agentId,
  required String task,
  bool Function()? stillWanted,
}) async {
  final engine = _meantFor(app, machineId, agentId);
  final readiness = await _readySession(app, machineId, agentId);
  final session = readiness?.session;
  if (session == null) {
    appLog.warn('route', '$agentId never took input');
    return readiness?.problem ??
        (_guestHolds(app, machineId, agentId)
            ? 'A guest controls the harness. Nothing was sent.'
            : 'The harness did not open in time. Nothing was sent.');
  }
  if (stillWanted != null && !stillWanted()) return 'Nothing was sent.';
  return await session.sendComposerText(task, engine: engine)
      ? null
      : 'The task did not reach the harness. Send it from its pane.';
}
