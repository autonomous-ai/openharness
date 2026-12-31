#!/usr/bin/env python3
"""Chief on the round dial, through chief_sim: the Pro's own files at this glass, by touch, clock and picture.
usage: test_chief_sim.py <chief_sim>"""
import json
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SIM = sys.argv.pop(1)
SIDE, MIDDLE = 466, 233
NIGHT = (0, 4, 8)   # 0x03060B as the glass has it


class Dial:
    def __init__(self, ready=True):
        self.sim = subprocess.Popen([SIM], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self('link 1')
        if ready:
            self('chief 1')

    def __call__(self, line):
        """One command; what the dial shows after it, and what it asked of the app meanwhile."""
        self.sim.stdin.write(line + '\n')
        self.sim.stdin.flush()
        told = self.sim.stdout.readline()
        assert told, f'the sim died of: {line}'
        self.now = json.loads(told)
        return self.now

    def tap(self, x=MIDDLE, y=MIDDLE):
        self('wait 1000')   # else it is the second of two quick ones
        self(f'down {x} {y}')
        self('wait 40')
        return self(f'up {x} {y}')

    def stroke(self, x0, y0, x1, y1):
        self(f'down {x0} {y0}')
        for i in range(1, 6):
            self('wait 16')
            self(f'move {x0 + (x1 - x0) * i // 5} {y0 + (y1 - y0) * i // 5}')
        return self(f'up {x1} {y1}')

    def picture(self):
        with tempfile.TemporaryDirectory() as d:
            self(f'picture {d}/p.ppm')
            data = (Path(d) / 'p.ppm').read_bytes()
        head = b'P6\n466 466\n255\n'
        assert data.startswith(head) and len(data) == len(head) + 3 * SIDE * SIDE
        px = data[len(head):]
        return [tuple(px[i:i + 3]) for i in range(0, len(px), 3)]

    def close(self):
        self.sim.stdin.close()
        self.sim.stdout.close()
        return self.sim.wait(10)


def ink(rgb):
    """0xRRGGBB as the glass has it."""
    return rgb >> 19 << 11 | (rgb >> 10 & 63) << 5 | rgb >> 3 & 31


def lines(now, *inks):
    """The words on the glass from the top down, all or those in these inks."""
    return [w['text'] for w in sorted(now['words'], key=lambda w: (w['y'], w['x'])) if not inks or w['ink'] in map(ink, inks)]


def said(now):
    return [(a['fx'], a['agent'], a['row']) for a in now['asked']]


class Glass(unittest.TestCase):
    def setUp(self):
        self.dials = []

    def tearDown(self):
        for d in self.dials:
            self.assertEqual(d.close(), 0)

    def dial(self, **how):
        self.dials.append(Dial(**how))
        return self.dials[-1]


class Chief(Glass):
    def test_the_picture_is_round(self):
        px = self.dial().picture()
        for y in range(SIDE):
            for x in range(SIDE):
                out = (2 * x + 1 - SIDE) ** 2 + (2 * y + 1 - SIDE) ** 2 > SIDE ** 2
                if out:
                    self.assertEqual(px[y * SIDE + x], (0, 0, 0))
        self.assertEqual(px[MIDDLE * SIDE + 2], NIGHT)

    def test_the_panel_has_the_high_byte_first(self):
        # 0x03060B is 0x0021 on the glass: the Pro's panel has 21 00 for it, this one 00 21.
        self.assertEqual(self.dial()('wait 0')['corner'], '0021')

    def test_the_light(self):
        d = self.dial()
        self.assertEqual(d.now['screen'], 'chief')
        rest = d.picture()
        self.assertGreater(sum(p != NIGHT and p != (0, 0, 0) for p in rest), 5000)
        self.assertEqual(said(d.tap()), [('chief', '', 'talk'), ('voice.begin', '@chief', '')])
        self.assertEqual(d.now['screen'], 'listen')
        d('hears 80')
        d('wait 500')
        self.assertGreater(sum(map(sum, d.picture())), 2 * sum(map(sum, rest)))   # it is bright while they talk
        self.assertEqual(said(d('said')), [('voice.end', '@chief', '')])
        d('wait 500')
        d('speaks 60')
        self.assertEqual(said(d.tap()), [('chief', '', 'stop')])

    def test_nobody_there(self):
        d = self.dial(ready=False)
        self.assertEqual(d.now['screen'], 'off')
        self.assertEqual(said(d.tap()), [])
        self.assertEqual(d.now['screen'], 'off')

    def test_the_light_goes_when_chief_does(self):
        d = self.dial()
        d.tap()
        self.assertEqual(d('chief 0')['screen'], 'off')

    def test_three_screens_side_by_side(self):
        d = self.dial()
        self.assertEqual(d.stroke(380, MIDDLE, 120, MIDDLE)['screen'], 'live')
        d('wait 1000')
        self.assertEqual(d.stroke(120, MIDDLE, 380, MIDDLE)['screen'], 'chief')
        d('wait 1000')
        self.assertEqual(d.stroke(120, MIDDLE, 380, MIDDLE)['screen'], 'decisions')
        d('wait 1000')
        self.assertEqual(d('press')['screen'], 'listen')

    def test_live_goes_page_by_page(self):
        d = self.dial()
        d('apps harness:Harness:13')
        d('agents ' + ' '.join(f'a{i:02}:claude:harness' for i in range(13)))
        d.stroke(380, MIDDLE, 120, MIDDLE)
        d('wait 1000')
        seen = []
        for _ in range(4):
            seen.append(d.now['page'])
            d.stroke(MIDDLE, 330, MIDDLE, 180)
            d('wait 1000')
        self.assertEqual(seen, [0, 1, 2, 2])
        self.assertEqual(d('news a00 a05')['news'], 2)

    def test_decisions_one_by_one(self):
        d = self.dial()
        d.stroke(120, MIDDLE, 380, MIDDLE)
        d('wait 1000')
        d('decisions advice d1|Which database|backend|codex|Postgres|0;d2|The price|website|muse||1')
        d('wait 1000')
        self.assertEqual((d.now['decisions'], d.now['decision']), (2, 0))
        d.stroke(MIDDLE, 330, MIDDLE, 180)
        d('wait 1000')
        self.assertEqual(d.now['decision'], 1)


WHITE, GREY, BLUE, AMBER, GREEN, LIGHT = 0xF2F7FF, 0x9EADBD, 0x8FD9EE, 0xFFBD7C, 0x7DE6B0, 0x88E7FF
DATABASE = 'd1|Which database|backend|codex|Take Postgres|0|9'
PRICE = 'd2|The price in Europe|by 18:00 \u00b7 website|muse||1|60'
# As long as the cable allows: 48 bytes of a topic and of whose it is, 80 of what they would choose.
LONGEST = {
    'plain': ('Move the customer orders table to the new server', 'customer-orders-service-and-its-nightly-backups', 'Yes, tonight after the last backup is done, and keep the old one for seven days'),
    'accents': ('Chuyển bảng đơn hàng sang máy mới?', 'dịch vụ đơn hàng và sao lưu đêm', 'Có, tối nay sau bản sao lưu cuối, giữ bản cũ thêm bảy ngày'),
    'wide': ('W' * 48, 'M' * 48, 'W' * 80),
    'wide words': ('WWWW ' * 9, 'MMMM ' * 9, 'WWWWWWW ' * 10),
    'signs': ('devices/harness-device/firmware/main/chief_dec.c', 'local/round-screens', 'devices/harness-pro/firmware/main/pod/home/ph_decisions.c and nothing else'),
}


assert all(len(t.encode()) <= 48 and len(a.encode()) <= 48 and len(p.encode()) <= 80 for t, a, p in LONGEST.values())


class Button(Glass):
    """The side button: a press talks to Chief from any screen, and a hold darkens the glass."""
    TALK, OVER = [('chief', '', 'talk'), ('voice.begin', '@chief', '')], [('voice.abort', '@chief', ''), ('chief', 'tap', 'over')]

    def test_a_press_talks_at_once_from_any_screen(self):
        for x0, x1, tells in ((0, 0, []), (380, 120, [('chief', 'light', 'screen')]), (120, 380, [('chief', 'light', 'screen')])):
            d = self.dial()
            if x0:
                self.assertNotEqual(d.stroke(x0, MIDDLE, x1, MIDDLE)['screen'], 'chief')
            d('wait 1000')
            self.assertEqual([a for a in said(d('press')) if a[2] != 'seen'], tells + self.TALK)   # not at the release
            self.assertEqual(d.now['screen'], 'listen')
            d('wait 200')
            self.assertEqual((said(d('release')), d.now['screen']), ([], 'listen'))
            d('wait 1000')
            self.assertEqual((said(d('press')), d.now['screen']), (self.OVER, 'chief'))   # as a tap: nobody was heard

    def test_it_is_a_tap_on_the_light(self):
        d = self.dial()
        for each in ('press', 'release'):
            d(each)
        d('hears 80')
        d('wait 1000')
        self.assertEqual(said(d('press')), [('chief', 'tap', 'last'), ('voice.end', '@chief', '')])
        d = self.dial()
        d.tap()
        d('said')
        d('speaks 60')
        d('wait 1000')
        self.assertEqual(said(d('press')), [('chief', '', 'stop')])

    def test_held_it_sends_nothing(self):
        d = self.dial()
        d('press')
        d('hears 80')
        self.assertEqual((said(d('wait 799')), d.now['screen']), ([], 'listen'))
        self.assertEqual((said(d('wait 1')), d.now['screen']), (self.OVER, 'chief'))
        d('wait 1000')
        self.assertEqual(said(d('release')), [])

    def test_nobody_there(self):
        d = self.dial(ready=False)
        d.stroke(380, MIDDLE, 120, MIDDLE)
        d('wait 1000')
        self.assertEqual((said(d('press')), d.now['screen']), ([], 'off'))
        d('release')
        d('chief 1')
        self.assertEqual([a for a in said(d('wait 1000')) if a[0].startswith('voice')], [])


class Decisions(Glass):
    def screen(self, listed='', mode='advice', **how):
        d = self.dial(**how)
        d.stroke(120, MIDDLE, 380, MIDDLE)
        d('wait 1000')
        d(f'decisions {mode} {listed}')
        d('wait 1000')
        self.assertEqual(d.now['screen'], 'decisions')
        return d

    def test_one_fills_the_glass(self):
        d = self.screen(f'{DATABASE};{PRICE}')
        self.assertEqual(lines(d.now), ['Decisions', 'backend \u00b7 ', '9m', 'Which database', 'Take Postgres', 'Advice'])
        self.assertEqual(lines(d.now, BLUE), ['Take Postgres'])
        self.assertEqual([(h['id'], h['x'], h['y'], h['w'], h['h']) for h in d.now['hits'] if h['id']], [('d1', 0, 0, SIDE, SIDE)])
        d.stroke(MIDDLE, 330, MIDDLE, 180)
        d('wait 1000')
        self.assertEqual(lines(d.now), ['Decisions', 'website \u00b7 ', 'by 18:00', 'The price', 'in Europe', 'Advice'])
        self.assertEqual(lines(d.now, AMBER), ['by 18:00'])
        d.stroke(MIDDLE, 180, MIDDLE, 330)
        d('wait 1000')
        self.assertIn('Which database', lines(d.now))

    def test_words_stand_in_the_middle(self):
        words = self.screen(DATABASE).now['words']
        self.assertEqual(len(words), 6)
        for w in words:
            if w['text'] not in ('backend \u00b7 ', '9m'):   # a logo stands before them
                self.assertAlmostEqual(w['x'] + w['w'] / 2, MIDDLE, delta=3, msg=w['text'])

    def test_a_tap_has_chief_speak_of_it(self):
        d = self.screen(DATABASE)
        self.assertEqual(said(d.tap()), [('chief', 'd1', 'next')])
        self.assertEqual(d.now['screen'], 'chief')

    def test_the_mode(self):
        d = self.screen(DATABASE)
        for name, word, pick in (('auto', 'Auto', True), ('ask', 'Ask', False), ('advice', 'Advice', True)):
            self.assertEqual(said(d.tap(MIDDLE, 420)), [('chief', name, 'mode')])
            self.assertEqual((lines(d.now)[-1], 'Take Postgres' in lines(d.now)), (word, pick))
            self.assertEqual(d.now['screen'], 'decisions')
        self.assertEqual(lines(self.screen(DATABASE, 'auto').now, LIGHT), ['Auto'])

    def test_a_settled_one_is_green_and_goes(self):
        d = self.screen(f'{DATABASE};{PRICE}')
        d('green d1')
        self.assertEqual(lines(d.now, GREEN), ['backend \u00b7 ', '9m', 'Which database'])
        self.assertNotIn('Take Postgres', lines(d.now))   # they may have settled it otherwise
        self.assertEqual(said(d.tap()), [])
        d('wait 1500')
        self.assertIn('in Europe', lines(d.now))
        d('green d2')
        d('wait 1500')
        self.assertEqual(lines(d.now), ['Decisions', 'Well done', 'No outstanding decisions', 'Advice'])

    def test_nothing_waits(self):
        self.assertEqual(lines(self.screen().now), ['Decisions', 'Well done', 'No outstanding decisions', 'Advice'])

    def test_without_chief(self):
        self.assertEqual(lines(self.screen(DATABASE, ready=False).now, WHITE), ['Decisions'])   # what waits is grey
        d = self.dial(ready=False)
        d.stroke(120, MIDDLE, 380, MIDDLE)
        self.assertEqual(lines(d('wait 1000')), ['Decisions'])   # and nothing says that all is done
        self.assertEqual(said(self.screen(DATABASE, ready=False).tap()), [])

    def test_the_longest_words_stay_on_the_round(self):
        for what, (topic, agent, pick) in LONGEST.items():
            for urgent in 0, 1:
                with self.subTest(what, urgent=urgent):
                    whose = f'by 18:00 \u00b7 {agent}' if urgent else agent
                    d = self.screen(f'd1|{topic}|{whose}|claude|{pick}|{urgent}|9;{PRICE}')
                    self.assertEqual(d.now['outside'], 0)
                    top, *card, mode = sorted(d.now['words'], key=lambda w: w['y'])
                    self.assertEqual((top['text'], mode['text']), ('Decisions', 'Advice'))
                    px = d.picture()
                    for y in (72, 73, 74, 394, 395, 396):   # clear of the title and of the mode
                        self.assertEqual({px[y * SIDE + x] for x in range(MIDDLE - 100, MIDDLE + 100)}, {NIGHT}, y)
                    if what in ('plain', 'accents'):   # and all of them are there
                        shown = lines(d.now)
                        self.assertIn(topic, ' '.join(shown))
                        self.assertIn(pick, ' '.join(shown))
                    self.assertFalse([w for w in lines(d.now) if w.endswith('...')])

    def test_a_dot_for_each(self):
        def lit(d):
            px = d.picture()
            return [y for y in range(120, 346) if sum(px[y * SIDE + x][0] > 200 for x in range(430, 460)) >= 8]
        d = self.screen(DATABASE)
        self.assertEqual(lit(d), [])   # with one there is nothing to choose
        d = self.screen(';'.join(f'd{i}|Topic {i}|a|claude||0' for i in range(3)))
        first = lit(d)
        self.assertTrue(first and max(first) < MIDDLE, first)
        d.stroke(MIDDLE, 330, MIDDLE, 180)
        d('wait 1000')
        self.assertTrue(min(lit(d)) < MIDDLE < max(lit(d)))
        d = self.screen(';'.join(f'd{i:02}|Topic {i}|a|claude||0' for i in range(49)))
        for at in range(49):
            self.assertEqual((d.now['decision'], d.now['outside'], len(lit(d)) > 0), (at, 0, True))
            d.stroke(MIDDLE, 330, MIDDLE, 180)
            d('wait 1000')


NAMES = {'harness': 'Tim', 'vscode': 'VS Code', 'codex': 'ChatGPT', 'claude': 'Claude', 'cursor': 'Cursor', 'terminal': 'Terminal'}
MANY = ('harness orca herdr rex zellij tmux kitty wezterm iterm terminal-app ghostty cmux vscode cursor warp claude').split()   # as many as the cable has
NEWS = 0x3FCB86


class Apps(Glass):
    def live(self, ids, front='', names=NAMES):
        d = self.dial()
        d(f'front {front}')
        d('apps ' + ' '.join(f'{i}:{names.get(i, i).replace(" ", "_")}:1' for i in ids))
        d('agents ' + ' '.join(f'{i}-agent:claude:{i}' for i in ids))
        d.stroke(380, MIDDLE, 120, MIDDLE)
        d('wait 1000')
        self.assertEqual(d.now['screen'], 'live')
        return d

    def place(self, d, name):
        """The middle of what a finger hits for that app."""
        w = next(w for w in d.now['words'] if w['text'] == name)
        return w['x'] + w['w'] // 2, w['y'] - 30

    def test_the_middle_is_the_app_in_front(self):
        d = self.live(NAMES, 'vscode')
        self.assertEqual(lines(d.now), ['VS Code'])
        self.assertEqual((d('front claude')['app'], lines(d.now)), ('claude', ['Claude']))
        d = self.live(NAMES)   # nothing known is in front: our own
        self.assertEqual(lines(d.now), ['Tim'])

    def test_a_tap_has_the_others_stand_round_it(self):
        d = self.live(NAMES, 'codex')
        d.tap()
        self.assertEqual(sorted(lines(d.now)), sorted(NAMES.values()))
        self.assertEqual(lines(d.now, LIGHT), ['ChatGPT'])   # where they are
        self.assertEqual(d.now['outside'], 0)
        for name in NAMES.values():
            x, y = self.place(d, name)
            self.assertLess((x - MIDDLE) ** 2 + (y - MIDDLE) ** 2, 160 ** 2)

    def test_they_pick_one_and_it_stays(self):
        d = self.live(NAMES, 'codex')
        d.tap()
        d.tap(*self.place(d, 'Cursor'))
        self.assertEqual((d.now['app'], lines(d.now), said(d.now)), ('cursor', ['Cursor'], []))   # the computer is asked for nothing
        d('front codex')   # told again, and still in front
        self.assertEqual(d.now['app'], 'cursor')
        self.assertEqual(d('front vscode')['app'], 'vscode')   # they went on to another

    def test_they_stay(self):
        d = self.live(NAMES, 'codex')
        for x, y in ((MIDDLE, MIDDLE), (60, 120)):   # the app they are in, or the dark
            d.tap()
            self.assertEqual(len(lines(d.now)), 6)
            d.tap(x, y)
            self.assertEqual((d.now['app'], lines(d.now)), ('codex', ['ChatGPT']))

    def test_a_swipe_and_the_button_leave_it(self):
        d = self.live(NAMES, 'codex')
        d.tap()
        d('wait 1000')
        d.stroke(120, MIDDLE, 380, MIDDLE)
        self.assertEqual((d.now['screen'], lines(d.now)), ('live', ['ChatGPT']))
        d.tap()
        self.assertEqual(d('press')['screen'], 'listen')
        d('release')
        d('wait 1000')
        d.stroke(380, MIDDLE, 120, MIDDLE)
        self.assertEqual(lines(d.now), ['ChatGPT'])

    def test_who_taps_twice_by_habit_opens_it_once(self):
        d = self.live(NAMES, 'codex')
        d.tap()
        d('wait 150')
        d(f'down {MIDDLE} {MIDDLE}')
        d('wait 40')
        d(f'up {MIDDLE} {MIDDLE}')
        self.assertEqual(len(lines(d.now)), 6)

    def test_nothing_moves_as_they_choose(self):
        d = self.live(NAMES, 'codex')
        d.tap()
        before = d.now['words']
        self.assertEqual(d('front claude')['words'], before)
        d.tap()
        self.assertEqual(d.now['app'], 'claude')   # they stayed, and it goes on following
        d.tap()
        d('front cursor')
        d.tap(*self.place(d, 'VS Code'))
        self.assertEqual(d.now['app'], 'vscode')   # what they picked comes before what went to the front meanwhile

    def test_an_app_that_goes(self):
        d = self.live(NAMES, 'codex')
        d.tap()
        d.tap(*self.place(d, 'Cursor'))
        d('apps harness:Tim:1 codex:ChatGPT:1')
        self.assertEqual(d.now['app'], 'codex')
        d.tap()
        self.assertEqual(len(lines(d.now)), 2)
        d('apps harness:Tim:1')   # with one there is nothing to choose
        self.assertEqual(lines(d.now), ['Tim'])
        d.tap()
        self.assertEqual(lines(d.now, LIGHT), [])
        self.assertEqual(lines(d('link 0')), [])

    def test_a_green_dot_where_news_waits(self):
        def green(d):
            px = d.picture()
            return [(x, y) for y in range(SIDE) for x in range(SIDE) if ink(NEWS) == px[y * SIDE + x][0] >> 3 << 11 | px[y * SIDE + x][1] >> 2 << 5 | px[y * SIDE + x][2] >> 3]
        d = self.live(NAMES, 'vscode')
        d('news vscode-agent')
        self.assertEqual(green(d), [])   # its key says so
        d('news harness-agent')
        dot = green(d)
        self.assertGreater(len(dot), 200)
        self.assertTrue(all(x > MIDDLE and y < MIDDLE for x, y in dot))
        d.tap()
        x, y = self.place(d, 'Tim')
        dot = green(d)
        self.assertTrue(dot and all(0 < at - x < 60 and -60 < up - y < 10 for at, up in dot))

    def test_more_apps_than_go_round_are_a_stroke_further(self):
        long = {i: f'{i} Workspace App'[:23] for i in MANY if i != 'harness'} | {'harness': 'Tim'}
        for names in NAMES, long:
            d = self.live(MANY, 'warp', names)
            d.tap()
            d('wait 1000')
            seen = set()
            for _ in range(3):
                self.assertEqual(d.now['outside'], 0)
                self.assertEqual(len(lines(d.now, LIGHT)), 1)   # where they are, on each
                seen |= {h['id'] for h in d.now['hits']}
                last = d.now
                d.stroke(MIDDLE, 330, MIDDLE, 180)
                d('wait 1000')
            self.assertEqual(seen, set(MANY))
            self.assertEqual(d.now['words'], last['words'])   # that was the last page
            hit = next(h for h in d.now['hits'] if h['id'] == 'claude')
            self.assertEqual(d.tap(hit['x'] + hit['w'] // 2, hit['y'] + hit['h'] // 2)['app'], 'claude')

    def test_from_one_app_to_sixteen_all_stay_on_the_round(self):
        for n in range(1, len(MANY) + 1):
            with self.subTest(n):
                d = self.live(MANY[:n], names={i: 'Mmmmmm Mmmmmm' for i in MANY})
                self.assertEqual(d.now['outside'], 0)
                d.tap()
                self.assertEqual(d.now['outside'], 0)
                boxes = [h for h in d.now['hits'] if h['w'] < SIDE]   # the one in the middle is of the whole glass, as is the dark
                self.assertEqual(len(boxes), min(n - 1, 6))
                for i, a in enumerate(boxes):   # their corners are bare, so those may meet
                    for b in boxes[:i]:
                        self.assertGreater((a['x'] - b['x']) ** 2 + (a['y'] - b['y']) ** 2, 145 ** 2)

    def test_in_the_middle_of_live_a_name_leaves_the_keys_their_room(self):
        for name in 'Mmmmmm Mmmmmm', 'Internationalisation', 'Visual Studio Code':
            with self.subTest(name):
                d = self.live(('harness', 'vscode'), 'vscode', {'harness': 'Tim', 'vscode': name})
                self.assertLessEqual(d.now['words'][0]['w'], 116 + 2)   # and the two a line has beside it
                self.assertTrue(name.startswith(lines(d.now)[0]))
        names = {i: 'Internationalisation' for i in NAMES}
        d = self.live(NAMES, 'vscode', names)
        middle = lines(d.now)[0]
        self.assertGreater(lines(d.tap(), LIGHT)[0], middle)   # with no keys there it has more letters


class Words(Glass):
    """What the dial says itself: a line across LIVE, and that it waits for its computer."""
    def toast(self, words):
        d = self.dial()
        d.stroke(380, MIDDLE, 120, MIDDLE)
        d('wait 1000')
        said = d(f'toast {words}')['words'][-1]
        self.assertEqual(d.now['outside'], 0)
        self.assertLessEqual(abs(2 * said['x'] + said['w'] - SIDE), 14)   # a cut one ends up to a letter before its room does
        return said['text']

    def test_every_line_of_the_computers_is_whole(self):
        with open(Path(__file__).resolve().parents[3] / 'harness-pro/firmware/test/toast_lines.txt') as f:
            told = [line.strip().replace('W' * 11, 'web') for line in f if line[0] != '#']
        self.assertGreater(len(told), 50)
        for line in told + ['Still sending the last message', 'That machine is offline']:
            with self.subTest(line):
                self.assertEqual(self.toast(line).replace('\u2026', '...'), line.replace('\u2026', '...'))

    def test_what_is_too_long_ends_in_dots(self):
        self.assertTrue(self.toast('Not sent: WWWWWWWWWWW\u2026 stayed busy.').endswith('...'))

    def test_it_waits_for_its_computer(self):
        d = self.dial()
        d('waiting 1')
        self.assertEqual(([w['text'] for w in d.now['words']], d.now['hits'], d.now['outside']), (['Waiting for Mac'], [], 0))
        w = d.now['words'][0]
        self.assertLessEqual(abs(2 * w['x'] + w['w'] - SIDE), 3)
        self.assertEqual(d('waiting 0')['words'], [])


class Room(unittest.TestCase):
    """A constant of Chief's takes PSRAM on this chip: the dial has the fonts and the logos that it draws, and no other."""
    def test_no_font_and_no_logo_for_nothing(self):
        names = subprocess.run(['nm', SIM], check=True, capture_output=True, text=True).stdout
        self.assertEqual(set(re.findall(r'\b_?alpha_(\w+)', names)), {'ph_sb_40', 'ph_sb_32', 'ph_sb_24', 'ph_rg_30', 'ph_rg_24'})
        self.assertEqual(set(re.findall(r'\b_?l_\w+_(\d+)_px\b', names)), {'34'})


if __name__ == '__main__':
    unittest.main()
