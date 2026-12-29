import 'dart:async';

import 'key_hints.dart';
import 'finger_target.dart';
import '../state/workspace_chrome.dart';

import 'dart:math' as math;

import 'package:harness/shared/theme/app_icons.dart';
import 'package:file_selector/file_selector.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../accounts/account_lines.dart';
import '../accounts/accounts_controller.dart';
import '../state/pane_arrangement.dart';
import '../core/desktop_window.dart';
import '../core/engine_availability.dart';
import '../core/codex_profiles.dart';
import '../core/dsh_catalog.dart';
import '../core/harness_catalog.dart';
import '../core/first_task.dart';
import '../core/launch_setup.dart';
import '../core/permission_modes.dart';
import '../core/project_folder.dart';
import '../core/github_repository.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../shared/widgets/app_icon_button.dart';
import '../shared/widgets/app_choice_picker.dart';
import '../shared/widgets/app_dialog.dart';
import '../shared/widgets/app_select_field.dart';
import '../shortcuts/app_keymap.dart';
import '../state/app_state.dart';
import '../state/attached_task_delivery.dart';
import '../state/clone_pane.dart';
import '../state/harness_attachments.dart';
import '../state/harness_placement.dart';
import '../state/new_harness.dart';
import '../store/store_editorial.dart';
import 'engine_identity.dart';
import 'codex_account_field.dart';
import 'agent_picker.dart';
import 'box_chrome.dart';
import 'remote_folder_picker.dart';
import 'new_agent_project_picker.dart';
import 'new_harness_attachments.dart';
import 'new_harness_help.dart';
import 'dsh_install_panel.dart';

enum NewAgentDialogResult { created, findExisting, backToSearch }

enum _FolderSource { newProject, local, remote }

/// Opens the Create Agent dialog for [machineId].
///
/// [source] names the door it was opened by — `machine_row`, `rail_empty`,
/// `pane_empty` or `shortcut` — and is required rather than defaulted, so a
/// fifth entry point has to say which one it is instead of quietly filing
/// itself under an existing name.
///
/// Hosts with an Add picker can set [offerFindExisting] and handle
/// [NewAgentDialogResult.findExisting] after the dialog closes.
Future<NewAgentDialogResult?> showNewAgentDialog(
  BuildContext context,
  AppNotifier notifier,
  String machineId, {
  required String source,
  String? initialFolder,
  ProjectFolderRequest? initialProjectFolder,
  String? initialPermissionMode,
  bool initiallyAdvanced = false,
  NewHarnessDraft? initialDraft,
  ValueChanged<NewHarnessDraft>? onBack,
  AppKeymap? keymap,
  String? swarmId,
  PaneSplitRequest? split,
  HarnessPlacement? placement,
  Future<void>? initialEngineProbe,
  bool offerFindExisting = false,
  bool offerBackToSearch = false,

  /// Open with this engine or harness already chosen — the store's Get and
  /// Open buttons, which know exactly which one the person is looking at.
  String? initialEngine,

  /// The harness's first message, sent as it starts — the store's "Try this prompt".
  String? initialPrompt,

  /// The workspace's chrome, for a caller above its [WorkspaceChromeScope]
  /// (the workspace itself); others' is read from [context].
  WorkspaceChrome? chrome,

  /// Open on Existing folder with none chosen yet: a clone tile's Choose
  /// folder, for the folder that the clone could not make.
  bool chooseFolder = false,

  /// The files of the start [initialDraft] came from, sent with its task. The
  /// dialog works on a copy: closed without a start, these are as they were.
  HarnessAttachments? attachments,
}) {
  if (initialDraft != null) {
    machineId = initialDraft.machineId;
    initialEngine = initialDraft.engine;
    if (!chooseFolder) {
      initialFolder = initialDraft.project.folder;
      initialProjectFolder = initialDraft.projectFolderRequest;
    }
    initialPermissionMode = initialDraft.permissionMode;
    initialPrompt = initialDraft.task;
  }
  // Reported here rather than at each call site: the doors are four and
  // growing, and one that forgets to track is a hole in the funnel that only
  // shows up as a number quietly being too small.
  if (notifier.stateOf(machineId)?.machine.isShared == true) {
    machineId =
        notifier.machineStates.values
            .where((m) => !m.machine.isShared)
            .firstOrNull
            ?.machine
            .machineId ??
        '';
  }
  // This dialog uses a separate route. Carry the live picker bindings with
  // it; showGeneralDialog does not capture inherited themes for us.
  final activeKeymap = keymap ?? KeymapTheme.of(context, listen: false);
  // The workspace's chrome too: the web's hidden key hints and its phone
  // width ([WorkspaceChrome.compactBelow]) hold in this route as well.
  chrome ??= WorkspaceChromeScope.maybeOf(context);
  return showAppDialog<NewAgentDialogResult>(
    context: context,
    transitionDuration: Duration.zero,
    veilBlur: 0,
    builder: (context) {
      final dialog = _NewAgentDialog(
        notifier: notifier,
        initialEngine: initialEngine,
        initialPrompt: initialPrompt,
        machineId: machineId,
        initialFolder: initialFolder,
        initialProjectFolder: initialProjectFolder,
        initialPermissionMode: initialPermissionMode,
        initiallyAdvanced: initiallyAdvanced,
        initialDraft: initialDraft,
        onBack: onBack,
        swarmId: swarmId ?? notifier.activeSwarmId,
        split: split,
        placement: placement,
        initialEngineProbe: initialEngineProbe,
        offerFindExisting: offerFindExisting,
        offerBackToSearch: offerBackToSearch,
        chooseFolder: chooseFolder,
        attachments: attachments,
      );
      final scoped = chrome == null
          ? dialog
          : WorkspaceChromeScope(
              chrome: chrome,
              child: KeyHints(visible: chrome.showsKeyHints, child: dialog),
            );
      return activeKeymap == null
          ? scoped
          : KeymapProvider(keymap: activeKeymap, child: scoped);
    },
  );
}

class _NewAgentDialog extends StatefulWidget {
  final AppNotifier notifier;
  final String machineId;
  final String? initialFolder;
  final ProjectFolderRequest? initialProjectFolder;
  final String? initialPermissionMode;
  final bool initiallyAdvanced;
  final NewHarnessDraft? initialDraft;
  final ValueChanged<NewHarnessDraft>? onBack;
  final String swarmId;
  final PaneSplitRequest? split;
  final HarnessPlacement? placement;
  final Future<void>? initialEngineProbe;
  final bool offerFindExisting;
  final bool offerBackToSearch;

  const _NewAgentDialog({
    required this.notifier,
    required this.machineId,
    this.initialFolder,
    this.initialProjectFolder,
    this.initialPermissionMode,
    this.initiallyAdvanced = false,
    this.initialDraft,
    this.onBack,
    required this.swarmId,
    this.split,
    this.placement,
    this.initialEngineProbe,
    required this.offerFindExisting,
    required this.offerBackToSearch,
    this.initialEngine,
    this.initialPrompt,
    this.chooseFolder = false,
    this.attachments,
  });

  /// Open on Existing folder with none chosen yet ([showNewAgentDialog]).
  final bool chooseFolder;
  final HarnessAttachments? attachments;

  /// An engine or harness to open on, chosen elsewhere (the store); null lets
  /// the remembered or first installed engine win.
  final String? initialEngine;

  /// A first message to start the harness with (the store's "Try this prompt").
  final String? initialPrompt;

  @override
  State<_NewAgentDialog> createState() => _NewAgentDialogState();
}

class _NewAgentDialogState extends State<_NewAgentDialog> {
  /// The task: sent, exactly as written, as the harness's first message. Empty
  /// starts the harness with nothing sent. The Store's "Try this prompt" fills
  /// it, and the person can change it before creating.
  late final _task = TextEditingController(
    text: widget.initialDraft?.task ?? widget.initialPrompt?.trim() ?? '',
  );
  late final _attachments = widget.attachments?.copy();

  String? get _firstPrompt {
    final task = _task.text.trim();
    return task.isEmpty || !_takesTask || _taskTooLong ? null : task;
  }

  /// Whether the chosen agent can start on a task at all: only some engines
  /// can be opened with a first message, and a machine refuses one for the
  /// rest. The field says so and keeps what was typed, unsent.
  bool get _takesTask => takesFirstTask(_baseEngine(_engine));

  /// Longer than a machine accepts: Create waits until it is shortened, rather
  /// than sending something the machine refuses or cutting it.
  bool get _taskTooLong =>
      _takesTask && _task.text.trim().length > kFirstTaskMaxLength;
  late bool _taskWasTooLong = _taskTooLong;

  /// Rebuilds the dialog, not just the field, when Create's answer changes.
  void _onTaskChanged() {
    if (_taskTooLong == _taskWasTooLong) return;
    setState(() => _taskWasTooLong = _taskTooLong);
  }

  final _folderFocus = FocusNode(debugLabel: 'Working folder');
  final _agentSearchFocus = FocusNode(debugLabel: 'Agent search');
  final _actionFocus = FocusNode(debugLabel: 'Create or check agent');
  late GitHubRepository? _repository = widget.initialProjectFolder?.repository;
  late String? _projectName = widget.initialProjectFolder?.name;
  late ProjectFolderRequest? _generatedProject =
      widget.initialProjectFolder?.isGenerated == true
      ? widget.initialProjectFolder
      : null;
  final _choicesScroll = ScrollController();
  final _projectChoices = PageStorageBucket();
  late _FolderSource _folderSource =
      widget.initialProjectFolder?.repository != null
      ? _FolderSource.remote
      : widget.initialFolder == null && !widget.chooseFolder
      ? _FolderSource.newProject
      : _FolderSource.local;
  String? _preparedFolder;
  late AgentCreationAttempt? _creation = widget.initialDraft?.attempt;
  bool _checkingCreation = false;
  bool get _confirmationPending => _creation?.awaitingConfirmation == true;
  bool get _choicesLocked => _submitting || _confirmationPending;

  /// The window's state, and the computers' accounts, which decide whether the account picked can start.
  late final _changes = Listenable.merge([
    widget.notifier,
    widget.notifier.accounts,
  ]);

  Future<void> _cancelPending() async {
    if (_submitting || _creation?.canCancelPending != true) return;
    setState(() => _submitting = true);
    final problem = await widget.notifier.cancelAgentCreation(_creation!);
    if (!mounted) return;
    setState(() {
      _submitting = false;
      _error = problem ?? 'Creation cancelled.';
      if (problem == null) _creation = null;
    });
  }

  late String _engine = allEngines.first.id;
  String? _harnessId;
  final _harnessSearchFocus = FocusNode(debugLabel: 'Harness search');
  bool _engineChosenByUser = false;
  bool _selectionTouched = false;
  bool _advancedTouched = false;
  late String _machineId = widget.machineId;
  int _machineRevision = 0;
  late String? _folder = widget.initialFolder;
  late LocalCodexProfile? _codexProfile = widget.initialDraft?.profile;
  late bool _codexProfileChosen = widget.initialDraft?.profileChosen ?? false;
  bool _codexProfilesBusy = true;

  /// Auto-approve unless the person picks otherwise: a new harness works without stopping to ask
  /// for each command — Claude Code's manual mode was what every harness opened in before. Kept
  /// across engine changes; an engine without the picked mode uses its default instead.
  late String _permissionMode =
      widget.initialPermissionMode ?? kDefaultPermissionMode;

  /// The mode [engine] launches in: the picked one when it has it.
  String _permissionModeFor(String engine) {
    final modes = permissionModesOf(engine);
    return modes.any((mode) => mode.id == _permissionMode)
        ? _permissionMode
        : kDefaultPermissionMode;
  }

  /// Direct creation starts compact. More options from the task prompt opens
  /// the advanced controls immediately, keeping the chosen mode visible.
  late bool _advancedOpen = widget.initiallyAdvanced;
  bool _submitting = false;

  /// A harness install is running ahead of the create. Its progress line is
  /// read off the machine's catalog on every rebuild; this only decides what
  /// the button says.
  bool _installing = false;

  @override
  void dispose() {
    _task.dispose();
    _attachments?.dispose();
    _folderFocus.dispose();
    _agentSearchFocus.dispose();
    _harnessSearchFocus.dispose();
    _actionFocus.dispose();
    _choicesScroll.dispose();
    super.dispose();
  }

  @override
  void initState() {
    super.initState();
    _task.addListener(_onTaskChanged);
    final prefs = widget.notifier.agentPreference;
    final asked = widget.initialEngine;
    _harnessId =
        widget.initialDraft?.harnessId ??
        (isHarnessId(asked)
            ? asked
            : asked == null
            ? prefs.harness
            : null);
    final requested = isHarnessId(asked) ? null : asked;
    _engine = widget.initialDraft?.engine ?? _compatibleEngine(requested);
    _engineChosenByUser =
        widget.initialDraft != null ||
        (asked != null && !isHarnessId(asked)) ||
        prefs.engineFor(_harnessId) != null ||
        prefs.value != null;
    if (!_engineChosenByUser) _engine = _preferredInstalledEngine();
    _advancedOpen =
        widget.initialDraft?.advancedOpen ??
        (widget.initiallyAdvanced || prefs.advancedOpen);
    // Which engines this machine actually has. Asked here rather than at
    // connect because the answer costs the far side one interactive shell per
    // engine and is only ever read on this screen. Deferred a frame so the
    // probe's first notifyListeners() does not land mid-build.
    //
    // `force`, every time this dialog opens. A cached answer is worth nothing
    // here: engines arrive and leave through a terminal this app never sees —
    // `npm i -g opencode-ai`, `npm uninstall -g`, a venv deleted out from under
    // a symlink — and an install this very dialog started makes its own stored
    // answer stale the moment it finishes. Re-asking is bounded (one sweep, on
    // a deliberate user action) and the stored rows keep rendering until the new
    // answer lands, so nothing blanks.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) {
        // The modal's fallback focus can win autofocus. Claim the first
        // actionable control once the route and its focus tree are mounted:
        // the agent search, so the dialog opens ready to type — or the
        // project, when the agent was chosen before it opened (the Store).
        (widget.initialEngine == null ? _harnessSearchFocus : _folderFocus)
            .requestFocus();
        unawaited(_probeEngines(initialProbe: widget.initialEngineProbe));
        // And the harnesses, whatever is selected: what the machine has
        // installed is what the agent row shows first.
        unawaited(_probeHarnesses());
        unawaited(_loadAgentPreference());
      }
    });
  }

  /// Refresh compatibility without replacing an explicit engine choice.
  Future<void> _probeHarnesses() async {
    final revision = _machineRevision;
    await widget.notifier.probeDsh(_machineId, force: true);
    if (!mounted ||
        _choicesLocked ||
        revision != _machineRevision ||
        _selectionTouched ||
        widget.initialDraft != null ||
        _harnessId == null ||
        (widget.initialEngine != null && !isHarnessId(widget.initialEngine))) {
      return;
    }
    final preferred = _compatibleEngine(null);
    if (_engine == preferred) return;
    setState(() {
      _engine = preferred;
      _codexProfile = null;
      _codexProfileChosen = false;
      _codexProfilesBusy = true;
    });
  }

  /// The machine's row for harness [id], or null while it has not answered
  /// (or does not know the request). Null is "unknown", never "absent".
  DshEntry? _harness(String id) {
    final machine = widget.notifier.stateOf(_machineId);
    if (machine == null || !machine.dsh.loaded) return null;
    return harnessForOperation(machine.dsh.entries, id);
  }

  bool get _engineIsHarness => _harnessId != null;
  List<String> get _compatibleEngines => _harnessId == null
      ? [for (final engine in allEngines) engine.id, kTerminalEngine]
      : _harness(_harnessId!)?.supportedEngines ?? [_baseEngine(_harnessId!)];
  String _compatibleEngine(String? requested) {
    final prefs = widget.notifier.agentPreference;
    for (final candidate in [
      requested,
      prefs.engineFor(_harnessId),
      prefs.value,
      if (_harnessId != null) _baseEngine(_harnessId!),
    ]) {
      if (candidate != null && _compatibleEngines.contains(candidate)) {
        return candidate;
      }
    }
    return _compatibleEngines.first;
  }

  void _chooseHarness(String id) {
    if (_choicesLocked) return;
    setState(() {
      _engineChosenByUser = true;
      _selectionTouched = true;
      _harnessId = id == NewHarnessController.codingId ? null : id;
      final previous = _engine;
      _engine = _compatibleEngine(
        widget.notifier.agentPreference.engineFor(_harnessId) ?? _engine,
      );
      if (previous != _engine) {
        _codexProfile = null;
        _codexProfileChosen = false;
        _codexProfilesBusy = true;
      }
      if (_generatedProject != null) {
        _generatedProject = ProjectFolderRequest.generated(
          label: _labelOf(_harnessId ?? _engine),
          at: DateTime.now(),
        );
        _projectName = _generatedProject!.name;
      }
      _error = null;
    });
  }

  /// A shell rather than an agent: nothing to install, no task, no permission
  /// mode, and a folder is a place to open in, not a project to prepare.
  bool get _engineIsTerminal => isTerminalEngine(_engine);

  /// The engine a choice actually launches: a harness runs ON one of them, and
  /// that is what travels as `engine` beside the harness id.
  String _baseEngine(String id) => isHarnessId(id)
      ? _harness(id)?.engine ??
            knownHarnessBase[canonicalHarnessId(id)] ??
            'claude'
      : id;

  /// What to call [id] on screen: the machine's name for a harness when it has
  /// answered, else this build's.
  String _labelOf(String id) => currentHarnessName(
    id,
    _harness(id)?.name ??
        (id == 'claude' ? 'Claude Code' : engineIdentity(id).label),
  );

  /// The harness is absent from this machine and Harness would install it
  /// before launching. False until the machine has answered: a harness cannot
  /// be called missing on the strength of a request that has not come back.
  bool _willInstallHarness(String id) {
    final entry = _harness(id);
    return entry != null && !entry.installed;
  }

  /// The line under a harness's name in the agent search: its tagline, in
  /// the project's own words. The machine's catalog first, this build's words
  /// when the machine's CLI does not send one, then its domain, then its
  /// description.
  String? _harnessTagline(DshEntry harness) {
    final identity = engineIdentity(harness.id);
    for (final line in [
      harness.tagline,
      identity.tagline,
      harness.category ?? identity.category,
      harness.description,
    ]) {
      if (line != null && line.trim().isNotEmpty) return line.trim();
    }
    return null;
  }

  /// The harnesses to list after the engines: what the machine named when it
  /// has answered, else the ones this build ships a face for.
  List<DshEntry> get _harnessOptions {
    final machine = widget.notifier.stateOf(_machineId);
    if (machine != null &&
        machine.dsh.loaded &&
        machine.dsh.entries.isNotEmpty) {
      // A viewer package is installed beside the harnesses that use it; it is
      // not something to create.
      return [
        for (final entry in currentHarnessCatalog(machine.dsh.entries))
          if (!entry.isViewerPackage) entry,
      ];
    }
    return [
      for (final identity in knownHarnesses)
        DshEntry(
          id: identity.id,
          name: identity.label,
          category: identity.category,
          author: identity.creator,
          engine: knownHarnessBase[identity.id] ?? 'claude',
        ),
    ];
  }

  /// The one-line install status while a harness install is running, read off
  /// the machine's own narration (`dsh_install_status`), or null.
  /// The install this dialog is watching for the chosen harness: the one in
  /// flight, or the one that just failed (kept on screen so its verdict and
  /// the fix it names stay readable under the Retry). Null otherwise.
  DshInstallRun? get _installRun {
    final run = widget.notifier.stateOf(_machineId)?.dsh.runs[_harnessId];
    if (run == null) return null;
    if (_installing) return run;
    if (run.failed && _harnessId != null && _willInstallHarness(_harnessId!)) {
      return run;
    }
    return null;
  }

  Future<void> _loadAgentPreference() async {
    await widget.notifier.agentPreference.load();
    if (!mounted || _choicesLocked) return;
    final prefs = widget.notifier.agentPreference;
    if (!_advancedTouched && widget.initialDraft == null) {
      setState(
        () => _advancedOpen = widget.initiallyAdvanced || prefs.advancedOpen,
      );
    }
    if (_engineChosenByUser) return;
    if (prefs.value == null &&
        prefs.harness == null &&
        prefs.engineFor(_harnessId) == null) {
      return;
    }
    setState(() {
      if (widget.initialEngine == null) {
        _harnessId = widget.notifier.agentPreference.harness;
      }
      final remembered = _compatibleEngine(null);
      if (_engine != remembered) {
        _engine = remembered;
        _codexProfile = null;
        _codexProfileChosen = false;
        _codexProfilesBusy = true;
      }
    });
  }

  String _preferredInstalledEngine() {
    // A harness is not in the engine probe at all; its own install state is
    // the machine's catalog, and a remembered harness stays chosen. Nor is
    // the terminal: every machine has a shell.
    if (_engineIsHarness || _engineIsTerminal) return _engine;
    final engines = widget.notifier.stateOf(_machineId)?.engines;
    if (engines?.loaded != true || engines?[_engine]?.installed == true) {
      return _engine;
    }
    return allEngines
            .where((identity) => engines?[identity.id]?.installed == true)
            .firstOrNull
            ?.id ??
        _engine;
  }

  Future<void> _probeEngines({Future<void>? initialProbe}) async {
    final machineId = _machineId;
    final revision = _machineRevision;
    await (initialProbe ??
        widget.notifier.probeEngines(machineId, force: true));
    if (!mounted ||
        revision != _machineRevision ||
        _choicesLocked ||
        _engineChosenByUser) {
      return;
    }
    final preferred = _preferredInstalledEngine();
    if (preferred == _engine) return;
    setState(() {
      _engine = preferred;
      _codexProfile = null;
      _codexProfileChosen = false;
      _codexProfilesBusy = true;
    });
  }

  /// What this machine said about the selected engine, or null while the probe
  /// is still out (or when the machine could not answer).
  ///
  /// Null is deliberately not "missing": until the machine has spoken, this
  /// dialog behaves exactly as it did before the probe existed. Claiming an
  /// engine is absent on no evidence would send someone to install one they
  /// already have.
  EngineAvailability? _availability(String engine) {
    final machine = widget.notifier.stateOf(_machineId);
    if (machine == null || !machine.engines.loaded) return null;
    return machine.engines[engine];
  }

  /// A failed availability check can be retried without changing the choices.
  bool get _engineCheckFailed {
    final machine = widget.notifier.stateOf(_machineId);
    if (machine == null) return false;
    return !machine.engines.loaded && machine.engines.error != null;
  }

  bool get _checkingEngines =>
      widget.notifier.stateOf(_machineId)?.engines.inFlight != null;

  void _retryEngineCheck() {
    if (_choicesLocked || _checkingEngines) return;
    unawaited(_probeEngines());
  }

  bool _picking = false;
  late String? _error = widget.initialDraft?.error;

  /// Whether the machine this agent will run on is the computer the app is
  /// running on, which is what decides where the folder is picked.
  ///
  /// Read per build rather than cached: `localOnly`/`localEndpoint` are settled
  /// by `_refreshMachines`, which can land while this dialog is open.
  bool get _machineIsThisComputer =>
      widget.notifier.stateOf(_machineId)?.isLocalMachine ?? false;

  /// Create waits while the Codex accounts are still loading on a machine
  /// that can launch into one, so a click cannot land before the choice does.
  bool get _waitingForCodexProfile =>
      _baseEngine(_engine) == 'codex' &&
      widget.initialDraft?.model == null &&
      _picksCodexAccount &&
      _codexProfilesBusy;

  /// Why the account picked would start nothing now: Create waits on it, and the field says it.
  String? get _codexPickProblem =>
      _baseEngine(_engine) == 'codex' &&
          widget.initialDraft?.model == null &&
          _picksCodexAccount
      ? codexPickProblem(widget.notifier.accounts, _machineId, _codexProfile)
      : null;

  /// The machine's CLI lists its Codex accounts and starts one in an account's folder: an account can be picked there.
  bool get _picksCodexAccount =>
      _availability('codex')?.supportsCodexHome == true &&
      widget.notifier.accounts.statusOf(_machineId) !=
          AccountsStatus.unsupported;

  /// [Machine.displayName], not `name` — the latter is nullable and a machine
  /// that never got one would title the dialog "Create Agent on null".
  String get _machineName =>
      widget.notifier.stateOf(_machineId)?.machine.displayName ??
      'this machine';

  Future<String?> _browse() async {
    if (_picking || _choicesLocked) return null;
    setState(() => _picking = true);
    final revision = _machineRevision;
    try {
      final picked = _machineIsThisComputer
          ? await whileNativePicker(
              () => getDirectoryPath(initialDirectory: _folder),
            )
          : await showRemoteFolderPicker(
              context,
              notifier: widget.notifier,
              machineId: _machineId,
              initialPath: _folder,
            );
      return mounted && !_choicesLocked && revision == _machineRevision
          ? picked
          : null;
    } catch (_) {
      if (mounted && revision == _machineRevision) {
        setState(() => _error = 'Could not open the folder picker. Try again.');
      }
      return null;
    } finally {
      if (mounted) setState(() => _picking = false);
    }
  }

  Future<void> _submit() async {
    final terminal = _engineIsTerminal;
    // A terminal never prepares a folder: "Home" is no cwd at all, which the
    // daemon opens at the machine's home, and a Git repository is not on
    // offer for it.
    final project = _preparedFolder == null && !terminal
        ? _projectFolder
        : null;
    final folder =
        _preparedFolder ??
        (_folderSource == _FolderSource.local ? _folder : null);
    if ((folder == null && project == null && !terminal) ||
        _submitting ||
        (!_confirmationPending &&
            (_waitingForCodexProfile || _codexPickProblem != null))) {
      return;
    }
    final choice = _engine;
    var harness = _harnessId == null
        ? null
        : (_harness(_harnessId!)?.id ?? _harnessId);
    final engine = _baseEngine(choice);
    final profile = _codexProfile;
    final hasModes = permissionModesOf(engine).isNotEmpty;
    final permissionMode = hasModes ? _permissionModeFor(engine) : null;
    final bypassPermission =
        permissionMode != null && permissionModeApproves(permissionMode);
    // Files go into the live terminal, and the task after them.
    final firstPrompt = _firstPrompt;
    final files = _takesTask
        ? _attachments?.files ?? const <HarnessAttachment>[]
        : const <HarnessAttachment>[];
    if (files.isNotEmpty &&
        !_confirmationPending &&
        !canAttachFiles(widget.notifier, _machineId)) {
      setState(() => _error = cannotAttachFiles(_machineName));
      return;
    }
    if (!_confirmationPending) _creation = AgentCreationAttempt();
    setState(() {
      _checkingCreation = _confirmationPending;
      _submitting = true;
      _error = null;
    });
    // Another computer may have signed the account out or removed it since it was picked.
    if (!_confirmationPending &&
        engine == 'codex' &&
        widget.initialDraft?.model == null &&
        profile != null) {
      await widget.notifier.accounts.refresh(_machineId);
      if (!mounted) return;
      if (_codexPickProblem != null) {
        setState(() => _submitting = false);
        return;
      }
    }
    // A harness the machine does not have yet is installed FIRST, as its own
    // step with its own words: minutes of clone and toolchain under a button
    // that said "Creating harness…" would read as a create that hung. The
    // machine's catalog decides "has it" — asked AGAIN at this moment, not
    // read from the answer the dialog opened with: a harness removed or
    // installed in the meantime (`harness dsh remove` in a terminal, another
    // window) made the stale answer send a create for a harness the machine
    // no longer had, and the create failed with "not installed" instead of
    // installing. The answer is an index read on the machine; it is cheap.
    if (harness != null && !_confirmationPending) {
      await _probeHarnesses();
      if (!mounted) return;
      // A machine whose Harness CLI predates harnesses refuses `dsh_list`
      // and would take `dsh` on `agent_create` in silence — creating a plain
      // Claude Code where Autonomous Circuit was picked. Say so and stop here instead.
      final catalog = widget.notifier.stateOf(_machineId)?.dsh;
      if (catalog != null && !catalog.loaded && catalog.error != null) {
        setState(() {
          _submitting = false;
          _error =
              'Update Harness CLI on $_machineName to create a '
              '${_labelOf(harness!)} harness.';
        });
        return;
      }
    }
    if (harness != null &&
        !_confirmationPending &&
        _willInstallHarness(harness)) {
      setState(() => _installing = true);
      final failure = await widget.notifier.installDsh(_machineId, harness);
      if (!mounted) return;
      setState(() => _installing = false);
      if (failure != null) {
        setState(() {
          _submitting = false;
          _error = failure;
        });
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) _actionFocus.requestFocus();
        });
        return;
      }
    }
    if (harness != null && !_confirmationPending) {
      await _probeHarnesses();
      if (!mounted) return;
      harness = _harness(harness)?.id ?? harness;
      if (!(_harness(harness)?.supportedEngines ?? _compatibleEngines).contains(
        engine,
      )) {
        setState(() {
          _submitting = false;
          _error =
              '${_labelOf(harness!)} does not support ${_labelOf(engine)} on $_machineName. Choose a compatible agent.';
        });
        return;
      }
    }
    // The choices as they are now: a clone can end long after this form.
    final notifier = widget.notifier;
    final machineId = _machineId;
    final model = terminal ? null : widget.initialDraft?.model;
    final worktree =
        _sameGitProject && widget.initialDraft?.worktreePreference != null
        ? widget.initialDraft!.worktreePreference
        : project?.gitSource != null
        ? project!.createsWorktree
        : null;
    final report = _attachments?.onDeliveryProblem;
    String? started(String agentId, String? folder) {
      handOverFiles(
        notifier,
        machineId: machineId,
        agentId: agentId,
        files: files,
        task: firstPrompt ?? '',
        report: report,
      );
      unawaited(
        notifier.agentPreference.remember(
          choice,
          harnessId: harness,
          setup: LaunchSetup(
            engine: engine,
            harnessId: harness,
            permissionMode: permissionMode ?? kDefaultPermissionMode,
            model: model,
          ),
          worktree: worktree,
        ),
      );
      return null;
    }

    final creation = _creation!
      ..accountPicked = engine == 'codex' && _codexProfileChosen;
    final form = creation.form = NewHarnessStart(
      draft: _draft.forAnotherStart,
      attachments: _attachments?.copy(),
      onStarted: started,
    );
    final error = await widget.notifier.createAgent(
      _machineId,
      engine: engine,
      folder: terminal ? folder : folder ?? '',
      projectFolder: project,
      swarmId: widget.swarmId,
      split: widget.split,
      placement: widget.placement,
      bypassPermission: bypassPermission,
      permissionMode: permissionMode,
      // Keep the explicit choice even if machine discovery changes mid-submit.
      // The notifier must reject a now-remote target, never use its default login.
      codexHome: engine == 'codex' && widget.initialDraft?.model == null
          ? profile?.path
          : null,
      model: terminal ? null : widget.initialDraft?.model,
      dsh: harness,
      prompt: files.isEmpty ? firstPrompt : null,
      attempt: creation,
    );
    if (error == null) {
      if (creation.agentId case final agentId?) {
        form.run(agentId, null);
      } else if (files.isNotEmpty && creation.form != null) {
        report?.call(kStartedWithoutFiles);
      }
    }
    if (!mounted) return;
    if (error != null) {
      setState(() {
        if (!_confirmationPending) {
          _preparedFolder = _creation?.preparedFolder;
          if (_preparedFolder != null) {
            _folder = _preparedFolder;
            _repository = null;
            _folderSource = _FolderSource.local;
          }
        }
        _submitting = false;
        _error = error;
      });
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _actionFocus.requestFocus();
      });
      return;
    }
    Navigator.of(context).pop(NewAgentDialogResult.created);
  }

  bool get _sameGitProject =>
      _machineId == widget.initialDraft?.machineId &&
      _folder == widget.initialDraft?.project.folder &&
      _preparedFolder == null;

  ProjectFolderRequest? get _projectFolder => switch (_folderSource) {
    _FolderSource.newProject =>
      _generatedProject ?? ProjectFolderRequest.newProject(name: _projectName),
    _FolderSource.local =>
      _folder != null && _sameGitProject
          ? widget.initialDraft?.projectFolderRequest
          : null,
    _FolderSource.remote => switch (_repository) {
      final repository? => ProjectFolderRequest.remote(repository),
      null => null,
    },
  };

  void _toggleAdvanced() {
    _advancedTouched = true;
    setState(() => _advancedOpen = !_advancedOpen);
    unawaited(widget.notifier.agentPreference.setAdvanced(_advancedOpen));
  }

  NewHarnessDraft get _draft {
    final folder =
        _preparedFolder ??
        (_folderSource == _FolderSource.local ? _folder : null);
    return NewHarnessDraft(
      machineId: _machineId,
      engine: _engine,
      harnessId: _harnessId,
      model: _engineIsTerminal ? null : widget.initialDraft?.model,
      advancedOpen: _advancedOpen,
      project: folder != null
          ? NewHarnessProject.folder(folder)
          : _folderSource == _FolderSource.remote && _repository != null
          ? NewHarnessProject.clone(_repository!)
          : _generatedProject != null
          ? NewHarnessProject.generated(_generatedProject!)
          : NewHarnessProject.fresh(_projectName),
      task: _task.text,
      permissionMode: _permissionMode,
      worktree: _preparedFolder != null
          ? false
          : _sameGitProject
          ? widget.initialDraft?.worktree
          : null,
      branchRef: _sameGitProject ? widget.initialDraft?.branchRef : null,
      branchName: _sameGitProject ? widget.initialDraft?.branchName : null,
      placeholder: _sameGitProject ? widget.initialDraft?.placeholder : null,
      gitProject: _sameGitProject ? widget.initialDraft?.gitProject : null,
      profile: _codexProfile,
      profileChosen: _codexProfileChosen,
      attempt: _creation,
      error: _error,
      projectsByMachine: widget.initialDraft?.projectsByMachine ?? const {},
    );
  }

  @override
  Widget build(BuildContext context) {
    // Reads colour tokens, and lives in an Overlay — a top-down rebuild never
    // reaches it, so it has to watch for itself or it strands on the palette it
    // opened with.
    grid.AppTheme.watch(context);
    return ListenableBuilder(
      listenable: _changes,
      builder: (context, _) => PopScope<NewAgentDialogResult>(
        // The launch request cannot be cancelled after it is sent. Keep its
        // outcome visible instead of allowing an accidental second launch.
        canPop: !_submitting,
        onPopInvokedWithResult: (didPop, result) {
          if (didPop && result == null) widget.onBack?.call(_draft);
        },
        child: _buildDialog(context),
      ),
    );
  }

  /// The dialog's title: what it makes, and where a split puts it. The
  /// primary button says "New Harness" alone.
  String get _title =>
      widget.placement?.createAction ??
      switch (widget.split?.axis) {
        PaneResizeAxis.x => 'New Harness to the right',
        PaneResizeAxis.y => 'New Harness below',
        null => 'New Harness',
      };

  Widget _buildDialog(BuildContext context) {
    const edgePadding = 14.0;
    final compactHeight = MediaQuery.sizeOf(context).height < 800;
    final canCreate =
        (_preparedFolder != null ||
            (_folderSource == _FolderSource.local
                ? _folder != null
                : _projectFolder != null)) &&
        !_picking &&
        !_submitting &&
        (_confirmationPending || !_taskTooLong) &&
        (_confirmationPending ||
            !_waitingForCodexProfile && _codexPickProblem == null);

    return CallbackShortcuts(
      bindings: {
        const SingleActivator(LogicalKeyboardKey.enter, meta: true): () {
          if (canCreate) _submit();
        },
        const SingleActivator(LogicalKeyboardKey.enter, control: true): () {
          if (canCreate) _submit();
        },
      },
      child: AlertDialog(
        alignment: Alignment.topCenter,
        insetPadding: const EdgeInsets.fromLTRB(16, 56, 16, 18),
        constraints: BoxConstraints.tightFor(
          width: _dialogWidth + edgePadding * 2,
        ),
        backgroundColor: grid.AppPalette.swarmField,
        surfaceTintColor: Colors.transparent,
        elevation: 4,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(3),
          side: BorderSide(color: boxInk(.24)),
        ),
        title: Text(_title),
        titleTextStyle: boxMonoStyle(color: kBoxFaint),
        contentTextStyle: boxMonoStyle(),
        titlePadding: EdgeInsets.fromLTRB(edgePadding, 12, edgePadding, 0),
        contentPadding: EdgeInsets.fromLTRB(edgePadding, 16, edgePadding, 16),
        actionsPadding: EdgeInsets.fromLTRB(edgePadding, 0, edgePadding, 10),
        actionsOverflowButtonSpacing: 8,
        content: SizedBox(
          width: _dialogWidth,
          child: ConstrainedBox(
            // AlertDialog gives the form the space left by its title and
            // footer, including when the footer wraps or text is enlarged.
            constraints: const BoxConstraints(maxHeight: 840),
            child: Scrollbar(
              controller: _choicesScroll,
              thickness: 4,
              radius: const Radius.circular(2),
              child: SingleChildScrollView(
                controller: _choicesScroll,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    AbsorbPointer(
                      absorbing: _choicesLocked,
                      child: ExcludeFocus(
                        excluding: _choicesLocked,
                        // Clipped choices can overlap the fixed footer in
                        // screen coordinates. Keep Tab in the form's order.
                        child: FocusTraversalGroup(
                          policy: WidgetOrderTraversalPolicy(),
                          child: _choices(),
                        ),
                      ),
                    ),
                    // Last: who, where and which folder are chosen, then what
                    // to do, said right beside the button that starts it.
                    //
                    // Outside the choices' traversal group, and locked the
                    // same way: that group orders Tab by when a focus node
                    // attached, and choosing a machine rebuilds the project
                    // tiles — inside the group they would come AFTER this
                    // field, and Shift-Tab would bounce between the two.
                    AbsorbPointer(
                      absorbing: _choicesLocked,
                      child: ExcludeFocus(
                        excluding: _choicesLocked,
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            const SizedBox(height: 16),
                            _sectionHeader(
                              'First task',
                              _takesTask
                                  ? 'What should your agent work on? (Optional)'
                                  : _engineIsTerminal
                                  ? 'A terminal opens straight on your shell; '
                                        'type there.'
                                  : '${_labelOf(_engine)} starts without one. '
                                        'Tell it once it opens.',
                              null,
                              compactHeight: compactHeight,
                            ),
                            _taskField(
                              minHeight: _tileHeight(
                                MediaQuery.textScalerOf(context),
                                compactHeight: compactHeight,
                                finger: _finger,
                              ),
                            ),
                            if (_attachments case final attachments?) ...[
                              const SizedBox(height: 8),
                              NewHarnessAttachmentChips(
                                attachments: attachments,
                                enabled: !_choicesLocked,
                              ),
                            ],
                          ],
                        ),
                      ),
                    ),
                    // Under everything chosen, and OUTSIDE the AbsorbPointer
                    // above: the choices lock while the install runs, and a
                    // panel inside that lock cannot be clicked (owner,
                    // 2026-09-16: "Show log bấm không được"). The install is
                    // what happens after the choices, and reads that way here.
                    if (!_confirmationPending && _installRun != null) ...[
                      const SizedBox(height: _gapBlock),
                      Semantics(
                        liveRegion: true,
                        child: DshInstallPanel(
                          key: const Key('new-agent-install-status'),
                          run: _installRun!,
                          harnessName: _labelOf(_harnessId ?? _engine),
                          machineName: _machineName,
                        ),
                      ),
                    ],
                    if (_error != null) ...[
                      const SizedBox(height: _gapBlock),
                      Semantics(
                        liveRegion: true,
                        child: Text(
                          _error!,
                          style: Theme.of(context).textTheme.bodySmall
                              ?.copyWith(
                                color: _confirmationPending
                                    ? grid.AppPalette.textSecondary
                                    : Theme.of(context).colorScheme.error,
                              ),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        ),
        actions: [
          SizedBox(
            width: _dialogWidth,
            child: LayoutBuilder(
              builder: (context, constraints) {
                final actions = Wrap(
                  alignment: WrapAlignment.end,
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    // Close belongs to the UNCERTAIN state — a create whose
                    // reply was lost, where the person may leave and check
                    // later. `awaitingConfirmation` is set the moment the
                    // request goes out, so on its own it also covered every
                    // ordinary create in flight, and a disabled Close sat
                    // beside "Creating harness…" meaning nothing (owner,
                    // 2026-09-16). Same gate as Find an agent below.
                    if (_confirmationPending &&
                        (!_submitting || _checkingCreation))
                      TextButton(
                        onPressed: _submitting
                            ? null
                            : () => Navigator.of(context).pop(),
                        style: TextButton.styleFrom(
                          foregroundColor: grid.AppPalette.textSecondary,
                        ).merge(_fingerButton),
                        child: Text(widget.onBack == null ? 'Close' : 'Back'),
                      ),
                    if (widget.offerFindExisting &&
                        _confirmationPending &&
                        (!_submitting || _checkingCreation))
                      TextButton.icon(
                        style: _fingerButton,
                        onPressed: _submitting
                            ? null
                            : () =>
                                  Navigator.of(context)
                                      .pop(NewAgentDialogResult.findExisting),
                        icon: const Icon(AppIcons.search, size: 16),
                        label: const Text('Find a harness'),
                      ),
                    if (_creation?.canCancelPending == true)
                      TextButton(
                        key: const ValueKey('cancel-pending-creation'),
                        style: _fingerButton,
                        onPressed: _submitting ? null : _cancelPending,
                        child: const Text('Cancel request'),
                      ),
                    FilledButton(
                      key: const ValueKey('create-agent-submit'),
                      focusNode: _actionFocus,
                      onPressed: canCreate ? _submit : null,
                      style: FilledButton.styleFrom(
                        minimumSize: Size(0, _finger ? kFingerTarget : 32),
                        maximumSize: const Size(420, double.infinity),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 12,
                          vertical: 8,
                        ),
                        backgroundColor: boxInk(.08),
                        foregroundColor: boxText(1),
                        textStyle: boxMonoStyle(),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(2),
                          side: BorderSide(color: boxInk(.24)),
                        ),
                        disabledForegroundColor: _submitting
                            ? grid.AppPalette.textPrimary
                            : null,
                      ),
                      child: _submitting
                          ? Semantics(
                              liveRegion: true,
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  SizedBox(
                                    width: 14,
                                    height: 14,
                                    child: CircularProgressIndicator(
                                      color: boxText(1),
                                      strokeWidth: 2,
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  // A long harness name ends in an ellipsis
                                  // rather than pushing the button past the
                                  // footer.
                                  Flexible(
                                    child: Text(
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      _checkingCreation
                                          ? 'Checking status…'
                                          : _installing
                                          ? 'Installing ${_labelOf(_harnessId ?? _engine)}…'
                                          : _engineIsTerminal
                                          ? 'Opening terminal…'
                                          : 'Starting harness…',
                                    ),
                                  ),
                                ],
                              ),
                            )
                          : Text(
                              _confirmationPending
                                  ? 'Check status'
                                  : _installRun?.failed == true
                                  ? 'Retry'
                                  : 'New Harness',
                            ),
                    ),
                  ],
                );
                final scale = grid.appTextScaleOf(context);
                final stacked =
                    (_advancedOpen || _confirmationPending) &&
                    constraints.maxWidth < 740 * math.min(1.4, scale);
                // Keep the controls mounted when the footer wraps or hides.
                // In particular, an explicit System default must stay chosen.
                final controls = Flex(
                  direction: stacked ? Axis.vertical : Axis.horizontal,
                  mainAxisSize: stacked ? MainAxisSize.min : MainAxisSize.max,
                  crossAxisAlignment: stacked
                      ? CrossAxisAlignment.start
                      : CrossAxisAlignment.center,
                  children: [
                    Flexible(
                      fit: stacked ? FlexFit.loose : FlexFit.tight,
                      child: _settingsRow(),
                    ),
                    SizedBox(width: stacked ? 0 : 16, height: stacked ? 12 : 0),
                    Align(alignment: Alignment.centerRight, child: actions),
                  ],
                );
                return Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    controls,
                    // Keys where the host shows them; the web's buttons say
                    // the same with a click (audit S8).
                    if (KeyHints.visibleOf(context)) ...[
                      const SizedBox(height: 8),
                      DefaultTextStyle(
                        style: boxMonoStyle(),
                        child: BoxHintStrip(
                          hints: [
                            BoxHint(
                              Theme.of(context).platform == TargetPlatform.macOS
                                  ? 'cmd-enter'
                                  : 'ctrl-enter',
                              _confirmationPending ? 'check status' : 'create',
                              onTap: canCreate ? _submit : null,
                            ),
                            const BoxHint('tab / shift-tab', 'fields'),
                            BoxHint(
                              'esc',
                              widget.onBack == null ? 'close' : 'back',
                              onTap: _submitting
                                  ? null
                                  : () => Navigator.of(context).maybePop(),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ],
                );
              },
            ),
          ),
        ],
      ),
    );
  }

  /// "Machine. Where would you like your agent to run?" and its help link;
  /// a section with no [helpTopic] has the line alone.
  Widget _sectionHeader(
    String label,
    String prompt,
    HarnessHelpTopic? helpTopic, {
    required bool compactHeight,
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 6),
    child: OverflowBar(
      alignment: MainAxisAlignment.spaceBetween,
      overflowAlignment: OverflowBarAlignment.end,
      spacing: 20,
      overflowSpacing: 4,
      children: [
        Semantics(
          header: true,
          child: Text.rich(
            TextSpan(
              children: [
                TextSpan(
                  text: '$label.',
                  style: TextStyle(
                    fontWeight: grid.AppFont.semibold,
                    color: grid.AppPalette.textPrimary,
                  ),
                ),
                TextSpan(text: ' $prompt'),
              ],
            ),
            style: boxMonoStyle(color: grid.AppPalette.textSecondary),
          ),
        ),
        if (helpTopic != null)
          HarnessHelpLink(topic: helpTopic, textStyle: boxMonoStyle()),
      ],
    ),
  );

  /// A tile's height, which depends on the text size and the window's height
  /// but never on its width — so the task field, laid out outside the tiles'
  /// LayoutBuilder, can be the same height as they are.
  static double _tileHeight(
    TextScaler scaler, {
    required bool compactHeight,
    bool finger = false,
  }) {
    return math.max(
      finger ? kFingerTarget : 32,
      scaler.scale(grid.AppType.monoSize) * 1.35 + 14,
    );
  }

  /// On a phone every control here is a finger's size ([kFingerTarget]).
  bool get _finger => workspaceIsCompact(context);

  /// A text button's style on a phone: a finger's size; null elsewhere.
  ButtonStyle? get _fingerButton => _finger
      ? TextButton.styleFrom(
          minimumSize: const Size(kFingerTarget, kFingerTarget),
        )
      : null;

  Widget _choices() => LayoutBuilder(
    builder: (context, constraints) {
      final scaler = MediaQuery.textScalerOf(context);
      final compactHeight = MediaQuery.sizeOf(context).height < 800;
      const sectionGap = 16.0;
      // Single-line choices keep names and machine/project context readable.
      // Their shared full width also makes keyboard focus easy to follow.
      final tileSize = Size(
        constraints.maxWidth,
        _tileHeight(scaler, compactHeight: compactHeight, finger: _finger),
      );
      return Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _sectionHeader(
            'Harness',
            'Choose the workspace and tools.',
            null,
            compactHeight: compactHeight,
          ),
          AgentPicker(
            key: const Key('new-agent-harness-picker'),
            label: 'Harness',
            terminalStyle: true,
            height: tileSize.height,
            width: constraints.maxWidth,
            focusNode: _harnessSearchFocus,
            value: _harnessId ?? NewHarnessController.codingId,
            recent: () => widget.notifier.agentPreference.recentHarnesses,
            installed: {..._installedIds, NewHarnessController.codingId},
            statusOf: _agentStatus,
            choices: [
              AgentChoice(
                id: NewHarnessController.codingId,
                label: 'Coding',
                detail: 'Work in any code project',
                mark: (size) => Icon(AppIcons.code, size: size),
              ),
              for (final harness in _harnessOptions)
                AgentChoice(
                  id: _harness(harness.id)?.id ?? harness.id,
                  label: harness.name,
                  // "MuJoCo by Google DeepMind" over "Advanced physics
                  // simulation" (owner, 2026-09-17). No "on Codex": the engine
                  // underneath is a backend detail (owner, 2026-09-15).
                  detail: _harnessTagline(harness),
                  creator: harness.author ?? engineIdentity(harness.id).creator,
                  // For the search alone: the Store's shelf and the package's
                  // own domain, so "engineering" and "PCB" both find Circuit.
                  keywords: [
                    storeCategoryFor(harness),
                    ?(harness.category ?? engineIdentity(harness.id).category),
                  ].join(' '),
                  description:
                      harness.description ??
                      engineIdentity(harness.id).blurb ??
                      storeStories[harness.id]?.benefit,
                  mark: (size) => EngineMark(
                    engine: harness.id,
                    displayName: harness.name,
                    size: size,
                  ),
                ),
            ],
            onChanged: _chooseHarness,
          ),
          TextButton(
            style: _fingerButton,
            onPressed: _choicesLocked
                ? null
                : () {
                    Navigator.of(context).pop();
                    widget.notifier.openStore();
                  },
            child: const Text('Browse Harness Store…'),
          ),
          SizedBox(height: sectionGap),
          // The section's line, like Machine's and Project's but with no help
          // link (owner, 2026-09-17), and the search box under it naming the
          // chosen agent.
          _sectionHeader(
            'Agent',
            'Choose who you’ll work with.',
            null,
            compactHeight: compactHeight,
          ),
          AgentPicker(
            terminalStyle: true,
            key: const Key('new-agent-agent-picker'),
            focusNode: _agentSearchFocus,
            // A tile's height, so the bar is in proportion with the rows of
            // tiles under it.
            height: tileSize.height,
            width: constraints.maxWidth,
            value: _engine,
            recent: () => _recentAgents,
            installed: _installedIds,
            statusOf: _agentStatus,
            choices: [
              for (final identity in allEngines)
                if (_compatibleEngines.contains(identity.id))
                  AgentChoice(
                    id: identity.id,
                    label: _labelOf(identity.id),
                    detail: identity.tagline ?? identity.category,
                    creator: identity.creator,
                    keywords: identity.category,
                    description: identity.blurb,
                    mark: (size) => EngineMark(engine: identity.id, size: size),
                  ),
              // After every agent: a plain shell, for when none of them is
              // wanted — the same tile ⌘⇧T opens, from here with a machine
              // and a folder chosen. Every machine has one, so the search
              // lists it with what the machine has (_installedIds).
              if (_harnessId == null)
                AgentChoice(
                  id: kTerminalEngine,
                  label: terminalIdentity.label,
                  detail: terminalIdentity.tagline,
                  keywords: '${terminalIdentity.category} shell bash zsh',
                  description: terminalIdentity.blurb,
                  mark: (size) =>
                      EngineMark(engine: kTerminalEngine, size: size),
                ),
            ],
            onChanged: (value) {
              if (_choicesLocked) return;
              setState(() {
                _engineChosenByUser = true;
                _selectionTouched = true;
                if (_engine != value) {
                  _engine = value;
                  if (_generatedProject != null && _harnessId == null) {
                    _generatedProject = ProjectFolderRequest.generated(
                      label:
                          widget.notifier
                              .stateOf(_machineId)
                              ?.dsh[value]
                              ?.name ??
                          engineIdentity(value).label,
                      at: DateTime.now(),
                    );
                    _projectName = _generatedProject!.name;
                  }
                  _codexProfile = null;
                  _codexProfileChosen = false;
                  _codexProfilesBusy = true;
                  // A terminal cannot clone: a Git project chosen for an
                  // agent goes back to the default, as the project picker
                  // is about to be remounted to.
                  if (isTerminalEngine(value) &&
                      _folderSource == _FolderSource.remote) {
                    _repository = null;
                    _folder = null;
                    _folderSource = _FolderSource.newProject;
                  }
                }
                // The choice is kept across agents; one with no flag simply shows none (and sends
                // false, see _submit), so coming back to Claude Code finds it as it was left.
                _error = null;
              });
            },
          ),
          if (!_confirmationPending && _engineCheckFailed) ...[
            const SizedBox(height: 6),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Text(
                    'Couldn’t check whether ${_labelOf(_baseEngine(_engine))} is installed. '
                    'You can still try starting the harness.',
                    style: boxMonoStyle(color: grid.AppPalette.textSecondary),
                  ),
                ),
                const SizedBox(width: 12),
                TextButton(
                  key: const Key('new-agent-retry-check'),
                  style: _fingerButton,
                  onPressed: _checkingEngines ? null : _retryEngineCheck,
                  child: Text(_checkingEngines ? 'Checking…' : 'Retry'),
                ),
              ],
            ),
          ],
          SizedBox(height: sectionGap),
          if (widget.initialDraft?.model case final model?
              when !_engineIsTerminal) ...[
            _sectionHeader(
              'Model',
              [model.id, if (model.node.isNotEmpty) model.node].join(' · '),
              null,
              compactHeight: compactHeight,
            ),
            const SizedBox(height: sectionGap),
          ],
          _sectionHeader(
            'Machine',
            'Where would you like your agent to run?',
            HarnessHelpTopic.machine,
            compactHeight: compactHeight,
          ),
          _machineOptions(tileSize),
          SizedBox(height: sectionGap),
          _sectionHeader(
            'Project',
            _engineIsTerminal
                ? 'Where the shell opens: your home folder, or a project.'
                : 'Start something new or choose an existing project.',
            HarnessHelpTopic.project,
            compactHeight: compactHeight,
          ),
          PageStorage(
            bucket: _projectChoices,
            child: NewAgentProjectPicker(
              terminalStyle: true,
              // Keyed on the kind too: a terminal's tiles differ (Home, no
              // Git), and switching remounts the picker with them.
              key: ValueKey(
                'new-agent-projects-$_machineId-'
                '${_engineIsTerminal ? 'terminal' : 'agent'}',
              ),
              notifier: widget.notifier,
              machineId: _machineId,
              initialFolder: _folder,
              chooseFolder: _folderSource == _FolderSource.local,
              initialProject: _repository != null
                  ? ProjectFolderRequest.remote(_repository!)
                  : _projectName != null
                  ? _generatedProject ??
                        ProjectFolderRequest.newProject(name: _projectName)
                  : null,
              focusNode: _folderFocus,
              tileSize: tileSize,
              locked: _choicesLocked,
              // A terminal opens IN a folder, the way a terminal app does: at
              // home when none is named, never in one prepared or cloned.
              terminal: _engineIsTerminal,
              onBrowse: _browse,
              onSelected: (folder, project) {
                if (_choicesLocked) return;
                setState(() {
                  _folder = folder;
                  _repository = project?.repository;
                  _projectName = project?.name;
                  _generatedProject = project?.isGenerated == true
                      ? project
                      : null;
                  _folderSource = _repository != null
                      ? _FolderSource.remote
                      : folder != null
                      ? _FolderSource.local
                      : _FolderSource.newProject;
                  _preparedFolder = null;
                  _error = null;
                });
              },
            ),
          ),
        ],
      );
    },
  );

  Widget _profileOptions() => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    mainAxisSize: MainAxisSize.min,
    children: [
      if (_picksCodexAccount)
        CodexAccountField(
          textStyle: boxMonoStyle(),
          valueChosen: _codexProfileChosen,
          notifier: widget.notifier,
          machineId: _machineId,
          value: _codexProfile,
          observedPaths: {
            for (final agent in widget.notifier.stateOf(_machineId)!.agents)
              if (agent.engine == 'codex' && agent.codexHome != null)
                agent.codexHome!,
          },
          onChanged: (profile) {
            if (!_choicesLocked) {
              setState(() {
                _codexProfile = profile;
                _codexProfileChosen = true;
              });
            }
          },
          onBusyChanged: (busy) {
            if (_codexProfilesBusy != busy) {
              setState(() => _codexProfilesBusy = busy);
            }
          },
        )
      else
        Text(
          _availability('codex') == null
              ? _engineCheckFailed && !_checkingEngines
                    ? 'Retry the agent check above to load accounts.'
                    : 'Checking whether $_machineName supports accounts…'
              : pickUpdateLine(_machineName),
          style: Theme.of(context).textTheme.bodySmall,
        ),
    ],
  );

  /// The task field: what the harness is told first, exactly as typed, with no
  /// guessing about it (owner, 2026-09-17: "you just pick exactly what you want
  /// and enter the exact task"). One line tall at rest — as tall as the agent
  /// box and the tiles above it, [minHeight] — and taller as lines are added.
  /// Return adds a line; ⌘Return creates, as it does anywhere in the dialog.
  Widget _taskField({required double minHeight}) => ListenableBuilder(
    listenable: _task,
    builder: (context, _) {
      final radius = BorderRadius.circular(2);
      final line =
          MediaQuery.textScalerOf(context).scale(grid.AppType.monoSize) * 1.35;
      final padding = ((minHeight - line) / 2).clamp(6.0, double.infinity);
      final tooLong = _taskTooLong;
      final errorBorder = OutlineInputBorder(
        borderRadius: radius,
        borderSide: BorderSide(
          color: Theme.of(context).colorScheme.error,
          width: 1.5,
        ),
      );
      return TextField(
        key: const Key('new-agent-task'),
        controller: _task,
        // Kept, not cleared, for an agent that cannot take it: choosing one
        // that can sends it after all.
        enabled: _takesTask,
        minLines: 1,
        maxLines: 6,
        keyboardType: TextInputType.multiline,
        textInputAction: TextInputAction.newline,
        style: boxMonoStyle(),
        decoration: InputDecoration(
          hintText: 'Tell your agent what to do first.',
          // Readable, not faint: the hint says what the field is for.
          hintStyle: boxMonoStyle(color: kBoxHint),
          // One line, so an empty box is exactly a tile tall at any width.
          hintMaxLines: 1,
          errorText: tooLong
              ? 'A first task can be up to $kFirstTaskMaxLength characters. '
                    'This one is ${_task.text.trim().length}.'
              : null,
          errorMaxLines: 2,
          errorBorder: errorBorder,
          focusedErrorBorder: errorBorder,
          filled: true,
          fillColor: grid.AppSurface.recess,
          isDense: true,
          // One line fills exactly [minHeight]: the padding is what a line of
          // text at this size leaves. A minimum height on the decoration would
          // reserve the space but paint the fill only around the text.
          contentPadding: EdgeInsets.fromLTRB(18, padding, 8, padding),
          border: OutlineInputBorder(
            borderRadius: radius,
            borderSide: BorderSide.none,
          ),
          enabledBorder: OutlineInputBorder(
            borderRadius: radius,
            borderSide: BorderSide.none,
          ),
          disabledBorder: OutlineInputBorder(
            borderRadius: radius,
            borderSide: BorderSide.none,
          ),
          focusedBorder: OutlineInputBorder(
            borderRadius: radius,
            borderSide: BorderSide(
              color: grid.AppPalette.swarmAccent.withValues(alpha: .7),
              width: 1.5,
            ),
          ),
          // A disabled field takes no clicks, so it offers none.
          suffixIcon: _task.text.isEmpty || !_takesTask
              ? null
              : Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: AppIconButton(
                    key: const Key('new-agent-task-clear'),
                    icon: AppIcons.close,
                    tooltip: 'Clear the task',
                    onPressed: _choicesLocked ? null : _task.clear,
                  ),
                ),
        ),
      );
    },
  );

  Widget _settingsRow() => Wrap(
    spacing: 12,
    runSpacing: 8,
    crossAxisAlignment: WrapCrossAlignment.center,
    children: [
      Semantics(
        label: 'Advanced settings',
        button: true,
        toggled: _advancedOpen,
        child: TextButton(
          key: const Key('new-agent-advanced'),
          onPressed: _choicesLocked ? null : _toggleAdvanced,
          style: TextButton.styleFrom(
            foregroundColor: grid.AppPalette.textSecondary,
            textStyle: boxMonoStyle(),
            minimumSize: _finger
                ? const Size(kFingerTarget, kFingerTarget)
                : const Size(28, 28),
            padding: const EdgeInsets.all(6),
          ),
          child: Text(_advancedOpen ? '[-] Advanced' : '[+] Advanced'),
        ),
      ),
      if (permissionModesOf(_baseEngine(_engine)) case final modes
          when modes.isNotEmpty)
        _setting(_permissionModeField(modes)),
      if (_baseEngine(_engine) == 'codex' && widget.initialDraft?.model == null)
        _setting(_profileOptions()),
    ],
  );

  /// How far the agent may go without asking. The field shows the mode; the menu says what each
  /// one does, since "Accept edits" and "Plan first" mean little on their own.
  Widget _permissionModeField(List<PermissionMode> modes) => SizedBox(
    width: 156 * math.min(1.8, grid.appTextScaleOf(context)),
    height: math.max(
      34,
      MediaQuery.textScalerOf(context).scale(grid.AppType.monoSize) * 1.35 + 14,
    ),
    child: AppSelectField<String>(
      key: const Key('new-agent-permission-mode'),
      textStyle: boxMonoStyle(),
      radius: 2,
      height: math.max(
        34,
        MediaQuery.textScalerOf(context).scale(grid.AppType.monoSize) * 1.35 +
            14,
      ),
      menuWidth: 340,
      value: _permissionModeFor(_baseEngine(_engine)),
      options: [
        for (final mode in modes)
          SelectOption(
            value: mode.id,
            label: mode.label,
            detail: mode.detail,
            leading: () => Icon(
              mode.risky
                  ? AppIcons.shieldOff
                  : mode.id == kDefaultPermissionMode
                  ? AppIcons.shieldCheck
                  : AppIcons.shield,
              size: 16,
              color: mode.risky
                  ? grid.AppPalette.dangerFill
                  : grid.AppPalette.textSecondary,
            ),
          ),
      ],
      onChanged: (mode) {
        if (!_choicesLocked) setState(() => _permissionMode = mode);
      },
    ),
  );

  Widget _setting(Widget child) => Offstage(
    offstage: !_advancedOpen,
    child: ExcludeFocus(
      excluding: !_advancedOpen || _choicesLocked,
      child: IgnorePointer(ignoring: _choicesLocked, child: child),
    ),
  );

  bool _machineOnline(MachineState machine) =>
      machine.isLocalMachine ||
      (machine.nodeOnline == true && !machine.needsLink);

  List<MachineState> get _orderedMachines {
    final machines = widget.notifier.machineStates.values
        .where((m) => !m.machine.isShared)
        .toList();
    int priority(MachineState machine) => machine.isLocalMachine
        ? 0
        : _machineOnline(machine)
        ? 1
        : 2;
    final originalOrder = {
      for (var i = 0; i < machines.length; i++)
        machines[i].machine.machineId: i,
    };
    machines.sort((a, b) {
      final order = priority(a).compareTo(priority(b));
      return order != 0
          ? order
          : originalOrder[a.machine.machineId]!.compareTo(
              originalOrder[b.machine.machineId]!,
            );
    });
    return machines;
  }

  Widget _machineOptions(Size tileSize) => AppChoicePicker<String>(
    terminalStyle: true,
    key: const Key('new-agent-machine-field'),
    value: _machineId,
    moreKey: const Key('new-agent-machine-more'),
    moreLabel: 'More machines',
    moreLeading: const Icon(AppIcons.monitor, size: 22),
    optionKey: (id) => ValueKey('new-agent-machine-$id'),
    showDetails: true,
    compact: true,
    wrap: true,
    tileSize: tileSize,
    preferredValues: _orderedMachines
        .map((machine) => machine.machine.machineId)
        .toList(),
    options: [
      for (final machine in widget.notifier.machineStates.values)
        if (!machine.machine.isShared)
          SelectOption(
            value: machine.machine.machineId,
            label: machine.machine.displayName,
            detail: machine.isLocalMachine ? 'This computer' : 'Remote',
            leading: () => Icon(
              _machineOnline(machine)
                  ? (machine.isLocalMachine
                        ? AppIcons.laptop
                        : AppIcons.monitor)
                  : AppIcons.monitorOff,
              size: 22,
              color: _machineOnline(machine)
                  ? grid.AppPalette.textPrimary
                  : grid.AppPalette.textFaint,
              semanticLabel: _machineOnline(machine) ? 'Online' : 'Offline',
            ),
          ),
    ],
    onChanged: (id) {
      if (id == _machineId || _choicesLocked) return;
      setState(() {
        _machineRevision++;
        _engineChosenByUser = true;
        _selectionTouched = true;
        _machineId = id;
        _folder = null;
        _repository = null;
        _projectName = null;
        _generatedProject = null;
        _folderSource = _FolderSource.newProject;
        _preparedFolder = null;
        _codexProfile = null;
        _codexProfileChosen = false;
        _codexProfilesBusy = true;
        _error = null;
      });
      unawaited(_probeEngines());
      // And its harnesses, whatever is chosen: what this machine has
      // installed is what the agent row shows first.
      unawaited(_probeHarnesses());
    },
  );

  /// The agents you used lately, most recent first: the ones harnesses were
  /// created with here, then the ones running on this machine and the rest.
  List<String> get _recentAgents => [
    ...widget.notifier.agentPreference.recent,
    for (final machine in [
      ?widget.notifier.stateOf(_machineId),
      ...widget.notifier.machineStates.values,
    ])
      for (final agent in machine.agents.reversed) ?agent.engine,
  ];

  /// A line for the agent search's preview: is [id] on the chosen machine, or
  /// will Harness install it first. Null while the machine has not said.
  String? _agentStatus(String id) {
    final machine = widget.notifier.stateOf(_machineId);
    if (machine == null) return null;
    final name = machine.machine.displayName;
    if (isTerminalEngine(id)) return 'Your shell on $name';
    if (isHarnessId(id)) {
      final entry = _harness(id);
      if (entry == null) return null;
      return entry.installed
          ? 'Installed on $name'
          : 'Installs on $name before it starts';
    }
    final engine = machine.engines.loaded ? machine.engines[id] : null;
    if (engine == null) return null;
    if (engine.installed) return 'Installed on $name';
    return engine.installable
        ? 'Installs on $name before it starts'
        : 'Not installed on $name';
  }

  /// What the machine has, by id: engines from its probe, harnesses from its
  /// catalog. The agent search lists them after the agents you used.
  Set<String> get _installedIds {
    final machine = widget.notifier.stateOf(_machineId);
    if (machine == null) return const {};
    return {
      kTerminalEngine,
      for (final entry in machine.dsh.entries)
        if (entry.installed && !entry.isViewerPackage) entry.id,
      for (final engine in machine.engines.byEngine.values)
        if (engine.installed) engine.engine,
    };
  }
}

/// The project picker shares Open Agent’s generous reading space.
const double _dialogWidth = 812;

/// Blocks inside one card: the command, the facts, the reason.
const double _gapBlock = 12;
