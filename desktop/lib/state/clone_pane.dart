import '../core/harness_resources.dart' show formatHarnessMemory;
import 'harness_attachments.dart';
import 'harness_placement.dart';
import 'new_harness.dart' show NewHarnessDraft;
import 'pane_arrangement.dart' show PaneSplitRequest;

/// Where a machine's clone of a repository is (#5664), as the workspaces
/// service names it in `project_clone_watch` (`checking_out` on the wire).
enum ClonePhase {
  waiting,
  connecting,
  receiving,
  resolving,
  checkingOut,
  done,
  failed,
  cancelled,
}

const _wirePhases = {
  'waiting': ClonePhase.waiting,
  'connecting': ClonePhase.connecting,
  'receiving': ClonePhase.receiving,
  'resolving': ClonePhase.resolving,
  'checking_out': ClonePhase.checkingOut,
  'done': ClonePhase.done,
  'failed': ClonePhase.failed,
  'cancelled': ClonePhase.cancelled,
};

/// Where a clone tile stands with the desk: not written, for its computer has
/// not said it holds the start (an entry no computer knows would stay on every
/// screen); to be written, now it has; held by the desk (so the tile goes when
/// the desk no longer has it); or not taken (a backend that refuses clone
/// tiles, a tab another computer filled): this window's own for the run, and
/// not written again.
enum CloneOnDesk { notYet, ready, held, refused }

/// What New Harness does once its start made an agent, given that agent's id
/// and folder: the choices it remembers, the files and the task it hands over,
/// the Finder it opens. Returns what went wrong, or null.
typedef AgentStarted = String? Function(String agentId, String? folder);

/// What a window keeps of the New Harness that made a start, until that start
/// made its agent or another took its place: the form is gone before the clone
/// ends. In memory alone, for it holds the person's task and files.
class NewHarnessStart {
  NewHarnessStart({
    required this.draft,
    this.attachments,
    required this._onStarted,
  });

  /// What was chosen and typed, for a New Harness opened on it again.
  final NewHarnessDraft draft;
  final HarnessAttachments? attachments;

  AgentStarted? _onStarted;

  /// Whether the task and the files are still to be handed over.
  bool get pending => _onStarted != null;

  /// Does what follows the start, the first time alone.
  String? run(String agentId, String? folder) {
    final started = _onStarted;
    _onStarted = null;
    return started?.call(agentId, folder);
  }

  /// Another start took all of this over.
  void drop() => _onStarted = null;
}

/// A tile that stands for a start from a repository before its agent exists:
/// the tile's own record, so the agent fills the same tile when the clone
/// ends. [choices] are `createAgent`'s ([startedHere]); [split] and
/// [placement] are where Choose folder opens New Harness.
class ClonePane {
  ClonePane({
    required this.machineId,
    required this.creationId,
    required this.repository,
    required this.repositoryUrl,
    required this.choices,
    this.split,
    this.placement,
    this.attempt = 1,
    this.startedHere = false,
    this.onAccountInUse = false,
    this.onDesk = CloneOnDesk.notYet,
    this.form,
  });

  /// This window pressed Start: it announces and counts what the start made,
  /// and [choices] are the person's, whole, so Retry sends them again. False
  /// for a tile from the desk, started on another computer or before a
  /// restart: it has the engine and the repository alone, and Retry asks.
  final bool startedHere;

  /// It starts on the account in use on its computer, which a Retry asks for
  /// again: not one the person picked for it.
  final bool onAccountInUse;

  final String machineId;

  /// The start this tile follows; Retry makes a new one.
  String creationId;

  /// `owner/name`: what the tile shows. Never the URL, which may carry an
  /// alias the person pasted.
  final String repository;
  final String repositoryUrl;
  Map<String, dynamic> choices;
  final PaneSplitRequest? split;
  final HarnessPlacement? placement;
  int attempt;
  CloneOnDesk onDesk;

  /// The New Harness this window started the tile from; a Retry keeps it,
  /// and so does a tile another Desktop retried, to open New Harness on it
  /// again. It never goes on the desk. Null for a start made elsewhere.
  final NewHarnessStart? form;

  /// Whether this window's own start is still to run what follows it.
  bool get awaitsAgent => startedHere && form?.pending == true;

  /// The start a Retry replaced, whose entry keeps this tile's place on the
  /// desk until the computer holds the new one: the two change in one write.
  String? replaces;

  /// The start the desk is to have for this tile; null for none.
  String? get deskCreationId => switch (onDesk) {
    CloneOnDesk.notYet => replaces,
    CloneOnDesk.ready || CloneOnDesk.held => creationId,
    CloneOnDesk.refused => null,
  };

  /// A new start in the same tile.
  void retry(String creationId) {
    if (onDesk != CloneOnDesk.refused) {
      replaces = deskCreationId;
      onDesk = CloneOnDesk.notYet;
    }
    this.creationId = creationId;
    attempt += 1;
  }

  String get engine => '${choices['engine'] ?? ''}';

  /// The account in use now is in [folder], or is the default one.
  void startIn(String? folder) {
    final home = '${engine}Home';
    choices = {...choices}..remove(home);
    if (folder != null) choices[home] = folder;
  }
}

/// One `project_clone_watch` answer: the clone's phase and numbers.
class CloneProgress {
  const CloneProgress({
    required this.phase,
    required this.revision,
    this.ahead,
    this.percent,
    this.bytes,
    this.secondsLeft,
  });

  final ClonePhase phase;
  final int revision;
  final int? ahead, percent, bytes, secondsLeft;

  /// Null for an answer without an integer `revision` or without a clone:
  /// the follow tells those apart itself. A number of the wrong type or out of
  /// range is left out rather than guessed at.
  static CloneProgress? fromWatch(Map<String, dynamic> answer) {
    final revision = answer['revision'];
    final clone = answer['clone'];
    if (revision is! int || revision < 0 || clone is! Map) return null;
    int? count(Object? value, [int max = 1 << 53]) =>
        value is int && value >= 0 && value <= max ? value : null;
    return CloneProgress(
      phase: _wirePhases[clone['phase']] ?? ClonePhase.connecting,
      revision: revision,
      ahead: count(clone['ahead']),
      percent: count(clone['percent'], 100),
      bytes: count(clone['bytes']),
      secondsLeft: count(clone['secondsLeft']),
    );
  }
}

/// The tile's line while it clones; [engineLabel] once the clone is done and
/// the agent starts.
String cloneHeadline(
  CloneProgress? progress,
  String repository,
  String engineLabel,
) => switch (progress?.phase) {
  ClonePhase.waiting => 'Waiting to clone $repository',
  ClonePhase.done => 'Starting $engineLabel',
  _ => 'Cloning $repository',
};

/// The numbers under the line, or null when there are none to show.
String? cloneDetail(CloneProgress progress) {
  String size(int bytes) => formatHarnessMemory(bytes.toDouble());
  switch (progress.phase) {
    case ClonePhase.waiting:
      final ahead = progress.ahead;
      return ahead == null ? null : (ahead == 0 ? 'Next' : '$ahead ahead');
    case ClonePhase.receiving:
      final parts = [
        if (progress.percent case final percent?) '$percent%',
        if (progress.bytes case final bytes?) size(bytes),
        if (progress.secondsLeft case final seconds?) _timeLeft(seconds),
      ];
      return parts.isEmpty ? null : parts.join(' · ');
    case ClonePhase.resolving:
      final percent = progress.percent;
      return percent == null ? 'Resolving' : 'Resolving · $percent%';
    case ClonePhase.checkingOut:
      final bytes = progress.bytes;
      return bytes == null ? 'Checking out' : 'Checking out · ${size(bytes)}';
    case ClonePhase.connecting:
    case ClonePhase.done:
    case ClonePhase.failed:
    case ClonePhase.cancelled:
      return null;
  }
}

String _timeLeft(int seconds) {
  final minutes = (seconds / 60).round().clamp(1, 1 << 31);
  if (minutes < 60) return '${minutes}m left';
  final rest = minutes % 60;
  return rest == 0
      ? '${minutes ~/ 60}h left'
      : '${minutes ~/ 60}h ${rest}m left';
}

/// What a failed clone's tile says, by the create's code. [code] `missing` is
/// a start the machine has no record of, `unconfirmed` one it cannot say the
/// outcome of (its Harness restarted meanwhile).
String cloneFailureLine({
  required String code,
  String? detail,
  bool accessDenied = false,
  required String machine,
  required String repository,
}) {
  if (accessDenied) return 'No access to $repository on $machine.';
  final name = repository.split('/').last;
  return switch (code) {
    'CLONE_FAILED'
        when RegExp(
          'ssh host key',
          caseSensitive: false,
        ).hasMatch(detail ?? '') =>
      "$machine doesn't trust GitHub's SSH key. "
          'Run ssh -T git@github.com there, then retry.',
    'CLONE_UNREACHABLE' =>
      'Could not reach GitHub from $machine. Check the connection, then retry.',
    'CLONE_TIMEOUT' =>
      'Cloning stopped making progress. Check the connection, then retry.',
    'GIT_UNAVAILABLE' =>
      "Git isn't installed on $machine. Install it, then retry.",
    'PROJECT_EXISTS' =>
      '$name already exists in your projects. Choose it as a folder.',
    'CLONE_DISK_FULL' =>
      "$machine's disk is full. Free some space, then retry.",
    // 3 running and 16 waiting: the workspaces' fixed bound.
    'CLONE_BUSY' => '$machine is cloning 19 repositories. Retry when one ends.',
    'SERVICE_UNAVAILABLE' => 'Harness restarted while cloning. Retry.',
    'missing' => 'This start is no longer on $machine.',
    'unconfirmed' =>
      'Lost track of this start on $machine. It may be running there.',
    _ =>
      detail != null && detail.trim().isNotEmpty
          ? detail
          : 'Could not clone $repository on $machine.',
  };
}
