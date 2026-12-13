#!/usr/bin/env python3
"""The log rule in the source: every log line is fixed words and numbers (run: python3 -I test/test_log_words.py).

M2 writes the Eye's log lines into the devices log as they come, so a line must never carry a name, a lab, an engine,
a show text, an ask id or a byte of an image or sound. A line's words are its format's, so the check is on the calls
under main/: no ESP_LOG*, printf, ets_printf, esp_rom_printf or eye_link_log call formats a string or a character
(%s, %.*s, %c), none passes a variable named agent, lab, engine, text or ask, and none dumps a buffer (ESP_LOG_BUFFER*).
The machine's own lines are held to `^eye [a-z]+( [a-z0-9_=-]+)*$` by test_eye_machine.c.
"""
import re
import sys
import tempfile
import unittest
from pathlib import Path

MAIN = Path(__file__).resolve().parents[1] / 'main'

CALL = re.compile(r'\b(ESP_(?:EARLY_|DRAM_)?LOG\w*|printf|ets_printf|esp_rom_printf|eye_link_log)\s*\(')
# A conversion that writes text or a character: %s, %-12s, %.*s, %ls, %c. "%%" is a percent sign, not a conversion.
TEXT_CONVERSION = re.compile(r'%[-+ #0]*(?:\d+|\*)?(?:\.(?:\d+|\*))?(?:hh|h|ll|l|j|z|t|L)?[sc]')
NAMES = re.compile(r'(?<![A-Za-z0-9_])(agent|lab|engine|text|ask)(?![A-Za-z0-9_])')
STRING = re.compile(r'"(?:\\.|[^"\\\n])*"')

# The one call that may pass one of those names: the machine's LOG action, whose `text` is a line the machine wrote
# and test_eye_machine.c holds to the pattern above. Pinned to its file and its exact text, so no other call borrows it.
ALLOWED = {('app/eye_app.c', 'eye_link_log(a->text)')}


def strip_comments(src):
    """The source with each comment blanked to spaces (newlines kept), so offsets and line numbers still hold."""
    out, i, n = [], 0, len(src)
    while i < n:
        c = src[i]
        if c in '"\'':
            j = i + 1
            while j < n and src[j] != c and src[j] != '\n':
                j += 2 if src[j] == '\\' else 1
            out.append(src[i:j + 1])
            i = j + 1
        elif src.startswith('//', i):
            j = src.find('\n', i)
            j = n if j < 0 else j
            out.append(' ' * (j - i))
            i = j
        elif src.startswith('/*', i):
            j = src.find('*/', i + 2)
            j = n if j < 0 else j + 2
            out.append(re.sub(r'[^\n]', ' ', src[i:j]))
            i = j
        else:
            out.append(c)
            i += 1
    return ''.join(out)


def call_args(code, start):
    """The text between the parenthesis at `start` and its match, and the offset past the match."""
    depth, i, n = 0, start, len(code)
    while i < n:
        c = code[i]
        if c in '"\'':
            j = i + 1
            while j < n and code[j] != c:
                j += 2 if code[j] == '\\' else 1
            i = j + 1
            continue
        if c in '([{':
            depth += 1
        elif c in ')]}':
            depth -= 1
            if depth == 0:
                return code[start + 1:i], i + 1
        i += 1
    return code[start + 1:], n


def check_source(rel, src):
    """The problems in one file, as `rel:line: what` lines."""
    code = strip_comments(src)
    problems = []
    for m in CALL.finditer(code):
        name = m.group(1)
        args, end = call_args(code, m.end() - 1)
        line = code.count('\n', 0, m.start()) + 1
        where = f'{rel}:{line}: {name}'
        call = re.sub(r'\s+', '', code[m.start():end])
        if name.startswith('ESP_LOG_BUFFER') or name.startswith('ESP_EARLY_LOG_BUFFER'):
            problems.append(f'{where} dumps a buffer')
            continue
        literals = ''.join(s[1:-1] for s in STRING.findall(args)).replace('%%', '')
        if TEXT_CONVERSION.search(literals):
            problems.append(f'{where} formats text or a character (%s, %.*s, %c)')
        named = NAMES.search(STRING.sub('""', args))
        if named and (rel, call) not in ALLOWED:
            problems.append(f'{where} passes `{named.group(1)}`')
    return problems


def check(root):
    problems = []
    for path in sorted(root.rglob('*.[ch]')):
        problems += check_source(path.relative_to(root).as_posix(), path.read_text(encoding='utf-8'))
    return problems


class LogWords(unittest.TestCase):
    def test_tree_passes(self):
        self.assertEqual(check(MAIN), [])

    def planted(self, rel, src):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(src, encoding='utf-8')
            return check(Path(tmp))

    def assertCaught(self, src, needle, rel='bad/bad.c'):
        problems = self.planted(rel, src)
        self.assertEqual(len(problems), 1, problems)
        self.assertIn(needle, problems[0])
        self.assertTrue(problems[0].startswith(rel + ':'), problems)

    def test_text_conversions_fail(self):
        for fmt in ('%s', '%.*s', '%c', '%-12s', '%ls', '%10.4s'):
            with self.subTest(fmt=fmt):
                self.assertCaught(f'void f(void) {{ ESP_LOGI(TAG, "eye x {fmt}", v); }}\n', 'formats text')

    def test_every_log_call_is_checked(self):
        for call in ('ESP_LOGE(TAG, ', 'ESP_LOGW(TAG, ', 'ESP_LOGD(TAG, ', 'ESP_LOGV(TAG, ', 'ESP_EARLY_LOGI(TAG, ',
                     'ESP_DRAM_LOGE(TAG, ', 'printf(', 'ets_printf(', 'esp_rom_printf(', 'eye_link_log('):
            with self.subTest(call=call):
                self.assertCaught(f'void f(void) {{ {call}"eye x %s", v); }}\n', 'formats text')

    def test_names_fail(self):
        for arg in ('agent', 'm->lab', 'in.engine', 'a->text', 'ev->u.msg.ask'):
            with self.subTest(arg=arg):
                self.assertCaught(f'void f(void) {{ ESP_LOGI(TAG, "eye x n=%d", {arg}[0]); }}\n', 'passes')

    def test_split_format_fails(self):
        # A format over lines, in pieces around PRIu32, is read whole.
        self.assertCaught('void f(void)\n{\n    ESP_LOGI(TAG, "eye x n=%" PRIu32\n'
                          '             " who=%s", n, who);\n}\n', 'formats text')

    def test_line_number(self):
        problems = self.planted('a.c', '\n\n\nvoid f(void) { printf("%c", c); }\n')
        self.assertEqual(len(problems), 1, problems)
        self.assertTrue(problems[0].startswith('a.c:4: printf'), problems)

    def test_buffer_dump_fails(self):
        self.assertCaught('void f(void) { ESP_LOG_BUFFER_HEX(TAG, buf, n); }\n', 'dumps a buffer')

    def test_header_checked(self):
        self.assertCaught('#define LOGX(x) ESP_LOGI(TAG, "eye %s", x)\n', 'formats text', rel='bad/bad.h')

    def test_the_allowed_call_only_in_its_file(self):
        self.assertEqual(self.planted('app/eye_app.c', 'void f(void) { eye_link_log(a->text); }\n'), [])
        self.assertCaught('void f(void) { eye_link_log(a->text); }\n', 'passes `text`', rel='app/other.c')
        self.assertCaught('void f(void) { eye_link_log(m->agent); }\n', 'passes `agent`', rel='app/eye_app.c')

    def test_fixed_lines_pass(self):
        src = ('#define fail(what, err) ESP_LOGE(TAG, "eye store fail " what " err=%d", (int)(err))\n'
               'void f(void)\n{\n'
               '    ESP_LOGW(TAG, "eye mic lost %u", (unsigned)lost);\n'
               '    ESP_LOGI(TAG, "eye x n=%" PRIu32 " pct=100%%s", n);\n'   # "%%s" is a percent sign and an s
               '    snprintf(line, sizeof line, "eye %s", word);\n'          # not a log call
               '    // ESP_LOGI(TAG, "eye %s", agent);\n'
               '    /* printf("%s", text); */\n'
               '    ESP_LOGI(TAG, "eye agent text ask lab engine");\n'       # words in the format are fixed words
               '    s_ask_count++; ESP_LOGI(TAG, "eye n=%d", s_ask_count);\n'
               '    esp_log_level_set("sscma_client", ESP_LOG_NONE);\n'
               '}\n')
        self.assertEqual(self.planted('ok.c', src), [])


if __name__ == '__main__':
    sys.exit(unittest.main())
