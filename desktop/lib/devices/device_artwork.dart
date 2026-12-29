import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../shared/theme/app_theme.dart' as grid;
import '../widgets/desktop_chrome.dart';

/// The same product identity artwork is used by the native titlebar.
const kDeviceMarkAsset = 'assets/devices/harness-mark.png';

class DeviceMark extends StatelessWidget {
  const DeviceMark({super.key, this.size = 20, this.enabled = true});

  final double size;
  final bool enabled;

  @override
  Widget build(BuildContext context) => Opacity(
    opacity: enabled ? 1 : .45,
    child: Image.asset(
      kDeviceMarkAsset,
      width: size,
      height: size,
      cacheWidth: (size * MediaQuery.devicePixelRatioOf(context)).ceil(),
      fit: BoxFit.contain,
      filterQuality: FilterQuality.high,
      excludeFromSemantics: true,
    ),
  );
}

/// Bundled product photography, selected using the connected screen's shape.
/// A Max ([bar]) has no photograph, so its picture is drawn; [bar] wins over
/// [square], since a Max reports a screen that is not round too.
class DeviceArtwork extends StatelessWidget {
  const DeviceArtwork({
    super.key,
    this.desk = false,
    this.side = false,
    this.closeUp = false,
    this.square = false,
    this.bar = false,
  });
  final bool desk, side, closeUp, square, bar;

  @override
  Widget build(BuildContext context) => bar
      ? const _BarArtwork(key: Key('device-artwork-bar'))
      : ExcludeSemantics(
          child: ClipRect(
            child: Transform.scale(
              scale: closeUp && !square ? 1.85 : 1,
              alignment: const Alignment(-.22, .12),
              child: Image.asset(
                square
                    ? 'assets/devices/harness-square.png'
                    : 'assets/devices/harness-${desk
                          ? 'desk'
                          : side
                          ? 'side'
                          : 'front'}.webp',
                fit: BoxFit.cover,
                width: double.infinity,
                height: double.infinity,
                alignment: square
                    ? Alignment.center
                    : const Alignment(-.22, .12),
                filterQuality: FilterQuality.medium,
              ),
            ),
          ),
        );
}

/// The Harness Max: a near-black 4:1 bar (its 8.8" 1920x480 panel) with a thin
/// rim and a dark glass screen, centred on the window's field colour. No live
/// content: like the photographs, it pictures the hardware, not its display.
class _BarArtwork extends StatelessWidget {
  const _BarArtwork({super.key});

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    return ExcludeSemantics(
      child: CustomPaint(
        painter: _BarPainter(DesktopChrome.field),
        size: Size.infinite,
      ),
    );
  }
}

class _BarPainter extends CustomPainter {
  const _BarPainter(this.backdrop);
  final Color backdrop;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawRect(Offset.zero & size, Paint()..color = backdrop);
    // As wide as the photographs' devices read, and never taller than half the box.
    final width = math.min(size.width * .78, size.height * .5 * 4);
    final body = Rect.fromCenter(
      center: size.center(Offset.zero),
      width: width,
      height: width / 4,
    );
    final radius = body.height * .14;
    // The shadow it casts on the desk, as the photographs' devices do.
    canvas.drawOval(
      Rect.fromCenter(
        center: body.bottomCenter + Offset(0, body.height * .12),
        width: body.width * .92,
        height: body.height * .22,
      ),
      Paint()
        ..color = const Color(0x40000000)
        ..maskFilter = MaskFilter.blur(BlurStyle.normal, body.height * .12),
    );
    final shell = RRect.fromRectAndRadius(body, Radius.circular(radius));
    canvas.drawRRect(shell, Paint()..color = const Color(0xFF151517));
    canvas.drawRRect(
      shell.deflate(.5),
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1
        ..color = const Color(0xFF45464A),
    );
    final bezel = body.height * .09;
    final screen = RRect.fromRectAndRadius(
      body.deflate(bezel),
      Radius.circular(radius - bezel * .6),
    );
    canvas.drawRRect(
      screen,
      Paint()
        ..shader = const LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Color(0xFF23262C), Color(0xFF08090B), Color(0xFF0C0D10)],
          stops: [0, .55, 1],
        ).createShader(screen.outerRect),
    );
  }

  @override
  bool shouldRepaint(_BarPainter old) => old.backdrop != backdrop;
}
