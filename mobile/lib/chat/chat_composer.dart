import 'dart:async';
import 'dart:math' show max;

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import 'package:harness_mobile/chat/chat_attached.dart';
import 'package:harness_mobile/chat/command_list.dart';
import 'package:harness_mobile/core/agent_command.dart';
import 'package:harness_mobile/phone/agent_model_rows.dart' show ModelLabelText;
import 'package:harness_mobile/shared/theme/app_space.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/app_type.dart';
import 'package:harness_mobile/state/box_attachments.dart';
import 'package:harness_mobile/state/sent_message_words.dart';
import 'package:harness_mobile/state/sent_messages.dart';

/// Whose message box a composer is, among the [sent] messages.
typedef ComposerAgent = ({SentMessages sent, String machineId, String agentId});

/// Chat UI's input: one rounded card with the message on top and a row of controls under it —
/// attach, the agent's model, the turn's spinner, the mic, and Send (Stop while the turn is open and
/// nothing is typed).
///
/// A message goes as the daemon's `message` (`TerminalSession.sendComposerText`), which types it into
/// the agent's prompt and submits it the way that agent needs — the same road the mic's words take.
class ChatComposer extends StatefulWidget {
  const ChatComposer({
    super.key,
    required this.onSend,
    this.onStop,
    required this.working,
    this.enabled = true,
    this.maxLines = 6,
    this.onAttach,
    this.onAttached,
    this.onRemoveAttached,
    this.clearAbove = 0,
    this.model,
    this.modelShort,
    this.onModel,
    this.mic,
    this.commands,
    this.sheetCommands = const {},
    required this.agent,
    this.focusNode,
    this.onTyped,
  });

  /// Sends the text, and takes it out of [agent]'s box as it goes; false when it did not go, and the text is kept.
  final Future<bool> Function(String text) onSend;

  /// Esc to the agent: what stops a turn in every agent's own terminal. Null leaves Stop out, and Send stays in
  /// its place: no turn is open, or a shared agent's guest, who cannot key Esc into it.
  final VoidCallback? onStop;

  /// Turns the spinner. Not Stop, which a turn held open for its commands alone still has.
  final bool working;
  final bool enabled;

  /// How many lines of the text show, where there is the room for them; the rest scrolls.
  final int maxLines;

  /// A picture or a file for the agent; null leaves the `+` out.
  final VoidCallback? onAttach;

  /// A tap on one of the pictures and files in [agent]'s box, and on its cross.
  final ValueChanged<BoxAttachment>? onAttached, onRemoveAttached;

  /// The height that they, all lines of the text but one, and the list of [commands] leave free over the box, of the
  /// height it is given ([ChatAttached.clearAbove]).
  final double clearAbove;

  /// The model the agent is running, as the chip says it (`Opus 5.6 · High`), else its engine (`Claude`);
  /// null leaves the chip out.
  final String? model;

  /// What the chip says where [model] has no room: the model without its effort (`Opus 5.6`).
  final String? modelShort;

  /// Opens the agent's Model sheet (`chat/agent_settings_sheet.dart`); null leaves the chip a label.
  final VoidCallback? onModel;

  /// The mic, built by the page that owns the voice input.
  final Widget? mic;

  /// The agent's `/` commands, asked the first time `/` is typed; null shows no list.
  final Future<List<AgentCommand>> Function()? commands;

  /// The commands that open the agent's own picker (`/model`), sent bare: Send opens the Model sheet ([onModel])
  /// instead. The agent's picker would open in the terminal Chat UI hides, and wait there for a key nobody sees.
  final Set<String> sheetCommands;

  /// The agent whose text this is: it is kept while no composer shows it, and what did not go comes back into it.
  final ComposerAgent agent;

  /// The text field's, for the page that puts the keyboard away.
  final FocusNode? focusNode;

  /// The person changed the text: not a send that took it, nor words that came back.
  final VoidCallback? onTyped;

  @override
  State<ChatComposer> createState() => _ChatComposerState();
}

/// A command still being typed: `/` and its name, nothing after it.
final _typingCommand = RegExp(r'^/(\S*)$');

/// The height of a line of the words, by their size, and the room over and under them.
const _lineHeight = 1.34;
const _wordsPadding = EdgeInsets.symmetric(vertical: AppSpace.s + 2);

/// Where one line of them shows, it has 3 points of the room under it: in a view no higher than the cursor, which is 2
/// points over a line on iOS, [EditableText] scrolls to the first line whatever line is typed on.
final _oneLinePadding = _wordsPadding - const EdgeInsets.only(bottom: 3);

class _ChatComposerState extends State<ChatComposer> {
  final _text = TextEditingController();
  late final _box = SentBox(widget.agent.sent, _text);
  bool _sending = false;
  List<AgentCommand> _commands = const [];
  bool _askedCommands = false;

  @override
  void initState() {
    super.initState();
    _text.addListener(() {
      if (_typingCommand.hasMatch(_text.text)) _askCommands();
      setState(() {});
    });
    _follow();
  }

  @override
  void didUpdateWidget(ChatComposer old) {
    super.didUpdateWidget(old);
    _follow();
  }

  void _follow() => _box.follow(widget.agent.machineId, widget.agent.agentId);

  BoxAttachments get _attached => widget.agent.sent.attachments(
    widget.agent.machineId,
    widget.agent.agentId,
  );

  /// Send was pressed, and waits for a picture or a file on its way.
  bool get _waits => _sending && _attached.busy;

  void _askCommands() {
    final ask = widget.commands;
    if (ask == null || _askedCommands) return;
    _askedCommands = true;
    unawaited(
      ask().then((commands) {
        if (!mounted) return;
        // None came: asked again at the next `/`, once the machine may answer.
        if (commands.isEmpty) _askedCommands = false;
        setState(() => _commands = commands);
      }),
    );
  }

  /// The commands the list shows for what is typed; empty hides it.
  List<AgentCommand> get _shown {
    final typing = _typingCommand.firstMatch(_text.text);
    return typing == null
        ? const []
        : AgentCommand.matching(_commands, typing.group(1)!);
  }

  double get _line =>
      MediaQuery.textScalerOf(context)
          .scale(AppType.bodySize * _lineHeight)
          .ceilToDouble();

  /// The height of so many [lines] of the words, with the room over and under them.
  double _wordsHeight(int lines) => lines * _line + _wordsPadding.vertical;

  /// How many lines of the words show in [height]: to the nearest, as a few points of the box under the title's shade are
  /// no reason for one less.
  int _linesIn(double height) =>
      ((height - widget.clearAbove - _wordsPadding.vertical) / _line)
          .clamp(1, widget.maxLines)
          .round();

  /// How high what shows of the words was last.
  double? _inSight;

  /// Keeps the cursor's line in sight as the box gets lower or higher, as when a picture fails: the field itself scrolls
  /// to it only at a key and as the keyboard comes. Only while it has the keyboard, for a scroll to a cursor on a page
  /// beside this one would turn to that page.
  bool _onWordsMeasured(ScrollMetricsNotification words) {
    final height = words.metrics.viewportDimension;
    final field = words.context.findAncestorStateOfType<EditableTextState>();
    if (height != _inSight && (field?.widget.focusNode.hasFocus ?? false)) {
      final cursor = field!.textEditingValue.selection;
      if (cursor.isValid) field.bringIntoView(cursor.extent);
    }
    _inSight = height;
    return false;
  }

  void _pick(AgentCommand command) {
    final text = '/${command.name} ';
    _text.value = TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: text.length),
    );
    widget.onTyped?.call();
  }

  @override
  void dispose() {
    _box.dispose();
    _text.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final text = _text.text;
    if (text.trim().isEmpty || _sending) return;
    final sheet = widget.onModel;
    if (sheet != null && widget.sheetCommands.contains(text.trim())) {
      _text.clear();
      sheet();
      return;
    }
    setState(() => _sending = true);
    try {
      await _box.send(widget.onSend);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final typed = _text.text.trim().isNotEmpty;
    final canSend = widget.enabled && !_sending && typed;
    final stops = widget.onStop != null && !typed;
    final shown = _shown;
    return ColoredBox(
      color: AppPalette.windowBg,
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(
            AppSpace.m,
            AppSpace.s,
            AppSpace.m,
            AppSpace.m,
          ),
          child: LayoutBuilder(
            builder: (context, room) => Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                // The box is laid out first, with all the room there is: the list has what it leaves.
                if (shown.isNotEmpty) Flexible(child: _list(shown)),
                ConstrainedBox(
                  constraints: BoxConstraints(maxHeight: room.maxHeight),
                  child: _card(canSend: canSend, stops: stops),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  /// The commands over the box, up to [ChatComposer.clearAbove]; none where that is no room for one.
  Widget _list(List<AgentCommand> shown) => LayoutBuilder(
    builder: (context, left) {
      final height = left.maxHeight - widget.clearAbove - AppSpace.s;
      if (height < CommandList.minHeight) return const SizedBox.shrink();
      return Padding(
        padding: const EdgeInsets.only(bottom: AppSpace.s),
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: height),
          child: CommandList(commands: shown, onPick: _pick),
        ),
      );
    },
  );

  Widget _card({required bool canSend, required bool stops}) => DecoratedBox(
    decoration: BoxDecoration(
      color: AppPalette.cardBg,
      borderRadius: BorderRadius.circular(24),
      border: Border.all(color: AppPalette.divider),
    ),
    child: Padding(
      padding: EdgeInsets.fromLTRB(
        AppSpace.l,
        // The row of pictures has the room for its crosses at its top.
        _attached.items.isEmpty ? AppSpace.s : 0,
        AppSpace.s,
        AppSpace.s,
      ),
      child: LayoutBuilder(
        builder: (context, room) => Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // They leave room for one line of the words, which have what they don't take.
            if (_attached.items.isNotEmpty)
              ConstrainedBox(
                constraints: BoxConstraints(
                  maxHeight: max(
                    0,
                    room.maxHeight -
                        _wordsHeight(1) -
                        AppSpace.xs -
                        _controlSize,
                  ),
                ),
                child: Padding(
                  padding: const EdgeInsets.only(bottom: AppSpace.xs),
                  child: ChatAttached(
                    items: _attached.items,
                    onTap: widget.onAttached,
                    onRemove: widget.onRemoveAttached,
                    clearAbove: widget.clearAbove,
                  ),
                ),
              ),
            Flexible(
              child: LayoutBuilder(
                builder: (context, left) => _words(_linesIn(left.maxHeight)),
              ),
            ),
            const SizedBox(height: AppSpace.xs),
            _controls(canSend: canSend, stops: stops),
          ],
        ),
      ),
    ),
  );

  Widget _words(int lines) => ConstrainedBox(
    // Not by the field's own limit: one of one line takes no line break, and runs on sideways.
    constraints: BoxConstraints(
      minHeight: lines == 1 ? _wordsHeight(1) : 0,
      maxHeight: _wordsHeight(lines),
    ),
    child: NotificationListener<ScrollMetricsNotification>(
      onNotification: _onWordsMeasured,
      child: TextField(
        controller: _text,
        focusNode: widget.focusNode,
        enabled: widget.enabled,
        minLines: 1,
        maxLines: null,
        onChanged: (_) => widget.onTyped?.call(),
        textCapitalization: TextCapitalization.sentences,
        style: AppType.body(color: AppPalette.textPrimary, height: _lineHeight),
        decoration: InputDecoration(
          // `/` lists commands only where there are any to list.
          hintText: widget.commands == null
              ? 'Ask anything'
              : 'Ask anything, / for commands',
          hintStyle: AppType.body(color: AppPalette.textFaint),
          hintMaxLines: lines,
          // Of two lines at the largest text: the list of commands has that room.
          maintainHintSize: _shown.isEmpty,
          // The card is the box. Every state's border and the fill are named, or the app's theme draws its own inside
          // the card, and sets the words in from where the pictures begin.
          border: InputBorder.none,
          enabledBorder: InputBorder.none,
          focusedBorder: InputBorder.none,
          errorBorder: InputBorder.none,
          focusedErrorBorder: InputBorder.none,
          disabledBorder: InputBorder.none,
          filled: false,
          isDense: true,
          contentPadding: lines == 1 ? _oneLinePadding : _wordsPadding,
        ),
      ),
    ),
  );

  Widget _controls({required bool canSend, required bool stops}) => Row(
    children: [
      if (widget.onAttach != null)
        _RoundButton(
          tooltip: 'Attach',
          icon: LucideIcons.plus,
          outlined: true,
          onPressed: widget.enabled ? widget.onAttach : null,
        ),
      // The chip takes every point the controls at the end leave it, so the
      // model's whole name shows: only a name longer than that is cut.
      Expanded(
        child: Align(
          alignment: Alignment.centerLeft,
          child: widget.model == null
              ? const SizedBox.shrink()
              : Padding(
                  padding: const EdgeInsets.only(
                    left: AppSpace.s,
                    right: AppSpace.xs,
                  ),
                  child: _ModelChip(
                    label: widget.model!,
                    short: widget.modelShort,
                    onTap: widget.onModel,
                  ),
                ),
        ),
      ),
      if (widget.working)
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: AppSpace.s),
          child: SizedBox.square(
            dimension: 18,
            child: CircularProgressIndicator(
              strokeWidth: 2,
              color: AppPalette.textSecondary,
            ),
          ),
        ),
      ?widget.mic,
      const SizedBox(width: AppSpace.xs),
      if (stops)
        _RoundButton(
          tooltip: 'Stop',
          icon: LucideIcons.square,
          filled: AppPalette.textPrimary,
          foreground: AppPalette.windowBg,
          onPressed: widget.enabled ? widget.onStop : null,
        )
      else
        _RoundButton(
          tooltip: _waits ? kWaitingToSend : 'Send',
          icon: LucideIcons.arrowUp,
          filled: canSend ? AppPalette.accent : null,
          foreground: canSend ? Colors.white : AppPalette.textFaint,
          turns: _waits,
          onPressed: canSend ? () => unawaited(_send()) : null,
        ),
    ],
  );
}

/// The height of the row under the words, and of each control in it.
const _controlSize = 36.0;

/// A 36pt round control: outlined (`+`), filled (Send, Stop) or on the card's own ground.
class _RoundButton extends StatelessWidget {
  const _RoundButton({
    required this.tooltip,
    required this.icon,
    required this.onPressed,
    this.filled,
    this.foreground,
    this.outlined = false,
    this.turns = false,
  });

  final String tooltip;
  final IconData icon;
  final VoidCallback? onPressed;
  final Color? filled;
  final Color? foreground;
  final bool outlined;

  /// A spinner in the place of [icon].
  final bool turns;

  @override
  Widget build(BuildContext context) => Tooltip(
    message: tooltip,
    child: Semantics(
      button: true,
      label: tooltip,
      enabled: onPressed != null,
      child: InkResponse(
        onTap: onPressed,
        radius: 22,
        child: Container(
          width: _controlSize,
          height: _controlSize,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            color: filled ?? AppSurface.recess,
            border: outlined ? Border.all(color: AppPalette.divider) : null,
          ),
          child: turns
              ? Center(child: SmallSpinner(color: AppPalette.textPrimary))
              : Icon(
                  icon,
                  size: 18,
                  color: foreground ?? AppPalette.textPrimary,
                ),
        ),
      ),
    ),
  );
}

/// The model the agent runs, else its engine, as a pill; a tap opens the agent's Model sheet.
class _ModelChip extends StatelessWidget {
  const _ModelChip({required this.label, this.short, this.onTap});

  final String label;
  final String? short;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) => Semantics(
    button: onTap != null,
    label: 'Model, $label',
    excludeSemantics: true,
    child: Material(
      color: AppSurface.recess,
      borderRadius: BorderRadius.circular(18),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(18),
        child: Container(
          height: _controlSize,
          padding: const EdgeInsets.symmetric(horizontal: AppSpace.m),
          // As wide as its words, from the left: a Container told an alignment fills the row, and centred them.
          child: Align(
            alignment: Alignment.centerLeft,
            widthFactor: 1,
            child: ModelLabelText(
              label,
              short: short,
              style: AppType.label(color: AppPalette.textPrimary),
            ),
          ),
        ),
      ),
    ),
  );
}
