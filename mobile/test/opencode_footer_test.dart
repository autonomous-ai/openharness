import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/terminal/opencode_footer.dart';
import 'package:xterm/xterm.dart';

Terminal _screen(String text) => Terminal(maxLines: 50)
  ..resize(60, 8)
  ..write(text.replaceAll('\n', '\r\n'));

void main() {
  test('names the model and variant OpenCode\'s footer says it runs', () {
    // As OpenCode 2.2 draws it on MSI, before anybody has written to it.
    expect(
      opencodeFooter(
        _screen(
          '  ┃\n  ┃  Build · Big Pickle OpenCode\n'
          '  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀\n  …/opencode…  shift+tab agents',
        ),
      ),
      (name: 'Big Pickle', effort: null),
    );
    // A variant after it, a provider that may be part of the name, a name a phone's width cut short.
    expect(
      opencodeFooter(
        _screen('  ┃  Build auto · Ox Alpha Free OpenCode Zen · high'),
      ),
      (name: 'Ox Alpha Free', effort: 'high'),
    );
    expect(opencodeFooter(_screen('  ┃  Plan · MiniMax M3 Vibe Gateway')), (
      name: 'MiniMax M3 Vibe Gateway',
      effort: null,
    ));
    expect(
      opencodeFooter(_screen('  ┃  Build · DeepSeek V4.1 Flash F… · high')),
      (name: 'DeepSeek V4.1 Flash F…', effort: 'high'),
    );
  });

  test(
    'reads each row to the computer\'s edge, where a narrower pane cut it',
    () {
      // A 28-column pane's rows on a wider screen: the name runs to its edge, and on past it.
      final cut = _screen('  ┃  Build · Big Pickle Open\nCode');
      expect(opencodeFooter(cut, cols: 28), isNull);
      expect(
        opencodeFooter(
          _screen('  ┃  Build auto · Ox Alpha F\nree OpenCode Zen · high'),
          cols: 28,
        ),
        isNull,
      );
      // An effort cut short is none; a padded path cut short leaves the name whole; a row short of the edge is read whole.
      expect(
        opencodeFooter(_screen('  ┃  Build · DeepSeek V4 · hig'), cols: 28),
        (name: 'DeepSeek V4', effort: null),
      );
      expect(
        opencodeFooter(
          _screen('  ┃  Build · Big Pickle OpenCode     ~/code/we'),
          cols: 45,
        ),
        (name: 'Big Pickle', effort: null),
      );
      expect(opencodeFooter(_screen('  ┃  Plan · Kimi OpenCode'), cols: 28), (
        name: 'Kimi',
        effort: null,
      ));
    },
  );

  test('none where no footer is on screen', () {
    expect(opencodeFooter(_screen('loading…')), isNull);
    expect(opencodeFooter(_screen('  ┃  Build ·')), isNull);
  });
}
