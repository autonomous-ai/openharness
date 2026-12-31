#!/usr/bin/env python3
"""Chief on the round dial, through chief_sim: the Pro's own files at this glass, by touch, clock and picture.
usage: test_chief_sim.py <chief_sim>"""
import json
import math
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


def apps(now, *inks):
    """The same without the names on the keys of LIVE."""
    on = [w for w in now['words'] for k in now['keys'] if (w['x'] + w['w'] / 2 - k['x']) ** 2 + (w['y'] + w['h'] / 2 - k['y']) ** 2 < 75 ** 2]
    return lines({'words': [w for w in now['words'] if w not in on]}, *inks)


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
        self.assertEqual(apps(d.now), ['VS Code'])
        self.assertEqual((d('front claude')['app'], apps(d.now)), ('claude', ['Claude']))
        d = self.live(NAMES)   # nothing known is in front: our own
        self.assertEqual(apps(d.now), ['Tim'])

    def test_a_tap_has_the_others_stand_round_it(self):
        d = self.live(NAMES, 'codex')
        d.tap()
        self.assertEqual(sorted(apps(d.now)), sorted(NAMES.values()))
        self.assertEqual(apps(d.now, LIGHT), ['ChatGPT'])   # where they are
        self.assertEqual(d.now['outside'], 0)
        for name in NAMES.values():
            x, y = self.place(d, name)
            self.assertLess((x - MIDDLE) ** 2 + (y - MIDDLE) ** 2, 160 ** 2)

    def test_they_pick_one_and_it_stays(self):
        d = self.live(NAMES, 'codex')
        d.tap()
        d.tap(*self.place(d, 'Cursor'))
        self.assertEqual((d.now['app'], apps(d.now), said(d.now)), ('cursor', ['Cursor'], []))   # the computer is asked for nothing
        d('front codex')   # told again, and still in front
        self.assertEqual(d.now['app'], 'cursor')
        self.assertEqual(d('front vscode')['app'], 'vscode')   # they went on to another

    def test_they_stay(self):
        d = self.live(NAMES, 'codex')
        for x, y in ((MIDDLE, MIDDLE), (60, 120)):   # the app they are in, or the dark
            d.tap()
            self.assertEqual(len(apps(d.now)), 6)
            d.tap(x, y)
            self.assertEqual((d.now['app'], apps(d.now)), ('codex', ['ChatGPT']))

    def test_a_swipe_and_the_button_leave_it(self):
        d = self.live(NAMES, 'codex')
        d.tap()
        d('wait 1000')
        d.stroke(120, MIDDLE, 380, MIDDLE)
        self.assertEqual((d.now['screen'], apps(d.now)), ('live', ['ChatGPT']))
        d.tap()
        self.assertEqual(d('press')['screen'], 'listen')
        d('release')
        d('wait 1000')
        d.stroke(380, MIDDLE, 120, MIDDLE)
        self.assertEqual(apps(d.now), ['ChatGPT'])

    def test_who_taps_twice_by_habit_opens_it_once(self):
        d = self.live(NAMES, 'codex')
        d.tap()
        d('wait 150')
        d(f'down {MIDDLE} {MIDDLE}')
        d('wait 40')
        d(f'up {MIDDLE} {MIDDLE}')
        self.assertEqual(len(apps(d.now)), 6)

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
        self.assertEqual(len(apps(d.now)), 2)
        d('apps harness:Tim:1')   # with one there is nothing to choose
        self.assertEqual(apps(d.now), ['Tim'])
        d.tap()
        self.assertEqual(apps(d.now, LIGHT), [])
        self.assertEqual(apps(d('link 0')), [])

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
                self.assertEqual(len(apps(d.now, LIGHT)), 1)   # where they are, on each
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
                d.tap()
                if n > 1:   # else LIVE is there as before, whose plate goes to the edge
                    self.assertEqual(d.now['outside'], 0)
                boxes = [h for h in d.now['hits'] if h['w'] < SIDE and not h['id'].endswith('-agent')]   # the one in the middle is of the whole glass, as is the dark
                self.assertEqual(len(boxes), min(n - 1, 6))
                for i, a in enumerate(boxes):   # their corners are bare, so those may meet
                    for b in boxes[:i]:
                        self.assertGreater((a['x'] - b['x']) ** 2 + (a['y'] - b['y']) ** 2, 145 ** 2)

    def test_in_the_middle_of_live_a_name_leaves_the_keys_their_room(self):
        for name in 'Mmmmmm Mmmmmm', 'Internationalisation', 'Visual Studio Code':
            with self.subTest(name):
                d = self.live(('harness', 'vscode'), 'vscode', {'harness': 'Tim', 'vscode': name})
                middle = apps(d.now)[0]
                self.assertLessEqual(next(w for w in d.now['words'] if w['text'] == middle)['w'], 116 + 2)   # and the two a line has beside it
                self.assertTrue(name.startswith(middle))
        names = {i: 'Internationalisation' for i in NAMES}
        d = self.live(NAMES, 'vscode', names)
        middle = apps(d.now)[0]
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
        self.assertEqual(set(re.findall(r'\b_?alpha_(\w+)', names)), {'ph_sb_40', 'ph_sb_32', 'ph_sb_24', 'ph_sb_20', 'ph_rg_30', 'ph_rg_24'})
        self.assertEqual(set(re.findall(r'\b_?l_\w+_(\d+)_px\b', names)), {'34'})


TIM = ('fw:claude:harness:firmware-pro ota:claude:harness:dial-ota be:codex:harness:backend cli:codex:harness:harness-cli web:muse:harness:website '
       'desk:cursor:harness:desktop docs:codex:harness:docs vault:muse:harness:obsidian-vault').split()
SHOP = 'shop:claude:vscode'


class Live(Glass):
    def live(self, agents, front='harness'):
        d = self.dial()
        d(f'front {front}')
        d('apps harness:Tim:8 vscode:VS_Code:1')
        d('agents ' + ' '.join([*agents, SHOP]))
        d.stroke(380, MIDDLE, 120, MIDDLE)
        d('wait 1000')
        self.assertEqual(d.now['screen'], 'live')
        return d

    def many(self, n):
        return self.live([f'a{i:02}:codex:harness' for i in range(n)])

    def key(self, d, of):
        return next(k for k in d.now['keys'] if k['id'] == of)

    def press(self, d, of):
        k = self.key(d, of)
        return d.tap(k['x'], k['y'])

    def next_page(self, d):
        d.stroke(MIDDLE, 330, MIDDLE, 180)
        return d('wait 1000')

    def dots(self, d):
        """The colour of the middle of each dot, from the top."""
        px, found = d.picture(), []
        for y in range(140, 326):
            x = MIDDLE + round((215 ** 2 - (y + .5 - MIDDLE) ** 2) ** .5)
            p = px[y * SIDE + x]
            kind = 'green' if p[1] > 150 and p[0] < 100 else 'white' if min(p) > 200 else 'grey' if p == (56, 68, 80) else None
            if kind and (not found or found[-1][1] < y - 2):
                found.append([kind, y])
            elif kind:
                found[-1][1] = y
        return [kind for kind, _ in found]

    def test_from_one_to_six_stand_round_the_app(self):
        for n in range(1, 7):
            for paged in False, True:
                with self.subTest(n, paged=paged):
                    d = self.many(6 + n if paged else n)
                    if paged:
                        self.next_page(d)
                    keys = d.now['keys']
                    self.assertEqual([k['id'] for k in keys], [f'a{i:02}' for i in range(6 * paged, 6 * paged + n)])
                    for i, k in enumerate(keys):
                        off = ((k['x'] - MIDDLE) ** 2 + (k['y'] - MIDDLE) ** 2) ** .5
                        self.assertTrue(76 + 56 < off < MIDDLE - 4 - 75 + 1, off)   # clear of the icon, and of the edge
                        self.assertEqual((k['figure'], k['much'], k['green'], k['light'], k['depth']), ('codex', 255, 0, 0, 0))
                        for other in keys[:i]:
                            self.assertGreaterEqual((k['x'] - other['x']) ** 2 + (k['y'] - other['y']) ** 2, 150 ** 2)
                        if paged:   # and none lies on the dots, which stand at the right
                            self.assertGreater(((k['x'] - 448) ** 2 + (k['y'] - MIDDLE) ** 2) ** .5, 75 + 15)

    def test_all_of_a_key_is_the_fingers_and_of_one_key_alone(self):
        for n, paged in [(n, paged) for n in range(1, 7) for paged in (False, True)]:
            with self.subTest(n, paged=paged):
                d = self.many(6 + n if paged else n)
                if paged:
                    self.next_page(d)
                self.assertEqual(sum(h['id'] != '' for h in d.now['hits']), n)
                for k in d.now['keys']:
                    for turn in range(0, 360, 15):   # the last that is hit counts, the app in the middle too
                        x, y = k['x'] + 63 * math.cos(math.radians(turn)), k['y'] + 63 * math.sin(math.radians(turn))
                        on = [h['id'] for h in d.now['hits'] if h['x'] <= x < h['x'] + h['w'] and h['y'] <= y < h['y'] + h['h']]
                        self.assertEqual(on[-1:], [k['id']], turn)

    def test_a_name_stays_on_its_key(self):
        names = ['firmware-pro', 'checkout-flow_redesign', 'customer-orders-service-and-backups', 'WWWWWWWWWWWWW_WWWWWWWWWW', 'harness-support', 'a']
        d = self.live([f'n{i}:claude:harness:{n}' for i, n in enumerate(names)])
        for k in d.now['keys']:
            rows = [w for w in d.now['words'] if abs(w['x'] + w['w'] / 2 - k['x']) < 3 and abs(w['y'] - k['y']) < 75]
            self.assertIn(len(rows), (1, 2))
            for w in rows:
                base = w['y'] + 20
                for x in w['x'] + 1, w['x'] + w['w'] - 1:
                    self.assertLess((x - k['x']) ** 2 + (base - k['y']) ** 2, 72 ** 2, w['text'])
        self.assertIn('support', lines(d.now))

    def test_pages_and_their_dots(self):
        d = self.live(TIM)
        self.assertEqual(([k['id'] for k in d.now['keys']], self.dots(d)), (['fw', 'ota', 'be', 'cli', 'web', 'desk'], ['white', 'grey']))
        self.next_page(d)
        self.assertEqual(([k['id'] for k in d.now['keys']], self.dots(d)), (['docs', 'vault'], ['grey', 'white']))
        self.assertEqual(self.dots(self.live(TIM[:6])), [])

    def test_news(self):
        d = self.live(TIM)
        d('news be vault')
        d('wait 1000')   # they come to the front
        self.assertEqual([(k['id'], k['green']) for k in d.now['keys']][:3], [('be', 255), ('vault', 255), ('fw', 0)])
        self.assertEqual(self.dots(d), ['white', 'grey'])
        lamps = {(d('wait 40'), self.key(d, 'be')['lamp'])[1] for _ in range(50)}
        self.assertEqual((min(lamps), max(lamps)), (0, 7))   # it calls
        self.next_page(d)
        self.assertEqual(([k['green'] for k in d.now['keys']], self.dots(d)), ([0, 0], ['green', 'white']))
        d('news')
        d('wait 1000')
        self.assertEqual(self.dots(d), ['grey', 'white'])

    def test_what_is_new_stands_first_as_they_come(self):
        d = self.live(TIM)
        self.next_page(d)
        d('news vault')
        d('press')
        d('release')
        d('wait 1000')
        d.stroke(380, MIDDLE, 120, MIDDLE)
        d('wait 1000')
        self.assertEqual((d.now['page'], d.now['keys'][0]['id']), (0, 'vault'))

    def test_news_beyond_the_dots(self):
        d = self.many(96)
        self.press(d, 'a00')   # as long as it records all stay where they are
        d('news a95')
        self.assertEqual(self.dots(d), ['white'] + 5 * ['grey'] + ['green'])
        self.press(d, 'a00')
        d('wait 5000')
        self.assertEqual((d.now['keys'][0]['id'], self.dots(d)), ('a95', ['white'] + 6 * ['grey']))
        for _ in range(9):
            self.next_page(d)
        self.assertEqual(self.dots(d), ['green', 'grey', 'grey', 'white', 'grey', 'grey', 'grey'])

    def test_a_figure_works_as_its_agent_does(self):
        d = self.live(TIM)
        d('turn fw started')
        self.assertEqual([k['id'] for k in d.now['keys'] if k['works']], ['fw'])
        d('turn fw done')
        self.assertEqual([k['id'] for k in d.now['keys'] if k['works']], [])

    def test_a_press_records_and_a_press_sends(self):
        for of, ring in ('fw', 0), ('desk', 255):   # Claude has a pet that listens, Cursor has none
            with self.subTest(of):
                d = self.live(TIM)
                k = self.key(d, of)
                d('wait 1000')
                d(f'down {k["x"]} {k["y"]}')
                self.assertEqual(self.key(d, of)['depth'], 2)
                d('wait 2000')   # a press is a press however long
                self.assertEqual(said(d(f'up {k["x"]} {k["y"]}')), [('voice.begin', of, '@chief')])
                d('hears 80')
                d('wait 600')
                self.assertEqual((self.key(d, of)['much'], self.key(d, of)['light']), (0, ring))
                self.assertGreater(sum(map(sum, (p for i, p in enumerate(d.picture()) if (i % SIDE - k['x']) ** 2 + (i // SIDE - k['y']) ** 2 < 40 ** 2))), 100000)
                self.assertTrue(all(o['much'] == 255 for o in d.now['keys'] if o['id'] != of))
                self.assertEqual(said(self.press(d, of)), [('voice.end', '@chief', 'tap')])
                if not ring:
                    d('wait 300')
                    self.assertEqual(self.key(d, of)['much'], 0)   # its pet sends their words, to its end
                d('wait 8000')
                self.assertEqual((self.key(d, of)['much'], self.key(d, of)['light']), (255, 0))

    def test_a_press_on_a_green_one_plays_what_is_new(self):
        d = self.live(TIM)
        d('news be')
        d('wait 1000')
        self.assertEqual(said(self.press(d, 'be')), [('line', 'be', 'next')])
        d('wait 500')
        self.assertEqual([(k['green'], k['lamp'], k['light']) for k in d.now['keys'] if k['id'] == 'be'], [(255, 7, 0)])   # lit until its clip begins
        d('speaks 70')
        d('wait 600')
        self.assertEqual((self.key(d, 'be')['green'], self.key(d, 'be')['much'], self.key(d, 'be')['light']), (0, 0, 255))
        d('news')
        d('spoke')
        d('wait 1000')
        self.assertEqual((self.key(d, 'be')['green'], self.key(d, 'be')['much'], self.key(d, 'be')['light'], said(d.now)), (0, 255, 0, []))
        self.assertEqual(said(self.press(d, 'be')), [('voice.begin', 'be', '@chief')])   # and the next one records

    def test_a_stroke_up_throws_the_note_away_and_turns_no_page(self):
        d = self.live(TIM)
        for of in 'fw', 'cli':   # at the top, and at the bottom
            with self.subTest(of):
                self.press(d, of)
                d('hears 80')
                d('wait 600')
                k = self.key(d, of)
                d(f'down {k["x"]} {k["y"] + 40}')
                for up in 0, 40, 90:
                    d('wait 16')
                    self.assertEqual(self.key(d, of)['y'], k['y'])
                    d(f'move {k["x"]} {k["y"] - up}')
                self.assertEqual(said(d(f'up {k["x"]} {k["y"] - 90}')), [('voice.abort', '@chief', '')])
                d('wait 400')
                self.assertEqual((d.now['page'], self.key(d, of)['much'], self.key(d, of)['light']), (0, 255, 0))   # as it was, at once

    def test_keys_glide_to_their_new_places(self):
        d = self.live(TIM)
        at = {k['id']: (k['x'], k['y']) for k in d.now['keys']}
        d('order cli docs')   # one of this page, and one of the next
        d('wait 20')
        way, drawn = [], []
        while d.now['moving'] and len(way) < 40:
            way.append({k['id']: (k['x'], k['y']) for k in d.now['keys']})
            words = {w['text']: w for w in d.now['words']}
            drawn += [abs(words[name]['x'] + words[name]['w'] / 2 - way[-1][of][0]) < 3 and 0 < words[name]['y'] - way[-1][of][1] < 25   # its name goes with it
                      for of, name in (('cli', 'harness-cli'), ('be', 'backend'), ('web', 'website'))]
            drawn.append([*words].index('backend') < [*words].index('harness-cli'))   # who comes up lies over who goes down
            for x, y in at['fw'], (MIDDLE, MIDDLE):   # no finger presses one meanwhile, nor the app in the middle
                d(f'down {x} {y}')
                self.assertEqual((said(d(f'up {x} {y}')), len(d.now['keys']) > 4), ([], True))
            d('wait 20')
        self.assertTrue(10 <= len(way) <= 16, len(way))
        now = {k['id']: (k['x'], k['y']) for k in d.now['keys']}
        self.assertEqual([*now], ['cli', 'docs', 'fw', 'ota', 'be', 'web'])
        self.assertEqual(now['cli'], at['fw'])
        self.assertTrue(all(drawn))
        for of in 'cli', 'fw', 'docs', 'desk':   # each straight, on and on, and none jumps
            steps = [w[of] for w in way if of in w]
            self.assertGreater(len(steps), 4, of)
            far = [((x - steps[0][0]) ** 2 + (y - steps[0][1]) ** 2) ** .5 for x, y in steps]
            self.assertEqual(far, sorted(far))
            self.assertLess(max(b - a for a, b in zip(far, far[1:])), 80, of)
        mid = way[len(way) // 2]['cli']
        self.assertTrue(abs(mid[0] - at['cli'][0]) < 3 and at['fw'][1] < mid[1] < at['cli'][1], mid)
        self.assertEqual(said(self.press(d, 'cli')), [('voice.begin', 'cli', '@chief')])
        d('order vault')
        d('wait 1000')
        self.assertEqual({k['id']: (k['x'], k['y']) for k in d.now['keys']}, now)   # not while one records

    def test_more_than_a_picture_holds_change_places_in_one(self):
        d = self.many(96)
        for _ in range(7):
            self.next_page(d)
        places = [(k['x'], k['y']) for k in d.now['keys']]
        d('order ' + ' '.join(f'a{i:02}' for i in reversed(range(96))))
        for _ in range(20):
            d('wait 20')
            self.assertEqual([(k['x'], k['y']) for k in d.now['keys']], places)
        self.assertEqual(d.now['keys'][0]['id'], 'a53')

    def test_one_leaves_as_they_glide(self):
        d = self.many(7)
        d('news a06')
        d('wait 100')
        self.assertTrue(d.now['moving'])
        d('agents ' + ' '.join(f'a{i:02}:codex:harness' for i in range(1, 7)))   # and the page that a06 comes from is no more
        self.assertEqual((d.now['moving'], sorted(k['id'] for k in d.now['keys'])), (1, [f'a{i:02}' for i in range(1, 7)]))
        for _ in range(20):
            d('wait 20')
        self.assertEqual((d.now['moving'], d.now['keys'][0]['id']), (0, 'a06'))

    def test_the_apps_to_pick_from_take_a_finger_whatever_comes(self):
        d = self.live(TIM)
        d.tap()
        w = next(w for w in d.now['words'] if w['text'] == 'VS Code')
        d('wait 1000')
        d('order cli docs')   # of the keys that are out of sight
        d('wait 50')
        x, y = w['x'] + w['w'] // 2, w['y'] - 30
        d(f'down {x} {y}')
        self.assertEqual(d(f'up {x} {y}')['app'], 'vscode')

    def test_however_many_change_places(self):
        d = self.many(96)
        for page, first in (0, range(95, 60, -1)), (4, range(0, 96, 7)), (15, range(50, 90)):
            for _ in range(page - d.now['page']):
                self.next_page(d)
            d('order ' + ' '.join(f'a{i:02}' for i in first))
            for _ in range(20):
                d('wait 20')
                self.assertLessEqual(len(d.now['keys']), 20)   # and the simulator fails where they take more than a picture holds
            self.assertEqual((d.now['page'], len(d.now['keys']), d.now['moving']), (page, 6, 0))

    def test_a_stroke_and_a_swipe_press_nothing(self):
        d = self.live(TIM)
        k = self.key(d, 'cli')   # at the bottom
        d(f'down {k["x"]} {k["y"]}')
        self.assertEqual(self.key(d, 'cli')['depth'], 2)
        d('wait 16')
        self.assertEqual(said(d(f'move {k["x"]} {k["y"] - 90}')), [])
        self.assertEqual(said(d(f'up {k["x"]} {k["y"] - 150}')), [])
        d('wait 1000')
        self.assertEqual(d.now['page'], 1)
        self.assertNotIn('voice.begin', [fx for fx, *_ in said(d.stroke(120, 157, 380, 157))])
        self.assertEqual(d.now['screen'], 'chief')

    def test_without_a_computer_they_are_dim(self):
        d = self.live(TIM)
        d('link 0')
        d('wait 1000')
        self.assertTrue(d.now['keys'] and all(k['much'] == 96 for k in d.now['keys']))

    def test_the_cable_goes_out_and_in(self):
        d = self.live(TIM, 'vscode')
        d.tap()
        w = next(w for w in d.now['words'] if w['text'] == 'Tim')
        d.tap(w['x'] + w['w'] // 2, w['y'] - 30)   # they picked another than the one in front
        d('wait 1000')
        self.next_page(d)
        before = [k['id'] for k in d.now['keys']]
        self.assertEqual(before, ['docs', 'vault'])
        d('link 0')
        d('wait 1000')
        self.assertEqual([k['id'] for k in d.now['keys']], before)
        d('link 1')
        d('chief 1')
        d('agents ' + ' '.join([*TIM, SHOP]))
        self.assertEqual([k['id'] for k in d.now['keys']], before)
        d('front vscode')
        d('wait 1000')
        self.assertEqual((d.now['app'], [k['id'] for k in d.now['keys']]), ('harness', before))

    def test_none_changes_places_as_the_cable_goes_out(self):
        d = self.live(TIM)
        d('asks cli')
        before = [k['id'] for k in d.now['keys']]
        d('link 0')
        d('wait 1000')
        self.assertEqual([k['id'] for k in d.now['keys']], before)

    def test_a_key_that_records_as_the_cable_goes_out(self):
        d = self.live(TIM)
        self.press(d, 'ota')
        d('hears 80')
        d('wait 600')
        d('link 0')
        d('wait 1000')
        self.assertEqual([(k['id'], k['much'], k['light']) for k in d.now['keys']], [(a.split(':')[0], 96, 0) for a in TIM[:6]])

    def test_an_open_note_stays_in_sight(self):   # Chief is away, and what they say goes as a note
        d = self.live(TIM)
        d('chief 0')
        self.next_page(d)
        self.assertIn(('voice.begin', 'docs', ''), said(self.press(d, 'docs')))
        d('agents ' + ' '.join([*TIM[1:], SHOP]))   # one of the page before it leaves
        self.assertIn('docs', [k['id'] for k in d.now['keys']])

    def test_the_key_that_records_stays_in_sight(self):
        d = self.live(TIM)
        self.press(d, 'ota')
        d('wait 500')
        self.assertEqual((d('front vscode')['app'], self.key(d, 'ota')['much']), ('harness', 0))
        self.assertEqual(said(d.now), [])   # and it goes on
        d('agents ' + ' '.join([a for a in TIM if a[:3] != 'ota'] + ['ota:claude:vscode', SHOP]))   # its agent is in the other app now
        self.assertEqual((d.now['app'], self.key(d, 'ota')['much']), ('vscode', 0))
        d('agents ' + ' '.join([a for a in TIM if a[:3] != 'ota'] + ['ota:claude:cursor', SHOP]))   # an app that the computer has not told of yet
        self.assertEqual((d.now['app'], [k['id'] for k in d.now['keys']]), ('cursor', ['ota']))
        d = self.live(TIM)
        self.next_page(d)
        self.press(d, 'docs')
        d('wait 500')
        d('front vscode')
        self.assertEqual((d.now['app'], d.now['page'], self.key(d, 'docs')['much']), ('harness', 1, 0))   # its page, too

    def test_live_goes_where_they_are_once_its_key_is_at_rest(self):
        def note(d):
            self.press(d, 'ota')
            d('hears 80')
            d('wait 1000')
        with self.subTest('sent'):
            d = self.live(TIM)
            note(d)
            d('front vscode')
            self.press(d, 'ota')
            d('wait 300')
            self.assertEqual((d.now['app'], self.key(d, 'ota')['much']), ('harness', 0))   # its pet sends their words
            self.assertEqual((d('wait 8000')['app'], [k['id'] for k in d.now['keys']]), ('vscode', ['shop']))
        with self.subTest('thrown away'):
            d = self.live(TIM)
            note(d)
            d('front vscode')
            d('press')
            d('release')
            self.assertEqual((d('wait 100')['app'], d.now['screen']), ('vscode', 'listen'))   # and he listens
        with self.subTest('not under a finger'):
            d = self.live(TIM)
            note(d)
            d('front vscode')
            self.press(d, 'ota')
            d('wait 400')
            k = self.key(d, 'fw')
            d(f'down {k["x"]} {k["y"]}')
            self.assertEqual(d('wait 8000')['app'], 'harness')
            self.assertIn(('voice.begin', 'fw', '@chief'), said(d(f'up {k["x"]} {k["y"]}')))
        with self.subTest('played'):
            d = self.live(TIM)
            d('news ota')
            d('wait 1000')
            self.press(d, 'ota')
            d('front vscode')
            d('speaks 60')
            self.assertEqual(d('wait 1000')['app'], 'harness')
            d('news')
            d('spoke')
            self.assertEqual(d('wait 100')['app'], 'vscode')
        with self.subTest('its agent went to another app'):
            d = self.live(TIM)
            note(d)
            d('agents ' + ' '.join([a for a in TIM if a[:3] != 'ota'] + ['ota:claude:vscode', SHOP]))
            self.assertEqual(d.now['app'], 'vscode')
            d('press')
            d('release')
            self.assertEqual(d('wait 100')['app'], 'harness')
        with self.subTest('picked'):
            d = self.live(TIM, 'vscode')
            d.tap()
            w = next(w for w in d.now['words'] if w['text'] == 'Tim')
            d.tap(w['x'] + w['w'] // 2, w['y'] - 30)
            note(d)
            d('press')
            d('release')
            self.assertEqual(d('wait 8000')['app'], 'harness')   # what they picked holds
            d('front harness')
            self.assertEqual(d('front vscode')['app'], 'vscode')   # until the next change of app

    def test_the_apps_to_pick_from_end_what_a_key_does(self):
        for plays in False, True:
            with self.subTest(plays=plays):
                d = self.live(TIM)
                d('news ota' if plays else 'news')
                d('wait 1000')
                self.press(d, 'ota')
                d('wait 1000')
                if plays:
                    d('speaks 60')
                    d('news')
                asked = said(d.tap())
                self.assertEqual(len(apps(d.now)), 2)
                self.assertEqual(asked, [] if plays else [('voice.end', '@chief', 'tap')])   # as on the way to another screen
                d('wait 1000')
                d.tap()   # they stay in this app
                d('wait 8000')
                self.assertTrue(all(k['much'] == 255 and not k['light'] for k in d.now['keys']))



if __name__ == '__main__':
    unittest.main()
