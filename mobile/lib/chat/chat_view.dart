import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart' show kLongPressTimeout, kTouchSlop;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:markdown/markdown.dart' as md;
import 'package:url_launcher/url_launcher.dart';

import 'package:harness_mobile/shared/theme/app_icon_size.dart';
import 'package:harness_mobile/shared/theme/app_space.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/app_type.dart';
import 'package:harness_mobile/shared/widgets/touch_target.dart';
import 'package:harness_mobile/state/pending_question.dart';
import 'package:harness_mobile/terminal/question_pane.dart';

import 'chat_code.dart';
import 'chat_guard.dart';
import 'chat_place.dart';
import 'chat_run.dart';
import 'chat_transcript.dart';
import 'whose_menu.dart';

/// An agent's conversation as chat: what was asked on the right, the agent's answers in Markdown,
/// one line for the tools it ran between them, and the dialog it is waiting on as buttons.
///
/// It covers the terminal rather than replacing it (`phone/terminal_page.dart`): the pane stays
/// attached underneath, because an open question is read off its screen and an answer is keyed
/// into it.
class ChatTranscriptView extends StatefulWidget {
  const ChatTranscriptView({
    super.key,
    required this.conversation,
    this.waiting = const [],
    this.topInset = 0,
    this.question,
    this.card,
    this.asked,
    this.needsYou = false,
    this.reconnects = false,
    this.onAnswer,
    this.onCardAnswer,
    this.onAnswerInTerminal,
    this.questionReadOnly = false,
    this.onTouched,
  });

  final ChatConversation conversation;

  /// Sent from here and not read by the agent yet, in the order sent. One whose reason is told over the message box, or
  /// that was left in the agent's own prompt, has `says` false: the line there says it.
  final List<({String id, String text, bool says})> waiting;

  /// Room left at the top for chrome floating over the view: the oldest row can scroll clear of it.
  final double topInset;

  /// The dialog open on the agent's screen; null when there is none.
  final QuestionPaneView? question;

  /// The computer's own card of the permission the agent waits on (#6150), drawn in place of [question]: the computer's
  /// word on it is final, whatever the screen's picture here shows.
  final PendingQuestion? card;

  /// The question the computer says the agent asks, with its own words: the card takes them where they are the screen's
  /// question, and says it where the screen can't be read.
  final PendingQuestion? asked;

  /// The agent asks something that can't be shown here: a card says so in [question]'s place, and leads to the terminal.
  final bool needsYou;

  /// While this chat isn't up to date its computer is on its way back: the chat says so ([_Reconnecting]), and holds
  /// what it said of the agent's work.
  final bool reconnects;

  /// Presses [QuestionPaneRow.number] of [question].
  final void Function(QuestionPaneView view, String number)? onAnswer;

  /// Answers [card] with one of its options through the computer: null once it went in, else what to say.
  final Future<String?> Function(PendingQuestion card, String option)?
  onCardAnswer;

  /// A dialog a tap cannot answer (several answers at once, a form's field): the terminal.
  final VoidCallback? onAnswerInTerminal;

  /// The dialog is shown but never answered here (a shared agent's guest): its question and [onAnswerInTerminal],
  /// with no answer rows, even when a tap could answer it.
  final bool questionReadOnly;

  /// A finger dragged the conversation or its question up or down, or tapped on either: a link, an answer and ↓ too,
  /// which do their own thing at that tap. Not a long press, which selects.
  final VoidCallback? onTouched;

  @override
  State<ChatTranscriptView> createState() => ChatTranscriptViewState();
}

/// What the chat's foot says of the agent's work.
typedef _Work = ({
  bool working,
  DateTime? since,
  Duration? lastTurn,
  bool stopped,
});

class ChatTranscriptViewState extends State<ChatTranscriptView>
    with WidgetsBindingObserver {
  final _place = ChatPlace();

  /// The reader is not at the end. Apart from the list, so that ↓ comes and goes without a row being built.
  final _away = ValueNotifier(false);

  /// Goes to the end, and follows from there.
  void toEnd() => _place.toEnd();

  /// The conversation's own focus. Selected words hold it: were it the message box's scope, a row leaving with them
  /// would hand it back there, and the keyboard would open by itself. Tab goes through it and on.
  final focus = FocusScopeNode(
    skipTraversal: true,
    traversalEdgeBehavior: TraversalEdgeBehavior.parentScope,
  );

  /// Where a finger came down, while it may still be a tap.
  Offset? _touch;
  Timer? _longPress;

  void _noTap() {
    _touch = null;
    _longPress?.cancel();
  }

  /// On while this chat is the one in front: those beside it are mounted too, and a page may open over it.
  ValueListenable<TickerModeData>? _front;

  void _onFront() {
    _fillOnceDrawn();
    _countOut();
  }

  /// The foot's words. While [_heldAt] is set they are held as they stood then: the chat isn't up to date, and they
  /// neither go, come nor count on.
  late _Work _work;
  DateTime? _heldAt;

  /// [ChatConversation.startsAnew], as this view last went by it.
  late int _anew;

  /// [_Reconnecting] stands: the chat hasn't been up to date for [_reconnectsAfter] with somebody looking.
  final _reconnecting = ValueNotifier(false);
  static const _reconnectsAfter = Duration(seconds: 1);

  /// Counts that time out, and is kept from then on for as long as the line stands.
  Timer? _count;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _hear();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // Heard, not depended on: a page that opens over this one builds nothing here.
    final front = TickerMode.getValuesNotifier(context);
    if (!identical(front, _front)) {
      _front?.removeListener(_onFront);
      _front = front..addListener(_onFront);
      _countOut();
    }
  }

  @override
  void didUpdateWidget(ChatTranscriptView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.conversation, widget.conversation)) {
      oldWidget.conversation.removeListener(_onChat);
      _hear();
    }
    _holdWork();
    _countOut();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) => _countOut();

  /// The keyboard is up, read through [View] as the terminal's page reads it: under the page's Scaffold MediaQuery's
  /// inset is always zero. The question's card takes less of the room while it is.
  late bool _keyboardUp = _readKeyboard();
  bool _readKeyboard() => View.of(context).viewInsets.bottom > 0;

  @override
  void didChangeMetrics() {
    final up = _readKeyboard();
    if (up != _keyboardUp) setState(() => _keyboardUp = up);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    widget.conversation.removeListener(_onChat);
    _front?.removeListener(_onFront);
    _count?.cancel();
    _noTap();
    focus.dispose();
    _place.dispose();
    _away.dispose();
    _reconnecting.dispose();
    super.dispose();
  }

  /// Shows [ChatTranscriptView.conversation] from now on.
  void _hear() {
    final chat = widget.conversation..addListener(_onChat);
    _anew = chat.startsAnew;
    _work = _workOf(chat);
    _heldAt = null;
    _holdWork();
    // Opened anew, it asks again whose the rows are that got no answer (#6168).
    chat.askWhoseAgain();
  }

  void _onChat() {
    _holdWork();
    _countOut();
    if (_anew != widget.conversation.startsAnew) {
      _anew = widget.conversation.startsAnew;
      toEnd();
    }
  }

  /// What the chat shows may be old, and its computer is on its way back.
  bool get _behind => widget.reconnects && widget.conversation.fellBehind;

  static _Work _workOf(ChatConversation chat) => (
    working: chat.working,
    since: chat.workingSince,
    lastTurn: chat.lastTurn,
    stopped: chat.lastTurnStopped,
  );

  void _holdWork() {
    if (_behind) {
      _heldAt ??= DateTime.now();
    } else {
      _heldAt = null;
      _work = _workOf(widget.conversation);
    }
  }

  /// Counts from the moment somebody can see the app with this chat: under a system sheet and beside another app too.
  void _countOut() {
    final looked = switch (WidgetsBinding.instance.lifecycleState) {
      AppLifecycleState.resumed || AppLifecycleState.inactive || null => true,
      _ => false,
    };
    if (_behind && looked && _front!.value.enabled) {
      _count ??= Timer(_reconnectsAfter, () => _reconnecting.value = true);
    } else {
      _count?.cancel();
      _count = null;
      _reconnecting.value = false;
    }
  }

  /// The room over the oldest row: a spinner's, with 16 points over and under it.
  static const _olderRoom = 68.0;

  /// While that room is in sight, the page before is read into it ([ChatConversation.fill]). Not before the newest one,
  /// where that is owed.
  void _fill() {
    if (!mounted ||
        !_place.hasClients ||
        !_front!.value.enabled ||
        widget.conversation.behind) {
      return;
    }
    if (_place.position.extentAfter <
        widget.topInset + AppSpace.s + _olderRoom) {
      widget.conversation.fill();
    }
  }

  void _fillOnceDrawn() =>
      WidgetsBinding.instance.addPostFrameCallback((_) => _fill());

  bool _moved(Notification notification) {
    // The list's own, not those of code in one of its rows; and none said while it is laid out, when nothing can be
    // asked to build.
    switch (notification) {
      case ScrollUpdateNotification(depth: 0, :final metrics) ||
          OverscrollNotification(depth: 0, :final metrics):
        _away.value = !ChatPlace.atEnd(metrics.pixels);
        // Near the top of what is held: the page before it.
        if (metrics.extentAfter < 600) {
          unawaited(widget.conversation.loadOlder());
        }
      case ScrollMetricsNotification(depth: 0, :final metrics):
        _away.value = !ChatPlace.atEnd(metrics.pixels);
        _fill();
    }
    return false;
  }

  /// The finger is only watched, so whatever it is on keeps its own tap, drag and long press. ↓, a fold's button, those of
  /// code and the question's card say it too: a screen reader's tap has no finger, and one pressed slowly is no tap here.
  @override
  Widget build(BuildContext context) => NotificationListener(
    onNotification: (ScrollStartNotification start) {
      // By a finger, and not sideways, as code scrolls in a row.
      if (start.dragDetails != null && start.metrics.axis == Axis.vertical) {
        widget.onTouched?.call();
      }
      return false;
    },
    child: Listener(
      onPointerDown: (down) {
        _noTap();
        _touch = down.position;
        _longPress = Timer(kLongPressTimeout, _noTap);
      },
      onPointerMove: (move) {
        if (_touch case final touch?
            when (move.position - touch).distance > kTouchSlop) {
          _noTap();
        }
      },
      onPointerUp: (_) {
        if (_touch != null) widget.onTouched?.call();
        _noTap();
      },
      onPointerCancel: (_) => _noTap(),
      child: FocusScope(node: focus, child: _view(context)),
    ),
  );

  Widget _view(BuildContext context) {
    AppTheme.watch(context);
    final chat = ListenableBuilder(
      listenable: Listenable.merge([widget.conversation, _reconnecting]),
      builder: (context, _) => _body(context),
    );
    final question = widget.question;
    return ColoredBox(
      color: AppPalette.windowBg,
      child: LayoutBuilder(
        builder: (context, room) => Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Expanded(child: chat),
            if (widget.card != null ||
                (question?.answerable ?? widget.needsYou))
              _QuestionCard(
                // The next one is a card of its own, from its top: one in other words under the same id too, with
                // nothing said of an answer to the words before.
                key: ValueKey(
                  widget.card?.fingerprint ??
                      (question?.fingerprint, question?.message),
                ),
                view: widget.card == null ? question : null,
                card: widget.card,
                asked: widget.asked,
                onPressed: widget.onTouched,
                onAnswer: widget.onAnswer,
                onCardAnswer: widget.onCardAnswer,
                onAnswerInTerminal: widget.onAnswerInTerminal,
                readOnly: widget.questionReadOnly,
                // Two thirds of what is under the title, half over the keyboard: the conversation it asks about
                // stays in sight, and a plain permission's answers all show.
                limit: math.max(
                  0,
                  (room.maxHeight - widget.topInset) *
                      (_keyboardUp ? 1 / 2 : 2 / 3),
                ),
                room: math.max(0, room.maxHeight - widget.topInset),
              ),
          ],
        ),
      ),
    );
  }

  Widget _body(BuildContext context) {
    final conversation = widget.conversation;
    switch (conversation.load) {
      case ChatLoad.idle:
      case ChatLoad.loading:
        return const Center(child: CircularProgressIndicator.adaptive());
      case ChatLoad.failed:
        return Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                "Couldn't load the chat.",
                style: AppType.body(color: AppPalette.textSecondary),
              ),
              const SizedBox(height: AppSpace.s),
              TextButton(
                onPressed: () => unawaited(conversation.open()),
                child: const Text('Retry'),
              ),
            ],
          ),
        );
      case ChatLoad.unavailable:
        // Asking again cannot help: only a newer Harness on that computer gives this chat.
        return ChatNotice(
          "Update Harness on ${conversation.updateOn ?? "the owner's computer"}",
        );
      case ChatLoad.loaded:
        // A page all of one run with the rows there changes none of the list's measures.
        _fillOnceDrawn();
    }
    final rows = conversation.rows, reconnecting = _reconnecting.value;
    void fold(ChatRow row) {
      widget.onTouched?.call();
      conversation.fold(row);
    }

    // Newest at the bottom, and the list starts there: a reversed list, read from its end.
    // The foot — the typing dots, the turn's status, then the messages that wait — is index 0.
    final foot = Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // It may be old: neither seen nor heard. Its room stays, so that no row moves.
        Visibility(
          visible: !reconnecting,
          maintainState: true,
          maintainAnimation: true,
          maintainSize: true,
          child: TickerMode(
            enabled: !reconnecting,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (_work.working) const TypingDots(),
                _TurnStatus(
                  work: _work,
                  heldAt: _heldAt,
                  waiting: widget.waiting.isNotEmpty,
                ),
              ],
            ),
          ),
        ),
        for (final (:id, :text, :says) in widget.waiting)
          _WaitingBubble(
            key: ValueKey(id),
            text: text,
            says: says,
            open: conversation.openWaiting.contains(id),
            onFold: () {
              widget.onTouched?.call();
              conversation.foldWaiting(id);
            },
          ),
      ],
    );
    final top = conversation.hasMore || conversation.loadingOlder ? 1 : 0;
    final count = 1 + rows.length + top;
    return Stack(
      children: [
        NotificationListener<Notification>(
          onNotification: _moved,
          child: CustomScrollView(
            controller: _place,
            reverse: true,
            // One shorter than the screen moves too: a finger asks for the page before it where [_fill] no longer does.
            physics: const AlwaysScrollableScrollPhysics(),
            semanticChildCount: count,
            slivers: [
              SliverPadding(
                padding: EdgeInsets.fromLTRB(
                  AppSpace.l,
                  widget.topInset + AppSpace.s,
                  AppSpace.l,
                  _Reconnecting.roomOf(context),
                ),
                sliver: ChatRows(
                  rows: rows.length,
                  isOpenRun: (index) => switch (rows[rows.length - index]) {
                    ChatRun(:final unfolded) => unfolded,
                    ChatItem() => false,
                  },
                  overText: (index) =>
                      switch (index == 0 ? null : rows[rows.length - index]) {
                        ChatRun(tools: [_]) => runRowHeight + 2 * runRowReach,
                        ChatItem(role: ChatRole.tool) => runLineHeight,
                        _ => 0,
                      },
                  delegate: SliverChildBuilderDelegate(
                    (context, index) {
                      if (index == 0) return foot;
                      if (index > rows.length) {
                        // It spins only while a page is read, and its room stays, so that the lines under it do.
                        return SizedBox(
                          height: _olderRoom,
                          child: conversation.loadingOlder
                              ? const Center(
                                  child: CircularProgressIndicator.adaptive(),
                                )
                              : null,
                        );
                      }
                      final row = rows[rows.length - index];
                      final key = ObjectKey(_known(row));
                      final under = _roomUnder(
                        row,
                        index == 1 ? null : rows[rows.length - index + 1],
                      );
                      return switch (row) {
                        ChatRun(tools: [final tool]) => ChatToolLine(
                          key: key,
                          item: tool,
                          alone: true,
                          old: reconnecting,
                          onTap: () => fold(tool),
                        ),
                        ChatRun() => ChatRunRow(
                          key: key,
                          run: row,
                          atWork:
                              _work.working &&
                              identical(
                                row.unfolded ? row.tools.last : row,
                                rows.last,
                              ),
                          old: reconnecting,
                          onTap: () => fold(row),
                        ),
                        ChatItem(
                          role: ChatRole.user,
                          teammate: final teammate?,
                        ) =>
                          _TeammateBubble(
                            key: key,
                            name: row.teammateName,
                            account: teammate.account,
                            about: teammate.about,
                            words: teammate.words,
                            open: row.open,
                            under: under,
                            onFold: () => fold(row),
                          ),
                        // Where it will stay once its computer has said, its name not yet in sight.
                        ChatItem(
                          role: ChatRole.user,
                          awaitsWhose: true,
                          presumed: final presumed?,
                        ) =>
                          _TeammateBubble(
                            key: key,
                            name: presumed.name,
                            account: presumed.account,
                            words: presumed.words,
                            open: row.open,
                            under: under,
                            onFold: () => fold(row),
                          ),
                        ChatItem(role: ChatRole.user) => _UserBubble(
                          key: key,
                          text: row.text,
                          open: row.open,
                          under: under,
                          onFold: () => fold(row),
                        ),
                        ChatItem(role: ChatRole.assistant) => _AssistantText(
                          key: key,
                          item: row,
                          under: under,
                          // The answer keeps it for as long as its words stay: asked of the widget then in place.
                          onPressed: () => widget.onTouched?.call(),
                        ),
                        ChatItem(role: ChatRole.tool) => ChatToolLine(
                          key: key,
                          item: row,
                          alone: false,
                          old: reconnecting,
                          under: under,
                          onTap: () => fold(row),
                        ),
                      };
                    },
                    childCount: count,
                    // Asked once a change for each row built, and answered from the newest: no walk of all of them for
                    // a reader near the end.
                    findChildIndexCallback: (key) {
                      final known = (key as ObjectKey).value;
                      final at = rows.lastIndexWhere(
                        (row) => identical(_known(row), known),
                      );
                      return at < 0 ? null : rows.length - at;
                    },
                  ),
                ),
              ),
            ],
          ),
        ),
        Positioned(
          left: 0,
          right: 0,
          bottom: 0,
          child: reconnecting ? const _Reconnecting() : const SizedBox.shrink(),
        ),
        Positioned(
          right: AppSpace.l,
          bottom: AppSpace.s,
          child: ValueListenableBuilder(
            valueListenable: _away,
            builder: (context, away, _) => AnimatedSwitcher(
              duration: MediaQuery.disableAnimationsOf(context)
                  ? Duration.zero
                  : AppMotion.swap,
              child: away
                  ? _ToEnd(
                      onTap: () {
                        widget.onTouched?.call();
                        toEnd();
                      },
                    )
                  : null,
            ),
          ),
        ),
      ],
    );
  }
}

/// What [row] is known by: a command alone by its tool, so that it is the same row as a line of its run, once others join
/// it.
ChatRow _known(ChatRow row) => switch (row) {
  ChatRun(tools: [final tool]) => tool,
  _ => row,
};

/// The room from the words of [row] to those of [next], or as much of it as is not in the box of [next]. It lies under
/// the upper row: a row's top edge holds the reader's place, and may not move for what comes over it. A run has its own.
double _roomUnder(ChatRow row, ChatRow? next) => switch (row) {
  ChatRun() => 0,
  ChatItem(role: ChatRole.tool) => switch (next) {
    ChatItem(role: ChatRole.tool) => 0,
    _ => runRowReach,
  },
  ChatItem(:final role) =>
    (role == ChatRole.user ? AppSpace.s : runRowReach) +
        switch (next) {
          ChatRun() => -runRowReach,
          ChatItem(role: ChatRole.assistant) => runRowReach,
          _ => 0,
        },
};

/// Says that the chat may not be up to date, over its lower edge: in the room under its last row at the end, and on the
/// chat's own ground further up. Nothing to press: a finger on it is on the chat.
class _Reconnecting extends StatelessWidget {
  const _Reconnecting();

  static const _lineHeight = AppSpace.l / AppType.captionSize;

  /// The list's margin at its end, [AppSpace.l], and more for letters larger than that.
  static double roomOf(BuildContext context) => math.max(
    AppSpace.l,
    MediaQuery.textScalerOf(context).scale(AppType.captionSize) * _lineHeight,
  );

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    return IgnorePointer(
      child: Semantics(
        container: true,
        liveRegion: true,
        child: ColoredBox(
          color: AppPalette.windowBg,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: AppSpace.l),
            child: Text(
              'Reconnecting…',
              style: AppType.caption(
                color: AppPalette.textSecondary,
                height: _lineHeight,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// ↓, over whatever stands under the conversation, while its end is out of sight.
class _ToEnd extends StatelessWidget {
  const _ToEnd({required this.onTap});

  final VoidCallback onTap;

  static const _label = 'Jump to latest';

  @override
  Widget build(BuildContext context) => Tooltip(
    message: _label,
    child: Semantics(
      button: true,
      label: _label,
      child: Material(
        color: AppPalette.cardBg,
        shape: CircleBorder(side: BorderSide(color: AppPalette.divider)),
        child: InkWell(
          customBorder: const CircleBorder(),
          onTap: onTap,
          child: SizedBox.square(
            dimension: minTouchTarget,
            child: Icon(
              LucideIcons.arrowDown,
              size: AppIconSize.standalone,
              color: AppPalette.textPrimary,
            ),
          ),
        ),
      ),
    ),
  );
}

/// A line in the middle of the chat that says why there is no conversation to show, with nothing to press.
class ChatNotice extends StatelessWidget {
  const ChatNotice(this.text, {super.key});

  final String text;

  @override
  Widget build(BuildContext context) => Center(
    child: Text(
      text,
      textAlign: TextAlign.center,
      style: AppType.body(color: AppPalette.textSecondary),
    ),
  );
}

/// What is said of a message, at the chat's foot over its composer: what went wrong, or, not an [error], that it waits.
/// Chat's own line, never the terminal's, and never cut: what to do comes last.
class ChatFlash extends StatelessWidget {
  const ChatFlash(this.text, {super.key, this.error = true});

  final String text;
  final bool error;

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    return Semantics(
      liveRegion: true,
      child: ColoredBox(
        color: AppPalette.windowBg,
        child: Padding(
          padding: const EdgeInsets.symmetric(
            horizontal: AppSpace.l,
            vertical: AppSpace.s,
          ),
          child: Text(
            text,
            textAlign: TextAlign.center,
            style: AppType.caption(
              // Not [AppPalette.dangerFill]: that red is darkened to carry white lettering.
              color: error
                  ? Theme.of(context).colorScheme.error
                  : AppPalette.textSecondary,
            ),
          ),
        ),
      ),
    );
  }
}

/// The room around the words in a person's bubble.
const _bubblePadding = EdgeInsets.symmetric(
  horizontal: AppSpace.m + 2,
  vertical: AppSpace.s + 2,
);
const _bubbleCorner = BorderRadius.all(Radius.circular(18));

/// What a bubble holds: a message's [text], its first [_folded] lines until it is [open]. One no longer than that is
/// whole, with no button.
class _FoldingText extends StatelessWidget {
  const _FoldingText({
    required this.text,
    this.whose,
    this.about,
    required this.open,
    required this.onFold,
  });

  final String text;

  /// A teammate's message's line over its selection menu ([WhoseMenu]); the person's own keep the system's menu.
  final String? about;

  /// Whose words they are, heard before them as one item; `Show more` stays a button of its own (#6168).
  final String? whose;
  final bool open;
  final VoidCallback onFold;

  static const _folded = 8;

  /// More letters than that many lines hold on any phone: a long paste isn't measured again at each event of the chat.
  static const _surelyLong = 4000;

  /// [SelectableText] breaks its lines this much before its edge: its caret, and the gap to it.
  static const _caretRoom = 3.0;

  Widget _heardWith(Widget words) => switch (whose) {
    final whose? => MergeSemantics(
      child: Semantics(label: whose, child: words),
    ),
    null => words,
  };

  bool _isLong(BuildContext context, TextStyle style, double width) {
    if (text.length > _surelyLong) return true;
    final words = TextPainter(
      text: TextSpan(
        text: text,
        // As [SelectableText] draws them, in bold too where the phone asks for it.
        style: DefaultTextStyle.of(context).style
            .merge(style)
            .merge(
              MediaQuery.boldTextOf(context)
                  ? const TextStyle(fontWeight: FontWeight.bold)
                  : null,
            ),
      ),
      textDirection: Directionality.of(context),
      textScaler: MediaQuery.textScalerOf(context),
      maxLines: _folded,
    )..layout(maxWidth: math.max(0, width - _caretRoom));
    final long = words.didExceedMaxLines;
    words.dispose();
    return long;
  }

  @override
  Widget build(BuildContext context) {
    final style = AppType.body(color: AppPalette.textPrimary, height: 1.4);
    return LayoutBuilder(
      builder: (context, room) {
        final long = _isLong(
          context,
          style,
          room.maxWidth - _bubblePadding.horizontal,
        );
        return Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: long
                  ? _bubblePadding.copyWith(bottom: 0)
                  : _bubblePadding,
              child: _heardWith(
                SelectableText(
                  text,
                  style: style,
                  maxLines: long && !open ? _folded : null,
                  // A finger on it moves the chat, never the words in it.
                  scrollPhysics: const NeverScrollableScrollPhysics(),
                  contextMenuBuilder: switch (about) {
                    final about? => (context, editable) => WhoseMenu(
                      line: about,
                      editable: editable,
                    ),
                    null =>
                      (context, editable) =>
                          AdaptiveTextSelectionToolbar.editableText(
                            editableTextState: editable,
                          ),
                  },
                ),
              ),
            ),
            if (long)
              TextButton(
                style: TextButton.styleFrom(
                  // As a link in an answer: the button's own accent is hard to read on the dark bubble.
                  foregroundColor: AppPalette.accentOnSurface,
                  // The bubble's own room is the button's: a finger has its 44 points, and nothing is empty under it.
                  padding: _bubblePadding,
                  minimumSize: const Size(0, minTouchTarget),
                  alignment: Alignment.bottomLeft,
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  visualDensity: VisualDensity.standard,
                  shape: const RoundedRectangleBorder(
                    borderRadius: _bubbleCorner,
                  ),
                ),
                onPressed: () {
                  ChatPlace.hold(context, foot: open);
                  onFold();
                },
                child: Text(open ? 'Show less' : 'Show more'),
              ),
          ],
        );
      },
    );
  }
}

class _UserBubble extends StatelessWidget {
  const _UserBubble({
    super.key,
    required this.text,
    required this.open,
    this.under = AppSpace.s,
    required this.onFold,
  });

  final String text;
  final bool open;

  /// The room to what comes next.
  final double under;
  final VoidCallback onFold;

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.only(top: AppSpace.l, bottom: under, left: 48),
    child: Align(
      alignment: Alignment.centerRight,
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: AppSurface.recess,
          borderRadius: _bubbleCorner,
        ),
        child: _FoldingText(text: text.trim(), open: open, onFold: onFold),
      ),
    ),
  );
}

/// A teammate's message (#6168): on the left, in the bubble's own ground, under its sender's name; its words without
/// its head. The right side is the person's alone.
class _TeammateBubble extends StatelessWidget {
  const _TeammateBubble({
    super.key,
    required this.name,
    this.account,
    this.about,
    required this.words,
    required this.open,
    required this.under,
    required this.onFold,
  });

  /// Whose it is: the sender's name, and its account where it is another's.
  final String name;
  final String? account;

  /// Whose it is whole, for the line over its selection menu ([Teammate.about]). Null while its computer is still to
  /// say: then its name's line keeps its room unseen, and a screen reader hears nothing of it until it is settled.
  final String? about;
  final String words;

  final bool open;

  /// The room to what comes next.
  final double under;
  final VoidCallback onFold;

  @override
  Widget build(BuildContext context) => ExcludeSemantics(
    excluding: about == null,
    child: Padding(
      padding: EdgeInsets.only(top: AppSpace.l, bottom: under, right: 48),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: EdgeInsets.only(
              left: _bubblePadding.left,
              bottom: AppSpace.xs,
            ),
            // Heard with the words, as one item ([_FoldingText.whose]).
            child: ExcludeSemantics(
              child: Visibility(
                visible: about != null,
                maintainSize: true,
                maintainAnimation: true,
                maintainState: true,
                child: _line(),
              ),
            ),
          ),
          DecoratedBox(
            decoration: BoxDecoration(
              color: AppSurface.recess,
              borderRadius: _bubbleCorner,
            ),
            child: _FoldingText(
              text: words,
              whose: [name, ?account].join(' · '),
              about: about,
              open: open,
              onFold: onFold,
            ),
          ),
        ],
      ),
    ),
  );
}

extension on _TeammateBubble {
  /// The name gives way, the account never: a long name is cut at its end, and the account follows it on the same line
  /// where it fits, else on a line of its own. Only an account too long for two lines is cut, at its own end, its start
  /// in sight.
  Widget _line() {
    final style = AppType.caption(color: AppPalette.textSecondary);
    final name = Text(
      this.name,
      maxLines: 1,
      softWrap: false,
      overflow: TextOverflow.ellipsis,
      style: style,
    );
    final account = this.account;
    if (account == null) return name;
    return Wrap(
      spacing: AppSpace.xs,
      children: [
        name,
        Text(
          '· $account',
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: style,
        ),
      ],
    );
  }
}

/// A message the agent has not read yet: the person's own bubble, and that it waits.
class _WaitingBubble extends StatelessWidget {
  const _WaitingBubble({
    super.key,
    required this.text,
    required this.says,
    required this.open,
    required this.onFold,
  });

  final String text;
  final bool says;
  final bool open;
  final VoidCallback onFold;

  @override
  Widget build(BuildContext context) => MergeSemantics(
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _UserBubble(text: text, open: open, onFold: onFold),
        if (says)
          Semantics(
            liveRegion: true,
            child: Text(
              'Waiting',
              textAlign: TextAlign.end,
              style: AppType.caption(color: AppPalette.textSecondary),
            ),
          ),
      ],
    ),
  );
}

class _AssistantText extends StatelessWidget {
  const _AssistantText({
    super.key,
    required this.item,
    required this.under,
    required this.onPressed,
  });

  final ChatItem item;

  /// The room to what comes next.
  final double under;

  /// A button of its code was pressed.
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final code = ChatCode(item, onPressed: onPressed);
    final body = AppType.body(
      color: item.commentary
          ? AppPalette.textSecondary
          : AppPalette.textPrimary,
      height: 1.45,
    );
    return ChatGuard(
      item: item,
      style: body,
      padding: EdgeInsets.only(bottom: under),
      child: MarkdownBody(
        data: item.text,
        selectable: true,
        softLineBreak: true,
        extensionSet: md.ExtensionSet.gitHubFlavored,
        builders: {'pre': code},
        blockSyntaxes: [code.order],
        styleSheet: _markdownStyle(context, body),
        imageBuilder: (uri, title, alt) => Text(
          alt?.isNotEmpty == true ? 'Image: $alt' : 'Image',
          style: AppType.caption(color: AppPalette.textSecondary),
        ),
        onTapLink: (_, href, _) {
          final uri = href == null ? null : Uri.tryParse(href);
          if (uri != null && (uri.scheme == 'https' || uri.scheme == 'http')) {
            unawaited(launchUrl(uri, mode: LaunchMode.inAppBrowserView));
          }
        },
      ),
    );
  }
}

MarkdownStyleSheet _markdownStyle(BuildContext context, TextStyle body) {
  final heading = body.copyWith(fontWeight: FontWeight.w600);
  final mono = AppType.mono(color: AppPalette.textPrimary);
  return MarkdownStyleSheet.fromTheme(Theme.of(context)).copyWith(
    p: body,
    a: TextStyle(
      color: AppPalette.accentOnSurface,
      decoration: TextDecoration.underline,
    ),
    h1: AppType.title(),
    h2: AppType.heading(),
    h3: heading,
    h4: heading,
    h5: heading,
    h6: heading,
    strong: const TextStyle(fontWeight: FontWeight.w600),
    code: mono.copyWith(backgroundColor: AppSurface.wellFill),
    codeblockDecoration: BoxDecoration(
      color: AppSurface.wellFill,
      borderRadius: BorderRadius.circular(8),
    ),
    blockSpacing: 8,
    listIndent: 20,
    listBullet: body,
    blockquote: body.copyWith(color: AppPalette.textSecondary),
    tableBody: body,
    tableHead: heading,
  );
}

/// "Working… 12s" while a turn runs; "Worked for 12s" once it ends. One whose beginning was not heard has no time, and
/// says nothing at its end.
class _TurnStatus extends StatefulWidget {
  const _TurnStatus({
    required this.work,
    required this.heldAt,
    required this.waiting,
  });

  final _Work work;

  /// Since when [work] is held: its time stands as it was then. Null while it is what is true now.
  final DateTime? heldAt;

  /// A message stands under it that is not read yet: it is the next turn of one that was stopped, so how long that one
  /// took is left out.
  final bool waiting;

  @override
  State<_TurnStatus> createState() => _TurnStatusState();
}

class _TurnStatusState extends State<_TurnStatus> {
  Timer? _tick;

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final (:working, :since, lastTurn: last, :stopped) = widget.work;
    final heldAt = widget.heldAt;
    if (working && heldAt == null) {
      _tick ??= Timer.periodic(
        const Duration(seconds: 1),
        (_) => mounted ? setState(() {}) : null,
      );
    } else {
      _tick?.cancel();
      _tick = null;
    }
    String? line;
    if (working) {
      line = since == null
          ? 'Working…'
          : 'Working… ${_duration((heldAt ?? DateTime.now()).difference(since))}';
    } else if (last != null && !(stopped && widget.waiting)) {
      line = stopped
          ? 'Stopped after ${_duration(last)}'
          : 'Worked for ${_duration(last)}';
    }
    if (line == null) return const SizedBox(height: AppSpace.s);
    return Padding(
      padding: const EdgeInsets.only(top: AppSpace.m),
      child: Text(
        line,
        style: AppType.caption(color: AppPalette.textSecondary),
      ),
    );
  }
}

/// Three dots that rise in turn under the newest row, while the agent is answering: a turn shows it is alive between
/// its rows, which can be seconds apart.
class TypingDots extends StatefulWidget {
  const TypingDots({super.key});

  @override
  State<TypingDots> createState() => _TypingDotsState();
}

class _TypingDotsState extends State<TypingDots>
    with SingleTickerProviderStateMixin {
  late final AnimationController _wave = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1200),
  )..repeat();

  @override
  void dispose() {
    _wave.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: AppSpace.m),
    child: Align(
      alignment: Alignment.centerLeft,
      child: Semantics(
        label: 'Typing',
        child: AnimatedBuilder(
          animation: _wave,
          builder: (context, _) => Row(
            mainAxisSize: MainAxisSize.min,
            children: [for (var i = 0; i < 3; i++) _dot(i)],
          ),
        ),
      ),
    ),
  );

  /// Dot [i] is brightest and highest a third of a beat after the one before it.
  Widget _dot(int i) {
    final phase = (_wave.value - i / 3) % 1;
    final lift = phase < 0.5 ? math.sin(phase * 2 * math.pi) : 0.0;
    return Padding(
      padding: const EdgeInsets.only(right: 5),
      child: Transform.translate(
        offset: Offset(0, -3 * lift),
        child: Container(
          width: 7,
          height: 7,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            color: Color.lerp(
              AppPalette.textFaint,
              AppPalette.textSecondary,
              lift,
            ),
          ),
        ),
      ),
    );
  }
}

String _duration(Duration d) {
  if (d.inMinutes < 1) return '${d.inSeconds}s';
  if (d.inHours < 1) return '${d.inMinutes}m ${d.inSeconds % 60}s';
  return '${d.inHours}h ${d.inMinutes % 60}m';
}

/// What is said first of a question that isn't whole ([QuestionPaneView.whole]); null of one that is.
String? notWholeWords(QuestionPaneView view) => switch (view) {
  QuestionPaneView(whole: true) => null,
  QuestionPaneView(command: true) => 'Not the whole command',
  _ => 'Not the whole question',
};

/// The dialog the agent is waiting on, under the conversation, with one button per answer: its words, then its answers,
/// in one scroll. What goes on below its edge is said there, untouched: a command cut short must not read as the whole
/// of it.
///
/// One that isn't whole ([QuestionPaneView.whole]) says so first, and has no answers here: nobody says yes to what they
/// were not shown. They are in the terminal, where the dialog itself is. With no [view] at all it only says that the agent
/// waits.
///
/// An answer is pressed only where all of it stands over that edge's fade: a tap on what runs under it shows the rest.
///
/// The computer's own [card] of a command's permission (#6150) is drawn in [view]'s place, as the round dial draws it:
/// its answers only where the computer holds the whole command, and only the rows it leaves to the phone; Answer in
/// terminal under it, in sight however long the command. An answer goes through the computer, which types it only into
/// the dialog the card was drawn for, and what it says of one it did not type stays on the card.
class _QuestionCard extends StatefulWidget {
  const _QuestionCard({
    super.key,
    required this.view,
    this.card,
    this.asked,
    this.onPressed,
    this.onAnswer,
    this.onCardAnswer,
    this.onAnswerInTerminal,
    this.readOnly = false,
    required this.limit,
    required this.room,
  });

  final QuestionPaneView? view;
  final PendingQuestion? card;
  final PendingQuestion? asked;
  final Future<String?> Function(PendingQuestion card, String option)?
  onCardAnswer;

  /// Anything on it was pressed, before that does its own thing.
  final VoidCallback? onPressed;
  final void Function(QuestionPaneView view, String number)? onAnswer;
  final VoidCallback? onAnswerInTerminal;
  final bool readOnly;

  /// The most it takes, when its way to the terminal and a line of its words fit in that.
  final double limit;

  /// All there is under the title: it never takes more.
  final double room;

  @override
  State<_QuestionCard> createState() => _QuestionCardState();
}

class _QuestionCardState extends State<_QuestionCard> {
  final _scroll = ScrollController();

  /// Something of it is below its edge.
  final _cut = ValueNotifier(false);

  /// An answer to [_QuestionCard.card] is on its way, or went in: none other is sent. The next card is another of these.
  bool _sending = false;

  /// What the computer said of the last answer it did not type.
  String? _said;

  /// Each answer's words, in their order.
  final _answers = <GlobalKey>[];
  GlobalKey _answerKey(int i) {
    while (_answers.length <= i) {
      _answers.add(GlobalKey());
    }
    return _answers[i];
  }

  /// Where the scroll, laid out at [most] in a room of [free], is cut: at [most], unless that is between two answers
  /// or puts the fade over the whole of the answer above it. Then it goes through the lowest answer it may, with the one
  /// before it clear of the fade and so pressed at the first tap. Where its words alone go past it, it stays.
  double _foldAt(double most, double free) {
    if (!_scroll.hasClients) return most;
    final position = _scroll.position;
    if (position.maxScrollExtent + position.viewportDimension <=
        most + precisionErrorTolerance) {
      return most;
    }
    final rows = <({double top, double bottom})>[];
    for (final key in _answers) {
      if (key.currentContext?.findRenderObject() case final RenderBox box
          when box.attached && box.hasSize) {
        final top = RenderAbstractViewport.of(box)
            .getOffsetToReveal(box, 0)
            .offset;
        rows.add((top: top, bottom: top + box.size.height));
      }
    }
    if (rows.isEmpty || rows.last.bottom <= most) return most;
    double? best;
    for (final (i, row) in rows.indexed) {
      final edge = math.min(AppSpace.s, (row.bottom - row.top) / 4);
      final low = math.max(
        row.top + edge,
        i == 0 ? 0.0 : rows[i - 1].bottom + _More.height,
      );
      final high = math.min(row.bottom - edge, most);
      if (low <= high) best = high;
    }
    if (best != null) return best;
    // At the first answer's edge: it comes half in sight, so that the answers are seen to begin.
    final first = rows.first, middle = (first.top + first.bottom) / 2;
    return first.top < most && middle <= free ? middle : most;
  }

  Future<void> _answerCard(PendingQuestion card, String option) async {
    if (_sending) return;
    setState(() {
      _sending = true;
      _said = null;
    });
    final said = await widget.onCardAnswer!(card, option);
    if (!mounted) return;
    setState(() {
      _sending = said == null;
      _said = said;
    });
  }

  @override
  void dispose() {
    _scroll.dispose();
    _cut.dispose();
    super.dispose();
  }

  bool _moved(Notification notification) {
    if (notification
        case ScrollUpdateNotification(:final metrics) ||
            ScrollMetricsNotification(:final metrics)) {
      _cut.value = metrics.extentAfter > precisionErrorTolerance;
    }
    return false;
  }

  /// On by what is in sight. The line at the fade's edge comes along, to be read whole.
  void _goOn() {
    widget.onPressed?.call();
    final position = _scroll.position, room = position.viewportDimension;
    final line = MediaQuery.textScalerOf(context).scale(AppSpace.xl);
    final to = math.min(
      position.pixels + math.max(room / 2, room - _More.height - line),
      position.maxScrollExtent,
    );
    if (MediaQuery.disableAnimationsOf(context)) {
      position.jumpTo(to);
    } else {
      unawaited(
        position.animateTo(
          to,
          duration: AppMotion.fold,
          curve: AppMotion.curve,
        ),
      );
    }
  }

  /// Does [press], unless its button, [answer]'s, runs on under the fade: then what is under it comes in sight. A screen
  /// reader says an answer whole wherever it stands.
  void _press(BuildContext answer, VoidCallback press) {
    final button = answer.findRenderObject()!, position = _scroll.position;
    final read =
        RenderAbstractViewport.of(button).getOffsetToReveal(button, 1).offset +
        _More.height;
    if (position.pixels >= read ||
        position.extentAfter <= precisionErrorTolerance ||
        MediaQuery.accessibleNavigationOf(context)) {
      widget.onPressed?.call();
      press();
    } else {
      _goOn();
    }
  }

  /// The room over and under a line of an answer's words, as [build] measured it.
  double _lineRoom = 0;

  /// The [index]th of [count] answers. Material's padded tap target puts room round a button of a line only, so one of
  /// two lines would stand closer to the next: each takes that room from here instead, the same between every two, and
  /// is pressed across [minTouchTarget] all the same.
  Widget _answerButton(
    int index,
    int count,
    String label,
    VoidCallback? press,
  ) {
    final round = math.max(0.0, minTouchTarget - AppControl.heightScaled) / 2;
    return Padding(
      padding: EdgeInsets.only(
        top: AppSpace.xs + (index == 0 ? round : 2 * round),
        bottom: index == count - 1 ? round : 0,
      ),
      child: TouchTarget(
        child: Builder(
          builder: (answer) => OutlinedButton(
            style: OutlinedButton.styleFrom(
              alignment: Alignment.centerLeft,
              foregroundColor: AppPalette.textPrimary,
              side: BorderSide(color: AppPalette.divider),
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
            onPressed: press == null ? null : () => _press(answer, press),
            // The room a line has in the button's height, above and below every line of it: an answer of two lines
            // doesn't run to the edge.
            child: Padding(
              key: _answerKey(index),
              padding: EdgeInsets.symmetric(vertical: _lineRoom),
              child: Text(label),
            ),
          ),
        ),
      ),
    );
  }

  /// The room over and under a line of an answer's words in a button of the least height: the theme's padding gives
  /// back the step its density takes, so the words have the button's whole height. A theme without the style has none.
  double _measureLineRoom(BuildContext context) {
    final style = OutlinedButtonTheme.of(context).style?.textStyle?.resolve({});
    if (style == null) return 0;
    final line = TextPainter(
      text: TextSpan(text: ' ', style: style),
      textScaler: MediaQuery.textScalerOf(context),
      textDirection: TextDirection.ltr,
    )..layout();
    final room = math.max(0.0, (AppControl.heightScaled - line.height) / 2);
    line.dispose();
    return room;
  }

  Widget get _inTerminal => TextButton(
    onPressed: widget.onAnswerInTerminal == null
        ? null
        : () {
            widget.onPressed?.call();
            widget.onAnswerInTerminal!();
          },
    child: const Text('Answer in terminal'),
  );

  /// [card]'s words and answers, as the computer sent them.
  List<Widget> _cardRows(PendingQuestion card) {
    final command = card.card!;
    const prefix = '${CommandCard.notWhole}: ';
    final asked = card.prompt.startsWith(prefix)
        ? card.prompt.substring(prefix.length)
        : card.prompt;
    // Numbered as the dialog numbers them, the rows kept for the computer counted.
    final answers = widget.readOnly || widget.onCardAnswer == null
        ? const <(int, String)>[]
        : card.options.indexed
              .where((row) => CommandCard.answersHere(row.$2))
              .toList();
    return [
      if (!command.whole)
        Text(
          CommandCard.notWhole,
          style: AppType.body(color: AppPalette.textSecondary),
        ),
      Text(
        asked,
        style: AppType.body(
          color: AppPalette.textPrimary,
          fontWeight: FontWeight.w600,
        ),
      ),
      const SizedBox(height: AppSpace.s),
      for (final (n, (i, option)) in answers.indexed)
        _answerButton(
          n,
          answers.length,
          '${i + 1}. $option',
          _sending ? null : () => unawaited(_answerCard(card, option)),
        ),
      if (_said case final said?)
        Semantics(
          liveRegion: true,
          child: Padding(
            padding: const EdgeInsets.only(top: AppSpace.s),
            child: Text(
              said,
              style: AppType.body(color: AppPalette.textSecondary),
            ),
          ),
        ),
    ];
  }

  @override
  Widget build(BuildContext context) {
    final view = widget.view, card = widget.card;
    final shown = view == null ? null : _shownAnswers(view, widget.asked);
    _lineRoom = _measureLineRoom(context);
    final line = MediaQuery.textScalerOf(context).scale(AppSpace.xl);
    return ConstrainedBox(
      constraints: BoxConstraints(maxHeight: widget.room),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(
          AppSpace.l,
          0,
          AppSpace.l,
          AppSpace.s,
        ),
        child: Container(
          clipBehavior: Clip.antiAlias,
          decoration: BoxDecoration(
            color: AppPalette.cardBg,
            borderRadius: BorderRadius.circular(AppCard.radius),
            border: Border.all(color: AppPalette.divider),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Flexible(
                child: _Fold(
                  // What the limit leaves beside the way to the terminal, and a line of its words where there is room.
                  most: (free) => math.min(
                    free,
                    math.max(
                      widget.limit - (widget.room - free),
                      math.min(line, free),
                    ),
                  ),
                  foldAt: _foldAt,
                  child: Scrollbar(
                    controller: _scroll,
                    thumbVisibility: true,
                    child: Stack(
                      children: [
                        NotificationListener<Notification>(
                          onNotification: _moved,
                          child: SingleChildScrollView(
                            controller: _scroll,
                            padding: const EdgeInsets.all(AppSpace.m),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: card != null
                                  ? _cardRows(card)
                                  : [
                                      if (view != null)
                                        if (notWholeWords(view)
                                            case final words?)
                                          Text(
                                            words,
                                            style: AppType.body(
                                              color: AppPalette.textSecondary,
                                            ),
                                          ),
                                      Semantics(
                                        // A question is told as it is read off the screen, wherever it shows. This is told here alone.
                                        liveRegion: view == null,
                                        child: Text(
                                          view?.asked ??
                                              _askedWords(widget.asked) ??
                                              'Needs you',
                                          style: AppType.body(
                                            color: AppPalette.textPrimary,
                                            fontWeight: FontWeight.w600,
                                          ),
                                        ),
                                      ),
                                      const SizedBox(height: AppSpace.s),
                                      if (view != null &&
                                          shown != null &&
                                          view.tappable &&
                                          view.whole &&
                                          !widget.readOnly)
                                        for (final (n, row)
                                            in view.rows.indexed)
                                          _answerButton(
                                            n,
                                            view.rows.length,
                                            '${row.number}. ${shown[n]}',
                                            widget.onAnswer == null
                                                ? null
                                                : () => widget.onAnswer!(
                                                    view,
                                                    row.number,
                                                  ),
                                          )
                                      else
                                        _inTerminal,
                                    ],
                            ),
                          ),
                        ),
                        Positioned(
                          left: 0,
                          right: 0,
                          bottom: 0,
                          child: ValueListenableBuilder(
                            valueListenable: _cut,
                            builder: (context, cut, _) => cut
                                ? _More(onTap: _goOn)
                                : const SizedBox.shrink(),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
              // The computer's card: the way to the terminal stays in sight under a long command.
              if (card != null)
                Padding(
                  padding: const EdgeInsets.fromLTRB(
                    AppSpace.xs,
                    0,
                    AppSpace.xs,
                    AppSpace.xs,
                  ),
                  child: Align(
                    alignment: AlignmentDirectional.centerStart,
                    child: _inTerminal,
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

/// The computer's words of what is asked, where it is a question: a dialog's line is the computer's own way to it, and
/// the card's is the terminal.
String? _askedWords(PendingQuestion? asked) =>
    asked == null || asked.dialog != null || asked.prompt.trim().isEmpty
    ? null
    : asked.prompt;

/// What the card says of each of [view]'s answers. The computer's words, where [asked] is the same question
/// ([PendingQuestion.isOn]) with the screen's answers, as many and in the same order: one the screen holds whole the
/// same, one it cuts going on past its words. Otherwise the screen's, one that may go on ending in "…": pressed all the
/// same, by its number. Null where two cut ones read alike: only the terminal tells them apart.
List<String>? _shownAnswers(QuestionPaneView view, PendingQuestion? asked) {
  String flat(String words) => words.replaceAll(RegExp(r'\s+'), ' ').trim();
  bool goesOn(String words, String label) =>
      words.length > label.length && words.startsWith(label);
  final rows = view.rows, said = [...?asked?.options.map(flat)];
  final theirs =
      asked != null &&
      asked.isOn(view) &&
      // In its words too: an approval's answers, which [PendingQuestion.isOn] takes without, are never cut.
      asked.asks(view.question) &&
      said.length == rows.length &&
      rows.indexed.every(
        (row) => row.$2.cut
            ? goesOn(said[row.$1], flat(row.$2.label))
            : said[row.$1] == flat(row.$2.label),
      );
  final shown = theirs
      ? said
      : [for (final row in rows) row.cut ? '${row.label}…' : row.label];
  final cut = [
    for (final (i, row) in rows.indexed)
      if (row.cut) shown[i],
  ];
  return cut.toSet().length < cut.length ? null : shown;
}

/// Lays its scroll out at [most] of the room it is given, then again where [foldAt] puts the fold, in the same layout:
/// a card never shows a frame at a height it doesn't keep.
class _Fold extends SingleChildRenderObjectWidget {
  const _Fold({required this.most, required this.foldAt, super.child});

  final double Function(double free) most;
  final double Function(double most, double free) foldAt;

  @override
  _RenderFold createRenderObject(BuildContext context) =>
      _RenderFold(most, foldAt);

  @override
  void updateRenderObject(BuildContext context, _RenderFold renderObject) =>
      renderObject
        ..most = most
        ..foldAt = foldAt
        ..markNeedsLayout();
}

class _RenderFold extends RenderProxyBox {
  _RenderFold(this.most, this.foldAt);

  double Function(double free) most;
  double Function(double most, double free) foldAt;

  /// The room and the fold of the last layout. In the same room the scroll is laid out at that fold first, so that it
  /// is laid out once, at the height it keeps: a second height in between would move where it is scrolled to.
  double? _most, _fold;

  /// Its height is known only once its answers are laid out.
  @override
  Size computeDryLayout(BoxConstraints constraints) {
    assert(
      debugCannotComputeDryLayout(reason: 'the fold is placed by its answers'),
    );
    return Size.zero;
  }

  @override
  void performLayout() {
    final child = this.child!;
    final free = constraints.maxHeight, most = this.most(free);
    final first = most == _most ? _fold! : most;
    child.layout(constraints.copyWith(maxHeight: first), parentUsesSize: true);
    // Its answers are where they are only now: read inside a layout callback, as a LayoutBuilder reads its room.
    var fold = first;
    invokeLayoutCallback<BoxConstraints>((_) => fold = foldAt(most, free));
    if (fold != first) {
      child.layout(constraints.copyWith(maxHeight: fold), parentUsesSize: true);
    }
    _most = most;
    _fold = fold;
    size = constraints.constrain(child.size);
  }
}

/// The foot of a card that goes on: it fades to the card's ground, with a chevron on it. A tap on it is its own and no
/// answer's; a drag is the card's.
class _More extends StatelessWidget {
  const _More({required this.onTap});

  final VoidCallback onTap;

  static const height = AppSpace.l + AppIconSize.besideText;

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    return GestureDetector(
      behavior: HitTestBehavior.translucent,
      excludeFromSemantics: true,
      onTap: onTap,
      child: IgnorePointer(
        child: DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              // All ground by the chevron: no line runs through it.
              stops: const [0, .5],
              colors: [
                AppPalette.cardBg.withValues(alpha: 0),
                AppPalette.cardBg,
              ],
            ),
          ),
          child: Padding(
            padding: const EdgeInsets.only(top: AppSpace.l),
            child: Icon(
              LucideIcons.chevronDown,
              size: AppIconSize.besideText,
              color: AppPalette.textSecondary,
            ),
          ),
        ),
      ),
    );
  }
}
