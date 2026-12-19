import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show Clipboard, ClipboardData;

import 'tty.dart';
import 'tty_controls.dart' show TtySize;
import 'voice_bar_line.dart' show voiceStatus;
import 'voice_input_controller.dart';
import 'voice_mic_fab.dart';

/// The words of a take as it is spoken: a small card just above the mic, as captions run (#5723,
/// direction A).
///
/// The terminal keeps the whole screen; the card holds the take's last three lines, the older ones
/// fading up and away, and a tap shows the whole take. Settled words are in the text colour; the
/// newest, which may still change, are faint with a dotted underline. Above them the take's clock
/// and the language it is heard in.
///
/// Shown from the mic's opening until the take's words are sent; a send that lands lifts it away
/// over [VoiceMicFab.sentHold], beside the mic's tick. A take that failed, was cut off or was
/// brought back stays on it, kept, with its buttons — Retry or Send, Copy, Delete — and one just
/// called off leaves Undo in its place while its line shows.
class VoiceCaptionsCard extends StatefulWidget {
  const VoiceCaptionsCard({super.key, required this.voice, this.sendTo});

  final VoiceInputController voice;

  /// Where Retry and Send send a kept take's words, asked at the tap, as the mic asks: the page's
  /// own send then, which knows its open question and whether the page is still there. Null, they
  /// do nothing.
  final Future<bool> Function(String text) Function()? sendTo;

  /// The card's corner radius, as the mockup draws it.
  static const double radius = 14;

  /// How many lines of words show before the oldest fade up.
  static const int lines = 3;

  /// Whether the card, or Undo in its place, is on screen for [voice] — what the line under it keeps
  /// its height for.
  static bool shows(VoiceInputController voice) =>
      _taking(voice) || voice.kept != null;

  static bool _taking(VoiceInputController voice) =>
      voice.status == VoiceInputStatus.starting ||
      voice.status == VoiceInputStatus.listening ||
      voice.status == VoiceInputStatus.transcribing ||
      voice.isSending;

  @override
  State<VoiceCaptionsCard> createState() => _VoiceCaptionsCardState();
}

/// What the card shows: a take's words, or the line that stands in for them before the first.
typedef _Shown = ({VoiceWords words, String placeholder, String language});

class _VoiceCaptionsCardState extends State<VoiceCaptionsCard>
    with SingleTickerProviderStateMixin {
  VoiceInputController get voice => widget.voice;

  /// Lifts the card away once a send lands: the words it last showed, fading up.
  late final AnimationController _leaving = AnimationController(
    vsync: this,
    duration: VoiceMicFab.sentHold,
  )..addStatusListener((_) => mounted ? setState(() {}) : null);

  /// Ticks the card's clocks — the take's, the second try's — while one runs.
  Timer? _clock;

  /// The whole take, tapped open.
  bool _expanded = false;

  /// Copy was just tapped: its label says so for a moment.
  Timer? _copied;

  bool _wasSending = false;
  _Shown? _last;

  @override
  void initState() {
    super.initState();
    voice.addListener(_onVoice);
    _follow();
  }

  @override
  void didUpdateWidget(VoiceCaptionsCard old) {
    super.didUpdateWidget(old);
    if (!identical(old.voice, widget.voice)) {
      old.voice.removeListener(_onVoice);
      widget.voice.addListener(_onVoice);
      _follow();
    }
  }

  @override
  void dispose() {
    voice.removeListener(_onVoice);
    _clock?.cancel();
    _copied?.cancel();
    _leaving.dispose();
    super.dispose();
  }

  bool get _taking => VoiceCaptionsCard._taking(voice);

  void _onVoice() {
    _follow();
    if (mounted) setState(() {});
  }

  _Shown _shownNow() => (
    words: voice.words,
    placeholder: voice.retrying
        ? 'transcribing ${_clockOf(voice.kept?.length ?? Duration.zero)}…'
        // Only while the take records: after the stop nobody is being heard, and the card's wait
        // line, if any, says what is going on.
        : voice.status != VoiceInputStatus.starting &&
              voice.status != VoiceInputStatus.listening
        ? ''
        : voice.heardVoice
        ? 'hearing you…'
        : 'listening…',
    language: voice.language,
  );

  /// Keeps the clock and the leaving card in step with the take.
  ///
  /// ⚠️ **What the card leaves with is taken here, at every change, not at the last frame drawn.**
  /// A take's final words and the send that lands can come in one frame, and the card then lifted
  /// away the words it last drew: the take's unsettled tail, not what was sent.
  void _follow() {
    if (_taking) _last = _shownNow();
    final ticking =
        voice.status == VoiceInputStatus.listening ||
        voice.status == VoiceInputStatus.transcribing;
    if (ticking && _clock == null) {
      _clock = Timer.periodic(
        const Duration(milliseconds: 500),
        (_) => mounted ? setState(() {}) : null,
      );
    } else if (!ticking) {
      _clock?.cancel();
      _clock = null;
    }
    // A send that landed: sending, then at rest with nothing held back and nothing to report —
    // the same reading the mic's tick makes (`VoiceMicFab._onChange`).
    if (_wasSending &&
        !voice.isSending &&
        voice.notice == null &&
        voice.transcript.isEmpty) {
      unawaited(_leaving.forward(from: 0));
    }
    if (voice.status == VoiceInputStatus.starting) {
      _expanded = false;
      _leaving.reset();
    }
    _wasSending = voice.isSending;
  }

  @override
  Widget build(BuildContext context) {
    final kept = voice.kept;
    if (!_taking && kept != null) {
      return kept.why == VoiceKeptWhy.cancelled
          ? Center(child: _pill('Undo', go: true, onTap: voice.undo))
          : _card(context, _keptShown(kept), kept: kept);
    }
    final leaving = _leaving.isAnimating;
    if (!_taking && !leaving) return const SizedBox.shrink();
    final shown = _taking ? _shownNow() : _last;
    if (shown == null) return const SizedBox.shrink();
    final card = _card(context, shown);
    if (!leaving) return card;
    return IgnorePointer(
      child: AnimatedBuilder(
        animation: _leaving,
        builder: (context, child) {
          final gone = Curves.easeOut.transform(_leaving.value);
          return Opacity(
            opacity: 1 - gone,
            child: Transform.translate(
              offset: Offset(0, -30 * gone),
              child: child,
            ),
          );
        },
        child: card,
      ),
    );
  }

  _Shown _keptShown(VoiceKept kept) => (
    words: (settled: kept.words, unsettled: ''),
    placeholder: '${_clockOf(kept.length)} of speech · kept on this phone',
    language: switch (kept.why) {
      VoiceKeptWhy.back => 'kept · not sent',
      _ when kept.words.isNotEmpty => 'heard so far',
      _ => voice.language,
    },
  );

  /// The one line inside the card, under the words, while a wait runs that the mic alone does not
  /// explain: the second transcriber (up to about 90 s), or a kept take transcribed again.
  String? get _waitLine {
    if (voice.tryingAgain) {
      return 'trying again · ${_clockOf(voice.waitedAgain)} · audio is kept';
    }
    return null;
  }

  Widget _card(BuildContext context, _Shown shown, {VoiceKept? kept}) {
    final tty = Tty.of(context);
    final words = shown.words;
    final settled = words.settled;
    final unsettled = words.unsettled;
    final wordStyle = tty.style(size: TtySize.row).copyWith(height: 1.4);
    final lineHeight = TtySize.row * 1.4;
    final empty = settled.isEmpty && unsettled.isEmpty;
    final span = empty
        ? TextSpan(
            text: shown.placeholder,
            style: wordStyle.copyWith(color: tty.faint),
          )
        : TextSpan(
            style: wordStyle,
            children: [
              if (settled.isNotEmpty) TextSpan(text: settled),
              if (settled.isNotEmpty && unsettled.isNotEmpty)
                const TextSpan(text: ' '),
              if (unsettled.isNotEmpty)
                TextSpan(
                  text: unsettled,
                  style: TextStyle(
                    color: tty.faint,
                    decoration: TextDecoration.underline,
                    decorationStyle: TextDecorationStyle.dotted,
                    decorationColor: tty.faint,
                  ),
                ),
            ],
          );
    final count = empty ? 0 : _wordCount('$settled $unsettled');
    final listening = voice.status == VoiceInputStatus.listening;
    final meta = tty.style(size: TtySize.meta, color: tty.faint);
    final wait = kept == null ? _waitLine : null;
    return LayoutBuilder(
      builder: (context, box) {
        const padding = EdgeInsets.fromLTRB(12, 9, 12, 10);
        final width = math.max(0.0, box.maxWidth - padding.horizontal - 2);
        final scaler = MediaQuery.textScalerOf(context);
        final painter = TextPainter(
          text: span,
          textDirection: Directionality.of(context),
          textScaler: scaler,
        )..layout(maxWidth: width);
        final height = painter.height;
        painter.dispose();
        // Three whole lines, and a fourth fading up into the card's top edge.
        final window = scaler.scale(lineHeight) * (VoiceCaptionsCard.lines + 1);
        final long = height > window + 0.5;
        final text = Text.rich(
          span,
          key: const ValueKey('voice-captions-words'),
        );
        final Widget body;
        if (_expanded && long) {
          body = ConstrainedBox(
            constraints: BoxConstraints(
              maxHeight: MediaQuery.sizeOf(context).height * 0.4,
            ),
            child: SingleChildScrollView(reverse: true, child: text),
          );
        } else if (long) {
          body = ShaderMask(
            blendMode: BlendMode.dstIn,
            shaderCallback: (rect) => LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: const [Colors.transparent, Colors.black],
              stops: [0, math.min(1, 30 / rect.height)],
            ).createShader(rect),
            child: SizedBox(
              height: window,
              child: ClipRect(
                child: OverflowBox(
                  alignment: Alignment.bottomLeft,
                  minHeight: 0,
                  maxHeight: double.infinity,
                  child: SizedBox(width: width, child: text),
                ),
              ),
            ),
          );
        } else if (empty && shown.placeholder.isEmpty) {
          body = const SizedBox.shrink();
        } else {
          body = SizedBox(width: double.infinity, child: text);
        }
        final Widget left = listening
            ? Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  ExcludeSemantics(
                    child: Text('●', style: meta.copyWith(color: tty.red)),
                  ),
                  Text(' ${_clockOf(voice.takeLength)}', style: meta),
                ],
              )
            : kept != null
            ? Text('take ${_clockOf(kept.length)}', style: meta)
            : const SizedBox.shrink();
        final card = DecoratedBox(
          decoration: BoxDecoration(
            color: Color.alphaBlend(
              tty.text.withValues(alpha: tty.isLight ? 0 : 0.03),
              tty.ground,
            ),
            borderRadius: BorderRadius.circular(VoiceCaptionsCard.radius),
            border: Border.all(
              color: Color.alphaBlend(
                tty.text.withValues(alpha: tty.isLight ? 0.18 : 0.14),
                tty.ground,
              ),
            ),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: tty.isLight ? 0.10 : 0.5),
                blurRadius: tty.isLight ? 20 : 24,
                offset: const Offset(0, 6),
              ),
            ],
          ),
          child: Padding(
            padding: padding,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    left,
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        long ? '$count words · tap for all' : shown.language,
                        key: const ValueKey('voice-captions-tag'),
                        style: meta,
                        textAlign: TextAlign.end,
                        maxLines: 1,
                        softWrap: false,
                        overflow: TextOverflow.fade,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 5),
                body,
                if (wait != null) ...[
                  const SizedBox(height: 6),
                  Semantics(
                    liveRegion: true,
                    child: Text(
                      wait,
                      key: const ValueKey('voice-captions-wait'),
                      style: meta.copyWith(color: tty.yellow),
                    ),
                  ),
                ],
                if (kept != null) _buttons(kept),
              ],
            ),
          ),
        );
        return Semantics(
          container: true,
          label: 'Heard',
          hint: long && !_expanded ? 'Tap for all' : null,
          child: GestureDetector(
            key: const ValueKey('voice-captions'),
            behavior: HitTestBehavior.opaque,
            onTap: long ? () => setState(() => _expanded = !_expanded) : null,
            child: card,
          ),
        );
      },
    );
  }

  /// A kept take's buttons, at the card's foot: Delete, Copy when words were heard, and Retry — or
  /// Send, for a take brought back with Undo, which never failed.
  Widget _buttons(VoiceKept kept) {
    final sendTo = widget.sendTo;
    final send = sendTo == null
        ? null
        : () => unawaited(voice.retryKept(sendTo()));
    // A wrap, not a row: at a large text size the three may not fit one line.
    return Padding(
      padding: const EdgeInsets.only(top: 4),
      child: SizedBox(
        width: double.infinity,
        child: Wrap(
          alignment: WrapAlignment.end,
          spacing: 8,
          children: [
            _pill('Delete', onTap: voice.deleteKept),
            if (kept.words.isNotEmpty)
              _pill(
                _copied == null ? 'Copy' : 'Copied',
                onTap: () => _copy(kept),
              ),
            _pill(
              kept.why == VoiceKeptWhy.back ? 'Send' : 'Retry',
              go: true,
              onTap: send,
            ),
          ],
        ),
      ),
    );
  }

  void _copy(VoiceKept kept) {
    unawaited(Clipboard.setData(ClipboardData(text: kept.words)));
    _copied?.cancel();
    setState(() {
      _copied = Timer(const Duration(milliseconds: 1500), () {
        if (mounted) setState(() => _copied = null);
      });
    });
  }

  /// One of the card's buttons: a capsule, the terminal's green for the one that goes on, drawn 30
  /// tall in a 44-point target.
  Widget _pill(String label, {bool go = false, VoidCallback? onTap}) {
    final tty = Tty.of(context);
    return Semantics(
      button: true,
      enabled: onTap != null,
      label: label,
      excludeSemantics: true,
      child: GestureDetector(
        key: ValueKey('voice-captions-$label'),
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 7),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 6),
            decoration: BoxDecoration(
              color: go ? tty.green : tty.ground,
              border: Border.all(color: go ? tty.green : tty.dim),
              borderRadius: BorderRadius.circular(999),
            ),
            child: Text(
              label,
              style: tty.style(
                size: TtySize.meta,
                color: go ? tty.onFill(Colors.black) : tty.text,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

int _wordCount(String text) =>
    text.trim().split(RegExp(r'\s+')).where((word) => word.isNotEmpty).length;

String _clockOf(Duration length) =>
    '${length.inMinutes}:${(length.inSeconds % 60).toString().padLeft(2, '0')}';

/// The voice's one status line on a page that has no line of its own above its mic — the new-agent
/// page's field, Chat's composer: what [voiceStatus] says on the terminal page, said the same way,
/// and announced when it changes.
class VoiceStatusText extends StatelessWidget {
  const VoiceStatusText({super.key, required this.voice});

  final VoiceInputController voice;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: voice,
    builder: (context, _) {
      final tty = Tty.of(context);
      final said = voiceStatus(voice, tty);
      if (said == null) return const SizedBox.shrink();
      return Semantics(
        liveRegion: true,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 6),
          child: Text(
            said.text,
            key: const ValueKey('voice-status'),
            textAlign: TextAlign.center,
            maxLines: 2,
            style: tty.style(size: TtySize.meta, color: said.color),
          ),
        ),
      );
    },
  );
}

/// The captions card and the voice's line under it, for a mic with no line of its own above it:
/// the new-agent page's field, Chat's composer. The terminal page stands the card on its own line.
class VoiceCaptions extends StatelessWidget {
  const VoiceCaptions({super.key, required this.voice, this.sendTo});

  final VoiceInputController voice;
  final Future<bool> Function(String text) Function()? sendTo;

  @override
  Widget build(BuildContext context) => Column(
    mainAxisSize: MainAxisSize.min,
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      VoiceCaptionsCard(voice: voice, sendTo: sendTo),
      VoiceStatusText(voice: voice),
    ],
  );
}
