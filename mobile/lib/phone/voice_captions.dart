import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';

import 'tty.dart';
import 'tty_controls.dart' show TtySize;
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
/// over [VoiceMicFab.sentHold], beside the mic's tick.
class VoiceCaptionsCard extends StatefulWidget {
  const VoiceCaptionsCard({super.key, required this.voice});

  final VoiceInputController voice;

  /// The card's corner radius and its inner margins, as the mockup draws them.
  static const double radius = 14;

  /// How many lines of words show before the oldest fade up.
  static const int lines = 3;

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

  /// Ticks the take's clock while it is recorded.
  Timer? _clock;

  /// The whole take, tapped open.
  bool _expanded = false;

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
    _leaving.dispose();
    super.dispose();
  }

  bool get _live =>
      voice.status == VoiceInputStatus.starting ||
      voice.status == VoiceInputStatus.listening ||
      voice.status == VoiceInputStatus.transcribing ||
      voice.isSending;

  void _onVoice() {
    _follow();
    if (mounted) setState(() {});
  }

  _Shown _shownNow() => (
    words: voice.words,
    placeholder: voice.heardVoice ? 'hearing you…' : 'listening…',
    language: voice.language,
  );

  /// Keeps the clock and the leaving card in step with the take.
  ///
  /// ⚠️ **What the card leaves with is taken here, at every change, not at the last frame drawn.**
  /// A take's final words and the send that lands can come in one frame, and the card then lifted
  /// away the words it last drew: the take's unsettled tail, not what was sent.
  void _follow() {
    if (_live) _last = _shownNow();
    final listening = voice.status == VoiceInputStatus.listening;
    if (listening && _clock == null) {
      _clock = Timer.periodic(
        const Duration(milliseconds: 500),
        (_) => mounted ? setState(() {}) : null,
      );
    } else if (!listening) {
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
    final leaving = _leaving.isAnimating;
    if (!_live && !leaving) return const SizedBox.shrink();
    final shown = _live ? _shownNow() : _last;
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

  Widget _card(BuildContext context, _Shown shown) {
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
    return LayoutBuilder(
      builder: (context, box) {
        const padding = EdgeInsets.fromLTRB(12, 9, 12, 10);
        final width = math.max(0.0, box.maxWidth - padding.horizontal - 2);
        final painter = TextPainter(
          text: span,
          textDirection: Directionality.of(context),
          textScaler: MediaQuery.textScalerOf(context),
        )..layout(maxWidth: width);
        final height = painter.height;
        painter.dispose();
        // Three whole lines, and a fourth fading up into the card's top edge.
        final window = lineHeight * (VoiceCaptionsCard.lines + 1);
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
        } else {
          body = SizedBox(width: double.infinity, child: text);
        }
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
                    if (listening) ...[
                      Text('●', style: meta.copyWith(color: tty.red)),
                      Text(' ${_clockOf(voice.takeLength)}', style: meta),
                    ],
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
}

int _wordCount(String text) =>
    text.trim().split(RegExp(r'\s+')).where((word) => word.isNotEmpty).length;

String _clockOf(Duration length) =>
    '${length.inMinutes}:${(length.inSeconds % 60).toString().padLeft(2, '0')}';
