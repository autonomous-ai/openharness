import 'dart:async';
import 'dart:math' as math;

import 'package:clock/clock.dart';
import 'package:harness/shared/theme/app_icons.dart';
import 'package:flutter/services.dart';

import 'package:flutter/material.dart';

import '../shared/theme/app_theme.dart' as grid;
import '../widgets/visible_tick.dart';
import '../shortcuts/app_keymap.dart';
import '../shortcuts/keymap.dart';
import '../shortcuts/keymap_commands.dart';
import '../shortcuts/keymap_keyboard.dart';
import '../widgets/terminal_prompt.dart';
import '../widgets/desktop_chrome.dart';
import '../widgets/pane_menu.dart';
import 'harness_comments.dart';
import 'share_control_history.dart';
import '../state/app_state.dart';
import '../state/swarm_navigation.dart' show externalEngineName;
import '../ws/ws_conn.dart';
import '../community/publish.dart';
import '../agent_messages/shared_tab_errors.dart' show sharedTabErrorText;
import '../agent_messages/shared_tab_placement.dart' show plainSharedText;
import '../agent_messages/shared_tabs.dart' show SharedTabsFailure;

typedef ShareAction = Future<Map<String, dynamic>> Function(
  String action,
  Map<String, dynamic> payload,
);

Future<void> showShareHarnessDialog(
  BuildContext context,
  AppNotifier app,
  String machineId,
  String agentId,
  String name,
) {
  final engine = app
      .stateOf(machineId)
      ?.agents
      .where((agent) => agent.id == agentId)
      .firstOrNull
      ?.engine;
  return showTerminalPrompt<void>(
    context,
    builder: (_) => ShareHarnessDialog(
      name: name,
      engine: engine == null ? null : externalEngineName(engine),
      publish: () => publishHarness(app, machineId, agentId),
      manage: (action, payload) =>
          app.manageHarnessShares(machineId, agentId, action, payload),
    ),
  );
}

/// What Can control hands a guest: keystrokes into the owner's own sign-in.
class SharePermissionNotice extends StatelessWidget {
  const SharePermissionNotice({super.key, required this.engine});

  /// The agent's display name (`Claude Code`); null when unknown.
  final String? engine;

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    return Text(
      'They type into your own ${engine ?? 'agent'} login.',
      style: DesktopChrome.text(size: 13, color: grid.AppPalette.warn),
    );
  }
}

class ShareHarnessDialog extends StatefulWidget {
  const ShareHarnessDialog({
    super.key,
    required this.name,
    required this.manage,
    this.publish,
    this.tabMode = false,
    this.errorMachine,
    this.engine,
  });
  final String name;

  /// The agent's display name, for what Can control means.
  final String? engine;

  /// Inviting people to a shared tab: no link, Access or Comments, and at
  /// most [maxTabInvites] addresses at a time. `list` answers `shares`
  /// (`email`, `expiresAt`, and an `id` only when the invitation can be
  /// revoked); `invite` may also answer `refused` (`email`, `error`).
  final bool tabMode;

  /// The name of the computer a refused action needed, for "… is away".
  final String? errorMachine;
  final ShareAction manage;

  /// Hands the harness to the Hub, returning what the person does next there.
  final Future<String> Function()? publish;
  @override
  State<ShareHarnessDialog> createState() => _ShareHarnessDialogState();
}

enum _ShareRow {
  access,
  people,
  options,
  expiry,
  permission,
  comments,
  stop,
  copy,
  retry,
}

/// What a recipient's row in People offers, in the order it shows them.
enum _Person { permission, history, remove }

const maxTabInvites = 8;

class _ShareHarnessDialogState extends State<ShareHarnessDialog>
    with WidgetsBindingObserver, VisibleTick<ShareHarnessDialog> {
  final _focus = FocusNode(debugLabel: 'share-form');
  final _emailFocus = FocusNode(debugLabel: 'share-emails');
  final _commentsFocus = FocusNode(debugLabel: 'share-comments');
  final _commentsKey = GlobalKey();
  final _formScroll = ScrollController();
  final _sideScroll = ScrollController();
  final _rowKeys = {for (final row in _ShareRow.values) row: GlobalKey()};
  final _choiceKeys = <int, GlobalKey>{};
  late _ShareRow _row = widget.tabMode ? _ShareRow.people : _ShareRow.copy;
  bool _options = false, _picking = false, _hideChoices = false;
  int _choice = 0;

  final _emails = TextEditingController();
  List<Map<String, dynamic>> _shares = [];
  bool _loading = true, _busy = false;
  String? _error, _notice;
  int _days = 30;

  /// What a new invitation lets its people do: `read` or `write`.
  String _permission = 'read';

  /// The invitation whose Permission menu is open, and the menu's closer.
  (String, VoidCallback)? _menu;

  /// The invitation whose control history is open, and its spans.
  String? _historyId;
  List<Map<String, dynamic>> _spans = const [];
  Map<String, dynamic>? _link;
  bool _collaboration = false, _manualCopy = false;
  int _revision = 0;
  bool _refreshing = false;
  @override
  void initState() {
    super.initState();
    // The dialog veil autofocuses its own Escape scope first, and only one
    // autofocus wins per scope — so the form asks for the keys itself.
    _focusPane();
    unawaited(_load());
    // A shared tab's people come from the roster the app already holds; it
    // reads again after each action, so nothing polls while the form is open.
    // A harness's list is read every 5 seconds while the dialog can be seen.
    if (!widget.tabMode) visibleTick(const Duration(seconds: 5));
  }

  @override
  void onTick() {
    if (!_busy) unawaited(_load(quiet: true));
  }

  @override
  void onScreenChanged(bool onScreen) {
    if (onScreen && !widget.tabMode) onTick();
  }

  @override
  void dispose() {
    _emails.dispose();
    _focus.dispose();
    _emailFocus.dispose();
    _commentsFocus.dispose();
    _formScroll.dispose();
    _sideScroll.dispose();
    super.dispose();
  }

  /// A removed invitation is listed only while its control history is kept.
  static bool _removed(Map<String, dynamic> share) => share['removed'] == true;

  /// An expired invitation lets no one in, whatever it was for.
  static bool _controls(Map<String, dynamic> share) =>
      share['permission'] == 'write' &&
      !_removed(share) &&
      share['expired'] != true;

  /// Whether a row's Permission can switch it. The switch invites its email
  /// again with no days, so an expired row would come back for 30 days:
  /// adding it again is what renews it. Only a daemon that knows Can control
  /// answers a row's permission; an older one would reset the expiry and
  /// change nothing.
  static bool _switchable(Map<String, dynamic> share) =>
      !_removed(share) &&
      share['expired'] != true &&
      share['permission'] is String;

  /// The People pane's choices after the field and Add people, in order:
  /// an invitation needs an id to be changed, and a removed one offers only
  /// its History.
  List<(String, _Person)> get _personChoices => [
    for (final share in _shares)
      if (share['id'] case final String id) ...[
        if (!widget.tabMode && _switchable(share)) (id, _Person.permission),
        if (!widget.tabMode &&
            (_controls(share) || share['hasHistory'] == true))
          (id, _Person.history),
        if (!_removed(share)) (id, _Person.remove),
      ],
  ];

  String _message(Object error) => error is SharedTabsFailure
      ? sharedTabErrorText(error, machine: widget.errorMachine)
      : error is WsRequestFailure && error.code == 'UNSUPPORTED'
      ? 'Update Harness on this machine to start sharing.'
      : error is WsRequestFailure && error.detail != null
      ? error.detail!
      : 'Could not reach this harness. Check the connection and try again.';

  /// [request] is what was asked: only an answer to a request for the open
  /// History carries its spans.
  void _accept(
    Map<String, dynamic> response, [
    Map<String, dynamic> request = const {},
  ]) {
    final choices = _personChoices;
    final kept =
        _row == _ShareRow.people && _choice >= 2 && _choice - 2 < choices.length
        ? choices[_choice - 2]
        : null;
    _collaboration = !widget.tabMode && response['collaboration'] == true;
    _link = response['link'] is Map
        ? Map<String, dynamic>.from(response['link'] as Map)
        : null;
    _shares = [
      for (final row in response['shares'] as List? ?? const [])
        Map<String, dynamic>.from(row as Map),
    ];
    // A menu left open over a row that lost its Permission would keep no
    // focus once the pane takes it back, and stop taking the arrows.
    if (_menu case (final id, final close)
        when !_personChoices.contains((id, _Person.permission))) {
      close();
    }
    if (kept != null) {
      final index = _personChoices.indexOf(kept);
      _choice = index < 0 ? 0 : index + 2;
      if (_picking && index < 0) _focusPane();
    }
    if (!_personChoices.contains((_historyId, _Person.history))) {
      _historyId = null;
      _spans = const [];
    } else if (request['history'] == _historyId) {
      final history = response['history'];
      _spans = [
        if (history is Map && history['id'] == _historyId)
          for (final span in history['spans'] as List? ?? const [])
            if (span is Map) Map<String, dynamic>.from(span),
      ];
    }
  }

  Future<void> _load({bool quiet = false}) async {
    if (_refreshing || _busy) return;
    _refreshing = true;
    final revision = _revision;
    final request = <String, dynamic>{
      if (_historyId != null) 'history': _historyId,
    };
    try {
      final response = await widget.manage('list', request);
      if (mounted && revision == _revision) {
        setState(() {
          _accept(response, request);
          _loading = false;
          if (!quiet) _error = null;
        });
      }
    } catch (error) {
      if (mounted && !quiet && revision == _revision) {
        setState(() {
          _loading = false;
          _error = _message(error);
        });
      }
    } finally {
      _refreshing = false;
    }
  }

  Future<void> _invite() async {
    if (_busy) return;
    final emails = _emails.text
        .split(RegExp(r'[,;\s]+'))
        .where((e) => e.isNotEmpty)
        .map((e) => e.toLowerCase())
        .toSet()
        .toList();
    final most = widget.tabMode ? maxTabInvites : 20;
    if (emails.isEmpty ||
        emails.length > most ||
        emails.any((e) => !RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$').hasMatch(e))) {
      setState(() {
        _error =
            'Enter up to $most valid email addresses, separated by commas.';
        _notice = null;
      });
      return;
    }
    setState(() {
      _revision++;
      _busy = true;
      _error = null;
      _notice = null;
    });
    try {
      final control = !widget.tabMode && _permission == 'write';
      final response = await widget.manage('invite', {
        'emails': emails,
        'days': _days,
        if (control) 'permission': 'write',
      });
      if (mounted) {
        final refused = [
          for (final r in response['refused'] as List? ?? const [])
            if (r is Map)
              '${plainSharedText('${r['email']}')}: ${sharedTabErrorText(SharedTabsFailure('${r['error']}', plainSharedText('${r['error']}')))}',
        ];
        final refusedEmails = [
          for (final r in response['refused'] as List? ?? const [])
            if (r is Map) '${r['email']}',
        ];
        setState(() {
          _accept(response);
          if (widget.tabMode) {
            // What was refused stays in the field to fix or try again.
            _emails.text = refusedEmails.join(', ');
          } else {
            _emails.clear();
          }
          if (widget.tabMode) {
            final sent = emails.length - refused.length;
            _error = refused.isEmpty ? null : refused.join('\n');
            _notice = sent <= 0
                ? null
                : sent == 1
                ? '1 person invited.'
                : '$sent people invited.';
            return;
          }
          // Counted from the answered rows: an owner daemon from before
          // Can control invites read whatever was asked.
          final controlling = emails
              .where(
                (email) => _shares.any(
                  (s) => s['email'] == email && s['permission'] == 'write',
                ),
              )
              .length;
          _notice =
              _answerNotice ??
              (controlling > 0
                  ? '${controlling == 1 ? '1 person' : '$controlling people'} can now control this harness.'
                  : '${emails.length == 1 ? '1 person now has' : '${emails.length} people now have'} view-only access.');
        });
      }
    } catch (error) {
      if (mounted) setState(() => _error = _message(error));
    } finally {
      if (mounted) {
        setState(() => _busy = false);
        if (_picking && _row == _ShareRow.people) _focusPane();
      }
    }
  }

  /// What an invitation's answer says first: a row that could not be shared,
  /// or one saved until the connection returns.
  String? get _answerNotice => _shares.any((s) => s['error'] != null)
      ? 'Some invitations could not be shared. Check the details below.'
      : _shares.any((s) => s['pending'] == true)
      ? 'Invitations saved. They will appear when the connection returns.'
      : null;

  /// A change to one invitation; every action answers with the whole list.
  /// [notice] reads the answer once it is taken in.
  Future<void> _change(
    String action,
    Map<String, dynamic> payload, [
    String? Function()? notice,
  ]) async {
    if (_busy) return;
    setState(() {
      _revision++;
      _busy = true;
      _error = null;
      _notice = null;
    });
    try {
      final response = await widget.manage(action, payload);
      if (mounted) {
        setState(() {
          _accept(response, payload);
          _notice = notice?.call();
        });
      }
    } catch (error) {
      if (mounted) setState(() => _error = _message(error));
    } finally {
      if (mounted) {
        setState(() => _busy = false);
        if (_picking && _row == _ShareRow.people) _focusPane();
      }
    }
  }

  Future<void> _remove(String id) => _change('remove', {
    'id': id,
  }, () => widget.tabMode ? 'Invitation revoked.' : 'Access removed.');

  /// Re-inviting one email with a permission switches it; with no days its
  /// expiry stays as it is.
  Future<void> _setPermission(String id, String permission) async {
    final share = _shares.where((share) => share['id'] == id).firstOrNull;
    // The list may have moved on while the menu was open.
    if (share == null || !_switchable(share) || share['email'] is! String) {
      return;
    }
    if (share['permission'] == permission) return;
    await _change('invite', {
      'emails': [share['email']],
      'permission': permission,
    }, () => _answerNotice ?? 'Access updated.');
  }

  Future<void> _toggleHistory(String id) async {
    if (_busy) return;
    if (_historyId == id) {
      setState(() {
        _historyId = null;
        _spans = const [];
      });
      return;
    }
    setState(() {
      _historyId = id;
      _spans = const [];
    });
    await _change('list', {'history': id});
  }

  Future<void> _permissionMenu(
    String id,
    int index, {
    bool byKey = false,
  }) async {
    final anchor =
        _choiceKeys[index]?.currentContext?.findRenderObject() as RenderBox?;
    final overlay =
        Overlay.of(context).context.findRenderObject() as RenderBox?;
    final share = _shares.where((share) => share['id'] == id).firstOrNull;
    if (anchor == null || overlay == null || share == null) return;
    final rect =
        anchor.localToGlobal(Offset.zero, ancestor: overlay) & anchor.size;
    final current = share['permission'] == 'write' ? 'write' : 'read';
    final choice = await showPaneMenu<String>(
      context: context,
      position: RelativeRect.fromRect(
        Rect.fromLTWH(rect.left, rect.bottom + 4, rect.width, 0),
        Offset.zero & overlay.size,
      ),
      focusFirst: byKey,
      minWidth: 200,
      onOpen: (_, close) => _menu = (id, close),
      onClose: () => _menu = null,
      children: (close) => [
        for (final (value, label) in const [
          ('read', 'Can view'),
          ('write', 'Can control'),
        ])
          paneMenuItem(
            onTap: () => close(value),
            child: PaneMenuRow(selected: value == current, title: label),
          ),
      ],
    );
    if (choice != null && mounted) await _setPermission(id, choice);
  }

  Future<void> _linkAction(String visibility, {bool copy = false}) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _revision++;
      _error = null;
      _notice = null;
    });
    try {
      if (!copy || _link == null || _link?['visibility'] == 'off') {
        _accept(await widget.manage('link', {'visibility': visibility}));
      }
      if (copy && _link?['pending'] != true && _link?['error'] == null) {
        final url = _link?['url'] as String?;
        if (url == null) throw StateError('Link unavailable');
        await Clipboard.setData(ClipboardData(text: url));
        _manualCopy = false;
        if (mounted) setState(() => _notice = 'Link copied.');
      } else if (mounted) {
        setState(
          () => _notice =
              _link?['error'] as String? ??
              (_link?['pending'] == true
                  ? 'Saved. Waiting for the connection before the link is ready.'
                  : visibility == 'off'
                  ? 'Sharing stopped.'
                  : 'Access updated.'),
        );
      }
    } catch (error) {
      _manualCopy = copy && _link?['url'] != null;
      if (mounted) {
        setState(
          () => _error = copy && _link?['url'] != null
              ? 'Could not copy. Select the link below and copy it.'
              : _message(error),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  bool get _disabled => _busy || _loading;
  bool get _isPublic => _link?['visibility'] == 'public';
  bool get _linkActive => _link != null && _link?['visibility'] != 'off';
  bool get _composing =>
      _emails.value.composing.isValid && !_emails.value.composing.isCollapsed;
  bool get _hasChoices =>
      _row == _ShareRow.access ||
      _row == _ShareRow.people ||
      _row == _ShareRow.expiry ||
      _row == _ShareRow.permission ||
      _row == _ShareRow.comments;
  List<_ShareRow> get _rows => [
    if (_collaboration) _ShareRow.access,
    if (!_isPublic) _ShareRow.people,
    _ShareRow.options,
    if (_options) ...[
      if (!_isPublic) _ShareRow.expiry,
      if (!_isPublic && !widget.tabMode) _ShareRow.permission,
      if (_collaboration) _ShareRow.comments,
      if (_linkActive) _ShareRow.stop,
    ],
    if (!widget.tabMode) _ShareRow.copy,
    if (_error != null) _ShareRow.retry,
  ];

  String _label(_ShareRow row) => switch (row) {
    _ShareRow.access => 'Access',
    _ShareRow.people => 'People',
    _ShareRow.options => 'Options',
    _ShareRow.expiry => 'Invite for',
    _ShareRow.permission => 'Permission',
    _ShareRow.comments => 'Comments',
    _ShareRow.stop => 'Stop sharing',
    _ShareRow.copy => _busy ? 'Saving…' : 'Copy link',
    _ShareRow.retry => 'Retry',
  };
  String? _value(_ShareRow row) => switch (row) {
    _ShareRow.access => _isPublic ? 'Public' : 'Private',
    _ShareRow.people => switch (_shares.where((s) => !_removed(s)).length) {
      0 => 'Only you',
      1 => '1 person',
      final count => '$count people',
    },
    _ShareRow.options => _options ? 'Hide' : 'Show',
    _ShareRow.expiry => '$_days days',
    _ShareRow.permission => _permissionLabel(_permission),
    _ShareRow.comments => 'Open discussion',
    _ => null,
  };
  bool _enabled(_ShareRow row) =>
      !_disabled && (row != _ShareRow.copy || _collaboration);

  void _select(_ShareRow row, {bool enter = false}) {
    if (!_enabled(row)) return;
    setState(() {
      _row = row;
      _picking = enter && _hasChoices;
      _hideChoices = false;
      _choice = switch (row) {
        _ShareRow.access => _isPublic ? 1 : 0,
        _ShareRow.expiry => const [7, 30, 90].indexOf(_days),
        _ShareRow.permission => _permission == 'write' ? 1 : 0,
        _ => 0,
      };
    });
    _focusPane();
  }

  void _focusPane() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      if (_picking && _row == _ShareRow.people && _choice == 0) {
        _emailFocus.requestFocus();
      } else if (_picking && _row == _ShareRow.comments) {
        _commentsFocus.requestFocus();
      } else {
        _focus.requestFocus();
      }
      final target =
          (_picking ? _choiceKeys[_choice] : _rowKeys[_row])?.currentContext;
      if (target != null) Scrollable.ensureVisible(target, alignment: .5);
    });
  }

  void _backToForm({bool selectCopy = false}) {
    setState(() {
      _picking = false;
      _hideChoices = true;
      if (selectCopy) {
        _row = widget.tabMode ? _ShareRow.options : _ShareRow.copy;
      }
    });
    _focusPane();
  }

  void _cancel() {
    if (_picking || (_hasChoices && !_hideChoices)) {
      _backToForm();
    } else {
      Navigator.of(context).pop();
    }
  }

  void _switchPane() {
    if (_disabled || !_hasChoices) return;
    if (_picking) {
      _backToForm();
    } else {
      setState(() {
        _picking = true;
        _hideChoices = false;
      });
      _focusPane();
    }
  }

  void _step(int delta) {
    if (_disabled) return;
    if (_picking) {
      final count = switch (_row) {
        _ShareRow.access => 2,
        _ShareRow.permission => 2,
        _ShareRow.expiry => 3,
        _ShareRow.people => _personChoices.length + 2,
        _ => 0,
      };
      if (count == 0) return;
      setState(() => _choice = (_choice + delta) % count);
      _focusPane();
    } else {
      final rows = _rows.where(_enabled).toList();
      if (rows.isNotEmpty) {
        _select(rows[(rows.indexOf(_row) + delta) % rows.length]);
      }
    }
  }

  Future<void> _chooseVisibility(int index) async {
    final visibility = index == 0 ? 'private' : 'public';
    if (_linkActive && _link?['visibility'] == visibility) {
      _backToForm(selectCopy: true);
      return;
    }
    await _linkAction(visibility);
    if (mounted && _error == null) _backToForm(selectCopy: true);
  }

  void _activate() {
    if (_disabled) return;
    if (!_picking) {
      if (!_enabled(_row)) return;
      switch (_row) {
        case _ShareRow.options:
          _toggleOptions();
        case _ShareRow.copy:
          unawaited(_linkAction('private', copy: true));
        case _ShareRow.stop:
          unawaited(_stopSharing());
        case _ShareRow.retry:
          unawaited(_load());
        default:
          _switchPane();
      }
    } else {
      switch (_row) {
        case _ShareRow.access:
          unawaited(_chooseVisibility(_choice));
        case _ShareRow.expiry:
          setState(() => _days = const [7, 30, 90][_choice]);
          _backToForm(selectCopy: true);
        case _ShareRow.permission:
          _choosePermission(_choice == 1 ? 'write' : 'read');
        case _ShareRow.people:
          final choices = _personChoices;
          if (_choice < 2) {
            if (_emails.text.trim().isNotEmpty) unawaited(_invite());
          } else if (_choice - 2 < choices.length) {
            _person(choices[_choice - 2], _choice, byKey: true);
          }
        default:
          break;
      }
    }
  }

  void _choosePermission(String permission) {
    setState(() => _permission = permission);
    _backToForm(selectCopy: true);
  }

  static String _permissionLabel(Object? permission) =>
      permission == 'write' ? 'Can control' : 'Can view';

  void _person((String, _Person) choice, int index, {bool byKey = false}) {
    final (id, action) = choice;
    unawaited(switch (action) {
      _Person.permission => _permissionMenu(id, index, byKey: byKey),
      _Person.history => _toggleHistory(id),
      _Person.remove => _remove(id),
    });
  }

  Future<void> _stopSharing() async {
    await _linkAction('off');
    if (mounted && _error == null) _backToForm(selectCopy: true);
  }

  void _toggleOptions() {
    if (_disabled) return;
    setState(() {
      _options = !_options;
      if (!_rows.contains(_row)) {
        _row = _ShareRow.options;
        _picking = false;
        _hideChoices = true;
      }
    });
    _focusPane();
  }

  KeyEventResult _key(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent && event is! KeyRepeatEvent) {
      return KeyEventResult.ignored;
    }
    if (_composing) return KeyEventResult.skipRemainingHandlers;
    if (_picking && _row == _ShareRow.comments) return KeyEventResult.ignored;
    final stroke = keyStrokeForEvent(event);
    final map =
        KeymapTheme.of(context, listen: false)?.current ?? harnessDefaultKeymap;
    final command = stroke == null
        ? null
        : map.match(KeymapContext.picker, [stroke]).command;
    final action = _keyActions[command];
    // Left/right retain caret behavior while an email address is being edited.
    if (_emailFocus.hasFocus &&
        (event.logicalKey == LogicalKeyboardKey.arrowLeft ||
            event.logicalKey == LogicalKeyboardKey.arrowRight)) {
      return KeyEventResult.ignored;
    }
    if (action != null) {
      if (event is! KeyRepeatEvent ||
          command == 'picker.next' ||
          command == 'picker.previous') {
        action();
      }
      return KeyEventResult.handled;
    }
    if (event.logicalKey == LogicalKeyboardKey.enter ||
        event.logicalKey == LogicalKeyboardKey.numpadEnter) {
      return KeyEventResult.handled;
    }
    if (_emailFocus.hasFocus) return KeyEventResult.ignored;
    if (event.logicalKey == LogicalKeyboardKey.space &&
        _row == _ShareRow.options) {
      if (event is KeyDownEvent) _activate();
      return KeyEventResult.handled;
    }
    // Like Cmd-N, typing on People enters its editor with that first character.
    final character = event.character;
    if (_row == _ShareRow.people &&
        !_disabled &&
        !HardwareKeyboard.instance.isMetaPressed &&
        !HardwareKeyboard.instance.isControlPressed &&
        character != null &&
        character.isNotEmpty &&
        character.codeUnitAt(0) >= 32) {
      _emails.text += character;
      _emails.selection = TextSelection.collapsed(offset: _emails.text.length);
      setState(() {
        _picking = true;
        _hideChoices = false;
        _choice = 0;
      });
      _focusPane();
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  Map<String, VoidCallback> get _keyActions => {
    'picker.accept': _activate,
    'picker.cancel': _cancel,
    'picker.next': () => _step(1),
    'picker.previous': () => _step(-1),
    'picker.complete': _switchPane,
    'picker.complete_back': _switchPane,
    'picker.control_next': () {
      if (!_picking) _switchPane();
    },
    'picker.control_previous': () {
      if (_picking) _backToForm();
    },
    'picker.more_options': _toggleOptions,
  };

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    return DesktopChrome(
      child: DefaultTextStyle(
        style: DesktopChrome.text(size: 13),
        child: KeymapRegion(
          contextKind: KeymapContext.picker,
          composing: () => _composing,
          actions: _keyActions,
          child: Focus(
            focusNode: _focus,
            autofocus: true,
            onKeyEvent: _key,
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: LayoutBuilder(
                builder: (context, constraints) {
                  final formWidth = math.min(480.0, constraints.maxWidth);
                  final left = (constraints.maxWidth - formWidth) / 2;
                  final available =
                      constraints.maxWidth - left - formWidth - 16;
                  final beside = available >= 280;
                  final showChoices = _hasChoices && !_hideChoices;
                  final replaceForm = _picking && !beside;
                  // Opening a chooser leaves the form in place. Narrow windows
                  // show that same chooser in the form's frame instead.
                  return Stack(
                    children: [
                      Align(
                        alignment: Alignment.center,
                        child: SizedBox(
                          width: formWidth,
                          child: DesktopDialogSurface(
                            key: const ValueKey('share-form-surface'),
                            child: replaceForm
                                ? _sidePane(narrow: true)
                                : _formPane(),
                          ),
                        ),
                      ),
                      if (showChoices && beside)
                        Positioned(
                          left: left + formWidth + 16,
                          top: 0,
                          bottom: 0,
                          width: math.min(360.0, available),
                          child: Align(
                            alignment: Alignment.centerLeft,
                            child: DesktopDialogSurface(
                              key: const ValueKey('share-choices-surface'),
                              child: _sidePane(),
                            ),
                          ),
                        ),
                    ],
                  );
                },
              ),
            ),
          ),
        ),
      ),
    );
  }

  List<String> get _messages => [
    if (_loading) 'Loading sharing…',
    if (!widget.tabMode && !_loading && !_collaboration && _error == null)
      'Update Harness on this machine to share browser links and comments.',
    ?_error,
    ?_notice,
    if (_link?['error'] != null && _link?['error'] != _error)
      '${_link!['error']}',
    if (_manualCopy && _link?['url'] is String) _link!['url'] as String,
  ];

  /// These controls use the form's existing row/choice keyboard selection.
  /// Excluding their own focus keeps Tab switching panes and preserves the
  /// email editor's IME ownership; pointer and accessibility activation remain.
  Widget _plainRow({
    required String label,
    String? value,
    required bool selected,
    required bool enabled,
    required VoidCallback onTap,
    bool primary = false,
    bool destructive = false,
    bool? checked,
    IconData? icon,
    IconData? disclosure,
    Key? key,
    Key? rowKey,
  }) {
    final foreground = !enabled
        ? DesktopChrome.muted
        : primary
        ? Theme.of(context).colorScheme.onPrimary
        : destructive
        ? Theme.of(context).colorScheme.error
        : DesktopChrome.foreground;
    final content = Row(
      children: [
        if (checked != null || icon != null) ...[
          SizedBox(
            width: 18,
            child: checked == false
                ? null
                : Icon(checked == true ? AppIcons.check : icon, size: 18),
          ),
          const SizedBox(width: DesktopChrome.controlGap),
        ],
        Expanded(
          child: Text(label, style: DesktopChrome.control(color: foreground)),
        ),
        if (value != null) ...[
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              value,
              textAlign: TextAlign.end,
              style: DesktopChrome.control(color: DesktopChrome.muted),
            ),
          ),
        ],
        if (disclosure != null) ...[
          const SizedBox(width: DesktopChrome.controlGap),
          Icon(disclosure, size: 18, color: DesktopChrome.muted),
        ],
      ],
    );
    final style = ButtonStyle(
      minimumSize: const WidgetStatePropertyAll(Size(0, 36)),
      padding: const WidgetStatePropertyAll(
        EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      ),
      shape: WidgetStatePropertyAll(
        RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(DesktopChrome.controlRadius),
        ),
      ),
      foregroundColor: WidgetStatePropertyAll(foreground),
      side: WidgetStateProperty.resolveWith(
        (states) => BorderSide(
          color: selected && enabled
              ? primary
                    ? Colors.white.withValues(alpha: .85)
                    : DesktopChrome.focusRing
              : DesktopChrome.rim,
          width: selected && enabled ? 2 : 1,
        ),
      ),
      backgroundColor: primary
          ? null
          : WidgetStateProperty.resolveWith((states) {
              if (selected && enabled) return DesktopChrome.selection;
              if (enabled && states.contains(WidgetState.hovered)) {
                return grid.AppGlass.rowHoverFill;
              }
              return DesktopChrome.field;
            }),
    );
    return Semantics(
      key: key,
      label: value == null ? label : '$label, $value',
      button: true,
      selected: selected,
      checked: checked,
      enabled: enabled,
      onTap: enabled ? onTap : null,
      excludeSemantics: true,
      child: KeyedSubtree(
        key: rowKey,
        child: ExcludeFocus(
          child: primary
              ? FilledButton(
                  onPressed: enabled ? onTap : null,
                  style: style,
                  child: content,
                )
              : TextButton(
                  onPressed: enabled ? onTap : null,
                  style: style,
                  child: content,
                ),
        ),
      ),
    );
  }

  Widget _formRow(_ShareRow row) => _plainRow(
    key: ValueKey('share-field-${row.name}'),
    rowKey: _rowKeys[row],
    label: _label(row),
    value: _value(row),
    selected: _row == row && !_picking,
    enabled: _enabled(row),
    primary: row == _ShareRow.copy,
    destructive: row == _ShareRow.stop,
    icon: row == _ShareRow.copy ? AppIcons.link2 : null,
    disclosure: switch (row) {
      _ShareRow.options => _options ? AppIcons.chevronUp : AppIcons.chevronDown,
      _ShareRow.access ||
      _ShareRow.people ||
      _ShareRow.expiry ||
      _ShareRow.permission ||
      _ShareRow.comments => AppIcons.chevronRight,
      _ => null,
    },
    onTap: () {
      _select(row);
      _activate();
    },
  );

  Widget _formPane() => Padding(
    padding: const EdgeInsets.all(DesktopChrome.panelPadding),
    child: Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Flexible(
          child: Scrollbar(
            controller: _formScroll,
            thumbVisibility: true,
            child: SingleChildScrollView(
              controller: _formScroll,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    widget.tabMode ? 'Invite people' : 'Share harness',
                    style: DesktopChrome.heading(),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    widget.tabMode ? plainSharedText(widget.name) : widget.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: DesktopChrome.text(size: 14, medium: true),
                  ),
                  const SizedBox(height: DesktopChrome.groupGap),
                  for (final row in _rows)
                    if (row != _ShareRow.copy && row != _ShareRow.retry) ...[
                      if (row == _ShareRow.options) const SizedBox(height: 8),
                      _formRow(row),
                      const SizedBox(height: DesktopChrome.controlGap),
                      if (row == _ShareRow.permission &&
                          _permission == 'write') ...[
                        SharePermissionNotice(engine: widget.engine),
                        const SizedBox(height: DesktopChrome.controlGap),
                      ],
                    ],
                  if (!_picking) ..._messageWidgets(),
                ],
              ),
            ),
          ),
        ),
        if (!widget.tabMode) ...[
          const SizedBox(height: DesktopChrome.groupGap),
          _formRow(_ShareRow.copy),
        ],
        if (widget.publish != null) ...[
          const SizedBox(height: DesktopChrome.controlGap),
          TextButton(
            onPressed: _busy
                ? null
                : () async {
                    setState(() {
                      _busy = true;
                      _error = null;
                    });
                    try {
                      final next = await widget.publish!();
                      if (mounted) setState(() => _notice = next);
                    } catch (error) {
                      if (mounted) {
                        setState(
                          () => _error = error is FormatException
                              ? error.message
                              : 'Could not prepare this harness. Open harness.autonomous.ai/hub/publish to choose its files.',
                        );
                      }
                    } finally {
                      if (mounted) setState(() => _busy = false);
                    }
                  },
            child: const Text('Publish to Hub'),
          ),
        ],
        if (_rows.contains(_ShareRow.retry)) ...[
          const SizedBox(height: DesktopChrome.controlGap),
          _formRow(_ShareRow.retry),
        ],
        const SizedBox(height: DesktopChrome.groupGap),
        Row(
          children: [
            Expanded(
              child: Text(
                widget.tabMode
                    ? 'People you invite see a notice in Harness.'
                    : 'Keep your machine online.',
                style: DesktopChrome.metadata(),
              ),
            ),
            const SizedBox(width: 8),
            ExcludeFocus(
              child: TextButton(
                onPressed: () => Navigator.of(context).pop(),
                child: const Text('Close'),
              ),
            ),
          ],
        ),
      ],
    ),
  );

  List<Widget> _messageWidgets() => [
    for (final message in _messages) ...[
      const SizedBox(height: 12),
      Semantics(
        liveRegion: true,
        child: _manualCopy && message == _link?['url']
            ? SelectableText(message, style: grid.AppType.monoMeta())
            : Text(
                message,
                style: DesktopChrome.text(
                  size: 13,
                  color: message == _error || message == _link?['error']
                      ? Theme.of(context).colorScheme.error
                      : _link?['pending'] == true
                      ? grid.AppPalette.warn
                      : DesktopChrome.muted,
                ),
              ),
      ),
    ],
  ];

  Widget _sidePane({bool narrow = false}) {
    final people = _personChoices;
    Widget choice(
      String label,
      int index,
      VoidCallback activate, {
      bool enabled = true,
      String? value,
      bool primary = false,
      bool destructive = false,
      bool? checked,
      IconData? disclosure,
    }) => _plainRow(
      key: ValueKey('share-choice-$index'),
      rowKey: _choiceKeys.putIfAbsent(index, GlobalKey.new),
      label: label,
      value: value,
      selected: _picking && _choice == index,
      enabled: enabled && !_disabled,
      primary: primary,
      destructive: destructive,
      checked: checked,
      disclosure: disclosure,
      onTap: () {
        setState(() {
          _picking = true;
          _choice = index;
        });
        activate();
      },
    );
    Widget personChoice(Map<String, dynamic> share, String id, _Person action) {
      final index = people.indexOf((id, action)) + 2;
      void activate() => _person((id, action), index);
      return switch (action) {
        _Person.permission => choice(
          'Permission',
          index,
          activate,
          value: _permissionLabel(share['permission']),
          disclosure: AppIcons.chevronDown,
        ),
        _Person.history => choice(
          'History',
          index,
          activate,
          disclosure: _historyId == id
              ? AppIcons.chevronUp
              : AppIcons.chevronDown,
        ),
        _Person.remove => choice(
          '${widget.tabMode ? 'Revoke' : 'Remove'} ${plainSharedText('${share['email']}')}',
          index,
          activate,
          destructive: true,
        ),
      };
    }

    Widget note(String text, {Color? color}) => Text(
      text,
      style: DesktopChrome.text(size: 13, color: color ?? DesktopChrome.muted),
    );
    final title = switch (_row) {
      _ShareRow.access => 'Link access',
      _ShareRow.people => 'People',
      _ShareRow.expiry => 'Invitation expiry',
      _ShareRow.permission => 'Permission',
      _ShareRow.comments => 'Comments',
      _ => 'Sharing options',
    };
    final backControl = TextButton.icon(
      key: narrow ? const ValueKey('share-back') : null,
      onPressed: _backToForm,
      icon: const Icon(AppIcons.arrowLeft, size: 16),
      label: const Text('Back'),
    );
    final back = _row == _ShareRow.comments && _picking
        ? backControl
        : ExcludeFocus(child: backControl);
    if (_row == _ShareRow.comments && _picking) {
      return TerminalPromptKeys(
        focusNode: _commentsFocus,
        cancel: _backToForm,
        child: SizedBox(
          height: 560,
          child: HarnessComments(
            key: _commentsKey,
            manage: widget.manage,
            headerAction: back,
            padding: const EdgeInsets.all(DesktopChrome.panelPadding),
          ),
        ),
      );
    }
    final fieldBorder = OutlineInputBorder(
      borderRadius: BorderRadius.circular(DesktopChrome.controlRadius),
      borderSide: BorderSide(color: DesktopChrome.rim),
    );
    return Padding(
      padding: const EdgeInsets.all(DesktopChrome.panelPadding),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(child: Text(title, style: DesktopChrome.heading())),
              back,
            ],
          ),
          const SizedBox(height: DesktopChrome.groupGap),
          Flexible(
            child: Scrollbar(
              controller: _sideScroll,
              thumbVisibility: true,
              child: SingleChildScrollView(
                controller: _sideScroll,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    if (_row == _ShareRow.access) ...[
                      choice(
                        'Private',
                        0,
                        () => unawaited(_chooseVisibility(0)),
                        checked: !_isPublic,
                      ),
                      const SizedBox(height: 8),
                      note('Only invited emails can view and comment.'),
                      const SizedBox(height: DesktopChrome.groupGap),
                      choice(
                        'Public',
                        1,
                        () => unawaited(_chooseVisibility(1)),
                        checked: _isPublic,
                      ),
                      const SizedBox(height: 8),
                      note(
                        'Anyone with the link can view. Sign in to comment.',
                      ),
                      const SizedBox(height: DesktopChrome.groupGap),
                      note('Viewers cannot control your agent.'),
                    ],
                    if (_row == _ShareRow.expiry) ...[
                      for (var i = 0; i < 3; i++) ...[
                        choice('${const [7, 30, 90][i]} days', i, () {
                          setState(() => _days = const [7, 30, 90][i]);
                          _backToForm(selectCopy: true);
                        }, checked: _days == const [7, 30, 90][i]),
                        const SizedBox(height: DesktopChrome.controlGap),
                      ],
                      const SizedBox(height: 8),
                      note(
                        'Applies to new invitations. Your link stays active until you stop sharing.',
                      ),
                    ],
                    if (_row == _ShareRow.permission) ...[
                      for (final (i, value) in const [
                        (0, 'read'),
                        (1, 'write'),
                      ]) ...[
                        choice(
                          _permissionLabel(value),
                          i,
                          () => _choosePermission(value),
                          checked: _permission == value,
                        ),
                        const SizedBox(height: DesktopChrome.controlGap),
                      ],
                      if (_permission == 'write') ...[
                        const SizedBox(height: 8),
                        SharePermissionNotice(engine: widget.engine),
                      ],
                    ],
                    if (_row == _ShareRow.people) ...[
                      Text(
                        'Email addresses',
                        style: DesktopChrome.control(medium: true),
                      ),
                      const SizedBox(height: DesktopChrome.controlGap),
                      TextField(
                        key: _choiceKeys.putIfAbsent(0, GlobalKey.new),
                        controller: _emails,
                        focusNode: _emailFocus,
                        enabled: !_disabled,
                        keyboardType: TextInputType.emailAddress,
                        style: DesktopChrome.text(size: 13),
                        cursorColor: DesktopChrome.accent,
                        decoration: InputDecoration(
                          hintText: 'Add emails',
                          hintStyle: DesktopChrome.text(
                            size: 13,
                            color: DesktopChrome.hint,
                          ),
                          isDense: true,
                          filled: true,
                          fillColor: DesktopChrome.field,
                          border: fieldBorder,
                          enabledBorder: fieldBorder,
                          focusedBorder: fieldBorder.copyWith(
                            borderSide: BorderSide(
                              color: DesktopChrome.focusRing,
                              width: 2,
                            ),
                          ),
                          contentPadding: const EdgeInsets.symmetric(
                            horizontal: 12,
                            vertical: 10,
                          ),
                        ),
                        onTap: () => setState(() {
                          _picking = true;
                          _choice = 0;
                        }),
                        onChanged: (_) => setState(() {}),
                        onSubmitted: (_) {
                          if (!_composing && !_disabled) unawaited(_invite());
                        },
                      ),
                      const SizedBox(height: DesktopChrome.controlGap),
                      choice(
                        'Add people',
                        1,
                        () => unawaited(_invite()),
                        enabled: _emails.text.trim().isNotEmpty,
                        primary: true,
                      ),
                      const SizedBox(height: 8),
                      note(
                        widget.tabMode
                            ? 'Invited for $_days days.'
                            : 'Invited for $_days days. Copy and send them the link.',
                      ),
                      if (!widget.tabMode && _permission == 'write') ...[
                        const SizedBox(height: 8),
                        SharePermissionNotice(engine: widget.engine),
                      ],
                      const SizedBox(height: DesktopChrome.groupGap),
                      if (_shares.isEmpty) note('No invited people yet.'),
                      for (final share in _shares) ...[
                        Text(
                          plainSharedText('${share['email']}'),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: DesktopChrome.text(size: 13, medium: true),
                        ),
                        const SizedBox(height: 4),
                        note(
                          _recipientStatus(share),
                          // A removed row is kept past its expiry for its
                          // history, and says only Removed.
                          color: _removed(share)
                              ? DesktopChrome.muted
                              : share['error'] != null
                              ? Theme.of(context).colorScheme.error
                              : share['pending'] == true ||
                                    share['expired'] == true
                              ? grid.AppPalette.warn
                              : DesktopChrome.muted,
                        ),
                        const SizedBox(height: 8),
                        for (final action in _Person.values)
                          if (share['id'] case final String id
                              when people.contains((id, action))) ...[
                            personChoice(share, id, action),
                            const SizedBox(height: DesktopChrome.controlGap),
                            if (action == _Person.history &&
                                _historyId == id &&
                                _spans.isNotEmpty) ...[
                              ShareControlHistoryList(
                                spans: _spans,
                                now: clock.now(),
                              ),
                              const SizedBox(height: DesktopChrome.controlGap),
                            ],
                          ],
                        const SizedBox(height: 8),
                      ],
                      if (!widget.tabMode && !_shares.any(_controls))
                        note(
                          'Viewers can comment; they cannot control your agent.',
                        ),
                    ],
                    if (_row == _ShareRow.comments)
                      note('Open Comments to join the discussion.'),
                    if (_picking) ..._messageWidgets(),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  String _recipientStatus(Map<String, dynamic> share) {
    final expires = DateTime.tryParse(share['expiresAt'] as String? ?? '')
        ?.toLocal();
    if (_removed(share)) return 'Removed';
    final permission = _permissionLabel(share['permission']);
    return share['error'] as String? ??
        (share['pending'] == true
            ? 'Waiting for connection'
            : share['expired'] == true
            ? 'Expired · add again to renew'
            : (share['watching'] as num? ?? 0) > 0
            ? 'Watching now · $permission'
            : '${widget.tabMode ? 'Invited' : permission}${expires == null ? '' : ' · Until ${expires.month}/${expires.day}/${expires.year}'}');
  }
}
